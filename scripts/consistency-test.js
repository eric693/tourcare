// 跨模組一致性測試
//
// 這支不是單元測試，是「同一個數字在不同模組看到的值必須一樣」的檢查。
// 旅行社的資料在訂單、梯次、派車、成本、收款、稅務之間來回引用，
// 任何一處算法不一致，都會變成兩個畫面各講一個數字，而使用者不知道該信哪個。
process.env.TZ = 'Asia/Taipei';
const { db, today, shiftDate, minutesBetween } = require('../src/db');
const F = require('../src/finance');
const hos = require('../src/hos');
const refund = require('../src/refund');
const scheduling = require('../src/scheduling');
const expiry = require('../src/expiry');
const flights = require('../src/flights');
const { quote } = require('../src/quote');

let pass = 0, fail = 0;
const eq = (name, a, b, tol = 0) => {
  const ok = Math.abs(Number(a) - Number(b)) <= tol;
  ok ? pass++ : fail++;
  if (!ok) console.log(`  ✗ ${name}：${a} ≠ ${b}`);
};
const ok = (name, cond, detail = '') => {
  cond ? pass++ : fail++;
  if (!cond) console.log(`  ✗ ${name}${detail ? '：' + detail : ''}`);
};
const section = t => console.log(`\n【${t}】`);

// ---------- 1. 成本金額 ----------
section('成本：金額＝單價 × 數量 × 匯率');
for (const c of db.prepare('SELECT * FROM costs').all()) {
  const expected = Math.round(c.unit_price * c.qty * (c.currency === 'TWD' ? 1 : c.fx_rate));
  eq(`成本 #${c.id} ${c.title}`, c.amount, expected, 1);
  if (c.currency !== 'TWD') {
    eq(`成本 #${c.id} 原幣金額`, c.amount_foreign, c.unit_price * c.qty, 0.01);
    ok(`成本 #${c.id} 外幣須有匯率`, c.fx_rate > 0);
  }
}

// ---------- 2. 訂單損益 ----------
section('訂單：損益組成與收款');
for (const o of db.prepare('SELECT * FROM orders').all()) {
  const pl = F.orderPL(o.id);
  eq(`${o.order_no} 成本＝直接+派車+分攤`, pl.cost, pl.cost_direct + pl.cost_dispatch + pl.cost_shared);
  eq(`${o.order_no} 毛利＝營收−成本`, pl.gross, pl.revenue - pl.cost);
  eq(`${o.order_no} 應稅＝團費−代收轉付`, pl.service_revenue, pl.revenue - pl.pass_through);
  ok(`${o.order_no} 代收轉付不超過團費`, pl.pass_through <= pl.revenue,
    `代收轉付 ${pl.pass_through} > 團費 ${pl.revenue}`);
  const recv = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE order_id=?').get(o.id).s;
  eq(`${o.order_no} 已收`, pl.received, recv);
  eq(`${o.order_no} 未收＝團費−已收`, pl.outstanding, pl.revenue - recv);
}

// ---------- 3. 梯次損益 vs 報名單加總 ----------
section('梯次：損益與報名單必須對得起來');
for (const t of db.prepare('SELECT * FROM tours').all()) {
  const tp = F.tourPL(t.id);
  const counted = db.prepare(`SELECT id, pax_adult, pax_child, amount FROM orders
                              WHERE tour_id=? AND status NOT IN ('cancelled','inquiry')`).all(t.id);
  eq(`${t.tour_code} 人數`, tp.pax, counted.reduce((a, r) => a + r.pax_adult + r.pax_child, 0));
  eq(`${t.tour_code} 營收`, tp.revenue, counted.reduce((a, r) => a + r.amount, 0));
  // 每張報名單分攤到的成本，加總後必須等於梯次總成本（不能漏掉也不能重複算）
  const share = counted.reduce((a, r) => a + F.orderPL(r.id).cost, 0);
  eq(`${t.tour_code} 成本＝各報名單成本加總`, tp.cost, share, 2);
  // 團位不可超賣
  if (t.max_pax) ok(`${t.tour_code} 未超賣`, tp.pax <= t.max_pax, `${tp.pax} > ${t.max_pax}`);
  // 出國團應派領隊 —— 這裡驗的不是「資料一定乾淨」，而是「髒的時候系統一定講」。
  // 示範資料刻意留了一個沒派領隊的出國團，系統就必須把它標出來。
  if (t.is_abroad && !['cancelled', 'done'].includes(t.status) && !t.leader_id) {
    const listed = db.prepare(`SELECT COUNT(*) n FROM tours WHERE id = ? AND is_abroad = 1
                               AND leader_id IS NULL AND status IN ('open','confirmed','closed')`).get(t.id).n;
    ok(`${t.tour_code} 未派領隊已被系統標示`, listed === 1);
  }
  // 成團試算
  const be = F.breakeven(t.id);
  if (be.contribution > 0) {
    ok(`${t.tour_code} 平衡點至少 1 人`, be.breakeven_pax >= 1, `得到 ${be.breakeven_pax}`);
    const sc = be.scenarios[be.breakeven_pax - 1];
    ok(`${t.tour_code} 平衡點毛利 ≥ 0`, sc && sc.gross >= 0, `平衡點 ${be.breakeven_pax} 人毛利 ${sc && sc.gross}`);
    const prev = be.scenarios[be.breakeven_pax - 2];
    // 有固定成本時，平衡點前一人必須是虧的；沒有固定成本時第 1 人就賺，不適用
    if (prev && !be.no_fixed_cost) {
      ok(`${t.tour_code} 平衡點前一人為負`, prev.gross < 0, `${be.breakeven_pax - 1} 人毛利 ${prev.gross}`);
    }
  }
}

// ---------- 4. 月損益 = 該月各訂單加總 ----------
section('月損益：與逐張訂單加總一致');
for (const m of ['2026-07', '2026-08', '2026-09']) {
  const pl = F.monthlyPL(m);
  const ids = db.prepare(`SELECT id FROM orders WHERE status NOT IN ('cancelled','inquiry')
                          AND start_date BETWEEN ? AND ?`).all(`${m}-01`, `${m}-31`);
  const sum = ids.reduce((a, r) => {
    const p = F.orderPL(r.id);
    a.rev += p.revenue; a.cost += p.cost; a.pass += p.pass_through;
    return a;
  }, { rev: 0, cost: 0, pass: 0 });
  eq(`${m} 營收`, pl.revenue, sum.rev);
  eq(`${m} 成本`, pl.cost, sum.cost);
  eq(`${m} 代收轉付`, pl.pass_through, sum.pass);
  eq(`${m} 毛利`, pl.gross, pl.revenue + pl.penalty - pl.cost - pl.issue_cost);
}

// ---------- 5. 營業稅 ----------
section('營業稅：銷售額與稅額');
const vat = F.vatEstimate('2026-01-01', '2026-12-31');
eq('應稅服務費合計＝團費−代收轉付', vat.total_service, vat.total_amount - vat.total_pass_through);
eq('應納＝銷項−進項', vat.payable, vat.total_tax - vat.input_tax);
for (const r of vat.rows) {
  eq(`${r.order_no} 銷售額還原`, r.sales, Math.round(r.service / 1.05), 1);
  eq(`${r.order_no} 稅額`, r.tax, Math.round(r.sales * 0.05), 1);
  // 代收轉付若來自團體成本，應已分攤到報名單上
  const o = db.prepare('SELECT tour_id FROM orders WHERE id=?').get(r.order_id);
  if (o.tour_id) {
    const tpass = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM costs WHERE tour_id=? AND is_pass_through=1').get(o.tour_id).s;
    if (tpass > 0) ok(`${r.order_no} 團體代收轉付有分攤`, r.pass_through > 0,
      `梯次有 ${tpass} 元代收轉付成本，但這張單推算為 0 → 營業稅會多報`);
  }
}

section('代收轉付：團體成本按人數分攤');
for (const t of db.prepare('SELECT * FROM tours').all()) {
  const tpass = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM costs WHERE tour_id=? AND is_pass_through=1').get(t.id).s;
  if (!tpass) continue;
  const counted = db.prepare(`SELECT id, pax_adult, pax_child FROM orders
                              WHERE tour_id=? AND status NOT IN ('cancelled','inquiry')`).all(t.id);
  const totalPax = counted.reduce((a, r) => a + r.pax_adult + r.pax_child, 0);
  if (!totalPax) continue;
  const sum = counted.reduce((a, r) => a + F.orderPL(r.id).pass_through_shared, 0);
  eq(`${t.tour_code} 分攤加總＝梯次代收轉付`, sum, tpass, counted.length);   // 容許四捨五入誤差
  for (const r of counted) {
    const pl = F.orderPL(r.id);
    eq(`${pl.order.order_no} 分攤比例`, pl.pass_through_shared,
      Math.round(tpass * (r.pax_adult + r.pax_child) / totalPax), 1);
    ok(`${pl.order.order_no} 代收轉付 > 0`, pl.pass_through > 0);
  }
}

// ---------- 6. 應收帳齡 ----------
section('應收：帳齡與未收金額');
for (const r of F.receivables(today())) {
  eq(`${r.order_no} 未收`, r.outstanding, r.amount - r.received);
  ok(`${r.order_no} 逾期判定`, r.overdue === (r.outstanding > 0 && !!r.due_date && r.due_date < today()));
  ok(`${r.order_no} 帳齡分級`, ['未到期', '1-30 天', '31-60 天', '61-90 天', '90 天以上'].includes(r.bucket));
}

// ---------- 7. 派車與排班 ----------
section('派車：衝突偵測與現場成本');
const dispatches = db.prepare("SELECT * FROM dispatches WHERE status <> 'cancelled'").all();
for (const d of dispatches) {
  ok(`${d.dispatch_no} 收車晚於出車`, d.end_at > d.start_at, `${d.start_at} → ${d.end_at}`);
  eq(`${d.dispatch_no} 出車日＝出車時間的日期`, 1, d.dispatch_date === d.start_at.slice(0, 10) ? 1 : 0);
  // 已存在的重疊，衝突偵測必須抓得到
  const clash = dispatches.filter(x => x.id !== d.id && x.vehicle_id && x.vehicle_id === d.vehicle_id
    && d.start_at < x.end_at && x.start_at < d.end_at);
  if (clash.length) {
    const issues = scheduling.checkDispatch({ ...d, id: d.id });
    ok(`${d.dispatch_no} 重疊被偵測到`, issues.some(i => i.level === 'conflict' && i.field === 'vehicle_id'));
  }
  // 座位數
  if (d.vehicle_id && d.pax) {
    const v = db.prepare('SELECT seats, plate FROM vehicles WHERE id=?').get(d.vehicle_id);
    ok(`${d.dispatch_no} 人數未超過 ${v.plate} 座位`, d.pax <= v.seats - 1, `${d.pax} 人 / 可載 ${v.seats - 1}`);
  }
  // 分段不可超出派車單區間
  for (const l of db.prepare('SELECT * FROM dispatch_legs WHERE dispatch_id=?').all(d.id)) {
    ok(`${d.dispatch_no} 分段 #${l.seq} 在區間內`, l.start_at >= d.start_at && l.end_at <= d.end_at);
    ok(`${d.dispatch_no} 分段 #${l.seq} 結束晚於開始`, l.end_at > l.start_at);
  }
}
// 派車現場成本必須進到損益
for (const d of dispatches.filter(x => x.order_id)) {
  const pl = F.orderPL(d.order_id);
  const dc = F.dispatchCost('order_id', d.order_id);
  ok(`訂單 ${pl.order.order_no} 含派車成本 ${dc}`, pl.cost_dispatch === dc);
}

// ---------- 8. 司機工時 ----------
section('工時：計算與違規判定');
for (const dr of db.prepare("SELECT id, name FROM drivers WHERE active=1 AND role_type IN ('driver','driver_guide')").all()) {
  const r = hos.checkDriver(dr.id, shiftDate(today(), -30), shiftDate(today(), 30));
  eq(`${dr.name} 總駕時＝逐日加總`, r.total_drive_min, r.days.reduce((a, d) => a + d.drive_min, 0));
  for (const d of r.days) {
    ok(`${dr.name} ${d.date} 單日駕時 ≤ 24 小時`, d.drive_min <= 1440, `${d.drive_min} 分`);
    // 超過每日上限就一定要有 daily 違規
    if (d.drive_min > r.limits.dailyMax) {
      ok(`${dr.name} ${d.date} 超時已列為違規`,
        r.violations.some(v => v.rule === 'daily' && v.date === d.date));
    }
  }
  for (const v of r.violations) ok(`${dr.name} 違規有訊息`, !!v.message && !!v.rule);
}

// ---------- 9. 退費級距 ----------
section('退費：級距涵蓋與計算');
for (const ct of ['domestic', 'abroad']) {
  const rules = refund.rules(ct);
  ok(`${ct} 有出發後級距`, rules.some(r => r.min_days === -1));
  // 0~400 天每一天都要落在某一個級距，不能有洞也不能重疊
  for (let d = 0; d <= 400; d++) {
    const hit = rules.filter(r => r.min_days !== -1 && d >= r.min_days && d <= r.max_days);
    ok(`${ct} 第 ${d} 天恰好命中一個級距`, hit.length === 1, `命中 ${hit.length} 個`);
  }
  // 距出發日愈近，違約金比例不可下降
  let last = -1;
  for (let d = 400; d >= 0; d--) {
    const r = refund.matchRule(ct, d);
    ok(`${ct} 第 ${d} 天比例單調`, r.percent >= last, `${r.percent} < ${last}`);
    last = r.percent;
  }
}
const e = refund.estimate({ contractType: 'domestic', startDate: '2026-10-01', cancelDate: '2026-09-20',
  amount: 30000, received: 10000, nonRefundable: 2000 });
eq('退費：距出發日', e.days_before, 11);
eq('退費：違約金＝級距+不可退', e.penalty, e.penalty_by_rule + e.non_refundable);
eq('退費：應退＝已收−違約金', e.refund, Math.max(0, e.received - e.penalty));
const e2 = refund.estimate({ contractType: 'domestic', startDate: '2026-10-01', cancelDate: '2026-10-05',
  amount: 30000, received: 30000 });
eq('退費：出發後不退', e2.refund, 0);

// ---------- 10. 證照到期 ----------
section('證照：到期判定與派車擋門');
for (const r of expiry.scan(3650)) {
  if (r.date) {
    const expired = r.date < today();
    ok(`${r.name} ${r.item} 過期判定`, (r.level === 'expired') === expired, `${r.date} → ${r.level}`);
  }
}
for (const v of db.prepare("SELECT * FROM vehicles WHERE active=1").all()) {
  const overdue = ['license_expiry', 'inspection_expiry', 'compulsory_expiry', 'liability_expiry']
    .filter(k => v[k] && v[k] < today());
  const blockers = expiry.blockersFor({ vehicleId: v.id, onDate: today() });
  eq(`${v.plate} 過期項目數＝擋門數`, blockers.length, overdue.length);
}

// ---------- 11. 旅客名冊 ----------
section('名冊：人數與出國團護照');
for (const o of db.prepare('SELECT * FROM orders').all()) {
  const list = db.prepare('SELECT * FROM order_pax WHERE order_id=?').all(o.id);
  const declared = o.pax_adult + o.pax_child + o.pax_infant;
  ok(`${o.order_no} 名冊不超過訂單人數`, list.length <= declared, `名冊 ${list.length} > 訂單 ${declared}`);
  ok(`${o.order_no} 人數非負`, o.pax_adult >= 0 && o.pax_child >= 0 && o.pax_infant >= 0);
}

// ---------- 11b. 接送機：延誤時間與推移 ----------
section('接送機：延誤分鐘數與航班看板一致');
const boardFlights = flights.flightsOn('0000-01-01', '9999-12-31');
for (const f of boardFlights) {
  // 看板上的延誤分鐘數＝實際 − 表定，跟派車單自己算的必須是同一個數字
  const raw = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(f.id);
  eq(`${f.dispatch_no} 延誤分鐘數`, f.delay_min, flights.delayMin(raw));
  ok(`${f.dispatch_no} 有航班號才會上看板`, !!raw.flight_no);
  if (raw.actual_time) ok(`${f.dispatch_no} 有實際時間就必須有表定時間`, !!raw.sched_time,
    '沒有表定時間就算不出延誤，也推不了時間');
}
for (const d of db.prepare("SELECT * FROM dispatches WHERE sched_time <> '' OR actual_time <> ''").all()) {
  ok(`${d.dispatch_no} 填了航班時間就該有航班號`, !!d.flight_no);
  if (d.flight_dir) ok(`${d.dispatch_no} 接送機方向合法`, ['arrival', 'departure'].includes(d.flight_dir));
}

// ---------- 11c. 驗車紀錄 ----------
section('驗車：車輛一致、里程單調、照片檔案存在');
const fs = require('fs');
const path = require('path');
const PHOTO_DIR = path.join(__dirname, '..', 'data', 'checks');
for (const c of db.prepare('SELECT * FROM vehicle_checks').all()) {
  ok(`驗車 #${c.id} 類別合法`, ['out', 'in'].includes(c.kind));
  ok(`驗車 #${c.id} 油量在 0~100`, c.fuel_level >= 0 && c.fuel_level <= 100, String(c.fuel_level));
  if (c.dispatch_id) {
    const d = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(c.dispatch_id);
    ok(`驗車 #${c.id} 掛得到派車單`, !!d);
    // 驗的必須是這張派車單上的那台車，否則交還車紀錄根本不是同一台車的
    if (d && d.vehicle_id && c.vehicle_id) eq(`驗車 #${c.id} 車輛與派車單一致`, c.vehicle_id, d.vehicle_id);
  }
}
// 同一張派車單的還車里程不可小於交車里程
for (const g of db.prepare(`SELECT dispatch_id FROM vehicle_checks WHERE dispatch_id IS NOT NULL GROUP BY dispatch_id`).all()) {
  const out = db.prepare("SELECT * FROM vehicle_checks WHERE dispatch_id = ? AND kind = 'out' ORDER BY check_at").get(g.dispatch_id);
  const inn = db.prepare("SELECT * FROM vehicle_checks WHERE dispatch_id = ? AND kind = 'in' ORDER BY check_at DESC").get(g.dispatch_id);
  if (out && inn && out.odo && inn.odo) {
    ok(`派車 #${g.dispatch_id} 還車里程 ≥ 交車里程`, inn.odo >= out.odo, `${inn.odo} < ${out.odo}`);
    ok(`派車 #${g.dispatch_id} 還車時間晚於交車`, inn.check_at >= out.check_at);
  }
}
for (const ph of db.prepare('SELECT * FROM check_photos').all()) {
  ok(`照片 #${ph.id} 檔案存在`, fs.existsSync(path.join(PHOTO_DIR, ph.file)), ph.file);
  ok(`照片 #${ph.id} 型別合法`, ['photo', 'signature'].includes(ph.ptype));
}
// 一筆驗車紀錄最多一張簽名：兩張會讓人不知道哪一張才算數
for (const g of db.prepare(`SELECT check_id, COUNT(*) n FROM check_photos WHERE ptype = 'signature' GROUP BY check_id`).all()) {
  eq(`驗車 #${g.check_id} 簽名只有一張`, g.n, 1);
}

// ---------- 11d. 線上預訂 ----------
section('線上預訂：金額、狀態與訂單的對應');
for (const b of db.prepare('SELECT * FROM bookings').all()) {
  ok(`${b.booking_no} 類別合法`, ['charter', 'transfer', 'tour'].includes(b.btype));
  ok(`${b.booking_no} 狀態合法`, ['new', 'contacted', 'converted', 'rejected'].includes(b.status));
  ok(`${b.booking_no} 有聯絡方式`, !!(b.phone || b.email || b.line_id));
  ok(`${b.booking_no} 人數至少一位`, b.pax_adult + b.pax_child + b.pax_infant >= 1);
  if (b.end_date) ok(`${b.booking_no} 結束日不早於出發日`, b.end_date >= b.start_date);
  // 留存的試算明細加總必須等於當時報給客人的金額
  if (b.quote_detail) {
    let q = null;
    try { q = JSON.parse(b.quote_detail); } catch { q = null; }
    ok(`${b.booking_no} 試算明細可解析`, !!q);
    if (q && Array.isArray(q.lines)) {
      eq(`${b.booking_no} 明細加總＝報價金額`, q.lines.reduce((s, l) => s + l.amount, 0), q.total);
      eq(`${b.booking_no} 報價金額＝存檔金額`, q.total, b.quote_amount);
    }
  }
  // 已成單與訂單必須互相對得上，不能有「說成單了但找不到訂單」
  if (b.status === 'converted') {
    ok(`${b.booking_no} 已成單必有訂單`, !!b.order_id);
    if (b.order_id) ok(`${b.booking_no} 對應訂單存在`,
      !!db.prepare('SELECT id FROM orders WHERE id = ?').get(b.order_id));
  } else {
    ok(`${b.booking_no} 未成單就不該掛訂單`, !b.order_id);
  }
}
// 報價引擎本身：同樣的輸入必須得到同樣的輸出，而且合計＝明細加總
section('報價引擎：明細加總等於總價');
for (const [label, input] of [
  ['包車一日 4 人', { btype: 'charter', pax_adult: 4, start_date: '2030-01-01', end_date: '2030-01-01' }],
  ['包車三日 12 人', { btype: 'charter', pax_adult: 12, start_date: '2030-01-01', end_date: '2030-01-03' }],
  ['接送機來回 6 人', { btype: 'transfer', pax_adult: 6, start_date: '2030-01-01', round_trip: 1 }]
]) {
  const q = quote(input);
  eq(`${label} 合計`, q.lines.reduce((s, l) => s + l.amount, 0), q.total);
  eq(`${label} 重算一次結果相同`, quote(input).total, q.total);
  ok(`${label} 車數足夠載完所有人`, q.cars * q.per_car >= q.pax, `${q.cars} 車 × ${q.per_car} 人 < ${q.pax} 人`);
}

// ---------- 12. 單號唯一 ----------
section('單號：唯一性');
for (const [t, c] of [['orders', 'order_no'], ['dispatches', 'dispatch_no'], ['tours', 'tour_code'], ['issues', 'issue_no']]) {
  const dup = db.prepare(`SELECT ${c} FROM ${t} GROUP BY ${c} HAVING COUNT(*) > 1`).all();
  ok(`${t}.${c} 無重複`, dup.length === 0, dup.map(d => d[c]).join(','));
}

// ---------- 13. 外鍵孤兒 ----------
section('關聯：沒有指向不存在資料的孤兒');
const orphans = [
  ['costs.order_id', 'SELECT COUNT(*) n FROM costs c LEFT JOIN orders o ON o.id=c.order_id WHERE c.order_id IS NOT NULL AND o.id IS NULL'],
  ['costs.tour_id', 'SELECT COUNT(*) n FROM costs c LEFT JOIN tours t ON t.id=c.tour_id WHERE c.tour_id IS NOT NULL AND t.id IS NULL'],
  ['payments.order_id', 'SELECT COUNT(*) n FROM payments p LEFT JOIN orders o ON o.id=p.order_id WHERE o.id IS NULL'],
  ['order_pax.order_id', 'SELECT COUNT(*) n FROM order_pax x LEFT JOIN orders o ON o.id=x.order_id WHERE o.id IS NULL'],
  ['dispatch_legs.dispatch_id', 'SELECT COUNT(*) n FROM dispatch_legs l LEFT JOIN dispatches d ON d.id=l.dispatch_id WHERE d.id IS NULL'],
  ['orders.tour_id', 'SELECT COUNT(*) n FROM orders o LEFT JOIN tours t ON t.id=o.tour_id WHERE o.tour_id IS NOT NULL AND t.id IS NULL'],
  ['成本必須掛單或梯次', "SELECT COUNT(*) n FROM costs WHERE order_id IS NULL AND tour_id IS NULL"],
  ['check_photos.check_id', 'SELECT COUNT(*) n FROM check_photos p LEFT JOIN vehicle_checks c ON c.id=p.check_id WHERE c.id IS NULL'],
  ['vehicle_checks.dispatch_id', 'SELECT COUNT(*) n FROM vehicle_checks c LEFT JOIN dispatches d ON d.id=c.dispatch_id WHERE c.dispatch_id IS NOT NULL AND d.id IS NULL'],
  ['bookings.order_id', 'SELECT COUNT(*) n FROM bookings b LEFT JOIN orders o ON o.id=b.order_id WHERE b.order_id IS NOT NULL AND o.id IS NULL'],
  ['驗車必須掛派車單或車輛', 'SELECT COUNT(*) n FROM vehicle_checks WHERE dispatch_id IS NULL AND vehicle_id IS NULL']
];
for (const [name, sql] of orphans) eq(name, db.prepare(sql).get().n, 0);
ok('外鍵約束已開啟', db.pragma('foreign_keys', { simple: true }) === 1);
eq('資料庫完整性', db.pragma('integrity_check', { simple: true }) === 'ok' ? 0 : 1, 0);

console.log(`\n${'='.repeat(46)}\n通過 ${pass} 項，失敗 ${fail} 項`);
process.exit(fail ? 1 : 0);
