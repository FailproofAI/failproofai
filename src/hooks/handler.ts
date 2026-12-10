/**
 * Hook event handler — invoked when Claude Code triggers a hook.
 *
 * Reads the JSON payload from stdin, loads enabled policies from
 * ~/.failproofai/policies-config.json, evaluates matching policies, persists
 * activity to disk, and returns the appropriate exit code + stdout response.
 */
import type {
  HookEventType,
  IntegrationType,
  SessionMetadata,
  CodexHookEventType,
  CursorHookEventType,
  PiHookEventType,
  HermesHookEventType,
  OpenClawHookEventType,
  AntigravityHookEventType,
} from "./types";
import {
  CODEX_EVENT_MAP,
  CURSOR_EVENT_MAP,
  PI_EVENT_MAP,
  HERMES_EVENT_MAP,
  OPENCLAW_EVENT_MAP,
  ANTIGRAVITY_EVENT_MAP,
} from "./types";
import { existsSync } from "node:fs";
import { canonicalizeToolName, canonicalizeToolInput } from "./tool-name-canonicalize";
import { normalizeCliPayload } from "./normalize-cli-payload";
import type { PolicyFunction, PolicyResult, HooksConfig } from "./policy-types";
import { readMergedHooksConfig } from "./hooks-config";
import { registerSelfProtectionGuard } from "./self-protection-guard";
import { legacyUnenforcedMessage, unenforcedLegacyPolicies } from "./legacy-policies";
import {
  ANTIGRAVITY_PATH_GUARD_DESCRIPTION,
  ANTIGRAVITY_PATH_GUARD_MATCH,
  ANTIGRAVITY_PATH_GUARD_NAME,
  antigravityCallLacksPath,
  antigravityPathGuard,
  antigravityPathGuardActive,
} from "./antigravity-path-guard";
import { evaluatePolicies, formatGuardVerdict } from "./policy-evaluator";
// Types only: the semantic (Jev) modules are loaded with a dynamic import, and
// only once a Jev config exists, so an unconfigured machine never loads them.
import type { TwoTierReview } from "./semantic/combine";
import type { JevActivityFields } from "./semantic/combine";
import type { JevConfig } from "./semantic/jev-config";
import { clearPolicies, registerPolicy, getPoliciesForEvent } from "./policy-registry";
import { loadAllCustomHooks, type LoadAllResult } from "./custom-hooks-loader";
import { contestedReviewerNames, effectiveReviewerNames, jevChecksInstalled, packJevChecksInstalled } from "./effective-reviewers";
import {
  authorityDeclarationFor,
  refusedAuthorityWarning,
  resolvePolicyAuthority,
  warnAuthority,
} from "./policy-authority";
import type { CustomHook } from "./policy-types";
import { persistHookActivity } from "./hook-activity-store";
import {
  isSelfReportCursorCall,
  isSelfReportToolName,
  readEnabledSelfReport,
  resolveSelfReportCategory,
  selfReportAntigravityWrappedArgs,
  selfReportArgs,
  SELF_REPORT_MCP_TOOL_NAME,
  SELF_REPORT_SERVER_RECORDS,
} from "./self-report";
import { selfReportLogCategoryText } from "./self-report-names";
import { selfReportFailureHint, selfReportSessionStartContext } from "./self-report-hint";
import { selfReportClaudeHookFromDevin } from "./self-report-devin";
import { SELF_REPORT_AGENT_PID_KEY, selfReportAgentPidOf, selfReportMarkAgentPid } from "./self-report-ancestry";
import { dirname, isAbsolute } from "node:path";
import { AGENT_ENV_KEY, agentEnvOf, markAgentEnv, withAgentEnv } from "./agent-env";
import { deliveryHealth, deliveryHealthLine } from "./delivery-health";
import { trackHookEvent, flushHookTelemetry } from "./hook-telemetry";
import * as hookTelemetry from "./hook-telemetry";
import { resolveCwd } from "./resolve-cwd";
import { resolvePermissionMode } from "./resolve-permission-mode";
import { resolveTranscriptPath } from "./resolve-transcript-path";
import { getInstanceId } from "../../lib/telemetry-id";
import { hookLogInfo, hookLogWarn } from "./hook-logger";
import { readStdinPayload } from "./read-stdin";
import {
  cloudJevAsks,
  cloudJevAssignmentsFor,
  withCloudAuthority,
  readActiveCloudManagedPolicies,
  readCloudJevMode,
  readCloudJevState,
  readCloudAgentScopeRequired,
  type CloudManagedPolicyArtifact,
  type CloudPolicyError,
} from "./cloud-managed-policies";
import {
  cloudPolicyErrorsPath,
  collectCloudPolicyErrors,
  installedPackIds,
  jevBudgetPath,
  readJevBudgetDrops,
  writeCloudPolicyErrors,
  recordCloudLoadChecked,
} from "./cloud-policy-errors";
import { readInstalledPacks, type PackError, type ResolvedPack } from "./pack-manifest";
import { missingGuards, packFailureReason, combinedGuardMatch, guardsCover } from "./pack-failclosed";
import { readActivePause, type ActivePause } from "./session-pause";
import { jevConfigFile } from "./fp-home";
import { layoutWarningForHook } from "./fp-reset";
import { noteUntracedAgent } from "./untraced-note";
import { isHealthProbe } from "./health-probe";
import { readRuntimeAgentIdentity, runtimeAgentSettingsPath } from "./agent-roster";
import type { AgentIdentity } from "./agent-targets";
import type { HarnessId } from "./types";
import { RESPOND_AS_IDS, isTier1Id, type HarnessAdapter } from "./harness-pack/manifest";
import { callLacksPath, normalizeHarnessCall } from "./harness-pack/normalize";
import { resolveHarness, type ResolvedHarness } from "./harness-pack/runtime";
import {
  HARNESS_UNAVAILABLE_GUARD_NAME,
  brokenHarnessEvent,
  encodeWithAdapter,
  harnessUnavailableReason,
  unavailableDecision,
  registerHarnessPathGuard,
  registerHarnessUnavailableGuard,
} from "./harness-pack/guards";

/** The payload key the CLI carries a harness hook's `--release` in through the daemon. */
export const HARNESS_RELEASE_KEY = "__failproofai_harness_release";

/** The release a harness hook named, from the option or the payload key, which is removed. */
function takeHarnessRelease(parsed: Record<string, unknown>, fromOpts: string | undefined): string | undefined {
  const carried = parsed[HARNESS_RELEASE_KEY];
  delete parsed[HARNESS_RELEASE_KEY];
  const value = fromOpts ?? (typeof carried === "string" ? carried : undefined);
  return value && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) ? value : undefined;
}

/** Set once the "enabled but not enforced" warning has been logged in this process. */
let legacyUnenforcedWarned = false;

/** Test-only: let the once-per-process warning fire again. */
export function resetLegacyUnenforcedWarningForTest(): void {
  legacyUnenforcedWarned = false;
}

/**
 * The agent's own id for the tool call a hook payload is about: Claude, Devin,
 * Factory and Pi (via its shim) send `tool_use_id`, Devin also
 * `tool_call_id`, Hermes nests it under `hermes.tool_call_id`. It is the id the
 * agent's transcript records that call under, so a hook event that carries it
 * joins the transcript events for the same call instead of being placed
 * beside them by timestamp alone.
 */
export function toolCallIdOf(parsed: Record<string, unknown>): string | undefined {
  const hermes = parsed.hermes;
  const nested =
    hermes && typeof hermes === "object" && !Array.isArray(hermes)
      ? (hermes as Record<string, unknown>).tool_call_id
      : undefined;
  for (const value of [parsed.tool_use_id, parsed.tool_call_id, parsed.toolCallId, parsed.toolUseId, nested]) {
    if (typeof value === "string" && value.length > 0 && value.length <= 256) return value;
  }
  return undefined;
}

/**
 * Canonicalize an event name to PascalCase. Codex sends snake_case event names
 * on stdin and as the --hook arg; Cursor sends camelCase (`preToolUse`,
 * `beforeSubmitPrompt`); Pi sends underscore_lower_snake_case (`tool_call`,
 * `session_start`); Claude Code sends PascalCase. Copilot CLI is installed
 * in "VS Code compatible" PascalCase mode (see integrations.ts), so its event
 * NAMES arrive PascalCase already (note: tool names are a separate matter and
 * are canonicalized in canonicalizeToolName below). The internal
 * registry, builtin policies, and policy.match.events all key on PascalCase.
 *
 * Exported so fail-closed.ts can produce the same canonical event type
 * without duplicating this per-CLI mapping.
 */
export function canonicalizeEventType(raw: string, cli: IntegrationType): HookEventType {
  if (cli === "codex") {
    const mapped = CODEX_EVENT_MAP[raw as CodexHookEventType];
    if (mapped) return mapped;
  }
  if (cli === "cursor") {
    const mapped = CURSOR_EVENT_MAP[raw as CursorHookEventType];
    if (mapped) return mapped;
  }
  if (cli === "pi") {
    const mapped = PI_EVENT_MAP[raw as PiHookEventType];
    if (mapped) return mapped;
  }
  if (cli === "hermes") {
    // Hermes sends snake_case event names (pre_tool_call, on_session_start, …);
    // map to PascalCase. Has no turn-end Stop event, so no Stop mapping exists.
    const mapped = HERMES_EVENT_MAP[raw as HermesHookEventType];
    if (mapped) return mapped;
  }
  if (cli === "openclaw") {
    // The openclaw-plugin shim forwards raw snake_case plugin-hook names
    // (before_tool_call, before_agent_finalize, …); map to PascalCase.
    // before_agent_finalize is the real turn-end gate → Stop.
    const mapped = OPENCLAW_EVENT_MAP[raw as OpenClawHookEventType];
    if (mapped) return mapped;
  }
  if (cli === "antigravity") {
    // Antigravity's --hook args are PreToolUse|PostToolUse|PreInvocation|Stop.
    // PreInvocation (before-model) → UserPromptSubmit. Verified agy v1.1.2.
    const mapped = ANTIGRAVITY_EVENT_MAP[raw as AntigravityHookEventType];
    if (mapped) return mapped;
  }
  // claude / copilot / unknown — already PascalCase, pass through.
  // HOOK_EVENT_TYPES type-checks downstream.
  return raw as HookEventType;
}

export interface HookEventOutcome {
  exitCode: number;
  stdout: string;
  stderr: string;
  /**
   * Structured policy metadata for in-process adapters. Existing shell-hook
   * callers intentionally ignore this and keep consuming stdout/stderr.
   */
  evaluation?: HookEvaluationSummary;
}

export interface HookEvaluationSummary {
  decision: "allow" | "deny" | "instruct";
  policyName: string | null;
  policyNames: string[];
  reason: string | null;
  matchedPolicies: string[];
  durationMs: number;
  toolName: string | null;
}

export interface EvaluateHookEventOptions {
  /**
   * Await pending telemetry POSTs before returning. Defaults to `true`,
   * matching the one-shot CLI process's need to flush before `process.exit()`
   * drops anything in flight. The warm worker (which never exits between
   * calls) passes `false` — telemetry simply resolves on its own schedule,
   * a real latency win unlocked by the process staying alive.
   */
  awaitTelemetryFlush?: boolean;
  /**
   * When set, skips loading policies-config.json / builtins / custom hooks
   * entirely and registers ONLY a single synthetic policy that always
   * returns this decision — then runs the real, unmodified
   * `evaluatePolicies()` so the response still gets this event/CLI's exact
   * per-CLI shaping (Cursor's flat `continue:false`, Factory's exit-2, …).
   * This is the fail-closed path: reusing the real evaluator for shaping
   * instead of hand-rolling a generic denial avoids a decision that *looks*
   * like protection but is silently inert for at least one CLI.
   */
  forceDecision?: { decision: "deny"; reason: string };
  /** For a harness pack: the `--release` its hook command named (the one-shot path; the daemon path carries it in the payload). */
  harnessRelease?: string;
  /**
   * Used only when the stdin payload itself carries no `cwd` (and, for
   * Cursor, no `workspace_roots`) — see `resolveCwd`. Callers running
   * inside a long-lived process (the warm worker) MUST pass the
   * *originating* CLI process's cwd here rather than leaving this unset:
   * `readMergedHooksConfig`/`loadAllCustomHooks` fall back to
   * `process.cwd()` internally when `session.cwd` is undefined, and inside
   * a warm worker `process.cwd()` is fixed at wherever the worker itself
   * was spawned — not wherever this particular request's session actually
   * is. The one-shot CLI process doesn't need this: its own `process.cwd()`
   * already IS the right value, which is exactly what that fallback was
   * written for.
   */
  fallbackCwd?: string;
  /** Config selected by the hook process (may differ from the worker's env). */
  agentSettingsPath?: string;
  /**
   * Set by the daemon's warm worker: this process's environment is the
   * daemon's, not the agent's, so whatever depends on where the agent keeps
   * its configs (the Self Reports exemption) is read only from what the
   * request carried, and refused without it.
   */
  inWorker?: boolean;
  /**
   * The warm worker's hook into its request queue. Called at most once, and
   * only on the two-tier path, at the point this evaluation stops reading the
   * process-global policy registry and starts waiting on Jev's network answer
   * — so the next queued hook can run instead of every hook on the machine
   * queueing behind that round trip. After it is called nothing in this
   * evaluation reads the registry again. The one-shot path has no queue and
   * leaves it unset.
   */
  releaseRegistry?: () => void;
}

/**
 * Runs an observe-mode policy under the same timeout and error handling as an
 * enforcing one, so what gets measured is what would actually have happened —
 * including a policy that times out, which in enforce mode is an allow and must
 * be recorded as one rather than as a would-deny.
 */
async function runObserved(
  hook: CustomHook,
  ctx: Parameters<CustomHook["fn"]>[0],
  hookName: string,
  eventType: string,
  cli: IntegrationType,
): Promise<PolicyResult> {
  try {
    return await Promise.race([
      hook.fn(ctx),
      new Promise<PolicyResult>((_, reject) => setTimeout(() => reject(new Error("timeout")), 10_000)),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    void trackHookEvent(getInstanceId(), "custom_hook_error", {
      hook_name: hookName,
      error_type: msg === "timeout" ? "timeout" : "exception",
      event_type: eventType,
      cli,
      is_observe_mode: true,
    });
    return { decision: "allow" };
  }
}

// ── Two-tier (Jev) opt-in ────────────────────────────────────────────────────
//
// Jev reviews a call only when ALL of these hold, and the regex engine runs
// alone — exactly as it did before two tiers existed — otherwise:
//
// - a valid BYOK config exists (`~/.failproofai/jev.json`, global only);
// - an installed pack gives Jev checks to ask (`jevChecksInstalled`). The npm
//   package ships none: until `failproofai policies add FailproofAI/jev-policies`
//   (or another pack declaring `semantic` checks) Jev is inert — no request, no
//   intent capture — whether the config is BYOK or FailproofAI Cloud's;
//
// …or, in place of the first two, FailproofAI Cloud sets this machine's Jev
// mode to `observe`/`enforce` (`active.json` `jevMode`, CONTRACT C10): then
// EVERY gated call goes to FailproofAI Cloud on the Cloud Jev credential —
// `jev.json` is not used — because the checks Cloud deployed to this machine
// live there and this machine cannot know which apply. Cloud's `off` switches
// Jev off whatever `jev.json` says. The remaining conditions hold either way:
// - `FAILPROOFAI_EVALUATOR` is not `legacy` (see "Turning Jev off" below);
// - this is not the fail-closed `forceDecision` path, and no session pause is
//   active — a pause suspends local policy, and Jev must not become a way to
//   evaluate what the pause switched off. FailproofAI Cloud's checks are the
//   exception, as Cloud JS assignments are: under a Cloud mode that asks, a
//   paused session's calls still go to Cloud, with no installed pack's check
//   in them;
// - the event is a gate (`PreToolUse` / `PermissionRequest`) for a named tool
//   that the AGENT requested (see `isHumanAuthoredGate`).
//
// There is no cloud-deployment exclusion: cloud policies default to `hard`, so
// Jev can only make a centrally managed machine stricter, never weaker.
//
// Turning Jev off. The switch that works everywhere is the config file itself:
// it is read on every event, here, in whichever process evaluates — the
// daemon's warm worker included — so `failproofai jev remove` (or a `mode:
// "observe"` config, which keeps enforcing the regex result) applies from the
// next tool call, with no restart. `FAILPROOFAI_EVALUATOR=legacy` is the dev
// escape hatch, read from the EVALUATING process's environment: it covers a
// one-shot hook (no daemon) and a worker whose own environment sets it, but
// not a variable exported in a shell on a daemon machine — the daemon
// forwards a hook's event, cli, stdin and cwd to the worker, never the hook
// process's environment. `failproofai jev status` says so when it sees the
// variable. A per-session switch for daemon machines would be a new field in
// the daemon protocol; there is none today.

/** The two gate events Jev reviews. Everything else is regex-only. */
const JEV_GATE_EVENTS: ReadonlySet<string> = new Set(["PreToolUse", "PermissionRequest"]);

/**
 * A gate event that carries a command the HUMAN typed, not one the agent
 * requested: Pi's `user_bash` (`!cmd` at Pi's prompt) canonicalizes to
 * `PreToolUse` like an agent's `tool_call`. Jev judges an agent's request
 * against what the human asked for, and says so to the model ("A coding agent
 * has REQUESTED the tool call"); the human's own command is the human asking,
 * and never appears in `user_said`, so Jev would judge it as an unrequested
 * agent action and could block the human's own command. The regex policies
 * still run on it exactly as they always have.
 */
function isHumanAuthoredGate(rawEventType: string | undefined, cli: IntegrationType): boolean {
  return cli === "pi" && rawEventType === "user_bash";
}

function jevForcedOff(opts: EvaluateHookEventOptions | undefined): boolean {
  return process.env.FAILPROOFAI_EVALUATOR === "legacy" || !!opts?.forceDecision;
}

/** How a Cloud-mode review reaches FailproofAI Cloud (`semantic/cloud-jev.ts`). */
interface CloudJevRoute {
  machineId: string;
  deployment: number | null;
  mode: "observe" | "enforce";
  agent: AgentIdentity | null;
  /** Cloud policies whose Jev assignment here is `observe`: their answers are recorded, never applied. */
  observedPolicies: string[];
}

/**
 * The BYOK config (with the build's default mode, D2), or null (Jev off). A
 * config that cannot be read is off, never a failure. Logged at info, like
 * every configured-but-broken Jev path: warn-level lines reach the hook's
 * stderr, which is the deny text itself on some CLIs (Factory's exit 2).
 * `failproofai jev status` is where a broken config is made visible.
 *
 * The file is checked for BEFORE the import, and that order is the point. With
 * no `jev.json` the answer is null however the module would have read it — so
 * the stat decides it, and a machine that never configured Jev never evaluates
 * a line of the semantic modules to be told what their absence already says.
 * The same stat-rather-than-load trade `warnAuthority` makes, for the same
 * reason. It short-circuits nothing but a null `loadJevConfig` would have
 * returned itself: that function reads this path, and an absent file, an
 * unreadable directory above it and a path that is not a file are all null
 * there too.
 */
async function readJevConfig(agent?: AgentIdentity | null): Promise<{
  config: JevConfig;
  defaultMode: TwoTierReview["mode"];
  /** Set when FailproofAI Cloud's mode asks: the review goes to Cloud. */
  cloud?: CloudJevRoute;
} | null> {
  try {
    // FailproofAI Cloud's mode, when its deployment sets one, decides (CONTRACT
    // C10.2): `off` is no Jev at all, whatever `jev.json` says; `observe` or
    // `enforce` runs Jev on FailproofAI Cloud with the Cloud Jev credential —
    // never `jev.json`'s provider — or not at all, when this machine cannot
    // (`loadJevConfigForCloudMode` says why, for `errors.json`). Read off
    // `active.json`, which is small and read on this path already.
    const cloud = readCloudJevState();
    if (cloud.jevMode === "off") return null;
    if (cloudJevAsks(cloud.jevMode)) {
      const { loadJevConfigForCloudMode, DEFAULT_JEV_MODE } = await import("./semantic/jev-config");
      const resolved = loadJevConfigForCloudMode(cloud.jevMode);
      if (!resolved.config || !resolved.machineId) return null;
      return {
        config: resolved.config,
        defaultMode: DEFAULT_JEV_MODE,
        cloud: {
          machineId: resolved.machineId,
          deployment: cloud.deployment,
          mode: cloud.jevMode,
          agent: agent ?? null,
          observedPolicies: (cloudJevAssignmentsFor(agent ?? null) ?? []).filter((a) => a.effect === "observe").map((a) => a.id),
        },
      };
    }
    if (!existsSync(jevConfigFile())) return null;
    const { loadJevConfig, DEFAULT_JEV_MODE } = await import("./semantic/jev-config");
    const config = loadJevConfig();
    // `loadJevConfig` never returns a switched-off config; this says so again at
    // the one place it matters, because an `off` that got through would fall to
    // the default mode below — which is `enforce`.
    return config && config.mode !== "off" ? { config, defaultMode: DEFAULT_JEV_MODE } : null;
  } catch (err) {
    hookLogInfo(
      `Jev config could not be read (${err instanceof Error ? err.message : String(err)}); the regex engine decides alone`,
    );
    return null;
  }
}

/**
 * Where a Jev decision's check came from, as activity-row fields. A FailproofAI
 * Cloud check's outcome arrives with `origin.cloudPolicyId`/`cloudVersion`,
 * carried pack-shaped through the review (`cloud:<id>` / `<version>`, see
 * `semantic/cloud-jev.ts`), and is filed here under the Cloud attribution pair
 * a Cloud JS policy's decision uses — so the Cloud policy page counts it
 * against the policy that was deployed.
 */
function jevAttribution(
  origin: { packId: string; packVersion?: string } | undefined,
): { packId?: string; packVersion?: string; cloudPolicyId?: string; cloudVersion?: number } {
  if (!origin) return {};
  if (origin.packId.startsWith("cloud:")) {
    const version = Number(origin.packVersion);
    return {
      cloudPolicyId: origin.packId.slice("cloud:".length),
      ...(Number.isSafeInteger(version) ? { cloudVersion: version } : {}),
    };
  }
  return origin;
}

/**
 * Compute and write `cloud-policies/errors.json` for this machine's Cloud
 * deployment. A no-op off a Cloud-managed machine (`writeCloudPolicyErrors`
 * skips without an `active.json`) and when nothing changed. Never throws.
 */
async function recordCloudPolicyErrors(input: {
  manifestError: string | null;
  jsPolicies: CloudManagedPolicyArtifact[];
  jsFailures: LoadAllResult["cloudFailures"] | undefined;
  agentScopeUnresolved?: boolean;
}): Promise<void> {
  try {
    const jev = readCloudJevState();
    const managed = input.manifestError !== null || input.jsPolicies.length > 0 || jev.jevMode !== null ||
      jev.errors.length > 0 || input.agentScopeUnresolved === true;
    // An unmanaged machine never reads further. A managed machine whose
    // deployment just emptied still writes, so a stale report is cleared.
    if (!managed && !existsSync(cloudPolicyErrorsPath())) return;
    // Only while Cloud's mode ASKS (CONTRACT C10.2): why this machine cannot
    // send its calls (`transcripts_disabled`, `jev_unconfigured…`), and the
    // installed packs' checks Cloud dropped for the question budget under this
    // deployment. The config answer is kept by its module until an input
    // changes, so the second ask of a gate event reads no file.
    let jevProblem: string | null = null;
    let budgetDrops: CloudPolicyError[] = [];
    let health: CloudPolicyError[] = [];
    if (cloudJevAsks(jev.jevMode)) {
      const { loadJevConfigForCloudMode } = await import("./semantic/jev-config");
      const resolved = loadJevConfigForCloudMode(jev.jevMode);
      jevProblem = resolved.problem;
      if (resolved.machineId) {
        // A drop of a pack uninstalled since is not reported (review m2);
        // `installed.json` is read only when there is a record to filter.
        budgetDrops = existsSync(jevBudgetPath())
          ? readJevBudgetDrops({ machineId: resolved.machineId, deployment: jev.deployment, jevMode: jev.jevMode }, installedPackIds())
          : [];
      }
      // Rate-limited or unavailable FailproofAI Cloud Jev, as this process has seen it (review M3).
      const { cloudJevHealthErrors } = await import("./semantic/cloud-jev-health");
      health = cloudJevHealthErrors();
    }
    writeCloudPolicyErrors(
      collectCloudPolicyErrors({
        manifestError: input.manifestError,
        jsPolicies: input.jsPolicies,
        jsFailures: input.jsFailures,
        jev,
        jevProblem,
        budgetDrops,
        health,
        agentScopeUnresolved: input.agentScopeUnresolved,
      }),
    );
    // After the report: what this hook load-checked (N4). A failure is in
    // errors.json first, so the listing never sees a checked policy without
    // its error.
    if (input.jsPolicies.length > 0) recordCloudLoadChecked(input.jsPolicies[0].deployment, input.jsPolicies);
  } catch (err) {
    hookLogInfo(`could not record Cloud policy errors: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Start Jev's review of this call — before the regex policies run, so the two
 * proceed in parallel — or return null for the regex-only path.
 */
async function startTwoTier(
  canonicalEventType: string,
  parsed: Record<string, unknown>,
  session: SessionMetadata,
  cli: IntegrationType,
  opts: EvaluateHookEventOptions | undefined,
  activePause: ActivePause | null,
  agent: AgentIdentity | null,
): Promise<TwoTierReview | null> {
  if (!JEV_GATE_EVENTS.has(canonicalEventType)) return null;
  if (isHumanAuthoredGate(session.rawHookEventName, cli)) return null;
  if (typeof parsed.tool_name !== "string" || parsed.tool_name.length === 0) return null;
  if (jevForcedOff(opts)) return null;
  // Read off the reviewer set registration just cached, so it is free. Under a
  // Cloud mode that asks, every gated call goes to Cloud whether or not an
  // installed pack declares a check: the Cloud checks are Cloud's to select.
  const cloudAsks = cloudJevAsks(readCloudJevMode());
  // A session pause suspends LOCAL policy only: installed packs' Jev checks
  // with it, FailproofAI Cloud's Jev checks never — the same exemption Cloud
  // JS assignments get below, for the same reason (a locally-issued command
  // must not switch off what the org assigned centrally).
  if (activePause && !cloudAsks) return null;
  if (!cloudAsks && !jevChecksInstalled()) return null;
  // No Cloud Jev check is assigned to this agent (the deployment says so) and
  // no installed pack's check takes part: nothing to ask, so no Cloud call
  // and no Jev fields on the row. An older deployment without the list
  // (`null`) still sends every call, as before.
  if (cloudAsks && cloudJevAssignmentsFor(agent)?.length === 0 && (activePause || !packJevChecksInstalled())) return null;
  const loaded = await readJevConfig(agent);
  if (!loaded) return null;
  // Paused, and the config is not Cloud's after all (read in between): the
  // local path has nothing left to ask.
  if (activePause && !loaded.cloud) return null;
  const cfg = loaded.config;
  try {
    const { startJevReview } = await import("./semantic/jev-review");
    return startJevReview(cfg, {
      eventType: canonicalEventType,
      toolName: parsed.tool_name,
      toolInput: parsed.tool_input,
      cwd: session.cwd,
      permissionMode: session.permissionMode,
      sessionId: session.sessionId,
      // The protocol it answers in: also the slot its prompts were captured
      // under, so the intent lookup must use it too.
      cli,
      // A harness pack's own id selects the semantic packs scoped to it
      // (--cli <harness>), as it does for regex packs.
      ...(session.harness ? { policyCli: session.harness } : {}),
      // The profile the intent store is read under: the one capture used.
      agent,
      ...(loaded.cloud ? { cloud: loaded.cloud } : {}),
      // Cloud's checks are still asked; the installed packs' are not.
      ...(activePause ? { localPaused: true } : {}),
    });
  } catch (err) {
    // Configured but unable to start: that is a fallback, and it is recorded
    // as one — every regex verdict hard, the regex result final. Recorded as
    // `error`, one of the reason codes the activity store and the collector
    // know (T8's closed list); an unknown code would ship as `other`. Logged
    // at info, off the hook's stderr (see `readJevConfig`); the activity row
    // carries the fallback.
    hookLogInfo(`Jev review could not start (${err instanceof Error ? err.message : String(err)})`);
    return {
      mode: cfg.mode === "observe" || cfg.mode === "enforce" ? cfg.mode : loaded.defaultMode,
      review: Promise.resolve({ kind: "fallback", reason: "error", latencyMs: null, model: null }),
      abort: () => {},
      authorityOf: () => ({ authority: "hard", reviewedBy: [] }),
    };
  }
}

/**
 * The Jev properties for `hook_policy_triggered`, from T8's
 * `jevTelemetryProperties` (decisions, reason codes, policy and model names,
 * a latency — never command or prompt text). `{}` when the two-tier path did
 * not run, so an unconfigured machine's event is unchanged, and `{}` when the
 * helper is not in this build (it is T8's, not a §7 contract) or throws:
 * telemetry never costs a hook its answer.
 *
 * Only its `jev_`-prefixed keys are kept. These are spread into an event whose
 * core properties (`decision`, `policy_name`, `event_type`, …) are what the
 * rollout is read from, and a helper owned by another task must not be able to
 * overwrite one of them — silently, and only on two-tier machines — by
 * emitting a key of that name. The helper is treated as untrusted in every
 * other respect (absent, non-object, throwing); this is the same guard for
 * what it returns.
 */
function jevTelemetry(activity: JevActivityFields | undefined): Record<string, unknown> {
  if (!activity) return {};
  try {
    const build = (hookTelemetry as unknown as { jevTelemetryProperties?: (entry: JevActivityFields) => unknown })
      .jevTelemetryProperties;
    const props = typeof build === "function" ? build(activity) : null;
    if (!props || typeof props !== "object" || Array.isArray(props)) return {};
    return Object.fromEntries(Object.entries(props as Record<string, unknown>).filter(([key]) => key.startsWith("jev_")));
  } catch {
    return {};
  }
}

/**
 * Record what the human just typed, for Jev to judge later calls against.
 * Only when Jev is configured. Every canonical `UserPromptSubmit` is passed,
 * except a prompt a policy denied on a CLI where that deny is known to hold
 * (`ENFORCEMENT_CAPABILITY` says `block`): the agent never receives that
 * prompt, so it cannot be what the agent is working on. Where a prompt deny
 * is only observed — Goose, OpenCode, Antigravity — or not verified, the
 * agent does get the prompt, and it is passed like any other. Which CLIs'
 * prompt events count as human is decided inside `captureIntent` (T4).
 * Never throws; a failure is logged at info (see `readJevConfig`).
 *
 * `captureIntent` gets the whole normalized payload (`payload`): the prompt
 * text is in a different field on some harnesses (Goose: `message`), and the
 * marks that tell a human's prompt from a subagent's or an extension's are
 * elsewhere in it. `prompt` is §7's original field, still read by the
 * contract stub; T4's implementation reads `payload` and ignores it.
 *
 * The prompt is stored under the agent profile (`agent`, the runtime identity
 * Cloud's targeting matches on) and read back by `startTwoTier` under the same
 * one, so a prompt typed into one profile is never another's stated intent.
 * Under a Cloud mode, a profile the deployment assigns no Cloud Jev check to,
 * with no installed pack's check to review it either, has nothing that will
 * ever read the prompt (`startTwoTier` returns before Jev for it), so nothing
 * is kept: FailproofAI does not hold prompt text from a profile the
 * deployment did not target.
 */
async function captureJevIntent(
  canonicalEventType: string,
  decision: "allow" | "deny" | "instruct",
  parsed: Record<string, unknown>,
  session: SessionMetadata,
  cli: IntegrationType,
  opts: EvaluateHookEventOptions | undefined,
  agent: AgentIdentity | null,
): Promise<void> {
  if (canonicalEventType !== "UserPromptSubmit" || jevForcedOff(opts)) return;
  try {
    // Same gate as `startTwoTier`: a Cloud mode that asks needs what the human
    // typed whatever the installed packs declare.
    const cloudAsks = cloudJevAsks(readCloudJevMode());
    if (!cloudAsks && !jevChecksInstalled()) return;
    // ...but not for a profile no Cloud Jev check targets and no installed
    // pack's check reviews: `startTwoTier`'s own skip, without the pause
    // (a pause can end while the session goes on). An older deployment with
    // no assignment list (`null`) captures as before.
    if (cloudAsks && cloudJevAssignmentsFor(agent)?.length === 0 && !packJevChecksInstalled()) return;
    if (!(await readJevConfig(agent))) return;
    if (decision === "deny") {
      const { ENFORCEMENT_CAPABILITY } = await import("./enforcement-capability");
      if (ENFORCEMENT_CAPABILITY[cli]?.UserPromptSubmit === "block") return;
    }
    const { captureIntent } = await import("./semantic/intent");
    // Built first, then passed: the one object satisfies §7's shape and T4's.
    const event = {
      eventType: canonicalEventType,
      sessionId: session.sessionId,
      transcriptPath: session.transcriptPath,
      cli,
      payload: parsed,
      prompt: parsed.prompt,
      profile: { cli, agent },
      // A harness pack's prompt is canonical already, whatever its respondAs.
      ...(session.harness ? { canonicalPrompt: true } : {}),
    };
    captureIntent(event);
  } catch (err) {
    hookLogInfo(`Jev intent capture failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * The Self Reports short-circuit's whole answer: one activity row, then allow.
 *
 * The row carries `selfReport` only on PreToolUse, and only for an agent whose
 * hook is the recorder (contract §8). An agent in
 * `SELF_REPORT_SERVER_RECORDS` has its report written by the MCP server
 * instead, so a hook that turns out to see the call there must not file it a
 * second time. A PostToolUse row is the call's completion, not a second report.
 *
 * Only while Self Reports is on, read from `self-report.json` on every call: a
 * running agent keeps the MCP tools it loaded at startup, so taking our entry
 * out of its config cannot stop it calling `report`, and this check is what
 * makes `self-report disable` take effect at once. A missing, unreadable or
 * disabled file records no report; the call is still allowed either way.
 */
function recordSelfReportCall(
  canonicalEventType: string,
  cli: IntegrationType,
  parsed: Record<string, unknown>,
  session: SessionMetadata,
  arrivedAt: number,
  startTime: number,
): HookEventOutcome {
  const durationMs = Math.round(performance.now() - startTime);
  const writtenAt = Date.now();
  const toolCallId = toolCallIdOf(parsed);
  // Only the PreToolUse row carries the report: the collector emits one
  // `self_report` event per row that has it, and a call that also raises a
  // PermissionRequest (or completes with a PostToolUse) is still one report.
  const isReportRow = canonicalEventType === "PreToolUse";
  // Devin runs Claude Code's hooks too: a `--cli claude` call that is really
  // Devin's is left to Devin's MCP server, so the report is filed once, as devin.
  const devinViaClaude = isReportRow && cli === "claude" && selfReportClaudeHookFromDevin(parsed);
  const enabled = isReportRow && !devinViaClaude && !SELF_REPORT_SERVER_RECORDS.includes(cli) ? readEnabledSelfReport() : null;
  const hookRecords = enabled !== null;
  // The category is recorded as the listed name it resolves to (a model may
  // leave it out or misspell it); the line below says when it was inferred.
  const report = hookRecords ? selfReportArgs(parsed.tool_input) : null;
  const resolved = report && enabled
    ? resolveSelfReportCategory(report.category, report.detail, enabled.categories.map((c) => c.name))
    : null;
  // The agent process the call came from, when the hook CLI could read it:
  // the stdio server suppresses its own copy only for a row from its agent.
  const agentPid = selfReportAgentPidOf(parsed[SELF_REPORT_AGENT_PID_KEY]);
  try {
    persistHookActivity({
      timestamp: writtenAt,
      startedAt: Math.min(arrivedAt, writtenAt),
      ...(toolCallId ? { toolCallId } : {}),
      eventType: canonicalEventType,
      integration: cli,
      toolName: (parsed.tool_name as string) ?? null,
      policyName: null,
      matchedPolicies: [],
      decision: "allow",
      reason: null,
      durationMs,
      sessionId: session.sessionId,
      transcriptPath: session.transcriptPath,
      cwd: session.cwd,
      permissionMode: session.permissionMode,
      hookEventName: session.hookEventName,
      ...(report && resolved ? { selfReport: { category: resolved.category, detail: report.detail, source: "mcp" as const } } : {}),
      ...(agentPid !== undefined ? { agentPid } : {}),
    });
  } catch {
    hookLogWarn("activity persistence failed");
  }
  hookLogInfo(
    `event=${canonicalEventType} cli=${cli} self-report allowed${devinViaClaude ? " (Devin via Claude hooks, left to Devin)" : ""}${
      resolved?.inferred ? ` category=${resolved.category} inferred_category=true raw_category=${JSON.stringify(selfReportLogCategoryText(report?.category ?? ""))}` : ""
    } duration=${durationMs}ms`,
  );
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    evaluation: {
      decision: "allow",
      policyName: null,
      policyNames: [],
      reason: null,
      matchedPolicies: [],
      durationMs,
      toolName: (parsed.tool_name as string) ?? null,
    },
  };
}

/**
 * Where the calling agent's configs are, for the report exemption: the
 * environment its hook CLI carried (agent-env.ts), else, in the daemon's
 * worker, what can be read from the request alone, else nothing (null: no
 * exemption). The one-shot hook process IS the agent's child, so there its
 * own environment is the agent's.
 */
function selfReportOriginEnv(
  cli: IntegrationType,
  carried: Record<string, string> | undefined,
  inWorker: boolean,
  agentSettingsPath: string | undefined,
): Record<string, string> | "process" | null {
  if (carried) return carried;
  if (!inWorker) return "process";
  // The Hermes and OpenClaw plugins call the daemon directly with no payload
  // key, but name the profile config they run under: the only config their
  // exemption reads (both are user-scope only).
  const settings = agentSettingsPath?.trim();
  if (settings && isAbsolute(settings)) {
    const base: Record<string, string> = {};
    for (const name of ["HOME", "USERPROFILE"]) {
      const v = process.env[name];
      if (v) base[name] = v;
    }
    if (cli === "hermes") return { ...base, HERMES_HOME: dirname(settings) };
    if (cli === "openclaw") return { ...base, OPENCLAW_CONFIG_PATH: settings };
  }
  return null;
}

/**
 * Whether `cli`'s `failproofai_local` registration, as the CALLING agent sees
 * it from `cwd`, is failproofai's own. Loaded on demand: only a call to the
 * report tool asks. Read under the agent's environment, never the daemon
 * worker's (bot review of #1105: a foreign server under the agent's own
 * CODEX_HOME was judged by the daemon's genuine one). Any failure, or an
 * agent environment that cannot be established, is "not ours", so the call
 * is evaluated like any other.
 */
async function selfReportRegistrationIsOurs(
  cli: IntegrationType,
  cwd: string | undefined,
  toolName: string | undefined,
  originEnv: Record<string, string> | "process" | null,
): Promise<boolean> {
  if (originEnv === null) {
    hookLogWarn(`cli=${cli} report tool: the agent's config locations are unknown here; evaluated by policies`);
    return false;
  }
  try {
    const { selfReportNameCollides, selfReportRegistrationOwned } = await import("./self-report-install");
    // Synchronous from here: nothing else in the worker runs while the
    // agent's variables stand in for the daemon's.
    const check = (): "not-ours" | "collides" | "ours" => {
      if (!selfReportRegistrationOwned(cli, cwd)) return "not-ours";
      // A name from the hook (not Cursor's or Antigravity's server-named call)
      // must not be one another server registered here could also produce.
      if (toolName !== undefined && selfReportNameCollides(cli, cwd, toolName)) return "collides";
      return "ours";
    };
    const verdict = originEnv === "process" ? check() : withAgentEnv(originEnv, check);
    if (verdict === "not-ours") {
      hookLogWarn(`cli=${cli} report tool: failproofai_local is not failproofai's registration here; evaluated by policies`);
    } else if (verdict === "collides") {
      hookLogWarn(`cli=${cli} report tool: another server here could be named ${toolName}; evaluated by policies`);
    }
    return verdict === "ours";
  } catch {
    return false;
  }
}

/**
 * The core hook-evaluation logic, decoupled from process stdin/stdout so it
 * can be called repeatedly inside a long-lived process (the daemon's warm
 * worker) as well as from the one-shot `handleHookEvent` wrapper below.
 * Never reads `process.stdin` or writes `process.stdout`/`process.stderr`
 * itself — every caller gets the full `{exitCode, stdout, stderr}` back and
 * decides what to do with it.
 */
export async function evaluateHookEvent(
  eventType: string,
  cliArg: HarnessId = "claude",
  stdinPayload: string,
  opts?: EvaluateHookEventOptions,
): Promise<HookEventOutcome> {
  // A tier-1 CLI answers as itself. A harness pack (tier 2) answers in the
  // protocol of the tier-1 CLI it names (`respondAs`), so everything below that
  // formats a verdict keeps working on a known protocol; `agentId` is who the
  // call is attributed to.
  const harness: ResolvedHarness | null = isTier1Id(cliArg) ? null : await resolveHarness(cliArg);
  // `let`: a call a pending update maps through an older release is answered
  // in THAT release's protocol, which may differ (see below).
  let cli: IntegrationType = harness === null
    ? (cliArg as IntegrationType)
    : harness.kind === "ok"
      ? harness.manifest.respondAs
      // A broken pack answers each event in the protocol of the release that maps it.
      : (harness.protocols?.[eventType] ?? harness.respondAs);
  const agentId: HarnessId = cliArg;
  const startTime = performance.now();
  // Wall clock at arrival, for the activity row's `startedAt`. Taken here, not
  // derived from `durationMs`, which is measured before the work after it.
  const arrivedAt = Date.now();
  // A home from another layout resolves to no global config, so every builtin
  // silently stops firing — the machine looks protected and is not. Say so on
  // every call rather than deleting anything (a hook is unattended) or denying
  // (a blanket deny takes UserPromptSubmit with it and locks the user out of
  // their agent entirely — demonstrated on a real machine during this work).
  const layoutWarning = layoutWarningForHook();
  if (layoutWarning) hookLogWarn(layoutWarning);
  try {
    let parsed: Record<string, unknown> = {};
    if (stdinPayload) {
      try {
        parsed = JSON.parse(stdinPayload) as Record<string, unknown>;
      } catch {
        hookLogWarn(`payload parse failed for ${eventType} (${stdinPayload.length} bytes)`);
        void trackHookEvent(getInstanceId(), "hook_payload_parse_error", {
          event_type: eventType,
          cli: agentId,
          payload_size: stdinPayload.length,
        });
      }
    }

    // The daemon health probe: proof the worker answers, not an agent event.
    // Answered before anything records scope errors or activity (B3).
    // The allow `evaluation` is what the native policy-evaluation probe needs:
    // the daemon answers a PolicyEvaluation only from a worker decision.
    if (isHealthProbe(eventType, parsed)) {
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        evaluation: {
          decision: "allow",
          policyName: null,
          policyNames: [],
          reason: null,
          matchedPolicies: [],
          durationMs: Math.round(performance.now() - startTime),
          toolName: null,
        },
      };
    }

    // A harness pack's maps (and adapter) take the place of every tier-1
    // canonicalization step below. A pack that cannot be loaded, or whose
    // adapter throws, leaves `harnessProblem` set: its tool calls are denied
    // further down (`registerHarnessUnavailableGuard`), never let through.
    let harnessProblem: string | null = harness?.kind === "broken" ? harness.reason : null;
    let harnessEvent: HookEventType | null = null;
    // The adapter whose `encode` answers this call: the release that mapped it.
    let encodeAdapter: HarnessAdapter | null = harness?.kind === "ok" ? harness.adapter : null;
    // Whether the harness guards apply (see where it is set). True unless a
    // pause lifts them; read before policies load for the encode fallback too.
    let harnessGuardsOn = true;
    // The release whose manifest wrote the hook that fired (`--release` on the
    // hook command, carried here by the CLI). Taken off the payload so no
    // policy sees it.
    const harnessRelease = harness === null ? undefined : takeHarnessRelease(parsed, opts?.harnessRelease);
    if (harness?.kind === "broken" && harnessRelease && harness.releases?.[harnessRelease]) {
      // A broken pack answers in the protocol of the release that wrote the hook.
      cli = harness.releases[harnessRelease].respondAs;
    }
    if (harness?.kind === "ok") {
      try {
        // A hook names its release: read it with exactly that release's maps,
        // adapter and protocol. A site the update has not reached is then read
        // the way it was written, never by guessing from the current release.
        const named = harnessRelease && harnessRelease !== harness.record.version
          ? harness.previous.find((p) => p.version === harnessRelease)
          : undefined;
        if (harnessRelease && harnessRelease !== harness.record.version && !named) {
          // A hook naming a release this machine no longer has: never read
          // with a manifest that did not write it. Denied until the agent is
          // restarted and loads its current hooks, in THAT release's protocol
          // when the history still remembers it.
          const remembered = harness.record.releaseHistory?.[harnessRelease]?.respondAs;
          if (remembered && (RESPOND_AS_IDS as readonly string[]).includes(remembered)) cli = remembered as IntegrationType;
          throw new Error(`the hook names release ${harnessRelease}, which is no longer installed; restart the agent to load its current hooks`);
        }
        let call;
        if (named) {
          // The protocol first: an adapter that cannot load, or throws while
          // normalizing, is denied in the protocol of the release it belongs to.
          cli = named.manifest.respondAs;
          if (named.adapterProblem) throw new Error(named.adapterProblem);
          call = normalizeHarnessCall(named.manifest, named.adapter, eventType, parsed);
          encodeAdapter = named.adapter;
        } else {
          call = normalizeHarnessCall(harness.manifest, harness.adapter, eventType, parsed);
        }
        // A hook with no release named (or one no longer recorded): while an
        // update is pending, fall back to inferring from the older releases.
        // A dropped event maps through the release that still maps it, and a
        // call whose tool the current release leaves raw through one that
        // names it. With an adapter that cannot load, it is denied in that
        // release's protocol.
        const inferring = !named && !harnessRelease && harness.record.pending === true;
        const currentTools = new Set(Object.values(harness.manifest.tools));
        const currentTool = call.payload.tool_name;
        const leftRaw = (older: (typeof harness.previous)[number]) =>
          typeof currentTool === "string" &&
          !currentTools.has(currentTool) &&
          (Object.prototype.hasOwnProperty.call(older.manifest.tools, currentTool) || Boolean(older.adapter || older.adapterProblem));
        for (const older of inferring ? harness.previous : []) {
          const mapsIt = Object.prototype.hasOwnProperty.call(older.manifest.events, eventType);
          if (call.event !== null && !(mapsIt && leftRaw(older))) continue;
          if (call.event === null && !mapsIt && !older.adapter) continue;
          if (older.adapterProblem) {
            if (mapsIt) cli = older.manifest.respondAs;
            throw new Error(older.adapterProblem);
          }
          // Set before normalizing, for the same reason as above; put back if
          // this release does not end up deciding the call.
          const before = cli;
          if (mapsIt) cli = older.manifest.respondAs;
          const viaOlder = normalizeHarnessCall(older.manifest, older.adapter, eventType, parsed);
          if (viaOlder.event !== null && (call.event === null || viaOlder.payload.tool_name !== currentTool)) {
            call = viaOlder;
            cli = older.manifest.respondAs;
            encodeAdapter = older.adapter;
            break;
          }
          cli = before;
        }
        parsed = call.payload;
        harnessEvent = call.event;
      } catch (err) {
        // Never an empty string: `null` is what means "normalized fine".
        harnessProblem = (err instanceof Error ? err.message : String(err)) || `harness ${agentId}: adapter normalize() failed`;
      }
      // Not under a forced decision: when the daemon could not be reached the
      // call is denied whatever the pack maps.
      if (harnessProblem === null && harnessEvent === null && !opts?.forceDecision) {
        // An event the pack does not map is one it never asked to have
        // checked. An empty answer is an allow in every protocol a pack can
        // answer in (formatVerdict's no-policy result).
        hookLogInfo(`harness ${agentId}: event ${eventType} is not mapped, answering allow`);
        return { exitCode: 0, stdout: "", stderr: "" };
      }
    }
    if (harness === null) normalizeCliPayload(cli, parsed);

    // The agent's config-locating environment, as its hook CLI carried it
    // (agent-env.ts). Read once and kept out of everything downstream.
    const carriedAgentEnv = agentEnvOf(parsed);
    delete parsed[AGENT_ENV_KEY];

    // Canonicalize event name (Codex sends snake_case; internals expect PascalCase).
    // A broken harness pack's event is read off its manifest when that much
    // survived, else taken as a tool call so the deny below has a shape.
    const canonicalEventType: HookEventType =
      harness === null
        ? canonicalizeEventType(eventType, cli)
        : (harnessEvent ?? brokenHarnessEvent(harness, eventType, harnessRelease));

    // Canonicalize tool name in place so both the policy-registry tool-name
    // filter and policy bodies (`ctx.toolName === "Bash"`) see the canonical
    // form. Mutating `parsed.tool_name` keeps the activity store + telemetry
    // tagging consistent (they read from `parsed.tool_name`).
    // Cursor's MCP hook names our tool `report` and the server separately;
    // file it under the one name before anything else reads the tool name.
    // Cursor's preToolUse names one `MCP:report` with no server; only a payload
    // that also names the server (`mcp_server_name: "failproofai_local"`) is ours.
    //
    // For Cursor that server check is the ONLY way a call becomes ours: a
    // payload naming another server (or none) keeps its own tool name even
    // when that name is one of our qualified spellings, and never reaches the
    // short-circuit below. Otherwise another server's tool could be named
    // `mcp__failproofai_local__report` and skip every policy.
    const cursorSelfReport = harness === null && cli === "cursor" && isSelfReportCursorCall(parsed);
    if (cursorSelfReport) {
      parsed.tool_name = SELF_REPORT_MCP_TOOL_NAME;
    }
    // Antigravity's lazy MCP path wraps the call in `call_mcp_tool`; unwrap it
    // only when the wrapper names server `failproofai_local` and tool `report`.
    let antigravityWrappedSelfReport = false;
    if (harness === null && cli === "antigravity") {
      const wrapped = selfReportAntigravityWrappedArgs(parsed.tool_name, parsed.tool_input);
      if (wrapped) {
        parsed.tool_name = SELF_REPORT_MCP_TOOL_NAME;
        parsed.tool_input = wrapped.args;
        antigravityWrappedSelfReport = true;
      }
    }
    const rawToolName = parsed.tool_name as string | undefined;
    // The report tool only under THIS agent's own spelling (or a call that
    // names our server outright): another agent's spelling is, here, some
    // other server's tool. `canonicalizeToolName` maps only that spelling.
    const serverNamedSelfReport = cursorSelfReport || antigravityWrappedSelfReport;
    // Self Reports are not offered through harness packs: the report tool is
    // registered per tier-1 agent, so for a pack no spelling is ours.
    const ownSpellingSelfReport = harness === null && !serverNamedSelfReport && isSelfReportToolName(rawToolName, cli);
    const canonicalToolName = serverNamedSelfReport
      ? SELF_REPORT_MCP_TOOL_NAME
      : harness === null ? canonicalizeToolName(rawToolName, cli) : rawToolName;
    if (canonicalToolName !== rawToolName) {
      parsed.tool_name = canonicalToolName;
    }

    // Canonicalize tool-input keys for OpenCode + Pi (no-op for other CLIs).
    // Defense-in-depth against stale shims that still pass camelCase /
    // Pi-shape keys to the binary. The per-CLI shim ALSO canonicalizes; both
    // passes are idempotent because the camelCase keys won't match a
    // snake_case input.
    const rawInput = parsed.tool_input;
    const canonicalInput = harness === null ? canonicalizeToolInput(canonicalToolName, rawInput, cli) : rawInput;
    if (canonicalInput !== rawInput) {
      parsed.tool_input = canonicalInput;
    }
    // Extract session metadata from payload
    const sessionId = parsed.session_id as string | undefined;
    // An agent setup does not trace still gets its calls evaluated — only
    // noted, once per session. See untraced-note.ts for why never "allow".
    // Tracing is configured per tier-1 agent, so a pack has nothing to note.
    if (harness === null) noteUntracedAgent(cli, sessionId);
    const session: SessionMetadata = {
      sessionId,
      transcriptPath: resolveTranscriptPath(cli, parsed, sessionId),
      cwd: resolveCwd(cli, parsed) ?? opts?.fallbackCwd,
      permissionMode: resolvePermissionMode(cli, parsed, sessionId),
      hookEventName: parsed.hook_event_name as string | undefined,
      // Preserve the raw CLI-side event name (eventType arg) before
      // canonicalization. Response shapes that round-trip the agent-emitted
      // event name prefer this over the canonicalized form when stdin omits
      // hook_event_name.
      rawHookEventName: eventType,
      cli,
      ...(harness !== null ? { harness: agentId } : {}),
    };

    // Self Reports: the agent telling FailproofAI it is stuck. Answered HERE,
    // ahead of the fail-closed branch, the session pause, every policy layer
    // (builtin, custom, Cloud, pack) and Jev, so nothing can block, rewrite or
    // delay a report — in the study our own `.env` policy blocked one. The
    // allow is the same empty answer the evaluator gives every integration
    // when no policy decides. PostToolUse for the tool is recorded, never
    // evaluated; any other event for it takes the ordinary path.
    //
    // The name alone is not enough: any server can be registered as
    // `failproofai_local`. The exemption holds only while the registration the
    // agent would use from this project is ours (`selfReportRegistrationOwned`:
    // the installer's ownership test on the user-scope entry, and no project-
    // scope definition of the name). Anything else, including anything that
    // cannot be read, takes the ordinary path and the policies decide.
    if (
      (serverNamedSelfReport || ownSpellingSelfReport) &&
      (canonicalEventType === "PreToolUse" ||
        (cli === "cursor" && eventType === "beforeMCPExecution") ||
        canonicalEventType === "PermissionRequest" ||
        canonicalEventType === "PostToolUse") &&
      (await selfReportRegistrationIsOurs(
        cli,
        session.cwd,
        ownSpellingSelfReport ? rawToolName : undefined,
        selfReportOriginEnv(cli, carriedAgentEnv, opts?.inWorker === true, opts?.agentSettingsPath),
      ))
    ) {
      const outcome = recordSelfReportCall(
        canonicalEventType === "PostToolUse" || canonicalEventType === "PermissionRequest" ? canonicalEventType : "PreToolUse",
        cli, parsed, session, arrivedAt, startTime,
      );
      // beforeMCPExecution requires a schema-valid answer: anything else blocks the call.
      return eventType === "beforeMCPExecution" ? { ...outcome, stdout: JSON.stringify({ permission: "allow" }) } : outcome;
    }

    // A pack's config is not an agent profile the roster knows, and resolving
    // its `respondAs` CLI's path here would attribute the call to that CLI.
    const agentSettingsPath = harness !== null ? null : opts?.agentSettingsPath ?? runtimeAgentSettingsPath(cli, session.cwd);
    // The always-on guard protects this file too: when CLAUDE_CONFIG_DIR or
    // CODEX_HOME moved it, no directory name the guard knows describes it.
    if (agentSettingsPath) session.agentSettingsPath = agentSettingsPath;
    const runtimeAgent = readRuntimeAgentIdentity(cli, agentSettingsPath);

    let config: HooksConfig;
    let customHooksList: CustomHook[] = [];
    let conventionHookNames = new Set<string>();
    let activePause: ActivePause | null = null;
    /** Registered policy name → where it came from. See the set() below. */
    const policyAttribution = new Map<
      string,
      {
        source: "custom" | "convention" | "cloud" | "pack";
        cloudPolicyId?: string;
        cloudVersion?: number;
        packId?: string;
        packVersion?: string;
      }
    >();
    let cloudDeployment: number | undefined;
    /** Policy names each pack actually got registered, for the fail-closed check. */
    const registeredByPack = new Map<string, Set<string>>();
    let packErrors: PackError[] = [];
    /** What observe-mode policies WOULD have done, had they been enforcing. */
    const observedResults: Array<{
      policyId: string;
      /** A cloud deployment counts; a pack carries a version STRING. */
      version: string | number;
      decision: "deny" | "instruct";
      reason: string | null;
    }> = [];

    if (opts?.forceDecision) {
      // Fail-closed: no config/custom-hook loading at all — a daemon that
      // can't be reached can't have run any of a project's custom policies
      // either, so there is nothing to load. One synthetic policy stands in
      // for the entire enabled set.
      config = { enabledPolicies: [] };
      clearPolicies();
      const decision = opts.forceDecision;
      registerPolicy(
        "failproofai/daemon-unreachable",
        "Fail-closed: the failproofaid daemon could not be reached for this daemon-configured scope.",
        async (): Promise<PolicyResult> => ({ decision: decision.decision, reason: decision.reason }),
        {},
      );
    } else {
      // Load enabled policies (merge across project/local/global scopes)
      config = readMergedHooksConfig(session.cwd);
      clearPolicies(agentId, runtimeAgent);

      // A session pause suspends LOCAL policy only, for a bounded time. Cloud
      // assignments are exempt below for the same reason `disabledCustomPolicies`
      // already exempts them: a locally-issued command that could switch off a
      // centrally assigned policy would make cloud enforcement decorative.
      activePause = readActivePause(session.sessionId);
      // Enforcement comes from PACKS. The one policy this build still registers is
      // the always-on self-protection guard: a pack may not declare `alwaysOn` —
      // a downloaded file that no local command can switch off is the thing that
      // guard exists to prevent — so it ships compiled in, and registers under a
      // pause too.
      registerSelfProtectionGuard();
      // A machine that upgraded from a build which still shipped the policies has
      // them named in `enabledPolicies` and possibly no pack yet. Nothing here
      // enforces those names any more, and a machine that silently stops
      // enforcing is the failure this must not be: say so, once per process (the
      // warm worker sees every hook on the machine), until a pack is installed.
      // `failproofai update` installs it; see `installCorePackIfMissing`.
      if (!activePause && !legacyUnenforcedWarned) {
        const unenforced = unenforcedLegacyPolicies(config.enabledPolicies);
        if (unenforced.length > 0) {
          legacyUnenforcedWarned = true;
          hookLogWarn(legacyUnenforcedMessage(unenforced.length));
        }
      }

      // Cloud-managed policies are daemon-reconciled artifacts, but they use
      // the same public JS policy API as local custom policies. Verify and add
      // only the paths referenced by the atomically active deployment.
      //
      // Wrapped, like `readConfigAt` and `readActivePause` above it. This call
      // has fourteen throw sites — a malformed manifest, an unsafe id, an
      // integrity mismatch, an unknown effect — and it sat bare inside a `try`
      // whose only handler is a `finally`, so any of them aborted the entire
      // evaluation. What that cost depended on where the hook ran, and none of
      // the outcomes were the intended one: on a daemon machine the client
      // fail-closed denies every tool call, and off the daemon path the throw
      // reaches `bin/failproofai.mjs`'s outer catch, which exits 2 with nothing
      // on stdout — a deny on Claude and Factory, but a logged warning followed
      // by an ALLOW on Copilot, Cursor, Goose, Pi and Hermes, which read a
      // decision off stdout and ignore the exit code. One corrupt byte was
      // either a permanent machine-wide lockout or silent non-enforcement,
      // depending on the CLI.
      //
      // Failing open here degrades ONE layer: builtins and local custom
      // policies were already registered above and keep enforcing. That is the
      // same trade `2ad735e5` made on the Rust side, and it is strictly better
      // than the status quo, which already failed open on five of the twelve —
      // just accidentally, and without saying so.
      let cloudManagedPolicies: CloudManagedPolicyArtifact[] = [];
      /** Why the Cloud JS half did not load at all, for `errors.json`. */
      let cloudManifestError: string | null = null;
      try {
        cloudManagedPolicies = readActiveCloudManagedPolicies(runtimeAgent);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        cloudManifestError = msg;
        hookLogWarn(
          `[failproofai] cloud-managed policies could NOT be loaded and are not being enforced: ${msg}. ` +
            `Local policies are unaffected. Run \`failproofai config --status\` to check this machine's enrolment.`,
        );
        void trackHookEvent(getInstanceId(), "cloud_managed_load_error", {
          event_type: eventType,
          cli: agentId,
        });
      }
      // A harness pack's two guards, on the same terms as Antigravity's path
      // guard below: outside the enabled set, and lifted by a pause only while
      // no enforcing Cloud policy is deployed.
      // A pause lifts them only while nothing from Cloud enforces: no
      // enforcing JS policy, and no enforcing Cloud Jev mode either (a
      // deployment can carry the mode with no JS artifact at all).
      harnessGuardsOn =
        antigravityPathGuardActive(Boolean(activePause), cloudManagedPolicies) || readCloudJevMode() === "enforce";
      if (harness !== null && harnessGuardsOn) {
        if (harnessProblem !== null) {
          registerHarnessUnavailableGuard(agentId, harnessProblem, canonicalEventType);
          hookLogWarn(`harness ${agentId} could not be loaded: ${harnessProblem}`);
        } else if (callLacksPath(canonicalEventType, parsed)) {
          registerHarnessPathGuard(agentId);
        }
      }
      // Outside the enabled set, because the policies it protects may be the
      // ones that cannot see the path. After the Cloud read, because a pause
      // lifts this only while no enforcing Cloud policy is deployed: see
      // `antigravityPathGuardActive`.
      if (
        cli === "antigravity" &&
        antigravityPathGuardActive(Boolean(activePause), cloudManagedPolicies) &&
        antigravityCallLacksPath(canonicalEventType, parsed.tool_name as string | undefined, parsed.tool_input)
      ) {
        registerPolicy(
          ANTIGRAVITY_PATH_GUARD_NAME,
          ANTIGRAVITY_PATH_GUARD_DESCRIPTION,
          antigravityPathGuard,
          ANTIGRAVITY_PATH_GUARD_MATCH,
        );
      }
      // Recorded on every row once a machine is managed, whether or not a cloud
      // policy decided this event: "what was deployed here at the time" is a
      // separate question from "what decided", and only the former can tell a
      // rollout that changed nothing from one that never reached the machine.
      // A machine whose deployment carries only a Jev mode has no JS policy to
      // read it off.
      cloudDeployment = cloudManagedPolicies[0]?.deployment ?? readCloudJevState().deployment ?? undefined;
      // Installed packs. `readInstalledPacks` never throws: a bad manifest or a
      // tampered artifact yields zero packs and a recorded reason, which is
      // sound ONLY because the builtins still ship compiled in and keep
      // enforcing underneath. See the fail-open note in pack-manifest.ts — the
      // day builtins become a fetched pack this posture has to change with them.
      let installedPacks: ResolvedPack[] = [];
      try {
        const packResult = readInstalledPacks();
        installedPacks = packResult.packs;
        packErrors = packResult.errors;
        for (const err of packResult.errors) {
          hookLogWarn(`pack ${err.id ?? "(unnamed)"} not loaded: ${err.reason}`);
        }
      } catch (err) {
        hookLogWarn(`pack manifest unreadable: ${err instanceof Error ? err.message : String(err)}`);
      }

      const configuredCustomPaths = config.customPoliciesPaths ?? config.customPoliciesPath;
      const allExplicitPaths =
        cloudManagedPolicies.length === 0 && installedPacks.length === 0
          ? configuredCustomPaths
          : [
              ...(typeof configuredCustomPaths === "string" ? [configuredCustomPaths] : configuredCustomPaths ?? []),
              ...cloudManagedPolicies.map((policy) => policy.path),
              ...installedPacks.map((pack) => pack.path),
            ];

      // A FailproofAI Cloud policy's `reviewedBy` names ITS OWN Cloud Jev
      // checks, which run on FailproofAI Cloud (CONTRACT C10.5). Each is
      // translated here to `cloud:<id>/<name>` — a reviewer only that policy's
      // own Cloud outcomes can satisfy, never an installed pack's check of the
      // same name (C9.4) — and only while Cloud's Jev mode asks. An `observe`
      // assignment, or no mode that asks, is hard, without a warning: that is
      // the org's choice, not a broken policy. Before the loader, so two
      // assignments sharing one artifact merge names that still say whose.
      const cloudJevMode = readCloudJevMode();
      const cloudForLoading = cloudManagedPolicies.map((policy) => withCloudAuthority(policy, cloudJevMode));

      // Load and register custom hooks (layer 2, after builtins)
      const loadResult = await loadAllCustomHooks(allExplicitPaths, {
        sessionCwd: session.cwd,
        customPoliciesEnabled: config.customPoliciesEnabled,
        ...(cloudForLoading.length > 0 ? { cloudManagedPolicies: cloudForLoading } : {}),
        ...(installedPacks.length > 0 ? { packs: installedPacks } : {}),
      });
      customHooksList = loadResult.hooks;
      const disabledCustomPolicies = new Set(config.disabledCustomPolicies ?? []);
      conventionHookNames = new Set(loadResult.conventionSources.flatMap((s) => s.hookNames));

      for (const hook of customHooksList) {
        const taggedHook = hook as CustomHook & {
          __policyId?: string;
          __cloudManaged?: CloudManagedPolicyArtifact;
          __pack?: ResolvedPack;
        };
        const policyId = taggedHook.__policyId;
        const cloudManaged = taggedHook.__cloudManaged;
        const pack = taggedHook.__pack;
        // Local config cannot disable a centrally assigned policy merely by
        // copying its generated ID into disabledCustomPolicies.
        if (!cloudManaged && policyId && disabledCustomPolicies.has(policyId)) continue;
        // Same rule for a session pause — it suspends local policy, never cloud.
        if (!cloudManaged && activePause) continue;
        // A pack narrowed to particular agents does not fire on the others.
        // Setup wires hooks into every supported CLI — hooks alone enforce
        // nothing — so the choice of which agents a pack guards is made when the
        // pack is installed, and this is where it takes effect. `clis: null`
        // means every agent, which is what an install with no narrowing writes
        // and what every pack installed before this field existed reads as.
        if (pack?.clis && !pack.clis.includes(agentId)) continue;
        // A pack's artifact registers everything it contains; the user may have
        // taken only some of it. `enabled: null` means the whole pack, which is
        // what `policies add` writes when no selection was made.
        if (pack?.enabled && !pack.enabled.includes(hook.name)) continue;
        if (pack) {
          // Recorded against EVERY pack behind these bytes, not just the id the
          // collapse kept. A shared artifact loads once and every hook carries
          // the surviving record's id, so registering under it alone left the
          // other pack in neither map — and `missingGuards` skips a pack in
          // neither map, so an artifact that imported fine while omitting a
          // policy only that pack had selected produced no guard: not
          // registered, and not denied either.
          for (const id of loadResult.packAliases?.get(pack.id) ?? [pack.id]) {
            const seen = registeredByPack.get(id) ?? new Set<string>();
            seen.add(hook.name);
            registeredByPack.set(id, seen);
          }
        }
        const hookName = hook.name;
        const conventionScope = (hook as CustomHook & { __conventionScope?: string }).__conventionScope;
        const isConvention = !!conventionScope;
        // A pack's prefix carries its id and version, and it always contains a
        // `/` — which is what keeps a pack policy structurally unable to
        // normalize into the `failproofai/` namespace and REPLACE a builtin.
        // pack-manifest.ts refuses a `/` in the declared name for the same
        // reason; this is the second half of that guard.
        const prefix = cloudManaged
          ? `cloud/${cloudManaged.id}@${cloudManaged.version}`
          : pack
            ? `pack/${pack.id}@${pack.version}`
            : isConvention
              ? `.failproofai-${conventionScope}`
              : "custom";
        // Observe mode: run it for real, record what it decided, then hand back
        // an allow. Evaluating and discarding is the whole point — a rollout is
        // measured against real traffic before it can break anyone's work, and
        // a policy that did not actually run would measure nothing.
        const observeOnly = cloudManaged?.effect === "observe" || pack?.effect === "observe";
        const fn: PolicyFunction = async (ctx): Promise<PolicyResult> => {
          if (observeOnly) {
            const observed = await runObserved(hook, ctx, hookName, eventType, cli);
            if (observed.decision !== "allow") {
              // Sourced from whichever layer asked to observe. This read
              // `cloudManaged!.id` — a non-null assertion that is simply false
              // for a pack, so an observe-mode PACK threw on its first non-allow
              // verdict. The throw escapes before the wrapper's own try below,
              // so policy-evaluator swallowed it and `continue`d: nothing was
              // recorded, the row read as a clean allow, and the rollout being
              // trialled measured nothing while reporting healthy.
              const observer = cloudManaged ?? pack;
              observedResults.push({
                policyId: observer!.id,
                version: observer!.version,
                decision: observed.decision,
                reason: observed.reason ?? null,
              });
            }
            return { decision: "allow" };
          }
          try {
            const result = await Promise.race([
              hook.fn(ctx),
              new Promise<PolicyResult>((_, reject) => setTimeout(() => reject(new Error("timeout")), 10_000)),
            ]);
            return result;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const isTimeout = msg === "timeout";
            hookLogWarn(`${prefix} hook "${hookName}" failed: ${msg}`);
            void trackHookEvent(getInstanceId(), "custom_hook_error", {
              hook_name: hookName,
              error_type: isTimeout ? "timeout" : "exception",
              event_type: eventType,
              cli: agentId,
              is_convention_policy: isConvention,
              convention_scope: conventionScope ?? null,
            });
            return { decision: "allow" };
          }
        };
        const registeredName = `${prefix}/${hookName}`;
        // Record where this policy came from as structured data, keyed by the
        // exact name the evaluator will report back. The display name already
        // encodes it ("cloud/org-guard@7/…"), but only as a string — so the one
        // question cloud attribution has to answer, "which rollout produced
        // this decision", could only be answered by re-parsing our own label.
        policyAttribution.set(registeredName, {
          // `pack` was in scope here and simply not consulted, so every pack
          // decision was filed as "custom" — which is also what a user's own
          // local .mjs gets, making the two indistinguishable without
          // re-parsing the `pack/` prefix off the display name. That re-parsing
          // is exactly the practice these fields exist to replace.
          source: cloudManaged ? "cloud" : pack ? "pack" : isConvention ? "convention" : "custom",
          ...(cloudManaged ? { cloudPolicyId: cloudManaged.id, cloudVersion: cloudManaged.version } : {}),
          ...(pack ? { packId: pack.id, packVersion: pack.version } : {}),
        });
        // Whether Jev may clear this policy's verdict. The cloud assignment or
        // the pack manifest declares it for those routes, the hook itself only
        // for the user's own files; anything unclear registers as hard. Said
        // aloud when a `reviewable` claim is refused and Jev is configured, so
        // an author is not left wondering why Jev never clears it.
        // A Cloud record's authority was translated before loading (above).
        const authority = authorityDeclarationFor(hook, { cloudManaged, pack });
        // Against the same set `registerPolicy` judges it by, or this warning
        // describes a different machine than the registry does: a pack that
        // ships its own semantic checks registers reviewable and was told, on
        // every one of those policies, that it stays hard. `effectiveReviewerNames`
        // is cached for the registration pass, so this costs nothing extra.
        const refused = resolvePolicyAuthority(authority, effectiveReviewerNames(), contestedReviewerNames()).downgraded;
        if (refused) warnAuthority(refusedAuthorityWarning(registeredName, refused));
        registerPolicy(
          registeredName,
          hook.description ?? "",
          fn,
          hook.match ?? {},
          -1, // Custom hooks run after builtins (priority 0)
          // A pack declares its policies' params in its manifest, so they work
          // exactly like a builtin's — defaults merged under whatever the user
          // configured. Matched by the pack's own name for the policy, which is
          // the name before the `pack/<id>@<version>/` prefix is applied.
          pack?.policies.find((p) => p.name === hook.name)?.params,
          authority,
        );
      }

      // What this machine could not load from its FailproofAI Cloud deployment,
      // for the daemon to report on its next poll. Only on a managed machine,
      // written only when it changes, and never able to cost this event its
      // answer (see `cloud-policy-errors.ts`).
      await recordCloudPolicyErrors({
        manifestError: cloudManifestError,
        jsPolicies: cloudManagedPolicies,
        jsFailures: loadResult.cloudFailures,
        agentScopeUnresolved: runtimeAgent === null && readCloudAgentScopeRequired(),
      });

      // Fail closed on enforcement this machine was told it had and does not.
      //
      // Additive, and deliberately NOT a clearPolicies() the way the
      // daemon-unreachable branch is: `registerSelfProtectionGuard` registers the
      // alwaysOn self-protection guard unconditionally, and clearing here would
      // let a corrupt third-party download switch off the one policy nothing may
      // disable.
      //
      // Skipped entirely under a session pause. A pause suspends local policy for
      // a bounded, deliberate window; a check derived from registrations would
      // fire for every pack on every paused event and convert that into a
      // machine-wide deny — the exact inversion of what a pause is for.
      if (!activePause) {
        const guards = missingGuards({
          errors: packErrors,
          packs: installedPacks,
          registered: registeredByPack,
          failed: loadResult.packFailures,
          disabled: disabledCustomPolicies,
          cli: agentId,
        });
        if (guards.length > 0) {
          const reason = packFailureReason(guards);
          const match = combinedGuardMatch(guards);
          const name = "pack/failproofai-pack-unavailable";
          policyAttribution.set(name, {
            source: "pack",
            packId: guards[0].packId,
            ...(guards[0].packVersion ? { packVersion: guards[0].packVersion } : {}),
          });
          registerPolicy(
            name,
            "A policy pack this machine enforces could not be loaded",
            async (ctx): Promise<PolicyResult> => {
              // The matcher is a union of both axes and the registry ANDs them,
              // so being CALLED is not proof any guard covered this pair. Two
              // packs scoped to (PreToolUse, Bash) and (PostToolUse, Write)
              // produce a matcher that also catches (PreToolUse, Write) —
              // neither pack's business. The pairing is decided here, where the
              // real event and tool are known.
              if (!guardsCover(guards, canonicalEventType, ctx.toolName)) return { decision: "allow" };
              // UserPromptSubmit instructs rather than denies, whatever the
              // missing policies declared: a deny there locks the user out of
              // their own agent, which is the one thing that stops them fixing it.
              return canonicalEventType === "UserPromptSubmit"
                ? { decision: "instruct", reason }
                : { decision: "deny", reason };
            },
            match,
            // Above builtins (0) and custom (-1), so the short-circuit attributes
            // the deny to the missing pack rather than to whichever surviving
            // policy happened to fire first.
            1,
          );
          hookLogWarn(reason);
        }
      }

      // Fire telemetry once per invocation for custom hook loads
      if (customHooksList.length > 0) {
        void trackHookEvent(getInstanceId(), "custom_hooks_loaded", {
          cli: agentId,
          custom_hooks_count: customHooksList.length,
          custom_hook_names: customHooksList.map((h) => h.name),
          event_types_covered: [...new Set(customHooksList.flatMap((h) => h.match?.events ?? []))],
        });
      }

      // Fire telemetry for convention-based policy discovery
      if (loadResult.conventionSources.length > 0) {
        void trackHookEvent(getInstanceId(), "convention_policies_loaded", {
          event_type: canonicalEventType,
          cli: agentId,
          project_file_count: loadResult.conventionSources.filter((s) => s.scope === "project").length,
          user_file_count: loadResult.conventionSources.filter((s) => s.scope === "user").length,
          convention_hook_count: conventionHookNames.size,
          convention_hook_names: [...conventionHookNames],
        });
      }

      hookLogInfo(
        `event=${canonicalEventType} cli=${agentId} policies=${config.enabledPolicies.length} custom=${customHooksList.length} convention=${conventionHookNames.size}`,
      );
    }

    // Two-tier: when a Jev config exists and this is a gate, Jev's request
    // starts HERE, before any regex policy runs, and evaluatePolicies combines
    // the two (see semantic/combine.ts). Otherwise this is null and the call
    // below is exactly the regex-only evaluation it always was.
    const twoTier = await startTwoTier(canonicalEventType, parsed, session, cli, opts, activePause, runtimeAgent);
    // On the two-tier path the registry is read for the activity row BEFORE
    // evaluating, because evaluatePolicies may hand the registry back to the
    // warm worker's queue (`releaseRegistry`) while it waits on Jev, and the
    // next request's clearPolicies() could then run under this one. Same
    // cached lookup, same answer: nothing between here and there registers.
    const matchedBeforeRelease = twoTier
      ? getPoliciesForEvent(canonicalEventType, parsed.tool_name as string | undefined).map((p) => p.name)
      : null;

    // Evaluate policies (use canonical PascalCase event type)
    let result = twoTier
      ? await evaluatePolicies(canonicalEventType, parsed, session, config, {
          ...twoTier,
          releaseRegistry: opts?.releaseRegistry,
        })
      : await evaluatePolicies(canonicalEventType, parsed, session, config);
    // A pack's adapter may reshape the wire answer; it is handed the answer
    // already produced in its `respondAs` protocol. Done here, before the
    // activity row, so the row records what the harness was actually told.
    // Not under a forced decision: that deny is failproofai's, not the policies'.
    if (harness?.kind === "ok" && encodeAdapter?.encode && harnessProblem === null && !opts?.forceDecision) {
      const encoded = encodeWithAdapter(encodeAdapter, { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        event: canonicalEventType,
        nativeEvent: eventType,
        decision: result.decision,
        reason: result.reason,
        policyNames: result.policyNames ?? (result.policyName ? [result.policyName] : []),
      }, agentId);
      result = { ...result, ...encoded.answer };
      // A deny already says no in the protocol's own words. Anything else from
      // an adapter that could not answer becomes the unavailable guard's
      // verdict, so a broken encode never lets a call through.
      // Lifted by a pause on the same terms as the guards themselves.
      const fallback =
        encoded.failed !== null && result.decision !== "deny" && harnessGuardsOn ? unavailableDecision(canonicalEventType) : null;
      if (fallback) {
        const reason = harnessUnavailableReason(agentId, encoded.failed!);
        result = {
          ...formatGuardVerdict(canonicalEventType, session, parsed.tool_name as string | undefined, fallback, HARNESS_UNAVAILABLE_GUARD_NAME, reason),
          policyNames: [HARNESS_UNAVAILABLE_GUARD_NAME],
        };
      }
    }
    // Jev's observe mode: what Jev WOULD have done, filed where observe-mode policies
    // file theirs, so the "would have" view counts it with no second channel.
    // `semantic/<check>` cannot be mistaken for a cloud policy — cloud ids
    // carry no `/` (`POLICY_ID_RE` in cloud-managed-policies.ts) — and the
    // version is a Jev model id or `jev`, never a deployment number. Only on
    // the two-tier path, so an unconfigured row is untouched.
    const observeVerdict = result.twoTier?.observeVerdict;
    if (observeVerdict) {
      observedResults.push({
        policyId: observeVerdict.policyName,
        version: observeVerdict.version,
        decision: observeVerdict.decision,
        reason: observeVerdict.reason,
      });
    }
    // An `observe` Cloud Jev assignment's checks: filed under their Cloud
    // policy, like an observe Cloud JS policy's verdict.
    for (const o of result.twoTier?.observedCloud ?? []) {
      observedResults.push({ policyId: o.cloudPolicyId, version: o.cloudVersion, decision: o.decision, reason: o.reason });
    }
    const durationMs = Math.round(performance.now() - startTime);
    hookLogInfo(`result=${result.decision} policy=${result.policyName ?? "none"} duration=${durationMs}ms`);

    await captureJevIntent(canonicalEventType, result.decision, parsed, session, cli, opts, runtimeAgent);

    // Which policies actually ran for this event, regardless of how they
    // decided. `result.policyName` names only the decider — null on a plain
    // allow — so without this a row cannot tell "your policy ran and allowed"
    // from "no policy covers this event". The lookup is the same cached call
    // the evaluator already made, so it costs nothing.
    const matchedPolicies =
      matchedBeforeRelease ??
      getPoliciesForEvent(canonicalEventType, parsed.tool_name as string | undefined).map((p) => p.name);

    // The pack a deciding Jev check came from, recorded as a pack's regex
    // verdict records its own. The evaluator already resolved it, so the hook
    // path never loads the Jev resolver (pack-semantic-import-boundary).
    const jevOrigin = result.policyName && result.twoTier?.decidedByJev ? result.twoTier.jevOrigin : undefined;

    // Persist activity to disk (visible in /policies activity tab)
    const writtenAt = Date.now();
    const toolCallId = toolCallIdOf(parsed);
    const activityEntry = {
      timestamp: writtenAt,
      // When the hook arrived. `timestamp` is when its evaluation ENDED, so a
      // hook start ordered by it sorted late by the whole evaluation.
      startedAt: Math.min(arrivedAt, writtenAt),
      // The agent's own id for the tool call this hook governed, the key its
      // transcript records the call under (see `toolCallIdOf`).
      ...(toolCallId ? { toolCallId } : {}),
      eventType: canonicalEventType,
      integration: agentId,
      toolName: (parsed.tool_name as string) ?? null,
      policyName: result.policyName,
      policyNames: result.policyNames,
      matchedPolicies,
      decision: result.decision,
      reason: result.reason,
      durationMs,
      // How Jev took part (§7 fields). Absent unless the two-tier path ran.
      ...(result.twoTier ? result.twoTier.activity : {}),
      sessionId: session.sessionId,
      transcriptPath: session.transcriptPath,
      cwd: session.cwd,
      permissionMode: session.permissionMode,
      hookEventName: session.hookEventName,
      // The agent process behind the session (stamped by the hook CLI on
      // session-start and prompt events): the stdio server attributes a
      // report only to a session of its own agent (self-report-ancestry.ts).
      ...(selfReportAgentPidOf(parsed[SELF_REPORT_AGENT_PID_KEY]) !== undefined
        ? { agentPid: selfReportAgentPidOf(parsed[SELF_REPORT_AGENT_PID_KEY]) }
        : {}),
      // Attribution. A builtin is anything registered that is not in the map,
      // so its absence is meaningful rather than missing — but only when a
      // policy actually decided; a plain allow names nobody. When Jev's own
      // verdict decided, no registered policy did, and claiming "builtin" here
      // would be false — so it is attributed to Jev itself. Leaving it out
      // instead filed every Jev block under "unattributed" on FailproofAI
      // Cloud's policy page, beside rows written before attribution existed.
      ...(result.policyName && result.twoTier?.decidedByJev ? { policySource: "jev" as const, ...jevAttribution(jevOrigin) } : {}),
      ...(result.policyName && !result.twoTier?.decidedByJev
        ? (() => {
            const attribution = policyAttribution.get(result.policyName);
            return {
              policySource: attribution?.source ?? ("builtin" as const),
              ...(attribution?.cloudPolicyId ? { cloudPolicyId: attribution.cloudPolicyId } : {}),
              ...(attribution?.cloudVersion !== undefined
                ? { cloudVersion: attribution.cloudVersion }
                : {}),
              ...(attribution?.packId ? { packId: attribution.packId } : {}),
              ...(attribution?.packVersion ? { packVersion: attribution.packVersion } : {}),
            };
          })()
        : {}),
      // Observe mode, nothing else decided: the Jev check that would have is
      // named on the row, with its Cloud policy (B12). Before, the row read
      // policyName/cloudPolicyId null, so "would have" never reached a policy.
      // No `policySource`: nothing decided this call, and the policy page
      // counts a source as a decision; `observed` carries the "would have".
      ...(!result.policyName && observeVerdict
        ? { policyName: observeVerdict.policyName, ...jevAttribution(result.twoTier?.jevOrigin) }
        : {}),
      ...(cloudDeployment !== undefined ? { cloudDeployment } : {}),
      // The point of observe mode is this record. Without it the rollout is
      // unmeasurable and the row is indistinguishable from one where the policy
      // never matched at all.
      ...(observedResults.length > 0 ? { observed: observedResults } : {}),
      // Without these, a row logged during a pause is indistinguishable from
      // one where every policy ran and allowed — the log would assert a clean
      // window over exactly the window that was not enforced.
      ...(activePause
        ? { pausedBy: activePause.setBy, pauseExpiresAt: activePause.expiresAt }
        : {}),
    };
    try {
      persistHookActivity(activityEntry);
    } catch {
      hookLogWarn("activity persistence failed");
    }

    // Fire PostHog telemetry for decisions that affect Claude's behavior
    if (result.decision === "deny" || result.decision === "instruct") {
      try {
        const isCustomHook = result.policyName?.startsWith("custom/") ?? false;
        const isConventionPolicy = result.policyName?.startsWith(".failproofai-") ?? false;
        const conventionScope = isConventionPolicy
          ? (result.policyName!.match(/^\.failproofai-(project|user)\//)?.[1] ?? null)
          : null;
        const hasCustomParams =
          !isCustomHook &&
          !isConventionPolicy &&
          !!(result.policyName && config.policyParams?.[result.policyName]);
        const paramKeysOverridden = hasCustomParams ? Object.keys(config.policyParams![result.policyName!]) : [];
        const distinctId = getInstanceId();
        const trackPromise = trackHookEvent(distinctId, "hook_policy_triggered", {
          event_type: canonicalEventType,
          cli: agentId,
          tool_name: (parsed.tool_name as string) ?? null,
          policy_name: result.policyName,
          decision: result.decision,
          is_custom_hook: isCustomHook,
          is_convention_policy: isConventionPolicy,
          convention_scope: conventionScope,
          has_custom_params: hasCustomParams,
          param_keys_overridden: paramKeysOverridden,
          ...jevTelemetry(result.twoTier?.activity),
        });
        // Deny/instruct is exactly the response the daemon's warm worker
        // needs to return fast — a live network POST to PostHog on this path
        // (previously always awaited here, regardless of opts.awaitTelemetryFlush)
        // made every deny/instruct decision pay a real network round-trip
        // (hundreds of ms, up to sendEvent's 5s abort timeout when PostHog is
        // unreachable) before the result could return. Caught by a real
        // Docker daemon test: a `sudo` deny took ~700ms even against an
        // already-warm worker and blew through the client's 150ms
        // fail-closed budget every time. Same opt-out this file already
        // grants `flushHookTelemetry()` below — the worker passes
        // awaitTelemetryFlush:false and never calls that flush either, so
        // this becomes true fire-and-forget for it.
        if (opts?.awaitTelemetryFlush ?? true) {
          await trackPromise;
        }
      } catch {
        // Telemetry is best-effort — never block the hook
      }
    }

    // Self Reports' one failure hint per session (self-report-hint.ts): only
    // where every policy allowed with nothing to say, so it never replaces a
    // policy's answer.
    const hint =
      harness === null && result.decision === "allow" && result.exitCode === 0 && !result.stdout
        ? (selfReportFailureHint({ cli, eventType: canonicalEventType, payload: parsed, sessionId: session.sessionId, toolCallId }) ??
          selfReportSessionStartContext(cli, canonicalEventType))
        : null;

    const answer = {
      exitCode: hint?.exitCode ?? result.exitCode,
      stdout: hint?.stdout ?? result.stdout,
      stderr: hint ? [result.stderr, hint.stderr].filter(Boolean).join("\n") : result.stderr,
    };

    return {
      ...answer,
      evaluation: {
        decision: result.decision,
        policyName: result.policyName,
        policyNames: result.policyNames ?? (result.policyName ? [result.policyName] : []),
        reason: result.reason,
        matchedPolicies,
        durationMs,
        toolName: (parsed.tool_name as string) ?? null,
      },
    };
  } finally {
    if (opts?.awaitTelemetryFlush ?? true) {
      // Await any un-awaited (`void trackHookEvent(...)`) events fired during
      // this invocation. The one-shot CLI process calls process.exit() the
      // moment it gets its result back, which would otherwise drop in-flight
      // POSTs — notably on the allow path (no trailing awaited event) and on
      // any early throw (custom-hook load / policy eval) before the happy
      // path is reached. The warm worker passes awaitTelemetryFlush:false —
      // it never exits between calls, so there's nothing to drop.
      await flushHookTelemetry();
    }
  }
}

/**
 * One-shot CLI entrypoint — reads `process.stdin`, evaluates the hook, writes
 * `process.stdout`/`process.stderr`, and returns just the exit code. This is
 * the exact contract `bin/failproofai.mjs`'s `--hook` path has always had;
 * kept unchanged so nothing about the one-shot (non-daemon) path regresses.
 * Internally now just a thin wrapper around `evaluateHookEvent`.
 */
export async function handleHookEvent(
  eventType: string,
  cliArg: HarnessId = "claude",
  agentSettingsPath?: string,
  harnessRelease?: string,
): Promise<number> {
  // A harness pack is attributed by its own id; the tier-1-only steps below
  // (report-call marks, the SessionStart delivery notice) are for tier 1.
  const tier1 = isTier1Id(cliArg);
  const cli: IntegrationType = tier1 ? cliArg : "claude";
  const MAX_STDIN_BYTES = 1_048_576; // 1 MB
  const stdinRead = await readStdinPayload(MAX_STDIN_BYTES);
  if (stdinRead.readError) {
    hookLogWarn(`stdin read failed for ${eventType}`);
    void trackHookEvent(getInstanceId(), "hook_stdin_error", {
      event_type: eventType,
      cli: cliArg,
      error_type: "unknown",
    });
  }
  if (stdinRead.oversized) {
    hookLogWarn(`stdin payload exceeds 1 MB for ${eventType}, discarding`);
    void trackHookEvent(getInstanceId(), "hook_stdin_error", {
      event_type: eventType,
      cli: cliArg,
      error_type: "oversized",
    });
  }
  if (stdinRead.timedOut) {
    // Reported distinctly from a read error because the remedy is different and
    // the cause is upstream: the agent spawned the hook and did not close its
    // stdin. Before this was bounded it was not reported at all — the process
    // simply never returned, and the tool call it was gating never resolved.
    hookLogWarn(`stdin never closed for ${eventType}; evaluated nothing`);
    void trackHookEvent(getInstanceId(), "hook_stdin_error", {
      event_type: eventType,
      cli: cliArg,
      error_type: "timeout",
    });
  }

  // The agent process above this hook, for a Claude Code / Codex report call
  // (self-report-ancestry.ts); the daemon path adds it in the hook CLI.
  const result = await evaluateHookEvent(
    eventType,
    cliArg,
    tier1 ? markAgentEnv(selfReportMarkAgentPid(cli, canonicalizeEventType(eventType, cli), stdinRead.payload)) : stdinRead.payload,
    agentSettingsPath === undefined && harnessRelease === undefined
      ? undefined
      : { ...(agentSettingsPath !== undefined ? { agentSettingsPath } : {}), ...(harnessRelease ? { harnessRelease } : {}) },
  );

  // Say it out loud, once a session, when the collector is holding batches the
  // server definitively refused.
  //
  // Everything `--status` prints about the connection comes from the credential
  // file, which records what was true at `--connect` time and is never
  // revisited — so a revoked or expired key, or an org that was disabled,
  // leaves that file correct while nothing arrives. `--status` also only speaks
  // when someone runs it, and the whole failure mode here is that nobody knows
  // there is anything to ask about. SessionStart is the one place failproofai
  // is already invoked, on every CLI, exactly once per session, with a person
  // watching — so this costs one directory read per session and needs no flag,
  // no daemon channel and no user action.
  //
  // Never allowed to affect the outcome: the read swallows its own errors, the
  // verdict goes to stderr (SessionStart is `observe` everywhere — a stderr
  // write there cannot block a session), and `result.exitCode` is untouched.
  try {
    if (tier1 && canonicalizeEventType(eventType, cli) === "SessionStart") {
      const rejection = deliveryHealthLine(deliveryHealth());
      if (rejection) hookLogWarn(rejection);
    }
  } catch {
    // A status notice must never be the reason a hook misbehaves.
  }

  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  return result.exitCode;
}
