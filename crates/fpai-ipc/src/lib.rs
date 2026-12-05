//! Wire protocol shared by `failproofaid` and every client/test that talks
//! to it: message framing, the JSON envelope, and Unix-socket peer
//! verification.

pub mod envelope;
pub mod framing;
pub mod peer;

pub use envelope::{
    ClientMessage, MIN_PROTOCOL_VERSION, PROTOCOL_VERSION, SelfReportLogEvent, SelfReportServer,
    ServerMessage, is_supported_protocol_version,
};
pub use framing::{
    FramingError, MAX_FRAME_LEN, MAX_REQUEST_LEN, read_message, read_message_with_max,
    write_message,
};
