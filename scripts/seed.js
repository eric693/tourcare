// 示範資料：一間中型包車旅行社兩週的實際樣子
// 刻意做出幾個「會被系統抓到」的情境：時間重疊、司機超時、證照過期、名冊缺證號、未達成團。
process.env.TZ = 'Asia/Taipei';
const bcrypt = require('bcryptjs');
const { db, today, shiftDate, nextSerial } = require('../src/db');
const { MODULE_KEYS } = require('../src/auth');

const T = today();
const d = n => shiftDate(T, n);
const at = (n, hhmm) => `${d(n)} ${hhmm}`;

console.log('清空既有資料…');
// 驗車照片是實體檔案，資料列刪掉不會連檔案一起消失。
// 重跑示範資料時若不一併清掉，data/checks 會愈積愈多沒人引用的孤兒檔。
const fs = require('fs');
const path = require('path');
const CHECK_DIR = path.join(__dirname, '..', 'data', 'checks');
if (fs.existsSync(CHECK_DIR)) {
  for (const f of fs.readdirSync(CHECK_DIR)) {
    try { fs.unlinkSync(path.join(CHECK_DIR, f)); } catch { /* 刪不掉就算了，不值得中斷 */ }
  }
}
db.exec(`
  DELETE FROM check_photos; DELETE FROM vehicle_checks; DELETE FROM bookings;
  DELETE FROM dispatch_legs; DELETE FROM dispatches; DELETE FROM payments; DELETE FROM order_pax;
  DELETE FROM costs; DELETE FROM policies; DELETE FROM issues; DELETE FROM notifications;
  DELETE FROM orders; DELETE FROM tours; DELETE FROM products;
  DELETE FROM vehicles; DELETE FROM drivers; DELETE FROM vendors; DELETE FROM customers;
  DELETE FROM audit_logs; DELETE FROM serials;
  DELETE FROM users WHERE username <> 'admin';`);

const ins = (table, obj) => {
  const keys = Object.keys(obj);
  return db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => obj[k])).lastInsertRowid;
};

// ---- 帳號 ----
const staff = [
  ['dispatch', '林調度', '調度組長', ['dashboard', 'board', 'dispatches', 'flights', 'orders', 'issues', 'vehicles', 'drivers', 'hos', 'expiry']],
  ['sales', '陳業務', '業務專員', ['dashboard', 'orders', 'bookings', 'products', 'tours', 'customers', 'refunds', 'policies']],
  // orders 要放進權限裡，readonly_modules 的「唯讀」才有作用：
  // 沒有這個模組的話，看到的是「無此模組使用權限」，示範不出唯讀是什麼樣子
  ['acct', '黃會計', '財務', ['dashboard', 'finance', 'costs', 'payments', 'tax', 'vendors', 'orders']]
];
for (const [u, n, t, mods] of staff) {
  ins('users', { username: u, password_hash: bcrypt.hashSync('123456', 10), name: n, role: 'staff', title: t,
    permissions: JSON.stringify(mods), readonly_modules: JSON.stringify(u === 'acct' ? ['orders'] : []) });
}
db.prepare("UPDATE users SET permissions = ? WHERE username = 'admin'").run(JSON.stringify(MODULE_KEYS));

// ---- 供應商 ----
const vendors = {};
[['花蓮山海觀飯店', '住宿'], ['台東禾風新棧', '住宿'], ['清境佛羅倫斯', '住宿'],
 ['阿美麻糬風味餐廳', '餐廳'], ['九份阿柑姨', '餐廳'],
 ['太魯閣導覽門票', '門票'], ['日月潭遊湖船票', '門票'],
 ['大興遊覽車行', '租車'], ['新光產險', '保險'], ['自由行導遊工會', '導遊']]
  .forEach(([name, category]) => { vendors[name] = ins('vendors', { name, category, contact: '業務窗口', phone: '03-8000000', terms: '月結 30 天' }); });

// ---- 車輛（含一台證照已過期、一台快到期）----
const veh = {};
const vlist = [
  ['ABC-1234', '一號車', '9人座', 9, 6, '自有', d(200), d(150), d(120), d(120), 182000, -1],
  ['BCD-2345', '二號車', '9人座', 9, 6, '自有', d(90), d(20), d(60), d(60), 143500, -1],
  ['CDE-3456', '三號車', '中巴', 21, 12, '自有', d(300), d(-5), d(180), d(180), 264000, 45],   // 定檢已過期
  ['DEF-4567', '大巴一號', '大巴', 45, 30, '自有', d(400), d(35), d(35), d(35), 512000, 60],    // 三項快到期
  ['EFG-5678', '禮車', '轎車', 4, 2, '靠行', d(220), d(90), d(90), d(90), 96000, -1]
];
vlist.forEach(([plate, nickname, vtype, seats, luggage, ownership, lic, insp, comp, liab, odo, buf]) => {
  veh[plate] = ins('vehicles', { plate, nickname, vtype, seats, luggage, ownership,
    license_expiry: lic, inspection_expiry: insp, compulsory_expiry: comp, liability_expiry: liab, odo, buffer_min: buf });
});

// ---- 人員（含一位執業證過期的導遊）----
const drv = {};
const dlist = [
  ['王大明', 'driver', '正職', '0912-345-678', d(500), d(180), d(150), 2200, 'percent', 8],
  ['李志強', 'driver', '正職', '0922-333-444', d(450), d(60), d(200), 2200, 'percent', 8],
  ['張建國', 'driver', '特約', '0933-555-666', d(600), d(25), d(90), 2800, 'fixed', 500],
  ['吳俊宏', 'driver_guide', '正職', '0955-777-888', d(380), d(240), d(160), 2600, 'percent', 10],
  ['陳美惠', 'guide', '特約', '0966-111-222', '', d(-12), d(300), 2400, 'fixed', 800],   // 執業證已過期
  ['蔡雅婷', 'leader', '正職', '0977-999-000', '', d(320), d(280), 2500, 'none', 0]
];
dlist.forEach(([name, role_type, employ_type, phone, lic, pro, health, daily_rate, ct, cv]) => {
  drv[name] = ins('drivers', { name, role_type, employ_type, phone, line_uid: '',
    license_expiry: lic, pro_expiry: pro, health_expiry: health, daily_rate, commission_type: ct, commission_value: cv });
});

// ---- 客戶 ----
const cus = {};
[['林先生', 'individual', '0912-111-111'], ['周小姐', 'individual', '0922-222-222'],
 ['宏遠科技股份有限公司', 'company', '02-27000000'], ['聯合旅行社', 'agency', '02-25000000'],
 ['黃太太', 'individual', '0933-333-333'], ['王同學', 'individual', '0955-555-555']]
  .forEach(([name, ctype, phone]) => { cus[name] = ins('customers', { name, ctype, phone, first_order_date: d(-30),
    credit_terms: ctype === 'agency' ? '月結 45 天' : '' }); });

// ---- 行程商品 ----
const prod = {};
[['TP-1D', '台北市區包車一日遊', '包車', 1, '北部', '國內', '台灣', '台北', 6800, 0, 8, '9人座', ''],
 ['HL-2D', '花蓮太魯閣二日遊', '包車', 2, '東部', '國內', '台灣', '花蓮', 15800, 0, 8, '9人座', ''],
 ['TPE-AP', '桃園機場接送', '機場接送', 1, '北部', '國內', '台灣', '桃園', 2200, 0, 8, '9人座', ''],
 ['SM-3D', '中南部經典三日團', '團體行程', 3, '中部', '國內', '台灣', '日月潭,清境', 8800, 16, 40, '大巴', ''],
 ['TT-4D', '台東縱谷四日團', '團體行程', 4, '東部', '國內', '台灣', '台東,池上', 13500, 20, 45, '大巴', ''],
 ['JP-5D', '日本北海道賞楓五日', '出國團', 5, '', '東北亞', '日本', '札幌,小樽,富良野', 42800, 16, 32, '大巴',
  '免簽 90 天，護照效期須距回國日 6 個月以上'],
 ['KR-5D', '韓國首爾濟州五日', '出國團', 5, '', '東北亞', '韓國', '首爾,濟州', 32800, 16, 30, '大巴',
  '免簽 90 天，需事先申請 K-ETA'],
 ['VN-4D', '越南峴港四日', '出國團', 4, '', '東南亞', '越南', '峴港,會安', 21800, 12, 28, '中巴',
  '免簽 45 天'],
 ['IT-10D', '義大利深度十日', '出國團', 10, '', '歐洲', '義大利', '羅馬,佛羅倫斯,威尼斯', 108000, 16, 30, '大巴',
  '申根免簽 90 天，護照效期須距回國日 3 個月以上']]
  .forEach(([code, name, category, days, area, region, country, city, base_price, min_pax, max_pax, vehicle_type, visa_note]) => {
    prod[code] = ins('products', { code, name, category, days, area, region, country, city, visa_note,
      base_price, min_pax, max_pax, vehicle_type,
      includes: region === '國內' ? '車資、司機費、過路費、停車費' : '機票、住宿、餐食、門票、領隊導遊、旅責險',
      excludes: region === '國內' ? '餐食、門票、司機小費' : '個人消費、領隊導遊小費、簽證費',
      itinerary: `第 1 天　集合出發 → 主要景點 → 午餐 → 下午行程 → 入住飯店` });
  });

// ---- 出團梯次 ----
const tourA = ins('tours', { tour_code: nextSerial('T', d(12)), product_id: prod['SM-3D'], name: '中南部經典三日團（11/中梯）',
  start_date: d(12), end_date: d(14), min_pax: 16, max_pax: 40, price_adult: 8800, price_child: 7800,
  leader_id: drv['蔡雅婷'], guide_id: drv['陳美惠'], deadline: d(-1), status: 'open' });   // 判定日已過、人數不足
const tourB = ins('tours', { tour_code: nextSerial('T', d(25)), product_id: prod['TT-4D'], name: '台東縱谷四日團（12/初梯）',
  start_date: d(25), end_date: d(28), min_pax: 20, max_pax: 45, price_adult: 13500, price_child: 12000,
  leader_id: drv['蔡雅婷'], deadline: d(15), status: 'open', region: '國內', country: '台灣', is_abroad: 0 });

// 出國團兩個：北海道已成團並派了領隊；峴港還沒派領隊（系統會抓出來）
const tourJP = ins('tours', { tour_code: nextSerial('T', d(18)), product_id: prod['JP-5D'],
  name: '日本北海道賞楓五日（10/中梯）', start_date: d(18), end_date: d(22),
  min_pax: 16, max_pax: 32, price_adult: 42800, price_child: 39800,
  leader_id: drv['蔡雅婷'], deadline: d(4), status: 'confirmed',
  region: '東北亞', country: '日本', is_abroad: 1 });
const tourVN = ins('tours', { tour_code: nextSerial('T', d(40)), product_id: prod['VN-4D'],
  name: '越南峴港四日（11/初梯）', start_date: d(40), end_date: d(43),
  min_pax: 12, max_pax: 28, price_adult: 21800, price_child: 19800,
  deadline: d(28), status: 'open', region: '東南亞', country: '越南', is_abroad: 1 });

// ---- 訂單 ----
function makeOrder(o) {
  const prefix = { charter: 'CH', tour: 'TR', transfer: 'TF' }[o.otype];
  const id = ins('orders', { order_no: nextSerial(prefix, o.order_date), created_by: '系統示範', ...o });
  return id;
}

const orders = [];
// 包車單（含今天出車的）
orders.push(makeOrder({ order_date: d(-9), otype: 'charter', product_id: prod['TP-1D'], customer_id: cus['林先生'],
  customer_name: '林先生', contact: '0912-111-111', source: 'LINE', pax_adult: 6, pax_child: 2,
  start_date: d(0), end_date: d(0), amount: 7800, deposit_due: 2000, deposit_due_date: d(-5),
  balance_due_date: d(0), status: 'confirmed', contract_type: 'domestic', note: '有兩位長輩，行程放慢' }));

orders.push(makeOrder({ order_date: d(-6), otype: 'charter', product_id: prod['HL-2D'], customer_id: cus['周小姐'],
  customer_name: '周小姐', contact: '0922-222-222', source: '官網', pax_adult: 7,
  start_date: d(1), end_date: d(2), amount: 32800, deposit_due: 10000, deposit_due_date: d(-3),
  balance_due_date: d(1), status: 'confirmed', contract_type: 'domestic' }));

orders.push(makeOrder({ order_date: d(-4), otype: 'transfer', product_id: prod['TPE-AP'], customer_id: cus['宏遠科技股份有限公司'],
  customer_name: '宏遠科技股份有限公司', contact: '02-27000000', source: '同業', pax_adult: 4,
  start_date: d(0), end_date: d(0), amount: 2400, status: 'confirmed', contract_type: 'domestic',
  note: '接日本客戶，需英文溝通' }));

orders.push(makeOrder({ order_date: d(-2), otype: 'charter', product_id: prod['TP-1D'], customer_id: cus['黃太太'],
  customer_name: '黃太太', contact: '0933-333-333', source: '回頭客', pax_adult: 5,
  start_date: d(3), end_date: d(3), amount: 6800, deposit_due: 2000, deposit_due_date: d(1),
  balance_due_date: d(3), status: 'confirmed', contract_type: 'domestic' }));

// 這一張已成立但沒派車 —— 儀表板會抓出來
orders.push(makeOrder({ order_date: d(-1), otype: 'charter', product_id: prod['HL-2D'], customer_id: cus['聯合旅行社'],
  customer_name: '聯合旅行社', contact: '02-25000000', source: '同業', pax_adult: 8,
  start_date: d(5), end_date: d(6), amount: 30000, status: 'confirmed', contract_type: 'domestic',
  note: '同業月結，出車前確認接送點' }));

// 詢價中
orders.push(makeOrder({ order_date: d(0), otype: 'charter', customer_id: cus['王同學'],
  customer_name: '王同學', contact: '0955-555-555', source: '電話', pax_adult: 12,
  start_date: d(20), end_date: d(21), amount: 42000, status: 'inquiry', contract_type: 'domestic',
  note: '畢業旅行，還在比價' }));

// 團體報名（中南部團，湊不到 16 人）
const tourOrders = [
  ['林先生', 4, 0, 35200], ['周小姐', 2, 1, 25400], ['黃太太', 2, 0, 17600], ['王同學', 3, 0, 26400]
];
tourOrders.forEach(([name, a, c, amt]) => {
  orders.push(makeOrder({ order_date: d(-8), otype: 'tour', product_id: prod['SM-3D'], tour_id: tourA,
    customer_id: cus[name], customer_name: name, contact: '—', source: '官網',
    pax_adult: a, pax_child: c, start_date: d(12), end_date: d(14), amount: amt,
    deposit_due: Math.round(amt * 0.3), deposit_due_date: d(-3),
    balance_due_date: d(5), status: 'confirmed', contract_type: 'domestic' }));
});

// 台東團兩張
[['宏遠科技股份有限公司', 12, 0, 162000], ['聯合旅行社', 6, 2, 105000]].forEach(([name, a, c, amt]) => {
  orders.push(makeOrder({ order_date: d(-5), otype: 'tour', product_id: prod['TT-4D'], tour_id: tourB,
    customer_id: cus[name], customer_name: name, contact: '—', source: '同業',
    pax_adult: a, pax_child: c, start_date: d(25), end_date: d(28), amount: amt,
    deposit_due: Math.round(amt * 0.3), deposit_due_date: d(0), balance_due_date: d(18),
    status: 'confirmed', contract_type: 'domestic' }));
});

// 日本團的報名（出國團，契約走國外級距）
const jpOrders = [];
[['林先生', 2, 0, 85600], ['周小姐', 4, 0, 171200], ['黃太太', 2, 1, 125400], ['宏遠科技股份有限公司', 8, 0, 342400]]
  .forEach(([name, a, c, amt]) => {
    jpOrders.push(makeOrder({ order_date: d(-14), otype: 'tour', product_id: prod['JP-5D'], tour_id: tourJP,
      customer_id: cus[name], customer_name: name, contact: '—', source: '官網',
      pax_adult: a, pax_child: c, start_date: d(18), end_date: d(22), amount: amt,
      deposit_due: Math.round(amt * 0.3), deposit_due_date: d(-7), balance_due_date: d(11),
      status: 'confirmed', contract_type: 'abroad', country: '日本' }));
  });
orders.push(...jpOrders);

// 日本團的旅客名冊：刻意做出三種狀況 —— 齊全、護照效期不足、完全沒填護照
const jpPax = [
  ['林志豪', 'LIN CHIH HAO', '312345678', d(900), '已辦妥'],
  ['林王秀英', 'LIN WANG HSIU YING', '312345679', d(60), '已辦妥'],   // 護照效期不足回國日 +6 個月
  ['周雅雯', 'CHOU YA WEN', '', '', ''],                              // 完全沒填
  ['周冠廷', 'CHOU KUAN TING', '312345681', d(1200), '免簽']
];
jpPax.forEach(([name, name_en, pp, exp, visa], i) => {
  ins('order_pax', { order_id: jpOrders[i < 2 ? 0 : 1], name, name_en,
    nationality: '中華民國', passport_no: pp, passport_expiry: exp, visa_status: visa,
    id_no: pp ? `A1234567${i}` : '', birthday: `197${i}-0${i + 1}-1${i}`,
    gender: i % 2 ? '女' : '男', pax_type: 'adult',
    emergency_name: '家屬', emergency_phone: '0912-000-00' + i, room_type: '雙人房' });
});

// 日本團的成本：示範外幣報價（日幣）
ins('costs', { tour_id: tourJP, vendor_id: vendors['大興遊覽車行'], cost_date: d(-10), category: '交通',
  title: '北海道當地遊覽車 5 天', basis: 'fixed', currency: 'JPY', fx_rate: 0.21,
  unit_price: 480000, qty: 1, amount_foreign: 480000, amount: Math.round(480000 * 0.21), due_date: d(25) });
ins('costs', { tour_id: tourJP, vendor_id: vendors['清境佛羅倫斯'], cost_date: d(-10), category: '住宿',
  title: '札幌／富良野飯店 4 晚（雙人房）', basis: 'per_room', currency: 'JPY', fx_rate: 0.21,
  unit_price: 62000, qty: 8, amount_foreign: 496000, amount: Math.round(496000 * 0.21),
  is_pass_through: 1, due_date: d(14) });
ins('costs', { tour_id: tourJP, cost_date: d(-12), category: '交通',
  title: '台北－新千歲來回機票', basis: 'per_pax', currency: 'TWD', fx_rate: 1,
  unit_price: 18500, qty: 16, amount: 296000, is_pass_through: 1, due_date: d(8) });
ins('costs', { tour_id: tourJP, vendor_id: vendors['自由行導遊工會'], cost_date: d(-10), category: '導遊領隊',
  title: '領隊 5 天（含差旅）', basis: 'fixed', unit_price: 32000, qty: 1, amount: 32000 });
ins('costs', { tour_id: tourJP, vendor_id: vendors['新光產險'], cost_date: d(-10), category: '保險',
  title: '旅責險（國外）', basis: 'per_pax', unit_price: 260, qty: 16, amount: 4160 });

// 上個月已完成的單（讓損益有東西看）
for (let i = 1; i <= 6; i++) {
  const amt = 6000 + i * 1300;
  const id = makeOrder({ order_date: d(-40 + i), otype: 'charter', product_id: prod['TP-1D'],
    customer_id: cus['林先生'], customer_name: `散客 ${i} 號`, contact: '—', source: '官網',
    pax_adult: 4 + (i % 4), start_date: d(-30 + i), end_date: d(-30 + i), amount: amt,
    status: 'done', contract_type: 'domestic' });
  db.prepare(`INSERT INTO payments(order_id,pay_date,kind,method,amount,receipt_type,created_by)
              VALUES(?,?,'balance','匯款',?, 'invoice','系統示範')`).run(id, d(-30 + i), amt);
  ins('costs', { order_id: id, vendor_id: vendors['大興遊覽車行'], cost_date: d(-30 + i), category: '交通',
    title: '外調車資', basis: 'fixed', unit_price: Math.round(amt * 0.45), qty: 1, amount: Math.round(amt * 0.45),
    paid: 1, paid_date: d(-25 + i) });
}

// ---- 旅客名冊 ----
const paxNames = ['林志豪', '林王秀英', '林佳穎', '林建宏', '陳品妤', '陳柏翰', '劉語彤', '劉宗翰'];
const o1 = orders[0];
paxNames.slice(0, 8).forEach((name, i) => {
  ins('order_pax', { order_id: o1, name,
    // 故意留兩位沒有證號 —— 名冊檢查與投保清單會抓出來
    id_no: i < 6 ? `A12345678${i}` : '', birthday: i < 6 ? `198${i}-0${(i % 9) + 1}-1${i}` : '',
    gender: i % 2 ? '女' : '男', pax_type: i >= 6 ? 'child' : 'adult',
    phone: i === 0 ? '0912-111-111' : '', emergency_name: i < 6 ? '林先生' : '', emergency_phone: i < 6 ? '0912-111-111' : '',
    diet: i === 1 ? '素食' : '', room_type: i < 2 ? '雙人房' : '' });
});

// ---- 收款 ----
db.prepare(`INSERT INTO payments(order_id,pay_date,kind,method,amount,receipt_type,receipt_no,created_by)
            VALUES(?,?,'deposit','LINE Pay',?, 'invoice','AB12345678','陳業務')`).run(o1, d(-5), 2000);
db.prepare(`INSERT INTO payments(order_id,pay_date,kind,method,amount,receipt_type,created_by)
            VALUES(?,?,'deposit','匯款',?, 'invoice','陳業務')`).run(orders[1], d(-3), 10000);

// ---- 團體成本（示範固定／每人／每房三種基礎）----
ins('costs', { tour_id: tourA, vendor_id: vendors['大興遊覽車行'], cost_date: d(-3), category: '交通',
  title: '45 人座遊覽車 3 天', basis: 'fixed', unit_price: 42000, qty: 1, amount: 42000, due_date: d(20) });
ins('costs', { tour_id: tourA, vendor_id: vendors['自由行導遊工會'], cost_date: d(-3), category: '導遊領隊',
  title: '導遊 + 領隊 3 天', basis: 'fixed', unit_price: 21000, qty: 1, amount: 21000, due_date: d(20) });
ins('costs', { tour_id: tourA, vendor_id: vendors['清境佛羅倫斯'], cost_date: d(-3), category: '住宿',
  title: '雙人房 2 晚', basis: 'per_room', unit_price: 4200, qty: 6, amount: 25200, is_pass_through: 1, due_date: d(16) });
ins('costs', { tour_id: tourA, vendor_id: vendors['阿美麻糬風味餐廳'], cost_date: d(-3), category: '餐食',
  title: '合菜 5 餐', basis: 'per_pax', unit_price: 1500, qty: 11, amount: 16500, is_pass_through: 1, due_date: d(16) });
ins('costs', { tour_id: tourA, vendor_id: vendors['日月潭遊湖船票'], cost_date: d(-3), category: '門票',
  title: '日月潭遊湖 + 纜車', basis: 'per_pax', unit_price: 780, qty: 11, amount: 8580, is_pass_through: 1 });
ins('costs', { tour_id: tourA, vendor_id: vendors['新光產險'], cost_date: d(-3), category: '保險',
  title: '旅責險', basis: 'per_pax', unit_price: 120, qty: 11, amount: 1320 });

ins('costs', { tour_id: tourB, vendor_id: vendors['大興遊覽車行'], cost_date: d(-2), category: '交通',
  title: '45 人座遊覽車 4 天', basis: 'fixed', unit_price: 58000, qty: 1, amount: 58000, due_date: d(35) });
ins('costs', { tour_id: tourB, vendor_id: vendors['台東禾風新棧'], cost_date: d(-2), category: '住宿',
  title: '雙人房 3 晚', basis: 'per_room', unit_price: 4800, qty: 10, amount: 48000, is_pass_through: 1, due_date: d(30) });
ins('costs', { tour_id: tourB, vendor_id: vendors['太魯閣導覽門票'], cost_date: d(-2), category: '門票',
  title: '景點套票', basis: 'per_pax', unit_price: 950, qty: 20, amount: 19000, is_pass_through: 1 });

// 包車單的現場成本
ins('costs', { order_id: orders[1], vendor_id: vendors['花蓮山海觀飯店'], cost_date: d(-1), category: '住宿',
  title: '司機住宿 1 晚', basis: 'fixed', unit_price: 1400, qty: 1, amount: 1400, due_date: d(20) });

// ---- 派車單 ----
function makeDispatch(o) {
  const no = nextSerial('DP', o.start_at.slice(0, 10));
  return ins('dispatches', { dispatch_no: no, dispatch_date: o.start_at.slice(0, 10), ...o });
}

// 今天：兩趟，其中一趟排給同一位司機造成班間休息不足
const dp1 = makeDispatch({ order_id: orders[0], title: '台北市區一日遊', start_at: at(0, '08:00'), end_at: at(0, '18:00'),
  vehicle_id: veh['ABC-1234'], driver_id: drv['王大明'], pax: 8, place_from: '台北車站', place_to: '九份／十分',
  pickup_note: '客人有兩位長輩，車停到門口；備礦泉水 8 瓶', status: 'accepted',
  driver_fee: 2200, toll: 320, parking: 260, fuel: 1800, accepted_at: at(-1, '20:14'), sent_at: at(-1, '19:52') });

const dp2 = makeDispatch({ order_id: orders[2], title: '桃園機場接機', start_at: at(0, '19:30'), end_at: at(0, '22:00'),
  vehicle_id: veh['BCD-2345'], driver_id: drv['王大明'], pax: 4, place_from: '桃園機場 T2', place_to: '台北君悅',
  pickup_note: '日本客戶，接機牌寫 HIROSE 樣', status: 'sent',
  flight_no: 'BR189', flight_dir: 'arrival', terminal: '第二航廈 入境大廳 A', sched_time: at(0, '19:15'),
  pickup_point: '桃園機場 T2 入境 A 出口', dropoff_point: '台北君悅酒店', meet_sign: 'HIROSE 様',
  driver_fee: 1200, toll: 180, parking: 100, fuel: 600, sent_at: at(0, '09:10') });

// 今天另一班接機已經延誤：飛機晚了 70 分鐘，車還沒跟著推 —— 儀表板與接送機看板都會點名這一班
makeDispatch({ order_id: orders[3], title: '桃園機場接機（班機延誤）', start_at: at(0, '14:00'), end_at: at(0, '16:30'),
  vehicle_id: veh['EFG-5678'], driver_id: drv['吳俊宏'], pax: 2, place_from: '桃園機場 T1', place_to: '台北文華東方',
  flight_no: 'CI104', flight_dir: 'arrival', terminal: '第一航廈', sched_time: at(0, '13:40'),
  actual_time: at(0, '14:50'), flight_status: 'delayed',
  pickup_point: '桃園機場 T1 入境 B 出口', meet_sign: '王先生', status: 'accepted',
  driver_fee: 1400, toll: 180, parking: 100, fuel: 700, sent_at: at(-1, '21:00'), accepted_at: at(-1, '21:12') });

// 明天的送機：出發前要提醒的是「幾點起飛」，不是「幾點抵達」
makeDispatch({ order_id: orders[0], title: '桃園機場送機', start_at: at(1, '05:30'), end_at: at(1, '07:30'),
  vehicle_id: veh['BCD-2345'], driver_id: drv['吳俊宏'], pax: 4, place_from: '台北君悅酒店', place_to: '桃園機場 T2',
  flight_no: 'BR190', flight_dir: 'departure', terminal: '第二航廈', sched_time: at(1, '08:30'),
  pickup_point: '台北君悅酒店大廳', dropoff_point: '桃園機場 T2 出境 4 號報到櫃檯',
  pickup_note: '起飛前三小時抵達，行李四大件', status: 'sent',
  driver_fee: 1200, toll: 180, parking: 0, fuel: 600, sent_at: at(0, '15:00') });

// 明後天：花蓮兩日遊（長途，未拆分段 → 會被工時檢核抓到）
const dp3 = makeDispatch({ order_id: orders[1], title: '花蓮太魯閣二日遊', start_at: at(1, '07:00'), end_at: at(1, '19:00'),
  vehicle_id: veh['ABC-1234'], driver_id: drv['李志強'], pax: 7, place_from: '台北', place_to: '花蓮',
  pickup_note: '蘇花改路段注意落石管制', status: 'sent',
  driver_fee: 2200, toll: 480, parking: 150, fuel: 2600, sent_at: at(-1, '18:00') });
makeDispatch({ order_id: orders[1], title: '花蓮太魯閣二日遊（第二天）', start_at: at(2, '08:00'), end_at: at(2, '20:00'),
  vehicle_id: veh['ABC-1234'], driver_id: drv['李志強'], pax: 7, place_from: '花蓮', place_to: '台北',
  status: 'draft', driver_fee: 2200, toll: 480, parking: 150, fuel: 2600 });

// 第三天：故意做出一組時間重疊（同一台車）—— 看板會標紅
makeDispatch({ order_id: orders[3], title: '台北市區一日遊', start_at: at(3, '08:30'), end_at: at(3, '17:30'),
  vehicle_id: veh['BCD-2345'], driver_id: drv['張建國'], pax: 5, place_from: '內湖', place_to: '陽明山',
  status: 'draft', driver_fee: 2800, toll: 200, parking: 300, fuel: 1500 });
makeDispatch({ title: '公司員工旅遊接駁（內部調度）', start_at: at(3, '15:00'), end_at: at(3, '21:00'),
  vehicle_id: veh['BCD-2345'], driver_id: drv['吳俊宏'], pax: 6, place_from: '南港', place_to: '烏來',
  status: 'draft', driver_fee: 2600, toll: 150, parking: 200, fuel: 1200 });

// 中南部團的大巴
makeDispatch({ tour_id: tourA, title: '中南部經典三日團', start_at: at(12, '06:30'), end_at: at(14, '20:00'),
  vehicle_id: veh['DEF-4567'], driver_id: drv['吳俊宏'], guide_id: drv['陳美惠'], pax: 11,
  place_from: '台北車站東三門', place_to: '日月潭／清境', status: 'draft',
  driver_fee: 7800, toll: 1600, parking: 800, fuel: 9500 });

// 已完成的一趟（讓工時報表有連續駕駛的例子）
const dpPast = makeDispatch({ title: '南投接送（已完成）', start_at: at(-2, '06:00'), end_at: at(-2, '17:30'),
  vehicle_id: veh['CDE-3456'], driver_id: drv['王大明'], pax: 18, place_from: '台北', place_to: '清境',
  status: 'done', driver_fee: 2200, toll: 620, parking: 200, fuel: 3200, odo_start: 263400, odo_end: 263920 });
// 這一趟有拆分段，是「排得對」的示範
[[at(-2, '06:00'), at(-2, '09:30'), 1, '台北', '休息站'],
 [at(-2, '09:30'), at(-2, '10:05'), 0, '', ''],
 [at(-2, '10:05'), at(-2, '13:00'), 1, '休息站', '清境'],
 [at(-2, '13:00'), at(-2, '14:00'), 0, '', ''],
 [at(-2, '14:00'), at(-2, '17:30'), 1, '清境', '台北']]
  .forEach(([s, e, driving, from, to], i) => ins('dispatch_legs', {
    dispatch_id: dpPast, seq: i + 1, start_at: s, end_at: e, is_driving: driving,
    place_from: from, place_to: to, note: driving ? '駕駛' : '休息' }));

// ---- 保單（台東團已投保、中南部團還沒）----
ins('policies', { tour_id: tourB, kind: '旅責險', insurer: '新光產險', policy_no: 'TL-2026-008812',
  pax_count: 20, start_date: d(25), end_date: d(28), premium: 2400,
  coverage_death: 2000000, coverage_medical: 30000, status: 'insured' });
ins('policies', { tour_id: tourJP, kind: '旅責險', insurer: '新光產險', policy_no: 'TL-2026-009104',
  pax_count: 16, start_date: d(18), end_date: d(22), premium: 4160,
  coverage_death: 2000000, coverage_medical: 30000, status: 'insured' });
ins('policies', { kind: '履約保證', insurer: '中華民國旅行業品保協會', policy_no: 'GT-2026-0417',
  start_date: d(-200), end_date: d(165), premium: 60000, status: 'insured', note: '公司年度履約保證' });

// ---- 交車／還車驗車紀錄 ----
// 已完成的那一趟留了完整的一組：出車前的車況、收車後的里程與新增車損。
// 「刮痕是不是本來就有」這種爭議，只有交車當下拍過才說得清楚。
ins('vehicle_checks', { dispatch_id: dpPast, vehicle_id: veh['CDE-3456'], kind: 'out',
  check_at: at(-2, '05:40'), place: '公司車庫', odo: 263400, fuel_level: 100, cleanliness: '良好',
  items: '行照,保險卡,備胎,滅火器,行車紀錄器', signer_name: '王大明', checker_name: '林調度',
  damage: '左後車門既有淺刮痕一道（前次已登記）', note: '出車前加滿油' });
ins('vehicle_checks', { dispatch_id: dpPast, vehicle_id: veh['CDE-3456'], kind: 'in',
  check_at: at(-2, '18:10'), place: '公司車庫', odo: 263920, fuel_level: 35, cleanliness: '需清潔',
  items: '行照,保險卡,備胎,滅火器,行車紀錄器', signer_name: '王大明', checker_name: '林調度',
  damage: '右前保桿新增擦痕約 8 公分，客人停車場擦撞', note: '已開立異常單追蹤' });

// ---- 線上預訂（官網送進來的）----
const bkNew = [
  { btype: 'charter', name: '周小姐', phone: '0987-111-222', email: '', line_id: 'chou_travel',
    start_date: d(9), end_date: d(10), days: 2, pax_adult: 6, pax_child: 2, luggage: 6,
    quote_amount: 13200, note: '想去宜蘭，有兩位小孩需要安全座椅' },
  { btype: 'transfer', name: '林先生', phone: '0922-333-444', email: 'lin@example.com', line_id: '',
    start_date: d(4), end_date: d(4), days: 1, pax_adult: 3, luggage: 4,
    flight_no: 'JX822', pickup_point: '桃園機場 T1', dropoff_point: '台中逢甲',
    quote_amount: 2500, note: '班機下午 3 點到，行李較多' },
  { btype: 'charter', name: 'Wang', phone: '', email: 'wang@example.com', line_id: '',
    start_date: d(30), end_date: d(30), days: 1, pax_adult: 2,
    quote_amount: 6000, note: 'Test message', status: 'rejected',
    reject_reason: '重複送單，同一位客人已於前一日聯繫過', handled_by: '陳業務', handled_at: at(-1, '10:05') }
];
bkNew.forEach(b => ins('bookings', {
  booking_no: nextSerial('BK', b.start_date),
  status: 'new', ip: '203.0.113.10',
  quote_detail: JSON.stringify({ total: b.quote_amount, lines: [{ label: '系統試算', amount: b.quote_amount }] }),
  ...b
}));

// ---- 異常 ----
ins('issues', { issue_no: nextSerial('IS', d(-2)), issue_date: d(-2), dispatch_id: dpPast, category: '車輛故障',
  severity: 'high', title: '三號車冷氣不冷，客人反映', detail: '回程時後座冷氣出風微弱，客人抱怨。',
  status: 'handling', resolution: '已預約 11/5 進廠檢修冷氣壓縮機。', cost: 0 });
ins('issues', { issue_no: nextSerial('IS', d(-6)), issue_date: d(-6), category: '客訴',
  severity: 'normal', title: '司機遲到 20 分鐘', detail: '客人反映接送晚了 20 分鐘。',
  status: 'closed', resolution: '已致電道歉並退還 500 元。', cost: 500, closed_at: `${d(-5)} 10:20` });

// ---- 系統設定的示範值 ----
// 緊急專線與公司電話沒填的話，出團資訊包上的緊急聯絡卡會是一張沒有號碼的卡。
const { setSetting } = require('../src/db');
setSetting('company_phone', '02-2712-3456');
setSetting('emergency_hotline', '0800-123-456');
setSetting('company_line', '@tourcare');

console.log(`完成。訂單 ${db.prepare('SELECT COUNT(*) n FROM orders').get().n} 張、`
  + `派車單 ${db.prepare('SELECT COUNT(*) n FROM dispatches').get().n} 張、`
  + `梯次 ${db.prepare('SELECT COUNT(*) n FROM tours').get().n} 個。`);
console.log('帳號：admin/admin123（管理員）、dispatch/123456（調度）、sales/123456（業務）、acct/123456（財務）');
