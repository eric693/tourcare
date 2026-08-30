// 法遵：司機工時、保險與投保名冊、證照到期、解約退費試算

App.page('hos', {
  title: '司機工時檢核', module: 'hos',
  sub: '連續駕車、每日駕時、班間休息、連續出勤',
  help: {
    intro: '汽車運輸業管理規則對駕駛時間有明確限制，違反會被裁罰，事故時更會影響保險理賠與責任認定。這一頁把每位司機的實際駕駛時間攤開來，並標出違規。',
    steps: [
      '選定期間（預設近兩週），上方是每位司機的總覽，紅色數字代表嚴重違規。',
      '點司機姓名看逐日明細與每一項違規的具體時間與派車單。',
      '要改善的話回到派車單，用「駕駛分段」把休息排進去，或把班次分給別人。'
    ],
    terms: [
      ['連續駕車', '中間沒有達到規定長度休息的連續駕駛時間，超過上限即違規。'],
      ['班間休息', '前一趟收車到下一趟出車之間的間隔，應達每日休息時數。'],
      ['未拆分段', '派車單沒有拆駕駛分段時，整趟會被視為一段連續駕駛 —— 通常會直接超標，這是提醒不是誤判。']
    ],
    notes: ['門檻可在系統設定調整，主管機關函釋變動時不必改程式。']
  },
  async render(el) {
    const st = { start: UI.addDays(UI.today(), -13), end: UI.today(), q: '', employ_type: '', only: '' };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'start', label: '起', type: 'date', value: st.start },
      { name: 'end', label: '迄', type: 'date', value: st.end },
      { name: 'employ_type', label: '聘僱', type: 'select', value: '', options: [['', '全部'], ['正職', '正職'], ['特約', '特約']] },
      { name: 'only', label: '顯示', type: 'select', value: '', options: [['', '全部司機'], ['violation', '只看有違規的']] },
      { name: 'q', label: '搜尋', placeholder: '司機姓名' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    async function driverDetail(id) {
      const r = await GET(`/hos/${id}` + App.qs(st));
      UI.modal({
        title: `${r.driver.name}　工時明細`, wide: true, hideFooter: true,
        body: `
          <div class="stat-grid">
            <div><span>期間</span><b>${r.start} ~ ${r.end}</b></div>
            <div><span>出勤天數</span><b>${r.work_days} 天</b></div>
            <div><span>總駕駛時間</span><b>${UI.dur(r.total_drive_min)}</b></div>
            <div><span>違規項數</span><b class="${r.violations.length ? 'danger' : ''}">${r.violations.length}</b></div>
          </div>
          <div class="section-title">違規明細</div>
          ${r.violations.length
            ? r.violations.map(v => `<div class="notice ${v.level === 'high' ? 'danger' : 'warn'}">
                <b>${UI.esc(twLabel('hos_rule', v.rule))}</b>　${UI.esc(v.message)}
                ${v.dispatches && v.dispatches.length ? `<div class="muted">相關派車單：${UI.esc(v.dispatches.join('、'))}</div>` : ''}</div>`).join('')
            : '<div class="notice ok">✓ 這段期間沒有違規</div>'}
          <div class="section-title">逐日駕駛時間</div>
          ${UI.table(['日期', '駕駛時間', '佔每日上限', '派車單'],
            r.days.map(d => {
              const pct = Math.min(100, Math.round(d.drive_min / r.limits.dailyMax * 100));
              return `<tr>
                <td>${UI.esc(d.date)}</td>
                <td class="${d.drive_min > r.limits.dailyMax ? 'danger' : ''}">${UI.dur(d.drive_min)}</td>
                <td><div style="background:#eef2f5;border-radius:4px;height:14px;width:120px;overflow:hidden">
                  <div style="height:100%;width:${pct}%;background:${d.drive_min > r.limits.dailyMax ? 'var(--danger)' : 'var(--primary)'}"></div></div>
                  <span class="muted">${pct}%</span></td>
                <td class="muted">${UI.esc((d.dispatches || []).join('、') || '—')}</td>
              </tr>`;
            }), '這段期間沒有出勤')}
          <div class="section-title">駕駛分段</div>
          ${UI.table(['開始', '結束', '時長', '派車單', '路段', '來源'],
            r.segments.map(s => `<tr>
              <td class="nowrap">${UI.esc(s.start_at)}</td>
              <td class="nowrap">${UI.esc(s.end_at)}</td>
              <td>${UI.dur((Date.parse(s.end_at.replace(' ', 'T') + ':00Z') - Date.parse(s.start_at.replace(' ', 'T') + ':00Z')) / 60000)}</td>
              <td>${UI.esc(s.dispatch_no)}</td>
              <td>${UI.esc(s.place || '—')}</td>
              <td>${s.from_legs ? UI.tag('分段', 'ok') : UI.tag('未拆分段', 'warn')}</td>
            </tr>`), '沒有駕駛紀錄')}`
      });
    }

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const r = await GET('/hos' + App.qs(st));
      const L = r.limits;
      const bad = r.drivers.filter(d => d.high || d.normal);
      body.innerHTML = `
        <div class="notice info">目前採用的門檻：連續駕車 ${UI.dur(L.continuousMax)}（其後休息 ${L.breakMin} 分鐘）、
          每日駕車 ${UI.dur(L.dailyMax)}、班間休息 ${UI.dur(L.dailyRest)}、連續出勤 ${L.maxDays} 日。可在系統設定調整。</div>
        <div class="card">
          <div class="card-head"><h3>${r.start} ~ ${r.end}　共 ${r.drivers.length} 位司機</h3>
            <span class="badge ${bad.length ? 'danger' : 'ok'}">${bad.length ? `${bad.length} 位有違規` : '全數合規'}</span></div>
          ${UI.table(['司機', '聘僱', '出勤天數', '總駕駛時間', '日均', '嚴重', '提醒', '主要問題'],
            r.drivers.map(d => `<tr data-id="${d.driver_id}" style="cursor:pointer">
              <td><strong>${UI.esc(d.name)}</strong></td>
              <td>${UI.esc(d.employ_type)}</td>
              <td>${d.work_days}</td>
              <td>${UI.dur(d.total_drive_min)}</td>
              <td>${d.work_days ? UI.dur(d.total_drive_min / d.work_days) : '—'}</td>
              <td class="${d.high ? 'danger' : ''}"><strong>${d.high || '—'}</strong></td>
              <td class="${d.normal ? 'warn' : ''}">${d.normal || '—'}</td>
              <td class="muted">${UI.esc(d.violations.length ? d.violations[0].message.slice(0, 40) + '…' : '—')}</td>
            </tr>`), '尚未建立司機資料')}
        </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => driverDetail(tr.dataset.id));
    }
    await load();
    const d = App.pageQuery.get('driver');
    if (d) driverDetail(d);
  }
});

const Policies = {};   // 保單頁的暫存（表單要用的訂單清單）

App.page('policies', {
  title: '保險與投保名冊', module: 'policies',
  sub: '旅責險、履約保證、名冊產生與保額檢查',
  help: {
    intro: '旅行業管理規則要求出團前完成旅責險投保。這一頁上面的「尚未投保」清單如果是空的，才代表近期的團都保好了。',
    steps: [
      '看「出團在即尚未投保」清單，每一列標示名冊是否齊全（缺身分證號就保不進去）。',
      '按「產生投保名冊」把資料匯出成 CSV 給保險公司。',
      '保險公司回保單後，在這裡新增一筆保單並把狀態改成「已投保」，名冊上的旅客會一併標記。'
    ],
    notes: ['系統會檢查保額是否達到法定最低（意外死殘 200 萬、意外醫療 3 萬），不足會標紅。']
  },
  async render(el) {
    const st = { kind: '', status: '', from: '', to: '', q: '' };
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 登錄保單</button>`;
    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'kind', label: '險種', type: 'select', value: '', options: [['', '全部險種']].concat(twOpts(TW.policy_kind)) },
      { name: 'status', label: '狀態', type: 'select', value: '', options: [['', '全部狀態']].concat(twOpts(TW.policy_status)) },
      { name: 'from', label: '保險起日起', type: 'date', value: '' },
      { name: 'to', label: '保險起日迄', type: 'date', value: '' },
      { name: 'q', label: '搜尋', placeholder: '保單號碼、保險公司、訂單、團號' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    const form = p => {
      const d = p || { kind: '旅責險', status: 'pending', coverage_death: 2000000, coverage_medical: 30000 };
      UI.modal({
        title: p ? '編輯保單' : '登錄保單', wide: true,
        body: `<div class="form-grid">
          ${UI.select('order_id', '對應訂單', App.optionsOf(Policies._orders || [], { none: '不指定（整團投保請選梯次）', label: o => `${o.order_no} ${o.customer_name}（${o.start_date}）` }), { value: d.order_id || '', full: true })}
          ${UI.select('tour_id', '對應梯次', App.tourOptions(), { value: d.tour_id || '' })}
          ${UI.select('kind', '險種', twOpts(TW.policy_kind), { value: d.kind })}
          ${UI.input('insurer', '保險公司', { value: d.insurer || '' })}
          ${UI.input('policy_no', '保單號碼', { value: d.policy_no || '' })}
          ${UI.input('pax_count', '投保人數', { type: 'number', value: d.pax_count || 0 })}
          ${UI.input('start_date', '保險起日', { type: 'date', value: d.start_date || '' })}
          ${UI.input('end_date', '保險迄日', { type: 'date', value: d.end_date || '' })}
          ${UI.input('premium', '保費', { type: 'number', value: d.premium || 0 })}
          ${UI.input('coverage_death', '意外死殘保額', { type: 'number', value: d.coverage_death || 0 })}
          ${UI.input('coverage_medical', '意外醫療保額', { type: 'number', value: d.coverage_medical || 0 })}
          ${UI.select('status', '狀態', twOpts(TW.policy_status), { value: d.status })}
          ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}
        </div>
        <div class="muted" style="margin-top:8px">狀態改為「已投保」時，對應訂單／梯次的旅客名冊會自動標記為已投保。</div>`,
        onSubmit: async e2 => {
          const v = UI.formData(e2);
          const r = p ? await PUT('/policies/' + p.id, v) : await POST('/policies', v);
          if (r.coverage_problems && r.coverage_problems.length) UI.toast(r.coverage_problems[0], true);
          else UI.toast('已儲存');
          load();
        }
      });
    };
    bar.querySelector('#add').onclick = () => form(null);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const [pending, res, orders] = await Promise.all([
        GET('/policies/pending?days=30'),
        GET('/policies' + App.qs(st)),
        GET('/order-options' + App.qs({ from: UI.addDays(UI.today(), -30) })).catch(() => [])
      ]);
      const rows = res.rows;
      Policies._orders = orders;

      body.innerHTML = `
        <div class="card alert-card">
          <div class="card-head"><h3>出團在即尚未投保（至 ${pending.until}）
            <span class="badge ${pending.rows.length ? 'danger' : 'ok'}">${pending.rows.length}</span></h3></div>
          ${UI.table(['出發日', '訂單', '客戶', '人數', '名冊', '缺證號', ''],
            pending.rows.map(r => `<tr>
              <td class="nowrap"><strong>${UI.esc(r.start_date)}</strong></td>
              <td><a href="#orders?id=${r.order_id}">${UI.esc(r.order_no)}</a></td>
              <td>${UI.esc(r.customer_name)}</td>
              <td>${r.pax}</td>
              <td>${r.pax_listed >= r.pax ? UI.tag('齊', 'ok') : UI.tag(`${r.pax_listed}/${r.pax}`, 'danger')}</td>
              <td>${r.pax_no_id ? UI.tag(r.pax_no_id + ' 人', 'danger') : UI.tag('無', 'ok')}</td>
              <td><button class="btn tiny secondary" data-roster="${r.order_id}">產生投保名冊</button>
                  <button class="btn tiny" data-ins="${r.order_id}">登錄保單</button></td>
            </tr>`), '✓ 近 30 天出團的訂單都已完成投保')}
        </div>

        <div class="card">
          <div class="card-head"><h3>保單清單（${rows.length} 張）</h3>
            <span class="badge">保費合計 ${UI.fmtMoney(rows.reduce((a, p) => a + p.premium, 0))}</span></div>
          ${UI.table(['險種', '保單號碼', '保險公司', '對象', '人數', '保險期間', '保額', '保費', '狀態', ''],
            rows.map(p => `<tr data-id="${p.id}" style="cursor:pointer">
              <td>${UI.tag(p.kind)}</td>
              <td>${UI.esc(p.policy_no || '—')}</td>
              <td>${UI.esc(p.insurer || '—')}</td>
              <td>${UI.esc(p.order_no || p.tour_code || '—')}<div class="muted">${UI.esc(p.customer_name || p.tour_name || '')}</div></td>
              <td>${p.pax_count || '—'}</td>
              <td class="nowrap">${UI.esc(p.start_date || '—')}<div class="muted">${UI.esc(p.end_date || '')}</div></td>
              <td>${UI.fmtNum(p.coverage_death)} / ${UI.fmtNum(p.coverage_medical)}
                ${p.coverage_problems.length ? `<div class="danger" style="font-size:12px">${UI.esc(p.coverage_problems[0])}</div>` : ''}</td>
              <td class="right">${UI.fmtMoney(p.premium)}</td>
              <td>${App.statusTag('policy_status', p.status)}</td>
              <td><button class="btn tiny danger" data-pdel="${p.id}">刪除</button></td>
            </tr>`), '沒有符合條件的保單')}
        </div>`;

      body.querySelectorAll('[data-roster]').forEach(b => b.onclick = async () => {
        const r = await GET('/policies/roster?order_id=' + b.dataset.roster);
        UI.modal({
          title: '投保名冊', wide: true, hideFooter: true,
          body: `${r.ready ? '<div class="notice ok">✓ 名冊完整，可以送保</div>'
            : `<div class="notice danger">以下旅客資料不齊，保險公司會退件：${UI.esc(r.incomplete.join('、')) || '（名冊是空的）'}</div>`}
            ${UI.table(['序', '姓名', '證號', '生日', '性別', '電話', '緊急聯絡'],
              r.rows.map(x => `<tr><td>${x.seq}</td><td>${UI.esc(x.name)}</td>
                <td class="${x.id_no ? '' : 'danger'}">${UI.esc(x.id_no || '缺')}</td>
                <td class="${x.birthday ? '' : 'danger'}">${UI.esc(x.birthday || '缺')}</td>
                <td>${UI.esc(x.gender || '—')}</td><td>${UI.esc(x.phone || '—')}</td>
                <td>${UI.esc(x.emergency_name || '')} ${UI.esc(x.emergency_phone || '')}</td></tr>`), '名冊是空的')}
            <div style="margin-top:10px"><a class="btn small secondary" href="/api/export/roster?order_id=${b.dataset.roster}">⬇ 匯出 CSV 給保險公司</a></div>`
        });
      });
      body.querySelectorAll('[data-ins]').forEach(b => b.onclick = () => form({ order_id: b.dataset.ins, kind: '旅責險', status: 'insured', coverage_death: 2000000, coverage_medical: 30000 }));
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = e => {
        if (e.target.dataset.pdel) return;
        form(rows.find(r => String(r.id) === tr.dataset.id));
      });
      body.querySelectorAll('[data-pdel]').forEach(b => b.onclick = async e => {
        e.stopPropagation();
        if (!await UI.confirm('確定刪除這張保單？名冊上的投保標記不會一併取消。')) return;
        await DEL('/policies/' + b.dataset.pdel);
        UI.toast('已刪除'); load();
      });
    }
    await load();
  }
});

App.page('expiry', {
  title: '證照到期總表', module: 'expiry',
  sub: '車輛與人員的行照、定檢、保險、駕照、執業證、體檢',
  help: {
    intro: '任何一項過期，那台車或那位司機在派車時就會被系統擋下來。這一頁把所有到期日集中在一起，過期的排最前面。',
    steps: [
      '每週固定看一次。紅色的「已過期」要當天處理 —— 那台車或那個人現在派不出去。',
      '「七天內到期」立刻去約驗車、續保或換證，不要等到過期。',
      '把提前提醒天數調到 90 天或一年，可以一次看完整年度要辦的證照，排進行事曆。',
      '狀態是「未填寫」的，回車輛管理或司機與導遊把日期補上 —— 沒填的項目系統擋不了。'
    ],
    notes: [
      '預設顯示 45 天內到期與已過期的項目，天數可在上方調整，預設值在系統設定改。',
      '純導遊與領隊不需要職業駕照，系統不會對他們檢查駕照到期。'
    ]
  },
  async render(el) {
    const st = { days: 45, kind: '', level: '', q: '' };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'days', label: '提前提醒天數', type: 'select', value: 45, options: [[30, '30 天'], [45, '45 天'], [60, '60 天'], [90, '90 天'], [365, '一年']] },
      { name: 'kind', label: '對象', type: 'select', value: '', options: [['', '全部'], ['vehicle', '車輛'], ['driver', '人員']] },
      { name: 'level', label: '狀態', type: 'select', value: '', options: [['', '全部'], ['expired', '已過期'], ['urgent', '七天內'], ['warn', '即將到期'], ['missing', '未填寫']] },
      { name: 'q', label: '搜尋', placeholder: '車牌、姓名、項目' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const r = await GET('/expiry' + App.qs(st));
      const label = { expired: ['已過期', 'danger'], urgent: ['七天內到期', 'danger'], warn: ['即將到期', 'warn'], missing: ['未填寫', ''] };
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>${r.warn_days} 天內到期與已過期</h3>
          <span class="badge ${r.expired ? 'danger' : 'ok'}">已過期 ${r.expired}</span>
          <span class="badge ${r.urgent ? 'warn' : 'ok'}">七天內 ${r.urgent}</span></div>
        ${UI.table(['對象', '類別', '項目', '到期日', '剩餘', '狀態', ''],
          r.rows.map(x => `<tr data-kind="${x.kind}" data-rid="${x.id}" style="cursor:pointer">
            <td><strong>${UI.esc(x.name)}</strong><div class="muted">${UI.esc(x.sub || '')}</div></td>
            <td>${UI.tag(x.kind === 'vehicle' ? '車輛' : '人員')}</td>
            <td>${UI.esc(x.item)}</td>
            <td>${UI.esc(x.date || '—')}</td>
            <td class="${x.days !== null && x.days < 0 ? 'danger' : ''}">${x.days === null ? '—' : x.days < 0 ? `已過 ${-x.days} 天` : `${x.days} 天`}</td>
            <td>${UI.tag(label[x.level][0], label[x.level][1])}</td>
            <td><button class="btn tiny secondary">更新日期</button></td>
          </tr>`), '✓ 沒有符合條件的項目')}
      </div>`;

      // 點任一列直接改那台車／那個人的到期日，不必先跳去車輛或司機頁再找一次
      body.querySelectorAll('tr[data-rid]').forEach(tr => tr.onclick = () => editExpiry(tr.dataset.kind, tr.dataset.rid));
    }

    // 走 expiry 專用端點：這一頁的使用者不一定有車輛／司機模組的權限，
    // 但盯證照本來就該能改到期日。該端點只允許改到期日欄位。
    async function editExpiry(kind, id) {
      const row = await GET(`/expiry/${kind}/${id}`);
      UI.modal({
        title: `更新到期日　${row.label}`,
        body: `<div class="form-grid">${row.items.map(i =>
            UI.input(i.col, i.label, { type: 'date', value: i.value || '' })).join('')}</div>
          <div class="muted" style="margin-top:8px">留空代表「未填寫」——未填的項目系統不會擋派車，但也提醒不了你。</div>`,
        onSubmit: async e2 => {
          await PUT(`/expiry/${kind}/${id}`, UI.formData(e2));
          UI.toast('已更新'); load();
        }
      });
    }
    await load();
  }
});

App.page('refunds', {
  title: '解約退費試算', module: 'refunds',
  sub: '依旅遊定型化契約級距計算違約金與應退金額',
  help: {
    intro: '旅客要取消時最常吵的就是「該退多少」。這裡照交通部定型化契約的級距算，把依據列出來給旅客看，不必各說各話。',
    steps: [
      '上面的試算器可以直接輸入金額試算，不必先有訂單。',
      '要正式結算請到訂單頁按「取消訂單並結算退費」，那裡會帶入實際已收金額並寫回帳務。'
    ],
    terms: [
      ['距出發日天數', '出發日 − 通知解約日。出發前一日＝1，出發當日＝0，出發後＝不得退還。'],
      ['不可退還費用', '已代旅客支付且拿不回來的錢（訂房訂金、機票、門票），契約規定得另外請求。']
    ],
    notes: ['本表為系統試算，實際仍以契約條款與雙方協議為準。旅行社因自身因素取消時，旅客應獲全額退費並得請求違約金，不適用本表。']
  },
  async render(el) {
    const [rules, orders] = await Promise.all([
      GET('/refund/rules'),
      GET('/order-options' + App.qs({ from: UI.addDays(UI.today(), -30) })).catch(() => [])
    ]);
    const calcBox = document.createElement('div');
    calcBox.className = 'card';
    calcBox.innerHTML = `<div class="card-head"><h3>快速試算</h3>
        <span class="spacer"></span>
        <label class="fl" style="min-width:280px">從既有訂單帶入
          <input type="search" class="ss-search" data-ss-for="pick" placeholder="輸入單號或客戶名稱" autocomplete="off">
          <select name="pick" data-ss-options='${UI.esc(JSON.stringify(
            [['', '— 手動輸入 —']].concat(orders.map(o => [String(o.id),
              `${o.order_no} ${o.customer_name}（${o.start_date}　${UI.fmtMoney(o.amount)}）`]))))}'>
            <option value="">— 手動輸入 —</option>
            ${orders.map(o => `<option value="${o.id}">${UI.esc(o.order_no)} ${UI.esc(o.customer_name)}（${UI.esc(o.start_date)}）</option>`).join('')}
          </select></label>
      </div>
      <div class="form-grid">
        ${UI.select('contract_type', '適用契約', twOpts(TW.contract_type), { value: 'domestic' })}
        ${UI.input('start_date', '出發日', { type: 'date', value: UI.addDays(UI.today(), 20) })}
        ${UI.input('cancel_date', '通知解約日', { type: 'date', value: UI.today() })}
        ${UI.input('amount', '團費總額', { type: 'number', value: 30000 })}
        ${UI.input('received', '已收金額', { type: 'number', value: 10000 })}
        ${UI.input('non_refundable', '已支付不可退費用', { type: 'number', value: 0 })}
      </div>
      <div id="out" style="margin-top:12px"></div>`;

    const run = async () => {
      const v = UI.formData(calcBox);
      const r = await POST('/refund/estimate', v);
      calcBox.querySelector('#out').innerHTML = `
        <div class="notice info">${UI.esc(r.explain)}</div>
        <div class="stat-grid">
          <div><span>距出發日</span><b>${r.days_before === null ? '—' : r.days_before < 0 ? '已出發' : r.days_before + ' 天'}</b></div>
          <div><span>適用級距</span><b>${UI.esc(r.rule_label)}</b></div>
          <div><span>違約金比例</span><b>${r.percent}%</b></div>
          <div><span>級距違約金</span><b>${UI.fmtMoney(r.penalty_by_rule)}</b></div>
          <div><span>不可退費用</span><b>${UI.fmtMoney(r.non_refundable)}</b></div>
          <div><span>合計違約金</span><b>${UI.fmtMoney(r.penalty)}</b></div>
          <div><span>應退旅客</span><b class="ok">${UI.fmtMoney(r.refund)}</b></div>
          <div><span>尚須請求</span><b class="${r.claim ? 'danger' : ''}">${UI.fmtMoney(r.claim)}</b></div>
        </div>`;
    };

    const table = (title, list) => `<div class="card">
      <div class="card-head"><h3>${title}</h3></div>
      ${UI.table(['級距', '距出發日', '違約金比例'], list.map(r => `<tr>
        <td>${UI.esc(r.label)}</td>
        <td>${r.min_days === -1 ? '出發後' : r.max_days >= 9999 ? `${r.min_days} 日以上` : r.min_days === r.max_days ? `${r.min_days} 日` : `${r.min_days}~${r.max_days} 日`}</td>
        <td><strong>${r.percent}%</strong></td></tr>`))}
    </div>`;

    el.innerHTML = '';
    el.appendChild(calcBox);
    UI.bindSearchSelects(calcBox);
    // 選了訂單就把契約別、出發日、團費、已收帶進來 —— 手打這四個數字最容易出錯
    calcBox.querySelector('[name=pick]').addEventListener('change', e => {
      const o = orders.find(x => String(x.id) === e.target.value);
      if (!o) return;
      calcBox.querySelector('[name=contract_type]').value = o.contract_type || 'domestic';
      calcBox.querySelector('[name=start_date]').value = o.start_date || '';
      calcBox.querySelector('[name=amount]').value = o.amount;
      calcBox.querySelector('[name=received]').value = o.received;
      run();
    });
    const rest = document.createElement('div');
    rest.innerHTML = `<div class="grid-2">${table('國內旅遊定型化契約', rules.domestic)}${table('國外旅遊定型化契約', rules.abroad)}</div>`;
    el.appendChild(rest);
    calcBox.addEventListener('change', run);
    await run();
  }
});
