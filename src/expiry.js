// 證照與保險到期總表
//
// 車輛的行照、定檢、強制險、第三人責任險，人員的職業駕照、執業登記證、體檢，
// 任何一項過期都會讓「今天這台車不能出門」。這些日期散在各處，
// 通常是被開單或被保險公司拒賠時才想起來 —— 集中掃描並提前示警是最便宜的保險。
const { db, getSetting, today, dateDiff } = require('./db');

const VEHICLE_ITEMS = [
  ['license_expiry', '行照'],
  ['inspection_expiry', '定期檢驗'],
  ['compulsory_expiry', '強制汽車責任險'],
  ['liability_expiry', '第三人責任險']
];
const DRIVER_ITEMS = [
  ['license_expiry', '職業駕照'],
  ['pro_expiry', '執業登記證／執業證'],
  ['health_expiry', '體格檢查']
];

function scan(warnDays) {
  const t = today();
  const warn = Number(warnDays || getSetting('expiry_warn_days', '45'));
  const out = [];
  const push = (kind, id, name, sub, item, date) => {
    if (!date) {
      out.push({ kind, id, name, sub, item, date: '', days: null, level: 'missing' });
      return;
    }
    const days = dateDiff(t, date);
    if (days > warn) return;                       // 還早，不佔畫面
    out.push({ kind, id, name, sub, item, date, days,
      level: days < 0 ? 'expired' : days <= 7 ? 'urgent' : 'warn' });
  };

  for (const v of db.prepare('SELECT * FROM vehicles WHERE active = 1 ORDER BY plate').all()) {
    const label = v.plate + (v.nickname ? ` ${v.nickname}` : '');
    for (const [col, item] of VEHICLE_ITEMS) push('vehicle', v.id, label, v.vtype, item, v[col]);
  }
  for (const d of db.prepare('SELECT * FROM drivers WHERE active = 1 ORDER BY name').all()) {
    const items = d.role_type === 'guide' || d.role_type === 'leader'
      ? DRIVER_ITEMS.filter(([c]) => c !== 'license_expiry')   // 純導遊領隊不必有職業駕照
      : DRIVER_ITEMS;
    for (const [col, item] of items) push('driver', d.id, d.name, d.employ_type, item, d[col]);
  }
  // 排序：已過期最前，接著依剩餘天數；未填的放最後（那是資料沒建完，不是急件）
  const rank = { expired: 0, urgent: 1, warn: 2, missing: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || (a.days ?? 9999) - (b.days ?? 9999));
}

// 派車當下的擋門：這台車／這位司機在出車日有沒有過期的證照
function blockersFor({ vehicleId, driverId, onDate }) {
  const d = onDate || today();
  const out = [];
  if (vehicleId) {
    const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId);
    if (v) for (const [col, item] of VEHICLE_ITEMS) {
      if (v[col] && v[col] < d) out.push({ level: 'conflict', field: 'vehicle_id',
        message: `${v.plate} 的${item}已於 ${v[col]} 到期，${d} 不得上路` });
    }
  }
  if (driverId) {
    const dr = db.prepare('SELECT * FROM drivers WHERE id = ?').get(driverId);
    if (dr) for (const [col, item] of DRIVER_ITEMS) {
      if (dr[col] && dr[col] < d) out.push({ level: 'conflict', field: 'driver_id',
        message: `${dr.name} 的${item}已於 ${dr[col]} 到期` });
    }
  }
  return out;
}

module.exports = { scan, blockersFor, VEHICLE_ITEMS, DRIVER_ITEMS };
