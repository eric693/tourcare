// 系統：帳號權限、系統設定、稽核軌跡、通知紀錄、資料匯出
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, audit, getSetting, setSetting, getList, LIST_KEYS, UI_TEXT_KEYS, today } = require('../db');
const { requireStaff, requireAny, requireAdmin, MODULES, MODULE_GROUPS, MODULE_KEYS, parsePermissions, parseReadonly } = require('../auth');

const router = express.Router();

// ---- 帳號 ----
router.get('/users', requireStaff('users'), (req, res) => {
  const where = [], args = [];
  if (req.query.active === '0' || req.query.active === '1') { where.push('active = ?'); args.push(req.query.active); }
  if (req.query.role) { where.push('role = ?'); args.push(req.query.role); }
  if (req.query.q) {
    where.push('(username LIKE ? OR name LIKE ? OR title LIKE ?)');
    for (let i = 0; i < 3; i++) args.push(`%${req.query.q}%`);
  }
  const sql = `SELECT id, username, name, role, title, permissions, readonly_modules, active, created_at
               FROM users ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY active DESC, id`;
  res.json(db.prepare(sql).all(...args)
    .map(u => ({ ...u, modules: parsePermissions(u.permissions), readonly: parseReadonly(u.readonly_modules) })));
});

router.get('/modules', requireStaff(), (req, res) => res.json({ modules: MODULES, groups: MODULE_GROUPS }));

function pickModules(list) {
  return JSON.stringify((Array.isArray(list) ? list : []).filter(k => MODULE_KEYS.includes(k)));
}

router.post('/users', requireStaff('users'), (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  const name = String(b.name || '').trim();
  if (!username || !name) return res.status(400).json({ error: '帳號與姓名必填' });
  if (String(b.password || '').length < 6) return res.status(400).json({ error: '密碼至少 6 碼' });
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) return res.status(400).json({ error: '這個帳號已存在' });
  // 只有管理員能造出管理員，否則權限管理形同虛設
  const role = (b.role === 'admin' && req.user.role === 'admin') ? 'admin' : 'staff';
  const info = db.prepare(`INSERT INTO users(username,password_hash,name,role,title,permissions,readonly_modules)
                           VALUES(?,?,?,?,?,?,?)`)
    .run(username, bcrypt.hashSync(String(b.password), 10), name, role, String(b.title || '').trim(),
      pickModules(b.modules), pickModules(b.readonly));
  audit('staff', req.user.id, req.user.name, `新增帳號 ${username}（${name}）`);
  res.json({ id: info.lastInsertRowid });
});

router.put('/users/:id', requireStaff('users'), (req, res) => {
  const cur = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這個帳號' });
  const b = req.body || {};
  const sets = [], args = [];
  const put = (col, val) => { sets.push(`${col} = ?`); args.push(val); };
  if (b.name !== undefined) put('name', String(b.name).trim());
  if (b.title !== undefined) put('title', String(b.title).trim());
  if (b.modules !== undefined) put('permissions', pickModules(b.modules));
  if (b.readonly !== undefined) put('readonly_modules', pickModules(b.readonly));
  if (b.password) {
    if (String(b.password).length < 6) return res.status(400).json({ error: '密碼至少 6 碼' });
    put('password_hash', bcrypt.hashSync(String(b.password), 10));
  }
  if (b.role !== undefined && req.user.role === 'admin') put('role', b.role === 'admin' ? 'admin' : 'staff');
  if (b.active !== undefined) {
    const act = Number(b.active) ? 1 : 0;
    // 不能把最後一個管理員停用或降級，否則沒有人進得去改權限
    if (!act && cur.role === 'admin') {
      const n = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?").get(cur.id).n;
      if (!n) return res.status(400).json({ error: '這是最後一個啟用中的管理員，不能停用' });
    }
    put('active', act);
  }
  if (b.role === 'staff' && cur.role === 'admin') {
    const n = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?").get(cur.id).n;
    if (!n) return res.status(400).json({ error: '這是最後一個管理員，不能改成一般員工' });
  }
  if (sets.length) db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...args, cur.id);
  audit('staff', req.user.id, req.user.name, `修改帳號 ${cur.username}`);
  res.json({ ok: true });
});

// ---- 系統設定 ----
router.get('/settings', requireStaff('settings'), (req, res) => {
  const keys = ['company_name', ...UI_TEXT_KEYS, 'audit_retention_days', 'notify_retention_days',
    'vehicle_buffer_min', 'driver_gap_min',
    'hos_continuous_max_min', 'hos_break_min', 'hos_daily_drive_max_min', 'hos_daily_rest_min', 'hos_max_consecutive_days',
    'expiry_warn_days', 'policy_min_death', 'policy_min_medical', 'vat_rate', 'pax_per_room', 'line_token',
    'passport_min_months',
    'booking_enabled', 'booking_min_lead_days', 'booking_pax_per_car', 'booking_day_rate',
    'booking_transfer_rate', 'booking_driver_stay', 'booking_notice',
    'emergency_hotline', 'company_phone', 'company_line', 'local_notes_domestic', 'local_notes_abroad',
    ...Object.keys(LIST_KEYS)];
  const out = {};
  for (const k of keys) out[k] = getSetting(k);
  out.line_token = out.line_token ? '（已設定）' : '';
  res.json(out);
});

router.put('/settings', requireStaff('settings'), (req, res) => {
  const b = req.body || {};
  const allowed = new Set(['company_name', ...UI_TEXT_KEYS, 'audit_retention_days', 'notify_retention_days',
    'vehicle_buffer_min', 'driver_gap_min',
    'hos_continuous_max_min', 'hos_break_min', 'hos_daily_drive_max_min', 'hos_daily_rest_min', 'hos_max_consecutive_days',
    'expiry_warn_days', 'policy_min_death', 'policy_min_medical', 'vat_rate', 'pax_per_room', 'line_token',
    'passport_min_months',
    'booking_enabled', 'booking_min_lead_days', 'booking_pax_per_car', 'booking_day_rate',
    'booking_transfer_rate', 'booking_driver_stay', 'booking_notice',
    'emergency_hotline', 'company_phone', 'company_line', 'local_notes_domestic', 'local_notes_abroad',
    ...Object.keys(LIST_KEYS)]);
  for (const [k, v] of Object.entries(b)) {
    if (!allowed.has(k)) continue;
    // 顯示用的遮罩字串送回來時不要覆蓋掉真正的 token
    if (k === 'line_token' && String(v).trim() === '（已設定）') continue;
    setSetting(k, v);
  }
  audit('staff', req.user.id, req.user.name, '修改系統設定');
  res.json({ ok: true });
});

// ---- 稽核軌跡 ----
router.get('/audit', requireStaff('settings'), (req, res) => {
  const where = [], args = [];
  if (req.query.q) { where.push('(action LIKE ? OR actor_name LIKE ?)'); args.push(`%${req.query.q}%`, `%${req.query.q}%`); }
  if (req.query.from) { where.push('created_at >= ?'); args.push(req.query.from); }
  if (req.query.to) { where.push('created_at <= ?'); args.push(req.query.to + ' 23:59'); }
  res.json(db.prepare(`SELECT * FROM audit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                       ORDER BY id DESC LIMIT 500`).all(...args));
});

// ---- 通知紀錄 ----
router.get('/notifications', requireStaff('notifications'), (req, res) => {
  const where = [], args = [];
  if (req.query.status) { where.push('status = ?'); args.push(req.query.status); }
  if (req.query.target_type) { where.push('target_type = ?'); args.push(req.query.target_type); }
  if (req.query.from) { where.push('created_at >= ?'); args.push(req.query.from); }
  if (req.query.to) { where.push('created_at <= ?'); args.push(req.query.to + ' 23:59'); }
  if (req.query.q) {
    where.push('(target_name LIKE ? OR title LIKE ? OR body LIKE ?)');
    for (let i = 0; i < 3; i++) args.push(`%${req.query.q}%`);
  }
  res.json(db.prepare(`SELECT * FROM notifications ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                       ORDER BY id DESC LIMIT 300`).all(...args));
});

// ---- CSV 匯出 ----
// 旅行社最常要的三種：旅客名冊（給保險公司）、派車表（給司機／車行）、成本明細（給會計）。
function csv(rows, headers) {
  const esc = v => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(h => esc(h[1])).join(',')];
  for (const r of rows) lines.push(headers.map(h => esc(r[h[0]])).join(','));
  // BOM：Excel 沒有它會把中文顯示成亂碼
  return '﻿' + lines.join('\r\n');
}
function sendCsv(res, name, body) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(name)}.csv"`);
  res.send(body);
}

router.get('/export/roster', requireAny('policies', 'orders', 'tours'), (req, res) => {
  const { order_id, tour_id } = req.query;
  if (!order_id && !tour_id) return res.status(400).json({ error: '請指定訂單或梯次' });
  const rows = (order_id
    ? db.prepare(`SELECT x.*, o.order_no, o.start_date, o.end_date, o.contract_type FROM order_pax x
                  JOIN orders o ON o.id = x.order_id WHERE x.order_id = ? ORDER BY x.id`).all(order_id)
    : db.prepare(`SELECT x.*, o.order_no, o.start_date, o.end_date, o.contract_type FROM order_pax x
                  JOIN orders o ON o.id = x.order_id
                  WHERE o.tour_id = ? AND o.status <> 'cancelled' ORDER BY o.id, x.id`).all(tour_id))
    .map((r, i) => ({ ...r, seq: i + 1 }));
  // 出國團多帶護照與英文姓名 —— 保險公司與航空公司要的欄位不一樣，一次給齊比較省事
  const abroad = rows.some(r => r.contract_type === 'abroad');
  const headers = [['seq', '序號'], ['name', '姓名']]
    .concat(abroad ? [['name_en', '英文姓名'], ['nationality', '國籍'],
      ['passport_no', '護照號碼'], ['passport_expiry', '護照效期'], ['visa_status', '簽證狀態']] : [])
    .concat([['id_no', '身分證字號'], ['birthday', '出生日期'],
      ['gender', '性別'], ['phone', '聯絡電話'], ['emergency_name', '緊急聯絡人'], ['emergency_phone', '緊急聯絡電話'],
      ['start_date', '出發日'], ['end_date', '結束日'], ['order_no', '訂單編號']]);
  sendCsv(res, `投保名冊_${order_id || tour_id}_${today()}`, csv(rows, headers));
});

router.get('/export/dispatches', requireStaff('dispatches'), (req, res) => {
  const from = req.query.from || today(), to = req.query.to || today();
  const rows = db.prepare(`
    SELECT d.dispatch_no, d.start_at, d.end_at, v.plate, dr.name AS driver_name, dr.phone AS driver_phone,
           d.pax, d.place_from, d.place_to, o.order_no, o.customer_name, o.contact, d.status, d.pickup_note
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN orders o ON o.id = d.order_id
    WHERE d.dispatch_date BETWEEN ? AND ? AND d.status <> 'cancelled'
    ORDER BY d.start_at`).all(from, to);
  sendCsv(res, `派車表_${from}_${to}`, csv(rows, [
    ['dispatch_no', '派車單號'], ['start_at', '出車'], ['end_at', '收車'], ['plate', '車牌'],
    ['driver_name', '司機'], ['driver_phone', '司機電話'], ['pax', '人數'],
    ['place_from', '出發地'], ['place_to', '目的地'], ['order_no', '訂單'], ['customer_name', '客戶'],
    ['contact', '客戶聯絡'], ['status', '狀態'], ['pickup_note', '注意事項']
  ]));
});

router.get('/export/costs', requireStaff('costs'), (req, res) => {
  const from = req.query.from || `${today().slice(0, 7)}-01`, to = req.query.to || `${today().slice(0, 7)}-31`;
  const rows = db.prepare(`
    SELECT c.cost_date, c.category, c.title, c.unit_price, c.qty, c.amount,
           CASE c.is_pass_through WHEN 1 THEN '是' ELSE '否' END AS pass_through,
           CASE c.paid WHEN 1 THEN '已付' ELSE '未付' END AS paid_label,
           c.paid_date, c.due_date, c.invoice_no, v.name AS vendor_name,
           COALESCE(o.order_no, t.tour_code, '') AS ref_no
    FROM costs c
    LEFT JOIN vendors v ON v.id = c.vendor_id
    LEFT JOIN orders o ON o.id = c.order_id
    LEFT JOIN tours t ON t.id = c.tour_id
    WHERE c.cost_date BETWEEN ? AND ? ORDER BY c.cost_date, c.id`).all(from, to);
  sendCsv(res, `成本明細_${from}_${to}`, csv(rows, [
    ['cost_date', '日期'], ['ref_no', '單號／團號'], ['vendor_name', '供應商'], ['category', '類別'],
    ['title', '項目'], ['unit_price', '單價'], ['qty', '數量'], ['amount', '金額'],
    ['pass_through', '代收轉付'], ['paid_label', '付款狀態'], ['paid_date', '付款日'],
    ['due_date', '到期日'], ['invoice_no', '憑證號碼']
  ]));
});

router.get('/export/orders', requireAny('finance', 'orders'), (req, res) => {
  const from = req.query.from || `${today().slice(0, 7)}-01`, to = req.query.to || `${today().slice(0, 7)}-31`;
  const F = require('../finance');
  const ids = db.prepare(`SELECT id FROM orders WHERE start_date BETWEEN ? AND ? ORDER BY start_date`).all(from, to);
  const rows = ids.map(({ id }) => {
    const pl = F.orderPL(id);
    return {
      order_no: pl.order.order_no, start_date: pl.order.start_date, customer_name: pl.order.customer_name,
      status: pl.order.status, pax: pl.order.pax_adult + pl.order.pax_child + pl.order.pax_infant,
      revenue: pl.revenue, pass_through: pl.pass_through, service_revenue: pl.service_revenue,
      cost: pl.cost, gross: pl.gross, received: pl.received, outstanding: pl.outstanding
    };
  });
  sendCsv(res, `訂單損益_${from}_${to}`, csv(rows, [
    ['order_no', '訂單編號'], ['start_date', '出發日'], ['customer_name', '客戶'], ['status', '狀態'],
    ['pax', '人數'], ['revenue', '團費'], ['pass_through', '代收轉付'], ['service_revenue', '應稅服務費'],
    ['cost', '成本'], ['gross', '毛利'], ['received', '已收'], ['outstanding', '未收']
  ]));
});

module.exports = router;
