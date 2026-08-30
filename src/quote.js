// 報價試算（伺服器端）
//
// 官網的預訂頁與後台的報價視窗算出來的價格必須一樣。價格若在前端算，
// 一來兩邊遲早會分岔，二來送進來的金額可以被隨手改掉 ——
// 所以前端只負責顯示，金額一律由這裡算，收單時再重算一次。
const { db, getSetting, dateDiff } = require('./db');

const num = (k, d) => Number(getSetting(k, d)) || 0;

// 需要幾台車：以「每車可載客數」無條件進位，至少一台。
// 有指定行程且行程綁了車型時，優先用那個車型的實際核定座位（扣掉司機）。
function carsNeeded(pax, product) {
  let per = num('booking_pax_per_car', '8');
  if (product && product.vehicle_type) {
    const v = db.prepare('SELECT seats FROM vehicles WHERE vtype = ? AND active = 1 ORDER BY seats DESC LIMIT 1')
      .get(product.vehicle_type);
    if (v && v.seats > 1) per = v.seats - 1;
  }
  return { cars: Math.max(1, Math.ceil(Math.max(1, pax) / Math.max(1, per))), per_car: per };
}

// 天數：有結束日就照日期差，否則看行程天數，最少一天
function daysOf({ start_date, end_date, days }, product) {
  if (start_date && end_date) {
    const n = dateDiff(start_date, end_date);
    if (n !== null && n >= 0) return n + 1;
  }
  return Math.max(1, Number(days) || (product ? product.days : 1) || 1);
}

// 主要入口。回傳 { total, lines:[{label, amount, note}], basis }
// lines 是給人看的明細 —— 報價最怕的是「總價一個數字」，客人問不出來、內勤也解釋不了。
function quote(input = {}) {
  const product = input.product_id
    ? db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(input.product_id) : null;
  const adult = Math.max(0, Number(input.pax_adult) || 0);
  const child = Math.max(0, Number(input.pax_child) || 0);
  const infant = Math.max(0, Number(input.pax_infant) || 0);
  const pax = adult + child;
  const btype = ['charter', 'transfer', 'tour'].includes(input.btype) ? input.btype : 'charter';
  const days = daysOf(input, product);
  const lines = [];

  // 團體行程是「每人報價」，包車與接送是「每車報價」—— 這是兩種不同的算法，
  // 混在一起算會得到很奇怪的數字（八個人的團費 × 一台車）。
  if (btype === 'tour') {
    const tour = input.tour_id ? db.prepare('SELECT * FROM tours WHERE id = ?').get(input.tour_id) : null;
    const pa = (tour && tour.price_adult) || (product && product.base_price) || 0;
    const pc = (tour && tour.price_child) || Math.round(pa * 0.8);
    if (adult) lines.push({ label: `大人 ${adult} 位 × ${pa}`, amount: pa * adult });
    if (child) lines.push({ label: `孩童 ${child} 位 × ${pc}`, amount: pc * child });
    if (infant) lines.push({ label: `嬰兒 ${infant} 位（不佔位）`, amount: 0, note: '不列入團費，實際依規定另計' });
    const total = lines.reduce((s, l) => s + l.amount, 0);
    return { basis: 'per_pax', btype, days, pax, cars: 0, total, lines,
      product: product ? { id: product.id, name: product.name } : null };
  }

  const { cars, per_car } = carsNeeded(pax, product);

  if (btype === 'transfer') {
    // 接送機是單程計價，來回就是兩趟
    const rate = num('booking_transfer_rate', '2500');
    const trips = Number(input.round_trip) ? 2 : 1;
    lines.push({ label: `接送機 ${trips} 趟 × ${cars} 車 × ${rate}`, amount: rate * trips * cars });
  } else {
    const rate = (product && product.base_price) || num('booking_day_rate', '6000');
    lines.push({ label: `包車 ${days} 天 × ${cars} 車 × ${rate}`, amount: rate * days * cars,
      note: product ? `依「${product.name}」建議售價` : '每車每日標準價' });
    // 過夜行程的司機住宿：天數 − 1 晚，每台車各一位司機
    const stay = num('booking_driver_stay', '1200');
    if (days > 1 && stay) {
      lines.push({ label: `司機住宿 ${days - 1} 晚 × ${cars} 位 × ${stay}`, amount: stay * (days - 1) * cars });
    }
  }

  const total = lines.reduce((s, l) => s + l.amount, 0);
  return {
    basis: 'per_vehicle', btype, days, pax, cars, per_car, total, lines,
    product: product ? { id: product.id, name: product.name } : null
  };
}

module.exports = { quote, carsNeeded, daysOf };
