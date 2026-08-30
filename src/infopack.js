// 出團資訊包與緊急聯絡卡
//
// 出發前要給旅客的那一頁：什麼時間在哪裡上車、車牌與司機是誰、出事打給誰。
// 這些資料系統裡本來就都有，散在訂單、派車單、梯次、系統設定四個地方；
// 靠內勤每次自己抄一份到 LINE 訊息裡，遲早會抄錯一個車牌或漏掉一支電話。
const { db, getSetting, shiftDate, today } = require('./db');

const lines = key => getSetting(key, '').split('\n').map(s => s.trim()).filter(Boolean);

function build(orderId) {
  const o = db.prepare(`
    SELECT o.*, p.name AS product_name, p.itinerary, p.includes, p.excludes, p.visa_note, p.city,
           t.tour_code, t.name AS tour_name, t.is_abroad, t.local_contact, t.local_phone,
           l.name AS leader_name, l.phone AS leader_phone,
           g.name AS tour_guide_name, g.phone AS tour_guide_phone
    FROM orders o
    LEFT JOIN products p ON p.id = o.product_id
    LEFT JOIN tours t ON t.id = o.tour_id
    LEFT JOIN drivers l ON l.id = t.leader_id
    LEFT JOIN drivers g ON g.id = t.guide_id
    WHERE o.id = ?`).get(orderId);
  if (!o) return null;

  const abroad = o.contract_type === 'abroad' || !!o.is_abroad;
  const dispatches = db.prepare(`
    SELECT d.id, d.dispatch_no, d.start_at, d.end_at, d.place_from, d.place_to, d.pickup_note,
           d.flight_no, d.flight_dir, d.terminal, d.sched_time, d.pickup_point, d.dropoff_point, d.meet_sign,
           v.plate, v.vtype, dr.name AS driver_name, dr.phone AS driver_phone,
           g.name AS guide_name, g.phone AS guide_phone
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN drivers g ON g.id = d.guide_id
    WHERE d.order_id = ? AND d.status <> 'cancelled' ORDER BY d.start_at`).all(o.id);

  const pax = db.prepare('SELECT * FROM order_pax WHERE order_id = ? ORDER BY id').all(o.id);
  const received = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE order_id = ?').get(o.id).s;

  // 出國團的護照提醒直接放進資訊包：旅客自己核對一次，比我們在後台看名單有效
  const months = Number(getSetting('passport_min_months', '6'));
  const backDate = o.end_date || o.start_date;
  const needUntil = backDate ? shiftDate(backDate, Math.round(months * 30.44)) : '';
  const reminders = [];
  if (abroad) {
    reminders.push(`護照效期須至 ${needUntil} 之後（回國日 ${backDate} 起算 ${months} 個月），效期不足航空公司會在櫃檯拒絕登機。`);
    const bad = pax.filter(p => p.passport_expiry && needUntil && p.passport_expiry < needUntil);
    bad.forEach(p => reminders.push(`⚠ ${p.name} 的護照 ${p.passport_expiry} 到期，請務必於出發前換發。`));
    const noVisa = pax.filter(p => !p.visa_status);
    if (noVisa.length) reminders.push(`尚有 ${noVisa.length} 位旅客的簽證狀態未確認，請與我們聯繫。`);
    if (o.visa_note) reminders.push(`簽證說明：${o.visa_note}`);
  }
  const owe = o.amount - received;
  if (owe > 0) {
    reminders.push(`尚有團費 NT$ ${owe.toLocaleString('zh-TW')} 未收${o.balance_due_date ? `，請於 ${o.balance_due_date} 前完成` : ''}。`);
  }

  return {
    generated_at: today(),
    order: {
      id: o.id, order_no: o.order_no, customer_name: o.customer_name, contact: o.contact,
      start_date: o.start_date, end_date: o.end_date, country: o.country,
      pax_adult: o.pax_adult, pax_child: o.pax_child, pax_infant: o.pax_infant,
      amount: o.amount, received, outstanding: owe, contract_type: o.contract_type
    },
    company: {
      name: getSetting('company_name', 'TourCare'),
      phone: getSetting('company_phone', ''),
      line: getSetting('company_line', ''),
      hotline: getSetting('emergency_hotline', '')
    },
    trip: {
      product_name: o.product_name || '', tour_code: o.tour_code || '', tour_name: o.tour_name || '',
      city: o.city || '', abroad,
      itinerary: (o.itinerary || '').split('\n').map(s => s.trim()).filter(Boolean),
      includes: o.includes || '', excludes: o.excludes || ''
    },
    // 緊急聯絡卡：從最近的一層往外排 —— 先找隨團的人，再找當地，最後才是台灣總部
    contacts: [
      o.leader_name ? { role: '領隊', name: o.leader_name, phone: o.leader_phone } : null,
      o.tour_guide_name ? { role: '導遊', name: o.tour_guide_name, phone: o.tour_guide_phone } : null,
      ...dispatches.filter(d => d.driver_name)
        .map(d => ({ role: '司機', name: d.driver_name, phone: d.driver_phone, note: d.plate || '' })),
      o.local_contact ? { role: '當地聯絡', name: o.local_contact, phone: o.local_phone } : null,
      { role: '24 小時緊急專線', name: getSetting('company_name', 'TourCare'), phone: getSetting('emergency_hotline', '') || getSetting('company_phone', '') }
    ].filter(c => c && (c.phone || c.name)),
    pickups: dispatches.map(d => ({
      dispatch_no: d.dispatch_no,
      time: d.start_at,
      place: d.pickup_point || d.place_from || '約定地點',
      to: d.dropoff_point || d.place_to || '',
      vehicle: [d.plate, d.vtype].filter(Boolean).join(' '),
      driver: d.driver_name || '', driver_phone: d.driver_phone || '',
      flight_no: d.flight_no || '', flight_dir: d.flight_dir || '', terminal: d.terminal || '',
      sched_time: d.sched_time || '', meet_sign: d.meet_sign || '',
      note: d.pickup_note || ''
    })),
    notes: lines(abroad ? 'local_notes_abroad' : 'local_notes_domestic'),
    reminders,
    pax_count: pax.length
  };
}

// 同一份資訊包的純文字版（LINE 發給旅客用）
function text(orderId) {
  const p = build(orderId);
  if (!p) return null;
  const L = [];
  L.push(`【${p.company.name}　出團資訊】`);
  L.push(`${p.order.customer_name} 您好，以下是您的行前資訊，請於出發前確認。`);
  L.push(`訂單：${p.order.order_no}`);
  if (p.trip.tour_code) L.push(`團號：${p.trip.tour_code} ${p.trip.tour_name}`);
  if (p.trip.product_name) L.push(`行程：${p.trip.product_name}`);
  L.push(`日期：${p.order.start_date}${p.order.end_date && p.order.end_date !== p.order.start_date ? ` ~ ${p.order.end_date}` : ''}`);
  L.push(`人數：大人 ${p.order.pax_adult} 位${p.order.pax_child ? `、孩童 ${p.order.pax_child} 位` : ''}${p.order.pax_infant ? `、嬰兒 ${p.order.pax_infant} 位` : ''}`);
  if (p.pickups.length) {
    L.push('—— 上車資訊 ——');
    p.pickups.forEach(d => {
      L.push(`${d.time}　${d.place}${d.to ? ` → ${d.to}` : ''}`);
      if (d.flight_no) L.push(`　航班：${d.flight_no}${d.terminal ? `（${d.terminal}）` : ''}${d.sched_time ? ` 表定 ${d.sched_time.slice(11)}` : ''}`);
      if (d.meet_sign) L.push(`　接機舉牌：${d.meet_sign}`);
      if (d.vehicle) L.push(`　車輛：${d.vehicle}`);
      if (d.driver) L.push(`　司機：${d.driver}${d.driver_phone ? ` ${d.driver_phone}` : ''}`);
      if (d.note) L.push(`　提醒：${d.note}`);
    });
  }
  L.push('—— 緊急聯絡 ——');
  p.contacts.forEach(c => L.push(`${c.role}：${c.name || ''}${c.phone ? ` ${c.phone}` : '（未設定）'}`));
  if (p.notes.length) { L.push('—— 注意事項 ——'); p.notes.forEach(n => L.push(`・${n}`)); }
  if (p.reminders.length) { L.push('—— 提醒 ——'); p.reminders.forEach(n => L.push(`・${n}`)); }
  return { pack: p, text: L.join('\n') };
}

module.exports = { build, text };
