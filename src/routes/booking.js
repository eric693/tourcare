// 線上預訂：官網的公開報價與預訂，以及後台的收件匣
//
// Sky Horse 那類做得好的租車網站，賣點其實只有一句話：
// 「送出之前你就知道要付多少錢，而且不會有隱藏費用。」
// 所以這裡的公開端點只做兩件事 —— 即時算價（明細逐項攤開）、把需求收下來。
//
// 收下來的東西不直接變成訂單。網路上什麼都收得到：亂填的、重複送的、機器人送的。
// 讓它們直接進訂單表，業績、應收帳款、團位控管會一起失真。
// 所以先落在 bookings，內勤看過、聯繫過，再按「轉為訂單」。
const express = require('express');
const { db, audit, nextSerial, today, shiftDate, getSetting, getList, nowStamp, dateDiff } = require('../db');
const { requireStaff, rateLimit, clientIp } = require('../auth');
const { quote } = require('../quote');
const { checkTourCapacity } = require('../capacity');

const router = express.Router();

const enabled = () => getSetting('booking_enabled', '1') === '1';

// 公開端點的限流。算價可以多按幾次（客人本來就會試不同天數），
// 送單就緊一點：同一個 IP 十分鐘五筆，正常客人不會超過。
const quoteLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 60, prefix: 'bq:' });
const submitLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 5, prefix: 'bs:' });

// ---- 公開：預訂頁需要的設定與可選行程 ----
router.get('/public/booking/config', (req, res) => {
  res.json({
    enabled: enabled(),
    company_name: getSetting('company_name', 'TourCare'),
    phone: getSetting('company_phone', ''),
    line: getSetting('company_line', ''),
    hotline: getSetting('emergency_hotline', ''),
    notice: getSetting('booking_notice', ''),
    min_lead_days: Number(getSetting('booking_min_lead_days', '1')) || 0,
    pax_per_car: Number(getSetting('booking_pax_per_car', '8')) || 8,
    areas: getList('areas'),
    // 公開的行程只給客人挑選需要的欄位：不含成本、不含備註、不含停用的行程
    products: db.prepare(`SELECT id, name, category, days, area, region, country, city,
                                 base_price, min_pax, max_pax, vehicle_type, includes, excludes, itinerary
                          FROM products WHERE active = 1 ORDER BY category, name`).all(),
    // 還開放報名、還沒出發的梯次
    tours: db.prepare(`SELECT t.id, t.tour_code, t.name, t.start_date, t.end_date, t.price_adult, t.price_child,
                              t.min_pax, t.max_pax, t.country, t.is_abroad,
                              COALESCE((SELECT SUM(o.pax_adult + o.pax_child) FROM orders o
                                        WHERE o.tour_id = t.id AND o.status NOT IN ('cancelled','inquiry')),0) AS pax
                       FROM tours t WHERE t.status IN ('open','confirmed') AND t.start_date >= ?
                       ORDER BY t.start_date`).all(today())
      .map(t => ({ ...t, seats_left: t.max_pax ? Math.max(0, t.max_pax - t.pax) : null, pax: undefined }))
  });
});

// ---- 公開：即時算價 ----
// 金額一律由伺服器算。前端只負責顯示，送單時再算一次 ——
// 不然「開發者工具改個數字就下單」這種事遲早會發生。
router.post('/public/booking/quote', quoteLimit, (req, res) => {
  if (!enabled()) return res.status(403).json({ error: '線上預訂目前暫停，請直接與我們聯繫' });
  res.json({ ...quote(req.body || {}), notice: getSetting('booking_notice', '') });
});

function validateRequest(b) {
  if (!String(b.name || '').trim()) return '請留下您的稱呼';
  if (!String(b.phone || '').trim() && !String(b.email || '').trim() && !String(b.line_id || '').trim()) {
    return '請至少留下一種聯絡方式（電話、Email 或 LINE ID）';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.start_date || ''))) return '請選擇出發日期';
  const lead = Number(getSetting('booking_min_lead_days', '1')) || 0;
  if (b.start_date < shiftDate(today(), lead)) {
    return lead ? `線上預訂請至少提前 ${lead} 天，臨時用車請直接來電` : '出發日期不可早於今天';
  }
  if (b.end_date && b.end_date < b.start_date) return '結束日期不可早於出發日期';
  if (b.end_date && dateDiff(b.start_date, b.end_date) > 60) return '單筆預訂最長 60 天，長期包車請與我們聯繫';
  const pax = (Number(b.pax_adult) || 0) + (Number(b.pax_child) || 0) + (Number(b.pax_infant) || 0);
  if (pax < 1) return '請填寫乘車人數';
  if (pax > 200) return '人數過多，請直接與我們聯繫安排';
  return null;
}

const S = (v, max = 200) => String(v ?? '').trim().slice(0, max);

// ---- 公開：送出預訂 ----
router.post('/public/booking/request', submitLimit, (req, res) => {
  if (!enabled()) return res.status(403).json({ error: '線上預訂目前暫停，請直接與我們聯繫' });
  const b = req.body || {};
  // 蜜罐欄位：真人看不到這一格，填了的都是自動送單的程式。
  // 回 200 是故意的 —— 回錯誤等於告訴對方「換個方式再試」。
  if (S(b.website)) return res.json({ ok: true, booking_no: '' });

  const err = validateRequest(b);
  if (err) return res.status(400).json({ error: err });

  const q = quote(b);
  const btype = ['charter', 'transfer', 'tour'].includes(b.btype) ? b.btype : 'charter';
  const data = {
    booking_no: nextSerial('BK', today()),
    btype,
    product_id: Number(b.product_id) || null,
    tour_id: Number(b.tour_id) || null,
    name: S(b.name, 60), phone: S(b.phone, 40), email: S(b.email, 120), line_id: S(b.line_id, 60),
    start_date: S(b.start_date, 10), end_date: S(b.end_date, 10) || S(b.start_date, 10),
    days: q.days,
    pax_adult: Math.max(0, Number(b.pax_adult) || 0),
    pax_child: Math.max(0, Number(b.pax_child) || 0),
    pax_infant: Math.max(0, Number(b.pax_infant) || 0),
    luggage: Math.max(0, Number(b.luggage) || 0),
    flight_no: S(b.flight_no, 20),
    pickup_point: S(b.pickup_point, 200), dropoff_point: S(b.dropoff_point, 200),
    quote_amount: q.total,
    quote_detail: JSON.stringify(q),
    note: S(b.note, 1000),
    ip: clientIp(req)
  };
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO bookings(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  audit('customer', null, data.name, `線上預訂 ${data.booking_no}（${btype}，${data.start_date}）`);
  res.json({
    ok: true, booking_no: data.booking_no, quote: q,
    message: getSetting('booking_notice', '') || '已收到您的預訂，我們會盡快與您聯繫確認。'
  });
});

// ---- 後台：收件匣 ----
router.get('/bookings', requireStaff('bookings'), (req, res) => {
  const where = [], args = [];
  const { status, btype, from, to, q } = req.query;
  if (status) { where.push('b.status = ?'); args.push(status); }
  if (btype) { where.push('b.btype = ?'); args.push(btype); }
  if (from) { where.push('b.start_date >= ?'); args.push(from); }
  if (to) { where.push('b.start_date <= ?'); args.push(to); }
  if (q) {
    where.push(`(b.booking_no LIKE ? OR b.name LIKE ? OR b.phone LIKE ? OR b.email LIKE ?
                 OR b.line_id LIKE ? OR b.flight_no LIKE ? OR b.note LIKE ? OR b.staff_note LIKE ?)`);
    for (let i = 0; i < 8; i++) args.push(`%${q}%`);
  }
  res.json(db.prepare(`
    SELECT b.*, p.name AS product_name, t.tour_code, o.order_no
    FROM bookings b
    LEFT JOIN products p ON p.id = b.product_id
    LEFT JOIN tours t ON t.id = b.tour_id
    LEFT JOIN orders o ON o.id = b.order_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE b.status WHEN 'new' THEN 0 WHEN 'contacted' THEN 1 ELSE 2 END, b.created_at DESC
    LIMIT 300`).all(...args));
});

router.get('/bookings/:id', requireStaff('bookings'), (req, res) => {
  const b = db.prepare(`
    SELECT b.*, p.name AS product_name, t.tour_code, t.name AS tour_name, o.order_no
    FROM bookings b
    LEFT JOIN products p ON p.id = b.product_id
    LEFT JOIN tours t ON t.id = b.tour_id
    LEFT JOIN orders o ON o.id = b.order_id
    WHERE b.id = ?`).get(req.params.id);
  if (!b) return res.status(404).json({ error: '找不到這筆線上預訂' });
  let detail = null;
  try { detail = JSON.parse(b.quote_detail || 'null'); } catch { detail = null; }
  res.json({ ...b, quote: detail });
});

router.put('/bookings/:id', requireStaff('bookings'), (req, res) => {
  const cur = db.prepare('SELECT * FROM bookings WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆線上預訂' });
  const b = req.body || {};
  const sets = [], args = [];
  const put = (c, v) => { sets.push(`${c} = ?`); args.push(v); };
  if (b.status !== undefined) {
    if (!['new', 'contacted', 'converted', 'rejected'].includes(b.status)) return res.status(400).json({ error: '狀態不正確' });
    // 「已成單」是轉訂單時才會有的狀態，不能用手改上去，否則會有沒有訂單的已成單
    if (b.status === 'converted' && !cur.order_id) return res.status(400).json({ error: '請用「轉為訂單」來完成成單，不要直接改狀態' });
    put('status', b.status);
    put('handled_by', req.user.name);
    put('handled_at', nowStamp());
  }
  // 只改內部備註：客人送出的 note 是憑據，內勤改掉之後就沒人知道他原本寫了什麼
  if (b.staff_note !== undefined) put('staff_note', S(b.staff_note, 1000));
  if (b.reject_reason !== undefined) put('reject_reason', S(b.reject_reason, 300));
  if (sets.length) db.prepare(`UPDATE bookings SET ${sets.join(', ')} WHERE id = ?`).run(...args, cur.id);
  audit('staff', req.user.id, req.user.name, `處理線上預訂 ${cur.booking_no}${b.status ? `：${b.status}` : ''}`);
  res.json(db.prepare('SELECT * FROM bookings WHERE id = ?').get(cur.id));
});

// ---- 後台：轉為訂單 ----
// 金額預設帶系統試算值，但可以改 —— 實際報價常常要依現場條件調整，
// 而客人看到的那個試算值只是估算，不是承諾。
router.post('/bookings/:id/convert', requireStaff('bookings'), (req, res) => {
  const cur = db.prepare('SELECT * FROM bookings WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆線上預訂' });
  if (cur.order_id) return res.status(400).json({ error: `這筆預訂已經轉成訂單，不能再轉一次` });
  const b = req.body || {};
  const amount = b.amount === undefined ? cur.quote_amount : Math.max(0, Number(b.amount) || 0);
  const status = b.status === 'confirmed' ? 'confirmed' : 'inquiry';
  const otype = cur.btype === 'tour' ? 'tour' : (cur.btype === 'transfer' ? 'transfer' : 'charter');
  // 團體報名要走跟後台建單同一套團位控管，不然線上入口就成了超賣的破口。
  // 詢價狀態不佔位（跟後台一致），所以只在直接成立時檢查。
  if (status === 'confirmed') {
    const cap = checkTourCapacity(cur.tour_id, cur.pax_adult + cur.pax_child, null);
    if (cap) return res.status(400).json({ error: cap });
  }
  const prefix = { charter: 'CH', tour: 'TR', transfer: 'TF' }[otype];

  const tx = db.transaction(() => {
    // 客戶名單自動維護：與後台建單同一套規則（同名同電話視為同一位）
    let customerId = null;
    const exist = db.prepare('SELECT id FROM customers WHERE name = ? AND phone = ?').get(cur.name, cur.phone || '');
    if (exist) customerId = exist.id;
    else {
      customerId = db.prepare('INSERT INTO customers(name, phone, email, line_uid, first_order_date) VALUES(?,?,?,?,?)')
        .run(cur.name, cur.phone || '', cur.email || '', cur.line_id || '', cur.start_date).lastInsertRowid;
    }
    const orderNo = nextSerial(prefix, today());
    const noteParts = [`線上預訂 ${cur.booking_no}`];
    if (cur.flight_no) noteParts.push(`航班 ${cur.flight_no}`);
    if (cur.pickup_point) noteParts.push(`上車 ${cur.pickup_point}`);
    if (cur.dropoff_point) noteParts.push(`下車 ${cur.dropoff_point}`);
    if (cur.luggage) noteParts.push(`行李 ${cur.luggage} 件`);
    if (cur.note) noteParts.push(cur.note);
    const oid = db.prepare(`
      INSERT INTO orders(order_no, order_date, otype, product_id, tour_id, customer_id, customer_name, contact,
                         source, pax_adult, pax_child, pax_infant, start_date, end_date, amount, status, note, created_by)
      VALUES(?,?,?,?,?,?,?,?,'官網',?,?,?,?,?,?,?,?,?)`)
      .run(orderNo, today(), otype, cur.product_id, cur.tour_id, customerId, cur.name,
        cur.phone || cur.email || cur.line_id || '',
        cur.pax_adult, cur.pax_child, cur.pax_infant, cur.start_date, cur.end_date || cur.start_date,
        amount, status, noteParts.join('；'), req.user.name).lastInsertRowid;
    db.prepare(`UPDATE bookings SET status = 'converted', order_id = ?, handled_by = ?, handled_at = ? WHERE id = ?`)
      .run(oid, req.user.name, nowStamp(), cur.id);
    return oid;
  });
  const orderId = tx();
  audit('staff', req.user.id, req.user.name, `線上預訂 ${cur.booking_no} 轉為訂單（${amount} 元）`);
  res.json({ ok: true, order: db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) });
});

module.exports = router;
