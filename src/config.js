import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const e = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const flag = (v) => v === '1' || v === 'true' || v === 'yes';
// Mật khẩu ứng dụng Google hiển thị dạng "abcd efgh ijkl mnop": bỏ dấu cách khi dán vào
const appPass = (v) => (v || '').replace(/\s+/g, '');

// Mọi mốc giờ (khung gửi, "hôm nay") tính theo múi giờ này
process.env.TZ = e.APP_TZ || 'Asia/Ho_Chi_Minh';

const port = num(e.PORT, 3900);
const fromEmail = e.FROM_EMAIL || 'ceo@seodo.vn';
const publicUrl = (e.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');

export const config = {
  port,
  publicUrl,
  // Link theo dõi mở/click/huỷ chỉ hoạt động khi người nhận truy cập được PUBLIC_URL
  trackingReachable: !/localhost|127\.0\.0\.1/.test(publicUrl),
  adminUser: e.ADMIN_USER || 'admin',
  adminPass: e.ADMIN_PASS || '',
  apiKey: e.API_KEY || '',
  dryRun: flag(e.DRY_RUN),
  from: { name: e.FROM_NAME || 'SEODO', email: fromEmail, domain: fromEmail.split('@')[1] },
  smtp: {
    host: e.SMTP_HOST || 'smtp.gmail.com',
    port: num(e.SMTP_PORT, 465),
    user: e.SMTP_USER || fromEmail,
    pass: appPass(e.SMTP_PASS),
  },
  imap: {
    host: e.IMAP_HOST || 'imap.gmail.com',
    port: num(e.IMAP_PORT, 993),
    user: e.IMAP_USER || e.SMTP_USER || fromEmail,
    pass: appPass(e.IMAP_PASS || e.SMTP_PASS),
  },
  limits: {
    daily: num(e.DAILY_LIMIT, 40),
    hourly: num(e.HOURLY_LIMIT, 12),
    minDelay: num(e.MIN_DELAY_SEC, 60),
    maxDelay: num(e.MAX_DELAY_SEC, 180),
  },
  window: {
    start: e.SEND_START || '08:30',
    end: e.SEND_END || '17:00',
    // 1 = thứ Hai ... 7 = Chủ nhật
    days: (e.SEND_DAYS || '1,2,3,4,5').split(',').map((s) => Number(s.trim())).filter(Boolean),
  },
  inboxPollMin: num(e.INBOX_POLL_MIN, 3),
  notify: {
    telegramToken: e.TELEGRAM_BOT_TOKEN || '',
    telegramChat: e.TELEGRAM_CHAT_ID || '',
    email: e.NOTIFY_EMAIL || '',
  },
  subjectPrefix: e.SUBJECT_PREFIX || '',
  footer: {
    company: e.COMPANY_NAME || 'Công ty TNHH Truyền thông SEODO',
    address: e.COMPANY_ADDRESS || '',
    tagline: e.TAGLINE || 'Search Growth Partner, since 2016',
    website: e.WEBSITE || 'seodo.vn',
    hotline: e.HOTLINE || '0332.870.123',
    // Email hiện ở chân thư; mặc định là email gửi đi để khách trả lời đúng hộp thư phần mềm đang đọc
    email: e.FOOTER_EMAIL || fromEmail,
  },
  dkimSelector: e.DKIM_SELECTOR || 'google',
  seedsFile: path.join(ROOT, 'seeds.json'),
  dataDir: e.DATA_DIR || path.join(ROOT, 'data'),
  // AI viết lời chào / tiêu đề / đoạn mở đầu riêng cho từng người nhận
  ai: {
    apiKey: e.ANTHROPIC_API_KEY || '',
    model: e.AI_MODEL || 'claude-opus-5-5',
  },
  // Kiểm tra AI có nhắc tên khách: hỏi thật ChatGPT (OpenAI, có tìm web) và Gemini (Google, có Google Search)
  check: {
    openaiKey: e.OPENAI_API_KEY || '',
    openaiModel: e.OPENAI_MODEL || 'gpt-5.5',
    geminiKey: e.GEMINI_API_KEY || '',
    geminiModel: e.GEMINI_MODEL || 'gemini-2.5-flash',
  },
};
