// 財務：成本登錄、應收應付、月損益、營業稅試算
const express = require('express');
const { db, audit, today, thisMonth, shiftDate } = require('../db');
const { requireStaff } = require('../auth');
const F = require('../finance');

const router = express.Router();

// ---- 成本明細 ----
const COST_FIELDS = ['order_id', 'tour_id', 'vendor_id', 'cost_date', 'category', 'title', 'basis',
  'unit_price', 'qty', 'is_pass_through', 'paid', 'paid_date', 'due_date', 'invoice_no', 'note',
  'currency', 'fx_rate'];

function pickCost(b) {
  const o = {};
  for (const f of COST_FIELDS) {
    if (b[f] === undefined) continue;
    if (['order_id', 'tour_id', 'vendor_id'].includes(f)) o[f] = (b[f] === '' || b[f] === null) ? null : (Number(b[f]) || null);
    else if (['unit_price'].includes(f)) o[f] = Math.round(Number(b[f]) || 0);
    else if (f === 'qty' || f === 'fx_rate') o[f] = Number(b[f]) || 0;
    else if (['is_pass_through', 'paid'].includes(f)) o[f] = Number(b[f]) ? 1 : 0;
    else o[f] = String(b[f]).trim();
  }
  // 金額一律由單價 × 數量算出來，不接受前端直接送 —— 否則明細加總跟總額對不起來
  if (o.unit_price !== undefined || o.qty !== undefined) o._recalc = true;
  return o;
}

// 金額一律換算成台幣存進 amount，外幣原幣金額另存 amount_foreign。
// 帳與損益全部走台幣，但對帳時要看得到「當初是用多少匯率算的」，
// 否則半年後匯率變了，沒有人說得清楚這筆為什麼是這個數字。
function computeAmount(c) {
  const qty = c.qty === undefined || c.qty === null ? 1 : Number(c.qty);
  const unit = Number(c.unit_price) || 0;
  const cur = (c.currency || 'TWD').trim() || 'TWD';
  const rate = cur === 'TWD' ? 1 : (Number(c.fx_rate) || 0);
  const foreign = unit * qty;
  return {
    currency: cur,
    fx_rate: cur === 'TWD' ? 1 : rate,
    amount_foreign: cur === 'TWD' ? 0 : Math.round(foreign * 100) / 100,
    amount: Math.round(foreign * (cur === 'TWD' ? 1 : rate))
  };
}

router.get('/costs', requireStaff('costs'), (req, res) => {
  const where = [], args = [];
  const { order_id, tour_id, vendor_id, paid, from, to, category, q, pass_through, currency } = req.query;
  if (q) {
    where.push(`(c.title LIKE ? OR c.note LIKE ? OR c.invoice_no LIKE ? OR v.name LIKE ?
                 OR o.order_no LIKE ? OR o.customer_name LIKE ? OR t.tour_code LIKE ? OR t.name LIKE ?)`);
    for (let i = 0; i < 8; i++) args.push(`%${q}%`);
  }
  if (pass_through === '0' || pass_through === '1') { where.push('c.is_pass_through = ?'); args.push(pass_through); }
  if (currency) { where.push('c.currency = ?'); args.push(currency); }
  if (order_id) { where.push('c.order_id = ?'); args.push(order_id); }
  if (tour_id) { where.push('c.tour_id = ?'); args.push(tour_id); }
  if (vendor_id) { where.push('c.vendor_id = ?'); args.push(vendor_id); }
  if (paid === '0' || paid === '1') { where.push('c.paid = ?'); args.push(paid); }
  if (category) { where.push('c.category = ?'); args.push(category); }
  if (from) { where.push('c.cost_date >= ?'); args.push(from); }
  if (to) { where.push('c.cost_date <= ?'); args.push(to); }
  res.json(db.prepare(`
    SELECT c.*, v.name AS vendor_name, o.order_no, o.customer_name, t.tour_code, t.name AS tour_name
    FROM costs c
    LEFT JOIN vendors v ON v.id = c.vendor_id
    LEFT JOIN orders o ON o.id = c.order_id
    LEFT JOIN tours t ON t.id = c.tour_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY c.cost_date DESC, c.id DESC LIMIT 1000`).all(...args));
});

router.post('/costs', requireStaff('costs'), (req, res) => {
  const data = pickCost(req.body || {});
  delete data._recalc;
  if (!data.order_id && !data.tour_id) return res.status(400).json({ error: '成本必須掛在一張訂單或一個梯次上' });
  if (!data.title) return res.status(400).json({ error: '項目名稱必填' });
  Object.assign(data, computeAmount(data));
  if (data.paid && !data.paid_date) data.paid_date = today();
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO costs(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  audit('staff', req.user.id, req.user.name, `新增成本：${data.title} ${data.amount}`);
  res.json(db.prepare('SELECT * FROM costs WHERE id = ?').get(info.lastInsertRowid));
});

router.put('/costs/:id', requireStaff('costs'), (req, res) => {
  const cur = db.prepare('SELECT * FROM costs WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆成本' });
  const data = pickCost(req.body || {});
  const recalc = data._recalc; delete data._recalc;
  const merged = { ...cur, ...data };
  if (recalc || data.currency !== undefined || data.fx_rate !== undefined) Object.assign(data, computeAmount(merged));
  if (data.paid === 1 && !merged.paid_date) data.paid_date = today();
  if (data.paid === 0) data.paid_date = '';
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE costs SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  audit('staff', req.user.id, req.user.name, `修改成本 #${cur.id}：${merged.title}`);
  res.json(db.prepare('SELECT * FROM costs WHERE id = ?').get(cur.id));
});

router.delete('/costs/:id', requireStaff('costs'), (req, res) => {
  const cur = db.prepare('SELECT * FROM costs WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆成本' });
  db.prepare('DELETE FROM costs WHERE id = ?').run(cur.id);
  audit('staff', req.user.id, req.user.name, `刪除成本 #${cur.id}：${cur.title}`);
  res.json({ ok: true });
});

// 批次結清（供應商月結時一次勾一批）
router.post('/costs/pay', requireStaff('costs'), (req, res) => {
  const ids = Array.isArray((req.body || {}).ids) ? req.body.ids.map(Number).filter(Boolean) : [];
  if (!ids.length) return res.status(400).json({ error: '沒有選擇任何項目' });
  const d = String((req.body || {}).paid_date || today()).slice(0, 10);
  const tx = db.transaction(() => {
    const st = db.prepare('UPDATE costs SET paid = 1, paid_date = ? WHERE id = ?');
    ids.forEach(id => st.run(d, id));
  });
  tx();
  audit('staff', req.user.id, req.user.name, `批次結清 ${ids.length} 筆應付款（付款日 ${d}）`);
  res.json({ ok: true, count: ids.length });
});

// ---- 應收與應付 ----
router.get('/receivables', requireStaff('payments'), (req, res) => {
  const asOf = req.query.as_of || today();
  const q = (req.query.q || '').trim().toLowerCase();
  const bucket = req.query.bucket || '';
  let rows = F.receivables(asOf);
  if (q) rows = rows.filter(r => `${r.order_no} ${r.customer_name}`.toLowerCase().includes(q));
  if (bucket) rows = bucket === 'overdue' ? rows.filter(r => r.overdue) : rows.filter(r => r.bucket === bucket);
  const buckets = {};
  for (const r of rows) buckets[r.bucket] = (buckets[r.bucket] || 0) + r.outstanding;
  res.json({ as_of: asOf, rows, buckets, total: rows.reduce((s, r) => s + r.outstanding, 0) });
});

router.get('/payables', requireStaff('costs'), (req, res) => {
  const asOf = req.query.as_of || today();
  const q = (req.query.q || '').trim().toLowerCase();
  let rows = F.payables(asOf);
  if (q) rows = rows.filter(r => `${r.vendor_name || ''} ${r.title} ${r.ref_no || ''} ${r.ref_name || ''}`.toLowerCase().includes(q));
  if (req.query.overdue === '1') rows = rows.filter(r => r.overdue);
  const byVendor = {};
  for (const r of rows) {
    const k = r.vendor_name || '未指定供應商';
    byVendor[k] = (byVendor[k] || 0) + r.amount;
  }
  res.json({ as_of: asOf, rows, by_vendor: byVendor, total: rows.reduce((s, r) => s + r.amount, 0),
    overdue: rows.filter(r => r.overdue).reduce((s, r) => s + r.amount, 0) });
});

router.get('/payments', requireStaff('payments'), (req, res) => {
  const where = [], args = [];
  const { from, to, kind, method, receipt_type, q } = req.query;
  if (from) { where.push('p.pay_date >= ?'); args.push(from); }
  if (to) { where.push('p.pay_date <= ?'); args.push(to); }
  if (kind) { where.push('p.kind = ?'); args.push(kind); }
  if (method) { where.push('p.method = ?'); args.push(method); }
  if (receipt_type) { where.push('p.receipt_type = ?'); args.push(receipt_type); }
  if (q) {
    where.push('(o.order_no LIKE ? OR o.customer_name LIKE ? OR p.receipt_no LIKE ? OR p.note LIKE ?)');
    for (let i = 0; i < 4; i++) args.push(`%${q}%`);
  }
  res.json(db.prepare(`
    SELECT p.*, o.order_no, o.customer_name, o.start_date
    FROM payments p JOIN orders o ON o.id = p.order_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY p.pay_date DESC, p.id DESC LIMIT 1000`).all(...args));
});

// ---- 損益 ----
router.get('/pl/month', requireStaff('finance'), (req, res) => {
  const m = req.query.month || thisMonth();
  // 近 6 個月一起回，畫趨勢用
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(`${m}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - i);
    months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  res.json({
    month: m,
    current: F.monthlyPL(m),
    cash: F.monthlyCash(m),
    trend: months.map(mm => ({ ...F.monthlyPL(mm), cash: F.monthlyCash(mm) }))
  });
});

// 每張單／每個團的毛利排行：看得出來哪種生意值得做
router.get('/pl/orders', requireStaff('finance'), (req, res) => {
  const from = req.query.from || `${thisMonth()}-01`;
  const to = req.query.to || `${thisMonth()}-31`;
  const where = ["status NOT IN ('cancelled','inquiry')", 'start_date BETWEEN ? AND ?'];
  const args = [from, to];
  if (req.query.otype) { where.push('otype = ?'); args.push(req.query.otype); }
  if (req.query.contract_type) { where.push('contract_type = ?'); args.push(req.query.contract_type); }
  if (req.query.q) {
    where.push('(order_no LIKE ? OR customer_name LIKE ? OR country LIKE ?)');
    for (let i = 0; i < 3; i++) args.push(`%${req.query.q}%`);
  }
  const rows = db.prepare(`SELECT id FROM orders WHERE ${where.join(' AND ')} ORDER BY start_date`).all(...args);
  const out = rows.map(r => {
    const pl = F.orderPL(r.id);
    return {
      id: pl.order.id, order_no: pl.order.order_no, otype: pl.order.otype,
      customer_name: pl.order.customer_name, start_date: pl.order.start_date,
      pax: pl.order.pax_adult + pl.order.pax_child,
      revenue: pl.revenue, cost: pl.cost, gross: pl.gross, margin: pl.margin,
      pass_through: pl.pass_through, service_revenue: pl.service_revenue,
      received: pl.received, outstanding: pl.outstanding
    };
  });
  res.json({ from, to, rows: out.sort((a, b) => b.gross - a.gross) });
});

router.get('/pl/tours', requireStaff('finance'), (req, res) => {
  const from = req.query.from || shiftDate(today(), -180);
  const to = req.query.to || shiftDate(today(), 180);
  const ids = db.prepare('SELECT id FROM tours WHERE start_date BETWEEN ? AND ? ORDER BY start_date').all(from, to);
  res.json({
    from, to,
    rows: ids.map(({ id }) => {
      const pl = F.tourPL(id);
      return {
        id, tour_code: pl.tour.tour_code, name: pl.tour.name, status: pl.tour.status,
        start_date: pl.tour.start_date, pax: pl.pax, min_pax: pl.tour.min_pax,
        revenue: pl.revenue, cost: pl.cost, gross: pl.gross, margin: pl.margin,
        per_pax_gross: pl.per_pax_gross
      };
    })
  });
});

// ---- 營業稅 ----
router.get('/tax/vat', requireStaff('tax'), (req, res) => {
  const from = req.query.from || `${thisMonth()}-01`;
  const to = req.query.to || `${thisMonth()}-31`;
  const out = F.vatEstimate(from, to, { taxIncluded: req.query.tax_included !== '0' });
  const q = (req.query.q || '').trim().toLowerCase();
  // 篩選只影響列出來的明細，上方的期間合計仍以全部訂單計算 ——
  // 那是要拿去申報的數字，不能被畫面上的搜尋改掉。
  if (q) out.rows = out.rows.filter(r => `${r.order_no} ${r.customer_name}`.toLowerCase().includes(q));
  if (req.query.unconfirmed === '1') out.rows = out.rows.filter(r => r.estimated);
  res.json(out);
});

// 把某張訂單的代收轉付金額鎖定成人工確認值（或改回自動推算）
router.put('/orders/:id/pass-through', requireStaff('tax'), (req, res) => {
  const cur = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張訂單' });
  const b = req.body || {};
  if (b.auto) {
    db.prepare('UPDATE orders SET pass_through_locked = 0, pass_through = 0 WHERE id = ?').run(cur.id);
  } else {
    const v = Math.max(0, Math.round(Number(b.pass_through) || 0));
    if (v > cur.amount) return res.status(400).json({ error: `代收轉付 ${v} 元不可超過團費 ${cur.amount} 元` });
    db.prepare('UPDATE orders SET pass_through_locked = 1, pass_through = ? WHERE id = ?').run(v, cur.id);
  }
  audit('staff', req.user.id, req.user.name, `調整訂單 ${cur.order_no} 的代收轉付金額`);
  res.json(F.orderPL(cur.id));
});

module.exports = router;
