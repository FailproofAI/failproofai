> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | **🇫🇷 Français** | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Traductions :** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Déployez des agents qui ne tombent jamais en panne.

Votre agent a exécuté `rm -rf` sur le mauvais répertoire. Il a lu `.env` dans son
contexte. Il a passé quarante minutes à réessayer le même appel cassé, puis vous a
annoncé que la tâche était terminée. **Failproof vit dans le runtime de votre agent et
capte chaque événement hook qu'il émet** : le démarrage de session, chaque prompt,
chaque appel d'outil et son résultat, les sous-agents qui se lancent, le contexte sur le
point d'être compacté, le moment où il tente de s'arrêter. **Il peut agir sur chacun
d'eux** : bloquer l'action dangereuse avant qu'elle s'exécute, recadrer l'agent en cours
d'exécution, ou le renvoyer au travail quand il abandonne trop tôt. Ensuite, il apprend
de chaque échec, pour que le harnais de votre agent s'améliore à chaque exécution.

**37 % → 69 %** de taux de réussite des tâches sur les échecs reconnus par une politique. Même modèle, sans fine-tuning
([étude FIRE](https://befailproof.ai/research/runtime-policies/))<br />
**~0,7 ms** p50 par vérification de politique, grâce à un daemon Rust dans le chemin critique<br />
**12 harnais d'agents**, une seule API de politique : Claude Code, Codex, Cursor, Hermes, OpenClaw et plus encore

Open source et gratuit pour démarrer. Installez le CLI, connectez Failproof Cloud, et votre premier
audit s'exécute sur l'historique réel de vos agents.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## Harnais pris en charge

Douze harnais répartis en deux catégories : dix CLI de codage, et deux passerelles de
chat et d'assistant (Hermes, OpenClaw).

Vous construisez votre propre agent, sur n'importe quel framework ou sans framework ?
Remontez ses exécutions via le
[SDK Python](https://docs.befailproof.ai/reference/custom-agents) ou le
[SDK TypeScript](https://docs.befailproof.ai/reference/custom-agents-typescript),
qui vous offrent le tracing, les sessions, les évaluations et les audits. L'application
des politiques nécessite un hook dans votre propre runtime. [Contactez-nous](mailto:support@befailproof.ai) et nous l'adapterons ensemble.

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

## Démarrez : identifiez où vos agents échouent, puis bloquez-le

```sh
npm install -g failproofai
failproofai config                # connectez vos agents, reliez-les à Failproof Cloud (gratuit)
failproofai backfill --since 7d   # importez la dernière semaine d'exécutions déjà sur disque
```

1. **Connexion.** `failproofai config` détecte chaque agent sur cette machine, s'accroche à
   chacun d'eux, démarre le daemon en arrière-plan et vous connecte à Failproof Cloud dans
   votre navigateur. Pas encore de compte ? Créez-en un directement, sur le plan gratuit.
2. **Backfill.** Vos agents tournent depuis des semaines, et cet historique est déjà sur
   cette machine. `failproofai backfill --since 7d` envoie les sept derniers jours
   ([pour les harnais pris en charge](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   afin que vous démarriez avec de vraies données plutôt qu'un tableau de bord vide.
3. **Audit.** Dès que les exécutions arrivent, Cloud lance automatiquement votre premier audit.
   Il lit vos sessions, regroupe les dysfonctionnements en modes d'échec nommés, et transforme
   chacun en une **analyse**, accompagnée des sessions qui l'attestent. Le plan gratuit inclut
   des audits mensuels.
4. **Activez des politiques adaptées à vos agents.** Ouvrez une analyse et cliquez sur
   **prevent this →**. Failproof rédige une politique pour cet échec précis et la teste sur
   les appels d'outils passés de vos agents. Vous pouvez ensuite la déployer sur toutes les
   machines, en mode observation d'abord ou en application immédiate.

Vous configurez une CI, un conteneur, ou vous laissez un agent effectuer l'installation ?
`failproofai config` détecte qu'il n'y a personne à consulter et applique les valeurs par
défaut sans rien demander.

---

## Une politique, tous les harnais

Chaque harnais parle son propre dialecte :
- Claude Code lit un verdict JSON, tandis que le droid de Factory ne s'arrête que sur le code de sortie 2.
- Cursor force un nouveau tour avec un `followup_message`.
- OpenCode et OpenClaw n'ont aucun hook shell, uniquement des plugins in-process, et Hermes
  charge un plugin Python natif.
- Même l'outil shell a six noms : `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`.

Failproof traduit tout cela :
- Chaque événement est mappé sur un ensemble canonique de 29 (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Chaque nom d'outil et argument est mappé sur une forme canonique.
- Chaque verdict est retraduit dans la forme exacte qu'obéit ce harnais.

Ainsi, une politique écrite une seule fois pour `Bash` bloque la même commande dans Claude Code, Codex,
Hermes et Goose. Une règle « lance les tests avant de t'arrêter » renvoie l'agent au travail sur
tous les harnais disposant d'un hook de fin de tour.

Chaque contrat est vérifié contre ce CLI et épinglé, avec ce sur quoi il a été vérifié, dans
une matrice de capacités que la suite de tests contrôle à chaque assertion. Le blocage avant
l'exécution d'un outil est vérifié sur les douze harnais ; les règles de fin de tour sur huit.
La [matrice par harnais](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
indique précisément quels événements chacun respecte.

---

## Des politiques écrites pour vos agents

Une politique peut écouter n'importe lequel de ces événements. Avant un appel d'outil,
elle peut bloquer la commande purement et simplement. Quand un prompt arrive, elle peut
ajouter du contexte. Quand l'agent essaie de s'arrêter, elle peut le renvoyer terminer
le travail. Quelle que soit sa décision, l'agent est informé de la raison. Il existe deux
types de politiques, que vous pouvez combiner :

- **Code.** Du JavaScript pur, pour tout ce que vous pouvez vérifier précisément : chemins,
  commandes, arguments, limites. C'est simplement du code, donc il peut aussi appeler votre
  propre modèle.
- **Modèle de décision.** Des questions oui/non en langage naturel auxquelles Jev, notre
  classificateur rapide, répond pour chaque appel en le confrontant à ce que l'utilisateur
  a réellement demandé. Le `rm -rf build/` que vous avez demandé passe ; le `rm -rf ~` qui
  s'est glissé dans un plan ne passe pas. Utilisez-le pour les décisions subjectives
  qu'aucune expression régulière ne peut prendre.

**Vous n'avez à en écrire aucune.** Failproof les rédige pour vous. Ouvrez une analyse dans
Cloud et cliquez sur **prevent this →**, ou décrivez la règle en une phrase. Failproof
rédige la politique, la teste sur les appels d'outils passés de vos agents, et la déploie
sur toutes les machines, en observation d'abord ou en application immédiate.

Voici quelques exemples de ce qu'une politique peut détecter, et ce qu'elle fait :

| Exemple | Ce qu'elle détecte | Action |
|---|---|---|
| `block-env-files` | Lectures de `.env` et autres fichiers secrets | **Bloque** |
| `block-kubectl` | Modifications non revues sur une infrastructure en production | **Bloque** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, un `DELETE` sans clause de restriction | **Avertit** l'agent et le laisse décider |
| `warn-repeated-tool-calls` | L'agent qui boucle sur le même appel en échec | **Avertit** l'agent de changer d'approche |
| `no-refunds-over-limit` *(la vôtre)* | Un agent de support qui approuve un remboursement non autorisé | Ce que vous décidez |
| `no-production-writes` *(la vôtre)* | Écritures et modifications de fichiers sur des chemins de production (le code ci-dessous ; les commandes shell ne sont pas vérifiées) | **Bloque** |

Vous préférez en écrire une vous-même ? Enregistrez-la dans `.failproofai/policies/` sous le nom,
par exemple, `no-production-writes-policies.mjs` et elle se charge automatiquement
([règles de nommage](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Commitez-la,
et chaque membre de l'équipe dont les agents utilisent Failproof la recevra au prochain pull.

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

Chaque politique retourne l'une de trois décisions : `allow()`, `deny(message)` ou
`instruct(message)`. La dernière est le super-pouvoir discret. Au lieu de faire percuter
l'agent contre un mur, elle le recadre (« lance les tests avant de t'arrêter »,
« utilise la base de données de staging ») et l'agent se corrige de lui-même.

→ [Écrire une politique](https://docs.befailproof.ai/policies/editor) ·
[Politiques avec modèle de décision](https://docs.befailproof.ai/policies/jev) ·
[Plus d'exemples](https://docs.befailproof.ai/policies/packs)

---

## Conçu pour des agents qui tournent en autonomie

Une vérification qui ne coûte rien peut s'exécuter sur chaque événement, en permanence.
C'est ce qui vous permet de donner plus d'autonomie à un agent, et non moins :

- **Sous la milliseconde, sur chaque événement.** `failproofaid` est un daemon Rust avec
  un worker de politique préchauffé derrière un socket Unix accessible uniquement au
  propriétaire. Une vérification qui coûtait auparavant ~700 ms prend désormais ~0,7 ms
  au p50, ce qui permet aux politiques de surveiller chaque événement de chaque session
  sans que l'agent le ressente. [Comment nous y sommes arrivés →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Toujours actif, même quand vous ne l'êtes pas.** Il tourne en tant que service
  système dès le démarrage, sans connexion requise. Les tâches nocturnes, les exécutions
  cron et les sessions détachées bénéficient de la même protection que celle dans votre
  terminal.
- **Un seul daemon, toujours synchronisé.** Le même processus envoie chaque exécution à
  Cloud et maintient vos politiques à jour, afin qu'une politique approuvée atteigne
  chaque machine sans redéploiement.
- **Des agents qui signalent quand ils sont bloqués.** [Self Reports](https://docs.befailproof.ai/self-reports)
  donne à chaque agent un outil `report` pour signaler une boucle, une credential cassée,
  un contexte manquant ou une demande impossible à satisfaire. Aucune politique ne peut
  bloquer l'appel, et chaque rapport est rattaché à sa session, ce qui vous permet de
  voir où les agents se bloquent sans lire chaque transcription. Activé par défaut ;
  `failproofai self-report disable` (ou le bouton Cloud) le désactive.

---

## Failproof Cloud : un harnais qui s'améliore tout seul

Les garde-fous génériques sont écrits pour l'agent de tout le monde. Failproof Cloud est
conçu pour **le vôtre**, à partir des **traces réelles de votre agent**, que vous en
fassiez tourner un ou une centaine.

Chaque exécution alimente une boucle qui améliore le harnais autour de votre agent :

1. **Trace.** Chaque prompt, appel de modèle, appel d'outil et résultat, en direct et
   rejouable, avec les sous-agents parallèles sur leurs propres voies, la latence, les
   coûts et les fenêtres de contexte, et du SQL sur l'ensemble.
2. **Audit.** Les audits lisent vos sessions selon un calendrier et regroupent les
   dysfonctionnements en modes d'échec nommés : les boucles, les mauvais outils et les
   abandons silencieux propres à votre agent. Chacun devient une **analyse**, étayée par
   les sessions qui le prouvent.
3. **Vérification.** Transformez une analyse en évaluation et chaque nouvelle session est
   notée pour ce critère, par du code, le modèle de décision, un juge LLM ou un agent.
   Quand l'échec revient, des alertes vous parviennent sur Slack, par e-mail ou via un
   webhook signé.
4. **Correction.** Cliquez sur **prevent this →** et Failproof rédige la politique pour
   cet échec précis. Il teste la politique sur les appels d'outils passés de votre agent,
   puis la déploie, en observation d'abord ou en application immédiate.
5. **Répétition.** Le prochain audit s'exécute sur des traces où cet échec ne peut plus
   se produire, et trouve le suivant.

Le modèle ne change jamais. Le harnais autour de lui apprend de chaque échec. C'est
l'idée derrière notre [étude FIRE](https://befailproof.ai/research/runtime-policies/),
où des politiques dérivées des échecs d'un agent ont fait passer le taux de réussite des
tâches de **37 % à 69 %** sur les échecs reconnus. Même modèle, sans fine-tuning.

> « Les audits sont ce qui a changé notre façon de travailler. Nous avons désormais moins
> d'incidents, moins de gaspillage de calcul et des livraisons plus rapides. »
> — Pratheep Velicherla, CTO, Testsigma

Posez n'importe quelle question à l'**agent failproof** sur votre agent en langage naturel,
ou accédez aux mêmes données dans vos propres outils via le [serveur MCP](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) et le CLI `fp`.

Démarrez avec un agent sur le plan gratuit : 5 000 exécutions par mois, sans carte bancaire.
L'hébergement dans votre propre cluster est disponible sur le plan Enterprise.

→ [Commencer gratuitement](https://app.befailproof.ai) ·
[Tarifs](https://befailproof.ai/pricing) ·
[Démarrage rapide](https://docs.befailproof.ai/start/quickstart) ·
[Réserver une démo](https://befailproof.ai/get-a-demo)

---

## Documentation

| Démarrer | |
|---|---|
| [Démarrage rapide](https://docs.befailproof.ai/start/quickstart) | Installer, connecter un harnais, voir la première exécution |
| [Concepts](https://docs.befailproof.ai/start/concepts) | Fonctionnement du système de hooks |
| [Harnais pris en charge](https://docs.befailproof.ai/reference/harnesses) | Les 12 harnais et ce que chacun peut appliquer |

| Observer | |
|---|---|
| [Sessions](https://docs.befailproof.ai/sessions/overview) | Suivre une exécution : modèles, outils, erreurs, latence |
| [Lire une trace](https://docs.befailproof.ai/sessions/read-a-trace) | Ce que le graphe d'exécution vous révèle |
| [Audits](https://docs.befailproof.ai/audits/overview) | Identifier les schémas d'échec sur de nombreuses sessions |
| [Évaluations](https://docs.befailproof.ai/evaluations/overview) | Noter chaque session avec du code, le modèle de décision ou un juge LLM |

| Appliquer | |
|---|---|
| [Écrire une politique](https://docs.befailproof.ai/policies/editor) | À partir d'une analyse, d'une phrase ou en code |
| [Politiques avec modèle de décision](https://docs.befailproof.ai/policies/jev) | Jev évalue les appels par rapport à ce que l'utilisateur a demandé |
| [Configuration](https://docs.befailproof.ai/policies/local-configuration) | Portées de configuration, règles de fusion et paramètres de politique |

| Instrumenter votre propre agent | |
|---|---|
| [SDK Python](https://docs.befailproof.ai/reference/custom-agents) | Remonter les exécutions depuis un agent sans harnais |
| [SDK TypeScript](https://docs.befailproof.ai/reference/custom-agents-typescript) | Les mêmes événements depuis un agent Node |
| [SDK de politique](https://docs.befailproof.ai/reference/policy-sdk) | Référence `allow` / `deny` / `instruct` |

---

## Licence

MIT avec [Commons Clause](https://commonsclause.com/) — gratuit pour usage interne et personnel ; la revente commerciale de failproofai lui-même nécessite un accord séparé. Voir [LICENSE](../../LICENSE) pour le texte complet.

---

## Contribuer

Voir [CONTRIBUTING.md](../../CONTRIBUTING.md). Nouvelles politiques, cas limites et traductions sont les bienvenus.

---

Fait avec ❤️ par [befailproof.ai](https://befailproof.ai) à SF et Bengaluru.
