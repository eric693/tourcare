// 營運儀表板：今天要出的車、出發前該做的事、本月的錢
const express = require('express');
const { db, today, thisMonth, weekRange, shiftDate, getSetting } = require('../db');
const { requireStaff } = require('../auth');
const F = require('../finance');
const hos = require('../hos');
const expiry = require('../expiry');
const flights = require('../flights');

const router = express.Router();

router.get('/dashboard', requireStaff('dashboard'), (req, res) => {
  // 基準日可以指定：調度員常常想先看明天或下週一要出什麼車，
  // 而不是只能看今天。不給就是今天。
  const t = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : today();
  const w = weekRange(t);
  const m = thisMonth();
  const count = (sql, ...p) => db.prepare(sql).get(...p).n;

  // 今日出車
  const todayDispatches = db.prepare(`
    SELECT d.id, d.dispatch_no, d.start_at, d.end_at, d.status, d.pax, d.place_from, d.place_to,
           v.plate, dr.name AS driver_name, o.order_no, o.customer_name
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    LEFT JOIN orders o ON o.id = d.order_id
    WHERE d.dispatch_date = ? AND d.status <> 'cancelled'
    ORDER BY d.start_at`).all(t);

  // 出發前七天內、還沒派車的已成立訂單 —— 每天早上第一個要看的清單
  const undispatched = db.prepare(`
    SELECT o.id, o.order_no, o.customer_name, o.start_date, o.otype,
           o.pax_adult + o.pax_child + o.pax_infant AS pax
    FROM orders o
    WHERE o.status = 'confirmed' AND o.start_date BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM dispatches d WHERE d.order_id = o.id AND d.status <> 'cancelled')
    ORDER BY o.start_date`).all(t, shiftDate(t, 7));

  // 未發送給司機的派車單（排好了但司機還不知道）
  const unsent = db.prepare(`
    SELECT d.id, d.dispatch_no, d.start_at, dr.name AS driver_name
    FROM dispatches d LEFT JOIN drivers dr ON dr.id = d.driver_id
    WHERE d.status = 'draft' AND d.dispatch_date BETWEEN ? AND ?
    ORDER BY d.start_at`).all(t, shiftDate(t, 7));

  // 未達成團門檻、且判定截止日已到的梯次
  const tourAlerts = db.prepare(`
    SELECT t.id, t.tour_code, t.name, t.start_date, t.deadline, t.min_pax,
      COALESCE((SELECT SUM(o.pax_adult + o.pax_child) FROM orders o
                WHERE o.tour_id = t.id AND o.status NOT IN ('cancelled','inquiry')),0) AS pax
    FROM tours t
    WHERE t.status = 'open' AND t.start_date >= ?
    ORDER BY t.start_date`).all(t);

  // 出團在即卻還沒投保
  const uninsured = db.prepare(`
    SELECT o.id, o.order_no, o.customer_name, o.start_date,
           o.pax_adult + o.pax_child + o.pax_infant AS pax
    FROM orders o
    WHERE o.status IN ('confirmed','ongoing') AND o.start_date BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM policies p WHERE p.status = 'insured'
        AND (p.order_id = o.id OR (o.tour_id IS NOT NULL AND p.tour_id = o.tour_id)))
    ORDER BY o.start_date`).all(t, shiftDate(t, 14));

  // 出國梯次沒派領隊：旅行業管理規則要求出國旅遊團體應派遣領隊隨團服務
  const noLeader = db.prepare(`
    SELECT t.id, t.tour_code, t.name, t.start_date, t.country
    FROM tours t
    WHERE t.is_abroad = 1 AND t.leader_id IS NULL
      AND t.status IN ('open','confirmed','closed') AND t.start_date >= ?
    ORDER BY t.start_date`).all(t);

  // 出國團的護照問題：沒填護照、或效期不足回國日後 N 個月。
  // 這一項在機場才發現就來不及了，所以拉到儀表板最上層。
  const months = Number(getSetting('passport_min_months', '6'));
  const passport = db.prepare(`
    SELECT o.id AS order_id, o.order_no, o.customer_name, o.start_date,
           COALESCE(NULLIF(o.end_date,''), o.start_date) AS back_date,
           x.name, x.passport_no, x.passport_expiry
    FROM orders o JOIN order_pax x ON x.order_id = o.id
    WHERE o.contract_type = 'abroad' AND o.status IN ('confirmed','ongoing')
      AND o.start_date BETWEEN ? AND ?
    ORDER BY o.start_date`).all(t, shiftDate(t, 60))
    .map(r => {
      const need = shiftDate(r.back_date, Math.round(months * 30.44));
      if (!r.passport_no) return { ...r, problem: '未填護照號碼' };
      if (!r.passport_expiry) return { ...r, problem: '未填護照效期' };
      if (r.passport_expiry < need) return { ...r, problem: `護照 ${r.passport_expiry} 到期，須有效至 ${need}` };
      return null;
    }).filter(Boolean);

  // 今天的接送機航班：延誤與尚未確認起降時間的，要在出車前就處理掉
  const todayFlights = flights.flightsOn(t, t);

  // 線上預訂收件匣：官網送進來還沒有人處理的
  const newBookings = db.prepare(`
    SELECT id, booking_no, name, phone, btype, start_date, pax_adult + pax_child + pax_infant AS pax,
           quote_amount, created_at
    FROM bookings WHERE status = 'new' ORDER BY created_at DESC LIMIT 20`).all();

  // 已完成出車但沒留還車紀錄：車況與里程沒人簽收，之後有爭議就沒有憑據
  const missingCheck = db.prepare(`
    SELECT d.id, d.dispatch_no, d.dispatch_date, v.plate, dr.name AS driver_name
    FROM dispatches d
    LEFT JOIN vehicles v ON v.id = d.vehicle_id
    LEFT JOIN drivers dr ON dr.id = d.driver_id
    WHERE d.status = 'done' AND d.vehicle_id IS NOT NULL AND d.dispatch_date BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM vehicle_checks c WHERE c.dispatch_id = d.id AND c.kind = 'in')
    ORDER BY d.dispatch_date DESC LIMIT 20`).all(shiftDate(t, -7), t);

  const expiries = expiry.scan();
  const hosRows = hos.overview(shiftDate(t, -13), t);
  const hosViolations = hosRows.filter(r => r.high > 0 || r.normal > 0);

  const recv = F.receivables(t);
  const pay = F.payables(t);

  return res.json({
    date: t, month: m, week: w,
    today_dispatches: todayDispatches,
    counts: {
      today_dispatch: todayDispatches.length,
      today_pax: todayDispatches.reduce((s, d) => s + d.pax, 0),
      week_dispatch: count(`SELECT COUNT(*) n FROM dispatches WHERE dispatch_date BETWEEN ? AND ? AND status <> 'cancelled'`, w.start, w.end),
      open_orders: count(`SELECT COUNT(*) n FROM orders WHERE status IN ('confirmed','ongoing')`),
      inquiry: count(`SELECT COUNT(*) n FROM orders WHERE status = 'inquiry'`),
      new_bookings: newBookings.length,
      today_flights: todayFlights.length,
      open_issues: count(`SELECT COUNT(*) n FROM issues WHERE status <> 'closed'`)
    },
    today_flights: todayFlights,
    alerts: {
      undispatched,
      new_bookings: newBookings,
      // 延誤超過 15 分鐘才提醒：飛機晚個幾分鐘是常態，每一班都跳提醒等於沒有提醒
      flights_delayed: todayFlights.filter(f => f.delay_min >= 15 || f.flight_status === 'cancelled'),
      flights_unconfirmed: todayFlights.filter(f => !f.actual_time && f.flight_status !== 'cancelled'),
      checks_missing: missingCheck,
      unsent,
      uninsured,
      tours_short: tourAlerts.filter(x => x.min_pax > x.pax).map(x => ({ ...x, short: x.min_pax - x.pax,
        overdue: !!(x.deadline && x.deadline <= t) })),
      tours_no_leader: noLeader,
      passport: passport,
      expiry_expired: expiries.filter(e => e.level === 'expired'),
      expiry_soon: expiries.filter(e => e.level === 'urgent' || e.level === 'warn'),
      hos: hosViolations,
      overdue_receivables: recv.filter(r => r.overdue),
      overdue_payables: pay.filter(r => r.overdue)
    },
    money: {
      month_pl: F.monthlyPL(m),
      month_cash: F.monthlyCash(m),
      receivable_total: recv.reduce((s, r) => s + r.outstanding, 0),
      payable_total: pay.reduce((s, r) => s + r.amount, 0)
    }
  });
});

module.exports = router;
