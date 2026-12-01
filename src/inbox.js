import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from './config.js';
import { q, kv, now, holdLock } from './db.js';
import { setContactStatus } from './contacts.js';
import { notify } from './notify.js';
import { listSenders } from './senders.js';

export const inboxState = { lastRun: null, lastError: null, lastResult: null, running: false };

const tokenRe = new RegExp(`<([A-Za-z0-9_-]{12})@${config.from.domain.replace(/\./g, '\\.')}>`, 'g');

/** Đọc thư mới trong INBOX của mọi hộp thư gửi: ghi nhận phản hồi, bounce, yêu cầu huỷ. */
export async function pollInbox() {
  if (!config.imap.pass) return { skipped: 'Chưa khai báo IMAP_PASS/SMTP_PASS' };
  if (inboxState.running) return { skipped: 'Đang chạy' };
  // Dùng chung khoá với việc gửi (làm mới mỗi 10 giây): bản đang gửi thư cũng là bản đọc hộp thư
  if (!holdLock('worker')) return { skipped: 'Bản app khác đang đọc hộp thư' };
  inboxState.running = true;
  const total = { processed: 0, replies: 0, bounces: 0 };
  try {
    for (const s of listSenders()) {
      const r = await pollMailbox(s);
      for (const k of Object.keys(total)) total[k] += r[k] || 0;
    }
  } finally {
    inboxState.running = false;
  }
  return total;
}

// Hộp thư chính giữ khoá kv cũ (imap_last_uid, inbox_state) để không đọc lại thư cũ; hộp thêm có hậu tố :email
async function pollMailbox(sender) {
  const sfx = sender.primary ? '' : `:${sender.email}`;
  const client = new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: true,
    auth: sender.primary ? { user: config.imap.user, pass: config.imap.pass } : { user: sender.user, pass: sender.pass },
    logger: false,
  });
  const result = { processed: 0, replies: 0, bounces: 0 };
  let lastError = null;
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const mb = client.mailbox;
      let last = Number(kv.get('imap_last_uid' + sfx) || 0);
      // Mốc đã đọc lớn hơn số thư hiện có (mốc của hộp thư khác còn sót, cùng UIDVALIDITY): đọc lại từ email chiến dịch đầu tiên
      if (last && last > mb.uidNext - 1) {
        const first = q.get(`SELECT MIN(sent_at) t FROM messages WHERE kind='campaign'`)?.t;
        const uids = first ? await client.search({ since: new Date(first) }, { uid: true }) : [];
        last = uids?.length ? Math.min(...uids) - 1 : mb.uidNext - 1;
        kv.set('imap_last_uid' + sfx, String(last));
        result.rewound = true;
      }
      // Lần đầu (hoặc hộp thư bị đổi) chỉ đánh dấu mốc, không xử lý thư cũ
      if (!last || kv.get('imap_uidvalidity' + sfx) !== String(mb.uidValidity)) {
        kv.set('imap_uidvalidity' + sfx, String(mb.uidValidity));
        kv.set('imap_last_uid' + sfx, String(mb.uidNext - 1));
        result.initialized = true;
      } else if (mb.uidNext - 1 > last) {
        for await (const m of client.fetch(`${last + 1}:*`, { uid: true, source: true }, { uid: true })) {
          if (m.uid <= last) continue;
          try {
            const r = await handleIncoming(m.source, sender.email);
            if (r === 'reply') result.replies++;
            if (r === 'bounce') result.bounces++;
          } catch (err) {
            console.error('[inbox] uid', m.uid, err.message);
          }
          result.processed++;
          kv.set('imap_last_uid' + sfx, String(m.uid));
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
  } catch (err) {
    lastError = err.responseText || err.message;
    console.error('[inbox]', sender.email, lastError);
    client.close();
  } finally {
    const st = { lastRun: now(), lastError, lastResult: result };
    if (sender.primary) Object.assign(inboxState, st);
    // Lưu chung trong DB: hosting có thể chạy 2 bản app, bản nào trả trang cũng thấy đúng trạng thái
    kv.set('inbox_state' + sfx, JSON.stringify(st));
  }
  return result;
}

function isBounce(p, from) {
  const ct = p.headers.get('content-type');
  return (
    /mailer-daemon|postmaster/i.test(from) ||
    /multipart\/report/i.test(ct?.value || '') ||
    /delivery status notification|undeliver|delivery has failed|returned mail|không gửi được/i.test(p.subject || '')
  );
}

function isAutoReply(p) {
  const auto = String(p.headers.get('auto-submitted') || '').toLowerCase();
  return (
    (auto && auto !== 'no') ||
    p.headers.has('x-autoreply') ||
    p.headers.has('x-autorespond') ||
    /^(auto|automatic reply|out of office|tự động trả lời|vắng mặt)/i.test(p.subject || '')
  );
}

function snippetOf(text) {
  return String(text || '')
    .split(/\n\s*(?:On .{5,120} wrote:|Vào .{5,120} đã viết:|-{2,}\s*Original Message|From: )/)[0]
    .split('\n')
    .filter((l) => !l.startsWith('>'))
    .join('\n')
    .trim()
    .slice(0, 600);
}

export async function handleIncoming(source, mailbox = config.from.email) {
  const p = await simpleParser(source);
  const fromAddr = p.from?.value?.[0];
  const from = (fromAddr?.address || '').toLowerCase();
  if (listSenders({ all: true }).some((s) => s.email === from)) return null; // thư của chính mình

  if (isBounce(p, from)) return handleBounce(p, source.toString('utf8'));

  const refs = [p.inReplyTo, ...[].concat(p.references || [])].filter(Boolean);
  let msg = null;
  for (const r of refs) {
    msg = q.get(`SELECT * FROM messages WHERE message_id=? AND kind='campaign'`, r);
    if (msg) break;
  }
  if (!msg && from) {
    msg = q.get(
      `SELECT m.* FROM messages m JOIN contacts c ON c.id=m.contact_id
       WHERE c.email=? AND m.kind='campaign' ORDER BY m.id DESC LIMIT 1`,
      from
    );
  }
  if (!msg) return null;

  const auto = isAutoReply(p);
  const snippet = snippetOf(p.text);
  q.run(
    `INSERT INTO replies(message_row,campaign_id,contact_id,from_email,from_name,subject,snippet,rfc_msgid,is_auto,received_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
    msg.id, msg.campaign_id, msg.contact_id, from, fromAddr?.name || '', p.subject || '', snippet, p.messageId || '', auto ? 1 : 0,
    (p.date || new Date()).toISOString()
  );
  if (auto) return 'auto';

  q.run(`UPDATE messages SET replied_at=COALESCE(replied_at,?) WHERE id=?`, now(), msg.id);
  q.run(
    `UPDATE enrollments SET status='replied' WHERE campaign_id=? AND contact_id=? AND status IN ('active','finished')`,
    msg.campaign_id, msg.contact_id
  );
  // Một người ở công ty đã trả lời: dừng gửi tiếp cho đồng nghiệp của họ trong cùng chiến dịch
  q.run(
    `UPDATE enrollments SET status='finished', last_error='Đồng nghiệp cùng công ty đã trả lời'
     WHERE campaign_id=? AND status='active' AND contact_id IN (
       SELECT id FROM contacts WHERE company<>'' AND company=(SELECT company FROM contacts WHERE id=?))`,
    msg.campaign_id, msg.contact_id
  );
  q.run(
    `INSERT INTO events(message_row,campaign_id,contact_id,type,at) VALUES(?,?,?,'reply',?)`,
    msg.id, msg.campaign_id, msg.contact_id, now()
  );
  // Nguyên tắc: ai đã trả lời thì vào danh sách "Đã phản hồi", dừng nhận email ở mọi chiến dịch đang chạy
  // và không được thêm vào chiến dịch mới (thêm người nhận chỉ lấy danh bạ status='active')
  setContactStatus(msg.contact_id, 'replied');

  // Chân email dặn: trả lời "Không" để dừng nhận thư
  if (/^\s*(re:\s*)?(unsubscribe|huỷ|hủy|stop)\b/i.test(p.subject || '') || /^\s*(unsubscribe|huỷ đăng ký|hủy đăng ký|huỷ|hủy|stop|không|khong|ko|chưa cần|chua can|không cần|khong can)\s*[.!,]*\s*(ạ|a|nhé|nhe|cảm ơn|cám ơn|thanks)?\s*[.!]*\s*$/i.test(snippet)) {
    setContactStatus(msg.contact_id, 'unsubscribed');
    q.run(
      `INSERT INTO events(message_row,campaign_id,contact_id,type,detail,at) VALUES(?,?,?,'unsubscribe','reply',?)`,
      msg.id, msg.campaign_id, msg.contact_id, now()
    );
    return 'reply';
  }

  // Thư cũ hơn 1 ngày (đọc bù) chỉ ghi nhận, không gửi báo từng thư
  if (p.date && Date.now() - p.date.getTime() > 864e5) return 'reply';

  const contact = q.get('SELECT * FROM contacts WHERE id=?', msg.contact_id) || {};
  const campaign = q.get('SELECT name FROM campaigns WHERE id=?', msg.campaign_id) || {};
  const gmailLink = p.messageId
    ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(mailbox)}#search/rfc822msgid%3A${encodeURIComponent(p.messageId.replace(/[<>]/g, ''))}`
    : '';
  await notify(
    `Khách vừa trả lời email: ${contact.company || contact.name || from}`,
    [
      ['Người gửi', `${fromAddr?.name || contact.name || ''} <${from}>`],
      ['Công ty', contact.company || '-'],
      ['Chức vụ', contact.title || '-'],
      ['Chiến dịch', campaign.name || '-'],
      ['Hộp thư nhận', mailbox],
      ['Tiêu đề', p.subject || ''],
      ['Nội dung', snippet.slice(0, 400)],
    ],
    gmailLink
  );
  return 'reply';
}

function handleBounce(p, raw) {
  const status = raw.match(/^Status:\s*([245])\.\d+\.\d+/im)?.[1];
  // 4.x.x là lỗi tạm (thư bị trễ), Gmail vẫn tự gửi lại
  if (status === '4' || /\(Delay\)|delayed/i.test(p.subject || '')) return 'delay';

  const rows = new Map();
  for (const m of raw.matchAll(tokenRe)) {
    const row = q.get(`SELECT * FROM messages WHERE token=? AND kind='campaign'`, m[1]);
    if (row) rows.set(row.id, row);
  }
  if (!rows.size) {
    const rcpts = [
      ...raw.matchAll(/^(?:Final-Recipient|Original-Recipient):\s*rfc822;\s*<?([^\s>]+)>?/gim),
      ...raw.matchAll(/^X-Failed-Recipients:\s*([^\s,]+)/gim),
    ].map((m) => m[1].toLowerCase());
    for (const email of new Set(rcpts)) {
      const row = q.get(`SELECT * FROM messages WHERE to_email=? AND kind='campaign' ORDER BY id DESC LIMIT 1`, email);
      if (row) rows.set(row.id, row);
    }
  }
  const diag = (raw.match(/^Diagnostic-Code:\s*(.+)$/im)?.[1] || p.subject || '').slice(0, 400);
  for (const row of rows.values()) {
    if (row.status === 'bounced') continue;
    q.run(`UPDATE messages SET status='bounced', bounced_at=? WHERE id=?`, now(), row.id);
    q.run(
      `INSERT INTO events(message_row,campaign_id,contact_id,type,detail,at) VALUES(?,?,?,'bounce',?,?)`,
      row.id, row.campaign_id, row.contact_id, diag, now()
    );
    setContactStatus(row.contact_id, 'bounced');
  }
  return rows.size ? 'bounce' : null;
}

export const sharedInboxState = () => {
  try {
    return { ...inboxState, ...JSON.parse(kv.get('inbox_state') || '{}') };
  } catch {
    return inboxState;
  }
};

export function startInboxPoller() {
  setTimeout(pollInbox, 5_000);
  setInterval(pollInbox, config.inboxPollMin * 60_000);
}
