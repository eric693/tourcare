// 接送機：航班延誤後的時間推移
//
// 接機的出車時間不是我們決定的，是飛機決定的。航班延誤兩小時，這張派車單要往後移，
// 而同一台車、同一位司機後面接的單子會不會因此撞在一起，得當下就知道。
//
// 這裡只自動移「這一張」派車單：後面那幾張是別的旅客的約定時間，
// 系統擅自改掉，旅客在原地等的車不會來，那比撞單更嚴重。
// 所以後面受影響的單子是「列出來給調度員決定」，不是自動搬走。
const { db, minutesBetween, addMinutes, fmtDuration } = require('./db');
const scheduling = require('./scheduling');

const DIR = { arrival: '接機', departure: '送機' };

// 延誤分鐘數：實際 − 表定。沒填其中一個就沒有延誤可言。
function delayMin(d) {
  if (!d || !d.sched_time || !d.actual_time) return 0;
  return minutesBetween(d.sched_time, d.actual_time);
}

// 這張派車單移動之後，同車／同司機還有哪些單子會受影響（含已經撞上的）
function affectedAfter(d, newStart, newEnd) {
  const rows = db.prepare(`
    SELECT d.id, d.dispatch_no, d.start_at, d.end_at, d.vehicle_id, d.driver_id,
           v.plate, dr.name AS driver_name, o.customer_name
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN orders o ON o.id = d.order_id
    WHERE d.id <> ? AND d.status <> 'cancelled' AND d.start_at >= ?
      AND (d.vehicle_id IS NOT NULL AND d.vehicle_id = ? OR d.driver_id IS NOT NULL AND d.driver_id = ?)
    ORDER BY d.start_at LIMIT 20`).all(d.id, d.start_at, d.vehicle_id, d.driver_id);
  // 移動後才會撞到的，跟本來就排在後面但還撞不到的，要分開講
  return rows.map(r => ({
    ...r,
    conflict: r.start_at < newEnd,
    gap_min: minutesBetween(newEnd, r.start_at)
  }));
}

// 套用實際時間。shift = true 時把派車單與駕駛分段一起往後（或往前）移。
function applyActual(dispatchId, { actualTime = '', status = '', shift = true } = {}) {
  const d = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(dispatchId);
  if (!d) return null;
  const after = { ...d, actual_time: actualTime, flight_status: status || d.flight_status };
  // 推移的基準是「上一次套用過的時間」，不是表定時間。
  // 延誤常常要回報好幾次（先說晚一小時、後來變兩小時），若每次都拿表定當基準，
  // 第二次就會在已經移過的時間上再加一次，車子愈推愈晚。
  // 清空實際時間（回報錯了要收回）時，反向推回表定。
  const base = d.actual_time || d.sched_time;
  let delta = 0;
  if (shift && d.sched_time) {
    if (actualTime) delta = minutesBetween(base, actualTime);
    else if (d.actual_time) delta = minutesBetween(d.actual_time, d.sched_time);
  }
  const newStart = delta ? addMinutes(d.start_at, delta) : d.start_at;
  const newEnd = delta ? addMinutes(d.end_at, delta) : d.end_at;

  const legs = db.prepare('SELECT * FROM dispatch_legs WHERE dispatch_id = ? ORDER BY seq').all(d.id);
  const tx = db.transaction(() => {
    db.prepare(`UPDATE dispatches SET actual_time = ?, flight_status = ?, start_at = ?, end_at = ?, dispatch_date = ?
                WHERE id = ?`)
      .run(actualTime, after.flight_status, newStart, newEnd, newStart.slice(0, 10), d.id);
    if (delta) {
      const up = db.prepare('UPDATE dispatch_legs SET start_at = ?, end_at = ? WHERE id = ?');
      legs.forEach(l => up.run(addMinutes(l.start_at, delta), addMinutes(l.end_at, delta), l.id));
    }
  });
  tx();

  const moved = db.prepare('SELECT * FROM dispatches WHERE id = ?').get(d.id);
  return {
    dispatch: moved,
    delta_min: delta,
    delta_text: delta ? `${delta > 0 ? '延後' : '提前'} ${fmtDuration(Math.abs(delta))}` : '時間未變動',
    legs_shifted: delta ? legs.length : 0,
    // 移動後重跑一次完整檢查：新的時段可能跟別張單撞上，這時候才知道要不要換車
    issues: scheduling.checkDispatch(moved),
    affected: affectedAfter(d, newStart, newEnd)
  };
}

// 某一天的航班看板：今天要接送的每一班，表定、實際、延誤多久。
// q 是關鍵字：司機打電話進來只會說「BR225 那班」或「姓王的那位客人」，
// 所以航班號、旅客、車牌、司機、舉牌名、接送點都要比對得到。
function flightsOn(dateFrom, dateTo, q = '') {
  const kw = String(q || '').trim();
  const like = `%${kw}%`;
  const where = kw ? `AND (d.flight_no LIKE ? OR d.dispatch_no LIKE ? OR d.meet_sign LIKE ?
      OR d.terminal LIKE ? OR d.pickup_point LIKE ? OR d.dropoff_point LIKE ?
      OR v.plate LIKE ? OR dr.name LIKE ? OR o.customer_name LIKE ? OR o.order_no LIKE ?)` : '';
  return db.prepare(`
    SELECT d.id, d.dispatch_no, d.dispatch_date, d.flight_no, d.flight_dir, d.terminal,
           d.sched_time, d.actual_time, d.flight_status, d.start_at, d.end_at,
           d.pickup_point, d.dropoff_point, d.meet_sign, d.pax, d.status,
           v.plate, dr.name AS driver_name, dr.phone AS driver_phone,
           o.id AS order_id, o.order_no, o.customer_name, o.contact
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN orders o ON o.id = d.order_id
    WHERE d.flight_no <> '' AND d.status <> 'cancelled' AND d.dispatch_date BETWEEN ? AND ?
      ${where}
    ORDER BY COALESCE(NULLIF(d.actual_time,''), d.sched_time, d.start_at)`)
    .all(dateFrom, dateTo, ...(kw ? Array(10).fill(like) : []))
    .map(r => ({ ...r, dir_label: DIR[r.flight_dir] || '接送機', delay_min: delayMin(r) }));
}

module.exports = { DIR, delayMin, applyActual, flightsOn, affectedAfter };
