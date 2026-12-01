# SEODO Mailer

Phần mềm gửi email chào hàng tới doanh nghiệp bằng `ceo@seodo.vn`.

| Nhu cầu | Cách app xử lý |
|---|---|
| 1. Gửi email số lượng lớn | Chiến dịch gồm nhiều email nhắc lại (follow-up) trong cùng luồng. Gửi dần trong khung giờ, có hạn mức ngày/giờ và khoảng nghỉ ngẫu nhiên. Tự dừng với người đã trả lời, bounce hoặc huỷ. |
| 2. Nhận data từ AI Agent | API `POST /api/v1/contacts` (có API key). Tự loại email sai định dạng và tên miền không nhận thư, gộp trùng. Có thể nhập thêm bằng CSV. |
| 3. Báo khi khách trả lời | Đọc hộp thư ceo@seodo.vn qua IMAP vài phút một lần, khớp thư trả lời với email đã gửi, báo qua Telegram và/hoặc email (mặc định ceo@seodo.vn) kèm link mở trong Gmail. Lọc trả lời tự động (vắng mặt). |
| 4. Thống kê vào rác | Gửi thử tới hộp thư mồi (Gmail, Yahoo, email doanh nghiệp) rồi đăng nhập kiểm tra thư nằm ở Inbox, tab Quảng cáo hay Spam. Kèm kiểm tra SPF/DKIM/DMARC của seodo.vn và tỷ lệ bounce. |
| 5. Thống kê tương tác | Người nhận, mở, click, phản hồi, bounce, huỷ: theo chiến dịch và theo 14 ngày. Loại lượt mở/click của bộ quét bảo mật. |

## Việc cần làm trước khi gửi thật

**1. Bật DKIM cho seodo.vn (bắt buộc).** Ngày 03/11/2026 kiểm tra DNS: SPF có, DMARC `p=none`, **chưa có DKIM**. Thiếu DKIM thì Gmail/Yahoo dễ đưa thư hàng loạt vào spam.
Google Admin › Ứng dụng › Google Workspace › Gmail › Xác thực email › Tạo bản ghi mới (2048-bit) › thêm bản ghi TXT `google._domainkey` vào DNS › bấm "Bắt đầu xác thực".

**2. Tạo mật khẩu ứng dụng cho ceo@seodo.vn.**
Đăng nhập ceo@seodo.vn › myaccount.google.com › Bảo mật › bật Xác minh 2 bước › Mật khẩu ứng dụng › tạo mật khẩu 16 ký tự. Dán vào `SMTP_PASS` trong `.env`.
Nếu không thấy mục này: quản trị viên Workspace cần cho phép (Admin › Bảo mật › Xác minh 2 bước) và bật IMAP (Admin › Gmail › Quyền truy cập của người dùng cuối).

**3. Cấu hình thông báo Telegram** (tuỳ chọn): tạo bot với @BotFather lấy token, nhắn cho bot 1 tin, mở `https://api.telegram.org/bot<TOKEN>/getUpdates` lấy `chat.id`. Điền `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.

**4. Tạo hộp thư mồi** để đo vào rác: copy `seeds.example.json` thành `seeds.json`, điền 3–5 hộp thư thử nghiệm (tạo mới, không dùng hộp thư thật của nhân viên). Gmail/Yahoo cần mật khẩu ứng dụng. Outlook.com cá nhân đã tắt đăng nhập IMAP bằng mật khẩu nên nên dùng Microsoft 365 doanh nghiệp.

**5. Đổi `DRY_RUN=0`** trong `.env` khi đã gửi thử ổn.

## Chạy

```bash
cd email-marketing
npm install
cp .env.example .env    # rồi điền
npm start               # mở http://localhost:3900
```

Cần Node.js 22.13 trở lên (dùng SQLite có sẵn trong Node, không cần cài database).

Chạy trên máy cá nhân thì gửi email, nhận data, báo phản hồi, kiểm tra rác đều hoạt động khi máy bật. Riêng **đo lượt mở, click và link huỷ** cần app có địa chỉ công khai (`PUBLIC_URL`, ví dụ `https://mail.seodo.vn`) nên phải đưa lên server/VPS. AI Agent ở ngoài máy cũng chỉ gọi được API khi app có địa chỉ công khai.

## Chạy trên máy chủ (mailer.seodo.vn)

Phần mềm chạy trên hosting AZDIGI (cPanel, "Setup Node.js App", Node 22): code ở `~/seodo-mailer`, tên miền phụ `mailer.seodo.vn`, cấu hình `~/seodo-mailer/.env` (quyền 600, `PUBLIC_URL=https://mailer.seodo.vn`), dữ liệu `~/seodo-mailer/data/mailer.db`.

- Cập nhật code: `sh deploy.sh` (không đụng `.env` và dữ liệu trên máy chủ).
- Khoá dùng chung trong DB đảm bảo chỉ một tiến trình gửi thư và đọc hộp thư (hosting có thể chạy 2 bản app).
- Cần cron đánh thức 2 phút/lần (cPanel > Cron Jobs): `curl -s -m 20 -H "Host: mailer.seodo.vn" http://103.221.221.33/healthz >/dev/null 2>&1`
- DNS: bản ghi A `mailer` → `103.221.221.33` ở Tenten (seodo.vn có bản ghi `*` trỏ nơi khác nên phải thêm riêng), sau đó bật AutoSSL trong cPanel.
- Không chạy song song bản trên máy cá nhân với bản trên máy chủ (sẽ cùng đọc hộp thư, báo trùng).

## Lịch làm ấm (khuyến nghị)

Google Workspace cho phép tối đa 2.000 thư/ngày/tài khoản, nhưng gửi chào hàng số lượng lớn ngay từ đầu dễ bị khoá tài khoản hoặc vào spam.

| Tuần | `DAILY_LIMIT` | Điều kiện để tăng |
|---|---|---|
| 1 | 20–30 | Bounce < 2%, kiểm tra rác vào inbox |
| 2 | 40–50 | Có phản hồi, không bị báo spam |
| 3 | 70–80 | Như trên |
| 4+ | tối đa ~100–150 | Muốn gửi nhiều hơn: thêm hộp thư gửi trên tên miền phụ thay vì đẩy 1 hộp |

Giữ danh sách sạch (app tự loại tên miền không nhận thư), nội dung ngắn, ít link, không ảnh, cá nhân hoá theo công ty.

## API cho AI Agent

```bash
curl -X POST https://<PUBLIC_URL>/api/v1/contacts \
  -H "X-API-Key: <API_KEY trong .env>" \
  -H "Content-Type: application/json" \
  -d '{"source":"agent-tim-data","tags":"bat-dong-san","campaign_id":1,
       "contacts":[{"email":"a@congty.vn","name":"Nguyễn Văn A","company":"Công ty A","title":"CMO","website":"congty.vn","industry":"BĐS"}]}'
```

Trường nhận: `email` (bắt buộc), `name`, `company`, `title`, `website`, `industry`, `phone`, `note`, `tags`. Tối đa 5.000 liên hệ/lần.
Kết quả: `{"received","inserted","updated","invalid":[{email,reason}],"enrolled"}`.
Thêm: `GET /api/v1/campaigns`, `GET /api/v1/stats`.

Biến cá nhân hoá trong nội dung: `{{name}}`, `{{company}}`, `{{title}}`, `{{website}}`, `{{industry}}`; giá trị dự phòng: `{{name|anh/chị}}`.

## Nhập data từ Google Sheets và để AI viết lời mở

File sheet (Tệp › Tải xuống › CSV) nhập thẳng được, app tự nhận các cột: Tên doanh nghiệp, Website, Ngành, Email, Loại email, Người liên hệ / Bộ phận, SĐT, Bối cảnh tìm thấy, Ngày đăng, Link nguồn, Mức phù hợp (A/B/C). Cột STT và Trạng thái bỏ qua.

AI (Claude, khai báo `ANTHROPIC_API_KEY` trong `.env`) đọc Bối cảnh, Người liên hệ, Loại email của từng người rồi viết 4 thứ, lưu vào danh bạ:

| Biến | Ví dụ |
|---|---|
| `{{greeting}}` | Chào chị Hiền, |
| `{{brand}}` | SeABank |
| `{{ai_subject}}` | gói thầu thiết kế sáng tạo của SeABank |
| `{{opener}}` | 1–2 câu nêu lý do viết, bám vào gói thầu/bài đăng cụ thể |

`{{xung}}` / `{{Xung}}` tự ra "chị", "anh" hoặc "anh/chị" khớp với lời chào. Phần thân còn lại là mẫu cố định do SEODO duyệt, nên AI không tự bịa nội dung chào hàng.

AI viết lúc bấm "AI viết lời mở" trong chiến dịch (nên làm trước để đọc duyệt ở tab Danh bạ), hoặc tự viết ngay trước khi gửi nếu người đó chưa có. Không viết được thì người đó được giữ lại, không gửi email thiếu nội dung.

Có 4 mẫu sẵn trong `public/templates.js`: Gói thầu / Mời thầu, Phòng Marketing, PR / Báo chí, Hợp tác / Partner, mỗi mẫu kèm 2 email nhắc lại.

Khi thêm người nhận: lọc theo mức A/B/C, loại email, và mặc định chỉ 1 người mỗi công ty (ưu tiên mức A). Một người trả lời thì đồng nghiệp cùng công ty trong chiến dịch đó cũng dừng nhận email.

## Nội dung mẫu: nỗi đau "AI không nhắc tên"

Mẫu chung (một mẫu cho mọi doanh nghiệp, CEO chốt 04/11/2026) đi theo một mạch: đoạn mở đầu theo bối cảnh, rồi nỗi đau "khách hỏi ChatGPT/Google AI những câu quan trọng trong ngành, câu trả lời chỉ nêu vài thương hiệu", rồi lời mời trả lời để nhận báo cáo (AI đang nhắc ai, thương hiệu đang ở đâu, việc cần làm để được nhắc nhiều hơn).

- `{{prompts}}`: AI viết 2 câu khách của doanh nghiệp đó hay hỏi AI, không khẳng định kết quả.
- `{{ai_finding}}`: kết quả kiểm tra **thật** (cột "Kết quả kiểm tra AI" trong sheet, trường `ai_finding` khi AI Agent gửi qua API, hoặc nhập tay trong Danh bạ). Có thì email dùng câu này ("Em thử hỏi ChatGPT ... chưa nhắc tới ..."). Không điền khi chưa kiểm tra thật: khách tự hỏi lại AI mà thấy tên mình thì SEODO mất uy tín.

## Kiểm tra AI có nhắc tên khách

Phần mềm hỏi **thật** ChatGPT (OpenAI Responses API, bật tìm kiếm web, model `OPENAI_MODEL`) và Gemini của Google (bật Google Search, model `GEMINI_MODEL`) bằng 2 câu `{{prompts}}` của từng khách. Khoá: `OPENAI_API_KEY`, `GEMINI_API_KEY` trong `.env` (có khoá nào thì kiểm tra nền tảng đó).

- Nút **Kiểm tra AI** ở chiến dịch (chạy nền cho mọi người nhận chưa kiểm tra) và **Kiểm tra AI ngay** trong chi tiết từng liên hệ.
- Câu trả lời đầy đủ và nguồn được lưu lại (bảng `ai_checks`), xem trong chi tiết liên hệ, dùng làm bằng chứng khi làm báo cáo cho khách.
- Không nhắc tên ở câu nào: tự điền `{{ai_finding}}`, ví dụ "Em thử hỏi ChatGPT và Gemini của Google “…”, cả hai câu trả lời nêu A, B, C nhưng chưa nhắc tới SeABank." (tên đối thủ cần `ANTHROPIC_API_KEY` để đọc câu trả lời).
- AI đã nhắc tên ở mọi câu: không viết câu bằng chứng; khi thêm người nhận có tuỳ chọn bỏ qua các doanh nghiệp này.
- Câu nhập tay không bị ghi đè. Câu trả lời qua API có thể khác đôi chút với ChatGPT người dùng thấy trong app (cá nhân hoá, thời điểm).

## Giao diện email

Email đầu của chiến dịch có 7 kiểu thiết kế theo nhận diện SEODO (code trong `src/design.js`), chọn ở ô "Kiểu giao diện" khi soạn chiến dịch; nút "So sánh các kiểu" dựng tất cả với nội dung đang soạn:

1. Thông báo (kiểu Meta, mặc định) · 2. Thư từ CEO (ảnh anh Kiên từ seodo.vn) · 3. Tối giản · 4. Lưới 3 dịch vụ · 5. Lộ trình đánh số · 6. Số liệu nổi bật · 7. Viền đỏ gọn. Kiểu "Băng navy đầu thư" đã bỏ theo yêu cầu CEO 04/11/2026. Hoặc "Thư tay" (chữ trơn).

Nội dung chung cho mọi kiểu: tiêu đề lớn, nút (link tới trang dịch vụ trên seodo.vn), các thẻ dịch vụ (mỗi dòng `NHÃN | Tiêu đề | Mô tả`), dải số liệu đã công khai (1.000+ doanh nghiệp, 50+ Big Corp, từ 2016). Email nhắc lại luôn là thư tay trong cùng luồng. Kiểu càng nhiều khối màu càng dễ bị Gmail xếp vào tab Quảng cáo; kiểu Tối giản và Thư tay ít rủi ro nhất.

## Giới hạn cần biết

- **Tỷ lệ mở chỉ tham khảo**: Apple Mail tự tải ảnh (mở ảo), Outlook doanh nghiệp hay chặn ảnh (mất lượt mở). Phản hồi là chỉ số tin cậy nhất.
- **Vào rác ở hộp thư của khách** không đo được trực tiếp; hộp thư mồi là cách ước lượng. Có thể đăng ký thêm Google Postmaster Tools cho seodo.vn (chỉ có số liệu khi gửi Gmail đủ nhiều).
- Phản hồi được nhận ra khi khách trả lời vào hộp ceo@seodo.vn. Thư khách trả lời mà Gmail đưa vào Spam sẽ không được báo.

## Pháp lý

Nghị định 91/2020/NĐ-CP về chống tin nhắn rác, thư điện tử rác có quy định cho thư điện tử quảng cáo (gắn nhãn trong tiêu đề, cơ chế từ chối nhận, thông tin người gửi). App đã có link huỷ một chạm và tự ngừng gửi người đã huỷ; tiền tố tiêu đề đặt bằng `SUBJECT_PREFIX` (ví dụ `[QC] `) và địa chỉ công ty bằng `COMPANY_ADDRESS`. Nên nhờ pháp chế xác nhận mức áp dụng cho email chào hàng B2B trước khi gửi số lượng lớn.

## Cấu trúc

```
src/server.js     web, API, theo dõi mở/click/huỷ
src/worker.js     hàng đợi gửi, hạn mức, khung giờ, follow-up
src/inbox.js      đọc IMAP: phản hồi, bounce, thông báo
src/placement.js  kiểm tra vào rác bằng hộp thư mồi, SPF/DKIM/DMARC
src/contacts.js   nhập data, lọc tên miền, CSV
src/stats.js      thống kê
public/           giao diện quản trị
data/mailer.db    dữ liệu (SQLite)
```
