// 營運儀表板與派車看板

App.page('dashboard', {
  title: '營運儀表板', module: 'dashboard',
  sub: '今天要出的車、出發前還沒做的事、這個月的錢',
  help: {
    intro: '這一頁把「今天會出事的地方」集中在最上面。警示區清空了，才代表明後天可以安心。',
    steps: [
      '先看「今日出車」確認每一趟都有車有司機，狀態是否已發給司機。',
      '再看警示區：未派車、未發送、未投保、未達成團、證照到期、工時違規、逾期款項。',
      '每一列都可以點過去處理，處理完回來重新整理，該列就會消失。',
      '有接送機任務時，上方會多一張「今日接送機」表：飛機落地後把實際時間填回去（在接送機看板），後面的時間才會跟著推移。'
    ],
    notes: [
      '「未投保」是出團前十四天內、還沒有任何一張已投保保單的訂單，這是旅行社最不能漏的一項。',
      '工時違規取最近兩週的資料，依汽車運輸業管理規則的駕駛時間限制判定。'
    ]
  },
  async render(el) {
    const st = { date: App.pageQuery.get('date') || UI.today() };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'date', label: '基準日', type: 'date', value: st.date }
    ], v => { st.date = v.date || UI.today(); render(); }));
    el.appendChild(body);
    await render();

    async function render() {
    const el = body;
    const d = await GET('/dashboard' + App.qs({ date: st.date }));
    const A = d.alerts, M = d.money;

    const kpi = (label, value, sub, cls) => `<div class="kpi ${cls || ''}">
      <div class="kpi-label">${UI.esc(label)}</div>
      <div class="kpi-value">${value}</div>
      <div class="kpi-sub">${sub || ''}</div></div>`;

    const alertCard = (title, rows, render, emptyText, linkFn) => {
      if (!rows || !rows.length) return '';
      return `<div class="card alert-card">
        <div class="card-head"><h3>${UI.esc(title)}<span class="badge danger">${rows.length}</span></h3></div>
        <ul class="alert-list">${rows.slice(0, 12).map(r => {
          const href = linkFn ? linkFn(r) : null;
          const inner = render(r);
          return `<li>${href ? `<a href="${href}">${inner}</a>` : inner}</li>`;
        }).join('')}${rows.length > 12 ? `<li class="muted">…另有 ${rows.length - 12} 筆</li>` : ''}</ul>
      </div>`;
    };

    el.innerHTML = `
      <div class="kpi-row">
        ${kpi('今日出車', d.counts.today_dispatch + ' 趟', `載客 ${d.counts.today_pax} 人`)}
        ${kpi('本週派車', d.counts.week_dispatch + ' 趟', `${d.week.start} ~ ${d.week.end}`)}
        ${kpi('進行中訂單', d.counts.open_orders + ' 張', `詢價中 ${d.counts.inquiry} 張`)}
        ${kpi('本月毛利', UI.fmtMoney(M.month_pl.gross), `營收 ${UI.fmtMoney(M.month_pl.revenue)}`, M.month_pl.gross < 0 ? 'danger' : '')}
        ${kpi('應收未收', UI.fmtMoney(M.receivable_total), `應付未付 ${UI.fmtMoney(M.payable_total)}`, M.receivable_total > 0 ? 'warn' : '')}
        ${kpi('待處理異常', d.counts.open_issues + ' 件', '客訴、故障、行程異動', d.counts.open_issues ? 'warn' : '')}
        ${kpi('線上預訂待處理', d.counts.new_bookings + ' 筆', '官網送來的詢價', d.counts.new_bookings ? 'warn' : '')}
        ${kpi('今日接送機', d.counts.today_flights + ' 班', '延誤時要記得推移時間')}
      </div>

      <div class="card">
        <div class="card-head"><h3>今日出車（${UI.esc(d.date)}）</h3></div>
        ${UI.table(['時間', '派車單', '車輛', '司機', '路線', '人數', '客戶', '狀態'],
          d.today_dispatches.map(x => `<tr>
            <td class="nowrap"><strong>${UI.hhmm(x.start_at)}</strong> ~ ${UI.hhmm(x.end_at)}</td>
            <td><a href="#dispatches?id=${x.id}">${UI.esc(x.dispatch_no)}</a></td>
            <td>${UI.esc(x.plate || '—')}</td>
            <td>${UI.esc(x.driver_name || '<未指派>')}</td>
            <td>${UI.esc([x.place_from, x.place_to].filter(Boolean).join(' → ') || '—')}</td>
            <td>${x.pax}</td>
            <td>${UI.esc(x.customer_name || '—')}</td>
            <td>${App.statusTag('dispatch_status', x.status)}</td>
          </tr>`), '今天沒有排定的行程')}
      </div>

      ${d.today_flights.length ? `<div class="card">
        <div class="card-head"><h3>今日接送機</h3></div>
        ${UI.table(['航班', '表定', '實際', '延誤', '出車', '車輛／司機', '旅客', '接送點'],
          d.today_flights.map(f => `<tr>
            <td><a href="#flights">${UI.esc(f.flight_no)}</a><div class="muted">${UI.esc(f.dir_label)}${f.terminal ? '／' + UI.esc(f.terminal) : ''}</div></td>
            <td class="nowrap">${UI.hhmm(f.sched_time) || '—'}</td>
            <td class="nowrap">${UI.hhmm(f.actual_time) || '<span class="muted">未確認</span>'}</td>
            <td>${f.delay_min > 0 ? UI.tag('延 ' + UI.dur(f.delay_min), 'danger') : f.delay_min < 0 ? UI.tag('早 ' + UI.dur(-f.delay_min), 'ok') : '—'}</td>
            <td class="nowrap">${UI.hhmm(f.start_at)}</td>
            <td>${UI.esc(f.plate || '未指派')}<div class="muted">${UI.esc(f.driver_name || '未指派司機')}</div></td>
            <td>${UI.esc(f.customer_name || '—')}</td>
            <td>${UI.esc(f.pickup_point || f.dropoff_point || '—')}</td>
          </tr>`), '今天沒有接送機任務')}
      </div>` : ''}

      <div class="grid-2">
        ${alertCard('線上預訂待處理', A.new_bookings,
          r => `${UI.esc(r.booking_no)}　${UI.esc(r.name)}　${r.start_date}（${r.pax} 人）${UI.fmtMoney(r.quote_amount)}`,
          '', () => '#bookings')}
        ${alertCard('航班延誤或取消', A.flights_delayed,
          r => `${UI.esc(r.flight_no)}　${UI.esc(r.dir_label)}　${r.flight_status === 'cancelled' ? '航班取消' : '延誤 ' + UI.dur(r.delay_min)}　${UI.esc(r.customer_name || '')}`,
          '', () => '#flights')}
        ${alertCard('接送機尚未確認起降時間', A.flights_unconfirmed,
          r => `${UI.esc(r.flight_no)}　表定 ${UI.hhmm(r.sched_time) || '未填'}　${UI.esc(r.customer_name || '')}`,
          '', () => '#flights')}
        ${alertCard('出車已完成但沒有還車紀錄', A.checks_missing,
          r => `${r.dispatch_date}　${UI.esc(r.dispatch_no)}　${UI.esc(r.plate || '')}　${UI.esc(r.driver_name || '')}`,
          '', r => `#dispatches?id=${r.id}`)}
        ${alertCard('已成立卻還沒派車', A.undispatched,
          r => `${r.start_date}　${UI.esc(r.order_no)}　${UI.esc(r.customer_name)}（${r.pax} 人）`,
          '', r => `#orders?id=${r.id}`)}
        ${alertCard('派車單還沒發給司機', A.unsent,
          r => `${UI.hhmm(r.start_at)}　${UI.esc(r.dispatch_no)}　${UI.esc(r.driver_name || '未指派司機')}`,
          '', r => `#dispatches?id=${r.id}`)}
        ${alertCard('出團在即但尚未投保旅責險', A.uninsured,
          r => `${r.start_date}　${UI.esc(r.order_no)}　${UI.esc(r.customer_name)}（${r.pax} 人）`,
          '', r => `#policies`)}
        ${alertCard('出國團尚未指派領隊', A.tours_no_leader,
          r => `${r.start_date}　${UI.esc(r.tour_code)} ${UI.esc(r.name)}　${UI.esc(r.country || '')}`,
          '', r => `#tours?id=${r.id}`)}
        ${alertCard('出國團護照有問題', A.passport,
          r => `${r.start_date}　${UI.esc(r.order_no)}　${UI.esc(r.name)}：${UI.esc(r.problem)}`,
          '', r => `#orders?id=${r.order_id}`)}
        ${alertCard('未達成團人數', A.tours_short,
          r => `${r.start_date}　${UI.esc(r.tour_code)} ${UI.esc(r.name)}　差 ${r.short} 人${r.overdue ? '（判定日已過）' : ''}`,
          '', r => `#tours?id=${r.id}`)}
        ${alertCard('證照／保險已過期', A.expiry_expired,
          r => `${UI.esc(r.name)}　${UI.esc(r.item)}　${r.date}（已過 ${-r.days} 天）`,
          '', () => '#expiry')}
        ${alertCard('證照即將到期', A.expiry_soon,
          r => `${UI.esc(r.name)}　${UI.esc(r.item)}　${r.date}（剩 ${r.days} 天）`,
          '', () => '#expiry')}
        ${alertCard('司機工時違規（近兩週）', A.hos,
          r => `${UI.esc(r.name)}　${r.high ? `嚴重 ${r.high} 項` : ''}${r.normal ? `　提醒 ${r.normal} 項` : ''}`,
          '', r => `#hos?driver=${r.driver_id}`)}
        ${alertCard('逾期未收款', A.overdue_receivables,
          r => `${UI.esc(r.order_no)}　${UI.esc(r.customer_name)}　${UI.fmtMoney(r.outstanding)}（逾 ${r.overdue_days} 天）`,
          '', () => '#payments')}
        ${alertCard('逾期未付供應商', A.overdue_payables,
          r => `${UI.esc(r.vendor_name || '未指定')}　${UI.esc(r.title)}　${UI.fmtMoney(r.amount)}（${r.due_date}）`,
          '', () => '#costs')}
      </div>

      <div class="card">
        <div class="card-head"><h3>本月營運（${UI.esc(d.month)}）</h3></div>
        <div class="stat-grid">
          <div><span>營收</span><b>${UI.fmtMoney(M.month_pl.revenue)}</b></div>
          <div><span>其中代收轉付</span><b>${UI.fmtMoney(M.month_pl.pass_through)}</b></div>
          <div><span>應稅服務費</span><b>${UI.fmtMoney(M.month_pl.service_revenue)}</b></div>
          <div><span>成本</span><b>${UI.fmtMoney(M.month_pl.cost)}</b></div>
          <div><span>取消違約金收入</span><b>${UI.fmtMoney(M.month_pl.penalty)}</b></div>
          <div><span>毛利</span><b class="${UI.moneyClass(M.month_pl.gross)}">${UI.fmtMoney(M.month_pl.gross)}</b></div>
          <div><span>現金流入</span><b>${UI.fmtMoney(M.month_cash.inflow)}</b></div>
          <div><span>現金流出</span><b>${UI.fmtMoney(M.month_cash.outflow)}</b></div>
        </div>
      </div>`;
    }
  }
});

App.page('board', {
  title: '派車看板', module: 'board',
  sub: '車輛與司機的時間軸；紅色代表同一資源被重複排到',
  help: {
    intro: '調度員的主畫面。橫軸是時間，每一列是一台車（或一位司機），色塊是一趟行程。',
    steps: [
      '上方選日期區間與檢視方式（依車輛／依司機），可看 1 天到 31 天。',
      '色塊點下去直接開派車單；紅色的色塊代表這一列有時間重疊，要先處理。',
      '右側「尚未派車」是這段期間已成立但還沒排車的訂單，處理完就會消失。'
    ],
    notes: [
      '同一資源時間重疊會標紅；沒重疊但空檔小於周轉緩衝（預設 30 分鐘）不會標紅，但在建立派車單時會提醒。',
      '取消的派車單不佔用時間軸。'
    ]
  },
  async render(el) {
    const st = {
      start: App.pageQuery.get('start') || UI.today(),
      days: Number(App.pageQuery.get('days')) || 7,
      resource: App.pageQuery.get('resource') || 'vehicle',
      q: '', status: ''
    };

    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'start', label: '起始日', type: 'date', value: st.start },
      { name: 'days', label: '天數', type: 'select', value: st.days, options: [[1, '1 天（時刻表）'], [3, '3 天'], [7, '7 天'], [14, '14 天'], [31, '31 天']] },
      { name: 'resource', label: '檢視方式', type: 'select', value: st.resource, options: [['vehicle', '依車輛'], ['driver', '依司機']] },
      { name: 'status', label: '狀態', type: 'select', value: '', options: [['', '全部狀態']].concat(twOpts(TW.dispatch_status)) },
      { name: 'q', label: '搜尋', placeholder: '客戶、單號、地點、車牌、司機' }
    ], v => { Object.assign(st, v); st.days = Number(st.days) || 7; load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const q = App.qs({ start: st.start, days: st.days, resource: st.resource });
      const [d, pending] = await Promise.all([GET('/board' + q), GET('/board/pending' + q).catch(() => [])]);
      // 搜尋與狀態在前端篩：看板一次就把整段期間撈回來了，再打一次伺服器只是變慢。
      // 篩掉的行程整列留著（空的列代表那台車這段期間沒有符合的行程），
      // 這樣「哪一台車有空」的資訊不會因為搜尋而消失。
      const kw = (st.q || '').trim().toLowerCase();
      const keep = it => (!st.status || it.status === st.status)
        && (!kw || `${it.dispatch_no} ${it.customer_name || ''} ${it.title || ''} ${it.place_from || ''} ${it.place_to || ''} ${it.plate || ''} ${it.driver_name || ''} ${it.order_no || ''} ${it.tour_code || ''}`.toLowerCase().includes(kw));
      const filtered = {
        ...d,
        lanes: d.lanes.map(l => ({ ...l, items: l.items.filter(keep) })),
        unassigned: d.unassigned.filter(keep)
      };
      const hits = filtered.lanes.reduce((n, l) => n + l.items.length, 0) + filtered.unassigned.length;
      body.innerHTML = (kw || st.status
        ? `<div class="notice info">篩選中：符合 ${hits} 趟。清空搜尋與狀態可看回全部。</div>` : '')
        + renderBoard(filtered) + renderPending(pending);
      body.querySelectorAll('[data-open]').forEach(x => x.onclick = () => { location.hash = `dispatches?id=${x.dataset.open}`; });
    }

    function renderBoard(d) {
      const startMin = Date.parse(d.start + 'T00:00:00Z');
      const totalMin = d.days * 1440;

      // 時間軸用固定像素寬，不用百分比。
      // 百分比會讓 31 天檢視把每一趟壓成幾像素寬的細條，文字全部被截掉、也點不準；
      // 改成「每天給固定寬度、不夠就整條橫向捲動」，每一趟才有看得懂的空間。
      const perDay = d.days === 1 ? 1080 : d.days <= 3 ? 420 : d.days <= 7 ? 240 : 150;
      const trackW = d.days * perDay;
      const pxPerMin = trackW / totalMin;
      const oneDay = d.days === 1;

      // 刻度：一天的檢視標到小時，多天的標到日期
      const marks = [];
      if (oneDay) {
        for (let h = 0; h <= 24; h += 2) marks.push({ x: h * 60 * pxPerMin, label: String(h).padStart(2, '0') + ':00' });
      } else {
        for (let i = 0; i < d.days; i++) {
          const day = UI.addDays(d.start, i);
          const dow = ['日', '一', '二', '三', '四', '五', '六'][new Date(day + 'T00:00:00Z').getUTCDay()];
          const weekend = dow === '六' || dow === '日';
          marks.push({ x: i * 1440 * pxPerMin, label: `${day.slice(5)}（${dow}）`, weekend, width: 1440 * pxPerMin });
        }
      }
      const grid = marks.map(m =>
        `<div class="tl-mark${m.weekend ? ' weekend' : ''}" style="left:${m.x}px${m.width ? `;width:${m.width}px` : ''}">
          <span>${UI.esc(m.label)}</span></div>`).join('');

      // 今天的位置：整個月的檢視裡，一條線就知道自己看的是過去還是未來
      const todayMin = Date.parse(UI.today() + 'T00:00:00Z');
      const nowX = (todayMin - startMin) / 60000 * pxPerMin;
      const nowLine = (nowX >= 0 && nowX <= trackW)
        ? `<div class="tl-now" style="left:${nowX}px"></div>` : '';

      // 同一列裡時間重疊的行程要分層堆疊，否則後畫的會蓋住前面那一張 ——
      // 而「有東西被蓋住」正是這個看板要幫忙避免的事。
      const packTracks = items => {
        const ends = [];   // 每一層目前排到的時間
        const sorted = items.slice().sort((a, b) => (a.start_at < b.start_at ? -1 : 1));
        for (const it of sorted) {
          let t = ends.findIndex(e => e <= it.start_at);
          if (t === -1) { t = ends.length; ends.push(''); }
          ends[t] = it.end_at;
          it._track = t;
        }
        return { items: sorted, tracks: Math.max(1, ends.length) };
      };

      const bar = it => {
        const s = Math.max(startMin, Date.parse(it.start_at.replace(' ', 'T') + ':00Z'));
        const e = Math.min(startMin + totalMin * 60000, Date.parse(it.end_at.replace(' ', 'T') + ':00Z'));
        if (e <= s) return '';
        const left = (s - startMin) / 60000 * pxPerMin;
        const width = Math.max(8, (e - s) / 60000 * pxPerMin);
        const who = it.customer_name || it.title || it.order_no || '';
        // 放不下就不放文字，只留色塊（滑過去仍有完整資訊）——
        // 硬塞一段被切掉的字，比留白更難讀
        const label = width >= 96 ? `${UI.hhmm(it.start_at)} ${who}`
          : width >= 52 ? UI.hhmm(it.start_at) : '';
        const tip = [`${it.dispatch_no}`, `${it.start_at} ~ ${it.end_at}`,
          `${who}${it.pax ? `　${it.pax} 人` : ''}`,
          [it.place_from, it.place_to].filter(Boolean).join(' → '),
          `車輛：${it.plate || '未指派'}　司機：${it.driver_name || '未指派'}`,
          `狀態：${twLabel('dispatch_status', it.status)}${it.clash ? '（時間重疊）' : ''}`
        ].filter(Boolean).join('\n');
        return `<div class="tl-bar st-${UI.esc(it.status)}${it.clash ? ' clash' : ''}"
          style="left:${left.toFixed(1)}px;width:${width.toFixed(1)}px;top:${8 + (it._track || 0) * 28}px"
          data-open="${it.id}" title="${UI.esc(tip)}">${label ? `<span>${UI.esc(label)}</span>` : ''}</div>`;
      };

      const laneHtml = (label, sub, items, cls = '') => {
        const packed = packTracks(items);
        const h = 8 + packed.tracks * 28 + 6;
        return `<div class="tl-row ${cls}" style="height:${h}px">
          <div class="tl-name">${UI.esc(label)}<small>${UI.esc(sub || '')}</small></div>
          <div class="tl-track" style="width:${trackW}px">${grid}${nowLine}${packed.items.map(bar).join('')}</div>
        </div>`;
      };

      const lanes = d.lanes.map(l =>
        laneHtml(l.label, twLabel('role_type', l.sub) || l.sub || '', l.items)).join('');

      const un = d.unassigned.length
        ? laneHtml(`未指派${d.resource === 'driver' ? '司機' : '車輛'}`, `${d.unassigned.length} 趟`, d.unassigned, 'unassigned')
        : '';

      const clashes = d.lanes.reduce((s, l) => s + l.items.filter(i => i.clash).length, 0);

      return `<div class="card">
        <div class="card-head"><h3>${d.start} ~ ${d.end}　${d.resource === 'driver' ? '依司機' : '依車輛'}</h3>
          ${clashes ? `<span class="badge danger">${clashes} 個重疊</span>` : '<span class="badge ok">沒有重疊</span>'}
          <span class="spacer"></span>
          <span class="muted">色塊可點開派車單；滑過去看完整資訊${d.days > 3 ? '；時間軸可左右捲動' : ''}</span></div>
        <div class="timeline">${lanes || '<div class="empty">還沒有建立車輛／司機資料</div>'}${un}</div>
        <div class="legend">
          <span class="lg st-draft">待派發</span><span class="lg st-sent">已發送</span>
          <span class="lg st-accepted">司機已接</span><span class="lg st-ongoing">執行中</span>
          <span class="lg st-done">已完成</span><span class="lg clash">時間重疊</span>
          <span class="lg now">今天</span>
        </div>
      </div>`;
    }

    function renderPending(rows) {
      return `<div class="card">
        <div class="card-head"><h3>這段期間尚未派車的訂單<span class="badge ${rows.length ? 'danger' : 'ok'}">${rows.length}</span></h3></div>
        ${UI.table(['出發日', '訂單', '客戶', '類型', '人數', '建議車型', ''],
          rows.map(r => `<tr>
            <td class="nowrap">${r.start_date}${r.end_date && r.end_date !== r.start_date ? `<div class="muted">至 ${r.end_date}</div>` : ''}</td>
            <td>${UI.esc(r.order_no)}</td>
            <td>${UI.esc(r.customer_name)}</td>
            <td>${UI.tag(twLabel('order_type', r.otype))}</td>
            <td>${r.pax}</td>
            <td>${UI.esc(r.vehicle_type || '—')}</td>
            <td><a class="btn tiny" href="#dispatches?new=${r.id}">建立派車單</a></td>
          </tr>`), '這段期間的訂單都已排好車')}
      </div>`;
    }

    await load();
  }
});
