// 派車單：建立、衝突與法遵預檢、發送司機、現場回報
const express = require('express');
const { db, audit, nextSerial, today, weekRange, minutesBetween } = require('../db');
const { requireStaff, requireAny } = require('../auth');
const scheduling = require('../scheduling');
const flights = require('../flights');
const hos = require('../hos');
const expiry = require('../expiry');
const notify = require('../notify');

const router = express.Router();

const FIELDS = ['order_id', 'tour_id', 'title', 'start_at', 'end_at', 'vehicle_id', 'driver_id', 'guide_id',
  'pax', 'place_from', 'place_to', 'pickup_note', 'status',
  // actual_time 與 flight_status 不在這裡寫：延誤要連帶推移時間與重跑衝突檢查，
  // 一律走 POST /dispatches/:id/flight，才不會出現「填了實際時間但車沒移」的半套狀態
  'flight_no', 'flight_dir', 'terminal', 'sched_time',
  'pickup_point', 'dropoff_point', 'meet_sign',
  'odo_start', 'odo_end', 'driver_fee', 'toll', 'parking', 'fuel', 'other_cost', 'other_cost_note', 'note'];
const NUMS = ['pax', 'odo_start', 'odo_end', 'driver_fee', 'toll', 'parking', 'fuel', 'other_cost'];
const IDS = ['order_id', 'tour_id', 'vehicle_id', 'driver_id', 'guide_id'];

// 時間輸入接受 'YYYY-MM-DDTHH:MM'（HTML datetime-local）與 'YYYY-MM-DD HH:MM' 兩種寫法
function normStamp(v) {
  const s = String(v || '').trim().replace('T', ' ');
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) ? s.slice(0, 16) : '';
}

function pick(b) {
  const o = {};
  for (const f of FIELDS) {
    if (b[f] === undefined) continue;
    if (IDS.includes(f)) o[f] = (b[f] === '' || b[f] === null) ? null : (Number(b[f]) || null);
    else if (NUMS.includes(f)) o[f] = Number(b[f]) || 0;
    else if (['start_at', 'end_at', 'sched_time', 'actual_time'].includes(f)) o[f] = normStamp(b[f]);
    else o[f] = String(b[f]).trim();
  }
  if (o.start_at) o.dispatch_date = o.start_at.slice(0, 10);
  return o;
}

// 一張派車安排的完整檢查：時間重疊、周轉緩衝、座位、證照、工時。
// 全部集中在這裡，畫面上按「檢查」跟按「儲存」看到的結論才會一致。
function fullCheck(d, excludeId) {
  const issues = [];
  issues.push(...scheduling.checkDispatch({ ...d, id: excludeId }));
  const seat = scheduling.checkSeats(d.vehicle_id, d.pax);
  if (seat) issues.push(seat);
  issues.push(...expiry.blockersFor({ vehicleId: d.vehicle_id, driverId: d.driver_id, onDate: (d.start_at || '').slice(0, 10) }));
  issues.push(...hos.preview({ driverId: d.driver_id, start_at: d.start_at, end_at: d.end_at, excludeId }));
  return issues;
}

router.post('/dispatches/check', requireStaff('dispatches'), (req, res) => {
  const b = req.body || {};
  const d = {
    vehicle_id: Number(b.vehicle_id) || null, driver_id: Number(b.driver_id) || null,
    guide_id: Number(b.guide_id) || null, pax: Number(b.pax) || 0,
    start_at: normStamp(b.start_at), end_at: normStamp(b.end_at)
  };
  const issues = fullCheck(d, Number(b.id) || 0);
  res.json({
    issues,
    conflicts: issues.filter(i => i.level === 'conflict').length,
    warnings: issues.filter(i => i.level !== 'conflict').length
  });
});

// ---- 清單 ----
router.get('/dispatches', requireStaff('dispatches'), (req, res) => {
  const where = [], args = [];
  const { from, to, status, vehicle_id, driver_id, order_id, tour_id, q } = req.query;
  if (from) { where.push('d.dispatch_date >= ?'); args.push(from); }
  if (to) { where.push('d.dispatch_date <= ?'); args.push(to); }
  if (status) { where.push('d.status = ?'); args.push(status); }
  if (vehicle_id) { where.push('d.vehicle_id = ?'); args.push(vehicle_id); }
  if (driver_id) { where.push('d.driver_id = ?'); args.push(driver_id); }
  if (order_id) { where.push('d.order_id = ?'); args.push(order_id); }
  if (tour_id) { where.push('d.tour_id = ?'); args.push(tour_id); }
  if (q) { where.push('(d.dispatch_no LIKE ? OR d.title LIKE ? OR d.place_from LIKE ? OR d.place_to LIKE ?)'); for (let i = 0; i < 4; i++) args.push(`%${q}%`); }
  res.json(db.prepare(`
    SELECT d.*, v.plate, v.vtype, v.seats, dr.name AS driver_name, dr.phone AS driver_phone, dr.line_uid AS driver_line,
           g.name AS guide_name, o.order_no, o.customer_name, t.tour_code,
           (SELECT COUNT(*) FROM dispatch_legs l WHERE l.dispatch_id = d.id) AS leg_count
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN drivers g ON g.id = d.guide_id
    LEFT JOIN orders o ON o.id = d.order_id
    LEFT JOIN tours t ON t.id = d.tour_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY d.start_at DESC LIMIT 500`).all(...args));
});

router.get('/dispatches/:id', requireStaff('dispatches'), (req, res) => {
  const d = db.prepare(`
    SELECT d.*, v.plate, v.vtype, v.seats, dr.name AS driver_name, dr.phone AS driver_phone, dr.line_uid AS driver_line,
           g.name AS guide_name, o.order_no, o.customer_name, o.contact, t.tour_code
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN drivers g ON g.id = d.guide_id
    LEFT JOIN orders o ON o.id = d.order_id
    LEFT JOIN tours t ON t.id = d.tour_id
    WHERE d.id = ?`).get(req.params.id);
  if (!d) return res.status(404).json({ error: '找不到這張派車單' });
  res.json({
    ...d,
    legs: db.prepare('SELECT * FROM dispatch_legs WHERE dispatch_id = ? ORDER BY seq, start_at').all(d.id),
    issues: fullCheck(d, d.id),
    total_cost: d.driver_fee + d.toll + d.parking + d.fuel + d.other_cost,
    duration_min: minutesBetween(d.start_at, d.end_at)
  });
});

router.post('/dispatches', requireStaff('dispatches'), (req, res) => {
  const data = pick(req.body || {});
  if (!data.start_at || !data.end_at) return res.status(400).json({ error: '出車與收車時間必填' });
  if (data.end_at <= data.start_at) return res.status(400).json({ error: '收車時間必須晚於出車時間' });
  const issues = fullCheck(data, 0);
  const hard = issues.filter(i => i.level === 'conflict');
  // 硬衝突要人明確地按「仍要排入」才過，且會留在稽核軌跡上 ——
  // 有時候真的得硬排（車主自己開、臨時換車），但不能是不小心排進去的。
  if (hard.length && !req.body.force) {
    return res.status(409).json({ error: '這張派車與現有安排衝突', issues, need_force: true });
  }
  data.dispatch_no = nextSerial('DP', data.dispatch_date || today());
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO dispatches(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  audit('staff', req.user.id, req.user.name,
    `建立派車單 ${data.dispatch_no}` + (hard.length ? `（已知悉並強制排入 ${hard.length} 項衝突）` : ''));
  res.json({ ...db.prepare('SELECT * FROM dispatches WHERE id = ?').get(info.lastInsertRowid), issues });
});

router.put('/dispatches/:id', requireStaff('dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張派車單' });
  const data = pick(req.body || {});
  const merged = { ...cur, ...data };
  if (merged.end_at <= merged.start_at) return res.status(400).json({ error: '收車時間必須晚於出車時間' });
  const issues = fullCheck(merged, cur.id);
  const hard = issues.filter(i => i.level === 'conflict');
  if (hard.length && !req.body.force) {
    return res.status(409).json({ error: '這張派車與現有安排衝突', issues, need_force: true });
  }
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE dispatches SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  audit('staff', req.user.id, req.user.name, `修改派車單 ${cur.dispatch_no}`);
  res.json({ ...db.prepare('SELECT * FROM dispatches WHERE id = ?').get(cur.id), issues });
});

router.delete('/dispatches/:id', requireStaff('dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張派車單' });
  db.prepare("UPDATE dispatches SET status = 'cancelled' WHERE id = ?").run(cur.id);
  audit('staff', req.user.id, req.user.name, `取消派車單 ${cur.dispatch_no}`);
  res.json({ ok: true });
});

// ---- 駕駛分段 ----
// 分段是工時法遵的資料來源：把休息明確排進去，才證明得了連續駕車沒有超過 4 小時。
router.put('/dispatches/:id/legs', requireStaff('dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張派車單' });
  const legs = Array.isArray(req.body && req.body.legs) ? req.body.legs : [];
  const clean = legs.map((l, i) => ({
    seq: i + 1,
    start_at: normStamp(l.start_at), end_at: normStamp(l.end_at),
    place_from: String(l.place_from || '').trim(), place_to: String(l.place_to || '').trim(),
    is_driving: Number(l.is_driving) ? 1 : 0, note: String(l.note || '').trim()
  })).filter(l => l.start_at && l.end_at);
  for (const l of clean) {
    if (l.end_at <= l.start_at) return res.status(400).json({ error: `第 ${l.seq} 段的結束時間必須晚於開始時間` });
    if (l.start_at < cur.start_at || l.end_at > cur.end_at) {
      return res.status(400).json({ error: `第 ${l.seq} 段超出派車單的 ${cur.start_at} ~ ${cur.end_at} 範圍` });
    }
  }
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM dispatch_legs WHERE dispatch_id = ?').run(cur.id);
    const ins = db.prepare(`INSERT INTO dispatch_legs(dispatch_id,seq,start_at,end_at,place_from,place_to,is_driving,note)
                            VALUES(?,?,?,?,?,?,?,?)`);
    clean.forEach(l => ins.run(cur.id, l.seq, l.start_at, l.end_at, l.place_from, l.place_to, l.is_driving, l.note));
  });
  tx();
  audit('staff', req.user.id, req.user.name, `更新派車單 ${cur.dispatch_no} 的駕駛分段（${clean.length} 段）`);
  res.json({
    legs: db.prepare('SELECT * FROM dispatch_legs WHERE dispatch_id = ? ORDER BY seq').all(cur.id),
    hos: hos.checkDriver(cur.driver_id, cur.start_at.slice(0, 10), cur.end_at.slice(0, 10))
  });
});

// 自動排休息：把整段行程按「連續駕車上限」切開，中間插入法定休息。
// 調度員手動拆很煩，這支給一個符合規定的起始版本，再自己微調。
router.post('/dispatches/:id/auto-legs', requireStaff('dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張派車單' });
  const L = hos.limits();
  const legs = [];
  let t = cur.start_at, seq = 1;
  const { addMinutes } = require('../db');
  while (t < cur.end_at) {
    const driveEnd = addMinutes(t, L.continuousMax);
    const end = driveEnd < cur.end_at ? driveEnd : cur.end_at;
    legs.push({ seq: seq++, start_at: t, end_at: end, is_driving: 1, place_from: '', place_to: '', note: '駕駛' });
    if (end >= cur.end_at) break;
    const restEnd = addMinutes(end, L.breakMin);
    const rEnd = restEnd < cur.end_at ? restEnd : cur.end_at;
    legs.push({ seq: seq++, start_at: end, end_at: rEnd, is_driving: 0, place_from: '', place_to: '', note: '休息' });
    if (rEnd >= cur.end_at) break;
    t = rEnd;
  }
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM dispatch_legs WHERE dispatch_id = ?').run(cur.id);
    const ins = db.prepare(`INSERT INTO dispatch_legs(dispatch_id,seq,start_at,end_at,place_from,place_to,is_driving,note)
                            VALUES(?,?,?,?,?,?,?,?)`);
    legs.forEach(l => ins.run(cur.id, l.seq, l.start_at, l.end_at, '', '', l.is_driving, l.note));
  });
  tx();
  res.json({ legs: db.prepare('SELECT * FROM dispatch_legs WHERE dispatch_id = ? ORDER BY seq').all(cur.id) });
});

// ---- 發送派車單給司機 ----
router.get('/dispatches/:id/text', requireStaff('dispatches'), (req, res) => {
  const r = notify.dispatchText(req.params.id);
  if (!r) return res.status(404).json({ error: '找不到這張派車單' });
  res.json({ text: r.text, line_enabled: notify.enabled() });
});

router.post('/dispatches/:id/send', requireStaff('dispatches'), async (req, res) => {
  const r = notify.dispatchText(req.params.id);
  if (!r) return res.status(404).json({ error: '找不到這張派車單' });
  const d = r.dispatch;
  if (!d.driver_id) return res.status(400).json({ error: '還沒指派司機，無法發送派車單' });
  const dr = db.prepare('SELECT * FROM drivers WHERE id = ?').get(d.driver_id);
  const out = await notify.send({
    targetType: 'driver', targetId: dr.id, targetName: dr.name, lineUid: dr.line_uid,
    title: '派車單', body: req.body && req.body.text ? String(req.body.text) : r.text,
    orderId: d.order_id, dispatchId: d.id
  });
  const { nowStamp } = require('../db');
  db.prepare("UPDATE dispatches SET status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END, sent_at = ? WHERE id = ?")
    .run(nowStamp(), d.id);
  audit('staff', req.user.id, req.user.name, `發送派車單 ${d.dispatch_no} 給 ${dr.name}（${out.status}）`);
  res.json(out);
});

// 司機回報：接單、出發、完成（含里程與代墊）
router.post('/dispatches/:id/status', requireStaff('dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張派車單' });
  const s = String((req.body || {}).status || '').trim();
  const allowed = ['draft', 'sent', 'accepted', 'ongoing', 'done', 'cancelled'];
  if (!allowed.includes(s)) return res.status(400).json({ error: '狀態不正確' });
  const { nowStamp } = require('../db');
  const extra = s === 'accepted' ? ', accepted_at = ?' : '';
  db.prepare(`UPDATE dispatches SET status = ?${extra} WHERE id = ?`)
    .run(...(s === 'accepted' ? [s, nowStamp(), cur.id] : [s, cur.id]));
  audit('staff', req.user.id, req.user.name, `派車單 ${cur.dispatch_no} 狀態改為 ${s}`);
  res.json(db.prepare('SELECT * FROM dispatches WHERE id = ?').get(cur.id));
});

// ---- 接送機：航班延誤 ----
//
// 接機的出車時間是飛機決定的。延誤時把實際時間填進來，這張派車單（含駕駛分段）
// 一起往後移，並馬上重跑一次衝突檢查 —— 移完之後撞到誰，當下就要知道。
// 後面那幾張單子不自動搬：那是別的旅客約好的時間，系統擅自改掉，
// 車不會出現在原本說好的地方，比撞單更嚴重。所以只列出來讓調度員決定。
router.post('/dispatches/:id/flight', requireAny('flights', 'dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這張派車單' });
  if (!cur.flight_no) return res.status(400).json({ error: '這張派車單沒有填航班編號，不是接送機任務' });
  const b = req.body || {};
  const actual = normStamp(b.actual_time);
  if (b.actual_time && !actual) return res.status(400).json({ error: '實際時間格式不正確' });
  if (actual && !cur.sched_time) return res.status(400).json({ error: '請先填寫航班表定時間，才算得出延誤多久' });
  const r = flights.applyActual(cur.id, {
    actualTime: actual,
    status: String(b.flight_status || '').trim(),
    shift: b.shift === undefined ? true : !!b.shift
  });
  audit('staff', req.user.id, req.user.name,
    `更新 ${cur.dispatch_no} 航班 ${cur.flight_no} 實際時間 ${actual || '（清除）'}：${r.delta_text}`);
  res.json(r);
});

// 航班看板：今天要接送的每一班，表定、實際、延誤多久
router.get('/flights', requireAny('flights', 'dispatches'), (req, res) => {
  const { shiftDate } = require('../db');
  const from = req.query.from || today();
  const to = req.query.to || shiftDate(from, Number(req.query.days || 1) - 1);
  res.json(flights.flightsOn(from, to, req.query.q));
});

// ---- 看板 ----
router.get('/board', requireStaff('board'), (req, res) => {
  const start = req.query.start || today();
  const days = Math.min(31, Math.max(1, Number(req.query.days) || 7));
  const { shiftDate } = require('../db');
  const end = shiftDate(start, days - 1);
  res.json({ ...scheduling.board({ start, end, resource: req.query.resource === 'driver' ? 'driver' : 'vehicle' }), days });
});

// 這一週還沒派車的訂單：看板旁邊的待辦籃
router.get('/board/pending', requireStaff('board'), (req, res) => {
  const start = req.query.start || today();
  const { shiftDate } = require('../db');
  const end = shiftDate(start, (Number(req.query.days) || 7) - 1);
  res.json(db.prepare(`
    SELECT o.id, o.order_no, o.customer_name, o.otype, o.start_date, o.end_date, o.status,
           o.pax_adult + o.pax_child + o.pax_infant AS pax, p.vehicle_type
    FROM orders o LEFT JOIN products p ON p.id = o.product_id
    WHERE o.status IN ('confirmed','ongoing')
      AND o.start_date <= ? AND COALESCE(NULLIF(o.end_date,''), o.start_date) >= ?
      AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE d.order_id = o.id AND d.status <> 'cancelled')
    ORDER BY o.start_date`).all(end, start));
});

module.exports = router;
