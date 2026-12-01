> **⚠️** هذه ترجمة آلية. للاطلاع على أحدث إصدار، راجع [English README](../../README.md).

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | **🇸🇦 العربية** | [🇮🇱 עברית](README.he.md)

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

**الترجمات:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## شحن الوكلاء الذين لا يفشلون أبداً.

تم تشغيل وكيلك `rm -rf` على الدليل الخاطئ. لقد قرأ `.env` في السياق الخاص به. أمضى
أربعين دقيقة في إعادة محاولة نفس الاستدعاء المكسور، ثم أخبرك أن المهمة اكتملت.
**يعيش Failproof في وقت تشغيل الوكيل ويسمع كل حدث خطاف يطلقه**: بدء الجلسة، كل موجه، كل
استدعاء أداة ونتيجتها، تفريخ الوكلاء الفرعيين، السياق على وشك الانضغاط، اللحظة التي يحاول فيها
التوقف. **يمكنه العمل على أي منها**: حظر الإجراء السيء قبل تنفيذه، توجيه الوكيل أثناء التشغيل،
أو إعادته للعمل عندما يستسلم مبكراً. ثم يتعلم من كل فشل، بحيث تتحسن حدود الوكيل الخاص بك مع كل
تشغيل.

**37% → 69%** نجاح المهمة في الأعطال التي تعرفها سياسة. نفس النموذج، بدون ضبط دقيق
([دراسة FIRE](https://befailproof.ai/research/runtime-policies/))<br />
**~0.7 ms** p50 لكل فحص سياسة، من خادم Rust في المسار الساخن<br />
**12 حدود وكيل**، واجهة برمجية سياسية واحدة: Claude Code و Codex و Cursor و Hermes و OpenClaw وغيرها

مفتوح المصدر ومجاني للبدء. ثبّت CLI، وتصل إلى Failproof Cloud، وأول عملية تدقيق لك تعمل على تاريخ
وكلائك الحقيقي.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI في العمل" width="800" />
</p>

---

## الحدود المدعومة

اثنا عشر حدود في فئتين: عشرة واجهات سطر أوامر الترميز، واثنتان من بوابات الدردشة والمساعد
(Hermes و OpenClaw).

هل تبني وكيلك الخاص، على أي إطار أو بدونه؟ أرسل أشغاله من خلال
[Python SDK](https://docs.befailproof.ai/reference/custom-agents) أو
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript)،
الذي يمنحك التتبع والجلسات والتقييمات والعمليات. يحتاج الفرض هناك إلى خطاف في
وقت التشغيل الخاص بك. [حدثنا](mailto:support@befailproof.ai) وسنقومه.

{/* جدول بـ 6 أعمدة بدلاً من تشغيل <img> مضمنة: أعمدة الجدول لا تعاد الالتفاف أبداً،
     لذلك تبقى الشبكة 2×6 في أي عرض نافذة (التمرير على الشاشات الضيقة جداً
     بدلاً من الانهيار في صفوف يتيمة غير متساوية). */}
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

## ابدأ: اكتشف مكان فشل وكلائك، ثم أوقفه

```sh
npm install -g failproofai
failproofai config                # hook your agents, connect to Failproof Cloud (free)
failproofai backfill --since 7d   # bring in the last week of runs already on disk
```

1. **اتصل.** `failproofai config` يجد كل وكيل على هذه الآلة، يتصل بكل واحد،
   يبدأ خادم الخلفية، ويسجلك في Failproof Cloud في المتصفح. لا حساب حتى الآن؟ أنشئ واحداً هناك
   مباشرة، في الخطة المجانية.
2. **الملء الرجعي.** كان الوكلاء الخاصون بك يعملون لأسابيع، وهذا السجل موجود بالفعل على
   هذه الآلة. `failproofai backfill --since 7d` يرسل آخر سبعة أيام
   ([للحدود المدعومة](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness))،
   لذلك تبدأ ببيانات حقيقية بدلاً من لوحة معلومات فارغة.
3. **تدقيق.** في اللحظة التي تهبط فيها الأشغال، يبدأ Cloud عملية التدقيق الأولى بشكل مستقل. يقرأ
   جلساتك، يجمع ما ذهب خطأ به في أنماط فشل مسماة، ويحول كل واحد منها إلى **رؤية**، مع الجلسات التي
   تثبتها. تتضمن الخطة المجانية عمليات تدقيق كل شهر.
4. **ضع في السياسات المصممة لوكلائك.** افتح رؤية واضغط على **منع هذا →**.
   يصيغ Failproof سياسة لهذا الفشل بالذات ويختبرها ضد استدعاءات الأداة السابقة لوكلائك. ثم قم بتفعيلها
   على كل آلة، مع المراقبة أولاً أو الفرض مباشرة.

إذا كنت تقوم بإعداد CI أو حاوية أو تسمح لوكيل بتشغيل التثبيت؟ `failproofai config`
يلاحظ أنه لا توجد نسخة للسؤال ويطبق الإعدادات الافتراضية بدون مطالبة.

---

## سياسة واحدة، كل حد

يتحدث كل حد لغته الخاصة:
- Claude Code يقرأ حكماً JSON، بينما droid Factory توقفه فقط على رمز الخروج 2.
- Cursor يفرض دورة أخرى مع `followup_message`.
- OpenCode و OpenClaw ليس لديهما خطافات shell على الإطلاق، فقط المكونات الإضافية داخل العملية، و
  Hermes تحمل مكوناً إضافياً أصلياً من Python.
- حتى أداة shell لها ستة أسماء: `Bash` و `terminal` و `Execute` و `shell`
  و `run_command` و `exec`.

يترجم Failproof كل هذا:
- يتم تعيين كل حدث على مجموعة قانونية واحدة من 29 (`SessionStart` و `UserPromptSubmit`
  و `PreToolUse` و `PostToolUse` و `SubagentStop` و `PreCompact` و `Stop` وما إلى ذلك).
- يتم تعيين كل اسم أداة وحجة على شكل قانوني واحد.
- يتم ترجمة كل حكم مرة أخرى إلى الشكل الدقيق الذي يطيعه هذا الحد.

لذا فإن السياسة المكتوبة مرة واحدة ضد `Bash` تحظر نفس الأمر في Claude Code و Codex
و Hermes و Goose. بوابة "قم بتشغيل الاختبارات قبل التوقف" ترسل الوكيل للعمل على
كل حد له خطاف نهاية الدور.

يتم التحقق من كل عقد ضد CLI ذلك والدبوس، مع ما تم التحقق منه، في
مصفوفة القدرة التي تتحقق من كل مطالبة مقابل مجموعة الاختبار. يتم التحقق من الحظر قبل تشغيل الأداة على جميع اثني عشر حداً؛ بوابات نهاية الدور
على ثمانية. تُظهر [مصفوفة كل حد](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
بالضبط الأحداث التي يشرفها كل واحد.

---

## السياسات، المكتوبة لوكلائك

يمكن لسياسة الاستماع إلى أي من تلك الأحداث. قبل استدعاء أداة، يمكنها حظر الأمر تماماً. عند وصول موجه،
يمكنها إضافة السياق. عندما يحاول الوكيل التوقف، يمكنها إعادة إرساله لإنهاء المهمة. مهما قررت،
يتم إخبار الوكيل بالسبب. هناك نوعان من السياسة، ويمكنك مزجهما:

- **كود.** JavaScript عادي، لأي شيء يمكنك التحقق منه بالضبط: المسارات والأوامر والوسائط
  والحدود. إنه مجرد كود، لذا يمكنه استدعاء نموذجك أيضاً.
- **نموذج القرار.** أسئلة بسيطة بنعم/لا بالإنجليزية يجيب عليها Jev، مصنفنا السريع،
  حول كل استدعاء ضد ما طلبه المستخدم فعلياً. `rm -rf build/`
  الذي طلبته يمر؛ `rm -rf ~` الذي انزلق إلى خطة لا. استخدمه
  لأحكام القيمة التي لا يمكن لأي regex أن يقوم بها.

**لا تضطر إلى كتابة أي منهما.** يكتبهم Failproof لك. افتح رؤية في
Cloud واضغط على **منع هذا →**، أو اشرح القاعدة في جملة واحدة. يصيغ Failproof
السياسة، يختبرها ضد استدعاءات الأداة السابقة لوكلائك، ويفعلها على كل
آلة، مع المراقبة أولاً أو الفرض مباشرة.

بعض أمثلة على ما يمكن للسياسة اكتشافه والقيام به بشأنه:

| المثال | ما يقبضه | يفعل |
|---|---|---|
| `block-env-files` | قراءات `.env` وملفات سرية أخرى | **يحظر** |
| `block-kubectl` | تغييرات غير محررة على البنية التحتية الحية | **يحظر** |
| `warn-destructive-sql` | `DROP` و `TRUNCATE` و `DELETE` غير محدود | **يحذر** الوكيل ويتركه يقرر |
| `warn-repeated-tool-calls` | الوكيل يلتف حول نفس استدعاء الفشل | **يحذر** الوكيل لتغيير الأسلوب |
| `no-refunds-over-limit` *(ملكك)* | وكيل دعم موافق على استرداد غير مسموح به | ما تقرره |
| `no-production-writes` *(ملكك)* | عمليات الكتابة والتعديلات على مسارات الإنتاج (الكود أدناه؛ لا يتم التحقق من أوامر shell) | **يحظر** |

تفضل كتابة واحد بنفسك؟ احفظه في `.failproofai/policies/` كـ
`no-production-writes-policies.mjs` وسيتم تحميله تلقائياً
([قواعد التسمية](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). التزمه،
وكل زميل في الفريق تعمل وكلاؤهم Failproof يحصل عليه في السحب التالي.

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

تعود كل سياسة بأحد ثلاثة قرارات: `allow()` أو `deny(message)` أو
`instruct(message)`. الأخير هو القوة الخارقة الهادئة. بدلاً من تحطيم الوكيل على الحائط،
فإنها توجهه (شغّل الاختبارات قبل التوقف، استخدم قاعدة البيانات الاختبارية) والوكيل يصحح المسار بمفرده.

→ [اكتب سياسة](https://docs.befailproof.ai/policies/editor) ·
[سياسات نموذج القرار](https://docs.befailproof.ai/policies/jev) ·
[أمثلة أخرى](https://docs.befailproof.ai/policies/packs)

---

## مبني للوكلاء الذين يعملون بمفردهم

الفحص الذي لا يكلف شيئاً يمكن أن يعمل على كل حدث، طوال الوقت. هذا ما يتيح لك
إعطاء وكيل مزيد من الاستقلالية، وليس أقل:

- **دون ميلي ثانية، على كل حدث.** `failproofaid` هو خادم Rust بعامل سياسة مسخن مسبقاً
  خلف مقبس Unix للمالك فقط. الفحص الذي كان يكلف ~700 ميلي ثانية يستغرق الآن ~0.7 ميلي ثانية في p50،
  لذا يمكن للسياسات مراقبة كل حدث من كل جلسة والوكيل لا يشعر به. [كيفية وصولنا هناك →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **يعمل دائماً، حتى عندما لا تكون موجوداً.** يعمل كخدمة نظام من التمهيد، بدون تسجيل الدخول.
  المهام الليلية وتشغيلات cron والجلسات المفصولة تحصل على نفس الحماية
  كما هي في محطتك.
- **خادم واحد، متزامن دائماً.** تشحن نفس العملية كل تشغيل إلى Cloud وتبقي
  سياساتك حالية، لذا تصل سياسة توافق عليها إلى كل آلة بدون إعادة نشر.
- **وكلاء يقولون متى هم عالقون.** [Self Reports](https://docs.befailproof.ai/self-reports)
  تعطي كل وكيل أداة `report` للالتفاف، بيانات اعتماد مكسورة، السياق الغائب أو
  طلب لا يمكنه القيام به. لا يمكن لأي سياسة حظر الاستدعاء، وكل تقرير يهبط على
  جلسته، لذا ترى حيث يعلق الوكلاء بدون قراءة كل نص. يكون قيد التشغيل
  افتراضياً؛ `failproofai self-report disable` (أو مفتاح Cloud) يطفئه.

---

## Failproof Cloud: حد يحسن نفسه

الحراسات الشاملة مكتوبة للجميع. Failproof Cloud مبني من أجل
**ملك**، من **آثار وكيلك الخاصة**، سواء كان لديك وكيل واحد أو مائة.

يغذي كل تشغيل حلقة تحسن الحدود حول وكيلك:

1. **تتبع.** كل موجه واستدعاء نموذج واستدعاء أداة ونتيجة، مباشر وقابل للتشغيل، مع
   وكلاء فرعيين موازيين في مساراتهم الخاصة، الكمون والتكلفة ونوافذ السياق، و SQL
   فوق كل هذا.
2. **تدقيق.** تقرأ عمليات التدقيق جلساتك في جدول زمني وتجمع ما ذهب خطأ به
   إلى أنماط فشل مسماة: الحلقات والأدوات الخاطئة والاستسلام الهادئ
   المحددة لوكيلك. يصبح كل واحد منها **رؤية**، مدعوماً بالجلسات التي تثبتها.
3. **فحص.** حوّل رؤية إلى تقييم وكل جلسة جديدة يتم تسجيلها، من خلال
   الكود أو نموذج القرار أو قاضي LLM أو وكيل. عندما يعود الفشل،
   تصل التنبيهات إليك على Slack أو البريد الإلكتروني أو webhook موقع.
4. **إصلاح.** اضغط على **منع هذا →** وسيكتب Failproof السياسة لهذا الفشل بالذات. يختبر
   السياسة ضد استدعاءات الأداة السابقة لوكيلك، ثم يفعلها،
   مع المراقبة أولاً أو الفرض على الفور.
5. **كرر.** تعمل عملية التدقيق التالية على التتبع حيث لا يمكن
   حدوث هذا الفشل بعد الآن، وتجد الفشل التالي.

النموذج لا يتغير أبداً. الحدود حول هذا يتعلم من كل فشل. إنها الفكرة
خلف [دراسة FIRE](https://befailproof.ai/research/runtime-policies/) حيث
السياسات المشتقة من أعطال الوكيل أخذت نجاح المهمة من **37% إلى 69%** على
الأعطال التي تعرفها. نفس النموذج، بدون ضبط دقيق.

> "عمليات التدقيق هي الجزء الذي غيّر طريقة عملنا. نحن الآن لدينا حوادث أقل،
> أقل إهدار الحوسبة، وشحن أسرع."
> — Pratheep Velicherla، رئيس التكنولوجيا، Testsigma

اسأل **وكيل failproof** أي شيء عن وكيلك بالإنجليزية البسيطة، أو اسحب
نفس البيانات إلى أدواتك من خلال [خادم MCP](https://docs.befailproof.ai/reference/mcp)
و [Slack](https://docs.befailproof.ai/reference/slack) و `fp` CLI.

ابدأ بوكيل واحد في الخطة المجانية: 5000 تشغيل شهرياً، بدون بطاقة. الاستضافة الذاتية في
مجموعتك الخاصة متاحة في خطة Enterprise.

→ [ابدأ مجاناً](https://app.befailproof.ai) ·
[الأسعار](https://befailproof.ai/pricing) ·
[دليل البدء السريع](https://docs.befailproof.ai/start/quickstart) ·
[احجز عرضاً توضيحياً](https://befailproof.ai/get-a-demo)

---

## التوثيق

| ابدأ | |
|---|---|
| [دليل البدء السريع](https://docs.befailproof.ai/start/quickstart) | الثبيت والاتصال بحد والاطلاع على الأول |
| [المفاهيم](https://docs.befailproof.ai/start/concepts) | كيفية عمل نظام الخطاف |
| [الحدود المدعومة](https://docs.befailproof.ai/reference/harnesses) | كل 12، وما يمكن لكل واحد فرضه |

| راقب | |
|---|---|
| [الجلسات](https://docs.befailproof.ai/sessions/overview) | اتبع تشغيل: النماذج والأدوات والأخطاء والكمون |
| [اقرأ التتبع](https://docs.befailproof.ai/sessions/read-a-trace) | ما يخبرك به الرسم البياني للتنفيذ |
| [عمليات التدقيق](https://docs.befailproof.ai/audits/overview) | أوجد أنماط الفشل عبر جلسات عديدة |
| [التقييمات](https://docs.befailproof.ai/evaluations/overview) | سجّل كل جلسة بالكود أو نموذج القرار أو قاضي LLM |

| فرض | |
|---|---|
| [اكتب سياسة](https://docs.befailproof.ai/policies/editor) | من رؤية أو من جملة أو بالكود |
| [سياسات نموذج القرار](https://docs.befailproof.ai/policies/jev) | Jev يحكم على الاستدعاءات مقابل ما طلبه المستخدم |
| [الإعدادات](https://docs.befailproof.ai/policies/local-configuration) | نطاقات الإعدادات وقواعد الدمج ومعاملات السياسة |

| جهّز وكيلك الخاص | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | الإبلاغ عن الأشغال من وكيل بدون حد |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | نفس الأحداث من وكيل Node |
| [سياسة SDK](https://docs.befailproof.ai/reference/policy-sdk) | المرجع `allow` / `deny` / `instruct` |

---

## الترخيص

MIT مع [Commons Clause](https://commonsclause.com/) — مجاني للاستخدام الداخلي والشخصي؛ تتطلب إعادة البيع التجاري لـ failproofai نفسه اتفاقية منفصلة. انظر [LICENSE](../../LICENSE) للنص الكامل.

---

## المساهمة

انظر [CONTRIBUTING.md](../../CONTRIBUTING.md). السياسات الجديدة وحالات الحافة والترجمات مرحب بها.

---

مبني بـ ❤️ من قبل [befailproof.ai](https://befailproof.ai) في SF و Bengaluru.


</div>