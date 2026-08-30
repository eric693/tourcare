// 異常與客訴
const express = require('express');
const { db, audit, nextSerial, today, nowStamp } = require('../db');
const { requireStaff } = require('../auth');

const router = express.Router();

const FIELDS = ['issue_date', 'order_id', 'dispatch_id', 'category', 'severity', 'title', 'detail',
  'handler_id', 'status', 'resolution', 'cost'];

function pick(b) {
  const o = {};
  for (const f of FIELDS) {
    if (b[f] === undefined) continue;
    if (['order_id', 'dispatch_id', 'handler_id'].includes(f)) o[f] = (b[f] === '' || b[f] === null) ? null : (Number(b[f]) || null);
    else if (f === 'cost') o[f] = Math.round(Number(b[f]) || 0);
    else o[f] = String(b[f]).trim();
  }
  return o;
}

router.get('/issues', requireStaff('issues'), (req, res) => {
  const where = [], args = [];
  const { status, category, severity, from, to, q } = req.query;
  if (status) { where.push('i.status = ?'); args.push(status); }
  if (category) { where.push('i.category = ?'); args.push(category); }
  if (severity) { where.push('i.severity = ?'); args.push(severity); }
  if (from) { where.push('i.issue_date >= ?'); args.push(from); }
  if (to) { where.push('i.issue_date <= ?'); args.push(to); }
  if (q) { where.push('(i.title LIKE ? OR i.detail LIKE ? OR i.issue_no LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  res.json(db.prepare(`
    SELECT i.*, o.order_no, o.customer_name, d.dispatch_no, u.name AS handler_name
    FROM issues i
    LEFT JOIN orders o ON o.id = i.order_id
    LEFT JOIN dispatches d ON d.id = i.dispatch_id
    LEFT JOIN users u ON u.id = i.handler_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE i.status WHEN 'open' THEN 0 WHEN 'handling' THEN 1 ELSE 2 END,
             CASE i.severity WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
             i.issue_date DESC, i.id DESC`).all(...args));
});

router.post('/issues', requireStaff('issues'), (req, res) => {
  const data = pick(req.body || {});
  if (!data.title) return res.status(400).json({ error: '標題必填' });
  data.issue_no = nextSerial('IS', data.issue_date || today());
  if (!data.handler_id) data.handler_id = req.user.id;
  const keys = Object.keys(data);
  const info = db.prepare(`INSERT INTO issues(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`)
    .run(...keys.map(k => data[k]));
  audit('staff', req.user.id, req.user.name, `建立異常 ${data.issue_no}：${data.title}`);
  res.json(db.prepare('SELECT * FROM issues WHERE id = ?').get(info.lastInsertRowid));
});

router.put('/issues/:id', requireStaff('issues'), (req, res) => {
  const cur = db.prepare('SELECT * FROM issues WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆異常' });
  const data = pick(req.body || {});
  if (data.status === 'closed' && cur.status !== 'closed') data.closed_at = nowStamp();
  if (data.status && data.status !== 'closed') data.closed_at = '';
  const keys = Object.keys(data);
  if (keys.length) {
    db.prepare(`UPDATE issues SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map(k => data[k]), cur.id);
  }
  audit('staff', req.user.id, req.user.name, `更新異常 ${cur.issue_no}`);
  res.json(db.prepare('SELECT * FROM issues WHERE id = ?').get(cur.id));
});

router.delete('/issues/:id', requireStaff('issues'), (req, res) => {
  const cur = db.prepare('SELECT * FROM issues WHERE id = ?').get(req.params.id);
  if (!cur) return res.status(404).json({ error: '找不到這筆異常' });
  db.prepare('DELETE FROM issues WHERE id = ?').run(cur.id);
  audit('staff', req.user.id, req.user.name, `刪除異常 ${cur.issue_no}`);
  res.json({ ok: true });
});

module.exports = router;
