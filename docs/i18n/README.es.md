> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | **🇪🇸 Español** | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Traducciones:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Despliega agentes que nunca fallan.

Tu agente ejecutó `rm -rf` en el directorio equivocado. Leyó `.env` en su contexto. Pasó
cuarenta minutos reintentando la misma llamada fallida y luego te dijo que la tarea estaba hecha.
**Failproof vive en el runtime de tu agente y escucha cada evento de hook que dispara**: el
inicio de sesión, cada prompt, cada llamada a herramienta y su resultado, sub-agentes que se
lanzan, el contexto a punto de compactarse, el momento en que intenta detenerse. **Puede actuar
sobre cualquiera de ellos**: bloquear la acción dañina antes de que se ejecute, redirigir al
agente en medio de una ejecución, o enviarlo de vuelta al trabajo cuando abandona demasiado pronto.
Luego aprende de cada fallo, para que el harness de tu agente mejore con cada ejecución.

**37% → 69%** de éxito en tareas en los fallos que una política reconoció. El mismo modelo, sin fine-tuning
([estudio FIRE](https://befailproof.ai/research/runtime-policies/))<br />
**~0,7 ms** p50 por verificación de política, gracias a un daemon en Rust en el camino crítico<br />
**12 harnesses de agentes**, una API de políticas: Claude Code, Codex, Cursor, Hermes, OpenClaw y más

De código abierto y gratuito para empezar. Instala el CLI, conecta Failproof Cloud y tu primera
auditoría se ejecuta sobre el historial real de tus agentes.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## Harnesses compatibles

Doce harnesses en dos categorías: diez CLIs de programación y dos pasarelas de chat y asistentes
(Hermes, OpenClaw).

¿Construyendo tu propio agente, con cualquier framework o sin ninguno? Reporta sus ejecuciones
mediante el [SDK de Python](https://docs.befailproof.ai/reference/custom-agents) o el
[SDK de TypeScript](https://docs.befailproof.ai/reference/custom-agents-typescript),
que te ofrecen trazabilidad, sesiones, evaluaciones y auditorías. Para hacer cumplir políticas
necesitas un hook en tu propio runtime. [Contáctanos](mailto:support@befailproof.ai) y lo mapeamos juntos.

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

## Primeros pasos: descubre dónde fallan tus agentes y evítalo

```sh
npm install -g failproofai
failproofai config                # conecta tus agentes, conéctate a Failproof Cloud (gratis)
failproofai backfill --since 7d   # importa la última semana de ejecuciones ya almacenadas en disco
```

1. **Conectar.** `failproofai config` encuentra todos los agentes en esta máquina, les añade
   hooks, arranca el daemon en segundo plano e inicia sesión en Failproof Cloud desde tu
   navegador. ¿Aún no tienes cuenta? Créala ahí mismo, en el plan gratuito.
2. **Importar historial.** Tus agentes llevan semanas ejecutándose y ese historial ya está en
   esta máquina. `failproofai backfill --since 7d` envía los últimos siete días
   ([para los harnesses compatibles](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   así empiezas con evidencia real en lugar de un panel vacío.
3. **Auditar.** En cuanto llegan las ejecuciones, Cloud inicia tu primera auditoría por sí solo.
   Lee tus sesiones, agrupa lo que salió mal en modos de fallo con nombre y convierte cada uno
   en un **insight**, respaldado por las sesiones que lo demuestran. El plan gratuito incluye
   auditorías mensuales.
4. **Aplicar políticas diseñadas para tus agentes.** Abre un insight y pulsa **prevent this →**.
   Failproof redacta una política para ese fallo exacto y la prueba contra las llamadas a
   herramientas pasadas de tus agentes. Luego la distribuyes a todas las máquinas, primero
   observando o aplicando directamente.

¿Configurando CI, un contenedor o dejando que un agente ejecute la instalación? `failproofai config`
detecta que no hay nadie a quien preguntar y aplica los valores por defecto sin solicitar confirmación.

---

## Una política, todos los harnesses

Cada harness habla su propio dialecto:
- Claude Code lee un veredicto JSON, mientras que el droid de Factory solo se detiene con el código de salida 2.
- Cursor fuerza otro turno con un `followup_message`.
- OpenCode y OpenClaw no tienen hooks de shell en absoluto, solo plugins en proceso, y Hermes
  carga un plugin nativo de Python.
- Incluso la herramienta de shell tiene seis nombres: `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`.

Failproof lo traduce todo:
- Cada evento se mapea en un conjunto canónico de 29 (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Cada nombre de herramienta y argumento se mapea en una forma canónica.
- Cada veredicto se traduce de vuelta a la forma exacta que ese harness obedece.

Así, una política escrita una sola vez contra `Bash` bloquea el mismo comando en Claude Code, Codex,
Hermes y Goose. Una comprobación de "ejecuta los tests antes de detenerte" devuelve al agente al
trabajo en todos los harnesses que tienen un hook de fin de turno.

Cada contrato se verifica frente a ese CLI y se fija, junto con en qué se verificó, en una matriz
de capacidades que el conjunto de pruebas comprueba en cada afirmación. El bloqueo previo a la
ejecución de una herramienta está verificado en los doce harnesses; las comprobaciones de fin de
turno en ocho. La [matriz por harness](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
muestra exactamente qué eventos honra cada uno.

---

## Políticas escritas para tus agentes

Una política puede escuchar cualquiera de esos eventos. Antes de una llamada a herramienta, puede
bloquear el comando por completo. Cuando llega un prompt, puede añadir contexto. Cuando el agente
intenta detenerse, puede enviarlo de vuelta a terminar el trabajo. Sea cual sea su decisión, se le
indica al agente el motivo. Hay dos tipos de política y puedes combinarlos:

- **Código.** JavaScript puro, para todo lo que puedas comprobar con exactitud: rutas, comandos,
  argumentos, límites. Es solo código, así que también puede llamar a tu propio modelo.
- **Modelo de decisión.** Preguntas de sí/no en inglés llano que Jev, nuestro clasificador rápido,
  responde sobre cada llamada en relación con lo que el usuario realmente pidió. El `rm -rf build/`
  que pediste pasa; el `rm -rf ~` que se coló en un plan, no. Úsalo para los juicios que ninguna
  expresión regular puede hacer.

**No tienes que escribir ninguno.** Failproof los redacta por ti. Abre un insight en Cloud y pulsa
**prevent this →**, o describe la regla en una frase. Failproof redacta la política, la prueba
contra las llamadas a herramientas pasadas de tus agentes y la distribuye a todas las máquinas,
primero observando o aplicando directamente.

Algunos ejemplos de lo que puede detectar una política y qué hace al respecto:

| Ejemplo | Qué detecta | Acción |
|---|---|---|
| `block-env-files` | Lecturas de `.env` y otros archivos con secretos | **Bloquea** |
| `block-kubectl` | Cambios no revisados en infraestructura en producción | **Bloquea** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, un `DELETE` sin límites | **Advierte** al agente y le deja decidir |
| `warn-repeated-tool-calls` | El agente en bucle con la misma llamada fallida | **Advierte** al agente para que cambie de enfoque |
| `no-refunds-over-limit` *(la tuya)* | Un agente de soporte aprobando un reembolso que no está autorizado a dar | Lo que tú decidas |
| `no-production-writes` *(la tuya)* | Escrituras y ediciones de archivos en rutas de producción (el código de abajo; los comandos de shell no se comprueban) | **Bloquea** |

¿Prefieres escribirla tú mismo? Guárdala en `.failproofai/policies/` como, por ejemplo,
`no-production-writes-policies.mjs` y se cargará automáticamente
([reglas de nomenclatura](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Haz
commit y cada compañero de equipo cuyos agentes ejecuten Failproof la recibirá en su próximo pull.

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

Cada política devuelve una de tres decisiones: `allow()`, `deny(message)` o
`instruct(message)`. La última es el superpoder silencioso. En lugar de estrellar al agente
contra una pared, lo redirige ("ejecuta los tests antes de detenerte", "usa la base de datos de
staging") y el agente corrige el rumbo por sí mismo.

→ [Escribir una política](https://docs.befailproof.ai/policies/editor) ·
[Políticas de modelo de decisión](https://docs.befailproof.ai/policies/jev) ·
[Más ejemplos](https://docs.befailproof.ai/policies/packs)

---

## Diseñado para agentes que se ejecutan solos

Una comprobación que no cuesta nada puede ejecutarse en cada evento, todo el tiempo. Eso es lo que
te permite dar a un agente más autonomía, no menos:

- **Submilisegundo, en cada evento.** `failproofaid` es un daemon en Rust con un worker de políticas
  precalentado detrás de un socket Unix de solo propietario. Una comprobación que antes costaba
  ~700 ms ahora tarda ~0,7 ms en p50, así que las políticas pueden vigilar cada evento de cada
  sesión sin que el agente lo note. [Cómo lo conseguimos →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Siempre activo, incluso cuando tú no estás.** Se ejecuta como servicio del sistema desde el
  arranque, sin necesidad de iniciar sesión. Los trabajos nocturnos, las ejecuciones de cron y las
  sesiones desconectadas reciben la misma protección que la de tu terminal.
- **Un daemon, siempre sincronizado.** El mismo proceso envía cada ejecución a Cloud y mantiene
  tus políticas actualizadas, así que una política que apruebas llega a todas las máquinas sin
  necesidad de redespliegue.
- **Agentes que dicen cuándo están atascados.** [Self Reports](https://docs.befailproof.ai/self-reports)
  da a cada agente una herramienta `report` para bucles, credenciales rotas, contexto faltante o
  solicitudes que no puede realizar. Ninguna política puede bloquear la llamada, y cada informe
  queda registrado en su sesión, así ves dónde se atascan los agentes sin leer cada transcripción.
  Está activado por defecto; `failproofai self-report disable` (o el interruptor de Cloud) lo desactiva.

---

## Failproof Cloud: un harness que mejora solo

Los guardianes genéricos están escritos para el agente de cualquiera. Failproof Cloud está construido
para **el tuyo**, a partir de **las trazas de tu propio agente**, tanto si ejecutas uno como si
ejecutas cien.

Cada ejecución alimenta un bucle que mejora el harness alrededor de tu agente:

1. **Trazar.** Cada prompt, llamada al modelo, llamada a herramienta y resultado, en vivo y
   reproducible, con sub-agentes paralelos en sus propios carriles, latencia, coste y ventanas de
   contexto, y SQL sobre todo ello.
2. **Auditar.** Las auditorías leen tus sesiones según un calendario y agrupan lo que salió mal en
   modos de fallo con nombre: los bucles, herramientas incorrectas y abandonos silenciosos
   específicos de tu agente. Cada uno se convierte en un **insight**, respaldado por las sesiones
   que lo demuestran.
3. **Comprobar.** Convierte un insight en una evaluación y cada nueva sesión se puntúa por ella,
   mediante código, el modelo de decisión, un juez LLM o un agente. Cuando el fallo regresa, las
   alertas te llegan por Slack, correo electrónico o un webhook firmado.
4. **Corregir.** Pulsa **prevent this →** y Failproof escribe la política para ese fallo exacto.
   Prueba la política contra las llamadas a herramientas pasadas de tu agente y luego la distribuye,
   primero observando o aplicando directamente.
5. **Repetir.** La siguiente auditoría se ejecuta sobre trazas donde ese fallo ya no puede ocurrir
   y encuentra el siguiente.

El modelo nunca cambia. El harness que lo rodea aprende de cada fallo. Es la idea detrás de nuestro
[estudio FIRE](https://befailproof.ai/research/runtime-policies/), donde las políticas derivadas
de los fallos de un agente llevaron el éxito en tareas del **37% al 69%** en los fallos que
reconocieron. El mismo modelo, sin fine-tuning.

> "Las auditorías son la parte que cambió nuestra forma de operar. Ahora tenemos menos incidentes,
> menos desperdicio de cómputo y entregas más rápidas."
> — Pratheep Velicherla, CTO, Testsigma

Pregúntale al **agente failproof** cualquier cosa sobre tu agente en español llano, o extrae los
mismos datos en tus propias herramientas a través del [servidor MCP](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) y el CLI `fp`.

Empieza con un agente en el plan gratuito: 5.000 ejecuciones al mes, sin tarjeta. El autoalojamiento
en tu propio clúster está disponible en el plan Enterprise.

→ [Empieza gratis](https://app.befailproof.ai) ·
[Precios](https://befailproof.ai/pricing) ·
[Inicio rápido](https://docs.befailproof.ai/start/quickstart) ·
[Reservar una demo](https://befailproof.ai/get-a-demo)

---

## Documentación

| Inicio | |
|---|---|
| [Inicio rápido](https://docs.befailproof.ai/start/quickstart) | Instalar, conectar un harness, ver la primera ejecución |
| [Conceptos](https://docs.befailproof.ai/start/concepts) | Cómo funciona el sistema de hooks |
| [Harnesses compatibles](https://docs.befailproof.ai/reference/harnesses) | Los 12 y qué puede aplicar cada uno |

| Observar | |
|---|---|
| [Sesiones](https://docs.befailproof.ai/sessions/overview) | Seguir una ejecución: modelos, herramientas, errores, latencia |
| [Leer una traza](https://docs.befailproof.ai/sessions/read-a-trace) | Qué te dice el grafo de ejecución |
| [Auditorías](https://docs.befailproof.ai/audits/overview) | Encontrar patrones de fallo en muchas sesiones |
| [Evaluaciones](https://docs.befailproof.ai/evaluations/overview) | Puntuar cada sesión con código, el modelo de decisión o un juez LLM |

| Aplicar políticas | |
|---|---|
| [Escribir una política](https://docs.befailproof.ai/policies/editor) | Desde un insight, desde una frase o en código |
| [Políticas de modelo de decisión](https://docs.befailproof.ai/policies/jev) | Jev juzga las llamadas frente a lo que pidió el usuario |
| [Configuración](https://docs.befailproof.ai/policies/local-configuration) | Ámbitos de configuración, reglas de fusión y parámetros de política |

| Instrumentar tu propio agente | |
|---|---|
| [SDK de Python](https://docs.befailproof.ai/reference/custom-agents) | Reportar ejecuciones desde un agente sin harness |
| [SDK de TypeScript](https://docs.befailproof.ai/reference/custom-agents-typescript) | Los mismos eventos desde un agente Node |
| [SDK de políticas](https://docs.befailproof.ai/reference/policy-sdk) | Referencia de `allow` / `deny` / `instruct` |

---

## Licencia

MIT con [Commons Clause](https://commonsclause.com/) — gratuito para uso interno y personal; la reventa comercial de failproofai en sí misma requiere un acuerdo separado. Consulta [LICENSE](../../LICENSE) para el texto completo.

---

## Contribuciones

Consulta [CONTRIBUTING.md](../../CONTRIBUTING.md). Son bienvenidas nuevas políticas, casos límite y traducciones.

---

Hecho con ❤️ por [befailproof.ai](https://befailproof.ai) en SF y Bengaluru.
