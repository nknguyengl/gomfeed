---
version: 1
slug: "src-app-app-w-ws-app-screens-page-tsx"
primary_target: "src/app/(app)/w/[ws]/(app)/(screens)/page.tsx"
related_targets: ["src/features/dashboard/dashboard-screen.tsx", "src/features/dashboard/radar/"]
---

# Radar khách tiềm năng (member)

Scope: phần đầu của màn Tổng quan của workspace (`/w/[ws]`), cho thành viên (người bán); không có route `/radar` riêng. Mode: Operate. Đã dựng trong app (`features/dashboard/radar/`); prototype tham chiếu tại `plans/261205-1251-member-lead-radar/prototype/index.html`.

Audience và việc: người bán để màn mở trên laptop trong giờ bán hàng, liếc qua để thấy khách mới vừa hỏi mua, và nhận khách nóng trước đối thủ. Hành động chính: Trả lời ngay hoặc Nhận khách từ khay; phụ: mở khách trong ngăn bên phải, nhắn Zalo khi khách để lại số, lọc theo kênh hoặc chỉ khách nóng. Không có nút Tạm dừng.

Ràng buộc: control dùng kích thước chung của app (36px, 14px), thẻ phẳng viền mảnh, cam chỉ cho khách nóng (điểm ≥ 0,75, `HOT_SCORE`, dùng cho cả app), mọi trạng thái có chữ. Trục thời gian là `detectedAt`. Chip liên hệ chỉ có số điện thoại, tìm bằng regex ở web. Không dựng sự kiện giả trên màn thật: blip chỉ đến từ lead thật qua luồng SSE của workspace.

## Direction contract

THESIS: Khách mới là một tín hiệu bắt được, không phải một dòng trong bảng. Radar giữ sân khấu, khay thẻ bên dưới là nơi hành động; từ chối bố cục danh sách + bộ lọc mặc định của màn leads.

OWN-WORLD: giấy trắng ấm #fdfcfa, mực đen ấm #1c1a17 cho tia quét và chấm, cam #b93c0a chỉ cho khách nóng, thẻ trắng viền hairline bo 12px, Geist cho chữ, JetBrains Mono cho điểm số.

STORY: người bán thấy khách hỏi lúc nào, từ kênh nào, đúng ý tới đâu; tin rằng hệ thống đang nghe; bấm Nhận trên thẻ hoặc mở bản nháp.

FIRST VIEWPORT: sidebar app; đầu trang Tổng quan với chip Đang nghe cạnh tiêu đề, ngày giờ, Thêm nguồn và Mở hàng đợi (primary). Dải số 24 giờ, hàng pill lọc kênh. Radar bên trái (góc = kênh, bán kính = độ mới: tâm vừa xong, rìa 24 giờ; cỡ chấm = điểm), luồng "Đang diễn ra" và chú giải bên phải. Khay "Khách vừa bắt được" bên dưới: 4 thẻ mới nhất với Trả lời ngay, Zalo và Nhận. Dưới nữa là Cần chú ý, Lần đọc gần đây và Kênh.

FORM: radar + khay khách, vị trí 6 trong danh sách bảy bố cục; seed:ff936455610f982c. Signature move: khách mới bắt lửa trên radar rồi một hạt bay từ chấm xuống khay, thẻ chen vào đầu khay (FLIP); tia quét để lại ánh dư trên các chấm nó đi qua.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
