/**
 * Harness packs (tier 2) in the dashboard: their sessions as projects, and a
 * session rendered as a log.
 *
 * A pack's transcript lines go through the pack's own reader into canonical
 * records, then out as Claude Code transcript lines, which the session page's
 * existing reader renders. So a pack session shows its tool calls under their
 * canonical names, with results attached, and nothing in the page is
 * pack-specific beyond the label.
 */
import { resolveHarness } from "../src/hooks/harness-pack/runtime";
import { readInstalledHarnesses } from "../src/hooks/harness-pack/store";
import {
  listTranscriptFiles,
  readTranscriptRecords,
  recordsCwd,
  recordsToClaudeJsonl,
} from "../src/hooks/harness-pack/transcripts";
import { formatDate, newestFirst } from "./format-date";
import { parseLogContent, parseRawLines, type LogEntry } from "./log-entries";
import { encodeFolderName } from "./paths";
import type { ProjectFolder, SessionFile } from "./projects";
import { runtimeCache } from "./runtime-cache";

export interface HarnessPackSessionRef {
  harness: string;
  displayName: string;
  sessionId: string;
  path: string;
  cwd: string;
  projectName: string;
  mtimeMs: number;
}

/** A session with no recorded working directory is grouped under this project name. */
export const harnessUngroupedProject = (id: string) => `harness-${id}`;

export async function getHarnessPackSessions(): Promise<HarnessPackSessionRef[]> {
  const installed = readInstalledHarnesses();
  if (installed.state !== "ok") return [];
  const out: HarnessPackSessionRef[] = [];
  for (const id of Object.keys(installed.records)) {
    const harness = await resolveHarness(id);
    if (harness.kind !== "ok" || !harness.manifest.transcripts) continue;
    if (harness.manifest.transcripts.format === "adapter" && !harness.adapter?.transcript) continue;
    for (const file of listTranscriptFiles(harness.manifest)) {
      const cwd = recordsCwd(readTranscriptRecords(harness.manifest, harness.adapter, file));
      out.push({
        harness: id,
        displayName: harness.manifest.displayName,
        sessionId: file.sessionId,
        path: file.path,
        cwd,
        projectName: cwd ? encodeFolderName(cwd) : harnessUngroupedProject(id),
        mtimeMs: file.mtimeMs,
      });
    }
  }
  return out;
}

export const getCachedHarnessPackSessions = runtimeCache(getHarnessPackSessions, 2);

export async function getHarnessPackProjects(): Promise<ProjectFolder[]> {
  const byName = new Map<string, { latest: number; path: string; clis: Set<string> }>();
  for (const s of await getCachedHarnessPackSessions()) {
    const existing = byName.get(s.projectName);
    if (!existing) byName.set(s.projectName, { latest: s.mtimeMs, path: s.cwd || s.displayName, clis: new Set([s.harness]) });
    else {
      existing.clis.add(s.harness);
      if (newestFirst(s.mtimeMs, existing.latest) < 0) existing.latest = s.mtimeMs;
    }
  }
  const folders: ProjectFolder[] = [];
  for (const [name, { latest, path, clis }] of byName) {
    const lastModified = new Date(latest);
    folders.push({ name, path, isDirectory: true, lastModified, lastModifiedFormatted: formatDate(lastModified), cli: [...clis] });
  }
  folders.sort((a, b) => newestFirst(a.lastModified.getTime(), b.lastModified.getTime()));
  return folders;
}

export async function getHarnessPackSessionsByEncodedName(name: string): Promise<{ cwd: string | null; sessions: SessionFile[] }> {
  const matched = (await getCachedHarnessPackSessions()).filter((s) => s.projectName === name);
  if (matched.length === 0) return { cwd: null, sessions: [] };
  const sorted = [...matched].sort((a, b) => newestFirst(a.mtimeMs, b.mtimeMs));
  return {
    cwd: sorted[0].cwd || null,
    sessions: sorted.map((s) => {
      const lastModified = new Date(s.mtimeMs);
      return {
        name: s.sessionId,
        path: s.path,
        lastModified,
        lastModifiedFormatted: formatDate(lastModified),
        sessionId: s.sessionId,
        cli: s.harness,
      };
    }),
  };
}

export const getCachedHarnessPackSessionsByEncodedName = runtimeCache(
  (name: string) => getHarnessPackSessionsByEncodedName(name),
  2,
  { maxSize: 50 },
);

export interface HarnessPackSessionLog {
  entries: LogEntry[];
  rawLines: Record<string, unknown>[];
  cwd?: string;
  harness: string;
  displayName: string;
  filePath: string;
}

/** One pack session as a log, or null when no installed pack has it. */
export async function getHarnessPackSessionLog(sessionId: string): Promise<HarnessPackSessionLog | null> {
  if (!sessionId) return null;
  const ref = (await getCachedHarnessPackSessions()).find((s) => s.sessionId === sessionId);
  if (!ref) return null;
  const harness = await resolveHarness(ref.harness);
  if (harness.kind !== "ok") return null;
  const records = readTranscriptRecords(harness.manifest, harness.adapter, { path: ref.path, sessionId });
  const content = recordsToClaudeJsonl(harness.manifest, sessionId, records);
  return {
    entries: await parseLogContent(content, "session"),
    rawLines: parseRawLines(content, "session"),
    ...(ref.cwd ? { cwd: ref.cwd } : {}),
    harness: ref.harness,
    displayName: ref.displayName,
    filePath: ref.path,
  };
}

export const getCachedHarnessPackSessionLog = runtimeCache(
  (sessionId: string) => getHarnessPackSessionLog(sessionId),
  2,
  { maxSize: 50 },
);
