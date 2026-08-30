// 行程商品（含包車報價試算）與出團梯次（含成團／盈虧平衡試算）

App.page('products', {
  title: '行程商品', module: 'products',
  sub: '路線模板與包車報價試算',
  help: {
    intro: '把常賣的路線建成模板，開單時直接套用，不必每次重問「這條線多少錢、含什麼不含什麼」。',
    steps: [
      '建立行程：填天數、建議車型、建議售價、包含與不包含的項目、每日行程。',
      '客人詢價時用「報價試算」把天數、車數、過路費、司機住宿一次算出來。',
      '成交後在訂單選這個行程商品，人數與天數會帶進去。'
    ],
    notes: ['包車類的建議售價請填「每車每日」；團體行程請填「每人」，成團試算才對得起來。']
  },
  async render(el) {
    const st = { category: '', region: '', country: '', area: '', q: '' };
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 新增行程</button>
      <button class="btn small secondary" id="quote">🧮 包車報價試算</button>`;
    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'category', label: '類別', type: 'select', value: '', options: [['', '全部'], ['包車', '包車'], ['團體行程', '團體行程'], ['機場接送', '機場接送'], ['自由行', '自由行'], ['出國團', '出國團']] },
      { name: 'region', label: '地區', type: 'select', value: '', options: App.regionOptions('全部地區') },
      { name: 'country', label: '國家', type: 'select', value: '', options: App.countryOptions('全部國家') },
      { name: 'area', label: '國內區域', type: 'select', value: '', options: App.listOptions('areas', '全部區域') },
      { name: 'q', label: '搜尋', placeholder: '代號、名稱、國家、城市' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    const form = p => {
      const d = p || { category: '包車', days: 1 };
      UI.modal({
        title: p ? `編輯 ${p.name}` : '新增行程商品', wide: true,
        body: `<div class="form-grid">
          ${UI.input('code', '代號', { value: d.code || '', placeholder: '例：TP-1D' })}
          ${UI.input('name', '行程名稱', { value: d.name || '', required: true })}
          ${UI.select('category', '類別', [['包車', '包車'], ['團體行程', '團體行程'], ['機場接送', '機場接送'], ['自由行', '自由行'], ['出國團', '出國團']], { value: d.category })}
          ${UI.select('region', '地區', [['', '未分類']].concat(App.regionOptions()), { value: d.region || (d.id ? '' : '國內') })}
          ${UI.select('country', '目的地國家', [['', '未指定']].concat(App.countryOptions()), { value: d.country || '' })}
          ${UI.input('city', '主要城市', { value: d.city || '', placeholder: '東京、大阪（逗號分隔）' })}
          ${UI.select('area', '國內區域', [['', '不適用']].concat(App.listOptions('areas')), { value: d.area || '' })}
          ${UI.input('days', '天數', { type: 'number', value: d.days || 1 })}
          ${UI.select('vehicle_type', '建議車型', [['', '不指定']].concat(App.listOptions('vehicle_types')), { value: d.vehicle_type || '' })}
          ${UI.input('base_price', '建議售價', { type: 'number', value: d.base_price || 0, placeholder: '包車＝每車每日；團體＝每人' })}
          ${UI.input('min_pax', '最低成團人數', { type: 'number', value: d.min_pax || 0 })}
          ${UI.input('max_pax', '團位上限', { type: 'number', value: d.max_pax || 0 })}
          ${UI.textarea('visa_note', '簽證說明', { value: d.visa_note || '', rows: 2, placeholder: '例：免簽 90 天／需送件，工作天 5 天' })}
          ${UI.textarea('includes', '費用包含', { value: d.includes || '', rows: 3 })}
          ${UI.textarea('excludes', '費用不包含', { value: d.excludes || '', rows: 3 })}
          ${UI.textarea('itinerary', '每日行程（一行一項）', { value: d.itinerary || '', rows: 5 })}
          ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}
        </div>`,
        onSubmit: async e2 => {
          const v = UI.formData(e2);
          if (p) await PUT('/products/' + p.id, v); else await POST('/products', v);
          UI.toast('已儲存'); await App.refreshOptions(); load();
        }
      });
    };
    bar.querySelector('#add').onclick = () => form(null);

    // 包車報價試算：把每次都要重算的那幾項固定下來
    bar.querySelector('#quote').onclick = () => {
      const calc = el2 => {
        const v = UI.formData(el2);
        const n = k => Number(v[k]) || 0;
        const base = n('day_rate') * n('days') * n('cars');
        const extras = n('toll') + n('parking') + n('driver_stay') * n('cars') * Math.max(0, n('days') - 1)
          + n('overtime_hours') * n('overtime_rate') + n('other');
        const cost = base * (n('cost_ratio') / 100) + extras;
        const subtotal = base + extras;
        const total = Math.round(subtotal * (1 + n('markup') / 100));
        const pax = Math.max(1, n('pax'));
        el2.querySelector('#qt').innerHTML = `<div class="stat-grid">
          <div><span>車資小計</span><b>${UI.fmtMoney(base)}</b></div>
          <div><span>附加費用</span><b>${UI.fmtMoney(extras)}</b></div>
          <div><span>成本估計</span><b>${UI.fmtMoney(Math.round(cost))}</b></div>
          <div><span>報價（含加成 ${n('markup')}%）</span><b>${UI.fmtMoney(total)}</b></div>
          <div><span>每人分攤</span><b>${UI.fmtMoney(Math.round(total / pax))}</b></div>
          <div><span>估計毛利</span><b class="${UI.moneyClass(total - cost)}">${UI.fmtMoney(Math.round(total - cost))}</b></div>
        </div>`;
      };
      UI.modal({
        title: '包車報價試算', wide: true, hideFooter: true,
        body: `<div class="form-grid">
          ${UI.input('day_rate', '每車每日車資', { type: 'number', value: 6000 })}
          ${UI.input('days', '天數', { type: 'number', value: 1 })}
          ${UI.input('cars', '車數', { type: 'number', value: 1 })}
          ${UI.input('pax', '人數', { type: 'number', value: 8 })}
          ${UI.input('toll', '過路費／油資', { type: 'number', value: 0 })}
          ${UI.input('parking', '停車費', { type: 'number', value: 0 })}
          ${UI.input('driver_stay', '司機每晚住宿', { type: 'number', value: 1200 })}
          ${UI.input('overtime_hours', '超時時數', { type: 'number', value: 0 })}
          ${UI.input('overtime_rate', '每小時加班費', { type: 'number', value: 500 })}
          ${UI.input('other', '其他費用', { type: 'number', value: 0 })}
          ${UI.input('cost_ratio', '車資中的成本比例（%）', { type: 'number', value: 65 })}
          ${UI.input('markup', '報價加成（%）', { type: 'number', value: 0 })}
        </div>
        <div id="qt" style="margin-top:12px"></div>
        <div class="muted">司機住宿以「天數 − 1 晚」計。成本比例是車資裡真正付出去的部分（司機費、油、折舊），用來估毛利。</div>`,
        onOpen: el2 => { el2.addEventListener('input', () => calc(el2)); calc(el2); }
      });
    };

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/products' + App.qs(st));
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>共 ${rows.length} 個行程</h3></div>
        ${UI.table(['代號', '名稱', '類別', '目的地', '天數', '建議售價', '成團／上限', '建議車型'],
          rows.map(r => `<tr data-id="${r.id}" style="cursor:pointer">
            <td>${UI.esc(r.code || '—')}</td>
            <td>${UI.esc(r.name)}<div class="muted">${UI.esc((r.itinerary || '').split('\n')[0] || '')}</div></td>
            <td>${UI.tag(r.category)}</td>
            <td>${r.country ? `${UI.esc(r.country)}${r.city ? `<div class="muted">${UI.esc(r.city)}</div>` : ''}` : UI.esc(r.area || '—')}
              ${r.region && r.region !== '國內' ? UI.tag(r.region, 'primary') : ''}</td>
            <td>${r.days} 天</td>
            <td class="right">${UI.fmtMoney(r.base_price)}</td>
            <td>${r.min_pax || '—'} / ${r.max_pax || '—'}</td>
            <td>${UI.esc(r.vehicle_type || '—')}</td>
          </tr>`), '尚未建立行程商品')}
      </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => form(rows.find(r => String(r.id) === tr.dataset.id)));
    }
    await load();
  }
});

App.page('tours', {
  title: '出團梯次', module: 'tours',
  sub: '成團門檻、團位控管、盈虧平衡試算',
  help: {
    intro: '團體生意最重要的一個判斷是「這團到底出不出」。系統把固定成本與每人變動成本分開，直接算出盈虧平衡人數，跟成團門檻擺在一起比。',
    steps: [
      '建立梯次：填出發日、成團門檻、團位上限、每人售價與成團判定截止日。',
      '在「成本與應付」把遊覽車、導遊、住宿、門票、餐食登進來，並選對「成本基礎」。',
      '點開梯次看「成團試算」：盈虧平衡人數與各人數情境的毛利一目瞭然。',
      '判定日到了人數還不夠，就決定併團、降規格或取消梯次。'
    ],
    terms: [
      ['成本基礎', '固定＝不隨人數變（遊覽車、導遊日費）；每人＝門票餐食；每房＝住宿，會除以每房人數攤回每人。'],
      ['盈虧平衡人數', '固定成本 ÷（每人售價 − 每人變動成本），不到這個人數就是賠錢出團。']
    ],
    notes: ['成團門檻若低於盈虧平衡人數，系統會特別標示 —— 那代表照門檻出團就是虧的。']
  },
  async render(el) {
    const st = { status: '', is_abroad: '', region: '', country: '', from: '', to: '', q: '' };
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 新增梯次</button>`;
    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'status', label: '狀態', type: 'select', value: '', options: [['', '全部']].concat(twOpts(TW.tour_status)) },
      { name: 'is_abroad', label: '國內外', type: 'select', value: '', options: App.abroadOptions() },
      { name: 'region', label: '地區', type: 'select', value: '', options: App.regionOptions('全部地區') },
      { name: 'country', label: '國家', type: 'select', value: '', options: App.countryOptions('全部國家') },
      { name: 'from', label: '出發日起', type: 'date', value: '' },
      { name: 'to', label: '出發日迄', type: 'date', value: '' },
      { name: 'q', label: '搜尋', placeholder: '團號、名稱、國家' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    const form = t => {
      const d = t || { status: 'open' };
      UI.modal({
        title: t ? `編輯 ${t.tour_code}` : '新增出團梯次', wide: true,
        body: `<div class="form-grid">
          ${UI.select('product_id', '行程商品', App.productOptions(), { value: d.product_id || '' })}
          ${UI.input('name', '梯次名稱', { value: d.name || '', required: true })}
          ${UI.select('region', '地區', [['', '未分類']].concat(App.regionOptions()), { value: d.region || '' })}
          ${UI.select('country', '目的地國家', [['', '未指定']].concat(App.countryOptions()), { value: d.country || '' })}
          ${UI.checkbox('is_abroad', '出國團', d.is_abroad, { text: '出國旅遊團體（依規定應派遣領隊隨團）' })}
          ${UI.input('start_date', '出發日', { type: 'date', value: d.start_date || '', required: true })}
          ${UI.input('end_date', '結束日', { type: 'date', value: d.end_date || '' })}
          ${UI.input('min_pax', '成團門檻（人）', { type: 'number', value: d.min_pax || 0 })}
          ${UI.input('max_pax', '團位上限（人）', { type: 'number', value: d.max_pax || 0 })}
          ${UI.input('price_adult', '大人售價', { type: 'number', value: d.price_adult || 0 })}
          ${UI.input('price_child', '孩童售價', { type: 'number', value: d.price_child || 0 })}
          ${UI.select('leader_id', '領隊', App.driverOptions(false, ['leader', 'guide', 'driver_guide']), { value: d.leader_id || '' })}
          ${UI.select('guide_id', '導遊', App.driverOptions(false, ['guide', 'leader', 'driver_guide']), { value: d.guide_id || '' })}
          ${UI.input('deadline', '成團判定截止日', { type: 'date', value: d.deadline || '' })}
          ${UI.select('status', '狀態', twOpts(TW.tour_status), { value: d.status })}
          ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}
        </div>
        <div id="tour-warn" class="muted" style="margin-top:8px"></div>`,
        onOpen: e2 => {
          // 選了行程商品就把地區、國家、天數、售價帶過來 —— 梯次多半就是商品的一個檔期，
          // 這些欄位重打一次只會打錯。
          const sync = () => {
            const pid = e2.querySelector('[name=product_id]').value;
            const p = (App.opt.products || []).find(x => String(x.id) === pid);
            const abroad = e2.querySelector('[name=is_abroad]');
            if (p) {
              if (!e2.querySelector('[name=region]').value) e2.querySelector('[name=region]').value = p.region || '';
              if (!e2.querySelector('[name=country]').value) e2.querySelector('[name=country]').value = p.country || '';
              if (p.region && p.region !== '國內' && !t) abroad.checked = true;
            }
            const leader = e2.querySelector('[name=leader_id]').value;
            e2.querySelector('#tour-warn').innerHTML = abroad.checked && !leader
              ? '⚠ 出國團依旅行業管理規則應派遣領隊隨團服務，請指派領隊。' : '';
          };
          e2.addEventListener('change', sync);
          sync();
        },
        onSubmit: async e2 => {
          const v = UI.formData(e2);
          if (t) await PUT('/tours/' + t.id, v); else await POST('/tours', v);
          UI.toast('已儲存'); await App.refreshOptions(); load();
        }
      });
    };
    bar.querySelector('#add').onclick = () => form(null);

    async function detail(id) {
      const [d, be] = await Promise.all([GET('/tours/' + id), GET(`/tours/${id}/breakeven`)]);
      const t = d.tour;
      // 情境表只挑關鍵人數，不要 1 到 40 全排 —— 那會擠成一條看不懂的長條。
      // 挑的是「現在」「門檻」「平衡點」與平衡點前後，正好是做決定時要比較的幾個數字。
      const keyPax = [...new Set([1, d.pax, t.min_pax, be.breakeven_pax,
        (be.breakeven_pax || 0) - 2, (be.breakeven_pax || 0) + 2, (be.breakeven_pax || 0) + 5, t.max_pax]
        .filter(n => n >= 1 && n <= be.scenarios.length))].sort((a, b) => a - b);
      const scen = keyPax.map(n => be.scenarios[n - 1]);
      const mark = s => s.pax === d.pax ? '目前' : s.pax === t.min_pax ? '門檻' : s.pax === be.breakeven_pax ? '平衡點' : '';
      const m = UI.modal({
        title: `${t.tour_code}　${t.name}`, wide: true, hideFooter: true,
        body: `
          <div class="detail-grid">
            <div><span>狀態</span>${App.statusTag('tour_status', t.status)}</div>
            <div><span>出發／結束</span>${UI.esc(t.start_date)}${t.end_date ? ` ~ ${UI.esc(t.end_date)}` : ''}</div>
            <div><span>已報名</span>${d.pax} 人${d.inquiry_pax ? `<div class="muted">另有詢價 ${d.inquiry_pax} 人</div>` : ''}</div>
            <div><span>成團門檻</span>${t.min_pax || '未設'} 人${d.short_of_min ? `<span class="tag danger">還差 ${d.short_of_min}</span>` : ''}</div>
            <div><span>團位上限</span>${t.max_pax || '未設'}${d.seats_left !== null ? `（剩 ${d.seats_left}）` : ''}</div>
            <div><span>判定截止日</span>${UI.esc(t.deadline || '未設')}</div>
            <div><span>每人售價</span>${UI.fmtMoney(t.price_adult)}</div>
            <div><span>領隊／導遊</span>${UI.esc(t.leader_id ? App.nameOf('drivers', t.leader_id) : '—')} ／ ${UI.esc(t.guide_id ? App.nameOf('drivers', t.guide_id) : '—')}</div>
            <div><span>目的地</span>${t.is_abroad ? UI.tag('出國團', 'primary') : UI.tag('國內')} ${UI.esc(t.country || t.region || '—')}</div>
          </div>
          ${t.is_abroad && !t.leader_id
            ? '<div class="notice danger">⛔ 這是出國團但尚未指派領隊。依旅行業管理規則，出國旅遊團體應派遣領隊隨團服務。</div>' : ''}

          <div class="section-title">成團與盈虧平衡試算</div>
          ${be.min_pax_below_breakeven
            ? `<div class="notice danger">⛔ 成團門檻 ${be.min_pax} 人低於盈虧平衡的 ${be.breakeven_pax} 人 ——
                照門檻出團會虧 ${UI.fmtMoney(-(be.scenarios[be.min_pax - 1] || {}).gross || 0)}。請調高售價、壓低固定成本或提高門檻。</div>`
            : be.breakeven_pax === null
              ? '<div class="notice warn">每人售價還沒高過每人變動成本，這團無論多少人都不會賺錢。</div>'
              : `<div class="notice ${d.pax >= be.breakeven_pax ? 'ok' : 'warn'}">
                  盈虧平衡人數為 <b>${be.breakeven_pax}</b> 人，目前 <b>${d.pax}</b> 人，
                  ${d.pax >= be.breakeven_pax ? '已越過平衡點。' : `還差 ${be.breakeven_pax - d.pax} 人。`}</div>`}
          <div class="stat-grid">
            <div><span>固定成本</span><b>${UI.fmtMoney(be.fixed_cost)}</b></div>
            <div><span>每人變動成本</span><b>${UI.fmtMoney(be.variable_per_pax)}</b></div>
            <div><span>每人邊際貢獻</span><b class="${UI.moneyClass(be.contribution)}">${UI.fmtMoney(be.contribution)}</b></div>
            <div><span>目前毛利</span><b class="${UI.moneyClass(be.current_gross)}">${UI.fmtMoney(be.current_gross)}</b></div>
          </div>
          <div class="table-wrap"><table class="list scenario">
            <thead><tr><th>人數</th>${scen.map(s => `<th>${s.pax}${mark(s) ? `<div class="muted">${mark(s)}</div>` : ''}</th>`).join('')}</tr></thead>
            <tbody>
              <tr><td>營收</td>${scen.map(s => `<td>${UI.fmtNum(s.revenue)}</td>`).join('')}</tr>
              <tr><td>成本</td>${scen.map(s => `<td>${UI.fmtNum(s.cost)}</td>`).join('')}</tr>
              <tr><td>毛利</td>${scen.map(s => `<td class="${s.gross >= 0 ? (s.pax === be.breakeven_pax ? 'hit' : '') : 'miss'}">${UI.fmtNum(s.gross)}</td>`).join('')}</tr>
            </tbody></table></div>

          <div class="section-title">報名清單（${d.bookings.length} 張訂單）</div>
          ${UI.table(['訂單', '客戶', '人數', '團費', '狀態'],
            d.bookings.map(b => `<tr>
              <td><a href="#orders?id=${b.id}">${UI.esc(b.order_no)}</a></td>
              <td>${UI.esc(b.customer_name)}</td>
              <td>${b.pax_adult + b.pax_child}</td>
              <td class="right">${UI.fmtMoney(b.amount)}</td>
              <td>${App.statusTag('order_status', b.status)}</td>
            </tr>`), '尚無報名')}

          <div class="section-title">成本明細</div>
          ${UI.table(['日期', '類別', '項目', '基礎', '單價', '數量', '金額', '代收轉付'],
            d.cost_lines.map(c => `<tr>
              <td>${UI.esc(c.cost_date)}</td><td>${UI.esc(c.category)}</td><td>${UI.esc(c.title)}</td>
              <td>${UI.tag(twLabel('cost_basis', c.basis))}</td>
              <td class="right">${UI.fmtNum(c.unit_price)}</td><td class="right">${c.qty}</td>
              <td class="right">${UI.fmtMoney(c.amount)}</td>
              <td>${c.is_pass_through ? UI.tag('是', 'primary') : '—'}</td>
            </tr>`), '尚未登錄團體成本')}

          <div class="section-title">損益</div>
          <div class="stat-grid">
            <div><span>營收</span><b>${UI.fmtMoney(d.revenue)}</b></div>
            <div><span>成本</span><b>${UI.fmtMoney(d.cost)}</b></div>
            <div><span>毛利</span><b class="${UI.moneyClass(d.gross)}">${UI.fmtMoney(d.gross)}（${UI.fmtPct(d.margin)}）</b></div>
            <div><span>每人毛利</span><b class="${UI.moneyClass(d.per_pax_gross)}">${UI.fmtMoney(d.per_pax_gross)}</b></div>
            <div><span>已收</span><b>${UI.fmtMoney(d.received)}</b></div>
            <div><span>未收</span><b class="${d.outstanding > 0 ? 'danger' : ''}">${UI.fmtMoney(d.outstanding)}</b></div>
          </div>

          <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn small" id="edit">編輯梯次</button>
            <a class="btn small secondary" href="/api/export/roster?tour_id=${t.id}">⬇ 全團投保名冊</a>
            ${t.status !== 'cancelled' ? '<button class="btn small danger" id="cancel">取消梯次</button>' : ''}
          </div>`
      });
      m.body.querySelector('#edit').onclick = () => { m.close(); form(t); };
      const c = m.body.querySelector('#cancel');
      if (c) c.onclick = async () => {
        if (!await UI.confirm('確定取消這個梯次？底下的報名單需要逐張辦理退費。')) return;
        const r = await POST(`/tours/${t.id}/cancel`, { reason: '未達成團人數' });
        UI.toast(r.note); m.close(); load();
      };
    }

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/tours' + App.qs(st));
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>共 ${rows.length} 個梯次</h3>
          <span class="badge ${rows.filter(r => r.decision_due).length ? 'danger' : 'ok'}">待決定 ${rows.filter(r => r.decision_due).length}</span></div>
        ${UI.table(['出發日', '團號', '名稱', '目的地', '領隊', '報名', '成團門檻', '團位', '售價', '營收', '判定日', '狀態'],
          rows.map(r => `<tr data-id="${r.id}" style="cursor:pointer"${r.decision_due ? ' class="row-danger"' : ''}>
            <td class="nowrap">${UI.esc(r.start_date)}</td>
            <td>${UI.esc(r.tour_code)}</td>
            <td>${UI.esc(r.name)}<div class="muted">${UI.esc(r.product_name || '')}</div></td>
            <td>${r.is_abroad ? UI.tag(r.country || r.region || '出國', 'primary') : UI.tag(r.country || '國內')}</td>
            <td>${r.leader_missing ? UI.tag('未派領隊', 'danger') : UI.esc(r.leader_name || '—')}</td>
            <td><strong>${r.pax}</strong>${r.inquiry_pax ? `<span class="muted"> +${r.inquiry_pax} 詢</span>` : ''}</td>
            <td>${r.min_pax || '—'}${r.short_of_min ? `<span class="tag danger">差 ${r.short_of_min}</span>` : (r.min_pax ? UI.tag('已成團', 'ok') : '')}</td>
            <td>${r.max_pax ? `${r.pax}/${r.max_pax}` : '—'}</td>
            <td class="right">${UI.fmtMoney(r.price_adult)}</td>
            <td class="right">${UI.fmtMoney(r.revenue)}</td>
            <td>${UI.esc(r.deadline || '—')}${r.decision_due ? UI.tag('該決定了', 'danger') : ''}</td>
            <td>${App.statusTag('tour_status', r.status)}</td>
          </tr>`), '尚未建立出團梯次')}
      </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => detail(tr.dataset.id));
    }
    await load();
    const openId = App.pageQuery.get('id');
    if (openId) detail(openId);
  }
});
