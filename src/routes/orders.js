// 訂單、旅客名冊、收款、取消結算
const express = require('express');
const { db, audit, nextSerial, today, shiftDate, getSetting } = require('../db');
const { requireStaff } = require('../auth');
const { orderPL } = require('../finance');
const { checkTourCapacity } = require('../capacity');
const { estimateOrder } = require('../refund');
const notify = require('../notify');
const infopack = require('../infopack');

const router = express.Router();

const FIELDS = ['order_date', 'otype', 'product_id', 'tour_id', 'customer_id', 'customer_name', 'contact', 'source',
  'pax_adult', 'pax_child', 'pax_infant', 'start_date', 'end_date', 'amount',
  'pass_through', 'deposit_due', 'deposit_due_date', 'balance_due_date',
  'status', 'contract_type', 'country', 'note'];
const NUMS = ['pax_adult', 'pax_child', 'pax_infant', 'amount', 'pass_through', 'deposit_due'];
const IDS = ['product_id', 'tour_id', 'customer_id'];

function pick(b) {
  const o = {};
  // 代收轉付金額有填（含填 0）就視為人工確認，之後不再被成本明細的推算值蓋掉
  if (b.pass_through !== undefined) o.pass_through_locked = b.pass_through === '' ? 0 : 1;
  for (const f of FIELDS) {
    if (b[f] === undefined) continue;
    if (IDS.includes(f)) o[f] = (b[f] === '' || b[f] === null) ? null : (Number(b[f]) || null);
    else if (NUMS.includes(f)) o[f] = Number(b[f]) || 0;
    else o[f] = String(b[f]).trim();
  }
  return o;
}

function validate(o) {
  if (!o.customer_name) return '客戶名稱必填';
  if (!o.start_date) return '出發日必填';
  if (o.end_date && o.end_date < o.start_date) return '結束日不可早於出發日';
  if ((o.pax_adult + o.pax_child + o.pax_infant) < 1) return '至少要有 1 位旅客';
  if (o.amount < 0) return '團費不可為負數';
  return null;
}

// ---- 清單 ----
router.get('/orders', requireStaff('orders'), (req, res) => {
  const where = [], args = [];
  const { status, otype, tour_id, customer_id, from, to, q, unpaid, undispatched, contract_type, country } = req.query;
  if (contract_type) { where.push('o.contract_type = ?'); args.push(contract_type); }
  if (country) { where.push('o.country = ?'); args.push(country); }
  if (status) { where.push('o.status = ?'); args.push(status); }
  if (otype) { where.push('o.otype = ?'); args.push(otype); }
  if (tour_id) { where.push('o.tour_id = ?'); args.push(tour_id); }
  if (customer_id) { where.push('o.customer_id = ?'); args.push(customer_id); }
  if (from) { where.push('o.start_date >= ?'); args.push(from); }
  if (to) { where.push('o.start_date <= ?'); args.push(to); }
  if (q) {
    where.push('(o.order_no LIKE ? OR o.customer_name LIKE ? OR o.contact LIKE ? OR o.note LIKE ? OR o.country LIKE ?)');
    for (let i = 0; i < 5; i++) args.push(`%${q}%`);
  }
  const rows = db.prepare(`
    SELECT o.*, p.name AS product_name, t.tour_code, c.ctype,
           COALESCE((SELECT SUM(amount) FROM payments pm WHERE pm.order_id = o.id),0) AS received,
           (SELECT COUNT(*) FROM dispatches d WHERE d.order_id = o.id AND d.status <> 'cancelled') AS dispatch_count,
           (SELECT COUNT(*) FROM order_pax x WHERE x.order_id = o.id) AS pax_listed
    FROM orders o
    LEFT JOIN products p ON p.id = o.product_id
    LEFT JOIN tours t ON t.id = o.tour_id
    LEFT JOIN customers c ON c.id = o.customer_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY o.start_date DESC, o.id DESC`).all(...args);
  let out = rows.map(r => ({ ...r, outstanding: r.amount - r.received }));
  if (unpaid === '1') out = out.filter(r => r.outstanding > 0);
  // 已成立卻還沒派車的單 —— 出發前最該被翻出來看的一群
  if (undispatched === '1') out = out.filter(r => r.dispatch_count === 0 && ['confirmed', 'ongoing'].includes(r.status));
  res.json(out);
});

// ---- 單筆（含名冊、收款、派車、成本、損益）----
router.get('/orders/:id', requireStaff('orders'), (req, res) => {
  const pl = orderPL(req.params.id);
  if (!pl) return res.status(404).json({ error: '找不到這張訂單' });
  const id = req.params.id;
  res.json({
    ...pl,
    product: pl.order.product_id ? db.prepare('SELECT * FROM products WHERE id = ?').get(pl.order.product_id) : null,
    tour: pl.order.tour_id ? db.prepare('SELECT * FROM tours WHERE id = ?').get(pl.order.tour_id) : null,
    pax_list: db.prepare('SELECT * FROM order_pax WHERE order_id = ? ORDER BY id').all(id),
    payments: db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY pay_date, id').all(id),
    dispatches: db.prepare(`SELECT d.*, v.plate, dr.name AS driver_name FROM dispatches d
                            LEFT JOIN vehicles v ON v.id = d.vehicle_id
                            LEFT JOIN drivers dr ON dr.id = d.driver_id
                            WHERE d.order_id = ? ORDER BY d.start_at`).all(id),
    policies: db.prepare('SELECT * FROM policies WHERE order_id = ? ORDER BY id').all(id)
  });
});

router.post('/orders', requireStaff('orders'), (req, res) => {
  const data = { ...pick(req.body || {}) };
  const merged = { pax_adult: 0, pax_child: 0, pax_infant: 0, amount: 0, ...data };
  const err = validate(merged);
  if (err) return res.status(400).json({ error: err });
  if (!merged.end_date) data.end_date = merged.start_date;
  const cap = checkTourCapacity(data.tour_id, merged.pax_adult + merged.pax_child, null);
  if (cap) return res.status(400).json({ error: cap });

  const prefix = { charter: 'CH', tour: 'TR', transfer: 'TF' }[merged.otype || 'charter'] || 'OD';
  data.order_no = nextSerial(prefix, merged.order_date || today());
  data.created_by = req.user.name;

  // 客戶名單自動維護：打過交道的人不用再建一次
  if (!data.customer_id && merged.customer_name) {
    const exist = db.prepare('SELECT id FROM customers WHERE name = ? AND phone = ?').get(merged.customer_name, merged.contact || '');
    if (exist) data.customer_id = exist.id;
    else {
      const info = db.prepare('INSERT INTO customers(name, phone, first_order_date) VALUES(?,?,?)')
        .run(merged.customer_name, merged.contact || '', merged.start_date);
      data.customer_id = info.lastInsertRowid;
    }
  }
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO orders(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  audit('staff', req.user.id, req.user.name, `建立訂單 ${data.order_no}（${merged.customer_name}）`);
  res.json(db.prepare('SELECT * FROM orders WHERE id = ?').get(info.lastInsertRowid));
});

router.put('/orders/:id', requireStaff('orders'), (req, res) => {
  const cur = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張訂單' });
  const data = pick(req.body || {});
  const merged = { ...cur, ...data };
  const err = validate(merged);
  if (err) return res.status(400).json({ error: err });
  if (merged.status !== 'cancelled') {
    const cap = checkTourCapacity(merged.tour_id, merged.pax_adult + merged.pax_child, cur.id);
    if (cap) return res.status(400).json({ error: cap });
  }
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE orders SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), req.params.id);
  }
  audit('staff', req.user.id, req.user.name, `修改訂單 ${cur.order_no}`);
  res.json(db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id));
});

router.delete('/orders/:id', requireStaff('orders'), (req, res) => {
  const cur = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張訂單' });
  const paid = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE order_id = ?').get(cur.id).s;
  // 收過錢的單不給刪：帳要留得住才查得到。走「取消」流程結算違約金與退款。
  if (paid) return res.status(400).json({ error: `此訂單已有 ${paid} 元收款紀錄，請改用「取消訂單」結算退費，不要直接刪除` });
  db.prepare('DELETE FROM orders WHERE id = ?').run(cur.id);
  audit('staff', req.user.id, req.user.name, `刪除訂單 ${cur.order_no}`);
  res.json({ ok: true });
});

// ---- 取消結算 ----
// 先用契約級距算出違約金與應退金額，人工確認後才寫回，並自動產生一筆退款紀錄。
router.get('/orders/:id/refund-preview', requireStaff('orders'), (req, res) => {
  const r = estimateOrder(req.params.id, {
    cancelDate: req.query.cancel_date || undefined,
    nonRefundable: req.query.non_refundable === undefined ? undefined : Number(req.query.non_refundable)
  });
  if (!r) return res.status(404).json({ error: '找不到這張訂單' });
  res.json(r);
});

router.post('/orders/:id/cancel', requireStaff('orders'), (req, res) => {
  const cur = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張訂單' });
  if (cur.status === 'cancelled') return res.status(400).json({ error: '這張訂單已經是取消狀態' });
  const { cancel_date, cancel_reason, penalty_amount, refund_amount, create_refund_payment } = req.body || {};
  const cd = (cancel_date || today()).slice(0, 10);
  const penalty = Number(penalty_amount) || 0;
  const refund = Number(refund_amount) || 0;
  const received = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE order_id = ?').get(cur.id).s;
  if (refund > received) return res.status(400).json({ error: `退款 ${refund} 元超過已收的 ${received} 元` });

  const tx = db.transaction(() => {
    db.prepare(`UPDATE orders SET status='cancelled', cancel_date=?, cancel_reason=?, penalty_amount=?, refund_amount=? WHERE id=?`)
      .run(cd, String(cancel_reason || '').trim(), penalty, refund, cur.id);
    if (create_refund_payment && refund > 0) {
      db.prepare(`INSERT INTO payments(order_id,pay_date,kind,method,amount,receipt_type,note,created_by)
                  VALUES(?,?,'refund','匯款',?, 'none', ?, ?)`)
        .run(cur.id, cd, -refund, `解約退費（違約金 ${penalty} 元）`, req.user.name);
    }
    // 這張單的派車一併取消，車與司機的檔期要放出來給別人用
    db.prepare(`UPDATE dispatches SET status='cancelled' WHERE order_id = ? AND status <> 'done'`).run(cur.id);
  });
  tx();
  audit('staff', req.user.id, req.user.name, `取消訂單 ${cur.order_no}：違約金 ${penalty}、退款 ${refund}`);
  res.json(db.prepare('SELECT * FROM orders WHERE id = ?').get(cur.id));
});

// ---- 旅客名冊 ----
const PAX_FIELDS = ['name', 'name_en', 'nationality', 'id_no', 'passport_no', 'passport_expiry', 'visa_status',
  'birthday', 'gender', 'phone', 'pax_type',
  'emergency_name', 'emergency_phone', 'diet', 'room_type', 'insured', 'note'];

router.post('/orders/:id/pax', requireStaff('orders'), (req, res) => {
  const o = db.prepare('SELECT id FROM orders WHERE id = ?').get(req.params.id);
  if (!o) return res.status(404).json({ error: '找不到這張訂單' });
  const b = req.body || {};
  if (!String(b.name || '').trim()) return res.status(400).json({ error: '旅客姓名必填' });
  const data = { order_id: o.id };
  for (const f of PAX_FIELDS) if (b[f] !== undefined) data[f] = f === 'insured' ? (Number(b[f]) ? 1 : 0) : String(b[f]).trim();
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO order_pax(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  res.json(db.prepare('SELECT * FROM order_pax WHERE id = ?').get(info.lastInsertRowid));
});

router.put('/pax/:id', requireStaff('orders'), (req, res) => {
  const cur = db.prepare('SELECT * FROM order_pax WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這位旅客' });
  const b = req.body || {};
  const data = {};
  for (const f of PAX_FIELDS) if (b[f] !== undefined) data[f] = f === 'insured' ? (Number(b[f]) ? 1 : 0) : String(b[f]).trim();
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE order_pax SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  res.json(db.prepare('SELECT * FROM order_pax WHERE id = ?').get(cur.id));
});

router.delete('/pax/:id', requireStaff('orders'), (req, res) => {
  db.prepare('DELETE FROM order_pax WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// 名冊完整度：投保與出團前的檢查清單。
//
// 國內團與出國團查的東西不一樣：
//   國內團 —— 身分證字號、生日、緊急聯絡電話（旅責險投保要用）
//   出國團 —— 再加上護照號碼、護照效期、英文姓名、簽證狀態
//
// 護照效期是這裡最重要的一項。多數國家要求入境時護照效期還有六個月以上，
// 不足的話航空公司在櫃檯就會拒絕辦理登機 —— 那時候整團都走不了，
// 而這件事通常是出發當天早上六點在機場才發現的。
router.get('/orders/:id/pax-check', requireStaff('orders'), (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!o) return res.status(404).json({ error: '找不到這張訂單' });
  const list = db.prepare('SELECT * FROM order_pax WHERE order_id = ? ORDER BY id').all(o.id);
  const declared = o.pax_adult + o.pax_child + o.pax_infant;
  const abroad = o.contract_type === 'abroad';
  const months = Number(getSetting('passport_min_months', '6'));
  const backDate = o.end_date || o.start_date;
  // 護照至少要有效到「回國日 + N 個月」
  const needUntil = backDate ? shiftDate(backDate, Math.round(months * 30.44)) : '';

  const problems = [];
  if (list.length !== declared) {
    problems.push({ level: list.length < declared ? 'high' : 'normal',
      message: `訂單人數 ${declared} 位，名冊只建了 ${list.length} 位` });
  }
  for (const p of list) {
    const miss = [];
    if (!p.id_no && !p.passport_no) miss.push(abroad ? '護照號碼' : '身分證字號');
    if (!p.birthday) miss.push('出生日期');
    if (!p.emergency_phone) miss.push('緊急聯絡電話');
    if (abroad) {
      if (!p.passport_no) { if (!miss.includes('護照號碼')) miss.push('護照號碼'); }
      if (!p.name_en) miss.push('英文姓名（機票開票用）');
      if (!p.passport_expiry) miss.push('護照效期');
    }
    if (miss.length) {
      const critical = miss.some(m => /護照號碼|身分證|英文姓名|護照效期/.test(m));
      problems.push({ level: critical ? 'high' : 'normal', pax_id: p.id,
        message: `${p.name} 尚缺：${miss.join('、')}` });
    }
    // 護照效期單獨判：有填但不夠久，比沒填還危險（看起來是齊的）
    if (abroad && p.passport_expiry && needUntil && p.passport_expiry < needUntil) {
      problems.push({ level: 'high', pax_id: p.id,
        message: `${p.name} 的護照 ${p.passport_expiry} 到期，未達回國日 ${backDate} 後 ${months} 個月`
          + `（須有效至 ${needUntil} 之後），航空公司可能拒絕登機` });
    }
    if (abroad && !p.visa_status) {
      problems.push({ level: 'normal', pax_id: p.id, message: `${p.name} 的簽證狀態未確認` });
    }
  }
  res.json({ declared, listed: list.length, abroad, passport_valid_until: needUntil,
    problems, ok: problems.length === 0 });
});

// ---- 收款 ----
router.post('/orders/:id/payments', requireStaff('orders'), (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!o) return res.status(404).json({ error: '找不到這張訂單' });
  const b = req.body || {};
  let amount = Number(b.amount) || 0;
  if (!amount) return res.status(400).json({ error: '金額不可為 0' });
  // 退款一律存負數，不管使用者填的是正是負 —— 帳上加總才會對
  if (b.kind === 'refund') amount = -Math.abs(amount);
  else amount = Math.abs(amount);
  const info = db.prepare(`INSERT INTO payments(order_id,pay_date,kind,method,amount,receipt_type,receipt_no,note,created_by)
                           VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(o.id, (b.pay_date || today()).slice(0, 10), b.kind || 'deposit', b.method || '匯款', amount,
      b.receipt_type || 'invoice', String(b.receipt_no || '').trim(), String(b.note || '').trim(), req.user.name);
  audit('staff', req.user.id, req.user.name, `訂單 ${o.order_no} 收款 ${amount}`);
  res.json(db.prepare('SELECT * FROM payments WHERE id = ?').get(info.lastInsertRowid));
});

// 修改收款。
//
// 有這支端點，前端才不必用「先刪掉再新增一筆」來達成編輯 ——
// 那種做法只要第二步失敗（金額填 0、網路斷掉、瀏覽器關掉），
// 客人已經付的錢就從帳上消失了，而且沒有人會發現。
router.put('/payments/:id', requireStaff('orders'), (req, res) => {
  const cur = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆收款' });
  const b = req.body || {};
  const data = {};
  if (b.pay_date !== undefined) data.pay_date = String(b.pay_date).slice(0, 10) || cur.pay_date;
  if (b.kind !== undefined) data.kind = String(b.kind).trim() || cur.kind;
  if (b.method !== undefined) data.method = String(b.method).trim();
  if (b.receipt_type !== undefined) data.receipt_type = String(b.receipt_type).trim();
  if (b.receipt_no !== undefined) data.receipt_no = String(b.receipt_no).trim();
  if (b.note !== undefined) data.note = String(b.note).trim();
  if (b.amount !== undefined) {
    const raw = Number(b.amount);
    if (!raw) return res.status(400).json({ error: '金額不可為 0' });
    // 退款一律存負數，不管使用者填的是正是負
    const kind = data.kind || cur.kind;
    data.amount = kind === 'refund' ? -Math.abs(raw) : Math.abs(raw);
  } else if (data.kind && data.kind !== cur.kind) {
    // 只改款別沒改金額時，正負號也要跟著款別走
    data.amount = data.kind === 'refund' ? -Math.abs(cur.amount) : Math.abs(cur.amount);
  }
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE payments SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  const after = db.prepare('SELECT * FROM payments WHERE id = ?').get(cur.id);
  audit('staff', req.user.id, req.user.name,
    `修改收款 #${cur.id}：${cur.amount} → ${after.amount}`);
  res.json(after);
});

router.delete('/payments/:id', requireStaff('orders'), (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: '找不到這筆收款' });
  db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
  audit('staff', req.user.id, req.user.name, `刪除收款紀錄 #${p.id}（${p.amount}）`);
  res.json({ ok: true });
});

// ---- 行程通知 ----
router.get('/orders/:id/trip-text', requireStaff('orders'), (req, res) => {
  const r = notify.tripText(req.params.id);
  if (!r) return res.status(404).json({ error: '找不到這張訂單' });
  res.json({ text: r.text, line_enabled: notify.enabled() });
});

router.post('/orders/:id/notify', requireStaff('orders'), async (req, res) => {
  const r = notify.tripText(req.params.id);
  if (!r) return res.status(404).json({ error: '找不到這張訂單' });
  const cust = r.order.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(r.order.customer_id) : null;
  const out = await notify.send({
    targetType: 'customer', targetId: cust ? cust.id : null,
    targetName: r.order.customer_name, lineUid: cust ? cust.line_uid : '',
    title: '行程通知', body: req.body && req.body.text ? String(req.body.text) : r.text,
    orderId: r.order.id
  });
  audit('staff', req.user.id, req.user.name, `發送行程通知：${r.order.order_no}（${out.status}）`);
  res.json(out);
});

// ---- 出團資訊包與緊急聯絡卡 ----
//
// 出發前要給旅客的那一頁：什麼時間在哪裡上車、車牌與司機是誰、出事打給誰。
// 資料本來就都在系統裡，只是散在四個地方；讓內勤每次自己抄一份到 LINE，
// 遲早會抄錯一個車牌，或漏掉那支唯一打得通的電話。
router.get('/orders/:id/infopack', requireStaff('orders'), (req, res) => {
  const p = infopack.build(req.params.id);
  if (!p) return res.status(404).json({ error: '找不到這張訂單' });
  res.json(p);
});

router.get('/orders/:id/infopack-text', requireStaff('orders'), (req, res) => {
  const r = infopack.text(req.params.id);
  if (!r) return res.status(404).json({ error: '找不到這張訂單' });
  res.json({ text: r.text, line_enabled: notify.enabled() });
});

router.post('/orders/:id/send-infopack', requireStaff('orders'), async (req, res) => {
  const r = infopack.text(req.params.id);
  if (!r) return res.status(404).json({ error: '找不到這張訂單' });
  const o = r.pack.order;
  const cust = db.prepare('SELECT * FROM customers WHERE id = (SELECT customer_id FROM orders WHERE id = ?)').get(o.id);
  const out = await notify.send({
    targetType: 'customer', targetId: cust ? cust.id : null,
    targetName: o.customer_name, lineUid: cust ? cust.line_uid : '',
    title: '出團資訊', body: req.body && req.body.text ? String(req.body.text) : r.text,
    orderId: o.id
  });
  audit('staff', req.user.id, req.user.name, `發送出團資訊包：${o.order_no}（${out.status}）`);
  res.json(out);
});

module.exports = router;
