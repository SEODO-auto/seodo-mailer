// Nhiều hộp thư gửi: hộp thư chính lấy từ .env (FROM_EMAIL/SMTP_PASS), các hộp thư thêm lưu trong bảng senders.
// Mỗi hộp có giới hạn email/ngày, email/giờ và lịch tăng dần theo tuần riêng; người nhận được chia cho hộp còn nhiều chỗ nhất.
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { q, kv } from './db.js';

/** Giới hạn của hộp thư chính (sửa ở Cài đặt, lưu trong kv) */
export function getLimits() {
  let saved = {};
  try { saved = JSON.parse(kv.get('limits') || '{}'); } catch {}
  // Tăng tốc tạm thời (vd gửi dồn email nhắc tồn): kv 'limits_boost' = {until, daily, hourly, minDelay, maxDelay}, hết hạn tự về mức thường
  let boost = null;
  try { boost = JSON.parse(kv.get('limits_boost') || 'null'); } catch {}
  if (boost && Date.now() < Date.parse(boost.until)) {
    const { until, ...b } = boost;
    return { ...config.limits, ...saved, ...b, boostUntil: until };
  }
  return { ...config.limits, ...saved };
}

const parseRamp = (s) => { try { return (JSON.parse(s || '[]') || []).map(Number).filter((n) => n > 0); } catch { return []; } };

/** Mọi hộp thư (chính trước). withPass=false khi trả về giao diện */
export function listSenders({ all = false, withPass = true } = {}) {
  const lim = getLimits();
  const primary = {
    id: 0, primary: true, active: 1, email: config.from.email.toLowerCase(), name: config.from.name,
    user: config.smtp.user, pass: config.smtp.pass, daily: lim.daily, hourly: lim.hourly, ramp: [], start_date: '',
  };
  const extra = q.all(`SELECT * FROM senders ${all ? '' : 'WHERE active=1'} ORDER BY id`).map((r) => ({
    ...r, primary: false, user: r.email, ramp: parseRamp(r.ramp), name: r.name || config.from.name,
  }));
  return [primary, ...extra].map((s) => (withPass ? s : { ...s, pass: undefined, hasPass: !!s.pass }));
}
export const findSender = (email) => listSenders().find((s) => s.email === String(email || '').toLowerCase()) || null;

/** Số email/ngày hộp thư được gửi hôm nay (có tăng dần theo tuần thì lấy mức của tuần hiện tại) */
export function senderDaily(s, d = new Date()) {
  if (!s.ramp?.length) return s.daily;
  const from = s.start_date ? new Date(s.start_date + 'T00:00:00') : d;
  const week = Math.max(0, Math.floor((d - from) / (7 * 864e5)));
  return s.ramp[Math.min(week, s.ramp.length - 1)];
}

// Thư cũ (trước khi có cột sender) tính cho hộp thư chính
const senderOf = `LOWER(COALESCE(sender, '${config.from.email.toLowerCase().replace(/'/g, "''")}'))`;
export const sentBy = (email, sinceIso) =>
  q.get(`SELECT COUNT(*) n FROM messages WHERE kind IN ('campaign','test','seed') AND status<>'failed' AND sent_at>=? AND ${senderOf}=?`,
    sinceIso, email.toLowerCase()).n;

// Hộp thư bị Gmail chặn tạm (hết hạn mức, sai mật khẩu): nghỉ riêng hộp đó
export const pausedUntil = (email) => Number(kv.get(`sender_pause:${email}`)) || 0;
export const pauseSender = (email, ms) => kv.set(`sender_pause:${email}`, Date.now() + ms);

const transports = new Map();
export function transportFor(s) {
  if (config.dryRun) return nodemailer.createTransport({ jsonTransport: true });
  const key = `${s.user}|${s.pass}`;
  if (!transports.has(key)) {
    transports.set(key, nodemailer.createTransport({
      host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465, auth: { user: s.user, pass: s.pass },
    }));
  }
  return transports.get(key);
}
