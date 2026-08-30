// 派車單：建立、衝突與工時預檢、駕駛分段、發送給司機

const Dispatch = {
  // 派車表單。存檔前一定先跑一次檢查，把衝突攤在使用者眼前。
  async form(d) {
    const isNew = !d || !d.id;
    const orders = App.pageQuery.get('new');
    const preset = d || {};
    let checkTimer = null;

    const m = UI.modal({
      title: isNew ? '新增派車單' : `派車單 ${preset.dispatch_no}`,
      wide: true, submitText: '儲存',
      body: `
        <div class="form-grid">
          ${UI.select('order_id', '對應訂單', App.optionsOf(Dispatch._orders || [], { none: '不掛訂單（內部調度）', label: o => `${o.order_no} ${o.customer_name}（${o.start_date}）` }), { value: preset.order_id || orders || '', full: true })}
          ${UI.select('tour_id', '所屬梯次', App.tourOptions(), { value: preset.tour_id || '' })}
          ${UI.input('title', '行程摘要', { value: preset.title || '', placeholder: '例：桃園機場接機' })}
          ${UI.input('start_at', '出車時間', { type: 'datetime-local', value: UI.toLocalInput(preset.start_at), required: true })}
          ${UI.input('end_at', '收車時間', { type: 'datetime-local', value: UI.toLocalInput(preset.end_at), required: true })}
          ${UI.select('vehicle_id', '車輛', App.vehicleOptions(), { value: preset.vehicle_id || '' })}
          ${UI.select('driver_id', '司機', App.driverOptions(false, ['driver', 'driver_guide']), { value: preset.driver_id || '' })}
          ${UI.select('guide_id', '隨團導遊／領隊', App.driverOptions(false, ['guide', 'leader', 'driver_guide']), { value: preset.guide_id || '' })}
          ${UI.input('pax', '載客人數', { type: 'number', value: preset.pax || 0 })}
          ${UI.input('place_from', '出發地', { value: preset.place_from || '' })}
          ${UI.input('place_to', '目的地', { value: preset.place_to || '' })}
          ${UI.textarea('pickup_note', '接送與注意事項（會寫進派車單）', { value: preset.pickup_note || '', rows: 2 })}
        </div>
        <div class="section-title">接送機（不是接送機任務就留空）</div>
        <div class="form-grid">
          ${UI.input('flight_no', '航班編號', { value: preset.flight_no || '', placeholder: '例：BR225' })}
          ${UI.select('flight_dir', '接機／送機', twOpts(TW.flight_dir), { value: preset.flight_dir || '', plain: true })}
          ${UI.input('terminal', '航廈／出入境門', { value: preset.terminal || '', placeholder: '例：第一航廈 A 出口' })}
          ${UI.input('sched_time', '航班表定時間', { type: 'datetime-local', value: UI.toLocalInput(preset.sched_time) })}
          ${UI.input('pickup_point', '上車點', { value: preset.pickup_point || '' })}
          ${UI.input('dropoff_point', '下車點', { value: preset.dropoff_point || '' })}
          ${UI.input('meet_sign', '接機舉牌名稱', { value: preset.meet_sign || '', placeholder: '牌子上要寫的字' })}
        </div>
        <div class="section-title">現場費用與代墊</div>
        <div class="form-grid">
          ${UI.input('driver_fee', '司機出勤費', { type: 'number', value: preset.driver_fee || 0 })}
          ${UI.input('toll', '過路費', { type: 'number', value: preset.toll || 0 })}
          ${UI.input('parking', '停車費', { type: 'number', value: preset.parking || 0 })}
          ${UI.input('fuel', '油料', { type: 'number', value: preset.fuel || 0 })}
          ${UI.input('other_cost', '其他代墊', { type: 'number', value: preset.other_cost || 0 })}
          ${UI.input('other_cost_note', '其他代墊說明', { value: preset.other_cost_note || '' })}
          ${UI.textarea('note', '備註', { value: preset.note || '', rows: 2 })}
        </div>
        <div class="section-title">排班與法規檢查</div>
        <div id="dp-check"><div class="muted">填好時間、車輛與司機後會自動檢查</div></div>`,
      onOpen: el => {
        const run = async () => {
          const v = UI.formData(el);
          if (!v.start_at || !v.end_at) return;
          const box = el.querySelector('#dp-check');
          box.innerHTML = '<div class="muted">檢查中…</div>';
          try {
            const r = await POST('/dispatches/check', { ...v, id: preset.id || 0 });
            box.innerHTML = App.issueList(r.issues, '沒有衝突，這個安排可以排入');
          } catch (e) { box.innerHTML = `<div class="notice warn">${UI.esc(e.message)}</div>`; }
        };
        el.addEventListener('change', () => { clearTimeout(checkTimer); checkTimer = setTimeout(run, 150); });
        run();
      },
      onSubmit: async el => {
        const v = UI.formData(el);
        const save = async force => (isNew
          ? POST('/dispatches', { ...v, force })
          : PUT('/dispatches/' + preset.id, { ...v, force }));
        try {
          await save(false);
        } catch (e) {
          // 伺服器回 409 代表有硬衝突，要人明確按下去才排入（會記在稽核軌跡）
          if (!/衝突/.test(e.message)) throw e;
          const ok = await UI.confirm('這個安排與現有派車衝突。仍要強制排入嗎？（會記錄在稽核軌跡）');
          if (!ok) return false;
          await save(true);
        }
        UI.toast('已儲存');
        App.reload();
      }
    });
    return m;
  },

  // 駕駛分段編輯器：工時法遵的資料就是從這裡來的
  legsEditor(d, legs) {
    const rows = legs.length ? legs.slice() : [];
    const render = el => {
      const list = el.querySelector('#legs');
      list.innerHTML = `<div class="leg-row leg-head"><div>類型</div><div>開始</div><div>結束</div><div>起點</div><div>迄點</div><div></div></div>`
        + rows.map((l, i) => `<div class="leg-row" data-i="${i}">
            <select data-k="is_driving">
              <option value="1"${l.is_driving ? ' selected' : ''}>駕駛</option>
              <option value="0"${l.is_driving ? '' : ' selected'}>休息</option>
            </select>
            <input data-k="start_at" type="datetime-local" value="${UI.toLocalInput(l.start_at)}">
            <input data-k="end_at" type="datetime-local" value="${UI.toLocalInput(l.end_at)}">
            <input data-k="place_from" value="${UI.esc(l.place_from || '')}" placeholder="起點">
            <input data-k="place_to" value="${UI.esc(l.place_to || '')}" placeholder="迄點">
            <button type="button" class="del" data-del="${i}" title="刪除">×</button>
          </div>`).join('');
      list.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { rows.splice(Number(b.dataset.del), 1); render(el); });
      list.querySelectorAll('.leg-row[data-i]').forEach(r => {
        r.querySelectorAll('[data-k]').forEach(inp => inp.onchange = () => {
          const i = Number(r.dataset.i);
          rows[i][inp.dataset.k] = inp.dataset.k === 'is_driving' ? Number(inp.value) : inp.value.replace('T', ' ');
        });
      });
      // 合計：駕駛與休息各多久，一眼看得出來有沒有排夠休息
      const mins = (a, b) => (Date.parse(String(b).replace(' ', 'T') + ':00Z') - Date.parse(String(a).replace(' ', 'T') + ':00Z')) / 60000 || 0;
      const drive = rows.filter(r => Number(r.is_driving)).reduce((s, r) => s + mins(r.start_at, r.end_at), 0);
      const rest = rows.filter(r => !Number(r.is_driving)).reduce((s, r) => s + mins(r.start_at, r.end_at), 0);
      el.querySelector('#leg-sum').innerHTML = rows.length
        ? `駕駛合計 <b>${UI.dur(drive)}</b>　休息合計 <b>${UI.dur(rest)}</b>`
        : '<span class="muted">未拆分段時，整張派車單會被當成一段連續駕駛計算工時。</span>';
    };

    UI.modal({
      title: `駕駛分段　${d.dispatch_no}`, wide: true, submitText: '儲存分段',
      body: `<div class="notice info">把休息時間明確排進來，才證明得了「連續駕車未超過 4 小時」。
        沒有分段時，系統會把整張派車單視為一段連續駕駛。</div>
        <div style="margin-bottom:8px"><button type="button" class="btn small secondary" id="auto">依法規自動排休息</button>
          <button type="button" class="btn small secondary" id="add">＋ 新增一段</button></div>
        <div id="legs"></div><div id="leg-sum" style="margin-top:8px"></div>`,
      onOpen: el => {
        el.querySelector('#add').onclick = () => {
          const last = rows[rows.length - 1];
          rows.push({ is_driving: 1, start_at: last ? last.end_at : d.start_at, end_at: d.end_at, place_from: '', place_to: '' });
          render(el);
        };
        el.querySelector('#auto').onclick = async () => {
          const r = await POST(`/dispatches/${d.id}/auto-legs`);
          rows.length = 0;
          r.legs.forEach(l => rows.push(l));
          render(el);
          UI.toast('已依連續駕車上限自動切分，可再手動調整');
        };
        render(el);
      },
      onSubmit: async () => {
        const r = await PUT(`/dispatches/${d.id}/legs`, { legs: rows });
        UI.toast(`已儲存 ${r.legs.length} 段`);
        App.reload();
      }
    });
  },

  // 延誤多久：表定與實際都填了才算得出來
  delayText(d) {
    if (!d.sched_time || !d.actual_time) return '<span class="muted">—</span>';
    const min = Math.round((Date.parse(String(d.actual_time).replace(' ', 'T') + ':00Z')
      - Date.parse(String(d.sched_time).replace(' ', 'T') + ':00Z')) / 60000) || 0;
    if (!min) return UI.tag('準點', 'ok');
    return UI.tag((min > 0 ? '延誤 ' : '提前 ') + UI.dur(Math.abs(min)), min > 0 ? 'danger' : 'ok');
  },

  // 回報航班實際時間。
  // 勾「一起推移」時，這張派車單與駕駛分段會跟著移動，並立刻重跑衝突檢查；
  // 後面那幾張單子只列出來，不自動搬 —— 那是別的旅客約好的時間。
  flightDialog(d) {
    UI.modal({
      title: `航班回報　${d.flight_no}`, wide: true, submitText: '儲存並推移時間',
      body: `<div class="notice info">
          表定 <b>${UI.esc(d.sched_time || '未填')}</b>，目前出車時間 <b>${UI.esc(d.start_at)}</b>。
          填入實際起降時間後，這張派車單與駕駛分段會依延誤時間整體推移。
        </div>
        <div class="form-grid">
          ${UI.input('actual_time', '實際起降時間', { type: 'datetime-local', value: UI.toLocalInput(d.actual_time || d.sched_time) })}
          ${UI.select('flight_status', '航班狀態', twOpts(TW.flight_status), { value: d.flight_status || '', plain: true })}
          ${UI.checkbox('shift', '一併推移派車時間', true, { text: '出車與收車時間跟著延誤一起移動' })}
        </div>
        <div id="fl-result"></div>`,
      onSubmit: async (el, close) => {
        const v = UI.formData(el);
        const r = await POST(`/dispatches/${d.id}/flight`, {
          actual_time: v.actual_time, flight_status: v.flight_status, shift: !!v.shift
        });
        const conflicts = (r.affected || []).filter(a => a.conflict);
        UI.toast(`已回報：${r.delta_text}`);
        close();
        App.reload();
        // 推移之後撞到別張單的話，不能只是關掉視窗當作沒事
        if (r.issues.length || conflicts.length) {
          UI.modal({
            title: '推移後的影響', wide: true, hideFooter: true,
            body: `<div class="notice warn">這張派車單已移到 <b>${UI.esc(r.dispatch.start_at)} ~ ${UI.esc(r.dispatch.end_at)}</b>（${UI.esc(r.delta_text)}）。</div>
              ${App.issueList(r.issues, '移動後沒有與其他派車衝突')}
              <div class="section-title">同車／同司機後續的行程</div>
              ${UI.table(['狀態', '派車單', '時間', '車輛／司機', '客戶', '間隔'],
                (r.affected || []).map(a => `<tr>
                  <td>${a.conflict ? UI.tag('已重疊', 'danger') : UI.tag('尚可', 'ok')}</td>
                  <td><a href="#dispatches?id=${a.id}">${UI.esc(a.dispatch_no)}</a></td>
                  <td class="nowrap">${UI.esc(a.start_at)}</td>
                  <td>${UI.esc(a.plate || '')} ${UI.esc(a.driver_name || '')}</td>
                  <td>${UI.esc(a.customer_name || '—')}</td>
                  <td>${a.gap_min >= 0 ? UI.dur(a.gap_min) : UI.tag('重疊 ' + UI.dur(-a.gap_min), 'danger')}</td>
                </tr>`), '這台車與這位司機後面沒有其他行程')}
              <div class="muted">後續行程不會自動移動：那是別的旅客約好的時間，要換車、改時間或通知旅客，由調度員決定。</div>`
          });
        }
      }
    });
  },

  async detail(id) {
    const d = await GET('/dispatches/' + id);
    const cost = d.driver_fee + d.toll + d.parking + d.fuel + d.other_cost;
    const m = UI.modal({
      title: `派車單 ${d.dispatch_no}`, wide: true, hideFooter: true,
      body: `
        ${App.issueList(d.issues, '排班與法規檢查都通過')}
        <div class="detail-grid">
          <div><span>狀態</span>${App.statusTag('dispatch_status', d.status)}</div>
          <div><span>出車</span>${UI.esc(d.start_at)}</div>
          <div><span>收車</span>${UI.esc(d.end_at)}</div>
          <div><span>時長</span>${UI.dur(d.duration_min)}</div>
          <div><span>車輛</span>${UI.esc(d.plate || '未指派')}${d.vtype ? `（${UI.esc(d.vtype)}／${d.seats}座）` : ''}</div>
          <div><span>司機</span>${UI.esc(d.driver_name || '未指派')}　${UI.esc(d.driver_phone || '')}</div>
          <div><span>隨團</span>${UI.esc(d.guide_name || '—')}</div>
          <div><span>人數</span>${d.pax} 位</div>
          <div><span>路線</span>${UI.esc([d.place_from, d.place_to].filter(Boolean).join(' → ') || '—')}</div>
          <div><span>訂單</span>${d.order_no ? `<a href="#orders?id=${d.order_id}">${UI.esc(d.order_no)}</a> ${UI.esc(d.customer_name || '')}` : '—'}</div>
          <div><span>現場成本</span>${UI.fmtMoney(cost)}</div>
          <div><span>發送時間</span>${UI.esc(d.sent_at || '未發送')}</div>
        </div>
        ${d.pickup_note ? `<div class="notice info"><b>注意事項</b>　${UI.esc(d.pickup_note)}</div>` : ''}

        ${d.flight_no ? `<div class="section-title">接送機　${UI.esc(d.flight_no)}　${UI.esc(twLabel('flight_dir', d.flight_dir))}</div>
        <div class="detail-grid">
          <div><span>航廈</span>${UI.esc(d.terminal || '—')}</div>
          <div><span>表定</span>${UI.esc(d.sched_time || '未填')}</div>
          <div><span>實際</span>${UI.esc(d.actual_time || '未確認')}</div>
          <div><span>延誤</span>${Dispatch.delayText(d)}</div>
          <div><span>航班狀態</span>${UI.esc(twLabel('flight_status', d.flight_status))}</div>
          <div><span>上車點</span>${UI.esc(d.pickup_point || '—')}</div>
          <div><span>下車點</span>${UI.esc(d.dropoff_point || '—')}</div>
          <div><span>舉牌</span>${UI.esc(d.meet_sign || '—')}</div>
        </div>` : ''}

        <div class="section-title">交車／還車驗車紀錄</div>
        <div id="dp-checks"><div class="muted">載入中…</div></div>

        <div class="section-title">駕駛分段（${d.legs.length} 段）</div>
        ${d.legs.length ? UI.table(['類型', '開始', '結束', '路段'], d.legs.map(l => `<tr>
            <td>${l.is_driving ? UI.tag('駕駛', 'primary') : UI.tag('休息', 'ok')}</td>
            <td class="nowrap">${UI.esc(l.start_at)}</td>
            <td class="nowrap">${UI.esc(l.end_at)}</td>
            <td>${UI.esc([l.place_from, l.place_to].filter(Boolean).join(' → ') || '—')}</td></tr>`))
          : '<div class="notice warn">尚未拆分段：整趟會被當成一段連續駕駛來計算工時，超過 4 小時就會被列為違規。</div>'}

        <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn small" id="edit">編輯</button>
          <button class="btn small secondary" id="legs">駕駛分段</button>
          <button class="btn small secondary" id="text">派車單內容</button>
          <button class="btn small warn" id="send">發送給司機</button>
          ${d.flight_no ? '<button class="btn small secondary" id="flight">回報航班時間</button>' : ''}
          <button class="btn small secondary" id="chk-out">＋ 交車驗車</button>
          <button class="btn small secondary" id="chk-in">＋ 還車驗車</button>
          <select id="st" style="padding:6px 10px;border:1px solid var(--border);border-radius:6px">
            ${twOpts(TW.dispatch_status).map(([k, v]) => `<option value="${k}"${k === d.status ? ' selected' : ''}>${v}</option>`).join('')}
          </select>
          <button class="btn small secondary" id="setst">更新狀態</button>
        </div>`
    });
    const el = m.body;
    el.querySelector('#edit').onclick = () => { m.close(); Dispatch.form(d); };
    el.querySelector('#legs').onclick = () => { m.close(); Dispatch.legsEditor(d, d.legs); };
    el.querySelector('#text').onclick = async () => {
      const r = await GET(`/dispatches/${d.id}/text`);
      UI.modal({ title: '派車單內容', wide: true, hideFooter: true,
        body: `<div class="notice ${r.line_enabled ? 'info' : 'warn'}">${r.line_enabled
          ? '已設定 LINE，按「發送給司機」會實際送出。'
          : '尚未設定 LINE Token，發送會走模擬模式（只留紀錄不真的送出）。可在系統設定填入。'}</div>
          <pre class="msg">${UI.esc(r.text)}</pre>` });
    };
    el.querySelector('#send').onclick = async () => {
      if (!d.driver_id) return UI.err(new Error('還沒指派司機'));
      const r = await POST(`/dispatches/${d.id}/send`);
      UI.toast(r.status === 'sent' ? '已透過 LINE 發送給司機'
        : r.status === 'failed' ? `發送失敗：${r.error}` : '已記錄（模擬模式，未實際送出）', r.status === 'failed');
      m.close(); App.reload();
    };
    if (d.flight_no) el.querySelector('#flight').onclick = () => { m.close(); Dispatch.flightDialog(d); };
    el.querySelector('#chk-out').onclick = () => { m.close(); Checks.form(d, 'out'); };
    el.querySelector('#chk-in').onclick = () => { m.close(); Checks.form(d, 'in'); };
    Checks.renderList(el.querySelector('#dp-checks'), d);
    el.querySelector('#setst').onclick = async () => {
      await POST(`/dispatches/${d.id}/status`, { status: el.querySelector('#st').value });
      UI.toast('狀態已更新'); m.close(); App.reload();
    };
  }
};

App.page('dispatches', {
  title: '派車單', module: 'dispatches',
  sub: '排車、排司機，存檔前自動檢查時間衝突、座位、證照與工時',
  help: {
    intro: '一張派車單＝一次出車。建立時系統會同時檢查五件事：時間有沒有跟別張單撞、周轉緩衝夠不夠、座位夠不夠、車輛與司機的證照有沒有過期、排進去以後司機會不會超時。',
    steps: [
      '「新增派車單」→ 選訂單、時間、車、司機，下方即時顯示檢查結果。',
      '有紅色「衝突」就要改；黃色「提醒」可以自行判斷後仍然排入。',
      '存檔後開啟「駕駛分段」把休息排進去（可按「依法規自動排休息」產生初版）。',
      '按「發送給司機」把派車單內容送出，司機回覆後把狀態改成「司機已接」。'
    ],
    terms: [
      ['周轉緩衝', '同一台車兩趟之間至少要留的時間（回場、加油、洗車、交接），可在系統設定或個別車輛調整。'],
      ['強制排入', '有硬衝突時仍要儲存，需要另外確認一次，並會記錄在稽核軌跡。']
    ]
  },
  async render(el) {
    const st = {
      from: App.pageQuery.get('from') || UI.addDays(UI.today(), -7),
      to: App.pageQuery.get('to') || UI.addDays(UI.today(), 30),
      status: App.pageQuery.get('status') || '',
      vehicle_id: '', driver_id: '', q: ''
    };
    // 派車表單要用的訂單清單（近期的已成立單）
    // 用 /order-options 而不是 /orders：調度員不一定有訂單模組的權限，
    // 但派車一定要選得到訂單。這支只回挑選需要的欄位。
    Dispatch._orders = await GET('/order-options' + App.qs({ from: UI.addDays(UI.today(), -30) })).catch(() => []);

    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 新增派車單</button><span class="spacer"></span>`;
    bar.appendChild(App.exportBtn('dispatches', () => ({ from: st.from, to: st.to }), '⬇ 匯出派車表'));

    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'from', label: '起', type: 'date', value: st.from },
      { name: 'to', label: '迄', type: 'date', value: st.to },
      { name: 'status', label: '狀態', type: 'select', value: st.status, options: [['', '全部狀態']].concat(twOpts(TW.dispatch_status)) },
      { name: 'vehicle_id', label: '車輛', type: 'select', value: '', options: App.vehicleOptions('全部車輛') },
      { name: 'driver_id', label: '司機', type: 'select', value: '', options: App.driverOptions('全部司機', ['driver', 'driver_guide']) },
      { name: 'q', label: '搜尋', placeholder: '單號、地點' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);
    bar.querySelector('#add').onclick = () => Dispatch.form(null);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/dispatches' + App.qs(st));
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>共 ${rows.length} 張</h3></div>
        ${UI.table(['出車', '單號', '車輛', '司機', '路線', '人數', '訂單', '分段', '現場成本', '狀態'],
          rows.map(r => `<tr data-id="${r.id}" style="cursor:pointer">
            <td class="nowrap"><strong>${UI.esc(r.dispatch_date)}</strong><div class="muted">${UI.hhmm(r.start_at)} ~ ${UI.hhmm(r.end_at)}</div></td>
            <td>${UI.esc(r.dispatch_no)}</td>
            <td>${UI.esc(r.plate || '<未指派>')}<div class="muted">${UI.esc(r.vtype || '')}</div></td>
            <td>${UI.esc(r.driver_name || '<未指派>')}</td>
            <td>${UI.esc([r.place_from, r.place_to].filter(Boolean).join(' → ') || r.title || '—')}</td>
            <td>${r.pax}</td>
            <td>${r.order_no ? UI.esc(r.order_no) : '—'}<div class="muted">${UI.esc(r.customer_name || '')}</div></td>
            <td>${r.leg_count ? UI.tag(r.leg_count + ' 段', 'ok') : UI.tag('未拆', 'warn')}</td>
            <td class="right">${UI.fmtMoney(r.driver_fee + r.toll + r.parking + r.fuel + r.other_cost)}</td>
            <td>${App.statusTag('dispatch_status', r.status)}</td>
          </tr>`), '這段期間沒有派車單')}
      </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => Dispatch.detail(tr.dataset.id));
    }

    await load();
    const openId = App.pageQuery.get('id');
    if (openId) Dispatch.detail(openId);
    if (App.pageQuery.get('new')) Dispatch.form(null);
  }
});
