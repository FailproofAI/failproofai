//! Length-prefixed JSON framing shared by the daemon and every client of it.
//!
//! Frame = 4-byte big-endian `u32` byte length, followed by that many bytes
//! of UTF-8 JSON. One frame in, one frame out, per connection — the daemon
//! never keeps a connection open across multiple logical requests, so there
//! is no need for a request-id-multiplexed protocol.

use serde::Serialize;
use serde::de::DeserializeOwned;
use std::io::{self, Read, Write};

/// Hard cap on a single frame's declared length. A hook payload is at most
/// 1 MiB (see `handler.ts`'s own stdin cap); 16 MiB leaves headroom without
/// letting a corrupt or hostile length prefix trigger an unbounded
/// allocation before a single byte of the body has even been read.
pub const MAX_FRAME_LEN: u32 = 16 * 1024 * 1024;

/// Hard cap on a request a client sends the daemon. Every client caps its
/// payload at 1 MiB (the CLI's stdin cap in `read-stdin.ts`, the OpenClaw
/// plugin's `MAX_PAYLOAD_BYTES`, the Hermes plugin's `MAX_REQUEST_BYTES`), and
/// escaping it into the envelope at most sextuples it, so every request a
/// client can send fits. With the daemon's 64 connection handlers it bounds
/// what requests can hold at 512 MiB, where [`MAX_FRAME_LEN`] allowed 1 GiB.
pub const MAX_REQUEST_LEN: u32 = 8 * 1024 * 1024;

/// Most of a body [`read_message`] allocates before any of it has arrived.
/// A body no longer than this still takes a single allocation.
const INITIAL_BODY_LEN: usize = 64 * 1024;

#[derive(Debug)]
pub enum FramingError {
    Io(io::Error),
    FrameTooLarge { declared: u32, max: u32 },
    Json(serde_json::Error),
}

impl std::fmt::Display for FramingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FramingError::Io(e) => write!(f, "io error: {e}"),
            FramingError::FrameTooLarge { declared, max } => {
                write!(f, "frame length {declared} exceeds max {max}")
            }
            FramingError::Json(e) => write!(f, "invalid JSON frame: {e}"),
        }
    }
}

impl std::error::Error for FramingError {}

impl From<io::Error> for FramingError {
    fn from(e: io::Error) -> Self {
        FramingError::Io(e)
    }
}

impl From<serde_json::Error> for FramingError {
    fn from(e: serde_json::Error) -> Self {
        FramingError::Json(e)
    }
}

/// Serializes `value` to JSON and writes it as one length-prefixed frame.
pub fn write_message<W: Write, T: Serialize>(
    writer: &mut W,
    value: &T,
) -> Result<(), FramingError> {
    let body = serde_json::to_vec(value)?;
    let len = u32::try_from(body.len()).map_err(|_| FramingError::FrameTooLarge {
        declared: u32::MAX,
        max: MAX_FRAME_LEN,
    })?;
    if len > MAX_FRAME_LEN {
        return Err(FramingError::FrameTooLarge {
            declared: len,
            max: MAX_FRAME_LEN,
        });
    }
    writer.write_all(&len.to_be_bytes())?;
    writer.write_all(&body)?;
    writer.flush()?;
    Ok(())
}

/// Reads one length-prefixed frame and deserializes it as `T`. Rejects the
/// frame (without allocating a body buffer) if the declared length exceeds
/// [`MAX_FRAME_LEN`], so a corrupt or adversarial length prefix can't be
/// used to force a large allocation. Below the cap, the buffer grows as the
/// body arrives: it is at most [`INITIAL_BODY_LEN`] or twice the bytes
/// received, whichever is larger, and never longer than the declared length.
pub fn read_message<R: Read, T: DeserializeOwned>(reader: &mut R) -> Result<T, FramingError> {
    read_message_with_max(reader, MAX_FRAME_LEN)
}

/// [`read_message`] with a lower cap than [`MAX_FRAME_LEN`]: the daemon reads
/// client requests with [`MAX_REQUEST_LEN`].
pub fn read_message_with_max<R: Read, T: DeserializeOwned>(
    reader: &mut R,
    max: u32,
) -> Result<T, FramingError> {
    let mut len_bytes = [0u8; 4];
    reader.read_exact(&mut len_bytes)?;
    let len = u32::from_be_bytes(len_bytes);
    if len > max {
        return Err(FramingError::FrameTooLarge { declared: len, max });
    }
    let len = len as usize;
    let mut body = Vec::new();
    while body.len() < len {
        let received = body.len();
        let target = len.min((received * 2).max(INITIAL_BODY_LEN));
        // `reserve_exact`: plain growth can round the capacity up past `len`.
        body.reserve_exact(target - received);
        body.resize(target, 0);
        reader.read_exact(&mut body[received..])?;
    }
    let value = serde_json::from_slice(&body)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::io::Cursor;

    #[derive(Debug, Serialize, Deserialize, PartialEq)]
    struct Sample {
        a: u32,
        b: String,
    }

    #[test]
    fn round_trips_a_simple_value() {
        let mut buf = Vec::new();
        let msg = Sample {
            a: 42,
            b: "hello".to_string(),
        };
        write_message(&mut buf, &msg).unwrap();
        let mut cursor = Cursor::new(buf);
        let decoded: Sample = read_message(&mut cursor).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn round_trips_empty_string_fields() {
        let mut buf = Vec::new();
        let msg = Sample {
            a: 0,
            b: String::new(),
        };
        write_message(&mut buf, &msg).unwrap();
        let mut cursor = Cursor::new(buf);
        let decoded: Sample = read_message(&mut cursor).unwrap();
        assert_eq!(decoded, msg);
    }

    #[test]
    fn rejects_a_declared_length_over_the_cap_without_reading_a_body() {
        let mut buf = Vec::new();
        buf.extend_from_slice(&(MAX_FRAME_LEN + 1).to_be_bytes());
        // Deliberately no body bytes follow — if `read_message` tried to
        // allocate/read the declared length before checking the cap, this
        // would hang or panic on the short read instead of erroring cleanly.
        let mut cursor = Cursor::new(buf);
        let result: Result<Sample, _> = read_message(&mut cursor);
        assert!(matches!(result, Err(FramingError::FrameTooLarge { .. })));
    }

    #[test]
    fn refuses_to_write_a_frame_over_the_cap() {
        #[derive(Serialize)]
        struct Big {
            data: String,
        }
        let big = Big {
            data: "x".repeat((MAX_FRAME_LEN as usize) + 1),
        };
        let mut buf = Vec::new();
        let result = write_message(&mut buf, &big);
        assert!(matches!(result, Err(FramingError::FrameTooLarge { .. })));
    }

    #[test]
    fn rejects_truncated_frames() {
        let mut buf = Vec::new();
        buf.extend_from_slice(&10u32.to_be_bytes());
        buf.extend_from_slice(b"short"); // fewer than the declared 10 bytes
        let mut cursor = Cursor::new(buf);
        let result: Result<Sample, _> = read_message(&mut cursor);
        assert!(matches!(result, Err(FramingError::Io(_))));
    }

    #[test]
    fn rejects_malformed_json_inside_a_valid_frame() {
        let mut buf = Vec::new();
        let body = b"not json";
        buf.extend_from_slice(&(body.len() as u32).to_be_bytes());
        buf.extend_from_slice(body);
        let mut cursor = Cursor::new(buf);
        let result: Result<Sample, _> = read_message(&mut cursor);
        assert!(matches!(result, Err(FramingError::Json(_))));
    }

    /// Hands out at most `step` bytes per read and records the largest buffer
    /// it was asked to fill, i.e. how much the caller had allocated for bytes
    /// that had not arrived yet.
    struct RecordingReader {
        data: Cursor<Vec<u8>>,
        step: usize,
        largest_request: usize,
    }

    impl RecordingReader {
        fn new(data: Vec<u8>, step: usize) -> Self {
            Self {
                data: Cursor::new(data),
                step,
                largest_request: 0,
            }
        }
    }

    impl Read for RecordingReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.largest_request = self.largest_request.max(buf.len());
            let n = buf.len().min(self.step);
            self.data.read(&mut buf[..n])
        }
    }

    #[test]
    fn does_not_allocate_the_declared_length_before_the_body_arrives() {
        let mut buf = MAX_FRAME_LEN.to_be_bytes().to_vec();
        buf.extend_from_slice(&[b' '; 100]); // 100 bytes of a declared 16 MiB
        let mut reader = RecordingReader::new(buf, usize::MAX);
        let result: Result<Sample, _> = read_message(&mut reader);
        assert!(
            matches!(&result, Err(FramingError::Io(e)) if e.kind() == io::ErrorKind::UnexpectedEof)
        );
        assert!(
            reader.largest_request <= INITIAL_BODY_LEN,
            "asked for {} bytes after receiving 100",
            reader.largest_request
        );
    }

    #[test]
    fn reads_a_large_body_in_short_reads_and_stops_at_the_frame_end() {
        let msg = Sample {
            a: 7,
            b: "x".repeat(300_000),
        };
        let mut buf = Vec::new();
        write_message(&mut buf, &msg).unwrap();
        let frame_len = buf.len() as u64;
        buf.extend_from_slice(b"next frame");
        let mut reader = RecordingReader::new(buf, 1000);
        let decoded: Sample = read_message(&mut reader).unwrap();
        assert_eq!(decoded, msg);
        assert_eq!(reader.data.position(), frame_len);
    }

    #[test]
    fn read_message_with_max_rejects_a_frame_over_its_cap_before_reading_the_body() {
        let mut buf = (MAX_REQUEST_LEN + 1).to_be_bytes().to_vec();
        buf.extend_from_slice(b"{}");
        let mut cursor = Cursor::new(buf);
        let result: Result<serde_json::Value, _> =
            read_message_with_max(&mut cursor, MAX_REQUEST_LEN);
        assert!(matches!(
            result,
            Err(FramingError::FrameTooLarge { declared, max })
                if declared == MAX_REQUEST_LEN + 1 && max == MAX_REQUEST_LEN
        ));
        assert_eq!(cursor.position(), 4, "the body must not be read");
    }

    #[test]
    fn read_message_with_max_accepts_a_frame_at_its_cap() {
        let mut buf = Vec::new();
        write_message(&mut buf, &"x".repeat(100)).unwrap();
        let cap = u32::try_from(buf.len() - 4).unwrap();
        let value: String = read_message_with_max(&mut Cursor::new(buf), cap).unwrap();
        assert_eq!(value.len(), 100);
    }
}
