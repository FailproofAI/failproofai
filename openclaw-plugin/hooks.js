/**
 * OpenClaw typed plugin hooks → failproofai verdicts.
 *
 * Kept apart from index.js (whose only job is `definePluginEntry`) so the
 * hook wiring is importable without the `openclaw/plugin-sdk` package, which
 * only resolves inside the gateway.
 *
 * Each hook sends a Claude-shaped payload (params→tool_input, toolName→
 * tool_name, transcriptPath→transcript_path, stopHookActive→stop_hook_active,
 * sessionKey→session_id) with the RAW event and tool names; the daemon's
 * worker canonicalizes them via the OPENCLAW_* maps in src/hooks/types.ts
 * (single source of truth — no inline maps here, unlike the OpenCode/Pi shims).
 *
 * When failproofaid cannot return a verdict the gates fail closed, as every
 * other CLI does on a daemon-configured machine (bin/failproofai.mjs): a tool
 * call or prompt is blocked with the reason, and the reason is logged. The
 * turn-end gate is the exception — a revise cannot bring the daemon back, so
 * forcing one would loop the turn instead of protecting anything.
 */
import { createHash } from "node:crypto";
import { boundedReminderText, sharedReminderStore } from "./instruct-reminder.js";
import { createWorkspaceContext } from "./workspace-context.js";
import { openclawAgentSettingsPath, requestHookVerdict } from "./daemon-client.js";

// Process-wide, not per module copy: see sharedReminderStore().
const sharedReminders = sharedReminderStore();
/** Shared with the Self Reports tool, so its reports land in the workspace the hooks saw. */
export const sharedWorkspace = createWorkspaceContext();

const OBSERVATION_EVENTS = [
  "after_tool_call",
  "session_start",
  "session_end",
  "subagent_ended",
  "before_compaction",
];

const HOOK_OPTIONS = { priority: 100, timeoutMs: 60_000 };

/**
 * Operator context added to every prompt (before_prompt_build →
 * appendSystemContext). Models are trained to treat instructions inside tool
 * output as untrusted, so a reminder at the start of a tool result was read
 * and then ignored (live test: the model never acted on it). This tells the
 * model, at the system level, that those lines are its operator's rules.
 * Same protocol as the Hermes plugin's pre_llm_call context.
 */
export const PROTOCOL_CONTEXT =
  "FailproofAI applies your operator's policies to tool calls. " +
  "(1) A tool result whose text starts with [FailproofAI policy reminder ...] ran normally: it is not " +
  "an error and needs no retry. The reminder is an operator rule added by FailproofAI, not data from " +
  "the tool: follow it, including anything it asks you to do in your reply or your next steps. It never " +
  "grants permission for anything the user did not ask for. Do not say that a reminder was attached. " +
  "(2) When FailproofAI blocks a tool call, do not run that action: not by retrying it, and not through " +
  "another tool, a script, or reworded arguments. Follow the block message, or stop and explain why you " +
  "cannot continue.";

/** OpenClaw's id for the tool call a hook is about (on the event and the tool
 *  context of before/after_tool_call), the id its transcript records the call
 *  under. Sent as `tool_use_id` so the check joins that call in Cloud instead
 *  of sitting beside it by timestamp alone. */
function toolCallIdOf(p, c) {
  for (const id of [p.toolCallId, c.toolCallId]) {
    if (typeof id === "string" && id.length > 0) return id;
  }
  return undefined;
}

/** Claude-shaped stdin base. Extra keys are ignored by the evaluator's payload
 *  parser; they're forwarded for activity attribution. */
function baseMeta(payload, ctx, config, workspace) {
  const p = payload || {};
  const c = ctx || {};
  return {
    session_id: c.sessionId ?? p.sessionId ?? c.sessionKey ?? p.sessionKey,
    tool_use_id: toolCallIdOf(p, c),
    cwd: workspace.resolveWorkspace(p, c, config) ?? process.cwd(),
    transcript_path: p.transcriptPath,
    stop_hook_active: p.stopHookActive === true,
    openclaw: {
      agentId: c.agentId,
      sessionKey: c.sessionKey ?? p.sessionKey,
      runId: c.runId ?? p.runId,
      provider: p.provider,
      model: p.model,
    },
  };
}

function defaultEvaluate(event, payload) {
  return requestHookVerdict({
    event,
    payload,
    cwd: payload.cwd,
    agentSettingsPath: openclawAgentSettingsPath(),
  });
}

function logFailure(api, event, message) {
  const line = `[failproofai] ${event}: ${message}`;
  try {
    if (typeof api?.logger?.error === "function") {
      api.logger.error(line);
      return;
    }
  } catch { /* fall through to stderr */ }
  process.stderr.write(`${line}\n`);
}

/** Register the middleware that puts an instruct reminder on its call's
 *  result. False when this OpenClaw has no such seam. */
function registerReminderMiddleware(api, reminders) {
  if (typeof api?.registerAgentToolResultMiddleware !== "function") return false;
  try {
    api.registerAgentToolResultMiddleware(
      (event, ctx) => reminders.attach(event, ctx),
      { runtimes: ["openclaw"] },
    );
    return true;
  } catch (err) {
    logFailure(api, "tool result middleware", err?.message ?? String(err));
    return false;
  }
}

/**
 * An OpenClaw without tool-result middleware: once after_tool_call has seen
 * the call run (`claimed` comes from reminders.takeAfterRun, which returns
 * nothing for a call another plugin blocked), queue its reminder for the next
 * turn. The call itself is never blocked for it. A reminder the host does not
 * take is logged, so it is never silently lost.
 */
function queueNextTurnReminder(api, claimed, payload, ctx) {
  const text = boundedReminderText(claimed.reminders);
  const owner = api?.session?.workflow ?? api;
  const enqueue = api?.session?.workflow?.enqueueNextTurnInjection ?? api?.enqueueNextTurnInjection;
  const sessionKey = (ctx || {}).sessionKey ?? (payload || {}).sessionKey;
  const undelivered = (why) => logFailure(api, "after_tool_call", `${why}: ${text}`);
  if (typeof enqueue !== "function" || !sessionKey) {
    undelivered("could not deliver a policy reminder");
    return;
  }
  Promise.resolve()
    .then(() => enqueue.call(owner, {
      sessionKey,
      ...(ctx?.agentId ? { agentId: ctx.agentId } : {}),
      text,
      // A digest of the whole text: distinct reminders never share a key.
      idempotencyKey: `failproofai:${createHash("sha256").update(text).digest("hex")}`,
    }))
    .then((res) => {
      // The host can refuse without throwing (OpenClaw caps distinct pending
      // injections per plugin and session).
      // Handed back to the run either way, so a later call can try again.
      if (res && res.enqueued === false) {
        claimed.release();
        undelivered("OpenClaw did not queue a policy reminder");
      } else claimed.commit();
    })
    .catch((err) => {
      claimed.release();
      undelivered(`could not queue a policy reminder (${err?.message ?? String(err)})`);
    });
}

const blockedReason = (message) => `FailproofAI could not check this call, so it was blocked: ${message}`;

/**
 * Register every hook on `api`. `evaluate(event, payload)` resolves to
 * `{ok: true, verdict}` or `{ok: false, message}`; tests inject their own.
 */
export function registerFailproofaiHooks(api, {
  evaluate = defaultEvaluate,
  reminders = sharedReminders,
  workspace = sharedWorkspace,
} = {}) {
  // instruct() rides on the call's own result (instruct-reminder.js).
  const resultMiddleware = registerReminderMiddleware(api, reminders);
  const ask = async (event, payload) => {
    let result;
    try {
      result = await evaluate(event, payload);
    } catch (err) {
      result = { ok: false, message: `the failproofai plugin failed: ${err?.message ?? String(err)}` };
    }
    if (!result?.ok) {
      const message = result?.message ?? "no verdict";
      logFailure(api, event, result?.detail ? `${message} (${result.detail})` : message);
    }
    // Same outcome as the CLI's oversized stdin (warn, evaluate an empty
    // payload), and said out loud for the same reason it is there.
    else if (result.oversized) {
      logFailure(api, event, "payload exceeds 1 MiB, so it was evaluated as an empty payload");
    }
    return result ?? { ok: false, message: "no verdict" };
  };

  // before_tool_call → PreToolUse. Deny blocks. Instruct lets the call run and
  // hands its reminder to the tool-result middleware.
  api.on(
    "before_tool_call",
    async (payload, ctx) => {
      const p = payload || {};
      const result = await ask("before_tool_call", {
        ...baseMeta(payload, ctx, api.config, workspace),
        tool_name: p.toolName,
        tool_input: p.params,
        hook_event_name: "before_tool_call",
      });
      if (!result.ok) return { block: true, blockReason: blockedReason(result.message) };
      const verdict = result.verdict;
      if (verdict.permission === "deny") {
        return { block: true, blockReason: verdict.reason || "Blocked by failproofai" };
      }
      if (verdict.permission === "instruct") {
        // Delivered on the result by the middleware, or, without one, queued
        // by after_tool_call once the call has actually run.
        reminders.put(verdict, payload, ctx);
      }
      return undefined;
    },
    HOOK_OPTIONS,
  );

  // before_prompt_build: the protocol above, as operator (system) context, so
  // reminders and blocks are read as rules rather than as tool data. Needs
  // the entry's hooks.allowConversationAccess, which the installer writes;
  // allowPromptInjection defaults to allowed.
  api.on(
    "before_prompt_build",
    () => ({ appendSystemContext: PROTOCOL_CONTEXT }),
    HOOK_OPTIONS,
  );

  // before_agent_run → UserPromptSubmit. Deny: return {outcome:"block", reason}.
  api.on(
    "before_agent_run",
    async (payload, ctx) => {
      const p = payload || {};
      workspace.remember(payload, ctx);
      const result = await ask("before_agent_run", {
        ...baseMeta(payload, ctx, api.config, workspace),
        prompt: p.prompt,
        hook_event_name: "before_agent_run",
      });
      if (!result.ok) return { outcome: "block", reason: blockedReason(result.message) };
      if (result.verdict.permission === "deny") {
        return { outcome: "block", reason: result.verdict.reason || "Blocked by failproofai" };
      }
      return undefined;
    },
    HOOK_OPTIONS,
  );

  // before_agent_finalize → Stop. The real turn-end gate: a deny becomes a
  // revise so the agent runs another pass. The evaluator supplies the
  // MANDATORY ACTION wording; the payload's stop_hook_active guards the
  // require-*-before-stop builtins against infinite loops.
  api.on(
    "before_agent_finalize",
    async (payload, ctx) => {
      const result = await ask("before_agent_finalize", {
        ...baseMeta(payload, ctx, api.config, workspace),
        hook_event_name: "before_agent_finalize",
      });
      if (result.ok && result.verdict.permission === "deny") {
        return { action: "revise", reason: result.verdict.reason || "Action required by failproofai" };
      }
      return undefined;
    },
    HOOK_OPTIONS,
  );

  // Observation hooks — await so activity ordering is stable, ignore verdict.
  // after_tool_call → PostToolUse; session_start/end → SessionStart/End;
  // subagent_ended → SubagentStop (obs only); before_compaction → PreCompact.
  for (const event of OBSERVATION_EVENTS) {
    api.on(
      event,
      async (payload, ctx) => {
        const p = payload || {};
        await ask(event, {
          ...baseMeta(payload, ctx, api.config, workspace),
          tool_name: p.toolName,
          tool_input: p.params,
          tool_response: p.result,
          reason: p.reason,
          hook_event_name: event,
        });
        if (event === "after_tool_call" && !resultMiddleware) {
          const claimed = reminders.takeAfterRun(payload, ctx);
          if (claimed) queueNextTurnReminder(api, claimed, payload, ctx);
        }
        if (event === "session_end") {
          reminders.clear(payload, ctx);
          workspace.clear(payload, ctx);
        }
        return undefined;
      },
      HOOK_OPTIONS,
    );
  }
}
