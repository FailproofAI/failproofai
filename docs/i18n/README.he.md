> **⚠️** هذه ترجمة آلية. للاطلاع على أحدث إصدار، راجع [English README](../../README.md).

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | **🇮🇱 עברית**

---
<div dir="rtl">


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

**תרגומים:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## שלח אג'נטים שלעולם לא נכשלים.

האג'נט שלך הפעיל `rm -rf` בספרייה הלא נכונה. הוא קרא את `.env` לתוך ההקשר שלו. הוא בילה 
ארבעים דקות בחזרה על אותו קול שבור, ואז אמר לך שהמשימה הושלמה.
**Failproof חי בזמן הריצה של האג'נט שלך ושומע כל אירוע hook שהוא משדר**: הסשן מתחיל, כל prompt, כל קול כלי והתוצאה שלו, תת-אג'נטים צפים, 
הקשר עמוד לפי עמוד, הרגע שהוא מנסה להפסיק. **הוא יכול לפעול על כל אחד מהם**: חסום את הפעולה הרעה לפני שהיא מתבצעת, הנחה את האג'נט באמצע הריצה, או שלח אותו חזרה לעבודה כשהוא מסיים מוקדם. ואז הוא לומד מכל כישלון, כך שהרתיעה של האג'נט שלך משתפרת עם כל ריצה.

**37% → 69%** הצלחת משימה בכישלונות שמדיניות הכירה. אותו מודל, ללא 미-tuning
([FIRE study](https://befailproof.ai/research/runtime-policies/))<br />
**~0.7 ms** p50 לכל בדיקת מדיניות, מתוך Rust daemon בנתיב חם<br />
**12 רתיעות אג'נט**, ממשק API מדיניות אחד: Claude Code, Codex, Cursor, Hermes, OpenClaw ועוד

קוד פתוח וחינמי להתחלה. התקן את CLI, התחבר לענן Failproof, והביקורת הראשונה שלך מתחילה בהיסטוריית האג'נטים שלך האמיתית.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI בפעולה" width="800" />
</p>

---

## רתיעות נתמכות

שתים עשרה רתיעות בשתי מחלקות: עשרה CLIs קידוד ושתיים שערים של צ'ט וסייע
(Hermes, OpenClaw).

בונה את האג'נט שלך, בכל framework או ללא framework? דווח על הריצות שלו דרך
[Python SDK](https://docs.befailproof.ai/reference/custom-agents) או
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript),
שנותנים לך זימון, סשנים, הערכות וביקורות. אכיפה שם צריכה hook בזמן הריצה שלך.
[דבר איתנו](mailto:support@befailproof.ai) ואנחנו נעמיד אותה.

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

## להתחיל: מצא איפה האג'נטים שלך נכשלים, ואז עצור את זה

```sh
npm install -g failproofai
failproofai config                # hook the agents שלך, התחבר לענן Failproof (חינם)
failproofai backfill --since 7d   # הביא את שבוע האחרון של ריצות כבר בדיסק
```

1. **התחבר.** `failproofai config` מוצא כל אג'נט במכונה זו, hook לכל אחד,
   מתחיל את ה-daemon ברקע, ומחתם אתך לענן Failproof בדפדפן שלך. עדיין ללא חשבון? קח אחד בדיוק שם, בתוכנית החינמית.
2. **מלא את הפערים.** האג'נטים שלך התחילו לרוץ במשך שבועות, והיסטוריה זו כבר בדיסק
   זה. `failproofai backfill --since 7d` שולח את שבעת הימים האחרונים
   ([for supported harnesses](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   כך שתתחיל עם ראיות אמיתיות במקום לוח מחוונים ריק.
3. **ביקורת.** ברגע שריצות נחתות, Cloud מתחילה את הביקורת הראשונה שלך בעצמה. זה קורא
   את הסשנים שלך, מקבץ מה שהשתבש לתוך מצבי כישלון בעלי שם, והופך כל אחד לתוך **insight**, עם הסשנים שמוכיחים את זה. התוכנית החינמית כוללת ביקורות
   בכל חודש.
4. **חבר מדיניות שנבנתה עבור האג'נטים שלך.** פתח insight והכה **prevent this →**.
   Failproof מעבר מדיניות לאותו כישלון מדויק ובודק אותה כנגד עבר כלי
   קריאות של האג'נטים שלך. אתה אז מתפרש אותה לכל מכונה, צופה קודם או אכיפה
   מיד.

הגדרת CI, container, או הנחת אג'נט להפעיל את ההתקנה? `failproofai config`
מבחין שאין אחד לשאול ומחיל את ברירות המחדל ללא הנחיות.

---

## מדיניות אחת, כל רתיעה

כל רתיעה דוברת ניב שלה:
- Claude Code קורא פסק דין JSON, בעוד שה-droid של Factory עוצר רק בקוד יציאה 2.
- Cursor מכריח תור נוסף עם `followup_message`.
- OpenCode ו-OpenClaw אין להם hooks shell בכלל, רק plugins in-process, ו-Hermes
  טוען plugin Python מקורי.
- אפילו לכלי shell יש שישה שמות: `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`.

Failproof תורגם את כל זה:
- כל אירוע מפות על קבוצה קנונית אחת של 29 (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- כל שם כלי וטיעון מפות על צורה קנונית אחת.
- כל פסק דין מתורגם חזרה לצורה המדויקת שרתיעה זו מציית.

אז מדיניות שנכתבה פעם כנגד `Bash` חוסמת את אותו פקודה ב-Claude Code, Codex,
Hermes ו-Goose. שער "הפעל את הבדיקות לפני שתעצור" שולח את האג'נט חזרה לעבודה על
כל רתיעה שיש לה hook turn-end.

כל חוזה מאומת כנגד CLI זה וקבוע, עם מה שהוא אומת, ב-
מטריקס יכולת שחד הבדיקה בודק כל טענה כנגד. חסימה לפני קול כלי מאומתת על כל שתים עשרה רתיעות; שערים turn-end
על שמונה. [מטריקס per-harness](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
מראה בדיוק אילו אירועים כל אחד כובד.

---

## מדיניות, כתובה עבור האג'נטים שלך

מדיניות יכולה להאזין לכל אחד מאירועים אלה. לפני קול כלי, היא יכולה לחסום את הפקודה
בגלוי. כאשר prompt מגיע, היא יכולה להוסיף הקשר. כאשר האג'נט מנסה להפסיק, היא
יכולה לשלוח אותו חזרה כדי לסיים את העבודה. כל מה שהוא מחליט, האג'נט נאמר למה. יש
שני סוגי מדיניות, ואתה יכול לערבב אותם:

- **Code.** JavaScript רגיל, לכל דבר שתוכל לבדוק בדיוק: נתיבים, פקודות,
  טיעונים, מגבלות. זה רק קוד, כך שהוא יכול להתקשר למודל שלך משלך גם כן.
- **Decision model.** שאלות כן/לא בשפה אנגלית רגילה שJev, המסווג המהיר שלנו,
  עונה עליהן לכל קול כנגד מה שהמשתמש בעצם ביקש. ה-`rm -rf build/`
  שביקשת עובר דרך; ה-`rm -rf ~` שחמקה לתוכנית לא. השתמש בו
  לקריאות השיפוט שאף regex לא יכול לעשות.

**אתה לא צריך לכתוב אף אחד מהם.** Failproof כותב אותם עבורך. פתח insight ב-
Cloud והכה **prevent this →**, או תאר את הכלל בחיתוך. Failproof מעבר
מדיניות, בודק אותה כנגד עבר כלי קריאות של האג'נטים שלך, ומתפרש אותה לכל
מכונה, צפיית ראשונה או אכיפה מיד.

כמה דוגמאות של מה שמדיניות יכולה לתפוס, ומה היא עושה בעניין זה:

| דוגמה | מה היא תופסת | עושה |
|---|---|---|
| `block-env-files` | קריאות של `.env` ו-files סודות אחרים | **חוסמת** |
| `block-kubectl` | שינויים לא סקור לתשתית חיה | **חוסמת** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, unbounded `DELETE` | **מוזהרת** את האג'נט ונותנת לו להחליט |
| `warn-repeated-tool-calls` | האג'נט לופ על אותו קול נכשל | **מוזהרת** את האג'נט לשנות גישה |
| `no-refunds-over-limit` *(שלך)* | אג'נט תמיכה מאשר החזר שהוא לא מורשה | כל מה שתחליט |
| `no-production-writes` *(שלך)* | כתיבת קבצים עריכה לנתיבי ייצור (הקוד למטה; פקודות shell לא בדוקות) | **חוסמת** |

עדיף לכתוב אחד בעצמך? שמור אותו ב-`.failproofai/policies/` כמו,
`no-production-writes-policies.mjs` וזה טוען באופן אוטומטי
([naming rules](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Commit
זה, וכל חברים שלך שהאג'נטים שלהם מפעילים Failproof קבל אותו ב-pull הבא שלהם.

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

כל מדיניות חוזרת על אחת משלוש החלטות: `allow()`, `deny(message)`, או
`instruct(message)`. האחרון הוא הכוח העל כתום שלנו. במקום לסדוק את האג'נט
לקיר, היא מנחה אותו ("הפעל את הבדיקות לפני שתעצור", "השתמש בנתונים בשלב ביניים")
והאג'נט מתקן קורס בעצמו.

→ [כתוב מדיניות](https://docs.befailproof.ai/policies/editor) ·
[Decision-model policies](https://docs.befailproof.ai/policies/jev) ·
[עוד דוגמאות](https://docs.befailproof.ai/policies/packs)

---

## בנוי עבור אג'נטים שרצים בעצמם

בדיקה שעולה כלום יכולה לרוץ על כל אירוע, כל הזמן. זה מה שמאפשר לך
הנח אג'נט עוד עצמאות, לא פחות:

- **תת-אלפית שנייה, על כל אירוע.** `failproofaid` הוא Rust daemon עם עובד
  מדיניות חם מראש מאחורי unix socket owner-only. בדיקה שעלתה ~700 ms כעת
  לוקח ~0.7 ms בـ p50, כך שמדיניות יכולה לראות כל אירוע של כל סשן והאג'נט
  לעולם לא מרגיש את זה. [איך קיבלנו שם →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **תמיד על, אפילו כשאתה לא.** זה רץ כשירות מערכת מ-boot, ללא
  כניסה צריכה. עבודות בלילה, cron רצים וסשנים מנוותקים קבל את אותה הגנה
  כמו זה בטרמינל שלך.
- **daemon אחד, תמיד בסנכרון.** אותו תהליך משלחנות כל ריצה לענן ו-keeps
  המדיניויות שלך עדכניות, כך שמדיניות שאתה מאשר מגעת לכל מכונה ללא
  redeploy.
- **אג'נטים שאומרים כשהם תקועים.** [Self Reports](https://docs.befailproof.ai/self-reports)
  נותן לכל אג'נט `report` כלי עבור looping, אישור שבור, הקשר חסר או בקשה
  שהוא לא יכול לעשות. אין מדיניות יכולה לחסום את הקול, וכל דוח נוחת על
  הסשן שלו, כך שתראה היכן אג'נטים תקועים ללא קריאה כל תמלול. זה על
  כברירת מחדל; `failproofai self-report disable` (או ענן switch) הופכת את זה off.

---

## Failproof Cloud: רתיעה שמשפרת את עצמה

משמרות גנריות כתובות לכל אחד's agent. Failproof Cloud בנוי עבור
**שלך**, מ-**עקבות של האג'נט שלך**, בין אם אתה מפעיל אג'נט אחד או מאה.

כל ריצה מזין לולאה שעושה את הרתיעה סביב האג'נט שלך טוב יותר:

1. **Trace.** כל prompt, מודל קול, קול כלי וגם תוצאה, חי וניתן לשיחזור, עם
   תת-אג'נטים מקבילים על הנתיבים שלהם, זמן פקידות, עלות וחלונות הקשר, ו-SQL
   על כל זה.
2. **Audit.** ביקורות קורא את הסשנים שלך בלוח זמנים וקובץ מה שהשתבש ל-
   מצבי כישלון בעלי שם: הלולאות, כלים לא נכונים ו-quiet give-ups שהם ספציפיים לאג'נט שלך. כל אחד הופך ל**insight**, תמך על ידי הסשנים שמוכיחים את זה.
3. **Check.** הפוך insight לביקורת שדירוג כל סשן חדש עבורו, על ידי
   קוד, מודל הוויתור, שופט LLM או אג'נט. כאשר הכישלון חוזר,
   התראות להגיע לך על Slack, דוא"ל או חתום webhook.
4. **Fix.** הכה **prevent this →** ו-Failproof כתב את המדיניות לאותו כישלון מדויק. זה
   בודק את המדיניות כנגד קול כלי עבר של האג'נט שלך, ואז מתפרש אותה,
   צפיית ראשונה או אכיפה מיד.
5. **Repeat.** הביקורת הבאה רצה על עקבות שבהם לא יכול להיות שהכישלון הזה קורה
   עוד, ומוצא את הבא.

המודל לעולם לא משתנה. הרתיעה סביבו לומד מכל כישלון. זו הרעיון
מאחורי [FIRE study](https://befailproof.ai/research/runtime-policies/) שלנו, איפה
מדיניויות שהפיקו מכישלונות של אג'נט לקחו הצלחת משימה מ-**37% ל-69%** על
הכישלונות שהם הכירו. אותו מודל, ללא micro-tuning.

> מדיניות "הביקורות היו החלק ששינה את הדרך שלנו פעל. אנחנו עכשיו יש פחות
> אירוע, פחות בזבוז קומפיוטציה, וספינה מהירה יותר."
> — Pratheep Velicherla, CTO, Testsigma

שאל את **failproof agent** כל דבר על האג'נט שלך בשפה אנגלית רגילה, או משוך
את אותם נתונים לכלים שלך דרך [MCP server](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) וה-`fp` CLI.

התחל עם אג'נט אחד בתוכנית החינמית: 5,000 ריצות חודשיות, אין כרטיס. Self-hosting בתוך
הקלטר שלך זמין בתוכנית Enterprise.

→ [התחל חינם](https://app.befailproof.ai) ·
[Pricing](https://befailproof.ai/pricing) ·
[Quickstart](https://docs.befailproof.ai/start/quickstart) ·
[Book a demo](https://befailproof.ai/get-a-demo)

---

## תיעוד

| התחל | |
|---|---|
| [Quickstart](https://docs.befailproof.ai/start/quickstart) | התקן, חבר רתיעה, ראה את הריצה הראשונה |
| [Concepts](https://docs.befailproof.ai/start/concepts) | איך מערכת hook פועלת |
| [Supported harnesses](https://docs.befailproof.ai/reference/harnesses) | כל 12, ומה כל אחד יכול אכוף |

| תצפית | |
|---|---|
| [Sessions](https://docs.befailproof.ai/sessions/overview) | עקוב אחר ריצה: מודלים, כלים, שגיאות, זמן פקידות |
| [Read a trace](https://docs.befailproof.ai/sessions/read-a-trace) | מה גרף הביצוע אומר לך |
| [Audits](https://docs.befailproof.ai/audits/overview) | מצא דפוסי כישלון על פני סשנים רבים |
| [Evaluations](https://docs.befailproof.ai/evaluations/overview) | ניקוד כל סשן עם קוד, מודל הוויתור או שופט LLM |

| אכוף | |
|---|---|
| [Write a policy](https://docs.befailproof.ai/policies/editor) | מתוך insight, מתוך חיתוך, או בקוד |
| [Decision-model policies](https://docs.befailproof.ai/policies/jev) | Jev שופט קריאות כנגד מה שהמשתמש ביקש |
| [Configuration](https://docs.befailproof.ai/policies/local-configuration) | סקופים קונפיג, כללי מיזוג וברמות מדיניות |

| כלי מודים של האג'נט שלך | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | דוח ריצות מאג'נט עם אפילו רתיעה |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | אותם אירועים מ-Node agent |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct` reference |

---

## רישיון

MIT עם [Commons Clause](https://commonsclause.com/) — חינם לשימוש פנימי וישיר; מכירה מסחרית של failproofai עצמו דורש הסכם נפרד. ראה [LICENSE](../../LICENSE) לקבל את הטקסט המלא.

---

## תרומה

ראה [CONTRIBUTING.md](../../CONTRIBUTING.md). מדיניויות חדשות, מקרי קצה, ותרגומים כולם ברוכים.

---

בנוי בחיבה על ידי [befailproof.ai](https://befailproof.ai) ב-SF ו-Bengaluru.


</div>