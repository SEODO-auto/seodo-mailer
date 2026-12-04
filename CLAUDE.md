# SEODO Mailer: bàn giao cho Claude Code

Phần mềm gửi email chào hàng (cold email) của SEODO, chạy thật trên **https://mailer.seodo.vn**. Người duyệt duy nhất: CEO SEODO. Trả lời bằng tiếng Việt, ngắn, kết luận trước, cuối mỗi câu trả lời có mục `## Đúc kết` (icon ✅ ⏳ ❌ ⚠️ 👉 📄).

Bàn giao ngày 01/12/2026, từ phiên Claude Code trên máy của CEO. Đọc hết file này trước khi đụng vào bất cứ thứ gì.

## 1. Quy tắc CEO đã chốt (bắt buộc)

1. **Deploy lên máy chủ chỉ khi CEO cho phép rõ ràng** trong lượt đó ("Cho phép deploy").
2. **Không tự tạm dừng, tự bật hay tự xoá chiến dịch.** Chỉ làm khi CEO bảo. Chiến dịch mới tạo ở dạng nháp, hỏi trước khi bật.
3. **Không gửi email thật tới khách** khi CEO chưa yêu cầu. Gửi thử thì gửi về hộp thư nội bộ.
4. **Không chạy app trên máy local song song với máy chủ**: hai bản dùng chung hộp thư sẽ gửi trùng và đọc trùng thư trả lời.
5. **Không in, không ghi mật khẩu, khóa API, token** vào chat, file hay git. Script trên máy chủ tự đọc `.env`.
6. **Chiến dịch cũ giữ tên người gửi "Phương Anh - SEODO"** (tên chung của hộp thư). Chiến dịch dùng mẫu mới có tên riêng "Dương Hoà - SEODO" (cột `campaigns.from_name`). Không đổi tên chung để làm việc của một chiến dịch.
7. **Khách đã trả lời (người thật) thì không bao giờ nhận email nữa** ở mọi chiến dịch cũ và mới: hệ thống chuyển danh bạ sang trạng thái `replied` ("Đã phản hồi").
8. **Nhập data mới: chỉ thêm email chưa có**, không ghi đè `brand`/tên đã có (từng ghi đè mất tên AI viết).
9. **Văn phong email không được giống AI viết**: không gạch ngang chèn ý, không ký tự trang trí, không cụm sáo rỗng ("kỷ nguyên số", "chìa khoá"…), không bịa số liệu, không bịa "em đã kiểm tra quán anh/chị" khi chưa kiểm tra, không hứa "miễn phí" hay thời hạn khi CEO chưa chốt. Đoạn đầu nêu nỗi đau của khách.
10. **Đưa CEO duyệt phải gọn**: tối đa khoảng 30 quyết định, không đưa danh sách hàng trăm dòng.

## 2. Hạ tầng

| Thứ | Chi tiết |
|---|---|
| Máy chủ | AZDIGI cPanel, Node 22 (Passenger, sau LiteSpeed). SSH `seodovn@103.221.221.33`, cổng `2210` |
| Thư mục app | `~/seodo-mailer` (có `.env`, `data/mailer.db` SQLite, `seeds.json`; không có trong git) |
| Node trên máy chủ | `$HOME/nodevenv/seodo-mailer/22/bin/node` |
| Deploy | `sh deploy.sh`: rsync code (bỏ qua `.env`, `data`, `seeds.json`, `loc-email`, `node_modules`), `npm install`, khởi động lại, gọi `/healthz` |
| Khóa SSH | `deploy.sh` dòng `KEY=`. **Máy mới tự tạo khóa** (`ssh-keygen -t ed25519`), CEO dán file `.pub` vào cPanel › SSH Access › Manage SSH Keys › Authorize, rồi sửa `KEY=` |
| Hộp thư gửi | 1 hộp `support@seodo.vn` (Google Workspace), tên chung "Phương Anh - SEODO". Đọc thư trả lời qua IMAP cùng tài khoản |
| Đăng nhập trang quản trị | Basic auth, tài khoản trong `.env` máy chủ (`ADMIN_USER`, `ADMIN_PASS`). CEO tự đưa cho người cần |

Cách chạy script trên máy chủ (mẫu dùng xuyên suốt): viết file `.cjs` ở thư mục tạm, `scp` lên `~/seodo-mailer`, chạy bằng node ở trên, rồi `rm`. Script đọc `.env` để lấy `ADMIN_USER/ADMIN_PASS/API_KEY`, gọi `https://mailer.seodo.vn/admin/api/...` (Basic auth) hoặc đọc `data/mailer.db` bằng `node:sqlite` (`{readOnly:true}` khi chỉ đọc). Trước khi ghi thẳng vào DB thì sao lưu: `cp data/mailer.db data/mailer.db.bak-<lý-do>`.

LiteSpeed phục vụ thẳng file trong `public/`: trang chính đã gắn `?v=<mtime>` vào `app.js`, `style.css` để trình duyệt luôn tải bản mới.

## 3. Cấu trúc code

| File | Việc |
|---|---|
| `src/server.js` | Express: trang quản trị, API `/admin/api/*`, API nhận data `/api/v1/contacts` (header `x-api-key`), theo dõi mở `/o/`, click `/c/`, bẫy bot `/h/`, huỷ nhận `/u/` |
| `src/worker.js` | Vòng gửi: chọn việc, giới hạn ngày/giờ, gửi email 1, 2, 3; viết tiếp phần AI khi bị ngắt |
| `src/mailer.js` | Dựng email (biến `{{brand|{{company|...}}}}`, khung thiết kế, UTM, link bẫy bot ẩn), gửi SMTP |
| `src/inbox.js` | Đọc IMAP: ghi phản hồi, bounce, trả lời tự động; chuyển khách sang `replied` |
| `src/stats.js` | Số liệu tổng quan, báo cáo ngày, gửi báo cáo 22:05 |
| `src/senders.js` | Giới hạn hộp thư (`kv.limits`, tăng tạm `kv.limits_boost` có hạn), nhiều hộp thư |
| `src/contacts.js` | Nhập danh bạ (kiểm MX, gộp trùng), ghi danh vào chiến dịch, đổi trạng thái |
| `src/db.js` | Bảng SQLite và cột bổ sung (`addColumns`) |
| `public/app.js` | Giao diện: Tổng quan, Báo cáo ngày, Chiến dịch, Đã gửi, Danh bạ, Phản hồi, Kiểm tra rác, Cài đặt |

## 4. Cơ chế đang chạy

- **Hộp thư gửi riêng cho chiến dịch** (cột `campaigns.sender_email`, một hoặc nhiều email cách nhau dấu phẩy, tick ở form chiến dịch; trống = chia đều cho các hộp đang bật). Chọn hộp thì email 1 chia cho hộp còn nhiều chỗ nhất trong số đã chọn, email nhắc đi từ đúng hộp đã gửi email 1; các hộp đã chọn đều hết lượt thì chiến dịch chờ. Bản một hộp đã deploy (V40); bản nhiều hộp mới code, chưa deploy (V43).
- **Preview Text** (trường `preview` trong từng bước của `campaigns.steps`, nhập ở form chiến dịch dưới ô tiêu đề, có dùng được biến): dòng chữ xám cạnh tiêu đề trong hộp thư. Đặt thì thay dòng tự lấy từ đoạn mở đầu AI; để trống thì giữ như cũ. Form xem trước và gửi thử hiện dòng "người gửi, tiêu đề, Preview Text". Mới code xong, chưa deploy (V45).

- **Chuỗi 3 email**: email 1 (có khung thiết kế) → email 2 sau 3 ngày → email 3 sau 3 ngày. Email 2, 3 để trống tiêu đề nên thành "Re: <tiêu đề email 1>", trả lời trong cùng chuỗi, dạng thư tay. Gửi cho cả khách đã mở và chưa mở. Dừng khi khách trả lời, bounce, huỷ nhận.
- **Thứ tự gửi**: email nhắc (bước 2, 3) luôn trước. Email 1 chia lượt xen kẽ: chiến dịch nào hôm đó gửi ít nhất được lượt trước.
- **Giới hạn hộp thư**: 500 email/ngày, 40/giờ, cách nhau 45 đến 100 giây, khung 07:00 đến 22:00 mọi ngày. Trần riêng mỗi chiến dịch: #1, #2 Enterprise 20/ngày; các chiến dịch khác không trần riêng.
- **Nhịp gửi theo từng hộp thư** (V46): mỗi hộp có nhịp chờ riêng (khoảng cách tối thiểu/tối đa ở Cài đặt) thay vì một nhịp chung cho cả hệ thống, nên tốc độ tăng theo số hộp. Hộp nào chờ nhịp thì bỏ qua, hộp khác vẫn gửi; email nhắc lại mà hộp đã gửi email đầu đang chờ thì bỏ qua việc đó, không chặn cả vòng gửi. Mới code xong, chưa deploy.
- **Mở và click**: loại bot (mở dưới 20 giây, UA quét bảo mật, trùng trong 60 giây, gần lượt bẫy 5 phút, click trong 120 giây khi chưa mở thật). Chỉ số mở chỉ tham khảo; phản hồi là chỉ số đáng tin nhất.
- **Báo cáo ngày**: tab "Báo cáo ngày" (mặc định 7 ngày, chọn khoảng từ–đến, tải CSV); email báo cáo lúc 22:05 tới `NOTIFY_EMAIL`.
- **Danh sách "Đã phản hồi"**: Danh bạ › lọc trạng thái. Muốn gửi lại một người thì chọn "Dùng lại".

## 5. Tình trạng lúc bàn giao (01/12/2026)

| # | Chiến dịch | Trạng thái | Người gửi | Còn chờ gửi |
|---|---|---|---|---|
| 1 | Enterprise GEO · Thư tay | Tạm dừng | Phương Anh | 49 |
| 2 | Enterprise GEO · Thiết kế | Tạm dừng | Phương Anh | 51 |
| 3 | Xây dựng Nhà máy | Xong | Phương Anh | 0 |
| 4, 5, 6 | Nhà hàng / Spa / Tour Phố cổ (mẫu cũ) | Xong, đủ 3 email | Phương Anh | 0 |
| 7 | Lữ hành toàn quốc | Tạm dừng | Phương Anh | 12.122 |
| 8 | Nhà hàng & Bar toàn quốc | **Đang chạy** | Phương Anh | 435 |
| 9 | Nhà hàng Phố cổ · Map & OTA | Tạm dừng | Dương Hoà | 929 |
| 10 | Spa Phố cổ · Map & OTA | Tạm dừng | Dương Hoà | 173 |
| 11 | Tour Phố cổ · Map & OTA | Tạm dừng | Dương Hoà | 1.115 |

CEO cho tạm dừng tất cả ngày 25/11, chỉ để #8 chạy. Danh bạ: 7.439 đang dùng, 24 đã phản hồi, 446 bounce, 417 không hợp lệ, 3 huỷ nhận.

## 6. Mẫu email và việc còn mở

- `mau-email-nhac-lai.md`: email 2, 3 của các chiến dịch cũ (Dương Hoà, 0962.064.000).
- `mau-map-ota-naver.md`: bộ mới đã chốt (Dương Hoà, Partnership Manager, 0962.064.000). Thông điệp: doanh nghiệp đã có mặt trên Google Maps, Naver, TripAdvisor, OTA nhưng khách chưa tìm thấy và chưa đủ tin. Có phần Nhà hàng & Bar, Spa, Khách sạn (chưa có data), Tour.
- Việc còn mở:
  - Bounce cao (khoảng 10 đến 13%/ngày khi chạy #7). Nên lọc danh sách bằng dịch vụ xác minh email trước khi chạy lại #7. File cần lọc nằm ở `loc-email/` trên máy cũ (không đưa lên git vì có dữ liệu khách).
  - Một hộp thư gửi 500/ngày là rủi ro. Đề xuất thêm 2 hộp thư (CEO chưa chốt).
  - CEO nên đổi mật khẩu quản trị (từng lộ trong chat).
  - Phần tìm lead (Google Maps, website) không làm trong phiên này; data do CEO cung cấp bằng Google Sheet/CSV.
