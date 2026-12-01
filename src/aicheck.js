import { config } from './config.js';
import { q, now } from './db.js';
import { aiEnabled, writeIntro, extractBrands } from './ai.js';

/**
 * Kiểm tra AI có nhắc tên khách: hỏi THẬT ChatGPT (OpenAI Responses API + web_search) và
 * Gemini của Google (generateContent + google_search) bằng 2 câu khách của họ hay hỏi ({{prompts}}).
 * Không nhắc tên ở câu nào thì tự viết câu ai_finding có bằng chứng cho email.
 * Câu trả lời đầy đủ được lưu lại làm bằng chứng cho báo cáo gửi khách.
 */

const timeout = () => AbortSignal.timeout(150_000);

async function askChatGPT(prompt) {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.check.openaiKey}` },
    body: JSON.stringify({
      model: config.check.openaiModel,
      input: prompt,
      tools: [{ type: 'web_search', user_location: { type: 'approximate', country: 'VN' } }],
    }),
    signal: timeout(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${j.error?.message || res.statusText}`);
  const parts = (j.output || []).filter((o) => o.type === 'message').flatMap((o) => o.content || []).filter((c) => c.type === 'output_text');
  const text = j.output_text || parts.map((c) => c.text).join('\n');
  const sources = parts.flatMap((c) => c.annotations || []).filter((a) => a.type === 'url_citation').map((a) => a.url);
  return { text, sources };
}

async function askGemini(prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.check.geminiModel)}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': config.check.geminiKey },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
    signal: timeout(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${j.error?.message || res.statusText}`);
  const cand = j.candidates?.[0] || {};
  const text = (cand.content?.parts || []).map((p) => p.text || '').join('');
  const sources = (cand.groundingMetadata?.groundingChunks || []).map((c) => c.web?.uri).filter(Boolean);
  return { text, sources };
}

export const ENGINES = [
  { key: 'chatgpt', label: 'ChatGPT', enabled: () => !!config.check.openaiKey, ask: askChatGPT, model: () => config.check.openaiModel },
  { key: 'gemini', label: 'Gemini của Google', enabled: () => !!config.check.geminiKey, ask: askGemini, model: () => config.check.geminiModel },
];
export const activeEngines = () => ENGINES.filter((e) => e.enabled());

const fold = (s) =>
  String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();

// Các cách gọi tên khách: tên ngắn, tên trong ngoặc, phần chính của tên miền website
export function nameVariants(c) {
  const v = new Set();
  if (c.brand) v.add(c.brand);
  const paren = String(c.company || '').match(/\(([^)]+)\)/)?.[1];
  if (paren) v.add(paren);
  const host = String(c.website || c.email?.split('@')[1] || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  const root = host.split('.')[0];
  if (root && root.length >= 4) v.add(root);
  return [...v].map((x) => x.trim()).filter((x) => x.length >= 3);
}
export const mentions = (text, variants) => {
  const t = fold(text).replace(/[^a-z0-9]+/g, ' ');
  return variants.some((v) => {
    const f = fold(v).replace(/[^a-z0-9]+/g, ' ').trim();
    if (!f) return false;
    // Tên ngắn (ACB, MB) chỉ tính khi đúng cả từ; tên dài cho phép viết liền/tách (Sea Bank = SeABank)
    return ` ${t} `.includes(` ${f} `) || (f.replace(/ /g, '').length >= 5 && t.replace(/ /g, '').includes(f.replace(/ /g, '')));
  });
};

export const parsePrompts = (s) => [...String(s || '').matchAll(/[“"]([^”"]+)[”"]/g)].map((m) => m[1].trim()).filter(Boolean);
// Câu dùng để kiểm tra: ô "check_prompts" (mỗi dòng 1 câu), không có thì lấy 2 câu trong {{prompts}}
export const checkPromptsOf = (c) => {
  const lines = String(c.check_prompts || '').split('\n').map((x) => x.trim().replace(/^["“”']+|["“”'?]+$/g, '')).filter(Boolean);
  return (lines.length ? lines : parsePrompts(c.prompts)).slice(0, 8);
};

const TOP = 3; // đứng thứ 4 trở xuống trong danh sách AI nêu ra = vị trí thấp

/** Kiểm tra 1 liên hệ; trả về { status, finding, results } */
export async function checkContact(contactId) {
  const engines = activeEngines();
  if (!engines.length) throw new Error('Chưa có OPENAI_API_KEY hoặc GEMINI_API_KEY trong .env');
  let c = q.get('SELECT * FROM contacts WHERE id=?', contactId);
  if (!c) throw new Error('Không tìm thấy liên hệ');
  if (!checkPromptsOf(c).length) {
    if (!aiEnabled()) throw new Error('Liên hệ chưa có câu hỏi để kiểm tra; cần ANTHROPIC_API_KEY để AI viết, hoặc nhập tay');
    Object.assign(c, await writeIntro(c));
  }
  const prompts = checkPromptsOf(c);
  const variants = nameVariants(c);
  const brandName = c.brand || variants[0] || c.company;

  const results = [];
  for (const prompt of prompts) {
    const rows = await Promise.all(engines.map(async (e) => {
      const r = { engine: e.key, label: e.label, model: e.model(), prompt };
      try {
        const { text, sources } = await e.ask(prompt);
        r.answer = text;
        r.sources = [...new Set(sources)].slice(0, 15);
        r.mentioned = mentions(text, variants);
        // Danh sách thương hiệu theo thứ tự xuất hiện => vị trí của khách trong câu trả lời
        const all = aiEnabled() ? await extractBrands(text).catch(() => []) : [];
        const idx = all.findIndex((b) => mentions(b, variants));
        r.rank = r.mentioned && idx >= 0 ? idx + 1 : null;
        r.total = all.length || null;
        r.brands = all.filter((b) => !mentions(b, variants));
      } catch (err) {
        r.error = err.message;
      }
      return r;
    }));
    results.push(...rows);
  }

  q.run('DELETE FROM ai_checks WHERE contact_id=?', c.id);
  for (const r of results) {
    q.run(
      `INSERT INTO ai_checks(contact_id,engine,model,prompt,mentioned,rank,total,brands,answer,sources,error,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      c.id, r.engine, r.model, r.prompt, r.error ? null : r.mentioned ? 1 : 0, r.rank ?? null, r.total ?? null,
      JSON.stringify(r.brands || []), r.answer || null, JSON.stringify(r.sources || []), r.error || null, now()
    );
  }

  const ok = results.filter((r) => !r.error);
  const { status, finding } = summarize(ok, brandName, industryPhrase(c.industry));

  // Chỉ ghi đè câu do phần mềm tự kiểm tra trước đó, không đè câu anh/chị nhập tay
  const keepManual = c.ai_finding_src === 'manual' && c.ai_finding;
  if (!keepManual) {
    q.run(`UPDATE contacts SET ai_finding=?, ai_finding_src=? WHERE id=?`, finding || null, finding ? 'check' : null, c.id);
  }
  q.run(`UPDATE contacts SET ai_check_status=?, ai_checked_at=?, updated_at=? WHERE id=?`, ok.length ? status : 'error', now(), now(), c.id);
  return { status: ok.length ? status : 'error', finding: keepManual ? c.ai_finding : finding, results };
}

const isWeak = (r) => !r.mentioned || (r.rank != null && r.rank > TOP);

/**
 * Tổng hợp kết quả thật thành trạng thái + câu bằng chứng cho email.
 * status: not_mentioned (không câu nào nhắc) | partial (có câu chưa xuất hiện hoặc đứng sau vị trí 3) | mentioned (luôn trong top 3)
 */
// "Ngân hàng" -> "ngành ngân hàng"; trống -> "" (câu sẽ ghi "trong ngành")
export const industryPhrase = (industry) => {
  const t = String(industry || '').trim().replace(/^ngành\s+/i, '');
  if (!t) return '';
  // Viết thường chữ đầu, trừ chữ viết tắt (FMCG, IT): giữ nguyên
  const first = t.split(/\s/)[0];
  return `ngành ${first === first.toUpperCase() && first.length > 1 ? t : t.charAt(0).toLowerCase() + t.slice(1)}`;
};

export function summarize(ok, brandName, nganh = '') {
  const byPrompt = new Map();
  for (const r of ok) {
    if (!byPrompt.has(r.prompt)) byPrompt.set(r.prompt, []);
    byPrompt.get(r.prompt).push(r);
  }
  if (!byPrompt.size) return { status: 'error', finding: '' };
  const prompts = [...byPrompt.entries()];
  const absent = prompts.filter(([, rs]) => rs.every((r) => !r.mentioned));
  const low = prompts.filter(([, rs]) => rs.some((r) => r.mentioned) && rs.every(isWeak));
  const weak = prompts.filter(([, rs]) => rs.some(isWeak));
  const status = absent.length === prompts.length ? 'not_mentioned' : weak.length ? 'partial' : 'mentioned';
  if (!weak.length) return { status, finding: '' };

  const engines = [...new Set(ok.map((r) => r.label))].join(' và ');
  // Thương hiệu được AI nêu nhiều nhất ở các câu yếu
  const freq = new Map();
  for (const [, rs] of weak) for (const r of rs) for (const b of r.brands || []) freq.set(b, (freq.get(b) || 0) + 1);
  const leaders = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([b]) => b);

  const n = prompts.length;
  const counts = [];
  if (absent.length) counts.push(`${brandName} chưa xuất hiện ở ${absent.length} câu`);
  if (low.length) counts.push(`${low.length} câu có nhắc nhưng ở vị trí thấp`);
  if (!counts.length) counts.push(`${brandName} chưa nằm trong nhóm được nhắc đầu tiên ở ${weak.length} câu`);
  // Đoạn mở đầu email (CEO chốt 04/11/2026), chỉ viết khi kết quả kiểm tra thật cho thấy yếu
  const trong = nganh || 'ngành';
  const ve = nganh || 'lĩnh vực của mình';
  const finding =
    `Em biết ${brandName} là một thương hiệu lớn trong ${trong}, nhưng em thấy ở nhiều câu hỏi khách hàng tìm kiếm về ${ve}, ${brandName} đang chưa được ChatGPT hay Google AI nhắc tới nhiều. ` +
    `Em thử hỏi ${engines} ${n} câu: ${counts.join(', ')}` +
    (leaders.length ? `, trong khi ${leaders.join(', ')} được nhắc thường xuyên.` : '.');
  return { status, finding };
}

/** Giữ tương thích: chỉ câu bằng chứng */
export const buildFinding = (ok, brandName) => summarize(ok, brandName).finding;

// Kiểm tra hàng loạt người nhận của 1 chiến dịch, chạy nền, lần lượt từng người
export const checkJobs = new Map();
export function startCampaignCheck(campaignId, { recheck = false } = {}) {
  if (!activeEngines().length) throw new Error('Chưa có OPENAI_API_KEY hoặc GEMINI_API_KEY trong .env');
  const running = checkJobs.get(campaignId);
  if (running?.running) return running;
  const contacts = q.all(
    `SELECT c.id, c.email FROM enrollments e JOIN contacts c ON c.id=e.contact_id
     WHERE e.campaign_id=? AND e.status='active' AND c.status='active' ${recheck ? '' : 'AND c.ai_checked_at IS NULL'}`,
    campaignId
  );
  const job = { running: true, total: contacts.length, done: 0, errors: [] };
  checkJobs.set(campaignId, job);
  (async () => {
    for (const c of contacts) {
      try {
        await checkContact(c.id);
      } catch (err) {
        job.errors.push(`${c.email}: ${err.message}`);
      }
      job.done++;
    }
    job.running = false;
  })();
  return job;
}
