<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/logo-lockup-dark.svg">
  <img alt="Gomfeed" src="apps/web/public/brand/logo-lockup.svg" width="220">
</picture>

**Tìm khách đang hỏi mua thứ bạn bán.**

Gomfeed đọc nhóm Facebook, TikTok, Threads, YouTube, diễn đàn và nhiều nguồn khác, dùng AI chấm
điểm từng bài và viết sẵn câu trả lời cho người đang muốn mua. Bạn duyệt rồi mới đăng. Mã nguồn
mở, chạy trên máy tính hoặc máy chủ của bạn, không có dịch vụ dùng chung.

[![CI](https://github.com/nknguyengl/gomfeed/actions/workflows/ci.yml/badge.svg)](https://github.com/nknguyengl/gomfeed/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nknguyengl/gomfeed?style=flat)](https://github.com/nknguyengl/gomfeed/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat)](LICENSE)

[Trang chủ](https://gomfeed.com/) · [Tải app](https://gomfeed.com/download/) · [Hướng dẫn](https://gomfeed.com/docs) · [Tự chạy máy chủ](https://gomfeed.com/docs/self-host) · [Lập trình viên](https://gomfeed.com/docs/developers) · [Báo lỗi](https://github.com/nknguyengl/gomfeed/issues)

[English](README.md) · **Tiếng Việt**

</div>

<p align="center">
  <img src=".github/readme/overview.vi.webp" alt="Màn Tổng quan của Gomfeed: radar khách tiềm năng trong 24 giờ qua, những khách vừa bắt được kèm câu trả lời nháp, và những gì Gomfeed đang đọc" width="100%">
</p>

---

## Gomfeed là gì?

Mỗi ngày có rất nhiều người hỏi mua ngay trên mạng: "có máy lọc nào ổn tầm 5 triệu?" trong nhóm
cư dân trên Facebook, "ai thay lõi RO trong tuần này được?" dưới một video TikTok. Một cửa hàng
nhỏ phải lướt hàng giờ mới thấy những bài như vậy, và thường thấy khi đã muộn.

Gomfeed lướt thay bạn. Gomfeed đọc theo lịch các nhóm, kênh và từ khóa hợp với ngành của bạn, nhờ
AI lọc ra bài có người muốn mua, chấm điểm kèm một dòng lý do, rồi viết sẵn câu trả lời. Một người
trong nhóm nhận khách, sửa bản nháp và bấm duyệt. Chỉ khi đó câu trả lời mới được đăng, bằng tài
khoản của chính họ, trong giới hạn bạn đặt.

### Khi nào nên dùng Gomfeed

Gomfeed hợp khi:

- **Khách của bạn hỏi công khai**: trong nhóm Facebook, trên TikTok, Threads, YouTube, Reddit hay
  diễn đàn, không chỉ qua quảng cáo tìm kiếm.
- **Một nhóm nhỏ cùng làm**: nhiều người cần chung một danh sách khách tiềm năng, biết ai đã nhận
  khách nào và câu trả lời nào còn chờ.
- **Bạn muốn tự quyết**: không gì được đăng khi chưa có người duyệt, và việc đăng giữ đúng khung giờ
  và giới hạn mỗi ngày bạn đặt cho từng tài khoản.
- **Dữ liệu phải ở lại với bạn**: bài đăng, khách tiềm năng và cài đặt nằm trong cơ sở dữ liệu
  trên máy tính hoặc máy chủ của bạn. Dự án Gomfeed không nhận gì cả.

Có lẽ chưa hợp khi:

- Bạn muốn một dịch vụ đăng ký là dùng. Gomfeed không có: bạn tự chạy.
- Bạn muốn đăng hàng loạt mà không đọc những gì được đăng. Gomfeed được làm để tránh điều đó.
- Khách của bạn không bao giờ hỏi công khai trên mạng.

---

## Đọc nhiều mạng xã hội một lúc.

- **[Nguồn](https://gomfeed.com/docs/sources) →** Facebook, Threads, Reddit, Bluesky, X,
  Instagram, TikTok, YouTube và diễn đàn, về chung một danh sách.
- **Gợi ý theo ngành →** Dán link website hoặc fanpage; Gomfeed gợi ý ngành, các từ khóa khách hay
  viết, cùng các nhóm và kênh đáng đọc.
- **Tài khoản ở lại trên máy bạn →** Nguồn cần đăng nhập được đọc trong cửa sổ Chrome riêng của
  app, do bạn đăng nhập một lần. Máy chủ không bao giờ giữ mật khẩu hay cookie.

## Lọc ra bài đáng trả lời.

- **[Khách tiềm năng](https://gomfeed.com/docs/leads) →** Mỗi bài có điểm khớp theo phần trăm và
  một dòng lý do, để bài đáng đọc nằm trên cùng.
- **Câu trả lời nháp →** Mỗi khách tiềm năng có sẵn câu trả lời do AI viết, sửa được ngay.
- **AI của bạn →** Ollama chạy ngay trên máy, Anthropic, hoặc dịch vụ tương thích OpenAI. Chi phí
  AI do bạn trả cho nhà cung cấp đó.

## Duyệt rồi mới đăng.

- **[Duyệt bài](https://gomfeed.com/docs/approvals) →** Nhận khách, sửa và duyệt trên web, hoặc
  trên điện thoại qua Telegram, Discord. Zalo báo khi có khách mới.
- **Nhịp đăng an toàn →** Giới hạn bình luận mỗi ngày cho từng tài khoản, khung giờ đăng, và tăng
  dần cho tài khoản mới. Bạn tự đăng bằng tay, hoặc để app đăng sau khi duyệt.
- **Chỉ đăng một lần →** Bình luận có thể đã lên thì không bao giờ đăng lại; Gomfeed kiểm tra,
  hoặc để người quyết định.
- **Theo dõi phản hồi →** Gomfeed xem bình luận của bạn có ai trả lời không và báo cho bạn.

## Chạy theo cách của bạn.

- **[Trên máy tính của bạn](https://gomfeed.com/docs/desktop) →** App chạy toàn bộ Gomfeed trên
  máy Mac hoặc Windows; cả nhóm mở bằng trình duyệt.
- **[Từ máy khác](https://gomfeed.com/docs/desktop/other-devices) →** Mở trong mạng nội bộ, hoặc
  từ bất cứ đâu qua Tailscale.
- **[Trên máy chủ của bạn](https://gomfeed.com/docs/self-host) →** Docker Compose kèm HTTPS, gửi
  mail, đăng nhập bằng Google hoặc Facebook, sao lưu và nâng cấp.
- **Không gian làm việc và vai trò →** Nhiều doanh nghiệp trên một máy chủ, mỗi nơi có thành viên,
  nguồn và khách tiềm năng riêng, tách hẳn trong cơ sở dữ liệu.

---

## Bắt đầu

| | App trên máy tính | Tự chạy máy chủ |
| --- | --- | --- |
| Là gì | Gomfeed cho macOS 13+ hoặc Windows 10, 11, chạy toàn bộ máy chủ ngay trên máy đó | Máy chủ, web và cơ sở dữ liệu trên máy của bạn, chạy bằng Docker |
| Dữ liệu nằm ở đâu | Cơ sở dữ liệu trên máy đó | Máy chủ của bạn |
| Ai mở được | Cả nhóm, bằng trình duyệt, khi máy đó đang bật | Cả nhóm, ở tên miền của bạn |
| Chọn khi | Bạn muốn bắt đầu mà không thuê máy chủ, không gõ lệnh | Bạn có máy chủ và quen dòng lệnh |
| Bắt đầu ở | [Tải app](https://gomfeed.com/download/) · [Hướng dẫn](https://gomfeed.com/docs/desktop) | [Cài nhanh](https://gomfeed.com/docs/self-host/quick-start) |

Người trong nhóm đọc nguồn bằng tài khoản của mình thì cài cùng app và chọn **Kết nối với Gomfeed
đã có**: [Cài ứng dụng Gomfeed trên máy tính](https://gomfeed.com/docs/computer-agent).

Cách nào cũng cần AI: Ollama chạy ngay trên máy, khóa Anthropic, hoặc dịch vụ tương thích OpenAI
([AI](https://gomfeed.com/docs/self-host/ai)).

App và lệnh cài tải từ gomfeed.com gửi một lượt đếm ẩn danh lúc cài và lúc gỡ, ngoài ra không gửi gì;
có công tắc để tắt, còn bản build từ mã nguồn và bản tự chạy không gửi gì
([Thống kê cài đặt](https://gomfeed.com/docs/desktop#install-statistics)).

<details>
<summary><b>Tự chạy máy chủ bằng Docker Compose</b></summary>

<br/>

```sh
cp .env.example .env    # rồi điền mọi giá trị file yêu cầu, kể cả HUB_DOMAIN
docker compose -f compose.yaml -f compose.proxy.yaml up --detach --wait
```

Sau đó mở `https://<HUB_DOMAIN của bạn>/sign-up` trong trình duyệt và tạo tài khoản đầu tiên.

Mọi giá trị, thứ tự khởi động, các cách bật HTTPS và nâng cấp:
[Cài nhanh](https://gomfeed.com/docs/self-host/quick-start).

</details>

### Có khách tiềm năng đầu tiên sau vài phút

1. **Tạo tài khoản và không gian làm việc.** Mở địa chỉ Gomfeed của bạn và đăng ký; không cần mã
   mời.
2. **Cho biết bạn bán gì.** Dán link website hoặc fanpage. Gomfeed gợi ý ngành và các từ khóa khách
   hay viết, và không gian làm việc có ngay một số bài gần đây của ngành đó.
3. **Duyệt một câu trả lời.** Mở một khách tiềm năng, sửa bản nháp, duyệt rồi đăng.

Hướng dẫn đầy đủ: [Đăng ký và thiết lập](https://gomfeed.com/docs/getting-started).

---

## Trách nhiệm tuân thủ

Gomfeed thu thập bài viết, tên và bình luận của người thật. **Người chạy Gomfeed chịu toàn bộ
trách nhiệm về cách dùng**: luật bảo vệ dữ liệu cá nhân (ví dụ Luật Bảo vệ dữ liệu cá nhân của
Việt Nam và GDPR của EU), điều khoản của từng nền tảng và nội quy của từng nhóm được đọc, và tự công
bố chính sách quyền riêng tư cùng điều khoản sử dụng của mình. Phần mềm không kèm những văn bản đó,
không gì ở đây là tư vấn pháp lý, và tác giả không chịu trách nhiệm pháp lý nào (mục 7 và 8 của
[giấy phép](LICENSE)). Chi tiết: [Tự chạy máy chủ](https://gomfeed.com/docs/self-host#compliance).

---

## Hướng dẫn

| Tôi muốn… | Bắt đầu ở |
| --- | --- |
| Có khách tiềm năng đầu tiên | [Đăng ký và thiết lập](https://gomfeed.com/docs/getting-started) · [Nguồn](https://gomfeed.com/docs/sources) · [Khách tiềm năng và trả lời](https://gomfeed.com/docs/leads) |
| Duyệt trên điện thoại | [Duyệt qua Telegram và Discord](https://gomfeed.com/docs/approvals) |
| Đọc nguồn bằng tài khoản của mình | [Cài ứng dụng Gomfeed trên máy tính](https://gomfeed.com/docs/computer-agent) · [Dòng lệnh](https://gomfeed.com/docs/command-line) |
| Chạy Gomfeed trên máy tính | [Gomfeed trên máy tính của bạn](https://gomfeed.com/docs/desktop) · [Mở từ máy khác](https://gomfeed.com/docs/desktop/other-devices) · [Sao lưu](https://gomfeed.com/docs/desktop/backups) |
| Chạy Gomfeed trên máy chủ | [Cài nhanh](https://gomfeed.com/docs/self-host/quick-start) · [Cài đặt chung](https://gomfeed.com/docs/self-host/settings) · [Sao lưu](https://gomfeed.com/docs/self-host/backups) · [Nâng cấp](https://gomfeed.com/docs/self-host/upgrades) |
| Hiểu về dữ liệu và tài khoản | [Tài khoản, thành viên và quyền riêng tư](https://gomfeed.com/docs/account-and-privacy) · [Câu hỏi thường gặp](https://gomfeed.com/docs/faq) |
| Sửa mã nguồn | [Dành cho lập trình viên](https://gomfeed.com/docs/developers) · [Kiến trúc](https://gomfeed.com/docs/developers/architecture) |

Mọi hướng dẫn đều có bản tiếng Việt và [English](https://gomfeed.com/en/docs), và có sẵn ở `/docs`
trên mọi máy chủ Gomfeed.

---

## Kiến trúc

```
   Trình duyệt (cả nhóm)    Telegram · Discord · Zalo
           │                         │
           ▼                         │
   ┌───────────────┐                 │
   │    Web app    │  /api           │
   │  Next.js 16   │──────┐          │
   └───────────────┘      ▼          ▼
                  ┌──────────────────────────┐     ┌───────────────┐
                  │           Hub            │────>│ PostgreSQL 18 │
                  │  NestJS: lên lịch, chấm  │     └───────────────┘
                  │  điểm, viết nháp, đăng   │────>┌───────────────┐
                  └────────────┬─────────────┘     │ Nhà cung cấp  │
                               │                   │      AI       │
                               │                   └───────────────┘
                               │  việc: đọc nguồn, đăng bình luận, đọc phản hồi
                       ┌───────┴────────┐
                       │     Agent      │  trên máy của thành viên
                       └───────┬────────┘
                               │  điều khiển
                ┌──────────────┴───────────────┐
                │  Hồ sơ Chrome đã đăng nhập   │  phiên mạng xã hội không rời máy này
                └──────────────────────────────┘
```

Hub tự đọc các nguồn công khai; agent đọc những nguồn cần đăng nhập và đăng các bình luận đã
duyệt. App trên máy tính (Tauri) mang theo hub, web và Postgres để chạy toàn bộ máy chủ trên một
máy, hoặc chỉ chạy agent để kết nối với máy chủ ở nơi khác.

| Phần | Công nghệ |
| --- | --- |
| Hub (`apps/hub`) | NestJS trên PostgreSQL, row-level security theo từng không gian làm việc |
| Web app (`apps/web`) | Next.js 16 (App Router), kèm hướng dẫn ở `/docs` |
| Agent (`apps/agent`, `apps/agent-launcher`) | Node.js với Playwright trong hồ sơ Chrome do agent quản lý; launcher viết bằng Rust kiểm tra bản cập nhật đã ký |
| App trên máy tính (`apps/desktop`) | Tauri 2 với React |
| Chia sẻ (`apps/tunnel`) | Go, Tailscale Funnel qua `tsnet` |
| Trang giới thiệu (`apps/site`) | Next.js xuất tĩnh trên Cloudflare, ở gomfeed.com |

Các phần ghép với nhau ra sao và vì sao: [Kiến trúc](https://gomfeed.com/docs/developers/architecture).

---

## Phát triển

**Cần có:** Node.js 26 (`.nvmrc`) và pnpm qua Corepack. Docker cho các bài test cơ sở dữ liệu và
hub chạy thử trên máy, Rust cho launcher và app trên máy tính, Go cho tunnel.

```sh
corepack enable && pnpm i
pnpm test && pnpm typecheck && pnpm build
```

Mọi lệnh, cơ sở dữ liệu chạy thử và cách chạy từng app:
[Dành cho lập trình viên](https://gomfeed.com/docs/developers).

**Mức hỗ trợ.** Máy chủ chạy trong Docker; CI chạy test của cả workspace trên macOS, Windows và
Linux. Agent và app trên máy tính chạy trên macOS và Windows, được kiểm tra bằng tay và trong CI.
Trên Linux, agent chạy từ mã nguồn, không có dịch vụ chạy nền.

---

## Giấy phép

Gomfeed phát hành theo [Apache License, Version 2.0](LICENSE). Xem [NOTICE](NOTICE) để biết thông
báo ghi công phải đi kèm khi phân phối lại.
