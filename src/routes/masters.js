// 主檔：車輛、司機／導遊、供應商、客戶、行程商品
const express = require('express');
const { db, getList } = require('../db');
const { requireStaff } = require('../auth');
const { attach } = require('../crud');

const router = express.Router();

attach(router, {
  table: 'vehicles', module: 'vehicles', label: '車輛',
  fields: ['plate', 'nickname', 'vtype', 'seats', 'luggage', 'ownership', 'vendor_id',
    'license_expiry', 'inspection_expiry', 'compulsory_expiry', 'liability_expiry', 'odo', 'buffer_min', 'note', 'active'],
  nums: ['seats', 'luggage', 'odo', 'buffer_min', 'active'],
  ids: ['vendor_id'], search: ['plate', 'nickname', 'note'], order: 'plate',
  validate: v => {
    if (!v.plate) return '車牌必填';
    if (v.seats < 1) return '核定座位至少 1 座';
    return null;
  }
});

attach(router, {
  table: 'drivers', module: 'drivers', label: '人員',
  fields: ['name', 'phone', 'line_uid', 'role_type', 'employ_type', 'id_no', 'birthday',
    'license_no', 'license_expiry', 'pro_expiry', 'health_expiry',
    'daily_rate', 'commission_type', 'commission_value', 'note', 'active'],
  nums: ['daily_rate', 'commission_value', 'active'],
  search: ['name', 'phone', 'note'], order: 'name',
  validate: d => (d.name ? null : '姓名必填')
});

attach(router, {
  table: 'vendors', module: 'vendors', label: '供應商',
  fields: ['name', 'category', 'contact', 'phone', 'tax_id', 'terms', 'note', 'active'],
  nums: ['active'], search: ['name', 'contact', 'phone', 'note'], order: 'category, name',
  validate: v => (v.name ? null : '名稱必填')
});

attach(router, {
  table: 'customers', module: 'customers', label: '客戶',
  fields: ['name', 'ctype', 'phone', 'email', 'tax_id', 'address', 'line_uid', 'credit_terms', 'note', 'active'],
  nums: ['active'], search: ['name', 'phone', 'email', 'tax_id', 'note'], order: 'name',
  validate: c => (c.name ? null : '名稱必填')
});

attach(router, {
  table: 'products', module: 'products', label: '行程商品',
  fields: ['code', 'name', 'category', 'days', 'area', 'region', 'country', 'city', 'visa_note',
    'base_price', 'min_pax', 'max_pax', 'vehicle_type', 'includes', 'excludes', 'itinerary', 'note', 'active'],
  nums: ['days', 'base_price', 'min_pax', 'max_pax', 'active'],
  search: ['code', 'name', 'area', 'country', 'city', 'note'], order: 'category, name',
  validate: p => {
    if (!p.name) return '行程名稱必填';
    if (p.days < 1) return '天數至少 1 天';
    if (p.max_pax && p.min_pax && p.max_pax < p.min_pax) return '團位上限不可小於成團門檻';
    return null;
  }
});

// ---- 客戶的往來摘要 ----
router.get('/customers/:id/summary', requireStaff('customers'), (req, res) => {
  const id = req.params.id;
  const orders = db.prepare(`SELECT id, order_no, order_date, otype, start_date, status, amount,
    COALESCE((SELECT SUM(amount) FROM payments p WHERE p.order_id = o.id),0) AS received
    FROM orders o WHERE customer_id = ? ORDER BY start_date DESC`).all(id);
  const done = orders.filter(o => !['cancelled', 'inquiry'].includes(o.status));
  res.json({
    orders,
    count: done.length,
    total_amount: done.reduce((s, o) => s + o.amount, 0),
    outstanding: done.reduce((s, o) => s + (o.amount - o.received), 0),
    last_date: done.length ? done[0].start_date : ''
  });
});

// ---- 車輛的近期出勤 ----
router.get('/vehicles/:id/usage', requireStaff('vehicles'), (req, res) => {
  res.json(db.prepare(`
    SELECT d.id, d.dispatch_no, d.start_at, d.end_at, d.status, d.odo_start, d.odo_end,
           o.order_no, o.customer_name
    FROM dispatches d LEFT JOIN orders o ON o.id = d.order_id
    WHERE d.vehicle_id = ? ORDER BY d.start_at DESC LIMIT 50`).all(req.params.id));
});

// 訂單挑選清單。
//
// 退費試算、保單登錄、成本登錄、派車單都要「選一張訂單」，但這些頁面的使用者
// 不見得有訂單模組的權限。這支只回傳挑選時需要的欄位（單號、客戶、日期、金額），
// 不含備註、聯絡方式與旅客資料，所以任何登入的員工都可以用。
router.get('/order-options', requireStaff(), (req, res) => {
  const from = req.query.from || '';
  const where = from ? 'WHERE o.start_date >= ?' : '';
  res.json(db.prepare(`
    SELECT o.id, o.order_no, o.customer_name, o.otype, o.start_date, o.end_date,
           o.status, o.contract_type, o.amount, o.tour_id,
           COALESCE((SELECT SUM(amount) FROM payments p WHERE p.order_id = o.id),0) AS received
    FROM orders o ${where}
    ORDER BY o.start_date DESC, o.id DESC LIMIT 500`).all(...(from ? [from] : [])));
});

// ---- 下拉選項（多個頁面共用，一次撈完少幾支請求）----
router.get('/options', requireStaff(), (req, res) => {
  const can = k => req.user.role === 'admin' || req.userModules.includes(k);
  res.json({
    vehicles: can('vehicles') || can('dispatches') || can('board')
      ? db.prepare("SELECT id, plate, nickname, vtype, seats FROM vehicles WHERE active = 1 ORDER BY plate").all() : [],
    drivers: db.prepare('SELECT id, name, role_type, phone, line_uid FROM drivers WHERE active = 1 ORDER BY name').all(),
    vendors: db.prepare('SELECT id, name, category FROM vendors WHERE active = 1 ORDER BY category, name').all(),
    customers: db.prepare('SELECT id, name, ctype, phone FROM customers WHERE active = 1 ORDER BY name').all(),
    products: db.prepare('SELECT id, code, name, category, days, base_price, min_pax, max_pax, vehicle_type, region, country FROM products WHERE active = 1 ORDER BY name').all(),
    tours: db.prepare("SELECT id, tour_code, name, start_date, end_date, status, min_pax, max_pax, price_adult, price_child, region, country, is_abroad FROM tours WHERE status NOT IN ('done','cancelled') ORDER BY start_date DESC").all(),
    staff: db.prepare('SELECT id, name FROM users WHERE active = 1 ORDER BY name').all(),
    lists: Object.fromEntries(['vehicle_types', 'order_sources', 'cost_categories', 'vendor_categories',
      'issue_categories', 'areas', 'pay_methods',
      'regions', 'countries', 'visa_statuses', 'currencies'].map(k => [k, getList(k)]))
  });
});

module.exports = router;
