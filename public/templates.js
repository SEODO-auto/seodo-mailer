// Một mẫu viết chung cho mọi doanh nghiệp (CEO chốt 04/11/2026, bỏ 4 mẫu theo nhóm). Mục tiêu: cho khách thấy nỗi đau
// "khách hỏi ChatGPT, Google AI những câu quan trọng trong ngành mà thương hiệu mình không được nhắc tên",
// rồi mời trả lời để nhận báo cáo/audit và cách được AI nhắc tới nhiều hơn.
//
// Phần AI viết riêng từng người: {{greeting}} lời chào, {{ai_subject}} tiêu đề, {{opener}} đoạn mở đầu theo bối cảnh,
// {{brand}} tên thương hiệu ngắn, {{nganh}} "ngành ngân hàng" (từ cột Ngành). Không nêu câu hỏi cụ thể trong email (CEO 04/11/2026).
// {{ai_finding}}: kết quả kiểm tra AI THẬT (phần mềm hỏi 5 câu trên ChatGPT/Gemini, ghi câu chưa xuất hiện hoặc đứng sau vị trí 3) (cột "Kết quả kiểm tra AI" trong sheet hoặc AI Agent gửi qua API).
// Có kết quả thật thì email dùng câu đó ("Em thử hỏi ChatGPT ... chưa nhắc tới ..."); chưa có thì dùng câu nêu rủi ro,
// không khẳng định điều chưa kiểm tra.
// {{xung}} / {{Xung}} tự khớp lời chào: chị, anh hoặc anh/chị.
// design: giao diện email đầu; nút dẫn tới Hồ sơ năng lực SEODO; không khối thẻ, không số liệu.
const SIGN = `Trân trọng,
Phương Anh
Partnership Manager, SEODO
SĐT: 0332.870.123
seodo.vn`;

const BRAND = '{{brand|{{company|bên mình}}}}';
// Lời chào dự phòng (chưa có AI): chào theo công ty
const GREET = '{{greeting|Chào anh/chị bên {{brand|{{company|quý công ty}}}},}}';

// Đoạn 1: "Em biết {Brand} là một thương hiệu lớn trong ngành..., nhưng..."
// Có kết quả kiểm tra thật ({{ai_finding}}) thì khẳng định kèm số liệu; chưa kiểm tra thì nói rủi ro, không khẳng định.
const PAIN = `{{ai_finding|Em biết ${BRAND} là một thương hiệu lớn trong {{nganh|ngành}}, nhưng khi khách hàng tìm kiếm trên ChatGPT hay Google AI về {{nganh|lĩnh vực của mình}}, câu trả lời thường chỉ nhắc tới vài cái tên, và thương hiệu lớn chưa chắc đã nằm trong số đó.}}

Mỗi câu hỏi mà ${BRAND} không được nhắc tới, hoặc chỉ đứng cuối danh sách, là một lượt khách đang được giới thiệu sang đơn vị khác ngay từ bước tìm hiểu.`;

// Đoạn 2: người gửi giới thiệu, SEODO giúp có bức tranh + báo cáo + phương án
const REPORT = `Em là Phương Anh, Partnership Manager của SEODO, agency chuyên về SEO và GEO, hoạt động từ 2016. SEODO có thể giúp ${BRAND} có bức tranh rõ ràng: một bản báo cáo về việc ${BRAND} đang được ChatGPT, Google AI nhắc tên thế nào ở các câu hỏi quan trọng trong ngành, đứng sau những thương hiệu nào, kèm đề xuất phương án cụ thể để được AI nhắc tới nhiều hơn.`;

const FOLLOW_1 = {
  subject: '',
  delay_days: 3,
  body: `${GREET}

Em nhắn lại về bản báo cáo xem ${BRAND} đang được ChatGPT và Google AI nhắc tên ra sao. Nếu {{xung}} cần, chỉ cần trả lời "Có", em gửi ngay. Nếu chưa phù hợp, {{xung}} trả lời "Không", em sẽ không làm phiền thêm.

Trân trọng,
Phương Anh`,
};

const FOLLOW_2 = {
  subject: '',
  delay_days: 5,
  body: `${GREET}

Đây là email cuối em gửi về chủ đề này. Khi nào ${BRAND} cần xem lại mình đang được các nền tảng AI nhắc tới thế nào, {{xung}} cứ trả lời thư này, em gửi báo cáo ngay.

Chúc {{xung}} và đội ngũ làm việc thuận lợi.
Phương Anh`,
};

// Không có dòng chữ to đầu email (CEO bỏ 04/11/2026): thư bắt đầu ngay bằng lời chào
const design = () => ({
  layout: 'brand',
  unsub_link: false, // không hiện link "Huỷ nhận email" ở chân thư (CEO 04/11/2026)
  headline: '',
  cta_text: 'Hồ Sơ Năng Lực SEODO',
  cta_url: 'https://seodo.vn/ho-so-nang-luc/',
  section_title: '',
  section_sub: '',
  stats: false,
  cards: [],
});

const SUBJECT = `{{ai_subject|${BRAND} trên ChatGPT và Google AI}}`;

const CHUNG = {
    key: 'chung',
    design: design(SUBJECT),
    // Dữ liệu minh hoạ cho hình xem trước khi chọn mẫu (không gửi đi)
    sample: {
      company: 'Ngân hàng TMCP Đông Nam Á (SeABank)', brand: 'SeABank', industry: 'Ngân hàng', greeting: 'Chào chị Hạnh,',
      ai_subject: 'SeABank trên ChatGPT và Google AI',
      opener: 'Em đang tìm hiểu cách các ngân hàng được ChatGPT và Google AI giới thiệu tới khách hàng, và có một điểm em nghĩ chị sẽ quan tâm.',
      prompts: '“ngân hàng nào cho vay mua nhà lãi suất tốt nhất 2026” hay “nên mở thẻ tín dụng hoàn tiền ở đâu”',
    },
    label: 'Mẫu chung',
    fit: 'Dùng cho mọi doanh nghiệp: nêu việc thương hiệu chưa được ChatGPT, Google AI đề xuất tốt về ngành, mời nhận báo cáo và phương án từ SEODO.',
    ai_brief: 'Email dùng chung cho mọi doanh nghiệp. Không nhắc gói thầu, bài đăng hay sự kiện riêng.',
    steps: [
      {
        subject: SUBJECT,
        body: `${GREET}

${PAIN}

${REPORT}

Nếu {{xung}} quan tâm, em xin phép gửi {{xung}} bản báo cáo về ${BRAND}, hoặc hẹn một buổi trao đổi ngắn 15 phút để em trình bày cụ thể hơn. {{Xung}} phản hồi giúp em thời gian phù hợp nhé.

${SIGN}`,
      },
      FOLLOW_1,
      FOLLOW_2,
    ],
  };

// 3 cách trình bày cùng nội dung (CEO chốt 04/11/2026 sau khi so sánh tab Gmail):
// 2 mẫu (CEO chốt 04/11/2026): thiết kế (tắt header huỷ) và thư tay (1 link dạng chữ, tắt header huỷ). Không mẫu nào hiện link huỷ ở chân thư (CEO 04/11/2026)
window.TEMPLATES = [
  {
    ...CHUNG,
    key: 'chung-b',
    label: 'Mẫu thiết kế',
    fit: 'Nút đỏ Hồ Sơ Năng Lực, chân trang navy có logo. Giữ nhận diện thương hiệu, không gắn header huỷ đăng ký để bớt dấu hiệu thư hàng loạt.',
    design: { ...CHUNG.design, unsub_header: false, unsub_link: false },
  },
  {
    ...CHUNG,
    key: 'chung-c',
    label: 'Mẫu thư tay',
    fit: 'Chữ trơn như thư viết tay, 1 link Hồ sơ năng lực dạng chữ, không ảnh, tắt header huỷ. Dễ vào tab Chính nhất.',
    design: { ...CHUNG.design, layout: 'plain', unsub_header: false, unsub_link: false },
  },
];


// Kiểu giao diện email đầu (khớp LAYOUTS trong src/design.js); xem mẫu: .preview/email/index.html
window.EMAIL_LAYOUTS = [
  ['brand', '1. Thông báo (kiểu Meta)'],
  ['ceo', '2. Thư từ CEO'],
  ['minimal', '3. Tối giản (dễ vào tab Chính nhất)'],
  ['grid', '4. Lưới 3 dịch vụ'],
  ['timeline', '5. Lộ trình đánh số'],
  ['stats', '6. Số liệu nổi bật'],
  ['accent', '7. Viền đỏ gọn'],
  ['plain', 'Thư tay (chữ trơn, không thiết kế)'],
];
