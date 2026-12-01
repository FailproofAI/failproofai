> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | **🇹🇷 Türkçe** | [🇻🇳 Tiếng Việt](README.vi.md) | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Çeviriler:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Hiçbir zaman başarısız olmayan ajanlar yayınlayın.

Ajanınız yanlış dizinde `rm -rf` komutunu çalıştırdı. `.env` dosyasını bağlamına okudu. Aynı bozuk çağrıyı kırk dakika boyunca yeniden denedi ve ardından görevin yapıldığını söyledi.
**Failproof ajanınızın çalışma zamanında bulunur ve ateşlediği her hook olayını dinler**: oturum başlangıcı, her prompt, her araç çağrısı ve sonucu, alt ajanlar çalışmaya başlama,
bağlam kompakt hale getirilmek üzere, durdurmayı denediği an. **Bunlardan herhangi birine harekete geçebilir**: kötü eylemi yürütülmeden engelle, ajanı çalışırken yönlendir veya erken çıkıştan sonra işe geri gönder. Ardından her başarısızlıktan öğrenir, böylece ajanınızın koruması her çalıştırmayla daha iyi hale gelir.

**%37 → %69** bir politikanın tanıdığı başarısızlıklardaki görev başarısı. Aynı model, fine-tuning yok
([FIRE çalışması](https://befailproof.ai/research/runtime-policies/))<br />
**~0.7 ms** sıcak yoldaki bir Rust daemon'undan politika başına p50<br />
**12 ajan koruması**, bir politika API'si: Claude Code, Codex, Cursor, Hermes, OpenClaw ve daha fazlası

Açık kaynak ve ücretsiz başlama. CLI'yı yükleyin, Failproof Cloud'a bağlanın ve ilk denetim ajanlarınızın gerçek geçmişinde çalışır.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI iş başında" width="800" />
</p>

---

## Desteklenen koruması

İki sınıfta on iki koruma: on kodlama CLI'si ve iki sohbet ve asistan ağ geçidi (Hermes, OpenClaw).

Herhangi bir framework veya hiçbir framework olmadan kendi ajanınızı mı oluşturuyorsunuz? Çalıştırmaları [Python SDK](https://docs.befailproof.ai/reference/custom-agents) veya
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) aracılığıyla raporlayın,
bu size izleme, oturumlar, değerlendirmeler ve denetim imkânı sağlar. Orada zorlamak için kendi çalışma zamanınızda bir hook'a ihtiyacınız vardır. [Bizimle iletişime geçin](mailto:support@befailproof.ai) ve bunu eşleştireceğiz.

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

## Başlayın: ajanlarınızın nerede başarısız olduğunu bulun, sonra durdurun

```sh
npm install -g failproofai
failproofai config                # ajanları hook'layın, Failproof Cloud'a bağlanın (ücretsiz)
failproofai backfill --since 7d   # diskte zaten olan son haftanın çalışmalarını getirin
```

1. **Bağlan.** `failproofai config` bu makinedeki her ajanı bulur, her birine hook'lar, arka plan daemon'unu başlatır ve sizi tarayıcıda Failproof Cloud'a kaydeder. Henüz hesap yok mu? Orada ücretsiz plan üzerinde bir tane oluşturun.
2. **Geri doldur.** Ajanlarınız haftalar boyunca çalışıyor ve bu geçmiş zaten bu makinede. `failproofai backfill --since 7d` son yedi günü
([desteklenen koruması için](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness))
gönderir, böylece boş bir panonunun yerine gerçek kanıtlarla başlarsınız.
3. **Denetim.** Çalışmalar geldikleri anda Cloud ilk denetimi kendi başına başlatır. Oturumlarınızı okur, ne gitmişse isimlendirilen başarısızlık modlarına böler ve her birini kanıtlayan oturumlarla birlikte bir **insight**'a dönüştürür. Ücretsiz plan aylık denetimleri içerir.
4. **Ajanlarınız için oluşturulan politikaları takın.** Bir insight'ı açın ve **bunu engelle →** tuşuna basın.
Failproof tam olarak bu başarısızlık için bir politika taslağı oluşturur ve ajanlarınızın kendi geçmiş araç çağrılarına karşı test eder. Daha sonra her makineye yukarıya alır, önce izleyerek veya hemen zorlayarak.

CI, bir kapsayıcı ayarlıyorsanız veya bir ajanın kurulumu çalıştırmasına izin veriyorsanız, `failproofai config` kimseye sorulacak kimse olmadığını fark eder ve uyarı olmadan varsayılanları uygular.

---

## Bir politika, her koruma

Her koruma kendi lehçesini konuşur:
- Claude Code bir JSON kararı okurken, Factory'nin droid yalnızca çıkış kodu 2'de durur.
- Cursor başka bir dönüşü `followup_message` ile zorlayarak başlatır.
- OpenCode ve OpenClaw hiç shell hook'ları yoktur, yalnızca işlem içi eklentileri vardır ve Hermes bir yerel Python eklentisi yükler.
- Hatta shell aracının da altı adı vardır: `Bash`, `terminal`, `Execute`, `shell`,
`run_command`, `exec`.

Failproof tüm bunları çevirir:
- Her olay 29'lu bir kanonik sete eşlenir (`SessionStart`, `UserPromptSubmit`,
`PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Her araç adı ve argümanı bir kanonik forma eşlenir.
- Her karar tam olarak bu koruma'nın uyduğu şekle geri çevrilir.

Böylece bir kez `Bash`'e karşı yazılan politika Claude Code, Codex, Hermes ve Goose'da aynı komutu engeller. Bir dönüş sonu kapısı aracılığıyla çalışan ajanı her dönüş sonu hook'una sahip korumayla işe geri gönderir.

Her sözleşme bu CLI'ye karşı doğrulanır ve sabitlenir, bu kapabilite matrisinin test süitinin her iddiayı karşı denetlediği şey üzerinde doğrulanır. Bir araç çalıştırılmadan önce engelleme on iki korumanın tamamında doğrulanır; dönüş sonu kapıları sekizde. [Koruma başına matris](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
her birinin hangi olayları onurlandırdığını tam olarak gösterir.

---

## Ajanlarınız için yazılan politikalar

Bir politika bu olaylardan herhangi birini dinleyebilir. Bir araç çağrısından önce komutu tamamen engelleyebilir. Bir prompt geldiğinde bağlam ekleyebilir. Ajan durdurmayı denediğinde işi bitirmesi için geri gönderebilir. Ne karar verirse versin, ajana neden olduğu söylenir. İki tür politika vardır ve bunları karıştırabilirsiniz:

- **Kod.** Tam olarak kontrol edebileceğiniz her şey için düz JavaScript: yollar, komutlar,
argümanlar, limitler. Bu sadece koddur, bu nedenle kendi modelinizi de çağırabilir.
- **Karar modeli.** Her çağrı hakkında Jev, hızlı sınıflandırıcımız, kullanıcının gerçekten istediğine karşı yanıtladığı düz İngilizce evet/hayır soruları. İstediğiniz `rm -rf build/` geçer; bir plana sızan `rm -rf ~` geçmez. Hiçbir regex'in yapamadığı yargı çağrıları için kullanın.

**Her ikisini de yazmak zorunda değilsiniz.** Failproof onları sizin için yazar. Cloud'da bir insight'ı açın ve **bunu engelle →**'ye basın veya kuralı bir cümlede açıklayın. Failproof politikayı taslaklandırır, ajanlarınızın kendi geçmiş araç çağrılarına karşı test eder ve her makineye yukarıya alır, önce izleyerek veya hemen zorlayarak.

Bir politikanın yakalayabileceği ve bunun hakkında yapabileceği birkaç örnek:

| Örnek | Neyi yakalar | Yapan |
|---|---|---|
| `block-env-files` | `.env` ve diğer gizli dosyaların okuması | **Engeller** |
| `block-kubectl` | Canlı altyapı değişiklikleri incelemesi yapılmadan | **Engeller** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, sınırsız `DELETE` | Ajana **uyarır** ve karar vermesine izin verir |
| `warn-repeated-tool-calls` | Ajan aynı bozuk çağrıda döngü oluşturuyor | Ajana **uyarır** ve yaklaşımı değiştirmesini söyler |
| `no-refunds-over-limit` *(sizin)* | Bir destek ajanı kendisine izin olmayan bir geri ödeme onaylıyor | Sizin karar verdiğiniz |
| `no-production-writes` *(sizin)* | Üretim yollarına dosya yazmaları ve düzenlemeleri (aşağıdaki kod; shell komutları kontrol edilmez) | **Engeller** |

Kendiniz yazarak tercih ediyor musunuz? `.failproofai/policies/` içinde örneğin
`no-production-writes-policies.mjs` olarak kaydedin ve otomatik olarak yüklenir
([adlandırma kuralları](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). İşleyin ve Failproof çalıştıran her takım arkadaşı ajanları bir sonraki çekişinde alır.

```js
import { customPolicies, deny, allow } from "failproofai";

customPolicies.add({
  name: "no-production-writes",
  match: { events: ["PreToolUse"] },
  fn: async (ctx) => {
    if (!["Write", "Edit"].includes(ctx.toolName ?? "")) return allow();
    if (ctx.toolInput?.file_path?.includes("production"))
      return deny("Üretim yollarına yazma işlemleri engellenir.");
    return allow();
  },
});
```

Her politika üç karardan birini döndürür: `allow()`, `deny(message)` veya
`instruct(message)`. Son biri sessiz bir süper güç. Ajanı bir duvara çarpmak yerine, onu yönlendirir ("durdurmadan önce testleri çalıştır", "hazırlık veritabanını kullan") ve ajan kendi başına yolunu düzeltir.

→ [Politika yazın](https://docs.befailproof.ai/policies/editor) ·
[Karar modeli politikaları](https://docs.befailproof.ai/policies/jev) ·
[Daha fazla örnek](https://docs.befailproof.ai/policies/packs)

---

## Kendi başlarına çalışan ajanlar için oluşturulmuş

Hiçbir maliyeti olmayan bir denetim her olayda, her zaman çalışabilir. İşte bu, bir ajana daha az otorite değil daha fazla otorite vermenizi sağlayan şey:

- **Submilisaniye, her olayda.** `failproofaid`, sahibine ait Unix soketinin arkasında önceden ısıtılmış politika çalışanı olan bir Rust daemon'udur. Eskiden ~700 ms maliyeti olan bir denetim şimdi p50'de ~0.7 ms alır, böylece politikalar her oturumun her olayını izleyebilir ve ajan hiçbir şey hissetmez. [Oraya nasıl vardığımız →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Her zaman açık, siz olmadığınız zaman da.** Önyüklemeden sistem hizmeti olarak çalışır, oturum açmanız gerekmez. Gecelik işler, cron çalıştırması ve ayrılmış oturumlar terminal'deki aynı korumayı alırlar.
- **Bir daemon, her zaman senkronize.** Aynı işlem her çalıştırmayı Cloud'a gönderir ve politikalarınızı güncel tutar, bu nedenle onayladığınız bir politika yeniden dağıtım olmadan her makineye ulaşır.
- **Ajanlar ne zaman sıkışıp kaldıklarını söylerler.** [Self Reports](https://docs.befailproof.ai/self-reports)
her ajana döngü oluşturma, bozuk bir kimlik bilgisi, eksik bağlam veya yapamadığı bir istek için bir `report` aracı verir. Hiçbir politika çağrıyı engelleyemez ve her rapor oturumuna iner, bu nedenle ajanların her transkripti okumadan sıkışıp kaldığını görürsünüz. Varsayılan olarak açıktır; `failproofai self-report disable` (veya Cloud anahtarı) kapatır.

---

## Failproof Cloud: kendini geliştiren bir koruma

Jenerik koruma rayları herkese karşı yazılır. Failproof Cloud **sizin için** oluşturulur, **ajanınızın kendi izlerinden**, bir ajan çalıştırsanız da yüz çalıştırsanız da.

Her çalıştırma ajanınızın etrafındaki korumasını daha iyi hale getiren bir döngüyü besler:

1. **İz.** Her prompt, model çağrısı, araç çağrısı ve sonucu, canlı ve yeniden oynatılabilir, paralel alt ajanlar kendi şeritlerinde, gecikme, maliyet ve bağlam pencereleri, ve bunların tümü üzerinden SQL.
2. **Denetim.** Denetimler oturumlarınızı bir zamanlamaya göre okur ve ne gitmişse isimlendirilen başarısızlık modlarına böler: ajanınıza özgü döngüler, yanlış araçlar ve sessiz bırakılıp gidilişler. Her biri kanıtlayan oturumlarla desteklenen bir **insight** haline gelir.
3. **Kontrol.** Bir insight'ı bir eval'a dönüştürün ve her yeni oturum kod, karar modeli, bir LLM hakim veya bir ajan tarafından puanlanır. Başarısızlık geri geldiğinde, uyarılar Slack, e-posta veya imzalı webhook üzerinde sizinize ulaşır.
4. **Düzelt.** **Bunu engelle →**'ye basın ve Failproof tam olarak bu başarısızlık için politika yazacaktır. Politikayı ajanınızın geçmiş araç çağrılarına karşı test eder ve sonra yukarıya alır, önce izleyerek veya hemen zorlayarak.
5. **Tekrarla.** Sonraki denetim o başarısızlığın artık gerçekleşemeyeceği izlerde çalışır ve sonrakini bulur.

Model hiçbir zaman değişmez. Etrafındaki koruma her başarısızlıktan öğrenir. Bu [FIRE çalışmasının](https://befailproof.ai/research/runtime-policies/) arkasındaki fikir, bir ajanın başarısızlıklarından türetilen politikaların görev başarısını tanıdıkları başarısızlıklarda **%37'den %69'a** alır. Aynı model, fine-tuning yok.

> "Denetimler, nasıl çalıştığımızı değiştiren parçaydı. Şimdi daha az olayımız, daha az hesaplama atığımız ve daha hızlı gemiyi çıkarıyoruz."
> — Pratheep Velicherla, CTO, Testsigma

**Failproof ajanından** ajanınız hakkında düz İngilizce'de herhangi bir şey sorun veya aynı verileri [MCP sunucusu](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) ve `fp` CLI aracılığıyla kendi araçlarınıza çekin.

Ücretsiz plan üzerinde bir ajanla başlayın: ayda 5.000 çalıştırma, kart yok. Kendi kümenizde kendi kendine barındırma Enterprise planında mevcuttur.

→ [Ücretsiz başla](https://app.befailproof.ai) ·
[Fiyatlandırma](https://befailproof.ai/pricing) ·
[Hızlı başlangıç](https://docs.befailproof.ai/start/quickstart) ·
[Demo kitabı](https://befailproof.ai/get-a-demo)

---

## Dokümantasyon

| Başlayın | |
|---|---|
| [Hızlı başlangıç](https://docs.befailproof.ai/start/quickstart) | Kurun, bir koruma bağlayın, ilk çalıştırmayı görün |
| [Konseptler](https://docs.befailproof.ai/start/concepts) | Hook sistemi nasıl çalışır |
| [Desteklenen koruması](https://docs.befailproof.ai/reference/harnesses) | Hepsi 12, ve her birinin neleri zorlayabileceği |

| Gözlemle | |
|---|---|
| [Oturumlar](https://docs.befailproof.ai/sessions/overview) | Bir çalıştırmayı takip edin: modeller, araçlar, hatalar, gecikme |
| [Bir izi oku](https://docs.befailproof.ai/sessions/read-a-trace) | Yürütme grafiği size ne anlatıyor |
| [Denetimler](https://docs.befailproof.ai/audits/overview) | Birçok oturum arasında başarısızlık desenleri bulun |
| [Değerlendirmeler](https://docs.befailproof.ai/evaluations/overview) | Her oturumu kod, karar modeli veya LLM hâkim ile puanlayın |

| Zorla | |
|---|---|
| [Politika yazın](https://docs.befailproof.ai/policies/editor) | Bir insight'tan, bir cümleden veya kodda |
| [Karar modeli politikaları](https://docs.befailproof.ai/policies/jev) | Jev çağrıları kullanıcının sorduğu şeye karşı değerlendirir |
| [Yapılandırma](https://docs.befailproof.ai/policies/local-configuration) | Config kapsamları, birleştirme kuralları ve politika parametreleri |

| Kendi ajanınızı enstrüman edin | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | Koruma olmayan bir ajandan çalıştırmaları raporlayın |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | Aynı olaylar Node ajanından |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct` referansı |

---

## Lisans

MIT ve [Commons Clause](https://commonsclause.com/) ile — iç ve kişisel kullanım için ücretsiz; failproofai'nın ticari yeniden satışı ayrı bir anlaşma gerektirir. Tam metin için [LICENSE](../../LICENSE) bölümüne bakın.

---

## Katkı

[CONTRIBUTING.md](../../CONTRIBUTING.md) adresine bakın. Yeni politikalar, uç durumlar ve çeviriler hoş geldiniz.

---

❤️ ile [befailproof.ai](https://befailproof.ai) tarafından SF ve Bengaluru'da oluşturulmuştur.
