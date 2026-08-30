// 營運損益、成團試算、代收轉付與營業稅
//
// 旅行業的帳有兩件事跟一般買賣業不一樣，這支檔案的重點都在這裡：
//
// 一、收入要拆成「代收轉付」與「服務費」兩段。
//     住宿、門票、餐食、機票這些是替旅客代收再轉付給供應商的，開代收轉付收據，
//     不列入營業額；旅行社真正的收入是中間的服務費／利潤，開統一發票課 5% 營業稅。
//     整筆團費當營業額報，稅會多繳一大筆；全部當代收轉付，又是短漏報。
//
// 二、成本要能在「還沒出團」的時候就算得出來。
//     團體的成本分固定（遊覽車、導遊）與變動（門票、餐食、住宿），
//     人數一變毛利就變，成團與否要靠這個判斷 —— 出團後才知道賺賠就太遲了。
const { db, getSetting } = require('./db');

// ---- 成本歸集 ----

// 派車單身上的現場成本（司機費、過路費、停車、油、代墊）
// 這些錢是真的花掉的，不能只算供應商發票，否則每張包車單的毛利都會虛高。
function dispatchCost(where, id) {
  const r = db.prepare(`SELECT COALESCE(SUM(driver_fee + toll + parking + fuel + other_cost),0) AS c
                        FROM dispatches WHERE ${where} = ? AND status <> 'cancelled'`).get(id);
  return r.c;
}

function costLines(scope, id) {
  const col = scope === 'tour' ? 'tour_id' : 'order_id';
  return db.prepare(`
    SELECT c.*, v.name AS vendor_name
    FROM costs c LEFT JOIN vendors v ON v.id = c.vendor_id
    WHERE c.${col} = ? ORDER BY c.cost_date, c.id`).all(id);
}

// ---- 單筆訂單的損益 ----

function orderPL(orderId) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!o) return null;

  const lines = costLines('order', orderId);
  const costDirect = lines.reduce((s, c) => s + c.amount, 0);
  const costDispatch = dispatchCost('order_id', orderId);

  // 團體報名單：這位客人要分攤所屬梯次的團體成本。
  // 分攤基準是人數 —— 一個團的車、導遊、住宿都是為了全團的人而花的。
  let costShared = 0, sharedBasis = null, sharedPass = 0;
  if (o.tour_id) {
    const tourLines = costLines('tour', o.tour_id);
    const tourCost = tourLines.reduce((s, c) => s + c.amount, 0) + dispatchCost('tour_id', o.tour_id);
    const totalPax = db.prepare(`SELECT COALESCE(SUM(pax_adult + pax_child),0) AS n FROM orders
                                 WHERE tour_id = ? AND status NOT IN ('cancelled','inquiry')`).get(o.tour_id).n;
    const myPax = o.pax_adult + o.pax_child;
    if (totalPax > 0 && myPax > 0) {
      costShared = Math.round(tourCost * myPax / totalPax);
      // 代收轉付也要按同一個比例分攤。
      // 團體的住宿、餐食、門票、機票幾乎都是代收轉付，而它們是登記在「梯次」上的；
      // 只看報名單自己那幾筆成本的話，每張團體報名單的代收轉付都會算成 0，
      // 整筆團費就變成應稅銷售額 —— 那會多繳一大筆營業稅。
      const tourPass = tourLines.filter(c => c.is_pass_through).reduce((s, c) => s + c.amount, 0);
      sharedPass = Math.round(tourPass * myPax / totalPax);
      sharedBasis = { tour_cost: tourCost, total_pax: totalPax, my_pax: myPax,
        tour_pass_through: tourPass, shared_pass_through: sharedPass };
    }
  }

  const cost = costDirect + costDispatch + costShared;
  const received = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE order_id = ?').get(orderId).s;

  // 代收轉付金額：人工填了就用人工的；沒填就依成本明細裡標了代收轉付的那幾筆推算。
  // 團體報名單另加上分攤到的梯次代收轉付（住宿、機票、門票多半登記在梯次上）。
  const passSuggest = lines.filter(c => c.is_pass_through).reduce((s, c) => s + c.amount, 0) + sharedPass;
  const passThrough = o.pass_through_locked ? o.pass_through : Math.min(passSuggest, o.amount);
  const service = Math.max(0, o.amount - passThrough);

  const gross = o.amount - cost;
  return {
    order: o,
    revenue: o.amount,
    pass_through: passThrough,
    pass_through_suggest: passSuggest,
    pass_through_shared: sharedPass,
    pass_through_locked: !!o.pass_through_locked,
    service_revenue: service,
    cost, cost_direct: costDirect, cost_dispatch: costDispatch, cost_shared: costShared,
    shared_basis: sharedBasis,
    gross, margin: o.amount ? gross / o.amount : 0,
    received, outstanding: o.amount - received,
    lines
  };
}

// ---- 梯次（團）的損益與成團試算 ----

function tourPL(tourId) {
  const t = db.prepare('SELECT * FROM tours WHERE id = ?').get(tourId);
  if (!t) return null;

  const bookings = db.prepare(`
    SELECT id, order_no, customer_name, status, pax_adult, pax_child, pax_infant, amount
    FROM orders WHERE tour_id = ? ORDER BY order_date, id`).all(tourId);
  const counted = bookings.filter(b => !['cancelled', 'inquiry'].includes(b.status));
  const pax = counted.reduce((s, b) => s + b.pax_adult + b.pax_child, 0);
  const revenue = counted.reduce((s, b) => s + b.amount, 0);
  const received = db.prepare(`SELECT COALESCE(SUM(p.amount),0) AS s FROM payments p
                               JOIN orders o ON o.id = p.order_id WHERE o.tour_id = ?`).get(tourId).s;

  const lines = costLines('tour', tourId);
  const dcost = dispatchCost('tour_id', tourId);
  // 各報名單自己的專屬成本（單人房差、加購門票）也是這個團的成本
  const orderCost = db.prepare(`SELECT COALESCE(SUM(c.amount),0) AS s FROM costs c
                                JOIN orders o ON o.id = c.order_id WHERE o.tour_id = ?`).get(tourId).s;
  // 掛在報名單上的派車（例如某一家人自己加叫的接駁車）同樣是這個團花掉的錢。
  // 漏掉這一段的話，梯次損益會比「各報名單損益加總」少，兩個畫面就會各講一個數字。
  const orderDispatch = db.prepare(`
    SELECT COALESCE(SUM(d.driver_fee + d.toll + d.parking + d.fuel + d.other_cost),0) AS s
    FROM dispatches d JOIN orders o ON o.id = d.order_id
    WHERE o.tour_id = ? AND d.status <> 'cancelled'`).get(tourId).s;
  const cost = lines.reduce((s, c) => s + c.amount, 0) + dcost + orderCost + orderDispatch;
  const gross = revenue - cost;

  return {
    tour: t, bookings, pax,
    inquiry_pax: bookings.filter(b => b.status === 'inquiry').reduce((s, b) => s + b.pax_adult + b.pax_child, 0),
    seats_left: t.max_pax ? t.max_pax - pax : null,
    short_of_min: t.min_pax ? Math.max(0, t.min_pax - pax) : 0,
    revenue, received, outstanding: revenue - received,
    cost, cost_lines: lines, cost_dispatch: dcost, cost_order_level: orderCost,
    cost_order_dispatch: orderDispatch,
    gross, margin: revenue ? gross / revenue : 0,
    per_pax_cost: pax ? Math.round(cost / pax) : 0,
    per_pax_gross: pax ? Math.round(gross / pax) : 0
  };
}

// 成團試算：把成本拆成固定與每人變動，回推盈虧平衡人數，並列出各人數情境的毛利。
//
// basis 的意義：
//   fixed / per_vehicle  總額不隨人數變（遊覽車、導遊日費）→ 全額算固定成本
//   per_pax              unit_price 是每人單價，qty 是人數      → 每人變動成本 += unit_price
//   per_room             unit_price 是每房房價，qty 是房數      → 每人變動成本 += unit_price / 每房人數
function breakeven(tourId, { price, paxPerRoom } = {}) {
  const t = db.prepare('SELECT * FROM tours WHERE id = ?').get(tourId);
  if (!t) return null;
  const perRoom = Number(paxPerRoom || getSetting('pax_per_room', '2')) || 2;
  const unitPrice = Number(price || t.price_adult) || 0;

  const lines = costLines('tour', tourId);
  let fixed = dispatchCost('tour_id', tourId);
  let variable = 0;
  const detail = { fixed: [], variable: [] };
  for (const c of lines) {
    if (c.basis === 'per_pax') {
      variable += c.unit_price;
      detail.variable.push({ title: c.title, category: c.category, per_pax: c.unit_price });
    } else if (c.basis === 'per_room') {
      const per = Math.round(c.unit_price / perRoom);
      variable += per;
      detail.variable.push({ title: c.title, category: c.category, per_pax: per, note: `每房 ${c.unit_price} ÷ ${perRoom} 人` });
    } else {
      fixed += c.amount;
      detail.fixed.push({ title: c.title, category: c.category, amount: c.amount });
    }
  }
  if (dispatchCost('tour_id', tourId)) {
    detail.fixed.unshift({ title: '派車現場成本（司機費、過路費、停車、油料）', category: '交通', amount: dispatchCost('tour_id', tourId) });
  }

  const contribution = unitPrice - variable;     // 每多一位旅客帶來的邊際貢獻
  // 沒有固定成本時 ceil(0 / 貢獻) 會得到 0 人，但「0 人成團」不是一個能用的答案。
  // 這種情況下第 1 位旅客就已經有毛利，平衡點就是 1。
  const bePax = contribution > 0 ? Math.max(1, Math.ceil(fixed / contribution)) : null;

  // 情境表：從 1 人排到團位上限（沒設上限就排到成團門檻 ×2，至少 20）
  const maxPax = t.max_pax || Math.max(20, (t.min_pax || 10) * 2);
  const scenarios = [];
  for (let n = 1; n <= maxPax; n++) {
    const rev = unitPrice * n, cst = fixed + variable * n;
    scenarios.push({ pax: n, revenue: rev, cost: cst, gross: rev - cst, per_pax_gross: Math.round((rev - cst) / n) });
  }

  const pl = tourPL(tourId);
  return {
    tour: t, price: unitPrice, pax_per_room: perRoom,
    fixed_cost: fixed, variable_per_pax: variable, contribution,
    breakeven_pax: bePax,
    no_fixed_cost: fixed <= 0,      // 還沒登成本，平衡點只是理論值
    min_pax: t.min_pax,
    // 成團門檻訂得比盈虧平衡點低，代表照門檻出團就是賠錢出 —— 這是最該被看見的一句話
    min_pax_below_breakeven: bePax !== null && t.min_pax > 0 && t.min_pax < bePax,
    current_pax: pl.pax,
    current_gross: pl.pax ? unitPrice * pl.pax - (fixed + variable * pl.pax) : -fixed,
    detail, scenarios
  };
}

// ---- 月損益 ----
// 收入認列在「出發月」：旅行業的服務在出團時提供，訂金早收半年也不算那個月的業績。
function monthlyPL(month) {
  const start = `${month}-01`, end = `${month}-31`;
  const orders = db.prepare(`SELECT id, amount FROM orders
                             WHERE status NOT IN ('cancelled','inquiry')
                               AND start_date BETWEEN ? AND ?`).all(start, end);
  let revenue = 0, cost = 0, pass = 0;
  for (const o of orders) {
    const pl = orderPL(o.id);
    revenue += pl.revenue;
    cost += pl.cost;
    pass += pl.pass_through;
  }
  // 取消單收到的違約金也是收入（而且是純毛利）
  const penalty = db.prepare(`SELECT COALESCE(SUM(penalty_amount),0) AS s FROM orders
                              WHERE status = 'cancelled' AND cancel_date BETWEEN ? AND ?`).get(start, end).s;
  const issueCost = db.prepare(`SELECT COALESCE(SUM(cost),0) AS s FROM issues
                                WHERE issue_date BETWEEN ? AND ?`).get(start, end).s;
  const gross = revenue + penalty - cost - issueCost;
  return {
    month, orders: orders.length,
    revenue, pass_through: pass, service_revenue: revenue - pass,
    cost, penalty, issue_cost: issueCost,
    gross, margin: revenue ? gross / revenue : 0
  };
}

// 實際現金收付（跟損益不同：這是「這個月錢進出多少」）
function monthlyCash(month) {
  const start = `${month}-01`, end = `${month}-31`;
  const inflow = db.prepare(`SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE pay_date BETWEEN ? AND ? AND amount > 0`).get(start, end).s;
  const refund = db.prepare(`SELECT COALESCE(SUM(-amount),0) AS s FROM payments WHERE pay_date BETWEEN ? AND ? AND amount < 0`).get(start, end).s;
  const outflow = db.prepare(`SELECT COALESCE(SUM(amount),0) AS s FROM costs WHERE paid = 1 AND paid_date BETWEEN ? AND ?`).get(start, end).s;
  return { month, inflow, refund, outflow, net: inflow - refund - outflow };
}

// ---- 營業稅試算 ----
// 旅行業的銷售額＝團費收入扣除代收轉付。稅額＝銷售額 ×5%（內含時 ×5/105）。
function vatEstimate(fromDate, toDate, { taxIncluded = true } = {}) {
  const rate = Number(getSetting('vat_rate', '5')) / 100;
  const orders = db.prepare(`SELECT id, order_no, customer_name, start_date, amount
                             FROM orders WHERE status NOT IN ('cancelled','inquiry')
                               AND start_date BETWEEN ? AND ? ORDER BY start_date`).all(fromDate, toDate);
  const rows = orders.map(o => {
    const pl = orderPL(o.id);
    const service = pl.service_revenue;
    const sales = taxIncluded ? Math.round(service / (1 + rate)) : service;
    return {
      order_id: o.id, order_no: o.order_no, customer_name: o.customer_name, start_date: o.start_date,
      amount: o.amount, pass_through: pl.pass_through, service,
      sales, tax: Math.round(sales * rate),
      estimated: !pl.pass_through_locked      // 代收轉付還沒人工確認，數字只是推算值
    };
  });
  const sum = k => rows.reduce((s, r) => s + r[k], 0);
  // 進項：供應商成本裡「非代收轉付」且有取得憑證的部分才可能有進項稅額可扣抵
  const input = db.prepare(`SELECT COALESCE(SUM(amount),0) AS s FROM costs
                            WHERE is_pass_through = 0 AND invoice_no <> '' AND cost_date BETWEEN ? AND ?`).get(fromDate, toDate).s;
  const inputTax = Math.round(input / (1 + rate) * rate);
  return {
    from: fromDate, to: toDate, rate: rate * 100, tax_included: taxIncluded, rows,
    total_amount: sum('amount'), total_pass_through: sum('pass_through'),
    total_service: sum('service'), total_sales: sum('sales'), total_tax: sum('tax'),
    input_base: input, input_tax: inputTax,
    payable: sum('tax') - inputTax,
    unconfirmed: rows.filter(r => r.estimated).length
  };
}

// ---- 應收帳齡 ----
function receivables(asOf) {
  const rows = db.prepare(`
    SELECT o.id, o.order_no, o.customer_name, o.start_date, o.end_date, o.status,
           o.amount, o.deposit_due, o.deposit_due_date, o.balance_due_date,
           COALESCE((SELECT SUM(amount) FROM payments p WHERE p.order_id = o.id),0) AS received
    FROM orders o
    WHERE o.status NOT IN ('cancelled','inquiry')
    ORDER BY o.start_date`).all();
  return rows.map(r => {
    const outstanding = r.amount - r.received;
    // 到期日：尾款到期日優先，沒填就用出發日（實務上出發前要收齊）
    const due = r.balance_due_date || r.start_date;
    const overdue = outstanding > 0 && due && due < asOf;
    const days = overdue ? Math.round((Date.parse(asOf) - Date.parse(due)) / 86400000) : 0;
    // 訂金單獨看：訂金逾期是最早的成交風險訊號
    const depositShort = Math.max(0, r.deposit_due - r.received);
    const depositOverdue = depositShort > 0 && r.deposit_due_date && r.deposit_due_date < asOf;
    return { ...r, outstanding, due_date: due, overdue, overdue_days: days,
      bucket: !overdue ? '未到期' : days <= 30 ? '1-30 天' : days <= 60 ? '31-60 天' : days <= 90 ? '61-90 天' : '90 天以上',
      deposit_short: depositShort, deposit_overdue: depositOverdue };
  }).filter(r => r.outstanding !== 0);
}

// ---- 應付帳款 ----
function payables(asOf) {
  return db.prepare(`
    SELECT c.*, v.name AS vendor_name,
           COALESCE(o.order_no, t.tour_code, '') AS ref_no,
           COALESCE(o.customer_name, t.name, '') AS ref_name
    FROM costs c
    LEFT JOIN vendors v ON v.id = c.vendor_id
    LEFT JOIN orders o ON o.id = c.order_id
    LEFT JOIN tours t ON t.id = c.tour_id
    WHERE c.paid = 0 AND c.amount <> 0
    ORDER BY CASE WHEN c.due_date = '' THEN 1 ELSE 0 END, c.due_date, c.id`).all()
    .map(c => ({ ...c, overdue: !!(c.due_date && c.due_date < asOf) }));
}

module.exports = { orderPL, tourPL, breakeven, monthlyPL, monthlyCash, vatEstimate, receivables, payables, costLines, dispatchCost };
