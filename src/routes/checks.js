// 交車／還車驗車紀錄：車況、里程、油量、照片與簽收
//
// 「刮痕是不是本來就有」這種爭議，事後沒有任何辦法釐清 —— 除非交車當下就拍了。
// 所以這裡的重點不是表單有多完整，而是拍照與簽名要快到現場真的會做。
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { db, audit, nowStamp } = require('../db');
const { requireStaff } = require('../auth');

const router = express.Router();

const PHOTO_DIR = path.join(__dirname, '..', '..', 'data', 'checks');
fs.mkdirSync(PHOTO_DIR, { recursive: true });

// 照片單獨一支路由，body 限制放大到 8MB（一張手機照片壓過之後大約 300KB~1MB）。
// 全站的 express.json 維持 2MB：把上限開在全站，等於每一支 API 都可以被灌 8MB。
const photoBody = express.json({ limit: '8mb' });

const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const FIELDS = ['dispatch_id', 'vehicle_id', 'kind', 'check_at', 'place', 'odo', 'fuel_level',
  'cleanliness', 'damage', 'items', 'signer_name', 'note'];
const NUMS = ['odo', 'fuel_level'];
const IDS = ['dispatch_id', 'vehicle_id'];

function pick(b) {
  const o = {};
  for (const f of FIELDS) {
    if (b[f] === undefined) continue;
    if (IDS.includes(f)) o[f] = (b[f] === '' || b[f] === null) ? null : (Number(b[f]) || null);
    else if (NUMS.includes(f)) o[f] = Number(b[f]) || 0;
    else o[f] = String(b[f]).trim();
  }
  if (o.fuel_level !== undefined) o.fuel_level = Math.min(100, Math.max(0, o.fuel_level));
  if (o.kind && !['out', 'in'].includes(o.kind)) o.kind = 'out';
  return o;
}

function withPhotos(row) {
  if (!row) return row;
  return { ...row, photos: db.prepare('SELECT id, ptype, mime, bytes, caption, created_at FROM check_photos WHERE check_id = ? ORDER BY id').all(row.id) };
}

// ---- 清單 ----
router.get('/vehicle-checks', requireStaff('dispatches'), (req, res) => {
  const where = [], args = [];
  const { dispatch_id, vehicle_id, kind, from, to, damaged } = req.query;
  if (dispatch_id) { where.push('c.dispatch_id = ?'); args.push(dispatch_id); }
  if (vehicle_id) { where.push('c.vehicle_id = ?'); args.push(vehicle_id); }
  if (kind) { where.push('c.kind = ?'); args.push(kind); }
  if (from) { where.push('c.check_at >= ?'); args.push(from); }
  if (to) { where.push('c.check_at <= ?'); args.push(to + ' 23:59'); }
  if (damaged === '1') where.push("c.damage <> ''");
  res.json(db.prepare(`
    SELECT c.*, v.plate, v.vtype, d.dispatch_no, o.order_no, o.customer_name,
           (SELECT COUNT(*) FROM check_photos p WHERE p.check_id = c.id AND p.ptype = 'photo') AS photo_count,
           (SELECT COUNT(*) FROM check_photos p WHERE p.check_id = c.id AND p.ptype = 'signature') AS signed
    FROM vehicle_checks c
    LEFT JOIN vehicles v ON v.id = c.vehicle_id
    LEFT JOIN dispatches d ON d.id = c.dispatch_id
    LEFT JOIN orders o ON o.id = d.order_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY c.check_at DESC, c.id DESC LIMIT 300`).all(...args));
});

router.get('/vehicle-checks/:id', requireStaff('dispatches'), (req, res) => {
  const row = db.prepare(`
    SELECT c.*, v.plate, v.vtype, d.dispatch_no, d.start_at, d.end_at, o.order_no, o.customer_name
    FROM vehicle_checks c
    LEFT JOIN vehicles v ON v.id = c.vehicle_id
    LEFT JOIN dispatches d ON d.id = c.dispatch_id
    LEFT JOIN orders o ON o.id = d.order_id
    WHERE c.id = ?`).get(req.params.id);
  if (!row) return res.status(404).json({ error: '找不到這筆驗車紀錄' });
  res.json(withPhotos(row));
});

router.post('/vehicle-checks', requireStaff('dispatches'), (req, res) => {
  const data = pick(req.body || {});
  if (!data.dispatch_id && !data.vehicle_id) return res.status(400).json({ error: '請指定派車單或車輛' });
  // 派車單上已經知道是哪一台車，不必再問一次
  if (data.dispatch_id && !data.vehicle_id) {
    const d = db.prepare('SELECT vehicle_id FROM dispatches WHERE id = ?').get(data.dispatch_id);
    if (d) data.vehicle_id = d.vehicle_id;
  }
  if (!data.check_at) data.check_at = nowStamp();
  data.checker_id = req.user.id;
  data.checker_name = req.user.name;
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO vehicle_checks(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  // 里程順手回寫車籍與派車單：現場填過一次就不必再進別的畫面補一次
  if (data.odo && data.vehicle_id) {
    db.prepare('UPDATE vehicles SET odo = ? WHERE id = ? AND ? > odo').run(data.odo, data.vehicle_id, data.odo);
  }
  if (data.odo && data.dispatch_id) {
    const col = data.kind === 'in' ? 'odo_end' : 'odo_start';
    db.prepare(`UPDATE dispatches SET ${col} = ? WHERE id = ? AND ${col} = 0`).run(data.odo, data.dispatch_id);
  }
  audit('staff', req.user.id, req.user.name,
    `登錄${data.kind === 'in' ? '還車' : '交車'}驗車紀錄 #${info.lastInsertRowid}${data.damage ? '（有車損）' : ''}`);
  res.json(withPhotos(db.prepare('SELECT * FROM vehicle_checks WHERE id = ?').get(info.lastInsertRowid)));
});

router.put('/vehicle-checks/:id', requireStaff('dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM vehicle_checks WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆驗車紀錄' });
  const data = pick(req.body || {});
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE vehicle_checks SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  // 里程改了就把派車單上那一格一起更正 —— 但只更正「當初就是從這筆驗車帶過去的」那個值，
  // 否則會蓋掉內勤後來手動填的數字。兩邊各記一個里程，對帳時沒有人知道該信哪個。
  if (data.odo !== undefined && data.odo !== cur.odo && cur.dispatch_id) {
    const col = cur.kind === 'in' ? 'odo_end' : 'odo_start';
    db.prepare(`UPDATE dispatches SET ${col} = ? WHERE id = ? AND ${col} = ?`).run(data.odo, cur.dispatch_id, cur.odo);
  }
  audit('staff', req.user.id, req.user.name, `修改驗車紀錄 #${cur.id}`);
  res.json(withPhotos(db.prepare('SELECT * FROM vehicle_checks WHERE id = ?').get(cur.id)));
});

router.delete('/vehicle-checks/:id', requireStaff('dispatches'), (req, res) => {
  const cur = db.prepare('SELECT * FROM vehicle_checks WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆驗車紀錄' });
  // 照片檔案一併刪掉，否則 data/checks 會留下永遠沒人引用的檔案
  for (const p of db.prepare('SELECT file FROM check_photos WHERE check_id = ?').all(cur.id)) {
    try { fs.unlinkSync(path.join(PHOTO_DIR, p.file)); } catch { /* 檔案不在就算了 */ }
  }
  db.prepare('DELETE FROM vehicle_checks WHERE id = ?').run(cur.id);
  audit('staff', req.user.id, req.user.name, `刪除驗車紀錄 #${cur.id}`);
  res.json({ ok: true });
});

// ---- 照片與簽名 ----
// 前端送 data URL（相機拍完直接壓縮，或簽名板的 canvas）。
// 檔案落在 data/checks/，資料庫只留檔名 —— 備份是整個 SQLite 檔複製，
// 照片塞進資料庫會讓備份從幾 MB 變成幾 GB。
router.post('/vehicle-checks/:id/photos', requireStaff('dispatches'), photoBody, (req, res) => {
  const cur = db.prepare('SELECT * FROM vehicle_checks WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆驗車紀錄' });
  const m = String((req.body || {}).data || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ error: '照片格式不支援，請用 JPG、PNG 或 WebP' });
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) return res.status(400).json({ error: '照片內容是空的' });
  if (buf.length > 6 * 1024 * 1024) return res.status(400).json({ error: '單張照片不可超過 6MB' });
  const ptype = (req.body.ptype === 'signature') ? 'signature' : 'photo';
  const file = `${cur.id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${MIME_EXT[m[1]]}`;
  fs.writeFileSync(path.join(PHOTO_DIR, file), buf);
  // 簽名一張就夠：重簽就換掉舊的，不要留兩張讓人不知道哪張算數
  if (ptype === 'signature') {
    for (const old of db.prepare("SELECT * FROM check_photos WHERE check_id = ? AND ptype = 'signature'").all(cur.id)) {
      try { fs.unlinkSync(path.join(PHOTO_DIR, old.file)); } catch { /* 同上 */ }
      db.prepare('DELETE FROM check_photos WHERE id = ?').run(old.id);
    }
  }
  const info = db.prepare(`INSERT INTO check_photos(check_id,ptype,file,mime,bytes,caption) VALUES(?,?,?,?,?,?)`)
    .run(cur.id, ptype, file, m[1], buf.length, String(req.body.caption || '').trim());
  res.json({ id: info.lastInsertRowid, ptype, bytes: buf.length });
});

router.get('/check-photos/:id', requireStaff('dispatches'), (req, res) => {
  const p = db.prepare('SELECT * FROM check_photos WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: '找不到這張照片' });
  const full = path.join(PHOTO_DIR, path.basename(p.file));
  if (!fs.existsSync(full)) return res.status(404).json({ error: '照片檔案已遺失' });
  res.setHeader('Content-Type', p.mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(fs.readFileSync(full));
});

router.delete('/check-photos/:id', requireStaff('dispatches'), (req, res) => {
  const p = db.prepare('SELECT * FROM check_photos WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: '找不到這張照片' });
  try { fs.unlinkSync(path.join(PHOTO_DIR, path.basename(p.file))); } catch { /* 同上 */ }
  db.prepare('DELETE FROM check_photos WHERE id = ?').run(p.id);
  res.json({ ok: true });
});

module.exports = router;
