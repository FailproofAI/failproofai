> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | **🇩🇪 Deutsch** | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Übersetzungen:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Entwickle Agenten, die niemals versagen.

Dein Agent hat `rm -rf` im falschen Verzeichnis ausgeführt. Er hat `.env` in seinen Kontext eingelesen. Er hat
vierzig Minuten lang denselben fehlgeschlagenen Aufruf wiederholt und dir dann gesagt, die Aufgabe sei erledigt.
**Failproof lebt in der Laufzeitumgebung deines Agenten und hört auf jedes Hook-Ereignis, das er auslöst**: den
Sitzungsstart, jeden Prompt, jeden Tool-Aufruf und sein Ergebnis, startende Sub-Agenten,
einen bevorstehenden Kontext-Compact und den Moment, in dem er versucht anzuhalten. **Es kann auf alle
davon reagieren**: die fehlerhafte Aktion blockieren, bevor sie ausgeführt wird, den Agenten mitten im Lauf
umlenken oder ihn wieder an die Arbeit schicken, wenn er zu früh aufgibt. Dann lernt es aus jedem Fehler, damit
das Harness deines Agenten mit jedem Lauf besser wird.

**37% → 69%** Aufgabenerfolg bei Fehlern, die eine Policy erkannt hat. Gleiches Modell, kein Fine-Tuning
([FIRE-Studie](https://befailproof.ai/research/runtime-policies/))<br />
**~0,7 ms** p50 pro Policy-Prüfung, dank eines Rust-Daemons im Hot Path<br />
**12 Agent-Harnesses**, eine Policy-API: Claude Code, Codex, Cursor, Hermes, OpenClaw und mehr

Open Source und kostenlos zum Einstieg. Installiere die CLI, verbinde Failproof Cloud, und dein erstes
Audit läuft auf der echten Historie deiner Agenten.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## Unterstützte Harnesses

Zwölf Harnesses in zwei Klassen: zehn Coding-CLIs sowie zwei Chat- und Assistenz-Gateways (Hermes, OpenClaw).

Du baust deinen eigenen Agenten, mit oder ohne Framework? Melde seine Läufe über das
[Python SDK](https://docs.befailproof.ai/reference/custom-agents) oder das
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript),
die dir Tracing, Sessions, Auswertungen und Audits bieten. Für die Durchsetzung dort ist ein Hook in
deiner eigenen Laufzeitumgebung erforderlich. [Sprich uns an](mailto:support@befailproof.ai) und wir erarbeiten eine Lösung.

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

## Einstieg: Finde heraus, wo deine Agenten versagen – und verhindere es

```sh
npm install -g failproofai
failproofai config                # Agenten einhängen, mit Failproof Cloud verbinden (kostenlos)
failproofai backfill --since 7d   # die letzten sieben Tage bereits vorhandener Läufe importieren
```

1. **Verbinden.** `failproofai config` findet jeden Agenten auf diesem Rechner, hängt sich in jeden
   ein, startet den Hintergrund-Daemon und meldet dich im Browser bei Failproof Cloud an. Noch kein Konto?
   Lege direkt dort eines an – im kostenlosen Tarif.
2. **Backfill.** Deine Agenten laufen seit Wochen, und diese Historie ist bereits auf diesem Rechner.
   `failproofai backfill --since 7d` überträgt die letzten sieben Tage
   ([für unterstützte Harnesses](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   sodass du mit echten Daten statt einem leeren Dashboard startest.
3. **Audit.** Sobald Läufe eintreffen, startet Cloud automatisch dein erstes Audit. Es liest
   deine Sessions, clustert Fehler zu benannten Fehlermodi und verwandelt jeden davon
   in einen **Insight** – belegt durch die Sessions, die ihn beweisen. Der kostenlose Tarif beinhaltet
   monatliche Audits.
4. **Passende Policies einbinden.** Öffne einen Insight und klicke auf **prevent this →**.
   Failproof entwirft eine Policy für genau diesen Fehler und testet sie gegen die vergangenen
   Tool-Aufrufe deiner Agenten. Du rollst sie dann auf alle Rechner aus – erst beobachtend oder
   gleich durchsetzend.

CI einrichten, einen Container konfigurieren oder einen Agenten die Installation übernehmen lassen?
`failproofai config` erkennt, dass niemand gefragt werden kann, und wendet die Standardeinstellungen
ohne Nachfrage an.

---

## Eine Policy, jedes Harness

Jedes Harness spricht seinen eigenen Dialekt:
- Claude Code liest ein JSON-Urteil, während Factorys Droid nur bei Exit-Code 2 stoppt.
- Cursor erzwingt einen weiteren Schritt mit einer `followup_message`.
- OpenCode und OpenClaw haben überhaupt keine Shell-Hooks, nur In-Process-Plugins, und Hermes
  lädt ein natives Python-Plugin.
- Selbst das Shell-Tool hat sechs Namen: `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`.

Failproof übersetzt all das:
- Jedes Ereignis wird auf einen kanonischen Satz von 29 abgebildet (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Jeder Tool-Name und jedes Argument wird in eine kanonische Form überführt.
- Jedes Urteil wird in die exakte Form zurückübersetzt, die das jeweilige Harness versteht.

Eine Policy, die einmal für `Bash` geschrieben wurde, blockiert denselben Befehl in Claude Code, Codex,
Hermes und Goose. Ein „Führe die Tests aus, bevor du anhältst"-Gate schickt den Agenten auf jedem
Harness, das einen Turn-End-Hook hat, wieder an die Arbeit.

Jeder Vertrag wird gegen die entsprechende CLI verifiziert und zusammen mit dem Prüfstand in einer
Capability-Matrix festgehalten, gegen die die Test-Suite alle Aussagen prüft. Das Blockieren vor
einem Tool-Aufruf ist auf allen zwölf Harnesses verifiziert; Turn-End-Gates auf acht. Die
[harnessspezifische Matrix](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
zeigt genau, welche Ereignisse jedes Harness unterstützt.

---

## Policies, geschrieben für deine Agenten

Eine Policy kann auf jedes dieser Ereignisse hören. Vor einem Tool-Aufruf kann sie den Befehl
direkt blockieren. Wenn ein Prompt eintrifft, kann sie Kontext hinzufügen. Wenn der Agent versucht
anzuhalten, kann sie ihn zurückschicken, um die Aufgabe zu beenden. Was auch immer sie entscheidet –
dem Agenten wird der Grund mitgeteilt. Es gibt zwei Arten von Policies, die sich kombinieren lassen:

- **Code.** Reines JavaScript für alles, was sich exakt prüfen lässt: Pfade, Befehle,
  Argumente, Grenzwerte. Es ist einfach Code, der also auch dein eigenes Modell aufrufen kann.
- **Entscheidungsmodell.** Ja/Nein-Fragen in einfachem Englisch, die Jev, unser schneller Klassifikator,
  für jeden Aufruf im Verhältnis zu dem beantwortet, was der Nutzer tatsächlich angefordert hat.
  Das von dir gewünschte `rm -rf build/` wird durchgelassen; das `rm -rf ~`, das sich in einen Plan
  eingeschlichen hat, nicht. Nutze es für die Ermessensentscheidungen, die kein Regex treffen kann.

**Du musst keines von beidem schreiben.** Failproof erstellt sie für dich. Öffne einen Insight in
Cloud und klicke auf **prevent this →**, oder beschreibe die Regel in einem Satz. Failproof entwirft
die Policy, testet sie gegen die vergangenen Tool-Aufrufe deiner Agenten und rollt sie auf alle
Rechner aus – erst beobachtend oder sofort durchsetzend.

Ein paar Beispiele, was eine Policy abfangen kann und was sie dagegen tut:

| Beispiel | Was es abfängt | Aktion |
|---|---|---|
| `block-env-files` | Lesezugriffe auf `.env` und andere Secret-Dateien | **Blockiert** |
| `block-kubectl` | Nicht geprüfte Änderungen an Live-Infrastruktur | **Blockiert** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, ein unbeschränktes `DELETE` | **Warnt** den Agenten und lässt ihn entscheiden |
| `warn-repeated-tool-calls` | Der Agent schleift denselben fehlschlagenden Aufruf | **Warnt** den Agenten, den Ansatz zu ändern |
| `no-refunds-over-limit` *(eigene)* | Ein Support-Agent genehmigt eine Erstattung, zu der er nicht berechtigt ist | Nach eigener Entscheidung |
| `no-production-writes` *(eigene)* | Datei-Schreib- und Bearbeitungszugriffe auf Produktionspfade (der Code unten; Shell-Befehle werden nicht geprüft) | **Blockiert** |

Lieber selbst eine schreiben? Speichere sie in `.failproofai/policies/` als z. B.
`no-production-writes-policies.mjs` und sie wird automatisch geladen
([Namenskonventionen](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Committe
sie, und jeder Teammitglied, dessen Agenten Failproof nutzen, erhält sie beim nächsten Pull.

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

Jede Policy gibt eine von drei Entscheidungen zurück: `allow()`, `deny(message)` oder
`instruct(message)`. Letztere ist die stille Superkraft. Statt den Agenten gegen eine Wand zu
führen, lenkt sie ihn um („führe die Tests aus, bevor du anhältst", „nutze die Staging-Datenbank"),
und der Agent korrigiert seinen Kurs eigenständig.

→ [Policy schreiben](https://docs.befailproof.ai/policies/editor) ·
[Entscheidungsmodell-Policies](https://docs.befailproof.ai/policies/jev) ·
[Weitere Beispiele](https://docs.befailproof.ai/policies/packs)

---

## Entwickelt für Agenten, die eigenständig laufen

Eine Prüfung, die nichts kostet, kann bei jedem Ereignis und jederzeit ausgeführt werden. Das
ist es, was dir erlaubt, einem Agenten mehr Autonomie zu geben – nicht weniger:

- **Submillisekunden-Latenz bei jedem Ereignis.** `failproofaid` ist ein Rust-Daemon mit einem
  vorgewärmten Policy-Worker hinter einem Owner-only-Unix-Socket. Eine Prüfung, die früher ~700 ms
  kostete, dauert jetzt ~0,7 ms bei p50 – so können Policies jedes Ereignis jeder Session überwachen,
  ohne dass der Agent es bemerkt. [Wie wir dahin gekommen sind →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Immer aktiv, auch wenn du es nicht bist.** Es läuft als Systemdienst ab dem Bootvorgang, ohne
  dass ein Login erforderlich ist. Nachtläufe, Cron-Jobs und getrennte Sessions erhalten denselben
  Schutz wie die Sitzung in deinem Terminal.
- **Ein Daemon, immer synchron.** Derselbe Prozess übermittelt jeden Lauf an Cloud und hält deine
  Policies aktuell – eine von dir genehmigte Policy erreicht jeden Rechner ohne erneutes Deployment.
- **Agenten, die melden, wenn sie feststecken.** [Self Reports](https://docs.befailproof.ai/self-reports)
  gibt jedem Agenten ein `report`-Tool für Schleifen, fehlerhafte Zugangsdaten, fehlenden Kontext oder
  Anfragen, die er nicht erfüllen kann. Keine Policy kann diesen Aufruf blockieren, und jeder Report
  landet in seiner Session – so siehst du, wo Agenten feststecken, ohne jedes Transkript zu lesen.
  Es ist standardmäßig aktiviert; `failproofai self-report disable` (oder der Cloud-Schalter) deaktiviert es.

---

## Failproof Cloud: ein Harness, das sich selbst verbessert

Generische Schutzmechanismen werden für jedermanns Agenten geschrieben. Failproof Cloud ist für
**deinen** Agenten gebaut – aus **deinen eigenen Agenten-Traces** –, egal ob du einen Agenten
betreibst oder hundert.

Jeder Lauf speist eine Schleife, die das Harness um deinen Agenten verbessert:

1. **Trace.** Jeder Prompt, Modellaufruf, Tool-Aufruf und sein Ergebnis – live und wiederabspielbar,
   mit parallelen Sub-Agenten auf eigenen Spuren, Latenz, Kosten und Kontextfenstern sowie SQL über
   alle davon.
2. **Audit.** Audits lesen deine Sessions nach einem Zeitplan und clustern Fehler zu benannten
   Fehlermodi: die Schleifen, falschen Tools und stillen Aufgaben, die spezifisch für deinen Agenten
   sind. Jede wird zu einem **Insight**, belegt durch die Sessions, die ihn beweisen.
3. **Check.** Wandle einen Insight in eine Auswertung um – und jede neue Session wird darauf
   bewertet: per Code, Entscheidungsmodell, LLM-Judge oder Agent. Wenn der Fehler wieder auftritt,
   erreichst du Benachrichtigungen über Slack, E-Mail oder einen signierten Webhook.
4. **Fix.** Klicke auf **prevent this →** und Failproof schreibt die Policy für genau diesen Fehler.
   Es testet sie gegen die vergangenen Tool-Aufrufe deines Agenten und rollt sie dann aus –
   erst beobachtend oder sofort durchsetzend.
5. **Wiederholen.** Das nächste Audit läuft auf Traces, bei denen dieser Fehler nicht mehr auftreten
   kann, und findet den nächsten.

Das Modell ändert sich nie. Das Harness darum lernt aus jedem Fehler. Das ist die Idee hinter
unserer [FIRE-Studie](https://befailproof.ai/research/runtime-policies/), bei der aus den Fehlern
eines Agenten abgeleitete Policies den Aufgabenerfolg bei erkannten Fehlern von **37% auf 69%**
steigerten. Gleiches Modell, kein Fine-Tuning.

> „Die Audits sind der Teil, der unsere Arbeitsweise verändert hat. Wir haben jetzt weniger
> Vorfälle, weniger verschwendete Rechenleistung und liefern schneller."
> — Pratheep Velicherla, CTO, Testsigma

Frage den **Failproof-Agenten** in einfachem Englisch alles über deinen Agenten, oder ruf dieselben
Daten über den [MCP-Server](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) und die `fp`-CLI in deine eigenen Tools.

Starte mit einem Agenten im kostenlosen Tarif: 5.000 Läufe pro Monat, keine Kreditkarte erforderlich.
Self-Hosting in deinem eigenen Cluster ist im Enterprise-Tarif verfügbar.

→ [Kostenlos starten](https://app.befailproof.ai) ·
[Preise](https://befailproof.ai/pricing) ·
[Quickstart](https://docs.befailproof.ai/start/quickstart) ·
[Demo buchen](https://befailproof.ai/get-a-demo)

---

## Dokumentation

| Einstieg | |
|---|---|
| [Quickstart](https://docs.befailproof.ai/start/quickstart) | Installieren, ein Harness verbinden, den ersten Lauf sehen |
| [Konzepte](https://docs.befailproof.ai/start/concepts) | Wie das Hook-System funktioniert |
| [Unterstützte Harnesses](https://docs.befailproof.ai/reference/harnesses) | Alle 12 und was jedes durchsetzen kann |

| Beobachten | |
|---|---|
| [Sessions](https://docs.befailproof.ai/sessions/overview) | Einen Lauf verfolgen: Modelle, Tools, Fehler, Latenz |
| [Trace lesen](https://docs.befailproof.ai/sessions/read-a-trace) | Was der Ausführungsgraph dir sagt |
| [Audits](https://docs.befailproof.ai/audits/overview) | Fehlermuster über viele Sessions hinweg finden |
| [Auswertungen](https://docs.befailproof.ai/evaluations/overview) | Jede Session per Code, Entscheidungsmodell oder LLM-Judge bewerten |

| Durchsetzen | |
|---|---|
| [Policy schreiben](https://docs.befailproof.ai/policies/editor) | Aus einem Insight, aus einem Satz oder im Code |
| [Entscheidungsmodell-Policies](https://docs.befailproof.ai/policies/jev) | Jev bewertet Aufrufe im Verhältnis zu dem, was der Nutzer angefragt hat |
| [Konfiguration](https://docs.befailproof.ai/policies/local-configuration) | Config-Scopes, Merge-Regeln und Policy-Parameter |

| Eigenen Agenten instrumentieren | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | Läufe eines Agenten ohne Harness melden |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | Dieselben Ereignisse aus einem Node-Agenten |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct`-Referenz |

---

## Lizenz

MIT mit [Commons Clause](https://commonsclause.com/) – kostenlos für den internen und privaten Einsatz; der kommerzielle Weiterverkauf von failproofai selbst erfordert eine gesonderte Vereinbarung. Den vollständigen Text findest du unter [LICENSE](../../LICENSE).

---

## Mitwirken

Siehe [CONTRIBUTING.md](../../CONTRIBUTING.md). Neue Policies, Edge Cases und Übersetzungen sind herzlich willkommen.

---

Entwickelt mit ❤️ von [befailproof.ai](https://befailproof.ai) in SF und Bengaluru.
