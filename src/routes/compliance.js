// 法遵：司機工時、證照到期、保險與投保名冊、解約退費
const express = require('express');
const { db, audit, today, shiftDate, getSetting } = require('../db');
const { requireStaff } = require('../auth');
const hos = require('../hos');
const expiry = require('../expiry');
const refund = require('../refund');

const router = express.Router();

// ---- 司機工時 ----
router.get('/hos', requireStaff('hos'), (req, res) => {
  const start = req.query.start || shiftDate(today(), -13);
  const end = req.query.end || today();
  let drivers = hos.overview(start, end);
  const q = (req.query.q || '').trim().toLowerCase();
  if (q) drivers = drivers.filter(d => d.name.toLowerCase().includes(q));
  if (req.query.employ_type) drivers = drivers.filter(d => d.employ_type === req.query.employ_type);
  if (req.query.only === 'violation') drivers = drivers.filter(d => d.high || d.normal);
  res.json({ start, end, limits: hos.limits(), drivers });
});

router.get('/hos/:driverId', requireStaff('hos'), (req, res) => {
  const start = req.query.start || shiftDate(today(), -13);
  const end = req.query.end || today();
  const r = hos.checkDriver(Number(req.params.driverId), start, end);
  if (!r) return res.status(404).json({ error: '找不到這位人員' });
  res.json(r);
});

// ---- 證照到期 ----
router.get('/expiry', requireStaff('expiry'), (req, res) => {
  const all = expiry.scan(req.query.days);
  let rows = all;
  const q = (req.query.q || '').trim().toLowerCase();
  if (q) rows = rows.filter(r => `${r.name} ${r.item} ${r.sub || ''}`.toLowerCase().includes(q));
  if (req.query.kind) rows = rows.filter(r => r.kind === req.query.kind);
  if (req.query.level) rows = rows.filter(r => r.level === req.query.level);
  res.json({
    warn_days: Number(req.query.days || getSetting('expiry_warn_days', '45')),
    rows,
    items: [...new Set(all.map(r => r.item))],
    // 統計看全部，不受畫面篩選影響 —— 「還有幾張過期」這個數字不該因為在搜尋而變小
    expired: all.filter(r => r.level === 'expired').length,
    urgent: all.filter(r => r.level === 'urgent').length
  });
});

// 證照到期的就地編輯。
//
// 這一頁的使用者不見得有「車輛管理」或「司機與導遊」的權限 ——
// 行政人員可能只被授權盯證照。所以這裡給一組只能改「到期日」的端點，
// 而不是叫前端去打車輛／司機的一般編輯 API（那會被權限擋下來）。
// 能改的欄位寫死成白名單，不可能從這裡動到座位數、薪資或任何其他資料。
const EXPIRY_COLUMNS = {
  vehicle: { table: 'vehicles', cols: expiry.VEHICLE_ITEMS.map(([c]) => c), label: 'plate' },
  driver: { table: 'drivers', cols: expiry.DRIVER_ITEMS.map(([c]) => c), label: 'name' }
};

router.get('/expiry/:kind/:id', requireStaff('expiry'), (req, res) => {
  const spec = EXPIRY_COLUMNS[req.params.kind];
  if (!spec) return res.status(400).json({ error: '對象類別不正確' });
  const row = db.prepare(`SELECT id, ${spec.label} AS label, ${spec.cols.join(', ')}
                          FROM ${spec.table} WHERE id = ?`).get(req.params.id);
  if (!row) return res.status(404).json({ error: '找不到這筆資料' });
  const items = (req.params.kind === 'vehicle' ? expiry.VEHICLE_ITEMS : expiry.DRIVER_ITEMS)
    .map(([col, label]) => ({ col, label, value: row[col] }));
  res.json({ id: row.id, label: row.label, kind: req.params.kind, items });
});

router.put('/expiry/:kind/:id', requireStaff('expiry'), (req, res) => {
  const spec = EXPIRY_COLUMNS[req.params.kind];
  if (!spec) return res.status(400).json({ error: '對象類別不正確' });
  const cur = db.prepare(`SELECT id, ${spec.label} AS label FROM ${spec.table} WHERE id = ?`).get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆資料' });
  const sets = [], args = [];
  for (const col of spec.cols) {
    if (req.body[col] === undefined) continue;
    const v = String(req.body[col] || '').trim();
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return res.status(400).json({ error: `${col} 不是有效的日期` });
    sets.push(`${col} = ?`); args.push(v);
  }
  if (sets.length) db.prepare(`UPDATE ${spec.table} SET ${sets.join(', ')} WHERE id = ?`).run(...args, cur.id);
  audit('staff', req.user.id, req.user.name, `更新${req.params.kind === 'vehicle' ? '車輛' : '人員'}證照到期日：${cur.label}`);
  res.json({ ok: true });
});

// ---- 保單 ----
const POLICY_FIELDS = ['order_id', 'tour_id', 'kind', 'insurer', 'policy_no', 'pax_count',
  'start_date', 'end_date', 'premium', 'coverage_death', 'coverage_medical', 'status', 'note'];

function pickPolicy(b) {
  const o = {};
  for (const f of POLICY_FIELDS) {
    if (b[f] === undefined) continue;
    if (['order_id', 'tour_id'].includes(f)) o[f] = (b[f] === '' || b[f] === null) ? null : (Number(b[f]) || null);
    else if (['pax_count', 'premium', 'coverage_death', 'coverage_medical'].includes(f)) o[f] = Math.round(Number(b[f]) || 0);
    else o[f] = String(b[f]).trim();
  }
  return o;
}

// 保額是否達到旅行業管理規則的法定最低（意外死殘 200 萬、意外醫療 3 萬）
function coverageCheck(p) {
  const minD = Number(getSetting('policy_min_death', '2000000'));
  const minM = Number(getSetting('policy_min_medical', '30000'));
  const out = [];
  if (p.kind === '旅責險') {
    if (p.coverage_death && p.coverage_death < minD) out.push(`意外死殘保額 ${p.coverage_death.toLocaleString()} 元低於法定最低 ${minD.toLocaleString()} 元`);
    if (p.coverage_medical && p.coverage_medical < minM) out.push(`意外醫療保額 ${p.coverage_medical.toLocaleString()} 元低於法定最低 ${minM.toLocaleString()} 元`);
  }
  return out;
}

router.get('/policies', requireStaff('policies'), (req, res) => {
  const where = [], args = [];
  if (req.query.status) { where.push('p.status = ?'); args.push(req.query.status); }
  if (req.query.kind) { where.push('p.kind = ?'); args.push(req.query.kind); }
  if (req.query.insurer) { where.push('p.insurer = ?'); args.push(req.query.insurer); }
  if (req.query.from) { where.push('p.start_date >= ?'); args.push(req.query.from); }
  if (req.query.to) { where.push('p.start_date <= ?'); args.push(req.query.to); }
  if (req.query.q) {
    where.push(`(p.policy_no LIKE ? OR p.insurer LIKE ? OR o.order_no LIKE ? OR o.customer_name LIKE ?
                 OR t.tour_code LIKE ? OR t.name LIKE ?)`);
    for (let i = 0; i < 6; i++) args.push(`%${req.query.q}%`);
  }
  const rows = db.prepare(`
    SELECT p.*, o.order_no, o.customer_name, o.start_date AS order_start,
           o.pax_adult + o.pax_child + o.pax_infant AS order_pax,
           t.tour_code, t.name AS tour_name
    FROM policies p
    LEFT JOIN orders o ON o.id = p.order_id
    LEFT JOIN tours t ON t.id = p.tour_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY p.start_date DESC, p.id DESC`).all(...args);
  res.json({
    rows: rows.map(p => ({ ...p, coverage_problems: coverageCheck(p) })),
    insurers: db.prepare("SELECT DISTINCT insurer FROM policies WHERE insurer <> '' ORDER BY insurer").all().map(r => r.insurer)
  });
});

// 出團前還沒投保的：這張清單為空，才可以安心睡覺
router.get('/policies/pending', requireStaff('policies'), (req, res) => {
  const days = Number(req.query.days) || 30;
  const until = shiftDate(today(), days);
  const rows = db.prepare(`
    SELECT o.id AS order_id, o.order_no, o.customer_name, o.start_date, o.end_date, o.otype,
           o.pax_adult + o.pax_child + o.pax_infant AS pax, t.tour_code,
           (SELECT COUNT(*) FROM order_pax x WHERE x.order_id = o.id) AS pax_listed,
           (SELECT COUNT(*) FROM order_pax x WHERE x.order_id = o.id AND x.id_no = '') AS pax_no_id
    FROM orders o LEFT JOIN tours t ON t.id = o.tour_id
    WHERE o.status IN ('confirmed','ongoing')
      AND o.start_date BETWEEN ? AND ?
      AND NOT EXISTS (
        SELECT 1 FROM policies p WHERE p.status = 'insured'
          AND (p.order_id = o.id OR (o.tour_id IS NOT NULL AND p.tour_id = o.tour_id)))
    ORDER BY o.start_date`).all(today(), until);
  res.json({ until, rows });
});

// 投保名冊：直接可以貼給保險公司的欄位順序
router.get('/policies/roster', requireStaff('policies'), (req, res) => {
  const { order_id, tour_id } = req.query;
  if (!order_id && !tour_id) return res.status(400).json({ error: '請指定訂單或梯次' });
  const rows = order_id
    ? db.prepare(`SELECT x.*, o.order_no, o.start_date, o.end_date FROM order_pax x
                  JOIN orders o ON o.id = x.order_id WHERE x.order_id = ? ORDER BY x.id`).all(order_id)
    : db.prepare(`SELECT x.*, o.order_no, o.start_date, o.end_date FROM order_pax x
                  JOIN orders o ON o.id = x.order_id
                  WHERE o.tour_id = ? AND o.status <> 'cancelled' ORDER BY o.id, x.id`).all(tour_id);
  const incomplete = rows.filter(r => !r.id_no || !r.birthday);
  res.json({
    rows: rows.map((r, i) => ({
      seq: i + 1, name: r.name, id_no: r.id_no, birthday: r.birthday, gender: r.gender,
      phone: r.phone, emergency_name: r.emergency_name, emergency_phone: r.emergency_phone,
      order_no: r.order_no, start_date: r.start_date, end_date: r.end_date
    })),
    count: rows.length,
    incomplete: incomplete.map(r => r.name),
    ready: incomplete.length === 0 && rows.length > 0
  });
});

router.post('/policies', requireStaff('policies'), (req, res) => {
  const data = pickPolicy(req.body || {});
  if (!data.order_id && !data.tour_id) return res.status(400).json({ error: '保單必須掛在一張訂單或一個梯次上' });
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO policies(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  audit('staff', req.user.id, req.user.name, `新增保單：${data.kind || '旅責險'} ${data.policy_no || ''}`);
  const row = db.prepare('SELECT * FROM policies WHERE id = ?').get(info.lastInsertRowid);
  res.json({ ...row, coverage_problems: coverageCheck(row) });
});

router.put('/policies/:id', requireStaff('policies'), (req, res) => {
  const cur = db.prepare('SELECT * FROM policies WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張保單' });
  const data = pickPolicy(req.body || {});
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE policies SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  // 投保完成時，把名冊上的旅客一併標記為已投保
  const row = db.prepare('SELECT * FROM policies WHERE id = ?').get(cur.id);
  if (row.status === 'insured') {
    if (row.order_id) db.prepare('UPDATE order_pax SET insured = 1 WHERE order_id = ?').run(row.order_id);
    else if (row.tour_id) db.prepare(`UPDATE order_pax SET insured = 1 WHERE order_id IN
      (SELECT id FROM orders WHERE tour_id = ? AND status <> 'cancelled')`).run(row.tour_id);
  }
  audit('staff', req.user.id, req.user.name, `修改保單 #${cur.id}`);
  res.json({ ...row, coverage_problems: coverageCheck(row) });
});

router.delete('/policies/:id', requireStaff('policies'), (req, res) => {
  db.prepare('DELETE FROM policies WHERE id = ?').run(req.params.id);
  audit('staff', req.user.id, req.user.name, `刪除保單 #${req.params.id}`);
  res.json({ ok: true });
});

// ---- 解約退費 ----
router.get('/refund/rules', requireStaff('refunds'), (req, res) => {
  res.json({ domestic: refund.rules('domestic'), abroad: refund.rules('abroad') });
});

router.post('/refund/estimate', requireStaff('refunds'), (req, res) => {
  const b = req.body || {};
  res.json(refund.estimate({
    contractType: b.contract_type === 'abroad' ? 'abroad' : 'domestic',
    startDate: b.start_date, cancelDate: b.cancel_date,
    amount: b.amount, received: b.received, nonRefundable: b.non_refundable
  }));
});

router.put('/refund/rules', requireStaff('settings'), (req, res) => {
  const list = Array.isArray((req.body || {}).rules) ? req.body.rules : [];
  if (!list.length) return res.status(400).json({ error: '級距不可為空' });
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM refund_rules').run();
    const ins = db.prepare('INSERT INTO refund_rules(contract_type,min_days,max_days,percent,label) VALUES(?,?,?,?,?)');
    for (const r of list) {
      ins.run(r.contract_type === 'abroad' ? 'abroad' : 'domestic',
        Math.round(Number(r.min_days) || 0), Math.round(Number(r.max_days) || 0),
        Number(r.percent) || 0, String(r.label || '').trim());
    }
  });
  tx();
  audit('staff', req.user.id, req.user.name, `調整解約違約金級距（${list.length} 筆）`);
  res.json({ ok: true });
});

module.exports = router;
