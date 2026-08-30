// LINE 通知：派車單給司機、行程通知給旅客
//
// 未設定 LINE token 時走「模擬模式」—— 訊息照樣組出來、照樣寫進通知紀錄，
// 只是不真的送出。這樣示範與教育訓練不必先申請官方帳號，
// 之後在系統設定填上 token 就會真的發送，程式不用改。
const { db, getSetting, nowStamp, fmtDuration, minutesBetween } = require('./db');

function enabled() { return !!getSetting('line_token', '').trim(); }

async function push(uid, text) {
  const token = getSetting('line_token', '').trim();
  const res = await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to: uid, messages: [{ type: 'text', text: text.slice(0, 4900) }] })
  });
  if (!res.ok) throw new Error(`LINE API ${res.status}：${(await res.text()).slice(0, 200)}`);
}

// 送出並留紀錄。回傳 { status, error }；不會 throw ——
// 通知失敗不該讓「儲存派車單」整個失敗，但一定要留下痕跡。
async function send({ targetType, targetId, targetName, lineUid, title, body, orderId, dispatchId }) {
  let status = 'simulated', error = '';
  if (enabled() && lineUid) {
    try { await push(lineUid, `【${title}】\n${body}`); status = 'sent'; }
    catch (e) { status = 'failed'; error = e.message; }
  } else if (enabled() && !lineUid) {
    status = 'failed'; error = '對象沒有填 LINE UID';
  }
  db.prepare(`INSERT INTO notifications(target_type,target_id,target_name,title,body,status,error,order_id,dispatch_id)
              VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(targetType, targetId ?? null, targetName || '', title, body, status, error, orderId ?? null, dispatchId ?? null);
  return { status, error };
}

// 派車單的文字內容。司機在 LINE 上看到的就是這一段，
// 所以該有的都要有：時間、車、人數、接送點、聯絡人、注意事項。
function dispatchText(dispatchId) {
  const d = db.prepare(`
    SELECT d.*, v.plate, v.vtype, dr.name AS driver_name, g.name AS guide_name,
           o.order_no, o.customer_name, o.contact, t.tour_code
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN drivers g ON g.id = d.guide_id
    LEFT JOIN orders o ON o.id = d.order_id
    LEFT JOIN tours t ON t.id = d.tour_id
    WHERE d.id = ?`).get(dispatchId);
  if (!d) return null;
  const legs = db.prepare('SELECT * FROM dispatch_legs WHERE dispatch_id = ? ORDER BY seq, start_at').all(dispatchId);
  const L = [];
  L.push(`派車單號：${d.dispatch_no}`);
  if (d.order_no) L.push(`訂單：${d.order_no}${d.customer_name ? `（${d.customer_name}）` : ''}`);
  if (d.tour_code) L.push(`團號：${d.tour_code}`);
  L.push(`出車：${d.start_at}`);
  L.push(`收車：${d.end_at}（預估 ${fmtDuration(minutesBetween(d.start_at, d.end_at))}）`);
  L.push(`車輛：${d.plate || '未指派'}${d.vtype ? `（${d.vtype}）` : ''}`);
  L.push(`人數：${d.pax} 位`);
  if (d.place_from || d.place_to) L.push(`路線：${d.place_from || '—'} → ${d.place_to || '—'}`);
  // 接送機的司機最需要的三件事：哪一班、幾點落地、在哪裡舉牌
  if (d.flight_no) {
    L.push(`航班：${d.flight_no}${d.flight_dir === 'departure' ? '（送機）' : '（接機）'}${d.terminal ? ` ${d.terminal}` : ''}`);
    if (d.sched_time) L.push(`表定${d.flight_dir === 'departure' ? '起飛' : '抵達'}：${d.sched_time}`);
    if (d.actual_time) L.push(`實際${d.flight_dir === 'departure' ? '起飛' : '抵達'}：${d.actual_time}`);
    if (d.meet_sign) L.push(`舉牌名稱：${d.meet_sign}`);
  }
  if (d.pickup_point) L.push(`上車點：${d.pickup_point}`);
  if (d.dropoff_point) L.push(`下車點：${d.dropoff_point}`);
  if (d.guide_name) L.push(`隨團：${d.guide_name}`);
  if (d.contact) L.push(`旅客聯絡：${d.contact}`);
  if (legs.length) {
    L.push('—— 分段 ——');
    legs.forEach(l => L.push(`${l.is_driving ? '駕駛' : '休息'} ${l.start_at.slice(11)}~${l.end_at.slice(11)} ${[l.place_from, l.place_to].filter(Boolean).join('→')}`));
  }
  if (d.pickup_note) L.push(`注意事項：${d.pickup_note}`);
  if (d.note) L.push(`備註：${d.note}`);
  L.push('收到請回覆「已接」。');
  return { dispatch: d, text: L.join('\n') };
}

// 旅客的行前通知
function tripText(orderId) {
  const o = db.prepare(`SELECT o.*, p.name AS product_name FROM orders o
                        LEFT JOIN products p ON p.id = o.product_id WHERE o.id = ?`).get(orderId);
  if (!o) return null;
  const ds = db.prepare(`SELECT d.start_at, d.place_from, d.place_to, d.pickup_note, v.plate, v.vtype, dr.name AS driver_name, dr.phone AS driver_phone
                         FROM dispatches d
                         LEFT JOIN vehicles v ON v.id = d.vehicle_id
                         LEFT JOIN drivers dr ON dr.id = d.driver_id
                         WHERE d.order_id = ? AND d.status <> 'cancelled' ORDER BY d.start_at`).all(orderId);
  const L = [];
  L.push(`${o.customer_name} 您好，以下是您的行程資訊：`);
  L.push(`訂單編號：${o.order_no}`);
  if (o.product_name) L.push(`行程：${o.product_name}`);
  L.push(`日期：${o.start_date}${o.end_date && o.end_date !== o.start_date ? ` ~ ${o.end_date}` : ''}`);
  L.push(`人數：大人 ${o.pax_adult} 位${o.pax_child ? `、孩童 ${o.pax_child} 位` : ''}${o.pax_infant ? `、嬰兒 ${o.pax_infant} 位` : ''}`);
  for (const d of ds) {
    L.push('—');
    L.push(`${d.start_at} 於 ${d.place_from || '約定地點'} 上車`);
    if (d.plate) L.push(`車輛：${d.plate}${d.vtype ? `（${d.vtype}）` : ''}`);
    if (d.driver_name) L.push(`司機：${d.driver_name}${d.driver_phone ? ` ${d.driver_phone}` : ''}`);
    if (d.pickup_note) L.push(`提醒：${d.pickup_note}`);
  }
  const received = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE order_id = ?').get(orderId).s;
  const owe = o.amount - received;
  if (owe > 0) L.push(`—\n尚未收款：NT$ ${owe.toLocaleString('zh-TW')}${o.balance_due_date ? `（請於 ${o.balance_due_date} 前完成）` : ''}`);
  L.push(`\n（發送時間 ${nowStamp()}）`);
  return { order: o, text: L.join('\n') };
}

module.exports = { enabled, send, dispatchText, tripText };
