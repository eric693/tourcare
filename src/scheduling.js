// 派車排班：衝突偵測與看板資料
//
// 這是整套系統最要緊的一段。包車業最常見也最貴的錯誤，就是同一台車或同一位司機
// 被兩張單重複派 —— 通常在出車當天早上才發現，只能臨時外調，成本與商譽一起賠進去。
//
// 兩種嚴重度分開講，因為處理方式不一樣：
//   conflict（衝突）：時間真的重疊，必須改。
//   warning（過近）：沒重疊，但兩趟之間的空檔小於周轉緩衝 —— 車要回場、加油、洗車，
//                    人要吃飯移動。這種通常還是排得動，但要調度員自己看一眼再決定。
const { db, getSetting, minutesBetween } = require('./db');

// 不佔用資源的狀態：取消的單不該擋住別人
const ACTIVE_STATUS = ['draft', 'sent', 'accepted', 'ongoing', 'done'];
const ACTIVE_SQL = `d.status IN (${ACTIVE_STATUS.map(() => '?').join(',')})`;

function sysBuffer(key, fallback) { return Number(getSetting(key, fallback)) || 0; }

// 這台車自己的周轉緩衝（大巴要洗車、加水，緩衝比轎車長），-1 表示沿用系統預設
function vehicleBuffer(vehicleId) {
  const v = vehicleId ? db.prepare('SELECT buffer_min FROM vehicles WHERE id = ?').get(vehicleId) : null;
  if (v && v.buffer_min >= 0) return v.buffer_min;
  return sysBuffer('vehicle_buffer_min', '30');
}

// 找出與 [start,end] 在時間上有交集或過近的既有派車單。
// 用 SQL 先粗篩到「同一天前後」，再在 JS 裡精算，避免全表掃描。
function candidates({ field, id, start, end, excludeId }) {
  if (!id || !start || !end) return [];
  // 前後各多抓一天，跨夜或多日的行程才不會漏掉
  const lo = start.slice(0, 10), hi = end.slice(0, 10);
  return db.prepare(`
    SELECT d.id, d.dispatch_no, d.title, d.start_at, d.end_at, d.status,
           d.vehicle_id, d.driver_id, d.guide_id,
           v.plate, dr.name AS driver_name, g.name AS guide_name,
           o.order_no, o.customer_name
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN drivers g ON g.id = d.guide_id
    LEFT JOIN orders o ON o.id = d.order_id
    WHERE d.${field} = ? AND ${ACTIVE_SQL}
      AND d.end_at >= date(?, '-2 day') AND d.start_at <= date(?, '+2 day')
      AND d.id <> ?`)
    .all(id, ...ACTIVE_STATUS, lo, hi, excludeId || 0);
}

// 單一資源（車／司機／導遊）的檢查
function checkResource({ field, id, start, end, excludeId, buffer, label, resourceName }) {
  const out = [];
  for (const c of candidates({ field, id, start, end, excludeId })) {
    if (!c.start_at || !c.end_at) continue;
    const realOverlap = start < c.end_at && c.start_at < end;
    if (realOverlap) {
      out.push({
        level: 'conflict', field, label, resource: resourceName,
        dispatch_id: c.id, dispatch_no: c.dispatch_no,
        start_at: c.start_at, end_at: c.end_at,
        message: `${label}「${resourceName}」在 ${c.start_at} ~ ${c.end_at} 已排 ${c.dispatch_no}`
          + (c.customer_name ? `（${c.customer_name}）` : '') + '，時間重疊'
      });
      continue;
    }
    if (!buffer) continue;
    // 沒重疊時看空檔夠不夠：兩趟誰先誰後都要算
    const gap = start >= c.end_at ? minutesBetween(c.end_at, start) : minutesBetween(end, c.start_at);
    if (gap >= 0 && gap < buffer) {
      out.push({
        level: 'warning', field, label, resource: resourceName,
        dispatch_id: c.id, dispatch_no: c.dispatch_no,
        start_at: c.start_at, end_at: c.end_at, gap,
        message: `${label}「${resourceName}」與 ${c.dispatch_no} 只隔 ${gap} 分鐘，少於建議的 ${buffer} 分鐘周轉時間`
      });
    }
  }
  return out;
}

// 檢查一張（可能還沒存檔的）派車安排。回傳 [{level, message, ...}]
function checkDispatch({ id, vehicle_id, driver_id, guide_id, start_at, end_at }) {
  const issues = [];
  if (!start_at || !end_at) return issues;
  if (end_at <= start_at) {
    issues.push({ level: 'conflict', field: 'end_at', message: '收車時間必須晚於出車時間' });
    return issues;
  }
  const name = (table, rid) => {
    if (!rid) return '';
    const col = table === 'vehicles' ? "plate || CASE WHEN nickname <> '' THEN ' ' || nickname ELSE '' END" : 'name';
    const r = db.prepare(`SELECT ${col} AS n FROM ${table} WHERE id = ?`).get(rid);
    return r ? r.n : '';
  };
  if (vehicle_id) {
    issues.push(...checkResource({
      field: 'vehicle_id', id: vehicle_id, start: start_at, end: end_at, excludeId: id,
      buffer: vehicleBuffer(vehicle_id), label: '車輛', resourceName: name('vehicles', vehicle_id)
    }));
  }
  const gap = sysBuffer('driver_gap_min', '30');
  if (driver_id) {
    issues.push(...checkResource({
      field: 'driver_id', id: driver_id, start: start_at, end: end_at, excludeId: id,
      buffer: gap, label: '司機', resourceName: name('drivers', driver_id)
    }));
  }
  if (guide_id) {
    issues.push(...checkResource({
      field: 'guide_id', id: guide_id, start: start_at, end: end_at, excludeId: id,
      buffer: gap, label: '導遊／領隊', resourceName: name('drivers', guide_id)
    }));
  }
  // 座位數不足也是出車當天才會發現的災難，順手一起擋
  return issues;
}

// 座位數檢查：人數超過核定座位（扣掉司機）就擋下來
function checkSeats(vehicleId, pax) {
  if (!vehicleId || !pax) return null;
  const v = db.prepare('SELECT plate, seats FROM vehicles WHERE id = ?').get(vehicleId);
  if (!v || !v.seats) return null;
  const usable = Math.max(0, v.seats - 1);   // 核定座位含駕駛
  if (pax > usable) {
    return { level: 'conflict', field: 'vehicle_id',
      message: `${v.plate} 核定 ${v.seats} 座（可載客 ${usable} 人），但這趟有 ${pax} 位旅客` };
  }
  return null;
}

// 看板：某段日期內、依資源分列的派車，前端畫時間軸用
function board({ start, end, resource = 'vehicle' }) {
  const rows = db.prepare(`
    SELECT d.*, v.plate, v.nickname, v.vtype, v.seats,
           dr.name AS driver_name, g.name AS guide_name,
           o.order_no, o.customer_name, o.otype,
           t.tour_code
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN drivers g ON g.id = d.guide_id
    LEFT JOIN orders o ON o.id = d.order_id
    LEFT JOIN tours t ON t.id = d.tour_id
    WHERE d.status <> 'cancelled'
      AND d.end_at >= ? AND d.start_at <= ?
    ORDER BY d.start_at`).all(start + ' 00:00', end + ' 23:59');

  // 資源清單（沒排到車的那一列放最後，調度員一眼就看到「這些還沒派」）
  const lanes = resource === 'driver'
    ? db.prepare("SELECT id, name AS label, role_type AS sub FROM drivers WHERE active = 1 AND role_type IN ('driver','driver_guide') ORDER BY name").all()
    : db.prepare("SELECT id, plate || CASE WHEN nickname <> '' THEN ' ' || nickname ELSE '' END AS label, vtype AS sub FROM vehicles WHERE active = 1 ORDER BY plate").all();

  const key = resource === 'driver' ? 'driver_id' : 'vehicle_id';
  const byLane = new Map(lanes.map(l => [l.id, []]));
  const unassigned = [];
  for (const r of rows) {
    const lane = r[key];
    if (lane && byLane.has(lane)) byLane.get(lane).push(r);
    else unassigned.push(r);
  }

  // 每一列自己算一次重疊，畫面上直接標紅
  const laneOut = lanes.map(l => {
    const items = byLane.get(l.id);
    const clash = new Set();
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        if (items[i].start_at < items[j].end_at && items[j].start_at < items[i].end_at) {
          clash.add(items[i].id); clash.add(items[j].id);
        }
      }
    }
    return { ...l, items: items.map(it => ({ ...it, clash: clash.has(it.id) ? 1 : 0 })) };
  });

  return { resource, start, end, lanes: laneOut, unassigned };
}

module.exports = { checkDispatch, checkSeats, board, vehicleBuffer, ACTIVE_STATUS };
