/**
 * Audit adapter for harness packs (tier 2) that declare transcripts.
 *
 * One adapter for every pack: a transcript's `cli` is the harness's own id,
 * and reading it goes through the pack's declared format (or its adapter's
 * `transcript()`), then the same canonicalization the hook path uses. A pack
 * with no `transcripts` block contributes nothing, which is the honest answer
 * for a harness that keeps no replayable log (AdaL today).
 */
import { encodeFolderName } from "../../../lib/paths";
import { resolveHarness } from "../../hooks/harness-pack/runtime";
import { readInstalledHarnesses } from "../../hooks/harness-pack/store";
import {
  listTranscriptFiles,
  readTranscriptRecords,
  recordsCwd,
  recordsToToolEvents,
} from "../../hooks/harness-pack/transcripts";
import type { NormalizedToolEvent, TranscriptMetadata } from "../types";
import type { ListOpts } from "./claude";

/** A pack session whose working directory is not recorded is grouped under this name. */
export const harnessUngroupedProject = (id: string) => `harness-${id}`;

/** Installed packs that can be read: id → manifest + adapter. */
async function readablePacks() {
  const installed = readInstalledHarnesses();
  if (installed.state !== "ok") return [];
  const out = [];
  for (const id of Object.keys(installed.records)) {
    const harness = await resolveHarness(id);
    if (harness.kind !== "ok" || !harness.manifest.transcripts) continue;
    if (harness.manifest.transcripts.format === "adapter" && !harness.adapter?.transcript) continue;
    out.push(harness);
  }
  return out;
}

export async function listHarnessPackTranscripts(opts: ListOpts = {}): Promise<TranscriptMetadata[]> {
  const out: TranscriptMetadata[] = [];
  for (const harness of await readablePacks()) {
    for (const file of listTranscriptFiles(harness.manifest)) {
      if (opts.sinceMs !== undefined && file.mtimeMs < opts.sinceMs) continue;
      const cwd = recordsCwd(readTranscriptRecords(harness.manifest, harness.adapter, file));
      if (opts.projects && opts.projects.length > 0 && !opts.projects.includes(cwd)) continue;
      out.push({
        cli: harness.id,
        projectName: cwd ? encodeFolderName(cwd) : harnessUngroupedProject(harness.id),
        sessionId: file.sessionId,
        transcriptPath: file.path,
        mtimeMs: file.mtimeMs,
        sizeBytes: file.sizeBytes,
      });
    }
  }
  return out;
}

export async function streamHarnessPackEvents(meta: TranscriptMetadata): Promise<NormalizedToolEvent[]> {
  const harness = await resolveHarness(meta.cli);
  if (harness.kind !== "ok") throw new Error(`harness ${meta.cli} could not be loaded`);
  const file = { path: meta.transcriptPath, sessionId: meta.sessionId };
  return recordsToToolEvents(harness.manifest, file, readTranscriptRecords(harness.manifest, harness.adapter, file));
}
