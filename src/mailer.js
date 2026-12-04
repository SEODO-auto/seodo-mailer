import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { config } from './config.js';
import { kv } from './db.js';
import { brandEmail, splitSignature, designText, footerBlock } from './design.js';
import { industryPhrase } from './aicheck.js';
import { transportFor } from './senders.js';

let transport;
export function getTransport() {
  if (transport) return transport;
  transport = config.dryRun
    ? nodemailer.createTransport({ jsonTransport: true })
    : nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.port === 465,
        auth: { user: config.smtp.user, pass: config.smtp.pass },
      });
  return transport;
}

export const newToken = () => crypto.randomBytes(9).toString('base64url');
export const messageIdFor = (token) => `<${token}@${config.from.domain}>`;

// Khoá ký link click, sinh một lần và lưu trong DB
function secret() {
  let s = kv.get('link_secret');
  if (!s) kv.set('link_secret', (s = crypto.randomBytes(24).toString('hex')));
  return s;
}
export const signUrl = (token, url) =>
  crypto.createHmac('sha256', secret()).update(`${token}|${url}`).digest('base64url').slice(0, 16);

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// {{name}}, {{company}}, {{name|anh/chị}} (giá trị dự phòng sau dấu |)
// Giá trị dự phòng được chứa biến khác: {{ai_subject|đề xuất hợp tác với {{company}}}} (xử lý từ trong ra)
export function render(tpl, contact) {
  let out = String(tpl || '');
  for (let i = 0; i < 4; i++) {
    const next = out.replace(/\{\{\s*(\w+)\s*(?:\|([^{}]*))?\}\}/g, (_, key, fallback) => {
      const v = contact?.[key];
      return (v != null && String(v).trim()) || (fallback ?? '').trim();
    });
    if (next === out) break;
    out = next;
  }
  // Dòng chỉ chứa biến rỗng (vd {{opener}} chưa có) thì bỏ để không thừa khoảng trắng
  return out.replace(/\n{3,}/g, '\n\n');
}

function textToHtml(text) {
  return text
    .trim()
    .split(/\n\s*\n/)
    .map((para) => {
      const html = esc(para)
        .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1">$1</a>')
        .replace(/\n/g, '<br>');
      return `<p style="margin:0 0 14px">${html}</p>`;
    })
    .join('\n');
}

function htmlToText(html) {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Dựng nội dung email: cá nhân hoá, footer huỷ đăng ký, pixel mở, link click có chữ ký.
 * Thân email viết dạng văn bản thường (khuyến nghị cho email chào hàng) hoặc HTML nếu bắt đầu bằng "<".
 */
// Xưng hô khớp lời chào: "Chào chị Hiền," -> chị; "Chào anh Thái," -> anh; còn lại anh/chị
export function pronounOf(greeting) {
  const g = String(greeting || '').trim().toLowerCase();
  // Không dùng \b: chữ có dấu (ị) không được JS coi là ký tự chữ
  if (/^chào chị(?=[\s,]|$)/.test(g)) return 'chị';
  if (/^chào anh(?=[\s,]|$)/.test(g) && !/^chào anh\s*\/\s*chị/.test(g)) return 'anh';
  return 'anh/chị';
}

// Gắn UTM cho link về website của mình (mặc định seodo.vn, đổi bằng UTM_DOMAINS trong .env) để GA4 tách được khách từ email.
// Link đã có utm_source thì giữ nguyên; link tới chính mailer (huỷ nhận, đo click) không gắn.
const utmDomains = (process.env.UTM_DOMAINS || 'seodo.vn').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export function addUtm(url, utm) {
  if (!utm) return url;
  let u;
  try { u = new URL(url); } catch { return url; }
  const host = u.hostname.toLowerCase();
  if (host === new URL(config.publicUrl).hostname || !utmDomains.some((d) => host === d || host.endsWith('.' + d))) return url;
  if (u.searchParams.has('utm_source')) return url;
  u.searchParams.set('utm_source', 'seodo-mailer');
  u.searchParams.set('utm_medium', 'email');
  if (utm.campaign) u.searchParams.set('utm_campaign', slug(utm.campaign));
  if (utm.content) u.searchParams.set('utm_content', slug(utm.content));
  return u.toString();
}

export function buildMessage({ subject, body, contact, token, trackOpens = true, trackClicks = true, design = null, from = null, utm = null, preview = '' }) {
  const fromEmail = from?.email || config.from.email;
  const track = config.trackingReachable;
  const unsubUrl = `${config.publicUrl}/u/${token}`;
  const xung = pronounOf(contact?.greeting);
  contact = { ...contact, xung, Xung: xung.charAt(0).toUpperCase() + xung.slice(1), sender: fromEmail, nganh: industryPhrase(contact?.industry) };
  const bodyR = render(body, contact); // đoạn bắt đầu bằng "> " thành khung nhấn mạnh ở bản thiết kế
  const isHtml = /^\s*</.test(bodyR);
  // Chân thư ghi email liên hệ là hộp đang gửi (trừ khi .env đặt FOOTER_EMAIL riêng)
  const footer = { ...config.footer, email: process.env.FOOTER_EMAIL || fromEmail, recipient: contact.email || '', xung };
  const pixel = track && trackOpens ? `<img src="${config.publicUrl}/o/${token}.gif" width="1" height="1" alt="" style="display:block;border:0">` : '';
  let plainBody = bodyR.replace(/^>\s?/gm, '');
  // Tuỳ chọn chống tab Quảng cáo (mặc định bật như chuẩn thư marketing)
  const unsubHeader = design?.unsub_header !== false;
  const unsubLink = design?.unsub_link !== false;

  // Preview Text: dòng chữ xám hộp thư hiện cạnh tiêu đề (đặt riêng cho từng email, có thể dùng biến)
  const previewText = render(preview || '', contact).replace(/\s+/g, ' ').trim().slice(0, 200);
  let html;
  let text = isHtml ? htmlToText(bodyR) : plainBody.trim();
  if (design?.layout && design.layout !== 'plain' && !isHtml) {
    // Ghép biến cho các chữ trong phần thiết kế
    const d = {
      ...design,
      headline: render(design.headline, contact),
      cta_text: render(design.cta_text, contact),
      cta_url: render(design.cta_url, contact),
      section_title: render(design.section_title, contact),
      section_sub: render(design.section_sub, contact),
      cards: (design.cards || []).map((c) => ({ badge: render(c.badge, contact), title: render(c.title, contact), desc: render(c.desc, contact) })),
    };
    const { body: main, sign } = splitSignature(bodyR);
    // Dòng xem trước lấy đoạn mở đầu AI viết, chỉ khi mẫu có dùng phần AI viết (mẫu khác thì để trống, tránh lệch nội dung)
    const preheader = previewText || (/\{\{\s*(opener|greeting|ai_subject|prompts|ai_finding)\b/.test(body) ? render(contact.opener || '', contact).slice(0, 110) : '');
    html = brandEmail({ d, bodyText: main, sign, unsubUrl: unsubLink ? unsubUrl : null, footer, pixel, preheader });
    const extra = designText(d);
    if (extra) text = `${splitSignature(plainBody).body.trim()}\n\n${extra}\n\n${(splitSignature(plainBody).sign || []).join('\n')}`.trim();
  } else {
    // Thư tay: link nút (nếu có) thành 1 dòng chữ ngay trước chữ ký
    const ctaText = render(design?.cta_text, contact), ctaUrl = render(design?.cta_url, contact);
    if (!isHtml && design && ctaText && /^https?:\/\//.test(ctaUrl)) {
      const { body: main, sign } = splitSignature(plainBody);
      plainBody = `${main.trim()}\n\n${ctaText}: ${ctaUrl}${sign ? `\n\n${sign.join('\n')}` : ''}`;
      text = plainBody.trim();
    }
    html = isHtml ? bodyR : textToHtml(plainBody);
  }

  if (utm) {
    html = html.replace(/href="(https?:\/\/[^"]+)"/g, (_, url) => `href="${addUtm(url.replace(/&amp;/g, '&'), utm).replace(/&/g, '&amp;')}"`);
    text = text.replace(/https?:\/\/[^\s<>()]+[^\s<>().,;:!?]/g, (url) => addUtm(url, utm));
  }
  // Link bẫy: người đọc không thấy, chỉ máy quét bảo mật (bấm mọi link) mới mở. Có lượt vào link này thì click sát giờ đó là máy quét.
  const trap = track && trackClicks
    ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all" aria-hidden="true"><a href="${config.publicUrl}/h/${token}" tabindex="-1" style="color:transparent;font-size:1px">&#8203;</a></div>`
    : '';
  if (track && trackClicks) {
    html = html.replace(/href="(https?:\/\/[^"]+)"/g, (_, url) => {
      const raw = url.replace(/&amp;/g, '&');
      return `href="${config.publicUrl}/c/${token}?u=${encodeURIComponent(raw)}&s=${signUrl(token, raw)}"`;
    });
  }

  // Chân thư cho kiểu thư tay và bản chữ: cùng thông tin với khối navy nhưng dạng chữ nhỏ
  const f = footer;
  const contactLine = [f.website, f.hotline && `Hotline ${f.hotline}`, f.email].filter(Boolean).join(' | ');
  const legal = [f.company, f.address].filter(Boolean).join(', ');
  const footerHtml =
    `<p style="margin:28px 0 0;padding-top:14px;border-top:1px solid #E4E6EC;font-size:12px;line-height:1.6;color:#8A90A0">` +
    `<b style="color:#5D6475">SEODO</b> · ${esc(f.tagline)}<br>${esc(contactLine)}<br>${esc(legal)}${legal ? '.' : ''}<br>` +
    `${unsubLink ? `<a href="${unsubUrl}" style="color:#8A90A0">Huỷ nhận email</a>` : ''}</p>`;
  const footerText = `\n\n--\nSEODO · ${f.tagline}\n${contactLine}\n${legal}${legal ? '.' : ''}${unsubLink ? `\nHuỷ nhận email: ${unsubUrl}` : ''}`;
  const isBrand = /^<!doctype/i.test(html);

  return {
    subject: config.subjectPrefix + render(subject, contact),
    preview: previewText,
    html: isBrand
      ? html.replace(/<\/body>/i, `${trap}</body>`)
      : `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#0A0D14">${previewText ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(previewText)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>` : ''}${html}${footerHtml}${trap}${pixel}</div>`,
    text: text + footerText,
    headers: unsubHeader
      ? {
          'List-Unsubscribe': `<${unsubUrl}>, <mailto:${fromEmail}?subject=unsubscribe>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        }
      : {},
  };
}

/** from: hộp thư gửi (từ senders.js); bỏ trống = hộp thư chính */
export async function sendRaw({ to, subject, html, text, token, inReplyTo, references, headers, from = null }) {
  return (from ? transportFor(from) : getTransport()).sendMail({
    from: { name: from?.name || config.from.name, address: from?.email || config.from.email },
    to,
    subject,
    html,
    text,
    messageId: token ? messageIdFor(token) : undefined,
    inReplyTo,
    references,
    headers,
  });
}

export async function verifySmtp() {
  if (config.dryRun) return { ok: true, note: 'Đang ở chế độ DRY_RUN, không kết nối SMTP thật' };
  if (!config.smtp.pass) return { ok: false, note: 'Chưa khai báo SMTP_PASS trong .env' };
  try {
    await getTransport().verify();
    return { ok: true, note: `Đăng nhập SMTP ${config.smtp.host} bằng ${config.smtp.user} thành công` };
  } catch (err) {
    return { ok: false, note: err.message };
  }
}
