// 時區固定台北：主機時區是 UTC，若不指定，SQLite 的 datetime('now','localtime')
// 與 Node 的 new Date() 都會慢 8 小時 —— 台北時間 00:00~08:00 出的車會被記成前一天，
// 派車看板、司機工時、當日備份與到期提醒全部會錯一天。
// 這行必須在 require('better-sqlite3') 之前，SQLite 的 localtime 是啟動時讀 TZ 決定的。
process.env.TZ = process.env.TZ || 'Asia/Taipei';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'tourcare.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 5000');

db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));

// 既有資料庫的欄位遷移（日後新增欄位補在這裡，新裝直接走 schema.sql）
function ensureColumns(table, cols) {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  for (const [name, ddl] of Object.entries(cols)) {
    if (!existing.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  }
}

// ---- 國外行程 ----
// 一開始只做了國內包車，但旅行社的主力往往是出國團。差別不只是「地點比較遠」：
// 要管目的地國家、要有領隊、旅客要護照與英文姓名、護照效期不足會被航空公司拒絕登機、
// 成本常常是外幣報價。這幾件事各自都會在出發前一天變成災難，所以都補進資料裡。
ensureColumns('products', {
  region: "TEXT NOT NULL DEFAULT ''",        // 國內／東北亞／東南亞／歐洲／美洲…
  country: "TEXT NOT NULL DEFAULT ''",       // 目的地國家
  city: "TEXT NOT NULL DEFAULT ''",          // 主要城市（可多個，逗號分隔）
  visa_note: "TEXT NOT NULL DEFAULT ''"      // 簽證說明（免簽／落地簽／需送件天數）
});
ensureColumns('tours', {
  region: "TEXT NOT NULL DEFAULT ''",
  country: "TEXT NOT NULL DEFAULT ''",
  // 出國團依旅行業管理規則應派遣領隊隨團服務；這個旗標讓系統知道要不要檢查
  is_abroad: 'INTEGER NOT NULL DEFAULT 0'
});
ensureColumns('orders', {
  country: "TEXT NOT NULL DEFAULT ''"        // 目的地（空＝依行程／梯次帶出）
});
ensureColumns('order_pax', {
  name_en: "TEXT NOT NULL DEFAULT ''",       // 英文姓名（機票開票用，須與護照一致）
  nationality: "TEXT NOT NULL DEFAULT '中華民國'",
  passport_no: "TEXT NOT NULL DEFAULT ''",
  passport_expiry: "TEXT NOT NULL DEFAULT ''",
  visa_status: "TEXT NOT NULL DEFAULT ''"    // 免簽／已辦妥／辦理中／待送件／不需要
});
// 國外成本多半以外幣報價，但帳仍以台幣為準：
// amount 永遠是換算後的台幣，外幣金額與匯率另存，對帳時才知道當初是怎麼算的。
ensureColumns('costs', {
  currency: "TEXT NOT NULL DEFAULT 'TWD'",
  fx_rate: 'REAL NOT NULL DEFAULT 1',
  amount_foreign: 'REAL NOT NULL DEFAULT 0'
});

// ---- 接送機 ----
// 接機這件事跟一般包車不一樣的地方只有一個：出車時間不是我們決定的，是飛機決定的。
// 航班延誤兩小時，這台車後面接的三張單全部要往後移；沒有航班號與表定時間，
// 調度員連「該不該移」都判斷不了，只能等旅客打電話進來說人還在機場。
ensureColumns('dispatches', {
  flight_no: "TEXT NOT NULL DEFAULT ''",          // 航班編號，例：BR225
  flight_dir: "TEXT NOT NULL DEFAULT ''",         // '' 非接送機／arrival 接機／departure 送機
  terminal: "TEXT NOT NULL DEFAULT ''",           // 航廈／出入境門
  sched_time: "TEXT NOT NULL DEFAULT ''",         // 航班表定抵達（接機）或起飛（送機）
  actual_time: "TEXT NOT NULL DEFAULT ''",        // 實際抵達／起飛，延誤時填這裡
  flight_status: "TEXT NOT NULL DEFAULT ''",      // '' 未確認／on_time 準點／delayed 延誤／landed 已抵達／cancelled 航班取消
  pickup_point: "TEXT NOT NULL DEFAULT ''",       // 上車點（第一航廈 1 號門…）
  dropoff_point: "TEXT NOT NULL DEFAULT ''",      // 下車點
  meet_sign: "TEXT NOT NULL DEFAULT ''"           // 接機舉牌名稱
});

// ---- 線上預訂的內部備註 ----
// bookings.note 是客人自己打的內容，屬於「他當初送出什麼」的憑據，不該被內勤改掉。
// 內勤聯繫過程要記的事（打過幾次電話、報了什麼價）另外放一欄。
ensureColumns('bookings', {
  staff_note: "TEXT NOT NULL DEFAULT ''"
});

// ---- 在地緊急聯絡 ----
// 出事的時候旅客手上要有一支打得通的電話。出國團尤其如此：
// 台灣的辦公室電話在當地不一定撥得通，也不一定有人接。
ensureColumns('tours', {
  local_contact: "TEXT NOT NULL DEFAULT ''",      // 當地聯絡人（地接社、領隊）
  local_phone: "TEXT NOT NULL DEFAULT ''"         // 當地聯絡電話（含國碼）
});

// ---- JWT 密鑰 ----
// 正式環境一定要用 .env 給；沒給就拒絕啟動，免得整站的登入權杖用一個公開的預設值簽出來。
// 開發環境自動產一組存在 data/.secret，重啟後登入狀態才不會每次失效。
let SECRET = process.env.JWT_SECRET || '';
if (!SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.error('未設定 JWT_SECRET，正式環境拒絕啟動。請在 .env 加上一組隨機字串。');
    process.exit(1);
  }
  const f = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(f)) SECRET = fs.readFileSync(f, 'utf8').trim();
  else { SECRET = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, SECRET, { mode: 0o600 }); }
}

// ---- 設定 ----

function getSetting(key, fallback = '') {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}
function setSettingDefault(key, value) {
  db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(key, String(value));
}

// 登入頁與介面文字（可在系統設定改）
const UI_TEXT_KEYS = ['ui_login_title', 'ui_login_sub', 'ui_demo_hint'];

// 下拉選項類的設定，值是用換行分隔的清單
const LIST_KEYS = {
  vehicle_types: '轎車\n9人座\n中巴\n大巴\n禮車',
  order_sources: '官網\nLINE\n電話\n同業\n回頭客\n旅展',
  cost_categories: '住宿\n餐食\n門票\n交通\n導遊領隊\n保險\n雜支\n其他',
  vendor_categories: '住宿\n餐廳\n門票\n租車\n保險\n導遊\n其他',
  issue_categories: '客訴\n車輛故障\n司機\n供應商\n天候\n行程異動\n其他',
  areas: '北部\n中部\n南部\n東部\n離島',
  regions: '國內\n東北亞\n東南亞\n南亞\n中東\n歐洲\n美洲\n紐澳\n非洲',
  countries: '台灣\n日本\n韓國\n越南\n泰國\n新加坡\n馬來西亞\n印尼\n菲律賓\n柬埔寨\n香港\n澳門\n中國大陸\n印度\n尼泊爾\n土耳其\n阿聯（杜拜）\n義大利\n法國\n西班牙\n德國\n瑞士\n奧地利\n捷克\n英國\n荷比盧\n北歐四國\n希臘\n美國\n加拿大\n墨西哥\n祕魯\n澳洲\n紐西蘭\n埃及\n摩洛哥\n南非',
  visa_statuses: '免簽\n電子簽\n落地簽\n已辦妥\n辦理中\n待送件\n不需要',
  currencies: 'TWD\nJPY\nUSD\nEUR\nKRW\nTHB\nVND\nSGD\nMYR\nHKD\nCNY\nGBP\nAUD\nNZD',
  pay_methods: '現金\n匯款\n刷卡\nLINE Pay\n支票'
};

function seedDefaults() {
  setSettingDefault('company_name', 'TourCare 旅遊包車');
  setSettingDefault('ui_login_title', 'TourCare');
  setSettingDefault('ui_login_sub', '旅遊包車營運管理系統');
  setSettingDefault('audit_retention_days', '730');
  setSettingDefault('notify_retention_days', '180');
  // 排班：同一台車前後兩趟之間至少要留的分鐘數（回場、加油、洗車、交接）
  setSettingDefault('vehicle_buffer_min', '30');
  // 同一位司機前後兩趟之間的最小間隔（不是法定休息，是現實上人要移動）
  setSettingDefault('driver_gap_min', '30');
  // 工時法規門檻（汽車運輸業管理規則的駕駛時間限制；數字可依主管機關函釋調整）
  setSettingDefault('hos_continuous_max_min', '240');   // 連續駕車上限 4 小時
  setSettingDefault('hos_break_min', '30');             // 連續駕車後應休息 30 分鐘
  setSettingDefault('hos_daily_drive_max_min', '600');  // 每日駕車上限 10 小時
  setSettingDefault('hos_daily_rest_min', '600');       // 兩班之間應有連續 10 小時休息
  setSettingDefault('hos_max_consecutive_days', '6');   // 連續出勤上限天數（第 7 日應休息）
  // 證照／保險到期提前提醒天數
  setSettingDefault('expiry_warn_days', '45');
  // 旅責險法定最低保額（旅行業管理規則）：意外死殘 200 萬、意外醫療 3 萬
  setSettingDefault('policy_min_death', '2000000');
  setSettingDefault('policy_min_medical', '30000');
  // 營業稅：旅行業以「代收轉付以外的服務費收入」為銷售額，稅率 5%
  setSettingDefault('vat_rate', '5');
  // 成團試算時，每房以幾人計（住宿成本攤回每人）
  setSettingDefault('pax_per_room', '2');
  // 出國團：護照效期須距回國日至少幾個月（多數國家要求 6 個月，日韓等地 3 個月即可）
  setSettingDefault('passport_min_months', '6');
  // 線上預訂：官網 /book.html 送進來的詢價，先落在 bookings，內勤確認才轉訂單
  setSettingDefault('booking_enabled', '1');
  setSettingDefault('booking_min_lead_days', '1');    // 最少提前幾天才收線上預訂
  setSettingDefault('booking_pax_per_car', '8');      // 每車可載客數（不含司機），用來算需要幾台車
  setSettingDefault('booking_day_rate', '6000');      // 沒指定行程時的每車每日車資
  setSettingDefault('booking_transfer_rate', '2500'); // 單程接送機每車費用
  setSettingDefault('booking_driver_stay', '1200');   // 過夜行程的司機每晚住宿
  setSettingDefault('booking_notice', '線上預訂送出後為「詢價」，專人確認車輛與價格後才成立訂單。');
  // 出團資訊包與緊急聯絡卡
  setSettingDefault('emergency_hotline', '');         // 24 小時緊急專線
  setSettingDefault('company_phone', '');
  setSettingDefault('company_line', '');
  setSettingDefault('local_notes_domestic', '上車前請再確認車牌與司機姓名。\n行李請放後車廂，貴重物品隨身攜帶。\n國道行駛全程請繫安全帶。');
  setSettingDefault('local_notes_abroad', '護照與登機證請隨身攜帶，不要放託運行李。\n當地緊急電話與領隊手機請先存進手機。\n當地交通方向與台灣可能相反，下車後請注意來車方向。\n用藥、電池與液體請依航空公司規定分裝。');
  setSettingDefault('line_token', '');
  for (const [k, v] of Object.entries(LIST_KEYS)) setSettingDefault(k, v);
}
seedDefaults();

function getList(key) {
  return getSetting(key, LIST_KEYS[key] || '').split('\n').map(s => s.trim()).filter(Boolean);
}

// 解約違約金級距：第一次啟動帶入交通部定型化契約的公告級距。
// 之後使用者在系統設定改過的內容不會被蓋掉（只在整張表是空的時候種）。
function seedRefundRules() {
  if (db.prepare('SELECT COUNT(*) n FROM refund_rules').get().n) return;
  const ins = db.prepare('INSERT INTO refund_rules(contract_type,min_days,max_days,percent,label) VALUES(?,?,?,?,?)');
  const rows = [
    // 國外旅遊定型化契約：旅客解約的違約金比例
    ['abroad', 41, 9999, 5, '出發日前 41 日以上'],
    ['abroad', 31, 40, 10, '出發日前 31~40 日'],
    ['abroad', 21, 30, 20, '出發日前 21~30 日'],
    ['abroad', 2, 20, 30, '出發日前 2~20 日'],
    ['abroad', 1, 1, 50, '出發日前 1 日'],
    ['abroad', 0, 0, 100, '出發當日'],
    ['abroad', -1, -1, 100, '出發後或未通知不參加'],
    // 國內旅遊定型化契約
    ['domestic', 21, 9999, 5, '出發日前 21 日以上'],
    ['domestic', 11, 20, 10, '出發日前 11~20 日'],
    ['domestic', 4, 10, 20, '出發日前 4~10 日'],
    ['domestic', 2, 3, 30, '出發日前 2~3 日'],
    ['domestic', 1, 1, 50, '出發日前 1 日'],
    ['domestic', 0, 0, 100, '出發當日'],
    ['domestic', -1, -1, 100, '出發後或未通知不參加']
  ];
  const tx = db.transaction(() => rows.forEach(r => ins.run(...r)));
  tx();
}
seedRefundRules();

// ---- 稽核軌跡 ----

function audit(actorType, actorId, actorName, action) {
  db.prepare('INSERT INTO audit_logs(actor_type,actor_id,actor_name,action) VALUES(?,?,?,?)')
    .run(actorType, actorId ?? null, actorName || '', action);
}

// ---- 日期與時間工具 ----
// 全站的「時間點」格式是 'YYYY-MM-DD HH:MM'。固定長度、固定時區，
// 所以字串比大小就等於時間比大小 —— 排班重疊、工時區間都直接用 SQL 比較，不必轉物件。

const pad = n => String(n).padStart(2, '0');

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function nowStamp() {
  const d = new Date();
  return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function thisMonth() { return today().slice(0, 7); }

// 'YYYY-MM-DD' 或 'YYYY-MM-DD HH:MM' → 分鐘數（以 1970-01-01 為基準）。
// 只用來算差值與加減，不涉及時區換算，所以用 UTC 建構避免夏令／時區干擾。
function toMinutes(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) / 60000);
}
function fromMinutes(min) {
  const d = new Date(min * 60000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
function addMinutes(stamp, min) { const t = toMinutes(stamp); return t === null ? '' : fromMinutes(t + min); }
function shiftDate(dateStr, days) { const t = toMinutes(dateStr); return t === null ? '' : fromMinutes(t + days * 1440).slice(0, 10); }
function dateDiff(a, b) {   // b - a，以天為單位
  const ta = toMinutes(a), tb = toMinutes(b);
  if (ta === null || tb === null) return null;
  return Math.round((tb - ta) / 1440);
}
function minutesBetween(a, b) {
  const ta = toMinutes(a), tb = toMinutes(b);
  if (ta === null || tb === null) return 0;
  return tb - ta;
}
// 「4 小時 0 分」讀起來卡，整點就只講小時；不到一小時就只講分鐘。
function fmtDuration(min) {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r} 分鐘`;
  return r ? `${h} 小時 ${r} 分` : `${h} 小時`;
}
function weekRange(dateStr) {
  const t = toMinutes(dateStr);
  const dow = new Date(t * 60000).getUTCDay();          // 0=週日
  const offset = dow === 0 ? -6 : 1 - dow;              // 以週一為一週起點
  const start = fromMinutes(t + offset * 1440).slice(0, 10);
  return { start, end: shiftDate(start, 6) };
}
// 兩個區間是否重疊（端點相接不算重疊：11:00 收車、11:00 出車是接得上的）
function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

// ---- 單號 ----
// 每個前綴每年一組序號，例如 CH2608-0007。用交易包住讀寫，同時開兩張單也不會撞號。
const nextSerial = db.transaction((prefix, dateStr) => {
  const period = (dateStr || today()).slice(2, 7).replace('-', '');   // 'YYMM'
  db.prepare('INSERT OR IGNORE INTO serials(prefix,period,seq) VALUES(?,?,0)').run(prefix, period);
  db.prepare('UPDATE serials SET seq = seq + 1 WHERE prefix = ? AND period = ?').run(prefix, period);
  const { seq } = db.prepare('SELECT seq FROM serials WHERE prefix = ? AND period = ?').get(prefix, period);
  return `${prefix}${period}-${String(seq).padStart(4, '0')}`;
});

module.exports = {
  db, SECRET, ensureColumns,
  getSetting, setSetting, getList, LIST_KEYS, UI_TEXT_KEYS,
  audit, nextSerial,
  today, nowStamp, thisMonth, toMinutes, fromMinutes, addMinutes, shiftDate,
  dateDiff, minutesBetween, fmtDuration, weekRange, overlaps
};
