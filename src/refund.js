// 解約退費試算（旅遊定型化契約）
//
// 這是旅行社每天都在吵、而且每次都手算的東西。交通部的國內／國外旅遊定型化契約
// 訂了旅客解約時的違約金級距，距出發日愈近賠愈多。實務上的爭議幾乎都出在兩件事：
// 天數怎麼算（是不是含出發當日）、以及「已經支出且不可退的費用」要不要另外扣。
//
// 這支把級距查表、天數計算、已收金額與應退金額一次算完並列出依據，
// 客人問起來就把這張表給他看，不必再各說各話。
const { db, dateDiff, today } = require('./db');

// 取某種契約的級距（由大到小排，方便顯示）
function rules(contractType) {
  return db.prepare(`SELECT * FROM refund_rules WHERE contract_type = ?
                     ORDER BY CASE WHEN min_days < 0 THEN -1 ELSE min_days END DESC`).all(contractType);
}

// 距出發日的天數。
// 定義：出發日 − 通知解約日。出發前一日 = 1，出發當日 = 0，出發後 = -1。
// 這個定義跟契約條文的用語一致，也是爭議最少的算法。
function daysBefore(startDate, cancelDate) {
  const d = dateDiff(cancelDate, startDate);
  return d === null ? null : (d < 0 ? -1 : d);
}

function matchRule(contractType, days) {
  const list = rules(contractType);
  if (days === null) return null;
  if (days < 0) return list.find(r => r.min_days === -1) || null;
  return list.find(r => r.min_days !== -1 && days >= r.min_days && days <= r.max_days) || null;
}

// amount 團費總額；received 已收金額；nonRefundable 已代旅客支出且無法取回的費用
function estimate({ contractType = 'domestic', startDate, cancelDate, amount, received = 0, nonRefundable = 0 }) {
  const cd = cancelDate || today();
  const days = daysBefore(startDate, cd);
  const rule = matchRule(contractType, days);
  const percent = rule ? rule.percent : 0;
  const penaltyByRule = Math.round((Number(amount) || 0) * percent / 100);

  // 契約規定：旅行業另得請求「已代繳之規費或已支付且不可退還之費用」。
  // 這兩項是相加的，不是取大的 —— 但合計不會超過旅客已繳的團費。
  const nr = Math.max(0, Number(nonRefundable) || 0);
  const penalty = Math.min(Number(amount) || 0, penaltyByRule + nr);
  const refund = Math.max(0, (Number(received) || 0) - penalty);
  // 已收不足以抵違約金時，差額是還要跟旅客請求的
  const claim = Math.max(0, penalty - (Number(received) || 0));

  return {
    contract_type: contractType, start_date: startDate, cancel_date: cd,
    days_before: days,
    rule_label: rule ? rule.label : '查無對應級距',
    percent,
    amount: Number(amount) || 0, received: Number(received) || 0,
    penalty_by_rule: penaltyByRule, non_refundable: nr,
    penalty, refund, claim,
    explain: days === null
      ? '未填出發日，無法判定級距'
      : days < 0
        ? '出發後始通知或未通知不參加，依契約不得請求退還團費'
        : `解約日 ${cd} 距出發日 ${startDate} 為 ${days} 日，適用「${rule ? rule.label : '—'}」，違約金為團費的 ${percent}%`
  };
}

// 直接對一張訂單試算（自動帶入團費與已收）
function estimateOrder(orderId, { cancelDate, nonRefundable } = {}) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!o) return null;
  const received = db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE order_id = ?').get(orderId).s;
  // 沒指定不可退費用時，用「已付款給供應商且非可退」的成本當建議值
  const suggest = db.prepare(`SELECT COALESCE(SUM(amount),0) AS s FROM costs WHERE order_id = ? AND paid = 1`).get(orderId).s;
  const r = estimate({
    contractType: o.contract_type, startDate: o.start_date, cancelDate,
    amount: o.amount, received,
    nonRefundable: nonRefundable === undefined ? suggest : nonRefundable
  });
  return { ...r, order: o, non_refundable_suggest: suggest };
}

module.exports = { rules, estimate, estimateOrder, daysBefore, matchRule };
