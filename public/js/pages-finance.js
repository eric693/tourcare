// 財務：營運損益、成本與應付、收款與帳齡、營業稅試算

App.page('finance', {
  title: '營運損益', module: 'finance',
  sub: '月損益趨勢、每張單與每個團的毛利排行',
  help: {
    intro: '收入認列在「出發月」—— 旅行社的服務是在出團時提供的，半年前收的訂金不算那個月的業績。',
    steps: [
      '選月份，上排六個數字是這個月的總結；毛利是紅字就代表這個月做白工。',
      '看「近六個月趨勢」判斷是淡旺季還是真的在衰退。',
      '往下看「本月訂單毛利」，依毛利由高到低排 —— 排在最後面（甚至負的）那幾張要檢討。',
      '毛利偏低時點進那張訂單，看是團費開太低，還是成本（尤其派車的現場成本）超出預期。',
      '「梯次損益」看團體生意：每人毛利太薄的路線，下次開團前先調價或換供應商。'
    ],
    notes: [
      '成本已包含派車單上的司機費、過路費、停車、油料與代墊，不是只有供應商發票。',
      '團體成本會依人數分攤回每張報名單，所以單張報名單的毛利也看得出來。'
    ],
    terms: [
      ['代收轉付', '替旅客代收再轉付給供應商的錢（住宿、門票、餐食），不列入營業額。'],
      ['應稅服務費', '團費扣掉代收轉付以後，旅行社真正的收入，這才是課營業稅的銷售額。']
    ]
  },
  async render(el) {
    const st = { month: UI.thisMonth(), otype: '', contract_type: '', q: '' };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'month', label: '月份', type: 'month', value: st.month },
      { name: 'otype', label: '類型', type: 'select', value: '', options: [['', '全部類型']].concat(twOpts(TW.order_type)) },
      { name: 'contract_type', label: '國內外', type: 'select', value: '', options: [['', '全部'], ['domestic', '國內旅遊'], ['abroad', '國外旅遊']] },
      { name: 'q', label: '搜尋', placeholder: '單號、客戶、目的地' }
    ], v => { Object.assign(st, v); st.month = st.month || UI.thisMonth(); load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const [pl, orders, tours] = await Promise.all([
        GET('/pl/month' + App.qs({ month: st.month })),
        GET('/pl/orders' + App.qs({ from: `${st.month}-01`, to: `${st.month}-31`,
          otype: st.otype, contract_type: st.contract_type, q: st.q })),
        GET('/pl/tours' + App.qs({ from: UI.addDays(UI.today(), -180), to: UI.addDays(UI.today(), 180) }))
      ]);
      const c = pl.current;
      body.innerHTML = `
        <div class="kpi-row">
          <div class="kpi"><div class="kpi-label">營收</div><div class="kpi-value">${UI.fmtMoney(c.revenue)}</div><div class="kpi-sub">${c.orders} 張單</div></div>
          <div class="kpi"><div class="kpi-label">代收轉付</div><div class="kpi-value">${UI.fmtMoney(c.pass_through)}</div><div class="kpi-sub">不列營業額</div></div>
          <div class="kpi"><div class="kpi-label">應稅服務費</div><div class="kpi-value">${UI.fmtMoney(c.service_revenue)}</div><div class="kpi-sub">課稅銷售額</div></div>
          <div class="kpi"><div class="kpi-label">成本</div><div class="kpi-value">${UI.fmtMoney(c.cost)}</div><div class="kpi-sub">含異常處理 ${UI.fmtMoney(c.issue_cost)}</div></div>
          <div class="kpi ${c.gross < 0 ? 'danger' : ''}"><div class="kpi-label">毛利</div><div class="kpi-value">${UI.fmtMoney(c.gross)}</div><div class="kpi-sub">毛利率 ${UI.fmtPct(c.margin)}</div></div>
          <div class="kpi"><div class="kpi-label">現金淨流</div><div class="kpi-value">${UI.fmtMoney(pl.cash.net)}</div><div class="kpi-sub">收 ${UI.fmtMoney(pl.cash.inflow)}／付 ${UI.fmtMoney(pl.cash.outflow)}</div></div>
        </div>

        <div class="card">
          <div class="card-head"><h3>近六個月趨勢</h3></div>
          ${Charts.bars({
            title: '', height: 280, series: ['營收', '成本', '毛利'],
            data: pl.trend.map(t => ({ label: t.month.slice(2), values: [t.revenue, t.cost, t.gross] }))
          })}
        </div>

        <div class="card">
          <div class="card-head"><h3>本月訂單毛利（${orders.rows.length} 張）</h3>
            ${st.otype || st.contract_type || st.q ? '<span class="badge warn">明細已篩選；上方 KPI 仍是全月合計</span>' : ''}</div>
          ${UI.table(['出發日', '單號', '客戶', '人數', '團費', '代收轉付', '服務費', '成本', '毛利', '毛利率', '未收'],
            orders.rows.map(r => `<tr>
              <td class="nowrap">${UI.esc(r.start_date)}</td>
              <td><a href="#orders?id=${r.id}">${UI.esc(r.order_no)}</a></td>
              <td>${UI.esc(r.customer_name)}</td>
              <td>${r.pax}</td>
              <td class="right">${UI.fmtNum(r.revenue)}</td>
              <td class="right muted">${UI.fmtNum(r.pass_through)}</td>
              <td class="right">${UI.fmtNum(r.service_revenue)}</td>
              <td class="right">${UI.fmtNum(r.cost)}</td>
              <td class="right ${UI.moneyClass(r.gross)}"><strong>${UI.fmtNum(r.gross)}</strong></td>
              <td class="right ${UI.moneyClass(r.gross)}">${UI.fmtPct(r.margin)}</td>
              <td class="right ${r.outstanding > 0 ? 'danger' : ''}">${UI.fmtNum(r.outstanding)}</td>
            </tr>`), '本月沒有出發的訂單')}
        </div>

        <div class="card">
          <div class="card-head"><h3>梯次損益（前後半年）</h3></div>
          ${UI.table(['出發日', '團號', '名稱', '人數', '成團門檻', '營收', '成本', '毛利', '每人毛利', '狀態'],
            tours.rows.map(r => `<tr>
              <td class="nowrap">${UI.esc(r.start_date)}</td>
              <td><a href="#tours?id=${r.id}">${UI.esc(r.tour_code)}</a></td>
              <td>${UI.esc(r.name)}</td>
              <td>${r.pax}</td>
              <td>${r.min_pax || '—'}</td>
              <td class="right">${UI.fmtNum(r.revenue)}</td>
              <td class="right">${UI.fmtNum(r.cost)}</td>
              <td class="right ${UI.moneyClass(r.gross)}"><strong>${UI.fmtNum(r.gross)}</strong></td>
              <td class="right ${UI.moneyClass(r.per_pax_gross)}">${UI.fmtNum(r.per_pax_gross)}</td>
              <td>${App.statusTag('tour_status', r.status)}</td>
            </tr>`), '這段期間沒有梯次')}
        </div>`;
    }
    await load();
  }
});

App.page('costs', {
  title: '成本與應付', module: 'costs',
  sub: '供應商成本登錄、代收轉付註記、付款追蹤',
  help: {
    intro: '每一筆成本都要掛在一張訂單或一個梯次上，團損益才算得出來。「成本基礎」決定它在成團試算裡怎麼隨人數變動。',
    steps: [
      '新增成本：選訂單或梯次、供應商、類別、單價與數量，金額由系統算。',
      '住宿、門票、餐食這類替旅客代付的，記得勾「代收轉付」—— 營業稅會少繳很多。',
      '供應商月結時在下方「未付款」勾選一批，按「批次結清」。'
    ],
    terms: [
      ['固定', '不隨人數變的成本，例如包一台遊覽車、導遊日費。'],
      ['每人', '單價填每人金額、數量填人數，例如門票、餐食。'],
      ['每房', '單價填每房房價、數量填房數，成團試算時會除以每房人數攤回每人。']
    ]
  },
  async render(el) {
    const st = { from: `${UI.thisMonth()}-01`, to: `${UI.thisMonth()}-31`, paid: '', category: '', vendor_id: '',
      pass_through: '', currency: '', q: '' };
    const payq = { q: '', overdue: '' };
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 新增成本</button><span class="spacer"></span>`;
    bar.appendChild(App.exportBtn('costs', () => ({ from: st.from, to: st.to })));
    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'from', label: '起', type: 'date', value: st.from },
      { name: 'to', label: '迄', type: 'date', value: st.to },
      { name: 'paid', label: '付款', type: 'select', value: '', options: [['', '全部'], ['0', '未付'], ['1', '已付']] },
      { name: 'category', label: '類別', type: 'select', value: '', options: App.listOptions('cost_categories', '全部類別') },
      { name: 'vendor_id', label: '供應商', type: 'select', value: '', options: App.vendorOptions('全部供應商') },
      { name: 'pass_through', label: '代收轉付', type: 'select', value: '', options: [['', '全部'], ['1', '是'], ['0', '否']] },
      { name: 'currency', label: '幣別', type: 'select', value: '', options: App.listOptions('currencies', '全部幣別') },
      { name: 'q', label: '搜尋', placeholder: '項目、供應商、單號、憑證' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    let orders = [];
    const form = c => {
      const d = c || { cost_date: UI.today(), basis: 'fixed', qty: 1, category: '住宿' };
      UI.modal({
        title: c ? '編輯成本' : '新增成本', wide: true,
        body: `<div class="form-grid">
          ${UI.select('order_id', '對應訂單', App.optionsOf(orders, { none: '不掛訂單', label: o => `${o.order_no} ${o.customer_name}（${o.start_date}）` }), { value: d.order_id || '', full: true })}
          ${UI.select('tour_id', '對應梯次', App.tourOptions(), { value: d.tour_id || '' })}
          ${UI.select('vendor_id', '供應商', App.vendorOptions(), { value: d.vendor_id || '' })}
          ${UI.input('cost_date', '日期', { type: 'date', value: d.cost_date })}
          ${UI.select('category', '類別', App.listOptions('cost_categories'), { value: d.category })}
          ${UI.input('title', '項目', { value: d.title || '', required: true })}
          ${UI.select('basis', '成本基礎', twOpts(TW.cost_basis), { value: d.basis })}
          ${UI.select('currency', '幣別', App.listOptions('currencies'), { value: d.currency || 'TWD' })}
          ${UI.input('unit_price', '單價', { type: 'number', value: d.unit_price || 0 })}
          ${UI.input('qty', '數量', { type: 'number', value: d.qty ?? 1, step: '0.01' })}
          ${UI.input('fx_rate', '匯率（外幣時填）', { type: 'number', value: d.fx_rate || 1, step: '0.0001' })}
          ${UI.input('due_date', '付款到期日', { type: 'date', value: d.due_date || '' })}
          ${UI.input('invoice_no', '憑證號碼', { value: d.invoice_no || '' })}
          ${UI.checkbox('is_pass_through', '代收轉付', d.is_pass_through, { text: '這筆是替旅客代收再轉付（開代收轉付收據）' })}
          ${UI.checkbox('paid', '已付款', d.paid)}
          ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}
        </div>
        <div id="cost-sum" class="notice info" style="margin-top:8px"></div>
        <div class="muted">金額＝單價 × 數量 × 匯率，由系統計算並以台幣入帳。
          每人成本請把數量填人數、每房成本請把數量填房數。外幣成本請選幣別並填當時匯率。</div>`,
        onOpen: e2 => {
          const calc = () => {
            const v = UI.formData(e2);
            const cur = v.currency || 'TWD';
            const rate = cur === 'TWD' ? 1 : (Number(v.fx_rate) || 0);
            const foreign = (Number(v.unit_price) || 0) * (Number(v.qty) || 0);
            e2.querySelector('#cost-sum').innerHTML = cur === 'TWD'
              ? `台幣金額：<b>${UI.fmtMoney(foreign)}</b>`
              : `外幣 ${UI.esc(cur)} ${foreign.toLocaleString()} × 匯率 ${rate} ＝ 台幣 <b>${UI.fmtMoney(foreign * rate)}</b>`
                + (rate ? '' : '　<span class="danger">請填匯率，否則會算成 0</span>');
          };
          e2.addEventListener('input', calc);
          e2.addEventListener('change', calc);
          calc();
        },
        onSubmit: async e2 => {
          const v = UI.formData(e2);
          if (!v.order_id && !v.tour_id) throw new Error('成本必須掛在一張訂單或一個梯次上');
          if (c) await PUT('/costs/' + c.id, v); else await POST('/costs', v);
          UI.toast('已儲存'); load();
        }
      });
    };
    bar.querySelector('#add').onclick = () => form(null);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const [rows, pay, ord] = await Promise.all([
        GET('/costs' + App.qs(st)), GET('/payables' + App.qs(payq)),
        GET('/order-options' + App.qs({ from: UI.addDays(UI.today(), -90) })).catch(() => [])
      ]);
      orders = ord;
      const sum = rows.reduce((s, r) => s + r.amount, 0);
      const passSum = rows.filter(r => r.is_pass_through).reduce((s, r) => s + r.amount, 0);

      body.innerHTML = `
        <div class="card">
          <div class="card-head"><h3>成本明細（${rows.length} 筆）</h3>
            <span class="badge">合計 ${UI.fmtMoney(sum)}</span>
            <span class="badge">其中代收轉付 ${UI.fmtMoney(passSum)}</span></div>
          ${UI.table(['日期', '掛在', '供應商', '類別', '項目', '基礎', '單價', '數量', '金額（台幣）', '代收轉付', '付款', ''],
            rows.map(r => `<tr data-id="${r.id}" style="cursor:pointer">
              <td class="nowrap">${UI.esc(r.cost_date)}</td>
              <td>${UI.esc(r.order_no || r.tour_code || '—')}<div class="muted">${UI.esc(r.customer_name || r.tour_name || '')}</div></td>
              <td>${UI.esc(r.vendor_name || '—')}</td>
              <td>${UI.tag(r.category)}</td>
              <td>${UI.esc(r.title)}</td>
              <td class="muted">${UI.esc(twLabel('cost_basis', r.basis))}</td>
              <td class="right">${UI.fmtNum(r.unit_price)}${r.currency && r.currency !== 'TWD' ? `<div class="muted">${UI.esc(r.currency)}</div>` : ''}</td>
              <td class="right">${r.qty}</td>
              <td class="right"><strong>${UI.fmtNum(r.amount)}</strong>
                ${r.currency && r.currency !== 'TWD' ? `<div class="muted">${UI.esc(r.currency)} ${UI.fmtNum(r.amount_foreign)} @${r.fx_rate}</div>` : ''}</td>
              <td>${r.is_pass_through ? UI.tag('是', 'primary') : '—'}</td>
              <td>${r.paid ? UI.tag('已付 ' + (r.paid_date || ''), 'ok') : UI.tag(r.due_date ? '到期 ' + r.due_date : '未付', 'warn')}</td>
              <td><button class="btn tiny danger" data-cdel="${r.id}">刪除</button></td>
            </tr>`), '沒有符合條件的成本紀錄')}
        </div>

        <div class="card">
          <div class="card-head"><h3>未付款項</h3>
            <span class="badge ${pay.total ? 'warn' : 'ok'}">合計 ${UI.fmtMoney(pay.total)}</span>
            <span class="badge ${pay.overdue ? 'danger' : 'ok'}">逾期 ${UI.fmtMoney(pay.overdue)}</span>
            <span class="spacer"></span>
            <input id="payq" type="search" placeholder="搜尋供應商、項目、單號" value="${UI.esc(payq.q)}"
              style="padding:6px 10px;border:1px solid var(--border);border-radius:6px">
            <label class="chk"><input type="checkbox" id="payoverdue"${payq.overdue === '1' ? ' checked' : ''}> 只看逾期</label>
            <button class="btn small" id="paysel">批次結清所選</button></div>
          ${UI.table(['', '到期日', '供應商', '掛在', '項目', '金額'],
            pay.rows.map(r => `<tr class="${r.overdue ? 'row-danger' : ''}">
              <td><input type="checkbox" data-pid="${r.id}"></td>
              <td class="${r.overdue ? 'danger' : ''}">${UI.esc(r.due_date || '—')}</td>
              <td>${UI.esc(r.vendor_name || '未指定')}</td>
              <td>${UI.esc(r.ref_no || '—')}<div class="muted">${UI.esc(r.ref_name || '')}</div></td>
              <td>${UI.esc(r.title)}</td>
              <td class="right">${UI.fmtMoney(r.amount)}</td>
            </tr>`), '✓ 沒有未付款項')}
        </div>`;

      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = e => {
        if (e.target.dataset.cdel) return;
        form(rows.find(r => String(r.id) === tr.dataset.id));
      });
      body.querySelectorAll('[data-cdel]').forEach(b => b.onclick = async e => {
        e.stopPropagation();
        if (!await UI.confirm('確定刪除這筆成本？團損益會跟著變動。')) return;
        await DEL('/costs/' + b.dataset.cdel);
        UI.toast('已刪除'); load();
      });
      const pq = body.querySelector('#payq');
      if (pq) {
        // 同 App.filterBar：值沒變就不重畫，免得失焦時補送的 change 把使用者正要點的那一列換掉
        const apply = () => { const v = pq.value.trim(); if (v === payq.q) return; payq.q = v; load(); };
        pq.onchange = apply;
        pq.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } };
        body.querySelector('#payoverdue').onchange = e => { payq.overdue = e.target.checked ? '1' : ''; load(); };
      }
      const btn = body.querySelector('#paysel');
      if (btn) btn.onclick = async () => {
        const ids = [...body.querySelectorAll('[data-pid]:checked')].map(x => Number(x.dataset.pid));
        if (!ids.length) return UI.toast('請先勾選要結清的項目', true);
        if (!await UI.confirm(`確定把這 ${ids.length} 筆標記為已付款？`)) return;
        await POST('/costs/pay', { ids, paid_date: UI.today() });
        UI.toast('已結清'); load();
      };
    }
    await load();
  }
});

App.page('payments', {
  title: '收款與帳齡', module: 'payments',
  sub: '訂金尾款、逾期未收',
  help: {
    intro: '「未收」的到期日以尾款到期日為準，沒填就用出發日 —— 實務上出發前一定要收齊。',
    steps: [
      '每天早上先看上排的帳齡分佈，「1-30 天」以上有金額就要開始催。',
      '「未收款明細」中整列標紅的是已逾期，逾期天數愈多愈優先打電話。',
      '最右邊「訂金差 ⋯」代表訂金都還沒收齊 —— 這種單成交風險最高，優先確認客人還要不要出。',
      '收到錢後回到那張訂單按「登錄收款」，這一頁的數字會立刻更新。',
      '下方「近 60 天收款紀錄」用來跟銀行對帳，或核對某天總共收了多少。'
    ],
    notes: [
      '訂金逾期是最早的成交風險訊號，系統會單獨標示出來。',
      '退款存負數，所以收款合計看到的是淨額。',
      '「未收」為負數代表收超過了（多半是加價沒登錄或退款重複），要回訂單查。'
    ]
  },
  async render(el) {
    const st = {
      from: UI.addDays(UI.today(), -60), to: UI.today(),
      kind: '', method: '', receipt_type: '', q: '', bucket: ''
    };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'from', label: '收款日起', type: 'date', value: st.from },
      { name: 'to', label: '收款日迄', type: 'date', value: st.to },
      { name: 'kind', label: '款別', type: 'select', value: '', options: [['', '全部款別']].concat(twOpts(TW.payment_kind)) },
      { name: 'method', label: '方式', type: 'select', value: '', options: App.listOptions('pay_methods', '全部方式') },
      { name: 'receipt_type', label: '憑證', type: 'select', value: '', options: [['', '全部憑證']].concat(twOpts(TW.receipt_type)) },
      { name: 'bucket', label: '帳齡', type: 'select', value: '', options: [['', '全部'], ['overdue', '只看逾期'], ['未到期', '未到期'], ['1-30 天', '1-30 天'], ['31-60 天', '31-60 天'], ['61-90 天', '61-90 天'], ['90 天以上', '90 天以上']] },
      { name: 'q', label: '搜尋', placeholder: '單號、客戶、憑證號碼' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    // 收款紀錄可以改：憑證號碼常常是隔天才拿到，備註也常要補
    function editPayment(p) {
      UI.modal({
        title: `編輯收款　${p.order_no}`,
        body: `<div class="form-grid">
          ${UI.input('pay_date', '收款日', { type: 'date', value: p.pay_date })}
          ${UI.select('kind', '款別', twOpts(TW.payment_kind), { value: p.kind })}
          ${UI.input('amount', '金額', { type: 'number', value: Math.abs(p.amount) })}
          ${UI.select('method', '方式', App.listOptions('pay_methods'), { value: p.method })}
          ${UI.select('receipt_type', '憑證', twOpts(TW.receipt_type), { value: p.receipt_type })}
          ${UI.input('receipt_no', '憑證號碼', { value: p.receipt_no || '' })}
          ${UI.textarea('note', '備註', { value: p.note || '', rows: 2 })}
        </div>
        <div class="muted" style="margin-top:8px">款別選「退款」時金額會自動存成負數。</div>
        <div style="margin-top:10px"><button type="button" class="btn small danger" id="pdel">刪除這筆</button></div>`,
        onOpen: (e2, close) => {
          e2.querySelector('#pdel').onclick = async () => {
            if (!await UI.confirm('確定刪除這筆收款紀錄？訂單的已收金額會跟著變動。')) return;
            await DEL('/payments/' + p.id);
            UI.toast('已刪除'); close(); load();
          };
        },
        onSubmit: async e2 => {
          await PUT('/payments/' + p.id, UI.formData(e2));
          UI.toast('已更新'); load();
        }
      });
    }

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const [recv, pays] = await Promise.all([
        GET('/receivables' + App.qs({ q: st.q, bucket: st.bucket })),
        GET('/payments' + App.qs(st))
      ]);
      const buckets = Object.entries(recv.buckets);
      body.innerHTML = `
        <div class="kpi-row">
          <div class="kpi ${recv.total > 0 ? 'warn' : ''}"><div class="kpi-label">應收未收合計</div>
            <div class="kpi-value">${UI.fmtMoney(recv.total)}</div><div class="kpi-sub">${recv.rows.length} 張單</div></div>
          ${buckets.map(([k, v]) => `<div class="kpi ${k === '未到期' ? '' : 'danger'}">
            <div class="kpi-label">${UI.esc(k)}</div><div class="kpi-value">${UI.fmtMoney(v)}</div><div class="kpi-sub"></div></div>`).join('')}
        </div>

        <div class="card">
          <div class="card-head"><h3>未收款明細</h3></div>
          ${UI.table(['出發日', '單號', '客戶', '團費', '已收', '未收', '到期日', '帳齡', '訂金'],
            recv.rows.map(r => `<tr class="${r.overdue ? 'row-danger' : ''}">
              <td class="nowrap">${UI.esc(r.start_date)}</td>
              <td><a href="#orders?id=${r.id}">${UI.esc(r.order_no)}</a></td>
              <td>${UI.esc(r.customer_name)}</td>
              <td class="right">${UI.fmtNum(r.amount)}</td>
              <td class="right">${UI.fmtNum(r.received)}</td>
              <td class="right ${r.outstanding > 0 ? 'danger' : 'ok'}"><strong>${UI.fmtNum(r.outstanding)}</strong></td>
              <td>${UI.esc(r.due_date || '—')}</td>
              <td>${r.overdue ? UI.tag(`逾 ${r.overdue_days} 天`, 'danger') : UI.tag('未到期', 'ok')}</td>
              <td>${r.deposit_short > 0 ? UI.tag(`訂金差 ${UI.fmtNum(r.deposit_short)}`, r.deposit_overdue ? 'danger' : 'warn') : '—'}</td>
            </tr>`), '✓ 沒有未收款項')}
        </div>

        <div class="card">
          <div class="card-head"><h3>收款紀錄　${UI.esc(st.from)} ~ ${UI.esc(st.to)}（${pays.length} 筆）</h3>
            <span class="badge">合計 ${UI.fmtMoney(pays.reduce((s, p) => s + p.amount, 0))}</span>
            <span class="muted">點任一列可編輯或刪除</span></div>
          ${UI.table(['日期', '單號', '客戶', '款別', '方式', '金額', '憑證', '登錄人'],
            pays.map(p => `<tr data-pid="${p.id}" style="cursor:pointer">
              <td>${UI.esc(p.pay_date)}</td>
              <td><a href="#orders?id=${p.order_id}">${UI.esc(p.order_no)}</a></td>
              <td>${UI.esc(p.customer_name)}</td>
              <td>${UI.esc(twLabel('payment_kind', p.kind))}</td>
              <td>${UI.esc(p.method)}</td>
              <td class="right ${p.amount < 0 ? 'danger' : ''}">${UI.fmtNum(p.amount)}</td>
              <td>${UI.esc(twLabel('receipt_type', p.receipt_type))}${p.receipt_no ? `<div class="muted">${UI.esc(p.receipt_no)}</div>` : ''}</td>
              <td class="muted">${UI.esc(p.created_by || '')}</td>
            </tr>`), '這段期間沒有符合條件的收款紀錄')}
        </div>`;
      body.querySelectorAll('tr[data-pid]').forEach(tr =>
        tr.onclick = () => editPayment(pays.find(p => String(p.id) === tr.dataset.pid)));
    }
    await load();
  }
});

App.page('tax', {
  title: '營業稅試算', module: 'tax',
  sub: '代收轉付與應稅服務費分離',
  help: {
    intro: '旅行業的營業額不是整筆團費。住宿、門票、餐食、機票這些替旅客代收轉付的部分開代收轉付收據，不列營業額；旅行社的服務費才開發票課 5%。整筆團費當營業額報，會多繳一大筆稅。',
    steps: [
      '選申報期間（通常是兩個月一期）。',
      '「代收轉付」欄若標示為推算值，代表還沒人工確認 —— 點該列可以直接鎖定金額。',
      '確認完再對照下方的稅額合計去申報。'
    ],
    notes: ['本頁為試算，實際申報請以稅務主管機關規定與會計師意見為準。',
      '進項稅額只估算「非代收轉付且有憑證號碼」的成本，代收轉付的憑證不得作為自己的進項。']
  },
  async render(el) {
    const m = UI.thisMonth();
    const st = { from: `${m}-01`, to: `${m}-31`, tax_included: '1', unconfirmed: '', q: '' };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'from', label: '起', type: 'date', value: st.from },
      { name: 'to', label: '迄', type: 'date', value: st.to },
      { name: 'tax_included', label: '售價', type: 'select', value: '1', options: [['1', '含稅價'], ['0', '未稅價']] },
      { name: 'unconfirmed', label: '顯示', type: 'select', value: '', options: [['', '全部訂單'], ['1', '只看待確認']] },
      { name: 'q', label: '搜尋', placeholder: '單號、客戶' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const r = await GET('/tax/vat' + App.qs(st));
      body.innerHTML = `
        ${r.unconfirmed ? `<div class="notice warn">有 ${r.unconfirmed} 張訂單的代收轉付金額還是系統推算值（依成本明細的代收轉付註記）。
          點該列可以人工確認並鎖定，數字才能拿去申報。</div>` : '<div class="notice ok">✓ 所有訂單的代收轉付金額都已人工確認</div>'}
        <div class="kpi-row">
          <div class="kpi"><div class="kpi-label">團費收入合計</div><div class="kpi-value">${UI.fmtMoney(r.total_amount)}</div><div class="kpi-sub">${r.rows.length} 張單</div></div>
          <div class="kpi"><div class="kpi-label">代收轉付</div><div class="kpi-value">${UI.fmtMoney(r.total_pass_through)}</div><div class="kpi-sub">不列營業額</div></div>
          <div class="kpi"><div class="kpi-label">應稅銷售額</div><div class="kpi-value">${UI.fmtMoney(r.total_sales)}</div><div class="kpi-sub">${r.tax_included ? '已由含稅價還原' : '未稅價'}</div></div>
          <div class="kpi"><div class="kpi-label">銷項稅額</div><div class="kpi-value">${UI.fmtMoney(r.total_tax)}</div><div class="kpi-sub">稅率 ${r.rate}%</div></div>
          <div class="kpi"><div class="kpi-label">進項稅額（估）</div><div class="kpi-value">${UI.fmtMoney(r.input_tax)}</div><div class="kpi-sub">憑證基礎 ${UI.fmtMoney(r.input_base)}</div></div>
          <div class="kpi ${r.payable > 0 ? 'warn' : 'ok'}"><div class="kpi-label">應納稅額（估）</div><div class="kpi-value">${UI.fmtMoney(r.payable)}</div><div class="kpi-sub">銷項 − 進項</div></div>
        </div>

        <div class="card">
          <div class="card-head"><h3>逐張明細（${r.rows.length} 張）</h3>
            ${st.q || st.unconfirmed ? '<span class="badge warn">明細已篩選；上方合計仍是整期數字</span>' : ''}
            <span class="muted">點任一列可確認代收轉付金額</span></div>
          ${UI.table(['出發日', '單號', '客戶', '團費', '代收轉付', '服務費', '銷售額', '稅額', '確認'],
            r.rows.map(x => `<tr data-id="${x.order_id}" data-amt="${x.amount}" data-pt="${x.pass_through}" style="cursor:pointer">
              <td class="nowrap">${UI.esc(x.start_date)}</td>
              <td>${UI.esc(x.order_no)}</td>
              <td>${UI.esc(x.customer_name)}</td>
              <td class="right">${UI.fmtNum(x.amount)}</td>
              <td class="right">${UI.fmtNum(x.pass_through)}</td>
              <td class="right">${UI.fmtNum(x.service)}</td>
              <td class="right">${UI.fmtNum(x.sales)}</td>
              <td class="right"><strong>${UI.fmtNum(x.tax)}</strong></td>
              <td>${x.estimated ? UI.tag('推算值', 'warn') : UI.tag('已確認', 'ok')}</td>
            </tr>`), '沒有符合條件的訂單')}
        </div>`;

      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => {
        const id = tr.dataset.id;
        UI.modal({
          title: '確認代收轉付金額',
          body: `<div class="notice info">代收轉付的部分開「代收轉付收據」不課稅，其餘的服務費開統一發票課 ${r.rate}%。
            填 0 代表這張單全額都是應稅服務費。</div>
            <div class="form-grid">
              ${UI.input('pass_through', '代收轉付金額', { type: 'number', value: tr.dataset.pt })}
            </div>
            <div class="muted" style="margin-top:8px">團費總額 ${UI.fmtMoney(Number(tr.dataset.amt))}。
            按「改回自動推算」可交還給系統依成本明細計算。</div>
            <div style="margin-top:10px"><button type="button" class="btn small secondary" id="auto">改回自動推算</button></div>`,
          onOpen: (e2, close) => {
            e2.querySelector('#auto').onclick = async () => {
              await PUT(`/orders/${id}/pass-through`, { auto: 1 });
              UI.toast('已改回自動推算'); close(); load();
            };
          },
          onSubmit: async e2 => {
            await PUT(`/orders/${id}/pass-through`, { pass_through: UI.formData(e2).pass_through });
            UI.toast('已確認'); load();
          }
        });
      });
    }
    await load();
  }
});
