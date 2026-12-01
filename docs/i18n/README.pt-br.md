> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | **🇧🇷 Português** | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Traduções:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Crie agentes que nunca falham.

Seu agente executou `rm -rf` no diretório errado. Ele leu o `.env` no seu contexto. Ficou
quarenta minutos repetindo a mesma chamada com falha e depois te disse que a tarefa estava concluída.
**O Failproof vive no runtime do seu agente e ouve cada evento de hook que ele dispara**: o
início da sessão, cada prompt, cada chamada de ferramenta e seu resultado, sub-agentes sendo
inicializados, contexto prestes a ser compactado, o momento em que ele tenta parar. **Ele pode agir
em qualquer um deles**: bloquear a ação problemática antes que ela execute, guiar o agente
durante a execução, ou mandá-lo de volta ao trabalho quando ele desiste cedo demais. E aprende
com cada falha, para que o harness do seu agente melhore a cada execução.

**37% → 69%** de sucesso nas tarefas onde uma policy reconheceu a falha. Mesmo modelo, sem fine-tuning
([estudo FIRE](https://befailproof.ai/research/runtime-policies/))<br />
**~0,7 ms** p50 por verificação de policy, via daemon Rust no caminho crítico<br />
**12 harnesses de agentes**, uma API de policies: Claude Code, Codex, Cursor, Hermes, OpenClaw e mais

Open source e gratuito para começar. Instale o CLI, conecte ao Failproof Cloud, e sua primeira
auditoria roda sobre o histórico real dos seus agentes.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## Harnesses suportados

Doze harnesses em duas categorias: dez CLIs de codificação e dois gateways de chat e assistente
(Hermes, OpenClaw).

Construindo seu próprio agente, em qualquer framework ou sem nenhum? Reporte suas execuções pelo
[Python SDK](https://docs.befailproof.ai/reference/custom-agents) ou pelo
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript),
que oferecem rastreamento, sessões, avaliações e auditorias. A aplicação de policies requer um hook
no seu próprio runtime. [Fale conosco](mailto:support@befailproof.ai) e encontraremos uma solução.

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

## Comece: descubra onde seus agentes falham e evite isso

```sh
npm install -g failproofai
failproofai config                # conecte seus agentes e o Failproof Cloud (gratuito)
failproofai backfill --since 7d   # importe a última semana de execuções já salvas em disco
```

1. **Conecte.** `failproofai config` encontra todos os agentes nesta máquina, se integra a cada
   um deles, inicia o daemon em segundo plano e faz seu login no Failproof Cloud pelo navegador.
   Ainda não tem conta? Crie uma ali mesmo, no plano gratuito.
2. **Backfill.** Seus agentes já estão rodando há semanas e esse histórico já está nesta máquina.
   `failproofai backfill --since 7d` envia os últimos sete dias
   ([para harnesses suportados](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   para que você comece com evidências reais em vez de um dashboard vazio.
3. **Auditoria.** Assim que as execuções chegam, o Cloud inicia sua primeira auditoria automaticamente.
   Ele lê suas sessões, agrupa o que deu errado em modos de falha nomeados e transforma cada um
   em um **insight**, com as sessões que o comprovam. O plano gratuito inclui auditorias mensais.
4. **Aplique policies criadas para seus agentes.** Abra um insight e clique em **prevent this →**.
   O Failproof cria uma policy para aquela falha específica e a testa com as chamadas de ferramenta
   passadas dos seus agentes. Depois, você a distribui para todas as máquinas — observando primeiro
   ou aplicando imediatamente.

Configurando CI, um container ou deixando um agente executar a instalação? `failproofai config`
percebe que não há ninguém para responder e aplica os padrões sem fazer perguntas.

---

## Uma policy, todos os harnesses

Cada harness fala seu próprio dialeto:
- Claude Code lê um veredicto JSON, enquanto o droid da Factory só para com código de saída 2.
- O Cursor força uma nova rodada com uma `followup_message`.
- OpenCode e OpenClaw não têm hooks de shell, apenas plugins in-process, e o Hermes
  carrega um plugin Python nativo.
- Até a ferramenta de shell tem seis nomes: `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`.

O Failproof traduz tudo isso:
- Cada evento é mapeado para um conjunto canônico de 29 (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Cada nome de ferramenta e argumento é mapeado para uma forma canônica.
- Cada veredicto é traduzido de volta ao formato exato que aquele harness obedece.

Assim, uma policy escrita uma vez para `Bash` bloqueia o mesmo comando no Claude Code, Codex,
Hermes e Goose. Um gate de "rode os testes antes de parar" manda o agente de volta ao trabalho
em todos os harnesses que têm um hook de fim de turno.

Cada contrato é verificado contra aquele CLI e fixado — com o contexto em que foi verificado —
em uma matriz de capacidades que o conjunto de testes valida a cada afirmação. O bloqueio antes
de uma ferramenta executar é verificado em todos os doze harnesses; gates de fim de turno em oito.
A [matriz por harness](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
mostra exatamente quais eventos cada um respeita.

---

## Policies escritas para seus agentes

Uma policy pode ouvir qualquer um desses eventos. Antes de uma chamada de ferramenta, ela pode
bloquear o comando imediatamente. Quando um prompt chega, ela pode adicionar contexto. Quando o
agente tenta parar, ela pode mandá-lo de volta para concluir o trabalho. Seja qual for a decisão,
o agente é informado do motivo. Existem dois tipos de policy, e você pode combiná-los:

- **Código.** JavaScript puro, para qualquer coisa que você possa verificar com precisão: caminhos,
  comandos, argumentos, limites. É só código, então também pode chamar seu próprio modelo.
- **Modelo de decisão.** Perguntas de sim/não em inglês simples que o Jev, nosso classificador
  rápido, responde sobre cada chamada em relação ao que o usuário realmente pediu. O `rm -rf build/`
  que você solicitou passa; o `rm -rf ~` que escapou em um plano não passa. Use-o para os
  julgamentos que nenhuma regex consegue fazer.

**Você não precisa escrever nenhum dos dois.** O Failproof os cria para você. Abra um insight no
Cloud e clique em **prevent this →**, ou descreva a regra em uma frase. O Failproof escreve a
policy, a testa com as chamadas de ferramenta passadas dos seus agentes e a distribui para todas
as máquinas — observando primeiro ou aplicando imediatamente.

Alguns exemplos do que uma policy pode capturar e o que ela faz:

| Exemplo | O que captura | Ação |
|---|---|---|
| `block-env-files` | Leituras de `.env` e outros arquivos de segredos | **Bloqueia** |
| `block-kubectl` | Alterações não revisadas em infraestrutura em produção | **Bloqueia** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, um `DELETE` sem limite | **Avisa** o agente e deixa ele decidir |
| `warn-repeated-tool-calls` | O agente repetindo a mesma chamada com falha em loop | **Avisa** o agente para mudar a abordagem |
| `no-refunds-over-limit` *(sua)* | Um agente de suporte aprovando um reembolso além do permitido | O que você decidir |
| `no-production-writes` *(sua)* | Gravações e edições em caminhos de produção (o código abaixo; comandos shell não são verificados) | **Bloqueia** |

Prefere escrever você mesmo? Salve em `.failproofai/policies/` como, por exemplo,
`no-production-writes-policies.mjs` e ela carrega automaticamente
([regras de nomenclatura](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Faça
o commit e todos os colegas cujos agentes rodam o Failproof a receberão no próximo pull.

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

Cada policy retorna uma de três decisões: `allow()`, `deny(message)` ou
`instruct(message)`. A última é o superpoder silencioso. Em vez de travar o agente contra
uma parede, ela o guia ("rode os testes antes de parar", "use o banco de dados de staging")
e o agente corrige o rumo por conta própria.

→ [Escrever uma policy](https://docs.befailproof.ai/policies/editor) ·
[Policies com modelo de decisão](https://docs.befailproof.ai/policies/jev) ·
[Mais exemplos](https://docs.befailproof.ai/policies/packs)

---

## Feito para agentes que rodam por conta própria

Uma verificação sem custo pode rodar em cada evento, o tempo todo. É isso que permite dar
mais autonomia ao agente, não menos:

- **Submilissegundo, em cada evento.** `failproofaid` é um daemon Rust com um worker de policy
  pré-aquecido atrás de um socket Unix exclusivo do proprietário. Uma verificação que antes custava
  ~700 ms agora leva ~0,7 ms no p50, então as policies podem monitorar cada evento de cada sessão
  sem que o agente perceba. [Como chegamos lá →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Sempre ativo, mesmo quando você não está.** Roda como serviço do sistema desde o boot, sem
  necessidade de login. Jobs noturnos, execuções de cron e sessões desanexadas recebem a mesma
  proteção que a sessão no seu terminal.
- **Um daemon, sempre sincronizado.** O mesmo processo envia cada execução ao Cloud e mantém
  suas policies atualizadas, então uma policy aprovada chega a todas as máquinas sem precisar
  de redeploy.
- **Agentes que dizem quando estão travados.** [Self Reports](https://docs.befailproof.ai/self-reports)
  dá a cada agente uma ferramenta `report` para loops, credenciais quebradas, contexto faltando
  ou uma solicitação que ele não consegue cumprir. Nenhuma policy pode bloquear a chamada, e cada
  report aparece em sua sessão, para que você veja onde os agentes travam sem precisar ler cada
  transcrição. Está ativo por padrão; `failproofai self-report disable` (ou o botão no Cloud)
  desativa.

---

## Failproof Cloud: um harness que se aprimora sozinho

Guardrails genéricos são escritos para o agente de qualquer um. O Failproof Cloud é construído
para **o seu**, a partir dos **traces do seu próprio agente** — seja você rodando um agente ou
uma centena.

Cada execução alimenta um ciclo que melhora o harness ao redor do seu agente:

1. **Trace.** Cada prompt, chamada de modelo, chamada de ferramenta e resultado, ao vivo e
   reproduzível, com sub-agentes paralelos em suas próprias faixas, latência, custo e janelas
   de contexto, além de SQL sobre tudo isso.
2. **Auditoria.** As auditorias leem suas sessões em um cronograma e agrupam o que deu errado
   em modos de falha nomeados: os loops, ferramentas erradas e desistências silenciosas
   específicas do seu agente. Cada um vira um **insight**, respaldado pelas sessões que o comprovam.
3. **Verificação.** Transforme um insight em uma eval e cada nova sessão é pontuada para ele —
   por código, pelo modelo de decisão, por um juiz LLM ou por um agente. Quando a falha retornar,
   alertas chegam a você pelo Slack, e-mail ou webhook assinado.
4. **Correção.** Clique em **prevent this →** e o Failproof escreve a policy para aquela falha
   específica. Ele testa a policy com as chamadas de ferramenta passadas do seu agente e a
   distribui — observando primeiro ou aplicando imediatamente.
5. **Repita.** A próxima auditoria roda sobre traces onde aquela falha não pode mais acontecer,
   e encontra a próxima.

O modelo nunca muda. O harness ao redor dele aprende com cada falha. É a ideia por trás do nosso
[estudo FIRE](https://befailproof.ai/research/runtime-policies/), onde policies derivadas das
falhas de um agente elevaram o sucesso nas tarefas de **37% para 69%** nas falhas que elas
reconheceram. Mesmo modelo, sem fine-tuning.

> "As auditorias são a parte que mudou como operamos. Agora temos menos incidentes,
> menos desperdício de computação e entregas mais rápidas."
> — Pratheep Velicherla, CTO, Testsigma

Pergunte ao **agente failproof** qualquer coisa sobre seu agente em linguagem natural, ou acesse
os mesmos dados nas suas próprias ferramentas pelo [servidor MCP](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) e o CLI `fp`.

Comece com um agente no plano gratuito: 5.000 execuções por mês, sem cartão. Self-hosting no
seu próprio cluster está disponível no plano Enterprise.

→ [Comece gratuitamente](https://app.befailproof.ai) ·
[Preços](https://befailproof.ai/pricing) ·
[Quickstart](https://docs.befailproof.ai/start/quickstart) ·
[Agende uma demo](https://befailproof.ai/get-a-demo)

---

## Documentação

| Início | |
|---|---|
| [Quickstart](https://docs.befailproof.ai/start/quickstart) | Instale, conecte um harness, veja a primeira execução |
| [Conceitos](https://docs.befailproof.ai/start/concepts) | Como o sistema de hooks funciona |
| [Harnesses suportados](https://docs.befailproof.ai/reference/harnesses) | Todos os 12 e o que cada um pode aplicar |

| Observar | |
|---|---|
| [Sessões](https://docs.befailproof.ai/sessions/overview) | Acompanhe uma execução: modelos, ferramentas, erros, latência |
| [Leia um trace](https://docs.befailproof.ai/sessions/read-a-trace) | O que o grafo de execução está indicando |
| [Auditorias](https://docs.befailproof.ai/audits/overview) | Encontre padrões de falha em muitas sessões |
| [Avaliações](https://docs.befailproof.ai/evaluations/overview) | Pontue cada sessão com código, modelo de decisão ou juiz LLM |

| Aplicar | |
|---|---|
| [Escrever uma policy](https://docs.befailproof.ai/policies/editor) | A partir de um insight, de uma frase ou em código |
| [Policies com modelo de decisão](https://docs.befailproof.ai/policies/jev) | O Jev julga chamadas em relação ao que o usuário pediu |
| [Configuração](https://docs.befailproof.ai/policies/local-configuration) | Escopos de config, regras de merge e parâmetros de policy |

| Instrumente seu próprio agente | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | Reporte execuções de um agente sem harness |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | Os mesmos eventos de um agente Node |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | Referência de `allow` / `deny` / `instruct` |

---

## Licença

MIT com [Commons Clause](https://commonsclause.com/) — gratuito para uso interno e pessoal; a revenda comercial do failproofai em si requer um acordo separado. Veja [LICENSE](../../LICENSE) para o texto completo.

---

## Contribuindo

Veja [CONTRIBUTING.md](../../CONTRIBUTING.md). Novas policies, casos extremos e traduções são bem-vindos.

---

Feito com ❤️ por [befailproof.ai](https://befailproof.ai) em SF e Bengaluru.
