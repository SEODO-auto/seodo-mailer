const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => Number(n || 0).toLocaleString('vi-VN');
const dt = (s) => (s ? new Date(s).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }) : '-');
const view = $('#view');

async function api(path, opts = {}) {
  const res = await fetch('/admin/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = ''), 3500);
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

const STATUS = {
  active: ['Đang dùng', 'ok'], replied: ['Đã phản hồi', 'ok'], unsubscribed: ['Đã huỷ', 'warn'], bounced: ['Bounce', 'bad'], invalid: ['Không hợp lệ', 'bad'],
  draft: ['Nháp', ''], running: ['Đang chạy', 'ok'], paused: ['Tạm dừng', 'warn'], done: ['Xong', ''],
};
const CHECK = {
  not_mentioned: ['Chưa xuất hiện', 'bad'], partial: ['Thiếu / vị trí thấp', 'warn'], mentioned: ['Luôn trong top 3', 'ok'], error: ['Lỗi kiểm tra', ''],
};
const checkBadge = (s) => (s ? `<span class="badge ${CHECK[s]?.[1] || ''}">${CHECK[s]?.[0] || s}</span>` : '<span class="muted small">chưa kiểm tra</span>');
const badge = (s) => `<span class="badge ${STATUS[s]?.[1] || ''}">${esc(STATUS[s]?.[0] || s)}</span>`;
const PLACE = {
  inbox: ['Inbox (Chính)', 'res-inbox'], promotions: ['Tab Quảng cáo', ''], other_tab: ['Tab khác', ''],
  spam: ['SPAM', 'res-spam'], missing: ['Chưa thấy', 'muted'], pending: ['Đang chờ', 'muted'], error: ['Lỗi', 'res-spam'],
};
const place = (r) => `<span class="${PLACE[r.result]?.[1] || ''}">${PLACE[r.result]?.[0] || r.result}</span>${r.folder && r.result !== 'inbox' ? ` <span class="muted small">(${esc(r.folder)})</span>` : ''}`;

// Bảng các hộp thư gửi trong Cài đặt: lượt gửi hôm nay, giới hạn, tình trạng đọc thư trả lời
async function renderSenders() {
  const list = await api('/settings/senders');
  const box = $('#sdList');
  if (!box) return;
  box.innerHTML = `<table>
    <tr><th>Hộp thư</th><th>Hôm nay</th><th>Giới hạn</th><th>Đọc thư trả lời</th><th></th></tr>
    ${list.map((s) => `<tr data-id="${s.id}">
      <td><b>${esc(s.email)}</b>${s.primary ? ' <span class="badge">chính</span>' : ''}${s.active ? '' : ' <span class="badge warn">đang tắt</span>'}<div class="small muted">${esc(s.name || '')}</div></td>
      <td>${s.sentToday}/${s.todayCap}${s.pausedUntil ? `<div class="small" style="color:var(--red)">Gmail chặn tạm, gửi lại lúc ${dt(s.pausedUntil)}</div>` : ''}</td>
      <td class="small">${s.ramp?.length ? `tăng dần ${s.ramp.join(' → ')}/ngày theo tuần` : `${s.daily}/ngày`} · ${s.hourly}/giờ${s.primary ? '<div class="muted">sửa ở ô "Giới hạn hộp thư gửi"</div>' : ''}</td>
      <td class="small">${s.inbox?.lastRun ? `${dt(s.inbox.lastRun)}${s.inbox.lastError ? ` · <span style="color:var(--red)">lỗi: ${esc(s.inbox.lastError)}</span>` : ' ✓'}` : '<span class="muted">chưa đọc</span>'}</td>
      <td>${s.primary ? '' : `<div class="row" style="gap:6px;flex-wrap:nowrap">
        <button class="btn ghost small sdEdit">Sửa giới hạn</button>
        <button class="btn ghost small sdToggle">${s.active ? 'Tắt' : 'Bật'}</button>
        <button class="btn ghost small sdDel">Xoá</button></div>`}</td>
    </tr>`).join('')}
  </table>`;
  const byId = (tr) => list.find((s) => s.id === Number(tr.dataset.id));
  const save = (s, patch) => api('/settings/senders/' + s.id, { method: 'PUT', body: { name: s.name, daily: s.daily, hourly: s.hourly, ramp: s.ramp, start_date: s.start_date, active: !!s.active, ...patch } });
  box.querySelectorAll('.sdToggle').forEach((b) => (b.onclick = run(async () => { const s = byId(b.closest('tr')); await save(s, { active: !s.active }); renderSenders(); refreshState(); })));
  box.querySelectorAll('.sdDel').forEach((b) => (b.onclick = run(async () => {
    const s = byId(b.closest('tr'));
    if (!confirm(`Xoá ${s.email} khỏi danh sách gửi? Email nhắc lại của người đã nhận từ hộp này sẽ chuyển sang hộp khác.`)) return;
    await api('/settings/senders/' + s.id, { method: 'DELETE' }); renderSenders(); refreshState();
  })));
  box.querySelectorAll('.sdEdit').forEach((b) => (b.onclick = run(async () => {
    const s = byId(b.closest('tr'));
    const v = prompt(`Giới hạn cho ${s.email}: nhập "email/ngày, email/giờ" (vd 50, 12), hoặc "tăng dần: 20 35 50, 12"`, s.ramp?.length ? `tăng dần: ${s.ramp.join(' ')}, ${s.hourly}` : `${s.daily}, ${s.hourly}`);
    if (!v) return;
    const [a, h] = v.split(',').map((x) => x.trim());
    const ramp = /tăng dần/i.test(a) ? a.replace(/tăng dần:?/i, '').trim().split(/\s+/).map(Number).filter(Boolean) : [];
    await save(s, { daily: ramp[0] || Number(a) || s.daily, hourly: Number(h) || s.hourly, ramp });
    renderSenders(); refreshState();
  })));
}

/* ---------------- Thanh trạng thái gửi ---------------- */
async function refreshState() {
  try {
    const o = await api('/overview');
    const s = o.sending;
    let txt = `Hôm nay ${s.sentToday}/${s.daily}`;
    if (s.dryRun) txt += ' · DRY RUN';
    if (s.pausedUntil) txt += ' · TẠM DỪNG';
    else if (!s.inWindow) txt += ' · ngoài giờ gửi';
    else if (s.queuedNow) txt += ` · chờ gửi ${s.queuedNow}`;
    $('#sendState').textContent = txt;
    return o;
  } catch { return null; }
}

/* ---------------- Tổng quan ---------------- */
async function renderOverview() {
  const o = await refreshState();
  const h = await api('/health');
  const t = o.total, s = o.sending;
  const max = Math.max(1, ...o.days.map((d) => d.sent));
  const placeLast = o.placement[0];
  view.innerHTML = `
  <h2>Tổng quan</h2>
  <div class="kpis">
    <div class="kpi"><span>Người đã nhận</span><b>${fmt(t.reached)}</b><small>${fmt(t.sent)} email đã gửi</small></div>
    <div class="kpi"><span>Tỷ lệ mở</span><b>${t.openRate}%</b><small>${fmt(t.opened)} người mở</small></div>
    <div class="kpi"><span>Tỷ lệ click</span><b>${t.clickRate}%</b><small>${fmt(t.clicked)} người click</small></div>
    <div class="kpi"><span>Tỷ lệ phản hồi</span><b>${t.replyRate}%</b><small>${fmt(t.replied)} người trả lời</small></div>
    <div class="kpi ${t.bounceRate > 2 ? 'alert' : ''}"><span>Bounce</span><b>${t.bounceRate}%</b><small>${fmt(t.bounced)} địa chỉ lỗi · nên &lt; 2%</small></div>
    <div class="kpi"><span>Huỷ nhận</span><b>${t.unsubRate}%</b><small>${fmt(t.unsubscribed)} người</small></div>
  </div>

  <div class="grid2">
    <div class="card">
      <div class="row"><h3>14 ngày gần nhất</h3><span class="sp"></span>
        <div class="legend"><span><i></i>Đã gửi</span><span><i class="r"></i>Phản hồi</span></div></div>
      <div class="bars">${o.days.map((d) => `
        <div class="bar" title="${d.day}: gửi ${d.sent}, mở ${d.opened}, phản hồi ${d.replied}, bounce ${d.bounced}">
          <em>${d.sent || ''}</em>
          <div class="pair"><i style="height:${(d.sent / max) * 100}%"></i><i class="r" style="height:${d.replied ? Math.max(3, (d.replied / max) * 100) : 0}%"></i></div>
          <span>${d.day.slice(8)}/${d.day.slice(5, 7)}</span>
        </div>`).join('')}
      </div>
    </div>
    <div class="card">
      <h3>Vào inbox hay spam?</h3>
      ${placeLast ? `<p class="small muted">Lần kiểm tra gần nhất: ${dt(placeLast.created_at)} · ${esc(placeLast.campaign || '')}</p>
        <table>${placeLast.results.map((r) => `<tr><td>${esc(r.seed)}</td><td>${place(r)}</td></tr>`).join('')}</table>`
        : `<p class="muted">Chưa chạy kiểm tra. Vào tab <b>Kiểm tra rác</b> để gửi thử tới hộp thư mồi.</p>`}
      <h3 style="margin-top:16px">Xác thực tên miền ${esc(h.domain.domain)}</h3>
      ${h.domain.checks.map((c) => `<div class="check"><div class="k">${c.key}</div>
        <div>${c.ok ? (c.warn ? '<span class="badge warn">Đạt tối thiểu</span>' : '<span class="badge ok">Đạt</span>') : '<span class="badge bad">Thiếu</span>'}
        <div class="small">${esc(c.advice)}</div></div></div>`).join('')}
    </div>
  </div>

  <div class="card">
    <h3>Theo chiến dịch</h3>
    ${o.campaigns.length ? `<div class="tbl"><table>
      <tr><th>Chiến dịch</th><th>Trạng thái</th><th class="n">Người nhận</th><th class="n">Còn chờ</th><th class="n">Đã gửi</th><th class="n">Mở</th><th class="n">Click</th><th class="n">Phản hồi</th><th class="n">Bounce</th><th class="n">Huỷ</th></tr>
      ${o.campaigns.map((c) => `<tr><td>${esc(c.name)} <span class="muted small">${c.stepCount} email</span></td><td>${badge(c.status)}</td>
        <td class="n">${fmt(c.enrolled)}</td><td class="n">${fmt(c.pending)}</td><td class="n">${fmt(c.sent)}</td>
        <td class="n">${c.openRate}%</td><td class="n">${c.clickRate}%</td><td class="n"><b>${fmt(c.replied)}</b> · ${c.replyRate}%</td>
        <td class="n">${c.bounceRate}%</td><td class="n">${fmt(c.unsubscribed)}</td></tr>`).join('')}
    </table></div>` : '<div class="empty">Chưa có chiến dịch nào.</div>'}
  </div>

  <div class="card small muted">
    Danh bạ: ${Object.entries(o.contacts).map(([k, v]) => `${STATUS[k]?.[0] || k} ${fmt(v)}`).join(' · ') || 'trống'}.
    Hộp thư phản hồi: ${o.inbox.lastRun ? `kiểm tra lúc ${dt(o.inbox.lastRun)}` : 'chưa kiểm tra'}${o.inbox.lastError ? ` · <b style="color:var(--red)">lỗi: ${esc(o.inbox.lastError)}</b>` : ''}.
    ${s.lastError ? `<br>Lỗi gửi gần nhất: <b style="color:var(--red)">${esc(s.lastError.text)}</b>` : ''}
    ${o.botEvents ? `<br>Đã loại ${fmt(o.botEvents)} lượt mở/click do bộ quét bảo mật tự động.` : ''}
    <br>Tỷ lệ mở chỉ mang tính tham khảo: Apple Mail tự tải ảnh (mở ảo), Outlook doanh nghiệp hay chặn ảnh (mất lượt mở). Phản hồi là chỉ số đáng tin nhất.
  </div>`;
}

/* ---------------- Lịch gửi ---------------- */
const DAYS = [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [7, 'CN']];
const today = () => new Date().toLocaleDateString('sv-SE');
const DEFAULT_SCHEDULE = () => ({ start_date: today(), days: [1, 2, 3, 4, 5], start: '08:30', end: '17:00', daily: 20 });
// Số email/ngày theo tuần (khớp dailyFor trong src/worker.js)
const dailyOn = (s, d) => {
  if (!s.ramp?.length) return s.daily;
  const from = s.start_date ? new Date(s.start_date + 'T00:00:00') : d;
  return s.ramp[Math.min(Math.max(0, Math.floor((d - from) / (7 * 864e5))), s.ramp.length - 1)];
};
const scheduleText = (s) => `${s.days.length === 7 ? 'Mọi ngày' : s.days.map((d) => DAYS[d - 1][1]).join(', ')} · ${s.start}–${s.end} · ${s.ramp?.length ? `tăng dần ${s.ramp.join(' → ')} email/ngày theo tuần` : s.daily ? `${s.daily} email/ngày` : 'theo giới hạn hộp thư'}${s.start_date && s.start_date > today() ? ` · bắt đầu ${s.start_date.split('-').reverse().join('/')}` : ''}`;
// Ước lượng ngày gửi xong: số email còn lại / số email mỗi ngày, chỉ tính ngày được gửi
function estimateFinish(s, remaining, lim) {
  if (!remaining) return '';
  const perDay = (x) => Math.max(1, Math.min(dailyOn(s, x) || lim.daily, lim.daily));
  let left = remaining, d = new Date(), guard = 0, days = 0;
  if (s.start_date && s.start_date > today()) d = new Date(s.start_date + 'T00:00:00');
  while (left > 0 && guard++ < 1000) {
    if (s.days.includes(d.getDay() || 7)) { left -= perDay(d); days++; }
    if (left > 0) d.setDate(d.getDate() + 1);
  }
  return `còn ${fmt(remaining)} email, khoảng ${days} ngày gửi, dự kiến xong ${d.toLocaleDateString('vi-VN')} (chưa tính khoảng chờ của email nhắc lại)`;
}

/* ---------------- Chiến dịch ---------------- */
// Hiện tiêu đề mẫu dễ đọc: {{ai_subject|...}} thành "tiêu đề AI viết", {{brand}} thành ‹brand›
const prettySubject = (t) => {
  if (/^\s*\{\{\s*ai_subject\b/.test(t || '')) return 'tiêu đề AI viết riêng từng người';
  let out = t || '';
  for (let i = 0; i < 4; i++) out = out.replace(/\{\{\s*(\w+)\s*(?:\|([^{}]*))?\}\}/g, (_, k, fb) => fb || `‹${k}›`);
  return out;
};
let campaignsCache = [];
let aiPoll;
async function renderCampaigns() {
  campaignsCache = await api('/campaigns');
  const meta = await api('/contacts?status=active');
  const lim = await api('/settings/limits');
  const aiInfo = (c) => {
    if (!c.usesAi) return '';
    const j = c.aiJob;
    if (j?.running) return `<span class="badge warn">AI đang viết ${j.done}/${j.total}</span>`;
    const err = j?.errors?.length ? ` <span class="small" style="color:var(--red)">${j.errors.length} lỗi: ${esc(j.errors[0])}</span>` : '';
    return c.aiMissing
      ? `<span class="small">AI chưa viết cho <b>${fmt(c.aiMissing)}</b> người</span> <button class="btn ghost" data-act="ai" data-id="${c.id}">AI viết lời mở</button>${err}`
      : `<span class="small">AI đã viết đủ lời mở cho người nhận</span>${err}`;
  };
  const checkInfo = (c) => {
    const j = c.checkJob, st = c.checkStats || {};
    if (j?.running) return `<span class="badge warn">Đang kiểm tra AI ${j.done}/${j.total}</span>`;
    const err = j?.errors?.length ? ` <span class="small" style="color:var(--red)">${j.errors.length} lỗi: ${esc(j.errors[0])}</span>` : '';
    const sum = `<span class="small">Kiểm tra AI: chưa xuất hiện <b>${fmt(st.none)}</b> · thiếu hoặc vị trí thấp <b>${fmt(st.partial)}</b> · luôn top 3 ${fmt(st.yes)} · chưa kiểm tra ${fmt(st.todo)}</span>`;
    return `${sum} <button class="btn ghost" data-act="check" data-id="${c.id}">Kiểm tra AI</button>${err}`;
  };
  view.innerHTML = `
  <div class="row"><h2>Chiến dịch</h2><span class="sp"></span><button class="btn" id="newC">+ Tạo chiến dịch</button></div>
  ${campaignsCache.length ? campaignsCache.map((c) => `
    <div class="card">
      <div class="row"><h3 style="margin:0">${esc(c.name)}</h3>${badge(c.status)}<span class="sp"></span>
        <button class="btn ghost" data-act="edit" data-id="${c.id}">Sửa</button>
        <button class="btn ghost" data-act="enroll" data-id="${c.id}">Thêm người nhận</button>
        <button class="btn ghost" data-act="list" data-id="${c.id}">Xem người nhận</button>
        <button class="btn ghost" data-act="test" data-id="${c.id}">Gửi thử</button>
        ${c.status === 'running' ? `<button class="btn navy" data-act="pause" data-id="${c.id}">Tạm dừng</button>`
          : `<button class="btn" data-act="start" data-id="${c.id}">${c.status === 'paused' ? 'Chạy tiếp' : 'Bắt đầu gửi'}</button>`}
      </div>
      <p class="small muted" style="margin:8px 0 0">
        ${c.steps.map((s, i) => `${i ? `→ sau ${s.delay_days} ngày: ` : ''}<b>${esc(i && !s.subject ? 'nhắc lại trong cùng luồng' : prettySubject(s.subject))}</b>`).join(' ')}
      </p>
      <p class="small" style="margin:6px 0 0">Người nhận: ${fmt(c.counts.total)} · đang trong chuỗi ${fmt(c.counts.active)} · đã xong ${fmt(c.counts.finished)} ·
        <b>đã trả lời ${fmt(c.counts.replied)}</b> · dừng (bounce/huỷ/lỗi) ${fmt(c.counts.stopped)}</p>
      <p class="small" style="margin:6px 0 0">Người gửi: <b>${esc(c.from_name || 'tên chung của hộp thư')}</b> · Hộp thư: <b>${esc((c.sender_email || '').split(',').join(', ') || 'chia đều các hộp thư')}</b></p>
      <p class="small" style="margin:6px 0 0">Lịch gửi: <b>${esc(scheduleText(c.schedule))}</b>${c.remaining ? ` <span class="muted">· ${esc(estimateFinish(c.schedule, c.remaining, lim))}</span>` : ''}</p>
      <div class="row" style="margin-top:6px">${aiInfo(c)}</div>
      <div class="row" style="margin-top:6px">${checkInfo(c)}</div>
    </div>`).join('') : '<div class="card empty">Chưa có chiến dịch. Bấm "Tạo chiến dịch" và chọn một mẫu có sẵn.</div>'}`;
  $('#newC').onclick = () => pickTemplate();
  view.querySelectorAll('[data-act]').forEach((b) => (b.onclick = run(async () => {
    const c = campaignsCache.find((x) => x.id == b.dataset.id);
    const act = b.dataset.act;
    if (act === 'edit') return editCampaign(c);
    if (act === 'enroll') return enrollModal(c, meta);
    if (act === 'test') return testModal(c);
    if (act === 'list') { cState.campaign = c.id; cState.page = 1; return go('contacts'); }
    if (act === 'check') {
      const j = await api(`/campaigns/${c.id}/check`, { body: {} });
      toast(j.total ? `Bắt đầu hỏi ChatGPT/Google cho ${j.total} người` : 'Tất cả người nhận đã được kiểm tra');
      return renderCampaigns();
    }
    if (act === 'ai') {
      const j = await api(`/campaigns/${c.id}/ai-write`, { body: {} });
      toast(`AI bắt đầu viết cho ${j.total} người`);
      return renderCampaigns();
    }
    if (act === 'start' && !confirm(`Bắt đầu gửi "${c.name}" tới ${c.counts.active} người? App sẽ gửi dần trong khung giờ và hạn mức đã đặt.`)) return;
    await api(`/campaigns/${c.id}/${act}`, { body: {} });
    toast(act === 'start' ? 'Đã bật gửi' : 'Đã tạm dừng');
    renderCampaigns();
  })));
  // Đang có AI viết thì tự cập nhật tiến độ
  clearTimeout(aiPoll);
  if (campaignsCache.some((c) => c.aiJob?.running || c.checkJob?.running)) aiPoll = setTimeout(() => location.hash === '#campaigns' && renderCampaigns(), 4000);
}

// Hiện email trong iframe để CSS của email không lẫn với trang quản trị
function emailFrame(html) {
  const f = document.createElement('iframe');
  f.style.cssText = 'width:100%;height:720px;border:1px solid var(--line);border-radius:10px;background:#fff;margin-top:8px';
  f.srcdoc = html;
  return f;
}

function modal(html) {
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="card">${html}</div>`;
  m.onclick = (e) => { if (e.target === m) m.remove(); };
  document.body.append(m);
  return m;
}

// Cách người nhận thấy email trong danh sách hộp thư: người gửi, tiêu đề, Preview Text
function inboxRow(p, fromName) {
  const pv = p.preview ? `<span style="color:#8A90A0"> - ${esc(p.preview)}</span>` : '<span style="color:#B3452F"> - (chưa đặt Preview Text, hộp thư sẽ lấy chữ đầu thư)</span>';
  return `<div class="small muted" style="margin-top:6px">Xem trước trong hộp thư:</div>
    <div style="border:1px solid #E4E6EC;border-radius:8px;padding:8px 12px;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:640px">
      <b>${esc(fromName || 'Tên người gửi')}</b> &nbsp; <b>${esc(p.subject)}</b>${pv}</div>`;
}

function stepHtml(s, i) {
  return `<div class="step" data-i="${i}">
    <div class="row"><b>Email ${i + 1}</b>${i ? `<span class="small muted">gửi sau</span><input type="number" min="1" class="delay" value="${s.delay_days || 3}" style="width:70px"><span class="small muted">ngày nếu chưa trả lời</span>` : ''}
      <span class="sp"></span>${i ? '<button class="btn ghost rm">Xoá</button>' : ''}</div>
    <label class="f">${i
      ? 'Tiêu đề thư (để trống: gửi dạng trả lời "Re: ...", Gmail gộp chung một cuộc hội thoại với email trước)'
      : '<span class="lt">A</span> Tiêu đề thư: dòng người nhận thấy trong danh sách hộp thư, trước khi mở thư'}</label>
    <input class="full subj" value="${esc(s.subject || '')}">
    <label class="f">Preview Text: dòng chữ xám hiện cạnh tiêu đề trong hộp thư (nên 40 đến 90 ký tự, có thể dùng biến như {{brand}}; để trống thì hộp thư tự lấy chữ đầu thư)</label>
    <input class="full prevtxt" maxlength="200" value="${esc(s.preview || '')}" placeholder="vd: Khách quốc tế đang tìm {{brand|quán}} ở đâu trước khi đặt chỗ">
    <label class="f">${i ? 'Nội dung thư (thư tay ngắn)' : '<span class="lt">C</span> Nội dung thư: lời chào, đoạn mở đầu, lời đề nghị, chữ ký'}</label>
    <textarea class="body">${esc(s.body || '')}</textarea>
  </div>`;
}

// Bước 1 khi tạo chiến dịch: chọn mẫu, mỗi mẫu có hình xem trước dựng bằng giao diện thật
const BLANK = {
  key: 'blank', label: 'Tự viết từ đầu', fit: 'Soạn nội dung riêng, vẫn dùng lời chào và đoạn mở đầu AI viết',
  ai_brief: '', design: { layout: 'plain' },
  steps: [{ subject: '{{ai_subject}}', body: '{{greeting|Chào anh/chị,}}\n\n{{opener}}\n\n\n\nTrân trọng,\nThái Doãn Kiên\nCEO, SEODO\nseodo.vn' }],
};
async function pickTemplate() {
  const T = window.TEMPLATES;
  const m = modal(`
    <div class="row"><h3 style="margin:0">Chọn mẫu email</h3><span class="sp"></span><button class="btn ghost" id="x">Đóng</button></div>
    <p class="small muted">Hình xem trước dùng dữ liệu minh hoạ. Khi gửi, lời chào, tiêu đề và đoạn mở đầu do AI viết riêng cho từng người theo cột Bối cảnh. Chọn xong vẫn sửa được chữ và đổi kiểu giao diện.</p>
    <div class="tplgrid">${[...T, BLANK].map((t) => `
      <div class="tplcard" data-k="${t.key}">
        <div class="tplthumb">${t.key === 'blank' ? '<div class="empty" style="padding-top:120px">Thư tay, tự soạn nội dung</div>' : '<div class="small muted" style="padding:16px">Đang dựng…</div>'}</div>
        <div class="tplinfo"><b>${esc(t.label)}</b><div class="small muted">${esc(t.fit)}</div>
          ${t.steps.length > 1 ? `<div class="small" style="margin-top:4px">${t.steps.length} email: 1 email chính + ${t.steps.length - 1} email nhắc lại</div>` : ''}
          <button class="btn use" style="margin-top:10px;width:100%">Dùng mẫu này</button></div>
      </div>`).join('')}</div>`);
  m.querySelector('.card').style.width = 'min(1180px, 100%)';
  $('#x', m).onclick = () => m.remove();
  m.querySelectorAll('.tplcard').forEach((el) => {
    $('.use', el).onclick = () => { m.remove(); editCampaign(null, el.dataset.k); };
    $('.tplthumb', el).onclick = () => $('.use', el).click();
  });
  await Promise.all(T.map(async (t) => {
    const p = await api('/preview', { body: { subject: t.steps[0].subject, body: t.steps[0].body, design: t.design, sample: t.sample } });
    const box = $(`.tplcard[data-k="${t.key}"] .tplthumb`, m);
    box.innerHTML = `<div class="tplsubj">${esc(p.subject)}</div>`;
    const f = emailFrame(p.html);
    f.style.cssText = 'width:640px;height:1600px;border:0;transform:scale(.42);transform-origin:0 0;pointer-events:none;background:#fff';
    box.append(f);
  }).map((pr) => pr.catch(() => {})));
}

function editCampaign(c, tplKey) {
  const T = window.TEMPLATES;
  const T0 = (tplKey === 'blank' ? BLANK : T.find((t) => t.key === tplKey)) || T[0];
  const steps = c?.steps || T0.steps;
  const m = modal(`
    <h3>${c ? 'Sửa chiến dịch' : 'Tạo chiến dịch'}</h3>
    <div class="stephead">Bước 1 · Thông tin chung</div>
    <label class="f">Tên chiến dịch (chỉ anh thấy, để phân biệt các chiến dịch)</label><input class="full" id="cName" value="${esc(c?.name || '')}" placeholder="vd: Ngân hàng - gói thầu marketing Q4">
    <label class="f">Mẫu nội dung</label>
    <div class="row"><select id="tpl" style="flex:1">${c || T0 === BLANK ? '<option value="">Giữ nội dung hiện tại</option>' : ''}${T.map((t) => `<option value="${t.key}" ${!c && t === T0 ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select></div>
    <p class="small muted" id="tplFit" style="margin:4px 0 0"></p>
    <label class="f">Dặn AI khi viết lời chào, tiêu đề và đoạn mở đầu cho từng người (AI đọc thêm cột Bối cảnh, Người liên hệ, Loại email trong danh bạ)</label>
    <textarea id="brief" style="min-height:70px">${esc(c?.ai_brief ?? T0.ai_brief)}</textarea>
    <div class="stephead">Bước 2 · Email đầu tiên</div>
    <div class="setup">
      <div class="schem" aria-hidden="true">
        <div class="sch-inbox"><span class="lt">A</span><b>SEODO</b> Tiêu đề thư</div>
        <div class="sch-mail">
          <div class="sch-h"><span class="lt">B</span>Dòng chữ to</div>
          <div class="sch-p"><span class="lt">C</span><i></i><i></i><i class="s"></i></div>
          <div class="sch-btn"><span class="lt">D</span>Nút</div>
          <div class="sch-cards"><span class="lt">E</span>Khối thẻ (nếu có)</div>
          <div class="sch-foot"><span class="lt">F</span>Chân trang</div>
        </div>
      </div>
      <div class="setup-help small">
        <p><b>A</b> Tiêu đề thư và <b>C</b> Nội dung thư: soạn ở ô "Email 1" bên dưới.</p>
        <p><b>B, D, E</b>: soạn trong khung "Trình bày" ngay dưới đây.</p>
        <p><b>F</b> Chân trang navy (logo, hotline, địa chỉ, dòng huỷ nhận): phần mềm tự thêm, thông tin lấy từ file .env.</p>
        <p class="muted">Chữ trong <code>{{ }}</code> là chỗ phần mềm tự điền cho từng người: <code>{{greeting}}</code> lời chào, <code>{{ai_subject}}</code> tiêu đề, <code>{{opener}}</code> đoạn mở đầu (do AI viết), <code>{{brand}}</code> tên thương hiệu ngắn, <code>{{prompts}}</code> 2 câu khách hay hỏi AI, <code>{{ai_finding}}</code> kết quả kiểm tra AI thật (nếu đã nhập), <code>{{xung}}</code> anh/chị. Chữ sau dấu <code>|</code> dùng khi người đó chưa có dữ liệu.</p>
      </div>
    </div>
    <div class="step" id="dz">
      <div class="row"><b>Trình bày</b><span class="sp"></span><span class="small muted">Kiểu giao diện</span>
        <select id="lay">${window.EMAIL_LAYOUTS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></div>
      <div id="dzf">
        <div class="brandonly"><label class="f"><span class="lt">B</span> Dòng chữ to đầu email: hiện ngay khi mở thư, thường để giống tiêu đề thư</label><input id="dH" class="full"></div>
        <div class="row"><div style="flex:1;min-width:200px"><label class="f"><span class="lt">D</span> Chữ trên nút</label><input id="dCt" class="full"></div>
          <div style="flex:2;min-width:240px"><label class="f">Link khi bấm nút</label><input id="dCu" class="full" placeholder="https://seodo.vn/ho-so-nang-luc/"></div></div>
        <p class="small muted plainonly" style="margin:4px 0 0">Thư tay: nút hiện thành 1 dòng chữ "Chữ trên nút: link" ngay trước chữ ký.</p>
        <label class="small brandonly"><input type="checkbox" id="dLinkCta"> Nút dạng chữ (gạch chân) thay cho nút đỏ</label>
        <details id="cardsBox" class="optbox brandonly"><summary><span class="lt">E</span> Khối thẻ dưới nút <span class="muted">(không bắt buộc, để trống là không hiện)</span></summary>
          <label class="f">Tiêu đề khối thẻ (chữ đậm phía trên các thẻ)</label><input id="dSt" class="full">
          <label class="f">Dòng chữ nhỏ dưới tiêu đề khối thẻ</label><input id="dSs" class="full">
          <label class="f">Các thẻ, mỗi dòng một thẻ, ngăn cách bằng " | ": số hoặc nhãn | tên thẻ | mô tả ngắn</label>
          <textarea id="dCards" style="min-height:90px" placeholder="01 | Hồ sơ năng lực | Giới thiệu công ty, giấy phép, đội ngũ"></textarea>
          <label class="small"><input type="checkbox" id="dStats"> Thêm dải số liệu: 1.000+ doanh nghiệp · 50+ Big Corp · Từ 2016</label>
        </details>
      </div>
      <div class="optbox" style="margin-top:12px">
        <div class="small"><b>Chống vào tab Quảng cáo của Gmail</b></div>
        <label class="small"><input type="checkbox" id="dUnsubH"> Gắn header huỷ đăng ký (List-Unsubscribe, nút "Huỷ đăng ký" cạnh tên người gửi): chuẩn thư marketing, dễ bị xếp tab Quảng cáo</label><br>
        <label class="small"><input type="checkbox" id="dUnsubL"> Hiện link "Huỷ nhận email" ở chân thư (tắt thì chân thư không còn cách huỷ nhận nào)</label>
      </div>
      <p class="small muted" style="margin:8px 0 0">Email nhắc lại (Email 2, 3) luôn là thư tay trong cùng luồng, không dùng phần trình bày này.</p>
    </div>
    <div class="stephead">Bước 3 · Nội dung các email</div>
    <div id="steps">${steps.map(stepHtml).join('')}</div>
    <div class="row"><button class="btn ghost" id="addStep">+ Thêm email nhắc lại</button></div>
    <div class="stephead">Bước 4 · Lịch gửi</div>
    <div class="step" id="sch">
      <div class="row">
        <div><label class="f">Bắt đầu gửi từ ngày</label><input type="date" id="scDate"></div>
        <div><label class="f">Khung giờ gửi</label><div class="row"><input type="time" id="scStart"> <span class="small muted">đến</span> <input type="time" id="scEnd"></div></div>
        <div><label class="f">Tối đa email/ngày của chiến dịch</label><input type="number" id="scDaily" min="0" max="500" style="width:110px"></div>
        <div><label class="f">Hoặc tăng dần theo tuần</label><input id="scRamp" placeholder="vd 15, 25, 40" style="width:140px"></div>
      </div>
      <label class="f">Gửi vào các ngày</label>
      <div class="row">${DAYS.map(([d, l]) => `<label class="small"><input type="checkbox" class="scDay" value="${d}"> ${l}</label>`).join('')}</div>
      <p class="small muted" style="margin:8px 0 0">Giờ Việt Nam. Email nhắc lại cũng chỉ gửi trong lịch này. Ngoài ra luôn tôn trọng giới hạn chung của hộp thư gửi (tab Cài đặt). Để 0 ở "email/ngày" là chỉ theo giới hạn hộp thư. "Tăng dần theo tuần": tuần 1 gửi số đầu, tuần 2 số thứ hai…, hết danh sách giữ số cuối; có điền thì thay cho ô email/ngày.</p>
      <p class="small" id="scEst" style="margin:6px 0 0"></p>
    </div>
    <label class="f">Hộp thư gửi</label>
    <div class="row" id="cSender"><span class="small muted">Đang tải hộp thư…</span></div>
    <p class="small muted" style="margin:4px 0 0">Tick một hoặc nhiều hộp: chiến dịch chỉ gửi từ các hộp đã tick, chia cho hộp còn nhiều chỗ nhất, theo giới hạn ngày và giờ của từng hộp. Không tick hộp nào thì chia đều cho mọi hộp đang bật.</p>
    <div class="row" style="margin-top:8px"><span class="sp"></span>
      <label class="small"><input type="checkbox" id="tOpen" ${c?.track_opens === 0 ? '' : 'checked'}> Đo lượt mở</label>
      <label class="small"><input type="checkbox" id="tClick" ${c?.track_clicks === 0 ? '' : 'checked'}> Đo click</label></div>
    <p class="small muted">Chuỗi tự dừng khi người nhận (hoặc đồng nghiệp cùng công ty) trả lời, bounce hoặc huỷ.</p>
    <div class="row end"><button class="btn ghost" id="cmp">So sánh các kiểu</button><button class="btn ghost" id="prev">Xem trước</button><button class="btn ghost" id="cancel">Huỷ</button><button class="btn" id="save">Lưu</button></div>
    <div id="prevBox"></div>`);
  const bindRm = () => m.querySelectorAll('.rm').forEach((b) => (b.onclick = () => { b.closest('.step').remove(); }));
  bindRm();
  const showFit = () => {
    const t = T.find((x) => x.key === $('#tpl', m).value);
    $('#tplFit', m).textContent = t ? `Hợp với: ${t.fit}` : '';
  };
  showFit();
  $('#tpl', m).onchange = () => {
    const t = T.find((x) => x.key === $('#tpl', m).value);
    showFit();
    if (!t) return;
    $('#steps', m).innerHTML = t.steps.map(stepHtml).join('');
    $('#brief', m).value = t.ai_brief;
    fillDesign(t.design);
    if (!$('#cName', m).value) $('#cName', m).value = t.label;
    bindRm();
  };
  const fillDesign = (d) => {
    d = d || { layout: 'plain' };
    $('#lay', m).value = d.layout || 'plain';
    $('#dH', m).value = d.headline || ''; $('#dCt', m).value = d.cta_text || ''; $('#dCu', m).value = d.cta_url || '';
    $('#dSt', m).value = d.section_title || ''; $('#dSs', m).value = d.section_sub || '';
    $('#dCards', m).value = (d.cards || []).map((x) => [x.badge, x.title, x.desc].join(' | ')).join('\n');
    $('#dStats', m).checked = !!d.stats;
    $('#dLinkCta', m).checked = d.cta_style === 'link';
    $('#dUnsubH', m).checked = d.unsub_header !== false;
    $('#dUnsubL', m).checked = d.unsub_link !== false;
    $('#cardsBox', m).open = !!((d.cards || []).length || d.section_title || d.stats);
    showByLayout();
  };
  // Thư tay: ẩn dòng chữ to, khối thẻ, kiểu nút; vẫn giữ chữ + link nút (thành dòng chữ)
  const showByLayout = () => {
    const plain = $('#lay', m).value === 'plain';
    m.querySelectorAll('.brandonly').forEach((el) => (el.style.display = plain ? 'none' : ''));
    m.querySelectorAll('.plainonly').forEach((el) => (el.style.display = plain ? '' : 'none'));
  };
  const collectDesign = () => ({
    layout: $('#lay', m).value, headline: $('#dH', m).value, cta_text: $('#dCt', m).value, cta_url: $('#dCu', m).value.trim(),
    section_title: $('#dSt', m).value, section_sub: $('#dSs', m).value, stats: $('#dStats', m).checked,
    cta_style: $('#dLinkCta', m).checked ? 'link' : 'button', unsub_header: $('#dUnsubH', m).checked, unsub_link: $('#dUnsubL', m).checked,
    // Chỉ tách ở " | " (có khoảng trắng) để không cắt biến dạng {{brand|bên mình}}
    cards: $('#dCards', m).value.split('\n').map((l) => l.split(/\s+\|\s+/).map((x) => x.trim())).filter((x) => x[1]).map(([badge, title, desc]) => ({ badge, title, desc: desc || '' })),
  });
  fillDesign(c ? c.design : T0.design);
  // Lịch gửi
  const s0 = c?.schedule || DEFAULT_SCHEDULE();
  api('/settings/senders').then((list) => {
    const box = $('#cSender', m); if (!box) return;
    const chosen = String(c?.sender_email || '').split(',').filter(Boolean);
    box.innerHTML = list.filter((s) => s.active).map((s) =>
      `<label class="small"><input type="checkbox" class="cSenderOne" value="${esc(s.email)}" ${chosen.includes(s.email) ? 'checked' : ''}> ${esc(s.name || '')} · ${esc(s.email)}</label>`).join('') || '<span class="small muted">Chưa có hộp thư</span>';
  }).catch(() => {});
  $('#scDate', m).value = s0.start_date || today(); $('#scStart', m).value = s0.start; $('#scEnd', m).value = s0.end; $('#scDaily', m).value = s0.daily; $('#scRamp', m).value = (s0.ramp || []).join(', ');
  m.querySelectorAll('.scDay').forEach((x) => (x.checked = s0.days.includes(Number(x.value))));
  const collectSchedule = () => ({
    start_date: $('#scDate', m).value, start: $('#scStart', m).value, end: $('#scEnd', m).value, daily: Number($('#scDaily', m).value) || 0,
    ramp: $('#scRamp', m).value.split(/[,\s]+/).map(Number).filter((n) => n > 0),
    days: [...m.querySelectorAll('.scDay:checked')].map((x) => Number(x.value)),
  });
  const showEst = async () => {
    const lim = await api('/settings/limits').catch(() => null);
    const sc = collectSchedule();
    if (!lim) return;
    const top = sc.ramp.length ? Math.max(...sc.ramp) : sc.daily;
    const per = sc.ramp.length ? sc.ramp.map((n) => Math.min(n, lim.daily)).join(' → ') + ' (theo tuần)' : Math.min(sc.daily || lim.daily, lim.daily);
    $('#scEst', m).innerHTML = `Mỗi ngày gửi tối đa <b>${per}</b> email cho chiến dịch này${top > lim.daily ? ` (hộp thư đang giới hạn ${lim.daily}/ngày, cần tăng ở tab Cài đặt)` : ''}.${c?.remaining ? ` ${esc(estimateFinish(sc, c.remaining, lim))}.` : ''}`;
  };
  m.querySelectorAll('#sch input').forEach((x) => (x.onchange = showEst));
  showEst();
  if (!c && T0 !== BLANK) $('#cName', m).value = T0.label;
  $('#lay', m).onchange = showByLayout;
  const collect = () => [...m.querySelectorAll('.step[data-i]')].map((el) => ({
    subject: $('.subj', el).value, preview: $('.prevtxt', el).value, body: $('.body', el).value, delay_days: Number($('.delay', el)?.value || 0),
  }));
  $('#addStep', m).onclick = () => {
    $('#steps', m).insertAdjacentHTML('beforeend', stepHtml({ subject: '', body: 'Chào {{name|anh/chị}},\n\nEm nhắn lại email trước, không biết anh/chị đã kịp xem chưa ạ?\n\n...', delay_days: 3 }, m.querySelectorAll('.step[data-i]').length));
    bindRm();
  };
  $('#cancel', m).onclick = () => m.remove();
  $('#prev', m).onclick = run(async () => {
    $('#prevBox', m).innerHTML = '<p class="small muted">Đang dựng email…</p>';
    const s = collect()[0];
    const p = await api('/preview', { body: { ...s, campaign_id: c?.id, design: collectDesign() } });
    $('#prevBox', m).innerHTML = `<div class="card" style="margin-top:12px"><div class="small muted">Dữ liệu của: ${esc(p.contact)}</div>${inboxRow(p, c?.from_name)}</div>`;
    $('#prevBox', m).append(emailFrame(p.html));
  });
  // Dựng tất cả các kiểu với nội dung đang soạn để chọn
  $('#cmp', m).onclick = run(async () => {
    const box = $('#prevBox', m);
    box.innerHTML = '<p class="small muted">Đang dựng các kiểu…</p>';
    const s = collect()[0];
    const kinds = window.EMAIL_LAYOUTS.filter(([k]) => k !== 'plain');
    const results = await Promise.all(kinds.map(([k]) => api('/preview', { body: { ...s, campaign_id: c?.id, design: { ...collectDesign(), layout: k } } })));
    box.innerHTML = `<p class="small muted" style="margin-top:12px">Dữ liệu của: ${esc(results[0].contact)}</p><div class="cmpgrid"></div>`;
    kinds.forEach(([k, label], i) => {
      const cell = document.createElement('div');
      cell.className = 'cmpcell';
      cell.innerHTML = `<div class="row"><b>${esc(label)}</b><span class="sp"></span><button class="btn ghost pick">Chọn kiểu này</button></div><div class="cmpframe"></div>`;
      const f = emailFrame(results[i].html);
      f.style.cssText = 'width:640px;height:1500px;border:0;transform:scale(.5);transform-origin:0 0;background:#fff';
      $('.cmpframe', cell).append(f);
      $('.pick', cell).onclick = () => {
        $('#lay', m).value = k; $('#lay', m).onchange();
        toast(`Đã chọn: ${label}. Bấm Lưu để giữ.`);
        $('#dz', m).scrollIntoView({ behavior: 'smooth', block: 'center' });
      };
      $('.cmpgrid', box).append(cell);
    });
  });
  $('#save', m).onclick = run(async () => {
    const body = { name: $('#cName', m).value, steps: collect(), ai_brief: $('#brief', m).value, design: collectDesign(), schedule: collectSchedule(), track_opens: $('#tOpen', m).checked, track_clicks: $('#tClick', m).checked, sender_email: [...m.querySelectorAll('.cSenderOne:checked')].map((x) => x.value) };
    if (c) await api(`/campaigns/${c.id}`, { method: 'PUT', body });
    else await api('/campaigns', { body });
    m.remove();
    toast('Đã lưu chiến dịch');
    renderCampaigns();
  });
}

function enrollModal(c, meta) {
  const m = modal(`
    <h3>Thêm người nhận vào "${esc(c.name)}"</h3>
    <label class="f">Chọn nhóm</label>
    <select id="eMode" class="full"><option value="tag">Theo nhãn</option><option value="all">Toàn bộ danh bạ đang dùng</option></select>
    <label class="f">Nhãn</label>
    <select id="eTag" class="full">${meta.tags.map((t) => `<option>${esc(t)}</option>`).join('') || '<option value="">(chưa có nhãn)</option>'}</select>
    <label class="f">Mức phù hợp</label>
    <div class="row">${['A', 'B', 'C'].map((f) => `<label class="small"><input type="checkbox" class="fit" value="${f}" ${f !== 'C' ? 'checked' : ''}> ${f}</label>`).join('')}
      <span class="small muted">(bỏ tích hết = lấy cả người chưa chấm)</span></div>
    <label class="f">Ngành</label>
    <select id="eInd" class="full"><option value="">Tất cả ngành</option>${(meta.industries || []).map((t) => `<option>${esc(t)}</option>`).join('')}</select>
    <label class="f">Loại email</label>
    <select id="eType" class="full"><option value="">Tất cả</option>${meta.emailTypes.map((t) => `<option>${esc(t)}</option>`).join('')}</select>
    <label class="f">Tối đa mỗi công ty</label>
    <div class="row"><input type="number" id="ePer" min="0" value="1" style="width:80px"><span class="small muted">người (0 = không giới hạn). Ưu tiên mức A trước.</span></div>
    <p><label class="small"><input type="checkbox" id="eFresh" checked> Chỉ người chưa từng được gửi email chiến dịch nào</label><br>
      <label class="small"><input type="checkbox" id="eSkip" checked> Bỏ qua doanh nghiệp đã kiểm tra và luôn nằm trong top 3 (nỗi đau trong email không đúng với họ)</label><br>
      <label class="small"><input type="checkbox" id="eWeak"> Chỉ thêm người đã kiểm tra AI và chưa xuất hiện hoặc đứng thấp (email có số liệu thật)</label></p>
    <p class="small muted">Tự bỏ qua người đã huỷ, bounce, email không hợp lệ, hoặc đang nằm trong chiến dịch khác. Gửi cùng lúc cho nhiều người ở một doanh nghiệp dễ bị coi là spam và bị chuyển tiếp nội bộ, nên mặc định mỗi công ty 1 người.</p>
    <div class="row end"><button class="btn ghost" id="x">Đóng</button><button class="btn" id="ok">Thêm</button></div>`);
  $('#x', m).onclick = () => m.remove();
  $('#ok', m).onclick = run(async () => {
    const r = await api(`/campaigns/${c.id}/enroll`, { body: {
      mode: $('#eMode', m).value, tag: $('#eTag', m).value, fresh: $('#eFresh', m).checked,
      fits: [...m.querySelectorAll('.fit:checked')].map((x) => x.value), emailType: $('#eType', m).value, industry: $('#eInd', m).value, perCompany: $('#ePer', m).value, skipMentioned: $('#eSkip', m).checked, onlyWeak: $('#eWeak', m).checked,
    } });
    toast(`Khớp ${r.matched} người, thêm ${r.added}${r.skippedCompany ? `, bỏ qua ${r.skippedCompany} vì trùng công ty` : ''}`);
    m.remove();
    renderCampaigns();
  });
}

function testModal(c) {
  const m = modal(`
    <h3>Gửi thử "${esc(c.name)}"</h3>
    <label class="f">Gửi tới</label><input id="tTo" class="full" placeholder="Gmail cá nhân của anh">
    <label class="f">Email số</label><select id="tStep" class="full">${c.steps.map((s, i) => `<option value="${i}">Email ${i + 1}</option>`).join('')}</select>
    <p class="small muted">Dùng dữ liệu (và phần AI viết) của người nhận đầu tiên trong chiến dịch, gửi tới địa chỉ thử. Email thử có tính vào hạn mức ngày.</p>
    <div class="row end"><button class="btn ghost" id="x">Đóng</button><button class="btn" id="ok">Gửi</button></div><div id="tRes"></div>`);
  $('#x', m).onclick = () => m.remove();
  $('#ok', m).onclick = run(async () => {
    $('#ok', m).disabled = true;
    try {
      const r = await api(`/campaigns/${c.id}/test`, { body: { to: $('#tTo', m).value, step: $('#tStep', m).value } });
      toast(r.dryRun ? 'DRY RUN: chưa gửi thật, xem nội dung bên dưới' : 'Đã gửi thử');
      $('#tRes', m).innerHTML = `<div class="card" style="margin-top:12px"><div class="small muted">Dữ liệu của: ${esc(r.contact)}</div>${inboxRow(r, c?.from_name)}</div>`;
      $('#tRes', m).append(emailFrame(r.html));
    } finally { $('#ok', m).disabled = false; }
  });
}

/* ---------------- Danh bạ ---------------- */
const cState = { q: '', status: '', tag: '', fit: '', industry: '', campaign: '', page: 1 };
async function renderContacts() {
  const p = new URLSearchParams(cState);
  const d = await api('/contacts?' + p);
  const camps = campaignsCache.length ? campaignsCache : (campaignsCache = await api('/campaigns'));
  view.innerHTML = `
  <div class="row"><h2>Danh bạ <span class="muted">(${fmt(d.total)})</span></h2><span class="sp"></span><button class="btn" id="imp">Nhập CSV</button></div>
  <div class="card">
    <div class="row">
      <input id="fq" placeholder="Tìm email, tên, công ty" value="${esc(cState.q)}" style="flex:1;min-width:180px">
      <select id="fs"><option value="">Mọi trạng thái</option>${['active', 'replied', 'unsubscribed', 'bounced', 'invalid'].map((s) => `<option value="${s}" ${cState.status === s ? 'selected' : ''}>${STATUS[s][0]}</option>`).join('')}</select>
      <select id="ft"><option value="">Mọi nhãn</option>${d.tags.map((t) => `<option ${cState.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
      <select id="fi"><option value="">Mọi ngành</option>${(d.industries || []).map((x) => `<option ${cState.industry === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <select id="ff"><option value="">Mọi mức</option>${['A', 'B', 'C'].map((f) => `<option ${cState.fit === f ? 'selected' : ''}>${f}</option>`).join('')}</select>
      <select id="fc"><option value="">Mọi chiến dịch</option>${camps.map((c) => `<option value="${c.id}" ${cState.campaign == c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
    </div>
    <p class="small muted" style="margin:8px 0 0">Bấm vào một dòng để xem bối cảnh, sửa hoặc nhờ AI viết lại lời mở trước khi gửi.</p>
  </div>
  <div class="card tbl">${d.rows.length ? `<table>
    <tr><th>Công ty / Ngành</th><th>Email / SĐT</th><th>Người liên hệ</th><th>Loại email</th><th>Bối cảnh</th><th>Mức</th><th>AI nhắc tên?</th><th>Trạng thái</th><th>Gửi gần nhất</th><th></th></tr>
    ${d.rows.map((r) => `<tr class="crow" data-id="${r.id}" style="cursor:pointer">
      <td>${esc(r.company)}<div class="small muted">${esc(r.industry || '')}</div></td>
      <td>${esc(r.email)}${r.replies ? ' <span class="badge ok">đã trả lời</span>' : ''}<div class="small muted">${esc(r.phone || '')}</div></td>
      <td class="small">${esc(r.name)}</td><td class="small">${esc((r.email_type || '').split('(')[0])}</td>
      <td class="small" style="max-width:220px" title="${esc(r.context || '')}">${esc((r.context || '').slice(0, 70))}${(r.context || '').length > 70 ? '…' : ''}</td>
      <td><b>${esc(r.fit || '')}</b></td>
      <td>${checkBadge(r.ai_check_status)}</td>
      <td>${badge(r.status)}</td><td class="small">${dt(r.last_sent)}</td>
      <td><select data-id="${r.id}" class="st small"><option value="">Đổi…</option><option value="active">Dùng lại</option><option value="replied">Đánh dấu đã phản hồi</option><option value="unsubscribed">Đánh dấu huỷ</option><option value="del">Xoá</option></select></td></tr>`).join('')}
  </table>
  <div class="row" style="margin-top:10px"><span class="muted small">Trang ${cState.page}</span><span class="sp"></span>
    <button class="btn ghost" id="pp" ${cState.page <= 1 ? 'disabled' : ''}>‹ Trước</button><button class="btn ghost" id="np" ${cState.page * 100 >= d.total ? 'disabled' : ''}>Sau ›</button></div>`
    : '<div class="empty">Chưa có liên hệ. Nhập CSV hoặc cho AI Agent đẩy data qua API (tab Cài đặt &amp; API).</div>'}</div>`;
  let h;
  $('#fq').oninput = (e) => { clearTimeout(h); h = setTimeout(() => { cState.q = e.target.value; cState.page = 1; renderContacts(); }, 350); };
  $('#fs').onchange = (e) => { cState.status = e.target.value; cState.page = 1; renderContacts(); };
  $('#ft').onchange = (e) => { cState.tag = e.target.value; cState.page = 1; renderContacts(); };
  $('#ff').onchange = (e) => { cState.fit = e.target.value; cState.page = 1; renderContacts(); };
  $('#fi').onchange = (e) => { cState.industry = e.target.value; cState.page = 1; renderContacts(); };
  $('#fc').onchange = (e) => { cState.campaign = e.target.value; cState.page = 1; renderContacts(); };
  view.querySelectorAll('.crow').forEach((tr) => (tr.onclick = (e) => { if (!e.target.closest('select')) contactModal(tr.dataset.id); }));
  $('#pp') && ($('#pp').onclick = () => { cState.page--; renderContacts(); });
  $('#np') && ($('#np').onclick = () => { cState.page++; renderContacts(); });
  view.querySelectorAll('.st').forEach((s) => (s.onchange = run(async () => {
    if (s.value === 'del') { if (confirm('Xoá liên hệ này?')) await api(`/contacts/${s.dataset.id}`, { method: 'DELETE' }); }
    else if (s.value) await api(`/contacts/${s.dataset.id}/status`, { body: { status: s.value } });
    renderContacts();
  })));
  $('#imp').onclick = () => {
    const m = modal(`
      <h3>Nhập danh bạ từ CSV</h3>
      <p class="small muted">Dòng đầu là tên cột. Nhận các cột: email, tên / họ tên, công ty, chức vụ, website, ngành, sđt, ghi chú, nhãn. Xuất từ Google Sheets: Tệp › Tải xuống › CSV.</p>
      <input type="file" id="file" accept=".csv,text/csv">
      <label class="f">hoặc dán nội dung CSV</label><textarea id="csv" placeholder="email,họ tên,công ty,chức vụ&#10;a@congty.vn,Nguyễn Văn A,Công ty A,Giám đốc"></textarea>
      <label class="f">Gắn nhãn (cách nhau dấu phẩy)</label><input id="tags" class="full" placeholder="vd: bat-dong-san,ha-noi">
      <label class="f">Thêm luôn vào chiến dịch (tuỳ chọn)</label>
      <select id="camp" class="full"><option value="">Không</option>${camps.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
      <div class="row end" style="margin-top:12px"><button class="btn ghost" id="x">Đóng</button><button class="btn" id="ok">Nhập</button></div><div id="res"></div>`);
    $('#file', m).onchange = async (e) => { $('#csv', m).value = await e.target.files[0].text(); };
    $('#x', m).onclick = () => m.remove();
    $('#ok', m).onclick = run(async () => {
      $('#ok', m).disabled = true;
      $('#ok', m).textContent = 'Đang kiểm tra tên miền…';
      try {
        const r = await api('/contacts/import', { body: { csv: $('#csv', m).value, tags: $('#tags', m).value, campaign_id: $('#camp', m).value || null } });
        $('#res', m).innerHTML = `<p>Đọc ${r.received} dòng: thêm mới <b>${r.inserted}</b>, cập nhật ${r.updated}${r.enrolled ? `, đưa vào chiến dịch ${r.enrolled}` : ''}.</p>
          ${r.invalid.length ? `<p class="small">Bị loại / không hợp lệ (${r.invalid.length}):<br>${r.invalid.slice(0, 30).map((x) => `${esc(x.email)}: ${esc(x.reason)}`).join('<br>')}</p>` : ''}`;
        renderContacts();
      } finally {
        $('#ok', m).disabled = false;
        $('#ok', m).textContent = 'Nhập';
      }
    });
  };
}

// Kết quả hỏi ChatGPT/Google: từng câu hỏi, có nhắc tên không, ai được nhắc, câu trả lời đầy đủ
function checksHtml(c) {
  if (!c.checks?.length) return `<p class="small muted" style="margin-top:12px">Chưa kiểm tra AI. Bấm "Kiểm tra AI ngay" để hỏi thật ChatGPT và Google bằng các câu ở ô "Câu hỏi dùng để kiểm tra".</p>`;
  return `<div class="card" style="margin-top:12px;background:var(--bg)">
    <div class="row"><b>Kết quả kiểm tra AI</b>${checkBadge(c.ai_check_status)}<span class="sp"></span><span class="small muted">${dt(c.ai_checked_at)}</span></div>
    ${c.checks.map((r) => `<div style="border-top:1px solid var(--line);padding:10px 0">
      <div class="small"><b>${esc(r.engine === 'chatgpt' ? 'ChatGPT' : 'Gemini của Google')}</b> <span class="muted">(${esc(r.model || '')})</span> · “${esc(r.prompt)}”</div>
      <div class="small" style="margin-top:4px">${r.error ? `<span style="color:var(--red)">Lỗi: ${esc(r.error)}</span>`
        : `${!r.mentioned ? '<span class="badge bad">Chưa xuất hiện</span>'
            : r.rank ? `<span class="badge ${r.rank <= 3 ? 'ok' : 'warn'}">Xếp thứ ${r.rank}${r.total ? '/' + r.total : ''}</span>` : '<span class="badge ok">Có nhắc tên</span>'}
           ${r.brands.length ? ` Thương hiệu được nhắc: ${esc(r.brands.join(', '))}` : ''}`}</div>
      ${r.answer ? `<details class="small"><summary>Xem câu trả lời đầy đủ</summary><div class="snip">${esc(r.answer)}</div>
        ${r.sources.length ? `<div class="muted" style="margin-top:4px">Nguồn: ${r.sources.slice(0, 6).map((u) => esc(u)).join('<br>')}</div>` : ''}</details>` : ''}
    </div>`).join('')}
  </div>`;
}

async function contactModal(id) {
  const c = await api(`/contacts/${id}`);
  const row = (k, v) => (v ? `<tr><td class="muted">${k}</td><td>${v}</td></tr>` : '');
  const m = modal(`
    <h3>${esc(c.company || c.email)}</h3>
    <table class="small">
      ${row('Email', esc(c.email))}${row('SĐT', esc(c.phone))}${row('Website', esc(c.website))}${row('Người liên hệ', esc(c.name))}${row('Loại email', esc(c.email_type))}
      ${row('Ngành', esc(c.industry))}${row('Mức phù hợp', esc(c.fit))}${row('Bối cảnh', esc(c.context))}${row('Ngày đăng', esc(c.posted_at))}${row('Ghi chú', esc(c.note))}
      ${row('Link nguồn', c.source_url ? `<a href="${esc(c.source_url)}" target="_blank" rel="noopener">${esc(c.source_url)}</a>` : '')}
      ${row('Chiến dịch', c.campaigns.map((x) => `${esc(x.name)} (${esc(x.status)}${x.last_error ? ': ' + esc(x.last_error) : ''})`).join('<br>'))}
    </table>
    <label class="f">Lời chào {{greeting}}</label><input id="g" class="full" value="${esc(c.greeting || '')}">
    <label class="f">Tên thương hiệu ngắn {{brand}}</label><input id="b" class="full" value="${esc(c.brand || '')}">
    <label class="f">Tiêu đề {{ai_subject}}</label><input id="s" class="full" value="${esc(c.ai_subject || '')}">
    <label class="f">Đoạn mở đầu {{opener}}</label><textarea id="o" style="min-height:90px">${esc(c.opener || '')}</textarea>
    <label class="f">2 câu khách của họ hay hỏi AI {{prompts}} (AI viết, dạng: “câu 1” hay “câu 2”)</label><input id="pr" class="full" value="${esc(c.prompts || '')}">
    <label class="f">Câu hỏi dùng để kiểm tra AI (mỗi dòng 1 câu, AI viết sẵn 5 câu khách trong ngành hay hỏi)</label>
    <textarea id="cp" style="min-height:100px">${esc(c.check_prompts || '')}</textarea>
    <label class="f">Kết quả kiểm tra AI thật {{ai_finding}}: bấm "Kiểm tra AI ngay" để phần mềm tự điền, hoặc tự nhập khi đã hỏi thật. Có câu này, email dùng nó thay cho câu nêu rủi ro.${c.ai_finding_src === 'check' ? ' <span class="badge">do phần mềm kiểm tra</span>' : c.ai_finding_src === 'manual' ? ' <span class="badge">nhập tay</span>' : ''}</label>
    <textarea id="af" style="min-height:70px" placeholder="vd: Em biết SeABank là một thương hiệu lớn trong ngành ngân hàng, nhưng em thấy ở nhiều câu hỏi khách hàng tìm kiếm về ngành ngân hàng, SeABank đang chưa được ChatGPT hay Google AI nhắc tới nhiều. Em thử hỏi ChatGPT 5 câu: SeABank chưa xuất hiện ở 3 câu, trong khi Vietcombank, Techcombank được nhắc thường xuyên.">${esc(c.ai_finding || '')}</textarea>
    <div class="row end" style="margin-top:10px"><button class="btn ghost" id="x">Đóng</button>
      <button class="btn ghost" id="chk">Kiểm tra AI ngay</button>
      <button class="btn ghost" id="ai">AI viết lại</button><button class="btn" id="ok">Lưu</button></div>
    <div id="chkBox">${checksHtml(c)}</div>`);
  $('#x', m).onclick = () => m.remove();
  $('#chk', m).onclick = run(async () => {
    $('#chk', m).disabled = true; $('#chk', m).textContent = 'Đang hỏi ChatGPT/Google… (1-2 phút)';
    try {
      const r = await api(`/contacts/${id}/check`, { body: {} });
      const fresh = await api(`/contacts/${id}`);
      $('#chkBox', m).innerHTML = checksHtml(fresh);
      $('#af', m).value = fresh.ai_finding || ''; $('#pr', m).value = fresh.prompts || ''; $('#cp', m).value = fresh.check_prompts || '';
      toast(r.status === 'mentioned' ? 'Doanh nghiệp luôn nằm trong top 3: email sẽ không dùng câu bằng chứng' : r.status === 'error' ? 'Không hỏi được AI, xem lỗi bên dưới' : 'Đã điền kết quả kiểm tra vào email');
    } finally { $('#chk', m).disabled = false; $('#chk', m).textContent = 'Kiểm tra AI ngay'; }
  });
  $('#ai', m).onclick = run(async () => {
    $('#ai', m).disabled = true; $('#ai', m).textContent = 'AI đang viết…';
    try {
      const r = await api(`/contacts/${id}/ai`, { body: { campaign_id: c.campaigns[0]?.id } });
      $('#g', m).value = r.greeting; $('#b', m).value = r.brand; $('#s', m).value = r.ai_subject; $('#o', m).value = r.opener; $('#pr', m).value = r.prompts || ''; $('#cp', m).value = r.check_prompts || '';
      toast('AI đã viết xong và lưu');
    } finally { $('#ai', m).disabled = false; $('#ai', m).textContent = 'AI viết lại'; }
  });
  $('#ok', m).onclick = run(async () => {
    await api(`/contacts/${id}`, { method: 'PUT', body: { greeting: $('#g', m).value, brand: $('#b', m).value, ai_subject: $('#s', m).value, opener: $('#o', m).value, prompts: $('#pr', m).value, check_prompts: $('#cp', m).value, ai_finding: $('#af', m).value } });
    m.remove(); toast('Đã lưu'); renderContacts();
  });
}

/* ---------------- Đã gửi ---------------- */
const SENT = {
  sent: ['Đã gửi', ''], opened: ['Đã mở', 'warn'], clicked: ['Đã click link', 'ok'], replied: ['Đã trả lời', 'ok'],
  bounced: ['Bounce', 'bad'], failed: ['Gửi lỗi', 'bad'], unsubscribed: ['Huỷ nhận', 'bad'],
};
const sState = { q: '', status: '', campaign: '', tests: '', page: 1 };
let sentPoll;
// Nội dung đầy đủ của 1 email đã gửi (bản HTML như người nhận thấy, hoặc chữ trơn với thư tay)
async function sentMessageModal(id) {
  const d = await api('/messages/' + id);
  const m = modal(`<div class="row"><h3 style="margin:0">${esc(d.subject || '(không tiêu đề)')}</h3><span class="sp"></span><button class="btn ghost" id="mvClose">Đóng</button></div>
    <p class="small muted" style="margin:4px 0 0">Gửi tới <b>${esc(d.to)}</b> lúc ${dt(d.sent_at)}${d.status === 'failed' ? ` · <span style="color:var(--red)">gửi lỗi: ${esc(d.error || '')}</span>` : ''}</p>
    ${d.rebuilt ? '<p class="small" style="margin:4px 0 0">Email này gửi trước khi phần mềm lưu nội dung, nên đây là bản dựng lại từ mẫu và dữ liệu hiện tại.</p>' : ''}
    <p class="small muted" style="margin:4px 0 0">Mở xem ở đây không tính là khách mở hay click.</p>
    <div id="mvBody">${d.html || d.text ? '' : '<div class="empty">Không có nội dung để hiển thị.</div>'}</div>`);
  m.querySelector('.card').style.maxWidth = '760px';
  if (d.html) $('#mvBody', m).append(emailFrame(d.html));
  else if (d.text) $('#mvBody', m).innerHTML = `<pre style="white-space:pre-wrap;font:inherit;margin-top:8px">${esc(d.text)}</pre>`;
  $('#mvClose', m).onclick = () => m.remove();
}

async function renderSent() {
  const d = await api('/messages?' + new URLSearchParams(sState));
  const camps = campaignsCache.length ? campaignsCache : (campaignsCache = await api('/campaigns'));
  const chip = (k) => `<button class="btn ${sState.status === k ? '' : 'ghost'} fchip" data-st="${k}">${k ? SENT[k][0] : 'Tất cả'} <span class="muted">${fmt((k ? d.counts[k] : d.counts.total) || 0)}</span></button>`;
  view.innerHTML = `
  <div class="row"><h2>Email đã gửi</h2><span class="sp"></span><span class="small muted">Tự cập nhật mỗi 30 giây</span></div>
  ${d.trackingReachable ? '' : `<div class="card small" style="border-color:var(--red)"><b>Chưa đo được lượt mở và click.</b> Phần mềm đang chạy trên máy (localhost) nên thư gửi đi không gọi về được để báo "đã mở / đã click". Trạng thái <b>Đã trả lời</b>, <b>Bounce</b>, <b>Huỷ nhận</b> vẫn cập nhật bình thường. Muốn đo mở/click cần đưa phần mềm lên server có tên miền.</div>`}
  <div class="card">
    <div class="row">${['', 'sent', 'opened', 'clicked', 'replied', 'bounced', 'unsubscribed', 'failed'].map(chip).join('')}</div>
    <div class="row" style="margin-top:10px">
      <input id="sq" placeholder="Tìm email, công ty, tiêu đề" value="${esc(sState.q)}" style="flex:1;min-width:180px">
      <select id="sc"><option value="">Mọi chiến dịch</option>${camps.map((c) => `<option value="${c.id}" ${sState.campaign == c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <label class="small"><input type="checkbox" id="stt" ${sState.tests ? 'checked' : ''}> Gồm thư gửi thử</label>
    </div>
  </div>
  <div class="card tbl">${d.rows.length ? `<table>
    <tr><th>Gửi lúc</th><th>Người nhận</th><th>Chiến dịch</th><th>Tiêu đề</th><th>Trạng thái</th><th>Mở</th><th>Click</th><th>Trả lời</th><th></th></tr>
    ${d.rows.map((r) => `<tr class="srow" data-c="${r.contact_id || ''}" style="${r.contact_id ? 'cursor:pointer' : ''}">
      <td class="small">${dt(r.sent_at)}</td>
      <td><div>${esc(r.brand || r.company || '')}</div><div class="small muted">${esc(r.to_email)}</div></td>
      <td class="small">${r.kind === 'test' ? '<span class="badge">Gửi thử</span>' : esc(r.campaign || '')}${r.step != null && r.kind !== 'test' ? `<div class="muted">Email ${r.step + 1}</div>` : ''}<div class="muted">Gửi từ ${esc(r.sender || '')}</div></td>
      <td class="small" style="max-width:260px">${esc(r.subject || '')}${r.error ? `<div style="color:var(--red)">${esc(r.error.slice(0, 120))}</div>` : ''}</td>
      <td><span class="badge ${SENT[r.state]?.[1] || ''}">${SENT[r.state]?.[0] || r.state}</span></td>
      <td class="small">${r.first_open_at ? `${dt(r.first_open_at)}${r.opens > 1 ? ` <span class="muted">(${r.opens} lần)</span>` : ''}` : '<span class="muted">-</span>'}</td>
      <td class="small">${r.first_click_at ? `${dt(r.first_click_at)}${r.clicks > 1 ? ` <span class="muted">(${r.clicks} lần)</span>` : ''}` : '<span class="muted">-</span>'}</td>
      <td class="small">${r.replied_at ? dt(r.replied_at) : '<span class="muted">-</span>'}</td>
      <td><button class="btn ghost small mview" data-m="${r.id}">Xem email</button></td>
    </tr>`).join('')}
  </table>
  <div class="row" style="margin-top:10px"><span class="muted small">${fmt(d.total)} email · trang ${sState.page}</span><span class="sp"></span>
    <button class="btn ghost" id="spp" ${sState.page <= 1 ? 'disabled' : ''}>‹ Trước</button><button class="btn ghost" id="snp" ${sState.page * 100 >= d.total ? 'disabled' : ''}>Sau ›</button></div>`
    : '<div class="empty">Chưa có email nào được gửi. Khi chiến dịch chạy, mỗi email sẽ hiện ở đây kèm trạng thái.</div>'}</div>`;
  view.querySelectorAll('.fchip').forEach((b) => (b.onclick = () => { sState.status = b.dataset.st; sState.page = 1; renderSent(); }));
  let h;
  $('#sq').oninput = (e) => { clearTimeout(h); h = setTimeout(() => { sState.q = e.target.value; sState.page = 1; renderSent(); }, 350); };
  $('#sc').onchange = (e) => { sState.campaign = e.target.value; sState.page = 1; renderSent(); };
  $('#stt').onchange = (e) => { sState.tests = e.target.checked ? '1' : ''; sState.page = 1; renderSent(); };
  $('#spp') && ($('#spp').onclick = () => { sState.page--; renderSent(); });
  $('#snp') && ($('#snp').onclick = () => { sState.page++; renderSent(); });
  view.querySelectorAll('.srow[data-c]').forEach((tr) => tr.dataset.c && (tr.onclick = () => contactModal(tr.dataset.c)));
  view.querySelectorAll('.mview').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); sentMessageModal(b.dataset.m); }));
  clearTimeout(sentPoll);
  sentPoll = setTimeout(() => location.hash === '#sent' && !document.querySelector('.modal') && renderSent(), 30_000);
}

/* ---------------- Phản hồi ---------------- */
// Chỉ giữ phần khách viết: cắt từ chữ ký / lời chào cuối thư trở đi
const SIGN_RE = /^\s*(--+|_{3,}|(best|kind|warm)?\s*regards?\b|thanks?( you)?( and best regards)?\s*[,.!]*$|thank you\b.*[,.]?$|trân trọng|thân ái|kính thư|with regards|sent from|chi tiết xin liên hệ|head office|hotline|tel\s*[:.]|address\s*:|địa chỉ\s*:)/i;
function replyText(s) {
  const out = [];
  for (const line of String(s || '').split('\n')) {
    if (SIGN_RE.test(line)) break;
    out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
async function renderReplies() {
  const rows = await api('/replies');
  const showAuto = localStorage.getItem('replies_auto') === '1';
  const list = rows.filter((r) => showAuto || !r.is_auto);
  view.innerHTML = `<div class="row"><h2>Phản hồi</h2><span class="sp"></span>
    <label class="small"><input type="checkbox" id="rAuto" ${showAuto ? 'checked' : ''}> Hiện cả thư trả lời tự động (${rows.filter((r) => r.is_auto).length})</label></div>
  ${list.length ? `<div class="tbl"><table><thead><tr><th style="width:30%">Email phản hồi</th><th>Nội dung</th></tr></thead><tbody>
    ${list.map((r) => {
      const t = replyText(r.snippet);
      return `<tr><td>${r.gmail ? `<a href="${esc(r.gmail)}" target="_blank" rel="noopener" title="Mở trong Gmail">${esc(r.from_email)}</a>` : esc(r.from_email)}
        ${r.is_auto ? ' <span class="badge">tự động</span>' : ''}<div class="small muted">${dt(r.received_at)}</div></td>
        <td style="white-space:pre-wrap">${t ? esc(t) : '<span class="muted">(Không có nội dung, chỉ có chữ ký)</span>'}</td></tr>`;
    }).join('')}</tbody></table></div>` : '<div class="card empty">Chưa có phản hồi. App kiểm tra hộp thư gửi vài phút một lần và báo ngay khi có người trả lời.</div>'}`;
  $('#rAuto').onchange = (e) => { try { localStorage.setItem('replies_auto', e.target.checked ? '1' : '0'); } catch {} renderReplies(); };
}

/* ---------------- Kiểm tra rác ---------------- */
async function renderPlacement() {
  const d = await api('/placement');
  const camps = await api('/campaigns');
  view.innerHTML = `<h2>Kiểm tra vào inbox hay spam</h2>
  <div class="card">
    <p class="small">Cách làm: app gửi email chiến dịch tới các <b>hộp thư mồi</b> (Gmail, Yahoo, email doanh nghiệp… do SEODO tạo sẵn), rồi đăng nhập vào từng hộp để xem thư nằm ở Inbox, tab Quảng cáo hay Spam. Kết quả tự cập nhật sau 2, 5, 12 phút.
    Không có công cụ nào biết chính xác thư vào spam ở hộp thư <i>của khách</i>; kiểm tra bằng hộp thư mồi là cách ngành email dùng để ước lượng.</p>
    <p class="small"><b>Hộp thư mồi đang có (${d.seeds.length}):</b> ${d.seeds.map((s) => `${esc(s.label)} <span class="muted">(${s.provider})</span>`).join(', ') || '<span style="color:var(--red)">chưa có — khai báo trong file seeds.json (xem README)</span>'}</p>
    <div class="row">
      <select id="pc">${camps.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
      <select id="ps"></select>
      <button class="btn" id="run" ${!d.seeds.length || !camps.length ? 'disabled' : ''}>Chạy kiểm tra</button>
    </div>
  </div>
  ${d.tests.map((t) => {
    const n = t.results.length, inbox = t.results.filter((r) => ['inbox', 'promotions', 'other_tab'].includes(r.result)).length, spam = t.results.filter((r) => r.result === 'spam').length;
    return `<div class="card"><div class="row"><b>${esc(t.campaign || '')}</b><span class="muted small">Email ${t.step + 1} · ${dt(t.created_at)}</span><span class="sp"></span>
      <span class="small">Vào hộp thư <b>${inbox}/${n}</b> · Spam <b style="color:var(--red)">${spam}/${n}</b></span>
      <button class="btn ghost" data-check="${t.id}">Kiểm tra lại</button></div>
      <table style="margin-top:8px"><tr><th>Hộp thư mồi</th><th>Nhà cung cấp</th><th>Kết quả</th><th>Lúc kiểm</th></tr>
      ${t.results.map((r) => `<tr><td>${esc(r.seed)}</td><td>${esc(r.provider)}</td><td>${place(r)}${r.detail ? `<div class="small muted">${esc(r.detail)}</div>` : ''}</td><td class="small">${dt(r.checked_at)}</td></tr>`).join('')}
      </table></div>`;
  }).join('')}`;
  const fillSteps = () => {
    const c = camps.find((x) => x.id == $('#pc').value);
    $('#ps').innerHTML = (c?.steps || []).map((s, i) => `<option value="${i}">Email ${i + 1}</option>`).join('');
  };
  $('#pc').onchange = fillSteps;
  fillSteps();
  $('#run').onclick = run(async () => {
    await api('/placement', { body: { campaign_id: $('#pc').value, step: $('#ps').value } });
    toast('Đã gửi tới hộp thư mồi. Kết quả có sau khoảng 2 phút.');
    renderPlacement();
  });
  view.querySelectorAll('[data-check]').forEach((b) => (b.onclick = run(async () => {
    b.disabled = true; b.textContent = 'Đang kiểm…';
    await api(`/placement/${b.dataset.check}/check`, { body: {} });
    renderPlacement();
  })));
}

/* ---------------- Cài đặt & API ---------------- */
async function renderSettings() {
  const { config: c } = await api('/health');
  const key = c.apiKey || 'CHƯA_ĐẶT_API_KEY';
  const curl = `curl -X POST ${c.apiUrl} \\
  -H "X-API-Key: ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "source": "agent-tim-data",
    "tags": "bat-dong-san,ha-noi",
    "campaign_id": 1,
    "contacts": [
      {"email": "a@congty.vn", "name": "Nguyễn Văn A", "company": "Công ty A",
       "title": "Giám đốc Marketing", "website": "congty.vn", "industry": "Bất động sản"}
    ]
  }'`;
  view.innerHTML = `<h2>Cài đặt &amp; API</h2>
  <div class="grid2">
    <div class="card">
      <h3>Cấu hình hiện tại <span class="small muted">(sửa trong file .env rồi khởi động lại)</span></h3>
      <table class="small">
        <tr><td>Gửi từ</td><td>${esc(c.from)}</td></tr>
        <tr><td>Chế độ</td><td>${c.dryRun ? '<span class="badge warn">DRY RUN — chưa gửi thật</span>' : '<span class="badge ok">Gửi thật</span>'}</td></tr>
        <tr><td>SMTP</td><td>${esc(c.smtp)}</td></tr>
        <tr><td>IMAP</td><td>${esc(c.imap)}</td></tr>
        <tr><td>Hạn mức</td><td>${c.limits.daily}/ngày · ${c.limits.hourly}/giờ · cách nhau ${c.limits.minDelay}–${c.limits.maxDelay} giây</td></tr>
        <tr><td>Khung giờ</td><td>${c.window.start}–${c.window.end}, thứ ${c.window.days.map((d) => (d === 7 ? 'CN' : d + 1)).join(', ')}</td></tr>
        <tr><td>Tiền tố tiêu đề</td><td>${esc(c.subjectPrefix) || '<span class="muted">không</span>'}</td></tr>
        <tr><td>Link theo dõi</td><td>${esc(c.publicUrl)} ${c.trackingReachable ? '' : '<span class="badge warn">localhost: chưa đo được mở/click/huỷ</span>'}</td></tr>
        <tr><td>AI viết lời mở</td><td>${c.ai ? 'Đang dùng ' + esc(c.ai) : '<span class="badge warn">Chưa có ANTHROPIC_API_KEY</span>'}</td></tr>
        <tr><td>Kiểm tra AI</td><td>${c.checkEngines?.length ? esc(c.checkEngines.join(' · ')) : '<span class="badge warn">Chưa có OPENAI_API_KEY / GEMINI_API_KEY</span>'}</td></tr>
        <tr><td>Thông báo</td><td>${c.telegram ? 'Telegram ✓' : 'Telegram ✕'} · ${c.notifyEmail ? 'Email ' + esc(c.notifyEmail) : 'Email ✕'}</td></tr>
      </table>
      <div class="row" style="margin-top:12px">
        <button class="btn ghost" id="vSmtp">Thử đăng nhập SMTP</button>
        <button class="btn ghost" id="vInbox">Kiểm tra hộp thư ngay</button>
        <button class="btn ghost" id="vNotify">Gửi thông báo thử</button>
      </div>
      <div id="vRes" class="small" style="margin-top:8px"></div>
    </div>
    <div class="card">
      <h3>Giới hạn hộp thư gửi</h3>
      <p class="small">Áp dụng chung cho mọi chiến dịch, để bảo vệ hộp thư gửi. Lưu là có hiệu lực ngay.</p>
      <div class="row">
        <div><label class="f">Tối đa email/ngày</label><input type="number" id="lmDaily" min="1" max="2000" style="width:110px" value="${c.limits.daily}"></div>
        <div><label class="f">Tối đa email/giờ</label><input type="number" id="lmHourly" min="1" max="500" style="width:110px" value="${c.limits.hourly}"></div>
        <div><label class="f">Cách nhau (giây)</label><div class="row"><input type="number" id="lmMin" min="10" style="width:80px" value="${c.limits.minDelay}"><span class="small muted">đến</span><input type="number" id="lmMax" min="10" style="width:80px" value="${c.limits.maxDelay}"></div></div>
      </div>
      <p class="small muted">Gợi ý cho hộp thư mới: tuần 1 khoảng 20/ngày, tăng thêm 10 mỗi tuần nếu bounce dưới 2% và không ai báo spam, tối đa 50/ngày cho một hộp thư.</p>
      <div class="row"><button class="btn" id="lmSave">Lưu giới hạn</button><span id="lmRes" class="small"></span></div>
    </div>
    <div class="card" style="grid-column:1/-1">
      <h3>Các hộp thư gửi</h3>
      <p class="small">Thêm hộp thư để gửi được nhiều hơn mỗi ngày. Mỗi người nhận chỉ nhận email từ 1 hộp: email đầu đi từ hộp còn nhiều lượt nhất trong ngày, email nhắc lại đi từ đúng hộp đó. Thư trả lời ở mọi hộp đều được đọc và báo về.
      Lưu ý: số email/ngày của từng chiến dịch (Bước 4 · Lịch gửi) vẫn giới hạn tổng, thêm hộp thư thì nhớ tăng ở đó.</p>
      <div id="sdList" class="tbl"><div class="muted small">Đang tải…</div></div>
      <details style="margin-top:12px"><summary class="btn ghost" style="display:inline-block">+ Thêm hộp thư gửi</summary>
        <p class="small" style="margin-top:10px">Tạo mật khẩu ứng dụng (16 ký tự) tại myaccount.google.com/apppasswords, <b>đăng nhập đúng hộp thư cần thêm</b> khi tạo. Địa chỉ phụ (alias) không dùng được, phải là tài khoản riêng.</p>
        <div class="row">
          <div><label class="f">Email</label><input id="sdEmail" placeholder="phuonganh@seodo.vn" style="width:220px"></div>
          <div><label class="f">Tên hiển thị</label><input id="sdName" placeholder="${esc(c.fromName || 'Dương Hoà - SEODO')}" style="width:200px"></div>
          <div><label class="f">Mật khẩu ứng dụng</label><input id="sdPass" type="password" autocomplete="new-password" placeholder="16 ký tự" style="width:170px"></div>
        </div>
        <div class="row">
          <div><label class="f">Email/ngày</label><input type="number" id="sdDaily" value="30" min="1" style="width:90px"></div>
          <div><label class="f">Email/giờ</label><input type="number" id="sdHourly" value="10" min="1" style="width:90px"></div>
          <div><label class="f">Hoặc tăng dần theo tuần</label><input id="sdRamp" placeholder="vd 20, 35, 50" style="width:140px"></div>
          <div><label class="f">Tính tuần từ ngày</label><input type="date" id="sdDate" value="${new Date().toLocaleDateString('sv-SE')}"></div>
        </div>
        <p class="small muted">Hộp thư mới chưa từng gửi số lượng lớn: nên bắt đầu 20/ngày rồi tăng dần (vd 20, 35, 50).</p>
        <div class="row"><button class="btn" id="sdAdd">Thử đăng nhập và thêm</button></div>
        <div id="sdRes" class="small" style="margin-top:8px"></div>
      </details>
    </div>
    <div class="card">
      <h3>Hộp thư chính</h3>
      <p class="small">Hộp thư chính là <b>${esc(c.from)}</b>. Đổi sang hộp thư khác: tạo mật khẩu ứng dụng (16 ký tự) cho hộp thư đó tại myaccount.google.com/apppasswords, <b>đăng nhập đúng hộp thư đó</b> khi tạo.</p>
      <label class="f">Email gửi</label><input id="snEmail" class="full" placeholder="support@seodo.vn">
      <label class="f">Mật khẩu ứng dụng</label><input id="snPass" type="password" class="full" autocomplete="new-password" placeholder="16 ký tự, có dấu cách cũng được">
      <div class="row" style="margin-top:10px"><button class="btn" id="snSave">Thử và lưu</button><span class="small muted">Thử đăng nhập trước; sai thì giữ nguyên email đang dùng.</span></div>
      <div id="snRes" class="small" style="margin-top:8px"></div>
    </div>
    <div class="card">
      <h3>API cho AI Agent tìm data</h3>
      <p class="small">AI Agent gọi <code>POST ${esc(c.apiUrl)}</code> với header <code>X-API-Key</code>. Trùng email sẽ được bổ sung thông tin, không tạo bản ghi đôi. Tên miền không nhận email bị loại ngay.
      Có <code>campaign_id</code> thì liên hệ được đưa thẳng vào chiến dịch.</p>
      <pre>${esc(curl)}</pre>
      <p class="small">Phản hồi: <code>{"received":1,"inserted":1,"updated":0,"invalid":[],"enrolled":1}</code><br>
      Xem danh sách chiến dịch: <code>GET /api/v1/campaigns</code> · số liệu: <code>GET /api/v1/stats</code></p>
      <button class="btn ghost" id="copy">Sao chép lệnh mẫu</button>
    </div>
  </div>`;
  $('#lmSave').onclick = run(async () => {
    const r = await api('/settings/limits', { body: { daily: $('#lmDaily').value, hourly: $('#lmHourly').value, minDelay: $('#lmMin').value, maxDelay: $('#lmMax').value } });
    $('#lmRes').textContent = `Đã lưu: ${r.limits.daily}/ngày, ${r.limits.hourly}/giờ, cách nhau ${r.limits.minDelay}–${r.limits.maxDelay} giây.`;
    refreshState();
  });
  $('#snSave').onclick = run(async () => {
    const b = $('#snSave'); b.disabled = true; b.textContent = 'Đang thử đăng nhập…';
    try {
      const r = await api('/settings/sender', { body: { email: $('#snEmail').value, pass: $('#snPass').value } });
      $('#snPass').value = '';
      if (!r.ok) {
        $('#snRes').innerHTML = `<span style="color:var(--red)"><b>Chưa lưu.</b> Gửi thư: ${esc(r.smtp)}<br>Đọc hộp thư: ${esc(r.imap)}</span><br>Thường do mật khẩu tạo khi đang đăng nhập hộp thư khác, hoặc hộp thư này chỉ là địa chỉ phụ (alias).`;
        return;
      }
      $('#snRes').innerHTML = `<b>Đã lưu.</b> Từ giờ gửi và đọc hộp thư bằng ${esc(r.email)}. Phần mềm đang khởi động lại…`;
      setTimeout(() => location.reload(), 9000);
    } finally { b.disabled = false; b.textContent = 'Thử và lưu'; }
  });
  renderSenders();
  $('#sdAdd').onclick = run(async () => {
    const b = $('#sdAdd'); b.disabled = true; b.textContent = 'Đang thử đăng nhập…';
    try {
      const r = await api('/settings/senders', { body: { email: $('#sdEmail').value, name: $('#sdName').value, pass: $('#sdPass').value,
        daily: $('#sdDaily').value, hourly: $('#sdHourly').value, ramp: $('#sdRamp').value, start_date: $('#sdDate').value } });
      $('#sdPass').value = '';
      if (!r.ok) {
        $('#sdRes').innerHTML = `<span style="color:var(--red)"><b>Chưa thêm.</b> Gửi thư: ${esc(r.smtp)}<br>Đọc hộp thư: ${esc(r.imap)}</span><br>Thường do mật khẩu tạo khi đang đăng nhập hộp thư khác, hoặc hộp thư này chỉ là địa chỉ phụ (alias).`;
        return;
      }
      $('#sdRes').innerHTML = `<b>Đã thêm ${esc(r.email)}.</b> Từ lượt gửi kế tiếp, phần mềm chia người nhận cho cả hộp này.`;
      $('#sdEmail').value = '';
      renderSenders(); refreshState();
    } finally { b.disabled = false; b.textContent = 'Thử đăng nhập và thêm'; }
  });
  $('#copy').onclick = () => navigator.clipboard.writeText(curl).then(() => toast('Đã sao chép'));
  const show = (r) => ($('#vRes').textContent = typeof r === 'string' ? r : JSON.stringify(r));
  $('#vSmtp').onclick = run(async () => { show('Đang thử…'); const r = await api('/health/smtp', { body: {} }); show((r.ok ? '✓ ' : '✕ ') + r.note); });
  $('#vInbox').onclick = run(async () => {
    show('Đang đọc hộp thư…');
    const r = await api('/health/inbox', { body: {} });
    show(r.skipped ? r.skipped : r.state.lastError ? '✕ ' + r.state.lastError : r.initialized ? '✓ Kết nối được. Lần đầu: đã đánh dấu mốc, từ giờ app chỉ đọc thư mới.' : `✓ Đã xử lý ${r.processed} thư mới (${r.replies} phản hồi, ${r.bounces} bounce)`);
  });
  $('#vNotify').onclick = run(async () => { const r = await api('/health/notify', { body: {} }); show(r.channels ? `Đã gửi qua ${r.channels} kênh` : 'Chưa cấu hình Telegram hay NOTIFY_EMAIL'); });
}


/* ---------------- Báo cáo ngày ---------------- */
// Khoảng ngày đang xem: mặc định 7 ngày gần nhất, giữ nguyên khi chuyển tab trong phiên
const isoDay = (d) => d.toLocaleDateString('sv-SE');
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return isoDay(d); };
let reportRange = { from: daysAgo(6), to: isoDay(new Date()), preset: '7' };
async function renderReport() {
  const R = reportRange;
  const data = await api(`/report/daily?from=${R.from}&to=${R.to}`);
  const dd = (d) => `${d.slice(8)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  const steps = (t) => `<div class="small muted">E1 ${fmt(t.steps[0])} · E2 ${fmt(t.steps[1])} · E3 ${fmt(t.steps[2])}</div>`;
  const cells = (t) => `<td class="n"><b>${fmt(t.sent)}</b>${t.sent ? steps(t) : ''}</td><td class="n">${fmt(t.opened)}</td><td class="n">${fmt(t.clicked)}</td>
    <td class="n">${t.replied ? `<b>${fmt(t.replied)}</b>` : 0}</td><td class="n">${fmt(t.bounced)}</td>`;
  const sum = data.reduce((a, d) => { for (const k of ['sent', 'opened', 'clicked', 'replied', 'bounced']) a[k] += d.total[k]; d.total.steps.forEach((v, i) => (a.steps[i] += v)); return a; },
    { sent: 0, opened: 0, clicked: 0, replied: 0, bounced: 0, steps: [0, 0, 0] });
  view.innerHTML = `<div class="row"><h2>Báo cáo ngày</h2><span class="sp"></span>
    <button id="rpCsv" class="btn ghost">Tải CSV</button></div>
  <div class="card rp-range">
    <div class="rp-presets">${[['7', '7 ngày'], ['14', '14 ngày'], ['30', '30 ngày'], ['month', 'Tháng này'], ['lastmonth', 'Tháng trước']]
      .map(([k, t]) => `<button class="btn ${R.preset === k ? '' : 'ghost'}" data-p="${k}">${t}</button>`).join('')}</div>
    <label>Từ ngày <input type="date" id="rpFrom" value="${R.from}" max="${isoDay(new Date())}"></label>
    <label>Đến ngày <input type="date" id="rpTo" value="${R.to}" max="${isoDay(new Date())}"></label>
    <button id="rpGo" class="btn">Xem báo cáo</button>
    <span class="small muted">${data.length} ngày · ${dd(R.from)} – ${dd(R.to)}</span>
  </div>
  <div class="kpis">
    <div class="kpi"><span>Đã gửi</span><b>${fmt(sum.sent)}</b><small>E1 ${fmt(sum.steps[0])} · E2 ${fmt(sum.steps[1])} · E3 ${fmt(sum.steps[2])}</small></div>
    <div class="kpi"><span>Mở</span><b>${fmt(sum.opened)}</b><small>email được mở</small></div>
    <div class="kpi"><span>Click</span><b>${fmt(sum.clicked)}</b><small>email có click link</small></div>
    <div class="kpi"><span>Phản hồi</span><b>${fmt(sum.replied)}</b><small>thư trả lời của người thật</small></div>
    <div class="kpi"><span>Bounce</span><b>${fmt(sum.bounced)}</b><small>email bị trả về</small></div>
  </div>
  <div class="card"><div class="tbl"><table>
    <thead><tr><th>Ngày / Chiến dịch</th><th class="n">Đã gửi</th><th class="n">Mở</th><th class="n">Click</th><th class="n">Phản hồi</th><th class="n">Bounce</th></tr></thead>
    <tbody>${data.map((d) => `
      <tr class="rp-day"><td><b>${dd(d.day)}</b></td>${cells(d.total)}</tr>
      ${d.campaigns.map((c) => `<tr><td style="padding-left:24px">${esc(c.name)}</td>${cells(c)}</tr>`).join('')}`).join('')}
    </tbody></table></div></div>
  <div class="card small muted">Mỗi con số tính theo ngày nó xảy ra: "Đã gửi" là email đi trong ngày (E1 email đầu, E2 và E3 email nhắc lại);
    "Mở" và "Click" là số email có lượt mở hoặc click đầu tiên trong ngày, kể cả email gửi từ hôm trước, đã loại lượt mở ảo của bộ quét bảo mật;
    "Phản hồi" là thư trả lời của người thật, không tính thư tự động. Mặc định hiện 7 ngày gần nhất; chọn khoảng khác ở khung phía trên. Báo cáo của mỗi ngày được gửi tự động lúc 22:05 qua kênh thông báo trong Cài đặt.</div>`;
  const today = new Date();
  const PRESET = {
    7: () => [daysAgo(6), isoDay(today)], 14: () => [daysAgo(13), isoDay(today)], 30: () => [daysAgo(29), isoDay(today)],
    month: () => [isoDay(new Date(today.getFullYear(), today.getMonth(), 1)), isoDay(today)],
    lastmonth: () => [isoDay(new Date(today.getFullYear(), today.getMonth() - 1, 1)), isoDay(new Date(today.getFullYear(), today.getMonth(), 0))],
  };
  view.querySelectorAll('.rp-presets button').forEach((b) => (b.onclick = () => {
    const [from, to] = PRESET[b.dataset.p]();
    reportRange = { from, to, preset: b.dataset.p };
    run(renderReport)();
  }));
  $('#rpGo').onclick = () => {
    let from = $('#rpFrom').value, to = $('#rpTo').value;
    if (!from || !to) return toast('Chọn đủ ngày bắt đầu và ngày kết thúc', true);
    if (from > to) [from, to] = [to, from];
    reportRange = { from, to, preset: '' };
    run(renderReport)();
  };
  $('#rpCsv').onclick = () => {
    const lines = [['Ngày', 'Chiến dịch', 'Đã gửi', 'Email 1', 'Email 2', 'Email 3', 'Mở', 'Click', 'Phản hồi', 'Bounce']];
    for (const d of data) for (const c of [{ ...d.total, name: 'TỔNG' }, ...d.campaigns]) lines.push([dd(d.day), c.name, c.sent, ...c.steps, c.opened, c.clicked, c.replied, c.bounced]);
    const csv = '﻿' + lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `bao-cao-ngay-${R.from}-den-${R.to}.csv`;
    a.click();
  };
}

/* ---------------- Điều hướng ---------------- */
const ROUTES = { overview: renderOverview, report: renderReport, campaigns: renderCampaigns, sent: renderSent, contacts: renderContacts, replies: renderReplies, placement: renderPlacement, settings: renderSettings };
function go(tab) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  location.hash = tab;
  view.innerHTML = '<div class="empty">Đang tải…</div>';
  run(ROUTES[tab])();
}
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => go(b.dataset.tab)));
go(ROUTES[location.hash.slice(1)] ? location.hash.slice(1) : 'overview');
if (location.hash.slice(1) !== 'overview' && location.hash) refreshState();
setInterval(refreshState, 30_000);
