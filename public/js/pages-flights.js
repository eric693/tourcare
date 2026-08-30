// 接送機看板：航班表定與實際時間、延誤後的推移

App.page('flights', {
  title: '接送機看板', module: 'flights',
  sub: '今天要接哪幾班、飛機到了沒、延誤之後車要不要跟著移',
  help: {
    intro: '接機的出車時間不是我們決定的，是飛機決定的。這一頁把當天所有接送機任務的表定與實際時間放在一起，延誤時一鍵把派車時間往後推。',
    steps: [
      '在派車單填上航班編號、接機／送機與航班表定時間，這一頁就會出現這一班。',
      '飛機落地（或起飛）後，按「回報」填入實際時間，勾「一併推移」讓派車時間跟著移動。',
      '推移後系統會馬上重跑衝突檢查，並列出同車、同司機後面還有哪些行程受影響。',
      '司機打電話來問「BR225 那班」時，用搜尋欄直接查航班號、旅客、車牌或司機都找得到。'
    ],
    notes: [
      '後面的行程不會自動搬走：那是別的旅客約好的時間，要換車、改時間還是通知旅客，由調度員決定。',
      '延誤 15 分鐘以內不會在儀表板上示警 —— 飛機晚幾分鐘是常態，每一班都跳提醒等於沒有提醒。'
    ]
  },
  async render(el) {
    const st = {
      from: App.pageQuery.get('from') || UI.today(),
      days: App.pageQuery.get('days') || '1',
      dir: '', q: ''
    };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'from', label: '日期', type: 'date', value: st.from },
      { name: 'days', label: '天數', type: 'select', value: st.days, options: [['1', '當天'], ['3', '三天'], ['7', '一週']] },
      { name: 'dir', label: '類別', type: 'select', value: '', options: [['', '接機與送機']].concat(twOpts(TW.flight_dir).filter(([k]) => k)) },
      { name: 'q', label: '搜尋', placeholder: '航班號、旅客、車牌、司機、接送點' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const to = UI.addDays(st.from, Math.max(0, Number(st.days) - 1));
      let rows = await GET('/flights' + App.qs({ from: st.from, to, q: st.q }));
      if (st.dir) rows = rows.filter(r => r.flight_dir === st.dir);
      const delayed = rows.filter(r => r.delay_min >= 15).length;
      const pending = rows.filter(r => !r.actual_time).length;

      body.innerHTML = `
        <div class="kpi-row">
          <div class="kpi"><div class="kpi-label">接送機任務</div><div class="kpi-value">${rows.length} 班</div>
            <div class="kpi-sub">${UI.esc(st.from)}${st.days > 1 ? ` ~ ${to}` : ''}</div></div>
          <div class="kpi ${delayed ? 'danger' : ''}"><div class="kpi-label">延誤 15 分鐘以上</div>
            <div class="kpi-value">${delayed} 班</div><div class="kpi-sub">需要推移派車時間</div></div>
          <div class="kpi ${pending ? 'warn' : ''}"><div class="kpi-label">尚未確認起降</div>
            <div class="kpi-value">${pending} 班</div><div class="kpi-sub">飛機到了要回報</div></div>
        </div>
        <div class="card">
          <div class="card-head"><h3>航班清單</h3></div>
          ${UI.table(['航班', '類別', '表定', '實際', '延誤', '出車 ~ 收車', '車輛／司機', '旅客', '接送點', ''],
            rows.map(r => `<tr>
              <td><strong>${UI.esc(r.flight_no)}</strong><div class="muted">${UI.esc(r.dispatch_no)}</div></td>
              <td>${UI.tag(r.dir_label, r.flight_dir === 'departure' ? '' : 'primary')}
                ${r.terminal ? `<div class="muted">${UI.esc(r.terminal)}</div>` : ''}</td>
              <td class="nowrap">${UI.esc(r.sched_time || '—')}</td>
              <td class="nowrap">${r.actual_time ? UI.esc(r.actual_time) : '<span class="muted">未確認</span>'}</td>
              <td>${r.flight_status === 'cancelled' ? UI.tag('航班取消', 'danger')
                : !r.actual_time ? '—'
                : r.delay_min > 0 ? UI.tag('延 ' + UI.dur(r.delay_min), 'danger')
                : r.delay_min < 0 ? UI.tag('早 ' + UI.dur(-r.delay_min), 'ok') : UI.tag('準點', 'ok')}</td>
              <td class="nowrap">${UI.esc(r.start_at)}<div class="muted">~ ${UI.hhmm(r.end_at)}</div></td>
              <td>${UI.esc(r.plate || '未指派')}<div class="muted">${UI.esc(r.driver_name || '未指派司機')}${r.driver_phone ? '　' + UI.esc(r.driver_phone) : ''}</div></td>
              <td>${r.order_no ? `<a href="#orders?id=${r.order_id}">${UI.esc(r.customer_name || r.order_no)}</a>` : '—'}
                <div class="muted">${r.pax} 位</div></td>
              <td>${UI.esc(r.pickup_point || r.dropoff_point || '—')}
                ${r.meet_sign ? `<div class="muted">舉牌：${UI.esc(r.meet_sign)}</div>` : ''}</td>
              <td class="nowrap">
                <button class="btn tiny" data-fl="${r.id}">回報</button>
                ${App.can('dispatches') ? `<button class="btn tiny secondary" data-dp="${r.id}">派車單</button>` : ''}</td>
            </tr>`), st.q ? `找不到符合「${UI.esc(st.q)}」的接送機任務` : '這段期間沒有接送機任務。在派車單填上航班編號就會出現在這裡。')}
        </div>`;
      // 回報視窗只需要這一班的航班資料，看板上已經有了 —— 不必再打一次
      // /dispatches/:id（那支要「派車單」模組權限，只有接送機權限的人會被擋）
      body.querySelectorAll('[data-fl]').forEach(b => b.onclick = () => {
        Dispatch.flightDialog(rows.find(r => String(r.id) === b.dataset.fl));
      });
      body.querySelectorAll('[data-dp]').forEach(b => b.onclick = () => Dispatch.detail(b.dataset.dp));
    }
    await load();
  }
});
