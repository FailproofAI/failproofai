> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | **🇷🇺 Русский** | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Переводы:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Развертывайте агентов, которые никогда не подведут.

Ваш агент выполнил `rm -rf` в неправильной директории. Он прочитал `.env` в контекст. Он потратил сорок минут на повторное выполнение одного и того же неработающего вызова, а затем сказал вам, что задача выполнена.
**Failproof живет в runtime вашего агента и слышит каждое событие hook, которое он запускает**: начало сессии, каждый промпт, каждый вызов инструмента и его результат, запуск суб-агентов, информация перед сжатием контекста, момент попытки остановиться. **Он может действовать на любом из них**: заблокировать плохое действие перед выполнением, изменить курс агента во время работы или отправить его обратно к работе, если он остановился слишком рано. Затем он учится на каждом отказе, так что защита вашего агента улучшается с каждым запуском.

**37% → 69%** успешность задач при отказах, распознанных политикой. Та же модель, без fine-tuning
([исследование FIRE](https://befailproof.ai/research/runtime-policies/))<br />
**~0,7 мс** p50 для каждой проверки политики, от daemon на Rust в горячем пути<br />
**12 агентских фреймворков**, один API политик: Claude Code, Codex, Cursor, Hermes, OpenClaw и другие

Открытый исходный код и бесплатный старт. Установите CLI, подключитесь к Failproof Cloud, и ваши первые аудиты запустятся на реальной истории ваших агентов.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI в действии" width="800" />
</p>

---

## Поддерживаемые фреймворки

Двенадцать фреймворков в двух категориях: десять CLI для кодирования и два шлюза чата и помощников (Hermes, OpenClaw).

Создаете собственного агента на любом фреймворке или без него? Отправляйте его запуски через [Python SDK](https://docs.befailproof.ai/reference/custom-agents) или [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript), которые предоставляют трассировку, сессии, оценки и аудиты. Для применения политик там требуется hook в вашем собственном runtime. [Свяжитесь с нами](mailto:support@befailproof.ai) и мы это сделаем.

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

## Начало работы: найдите, где ваши агенты терпят неудачу, а затем остановите это

```sh
npm install -g failproofai
failproofai config                # подключите ваших агентов, подключитесь к Failproof Cloud (бесплатно)
failproofai backfill --since 7d   # загрузите последнюю неделю запусков уже на диске
```

1. **Подключитесь.** `failproofai config` находит каждого агента на этой машине, подключается к каждому, запускает фоновый daemon и подписывает вас в Failproof Cloud в браузере. Еще нет аккаунта? Создайте его прямо там на бесплатном плане.
2. **Загрузите историю.** Ваши агенты работали неделями, и эта история уже на этой машине. `failproofai backfill --since 7d` отправляет последние семь дней ([для поддерживаемых фреймворков](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)), так что вы начинаете с реальными доказательствами вместо пустой панели управления.
3. **Аудит.** Когда запуски поступают, Cloud самостоятельно начинает ваш первый аудит. Он читает ваши сессии, группирует то, что пошло не так, в именованные режимы отказа и преобразует каждый в **инсайт** с сессиями, которые его подтверждают. Бесплатный план включает аудиты каждый месяц.
4. **Подключите политики, построенные для ваших агентов.** Откройте инсайт и нажмите **предотвратить это →**. Failproof составляет политику для этого точного отказа и тестирует ее против собственных прошлых вызовов инструментов вашего агента. Затем вы развертываете ее на каждой машине, сначала наблюдая или сразу применяя.

Если вы настраиваете CI, контейнер или позволяете агенту запустить инсталляцию? `failproofai config` замечает, что некого спрашивать и применяет настройки по умолчанию без подсказок.

---

## Одна политика, каждый фреймворк

Каждый фреймворк говорит на своем диалекте:
- Claude Code читает вердикт JSON, а droid от Factory останавливается только на exit code 2.
- Cursor принуждает еще один ход с помощью `followup_message`.
- OpenCode и OpenClaw вообще не имеют shell hooks, только встроенные плагины, а Hermes загружает нативный Python плагин.
- Даже shell tool имеет шесть имен: `Bash`, `terminal`, `Execute`, `shell`, `run_command`, `exec`.

Failproof переводит все это:
- Каждое событие отображается на один канонический набор из 29 (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Каждое имя и аргумент инструмента отображается на одну каноническую форму.
- Каждый вердикт переводится обратно в точную форму, которую соблюдает этот фреймворк.

Так политика, написанная один раз для `Bash`, блокирует ту же команду в Claude Code, Codex, Hermes и Goose. Ворота «запустите тесты перед остановкой» отправляют агента обратно к работе на каждом фреймворке, имеющем hook завершения хода.

Каждый контракт проверяется для этого CLI и зафиксирован с информацией о том, на что он был проверен, в матрице возможностей, которую набор тестов проверяет на каждое утверждение. Блокировка перед вызовом инструмента проверяется на всех двенадцати фреймворках; ворота конца хода на восьми. [Матрица для каждого фреймворка](https://docs.befailproof.ai/reference/harnesses#enforcement-capability) показывает точно, какие события каждый соблюдает.

---

## Политики, написанные для ваших агентов

Политика может слушать любое из этих событий. Перед вызовом инструмента она может полностью заблокировать команду. Когда приходит промпт, она может добавить контекст. Когда агент пытается остановиться, она может отправить его вернуться к завершению работы. Какое бы решение она ни приняла, агенту объясняют почему. Существуют два типа политики, и вы можете их смешивать:

- **Код.** Простой JavaScript, для всего, что вы можете проверить именно: пути, команды, аргументы, лимиты. Это просто код, поэтому он может также вызвать вашу собственную модель.
- **Модель принятия решений.** Простые вопросы да/нет на английском языке, на которые Jev, наш быстрый классификатор, отвечает о каждом вызове в сравнении с тем, что пользователь действительно просил. `rm -rf build/`, который вы просили, проходит; `rm -rf ~`, который просочился в план, не проходит. Используйте это для суждений, которые не может сделать никакой regex.

**Вам не нужно писать ни один из них.** Failproof пишет их для вас. Откройте инсайт в Cloud и нажмите **предотвратить это →**, или опишите правило одним предложением. Failproof составляет политику, тестирует ее против собственных прошлых вызовов инструментов вашего агента и развертывает ее на каждой машине, сначала наблюдая или сразу применяя.

Вот несколько примеров того, что политика может поймать и что она делает с этим:

| Пример | Что она ловит | Делает |
|---|---|---|
| `block-env-files` | Чтения `.env` и других файлов с секретами | **Блокирует** |
| `block-kubectl` | Непроверенные изменения live инфраструктуры | **Блокирует** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, неограниченный `DELETE` | **Предупреждает** агента и позволяет ему решить |
| `warn-repeated-tool-calls` | Агент циклит на том же неработающем вызове | **Предупреждает** агента изменить подход |
| `no-refunds-over-limit` *(ваша)* | Агент поддержки одобряет возврат, который ему не разрешен | Что бы вы ни решили |
| `no-production-writes` *(ваша)* | Запись файлов и редактирование path для production (код ниже; shell команды не проверяются) | **Блокирует** |

Предпочитаете написать свою? Сохраните ее в `.failproofai/policies/` как, скажем, `no-production-writes-policies.mjs` и она загружается автоматически ([правила именования](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Запустите ее, и каждый ваш товарищ по команде, у которого агенты запускают Failproof, получит ее при следующем pull.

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

Каждая политика возвращает одно из трех решений: `allow()`, `deny(message)` или `instruct(message)`. Последнее - тихая суперсила. Вместо того, чтобы врезать агента в стену, она управляет им («запустите тесты перед остановкой», «используйте staging базу данных») и агент сам исправляет курс.

→ [Напишите политику](https://docs.befailproof.ai/policies/editor) ·
[Политики модели принятия решений](https://docs.befailproof.ai/policies/jev) ·
[Больше примеров](https://docs.befailproof.ai/policies/packs)

---

## Построено для агентов, которые работают самостоятельно

Проверка, которая ничего не стоит, может работать на каждом событии все время. Это позволяет вам дать агенту больше автономии, а не меньше:

- **Сабмиллисекундная на каждом событии.** `failproofaid` - это daemon на Rust с предварительно прогретым worker политик за Unix socket только для владельца. Проверка, которая раньше стоила ~700 мс, теперь занимает ~0,7 мс на p50, поэтому политики могут наблюдать каждое событие каждой сессии и агент это не почувствует. [Как мы туда добрались →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Всегда включено, даже когда вас нет.** Он работает как системный сервис с загрузки без необходимости входа. Ночные задания, cron запуски и отсоединенные сессии получают такую же защиту, как и та, что в вашем терминале.
- **Один daemon, всегда синхронизирован.** Один и тот же процесс доставляет каждый запуск в Cloud и держит ваши политики актуальными, поэтому политика, которую вы одобрили, достигает каждой машины без переразвертывания.
- **Агенты, которые говорят, когда они застревают.** [Self Reports](https://docs.befailproof.ai/self-reports) дает каждому агенту инструмент `report` для циклирования, сломанного учетного данных, отсутствующего контекста или запроса, который он не может выполнить. Никакая политика не может заблокировать вызов, и каждый отчет приземляется на его сессию, так что вы видите, где агенты застревают без чтения каждой стенограммы. Это по умолчанию; `failproofai self-report disable` (или переключатель Cloud) это отключает.

---

## Failproof Cloud: фреймворк, который улучшает себя

Общие guardrails написаны для агентов всех. Failproof Cloud построен для **вашего**, из **собственных трассировок вашего агента**, запускаете ли вы одного агента или сотню.

Каждый запуск питает цикл, который делает фреймворк вокруг вашего агента лучше:

1. **Трассировка.** Каждый промпт, вызов модели, вызов инструмента и результат, live и воспроизводимые, с параллельными суб-агентами на своих полосах, latency, стоимость и окна контекста, а также SQL для всего этого.
2. **Аудит.** Аудиты читают ваши сессии по расписанию и группируют то, что пошло не так, в именованные режимы отказа: циклы, неправильные инструменты и тихие отказы, которые являются специфичными для вашего агента. Каждый становится **инсайтом**, подкрепленным сессиями, которые его доказывают.
3. **Проверка.** Превратите инсайт в оценку и каждая новая сессия оценивается по ней кодом, моделью принятия решений, судьей LLM или агентом. Когда отказ вернется, оповещения достигают вас в Slack, email или подписанном webhook.
4. **Исправление.** Нажмите **предотвратить это →** и Failproof напишет политику для этого точного отказа. Он тестирует политику против прошлых вызовов инструментов вашего агента, затем развертывает ее, сначала наблюдая или сразу применяя.
5. **Повтор.** Следующий аудит работает на трассировках, где этот отказ больше не может произойти, и находит следующий.

Модель никогда не изменяется. Фреймворк вокруг нее учится на каждом отказе. Это идея, стоящая за нашим [исследованием FIRE](https://befailproof.ai/research/runtime-policies/), где политики, полученные из отказов агента, повысили успех задачи с **37% до 69%** на признанных ими отказах. Та же модель, без fine-tuning.

> Аудиты - это то, что изменило то, как мы работаем. Теперь у нас меньше инцидентов, меньше отходов вычислений и более быстрая доставка.
> — Pratheep Velicherla, CTO, Testsigma

Спросите **failproof agent** что-нибудь о вашем агенте на простом английском языке или введите те же данные в ваши собственные инструменты через [MCP server](https://docs.befailproof.ai/reference/mcp), [Slack](https://docs.befailproof.ai/reference/slack) и CLI `fp`.

Начните с одного агента на бесплатном плане: 5000 запусков в месяц, без карты. Самостоятельное размещение в вашем собственном кластере доступно в плане Enterprise.

→ [Начните бесплатно](https://app.befailproof.ai) ·
[Цены](https://befailproof.ai/pricing) ·
[Быстрый старт](https://docs.befailproof.ai/start/quickstart) ·
[Забронируйте демо](https://befailproof.ai/get-a-demo)

---

## Документация

| Начало | |
|---|---|
| [Быстрый старт](https://docs.befailproof.ai/start/quickstart) | Установите, подключите фреймворк, посмотрите первый запуск |
| [Концепции](https://docs.befailproof.ai/start/concepts) | Как работает система hook |
| [Поддерживаемые фреймворки](https://docs.befailproof.ai/reference/harnesses) | Все 12, и что каждый может применить |

| Наблюдение | |
|---|---|
| [Сессии](https://docs.befailproof.ai/sessions/overview) | Следите за запуском: модели, инструменты, ошибки, latency |
| [Прочитайте трассировку](https://docs.befailproof.ai/sessions/read-a-trace) | Что вам говорит граф выполнения |
| [Аудиты](https://docs.befailproof.ai/audits/overview) | Найдите паттерны отказов во многих сессиях |
| [Оценки](https://docs.befailproof.ai/evaluations/overview) | Оцените каждую сессию кодом, моделью принятия решений или судьей LLM |

| Применение | |
|---|---|
| [Напишите политику](https://docs.befailproof.ai/policies/editor) | Из инсайта, из предложения или в коде |
| [Политики модели принятия решений](https://docs.befailproof.ai/policies/jev) | Jev оценивает вызовы на основе того, что просил пользователь |
| [Конфигурация](https://docs.befailproof.ai/policies/local-configuration) | Области конфигурации, правила слияния и параметры политики |

| Инструмент вашего собственного агента | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | Отправляйте запуски от агента без фреймворка |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | Те же события от Node агента |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | Справочник `allow` / `deny` / `instruct` |

---

## Лицензия

MIT с [Commons Clause](https://commonsclause.com/) — бесплатно для внутреннего и личного использования; коммерческая перепродажа самого failproofai требует отдельного соглашения. Смотрите [LICENSE](../../LICENSE) для полного текста.

---

## Вклад

Смотрите [CONTRIBUTING.md](../../CONTRIBUTING.md). Новые политики, граничные случаи и переводы приветствуются.

---

Создано с ❤️ командой [befailproof.ai](https://befailproof.ai) в SF и Bengaluru.
