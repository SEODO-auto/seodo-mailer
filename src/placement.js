import fs from 'node:fs';
import { promises as dns } from 'node:dns';
import { ImapFlow } from 'imapflow';
import { config } from './config.js';
import { q, now } from './db.js';
import { buildMessage, sendRaw, newToken, messageIdFor } from './mailer.js';

/**
 * Kiểm tra vào inbox hay spam bằng "hộp thư mồi" (seed): các hộp thư thử nghiệm của chính SEODO
 * trên Gmail, Yahoo, Outlook doanh nghiệp... khai báo trong seeds.json. App gửi email chiến dịch tới
 * từng hộp, sau đó đăng nhập IMAP để xem thư nằm ở Inbox, tab Quảng cáo hay Spam.
 */
export function loadSeeds() {
  if (!fs.existsSync(config.seedsFile)) return [];
  try {
    return JSON.parse(fs.readFileSync(config.seedsFile, 'utf8')).filter((s) => s.email && s.imap_host && s.pass);
  } catch (err) {
    console.error('[seeds] seeds.json lỗi:', err.message);
    return [];
  }
}

export const publicSeeds = () =>
  loadSeeds().map((s) => ({ label: s.label || s.email, email: s.email, provider: providerOf(s) }));

const providerOf = (s) => s.provider || (/gmail/i.test(s.imap_host) ? 'gmail' : /yahoo/i.test(s.imap_host) ? 'yahoo' : /office365|outlook/i.test(s.imap_host) ? 'outlook' : 'khác');

export async function runPlacementTest(campaignId, stepIndex = 0, contact = null) {
  const seeds = loadSeeds();
  if (!seeds.length) throw new Error('Chưa có hộp thư mồi nào trong seeds.json');
  const c = q.get('SELECT * FROM campaigns WHERE id=?', campaignId);
  if (!c) throw new Error('Không tìm thấy chiến dịch');
  const steps = JSON.parse(c.steps);
  const step = steps[stepIndex];
  if (!step) throw new Error('Bước email không tồn tại');

  const testId = Number(
    q.run(`INSERT INTO placement_tests(campaign_id,step,subject,created_at) VALUES(?,?,?,?)`, c.id, stepIndex, step.subject || steps[0].subject, now())
      .lastInsertRowid
  );
  for (const s of seeds) {
    const token = newToken();
    // Dùng dữ liệu (kể cả phần AI viết) của 1 người nhận thật để email thử giống email gửi thật
    const sample = { ...(contact || { name: 'Anh Minh', company: 'Công ty ABC' }), email: s.email };
    const msg = buildMessage({ subject: step.subject || steps[0].subject, preview: step.preview, body: step.body, contact: sample, token, trackOpens: !!c.track_opens, trackClicks: !!c.track_clicks, design: stepIndex === 0 && c.design ? JSON.parse(c.design) : null });
    let result = 'pending', detail = null;
    try {
      await sendRaw({ to: s.email, ...msg, token });
      q.run(`INSERT INTO messages(token,kind,campaign_id,step,to_email,subject,message_id,status,sent_at) VALUES(?,?,?,?,?,?,?,'sent',?)`,
        token, 'seed', c.id, stepIndex, s.email, msg.subject, messageIdFor(token), now());
    } catch (err) {
      result = 'error';
      detail = `Gửi lỗi: ${err.message}`;
    }
    q.run(`INSERT INTO placement_results(test_id,seed,provider,message_id,result,detail) VALUES(?,?,?,?,?,?)`,
      testId, s.email, providerOf(s), messageIdFor(token), result, detail);
  }
  // Tự kiểm tra sau 2, 5 và 12 phút (thư đôi khi đến chậm)
  for (const min of [2, 5, 12]) setTimeout(() => checkPlacement(testId).catch((e) => console.error('[placement]', e.message)), min * 60e3);
  return testId;
}

async function locate(seed, msgId) {
  const client = new ImapFlow({
    host: seed.imap_host,
    port: seed.imap_port || 993,
    secure: true,
    auth: { user: seed.user || seed.email, pass: seed.pass },
    logger: false,
  });
  await client.connect();
  try {
    const boxes = await client.list();
    const junk = boxes.find((b) => b.specialUse === '\\Junk')?.path || boxes.find((b) => /spam|junk|bulk/i.test(b.path))?.path;
    const has = async (path, crit) => {
      if (!path) return false;
      const lock = await client.getMailboxLock(path);
      try {
        const r = await client.search(crit, { uid: true });
        return Array.isArray(r) && r.length > 0;
      } finally {
        lock.release();
      }
    };
    if (providerOf(seed) === 'gmail') {
      const raw = `rfc822msgid:${msgId.replace(/[<>]/g, '')}`;
      if (await has('INBOX', { gmraw: raw })) {
        if (await has('INBOX', { gmraw: `${raw} category:promotions` })) return { result: 'promotions', folder: 'Quảng cáo' };
        for (const cat of ['updates', 'social', 'forums']) {
          if (await has('INBOX', { gmraw: `${raw} category:${cat}` })) return { result: 'other_tab', folder: cat };
        }
        return { result: 'inbox', folder: 'Chính' };
      }
      if (await has(junk, { gmraw: raw })) return { result: 'spam', folder: junk };
      return { result: 'missing' };
    }
    const crit = { header: { 'message-id': msgId } };
    if (await has('INBOX', crit)) return { result: 'inbox', folder: 'INBOX' };
    if (await has(junk, crit)) return { result: 'spam', folder: junk };
    return { result: 'missing' };
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function checkPlacement(testId) {
  const seeds = Object.fromEntries(loadSeeds().map((s) => [s.email, s]));
  const rows = q.all(`SELECT * FROM placement_results WHERE test_id=? AND result IN ('pending','missing')`, testId);
  for (const r of rows) {
    const seed = seeds[r.seed];
    if (!seed) continue;
    try {
      const { result, folder } = await locate(seed, r.message_id);
      q.run(`UPDATE placement_results SET result=?, folder=?, detail=NULL, checked_at=? WHERE id=?`, result, folder || null, now(), r.id);
    } catch (err) {
      q.run(`UPDATE placement_results SET result='error', detail=?, checked_at=? WHERE id=?`, err.responseText || err.message, now(), r.id);
    }
  }
  const pending = q.get(`SELECT COUNT(*) n FROM placement_results WHERE test_id=? AND result IN ('pending','missing')`, testId).n;
  q.run(`UPDATE placement_tests SET checked_at=?, status=? WHERE id=?`, now(), pending ? 'sent' : 'done', testId);
}

export function placementReport() {
  const tests = q.all(
    `SELECT t.*, c.name campaign FROM placement_tests t LEFT JOIN campaigns c ON c.id=t.campaign_id ORDER BY t.id DESC LIMIT 20`
  );
  for (const t of tests) t.results = q.all(`SELECT seed,provider,result,folder,detail,checked_at FROM placement_results WHERE test_id=?`, t.id);
  return tests;
}

/** Kiểm tra SPF, DKIM, DMARC của tên miền gửi — 3 bản ghi quyết định phần lớn chuyện vào inbox hay spam */
export async function domainHealth() {
  const domain = config.from.domain;
  const txt = async (name) => {
    try {
      return (await dns.resolveTxt(name)).map((parts) => parts.join(''));
    } catch {
      return [];
    }
  };
  const spf = (await txt(domain)).find((s) => s.startsWith('v=spf1'));
  const dkim = (await txt(`${config.dkimSelector}._domainkey.${domain}`)).find((s) => /p=/.test(s));
  const dmarc = (await txt(`_dmarc.${domain}`)).find((s) => s.startsWith('v=DMARC1'));
  const dmarcPolicy = dmarc?.match(/p=(\w+)/)?.[1];
  const usesGoogle = /_spf\.google\.com/.test(spf || '');
  return {
    domain,
    checks: [
      {
        key: 'SPF',
        ok: !!spf && (usesGoogle || !/smtp\.gmail\.com/.test(config.smtp.host)),
        value: spf || 'Không có',
        advice: spf ? 'Đã có SPF cho Google Workspace.' : 'Thêm bản ghi TXT: v=spf1 include:_spf.google.com ~all',
      },
      {
        key: 'DKIM',
        ok: !!dkim,
        value: dkim ? `${config.dkimSelector}._domainkey: đã có khoá` : `Không thấy ${config.dkimSelector}._domainkey.${domain}`,
        advice: dkim
          ? 'DKIM đã bật.'
          : 'Google Admin > Ứng dụng > Google Workspace > Gmail > Xác thực email: tạo khoá DKIM 2048-bit, thêm TXT vào DNS rồi bấm "Bắt đầu xác thực". Thiếu DKIM thì Gmail/Yahoo dễ đưa thư hàng loạt vào spam.',
      },
      {
        key: 'DMARC',
        ok: !!dmarc,
        warn: dmarcPolicy === 'none',
        value: dmarc || 'Không có',
        advice: !dmarc
          ? 'Thêm TXT _dmarc: v=DMARC1; p=none; rua=mailto:<hộp nhận báo cáo>'
          : dmarcPolicy === 'none'
            ? 'Đạt mức tối thiểu. Nên thêm rua=mailto:... để nhận báo cáo, sau khi DKIM chạy ổn thì nâng lên p=quarantine.'
            : 'DMARC đã thực thi.',
      },
    ],
  };
}
