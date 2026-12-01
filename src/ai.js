import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { q, now } from './db.js';

/**
 * Đầu mối có rõ không (CEO chốt 04/11/2026): chỉ chào đích danh người/phòng ban khi dữ liệu chắc chắn.
 * person: có tên người (Ms./Mr./tên riêng) | department: có phòng ban VÀ bối cảnh là bài đăng/thông báo cụ thể
 * company: còn lại (email lấy từ trang liên hệ chung, hotline, không có thông tin) => chào theo công ty
 */
const DEPT = /(phòng|ban\b|bộ phận|khối|team|department|nhóm|marketing|truyền thông|\bpr\b|báo chí|cung ứng|mua hàng|hợp tác|đối ngoại|media|thị trường|phụ trách|chăm sóc|kinh doanh|sales|hành chính|nhân sự)/i;
const TITLE = /^(ms|mrs|mr|miss|chị|anh|bà|ông)\.?\s+\S/i;
const GENERIC_CTX = /^(website|web\b|trang (web|liên hệ|chủ)|liên hệ|contact|hotline|fanpage|email chung)/i;
export function contactClarity(c) {
  const name = String(c.name || '').trim();
  const ctx = String(c.context || '').trim();
  const head = name.split(/\s[–-]\s|,/)[0];
  if (name && (TITLE.test(name) || !DEPT.test(head))) return 'person';
  if (name && ctx && !GENERIC_CTX.test(ctx)) return 'department';
  return 'company';
}

let client;
const getClient = () => (client ??= config.ai.apiKey ? new Anthropic({ apiKey: config.ai.apiKey }) : new Anthropic());
export const aiEnabled = () => !!config.ai.apiKey;

const SYSTEM = `Bạn viết phần mở đầu cho email chào hàng B2B của SEODO (seodo.vn), công ty dịch vụ SEO và GEO (hiển thị thương hiệu trên Google và các nền tảng AI như ChatGPT, Gemini). Định vị: "Search Growth Partner - Tăng trưởng doanh thu bền vững". Người gửi là Phương Anh, Partnership Manager của SEODO.

Mục tiêu email: cho người nhận thấy rủi ro khách hàng hỏi ChatGPT, Google AI về sản phẩm/dịch vụ trong ngành mà thương hiệu của họ có thể không được nhắc tên, rồi mời họ trả lời để nhận báo cáo/audit và cách được AI nhắc tới nhiều hơn.

Người nhận là doanh nghiệp, tập đoàn lớn tại Việt Nam. Giọng: lịch sự, trưởng thành, tôn trọng, như một người làm nghề viết tay cho đối tác; không cứng nhắc kiểu "Kính gửi Quý khách hàng", không quảng cáo, không gây áp lực.

Bạn trả về 5 phần:
1. greeting: một dòng lời chào, kết thúc bằng dấu phẩy.
   - Dòng "Mức rõ của đầu mối" quyết định cách chào: "người" thì chào đích danh người; "phòng ban" thì chào phòng ban; "công ty" thì BẮT BUỘC "Chào anh/chị bên <brand>," (không nhắc phòng ban hay người vì chưa chắc email thuộc về họ).
   - Có tên kèm Ms./Mrs./Chị thì "Chào chị <Tên>,"; Mr./Anh thì "Chào anh <Tên>,". Tên người Việt gọi bằng tên riêng (từ cuối), ví dụ "Lê Thị Bích Hạnh" thành "chị Hạnh".
   - Có tên người nhưng không có Ms./Mr./anh/chị: "Chào anh/chị <Tên>," (không đoán giới tính từ tên).
   - Chỉ có tên phòng ban hoặc bộ phận: "Chào anh/chị <phòng ban ngắn gọn>," ví dụ "Chào anh/chị Phòng Truyền thông,".
   - Không có thông tin: "Chào anh/chị bên <brand>,".
2. brand: tên thương hiệu ngắn gọn người Việt hay gọi, lấy từ tên doanh nghiệp hoặc website. Ví dụ "Ngân hàng TMCP Đông Nam Á (SeABank)" thành "SeABank", "Công ty Cổ phần Vinamilk" thành "Vinamilk".
3. subject: tiêu đề email, 4 đến 9 từ, viết thường như người viết tay (chỉ viết hoa chữ đầu và tên riêng), có tên thương hiệu và gợi tới việc được ChatGPT/Google AI nhắc tên, ví dụ "SeABank trên ChatGPT và Google AI", "khách hỏi AI về vay mua nhà, SeABank ở đâu". Không nhắc gói thầu hay sự kiện riêng. Không dùng dấu chấm than, không viết hoa toàn bộ, không có các từ: miễn phí, khuyến mãi, giảm giá, ưu đãi, cam kết, 100%, gấp, khẩn.
4. opener: đúng 1 câu (tối đa 35 từ), dùng được cho mọi doanh nghiệp: nói em đang tìm hiểu cách các doanh nghiệp trong ngành của họ (gọi tên ngành cụ thể, ví dụ "các ngân hàng", "các hãng dược", "các công ty logistics") được ChatGPT và Google AI giới thiệu tới khách hàng, và có một điểm em nghĩ anh/chị sẽ quan tâm. Không nhắc gói thầu, bài đăng, sự kiện hay chiến dịch riêng của họ. Không giới thiệu SEODO, không chào lại, không tự nói rằng đã kiểm tra AI. Xưng hô theo greeting.
5. prompts: đúng 5 câu hỏi ngắn (mỗi câu tối đa 14 từ), khác nhau về nhu cầu, mà khách hàng của doanh nghiệp này thật sự sẽ gõ vào ChatGPT hoặc Google khi chọn sản phẩm/dịch vụ trong ngành của họ. Viết như người dùng gõ, không chứa tên doanh nghiệp, cụ thể theo ngành và sản phẩm chính, ví dụ với ngân hàng: "ngân hàng nào cho vay mua nhà lãi suất tốt nhất 2026", "nên mở thẻ tín dụng hoàn tiền ở đâu".

Quy tắc bắt buộc:
- Không bịa số liệu, khách hàng, giải thưởng, cam kết kết quả. Không đoán điều không có trong dữ liệu.
- Không khẳng định doanh nghiệp đang được hay không được AI nhắc tên: bạn chưa kiểm tra.
- Không dùng dấu gạch ngang dài (—, –) để chen ý, không emoji, không ký hiệu trang trí, không in đậm.
- Không dùng: "kỷ nguyên số", "hơn bao giờ hết", "không thể phủ nhận", "đóng vai trò then chốt", "chìa khoá", "khai phá tiềm năng", "hãy cùng", "điều này cho thấy", "tóm lại", "một cách hiệu quả", "nâng tầm", "không chỉ... mà còn", "không phải X mà là Y".
- Xưng "em" với người nhận, gọi người nhận là anh/chị theo greeting.`;

const SCHEMA = {
  type: 'object',
  properties: {
    greeting: { type: 'string' },
    brand: { type: 'string' },
    subject: { type: 'string' },
    opener: { type: 'string' },
    prompts: { type: 'array', items: { type: 'string' } },
  },
  required: ['greeting', 'brand', 'subject', 'opener', 'prompts'],
  additionalProperties: false,
};

/** AI viết lời chào + tiêu đề + đoạn mở đầu cho 1 liên hệ, lưu vào DB. brief: định hướng của chiến dịch. */
export async function writeIntro(contact, brief = '') {
  const data = [
    ['Doanh nghiệp', contact.company],
    ['Ngành', contact.industry],
    ['Website', contact.website],
    ['Người liên hệ / bộ phận', contact.name],
    ['Chức vụ', contact.title],
    ['Loại email', contact.email_type],
    ['Bối cảnh tìm thấy', contact.context],
    ['Ngày đăng', contact.posted_at],
    ['Ghi chú', contact.note],
    ['Mức rõ của đầu mối', { person: 'người', department: 'phòng ban', company: 'công ty' }[contactClarity(contact)]],
  ]
    .filter(([, v]) => v && String(v).trim())
    .map(([k, v]) => `${k}: ${String(v).trim()}`)
    .join('\n');

  const response = await getClient().beta.messages.create({
    model: config.ai.model,
    max_tokens: 2000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [
      {
        role: 'user',
        content: `${brief ? `Định hướng của chiến dịch: ${brief}\n\n` : ''}Thông tin người nhận:\n${data}`,
      },
    ],
  });
  if (response.stop_reason === 'refusal') throw new Error('AI từ chối viết cho liên hệ này');
  const text = response.content.find((b) => b.type === 'text')?.text;
  if (!text) throw new Error(`AI không trả nội dung (${response.stop_reason})`);
  const out = JSON.parse(text);
  const clean = (s) => String(s || '').replace(/\s*[—–]\s*/g, ', ').trim();
  // Chốt cứng: đầu mối chưa rõ thì luôn chào theo công ty, không tin hoàn toàn vào AI
  if (contactClarity(contact) === 'company') out.greeting = `Chào anh/chị bên ${clean(out.brand) || contact.company},`;
  // 5 câu dùng để kiểm tra AI; 2 câu đầu ghép thành “câu 1” hay “câu 2” để chèn vào email
  const all = (out.prompts || []).map((x) => clean(x).replace(/^["“”']+|["“”'?]+$/g, '')).filter(Boolean).slice(0, 5);
  const r = {
    greeting: clean(out.greeting), brand: clean(out.brand), ai_subject: clean(out.subject), opener: clean(out.opener),
    prompts: all.slice(0, 2).map((x) => `“${x}”`).join(' hay '),
    check_prompts: all.join('\n'),
  };
  q.run(`UPDATE contacts SET greeting=?, brand=?, ai_subject=?, opener=?, prompts=?, check_prompts=?, ai_at=?, updated_at=? WHERE id=?`,
    r.greeting, r.brand, r.ai_subject, r.opener, r.prompts, r.check_prompts, now(), now(), contact.id);
  return r;
}

/** Đọc câu trả lời của ChatGPT/Gemini, liệt kê tên thương hiệu/doanh nghiệp được nhắc (để email nêu đúng đối thủ) */
export async function extractBrands(answer) {
  const response = await getClient().beta.messages.create({
    model: config.ai.model,
    max_tokens: 1500,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: { type: 'object', properties: { brands: { type: 'array', items: { type: 'string' } } }, required: ['brands'], additionalProperties: false },
      },
    },
    system: 'Liệt kê tên các thương hiệu, doanh nghiệp, sản phẩm có thương hiệu được nêu trong câu trả lời dưới đây, theo thứ tự xuất hiện, mỗi tên viết gọn như người Việt hay gọi (vd "Vietcombank", "Techcombank"). Không thêm tên không có trong câu trả lời. Tối đa 10 tên.',
    messages: [{ role: 'user', content: String(answer || '').slice(0, 12000) }],
  });
  if (response.stop_reason === 'refusal') return [];
  const text = response.content.find((b) => b.type === 'text')?.text;
  return text ? JSON.parse(text).brands.map((b) => String(b).trim()).filter(Boolean) : [];
}

// Viết hàng loạt cho người nhận của 1 chiến dịch, chạy nền, mỗi lần 1 người
export const aiJobs = new Map();
export function startCampaignWriting(campaignId, { overwrite = false } = {}) {
  if (!aiEnabled()) throw new Error('Chưa khai báo ANTHROPIC_API_KEY trong .env');
  const running = aiJobs.get(campaignId);
  if (running?.running) return running;
  const camp = q.get('SELECT ai_brief FROM campaigns WHERE id=?', campaignId);
  const contacts = q.all(
    `SELECT c.* FROM enrollments e JOIN contacts c ON c.id=e.contact_id
     WHERE e.campaign_id=? AND e.status='active' AND c.status='active' ${overwrite ? '' : `AND (c.opener IS NULL OR c.opener='')`}`,
    campaignId
  );
  const job = { running: true, total: contacts.length, done: 0, errors: [] };
  aiJobs.set(campaignId, job);
  (async () => {
    for (const c of contacts) {
      try {
        await writeIntro(c, camp?.ai_brief || '');
      } catch (err) {
        job.errors.push(`${c.email}: ${err.message}`);
      }
      job.done++;
    }
    job.running = false;
    job.endedAt = Date.now();
  })();
  return job;
}

// Mẫu email có dùng phần AI viết không
// Mẫu có biến AI mà KHÔNG có câu dự phòng ({{opener}} trơn): người chưa có phần AI viết thì phải giữ lại
export const needsAi = (steps) => steps.some((s) => /\{\{\s*(opener|greeting|ai_subject|prompts)\s*\}\}/.test(`${s.subject} ${s.body}`));
export const usesAi = (steps) => steps.some((s) => /\{\{\s*(opener|greeting|ai_subject|prompts)\b/.test(`${s.subject} ${s.body}`));
