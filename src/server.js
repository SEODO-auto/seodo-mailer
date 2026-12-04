import crypto from 'node:crypto';
import fs from 'node:fs';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import path from 'node:path';
import express from 'express';
import { config, ROOT } from './config.js';
import { q, now, tx, kv } from './db.js';
import { buildMessage, sendRaw, newToken, messageIdFor, signUrl, verifySmtp } from './mailer.js';
import { ingestContacts, enroll, setContactStatus, parseCsv } from './contacts.js';
import { startWorker, sendStatus, getLimits, scheduleOf } from './worker.js';
import { listSenders, findSender, senderDaily, sentBy, pausedUntil } from './senders.js';
import { startInboxPoller, pollInbox, inboxState, sharedInboxState } from './inbox.js';
import { runPlacementTest, checkPlacement, placementReport, publicSeeds, domainHealth } from './placement.js';
import { overview, dailyReport } from './stats.js';
import { notify } from './notify.js';
import { aiEnabled, writeIntro, usesAi, needsAi, startCampaignWriting, aiJobs } from './ai.js';
import { FIELDS } from './contacts.js';
import { checkContact, startCampaignCheck, checkJobs, activeEngines } from './aicheck.js';

const app = express();
app.set('trust proxy', true);
// Bắt trình duyệt luôn dùng https (tránh lộ mật khẩu qua http)
app.use((req, res, next) => { if (config.trackingReachable) res.set('Strict-Transport-Security', 'max-age=31536000'); next(); });
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: false }));

const safeEq = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Điểm đánh thức cho cron trên hosting (giữ app chạy để gửi thư và đọc hộp thư đúng giờ)
app.get('/healthz', (req, res) => res.type('text').send('ok'));

/* ---------------- Theo dõi: mở / click / huỷ (công khai) ---------------- */

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const SCANNER_UA = /bot|crawler|spider|scanner|barracuda|proofpoint|mimecast|safelinks|python|curl|wget|headless/i;

// Mã bot trong bảng events: 0 = người thật (được tính), 1 = máy quét (20 giây đầu / tên máy quét),
// 2 = trùng lượt trong 60 giây, 3 = sát giờ máy quét bấm link bẫy, 4 = click trong 2 phút đầu khi chưa có lượt mở thật
const SCAN_WINDOW = 5 * 60e3;

// Tính lại số mở/click của 1 email từ các lượt được tính
export function recountMessage(id) {
  const r = q.get(`SELECT
      SUM(type='open') opens, SUM(type='click') clicks,
      MIN(CASE WHEN type='click' THEN at END) first_click,
      MIN(at) first_any
    FROM events WHERE message_row=? AND bot=0 AND type IN ('open','click')`, id);
  q.run(`UPDATE messages SET opens=?, clicks=?, first_open_at=?, first_click_at=? WHERE id=?`,
    r.opens || 0, r.clicks || 0, r.first_any || null, r.first_click || null, id);
}

function track(token, type, req, detail = '') {
  const m = q.get(`SELECT * FROM messages WHERE token=?`, token);
  if (!m || m.kind !== 'campaign') return m;
  const ua = req.get('user-agent') || '';
  const at = Date.now();
  const secs = (at - Date.parse(m.sent_at)) / 1000;
  // Bộ quét bảo mật của doanh nghiệp hay mở/click ngay khi thư vừa tới -> không tính
  let bot = secs < 20 || (SCANNER_UA.test(ua) && !/GoogleImageProxy/i.test(ua)) ? 1 : 0;
  // Ứng dụng Mail (nhất là iPhone) hay tải ảnh 2 lần cho 1 lần mở: cùng máy, cùng loại, trong 60 giây thì coi là trùng (bot=2), không cộng thêm
  if (!bot && q.get(`SELECT 1 FROM events WHERE message_row=? AND type=? AND bot=0 AND at>=? AND json_extract(detail,'$.ip')=? AND json_extract(detail,'$.ua')=?`,
    m.id, type, new Date(at - 60e3).toISOString(), req.ip, ua.slice(0, 200))) bot = 2;
  // Máy quét vừa bấm link bẫy của email này -> lượt sát giờ đó cũng là máy quét
  if (!bot && q.get(`SELECT 1 FROM events WHERE message_row=? AND type='trap' AND at>=?`, m.id, new Date(at - SCAN_WINDOW).toISOString())) bot = 3;
  // Máy quét link của ngân hàng/doanh nghiệp bấm ngay khi thư tới, trước cả khi người nhận mở thư
  if (!bot && type === 'click' && secs < 120 && !q.get(`SELECT 1 FROM events WHERE message_row=? AND type='open' AND bot=0`, m.id)) bot = 4;
  q.run(
    `INSERT INTO events(message_row,campaign_id,contact_id,type,bot,detail,at) VALUES(?,?,?,?,?,?,?)`,
    m.id, m.campaign_id, m.contact_id, type, bot, JSON.stringify({ ua: ua.slice(0, 200), ip: req.ip, url: detail }), new Date(at).toISOString()
  );
  if (!bot && type === 'open') q.run(`UPDATE messages SET opens=opens+1, first_open_at=COALESCE(first_open_at,?) WHERE id=?`, now(), m.id);
  if (!bot && type === 'click')
    q.run(
      `UPDATE messages SET clicks=clicks+1, first_click_at=COALESCE(first_click_at,?), first_open_at=COALESCE(first_open_at,?) WHERE id=?`,
      now(), now(), m.id
    );
  return m;
}

// Link bẫy ẩn trong email: người không thấy nên không bấm. Lượt vào đây là máy quét,
// các lượt click (và lượt mở cùng IP) trong 5 phút trước đó cũng của máy quét -> bỏ, tính lại email
app.get('/h/:token', (req, res) => {
  try {
    const m = q.get(`SELECT * FROM messages WHERE token=?`, req.params.token);
    if (m?.kind === 'campaign') {
      const at = Date.now(), since = new Date(at - SCAN_WINDOW).toISOString();
      q.run(`INSERT INTO events(message_row,campaign_id,contact_id,type,bot,detail,at) VALUES(?,?,?,'trap',1,?,?)`,
        m.id, m.campaign_id, m.contact_id, JSON.stringify({ ua: (req.get('user-agent') || '').slice(0, 200), ip: req.ip }), new Date(at).toISOString());
      q.run(`UPDATE events SET bot=3 WHERE message_row=? AND bot=0 AND at>=? AND (type='click' OR (type='open' AND json_extract(detail,'$.ip')=?))`, m.id, since, req.ip);
      recountMessage(m.id);
    }
  } catch (e) { console.error(e); }
  res.type('text').send('ok');
});

app.get('/o/:token.gif', (req, res) => {
  try { track(req.params.token, 'open', req); } catch (e) { console.error(e); }
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private' }).end(GIF);
});

app.get('/c/:token', (req, res) => {
  const url = String(req.query.u || '');
  if (!/^https?:\/\//.test(url) || !safeEq(signUrl(req.params.token, url), req.query.s || '')) return res.status(400).end('Link không hợp lệ');
  try { track(req.params.token, 'click', req, url); } catch (e) { console.error(e); }
  res.redirect(302, url);
});

const page = (title, body) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>body{font-family:Arial,sans-serif;background:#F5F6F8;color:#0A0D14;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
.b{background:#fff;max-width:440px;padding:32px;border-radius:12px;text-align:center}button{background:#E22E2D;color:#fff;border:0;padding:12px 22px;border-radius:8px;font-size:15px;cursor:pointer}</style></head>
<body><div class="b">${body}</div></body></html>`;

// GET chỉ hiển thị nút xác nhận để bộ quét link tự động không huỷ nhầm; POST mới huỷ (dùng chung cho one-click của Gmail)
app.get('/u/:token', (req, res) => {
  res.send(page('Huỷ nhận email', `<h2>Huỷ nhận email</h2><p>Bạn sẽ không nhận thêm email từ ${config.footer.company}.</p>
  <form method="post"><button type="submit">Xác nhận huỷ</button></form>`));
});
app.post('/u/:token', (req, res) => {
  const m = q.get(`SELECT * FROM messages WHERE token=?`, req.params.token);
  if (m?.contact_id) {
    const c = q.get('SELECT status FROM contacts WHERE id=?', m.contact_id);
    if (c && c.status !== 'unsubscribed') {
      setContactStatus(m.contact_id, 'unsubscribed');
      q.run(`INSERT INTO events(message_row,campaign_id,contact_id,type,detail,at) VALUES(?,?,?,'unsubscribe','link',?)`, m.id, m.campaign_id, m.contact_id, now());
    }
  }
  res.send(page('Đã huỷ', `<h2>Đã huỷ thành công</h2><p>Chúng tôi sẽ không gửi thêm email cho bạn. Xin lỗi vì đã làm phiền.</p>`));
});

/* ---------------- API cho AI Agent (API key) ---------------- */

const apiAuth = (req, res, next) => {
  const key = req.get('x-api-key') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!config.apiKey) return res.status(503).json({ error: 'Chưa cấu hình API_KEY trong .env' });
  if (!safeEq(key, config.apiKey)) return res.status(401).json({ error: 'Sai API key' });
  next();
};

app.post('/api/v1/contacts', apiAuth, async (req, res) => {
  const b = req.body;
  const items = Array.isArray(b) ? b : Array.isArray(b?.contacts) ? b.contacts : b?.email ? [b] : null;
  if (!items) return res.status(400).json({ error: 'Gửi {contacts:[{email,name,company,...}]} hoặc mảng liên hệ' });
  if (items.length > 5000) return res.status(413).json({ error: 'Tối đa 5000 liên hệ mỗi lần' });
  const r = await ingestContacts(items, { tags: b.tags || '', source: b.source || 'ai-agent', campaignId: b.campaign_id || null });
  res.json(r);
});
app.get('/api/v1/campaigns', apiAuth, (req, res) => {
  res.json(q.all(`SELECT id,name,status FROM campaigns ORDER BY id DESC`));
});
app.get('/api/v1/stats', apiAuth, (req, res) => res.json(overview().total));

/* ---------------- Trang quản trị (Basic Auth) ---------------- */

const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
app.use((req, res, next) => {
  if (!config.adminPass) {
    if (isLocal(req) && !req.get('x-forwarded-for')) return next();
    return res.status(403).end('Đặt ADMIN_PASS trong .env để truy cập từ xa');
  }
  const [u, p] = Buffer.from((req.get('authorization') || '').split(' ')[1] || '', 'base64').toString().split(/:(.*)/s);
  if (safeEq(u || '', config.adminUser) && safeEq(p || '', config.adminPass)) return next();
  res.set('WWW-Authenticate', 'Basic realm="SEODO Mailer", charset="UTF-8"').status(401).end('Cần đăng nhập');
});
// Hosting (LiteSpeed) tự phục vụ app.js/style.css không qua app nên trình duyệt giữ bản cũ:
// gắn ?v=<giờ sửa file> vào trang chính để mỗi lần cập nhật giao diện trình duyệt tải bản mới
app.get(['/', '/index.html'], (req, res) => {
  const pub = path.join(ROOT, 'public');
  const v = (f) => Math.floor(fs.statSync(path.join(pub, f)).mtimeMs);
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8')
    .replace('src="app.js"', `src="app.js?v=${v('app.js')}"`)
    .replace('href="style.css"', `href="style.css?v=${v('style.css')}"`);
  res.set('Cache-Control', 'no-cache').type('html').send(html);
});
// no-cache: trình duyệt luôn hỏi lại bản mới sau mỗi lần cập nhật giao diện
app.use(express.static(path.join(ROOT, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

const A = express.Router();
// Bọc cả lỗi ném đồng bộ để giao diện luôn nhận JSON {error}
const wrap = (fn) => (req, res) => Promise.resolve().then(() => fn(req, res)).catch((e) => res.status(400).json({ error: e.message }));

A.get('/overview', wrap(async (req, res) => {
  res.json({ ...overview(), sending: sendStatus(), inbox: sharedInboxState(), placement: placementReport().slice(0, 3) });
}));

A.get('/report/daily', wrap((req, res) => res.json(dailyReport({ days: req.query.days, from: req.query.from, to: req.query.to }))));

A.get('/health', wrap(async (req, res) => {
  res.json({
    domain: await domainHealth(),
    config: {
      from: `${config.from.name} <${config.from.email}>`,
      dryRun: config.dryRun,
      smtp: `${config.smtp.host}:${config.smtp.port} (${config.smtp.user})${config.smtp.pass ? '' : ' - CHƯA CÓ MẬT KHẨU'}`,
      imap: `${config.imap.host}:${config.imap.port}${config.imap.pass ? '' : ' - CHƯA CÓ MẬT KHẨU'}`,
      publicUrl: config.publicUrl,
      trackingReachable: config.trackingReachable,
      limits: getLimits(),
      window: config.window,
      subjectPrefix: config.subjectPrefix,
      telegram: !!(config.notify.telegramToken && config.notify.telegramChat),
      ai: aiEnabled() ? config.ai.model : '',
      checkEngines: activeEngines().map((e) => `${e.label} (${e.model()})`),
      notifyEmail: config.notify.email,
      apiKey: config.apiKey,
      apiUrl: `${config.publicUrl}/api/v1/contacts`,
      seeds: publicSeeds(),
    },
  });
}));
A.post('/health/smtp', wrap(async (req, res) => res.json(await verifySmtp())));

// Giới hạn chung của hộp thư gửi (bảo vệ hộp thư dù chạy nhiều chiến dịch), lưu DB, áp dụng ngay
A.get('/settings/limits', wrap((req, res) => res.json(getLimits())));
A.post('/settings/limits', wrap((req, res) => {
  const n = (k) => Number(req.body[k]);
  const lim = { daily: n('daily'), hourly: n('hourly'), minDelay: n('minDelay'), maxDelay: n('maxDelay') };
  if (!(lim.daily >= 1 && lim.daily <= 2000)) throw new Error('Email/ngày phải từ 1 đến 2000');
  if (!(lim.hourly >= 1 && lim.hourly <= 500)) throw new Error('Email/giờ phải từ 1 đến 500');
  if (!(lim.minDelay >= 10 && lim.maxDelay >= lim.minDelay && lim.maxDelay <= 3600)) throw new Error('Khoảng cách giữa 2 email: tối thiểu 10 giây, "đến" phải lớn hơn hoặc bằng "từ"');
  kv.set('limits', JSON.stringify(lim));
  res.json({ ok: true, limits: getLimits() });
}));

// Thử đăng nhập gửi (SMTP) và đọc (IMAP) bằng mật khẩu ứng dụng trước khi lưu
const cleanLogin = (body) => {
  const email = String(body.email || '').trim().toLowerCase();
  const pass = String(body.pass || '').replace(/\s+/g, '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Email không hợp lệ');
  if (pass.length !== 16) throw new Error(`Mật khẩu ứng dụng Google có 16 ký tự (đang nhập ${pass.length})`);
  return { email, pass };
};
async function verifyLogin(email, pass) {
  const result = { smtp: null, imap: null };
  try {
    await nodemailer.createTransport({ host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465, auth: { user: email, pass } }).verify();
    result.smtp = 'ok';
  } catch (e) { result.smtp = e.response || e.message; }
  const imap = new ImapFlow({ host: config.imap.host, port: config.imap.port, secure: true, auth: { user: email, pass }, logger: false });
  try { await imap.connect(); await imap.logout(); result.imap = 'ok'; } catch (e) { result.imap = e.responseText || e.message; imap.close(); }
  return { ok: result.smtp === 'ok' && result.imap === 'ok', ...result };
}

// Hộp thư gửi thêm (ngoài hộp chính trong .env): danh sách, thêm, sửa giới hạn, tắt/xoá
const senderLimits = (b) => {
  const daily = Number(b.daily), hourly = Number(b.hourly);
  if (!(daily >= 1 && daily <= 2000)) throw new Error('Email/ngày phải từ 1 đến 2000');
  if (!(hourly >= 1 && hourly <= 500)) throw new Error('Email/giờ phải từ 1 đến 500');
  const ramp = (Array.isArray(b.ramp) ? b.ramp : String(b.ramp || '').split(/[,\s]+/)).map(Number).filter((n) => n > 0).slice(0, 12);
  return { daily, hourly, ramp: JSON.stringify(ramp), start_date: /^\d{4}-\d{2}-\d{2}$/.test(b.start_date || '') ? b.start_date : new Date().toLocaleDateString('sv-SE') };
};
A.get('/settings/senders', wrap((req, res) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  res.json(listSenders({ all: true, withPass: false }).map((s) => {
    let inbox = {};
    try { inbox = JSON.parse(kv.get('inbox_state' + (s.primary ? '' : `:${s.email}`)) || '{}'); } catch {}
    return { ...s, user: undefined, sentToday: sentBy(s.email, today.toISOString()), todayCap: senderDaily(s),
      pausedUntil: pausedUntil(s.email) > Date.now() ? new Date(pausedUntil(s.email)).toISOString() : null, inbox };
  }));
}));
A.post('/settings/senders', wrap(async (req, res) => {
  const { email, pass } = cleanLogin(req.body);
  if (listSenders({ all: true }).some((s) => s.email === email)) throw new Error('Hộp thư này đã có trong danh sách');
  const lim = senderLimits(req.body);
  const v = await verifyLogin(email, pass);
  if (!v.ok) return res.json(v);
  q.run(`INSERT INTO senders(email,name,pass,daily,hourly,ramp,start_date,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)`,
    email, String(req.body.name || '').trim() || null, pass, lim.daily, lim.hourly, lim.ramp, lim.start_date, now());
  res.json({ ...v, email });
}));
A.put('/settings/senders/:id', wrap((req, res) => {
  const lim = senderLimits(req.body);
  q.run(`UPDATE senders SET name=?, daily=?, hourly=?, ramp=?, start_date=?, active=? WHERE id=?`,
    String(req.body.name || '').trim() || null, lim.daily, lim.hourly, lim.ramp, lim.start_date, req.body.active === false ? 0 : 1, Number(req.params.id));
  res.json({ ok: true });
}));
A.delete('/settings/senders/:id', wrap((req, res) => {
  q.run(`DELETE FROM senders WHERE id=?`, Number(req.params.id));
  res.json({ ok: true });
}));

// Đổi hộp thư chính ngay trong phần mềm: thử đăng nhập SMTP + IMAP trước, đúng mới ghi vào .env rồi khởi động lại
A.post('/settings/sender', wrap(async (req, res) => {
  const { email, pass } = cleanLogin(req.body);
  const result = await verifyLogin(email, pass);
  if (!result.ok) return res.json(result);

  // Ghi 3 dòng vào .env (giữ nguyên các dòng khác), quyền 600
  const envPath = path.join(ROOT, '.env');
  let env = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const setLine = (k, v) => {
    const re = new RegExp(`^${k}=.*$`, 'm');
    env = re.test(env) ? env.replace(re, `${k}=${v}`) : `${env.trimEnd()}\n${k}=${v}\n`;
  };
  setLine('FROM_EMAIL', email); setLine('SMTP_USER', email); setLine('SMTP_PASS', pass);
  env = env.replace(/^IMAP_(USER|PASS)=.*$/gm, ''); // đọc hộp thư bằng cùng tài khoản
  fs.writeFileSync(envPath, env, { mode: 0o600 });
  // Báo hosting (Passenger) khởi động lại mọi bản app để nạp cấu hình mới
  fs.mkdirSync(path.join(ROOT, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'tmp', 'restart.txt'), String(Date.now()));
  res.json({ ok: true, ...result, email });
  if (req.body.exit !== false) setTimeout(() => process.exit(0), 1500); // chạy ngoài hosting: tự thoát để nạp lại
}));
A.post('/health/inbox', wrap(async (req, res) => res.json({ ...(await pollInbox()), state: inboxState })));
A.post('/health/notify', wrap(async (req, res) => {
  const n = await notify('Thử thông báo từ SEODO Mailer', [['Thời gian', new Date().toLocaleString('vi-VN')]]);
  res.json({ channels: n });
}));

// Liên hệ
A.get('/contacts', wrap((req, res) => {
  const { q: s = '', status = '', tag = '', fit = '', industry = '', campaign = '', page = 1 } = req.query;
  const where = [], args = [];
  if (s) { where.push(`(email LIKE ? OR name LIKE ? OR company LIKE ?)`); args.push(`%${s}%`, `%${s}%`, `%${s}%`); }
  if (fit) { where.push('fit=?'); args.push(fit); }
  if (industry) { where.push('industry=?'); args.push(industry); }
  if (campaign) { where.push('id IN (SELECT contact_id FROM enrollments WHERE campaign_id=?)'); args.push(Number(campaign)); }
  if (status) { where.push('status=?'); args.push(status); }
  if (tag) { where.push(`(','||tags||',') LIKE ?`); args.push(`%,${tag},%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = q.get(`SELECT COUNT(*) n FROM contacts ${w}`, ...args).n;
  const rows = q.all(
    `SELECT c.*, (SELECT MAX(sent_at) FROM messages m WHERE m.contact_id=c.id AND kind='campaign') last_sent,
            (SELECT COUNT(*) FROM replies r WHERE r.contact_id=c.id AND is_auto=0) replies
     FROM contacts c ${w} ORDER BY c.id DESC LIMIT 100 OFFSET ?`,
    ...args, (Number(page) - 1) * 100
  );
  const tags = [...new Set(q.all(`SELECT tags FROM contacts WHERE tags<>''`).flatMap((r) => r.tags.split(',')))].sort();
  // Nhóm "Loại email" theo phần đầu (trước dấu "(") để lọc khi thêm người nhận
  const emailTypes = [...new Set(q.all(`SELECT DISTINCT email_type FROM contacts WHERE email_type<>''`)
    .map((r) => r.email_type.split('(')[0].trim()))].sort();
  const industries = q.all(`SELECT DISTINCT industry FROM contacts WHERE industry<>'' ORDER BY industry`).map((r) => r.industry);
  res.json({ total, rows, tags, emailTypes, industries });
}));
A.post('/contacts/import', wrap(async (req, res) => {
  const items = parseCsv(String(req.body.csv || ''));
  if (!items.length) throw new Error('Không đọc được dòng nào. Dòng đầu phải là tiêu đề cột, có cột email.');
  res.json(await ingestContacts(items, { tags: req.body.tags || '', source: 'csv', campaignId: req.body.campaign_id || null }));
}));
A.post('/contacts/:id/status', wrap((req, res) => {
  if (!['active', 'replied', 'unsubscribed', 'bounced', 'invalid'].includes(req.body.status)) throw new Error('Trạng thái không hợp lệ');
  setContactStatus(Number(req.params.id), req.body.status);
  res.json({ ok: true });
}));
A.get('/contacts/:id', wrap((req, res) => {
  const c = q.get(`SELECT * FROM contacts WHERE id=?`, Number(req.params.id));
  if (!c) throw new Error('Không tìm thấy liên hệ');
  c.campaigns = q.all(`SELECT cp.id, cp.name, e.status, e.next_step, e.last_error FROM enrollments e JOIN campaigns cp ON cp.id=e.campaign_id WHERE e.contact_id=?`, c.id);
  c.messages = q.all(`SELECT subject, status, sent_at, first_open_at, replied_at FROM messages WHERE contact_id=? ORDER BY id DESC LIMIT 20`, c.id);
  c.checks = q.all(`SELECT engine, model, prompt, mentioned, rank, total, brands, answer, sources, error, created_at FROM ai_checks WHERE contact_id=? ORDER BY prompt, engine`, c.id)
    .map((r) => ({ ...r, brands: JSON.parse(r.brands || '[]'), sources: JSON.parse(r.sources || '[]') }));
  res.json(c);
}));
// Sửa tay thông tin hoặc nội dung AI viết trước khi gửi
A.put('/contacts/:id', wrap((req, res) => {
  const keys = FIELDS.filter((f) => f in req.body);
  if (!keys.length) throw new Error('Không có gì để lưu');
  q.run(`UPDATE contacts SET ${keys.map((k) => `${k}=?`).join(',')}, updated_at=? WHERE id=?`,
    ...keys.map((k) => String(req.body[k] ?? '').trim()), now(), Number(req.params.id));
  if ('ai_finding' in req.body) {
    const cur = q.get('SELECT ai_finding, ai_finding_src FROM contacts WHERE id=?', Number(req.params.id));
    // Giữ nhãn "check" nếu không đổi chữ; đổi chữ thì coi là nhập tay
    if (cur && !(cur.ai_finding_src === 'check' && String(req.body.ai_finding).trim() === (cur.ai_finding || ''))) {
      q.run('UPDATE contacts SET ai_finding_src=? WHERE id=?', String(req.body.ai_finding).trim() ? 'manual' : null, Number(req.params.id));
    }
  }
  res.json({ ok: true });
}));
A.post('/contacts/:id/ai', wrap(async (req, res) => {
  if (!aiEnabled()) throw new Error('Chưa khai báo ANTHROPIC_API_KEY trong .env');
  const c = q.get(`SELECT * FROM contacts WHERE id=?`, Number(req.params.id));
  const camp = req.body.campaign_id ? q.get(`SELECT ai_brief FROM campaigns WHERE id=?`, Number(req.body.campaign_id)) : null;
  res.json(await writeIntro(c, camp?.ai_brief || ''));
}));
A.post('/contacts/:id/check', wrap(async (req, res) => res.json(await checkContact(Number(req.params.id)))));
A.delete('/contacts/:id', wrap((req, res) => {
  q.run('DELETE FROM contacts WHERE id=?', Number(req.params.id));
  res.json({ ok: true });
}));

// Chiến dịch
const validSteps = (steps) => {
  if (!Array.isArray(steps) || !steps.length) throw new Error('Cần ít nhất 1 email');
  if (!steps[0].subject?.trim()) throw new Error('Email đầu tiên phải có tiêu đề');
  steps.forEach((s, i) => {
    if (!s.body?.trim()) throw new Error(`Email ${i + 1} chưa có nội dung`);
    // Mẫu có chỗ trống dạng [Tên gói dịch vụ] mà quên điền thì không cho lưu
    const blank = `${s.subject} ${s.body}`.match(/\[[^\]\n]{2,60}\]/);
    if (blank) throw new Error(`Email ${i + 1} còn chỗ trống chưa điền: ${blank[0]}`);
  });
  return JSON.stringify(steps.map((s, i) => ({ subject: s.subject || '', ...(String(s.preview || '').trim() ? { preview: String(s.preview).trim().slice(0, 200) } : {}), body: s.body, delay_days: i ? Math.max(1, Number(s.delay_days) || 3) : 0 })));
};
// Lịch gửi của chiến dịch: kiểm tra hợp lệ trước khi lưu
const validSchedule = (s) => {
  if (!s) return null;
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  const days = (s.days || []).map(Number).filter((d) => d >= 1 && d <= 7);
  if (!days.length) throw new Error('Chọn ít nhất 1 ngày trong tuần để gửi');
  if (!hhmm.test(s.start || '') || !hhmm.test(s.end || '') || s.start >= s.end) throw new Error('Khung giờ gửi không hợp lệ (giờ bắt đầu phải trước giờ kết thúc)');
  if (s.start_date && !/^\d{4}-\d{2}-\d{2}$/.test(s.start_date)) throw new Error('Ngày bắt đầu không hợp lệ');
  const daily = Math.max(0, Math.min(500, Number(s.daily) || 0));
  const ramp = (Array.isArray(s.ramp) ? s.ramp : []).map(Number).filter((n) => n > 0).map((n) => Math.min(500, n)).slice(0, 12);
  if (ramp.length && !s.start_date) throw new Error('Tăng dần theo tuần cần có ngày bắt đầu');
  return JSON.stringify({ start_date: s.start_date || '', days, start: s.start, end: s.end, daily, ramp });
};

// Hộp thư gửi riêng của chiến dịch: rỗng hoặc phải là hộp đang bật
// Nhận một hộp hoặc nhiều hộp (mảng hay chuỗi cách nhau bằng dấu phẩy); lưu thành chuỗi các email cách nhau dấu phẩy
function validSender(v) {
  const list = [...new Set((Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!list.length) return null;
  for (const e of list) if (!findSender(e)) throw new Error(`Hộp thư ${e} không có hoặc đang tắt`);
  return list.join(',');
}

A.get('/campaigns', wrap((req, res) => {
  res.json(q.all(`SELECT * FROM campaigns ORDER BY id DESC`).map((c) => ({
    ...c,
    steps: JSON.parse(c.steps),
    design: c.design ? JSON.parse(c.design) : null,
    schedule: scheduleOf(c.schedule),
    // Số email còn phải gửi (kể cả email nhắc lại) để ước lượng thời gian chạy hết
    remaining: q.get(`SELECT COALESCE(SUM(?-next_step),0) n FROM enrollments e JOIN contacts ct ON ct.id=e.contact_id
      WHERE e.campaign_id=? AND e.status='active' AND ct.status='active'`, JSON.parse(c.steps).length, c.id).n,
    usesAi: usesAi(JSON.parse(c.steps)),
    aiJob: aiJobs.get(c.id) || null,
    checkJob: checkJobs.get(c.id) || null,
    checkStats: q.get(`SELECT SUM(ct.ai_check_status='not_mentioned') none, SUM(ct.ai_check_status='partial') partial,
      SUM(ct.ai_check_status='mentioned') yes, SUM(ct.ai_checked_at IS NULL) todo FROM enrollments e JOIN contacts ct ON ct.id=e.contact_id
      WHERE e.campaign_id=? AND e.status='active'`, c.id),
    aiMissing: q.get(`SELECT COUNT(*) n FROM enrollments e JOIN contacts ct ON ct.id=e.contact_id
      WHERE e.campaign_id=? AND e.status='active' AND (ct.opener IS NULL OR ct.opener='')`, c.id).n,
    counts: q.get(`SELECT COUNT(*) total, SUM(status='active') active, SUM(status='finished') finished, SUM(status='replied') replied,
      SUM(status IN ('bounced','unsubscribed','failed')) stopped FROM enrollments WHERE campaign_id=?`, c.id),
  })));
}));
A.post('/campaigns', wrap((req, res) => {
  const { name, steps, track_opens = true, track_clicks = true, ai_brief = '', design = null, schedule = null, from_name = null, sender_email = null } = req.body;
  if (!name?.trim()) throw new Error('Đặt tên chiến dịch');
  const info = q.run(`INSERT INTO campaigns(name,steps,track_opens,track_clicks,ai_brief,design,schedule,from_name,sender_email,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    name.trim(), validSteps(steps), !!track_opens, !!track_clicks, ai_brief.trim(), design ? JSON.stringify(design) : null, validSchedule(schedule), from_name?.trim() || null, validSender(sender_email), now());
  res.json({ id: Number(info.lastInsertRowid) });
}));
A.put('/campaigns/:id', wrap((req, res) => {
  const { name, steps, track_opens = true, track_clicks = true, ai_brief = '', design = null, schedule = null, from_name, sender_email } = req.body;
  if (!name?.trim()) throw new Error('Đặt tên chiến dịch');
  q.run(`UPDATE campaigns SET name=?, steps=?, track_opens=?, track_clicks=?, ai_brief=?, design=?, schedule=? WHERE id=?`,
    name.trim(), validSteps(steps), !!track_opens, !!track_clicks, ai_brief.trim(), design ? JSON.stringify(design) : null, validSchedule(schedule), Number(req.params.id));
  // Tên người gửi riêng: chỉ đổi khi có gửi trường này (chuỗi rỗng = về tên chung của hộp thư)
  if (from_name !== undefined) q.run(`UPDATE campaigns SET from_name=? WHERE id=?`, String(from_name || '').trim() || null, Number(req.params.id));
  // Hộp thư gửi riêng: chỉ đổi khi có gửi trường này (rỗng = chia đều cho các hộp thư)
  if (sender_email !== undefined) q.run(`UPDATE campaigns SET sender_email=? WHERE id=?`, validSender(sender_email), Number(req.params.id));
  res.json({ ok: true });
}));
A.post('/campaigns/:id/check', wrap((req, res) => {
  res.json(startCampaignCheck(Number(req.params.id), { recheck: !!req.body.recheck }));
}));
A.post('/campaigns/:id/ai-write', wrap((req, res) => {
  res.json(startCampaignWriting(Number(req.params.id), { overwrite: !!req.body.overwrite }));
}));
A.delete('/campaigns/:id', wrap((req, res) => {
  q.run(`DELETE FROM campaigns WHERE id=?`, Number(req.params.id));
  res.json({ ok: true });
}));
A.post('/campaigns/:id/enroll', wrap((req, res) => {
  const id = Number(req.params.id);
  const { mode = 'tag', tag = '', fresh = true, fits = [], emailType = '', perCompany = 1, skipMentioned = false, onlyWeak = false, industry = '' } = req.body;
  const where = [`status='active'`], args = [];
  if (mode === 'tag') { if (!tag) throw new Error('Chọn nhãn'); where.push(`(','||tags||',') LIKE ?`); args.push(`%,${tag},%`); }
  if (fresh) where.push(`id NOT IN (SELECT contact_id FROM messages WHERE kind='campaign' AND contact_id IS NOT NULL)`);
  if (fits.length) { where.push(`fit IN (${fits.map(() => '?').join(',')})`); args.push(...fits); }
  if (emailType) { where.push(`email_type LIKE ?`); args.push(`${emailType}%`); }
  if (skipMentioned) where.push(`COALESCE(ai_check_status,'') <> 'mentioned'`);
  if (onlyWeak) where.push(`ai_check_status IN ('not_mentioned','partial')`);
  if (industry) { where.push('industry=?'); args.push(industry); }
  const rows = q.all(`SELECT id, company, email FROM contacts WHERE ${where.join(' AND ')} ORDER BY COALESCE(fit,'Z'), id`, ...args);

  // Mỗi công ty chỉ gửi tối đa N người trong 1 chiến dịch (ưu tiên mức phù hợp A trước):
  // gửi cùng lúc cho 7 người của 1 ngân hàng dễ bị coi là spam và bị chuyển tiếp nội bộ
  const companyKey = (r) => (r.company || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim() || r.email.split('@')[1];
  const counts = new Map();
  for (const r of q.all(`SELECT c.company, c.email FROM enrollments e JOIN contacts c ON c.id=e.contact_id WHERE e.campaign_id=?`, id)) {
    counts.set(companyKey(r), (counts.get(companyKey(r)) || 0) + 1);
  }
  const limit = Number(perCompany) || 0;
  let skippedCompany = 0;
  const added = tx(() => {
    let n = 0;
    for (const r of rows) {
      const k = companyKey(r);
      if (limit && (counts.get(k) || 0) >= limit) { skippedCompany++; continue; }
      if (enroll(id, [r.id])) { counts.set(k, (counts.get(k) || 0) + 1); n++; }
    }
    return n;
  });
  res.json({ matched: rows.length, added, skippedCompany });
}));
A.post('/campaigns/:id/:action(start|pause)', wrap((req, res) => {
  const id = Number(req.params.id);
  if (req.params.action === 'start') {
    const n = q.get(`SELECT COUNT(*) n FROM enrollments WHERE campaign_id=? AND status='active'`, id).n;
    if (!n) throw new Error('Chiến dịch chưa có người nhận. Bấm "Thêm người nhận" trước.');
    const camp = q.get(`SELECT steps FROM campaigns WHERE id=?`, id);
    const missing = q.get(`SELECT COUNT(*) n FROM enrollments e JOIN contacts ct ON ct.id=e.contact_id
      WHERE e.campaign_id=? AND e.status='active' AND (ct.opener IS NULL OR ct.opener='')`, id).n;
    if (needsAi(JSON.parse(camp.steps)) && missing && !aiEnabled()) {
      throw new Error(`Mẫu email dùng đoạn mở đầu AI nhưng ${missing} người chưa có và chưa khai báo ANTHROPIC_API_KEY.`);
    }
    q.run(`UPDATE campaigns SET status='running', started_at=COALESCE(started_at,?), finished_at=NULL WHERE id=?`, now(), id);
  } else q.run(`UPDATE campaigns SET status='paused' WHERE id=?`, id);
  res.json({ ok: true });
}));
A.post('/campaigns/:id/test', wrap(async (req, res) => {
  const c = q.get(`SELECT * FROM campaigns WHERE id=?`, Number(req.params.id));
  if (!c) throw new Error('Không tìm thấy chiến dịch');
  const steps = JSON.parse(c.steps);
  const i = Number(req.body.step || 0);
  const to = String(req.body.to || '').trim();
  if (!/^\S+@\S+\.\S+$/.test(to)) throw new Error('Nhập email nhận thử');
  const token = newToken();
  const contact = await sampleContact(c, req.body.contact_id);
  const design = i === 0 && c.design ? JSON.parse(c.design) : null;
  const msg = buildMessage({ subject: steps[i].subject || `Re: ${steps[0].subject}`, preview: steps[i].preview, body: steps[i].body, contact, token, trackOpens: !!c.track_opens, trackClicks: !!c.track_clicks, design, utm: { campaign: c.name, content: `email-${i + 1}` } });
  const info = await sendRaw({ to, ...msg, token, from: c.from_name?.trim() ? { email: config.from.email, name: c.from_name.trim(), user: config.smtp.user, pass: config.smtp.pass } : null });
  q.run(`INSERT INTO messages(token,kind,campaign_id,step,to_email,subject,message_id,status,sent_at,html,text) VALUES(?,?,?,?,?,?,?,'sent',?,?,?)`, token, 'test', c.id, i, to, msg.subject, messageIdFor(token), now(), msg.html || null, msg.text || null);
  res.json({ ok: true, dryRun: config.dryRun, preview: config.dryRun ? JSON.parse(info.message) : undefined, subject: msg.subject, html: msg.html, contact: contact.email });
}));

// Dữ liệu để gửi thử / xem trước: người nhận thật đầu tiên của chiến dịch (AI viết nếu cần), nếu chưa có thì dùng mẫu
const SAMPLE = {
  email: 'mau@congty.vn', name: 'Ms. Hiền', company: 'Công ty Cổ phần ABC', industry: 'Ngân hàng',
  greeting: 'Chào chị Hiền,', brand: 'ABC', ai_subject: 'ABC trên ChatGPT và Google AI',
};
async function sampleContact(campaign, contactId) {
  const c = contactId
    ? q.get(`SELECT * FROM contacts WHERE id=?`, contactId)
    : q.get(`SELECT ct.* FROM enrollments e JOIN contacts ct ON ct.id=e.contact_id WHERE e.campaign_id=? AND e.status='active'
             ORDER BY (ct.opener IS NULL OR ct.opener=''), e.id LIMIT 1`, campaign?.id);
  if (!c) return SAMPLE;
  if (!c.opener && aiEnabled() && campaign && usesAi(JSON.parse(campaign.steps))) Object.assign(c, await writeIntro(c, campaign.ai_brief || ''));
  return c;
}
A.post('/preview', wrap(async (req, res) => {
  const { subject, body, preview = '', campaign_id, design = null, sample = null } = req.body;
  const campaign = campaign_id ? q.get(`SELECT * FROM campaigns WHERE id=?`, Number(campaign_id)) : null;
  // sample: dữ liệu minh hoạ của mẫu (màn hình chọn mẫu), chỉ nhận các trường nội dung
  const contact = sample
    ? { email: 'mau@vidu.vn', ...Object.fromEntries(FIELDS.filter((f) => typeof sample[f] === 'string').map((f) => [f, sample[f]])) }
    : campaign ? await sampleContact(campaign) : SAMPLE;
  res.json({ ...buildMessage({ subject, preview, body, contact, token: 'PREVIEW00000', design }), contact: contact.email });
}));

// Đã gửi: từng email kèm trạng thái mới nhất (trả lời > click > mở > gửi; bounce / lỗi / huỷ nhận)
const MSG_STATUS = `CASE
  WHEN m.status='failed' THEN 'failed'
  WHEN m.status='bounced' THEN 'bounced'
  WHEN m.replied_at IS NOT NULL THEN 'replied'
  WHEN EXISTS (SELECT 1 FROM events ev WHERE ev.message_row=m.id AND ev.type='unsubscribe') THEN 'unsubscribed'
  WHEN m.first_click_at IS NOT NULL THEN 'clicked'
  WHEN m.first_open_at IS NOT NULL THEN 'opened'
  ELSE 'sent' END`;
// Bộ lọc dạng phễu (cộng dồn): "Đã gửi" gồm mọi email đã đi, "Đã mở" gồm cả email đã click/trả lời...
const MSG_FUNNEL = {
  sent: `m.status<>'failed'`,
  opened: `(m.first_open_at IS NOT NULL OR m.first_click_at IS NOT NULL OR m.replied_at IS NOT NULL)`,
  clicked: `m.first_click_at IS NOT NULL`,
  replied: `m.replied_at IS NOT NULL`,
  bounced: `m.status='bounced'`,
  unsubscribed: `EXISTS (SELECT 1 FROM events ev WHERE ev.message_row=m.id AND ev.type='unsubscribe')`,
  failed: `m.status='failed'`,
};
A.get('/messages', wrap((req, res) => {
  const { q: s = '', status = '', campaign = '', tests = '', page = 1 } = req.query;
  const where = [tests ? `m.kind IN ('campaign','test')` : `m.kind='campaign'`], args = [];
  if (campaign) { where.push('m.campaign_id=?'); args.push(Number(campaign)); }
  if (s) { where.push('(m.to_email LIKE ? OR c.company LIKE ? OR c.brand LIKE ? OR m.subject LIKE ?)'); args.push(...Array(4).fill(`%${s}%`)); }
  const base = `FROM messages m LEFT JOIN contacts c ON c.id=m.contact_id LEFT JOIN campaigns cp ON cp.id=m.campaign_id WHERE ${where.join(' AND ')}`;
  const st = MSG_FUNNEL[status] ? ` AND ${MSG_FUNNEL[status]}` : '';
  const sargs = [];
  const total = q.get(`SELECT COUNT(*) n ${base}${st}`, ...args, ...sargs).n;
  const rows = q.all(
    `SELECT m.id, m.kind, m.to_email, m.subject, m.step, m.sent_at, COALESCE(m.sender, ?) sender, m.opens, m.first_open_at, m.clicks, m.first_click_at,
       m.replied_at, m.bounced_at, m.error, m.contact_id, c.company, c.brand, c.name contact_name, cp.name campaign,
       (${MSG_STATUS}) state
     ${base}${st} ORDER BY m.id DESC LIMIT 100 OFFSET ?`,
    config.from.email, ...args, ...sargs, (Number(page) - 1) * 100
  );
  const counts = q.get(`SELECT COUNT(*) total, ${Object.entries(MSG_FUNNEL).map(([k, w]) => `SUM(CASE WHEN ${w} THEN 1 ELSE 0 END) ${k}`).join(', ')} ${base}`, ...args);
  res.json({ total, rows, counts, trackingReachable: config.trackingReachable });
}));

// Xem lại 1 email đã gửi. Bỏ ảnh đo lượt mở và đổi link đo click về link gốc để mở xem không bị tính là khách mở/click.
// Email gửi trước khi có cột html/text thì dựng lại từ mẫu + dữ liệu hiện tại của người nhận (có thể lệch nếu đã sửa mẫu).
const untrack = (s) => s && s
  .replace(/<img[^>]*\/o\/[^>]*>/g, '')
  .replace(/<div[^>]*><a href="[^"]*\/h\/[^"]*"[^>]*>&#8203;<\/a><\/div>/g, '')
  .replace(/https?:\/\/[^\s"'<>]*\/c\/[^\s"'<>?]+\?u=([^&"'<>\s]+)(?:&amp;|&)s=[^\s"'<>]*/g, (_, u) => decodeURIComponent(u));
A.get('/messages/:id', wrap((req, res) => {
  const m = q.get(`SELECT * FROM messages WHERE id=?`, Number(req.params.id));
  if (!m) throw new Error('Không tìm thấy email');
  let { html, text } = m, rebuilt = false;
  if (!html && !text && m.campaign_id != null) {
    const c = q.get(`SELECT * FROM campaigns WHERE id=?`, m.campaign_id);
    const contact = m.contact_id ? q.get(`SELECT * FROM contacts WHERE id=?`, m.contact_id) : null;
    const step = c && JSON.parse(c.steps)[m.step || 0];
    if (step && contact) {
      const msg = buildMessage({ subject: step.subject || '', preview: step.preview, body: step.body, contact, token: m.token,
        design: !m.step && c.design ? JSON.parse(c.design) : null });
      ({ html, text } = msg); rebuilt = true;
    }
  }
  res.json({ id: m.id, to: m.to_email, subject: m.subject, sent_at: m.sent_at, status: m.status, error: m.error,
    html: untrack(html), text: untrack(text), rebuilt });
}));

// Phản hồi
A.get('/replies', wrap((req, res) => {
  res.json(q.all(
    `SELECT r.*, c.company, c.name contact_name, c.title, cp.name campaign, COALESCE(m.sender, ?) mailbox FROM replies r
     LEFT JOIN contacts c ON c.id=r.contact_id LEFT JOIN campaigns cp ON cp.id=r.campaign_id LEFT JOIN messages m ON m.id=r.message_row
     ORDER BY r.id DESC LIMIT 200`, config.from.email
  ).map((r) => ({
    ...r,
    gmail: r.rfc_msgid ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(r.mailbox)}#search/rfc822msgid%3A${encodeURIComponent(r.rfc_msgid.replace(/[<>]/g, ''))}` : '',
  })));
}));

// Kiểm tra vào rác
A.get('/placement', wrap((req, res) => res.json({ seeds: publicSeeds(), tests: placementReport() })));
A.post('/placement', wrap(async (req, res) => {
  const c = q.get(`SELECT * FROM campaigns WHERE id=?`, Number(req.body.campaign_id));
  res.json({ id: await runPlacementTest(Number(req.body.campaign_id), Number(req.body.step || 0), c ? await sampleContact(c) : null) });
}));
A.post('/placement/:id/check', wrap(async (req, res) => {
  await checkPlacement(Number(req.params.id));
  res.json({ ok: true });
}));

app.use('/admin/api', A);

app.listen(config.port, () => {
  console.log(`SEODO Mailer chạy tại http://localhost:${config.port}${config.dryRun ? '  [DRY_RUN - không gửi thật]' : ''}`);
  if (!config.trackingReachable) console.log('Lưu ý: PUBLIC_URL đang là localhost nên chưa đo được mở/click/huỷ từ người nhận.');
  startWorker();
  startInboxPoller();
});
