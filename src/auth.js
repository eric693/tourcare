const jwt = require('jsonwebtoken');
const { db, SECRET } = require('./db');

const STAFF_COOKIE = 'tc_staff';
const TOKEN_TTL = '7d';

// 模組權限清單（staff 帳號逐一勾選；admin 全開）
// group 對應側欄分類，勾選畫面照同樣分組排列，找得到也對得起來
const MODULES = [
  { key: 'dashboard', label: '營運儀表板', group: '每日作業', hint: '今日出車、待辦與本月營運數字' },
  { key: 'board', label: '派車看板', group: '每日作業', hint: '車輛／司機時間軸與衝突偵測' },
  { key: 'dispatches', label: '派車單', group: '每日作業', hint: '派車、發送司機、回報里程與代墊' },
  { key: 'orders', label: '訂單與旅客', group: '每日作業', hint: '包車單、團體報名、旅客名冊、收款' },
  { key: 'issues', label: '異常與客訴', group: '每日作業', hint: '車輛故障、客訴、行程異動' },
  { key: 'bookings', label: '線上預訂', group: '每日作業', hint: '官網送來的詢價與預訂，確認後轉訂單' },
  { key: 'flights', label: '接送機看板', group: '每日作業', hint: '航班表定與實際時間、延誤後的時間推移' },

  { key: 'products', label: '行程商品', group: '行程與團體', hint: '路線模板、包車報價試算' },
  { key: 'tours', label: '出團梯次', group: '行程與團體', hint: '成團門檻、盈虧平衡、團位控管' },

  { key: 'vehicles', label: '車輛管理', group: '資源', hint: '車籍、行照定檢保險到期' },
  { key: 'drivers', label: '司機與導遊', group: '資源', hint: '人員、執業證到期、出勤與抽成' },
  { key: 'vendors', label: '供應商', group: '資源', hint: '住宿、餐廳、門票、租車、保險' },
  { key: 'customers', label: '客戶名單', group: '資源', hint: '散客、公司行號、同業' },

  { key: 'hos', label: '司機工時檢核', group: '法遵', hint: '連續駕車、每日駕時、休息與連續出勤' },
  { key: 'policies', label: '保險與投保名冊', group: '法遵', hint: '旅責險、履約保證、名冊產生' },
  { key: 'expiry', label: '證照到期總表', group: '法遵', hint: '車輛與人員各式證照的到期追蹤' },
  { key: 'refunds', label: '解約退費試算', group: '法遵', hint: '定型化契約違約金級距計算' },

  { key: 'finance', label: '營運損益', group: '財務', hint: '每團／每單毛利與月損益' },
  { key: 'costs', label: '成本與應付', group: '財務', hint: '供應商成本登錄與付款追蹤' },
  { key: 'payments', label: '收款與帳齡', group: '財務', hint: '訂金尾款、逾期未收' },
  { key: 'tax', label: '營業稅試算', group: '財務', hint: '代收轉付與應稅服務費分離' },

  { key: 'notifications', label: '通知紀錄', group: '系統', hint: 'LINE 派車單與行程通知的送出紀錄' },
  { key: 'users', label: '帳號權限', group: '系統', hint: '新增帳號與調整他人權限' },
  { key: 'settings', label: '系統設定', group: '系統', hint: '公司名稱、下拉選項、法規門檻、退費級距' }
];
const MODULE_GROUPS = ['每日作業', '行程與團體', '資源', '法遵', '財務', '系統'];
const MODULE_KEYS = MODULES.map(m => m.key);

// 登入暴力嘗試防護：同一帳號連續失敗 5 次鎖 15 分鐘
const loginAttempts = new Map();
const LOGIN_MAX_FAILS = 5, LOGIN_LOCK_MS = 15 * 60 * 1000;
function loginLockedMinutes(key) {
  const a = loginAttempts.get(key);
  if (a && a.lockedUntil && a.lockedUntil > Date.now()) return Math.ceil((a.lockedUntil - Date.now()) / 60000);
  return 0;
}
function loginFailed(key) {
  if (loginAttempts.size > 10000) loginAttempts.clear();
  const a = loginAttempts.get(key) || { fails: 0 };
  a.fails++;
  if (a.fails >= LOGIN_MAX_FAILS) { a.lockedUntil = Date.now() + LOGIN_LOCK_MS; a.fails = 0; }
  loginAttempts.set(key, a);
}
function loginSucceeded(key) { loginAttempts.delete(key); }

// 真實客戶端 IP（服務跑在 nginx 後方）
function clientIp(req) {
  return (req.headers['x-real-ip'] || '').trim()
    || (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    || req.socket.remoteAddress || 'unknown';
}

// 通用限流：只用在未登入的攻擊面（登入）
function rateLimit({ windowMs, max, prefix = '' }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = prefix + clientIp(req);
    if (hits.size > 20000) { for (const [k, v] of hits) if (v.reset <= now) hits.delete(k); }
    let e = hits.get(key);
    if (!e || e.reset <= now) { e = { count: 0, reset: now + windowMs }; hits.set(key, e); }
    e.count++;
    if (e.count > max) {
      res.setHeader('Retry-After', Math.ceil((e.reset - now) / 1000));
      return res.status(429).json({ error: '請求過於頻繁，請稍後再試' });
    }
    next();
  };
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx > 0) out[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  });
  return out;
}

function signToken(payload) { return jwt.sign(payload, SECRET, { expiresIn: TOKEN_TTL }); }

// 正式站走 https（nginx 轉發時會帶 x-forwarded-proto），這種情況一律加 Secure，
// 免得有人先連 http:// 就把登入權杖用明文送出去。本機 http 開發時不加，否則登不進去。
function isHttps(req) {
  if (!req) return false;
  return (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
    || (req.socket && req.socket.encrypted) || false;
}
function setAuthCookie(res, name, token, req) {
  res.setHeader('Set-Cookie',
    `${name}=${token}; HttpOnly; Path=/; Max-Age=${7 * 86400}; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`);
}
function clearAuthCookie(res, name, req) {
  res.setHeader('Set-Cookie',
    `${name}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`);
}

function parsePermissions(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.filter(k => MODULE_KEYS.includes(k)) : [];
  } catch { return []; }
}
// 唯讀模組：存法與 permissions 相同，是它的子集合（沒有該模組權限時這個標記沒有意義）
const parseReadonly = parsePermissions;

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// requireStaff() 任一登入員工；requireStaff('orders') 需具該模組權限（admin 一律通過）
function requireStaff(moduleKey) {
  return (req, res, next) => {
    const token = parseCookies(req)[STAFF_COOKIE];
    if (!token) return res.status(401).json({ error: '請先登入' });
    let payload;
    try { payload = jwt.verify(token, SECRET); } catch { return res.status(401).json({ error: '登入已過期，請重新登入' }); }
    if (payload.t !== 'staff') return res.status(401).json({ error: '請先登入' });
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(payload.id);
    if (!user) return res.status(401).json({ error: '帳號不存在或已停用' });
    req.user = user;
    req.userModules = user.role === 'admin' ? MODULE_KEYS : parsePermissions(user.permissions);
    req.userReadonly = user.role === 'admin' ? [] : parseReadonly(user.readonly_modules);
    if (moduleKey && user.role !== 'admin') {
      if (!req.userModules.includes(moduleKey)) return res.status(403).json({ error: '無此模組使用權限' });
      // 唯讀擋在這裡，就不必在幾十支寫入路由各判斷一次，日後新增的端點也自動受保護
      if (req.userReadonly.includes(moduleKey) && WRITE_METHODS.has(req.method)) {
        const label = (MODULES.find(m => m.key === moduleKey) || {}).label || moduleKey;
        return res.status(403).json({ error: `你對「${label}」只有檢視權限，不能修改` });
      }
    }
    next();
  };
}

// 具備清單中任一模組權限即可通過。
//
// 有些資料天生跨模組：投保名冊在訂單頁、梯次頁、保險頁都要匯得出來；
// 訂單清單在退費試算與保單登錄裡也要選得到。
// 若一律綁死單一模組，畫面上會出現「看得到按鈕、按下去說沒有權限」的狀況 ——
// 那比直接不給還糟，因為使用者會以為系統壞了。
function requireAny(...keys) {
  return (req, res, next) => {
    requireStaff()(req, res, () => {
      if (req.user.role === 'admin') return next();
      const hit = keys.find(k => req.userModules.includes(k));
      if (!hit) return res.status(403).json({ error: '無此模組使用權限' });
      // 寫入時，被命中的那個模組若是唯讀就擋下來
      if (WRITE_METHODS.has(req.method) && keys.every(k => !req.userModules.includes(k) || req.userReadonly.includes(k))) {
        return res.status(403).json({ error: '你對相關模組只有檢視權限，不能修改' });
      }
      next();
    });
  };
}

function requireAdmin(req, res, next) {
  requireStaff()(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: '需要管理員權限' });
    next();
  });
}

module.exports = {
  MODULES, MODULE_KEYS, MODULE_GROUPS, STAFF_COOKIE,
  signToken, setAuthCookie, clearAuthCookie, parsePermissions, parseReadonly,
  requireStaff, requireAny, requireAdmin, loginLockedMinutes, loginFailed, loginSucceeded, rateLimit, clientIp
};
