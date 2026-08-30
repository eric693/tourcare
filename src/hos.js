// 司機工時法遵（Hours of Service）
//
// 汽車運輸業管理規則對駕駛時間有明確限制，違反會被公路主管機關裁罰，
// 出事故時更是保險理賠與民刑事責任的關鍵。但實務上調度員排班時手邊沒有任何工具，
// 只能憑印象「他昨天應該有休到」—— 這一支就是把那個印象換成可稽核的數字。
//
// 內建門檻（可在系統設定調整，主管機關函釋更新時不必改程式）：
//   連續駕車      ≤ 4 小時，其後應休息 ≥ 30 分鐘（休息可分次，但單次太短不算中斷）
//   每日駕車      ≤ 10 小時
//   兩班之間      應有連續 ≥ 10 小時休息
//   連續出勤      ≤ 6 日（第 7 日應有休息）
//
// 駕駛時間的來源有兩種：派車單如果拆了「駕駛分段」就照分段算（比較準，休息也記得到）；
// 沒拆分段的就把整張派車單當成一段連續駕駛 —— 那幾乎一定會超過 4 小時，
// 系統會因此提醒調度員「這趟請先把休息排進去」，這正是我們要的行為，不是誤判。
const { db, getSetting, minutesBetween, addMinutes, shiftDate, fmtDuration } = require('./db');

function limits() {
  return {
    continuousMax: Number(getSetting('hos_continuous_max_min', '240')),
    breakMin: Number(getSetting('hos_break_min', '30')),
    dailyMax: Number(getSetting('hos_daily_drive_max_min', '600')),
    dailyRest: Number(getSetting('hos_daily_rest_min', '600')),
    maxDays: Number(getSetting('hos_max_consecutive_days', '6'))
  };
}

// 取某位司機在區間內的所有駕駛段（已排序）。
// 前後各多抓兩天：跨夜的班與「兩班之間休息」都要看到區間邊界外的資料才算得對。
function segments(driverId, start, end) {
  const ds = db.prepare(`
    SELECT d.id, d.dispatch_no, d.title, d.start_at, d.end_at, o.customer_name
    FROM dispatches d
    LEFT JOIN orders o ON o.id = d.order_id
    WHERE d.driver_id = ? AND d.status <> 'cancelled'
      AND d.end_at >= ? AND d.start_at <= ?
      AND d.start_at <> '' AND d.end_at <> ''
    ORDER BY d.start_at`).all(driverId, shiftDate(start, -2) + ' 00:00', shiftDate(end, 2) + ' 23:59');

  const legStmt = db.prepare(`SELECT start_at, end_at, is_driving, place_from, place_to
                              FROM dispatch_legs WHERE dispatch_id = ? AND start_at <> '' AND end_at <> ''
                              ORDER BY seq, start_at`);
  const out = [];
  for (const d of ds) {
    const legs = legStmt.all(d.id);
    if (legs.length) {
      for (const l of legs) {
        if (!l.is_driving) continue;                       // 休息／待命段不算駕駛時間
        if (l.end_at <= l.start_at) continue;
        out.push({ dispatch_id: d.id, dispatch_no: d.dispatch_no, customer_name: d.customer_name,
          start_at: l.start_at, end_at: l.end_at, from_legs: 1,
          place: [l.place_from, l.place_to].filter(Boolean).join(' → ') });
      }
    } else {
      out.push({ dispatch_id: d.id, dispatch_no: d.dispatch_no, customer_name: d.customer_name,
        start_at: d.start_at, end_at: d.end_at, from_legs: 0, place: d.title || '' });
    }
  }
  out.sort((a, b) => (a.start_at < b.start_at ? -1 : a.start_at > b.start_at ? 1 : 0));
  return { segs: out, dispatches: ds };
}

// 把駕駛段依日期拆開累加。跨夜的段要拆到各自的日期上，
// 否則「凌晨 1 點收車」的六小時會全算在前一天，當天又看起來很輕鬆。
function splitByDay(seg) {
  const out = [];
  let cur = seg.start_at;
  while (cur < seg.end_at) {
    const dayEnd = cur.slice(0, 10) + ' 24:00';
    const stop = dayEnd < seg.end_at ? dayEnd : seg.end_at;
    out.push({ date: cur.slice(0, 10), minutes: minutesBetween(cur, stop) });
    if (stop === dayEnd) cur = addMinutes(cur.slice(0, 10) + ' 00:00', 1440);
    else cur = stop;
  }
  return out;
}

// 單一司機的檢核結果
function checkDriver(driverId, start, end) {
  const L = limits();
  const driver = db.prepare('SELECT id, name, role_type, employ_type FROM drivers WHERE id = ?').get(driverId);
  if (!driver) return null;
  const { segs } = segments(driverId, start, end);

  const violations = [];
  const dayMap = new Map();     // date -> { drive_min, dispatches:Set }
  const touch = date => {
    if (!dayMap.has(date)) dayMap.set(date, { date, drive_min: 0, dispatch_ids: new Set() });
    return dayMap.get(date);
  };

  for (const s of segs) {
    for (const part of splitByDay(s)) {
      const d = touch(part.date);
      d.drive_min += part.minutes;
      d.dispatch_ids.add(s.dispatch_no);
    }
  }

  // ---- 規則一：連續駕車 ----
  // 依序累加，遇到 ≥ breakMin 的空檔就重置。空檔可能來自休息段，也可能是兩張單之間的空當。
  let runStart = null, runMin = 0, prevEnd = null, runIds = new Set();
  const flushRun = () => {
    if (runStart && runMin > L.continuousMax) {
      violations.push({
        rule: 'continuous', level: 'high', date: runStart.slice(0, 10),
        start_at: runStart, end_at: prevEnd, minutes: runMin,
        dispatches: [...runIds],
        message: `連續駕車 ${fmtDuration(runMin)}（${runStart} ~ ${prevEnd}），超過上限 ${fmtDuration(L.continuousMax)}；`
          + `期間未見 ${L.breakMin} 分鐘以上的休息`
      });
    }
    runStart = null; runMin = 0; runIds = new Set();
  };
  for (const s of segs) {
    if (prevEnd !== null) {
      const gap = minutesBetween(prevEnd, s.start_at);
      if (gap >= L.breakMin) flushRun();
    }
    if (!runStart) runStart = s.start_at;
    runMin += minutesBetween(s.start_at, s.end_at);
    runIds.add(s.dispatch_no);
    prevEnd = s.end_at > (prevEnd || '') ? s.end_at : prevEnd;
  }
  flushRun();

  // ---- 規則二：每日駕車總時數 ----
  for (const d of dayMap.values()) {
    if (d.drive_min > L.dailyMax) {
      violations.push({
        rule: 'daily', level: 'high', date: d.date, minutes: d.drive_min,
        dispatches: [...d.dispatch_ids],
        message: `${d.date} 全日駕車 ${fmtDuration(d.drive_min)}，超過每日上限 ${fmtDuration(L.dailyMax)}`
      });
    }
  }

  // ---- 規則三：兩班之間的休息 ----
  // 以「派車單」為單位看，而不是駕駛段：司機的一天結束在收車，不是最後一段駕駛結束。
  const ds = segments(driverId, start, end).dispatches;
  for (let i = 1; i < ds.length; i++) {
    const prev = ds[i - 1], cur = ds[i];
    if (cur.start_at < prev.end_at) continue;              // 重疊由排班衝突那邊處理，這裡不重複報
    const rest = minutesBetween(prev.end_at, cur.start_at);
    if (rest < L.dailyRest) {
      violations.push({
        rule: 'rest', level: rest < L.dailyRest / 2 ? 'high' : 'normal',
        date: cur.start_at.slice(0, 10), minutes: rest,
        dispatches: [prev.dispatch_no, cur.dispatch_no],
        message: `${prev.dispatch_no} 於 ${prev.end_at} 收車，${cur.dispatch_no} 於 ${cur.start_at} 出車，`
          + `中間僅休息 ${fmtDuration(rest)}，未達 ${fmtDuration(L.dailyRest)}`
      });
    }
  }

  // ---- 規則四：連續出勤天數 ----
  const workDays = [...dayMap.keys()].filter(d => dayMap.get(d).drive_min > 0).sort();
  let runDays = [];
  const flushDays = () => {
    if (runDays.length > L.maxDays) {
      violations.push({
        rule: 'consecutive', level: 'normal', date: runDays[runDays.length - 1],
        minutes: 0, dispatches: [],
        message: `${runDays[0]} 起連續出勤 ${runDays.length} 天（至 ${runDays[runDays.length - 1]}），`
          + `超過連續 ${L.maxDays} 日的上限，應安排休息日`
      });
    }
    runDays = [];
  };
  for (const d of workDays) {
    if (runDays.length && shiftDate(runDays[runDays.length - 1], 1) !== d) flushDays();
    runDays.push(d);
  }
  flushDays();

  // 只回報落在查詢區間內的違規（前後多抓的兩天是為了算得準，不是要報出來）
  const inRange = violations.filter(v => v.date >= start && v.date <= end);
  const days = [...dayMap.values()]
    .filter(d => d.date >= start && d.date <= end)
    .map(d => ({ date: d.date, drive_min: d.drive_min, dispatches: [...d.dispatch_ids] }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  return {
    driver, start, end, limits: L, days,
    total_drive_min: days.reduce((s, d) => s + d.drive_min, 0),
    work_days: days.filter(d => d.drive_min > 0).length,
    violations: inRange.sort((a, b) => (a.date < b.date ? -1 : 1)),
    segments: segs.filter(s => s.start_at.slice(0, 10) >= start && s.start_at.slice(0, 10) <= end)
  };
}

// 全體司機的總覽
function overview(start, end) {
  const drivers = db.prepare(`SELECT id FROM drivers WHERE active = 1 AND role_type IN ('driver','driver_guide') ORDER BY name`).all();
  // 有違規的排前面（嚴重的更前面）—— 這一頁是拿來找問題的，不是拿來查通訊錄的
  return drivers.map(d => {
    const r = checkDriver(d.id, start, end);
    return {
      driver_id: d.id, name: r.driver.name, employ_type: r.driver.employ_type,
      work_days: r.work_days, total_drive_min: r.total_drive_min,
      high: r.violations.filter(v => v.level === 'high').length,
      normal: r.violations.filter(v => v.level !== 'high').length,
      violations: r.violations
    };
  }).sort((a, b) => b.high - a.high || b.normal - a.normal || b.total_drive_min - a.total_drive_min);
}

// 排班當下的預檢：把「這張新的派車單」暫時算進去，看會不會讓司機超時。
// 存檔前就講，比事後在報表上看到有用得多。
function preview({ driverId, start_at, end_at, excludeId }) {
  if (!driverId || !start_at || !end_at) return [];
  const L = limits();
  const day = start_at.slice(0, 10);
  const { segs, dispatches } = segments(driverId, day, end_at.slice(0, 10));
  const others = segs.filter(s => s.dispatch_id !== excludeId);
  const out = [];

  // 當日駕車總時數（含這一趟）
  const dayMin = others.filter(s => s.start_at.slice(0, 10) === day)
    .reduce((sum, s) => sum + minutesBetween(s.start_at, s.end_at), 0)
    + minutesBetween(start_at, end_at);
  if (dayMin > L.dailyMax) {
    out.push({ level: 'conflict', rule: 'daily',
      message: `排入後 ${day} 該司機駕車將達 ${fmtDuration(dayMin)}，超過每日上限 ${fmtDuration(L.dailyMax)}` });
  }
  // 這一趟本身就超過連續駕車上限，且沒有拆分段
  const selfMin = minutesBetween(start_at, end_at);
  if (selfMin > L.continuousMax) {
    out.push({ level: 'warning', rule: 'continuous',
      message: `這趟連續駕駛 ${fmtDuration(selfMin)}，超過連續駕車上限 ${fmtDuration(L.continuousMax)}；`
        + `請在派車單裡拆出休息分段（每 ${fmtDuration(L.continuousMax)} 至少休息 ${L.breakMin} 分鐘）` });
  }
  // 與前後班次的休息間隔
  for (const d of dispatches) {
    if (d.id === excludeId) continue;
    if (d.end_at <= start_at) {
      const rest = minutesBetween(d.end_at, start_at);
      if (rest < L.dailyRest) {
        out.push({ level: 'warning', rule: 'rest',
          message: `上一班 ${d.dispatch_no} 於 ${d.end_at} 收車，距這趟出車僅 ${fmtDuration(rest)}，未達 ${fmtDuration(L.dailyRest)} 的班間休息` });
      }
    } else if (d.start_at >= end_at) {
      const rest = minutesBetween(end_at, d.start_at);
      if (rest < L.dailyRest) {
        out.push({ level: 'warning', rule: 'rest',
          message: `下一班 ${d.dispatch_no} 於 ${d.start_at} 出車，距這趟收車僅 ${fmtDuration(rest)}，未達 ${fmtDuration(L.dailyRest)} 的班間休息` });
      }
    }
  }
  // 同一則訊息只講一次（前後班可能各自觸發同樣的敘述）
  const seen = new Set();
  return out.filter(v => (seen.has(v.message) ? false : seen.add(v.message)));
}

module.exports = { checkDriver, overview, preview, limits };
