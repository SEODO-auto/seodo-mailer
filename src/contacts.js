import { Resolver } from 'node:dns/promises';
import { q, now } from './db.js';

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
export const FIELDS = [
  'name', 'company', 'title', 'website', 'industry', 'phone', 'note',
  'email_type', 'context', 'posted_at', 'source_url', 'fit',
  // AI Agent có thể tự viết sẵn lời chào / tiêu đề / đoạn mở đầu và gửi kèm
  'greeting', 'brand', 'ai_subject', 'opener', 'prompts', 'check_prompts', 'ai_finding',
];

const resolver = new Resolver({ timeout: 4000, tries: 2 });
const mxCache = new Map();

// Tên miền không có MX lẫn A thì email chắc chắn không nhận được -> loại trước để giảm bounce
export async function domainAcceptsMail(domain) {
  if (mxCache.has(domain)) return mxCache.get(domain);
  let ok;
  try {
    ok = (await resolver.resolveMx(domain)).length > 0;
  } catch (err) {
    if (err.code === 'ENOTFOUND' || err.code === 'ENODATA') {
      try {
        ok = (await resolver.resolve4(domain)).length > 0;
      } catch {
        ok = false;
      }
    } else ok = true; // lỗi mạng tạm thời: không loại oan
  }
  mxCache.set(domain, ok);
  return ok;
}

const mergeTags = (a, b) =>
  [...new Set([...String(a || '').split(','), ...String(b || '').split(',')].map((t) => t.trim()).filter(Boolean))].join(',');

/**
 * Nhập danh sách liên hệ (từ API AI Agent hoặc CSV). Trùng email thì bổ sung thông tin còn thiếu.
 * campaignId: tự thêm liên hệ hợp lệ vào chiến dịch.
 */
export async function ingestContacts(items, { tags = '', source = '', campaignId = null } = {}) {
  const result = { received: items.length, inserted: 0, updated: 0, invalid: [], enrolled: 0 };
  const rows = [];
  const seen = new Set();
  for (const it of items) {
    const email = String(it?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      result.invalid.push({ email, reason: 'Sai định dạng email' });
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    const fit = String(it.fit || '').trim().charAt(0).toUpperCase();
    rows.push({ ...it, fit: /[ABC]/.test(fit) ? fit : it.fit, email, domain: email.split('@')[1] });
  }

  const domains = [...new Set(rows.map((r) => r.domain))];
  for (let i = 0; i < domains.length; i += 20) {
    await Promise.all(domains.slice(i, i + 20).map(domainAcceptsMail));
  }

  const campaign = campaignId ? q.get('SELECT id FROM campaigns WHERE id=?', campaignId) : null;
  const ts = now();
  for (const r of rows) {
    const mxOk = mxCache.get(r.domain);
    const rowTags = mergeTags(tags, r.tags);
    const existing = q.get('SELECT * FROM contacts WHERE email=?', r.email);
    let id;
    if (existing) {
      const vals = FIELDS.map((f) => (r[f] != null && String(r[f]).trim()) || existing[f]);
      q.run(
        `UPDATE contacts SET ${FIELDS.map((f) => `${f}=?`).join(',')}, tags=?, updated_at=? WHERE id=?`,
        ...vals, mergeTags(existing.tags, rowTags), ts, existing.id
      );
      id = existing.id;
      result.updated++;
    } else {
      const status = mxOk ? 'active' : 'invalid';
      const info = q.run(
        `INSERT INTO contacts(email,${FIELDS.join(',')},tags,source,status,created_at,updated_at)
         VALUES(?,${FIELDS.map(() => '?').join(',')},?,?,?,?,?)`,
        r.email, ...FIELDS.map((f) => (r[f] != null ? String(r[f]).trim() : null)), rowTags, r.source || source, status, ts, ts
      );
      id = Number(info.lastInsertRowid);
      result.inserted++;
      if (!mxOk) result.invalid.push({ email: r.email, reason: 'Tên miền không nhận email (không có MX)' });
    }
    if (campaign) result.enrolled += enroll(campaign.id, [id]);
  }
  return result;
}

// Thêm liên hệ vào chiến dịch; bỏ qua người không còn active hoặc đang nằm trong chiến dịch khác đang chạy
export function enroll(campaignId, contactIds) {
  let n = 0;
  const ts = now();
  for (const id of contactIds) {
    const busy = q.get(
      `SELECT 1 FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id
       WHERE e.contact_id=? AND e.status='active' AND c.status IN ('running','paused','draft') AND e.campaign_id<>?`,
      id, campaignId
    );
    if (busy) continue;
    const info = q.run(
      `INSERT OR IGNORE INTO enrollments(campaign_id,contact_id,next_at,created_at)
       SELECT ?,id,?,? FROM contacts WHERE id=? AND status='active'`,
      campaignId, ts, ts, id
    );
    n += Number(info.changes);
  }
  return n;
}

// Đổi trạng thái liên hệ và dừng mọi chuỗi email đang chạy với họ
export function setContactStatus(contactId, status) {
  q.run('UPDATE contacts SET status=?, updated_at=? WHERE id=?', status, now(), contactId);
  if (status !== 'active') {
    q.run(`UPDATE enrollments SET status=? WHERE contact_id=? AND status='active'`, status, contactId);
  }
}

// CSV đơn giản: hỗ trợ dấu phẩy/chấm phẩy, ngoặc kép, cột tiếng Việt
export function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0];
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }

  const norm = (h) =>
    h.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_');
  const alias = {
    email: 'email', e_mail: 'email', mail: 'email',
    name: 'name', ten: 'name', ho_ten: 'name', ho_va_ten: 'name', nguoi_lien_he: 'name', full_name: 'name',
    nguoi_lien_he_bo_phan: 'name', bo_phan: 'name',
    company: 'company', cong_ty: 'company', doanh_nghiep: 'company', ten_cong_ty: 'company', ten_doanh_nghiep: 'company',
    loai_email: 'email_type', email_type: 'email_type',
    link_nguon: 'source_url', nguon: 'source_url', source_url: 'source_url',
    context: 'context', fit: 'fit', posted_at: 'posted_at',
    prompts: 'prompts', cau_hoi_ai: 'prompts', ai_finding: 'ai_finding', ket_qua_kiem_tra_ai: 'ai_finding', ket_qua_ai: 'ai_finding',
    greeting: 'greeting', loi_chao: 'greeting', ai_subject: 'ai_subject', opener: 'opener', mo_dau: 'opener',
    title: 'title', chuc_vu: 'title', vi_tri: 'title', position: 'title',
    website: 'website', web: 'website',
    industry: 'industry', nganh: 'industry', linh_vuc: 'industry', nganh_nghe: 'industry',
    phone: 'phone', sdt: 'phone', so_dien_thoai: 'phone', dien_thoai: 'phone',
    note: 'note', ghi_chu: 'note', tags: 'tags', tag: 'tags', nhan: 'tags',
  };
  // Tiêu đề cột dài kiểu "Bối cảnh tìm thấy (gói thầu/bài đăng)" khớp theo phần đầu
  const prefix = [['boi_canh', 'context'], ['ngay_dang', 'posted_at'], ['muc_phu_hop', 'fit'], ['link_nguon', 'source_url'], ['ket_qua_kiem_tra', 'ai_finding'], ['cau_hoi_ai', 'prompts']];
  const header = (rows.shift() || []).map((h) => {
    const n = norm(h).replace(/^_+|_+$/g, '');
    return alias[n] || prefix.find(([p]) => n.startsWith(p))?.[1] || null;
  });
  return rows
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] || '').trim()]).filter(([h]) => h)));
}
