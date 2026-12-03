// @vitest-environment node
/**
 * The contributor-welcome workflow greets only people outside the team, pages
 * the team on Slack (#oss-contributor) and comments on the PR.
 *
 * The github-script step is run here as actions/github-script runs it: its
 * `script` as the body of an async function, given `github`, `context`,
 * `core`, and (stubbed) `process`, `fetch` and `setTimeout`.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

const WORKFLOW = parse(
  readFileSync(resolve(process.cwd(), ".github/workflows/pr-contributor-welcome.yml"), "utf8"),
);
const STEP = WORKFLOW.jobs.welcome.steps[0];
const SCRIPT: string = STEP.with.script;
const WEBHOOK = "https://hooks.slack.test/services/T/B/X";

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

type Response = { ok: boolean; status: number } | Error;

async function run(
  pr: { login: string; type?: string; association: string; title?: string },
  { webhook = WEBHOOK, responses = [{ ok: true, status: 200 }] as Response[] } = {},
) {
  const createComment = vi.fn(async (_params: Record<string, unknown>) => ({}));
  const core = { info: vi.fn(), warning: vi.fn(), setFailed: vi.fn() };
  const queue = [...responses];
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => {
    const next = queue.shift() ?? { ok: true, status: 200 };
    if (next instanceof Error) throw next;
    return next;
  });
  const context = {
    repo: { owner: "FailproofAI", repo: "failproofai" },
    payload: {
      pull_request: {
        number: 42,
        title: pr.title ?? "Fix a typo",
        html_url: "https://github.com/FailproofAI/failproofai/pull/42",
        author_association: pr.association,
        user: { login: pr.login, type: pr.type ?? "User", html_url: `https://github.com/${pr.login}` },
      },
    },
  };
  const fn = new AsyncFunction("github", "context", "core", "process", "fetch", "setTimeout", SCRIPT);
  await fn(
    { rest: { issues: { createComment } } },
    context,
    core,
    { env: webhook ? { SLACK_WEBHOOK_URL: webhook } : {} },
    fetch,
    (cb: () => void) => cb(),
  );
  const slackText = () => fetch.mock.calls.map(([, init]) => JSON.parse(init.body).text as string);
  return { createComment, core, fetch, slackText };
}

describe("pr-contributor-welcome workflow", () => {
  // A workflow approval counts as the one review main requires, and with
  // "Allow GitHub Actions to create and approve pull requests" off GitHub
  // refuses it, which turned every Dependabot PR's run red (#1049).
  it("only comments: one job, no pull-request permission, nothing that approves", () => {
    expect(Object.keys(WORKFLOW.jobs)).toEqual(["welcome"]);
    expect(WORKFLOW.permissions).toEqual({ contents: "read", issues: "write" });
    expect(SCRIPT).not.toMatch(/createReview|APPROVE/);
  });

  it("reads the Slack webhook from a secret, and nothing the PR author chose is spliced into the script", () => {
    expect(STEP.env.SLACK_WEBHOOK_URL).toBe("${{ secrets.SLACK_OSS_CONTRIBUTOR_WEBHOOK_URL }}");
    expect(SCRIPT).not.toContain("${{");
  });

  it.each(["OWNER", "MEMBER", "COLLABORATOR"])("does nothing for a team author (%s)", async (association) => {
    const { createComment, fetch, core } = await run({ login: "NiveditJain", association });
    expect(createComment).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("does nothing for a bot, Dependabot included", async () => {
    const { createComment, fetch } = await run({ login: "dependabot[bot]", type: "Bot", association: "CONTRIBUTOR" });
    expect(createComment).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "CONTRIBUTOR", "NONE"])(
    "pages Slack and welcomes an external author (%s)",
    async (association) => {
      const { createComment, fetch, slackText, core } = await run({ login: "octocat", association });

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0][0]).toBe(WEBHOOK);
      expect(slackText()[0]).toContain("<https://github.com/octocat|@octocat>");
      expect(slackText()[0]).toContain("<https://github.com/FailproofAI/failproofai/pull/42|#42 Fix a typo>");

      expect(createComment).toHaveBeenCalledTimes(1);
      expect(createComment.mock.calls[0][0]).toEqual({
        owner: "FailproofAI",
        repo: "failproofai",
        issue_number: 42,
        body: [
          "Thanks @octocat for your PR! 🙌",
          "",
          "We've paged the team, and @NiveditJain will help you get this reviewed and merged.",
          "",
          "You can also ping him on X at https://x.com/NiveditJain, or reach the team on Discord at https://discord.befailproof.ai/",
        ].join("\n"),
      });
      expect(core.setFailed).not.toHaveBeenCalled();
    },
  );

  it("pages Slack before it comments", async () => {
    const { createComment, fetch } = await run({ login: "octocat", association: "NONE" });
    expect(fetch.mock.invocationCallOrder[0]).toBeLessThan(createComment.mock.invocationCallOrder[0]);
  });

  it("escapes the PR title so it cannot mention a channel or forge a link in Slack", async () => {
    const { slackText } = await run({
      login: "octocat",
      association: "NONE",
      title: "<!channel> see <https://evil.test|docs> & more",
    });
    const text = slackText()[0];
    expect(text).toContain("&lt;!channel&gt; see &lt;https://evil.test|docs&gt; &amp; more>");
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("<https://evil.test");
  });

  it("still welcomes the contributor, with a warning, when no webhook is configured", async () => {
    const { createComment, fetch, core } = await run({ login: "octocat", association: "NONE" }, { webhook: "" });
    expect(fetch).not.toHaveBeenCalled();
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining("SLACK_OSS_CONTRIBUTOR_WEBHOOK_URL"));
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("retries a failed page and passes once Slack accepts it", async () => {
    const { fetch, core, createComment } = await run(
      { login: "octocat", association: "NONE" },
      { responses: [new Error("socket hang up"), { ok: false, status: 503 }, { ok: true, status: 200 }] },
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("still welcomes the contributor but fails the run when Slack refuses every attempt", async () => {
    const { fetch, core, createComment } = await run(
      { login: "octocat", association: "NONE" },
      { responses: [{ ok: false, status: 404 }, { ok: false, status: 404 }, { ok: false, status: 404 }] },
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(core.setFailed).toHaveBeenCalledWith("Could not page the team on Slack: HTTP 404");
  });
});
