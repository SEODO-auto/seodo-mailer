import { config } from './config.js';
import { q, now, holdLock, kv } from './db.js';
import { buildMessage, sendRaw, newToken, messageIdFor } from './mailer.js';
import { setContactStatus } from './contacts.js';
import { notify } from './notify.js';
import { maybeSendDailyReport } from './stats.js';
import { aiEnabled, writeIntro, usesAi, needsAi, startCampaignWriting, aiJobs } from './ai.js';
import { getLimits, listSenders, findSender, senderDaily, sentBy, pausedUntil, pauseSender } from './senders.js';
export { getLimits };

// Mỗi hộp thư có nhịp chờ riêng (nextAt: email -> mốc giờ được gửi tiếp); nextAllowedAt chỉ để báo giao diện (mốc sớm nhất)
const state = { nextAllowedAt: 0, nextAt: new Map(), pausedUntil: 0, lastError: null, busy: false };

const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const localDate = (d = new Date()) => d.toLocaleDateString('sv-SE'); // YYYY-MM-DD theo múi giờ app


/** Lịch gửi của chiến dịch; thiếu trường nào thì dùng khung giờ mặc định trong .env */
export function scheduleOf(raw) {
  let s = {};
  try { s = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {}; } catch {}
  return {
    start_date: s.start_date || '',
    days: Array.isArray(s.days) && s.days.length ? s.days.map(Number) : config.window.days,
    start: s.start || config.window.start,
    end: s.end || config.window.end,
    daily: Number(s.daily) || 0, // 0 = chỉ theo giới hạn hộp thư
    ramp: Array.isArray(s.ramp) ? s.ramp.map(Number).filter((n) => n > 0) : [], // tăng dần theo tuần, vd [15,25,40]
  };
}
/** Số email/ngày áp dụng hôm nay: có "tăng dần theo tuần" thì lấy mức của tuần hiện tại (hết danh sách giữ mức cuối) */
export function dailyFor(sch, d = new Date()) {
  if (!sch.ramp?.length) return sch.daily;
  const from = sch.start_date ? new Date(sch.start_date + 'T00:00:00') : d;
  const week = Math.max(0, Math.floor((d - from) / (7 * 864e5)));
  return sch.ramp[Math.min(week, sch.ramp.length - 1)];
}
export function scheduleOpen(sch, d = new Date()) {
  if (sch.start_date && localDate(d) < sch.start_date) return false;
  const t = hm(d);
  return sch.days.includes(d.getDay() || 7) && t >= sch.start && t < sch.end;
}
export const inWindow = (d = new Date()) => scheduleOpen(scheduleOf(null), d);
// Rải email đều trong khung giờ: sau mỗi email, chiến dịch chờ (thời gian còn lại trong ngày / số email còn lại) ± 40%
// để không gửi dồn một lúc. Lưu trong kv để các tiến trình app dùng chung.
const paceNext = { get: (id) => Number(kv.get(`pace:${id}`)) || 0, set: (id, t) => kv.set(`pace:${id}`, Math.round(t)) };
function setPace(campaignId) {
  const c = q.get(`SELECT schedule FROM campaigns WHERE id=?`, campaignId);
  if (!c) return;
  const sch = scheduleOf(c.schedule);
  const daily = dailyFor(sch);
  if (!daily) return;
  const [h, m] = sch.end.split(':').map(Number);
  const end = new Date(); end.setHours(h, m, 0, 0);
  const left = daily - sentTodayFor(campaignId);
  if (left <= 0) return;
  const gap = Math.max(0, end - Date.now()) / left;
  paceNext.set(campaignId, Date.now() + gap * (0.6 + Math.random() * 0.8));
}
const sentTodayFor = (campaignId) =>
  q.get(`SELECT COUNT(*) n FROM messages WHERE kind='campaign' AND status<>'failed' AND campaign_id=? AND sent_at>=?`, campaignId, startOfToday()).n;

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}
const countSince = (iso) =>
  q.get(`SELECT COUNT(*) n FROM messages WHERE kind IN ('campaign','test','seed') AND status<>'failed' AND sent_at>=?`, iso).n;

export function sendStatus() {
  const sentToday = countSince(startOfToday());
  const sentHour = countSince(new Date(Date.now() - 3600e3).toISOString());
  const queued = q.get(
    `SELECT COUNT(*) n FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id JOIN contacts ct ON ct.id=e.contact_id
     WHERE e.status='active' AND c.status='running' AND ct.status='active' AND e.next_at<=?`,
    now()
  ).n;
  const senders = listSenders();
  // "Trong giờ gửi" = có ít nhất 1 chiến dịch đang chạy mà lịch của nó đang mở
  const running = q.all(`SELECT schedule FROM campaigns WHERE status='running'`);
  return {
    inWindow: running.length ? running.some((c) => scheduleOpen(scheduleOf(c.schedule))) : inWindow(),
    sentToday,
    sentHour,
    // Tổng của mọi hộp thư gửi
    daily: senders.reduce((a, s) => a + senderDaily(s), 0),
    hourly: senders.reduce((a, s) => a + s.hourly, 0),
    senders: senders.length,
    queuedNow: queued,
    nextAllowedAt: (() => { const t = [...state.nextAt.values()].filter((v) => v > Date.now()); return t.length ? new Date(Math.min(...t)).toISOString() : null; })(),
    // Chỉ báo tạm dừng khi mọi hộp thư đều đang nghỉ
    pausedUntil: senders.every((s) => pausedUntil(s.email) > Date.now()) ? new Date(Math.min(...senders.map((s) => pausedUntil(s.email)))).toISOString() : null,
    lastError: state.lastError,
    dryRun: config.dryRun,
  };
}

const rand = (a, b) => a + Math.random() * (b - a);

// Các hộp thư chiến dịch được chọn (trống = chia đều mọi hộp)
const campaignSenders = (c) => String(c.sender_email || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);

export async function tick() {
  if (state.busy) return;
  if (!holdLock('worker')) return; // bản app khác đang giữ việc gửi
  state.busy = true;
  let again = false;
  try {
    finishCampaigns();
    resumeAiWriting();
    maybeSendDailyReport({ kv, notify, publicUrl: config.publicUrl }).catch((e) => console.error('[report]', e.message));
    const lim = getLimits();
    // Hộp thư còn được gửi: chưa chạm giới hạn ngày/giờ của chính nó và không bị Gmail chặn tạm
    const today = startOfToday(), hourAgo = new Date(Date.now() - 3600e3).toISOString();
    const ready = listSenders()
      .filter((s) => s.pass && Date.now() >= pausedUntil(s.email) && Date.now() >= (state.nextAt.get(s.email) || 0) && sentBy(s.email, hourAgo) < s.hourly)
      .map((s) => ({ ...s, used: sentBy(s.email, today), cap: senderDaily(s) }))
      .filter((s) => s.used < s.cap);
    if (!ready.length) return;

    // Chỉ chọn chiến dịch đang trong lịch gửi và chưa chạm số email/ngày của chính nó
    const readyEmails = new Set(ready.map((s) => s.email));
    const openCampaigns = q.all(`SELECT id, schedule, sender_email FROM campaigns WHERE status='running'`)
      .filter((c) => {
        // Chiến dịch chọn hộp thư riêng thì chỉ gửi khi hộp đó còn lượt
        if (c.sender_email && !campaignSenders(c).some((e) => readyEmails.has(e))) return false;
        const sch = scheduleOf(c.schedule);
        const daily = dailyFor(sch);
        // Rải đều trong ngày: chưa tới lượt kế tiếp của chiến dịch thì chờ
        return scheduleOpen(sch) && (!daily || sentTodayFor(c.id) < daily) && Date.now() >= (paceNext.get(c.id) || 0);
      })
      .map((c) => c.id);
    if (!openCampaigns.length) return;
    // Chia lượt xen kẽ: email nhắc lại (email 2, 3) vẫn đi trước; còn email đầu thì chiến dịch nào hôm nay
    // gửi ít nhất được lượt trước, để một chiến dịch có hàng đợi dài không chiếm hết lượt gửi của các chiến dịch khác
    // Email nhắc lại chỉ xét khi hộp thư đã gửi email đầu đang sẵn sàng (hoặc hộp đó không còn): hộp khác đang chờ nhịp thì bỏ qua, không chặn cả vòng gửi
    const primary = config.from.email.toLowerCase();
    const activeEmails = listSenders().map((s) => s.email);
    const inList = (arr) => (arr.length ? arr.map(() => '?').join(',') : "''");
    const remindOk = `(LOWER(COALESCE(e.sender,?)) IN (${inList(ready.map((s) => s.email))}) OR LOWER(COALESCE(e.sender,?)) NOT IN (${inList(activeEmails)}))`;
    const remindArgs = [primary, ...ready.map((s) => s.email), primary, ...activeEmails];
    const pick = (ids, stepCond) => q.get(
      `SELECT e.*, c.name AS campaign_name, c.from_name, c.sender_email, c.steps, c.track_opens, c.track_clicks, c.ai_brief, c.design FROM enrollments e
       JOIN campaigns c ON c.id=e.campaign_id JOIN contacts ct ON ct.id=e.contact_id
       WHERE e.status='active' AND c.status='running' AND ct.status='active' AND e.next_at<=? AND ${stepCond}
         AND c.id IN (${ids.map(() => '?').join(',')})${stepCond === 'e.next_step>0' ? ` AND ${remindOk}` : ''}
       ORDER BY e.next_step DESC, (COALESCE(ct.opener,'')='') , e.next_at, e.id LIMIT 1`,
      now(), ...ids, ...(stepCond === 'e.next_step>0' ? remindArgs : [])
    );
    let job = pick(openCampaigns, 'e.next_step>0');
    if (!job) {
      const order = openCampaigns.map((id) => ({ id, n: sentTodayFor(id) })).sort((a, b) => a.n - b.n || a.id - b.id);
      for (const { id } of order) if ((job = pick([id], 'e.next_step=0'))) break;
    }
    if (!job) return;
    // Email nhắc lại đi từ đúng hộp đã gửi email đầu (hộp đó đã bị xoá thì dùng hộp khác);
    // email đầu chia cho hộp còn nhiều chỗ nhất trong ngày
    let from;
    if (job.next_step > 0) {
      const mine = campaignSenders(job);
      const want = (job.sender || mine[0] || config.from.email).toLowerCase();
      from = ready.find((s) => s.email === want);
      if (!from && findSender(want)) return; // hộp đó hôm nay hết lượt, chờ
      from = from || (mine.length ? ready.find((s) => mine.includes(s.email)) : ready[0]);
      if (!from) return;
    } else if (job.sender_email) {
      // Chiến dịch chọn nhiều hộp: chia cho hộp còn nhiều chỗ nhất trong số đã chọn
      const mine = campaignSenders(job);
      from = ready.filter((s) => mine.includes(s.email)).sort((a, b) => a.used / a.cap - b.used / b.cap)[0];
      if (!from) return;
    } else {
      from = ready.sort((a, b) => a.used / a.cap - b.used / b.cap)[0];
    }
    try {
      await sendStep(job, from);
      setPace(job.campaign_id);
    } catch (err) {
      if (!err.hold) throw err;
      // Hoãn người này 1 giờ (tối đa 3 lần) để không gọi AI liên tục
      const attempts = job.attempts + 1;
      q.run(
        `UPDATE enrollments SET attempts=?, last_error=?, status=?, next_at=? WHERE id=?`,
        attempts, err.message.slice(0, 500), attempts >= 3 ? 'failed' : 'active',
        new Date(Date.now() + 3600e3).toISOString(), job.id
      );
      state.lastError = { at: now(), text: err.message };
      return;
    }
    // Nhịp chờ riêng của hộp vừa gửi; các hộp khác vẫn gửi tiếp được ngay
    state.nextAt.set(from.email, Date.now() + rand(lim.minDelay, lim.maxDelay) * 1000);
    again = true;
  } catch (err) {
    console.error('[worker]', err);
  } finally {
    state.busy = false;
    // Đặt đúng một hẹn giờ: vừa gửi xong thì xét tiếp sớm (hộp khác có thể đã sẵn sàng), hoặc dậy đúng lúc hộp thư gần nhất hết nhịp chờ, không đợi vòng 10 giây
    clearTimeout(state.wake);
    const waits = [...state.nextAt.values()].filter((v) => v > Date.now());
    if (again || waits.length) state.wake = setTimeout(tick, again ? 1000 : Math.max(500, Math.min(...waits) - Date.now() + 50));
  }
}

async function sendStep(job, from) {
  // Chiến dịch có tên người gửi riêng (vd "Dương Hoà - SEODO") thì dùng tên đó, địa chỉ hộp thư giữ nguyên
  if (job.from_name?.trim()) from = { ...from, name: job.from_name.trim() };
  const steps = JSON.parse(job.steps);
  const step = steps[job.next_step];
  const contact = q.get('SELECT * FROM contacts WHERE id=?', job.contact_id);
  if (!step) {
    q.run(`UPDATE enrollments SET status='finished' WHERE id=?`, job.id);
    return;
  }
  // Mẫu dùng phần AI viết mà người này chưa có: viết ngay; không viết được thì giữ lại, không gửi email cụt
  // Người chưa có phần AI viết: có khoá AI thì viết ngay; không có thì chỉ giữ lại khi mẫu không có câu dự phòng
  if (usesAi([step, steps[0]]) && !contact.opener?.trim()) {
    const required = needsAi([step, steps[0]]);
    if (aiEnabled()) {
      try {
        Object.assign(contact, await writeIntro(contact, job.ai_brief || ''));
      } catch (err) {
        if (required) throw Object.assign(new Error(`AI chưa viết được: ${err.message}`), { hold: true });
      }
    } else if (required) {
      throw Object.assign(new Error('Chưa có đoạn mở đầu AI và chưa khai báo ANTHROPIC_API_KEY'), { hold: true });
    }
  }
  const token = newToken();
  const followUp = job.next_step > 0 && job.thread_msgid;
  const subjectTpl = step.subject?.trim() ? step.subject : followUp ? `Re: ${steps[0].subject}` : steps[0].subject;
  const msg = buildMessage({
    subject: subjectTpl,
    preview: step.preview,
    body: step.body,
    contact,
    token,
    trackOpens: !!job.track_opens,
    trackClicks: !!job.track_clicks,
    // Giao diện thiết kế chỉ cho email đầu; email nhắc lại là thư tay trong cùng luồng
    design: job.next_step === 0 && job.design ? JSON.parse(job.design) : null,
    from,
    utm: { campaign: job.campaign_name, content: `email-${job.next_step + 1}` },
  });
  const base = [token, 'campaign', job.campaign_id, contact.id, job.next_step, contact.email, msg.subject, messageIdFor(token)];

  try {
    await sendRaw({
      to: contact.email,
      ...msg,
      token,
      inReplyTo: followUp ? job.thread_msgid : undefined,
      references: followUp ? job.thread_msgid : undefined,
      from,
    });
    q.run(
      `INSERT INTO messages(token,kind,campaign_id,contact_id,step,to_email,subject,message_id,status,sent_at,html,text,sender)
       VALUES(?,?,?,?,?,?,?,?,'sent',?,?,?,?)`,
      ...base, now(), msg.html || null, msg.text || null, from.email
    );
    const next = job.next_step + 1;
    const nextStep = steps[next];
    q.run(
      `UPDATE enrollments SET next_step=?, thread_msgid=COALESCE(thread_msgid,?), sender=COALESCE(sender,?), attempts=0, last_error=NULL,
         status=?, next_at=? WHERE id=?`,
      next,
      messageIdFor(token),
      from.email,
      nextStep ? 'active' : 'finished',
      nextStep ? new Date(Date.now() + Number(nextStep.delay_days || 3) * 86400e3).toISOString() : null,
      job.id
    );
    state.lastError = null;
  } catch (err) {
    const text = `${err.responseCode || ''} ${err.response || err.message}`;
    q.run(
      `INSERT INTO messages(token,kind,campaign_id,contact_id,step,to_email,subject,message_id,status,error,sent_at,html,text,sender)
       VALUES(?,?,?,?,?,?,?,?,'failed',?,?,?,?,?)`,
      ...base, text, now(), msg.html || null, msg.text || null, from.email
    );
    state.lastError = { at: now(), text: `${from.email}: ${text}` };

    // Gmail báo hết hạn mức / bị giới hạn: dừng cả hệ thống, không thử người kế tiếp
    if (/quota|limit exceeded|rate limit|too many|temporarily|try again later/i.test(text) || err.code === 'EAUTH') {
      const hours = err.code === 'EAUTH' ? 1 : 6;
      // Chỉ nghỉ hộp thư bị lỗi; các hộp khác vẫn gửi tiếp
      pauseSender(from.email, hours * 3600e3);
      await notify(`Tạm dừng hộp thư ${from.email}`, [
        ['Lý do', text.slice(0, 300)],
        ['Tự chạy lại sau', `${hours} giờ`],
      ]);
      return;
    }
    // Lỗi vĩnh viễn với người nhận (5.1.x hộp thư không tồn tại...) => coi là bounce
    if (err.responseCode >= 550 && err.responseCode < 560 && /user|recipient|mailbox|address|exist|5\.1\./i.test(text)) {
      q.run(`UPDATE messages SET status='bounced', bounced_at=? WHERE token=?`, now(), token);
      q.run(
        `INSERT INTO events(campaign_id,contact_id,type,detail,at) VALUES(?,?,'bounce',?,?)`,
        job.campaign_id, contact.id, text.slice(0, 500), now()
      );
      setContactStatus(contact.id, 'bounced');
      return;
    }
    const attempts = job.attempts + 1;
    q.run(
      `UPDATE enrollments SET attempts=?, last_error=?, status=?, next_at=? WHERE id=?`,
      attempts, text.slice(0, 500), attempts >= 3 ? 'failed' : 'active',
      new Date(Date.now() + 3600e3).toISOString(), job.id
    );
  }
}

function finishCampaigns() {
  q.run(
    `UPDATE campaigns SET status='done', finished_at=? WHERE status='running' AND started_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM enrollments e JOIN contacts ct ON ct.id=e.contact_id
                     WHERE e.campaign_id=campaigns.id AND e.status='active' AND ct.status='active')
     AND EXISTS (SELECT 1 FROM enrollments e WHERE e.campaign_id=campaigns.id)`,
    now()
  );
}

// Việc AI viết chạy trong bộ nhớ, máy chủ khởi động lại là mất: chiến dịch đang chạy còn người chưa có phần AI viết thì viết tiếp
function resumeAiWriting() {
  if (!aiEnabled()) return;
  for (const c of q.all(`SELECT id, steps FROM campaigns WHERE status='running'`)) {
    if (aiJobs.get(c.id)?.running) continue;
    let steps = [];
    try { steps = JSON.parse(c.steps || '[]'); } catch {}
    if (!usesAi(steps)) continue;
    const missing = q.get(`SELECT COUNT(*) n FROM enrollments e JOIN contacts ct ON ct.id=e.contact_id
      WHERE e.campaign_id=? AND e.status='active' AND ct.status='active' AND (ct.opener IS NULL OR ct.opener='')`, c.id).n;
    // Lần trước lỗi hết (vd hết hạn mức API) thì chờ 30 phút mới thử lại
    const last = aiJobs.get(c.id);
    if (!missing || (last?.done && last.errors.length === last.done && Date.now() - last.endedAt < 30 * 60e3)) continue;
    startCampaignWriting(c.id);
  }
}

export function startWorker() {
  setInterval(tick, 10_000);
  tick();
}
