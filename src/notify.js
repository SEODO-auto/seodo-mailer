import { config } from './config.js';
import { sendRaw } from './mailer.js';

const escTg = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** Gửi thông báo qua Telegram và/hoặc email (cấu hình trong .env). lines: [[nhãn, giá trị], ...] */
export async function notify(title, lines = [], link = '') {
  const jobs = [];
  if (config.notify.telegramToken && config.notify.telegramChat) {
    const text =
      `<b>${escTg(title)}</b>\n` +
      lines.map(([k, v]) => `<b>${escTg(k)}:</b> ${escTg(v)}`).join('\n') +
      (link ? `\n\n${escTg(link)}` : '');
    jobs.push(
      fetch(`https://api.telegram.org/bot${config.notify.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: config.notify.telegramChat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      }).then(async (r) => {
        if (!r.ok) throw new Error(`Telegram ${r.status}: ${await r.text()}`);
      })
    );
  }
  if (config.notify.email) {
    const text = lines.map(([k, v]) => `${k}: ${v}`).join('\n') + (link ? `\n\n${link}` : '');
    jobs.push(sendRaw({ to: config.notify.email, subject: `[SEODO Mailer] ${title}`, text }));
  }
  const res = await Promise.allSettled(jobs);
  for (const r of res) if (r.status === 'rejected') console.error('[notify]', r.reason?.message || r.reason);
  return res.length;
}
