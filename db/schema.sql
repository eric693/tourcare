-- TourCare 旅遊包車營運管理系統
-- 時間欄位一律存台北時間的字串（server 端 TZ 固定 Asia/Taipei，見 src/db.js 開頭說明）
-- 日期 'YYYY-MM-DD'；時間點 'YYYY-MM-DD HH:MM'（分鐘精度，排班比對用字串比大小即可）

PRAGMA foreign_keys = ON;

-- ============ 帳號與系統 ============

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',          -- admin / staff
  title TEXT NOT NULL DEFAULT '',
  permissions TEXT NOT NULL DEFAULT '[]',      -- JSON 陣列：可用模組
  readonly_modules TEXT NOT NULL DEFAULT '[]', -- JSON 陣列：看得到但不能改
  driver_id INTEGER,                           -- 若此帳號本人是司機／導遊，指向 drivers
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_type TEXT NOT NULL DEFAULT 'staff',
  actor_id INTEGER,
  actor_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

-- 單號流水（每個前綴每年一組序號）
CREATE TABLE IF NOT EXISTS serials (
  prefix TEXT NOT NULL,
  period TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (prefix, period)
);

-- ============ 資源：車輛、人員、供應商 ============

CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plate TEXT NOT NULL UNIQUE,                  -- 車牌
  nickname TEXT NOT NULL DEFAULT '',
  vtype TEXT NOT NULL DEFAULT '9人座',         -- 轎車／9人座／中巴／大巴／禮車
  seats INTEGER NOT NULL DEFAULT 9,            -- 含司機的核定座位
  luggage INTEGER NOT NULL DEFAULT 0,          -- 可放行李件數
  ownership TEXT NOT NULL DEFAULT '自有',      -- 自有／靠行／外調
  vendor_id INTEGER,                           -- 外調時的租車供應商
  license_expiry TEXT NOT NULL DEFAULT '',     -- 行照到期
  inspection_expiry TEXT NOT NULL DEFAULT '',  -- 定期檢驗到期
  compulsory_expiry TEXT NOT NULL DEFAULT '',  -- 強制險到期
  liability_expiry TEXT NOT NULL DEFAULT '',   -- 第三人責任險到期
  odo INTEGER NOT NULL DEFAULT 0,              -- 目前里程
  buffer_min INTEGER NOT NULL DEFAULT -1,      -- 本車專屬周轉緩衝分鐘；-1 = 沿用系統設定
  note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS drivers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  line_uid TEXT NOT NULL DEFAULT '',
  role_type TEXT NOT NULL DEFAULT 'driver',    -- driver 司機／guide 導遊／leader 領隊／driver_guide 司機兼導
  employ_type TEXT NOT NULL DEFAULT '正職',    -- 正職／特約
  id_no TEXT NOT NULL DEFAULT '',
  birthday TEXT NOT NULL DEFAULT '',
  license_no TEXT NOT NULL DEFAULT '',
  license_expiry TEXT NOT NULL DEFAULT '',     -- 職業駕照到期
  pro_expiry TEXT NOT NULL DEFAULT '',         -- 執業登記證／導遊領隊執業證到期
  health_expiry TEXT NOT NULL DEFAULT '',      -- 體格檢查到期
  daily_rate INTEGER NOT NULL DEFAULT 0,       -- 出勤日薪／出團日費
  commission_type TEXT NOT NULL DEFAULT 'none',-- none／percent 依趟次營收％／fixed 每趟固定
  commission_value REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '其他',       -- 住宿／餐廳／門票／租車／保險／導遊／其他
  contact TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL DEFAULT '',              -- 付款條件，例：月結30天
  note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  ctype TEXT NOT NULL DEFAULT 'individual',    -- individual 散客／company 公司行號／agency 同業
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  line_uid TEXT NOT NULL DEFAULT '',
  credit_terms TEXT NOT NULL DEFAULT '',       -- 同業月結條件
  note TEXT NOT NULL DEFAULT '',
  first_order_date TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

-- ============ 行程商品與出團梯次 ============

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '包車',       -- 包車／團體行程／機場接送／自由行
  days INTEGER NOT NULL DEFAULT 1,
  area TEXT NOT NULL DEFAULT '',               -- 北部／中部／南部／東部／離島／國外
  base_price INTEGER NOT NULL DEFAULT 0,       -- 建議售價（包車＝每車每日；團體＝每人）
  min_pax INTEGER NOT NULL DEFAULT 0,          -- 最低成團人數（團體用）
  max_pax INTEGER NOT NULL DEFAULT 0,
  vehicle_type TEXT NOT NULL DEFAULT '',       -- 建議車型
  includes TEXT NOT NULL DEFAULT '',
  excludes TEXT NOT NULL DEFAULT '',
  itinerary TEXT NOT NULL DEFAULT '',          -- 每日行程（純文字，一行一項）
  note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS tours (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tour_code TEXT NOT NULL UNIQUE,
  product_id INTEGER,
  name TEXT NOT NULL,
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  min_pax INTEGER NOT NULL DEFAULT 0,          -- 成團門檻
  max_pax INTEGER NOT NULL DEFAULT 0,          -- 團位上限
  price_adult INTEGER NOT NULL DEFAULT 0,
  price_child INTEGER NOT NULL DEFAULT 0,
  leader_id INTEGER,                           -- 領隊
  guide_id INTEGER,                            -- 導遊
  deadline TEXT NOT NULL DEFAULT '',           -- 成團判定截止日
  status TEXT NOT NULL DEFAULT 'open',         -- open 開放報名／confirmed 確認成團／closed 截止／cancelled 取消／done 已結團
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  FOREIGN KEY (leader_id) REFERENCES drivers(id) ON DELETE SET NULL,
  FOREIGN KEY (guide_id) REFERENCES drivers(id) ON DELETE SET NULL
);

-- ============ 訂單 ============

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  order_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  otype TEXT NOT NULL DEFAULT 'charter',       -- charter 包車／tour 團體報名／transfer 接送
  product_id INTEGER,
  tour_id INTEGER,
  customer_id INTEGER,
  customer_name TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',             -- 來源渠道：官網／LINE／電話／同業／回頭客
  pax_adult INTEGER NOT NULL DEFAULT 0,
  pax_child INTEGER NOT NULL DEFAULT 0,
  pax_infant INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 0,           -- 團費總額（含代收轉付）
  -- 旅行業的收入要拆兩段才報得出稅：
  -- 代收轉付（住宿、門票、餐食…）開「代收轉付收據」不列營業額；
  -- 服務費／利潤才是應稅銷售額，開統一發票課 5%。
  -- 這裡預設 0 代表「依成本明細的代收轉付註記自動推算」，人工填了就以人工為準。
  pass_through INTEGER NOT NULL DEFAULT 0,
  pass_through_locked INTEGER NOT NULL DEFAULT 0,
  deposit_due INTEGER NOT NULL DEFAULT 0,      -- 應收訂金
  deposit_due_date TEXT NOT NULL DEFAULT '',
  balance_due_date TEXT NOT NULL DEFAULT '',   -- 尾款到期日
  status TEXT NOT NULL DEFAULT 'inquiry',      -- inquiry 詢價／confirmed 已成立／ongoing 出團中／done 已完成／cancelled 取消
  contract_type TEXT NOT NULL DEFAULT 'domestic', -- domestic 國內旅遊／abroad 國外旅遊（退費級距不同）
  cancel_date TEXT NOT NULL DEFAULT '',
  cancel_reason TEXT NOT NULL DEFAULT '',
  penalty_amount INTEGER NOT NULL DEFAULT 0,   -- 取消時結算的違約金
  refund_amount INTEGER NOT NULL DEFAULT 0,    -- 取消時應退旅客金額
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  FOREIGN KEY (tour_id) REFERENCES tours(id) ON DELETE SET NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_start ON orders(start_date);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_tour ON orders(tour_id);

-- 旅客名冊：旅責險投保名冊、餐食與房型都靠這張
CREATE TABLE IF NOT EXISTS order_pax (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  id_no TEXT NOT NULL DEFAULT '',              -- 身分證字號／護照號碼（投保必填）
  birthday TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  pax_type TEXT NOT NULL DEFAULT 'adult',      -- adult／child／infant
  emergency_name TEXT NOT NULL DEFAULT '',
  emergency_phone TEXT NOT NULL DEFAULT '',
  diet TEXT NOT NULL DEFAULT '',               -- 素食／不吃牛／過敏
  room_type TEXT NOT NULL DEFAULT '',
  insured INTEGER NOT NULL DEFAULT 0,          -- 已列入投保名冊
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pax_order ON order_pax(order_id);

-- ============ 派車 ============

CREATE TABLE IF NOT EXISTS dispatches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dispatch_no TEXT NOT NULL UNIQUE,
  order_id INTEGER,
  tour_id INTEGER,
  title TEXT NOT NULL DEFAULT '',
  dispatch_date TEXT NOT NULL DEFAULT '',      -- 出車日（= start_at 的日期，查詢用）
  start_at TEXT NOT NULL DEFAULT '',           -- 'YYYY-MM-DD HH:MM' 出車
  end_at TEXT NOT NULL DEFAULT '',             -- 收車
  vehicle_id INTEGER,
  driver_id INTEGER,
  guide_id INTEGER,
  pax INTEGER NOT NULL DEFAULT 0,
  place_from TEXT NOT NULL DEFAULT '',
  place_to TEXT NOT NULL DEFAULT '',
  pickup_note TEXT NOT NULL DEFAULT '',        -- 接送地點與注意事項（派車單會帶給司機）
  status TEXT NOT NULL DEFAULT 'draft',        -- draft 待派／sent 已發送／accepted 司機已接／ongoing 執行中／done 已完成／cancelled 取消
  odo_start INTEGER NOT NULL DEFAULT 0,
  odo_end INTEGER NOT NULL DEFAULT 0,
  driver_fee INTEGER NOT NULL DEFAULT 0,       -- 司機出勤費
  toll INTEGER NOT NULL DEFAULT 0,             -- 過路費
  parking INTEGER NOT NULL DEFAULT 0,
  fuel INTEGER NOT NULL DEFAULT 0,
  other_cost INTEGER NOT NULL DEFAULT 0,
  other_cost_note TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL DEFAULT '',
  accepted_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL,
  FOREIGN KEY (tour_id) REFERENCES tours(id) ON DELETE SET NULL,
  FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
  FOREIGN KEY (driver_id) REFERENCES drivers(id) ON DELETE SET NULL,
  FOREIGN KEY (guide_id) REFERENCES drivers(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_dispatch_date ON dispatches(dispatch_date);
CREATE INDEX IF NOT EXISTS idx_dispatch_vehicle ON dispatches(vehicle_id, start_at);
CREATE INDEX IF NOT EXISTS idx_dispatch_driver ON dispatches(driver_id, start_at);

-- 駕駛分段：工時法遵的計算基礎。
-- 沒有分段時，整張派車單視為「一段連續駕駛」——那通常會踩到連續駕駛 4 小時的線，
-- 這正是要提醒調度員先把休息排進去的用意。
CREATE TABLE IF NOT EXISTS dispatch_legs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dispatch_id INTEGER NOT NULL,
  seq INTEGER NOT NULL DEFAULT 1,
  start_at TEXT NOT NULL DEFAULT '',
  end_at TEXT NOT NULL DEFAULT '',
  place_from TEXT NOT NULL DEFAULT '',
  place_to TEXT NOT NULL DEFAULT '',
  is_driving INTEGER NOT NULL DEFAULT 1,       -- 1 駕駛／0 待命或休息（休息段用來滿足 4 小時的中斷）
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_leg_dispatch ON dispatch_legs(dispatch_id, seq);

-- ============ 成本與收付款 ============

CREATE TABLE IF NOT EXISTS costs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER,
  tour_id INTEGER,
  vendor_id INTEGER,
  cost_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  category TEXT NOT NULL DEFAULT '其他',       -- 住宿／餐食／門票／交通／導遊領隊／保險／雜支／其他
  title TEXT NOT NULL DEFAULT '',
  -- 成本基礎決定它在成團試算裡怎麼分攤：
  -- fixed 固定（遊覽車、導遊）／per_pax 每人（門票、餐食）／per_room 每房／per_vehicle 每車
  basis TEXT NOT NULL DEFAULT 'fixed',
  unit_price INTEGER NOT NULL DEFAULT 0,
  qty REAL NOT NULL DEFAULT 1,
  amount INTEGER NOT NULL DEFAULT 0,
  -- 代收轉付：這筆是替旅客代收再轉付給供應商的（住宿、門票、餐食…），
  -- 對應的收入開代收轉付收據而非發票，不列入營業額。
  is_pass_through INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  paid_date TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  invoice_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY (tour_id) REFERENCES tours(id) ON DELETE CASCADE,
  FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_cost_order ON costs(order_id);
CREATE INDEX IF NOT EXISTS idx_cost_tour ON costs(tour_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  pay_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  kind TEXT NOT NULL DEFAULT 'deposit',        -- deposit 訂金／balance 尾款／extra 加價／refund 退款（負數）
  method TEXT NOT NULL DEFAULT '匯款',         -- 現金／匯款／刷卡／LINE Pay／支票
  amount INTEGER NOT NULL DEFAULT 0,           -- 退款存負數
  receipt_type TEXT NOT NULL DEFAULT 'invoice',-- invoice 統一發票／agency 代收轉付收據／none 無
  receipt_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pay_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_pay_date ON payments(pay_date);

-- ============ 法遵：保險與退費級距 ============

CREATE TABLE IF NOT EXISTS policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER,
  tour_id INTEGER,
  kind TEXT NOT NULL DEFAULT '旅責險',         -- 旅責險／履約保證／旅平險
  insurer TEXT NOT NULL DEFAULT '',
  policy_no TEXT NOT NULL DEFAULT '',
  pax_count INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  premium INTEGER NOT NULL DEFAULT 0,
  coverage_death INTEGER NOT NULL DEFAULT 0,   -- 意外死殘保額（元）
  coverage_medical INTEGER NOT NULL DEFAULT 0, -- 意外醫療保額（元）
  status TEXT NOT NULL DEFAULT 'pending',      -- pending 待投保／insured 已投保／cancelled 取消
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  FOREIGN KEY (tour_id) REFERENCES tours(id) ON DELETE CASCADE
);

-- 定型化契約解約違約金級距（可調，預設帶入交通部公告的國內／國外旅遊定型化契約）
CREATE TABLE IF NOT EXISTS refund_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contract_type TEXT NOT NULL DEFAULT 'domestic', -- domestic／abroad
  min_days INTEGER NOT NULL DEFAULT 0,         -- 距出發日天數下界（含）
  max_days INTEGER NOT NULL DEFAULT 9999,      -- 上界（含）；-1 代表出發後
  percent REAL NOT NULL DEFAULT 0,             -- 違約金＝團費 × percent%
  label TEXT NOT NULL DEFAULT ''
);

-- ============ 異常與通知 ============

CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_no TEXT NOT NULL UNIQUE,
  issue_date TEXT NOT NULL DEFAULT (date('now','localtime')),
  order_id INTEGER,
  dispatch_id INTEGER,
  category TEXT NOT NULL DEFAULT '其他',       -- 客訴／車輛故障／司機／供應商／天候／行程異動／其他
  severity TEXT NOT NULL DEFAULT 'normal',     -- low／normal／high
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  handler_id INTEGER,
  status TEXT NOT NULL DEFAULT 'open',         -- open／handling／closed
  resolution TEXT NOT NULL DEFAULT '',
  cost INTEGER NOT NULL DEFAULT 0,             -- 處理花掉的錢（賠償、拖吊…）
  closed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL,
  FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE SET NULL,
  FOREIGN KEY (handler_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL DEFAULT 'driver',  -- driver 司機／customer 旅客
  target_id INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'simulated',    -- simulated 模擬（未設 LINE token）／sent／failed
  error TEXT NOT NULL DEFAULT '',
  order_id INTEGER,
  dispatch_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notify_created ON notifications(created_at);

-- ============ 交車／還車驗車紀錄 ============
-- 車輛在什麼狀態交出去、又是什麼狀態還回來，沒有留下憑據的話，
-- 事後只剩「你說我說」：刮痕是不是本來就有、油有沒有加回來、里程對不對。
-- 客訴與保險理賠都卡在這一點，所以交還車各留一份紀錄，附照片與簽收。
CREATE TABLE IF NOT EXISTS vehicle_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dispatch_id INTEGER,
  vehicle_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'out',             -- out 交車（出車前）／in 還車（收車後）
  check_at TEXT NOT NULL DEFAULT '',            -- 'YYYY-MM-DD HH:MM'
  place TEXT NOT NULL DEFAULT '',               -- 交還車地點
  odo INTEGER NOT NULL DEFAULT 0,               -- 當下里程
  fuel_level INTEGER NOT NULL DEFAULT 100,      -- 油量％（0~100）
  cleanliness TEXT NOT NULL DEFAULT '正常',     -- 良好／正常／需清潔
  damage TEXT NOT NULL DEFAULT '',              -- 車損描述（空＝無新增車損）
  items TEXT NOT NULL DEFAULT '',               -- 隨車配件清點，逗號分隔
  signer_name TEXT NOT NULL DEFAULT '',         -- 簽收人（司機或旅客）
  checker_id INTEGER,
  checker_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE CASCADE,
  FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
  FOREIGN KEY (checker_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_check_dispatch ON vehicle_checks(dispatch_id);
CREATE INDEX IF NOT EXISTS idx_check_vehicle ON vehicle_checks(vehicle_id, check_at);

-- 驗車照片與簽名。檔案存在 data/checks/ 下，資料庫只留檔名與型別，
-- 這樣資料庫檔案不會被照片撐大（備份是整檔複製的）。
CREATE TABLE IF NOT EXISTS check_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  check_id INTEGER NOT NULL,
  ptype TEXT NOT NULL DEFAULT 'photo',          -- photo 車況照／signature 簽收簽名
  file TEXT NOT NULL,                           -- data/checks/ 下的檔名
  mime TEXT NOT NULL DEFAULT 'image/jpeg',
  bytes INTEGER NOT NULL DEFAULT 0,
  caption TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  FOREIGN KEY (check_id) REFERENCES vehicle_checks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_photo_check ON check_photos(check_id);

-- ============ 線上預訂 ============
-- 官網送進來的詢價／預訂，先落在這張表，不直接變成訂單。
-- 直接建訂單的話，網路上的機器人與亂填會混進正式單據裡，
-- 訂單數、業績、應收帳款全部失真。內勤確認後才「轉為訂單」。
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_no TEXT NOT NULL UNIQUE,
  btype TEXT NOT NULL DEFAULT 'charter',        -- charter 包車／transfer 接送機／tour 團體報名
  product_id INTEGER,
  tour_id INTEGER,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  line_id TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  days INTEGER NOT NULL DEFAULT 1,
  pax_adult INTEGER NOT NULL DEFAULT 0,
  pax_child INTEGER NOT NULL DEFAULT 0,
  pax_infant INTEGER NOT NULL DEFAULT 0,
  luggage INTEGER NOT NULL DEFAULT 0,
  flight_no TEXT NOT NULL DEFAULT '',
  pickup_point TEXT NOT NULL DEFAULT '',
  dropoff_point TEXT NOT NULL DEFAULT '',
  quote_amount INTEGER NOT NULL DEFAULT 0,      -- 送出當下系統試算的金額（伺服器端重算，不信前端）
  quote_detail TEXT NOT NULL DEFAULT '',        -- JSON：試算的每一項，日後對得起來
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',           -- new 待處理／contacted 已聯繫／converted 已成單／rejected 婉拒或無效
  order_id INTEGER,
  handled_by TEXT NOT NULL DEFAULT '',
  handled_at TEXT NOT NULL DEFAULT '',
  reject_reason TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  FOREIGN KEY (tour_id) REFERENCES tours(id) ON DELETE SET NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_booking_status ON bookings(status, created_at);
