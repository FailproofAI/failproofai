> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | **🇨🇳 简体中文** | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

---

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/failproof-dark.png" />
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/failproof-light.png" alt="failproof ai" width="320" />
</picture>

<a href="https://trendshift.io/repositories/69722?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-69722" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/69722/daily?language=TypeScript" alt="FailproofAI%2Ffailproofai | Trendshift" width="250" height="55"/></a>
<a href="https://trendshift.io/repositories/69722?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-69722" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/69722/daily" alt="FailproofAI%2Ffailproofai | Trendshift" width="250" height="55"/></a>

[![npm](https://img.shields.io/npm/v/failproofai?style=flat-square&color=CB3837)](https://www.npmjs.com/package/failproofai)
[![CI](https://img.shields.io/github/actions/workflow/status/failproofai/failproofai/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/failproofai/failproofai/actions)
[![Supply Chain](https://img.shields.io/badge/supply%20chain-secure-brightgreen?style=flat-square)](https://github.com/failproofai/failproofai/actions/workflows/osv-scanner.yml)
[![Discord](https://img.shields.io/badge/Discord-join%20us-5865F2?style=flat-square&logo=discord)](https://discord.befailproof.ai/)
[![Reddit](https://img.shields.io/badge/Reddit-r%2Ffailproofai-FF4500?style=flat-square&logo=reddit)](https://www.reddit.com/r/failproofai/)
[![Docs](https://img.shields.io/badge/docs-befailproof.ai-002CA7?style=flat-square)](https://docs.befailproof.ai/)
[![License](https://img.shields.io/badge/license-MIT%20%2B%20Commons%20Clause-blue?style=flat-square)](../../LICENSE)

**翻译版本：** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## 打造永不失败的 Agent。

你的 Agent 在错误目录下执行了 `rm -rf`，把 `.env` 读进了上下文，花了四十分钟反复重试同一个失败的调用，然后告诉你任务已完成。
**Failproof AI 运行在你 Agent 的运行时中，监听其触发的每一个 hook 事件**：会话启动、每条提示词、每次工具调用及其结果、子 Agent 的启动、上下文即将压缩的时刻，以及它尝试停止的瞬间。**它可以对任意事件采取行动**：在错误操作执行前将其拦截、在运行过程中引导 Agent 转向，或在它过早退出时让其继续工作。与此同时，它从每一次失败中学习，让你的 Agent 执行框架随着每次运行持续进化。

**37% → 69%** 的任务成功率提升，针对策略识别到的失败场景。相同模型，无需微调
（[FIRE 研究](https://befailproof.ai/research/runtime-policies/)）<br />
**~0.7 ms** p50 每次策略检查耗时，由热路径中的 Rust 守护进程驱动<br />
**12 个 Agent 执行框架**，统一策略 API：Claude Code、Codex、Cursor、Hermes、OpenClaw 等

开源免费，即刻上手。安装 CLI，连接 Failproof Cloud，即可基于你 Agent 的真实历史数据运行首次审计。

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## 支持的执行框架

共十二个执行框架，分为两类：十个编程 CLI，以及两个对话与助手网关（Hermes、OpenClaw）。

正在基于任意框架（或不依赖框架）构建自己的 Agent？可通过
[Python SDK](https://docs.befailproof.ai/reference/custom-agents) 或
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript)
上报运行数据，获得追踪、会话、评估和审计能力。在自定义运行时中实施强制执行需要在你的运行时中加入 hook。[联系我们](mailto:support@befailproof.ai)，我们来帮你完成接入。

{/* A 6-column table instead of inline <img> runs: table columns never re-wrap,
     so the grid stays 2×6 at any window width (scrolling on very narrow screens
     instead of collapsing into ragged orphan rows). */}
<table align="center">
  <tr>
    <td align="center" width="96">
      <a href="https://claude.com/claude-code" title="Claude Code">
        <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/claude.svg" alt="Claude Code" width="56" height="56" />
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://learn.chatgpt.com" title="OpenAI Codex">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/openai-dark.svg" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/openai-light.svg" alt="OpenAI Codex" width="56" height="56" />
        </picture>
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://github.com/features/copilot/cli" title="GitHub Copilot CLI">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/copilot-dark.svg" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/copilot-light.svg" alt="GitHub Copilot" width="56" height="56" />
        </picture>
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://cursor.com" title="Cursor Agent CLI">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/cursor-dark.svg" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/cursor-light.svg" alt="Cursor Agent" width="56" height="56" />
        </picture>
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://opencode.ai/" title="OpenCode">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/opencode-dark.svg" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/opencode-light.svg" alt="OpenCode" width="56" height="56" />
        </picture>
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://pi.dev/" title="Pi (pi-coding-agent)">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/pi-dark.svg" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/pi-light.svg" alt="Pi" width="56" height="56" />
        </picture>
      </a>
    </td>
  </tr>
  <tr>
    <td align="center" width="96">
      <a href="https://hermes-agent.nousresearch.com/" title="Hermes (hermes-agent)">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/hermes-dark.svg" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/hermes-light.svg" alt="Hermes" width="56" height="56" />
        </picture>
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://openclaw.ai/" title="OpenClaw (openclaw gateway)">
        <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/openclaw.svg" alt="OpenClaw" width="56" height="56" />
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://factory.ai/" title="Factory Droid (droid)">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/factory-dark.png" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/factory-light.png" alt="Factory Droid" width="56" height="56" />
        </picture>
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://devin.ai" title="Devin CLI (Cognition)">
        <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/devin.svg" alt="Devin CLI" width="56" height="56" />
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://antigravity.google" title="Antigravity CLI (agy)">
        <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/antigravity.svg" alt="Antigravity CLI" width="56" height="56" />
      </a>
    </td>
    <td align="center" width="96">
      <a href="https://goose-docs.ai/" title="Goose (codename goose)">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/goose-dark.svg" />
          <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/assets/logos/goose-light.svg" alt="Goose" width="56" height="56" />
        </picture>
      </a>
    </td>
  </tr>
</table>

---

## 快速上手：找出 Agent 的失败点，然后彻底消除

```sh
npm install -g failproofai
failproofai config                # 接入你的 Agent，连接 Failproof Cloud（免费）
failproofai backfill --since 7d   # 导入磁盘上已有的最近一周运行数据
```

1. **连接。** `failproofai config` 自动发现此机器上的所有 Agent，逐一进行 hook 接入，启动后台守护进程，并在浏览器中完成 Failproof Cloud 登录。还没有账号？直接在登录页面免费注册即可。
2. **回填。** 你的 Agent 已经运行了数周，这些历史数据就存在本机上。`failproofai backfill --since 7d` 可上传最近七天的数据（[查看各框架支持情况](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)），让你从真实证据出发，而不是面对一个空白仪表盘。
3. **审计。** 运行数据一落地，Cloud 便自动启动首次审计。它读取你的会话，将问题聚类为具名失败模式，并将每种模式转化为一条**洞察**，附带证明该问题存在的会话记录。免费计划每月包含一次审计。
4. **接入专为你的 Agent 定制的策略。** 打开一条洞察，点击**阻止此问题 →**。Failproof AI 会针对该具体失败起草一条策略，并对照你 Agent 过去的工具调用记录进行测试。之后你可以将其推送到每一台机器，选择先观察还是立即强制执行。

正在配置 CI、容器，或让 Agent 自动执行安装？`failproofai config` 检测到无人值守时，会直接应用默认配置，无需交互提示。

---

## 一套策略，适配所有执行框架

每个执行框架都有自己的"方言"：
- Claude Code 读取 JSON 格式的判决结果，而 Factory 的 droid 只在退出码为 2 时才会停止。
- Cursor 通过 `followup_message` 强制触发新一轮对话。
- OpenCode 和 OpenClaw 完全没有 shell hook，只有进程内插件；Hermes 则加载原生 Python 插件。
- 就连 shell 工具也有六个名字：`Bash`、`terminal`、`Execute`、`shell`、`run_command`、`exec`。

Failproof AI 将这一切统一翻译：
- 每个事件都映射到统一的 29 个规范事件集合（`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`SubagentStop`、`PreCompact`、`Stop` 等）。
- 每个工具名称和参数都映射到统一的规范形式。
- 每条判决结果都被翻译回该执行框架所能识别的精确格式。

因此，一条针对 `Bash` 编写的策略，可以在 Claude Code、Codex、Hermes 和 Goose 中拦截同一命令。一条"停止前先跑测试"的关卡，可以在所有支持轮次结束 hook 的执行框架上将 Agent 送回工作。

每份契约都经过对应 CLI 的验证并固定下来，记录验证时所用版本，存入一个能力矩阵，测试套件会对其中的每项声明进行核对。工具调用前的拦截已在全部十二个执行框架上验证通过；轮次结束关卡在八个上验证通过。[各框架能力矩阵](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)详细列出了每个框架支持哪些事件。

---

## 策略，专为你的 Agent 量身定制

策略可以监听上述任意事件。在工具调用发生前，它可以直接拦截命令。当提示词到达时，它可以补充上下文。当 Agent 尝试停止时，它可以让其回去把任务完成。无论做出何种决定，Agent 都会被告知原因。策略有两种类型，可以混合使用：

- **代码策略。** 普通 JavaScript，适用于所有能精确判断的场景：路径、命令、参数、限制条件。就是普通代码，因此也可以调用你自己的模型。
- **决策模型策略。** 用自然语言描述的是/否问题，由我们的快速分类器 Jev 针对每次调用、结合用户实际意图进行判断。你请求的 `rm -rf build/` 可以通过；悄悄混入计划的 `rm -rf ~` 则会被拦截。适用于任何正则表达式无法处理的判断性场景。

**两种都不需要你亲自编写。** Failproof AI 会替你撰写。在 Cloud 中打开一条洞察并点击**阻止此问题 →**，或用一句话描述规则，Failproof AI 便会起草策略，对照你 Agent 过去的工具调用记录进行测试，然后推送到每一台机器，先观察或立即强制执行，由你决定。

以下是策略能捕获的一些示例，以及相应的处理方式：

| 示例 | 捕获内容 | 处理方式 |
|---|---|---|
| `block-env-files` | 读取 `.env` 及其他密钥文件 | **拦截** |
| `block-kubectl` | 未经审查的生产基础设施变更 | **拦截** |
| `warn-destructive-sql` | `DROP`、`TRUNCATE`、无条件 `DELETE` | **警告** Agent 并让其自行决定 |
| `warn-repeated-tool-calls` | Agent 对同一失败调用陷入循环 | **警告** Agent 更换方案 |
| `no-refunds-over-limit` *（自定义）* | 客服 Agent 批准超出权限的退款 | 由你决定 |
| `no-production-writes` *（自定义）* | 对生产路径的文件写入和编辑（下方代码所示；不检查 shell 命令） | **拦截** |

想自己编写策略？将其保存到 `.failproofai/policies/` 目录下，例如命名为 `no-production-writes-policies.mjs`，它会自动加载（[命名规则](https://docs.befailproof.ai/reference/policy-sdk#convention-files)）。提交到代码库后，所有运行 Failproof AI 的团队成员在下次拉取时即可获得该策略。

```js
import { customPolicies, deny, allow } from "failproofai";

customPolicies.add({
  name: "no-production-writes",
  match: { events: ["PreToolUse"] },
  fn: async (ctx) => {
    if (!["Write", "Edit"].includes(ctx.toolName ?? "")) return allow();
    if (ctx.toolInput?.file_path?.includes("production"))
      return deny("Writes to production paths are blocked.");
    return allow();
  },
});
```

每条策略返回三种决定之一：`allow()`、`deny(message)` 或 `instruct(message)`。最后一种是默默发力的超级能力。它不会让 Agent 一头撞墙，而是引导它前进（"停止前先跑测试"、"使用预发布数据库"），Agent 会自行修正方向。

→ [编写策略](https://docs.befailproof.ai/policies/editor) ·
[决策模型策略](https://docs.befailproof.ai/policies/jev) ·
[更多示例](https://docs.befailproof.ai/policies/packs)

---

## 专为自主运行的 Agent 而构建

零开销的检查可以随时对每个事件运行。这正是让你赋予 Agent 更多自主权（而非更少）的基础：

- **亚毫秒级，覆盖每个事件。** `failproofaid` 是一个 Rust 守护进程，在仅限所有者访问的 Unix socket 后面维护着一个预热的策略工作进程。原本耗时约 700 ms 的检查，现在 p50 仅需约 0.7 ms，因此策略可以监听每个会话的每个事件，而 Agent 完全感知不到任何延迟。[我们是如何做到的 →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **始终在线，即使你不在。** 它从启动时就作为系统服务运行，无需登录。夜间任务、定时任务和分离会话享有与终端中运行的任务相同的保护。
- **单一守护进程，始终同步。** 同一个进程负责将所有运行数据上传到 Cloud，并保持你的策略始终最新，因此你批准的策略无需重新部署即可覆盖每台机器。
- **Agent 能主动汇报卡点。** [Self Reports](https://docs.befailproof.ai/self-reports) 为每个 Agent 提供一个 `report` 工具，用于上报循环、凭证失效、缺少上下文或无法完成的请求。任何策略都无法拦截该调用，每条报告都附在对应会话上，让你无需阅读每份对话记录就能看到 Agent 的卡点所在。该功能默认开启；`failproofai self-report disable`（或 Cloud 开关）可将其关闭。

---

## Failproof Cloud：持续自我进化的执行框架

通用护栏是为所有人的 Agent 编写的。Failproof Cloud 则是专为**你的** Agent 打造的，基于**你自己的 Agent 运行追踪数据**，无论你运行一个还是一百个 Agent。

每次运行都为一个持续改进执行框架的循环提供输入：

1. **追踪。** 每条提示词、模型调用、工具调用及结果，实时可回放，并行子 Agent 拥有独立泳道，记录延迟、成本和上下文窗口，支持对所有数据进行 SQL 查询。
2. **审计。** 审计按计划读取你的会话，将问题聚类为具名失败模式：专属于你的 Agent 的循环、错误工具调用和静默放弃。每种模式成为一条**洞察**，由证明它存在的会话作为支撑。
3. **检查。** 将一条洞察转化为评估项，之后每个新会话都会被评分，评分方式可以是代码、决策模型、LLM 评判或 Agent 评判。当失败重现时，告警通过 Slack、邮件或签名 webhook 触达你。
4. **修复。** 点击**阻止此问题 →**，Failproof AI 为该具体失败编写策略，对照你 Agent 过去的工具调用记录进行测试，然后推送上线，先观察或立即强制执行。
5. **循环。** 下一次审计在该失败已无法发生的追踪数据上运行，并发现下一个问题。

模型永不改变。围绕它的执行框架从每一次失败中学习。这正是我们 [FIRE 研究](https://befailproof.ai/research/runtime-policies/) 背后的理念——基于 Agent 失败数据提炼的策略，在识别到的失败场景上将任务成功率从 **37% 提升至 69%**。相同模型，无需微调。

> "审计功能改变了我们的运营方式。现在我们的故障更少、算力浪费更少、交付速度更快。"
> — Pratheep Velicherla，Testsigma 首席技术官

用自然语言向 **failproof agent** 询问任何关于你 Agent 的问题，或通过 [MCP server](https://docs.befailproof.ai/reference/mcp)、[Slack](https://docs.befailproof.ai/reference/slack) 和 `fp` CLI 将相同数据接入你自己的工具。

从免费计划开始，支持一个 Agent：每月 5,000 次运行，无需绑卡。企业版计划支持在你自己的集群中自托管。

→ [免费开始](https://app.befailproof.ai) ·
[定价](https://befailproof.ai/pricing) ·
[快速上手](https://docs.befailproof.ai/start/quickstart) ·
[预约演示](https://befailproof.ai/get-a-demo)

---

## 文档

| 入门 | |
|---|---|
| [快速上手](https://docs.befailproof.ai/start/quickstart) | 安装、接入执行框架、查看首次运行 |
| [核心概念](https://docs.befailproof.ai/start/concepts) | hook 系统的工作原理 |
| [支持的执行框架](https://docs.befailproof.ai/reference/harnesses) | 全部 12 个，以及各自的强制执行能力 |

| 观测 | |
|---|---|
| [会话](https://docs.befailproof.ai/sessions/overview) | 追踪一次运行：模型、工具、错误、延迟 |
| [读懂追踪](https://docs.befailproof.ai/sessions/read-a-trace) | 执行图告诉你什么 |
| [审计](https://docs.befailproof.ai/audits/overview) | 在大量会话中发现失败模式 |
| [评估](https://docs.befailproof.ai/evaluations/overview) | 用代码、决策模型或 LLM 评判对每个会话评分 |

| 执行 | |
|---|---|
| [编写策略](https://docs.befailproof.ai/policies/editor) | 从洞察出发、从一句话出发，或直接写代码 |
| [决策模型策略](https://docs.befailproof.ai/policies/jev) | Jev 对照用户意图判断每次调用 |
| [配置](https://docs.befailproof.ai/policies/local-configuration) | 配置作用域、合并规则和策略参数 |

| 接入自定义 Agent | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | 从没有执行框架的 Agent 上报运行数据 |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | 从 Node Agent 上报相同事件 |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct` 参考文档 |

---

## 许可证

MIT 附加 [Commons Clause](https://commonsclause.com/) —— 允许内部和个人使用；将 failproofai 本身用于商业转售需要单独签订协议。完整条款见 [LICENSE](../../LICENSE)。

---

## 参与贡献

请参阅 [CONTRIBUTING.md](../../CONTRIBUTING.md)。欢迎贡献新策略、边界情况处理和翻译。

---

由 [befailproof.ai](https://befailproof.ai) 在旧金山和班加罗尔用 ❤️ 打造。
