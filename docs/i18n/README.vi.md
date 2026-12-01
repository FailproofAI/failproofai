> **⚠️** This is an auto-generated translation. For the latest version, see the [English README](../../README.md). Community corrections welcome!

[🇺🇸 English](../../README.md) | [🇨🇳 简体中文](README.zh.md) | [🇯🇵 日本語](README.ja.md) | [🇰🇷 한국어](README.ko.md) | [🇪🇸 Español](README.es.md) | [🇧🇷 Português](README.pt-br.md) | [🇩🇪 Deutsch](README.de.md) | [🇫🇷 Français](README.fr.md) | [🇷🇺 Русский](README.ru.md) | [🇮🇳 हिन्दी](README.hi.md) | [🇹🇷 Türkçe](README.tr.md) | **🇻🇳 Tiếng Việt** | [🇮🇹 Italiano](README.it.md) | [🇸🇦 العربية](README.ar.md) | [🇮🇱 עברית](README.he.md)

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

**Bản dịch:** [简体中文](../../docs/i18n/README.zh.md) · [日本語](../../docs/i18n/README.ja.md) · [한국어](../../docs/i18n/README.ko.md) · [Español](../../docs/i18n/README.es.md) · [Português](../../docs/i18n/README.pt-br.md) · [Deutsch](../../docs/i18n/README.de.md) · [Français](../../docs/i18n/README.fr.md) · [Русский](../../docs/i18n/README.ru.md) · [हिन्दी](../../docs/i18n/README.hi.md) · [Türkçe](../../docs/i18n/README.tr.md) · [Tiếng Việt](../../docs/i18n/README.vi.md) · [Italiano](../../docs/i18n/README.it.md) · [العربية](../../docs/i18n/README.ar.md) · [עברית](../../docs/i18n/README.he.md)

## Triển khai các agent không bao giờ thất bại.

Agent của bạn đã chạy `rm -rf` vào thư mục sai. Nó đã đọc `.env` vào ngữ cảnh của nó. Nó đã dành bốn mươi phút để thử lại cùng một cuộc gọi bị hỏng, rồi nói với bạn rằng tác vụ đã xong.
**Failproof nằm trong thời gian chạy của agent của bạn và nghe mọi sự kiện hook nó kích hoạt**: phiên bắt đầu, mọi prompt, mọi lệnh gọi công cụ và kết quả của nó, các sub-agent khởi động, ngữ cảnh sắp được nén, thời điểm nó cố gắng dừng lại. **Nó có thể hoạt động trên bất kỳ chúng nào**: chặn hành động xấu trước khi nó thực hiện, điều hướng agent trong quá trình chạy, hoặc gửi nó trở lại làm việc khi nó dừng sớm. Sau đó nó học từ mọi lỗi, vì vậy hệ thống bảo vệ của agent của bạn trở nên tốt hơn với mỗi lần chạy.

**37% → 69%** tỷ lệ thành công tác vụ trên các lỗi mà một chính sách nhận ra. Mô hình tương tự, không có tinh chỉnh
([FIRE study](https://befailproof.ai/research/runtime-policies/))<br />
**~0.7 ms** p50 cho mỗi kiểm tra chính sách, từ một daemon Rust trong đường dẫn nóng<br />
**12 hệ thống bảo vệ agent**, một API chính sách: Claude Code, Codex, Cursor, Hermes, OpenClaw và hơn thế nữa

Mã nguồn mở và miễn phí để bắt đầu. Cài đặt CLI, kết nối Failproof Cloud, và lần chạy kiểm toán đầu tiên của bạn được thực hiện trên lịch sử thực của các agent.

</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/FailproofAI/failproofai/main/readme-arch-hq.gif" alt="Failproof AI in action" width="800" />
</p>

---

## Các hệ thống bảo vệ được hỗ trợ

Mười hai hệ thống bảo vệ trong hai loại: mười CLI mã hóa, và hai cổng chat và trợ lý
(Hermes, OpenClaw).

Xây dựng agent của riêng bạn, trên bất kỳ framework nào hoặc không có? Báo cáo các lần chạy của nó qua
[Python SDK](https://docs.befailproof.ai/reference/custom-agents) hoặc
[TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript),
chúng cung cấp cho bạn tracing, sessions, evaluations và audits. Thực hiện ở đó cần một hook trong
thời gian chạy của riêng bạn. [Liên hệ với chúng tôi](mailto:support@befailproof.ai) và chúng tôi sẽ ánh xạ nó.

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

## Bắt đầu: tìm nơi agent của bạn thất bại, sau đó dừng nó

```sh
npm install -g failproofai
failproofai config                # hook your agents, connect to Failproof Cloud (free)
failproofai backfill --since 7d   # bring in the last week of runs already on disk
```

1. **Kết nối.** `failproofai config` tìm mọi agent trên máy này, hook vào từng agent,
   bắt đầu daemon nền và đăng nhập vào Failproof Cloud trong trình duyệt của bạn. Chưa có tài khoản? Tạo một cái ngay tại đó, trên gói miễn phí.
2. **Backfill.** Agent của bạn đã chạy trong vài tuần và lịch sử đó đã có trên
   máy này. `failproofai backfill --since 7d` gửi bảy ngày cuối cùng
   ([cho các hệ thống bảo vệ được hỗ trợ](https://docs.befailproof.ai/reference/failproof-cli#backfill-per-harness)),
   vì vậy bạn bắt đầu với bằng chứng thực tế thay vì một bảng điều khiển trống.
3. **Kiểm toán.** Vào lúc các lần chạy được tiếp nhận, Cloud bắt đầu kiểm toán đầu tiên của bạn một cách độc lập. Nó đọc các phiên của bạn, phân cụm những gì đã sai thành các chế độ lỗi được đặt tên và biến mỗi chế độ thành một **insight**, với các phiên chứng minh điều đó. Gói miễn phí bao gồm các kiểm toán mỗi tháng.
4. **Kết nối các chính sách được xây dựng cho agent của bạn.** Mở một insight và nhấn **prevent this →**.
   Failproof soạn thảo một chính sách cho chính xác cái lỗi đó và kiểm tra nó với các lệnh gọi công cụ trong quá khứ của agent. Sau đó bạn triển khai nó trên mọi máy, quan sát trước hoặc thực hiện ngay lập tức.

Thiết lập CI, container, hoặc để một agent chạy cài đặt? `failproofai config`
nhận thấy rằng không có ai để hỏi và áp dụng các mặc định mà không được nhắc.

---

## Một chính sách, mọi hệ thống bảo vệ

Mỗi hệ thống bảo vệ nói theo phương ngữ của chính nó:
- Claude Code đọc một bản phán quyết JSON, trong khi Factory's droid chỉ dừng lại khi mã thoát là 2.
- Cursor buộc một lượt khác với `followup_message`.
- OpenCode và OpenClaw không có shell hooks chút nào, chỉ có các plugin trong quá trình xử lý, và Hermes
  tải một plugin Python gốc.
- Thậm chí công cụ shell còn có sáu cái tên: `Bash`, `terminal`, `Execute`, `shell`,
  `run_command`, `exec`.

Failproof dịch tất cả chúng:
- Mọi sự kiện ánh xạ tới một tập hợp chính tắc 29 (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `SubagentStop`, `PreCompact`, `Stop`, …).
- Mọi tên công cụ và tham số ánh xạ tới một dạng chính tắc.
- Mọi bản phán quyết được dịch lại thành hình dạng chính xác mà hệ thống bảo vệ tuân theo.

Vì vậy, một chính sách được viết một lần chống lại `Bash` sẽ chặn cùng một lệnh trong Claude Code, Codex,
Hermes và Goose. Một cổng kiểm tra chạy trước khi dừng lại sẽ gửi agent trở lại làm việc trên
mọi hệ thống bảo vệ có hook kết thúc lượt.

Mỗi hợp đồng được xác minh chống lại CLI đó và được ghim, với những gì nó được xác minh, trong
một ma trận khả năng mà bộ kiểm tra xác minh mọi yêu cầu. Chặn trước khi một công cụ chạy được xác minh trên tất cả mười hai hệ thống bảo vệ; các cổng cuối lượt
trên tám. [Ma trận theo hệ thống bảo vệ](https://docs.befailproof.ai/reference/harnesses#enforcement-capability)
cho thấy chính xác những sự kiện nào mà mỗi cái tuân theo.

---

## Các chính sách, được viết cho agent của bạn

Một chính sách có thể lắng nghe bất kỳ sự kiện nào trong số đó. Trước khi gọi công cụ, nó có thể chặn lệnh hoàn toàn. Khi một prompt đến, nó có thể thêm ngữ cảnh. Khi agent cố gắng dừng lại, nó có thể gửi nó trở lại hoàn thành công việc. Dù nó quyết định gì, agent sẽ được thông báo tại sao. Có hai loại chính sách, và bạn có thể trộn chúng:

- **Mã.** JavaScript thường, cho bất cứ điều gì bạn có thể kiểm tra chính xác: đường dẫn, lệnh,
  tham số, giới hạn. Đó chỉ là mã, vì vậy nó cũng có thể gọi mô hình của riêng bạn.
- **Mô hình quyết định.** Các câu hỏi có/không bằng tiếng Anh thường được Jev, bộ phân loại nhanh của chúng tôi, trả lời
  về mỗi cuộc gọi chống lại những gì người dùng thực sự yêu cầu. `rm -rf build/`
  mà bạn yêu cầu được thực hiện; `rm -rf ~` đã trượt vào kế hoạch không. Sử dụng nó
  cho những cuộc gọi phán xét mà không có regex nào có thể thực hiện.

**Bạn không phải viết bất kỳ cái nào.** Failproof viết chúng cho bạn. Mở một insight trong
Cloud và nhấn **prevent this →**, hoặc mô tả quy tắc trong một câu. Failproof soạn thảo
chính sách, kiểm tra nó chống lại các cuộc gọi công cụ trong quá khứ của agent và triển khai nó trên mọi
máy, quan sát trước hoặc thực hiện ngay lập tức.

Một vài ví dụ về những gì một chính sách có thể bắt được, và những gì nó làm về nó:

| Ví dụ | Những gì nó bắt được | Làm |
|---|---|---|
| `block-env-files` | Đọc `.env` và các tệp bí mật khác | **Chặn** |
| `block-kubectl` | Thay đổi không được xem xét đối với cơ sở hạ tầng trực tiếp | **Chặn** |
| `warn-destructive-sql` | `DROP`, `TRUNCATE`, một `DELETE` không ràng buộc | **Cảnh báo** agent và để nó quyết định |
| `warn-repeated-tool-calls` | Agent lặp trên cùng một cuộc gọi thất bại | **Cảnh báo** agent để thay đổi phương pháp |
| `no-refunds-over-limit` *(của bạn)* | Một agent hỗ trợ phê duyệt hoàn tiền mà nó không được phép | Dù bạn quyết định gì |
| `no-production-writes` *(của bạn)* | Ghi tệp và chỉnh sửa đường dẫn sản xuất (mã bên dưới; các lệnh shell không được kiểm tra) | **Chặn** |

Thích viết một cái cho riêng mình? Lưu nó trong `.failproofai/policies/` như,
`no-production-writes-policies.mjs` và nó tải tự động
([quy tắc đặt tên](https://docs.befailproof.ai/reference/policy-sdk#convention-files)). Commit
nó, và mọi đồng đội có agent chạy Failproof nhận được nó trên pull tiếp theo.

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

Mỗi chính sách trả về một trong ba quyết định: `allow()`, `deny(message)`, hoặc
`instruct(message)`. Cái sau là siêu lực lặng lẽ. Thay vì đâm agent vào tường,
nó điều hướng nó (chạy kiểm tra trước khi bạn dừng lại, sử dụng cơ sở dữ liệu dàn dựng)
và agent tự sửa chính nó.

→ [Viết một chính sách](https://docs.befailproof.ai/policies/editor) ·
[Chính sách mô hình quyết định](https://docs.befailproof.ai/policies/jev) ·
[Thêm ví dụ](https://docs.befailproof.ai/policies/packs)

---

## Được xây dựng cho agent chạy độc lập

Một kiểm tra không tốn gì có thể chạy trên mọi sự kiện, mọi lúc. Đó là những gì cho phép bạn
trao cho agent nhiều tự chủ hơn, không phải ít hơn:

- **Sub-millisecond, trên mọi sự kiện.** `failproofaid` là một daemon Rust với một công nhân chính sách được sưởi ấm trước
  phía sau một ổ cắm Unix chỉ dành cho chủ sở hữu. Một kiểm tra mà trước đây tốn ~700 ms giờ
  mất ~0.7 ms ở p50, vì vậy các chính sách có thể xem mọi sự kiện của mọi phiên và agent
  không bao giờ cảm thấy nó. [Làm thế nào chúng tôi đến đó →](https://befailproof.ai/blog/sub-millisecond-agent-enforcement/)
- **Luôn bật, ngay cả khi bạn không.** Nó chạy như một dịch vụ hệ thống từ khởi động, mà không
  cần đăng nhập. Các công việc qua đêm, chạy cron và các phiên tách rời nhận được sự bảo vệ giống như
  cái trong terminal của bạn.
- **Một daemon, luôn đồng bộ.** Cùng một quá trình vận chuyển mọi chạy tới Cloud và giữ
  các chính sách của bạn hiện tại, vì vậy một chính sách bạn phê duyệt đến mọi máy mà không
  redeploy.
- **Agent nói khi họ bị mắc kẹt.** [Self Reports](https://docs.befailproof.ai/self-reports)
  cung cấp cho mỗi agent một công cụ `report` cho lặp, một thông tin xác thực bị hỏng, ngữ cảnh bị thiếu hoặc một
  yêu cầu mà nó không thể làm. Không có chính sách nào có thể chặn cuộc gọi, và mỗi báo cáo
  đến phiên của nó, vì vậy bạn thấy nơi agent bị mắc kẹt mà không đọc mọi bản ghi. Nó được bật
  theo mặc định; `failproofai self-report disable` (hoặc công tắc Cloud) tắt nó.

---

## Failproof Cloud: một hệ thống bảo vệ tự cải thiện

Các tường lửa chung được viết cho agent của mọi người. Failproof Cloud được xây dựng cho
**của bạn**, từ **các dấu vết của agent của riêng bạn**, cho dù bạn chạy một agent hay một trăm.

Mỗi lần chạy nuôi dưỡng một vòng lặp giúp hệ thống bảo vệ xung quanh agent của bạn tốt hơn:

1. **Dấu vết.** Mỗi prompt, cuộc gọi mô hình, cuộc gọi công cụ và kết quả, trực tiếp và có thể phát lại, với
   sub-agent song song trên các làn đường của chính họ, độ trễ, chi phí và cửa sổ ngữ cảnh, và SQL
   trên tất cả những điều đó.
2. **Kiểm toán.** Các kiểm toán đọc các phiên của bạn theo lịch trình và phân cụm những gì đã sai thành
   các chế độ lỗi được đặt tên: các vòng lặp, công cụ sai và từ bỏ yên tĩnh cụ thể cho agent của bạn. Mỗi cái trở thành một **insight**, được hỗ trợ bởi các phiên chứng minh điều đó.
3. **Kiểm tra.** Biến một insight thành một eval và mỗi phiên mới được chấm điểm, bằng
   mã, mô hình quyết định, một thẩm phán LLM hoặc một agent. Khi lỗi trở lại,
   cảnh báo đến bạn trên Slack, email hoặc một webhook ký.
4. **Sửa chữa.** Nhấn **prevent this →** và Failproof viết chính sách cho cái lỗi chính xác đó. Nó kiểm tra chính sách chống lại các cuộc gọi công cụ trong quá khứ của agent, sau đó triển khai nó,
   quan sát trước hoặc thực hiện ngay lập tức.
5. **Lặp lại.** Kiểm toán tiếp theo chạy trên các dấu vết nơi lỗi đó không thể xảy ra nữa,
   và tìm cái tiếp theo.

Mô hình không bao giờ thay đổi. Hệ thống bảo vệ xung quanh nó học từ mọi lỗi. Đó là ý tưởng
đằng sau [FIRE study](https://befailproof.ai/research/runtime-policies/) của chúng tôi, nơi
các chính sách bắt nguồn từ những thất bại của agent đã lấy thành công tác vụ từ **37% đến 69%** trên
những thất bại họ công nhận. Mô hình tương tự, không có tinh chỉnh.

> Các kiểm toán là phần đã thay đổi cách chúng tôi hoạt động. Chúng tôi hiện có ít sự cố hơn,
> lãng phí tính toán ít hơn và vận chuyển nhanh hơn.
> — Pratheep Velicherla, CTO, Testsigma

Hỏi **failproof agent** bất cứ điều gì về agent của bạn bằng tiếng Anh thường, hoặc kéo cùng
dữ liệu vào các công cụ của riêng bạn thông qua [MCP server](https://docs.befailproof.ai/reference/mcp),
[Slack](https://docs.befailproof.ai/reference/slack) và CLI `fp`.

Bắt đầu với một agent trên gói miễn phí: 5.000 lần chạy một tháng, không có thẻ. Tự lưu trữ trong cụm của riêng bạn
có sẵn trên gói Enterprise.

→ [Bắt đầu miễn phí](https://app.befailproof.ai) ·
[Giá cả](https://befailproof.ai/pricing) ·
[Hướng dẫn nhanh](https://docs.befailproof.ai/start/quickstart) ·
[Đặt lịch demo](https://befailproof.ai/get-a-demo)

---

## Tài liệu

| Bắt đầu | |
|---|---|
| [Hướng dẫn nhanh](https://docs.befailproof.ai/start/quickstart) | Cài đặt, kết nối một hệ thống bảo vệ, xem lần chạy đầu tiên |
| [Các khái niệm](https://docs.befailproof.ai/start/concepts) | Cách hệ thống hook hoạt động |
| [Các hệ thống bảo vệ được hỗ trợ](https://docs.befailproof.ai/reference/harnesses) | Tất cả 12, và mỗi cái có thể thực hiện điều gì |

| Quan sát | |
|---|---|
| [Các phiên](https://docs.befailproof.ai/sessions/overview) | Theo dõi một lần chạy: mô hình, công cụ, lỗi, độ trễ |
| [Đọc một dấu vết](https://docs.befailproof.ai/sessions/read-a-trace) | Những gì biểu đồ thực hiện đang nói với bạn |
| [Kiểm toán](https://docs.befailproof.ai/audits/overview) | Tìm các mẫu lỗi trên nhiều phiên |
| [Đánh giá](https://docs.befailproof.ai/evaluations/overview) | Chấm điểm mỗi phiên bằng mã, mô hình quyết định hoặc một thẩm phán LLM |

| Thực hiện | |
|---|---|
| [Viết một chính sách](https://docs.befailproof.ai/policies/editor) | Từ một insight, từ một câu, hoặc trong mã |
| [Chính sách mô hình quyết định](https://docs.befailproof.ai/policies/jev) | Jev phán xét các cuộc gọi chống lại những gì người dùng yêu cầu |
| [Cấu hình](https://docs.befailproof.ai/policies/local-configuration) | Phạm vi cấu hình, quy tắc hợp nhất và tham số chính sách |

| Sử dụng agent của riêng bạn | |
|---|---|
| [Python SDK](https://docs.befailproof.ai/reference/custom-agents) | Báo cáo các lần chạy từ một agent không có hệ thống bảo vệ |
| [TypeScript SDK](https://docs.befailproof.ai/reference/custom-agents-typescript) | Những sự kiện tương tự từ một agent Node |
| [Policy SDK](https://docs.befailproof.ai/reference/policy-sdk) | `allow` / `deny` / `instruct` reference |

---

## Giấy phép

MIT với [Commons Clause](https://commonsclause.com/) — miễn phí cho sử dụng nội bộ và cá nhân; bán lại thương mại của failproofai yêu cầu một thỏa thuận riêng. Xem [LICENSE](../../LICENSE) để biết toàn bộ văn bản.

---

## Đóng góp

Xem [CONTRIBUTING.md](../../CONTRIBUTING.md). Các chính sách mới, trường hợp cạnh, và bản dịch đều được chào đón.

---

Xây dựng với ❤️ bởi [befailproof.ai](https://befailproof.ai) ở SF và Bengaluru.
