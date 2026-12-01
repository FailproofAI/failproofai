> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | **🇰🇷 한국어** | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**번역:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## 절대 실패하지 않는 에이전트를 배포하세요.

에이전트가 잘못된 디렉터리에서 `rm -rf`를 실행했습니다. `.env` 파일을 컨텍스트로 읽어들였습니다.
같은 오류 호출을 40분 동안 반복하더니, 작업이 완료됐다고 보고했습니다.
**Failproof는 에이전트의 런타임 안에 존재하며 에이전트가 발생시키는 모든 훅 이벤트를 감지합니다**: 세션 시작, 모든 프롬프트, 모든 도구 호출과 그 결과, 서브 에이전트 생성, 컨텍스트 압축 직전, 에이전트가 종료를 시도하는 순간까지. **그리고 그 모든 이벤트에 개입할 수 있습니다**: 실행 전에 위험한 동작을 차단하고, 실행 중에 에이전트 방향을 조정하며, 너무 일찍 종료하려 할 때 다시 작업으로 되돌립니다. 그런 다음 모든 실패로부터 학습하여, 실행을 거듭할수록 에이전트 하네스가 더 나아집니다.

**37% → 69%** — 정책이 인식한 실패 케이스에서의 작업 성공률 향상. 동일한 모델, 파인튜닝 없음
([FIRE 연구](https://befailproof.ai/research/runtime-policies/))<br />
**~0.7 ms** — 정책 검사당 p50 지연 시간, 핫 패스에서 실행되는 Rust 데몬<br />
**12개 에이전트 하네스**, 단일 정책 API: Claude Code, Codex, Cursor, Hermes, OpenClaw 등

오픈 소스이며 무료로 시작할 수 있습니다. CLI를 설치하고 Failproof Cloud에 연결하면, 에이전트의 실제 실행 기록을 바탕으로 첫 번째 감사가 시작됩니다.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## 지원 하네스

두 가지 클래스로 나뉘는 12개의 하네스: 10개의 코딩 CLI와 2개의 채팅·어시스턴트 게이트웨이(Hermes, OpenClaw).

자체 프레임워크 위에서, 혹은 프레임워크 없이 직접 에이전트를 만들고 있나요? [Python SDK](https://docs.befailproof.ai/reference/custom-agents) 또는 [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript)를 통해 실행 결과를 보고하면 트레이싱, 세션, 평가, 감사 기능을 모두 활용할 수 있습니다. 해당 환경에서의 정책 집행은 자체 런타임에 훅을 추가해야 합니다. [저희에게 문의](mailto:support@befailproof.ai)하시면 함께 방법을 찾아드립니다.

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

## 시작하기: 에이전트가 실패하는 지점을 찾고, 막으세요

```sh
npm install -g failproofai
failproofai config                # 에이전트에 훅을 연결하고 Failproof Cloud에 접속(무료)
failproofai backfill --since 7d   # 디스크에 이미 저장된 지난 1주일치 실행 기록 가져오기
```

1. **연결.** `failproofai config`는 이 머신의 모든 에이전트를 찾아 각각에 훅을 연결하고, 백그라운드 데몬을 시작한 뒤, 브라우저에서 Failproof Cloud 로그인을 안내합니다. 계정이 없으신가요? 바로 그 자리에서 무료 플랜으로 만드세요.
2. **백필.** 에이전트는 이미 몇 주째 실행되어 왔고, 그 기록이 이 머신에 남아 있습니다. `failproofai backfill --since 7d`로 최근 7일치를 전송하면([지원 하네스 목록](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)), 빈 대시보드 대신 실제 데이터로 시작할 수 있습니다.
3. **감사.** 실행 기록이 도착하는 순간, Cloud가 자동으로 첫 번째 감사를 시작합니다. 세션을 분석하고, 문제점을 이름 붙인 실패 모드로 클러스터링한 뒤, 이를 증거 세션과 함께 **인사이트**로 제공합니다. 무료 플랜은 매월 감사를 포함합니다.
4. **에이전트 맞춤 정책 적용.** 인사이트를 열고 **prevent this →** 버튼을 누르세요. Failproof가 해당 실패에 꼭 맞는 정책을 작성하고, 에이전트의 과거 도구 호출에 테스트합니다. 이후 모든 머신에 배포할 수 있으며, 먼저 관찰 모드로 시작하거나 즉시 적용할 수 있습니다.

CI, 컨테이너를 설정하거나 에이전트가 직접 설치를 실행하는 경우, `failproofai config`는 대화 상대가 없음을 감지하고 프롬프트 없이 기본값을 적용합니다.

---

## 하나의 정책, 모든 하네스

각 하네스는 저마다의 방언을 사용합니다:
- Claude Code는 JSON 판정 결과를 읽는 반면, Factory의 droid는 종료 코드 2에서만 중단됩니다.
- Cursor는 `followup_message`로 다음 턴을 강제합니다.
- OpenCode와 OpenClaw는 셸 훅이 전혀 없고, 오직 인-프로세스 플러그인만 있으며, Hermes는 네이티브 Python 플러그인을 로드합니다.
- 셸 도구 하나만 해도 이름이 여섯 가지입니다: `Bash`, `terminal`, `Execute`, `shell`, `run_command`, `exec`.

Failproof가 이 모든 것을 번역합니다:
- 모든 이벤트는 29개의 단일 표준 집합으로 매핑됩니다(`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop` 등).
- 모든 도구 이름과 인수는 단일 표준 형식으로 매핑됩니다.
- 모든 판정은 해당 하네스가 이해하는 정확한 형태로 다시 번역됩니다.

따라서 `Bash`를 대상으로 한 번만 작성된 정책이 Claude Code, Codex, Hermes, Goose에서 동일한 명령을 차단합니다. "종료 전에 테스트를 실행하라"는 게이트는 턴 종료 훅을 가진 모든 하네스에서 에이전트를 작업으로 되돌립니다.

각 계약은 해당 CLI를 대상으로 검증되고, 검증에 사용된 버전과 함께 테스트 스위트가 모든 클레임을 검증하는 역량 매트릭스에 고정됩니다. 도구 실행 전 차단은 12개 하네스 모두에서 검증되었으며, 턴 종료 게이트는 8개에서 검증되었습니다. [하네스별 매트릭스](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)에서 각 하네스가 어떤 이벤트를 지원하는지 정확히 확인할 수 있습니다.

---

## 에이전트를 위해 작성된 정책

정책은 앞서 언급한 모든 이벤트를 감지할 수 있습니다. 도구 호출 전에는 명령을 완전히 차단할 수 있고, 프롬프트가 도착하면 컨텍스트를 추가할 수 있으며, 에이전트가 종료를 시도할 때는 작업을 마저 완료하도록 되돌릴 수 있습니다. 어떤 결정을 내리든 에이전트는 그 이유를 전달받습니다. 정책에는 두 가지 종류가 있으며 혼합해서 사용할 수 있습니다:

- **코드.** 경로, 명령, 인수, 제한 등 명확하게 검사할 수 있는 모든 것에 사용하는 순수 JavaScript입니다. 단순한 코드이므로 자체 모델을 호출할 수도 있습니다.
- **결정 모델.** Jev(빠른 분류기)가 사용자가 실제로 요청한 내용을 기준으로 각 호출에 대해 답변하는 평이한 영어 예/아니오 질문입니다. 요청한 `rm -rf build/`는 통과되지만, 계획에 슬며시 끼어든 `rm -rf ~`는 차단됩니다. 정규식으로는 판단할 수 없는 상황에 활용하세요.

**둘 다 직접 작성할 필요가 없습니다.** Failproof가 대신 작성해 드립니다. Cloud에서 인사이트를 열고 **prevent this →**를 누르거나, 한 문장으로 규칙을 설명하세요. Failproof가 정책 초안을 작성하고, 에이전트의 과거 도구 호출에 테스트한 뒤, 관찰 모드 또는 즉시 적용 방식으로 모든 머신에 배포합니다.

정책이 감지할 수 있는 항목과 대응 방식의 예시:

| 예시 | 감지 대상 | 동작 |
|---|---|---|
| `block-env-files` | `.env` 및 기타 비밀 파일 읽기 | **차단** |
| `block-kubectl` | 검토되지 않은 라이브 인프라 변경 | **차단** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, 조건 없는 `DELETE` | 에이전트에게 **경고** 후 판단 위임 |
| `warn-repeated-tool-calls` | 같은 실패 호출을 반복하는 에이전트 루프 | 접근 방식 변경 **권고** |
| `no-refunds-over-limit` *(사용자 정의)* | 허용 범위를 초과한 환불을 승인하려는 지원 에이전트 | 사용자가 결정 |
| `no-production-writes` *(사용자 정의)* | 프로덕션 경로에 대한 파일 쓰기 및 편집 (아래 코드 참조; 셸 명령은 검사 안 함) | **차단** |

직접 작성하고 싶다면? `.failproofai/policies/`에 예를 들어 `no-production-writes-policies.mjs`로 저장하면 자동으로 로드됩니다([명명 규칙](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). 커밋하면 Failproof가 실행되는 에이전트를 가진 모든 팀원이 다음 풀 시 적용받습니다.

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

모든 정책은 세 가지 결정 중 하나를 반환합니다: `allow()`, `deny(message)`, `instruct(message)`. 마지막 옵션이 조용한 핵심 기능입니다. 에이전트를 벽에 충돌시키는 대신, 방향을 제시하고("종료 전에 테스트를 실행하라", "스테이징 데이터베이스를 사용하라") 에이전트가 스스로 궤도를 수정합니다.

→ [정책 작성하기](https://docs.befailproof.ai/policies/editor) ·
[결정 모델 정책](https://docs.befailproof.ai/policies/jev) ·
[더 많은 예시](https://docs.befailproof.ai/policies/packs)

---

## 자율 실행 에이전트를 위해 설계됨

비용이 거의 없는 검사는 모든 이벤트에서, 항상 실행될 수 있습니다. 이것이 에이전트에게 더 많은 자율성을 부여할 수 있는 이유입니다:

- **모든 이벤트에서 1밀리초 이하.** `failproofaid`는 소유자 전용 Unix 소켓 뒤에서 미리 워밍된 정책 워커를 갖춘 Rust 데몬입니다. 기존에 ~700 ms가 걸리던 검사가 이제 p50 기준 ~0.7 ms로 단축되어, 정책이 모든 세션의 모든 이벤트를 감시해도 에이전트가 전혀 느끼지 못합니다. [어떻게 달성했는지 →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **당신이 없어도 항상 작동.** 부팅 시 시스템 서비스로 실행되며, 로그인이 필요 없습니다. 야간 작업, cron 실행, 분리된 세션도 터미널에서 실행 중인 것과 동일한 보호를 받습니다.
- **항상 동기화된 단일 데몬.** 동일한 프로세스가 모든 실행을 Cloud로 전송하고 정책을 최신 상태로 유지하므로, 승인한 정책이 재배포 없이 모든 머신에 반영됩니다.
- **막혔을 때 말하는 에이전트.** [Self Reports](https://docs.befailproof.ai/self-reports)는 모든 에이전트에게 루프, 손상된 자격 증명, 누락된 컨텍스트, 처리할 수 없는 요청을 보고하는 `report` 도구를 제공합니다. 어떤 정책도 이 호출을 차단할 수 없으며, 각 보고는 해당 세션에 기록되므로 모든 대화록을 읽지 않아도 에이전트가 어디서 막히는지 파악할 수 있습니다. 기본적으로 활성화되어 있으며, `failproofai self-report disable`(또는 Cloud 스위치)로 비활성화할 수 있습니다.

---

## Failproof Cloud: 스스로 발전하는 하네스

일반적인 가드레일은 모든 에이전트를 위해 작성됩니다. Failproof Cloud는 하나든 백 개든, **여러분의 에이전트 자체 트레이스**를 바탕으로 **여러분의 에이전트**를 위해 구축됩니다.

모든 실행이 에이전트를 둘러싼 하네스를 개선하는 루프에 기여합니다:

1. **트레이스.** 모든 프롬프트, 모델 호출, 도구 호출과 결과가 실시간으로 기록되고 재생 가능하며, 병렬 서브 에이전트는 각자의 레인에서 추적됩니다. 지연 시간, 비용, 컨텍스트 윈도우 정보와 함께 전체 데이터에 SQL 쿼리를 실행할 수 있습니다.
2. **감사.** 주기적으로 세션을 읽고, 잘못된 점을 이름 붙인 실패 모드로 클러스터링합니다: 에이전트 특유의 루프, 잘못된 도구 사용, 조용한 포기 등. 각각은 증거 세션과 함께 **인사이트**가 됩니다.
3. **검사.** 인사이트를 평가로 전환하면 모든 새 세션이 코드, 결정 모델, LLM 판사, 또는 에이전트에 의해 채점됩니다. 실패가 재발하면 Slack, 이메일, 또는 서명된 웹훅으로 알림이 전달됩니다.
4. **수정.** **prevent this →**를 누르면 Failproof가 해당 실패에 맞는 정책을 작성합니다. 과거 도구 호출에 정책을 테스트한 뒤, 관찰 모드 또는 즉시 적용 방식으로 배포합니다.
5. **반복.** 다음 감사는 해당 실패가 더 이상 발생할 수 없는 트레이스를 대상으로 실행되어 다음 문제를 찾아냅니다.

모델은 변하지 않습니다. 주변의 하네스가 모든 실패로부터 학습합니다. 이것이 [FIRE 연구](https://befailproof.ai/research/runtime-policies/) 뒤에 있는 아이디어로, 에이전트 실패에서 도출된 정책이 인식된 실패 케이스에서 작업 성공률을 **37%에서 69%로** 끌어올렸습니다. 동일한 모델, 파인튜닝 없음.

> "감사 기능이 우리의 운영 방식을 바꾼 부분입니다. 이제 인시던트가 줄었고,
> 컴퓨팅 낭비도 감소했으며, 배포 속도도 빨라졌습니다."
> — Pratheep Velicherla, CTO, Testsigma

**failproof 에이전트**에게 자신의 에이전트에 관해 평이한 영어로 무엇이든 물어보거나, [MCP 서버](https://docs.befailproof.ai/reference/mcp), [Slack](https://docs.befailproof.ai/reference/slack), `fp` CLI를 통해 동일한 데이터를 자체 도구로 가져올 수 있습니다.

무료 플랜으로 에이전트 하나부터 시작하세요: 월 5,000회 실행, 카드 불필요. Enterprise 플랜에서는 자체 클러스터에 셀프 호스팅이 가능합니다.

→ [무료로 시작하기](https://app.befailproof.ai) ·
[요금제](https://befailproof.ai/pricing) ·
[빠른 시작](https://docs.befailproof.ai/start/quickstart) ·
[데모 예약](https://befailproof.ai/get-a-demo)

---

## 문서

| 시작 | |
|---|---|
| [빠른 시작](https://docs.befailproof.ai/start/quickstart) | 설치, 하네스 연결, 첫 번째 실행 확인 |
| [개념](https://docs.befailproof.ai/start/concepts) | 훅 시스템의 작동 원리 |
| [지원 하네스](https://docs.befailproof.ai/reference/harnesses) | 12개 전체와 각각의 집행 가능 범위 |

| 관찰 | |
|---|---|
| [세션](https://docs.befailproof.ai/sessions/overview) | 실행 추적: 모델, 도구, 오류, 지연 시간 |
| [트레이스 읽기](https://docs.befailproof.ai/sessions/read-a-trace) | 실행 그래프가 말하는 것 |
| [감사](https://docs.befailproof.ai/audits/overview) | 여러 세션에 걸친 실패 패턴 찾기 |
| [평가](https://docs.befailproof.ai/evaluations/overview) | 코드, 결정 모델, LLM 판사로 모든 세션 채점 |

| 집행 | |
|---|---|
| [정책 작성](https://docs.befailproof.ai/policies/editor) | 인사이트에서, 한 문장으로, 또는 코드로 |
| [결정 모델 정책](https://docs.befailproof.ai/policies/jev) | Jev가 사용자 요청 기준으로 호출을 판단 |
| [설정](https://docs.befailproof.ai/policies/local-configuration) | 설정 범위, 병합 규칙, 정책 파라미터 |

| 자체 에이전트 계측 | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | 하네스 없는 에이전트에서 실행 보고 |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | Node 에이전트에서 동일한 이벤트 |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct` 레퍼런스 |

---

## 라이선스

[Commons Clause](https://commonsclause.com/)가 포함된 MIT — 내부 및 개인 사용은 무료이며, failproofai 자체의 상업적 재판매는 별도 계약이 필요합니다. 전문은 [LICENSE](../../LICENSE)를 참조하세요.

---

## 기여하기

[CONTRIBUTING.md](../../CONTRIBUTING.md)를 참조하세요. 새로운 정책, 엣지 케이스, 번역 모두 환영합니다.

---

❤️로 만든 [befailproof.ai](https://befailproof.ai), 샌프란시스코 & 벵갈루루.
