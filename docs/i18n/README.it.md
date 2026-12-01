> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | **🇮🇹 Italiano** | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Traduzioni:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Rilascia agent che non falliscono mai.

Il tuo agent ha eseguito `rm -rf` nella directory sbagliata. Ha letto `.env` nel suo contesto. Ha speso
quaranta minuti a riprovare la stessa chiamata non funzionante, poi ti ha detto che il compito era completato.
**Failproof vive nel runtime del tuo agent e sente ogni evento hook che genera**: la
sessione che inizia, ogni prompt, ogni chiamata ai tool e il suo risultato, sub-agent che si avviano,
contesto in procinto di essere compattato, il momento in cui tenta di fermarsi. **Può agire su qualsiasi
di essi**: blocca l'azione negativa prima che si esegua, guida l'agent durante l'esecuzione, o
lo rimanda al lavoro quando si interrompe troppo presto. Poi impara da ogni fallimento, così la
gabbia del tuo agent migliora ad ogni esecuzione.

**37% → 69%** successo del compito su fallimenti riconosciuti da una policy. Stesso modello, nessun fine-tuning
([studio FIRE](https://befailproof.ai/research/runtime-policies/))<br />
**~0,7 ms** p50 per controllo della policy, da un daemon Rust nel percorso critico<br />
**12 gabbie agent**, una sola API di policy: Claude Code, Codex, Cursor, Hermes, OpenClaw e altri

Open source e gratuito per iniziare. Installa la CLI, connettiti a Failproof Cloud, e il tuo primo
audit viene eseguito sulla cronologia reale dei tuoi agent.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in azione" width="800" />
</p>

---

## Gabbie supportate

Dodici gabbie in due classi: dieci CLI di coding e due gateway di chat e assistente
(Hermes, OpenClaw).

Stai costruendo il tuo agent, su qualsiasi framework o su nessuno? Segnala le sue esecuzioni attraverso
l'[SDK Python](https://docs.befailproof.ai/reference/custom-agents) o l'
[SDK TypeScript](https://docs.befailproof.ai/reference/custom-agents-typescript),
che ti danno tracciamento, sessioni, valutazioni e audit. L'enforcement lì ha bisogno di un hook nel
tuo runtime. [Parlaci](mailto:support@befailproof.ai) e lo mapperemo.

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

## Inizia: scopri dove i tuoi agent falliscono, poi fermalo

```sh
npm install -g failproofai
failproofai config                # connetti i tuoi agent, collegati a Failproof Cloud (gratuito)
failproofai backfill --since 7d   # importa l'ultima settimana di esecuzioni già sul disco
```

1. **Connetti.** `failproofai config` trova ogni agent su questa macchina, si aggancia a ciascuno,
   avvia il daemon in background, e ti fa accedere a Failproof Cloud nel
   tuo browser. Non hai ancora un account? Creane uno lì, sul piano gratuito.
2. **Backfill.** I tuoi agent sono stati in esecuzione per settimane e questa cronologia è già su
   questa macchina. `failproofai backfill --since 7d` invia gli ultimi sette giorni
   ([per le gabbie supportate](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   così inizi con prove reali invece di una dashboard vuota.
3. **Audit.** Nel momento in cui gli esecuzioni arrivano, Cloud avvia il tuo primo audit automaticamente. Legge
   le tue sessioni, raggruppa i problemi in modalità di fallimento nominate e trasforma ognuno in un'**insight**,
   con le sessioni che lo provano. Il piano gratuito include audit ogni mese.
4. **Collega le policy costruite per i tuoi agent.** Apri un'insight e clicca **previeni questo →**.
   Failproof elabora una policy per quel fallimento esatto e la prova contro le vere
   chiamate ai tool dei tuoi agent. Poi la distribuisci su ogni macchina, osservando prima o applicandola
   subito.

Stai configurando CI, un container, o lasciando che un agent esegua l'install? `failproofai config`
si accorge che non c'è nessuno a cui chiedere e applica i valori predefiniti senza chiedere.

---

## Una policy, ogni gabbia

Ogni gabbia parla il suo dialetto:
- Claude Code legge un verdetto JSON, mentre il droid di Factory si ferma solo con codice di uscita 2.
- Cursor forza un altro turno con un `followup_message`.
- OpenCode e OpenClaw non hanno hook di shell, solo plugin in-process, e Hermes
  carica un plugin Python nativo.
- Anche lo strumento shell ha sei nomi: `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`.

Failproof traduce tutto:
- Ogni evento si mappa su un set canonico di 29 (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Ogni nome di tool e argomento si mappa su una forma canonica.
- Ogni verdetto viene retradotto nella forma esatta che quella gabbia obbedisce.

Così una policy scritta una volta contro `Bash` blocca lo stesso comando in Claude Code, Codex,
Hermes e Goose. Una porta che dice non-fermarti-prima-di-aver-eseguito-i-test rimanda l'agent al lavoro su
ogni gabbia che ha un hook di fine turno.

Ogni contratto è verificato contro quella CLI e bloccato, con quello su cui è stato verificato, in
una matrice di capacità che la suite di test verifica contro ogni affermazione. Il blocco prima di un'esecuzione di tool è verificato su tutte e dodici le gabbie; porte di fine turno
su otto. La [matrice per-gabbia](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
mostra esattamente quali eventi ciascuna onora.

---

## Policy, scritte per i tuoi agent

Una policy può ascoltare uno qualsiasi di questi eventi. Prima di una chiamata ai tool, può bloccare il comando
completamente. Quando arriva un prompt, può aggiungere contesto. Quando l'agent tenta di fermarsi, può
rimandarlo a finire il lavoro. Qualunque cosa decida, l'agent viene informato del perché. Ci sono
due tipi di policy, e puoi mescolarli:

- **Codice.** JavaScript puro, per qualsiasi cosa tu possa controllare esattamente: percorsi, comandi,
  argomenti, limiti. È solo codice, così può anche chiamare il tuo modello.
- **Modello di decisione.** Semplici domande sì/no in lingua inglese che Jev, il nostro veloce classificatore,
  risponde su ogni chiamata rispetto a quello che l'utente ha effettivamente chiesto. Il `rm -rf build/`
  che hai chiesto passa; il `rm -rf ~` che è scivolato in un piano no. Usalo
  per le decisioni che nessuna regex può prendere.

**Non devi scrivere niente.** Failproof le scrive per te. Apri un'insight in
Cloud e clicca **previeni questo →**, o descrivi la regola in una frase. Failproof elabora
la policy, la prova contro le vere chiamate ai tool dei tuoi agent, e la distribuisce su ogni
macchina, osservando prima o applicandola subito.

Ecco alcuni esempi di quello che una policy può catturare e cosa fa:

| Esempio | Cosa cattura | Fa |
|---|---|---|
| `block-env-files` | Letture di `.env` e altri file segreti | **Blocca** |
| `block-kubectl` | Modifiche non revisionate all'infrastruttura live | **Blocca** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, un `DELETE` illimitato | **Avvisa** l'agent e lascia che decida |
| `warn-repeated-tool-calls` | L'agent in loop sulla stessa chiamata fallita | **Avvisa** l'agent a cambiare approccio |
| `no-refunds-over-limit` *(tuo)* | Un agent di supporto che approva un rimborso che non è autorizzato a fare | Quello che decidi |
| `no-production-writes` *(tuo)* | Scritture di file e modifiche ai percorsi di produzione (il codice sotto; i comandi shell non sono controllati) | **Blocca** |

Preferisci scriverne uno tu? Salvalo in `.failproofai/policies/` come, ad esempio,
`no-production-writes-policies.mjs` e si carica automaticamente
([regole di naming](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Commitlo,
e ogni compagno di squadra i cui agent eseguono Failproof lo ottiene al prossimo pull.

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

Ogni policy ritorna una di tre decisioni: `allow()`, `deny(message)`, o
`instruct(message)`. L'ultima è il superpozzo silenzioso. Invece di schiantare l'agent contro
un muro, lo guida ("esegui i test prima di fermarti", "usa il database di staging")
e l'agent corregge il corso da solo.

→ [Scrivi una policy](https://docs.befailproof.ai/policies/editor) ·
[Policy con modello di decisione](https://docs.befailproof.ai/policies/jev) ·
[Altri esempi](https://docs.befailproof.ai/policies/packs)

---

## Costruito per agent che funzionano in autonomia

Un controllo che non costa nulla può funzionare su ogni evento, tutto il tempo. Questo è quello che
ti permette di dare a un agent più autonomia, non meno:

- **Sub-millisecondi, su ogni evento.** `failproofaid` è un daemon Rust con un policy worker
  pre-riscaldato dietro un socket Unix solo proprietario. Un controllo che costava prima ~700 ms ora
  richiede ~0,7 ms al p50, così le policy possono osservare ogni evento di ogni sessione e l'agent
  non lo sente. [Come ci siamo arrivati →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Sempre on, anche quando non ci sei.** Si esegue come servizio di sistema dall'avvio, senza
  login richiesto. Lavori notturni, esecuzioni cron e sessioni scollegate ricevono la stessa protezione
  di quella nel tuo terminale.
- **Un daemon, sempre sincronizzato.** Lo stesso processo invia ogni esecuzione a Cloud e mantiene
  le tue policy aggiornate, così una policy che approvi raggiunge ogni macchina senza
  un rideploy.
- **Agent che dicono quando sono bloccati.** [Self Reports](https://docs.befailproof.ai/self-reports)
  dà a ogni agent uno strumento `report` per il looping, una credenziale rotta, contesto mancante o una
  richiesta che non può fare. Nessuna policy può bloccare la chiamata, e ogni report finisce sulla
  sua sessione, così vedi dove gli agent si bloccano senza leggere ogni trascrizione. È on
  per impostazione predefinita; `failproofai self-report disable` (o lo switch Cloud) lo disattiva.

---

## Failproof Cloud: una gabbia che migliora se stessa

Le guardrail generiche sono scritte per l'agent di tutti. Failproof Cloud è costruito per
**il tuo**, dalle **tue tracce di agent**, che tu esegua un agent o cento.

Ogni esecuzione alimenta un loop che rende la gabbia attorno al tuo agent migliore:

1. **Traccia.** Ogni prompt, chiamata di modello, chiamata di tool e risultato, live e riproducibile, con
   sub-agent paralleli nelle loro corsie, latenza, costo e finestre di contesto, e SQL
   su tutto.
2. **Audit.** Gli audit leggono le tue sessioni in base a una pianificazione e raggruppano i problemi in
   modalità di fallimento nominate: i loop, tool sbagliati e rese silenziose che sono specifiche del
   tuo agent. Ciascuno diventa un'**insight**, supportato dalle sessioni che lo provano.
3. **Verifica.** Trasforma un'insight in un eval e ogni nuova sessione è valutata per questo, da
   codice, il modello di decisione, un giudice LLM o un agent. Quando il fallimento torna,
   gli avvisi ti raggiungono su Slack, email o un webhook firmato.
4. **Correggi.** Clicca **previeni questo →** e Failproof scrive la policy per quel fallimento esatto.
   La prova contro le chiamate ai tool passate del tuo agent, poi la distribuisce,
   osservando prima o applicandola subito.
5. **Ripeti.** L'audit successivo viene eseguito su tracce dove quel fallimento non può più accadere,
   e trova il prossimo.

Il modello non cambia mai. La gabbia attorno ad esso impara da ogni fallimento. È l'idea
dietro il nostro [studio FIRE](https://befailproof.ai/research/runtime-policies/), dove
le policy derivate dai fallimenti di un agent hanno portato il successo del compito da **37% a 69%**
sui fallimenti che hanno riconosciuto. Stesso modello, nessun fine-tuning.

> Le audit sono la parte che ha cambiato come operiamo. Ora abbiamo meno incidenti,
> meno spreco di calcolo e spedizioni più veloci.
> — Pratheep Velicherla, CTO, Testsigma

Chiedi all'**agent failproof** qualsiasi cosa sul tuo agent in semplice inglese, o tira gli stessi
dati nei tuoi strumenti attraverso il [server MCP](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) e la CLI `fp`.

Inizia con un agent sul piano gratuito: 5.000 esecuzioni al mese, nessuna carta. L'auto-hosting nel tuo
cluster è disponibile nel piano Enterprise.

→ [Inizia gratuitamente](https://app.befailproof.ai) ·
[Prezzi](https://befailproof.ai/pricing) ·
[Quickstart](https://docs.befailproof.ai/start/quickstart) ·
[Prenota una demo](https://befailproof.ai/get-a-demo)

---

## Documentazione

| Inizia | |
|---|---|
| [Quickstart](https://docs.befailproof.ai/start/quickstart) | Installa, connetti una gabbia, vedi la prima esecuzione |
| [Concetti](https://docs.befailproof.ai/start/concepts) | Come funziona il sistema di hook |
| [Gabbie supportate](https://docs.befailproof.ai/reference/harnesses) | Tutte e 12, e quello che ciascuna può applicare |

| Osserva | |
|---|---|
| [Sessioni](https://docs.befailproof.ai/sessions/overview) | Segui un'esecuzione: modelli, tool, errori, latenza |
| [Leggi una traccia](https://docs.befailproof.ai/sessions/read-a-trace) | Cosa il grafo di esecuzione ti sta dicendo |
| [Audit](https://docs.befailproof.ai/audits/overview) | Trova modelli di fallimento in molte sessioni |
| [Valutazioni](https://docs.befailproof.ai/evaluations/overview) | Valuta ogni sessione con codice, il modello di decisione o un giudice LLM |

| Applica | |
|---|---|
| [Scrivi una policy](https://docs.befailproof.ai/policies/editor) | Da un'insight, da una frase, o in codice |
| [Policy con modello di decisione](https://docs.befailproof.ai/policies/jev) | Jev giudica le chiamate rispetto a quello che l'utente ha chiesto |
| [Configurazione](https://docs.befailproof.ai/policies/local-configuration) | Ambiti di configurazione, regole di merge e parametri di policy |

| Strumenti il tuo agent | |
|---|---|
| [SDK Python](https://docs.befailproof.ai/reference/custom-agents) | Segnala esecuzioni da un agent senza gabbia |
| [SDK TypeScript](https://docs.befailproof.ai/reference/custom-agents-typescript) | Gli stessi eventi da un agent Node |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | Riferimento `allow` / `deny` / `instruct` |

---

## Licenza

MIT con [Commons Clause](https://commonsclause.com/) — gratuito per uso interno e personale; la rivendita commerciale di failproofai stesso richiede un accordo separato. Vedi [LICENSE](../../LICENSE) per il testo completo.

---

## Contribuire

Vedi [CONTRIBUTING.md](../../CONTRIBUTING.md). Nuove policy, casi limite e traduzioni sono benvenuti.

---

Costruito con ❤️ da [befailproof.ai](https://befailproof.ai) a SF e Bengaluru.
