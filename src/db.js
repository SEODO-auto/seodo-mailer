import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'mailer.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS contacts(
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT, company TEXT, title TEXT, website TEXT, industry TEXT, phone TEXT, note TEXT,
  tags TEXT NOT NULL DEFAULT '',
  source TEXT,
  status TEXT NOT NULL DEFAULT 'active',   -- active | replied | unsubscribed | bounced | invalid
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS campaigns(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | running | paused | done
  steps TEXT NOT NULL DEFAULT '[]',       -- [{subject, body, delay_days}]
  track_opens INTEGER NOT NULL DEFAULT 1,
  track_clicks INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS enrollments(
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active',  -- active | finished | replied | bounced | unsubscribed | failed
  next_step INTEGER NOT NULL DEFAULT 0,
  next_at TEXT,
  thread_msgid TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(campaign_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_enr_due ON enrollments(status, next_at);

CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'campaign',  -- campaign | test | seed | notify
  campaign_id INTEGER, contact_id INTEGER, step INTEGER,
  to_email TEXT NOT NULL,
  subject TEXT,
  message_id TEXT,
  status TEXT NOT NULL,                   -- sent | failed | bounced
  error TEXT,
  sent_at TEXT NOT NULL,
  opens INTEGER NOT NULL DEFAULT 0, first_open_at TEXT,
  clicks INTEGER NOT NULL DEFAULT 0, first_click_at TEXT,
  replied_at TEXT, bounced_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_msg_msgid ON messages(message_id);
CREATE INDEX IF NOT EXISTS idx_msg_sent ON messages(sent_at);
CREATE INDEX IF NOT EXISTS idx_msg_contact ON messages(contact_id);

CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY,
  message_row INTEGER, campaign_id INTEGER, contact_id INTEGER,
  type TEXT NOT NULL,                     -- open | click | reply | bounce | unsubscribe
  bot INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS replies(
  id INTEGER PRIMARY KEY,
  message_row INTEGER, campaign_id INTEGER, contact_id INTEGER,
  from_email TEXT, from_name TEXT, subject TEXT, snippet TEXT, rfc_msgid TEXT,
  is_auto INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS placement_tests(
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER, step INTEGER, subject TEXT,
  status TEXT NOT NULL DEFAULT 'sent',    -- sent | done
  created_at TEXT NOT NULL,
  checked_at TEXT
);

CREATE TABLE IF NOT EXISTS placement_results(
  id INTEGER PRIMARY KEY,
  test_id INTEGER NOT NULL REFERENCES placement_tests(id) ON DELETE CASCADE,
  seed TEXT NOT NULL, provider TEXT, message_id TEXT,
  result TEXT NOT NULL DEFAULT 'pending', -- pending | inbox | promotions | other_tab | spam | missing | error
  folder TEXT, detail TEXT, checked_at TEXT
);

CREATE TABLE IF NOT EXISTS ai_checks(
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  engine TEXT NOT NULL,                   -- chatgpt | gemini
  model TEXT, prompt TEXT NOT NULL,
  mentioned INTEGER,                      -- 1 có nhắc tên, 0 không, NULL lỗi
  brands TEXT,                            -- JSON: thương hiệu được nhắc trong câu trả lời
  answer TEXT, sources TEXT, error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checks_contact ON ai_checks(contact_id);

CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);

-- Hộp thư gửi thêm (hộp thư chính nằm trong .env). pass = mật khẩu ứng dụng Google
CREATE TABLE IF NOT EXISTS senders(
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  pass TEXT NOT NULL,
  daily INTEGER NOT NULL DEFAULT 30,
  hourly INTEGER NOT NULL DEFAULT 10,
  ramp TEXT,                -- JSON tăng dần theo tuần, vd [30,50,80]
  start_date TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
`);

// Bổ sung cột cho dữ liệu cũ (CREATE TABLE IF NOT EXISTS không tự thêm cột mới)
const addColumns = (table, cols) => {
  const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [name, type] of Object.entries(cols)) {
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
};
addColumns('contacts', {
  email_type: 'TEXT',   // Marketing / PR - Báo chí / Mua hàng - Cung ứng / Hợp tác...
  context: 'TEXT',      // Bối cảnh tìm thấy (gói thầu, bài đăng)
  posted_at: 'TEXT',    // Ngày đăng gói thầu/bài
  source_url: 'TEXT',   // Link nguồn
  fit: 'TEXT',          // Mức phù hợp A/B/C
  greeting: 'TEXT',     // Lời chào do AI viết, vd "Chào chị Hiền,"
  brand: 'TEXT',        // Tên thương hiệu ngắn, vd SeABank
  ai_subject: 'TEXT',   // Tiêu đề do AI viết
  opener: 'TEXT',       // Đoạn mở đầu do AI viết theo bối cảnh
  prompts: 'TEXT',      // 2 câu khách của doanh nghiệp hay hỏi ChatGPT/Google AI (AI viết)
  ai_finding: 'TEXT',   // Kết quả kiểm tra AI THẬT (người/AI Agent kiểm tra rồi nhập), có thì email dùng thay câu mặc định
  ai_at: 'TEXT',
  check_prompts: 'TEXT',  // Các câu hỏi dùng để kiểm tra AI, mỗi dòng 1 câu (AI viết 5 câu)
  ai_finding_src: 'TEXT', // check = phần mềm tự kiểm tra, manual = người nhập
  ai_check_status: 'TEXT', // not_mentioned | partial | mentioned | error
  ai_checked_at: 'TEXT',
});
addColumns('ai_checks', { rank: 'INTEGER', total: 'INTEGER' }); // vị trí của khách / số thương hiệu AI nêu
addColumns('messages', { html: 'TEXT', text: 'TEXT', sender: 'TEXT' }); // sender: hộp thư đã gửi (trống = hộp thư chính)
addColumns('enrollments', { sender: 'TEXT' }); // hộp thư gửi email đầu; email nhắc lại đi từ đúng hộp này // nội dung đúng như đã gửi, để xem lại ở tab Đã gửi
addColumns('campaigns', {
  sender_email: 'TEXT',   // hộp thư gửi riêng của chiến dịch (trống = chia đều cho các hộp thư đang bật)
  from_name: 'TEXT',      // tên người gửi riêng của chiến dịch (trống = tên chung của hộp thư)
  ai_brief: 'TEXT',
  design: 'TEXT',
  schedule: 'TEXT',       // JSON lịch gửi: {start_date, days[1..7], start 'HH:MM', end 'HH:MM', daily}         // JSON giao diện email đầu: {layout, headline, cta_text, cta_url, section_title, section_sub, cards, stats}
});

const clean = (args) => args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
const cache = new Map();
const stmt = (sql) => {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
};

export const q = {
  get: (sql, ...a) => stmt(sql).get(...clean(a)),
  all: (sql, ...a) => stmt(sql).all(...clean(a)),
  run: (sql, ...a) => stmt(sql).run(...clean(a)),
};

export const now = () => new Date().toISOString();

export const kv = {
  get: (k) => q.get('SELECT v FROM kv WHERE k=?', k)?.v ?? null,
  set: (k, v) => q.run('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v)),
};

/**
 * Khoá dùng chung giữa các tiến trình (hosting cPanel có thể chạy 2 bản app cùng lúc):
 * chỉ tiến trình đang giữ khoá được gửi thư và đọc hộp thư, tránh gửi trùng.
 */
const ME = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
export function holdLock(name, ttlMs = 60_000) {
  try {
    db.exec('BEGIN IMMEDIATE');
    const cur = kv.get(`lock:${name}`);
    const [owner, at] = (cur || '').split('|');
    const ok = !cur || owner === ME || Date.now() - Number(at) > ttlMs;
    if (ok) kv.set(`lock:${name}`, `${ME}|${Date.now()}`);
    db.exec('COMMIT');
    return ok;
  } catch {
    try { db.exec('ROLLBACK'); } catch {}
    return false;
  }
}

// Trả khoá khi tiến trình bị tắt (cập nhật / hosting thu hồi) để bản khác tiếp quản ngay
export function releaseLocks() {
  try {
    for (const r of q.all(`SELECT k, v FROM kv WHERE k LIKE 'lock:%'`)) {
      if ((r.v || '').startsWith(`${ME}|`)) q.run('DELETE FROM kv WHERE k=?', r.k);
    }
  } catch {}
}
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { releaseLocks(); process.exit(0); });

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Độ lệch múi giờ (phút) để SQLite nhóm theo ngày địa phương
export const tzOffset = () => `${-new Date().getTimezoneOffset()} minutes`;
