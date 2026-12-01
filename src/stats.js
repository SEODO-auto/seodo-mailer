import { q, tzOffset } from './db.js';

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/** Chỉ số tương tác. Tính theo người nhận (không theo lượt) để tránh 1 người mở 10 lần làm đẹp số. */
function summarize(where = '', ...args) {
  const r = q.get(
    `SELECT COUNT(DISTINCT contact_id) reached,
            COUNT(*) sent,
            COUNT(DISTINCT CASE WHEN status='bounced' THEN contact_id END) bounced,
            COUNT(DISTINCT CASE WHEN first_open_at IS NOT NULL THEN contact_id END) opened,
            COUNT(DISTINCT CASE WHEN first_click_at IS NOT NULL THEN contact_id END) clicked
     FROM messages WHERE kind='campaign' AND status IN ('sent','bounced') ${where}`,
    ...args
  );
  const replied = q.get(
    `SELECT COUNT(DISTINCT contact_id) n FROM replies WHERE is_auto=0 ${where}`, ...args
  ).n;
  const unsub = q.get(
    `SELECT COUNT(DISTINCT contact_id) n FROM events WHERE type='unsubscribe' ${where}`, ...args
  ).n;
  const delivered = r.reached - r.bounced;
  return {
    ...r,
    delivered,
    replied,
    unsubscribed: unsub,
    bounceRate: pct(r.bounced, r.reached),
    openRate: pct(r.opened, delivered),
    clickRate: pct(r.clicked, delivered),
    replyRate: pct(replied, delivered),
    unsubRate: pct(unsub, delivered),
  };
}

export function overview() {
  const off = tzOffset();
  const days = q.all(
    `WITH d AS (SELECT date('now', ?, '-' || n || ' days') day FROM
       (WITH RECURSIVE s(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM s WHERE n<13) SELECT n FROM s))
     SELECT d.day,
       (SELECT COUNT(*) FROM messages WHERE kind='campaign' AND status<>'failed' AND date(sent_at, ?)=d.day) sent,
       (SELECT COUNT(*) FROM messages WHERE kind='campaign' AND date(first_open_at, ?)=d.day) opened,
       (SELECT COUNT(*) FROM replies WHERE is_auto=0 AND date(received_at, ?)=d.day) replied,
       (SELECT COUNT(*) FROM messages WHERE kind='campaign' AND date(bounced_at, ?)=d.day) bounced
     FROM d ORDER BY d.day`,
    off, off, off, off, off
  );
  const campaigns = q.all(`SELECT id, name, status, steps, created_at FROM campaigns ORDER BY id DESC`).map((c) => {
    const e = q.get(
      `SELECT COUNT(*) total, SUM(status='active') active, SUM(status='finished') finished FROM enrollments WHERE campaign_id=?`,
      c.id
    );
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      stepCount: JSON.parse(c.steps).length,
      enrolled: e.total,
      pending: e.active || 0,
      ...summarize('AND campaign_id=?', c.id),
    };
  });
  const contacts = Object.fromEntries(q.all(`SELECT status, COUNT(*) n FROM contacts GROUP BY status`).map((r) => [r.status, r.n]));
  const botEvents = q.get(`SELECT COUNT(*) n FROM events WHERE bot IN (1,3,4) AND type IN ('open','click')`).n;
  return { total: summarize(), days, campaigns, contacts, botEvents };
}

/**
 * Báo cáo ngày theo chiến dịch. Mỗi chỉ số tính theo ngày nó xảy ra (giờ Việt Nam của máy chủ):
 * gửi = email đi trong ngày (tách email 1/2/3), mở/click = email có lượt mở/click thật đầu tiên trong ngày
 * (đã loại bộ quét), phản hồi = thư trả lời của người thật nhận trong ngày.
 */
export function dailyReport(opts = {}) {
  const off = tzOffset();
  const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  // Khoảng ngày: from–to (YYYY-MM-DD) hoặc N ngày gần nhất (mặc định 7), tối đa 366 ngày
  let to = isDay(opts.to) ? opts.to : q.get(`SELECT date('now', ?) d`, off).d;
  let from = isDay(opts.from) ? opts.from : q.get(`SELECT date(?, ?) d`, to, `-${Math.min(Math.max(Number(opts.days) || 7, 1), 366) - 1} days`).d;
  if (from > to) [from, to] = [to, from];
  const n = Math.min(q.get(`SELECT CAST(julianday(?) - julianday(?) AS INTEGER) + 1 n`, to, from).n, 366);
  const rows = q.all(
    `SELECT day, campaign_id, metric, step, COUNT(*) n FROM (
       SELECT date(sent_at, ?) day, campaign_id, 'sent' metric, step FROM messages WHERE kind='campaign' AND status<>'failed'
       UNION ALL SELECT date(first_open_at, ?), campaign_id, 'opened', NULL FROM messages WHERE kind='campaign' AND first_open_at IS NOT NULL
       UNION ALL SELECT date(first_click_at, ?), campaign_id, 'clicked', NULL FROM messages WHERE kind='campaign' AND first_click_at IS NOT NULL
       UNION ALL SELECT date(received_at, ?), campaign_id, 'replied', NULL FROM replies WHERE is_auto=0 AND campaign_id IS NOT NULL
       UNION ALL SELECT date(bounced_at, ?), campaign_id, 'bounced', NULL FROM messages WHERE kind='campaign' AND bounced_at IS NOT NULL
     ) WHERE day >= ? AND day <= ? GROUP BY day, campaign_id, metric, step`,
    off, off, off, off, off, from, to
  );
  const names = Object.fromEntries(q.all(`SELECT id, name FROM campaigns`).map((c) => [c.id, c.name]));
  const blank = () => ({ sent: 0, steps: [0, 0, 0], opened: 0, clicked: 0, replied: 0, bounced: 0 });
  const byDay = new Map();
  for (let i = 0; i < n; i++) {
    const d = q.get(`SELECT date(?, ?) d`, from, `+${i} days`).d;
    byDay.set(d, { day: d, total: blank(), campaigns: new Map() });
  }
  for (const r of rows) {
    const d = byDay.get(r.day);
    if (!d) continue;
    if (!d.campaigns.has(r.campaign_id)) d.campaigns.set(r.campaign_id, { id: r.campaign_id, name: names[r.campaign_id] || `Chiến dịch #${r.campaign_id}`, ...blank() });
    for (const t of [d.total, d.campaigns.get(r.campaign_id)]) {
      t[r.metric] += r.n;
      if (r.metric === 'sent') t.steps[Math.min(r.step ?? 0, 2)] += r.n;
    }
  }
  return [...byDay.values()].reverse().map((d) => ({ ...d, campaigns: [...d.campaigns.values()].sort((a, b) => b.sent - a.sent || a.id - b.id) }));
}

/** Gửi báo cáo của ngày hôm nay qua Telegram / NOTIFY_EMAIL, một lần mỗi ngày sau giờ gửi (22:05). */
export async function maybeSendDailyReport({ kv, notify, publicUrl }) {
  const nowLocal = new Date();
  if (nowLocal.getHours() * 60 + nowLocal.getMinutes() < 22 * 60 + 5) return;
  const today = dailyReport({ days: 1 })[0];
  if (kv.get('daily_report_sent') === today.day) return;
  kv.set('daily_report_sent', today.day);
  const line = (t) => `gửi ${t.sent} (E1 ${t.steps[0]}, E2 ${t.steps[1]}, E3 ${t.steps[2]}) · mở ${t.opened} · click ${t.clicked} · phản hồi ${t.replied} · bounce ${t.bounced}`;
  const [y, m, d] = today.day.split('-');
  await notify(`Báo cáo ngày ${d}/${m}/${y}`, [['Tổng', line(today.total)], ...today.campaigns.map((c) => [c.name, line(c)])], `${publicUrl}/#report`);
}
