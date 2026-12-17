/**
 * OpenCode (sst/opencode) project discovery.
 *
 * Unlike the other agent CLIs that store sessions as filesystem JSONL trees,
 * OpenCode stores everything in a single SQLite database (managed by
 * Drizzle ORM) at `~/.local/share/opencode/opencode.db`, read directly
 * through `lib/opencode-db.ts`.
 *
 * This used to shell out to `opencode db --format json "<sql>"`, to avoid
 * coupling to opencode's internal schema. That reasoning did not survive
 * contact with the SQL: the queries name opencode's own tables and columns
 * either way, so the coupling was identical and the subprocess bought only
 * its own cost — see `lib/opencode-db.ts` for what that cost turned out to
 * be.
 *
 * Verified live against opencode v1.14.31:
 *   • `session` columns: id, project_id, parent_id, slug, directory, title,
 *     time_created, time_updated, …
 *   • `project` columns: id, worktree, vcs, name, time_created, time_updated, …
 *   • Session ID format: `ses_*`. Project ID is a content-addressable hash
 *     of the worktree path.
 *
 * Refs: https://opencode.ai/docs/   (CLI reference)
 *       https://opencode.ai/docs/plugins/  (plugin model context)
 */
import { queryOpenCodeDb, withOpenCodeDb } from "./opencode-db";
import type { SqliteReader } from "./sqlite-reader";
import { encodeFolderName } from "./paths";
import type { ProjectFolder, SessionFile } from "./projects";
import { runtimeCache } from "./runtime-cache";
import { formatDate } from "./format-date";

interface OpenCodeSessionRow {
  id: string;
  slug: string | null;
  title: string | null;
  time_updated: number;
}

interface OpenCodeProjectRow {
  id: string;
  worktree: string | null;
  time_updated: number;
}

// Ask SQLite for one activity row per project. A global LIMIT before grouping
// hides quiet projects as soon as another project fills the window. With a
// single MAX, SQLite takes `directory` from the row with the latest timestamp.
function projectIndex(db: SqliteReader, projects: OpenCodeProjectRow[]): OpenCodeProjectRow[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const activity = db.query<{ project_id: string; directory: string | null; time_updated: number }>(
    "SELECT project_id, directory, MAX(time_updated) AS time_updated FROM session GROUP BY project_id",
  );
  for (const row of activity) {
    if (!row.project_id) continue;
    const project = byId.get(row.project_id);
    byId.set(row.project_id, {
      id: row.project_id,
      worktree: project?.worktree ?? row.directory,
      time_updated: Math.max(project?.time_updated ?? 0, row.time_updated),
    });
  }
  return Array.from(byId.values());
}

function readProjects(db: SqliteReader): OpenCodeProjectRow[] {
  return db.query("SELECT id, worktree, time_updated FROM project");
}

function sessionFile(row: OpenCodeSessionRow): SessionFile {
  const lastModified = new Date(row.time_updated);
  return {
    name: row.title ?? row.slug ?? row.id,
    path: `opencode://${row.id}`,
    lastModified,
    lastModifiedFormatted: formatDate(lastModified),
    sessionId: row.id,
    cli: "opencode",
  };
}

/**
 * Group sessions by `project_id` and produce one ProjectFolder per project.
 * The folder name is `encodeFolderName(worktree)` (matches every other CLI's
 * URL-slug encoding so the dashboard's `/project/[name]` route resolves), or
 * the project_id when no worktree is recorded. `lastModified` includes both
 * project updates and session activity, including for projects with no sessions.
 */
export async function getOpenCodeProjects(): Promise<ProjectFolder[]> {
  const projects = await withOpenCodeDb((db) => projectIndex(db, readProjects(db)));
  const out: ProjectFolder[] = [];
  for (const p of projects ?? []) {
    const worktree = p.worktree ?? "";
    const name = worktree ? encodeFolderName(worktree) : p.id;
    const lastModified = new Date(p.time_updated);
    out.push({
      name,
      path: worktree,
      isDirectory: true,
      lastModified,
      lastModifiedFormatted: formatDate(lastModified),
      cli: ["opencode"],
    });
  }

  out.sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
  return out;
}

/** Sessions under a given absolute cwd. Used by the project detail page. */
export async function getOpenCodeSessionsForCwd(cwd: string): Promise<SessionFile[]> {
  const sessions = await queryOpenCodeDb<OpenCodeSessionRow>(
    "SELECT id, slug, title, time_updated FROM session WHERE directory = ? ORDER BY time_updated DESC",
    [cwd],
  );
  return (sessions ?? []).map(sessionFile);
}

export interface OpenCodeProjectByName {
  cwd: string | null;
  sessions: SessionFile[];
}

/**
 * Resolve sessions by the dashboard's encoded folder name (e.g.
 * `-home-nivedit-prs-failproofai-266`). We scan all project worktrees and
 * pick the one whose encoded form matches.
 */
export async function getOpenCodeSessionsByEncodedName(name: string): Promise<OpenCodeProjectByName> {
  const result = await withOpenCodeDb((db) => {
    const projects = readProjects(db);
    // Only look at session directories when the project has no worktree row.
    const project = projects.find((p) => p.worktree && encodeFolderName(p.worktree) === name)
      ?? projectIndex(db, projects).find((p) => (p.worktree ? encodeFolderName(p.worktree) : p.id) === name);
    if (!project) return null;
    const rows = db.query<OpenCodeSessionRow>(
      "SELECT id, slug, title, time_updated FROM session WHERE project_id = ? ORDER BY time_updated DESC",
      [project.id],
    );
    return { cwd: project.worktree, sessions: rows.map(sessionFile) };
  });
  return result ?? { cwd: null, sessions: [] };
}

export const getCachedOpenCodeProjects = runtimeCache(getOpenCodeProjects, 30);
export const getCachedOpenCodeSessionsForCwd = runtimeCache(
  (cwd: string) => getOpenCodeSessionsForCwd(cwd),
  30,
  { maxSize: 50 },
);
export const getCachedOpenCodeSessionsByEncodedName = runtimeCache(
  (name: string) => getOpenCodeSessionsByEncodedName(name),
  30,
  { maxSize: 50 },
);
