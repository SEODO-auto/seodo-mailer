// Các kiểu giao diện email theo nhận diện SEODO (không đặt logo đầu thư, theo yêu cầu CEO 04/11/2026). Cùng một bộ nội dung (tiêu đề lớn, đoạn văn, nút,
// thẻ dịch vụ, số liệu, chữ ký), mỗi kiểu trình bày khác nhau.
// Viết bằng bảng + style nội dòng để Gmail, Outlook, Apple Mail hiển thị giống nhau. Chỉ dùng màu trong Brand Kit.

const C = {
  red: '#E22E2D', redD: '#C8201F', navy: '#17132B', ink: '#0A0D14', g1: '#5D6475', g2: '#8A90A0',
  line: '#E4E6EC', bg: '#F3F4F7', tile: '#F5F6F8', white: '#FFFFFF',
};
const FONT = `'Be Vietnam Pro',Arial,Helvetica,sans-serif`;
const LOGO_URL = 'https://seodo.vn/wp-content/uploads/2026/07/logo-seodo.png';
const LOGO_GREY = '#9DA2A4';
export const CEO_PHOTO_URL = 'https://seodo.vn/wp-content/plugins/seodo-2026/assets/img/thai-doan-kien.jpg';

// Danh sách kiểu cho giao diện quản trị
export const LAYOUTS = [
  { key: 'brand', label: '1. Thông báo (kiểu Meta)', desc: 'Tiêu đề lớn, nút đỏ rộng, thẻ dịch vụ có nhãn màu' },
  { key: 'ceo', label: '2. Thư từ CEO', desc: 'Ảnh và tên anh Kiên ở đầu thư, nút viền, danh sách gọn' },
  { key: 'minimal', label: '3. Tối giản', desc: 'Nền trắng, gạch đỏ mảnh, link chữ thay cho nút; nhẹ nhất, dễ vào tab Chính nhất' },
  { key: 'grid', label: '4. Lưới 3 dịch vụ', desc: 'Ba ô dịch vụ đặt cạnh nhau, tự xếp dọc trên điện thoại' },
  { key: 'timeline', label: '5. Lộ trình đánh số', desc: 'Các thẻ thành các bước 01, 02, 03 nối bằng đường dọc' },
  { key: 'stats', label: '6. Số liệu nổi bật', desc: 'Dải số liệu lớn ngay dưới tiêu đề, tạo tin cậy trước khi đọc' },
  { key: 'accent', label: '7. Viền đỏ gọn', desc: 'Thẻ có viền đỏ bên trái, nút vừa chữ' },
];

const V = {
  brand: { bg: C.bg, head: 'plain', button: 'full', cards: 'tiles', stats: 'after' },
  ceo: { bg: C.bg, head: 'ceo', button: 'outline', cards: 'bullets', stats: 'none' },
  minimal: { bg: C.white, head: 'plain', button: 'link', cards: 'rows', stats: 'none', rule: true },
  grid: { bg: C.bg, head: 'plain', button: 'full', cards: 'grid', stats: 'after' },
  timeline: { bg: C.bg, head: 'plain', button: 'full', cards: 'timeline', stats: 'after' },
  stats: { bg: C.bg, head: 'plain', button: 'full', cards: 'rows', stats: 'top' },
  accent: { bg: C.bg, head: 'plain', button: 'auto', cards: 'bullets', stats: 'after', leftBorder: true },
};

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const row = (html, pad = '0 0 18px') => `<tr><td style="padding:${pad}">${html}</td></tr>`;
const table = (inner, attrs = 'width="100%"') => `<table role="presentation" ${attrs} cellpadding="0" cellspacing="0">${inner}</table>`;
const hr = () => row(table(`<tr><td style="border-top:1px solid ${C.line};font-size:0;line-height:0">&nbsp;</td></tr>`), '4px 0 0');

// Đoạn văn: "> " ở đầu đoạn thành khung nhấn mạnh; link trong chữ tự thành <a>
function paragraphs(text) {
  return text
    .trim()
    .split(/\n\s*\n/)
    .map((para) => {
      const quote = /^>\s?/.test(para);
      const inner = esc(para.replace(/^>\s?/gm, ''))
        .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, `<a href="$1" style="color:${C.red}">$1</a>`)
        .replace(/\n/g, '<br>');
      return quote
        ? row(table(`<tr><td style="background:${C.tile};border-left:3px solid ${C.red};padding:14px 18px;font:15px/1.65 ${FONT};color:${C.ink}">${inner}</td></tr>`))
        : `<tr><td style="padding:0 0 18px;font:16px/1.65 ${FONT};color:${C.ink}">${inner}</td></tr>`;
    })
    .join('');
}

/** Tách đoạn ký tên cuối thư ("Trân trọng,\nTên\nChức danh...") để dựng khối chữ ký riêng */
export function splitSignature(text) {
  const parts = text.trim().split(/\n\s*\n/);
  const last = parts[parts.length - 1] || '';
  if (parts.length > 1 && /^(trân trọng|thân mến|best regards|kính thư)/i.test(last.trim())) {
    return { body: parts.slice(0, -1).join('\n\n'), sign: last.trim().split('\n').map((l) => l.trim()).filter(Boolean) };
  }
  return { body: text, sign: null };
}

/** Văn bản thuần của phần thiết kế (cho bản text/plain đi kèm) */
export function designText(d) {
  const lines = [];
  if (d.cta_text && d.cta_url) lines.push(`${d.cta_text}: ${d.cta_url}`);
  if (d.cards?.length) {
    lines.push('', d.section_title || '');
    for (const c of d.cards) lines.push(`- ${c.title}: ${c.desc}`);
  }
  return lines.join('\n').trim();
}

function button(kind, text, url) {
  if (!text || !url) return '';
  const u = esc(url), t = esc(text);
  if (kind === 'link') {
    return row(`<a href="${u}" style="font:700 16px/1.4 ${FONT};color:${C.red};text-decoration:underline">${t}</a>`, '0 0 28px');
  }
  const full = kind === 'full';
  const outline = kind === 'outline';
  return row(
    table(
      `<tr><td align="center" bgcolor="${outline ? C.white : C.red}" style="border-radius:8px;${outline ? `border:2px solid ${C.red};` : ''}">
        <a href="${u}" style="display:${full ? 'block' : 'inline-block'};padding:${full ? '15px 20px' : '13px 26px'};font:700 16px/1.2 ${FONT};color:${outline ? C.red : C.white};text-decoration:none;border-radius:8px">${t}</a>
      </td></tr>`,
      full ? 'width="100%"' : ''
    ),
    '8px 0 28px'
  );
}

function sectionHead(d) {
  if (!d.section_title) return '';
  return row(
    table(`<tr>
      <td valign="top" style="padding:2px 12px 0 0">${table(`<tr><td width="30" height="30" align="center" bgcolor="${C.red}" style="border-radius:15px;font:700 16px/30px Arial,sans-serif;color:${C.white}">&#10003;</td></tr>`, '')}</td>
      <td valign="top">
        <div style="font:700 21px/1.3 ${FONT};color:${C.navy}">${esc(d.section_title)}</div>
        ${d.section_sub ? `<div style="font:15px/1.5 ${FONT};color:${C.g1};padding-top:4px">${esc(d.section_sub)}</div>` : ''}
      </td></tr>`, ''),
    '28px 0 18px'
  );
}

const badgeOf = (c, i) => esc(c.badge || String(i + 1).padStart(2, '0'));
const tileColor = (i) => (i % 2 ? C.navy : C.red);

const CARD_STYLES = {
  // Thẻ xám bo góc, ô nhãn màu bên trái (giống danh sách quảng cáo trong email Meta)
  tiles: (cards) => cards.map((c, i) => row(table(`<tr><td bgcolor="${C.tile}" style="border-radius:12px;padding:16px">
      ${table(`<tr>
        <td width="64" valign="top" style="padding-right:16px">${table(`<tr><td width="64" height="64" align="center" valign="middle" bgcolor="${tileColor(i)}" style="border-radius:10px;font:800 15px/1.1 ${FONT};color:${C.white};letter-spacing:.5px">${badgeOf(c, i)}</td></tr>`, '')}</td>
        <td valign="middle"><div style="font:700 17px/1.35 ${FONT};color:${C.ink}">${esc(c.title)}</div>
          <div style="font:14px/1.5 ${FONT};color:${C.g1};padding-top:4px">${esc(c.desc)}</div></td></tr>`)}
    </td></tr>`), '0 0 12px')).join(''),

  // Ba ô cạnh nhau, tự xuống dòng trên màn hình hẹp (không cần media query)
  grid: (cards) => row(`<div style="font-size:0;text-align:center">${cards.map((c, i) => `
      <div class="gcol" style="display:inline-block;vertical-align:top;width:100%;max-width:168px">
        ${table(`<tr><td style="padding:5px">${table(`<tr><td bgcolor="${C.tile}" style="border-radius:12px;padding:18px 14px;text-align:left;height:150px" valign="top">
          ${table(`<tr><td width="44" height="44" align="center" bgcolor="${tileColor(i)}" style="border-radius:8px;font:800 13px/1 ${FONT};color:${C.white}">${badgeOf(c, i)}</td></tr>`, '')}
          <div style="font:700 15px/1.35 ${FONT};color:${C.ink};padding-top:12px">${esc(c.title)}</div>
          <div style="font:13px/1.5 ${FONT};color:${C.g1};padding-top:4px">${esc(c.desc)}</div>
        </td></tr>`)}</td></tr>`)}
      </div>`).join('')}</div>`, '0 0 12px'),

  // Các bước đánh số, giữa các bước có vạch dọc (ô bảng tô màu, không dùng gradient vì Gmail bỏ)
  timeline: (cards) => row(table(cards.map((c, i) => `<tr>
      <td width="44" valign="top">
        ${table(`<tr><td width="44" height="44" align="center" bgcolor="${C.red}" style="border-radius:22px;font:800 15px/44px ${FONT};color:${C.white}">${String(i + 1).padStart(2, '0')}</td></tr>`, '')}
      </td>
      <td valign="top" style="padding:0 0 0 16px">
        <div style="font:700 17px/1.35 ${FONT};color:${C.ink};padding-top:10px">${esc(c.title)}</div>
        <div style="font:14px/1.55 ${FONT};color:${C.g1};padding-top:4px">${esc(c.desc)}</div>
      </td></tr>
      ${i < cards.length - 1 ? `<tr><td width="44" align="center" style="padding:6px 0">${table(`<tr><td width="2" height="22" bgcolor="${C.line}" style="font-size:0;line-height:0">&nbsp;</td></tr>`, '')}</td><td></td></tr>` : ''}`).join('')), '0 0 12px'),

  // Dòng chữ đơn giản ngăn bằng đường kẻ
  rows: (cards) => cards.map((c, i) => row(`
      <div style="border-top:${i ? `1px solid ${C.line}` : `2px solid ${C.red}`};padding-top:14px">
        <div style="font:700 16px/1.4 ${FONT};color:${C.navy}">${esc(c.title)}</div>
        <div style="font:14px/1.55 ${FONT};color:${C.g1};padding-top:3px">${esc(c.desc)}</div>
      </div>`, '0 0 14px')).join(''),

  // Ô vuông đỏ nhỏ trước mỗi dòng
  bullets: (cards) => cards.map((c) => row(table(`<tr>
      <td width="18" valign="top" style="padding-top:8px">${table(`<tr><td width="8" height="8" bgcolor="${C.red}" style="font-size:0;line-height:0">&nbsp;</td></tr>`, '')}</td>
      <td valign="top" style="font:15px/1.6 ${FONT};color:${C.ink}"><b style="color:${C.navy}">${esc(c.title)}.</b> <span style="color:${C.g1}">${esc(c.desc)}</span></td>
    </tr>`), '0 0 12px')).join(''),
};

const STATS = [['1.000+', 'doanh nghiệp đã tăng trưởng'], ['50+', 'khách hàng Big Corp'], ['Từ 2016', '10 năm làm Search']];
function statsRow(big) {
  return row(table(`<tr>${STATS.map(([n, l], i) => `
      <td width="33%" align="center" valign="top" style="padding:${big ? '18px 4px' : '12px 4px'};${i ? `border-left:1px solid ${C.line};` : ''}">
        <div style="font:800 ${big ? 28 : 22}px/1.2 ${FONT};color:${C.red}">${n}</div>
        <div style="font:13px/1.4 ${FONT};color:${C.g1};padding-top:4px">${l}</div>
      </td>`).join('')}</tr>`), big ? '0 0 26px' : '12px 0 4px');
}

function signature(sign, withName = true) {
  if (!sign) return '';
  return hr() + row(`<div style="font:15px/1.6 ${FONT};color:${C.ink}">
      ${esc(sign[0])}<br>
      ${withName && sign[1] ? `<span style="font-weight:700;font-size:17px;color:${C.navy}">${esc(sign[1])}</span><br>` : ''}
      ${sign.slice(withName ? 2 : 1).map((l) => `<span style="color:${C.g1}">${esc(l)}</span>`).join('<br>')}
    </div>`, '22px 0 0');
}


/**
 * d: { layout, headline, cta_text, cta_url, section_title, section_sub, cards:[{badge,title,desc}], stats }
 * Các trường của d đã được ghép biến ({{brand}}...) trước khi vào đây.
 */
/**
 * Khối chân thư navy: logo trong ô trắng, câu định vị, website | hotline | email,
 * tên công ty + địa chỉ, link huỷ nhận (nếu bật). Bỏ câu "Email này được gửi tới..." theo CEO 04/11/2026.
 * f: { company, address, tagline, website, hotline, email, recipient, xung }
 */
export function footerBlock(f, unsubUrl) {
  const sep = `<span style="color:${C.g1};padding:0 10px">|</span>`;
  const site = f.website ? `<a href="https://${esc(f.website.replace(/^https?:\/\//, ''))}" style="color:${C.white};text-decoration:none;font-weight:700">${esc(f.website)}</a>` : '';
  const hot = f.hotline ? `<span style="color:${LOGO_GREY}">Hotline ${esc(f.hotline)}</span>` : '';
  const mail = f.email ? `<a href="mailto:${esc(f.email)}" style="color:${C.white};text-decoration:none;font-weight:700">${esc(f.email)}</a>` : '';
  return `<tr><td class="foot" align="center" bgcolor="${C.navy}" style="background:${C.navy};border-radius:0 0 16px 16px;padding:40px 40px 36px">
    ${table(`<tr><td bgcolor="${C.white}" style="background:${C.white};border-radius:14px;padding:16px 34px">
      <img src="${LOGO_URL}" width="200" height="37" alt="SEODO" style="display:block;border:0;width:200px;height:auto">
    </td></tr>`, 'align="center"')}
    ${f.tagline ? `<div style="font:15px/1.5 ${FONT};color:${LOGO_GREY};padding-top:16px">${esc(f.tagline)}</div>` : ''}
    <div style="font:16px/1.7 ${FONT};color:${C.white};padding-top:22px">${[site, hot, mail].filter(Boolean).join(sep)}</div>
    <div style="font:14px/1.65 ${FONT};color:${C.g2};padding-top:22px">
      ${esc([f.company, f.address].filter(Boolean).join(', '))}${f.company || f.address ? '.' : ''}
      ${unsubUrl ? `<br><a href="${unsubUrl}" style="color:${C.g2};text-decoration:underline">Huỷ nhận email</a>` : ''}
    </div>
  </td></tr>`;
}

export function brandEmail({ d, bodyText, sign, unsubUrl, footer, pixel, preheader }) {
  const v = V[d.layout] || V.brand;
  const headline = d.headline ? d.headline.charAt(0).toUpperCase() + d.headline.slice(1) : '';
  const cards = (d.cards || []).filter((c) => c.title);
  const pad = v.leftBorder ? '36px 40px 36px 34px' : '44px 48px';

  let top = '';
  if (v.rule) top += row(table(`<tr><td width="56" height="3" bgcolor="${C.red}" style="font-size:0;line-height:0">&nbsp;</td><td></td></tr>`), '0 0 28px');
  if (v.head === 'ceo') {
    top += row(table(`<tr>
      <td width="76" valign="middle" style="padding-right:16px"><img src="${CEO_PHOTO_URL}" width="76" height="76" alt="Thái Doãn Kiên" style="display:block;border:0;border-radius:12px;width:76px;height:76px"></td>
      <td valign="middle"><div style="font:700 18px/1.3 ${FONT};color:${C.navy}">Thái Doãn Kiên</div>
        <div style="font:14px/1.5 ${FONT};color:${C.g1}">CEO, SEODO · Search Growth Partner</div></td></tr>`), '0 0 26px');
  }
  if (headline && v.head !== 'navy') {
    top += `<tr><td class="h1" style="padding:0 0 ${v.head === 'ceo' ? 20 : 26}px;font:700 ${v.head === 'ceo' ? 24 : 28}px/1.3 ${FONT};color:${C.navy}">${esc(headline)}</td></tr>`;
  }
  if (v.stats === 'top' && d.stats) top += statsRow(true);

  const section = cards.length ? hr() + sectionHead(d) + (CARD_STYLES[v.cards] || CARD_STYLES.tiles)(cards) : '';
  const navyHead = v.head === 'navy' && headline
    ? `<tr><td class="hero" bgcolor="${C.navy}" style="background:${C.navy};padding:36px 48px 34px;border-radius:16px 16px 0 0">
        <div style="font:700 12px/1 ${FONT};letter-spacing:1.5px;color:${C.red};text-transform:uppercase">SEODO · Search Growth Partner</div>
        <div class="h1" style="font:700 28px/1.3 ${FONT};color:${C.white};padding-top:14px">${esc(headline)}</div>
      </td></tr>`
    : '';

  const content = table(
    top +
      paragraphs(bodyText) +
      button(d.cta_style === 'link' ? 'link' : v.button, d.cta_text, d.cta_url) +
      section +
      (v.stats === 'after' && d.stats ? statsRow(false) : '') +
      signature(sign)
  );

  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<style>
  @media (max-width:620px){ .gcol{max-width:100% !important} .card{padding:28px 20px !important} .hero{padding:28px 20px !important} .h1{font-size:23px !important} .foot{padding:30px 18px 28px !important} }
</style></head>
<body style="margin:0;padding:0;background:${v.bg}">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${v.bg}" style="background:${v.bg}">
  <tr><td align="center" style="padding:${v.bg === C.white ? '20px 12px 32px' : '28px 12px 40px'}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
      ${navyHead}
      <tr><td class="card" bgcolor="${C.white}" style="background:${C.white};padding:${v.bg === C.white ? '8px 24px' : pad};${
        navyHead ? 'border-radius:0' : 'border-radius:16px 16px 0 0'};${v.leftBorder ? `border-left:6px solid ${C.red};` : ''}">
        ${content}
      </td></tr>
      ${footerBlock(footer, unsubUrl)}
    </table>
  </td></tr>
</table>
${pixel}
</body></html>`;
}
