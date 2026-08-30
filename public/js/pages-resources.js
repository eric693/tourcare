// 資源主檔：車輛、司機／導遊、供應商、客戶

// 這四頁的形狀一樣（篩選列＋表格＋彈出表單），用同一個產生器做，
// 差別只在欄位定義 —— 少了三份幾乎一樣的程式碼，日後改樣式也只要改一處。
function masterPage(key, cfg) {
  App.page(key, {
    title: cfg.title, module: cfg.module || key, sub: cfg.sub, help: cfg.help,
    async render(el) {
      const st = { q: '', active: '1', ...(cfg.initialFilter || {}) };
      const body = document.createElement('div');
      const bar = document.createElement('div');
      bar.className = 'toolbar';
      bar.innerHTML = `<button class="btn small" id="add">＋ ${UI.esc(cfg.addText || '新增')}</button>`;
      el.innerHTML = '';
      el.appendChild(bar);
      // 篩選選項要在 render 時才產生：頁面定義是在 App.opt 載入之前就跑完的，
      // 那時候取下拉選項會拿到空陣列。
      const filters = typeof cfg.filters === 'function' ? cfg.filters() : (cfg.filters || []);
      el.appendChild(App.filterBar(filters.concat([
        { name: 'active', label: '狀態', type: 'select', value: '1', options: [['1', '啟用中'], ['0', '已停用'], ['all', '全部']] },
        { name: 'q', label: '搜尋', placeholder: cfg.searchHint || '關鍵字' }
      ]), v => { Object.assign(st, v); load(); }));
      el.appendChild(body);

      const form = row => {
        UI.modal({
          title: row ? `編輯 ${row[cfg.nameField || 'name']}` : cfg.addText || '新增', wide: true,
          body: `<div class="form-grid">${cfg.formFields(row || {})}</div>${cfg.formNote ? `<div class="muted" style="margin-top:8px">${cfg.formNote}</div>` : ''}`,
          onSubmit: async e2 => {
            const v = UI.formData(e2);
            if (row) await PUT(`/${cfg.table}/${row.id}`, v); else await POST(`/${cfg.table}`, v);
            UI.toast('已儲存'); await App.refreshOptions(); load();
          }
        });
      };
      bar.querySelector('#add').onclick = () => form(null);

      async function load() {
        body.innerHTML = '<div class="empty">載入中...</div>';
        const rows = await GET(`/${cfg.table}` + App.qs(st));
        body.innerHTML = `<div class="card">
          <div class="card-head"><h3>共 ${rows.length} 筆</h3>${cfg.summary ? cfg.summary(rows) : ''}</div>
          ${UI.table(cfg.headers, rows.map(r => `<tr data-id="${r.id}" style="cursor:pointer">${cfg.row(r)}
            <td><button class="btn tiny danger" data-del="${r.id}">停用</button></td></tr>`), cfg.emptyText || '尚無資料')}
        </div>`;
        body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = e => {
          if (e.target.dataset.del) return;
          form(rows.find(r => String(r.id) === tr.dataset.id));
        });
        body.querySelectorAll('[data-del]').forEach(b => b.onclick = async e => {
          e.stopPropagation();
          if (!await UI.confirm('停用後不會出現在下拉選單，但歷史單據仍然查得到。確定停用？')) return;
          await DEL(`/${cfg.table}/${b.dataset.del}`);
          UI.toast('已停用'); await App.refreshOptions(); load();
        });
      }
      await load();
    }
  });
}

// 到期日欄位的共同呈現：過期紅、快到期黃
function expiryCell(date, label) {
  if (!date) return `<div class="muted">${UI.esc(label)}：未填</div>`;
  const days = Math.round((Date.parse(date) - Date.parse(UI.today())) / 86400000);
  const cls = days < 0 ? 'danger' : days <= 45 ? 'warn' : '';
  return `<div class="${cls}">${UI.esc(label)}：${UI.esc(date)}${days < 0 ? `（已過 ${-days} 天）` : days <= 45 ? `（剩 ${days} 天）` : ''}</div>`;
}

masterPage('vehicles', {
  title: '車輛管理', table: 'vehicles', addText: '新增車輛',
  sub: '車籍、座位、行照定檢與保險到期',
  searchHint: '車牌、暱稱',
  help: {
    intro: '車輛的四張到期日（行照、定檢、強制險、第三人責任險）任何一張過期，這台車在派車時就會被系統擋下來。',
    steps: [
      '「＋ 新增車輛」填車牌、車型、核定座位（含駕駛）與產權。',
      '把行照、定檢、強制險、第三人責任險四張到期日一次填齊 —— 這是派車能不能過關的依據。',
      '大巴、中巴要留比較久的整備時間，就把「周轉緩衝」填成 45 或 60 分鐘；小車留 -1 沿用預設。',
      '外調車（跟別家租的）產權選「外調」，再選來源租車行，成本才追得回去。',
      '車賣掉或退租時點該列改成停用，不要刪 —— 去年的派車單還要看得到車牌。'
    ],
    notes: [
      '「周轉緩衝」是這台車兩趟之間至少要留的分鐘數；留 -1 代表沿用系統設定的預設值。',
      '核定座位含駕駛，派車時系統以「座位數 − 1」當可載客人數檢查。',
      '到期日欄位紅色是已過期、黃色是 45 天內到期，總表在「證照到期總表」。'
    ]
  },
  filters: () => [{ name: 'vtype', label: '車型', type: 'select', value: '', options: App.listOptions('vehicle_types', '全部車型') }],
  headers: ['車牌', '車型', '座位', '產權', '證照到期', '里程', '緩衝', ''],
  formFields: d => `
    ${UI.input('plate', '車牌', { value: d.plate || '', required: true })}
    ${UI.input('nickname', '暱稱', { value: d.nickname || '', placeholder: '例：一號車' })}
    ${UI.select('vtype', '車型', App.listOptions('vehicle_types'), { value: d.vtype || '9人座' })}
    ${UI.input('seats', '核定座位（含駕駛）', { type: 'number', value: d.seats ?? 9 })}
    ${UI.input('luggage', '行李件數', { type: 'number', value: d.luggage || 0 })}
    ${UI.select('ownership', '產權', [['自有', '自有'], ['靠行', '靠行'], ['外調', '外調']], { value: d.ownership || '自有' })}
    ${UI.select('vendor_id', '外調來源（租車行）', App.vendorOptions(), { value: d.vendor_id || '' })}
    ${UI.input('license_expiry', '行照到期', { type: 'date', value: d.license_expiry || '' })}
    ${UI.input('inspection_expiry', '定期檢驗到期', { type: 'date', value: d.inspection_expiry || '' })}
    ${UI.input('compulsory_expiry', '強制險到期', { type: 'date', value: d.compulsory_expiry || '' })}
    ${UI.input('liability_expiry', '第三人責任險到期', { type: 'date', value: d.liability_expiry || '' })}
    ${UI.input('odo', '目前里程', { type: 'number', value: d.odo || 0 })}
    ${UI.input('buffer_min', '周轉緩衝（分鐘，-1 沿用預設）', { type: 'number', value: d.buffer_min ?? -1 })}
    ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}`,
  row: r => `
    <td><strong>${UI.esc(r.plate)}</strong><div class="muted">${UI.esc(r.nickname || '')}</div></td>
    <td>${UI.esc(r.vtype)}</td>
    <td>${r.seats} 座<div class="muted">可載 ${Math.max(0, r.seats - 1)} 人</div></td>
    <td>${UI.tag(r.ownership)}</td>
    <td style="font-size:12.5px">${expiryCell(r.license_expiry, '行照')}${expiryCell(r.inspection_expiry, '定檢')}${expiryCell(r.compulsory_expiry, '強制險')}${expiryCell(r.liability_expiry, '責任險')}</td>
    <td class="right">${UI.fmtNum(r.odo)}</td>
    <td>${r.buffer_min >= 0 ? r.buffer_min + ' 分' : '<span class="muted">預設</span>'}</td>`
});

masterPage('drivers', {
  title: '司機與導遊', table: 'drivers', addText: '新增人員',
  sub: '駕照、執業證、體檢到期與出勤抽成',
  searchHint: '姓名、電話',
  help: {
    intro: '司機、導遊、領隊都建在這裡，用「身分」區分。派車時系統會檢查證照是否過期，並依這裡的人計算工時。',
    steps: [
      '「＋ 新增人員」先選對「身分」：只開車選司機、只帶團選導遊或領隊、兩者都做選司機兼導遊。',
      '填職業駕照、執業登記證、體檢三張到期日 —— 過期的人系統會擋著不讓派車。',
      '填 LINE UID，之後派車單才發得到他的 LINE（沒填就只會留紀錄不送出）。',
      '設定出勤日費與抽成方式，之後每趟的司機費用有個依據。',
      '要看某位司機最近的駕駛時間有沒有超標，到「司機工時檢核」點他的名字。'
    ],
    notes: [
      '純導遊／領隊不需要職業駕照，系統不會對他們檢查駕照到期。',
      '「身分」會影響下拉選單：派車的司機欄只會出現司機與司機兼導遊。',
      '離職改停用不要刪，歷史派車單與工時紀錄才留得住。'
    ]
  },
  filters: () => [{ name: 'role_type', label: '身分', type: 'select', value: '', options: [['', '全部身分']].concat(twOpts(TW.role_type)) }],
  headers: ['姓名', '身分', '聘僱', '聯絡', '證照到期', '日費／抽成', ''],
  formFields: d => `
    ${UI.input('name', '姓名', { value: d.name || '', required: true })}
    ${UI.select('role_type', '身分', twOpts(TW.role_type), { value: d.role_type || 'driver' })}
    ${UI.select('employ_type', '聘僱型態', [['正職', '正職'], ['特約', '特約']], { value: d.employ_type || '正職' })}
    ${UI.input('phone', '電話', { value: d.phone || '' })}
    ${UI.input('line_uid', 'LINE UID', { value: d.line_uid || '', placeholder: '用於發送派車單' })}
    ${UI.input('id_no', '身分證字號', { value: d.id_no || '' })}
    ${UI.input('birthday', '生日', { type: 'date', value: d.birthday || '' })}
    ${UI.input('license_no', '駕照號碼', { value: d.license_no || '' })}
    ${UI.input('license_expiry', '職業駕照到期', { type: 'date', value: d.license_expiry || '' })}
    ${UI.input('pro_expiry', '執業登記證／執業證到期', { type: 'date', value: d.pro_expiry || '' })}
    ${UI.input('health_expiry', '體格檢查到期', { type: 'date', value: d.health_expiry || '' })}
    ${UI.input('daily_rate', '出勤日費', { type: 'number', value: d.daily_rate || 0 })}
    ${UI.select('commission_type', '抽成方式', [['none', '無'], ['percent', '依趟次營收 %'], ['fixed', '每趟固定金額']], { value: d.commission_type || 'none' })}
    ${UI.input('commission_value', '抽成數值', { type: 'number', value: d.commission_value || 0, step: '0.01' })}
    ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}`,
  row: r => `
    <td><strong>${UI.esc(r.name)}</strong></td>
    <td>${UI.tag(twLabel('role_type', r.role_type))}</td>
    <td>${UI.esc(r.employ_type)}</td>
    <td>${UI.esc(r.phone || '—')}<div class="muted">${r.line_uid ? 'LINE 已綁' : 'LINE 未綁'}</div></td>
    <td style="font-size:12.5px">${['guide', 'leader'].includes(r.role_type) ? '' : expiryCell(r.license_expiry, '駕照')}${expiryCell(r.pro_expiry, '執業證')}${expiryCell(r.health_expiry, '體檢')}</td>
    <td>${UI.fmtMoney(r.daily_rate)}<div class="muted">${r.commission_type === 'percent' ? `抽 ${r.commission_value}%` : r.commission_type === 'fixed' ? `每趟 ${UI.fmtNum(r.commission_value)}` : '無抽成'}</div></td>`
});

masterPage('vendors', {
  title: '供應商', table: 'vendors', addText: '新增供應商',
  sub: '住宿、餐廳、門票、租車、保險',
  searchHint: '名稱、聯絡人',
  help: {
    intro: '住宿、餐廳、門票、租車、保險這些付錢出去的對象都建在這裡。成本登錄時選了供應商，「成本與應付」才能按供應商彙總、月結時一次結清。',
    steps: [
      '「＋ 新增供應商」填名稱與類別，類別會決定它在成本登錄時出現的位置。',
      '填統一編號與付款條件（例：月結 30 天）—— 之後登成本時就知道該填什麼到期日。',
      '要看跟某一家的往來，到「成本與應付」用供應商篩選。',
      '不再合作就改停用，歷史成本紀錄仍然查得到。'
    ],
    notes: ['外調車的租車行也建在這裡，車輛資料的「外調來源」才選得到。']
  },
  filters: () => [{ name: 'category', label: '類別', type: 'select', value: '', options: App.listOptions('vendor_categories', '全部類別') }],
  headers: ['名稱', '類別', '聯絡人', '電話', '統編', '付款條件', ''],
  formFields: d => `
    ${UI.input('name', '名稱', { value: d.name || '', required: true })}
    ${UI.select('category', '類別', App.listOptions('vendor_categories'), { value: d.category || '其他' })}
    ${UI.input('contact', '聯絡人', { value: d.contact || '' })}
    ${UI.input('phone', '電話', { value: d.phone || '' })}
    ${UI.input('tax_id', '統一編號', { value: d.tax_id || '' })}
    ${UI.input('terms', '付款條件', { value: d.terms || '', placeholder: '例：月結 30 天' })}
    ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}`,
  row: r => `
    <td><strong>${UI.esc(r.name)}</strong></td>
    <td>${UI.tag(r.category)}</td>
    <td>${UI.esc(r.contact || '—')}</td>
    <td>${UI.esc(r.phone || '—')}</td>
    <td>${UI.esc(r.tax_id || '—')}</td>
    <td>${UI.esc(r.terms || '—')}</td>`
});

masterPage('customers', {
  title: '客戶名單', table: 'customers', addText: '新增客戶',
  sub: '散客、公司行號、同業',
  searchHint: '名稱、電話、統編',
  help: {
    intro: '開單時填的客戶如果查不到同名同電話的資料，系統會自動幫你建一筆，不必事先維護。',
    steps: [
      '多數時候不必手動新增 —— 開訂單時系統就會自動建檔。',
      '同業與公司行號建議手動補齊統一編號與月結條件，開發票與對帳才不會臨時找資料。',
      '填 LINE UID 之後，訂單頁的「行程通知」才能真的發到客人的 LINE。',
      '同一個人被建成兩筆時，把舊的那筆改成停用，新的補齊資料。'
    ],
    notes: ['「類型」分散客／公司行號／同業，同業通常走月結，收款節奏跟散客不同。']
  },
  filters: () => [{ name: 'ctype', label: '類型', type: 'select', value: '', options: [['', '全部類型']].concat(twOpts(TW.ctype)) }],
  headers: ['名稱', '類型', '電話', 'Email', '統編', '月結', ''],
  formFields: d => `
    ${UI.input('name', '名稱', { value: d.name || '', required: true })}
    ${UI.select('ctype', '類型', twOpts(TW.ctype), { value: d.ctype || 'individual' })}
    ${UI.input('phone', '電話', { value: d.phone || '' })}
    ${UI.input('email', 'Email', { value: d.email || '' })}
    ${UI.input('tax_id', '統一編號', { value: d.tax_id || '' })}
    ${UI.input('line_uid', 'LINE UID', { value: d.line_uid || '', placeholder: '用於發送行程通知' })}
    ${UI.input('credit_terms', '月結條件', { value: d.credit_terms || '', placeholder: '同業月結時填' })}
    ${UI.input('address', '地址', { value: d.address || '', full: true })}
    ${UI.textarea('note', '備註', { value: d.note || '', rows: 2 })}`,
  row: r => `
    <td><strong>${UI.esc(r.name)}</strong></td>
    <td>${UI.tag(twLabel('ctype', r.ctype))}</td>
    <td>${UI.esc(r.phone || '—')}</td>
    <td>${UI.esc(r.email || '—')}</td>
    <td>${UI.esc(r.tax_id || '—')}</td>
    <td>${UI.esc(r.credit_terms || '—')}</td>`
});
