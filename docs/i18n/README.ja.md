> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | **🇯🇵 日本語** | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**翻訳:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## 絶対に失敗しないエージェントを。

あなたのエージェントが間違ったディレクトリで `rm -rf` を実行した。`.env` をコンテキストに読み込んだ。
壊れた呼び出しを40分間リトライし続け、タスクが完了したと報告した。
**Failproof はエージェントのランタイムに常駐し、発火するすべてのフックイベントを受け取ります**: セッション開始、あらゆるプロンプト、あらゆるツール呼び出しとその結果、サブエージェントの起動、コンテキストの圧縮直前、停止しようとする瞬間。**それぞれに対してアクションを取れます**: 実行前に不正な操作をブロックし、実行中にエージェントを誘導し、早期終了しようとしたら作業に戻らせる。そして、あらゆる失敗から学習するため、エージェントのハーネスは実行を重ねるごとに改善されます。

**37% → 69%** のタスク成功率向上（ポリシーが認識した失敗に対して）。同じモデル、ファインチューニングなし
([FIRE study](https://befailproof.ai/research/runtime-policies/))<br />
**〜0.7 ms** p50 ポリシーチェックあたり、ホットパスのRustデーモンによる<br />
**12のエージェントハーネス**、ひとつのポリシーAPI: Claude Code、Codex、Cursor、Hermes、OpenClaw など

オープンソースで無料から始められます。CLIをインストールし、Failproof Cloudに接続すれば、エージェントの実際の履歴に基づく最初の監査がすぐに開始されます。

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## 対応ハーネス

2種類12のハーネス: コーディングCLI 10種と、チャット・アシスタントゲートウェイ 2種（Hermes、OpenClaw）。

独自のエージェントを構築中で、フレームワークの有無を問わない場合は、
[Python SDK](https://docs.befailproof.ai/reference/custom-agents) または
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript)
を通じてエージェントの実行を報告できます。トレーシング、セッション、評価、監査機能が利用できます。エンフォースメントには、あなた自身のランタイムにフックが必要です。[お問い合わせください](mailto:support@befailproof.ai)。対応方法をご案内します。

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

## はじめに: エージェントの失敗箇所を特定し、防止する

```sh
npm install -g failproofai
failproofai config                # エージェントにフックを設定し、Failproof Cloud（無料）に接続
failproofai backfill --since 7d   # ディスク上の直近1週間の実行履歴を取り込む
```

1. **接続する。** `failproofai config` はこのマシン上のすべてのエージェントを検出し、それぞれにフックを設定し、バックグラウンドデーモンを起動して、ブラウザ経由で Failproof Cloud にサインインします。アカウントがない場合は、その場で無料プランで作成できます。
2. **バックフィルする。** エージェントはすでに数週間動き続けており、その履歴はこのマシン上にあります。`failproofai backfill --since 7d` で直近7日分を送信すれば（[対応ハーネスはこちら](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)）、空のダッシュボードではなく実際のデータからスタートできます。
3. **監査する。** 実行データが届いた瞬間、Cloudが自動的に最初の監査を開始します。セッションを読み込み、問題点を名前付きの失敗モードにクラスタリングし、それぞれを**インサイト**として、根拠となるセッションとともに提示します。無料プランでは月次監査が含まれます。
4. **エージェントに合わせたポリシーを適用する。** インサイトを開いて **prevent this →** をクリックします。Failproofがその失敗に対するポリシーを作成し、エージェントの過去のツール呼び出しに対してテストします。その後、観察モードまたは即時エンフォースメントとして全マシンに展開できます。

CIやコンテナのセットアップ中、またはエージェントにインストールを任せている場合は、`failproofai config` が対話できないことを検出し、プロンプトなしにデフォルト設定を適用します。

---

## ひとつのポリシーで、すべてのハーネスに対応

各ハーネスはそれぞれ独自の方言を使います:
- Claude Code はJSON形式の判定結果を読み取りますが、Factory の droid は終了コード2でしか停止しません。
- Cursor は `followup_message` で次のターンを強制します。
- OpenCode と OpenClaw にはシェルフックがなく、プロセス内プラグインのみ対応しており、Hermes はネイティブのPythonプラグインをロードします。
- シェルツールでさえ、`Bash`、`terminal`、`Execute`、`shell`、`run_command`、`exec` の6つの名前があります。

Failproof はこれらをすべて変換します:
- すべてのイベントは29種類の正規セット（`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`SubagentStop`、`PreCompact`、`Stop` など）にマッピングされます。
- すべてのツール名と引数は、ひとつの正規形式にマッピングされます。
- すべての判定結果は、各ハーネスが解釈できる正確な形式に変換されます。

そのため、`Bash` に対して一度書かれたポリシーが、Claude Code、Codex、Hermes、Goose で同じコマンドをブロックします。「停止前にテストを実行する」というゲートは、ターン終了フックを持つすべてのハーネスでエージェントを作業に戻します。

各契約はそのCLIに対して検証・固定されており、検証内容とともにテストスイートがすべての主張を検証するケイパビリティマトリクスに記載されています。ツール実行前のブロックは12のハーネスすべてで検証済み、ターン終了ゲートは8つで検証済みです。[ハーネスごとのマトリクス](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)で、各ハーネスが対応するイベントを正確に確認できます。

---

## あなたのエージェントのために書かれたポリシー

ポリシーはこれらのイベントのいずれかをリッスンできます。ツール呼び出しの前には、コマンドを完全にブロックできます。プロンプトが届いたときは、コンテキストを追加できます。エージェントが停止しようとしたときは、タスクを完了させるために送り返すことができます。エージェントにはその理由が必ず伝えられます。ポリシーには2種類あり、組み合わせて使えます:

- **コード。** パス、コマンド、引数、制限など、正確に検査できるものは普通のJavaScriptで書けます。コードなので、独自のモデルを呼び出すこともできます。
- **決定モデル。** ユーザーが実際に何を依頼したかに対して、各呼び出しについて高速分類器のJevが回答するシンプルなYes/Noの質問です。あなたが依頼した `rm -rf build/` は通りますが、プランに紛れ込んだ `rm -rf ~` は通りません。正規表現では判断できない場合に使用します。

**どちらも自分で書く必要はありません。** Failproof が代わりに作成します。Cloud でインサイトを開いて **prevent this →** をクリックするか、ルールを一文で説明するだけです。Failproof がポリシーを作成し、エージェントの過去のツール呼び出しに対してテストし、観察モードまたは即時エンフォースメントとして全マシンに展開します。

ポリシーが検出できることとその対応の例をいくつか示します:

| 例 | 検出内容 | 対応 |
|---|---|---|
| `block-env-files` | `.env` やその他のシークレットファイルの読み取り | **ブロック** |
| `block-kubectl` | レビューされていない本番インフラへの変更 | **ブロック** |
| `warn-destructive-sql` | `DROP`、`TRUNCATE`、条件なしの `DELETE` | エージェントに**警告**して判断させる |
| `warn-repeated-tool-calls` | 同じ失敗した呼び出しをループするエージェント | アプローチを変えるよう**警告** |
| `no-refunds-over-limit` *(独自)* | 許可されていない返金を承認するサポートエージェント | 任意の対応 |
| `no-production-writes` *(独自)* | 本番パスへのファイル書き込みと編集（下記コード参照。シェルコマンドはチェックされません） | **ブロック** |

自分でポリシーを書く場合は、`.failproofai/policies/` に `no-production-writes-policies.mjs` のような名前で保存すると自動的に読み込まれます（[命名規則](https://docs.befailproof.ai/reference/policy-sdk#convention-files)）。コミットすれば、Failproof を実行するすべてのチームメンバーが次のプルで取得できます。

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

すべてのポリシーは3つの決定のいずれかを返します: `allow()`、`deny(message)`、または `instruct(message)`。最後のものが静かなスーパーパワーです。エージェントを壁に衝突させる代わりに、方向を誘導し（「停止前にテストを実行してください」、「ステージングデータベースを使用してください」）、エージェントが自律的にコースを修正します。

→ [ポリシーを書く](https://docs.befailproof.ai/policies/editor) ·
[決定モデルポリシー](https://docs.befailproof.ai/policies/jev) ·
[その他の例](https://docs.befailproof.ai/policies/packs)

---

## 自律的に動くエージェントのために設計された

コストのかからないチェックは、常時すべてのイベントで実行できます。これにより、エージェントに与える自律性を減らすのではなく、増やすことができます:

- **サブミリ秒、すべてのイベントで。** `failproofaid` はオーナー専用のUnixソケットの背後にウォームアップ済みのポリシーワーカーを持つRustデーモンです。以前は〜700 msかかっていたチェックが、p50で〜0.7 msになりました。ポリシーがすべてのセッションのすべてのイベントを監視しても、エージェントはその存在を感じません。[どのように実現したか →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **あなたがいなくても、常に稼働。** ログイン不要で、起動時からシステムサービスとして動作します。夜間ジョブ、cronの実行、デタッチされたセッションもターミナル内のものと同じ保護を受けます。
- **常に同期された、ひとつのデーモン。** 同じプロセスがすべての実行をCloudに送信し、ポリシーを最新の状態に保つため、承認したポリシーは再デプロイなしにすべてのマシンに届きます。
- **行き詰まりを報告するエージェント。** [Self Reports](https://docs.befailproof.ai/self-reports) により、すべてのエージェントにループ、壊れた認証情報、不足しているコンテキスト、実行できないリクエストを報告するための `report` ツールが付与されます。この呼び出しはポリシーでブロックできず、各レポートはセッションに記録されるため、すべてのトランスクリプトを読まなくてもエージェントがどこで詰まるかを把握できます。デフォルトで有効です。`failproofai self-report disable`（またはCloudのスイッチ）で無効にできます。

---

## Failproof Cloud: 自己改善するハーネス

汎用のガードレールはすべての人のエージェントのために書かれています。Failproof Cloud は、1つのエージェントを運用していても100のエージェントを運用していても、**あなたのエージェント自身のトレース**から**あなたのエージェントのために**構築されます。

すべての実行がフィードバックループを形成し、エージェントを取り巻くハーネスを改善します:

1. **トレース。** すべてのプロンプト、モデル呼び出し、ツール呼び出しとその結果をライブかつリプレイ可能な形で記録。並列サブエージェントは独立したレーンで表示され、レイテンシ、コスト、コンテキストウィンドウ、そしてそれらすべてに対するSQLクエリを利用できます。
2. **監査。** スケジュールに沿ってセッションを読み込み、問題点をあなたのエージェント固有の名前付き失敗モード（ループ、誤ったツール使用、静かな諦め）にクラスタリングします。各失敗モードは根拠となるセッションとともに**インサイト**になります。
3. **チェック。** インサイトをevalに変換すると、すべての新しいセッションがコード、決定モデル、LLMジャッジ、またはエージェントによってスコアリングされます。失敗が再発すると、Slack、メール、または署名付きWebhookでアラートが届きます。
4. **修正。** **prevent this →** をクリックすると、Failproofがその失敗に対するポリシーを作成します。エージェントの過去のツール呼び出しに対してポリシーをテストし、観察モードまたは即時エンフォースメントとして展開します。
5. **繰り返す。** 次の監査は、その失敗がもはや発生しえないトレースに対して実行され、次の問題を発見します。

モデルは変わりません。それを取り巻くハーネスがあらゆる失敗から学習します。これが[FIRE study](https://befailproof.ai/research/runtime-policies/)の背後にある考え方です。エージェントの失敗から導き出されたポリシーにより、認識された失敗に対するタスク成功率が**37%から69%**に向上しました。同じモデル、ファインチューニングなし。

> 「監査機能が私たちの運用方法を変えました。インシデントが減り、コンピューティングの無駄が削減され、リリーススピードが向上しました。」
> — Pratheep Velicherla, CTO, Testsigma

**failproofエージェント**に自然言語でエージェントについて何でも質問できます。また、[MCPサーバー](https://docs.befailproof.ai/reference/mcp)、[Slack](https://docs.befailproof.ai/reference/slack)、`fp` CLIを通じて同じデータを独自のツールに取り込むこともできます。

無料プランで1つのエージェントから始められます: 月5,000実行、カード不要。自社クラスター内へのセルフホスティングはエンタープライズプランで利用できます。

→ [無料で始める](https://app.befailproof.ai) ·
[料金](https://befailproof.ai/pricing) ·
[クイックスタート](https://docs.befailproof.ai/start/quickstart) ·
[デモを予約する](https://befailproof.ai/get-a-demo)

---

## ドキュメント

| 開始 | |
|---|---|
| [クイックスタート](https://docs.befailproof.ai/start/quickstart) | インストール、ハーネスの接続、最初の実行を確認 |
| [コンセプト](https://docs.befailproof.ai/start/concepts) | フックシステムの仕組み |
| [対応ハーネス](https://docs.befailproof.ai/reference/harnesses) | 全12種と各ハーネスで実施できるエンフォースメント |

| 観察 | |
|---|---|
| [セッション](https://docs.befailproof.ai/sessions/overview) | 実行を追跡する: モデル、ツール、エラー、レイテンシ |
| [トレースの読み方](https://docs.befailproof.ai/sessions/read-a-trace) | 実行グラフが伝えること |
| [監査](https://docs.befailproof.ai/audits/overview) | 多くのセッションにわたる失敗パターンを発見する |
| [評価](https://docs.befailproof.ai/evaluations/overview) | コード、決定モデル、またはLLMジャッジですべてのセッションをスコアリング |

| エンフォースメント | |
|---|---|
| [ポリシーを書く](https://docs.befailproof.ai/policies/editor) | インサイトから、一文から、またはコードで |
| [決定モデルポリシー](https://docs.befailproof.ai/policies/jev) | Jevがユーザーの依頼内容と照らし合わせて呼び出しを判定 |
| [設定](https://docs.befailproof.ai/policies/local-configuration) | 設定スコープ、マージルール、ポリシーパラメータ |

| 独自エージェントへの組み込み | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | ハーネスのないエージェントから実行を報告 |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | Node エージェントから同じイベントを取得 |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct` リファレンス |

---

## ライセンス

MIT と [Commons Clause](https://commonsclause.com/) の組み合わせ — 社内および個人使用は無料。failproofai 自体の商用再販には別途契約が必要です。全文は [LICENSE](../../LICENSE) をご覧ください。

---

## コントリビューション

[CONTRIBUTING.md](../../CONTRIBUTING.md) をご覧ください。新しいポリシー、エッジケース、翻訳はいずれも歓迎します。

---

❤️ を込めて [befailproof.ai](https://befailproof.ai) がサンフランシスコとベンガルールで開発。
