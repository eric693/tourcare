// 出團梯次：成團控管、盈虧平衡試算
const express = require('express');
const { db, audit, nextSerial, today } = require('../db');
const { requireStaff } = require('../auth');
const { tourPL, breakeven } = require('../finance');

const router = express.Router();

const FIELDS = ['product_id', 'name', 'start_date', 'end_date', 'min_pax', 'max_pax',
  'price_adult', 'price_child', 'leader_id', 'guide_id', 'deadline', 'status', 'note',
  'region', 'country', 'is_abroad'];
const NUMS = ['min_pax', 'max_pax', 'price_adult', 'price_child', 'is_abroad'];
const IDS = ['product_id', 'leader_id', 'guide_id'];

function pick(b) {
  const o = {};
  for (const f of FIELDS) {
    if (b[f] === undefined) continue;
    if (IDS.includes(f)) o[f] = (b[f] === '' || b[f] === null) ? null : (Number(b[f]) || null);
    else if (NUMS.includes(f)) o[f] = Number(b[f]) || 0;
    else o[f] = String(b[f]).trim();
  }
  return o;
}

router.get('/tours', requireStaff('tours'), (req, res) => {
  const where = [], args = [];
  const { status, from, to, q, region, country, is_abroad } = req.query;
  if (status) { where.push('t.status = ?'); args.push(status); }
  if (region) { where.push('t.region = ?'); args.push(region); }
  if (country) { where.push('t.country = ?'); args.push(country); }
  if (is_abroad === '0' || is_abroad === '1') { where.push('t.is_abroad = ?'); args.push(is_abroad); }
  if (from) { where.push('t.start_date >= ?'); args.push(from); }
  if (to) { where.push('t.start_date <= ?'); args.push(to); }
  if (q) { where.push('(t.tour_code LIKE ? OR t.name LIKE ? OR t.country LIKE ? OR t.note LIKE ?)'); for (let i = 0; i < 4; i++) args.push(`%${q}%`); }
  const rows = db.prepare(`
    SELECT t.*, p.name AS product_name, l.name AS leader_name, g.name AS guide_name,
      COALESCE((SELECT SUM(o.pax_adult + o.pax_child) FROM orders o
                WHERE o.tour_id = t.id AND o.status NOT IN ('cancelled','inquiry')),0) AS pax,
      COALESCE((SELECT SUM(o.pax_adult + o.pax_child) FROM orders o
                WHERE o.tour_id = t.id AND o.status = 'inquiry'),0) AS inquiry_pax,
      COALESCE((SELECT SUM(o.amount) FROM orders o
                WHERE o.tour_id = t.id AND o.status NOT IN ('cancelled','inquiry')),0) AS revenue
    FROM tours t
    LEFT JOIN products p ON p.id = t.product_id
    LEFT JOIN drivers l ON l.id = t.leader_id
    LEFT JOIN drivers g ON g.id = t.guide_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY t.start_date DESC`).all(...args);
  const t = today();
  res.json(rows.map(r => ({
    ...r,
    seats_left: r.max_pax ? r.max_pax - r.pax : null,
    short_of_min: r.min_pax ? Math.max(0, r.min_pax - r.pax) : 0,
    // 成團判定截止日到了還沒滿門檻＝該做決定了（併團、降規格或取消）
    decision_due: !!(r.deadline && r.deadline <= t && r.status === 'open' && r.min_pax > r.pax),
    // 旅行業管理規則：出國旅遊團體應派遣領隊隨團服務。沒派就是違規，不是「還沒安排」。
    leader_missing: !!(r.is_abroad && !r.leader_id && !['cancelled', 'done'].includes(r.status))
  })));
});

router.get('/tours/:id', requireStaff('tours'), (req, res) => {
  const pl = tourPL(req.params.id);
  if (!pl) return res.status(404).json({ error: '找不到這個梯次' });
  res.json({
    ...pl,
    product: pl.tour.product_id ? db.prepare('SELECT * FROM products WHERE id = ?').get(pl.tour.product_id) : null,
    dispatches: db.prepare(`SELECT d.*, v.plate, dr.name AS driver_name FROM dispatches d
                            LEFT JOIN vehicles v ON v.id = d.vehicle_id
                            LEFT JOIN drivers dr ON dr.id = d.driver_id
                            WHERE d.tour_id = ? ORDER BY d.start_at`).all(req.params.id),
    policies: db.prepare('SELECT * FROM policies WHERE tour_id = ? ORDER BY id').all(req.params.id)
  });
});

router.get('/tours/:id/breakeven', requireStaff('tours'), (req, res) => {
  const r = breakeven(req.params.id, { price: req.query.price, paxPerRoom: req.query.pax_per_room });
  if (!r) return res.status(404).json({ error: '找不到這個梯次' });
  res.json(r);
});

// 全團旅客名冊（排房、餐食、投保一次看完）
router.get('/tours/:id/roster', requireStaff('tours'), (req, res) => {
  res.json(db.prepare(`
    SELECT x.*, o.order_no, o.customer_name, o.status AS order_status
    FROM order_pax x JOIN orders o ON o.id = x.order_id
    WHERE o.tour_id = ? AND o.status NOT IN ('cancelled')
    ORDER BY o.id, x.id`).all(req.params.id));
});

router.post('/tours', requireStaff('tours'), (req, res) => {
  const data = pick(req.body || {});
  if (!data.name) return res.status(400).json({ error: '梯次名稱必填' });
  if (!data.start_date) return res.status(400).json({ error: '出發日必填' });
  if (data.max_pax && data.min_pax && data.max_pax < data.min_pax) return res.status(400).json({ error: '團位上限不可小於成團門檻' });
  data.tour_code = nextSerial('T', data.start_date);
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO tours(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  audit('staff', req.user.id, req.user.name, `建立出團梯次 ${data.tour_code}：${data.name}`);
  res.json(db.prepare('SELECT * FROM tours WHERE id = ?').get(info.lastInsertRowid));
});

router.put('/tours/:id', requireStaff('tours'), (req, res) => {
  const cur = db.prepare('SELECT * FROM tours WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這個梯次' });
  const data = pick(req.body || {});
  const merged = { ...cur, ...data };
  if (merged.max_pax && merged.min_pax && merged.max_pax < merged.min_pax) {
    return res.status(400).json({ error: '團位上限不可小於成團門檻' });
  }
  // 團位上限不可調到低於已收的人數，否則帳面上會憑空出現超賣
  if (data.max_pax !== undefined && data.max_pax > 0) {
    const cur_pax = db.prepare(`SELECT COALESCE(SUM(pax_adult + pax_child),0) AS n FROM orders
                                WHERE tour_id = ? AND status NOT IN ('cancelled','inquiry')`).get(cur.id).n;
    if (data.max_pax < cur_pax) return res.status(400).json({ error: `已報名 ${cur_pax} 人，團位上限不能調到 ${data.max_pax}` });
  }
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE tours SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  audit('staff', req.user.id, req.user.name, `修改梯次 ${cur.tour_code}`);
  res.json(db.prepare('SELECT * FROM tours WHERE id = ?').get(cur.id));
});

// 取消梯次：底下所有報名單一併帶到取消流程（各自的退費仍要逐張結算）
router.post('/tours/:id/cancel', requireStaff('tours'), (req, res) => {
  const cur = db.prepare('SELECT * FROM tours WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這個梯次' });
  const reason = String((req.body || {}).reason || '未達成團人數').trim();
  const affected = db.prepare(`SELECT id, order_no FROM orders WHERE tour_id = ? AND status NOT IN ('cancelled','done')`).all(cur.id);
  db.prepare("UPDATE tours SET status = 'cancelled', note = TRIM(note || ' 〔取消：' || ? || '〕') WHERE id = ?").run(reason, cur.id);
  db.prepare("UPDATE dispatches SET status = 'cancelled' WHERE tour_id = ? AND status <> 'done'").run(cur.id);
  audit('staff', req.user.id, req.user.name, `取消梯次 ${cur.tour_code}：${reason}`);
  // 因旅行社因素取消時，旅客的退費是全額加違約金，跟旅客自己解約的級距不同，
  // 所以這裡不自動結算，只把待處理的報名單列出來讓承辦逐張處理。
  res.json({ ok: true, pending_orders: affected, note: '梯次已取消。底下的報名單請逐張辦理退費（旅行業因素取消時，旅客應獲全額退費並得請求違約金）。' });
});

router.delete('/tours/:id', requireStaff('tours'), (req, res) => {
  const cur = db.prepare('SELECT * FROM tours WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這個梯次' });
  const n = db.prepare('SELECT COUNT(*) n FROM orders WHERE tour_id = ?').get(cur.id).n;
  if (n) return res.status(400).json({ error: `這個梯次底下還有 ${n} 張訂單，請改用「取消梯次」` });
  db.prepare('DELETE FROM tours WHERE id = ?').run(cur.id);
  audit('staff', req.user.id, req.user.name, `刪除梯次 ${cur.tour_code}`);
  res.json({ ok: true });
});

module.exports = router;
