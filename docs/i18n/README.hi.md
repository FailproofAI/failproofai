> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | **🇮🇳 हिन्दी** | [🇹🇷 Türkçe](README.tr.md) | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**अनुवाद:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## एजेंट्स शिप करें जो कभी विफल नहीं होते।

आपका एजेंट गलत निर्देशिका पर `rm -rf` चलाता है। इसने `.env` को अपने संदर्भ में पढ़ा। यह
चालीस मिनट के लिए एक ही टूटी हुई कॉल को फिर से करने की कोशिश करता है, फिर आपको बताता है कि
कार्य पूरा हो गया है। **Failproof आपके एजेंट के रनटाइम में रहता है और उसके द्वारा फायर की जाने वाली
हर हुक इवेंट को सुनता है**: सेशन शुरुआत, हर प्रॉम्प्ट, हर टूल कॉल और इसका परिणाम, उप-एजेंट
शुरू होना, कॉन्टेक्स्ट संक्षिप्त होने वाला, जब यह रुकने की कोशिश करता है। **यह उनमें से किसी पर भी
कार्य कर सकता है**: बुरी कार्रवाई को निष्पादित होने से पहले ब्लॉक करें, एजेंट को बीच में रौकें, या जब
यह बहुत जल्दी छोड़ दे तो इसे वापस काम पर भेजें। फिर यह हर विफलता से सीखता है, इसलिए आपके एजेंट
का हार्नेस हर रन के साथ बेहतर होता है।

**37% → 69%** एक नीति द्वारा मान्यता प्राप्त विफलताओं पर कार्य सफलता। समान मॉडल, कोई फाइन-ट्यूनिंग नहीं
([FIRE अध्ययन](https://befailproof.ai/research/runtime-policies/))<br />
**~0.7 ms** p50 प्रति नीति जांच, गर्म पथ में एक Rust डेमन से<br />
**12 एजेंट हार्नेस**, एक नीति API: Claude Code, Codex, Cursor, Hermes, OpenClaw और अधिक

ओपन सोर्स और शुरू करने के लिए स्वतंत्र। CLI स्थापित करें, Failproof Cloud को कनेक्ट करें, और आपकी पहली
ऑडिट आपके एजेंट्स के वास्तविक इतिहास पर चलती है।

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## समर्थित हार्नेस

दो वर्गों में बारह हार्नेस: दस कोडिंग CLI, और दो चैट और सहायक गेटवे (Hermes, OpenClaw)।

अपना स्वयं का एजेंट बना रहे हैं, किसी भी फ्रेमवर्क पर या बिना किसी के? [Python SDK](https://docs.befailproof.ai/reference/custom-agents) या
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) के माध्यम से इसके रन की रिपोर्ट करें,
जो आपको ट्रेसिंग, सेशन, मूल्यांकन और ऑडिट देते हैं। वहां लागू करने के लिए आपके स्वयं के रनटाइम में एक हुक की आवश्यकता है। [हमसे संपर्क करें](mailto:support@befailproof.ai) और हम इसे मैप करेंगे।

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

## शुरुआत करें: पता करें कि आपके एजेंट्स कहां विफल होते हैं, फिर इसे रोकें

```sh
npm install -g failproofai
failproofai config                # hook your agents, connect to Failproof Cloud (free)
failproofai backfill --since 7d   # bring in the last week of runs already on disk
```

1. **कनेक्ट करें।** `failproofai config` इस मशीन पर हर एजेंट को खोजता है, प्रत्येक में हुक करता है,
   बैकग्राउंड डेमन शुरू करता है, और आपको अपने ब्राउज़र में Failproof Cloud में साइन इन करता है। अभी भी कोई खाता नहीं है?
   वहीं एक बनाएं, मुफ्त योजना पर।
2. **बैकफिल करें।** आपके एजेंट्स हफ्तों से चल रहे हैं, और वह इतिहास पहले से ही इस मशीन पर है। `failproofai backfill --since 7d` पिछले सात दिन भेजता है
   ([समर्थित हार्नेस के लिए](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   इसलिए आप खाली डैशबोर्ड के बजाय वास्तविक साक्ष्य के साथ शुरू करते हैं।
3. **ऑडिट करें।** जब रन आते हैं, Cloud अपने आप पर पहली ऑडिट शुरू करता है। यह आपके सेशन को पढ़ता है,
   जो कुछ गलत हुआ उसे नामित विफलता मोड में क्लस्टर करता है, और प्रत्येक को एक **अंतर्दृष्टि** में बदल देता है,
   वह सेशन के साथ जो इसे साबित करते हैं। मुफ्त योजना में प्रति माह ऑडिट शामिल हैं।
4. **अपने एजेंट्स के लिए बनाई गई नीतियों को प्लग इन करें।** एक अंतर्दृष्टि खोलें और **इसे रोकें →** दबाएं।
   Failproof उस सटीक विफलता के लिए एक नीति का मसौदा तैयार करता है और इसे आपके एजेंट्स की पिछली
   टूल कॉल के विरुद्ध परीक्षण करता है। आप फिर इसे हर मशीन पर रोल आउट करते हैं, पहले देख रहे हैं या तुरंत लागू कर रहे हैं।

CI, कंटेनर सेटअप कर रहे हैं, या एजेंट को स्थापित करने दे रहे हैं? `failproofai config` ध्यान देता है कि
पूछने के लिए कोई नहीं है और बिना संकेत के डिफ़ॉल्ट लागू करता है।

---

## एक नीति, हर हार्नेस

हर हार्नेस अपनी खुद की बोली बोलता है:
- Claude Code एक JSON वर्डिक्ट पढ़ता है, जबकि Factory का droid केवल निकास कोड 2 पर रुकता है।
- Cursor `followup_message` के साथ एक और मोड़ देता है।
- OpenCode और OpenClaw के पास कोई शेल हुक नहीं है, केवल प्रक्रिया-में प्लगइन, और Hermes
  एक नेटिव Python प्लगइन लोड करता है।
- यहां तक कि शेल टूल के छह नाम हैं: `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`।

Failproof सभी को अनुवादित करता है:
- हर इवेंट 29 में से एक विहित सेट पर मैप करता है (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …)।
- हर टूल नाम और तर्क एक विहित रूप पर मैप करता है।
- हर वर्डिक्ट को वापस उसी आकार में अनुवादित किया जाता है जो हार्नेस मानता है।

तो `Bash` के विरुद्ध एक बार लिखी गई एक नीति Claude Code, Codex, Hermes और Goose में एक ही आदेश को ब्लॉक करती है।
एक परीक्षण चलाने से पहले रोकें गेट हर हार्नेस पर एजेंट को काम पर वापस भेजता है जिसके पास टर्न-एंड हुक है।

हर अनुबंध को उस CLI के विरुद्ध सत्यापित किया जाता है और पिन किया जाता है, जिसके साथ यह सत्यापित किया गया था,
क्षमता मैट्रिक्स में जो टेस्ट सूट हर दावे के विरुद्ध जांचता है। एक टूल चलने से पहले ब्लॉकिंग सभी बारह हार्नेस पर सत्यापित है;
आठ पर टर्न-एंड गेट। [प्रति-हार्नेस मैट्रिक्स](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
बिल्कुल दिखाता है कि हर कौन सी इवेंट सम्मान करता है।

---

## नीतियां, आपके एजेंट्स के लिए लिखी गई

एक नीति किसी भी इवेंट को सुन सकती है। एक टूल कॉल से पहले, यह आदेश को बिल्कुल ब्लॉक कर सकता है। जब एक प्रॉम्प्ट
आता है, यह संदर्भ जोड़ सकता है। जब एजेंट रुकने की कोशिश करता है, यह इसे काम खत्म करने के लिए वापस भेज सकता है।
जो भी यह फैसला करता है, एजेंट को बताया जाता है कि क्यों। नीति के दो प्रकार हैं, और आप उन्हें मिला सकते हैं:

- **कोड।** सादा JavaScript, कुछ भी जो आप सटीक रूप से जांच सकते हैं: पाथ, कमांड, तर्क, सीमाएं। यह सिर्फ कोड है, इसलिए
  यह अपना खुद का मॉडल भी कॉल कर सकता है।
- **निर्णय मॉडल।** सादा-अंग्रेजी हां/नहीं प्रश्न कि हमारा तेजी से वर्गीकृत, Jev, हर कॉल के बारे में उत्तर देता है
  कि उपयोगकर्ता ने वास्तव में क्या पूछा। आपने जो `rm -rf build/` पूछा वह जाता है; `rm -rf ~` जो एक योजना में फिसल गया वह नहीं।
  इसे फैसले की कॉल के लिए उपयोग करें कि कोई regex नहीं बना सकता।

**आपको कोई भी लिखना नहीं है।** Failproof आपके लिए उन्हें लेखक करता है। Cloud में एक अंतर्दृष्टि खोलें और **इसे रोकें →** दबाएं,
या एक वाक्य में नियम का वर्णन करें। Failproof नीति का मसौदा तैयार करता है, इसे आपके एजेंट्स की पिछली टूल कॉल के विरुद्ध परीक्षण करता है,
और हर मशीन पर रोल आउट करता है, पहले देख रहा है या तुरंत लागू कर रहा है।

यहां कुछ उदाहरण हैं कि एक नीति क्या पकड़ सकती है, और वह इसके बारे में क्या करती है:

| उदाहरण | यह क्या पकड़ता है | करता है |
|---|---|---|
| `block-env-files` | `.env` और अन्य गोपनीय फ़ाइलों को पढ़ता है | **ब्लॉक** |
| `block-kubectl` | समीक्षा न किए गए बदलाव लाइव इंफ्रास्ट्रक्चर में | **ब्लॉक** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, एक असीमित `DELETE` | एजेंट को **चेतावनी** देता है और इसे फैसला करने देता है |
| `warn-repeated-tool-calls` | एजेंट एक ही विफल कॉल पर लूपिंग | एजेंट को दृष्टिकोण बदलने के लिए **चेतावनी** देता है |
| `no-refunds-over-limit` *(आपकी)* | एक समर्थन एजेंट एक refund को मंजूरी देता है जो अनुमति नहीं है | जो आप तय करते हैं |
| `no-production-writes` *(आपकी)* | फ़ाइल लिखता है और उत्पादन पाथ में संपादन (कोड नीचे; शेल कमांड की जांच नहीं की जाती है) | **ब्लॉक** |

अपना खुद का लिखना पसंद है? इसे `.failproofai/policies/` में सहेजें, उदाहरण के लिए,
`no-production-writes-policies.mjs` और यह स्वचालित रूप से लोड होता है
([नामकरण नियम](https://docs.befailproof.ai/reference/policy-sdk#convention-files))। इसे कमिट करें, और हर साथी जिसके एजेंट्स
Failproof चलाते हैं अपनी अगली pull पर इसे मिलता है।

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

हर नीति तीन निर्णयों में से एक लौटाती है: `allow()`, `deny(message)`, या
`instruct(message)`। आखिरी शांत superpower है। एजेंट को दीवार में क्रैश करने के बजाय,
यह इसे स्टीयर करता है ("परीक्षण चलाएं इससे पहले कि आप रुकें", "staging database का उपयोग करें")
और एजेंट अपने आप सही कोर्स सुधारता है।

→ [नीति लिखें](https://docs.befailproof.ai/policies/editor) ·
[निर्णय-मॉडल नीतियां](https://docs.befailproof.ai/policies/jev) ·
[अधिक उदाहरण](https://docs.befailproof.ai/policies/packs)

---

## एजेंट्स के लिए बनाया गया जो अपने आप चलते हैं

एक जांच जो कुछ भी खर्च नहीं करती हर इवेंट पर, हर समय चल सकती है। यह आपको एक एजेंट को अधिक स्वायत्तता देने देता है,
कम नहीं:

- **सब-मिलीसेकंड, हर इवेंट पर।** `failproofaid` एक Rust डेमन है जिसके पीछे एक प्री-वार्मिंग
  नीति वर्कर मालिक-केवल Unix सॉकेट के पीछे है। एक जांच जो ~700 ms खर्च करती थी अब
  p50 पर ~0.7 ms लेती है, इसलिए नीतियां हर सेशन की हर इवेंट को देख सकती हैं और एजेंट कभी महसूस नहीं करता।
  [हम कैसे वहां पहुंचे →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **हमेशा चालू, यहां तक कि जब आप नहीं हैं।** यह बूट से एक सिस्टम सेवा के रूप में चलता है, कोई लॉगिन की आवश्यकता नहीं है।
  रात के काम, cron रन और अलग-अलग सेशन को आपके टर्मिनल में एक जैसी सुरक्षा मिलती है।
- **एक डेमन, हमेशा सिंक में।** यही प्रक्रिया हर रन को Cloud में भेजता है और आपकी नीतियों को वर्तमान रखता है,
  इसलिए एक नीति जो आप मंजूरी दे रहे हैं हर मशीन तक बिना फिर से तैनाती के पहुंचता है।
- **एजेंट्स जो बताते हैं कि वे कब फंसे हैं।** [Self Reports](https://docs.befailproof.ai/self-reports)
  हर एजेंट को लूपिंग के लिए एक `report` टूल देता है, एक टूटी हुई साख, लापता संदर्भ या एक अनुरोध यह नहीं कर सकता। कोई भी नीति
  कॉल को ब्लॉक नहीं कर सकता, और हर रिपोर्ट अपने सेशन पर आता है, इसलिए आप देखते हैं कि एजेंट्स कहां फंसते हैं हर टेप्स्क्रिप्ट
  पढ़े बिना। यह डिफ़ॉल्ट रूप से चालू है; `failproofai self-report disable` (या Cloud स्विच) इसे बंद कर देता है।

---

## Failproof Cloud: एक हार्नेस जो खुद को बेहतर बनाता है

सामान्य guardrails सभी के एजेंट के लिए लिखी जाती हैं। Failproof Cloud **आपके** के लिए बनाया गया है,
**आपके एजेंट के स्वयं के ट्रेस** से, चाहे आप एक एजेंट चलाएं या सौ।

हर रन एक लूप को खिलाता है जो आपके एजेंट के चारों ओर हार्नेस को बेहतर बनाता है:

1. **ट्रेस करें।** हर प्रॉम्प्ट, मॉडल कॉल, टूल कॉल और परिणाम, लाइव और पुनरुत्पादक, समानांतर
   उप-एजेंट अपने स्वयं के लेन पर, latency, लागत और संदर्भ windows, और सभी पर SQL।
2. **ऑडिट करें।** ऑडिट अपनी अनुसूची पर आपके सेशन को पढ़ते हैं और जो कुछ गलत हुआ उसे नामित विफलता मोड में
   क्लस्टर करते हैं: लूप, गलत टूल और शांत देना जो आपके एजेंट के लिए विशिष्ट हैं। प्रत्येक एक **अंतर्दृष्टि**
   बन जाता है, वह सेशन द्वारा समर्थित जो इसे साबित करते हैं।
3. **जांचें।** एक अंतर्दृष्टि को एक eval में बदलें और हर नया सेशन इसके लिए स्कोर किया जाता है, कोड द्वारा,
   निर्णय मॉडल, एक LLM न्यायाधीश या एक एजेंट। जब विफलता फिर से आती है, अलर्ट आपके पास Slack, ईमेल या
   हस्ताक्षरित webhook पर पहुंचते हैं।
4. **ठीक करें।** **इसे रोकें →** दबाएं और Failproof उस सटीक विफलता के लिए नीति लिखता है।
   यह आपके एजेंट की पिछली टूल कॉल के विरुद्ध नीति परीक्षण करता है, फिर इसे रोल आउट करता है,
   पहले देख रहा है या तुरंत लागू कर रहा है।
5. **दोहराएं।** अगली ऑडिट उन ट्रेस पर चलती है जहां वह विफलता अब नहीं हो सकता, और अगली एक खोजता है।

मॉडल कभी नहीं बदलता। इसके चारों ओर हार्नेस हर विफलता से सीखता है। यह हमारे [FIRE अध्ययन](https://befailproof.ai/research/runtime-policies/) के पीछे का विचार है,
जहां एक एजेंट की विफलताओं से प्राप्त नीतियां कार्य सफलता को **37% से 69%** तक ले गईं विफलताओं पर वे
स्वीकृत। समान मॉडल, कोई फाइन-ट्यूनिंग नहीं।

> "ऑडिट वह हिस्सा है जिसने बदल दिया कि हम कैसे काम करते हैं। हमारे पास अब कम घटनाएं हैं,
> कम कंप्यूट बर्बादी, और तेजी से शिपिंग।"
> — Pratheep Velicherla, CTO, Testsigma

**failproof agent** को सादे अंग्रेजी में अपने एजेंट के बारे में कुछ भी पूछें, या [MCP सर्वर](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) और `fp` CLI के माध्यम से अपने स्वयं के टूल्स में समान डेटा खींचें।

मुफ्त योजना पर एक एजेंट से शुरुआत करें: 5,000 रन प्रति माह, कोई कार्ड नहीं। अपने स्वयं के क्लस्टर में स्व-होस्टिंग
Enterprise योजना पर उपलब्ध है।

→ [मुफ्त शुरू करें](https://app.befailproof.ai) ·
[मूल्य निर्धारण](https://befailproof.ai/pricing) ·
[Quickstart](https://docs.befailproof.ai/start/quickstart) ·
[डेमो बुक करें](https://befailproof.ai/get-a-demo)

---

## डॉक्यूमेंटेशन

| शुरुआत करें | |
|---|---|
| [Quickstart](https://docs.befailproof.ai/start/quickstart) | स्थापित करें, एक हार्नेस को कनेक्ट करें, पहला रन देखें |
| [अवधारणाएं](https://docs.befailproof.ai/start/concepts) | हुक सिस्टम कैसे काम करता है |
| [समर्थित हार्नेस](https://docs.befailproof.ai/reference/harnesses) | सभी 12, और हर एक क्या लागू कर सकता है |

| निरीक्षण करें | |
|---|---|
| [सेशन](https://docs.befailproof.ai/sessions/overview) | एक रन का पालन करें: मॉडल, टूल, त्रुटियां, latency |
| [ट्रेस पढ़ें](https://docs.befailproof.ai/sessions/read-a-trace) | execution graph आपको क्या बता रहा है |
| [ऑडिट](https://docs.befailproof.ai/audits/overview) | कई सेशन में विफलता पैटर्न खोजें |
| [मूल्यांकन](https://docs.befailproof.ai/evaluations/overview) | हर सेशन को कोड, निर्णय मॉडल या एक LLM न्यायाधीश के साथ स्कोर करें |

| लागू करें | |
|---|---|
| [नीति लिखें](https://docs.befailproof.ai/policies/editor) | एक अंतर्दृष्टि से, एक वाक्य से, या कोड में |
| [निर्णय-मॉडल नीतियां](https://docs.befailproof.ai/policies/jev) | Jev कॉल को उस पर फैसला करता है कि उपयोगकर्ता ने पूछा |
| [कॉन्फ़िगरेशन](https://docs.befailproof.ai/policies/local-configuration) | Config scopes, merge rules और नीति पैरामीटर |

| अपने स्वयं के एजेंट को उपकरणित करें | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | कोई हार्नेस के बिना एक एजेंट से रन की रिपोर्ट करें |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | एक Node एजेंट से समान इवेंट |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct` reference |

---

## लाइसेंस

[Commons Clause](https://commonsclause.com/) के साथ MIT — आंतरिक और व्यक्तिगत उपयोग के लिए मुफ्त;
failproofai का व्यावसायिक पुनर्विक्रय एक अलग समझौते की आवश्यकता है। पूर्ण पाठ के लिए [LICENSE](../../LICENSE) देखें।

---

## योगदान

[CONTRIBUTING.md](../../CONTRIBUTING.md) देखें। नई नीतियां, edge cases, और अनुवाद सभी स्वागत हैं।

---

❤️ के साथ [befailproof.ai](https://befailproof.ai) द्वारा SF और Bengaluru में बनाया गया।
