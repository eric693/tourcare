// 端對端對帳：同一筆資料在不同模組看到的值必須一樣
//
// consistency-test.js 檢查的是「資料庫裡現有的資料算得對不對」；
// 這一支檢查的是「一筆資料從 A 模組進來之後，B、C、D 模組看到的是不是同一件事」——
// 線上預訂轉成訂單、航班延誤推移派車與分段、驗車里程回寫、資訊包與派車單的對照。
// 會實際建立資料再自己刪掉，所以只在示範站或測試站跑：
//
//   node scripts/e2e-test.js          （伺服器要先啟動）
//
// 需要示範帳號 admin/dispatch/sales/acct 都在（scripts/seed.js 建的那四個）。
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PORT = process.env.PORT || 3360;
const B = `http://127.0.0.1:${PORT}/api`;
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { c ? pass++ : (fail++, console.log(`  ✗ ${n}${d ? '：' + d : ''}`)); };
const eq = (n, a, b) => ok(n, String(a) === String(b), `${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
const sec = t => console.log(`\n【${t}】`);

const jars = {};
async function login(u, p) {
  const r = await fetch(B + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
  jars[u] = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  return r.ok;
}
async function req(u, path, opts = {}) {
  const r = await fetch(B + path, { ...opts, headers: { 'Content-Type': 'application/json', Cookie: jars[u] || '', ...(opts.headers || {}) } });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const G = (u, p) => req(u, p).then(r => r.body);
// 公開送單有限流（同 IP 十分鐘五筆）。這支腳本一輪剛好會送四筆，
// 但連續跑兩輪就會撞到 —— 撞到時要講清楚是限流，不要讓人以為功能壞了。
async function submitBooking(body) {
  const r = await P('admin', '/public/booking/request', body);
  if (r.status === 429) {
    console.log('\n✗ 線上預訂送單被限流擋下（同 IP 十分鐘五筆）。');
    console.log('  這是預期中的防濫用機制。請等十分鐘後再跑，或重啟服務清掉計數。');
    process.exit(2);
  }
  if (r.status !== 200) { console.log('✗ 送出預訂失敗：', JSON.stringify(r.body)); process.exit(2); }
  return r.body;
}
const P = (u, p, b) => req(u, p, { method: 'POST', body: JSON.stringify(b || {}) });
const PU = (u, p, b) => req(u, p, { method: 'PUT', body: JSON.stringify(b || {}) });

(async () => {
  for (const [u, p] of [['admin', 'admin123'], ['dispatch', '123456'], ['sales', '123456'], ['acct', '123456']]) {
    ok(`登入 ${u}`, await login(u, p));
  }

  // ---------- A. 線上預訂 → 訂單 ----------
  sec('線上預訂送出 → 轉訂單：欄位逐項對得上');
  const payload = {
    btype: 'transfer', name: '對帳測試客', phone: '0900-000-111', email: 'check@example.com',
    start_date: new Date(Date.now() + 12 * 86400000).toISOString().slice(0, 10),
    pax_adult: 5, pax_child: 1, pax_infant: 1, luggage: 7,
    flight_no: 'CI105', pickup_point: '桃園機場 T2', dropoff_point: '台中市西屯區', round_trip: 1,
    note: '需要兩張兒童安全座椅'
  };
  const submitted = await submitBooking(payload);
  ok('送出成功', submitted.ok && submitted.booking_no);
  const list = await G('admin', '/bookings?q=' + encodeURIComponent('對帳測試客'));
  const bk = list.find(b => b.booking_no === submitted.booking_no);
  ok('收件匣看得到', !!bk);
  eq('人數（大人）', bk.pax_adult, payload.pax_adult);
  eq('人數（孩童）', bk.pax_child, payload.pax_child);
  eq('人數（嬰兒）', bk.pax_infant, payload.pax_infant);
  eq('行李件數', bk.luggage, payload.luggage);
  eq('航班', bk.flight_no, payload.flight_no);
  eq('出發日', bk.start_date, payload.start_date);
  eq('狀態', bk.status, 'new');
  // 客人看到的金額 = 存下來的金額 = 伺服器重算的金額
  const requote = (await P('admin', '/public/booking/quote', payload)).body;
  eq('報價：送出時回傳＝重算', submitted.quote.total, requote.total);
  eq('報價：存檔金額＝送出時金額', bk.quote_amount, submitted.quote.total);
  const detail = await G('admin', '/bookings/' + bk.id);
  eq('報價明細加總＝總價', detail.quote.lines.reduce((s, l) => s + l.amount, 0), detail.quote_amount);

  const conv = (await P('admin', `/bookings/${bk.id}/convert`, { amount: 6200, status: 'inquiry' })).body;
  ok('轉單成功', conv.ok, JSON.stringify(conv));
  const ord = conv.order;
  eq('訂單人數（大人）', ord.pax_adult, bk.pax_adult);
  eq('訂單人數（孩童）', ord.pax_child, bk.pax_child);
  eq('訂單人數（嬰兒）', ord.pax_infant, bk.pax_infant);
  eq('訂單出發日', ord.start_date, bk.start_date);
  eq('訂單結束日', ord.end_date, bk.end_date);
  eq('訂單金額＝轉單時填的金額', ord.amount, 6200);
  eq('訂單來源', ord.source, '官網');
  eq('訂單狀態', ord.status, 'inquiry');
  eq('訂單類別', ord.otype, 'transfer');
  ok('航班寫進訂單備註', ord.note.includes('CI105'), ord.note);
  ok('上下車點寫進訂單備註', ord.note.includes('桃園機場 T2') && ord.note.includes('台中市西屯區'));
  ok('行李件數寫進訂單備註', ord.note.includes('7 件'));
  ok('客戶備註帶過去', ord.note.includes('兒童安全座椅'));
  ok('預訂單號寫進訂單備註', ord.note.includes(bk.booking_no));
  const bk2 = await G('admin', '/bookings/' + bk.id);
  eq('預訂狀態改為已成單', bk2.status, 'converted');
  eq('預訂掛到的訂單', bk2.order_id, ord.id);
  eq('雙向對得上：訂單編號', bk2.order_no, ord.order_no);
  const cust = (await G('admin', '/customers?q=' + encodeURIComponent('對帳測試客')))[0];
  ok('客戶自動建檔', !!cust);
  eq('客戶電話同步', cust.phone, payload.phone);
  eq('訂單掛到該客戶', ord.customer_id, cust.id);
  // 同一個人再送一筆，不應該重複建客戶
  const again = await submitBooking({ ...payload, note: '第二次' });
  const bkB = (await G('admin', '/bookings?q=' + encodeURIComponent('對帳測試客'))).find(x => x.booking_no === again.booking_no);
  await P('admin', `/bookings/${bkB.id}/convert`, {});
  const custs = await G('admin', '/customers?q=' + encodeURIComponent('對帳測試客'));
  eq('同名同電話不重複建客戶', custs.length, 1);
  eq('未指定金額時沿用試算價', (await G('admin', '/bookings/' + bkB.id)).quote_amount, bkB.quote_amount);
  ok('重複轉單被擋', (await P('admin', `/bookings/${bk.id}/convert`, {})).status === 400);

  // ---------- B. 航班延誤推移 ----------
  sec('航班延誤：派車單、駕駛分段、看板、儀表板四處一致');
  const veh = (await G('admin', '/vehicles'))[0];
  const drv = (await G('admin', '/drivers')).find(d => d.role_type === 'driver');
  const day = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const dp = (await P('admin', '/dispatches', {
    order_id: ord.id, title: '對帳用接機', start_at: `${day}T08:00`, end_at: `${day}T12:00`,
    vehicle_id: veh.id, driver_id: drv.id, pax: 6,
    flight_no: 'CI105', flight_dir: 'arrival', terminal: 'T2', sched_time: `${day}T08:30`,
    pickup_point: '桃園機場 T2', meet_sign: '對帳測試客', force: true
  })).body;
  ok('派車單建立', !!dp.id, JSON.stringify(dp).slice(0, 120));
  await P('admin', `/dispatches/${dp.id}/auto-legs`);
  const before = await G('admin', '/dispatches/' + dp.id);
  const legsBefore = before.legs.map(l => [l.start_at, l.end_at]);
  ok('自動分段有產生', legsBefore.length > 0);

  const shifted = (await P('admin', `/dispatches/${dp.id}/flight`, { actual_time: `${day}T10:00`, flight_status: 'delayed', shift: true })).body;
  eq('延誤 90 分鐘', shifted.delta_min, 90);
  const after = await G('admin', '/dispatches/' + dp.id);
  eq('出車時間推移', after.start_at, `${day} 09:30`);
  eq('收車時間推移', after.end_at, `${day} 13:30`);
  eq('出車日期欄同步', after.dispatch_date, day);
  eq('分段數量不變', after.legs.length, before.legs.length);
  ok('每一段都往後 90 分鐘', after.legs.every((l, i) => {
    const d1 = (Date.parse(l.start_at.replace(' ', 'T') + ':00Z') - Date.parse(legsBefore[i][0].replace(' ', 'T') + ':00Z')) / 60000;
    const d2 = (Date.parse(l.end_at.replace(' ', 'T') + ':00Z') - Date.parse(legsBefore[i][1].replace(' ', 'T') + ':00Z')) / 60000;
    return d1 === 90 && d2 === 90;
  }));
  ok('分段仍落在派車單時間範圍內', after.legs.every(l => l.start_at >= after.start_at && l.end_at <= after.end_at));
  const board = (await G('admin', `/flights?from=${day}&to=${day}`)).find(f => f.id === dp.id);
  eq('看板：延誤分鐘數', board.delay_min, 90);
  eq('看板：出車時間＝派車單', board.start_at, after.start_at);
  eq('看板：實際時間＝派車單', board.actual_time, after.actual_time);
  const txt = (await G('admin', `/dispatches/${dp.id}/text`)).text;
  ok('司機看到的派車單有航班', txt.includes('CI105'), txt);
  ok('司機看到的派車單有實際抵達', txt.includes(after.actual_time));
  ok('司機看到的出車時間＝推移後', txt.includes(after.start_at));
  // 更正回報不該累加
  const fix = (await P('admin', `/dispatches/${dp.id}/flight`, { actual_time: `${day}T09:00`, shift: true })).body;
  const after2 = await G('admin', '/dispatches/' + dp.id);
  eq('更正為延誤 30 分：出車時間', after2.start_at, `${day} 08:30`);
  eq('更正後分段也跟著回來', after2.legs[0].start_at, `${day} 08:30`);
  const undo = (await P('admin', `/dispatches/${dp.id}/flight`, { actual_time: '', shift: true })).body;
  const after3 = await G('admin', '/dispatches/' + dp.id);
  eq('收回回報：回到原始出車時間', after3.start_at, `${day} 08:00`);
  eq('收回回報：分段回到原位', after3.legs[0].start_at, legsBefore[0][0]);
  eq('收回回報：實際時間清空', after3.actual_time, '');
  ok('不推移（shift=false）只記錄不動時間',
    (await P('admin', `/dispatches/${dp.id}/flight`, { actual_time: `${day}T09:00`, shift: false })).body.delta_min === 0);
  eq('shift=false 後出車時間未變', (await G('admin', '/dispatches/' + dp.id)).start_at, `${day} 08:00`);
  await P('admin', `/dispatches/${dp.id}/flight`, { actual_time: '', shift: false });

  // 撞單偵測
  const dp2 = (await P('admin', '/dispatches', {
    title: '對帳用後續行程', start_at: `${day}T13:00`, end_at: `${day}T15:00`,
    vehicle_id: veh.id, driver_id: drv.id, pax: 2, force: true
  })).body;
  const clash = (await P('admin', `/dispatches/${dp.id}/flight`, { actual_time: `${day}T11:00`, shift: true })).body;
  ok('推移後偵測到重疊', clash.issues.some(i => i.level === 'conflict'), JSON.stringify(clash.issues));
  ok('列出受影響的後續行程', clash.affected.some(a => a.dispatch_no === dp2.dispatch_no && a.conflict));
  eq('後續行程沒有被自動搬走', (await G('admin', '/dispatches/' + dp2.id)).start_at, `${day} 13:00`);

  // ---------- C. 驗車紀錄 ----------
  sec('驗車：里程回寫、照片檔案、刪除連帶清乾淨');
  const vBefore = (await G('admin', '/vehicles/' + veh.id));
  const c1 = (await P('admin', '/vehicle-checks', {
    dispatch_id: dp.id, kind: 'out', odo: vBefore.odo + 100, fuel_level: 100, cleanliness: '良好',
    items: '行照,滅火器', signer_name: drv.name, damage: ''
  })).body;
  eq('驗車自動帶出派車單的車輛', c1.vehicle_id, veh.id);
  eq('派車單 odo_start 回寫', (await G('admin', '/dispatches/' + dp.id)).odo_start, vBefore.odo + 100);
  eq('車籍里程更新', (await G('admin', '/vehicles/' + veh.id)).odo, vBefore.odo + 100);
  const c2 = (await P('admin', '/vehicle-checks', {
    dispatch_id: dp.id, kind: 'in', odo: vBefore.odo + 420, fuel_level: 40, cleanliness: '需清潔',
    signer_name: drv.name, damage: '右前保桿擦痕'
  })).body;
  eq('派車單 odo_end 回寫', (await G('admin', '/dispatches/' + dp.id)).odo_end, vBefore.odo + 420);
  const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await P('admin', `/vehicle-checks/${c2.id}/photos`, { data: px, ptype: 'photo' });
  await P('admin', `/vehicle-checks/${c2.id}/photos`, { data: px, ptype: 'signature' });
  await P('admin', `/vehicle-checks/${c2.id}/photos`, { data: px, ptype: 'signature' });
  const c2full = await G('admin', '/vehicle-checks/' + c2.id);
  eq('簽名只留最新一張', c2full.photos.filter(p => p.ptype === 'signature').length, 1);
  eq('照片一張', c2full.photos.filter(p => p.ptype === 'photo').length, 1);
  const fs = require('fs');
  const dir = path.join(ROOT, 'data', 'checks');
  const files = fs.readdirSync(dir);
  const { db } = require(path.join(ROOT, 'src', 'db'));
  const dbFiles = db.prepare('SELECT file FROM check_photos').all().map(r => r.file);
  ok('資料庫每一筆照片都有對應檔案', dbFiles.every(f => files.includes(f)));
  ok('沒有沒人引用的孤兒檔案', files.every(f => dbFiles.includes(f)), files.filter(f => !dbFiles.includes(f)).join(','));
  const listByDispatch = await G('admin', '/vehicle-checks?dispatch_id=' + dp.id);
  eq('派車單底下兩筆驗車', listByDispatch.length, 2);
  eq('清單上的照片張數＝實際', listByDispatch.find(x => x.id === c2.id).photo_count, 1);
  eq('清單上的簽收狀態＝實際', listByDispatch.find(x => x.id === c2.id).signed, 1);
  const before2 = fs.readdirSync(dir).length;
  await req('admin', '/vehicle-checks/' + c2.id, { method: 'DELETE' });
  eq('刪除驗車紀錄連照片檔案一起刪', fs.readdirSync(dir).length, before2 - 2);
  eq('照片資料列也刪掉', db.prepare('SELECT COUNT(*) n FROM check_photos WHERE check_id = ?').get(c2.id).n, 0);

  // ---------- D. 出團資訊包 ----------
  sec('出團資訊包：跟派車單、司機、設定值對得上');
  const pack = await G('admin', '/orders/' + ord.id + '/infopack');
  const dpNow = await G('admin', '/dispatches/' + dp.id);
  const pick = pack.pickups.find(p => p.flight_no === 'CI105');
  ok('資訊包列出這趟接機', !!pick);
  eq('上車時間＝派車單出車時間', pick.time, dpNow.start_at);
  eq('車輛＝派車單的車', pick.vehicle.split(' ')[0], dpNow.plate);
  eq('司機＝派車單的司機', pick.driver, dpNow.driver_name);
  eq('司機電話＝人員資料', pick.driver_phone, (await G('admin', '/drivers/' + drv.id)).phone);
  eq('表定時間＝派車單', pick.sched_time, dpNow.sched_time);
  const st = await G('admin', '/settings');
  eq('緊急專線＝系統設定', pack.contacts.find(c => c.role.includes('緊急')).phone, st.emergency_hotline);
  eq('注意事項條數＝設定值行數', pack.notes.length, st.local_notes_domestic.split('\n').filter(Boolean).length);
  const packTxt = (await G('admin', '/orders/' + ord.id + '/infopack-text')).text;
  ok('文字版含車牌', packTxt.includes(dpNow.plate));
  ok('文字版含緊急專線', packTxt.includes(st.emergency_hotline));
  const recv = (await G('admin', '/orders/' + ord.id)).received;
  eq('資訊包的未收金額＝訂單應收', pack.order.outstanding, ord.amount - recv);

  // ---------- E. 儀表板統計 ----------
  sec('儀表板數字＝各清單自己數的數字');
  const dash = await G('admin', '/dashboard');
  const bookingsNew = (await G('admin', '/bookings?status=new')).length;
  eq('待處理線上預訂', dash.counts.new_bookings, Math.min(bookingsNew, 20));
  const todayFlights = await G('admin', `/flights?from=${dash.date}&to=${dash.date}`);
  eq('今日接送機班數', dash.counts.today_flights, todayFlights.length);
  eq('儀表板延誤班數', dash.alerts.flights_delayed.length,
    todayFlights.filter(f => f.delay_min >= 15 || f.flight_status === 'cancelled').length);
  eq('儀表板未確認起降班數', dash.alerts.flights_unconfirmed.length,
    todayFlights.filter(f => !f.actual_time && f.flight_status !== 'cancelled').length);
  eq('今日出車趟數', dash.counts.today_dispatch, dash.today_dispatches.length);

  // ---------- F. 團位控管 ----------
  sec('團位控管：後台建單與線上轉單同一套規則');
  const tour = (await G('admin', '/tours')).find(t => t.max_pax > 0 && !['cancelled', 'done'].includes(t.status));
  if (tour) {
    const over = tour.max_pax + 5;
    const r1 = await P('admin', '/orders', { customer_name: '超賣測試', start_date: tour.start_date, otype: 'tour', tour_id: tour.id, pax_adult: over, amount: 1 });
    ok('後台建單擋超賣', r1.status === 400 && /超賣|上限/.test(r1.body.error), JSON.stringify(r1.body).slice(0, 100));
    const sub = await submitBooking({
      btype: 'tour', tour_id: tour.id, name: '超賣測試線上', phone: '0900-000-999',
      start_date: tour.start_date, pax_adult: over
    });
    const bkOver = (await G('admin', '/bookings?q=' + encodeURIComponent('超賣測試線上'))).find(x => x.booking_no === sub.booking_no);
    const r2 = await P('admin', `/bookings/${bkOver.id}/convert`, { status: 'confirmed' });
    ok('線上轉單也擋超賣', r2.status === 400 && /超賣|上限/.test(r2.body.error), JSON.stringify(r2.body).slice(0, 100));
    const r3 = await P('admin', `/bookings/${bkOver.id}/convert`, { status: 'inquiry' });
    ok('轉成「詢價中」不佔位、可以進來', r3.status === 200);
  } else ok('找不到有團位上限的梯次可測', false);

  // ---------- F2. 搜尋與編輯 ----------
  sec('每個模組都要能搜尋與編輯');
  const bkAny = (await G('admin', '/bookings'))[0];
  const custNote = bkAny.note;
  await PU('admin', '/bookings/' + bkAny.id, { staff_note: 'E2E：已致電確認', note: '企圖蓋掉客人的話' });
  const bkAfter = await G('admin', '/bookings/' + bkAny.id);
  eq('線上預訂：內部備註可編輯', bkAfter.staff_note, 'E2E：已致電確認');
  eq('線上預訂：客人送出的備註不會被蓋掉', bkAfter.note, custNote);
  eq('線上預訂：搜尋得到內部備註', (await G('admin', '/bookings?q=' + encodeURIComponent('已致電確認'))).length, 1);
  eq('線上預訂：搜尋得到姓名', (await G('admin', '/bookings?q=' + encodeURIComponent(bkAny.name))).length >= 1, true);
  eq('線上預訂：篩選狀態', (await G('admin', '/bookings?status=rejected')).every(b => b.status === 'rejected'), true);
  await PU('admin', '/bookings/' + bkAny.id, { staff_note: '' });

  const anyFlight = (await G('admin', '/flights?from=2000-01-01&to=2100-01-01'))[0];
  eq('接送機：搜尋航班號', (await G('admin', '/flights?from=2000-01-01&to=2100-01-01&q=' + anyFlight.flight_no))
    .every(f => f.flight_no === anyFlight.flight_no), true);
  ok('接送機：搜尋車牌找得到', (await G('admin', '/flights?from=2000-01-01&to=2100-01-01&q=' + encodeURIComponent(anyFlight.plate || 'ABC'))).length >= 1);
  eq('接送機：搜不到就是空的', (await G('admin', '/flights?from=2000-01-01&to=2100-01-01&q=zzzzz')).length, 0);

  const anyCheck = (await G('admin', '/vehicle-checks'))[0];
  const dpOfCheck = anyCheck.dispatch_id ? await G('admin', '/dispatches/' + anyCheck.dispatch_id) : null;
  const newOdo = anyCheck.odo + 7;
  await PU('admin', '/vehicle-checks/' + anyCheck.id, { odo: newOdo, note: 'E2E 修改' });
  const chkAfter = await G('admin', '/vehicle-checks/' + anyCheck.id);
  eq('驗車：內容可編輯', chkAfter.note, 'E2E 修改');
  eq('驗車：里程可更正', chkAfter.odo, newOdo);
  if (dpOfCheck) {
    const col = anyCheck.kind === 'in' ? 'odo_end' : 'odo_start';
    const dpAfter = await G('admin', '/dispatches/' + anyCheck.dispatch_id);
    // 當初是從這筆驗車帶過去的，就要跟著更正；不是的話不能亂蓋
    if (dpOfCheck[col] === anyCheck.odo) eq('驗車：更正里程同步回派車單', dpAfter[col], newOdo);
    else eq('驗車：不覆蓋內勤自己填的里程', dpAfter[col], dpOfCheck[col]);
  }
  await PU('admin', '/vehicle-checks/' + anyCheck.id, { odo: anyCheck.odo, note: anyCheck.note });
  eq('驗車：篩選有車損的', (await G('admin', '/vehicle-checks?damaged=1')).every(c => c.damage), true);
  eq('驗車：篩選交車／還車', (await G('admin', '/vehicle-checks?kind=in')).every(c => c.kind === 'in'), true);

  // ---------- G. 權限 ----------
  sec('權限：沒有模組看不到，唯讀不能寫');
  eq('調度沒有線上預訂模組', (await req('dispatch', '/bookings')).status, 403);
  eq('業務沒有接送機模組', (await req('sales', '/flights')).status, 403);
  eq('調度有接送機模組', (await req('dispatch', '/flights')).status, 200);
  eq('業務有線上預訂模組', (await req('sales', '/bookings')).status, 200);
  eq('財務對訂單唯讀：不能發資訊包', (await P('acct', `/orders/${ord.id}/send-infopack`, {})).status, 403);
  eq('財務對訂單唯讀：仍看得到資訊包', (await req('acct', `/orders/${ord.id}/infopack`)).status, 200);
  eq('未登入不能看預訂收件匣', (await req('nobody', '/bookings')).status, 401);
  eq('未登入不能看驗車照片', (await req('nobody', '/check-photos/1')).status, 401);
  eq('未登入可以看公開報價', (await req('nobody', '/public/booking/config')).status, 200);
  // 前端不可信：報價金額由伺服器決定
  const cheat = await submitBooking({
    btype: 'charter', name: '改價測試', phone: '0900-111-000',
    start_date: payload.start_date, pax_adult: 4, quote_amount: 1, total: 1
  });
  const cheatBk = (await G('admin', '/bookings?q=' + encodeURIComponent('改價測試'))).find(x => x.booking_no === cheat.booking_no);
  ok('前端送來的金額不被採信', cheatBk.quote_amount > 1, String(cheatBk.quote_amount));

  // ---------- 收尾：自己建的資料自己刪乾淨 ----------
  // 留在資料庫裡的話，下一次跑 consistency-test 會把這些測試資料也算進統計，
  // 而且示範站上會出現一堆叫「對帳測試客」的訂單。
  sec('清理測試資料');
  const { db: D } = require(path.join(ROOT, 'src', 'db'));
  const names = ['對帳測試客', '超賣測試', '超賣測試線上', '改價測試'];
  const q = names.map(() => '?').join(',');
  const tx = D.transaction(() => {
    const orderIds = D.prepare(`SELECT id FROM orders WHERE customer_name IN (${q}) OR note LIKE 'BK%對帳%'`).all(...names).map(r => r.id);
    D.prepare(`DELETE FROM bookings WHERE name IN (${q})`).run(...names);
    for (const id of orderIds) {
      D.prepare('DELETE FROM vehicle_checks WHERE dispatch_id IN (SELECT id FROM dispatches WHERE order_id = ?)').run(id);
      D.prepare('DELETE FROM dispatches WHERE order_id = ?').run(id);
      D.prepare('DELETE FROM orders WHERE id = ?').run(id);
    }
    D.prepare("DELETE FROM dispatches WHERE title LIKE '對帳用%'").run();
    D.prepare(`DELETE FROM customers WHERE name IN (${q})`).run(...names);
  });
  tx();
  ok('測試訂單已刪除', !D.prepare(`SELECT COUNT(*) n FROM orders WHERE customer_name IN (${q})`).get(...names).n);
  ok('測試預訂已刪除', !D.prepare(`SELECT COUNT(*) n FROM bookings WHERE name IN (${q})`).get(...names).n);
  ok('測試派車單已刪除', !D.prepare("SELECT COUNT(*) n FROM dispatches WHERE title LIKE '對帳用%'").get().n);
  // 照片檔案不該留下孤兒
  const leftover = require('fs').readdirSync(path.join(ROOT, 'data', 'checks'))
    .filter(f => !D.prepare('SELECT 1 FROM check_photos WHERE file = ?').get(f));
  ok('沒有留下孤兒照片檔', leftover.length === 0, leftover.join(','));

  console.log(`\n${'='.repeat(46)}\n通過 ${pass} 項，失敗 ${fail} 項`);
  process.exit(fail ? 1 : 0);
})();
