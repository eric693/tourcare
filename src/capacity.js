// 團位控管：報名數不可超過梯次上限
//
// 後台建單與線上預訂轉單都會加人進同一個梯次，檢查只寫一份，
// 否則遲早會出現「從某一個入口進來就不會被擋」的破口。
const { db } = require('./db');

// 不擋的話，超賣要到出團前排房排位才會發現，那時候只能自己吞。
function checkTourCapacity(tourId, addPax, excludeOrderId) {
  if (!tourId) return null;
  const t = db.prepare('SELECT * FROM tours WHERE id = ?').get(tourId);
  if (!t) return '找不到這個出團梯次';
  if (['cancelled', 'done'].includes(t.status)) return `梯次 ${t.tour_code} 已${t.status === 'done' ? '結團' : '取消'}，不能再收報名`;
  if (!t.max_pax) return null;
  const cur = db.prepare(`SELECT COALESCE(SUM(pax_adult + pax_child),0) AS n FROM orders
                          WHERE tour_id = ? AND status NOT IN ('cancelled','inquiry') AND id <> ?`)
    .get(tourId, excludeOrderId || 0).n;
  if (cur + addPax > t.max_pax) {
    return `梯次 ${t.tour_code} 團位上限 ${t.max_pax} 人，目前已 ${cur} 人，再加 ${addPax} 人會超賣`;
  }
  return null;
}


module.exports = { checkTourCapacity };
