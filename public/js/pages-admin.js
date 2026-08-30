// 系統：通知紀錄、帳號權限、系統設定、稽核軌跡

App.page('notifications', {
  title: '通知紀錄', module: 'notifications',
  sub: 'LINE 派車單與行程通知的送出紀錄',
  help: {
    intro: '每一封發出去的派車單與行程通知都留在這裡。狀態是「模擬」代表系統還沒設定 LINE Token，訊息只留了紀錄沒有真的送出。',
    steps: [
      '司機說「沒收到派車單」時先來這裡：找到那筆紀錄，看狀態是「已送出」還是「失敗」。',
      '狀態欄點下去可以看到當時送出的完整內容，跟司機核對是不是同一份。',
      '狀態是「失敗」時，錯誤訊息會寫在狀態底下（多半是 LINE UID 沒填或填錯）。',
      '要重送就回到那張派車單或訂單，重新按一次「發送給司機」／「行程通知」。'
    ],
    notes: [
      '要真的發送，請到系統設定填入 LINE Messaging API 的 Channel Access Token，並在司機／客戶資料填 LINE UID。',
      '紀錄預設保留 180 天（可在系統設定調整），超過會自動清掉。'
    ]
  },
  async render(el) {
    const st = { status: '', target_type: '', from: '', to: '', q: '' };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'status', label: '狀態', type: 'select', value: '', options: [['', '全部']].concat(twOpts(TW.notify_status)) },
      { name: 'target_type', label: '對象', type: 'select', value: '', options: [['', '全部'], ['driver', '司機'], ['customer', '旅客']] },
      { name: 'from', label: '起', type: 'date', value: '' },
      { name: 'to', label: '迄', type: 'date', value: '' },
      { name: 'q', label: '搜尋', placeholder: '對象、標題、內容' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/notifications' + App.qs(st));
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>符合 ${rows.length} 筆（最多顯示 300 筆）</h3>
          <span class="badge ${rows.filter(r => r.status === 'failed').length ? 'danger' : 'ok'}">失敗 ${rows.filter(r => r.status === 'failed').length}</span></div>
        ${UI.table(['時間', '對象', '標題', '狀態', '內容'],
          rows.map(r => `<tr data-i="${r.id}" style="cursor:pointer">
            <td class="nowrap">${UI.esc(r.created_at)}</td>
            <td>${UI.tag(r.target_type === 'driver' ? '司機' : '旅客')} ${UI.esc(r.target_name || '')}</td>
            <td>${UI.esc(r.title)}</td>
            <td>${r.status === 'sent' ? UI.tag('已送出', 'ok') : r.status === 'failed' ? UI.tag('失敗', 'danger') : UI.tag('模擬', 'warn')}
              ${r.error ? `<div class="muted">${UI.esc(r.error)}</div>` : ''}</td>
            <td class="muted">${UI.esc((r.body || '').replace(/\n/g, ' ').slice(0, 40))}…</td>
          </tr>`), '沒有符合條件的通知紀錄')}
      </div>`;
      body.querySelectorAll('tr[data-i]').forEach(tr => tr.onclick = () => {
        const r = rows.find(x => String(x.id) === tr.dataset.i);
        UI.modal({ title: r.title, wide: true, hideFooter: true, body: `<pre class="msg">${UI.esc(r.body)}</pre>` });
      });
    }
    await load();
  }
});

App.page('users', {
  title: '帳號權限', module: 'users',
  sub: '每個帳號逐一勾選可用模組，還可以設成唯讀',
  help: {
    intro: '權限分兩層：勾了模組才看得到那一頁；再勾「唯讀」就變成看得到但改不了。伺服器端也會擋，不是只把按鈕藏起來。',
    steps: [
      '「＋ 新增帳號」填帳號、姓名、密碼（至少 6 碼），角色一般選「一般員工」。',
      '在下方「模組權限」依分類勾選這個人用得到的頁面 —— 沒勾的頁面連側欄都不會出現。',
      '想讓人看得到但不能改（例如財務看訂單），在該模組後面再勾一次「唯讀」。',
      '員工離職就點開他的列，狀態改「停用」；不要刪除，他經手過的單據還要留著查。',
      '忘記密碼時點開帳號，在「重設密碼」填新密碼即可，留空表示不改。'
    ],
    notes: [
      '最後一個啟用中的管理員不能被停用或降級，否則沒有人進得去改權限。',
      '只有管理員能把別人設成管理員。'
    ]
  },
  async render(el) {
    const st = { active: '', role: '', q: '' };
    const mods = await GET('/modules');
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 新增帳號</button>`;
    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'active', label: '狀態', type: 'select', value: '', options: [['', '全部'], ['1', '啟用中'], ['0', '已停用']] },
      { name: 'role', label: '角色', type: 'select', value: '', options: [['', '全部'], ['admin', '管理員'], ['staff', '一般員工']] },
      { name: 'q', label: '搜尋', placeholder: '帳號、姓名、職稱' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    const moduleChecks = (picked, readonly) => mods.groups.map(g => {
      const items = mods.modules.filter(m => m.group === g);
      if (!items.length) return '';
      return `<div class="form-row full"><label>${UI.esc(g)}</label>
        <div class="chk-list">${items.map(m => `
          <label class="chk" style="min-width:230px">
            <input type="checkbox" data-mod="${m.key}"${picked.includes(m.key) ? ' checked' : ''}> ${UI.esc(m.label)}
            <label class="chk" style="margin-left:8px;font-size:12px;color:var(--muted)">
              <input type="checkbox" data-ro="${m.key}"${readonly.includes(m.key) ? ' checked' : ''}> 唯讀</label>
            <div class="muted" style="margin-left:22px">${UI.esc(m.hint)}</div>
          </label>`).join('')}</div></div>`;
    }).join('');

    const form = u => {
      UI.modal({
        title: u ? `編輯帳號 ${u.username}` : '新增帳號', wide: true,
        body: `<div class="form-grid">
          ${u ? '' : UI.input('username', '帳號', { value: '', required: true })}
          ${UI.input('name', '姓名', { value: u ? u.name : '', required: true })}
          ${UI.input('title', '職稱', { value: u ? u.title : '' })}
          ${UI.input('password', u ? '重設密碼（留空不改）' : '密碼（至少 6 碼）', { type: 'password', value: '' })}
          ${UI.select('role', '角色', [['staff', '一般員工'], ['admin', '管理員（全部權限）']], { value: u ? u.role : 'staff' })}
          ${u ? UI.select('active', '狀態', [['1', '啟用'], ['0', '停用']], { value: String(u.active) }) : ''}
        </div>
        <div class="section-title">模組權限</div>
        ${moduleChecks(u ? u.modules : [], u ? u.readonly : [])}`,
        onSubmit: async e2 => {
          const v = UI.formData(e2);
          const modules = [...e2.querySelectorAll('[data-mod]:checked')].map(x => x.dataset.mod);
          const readonly = [...e2.querySelectorAll('[data-ro]:checked')].map(x => x.dataset.ro).filter(k => modules.includes(k));
          const payload = { ...v, modules, readonly };
          if (u && !payload.password) delete payload.password;
          if (u) await PUT('/users/' + u.id, payload); else await POST('/users', payload);
          UI.toast('已儲存'); load();
        }
      });
    };
    bar.querySelector('#add').onclick = () => form(null);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const users = await GET('/users' + App.qs(st));
      const modLabel = k => (mods.modules.find(m => m.key === k) || {}).label || k;
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>共 ${users.length} 個帳號</h3>
          <span class="muted">點任一列可編輯權限、重設密碼或停用</span></div>
        ${UI.table(['帳號', '姓名', '職稱', '角色', '可用模組', '唯讀', '狀態'],
          users.map(u => `<tr data-id="${u.id}" style="cursor:pointer">
            <td><strong>${UI.esc(u.username)}</strong></td>
            <td>${UI.esc(u.name)}</td>
            <td>${UI.esc(u.title || '—')}</td>
            <td>${u.role === 'admin' ? UI.tag('管理員', 'primary') : UI.tag('員工')}</td>
            <td>${u.role === 'admin' ? '全部'
              : (u.modules.length
                ? `${u.modules.length} 個<div class="muted">${UI.esc(u.modules.slice(0, 4).map(modLabel).join('、'))}${u.modules.length > 4 ? '…' : ''}</div>`
                : '<span class="danger">未設定</span>')}</td>
            <td>${u.readonly.length ? `${u.readonly.length} 個<div class="muted">${UI.esc(u.readonly.map(modLabel).join('、'))}</div>` : '—'}</td>
            <td>${u.active ? UI.tag('啟用', 'ok') : UI.tag('停用', 'danger')}</td>
          </tr>`), '沒有符合條件的帳號')}
      </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => form(users.find(u => String(u.id) === tr.dataset.id)));
    }
    await load();
  }
});

App.page('settings', {
  title: '系統設定', module: 'settings',
  sub: '公司名稱、下拉選項、法規門檻、退費級距、LINE 通知',
  help: {
    intro: '法規門檻與退費級距都做成可調的設定：主管機關函釋更新或契約修訂時，改這裡就好，不必動程式。',
    steps: [
      '第一次啟用時先改「公司名稱」與登入頁文字，並把登入頁的示範帳號提示清空。',
      '依自家實務調整「排班」的周轉緩衝 —— 大巴要洗車加水，通常比小車久。',
      '「司機工時門檻」預設是法規值，除非主管機關函釋變動，否則不要動。',
      '要真的發 LINE 就在「LINE 通知」貼上 Channel Access Token，存檔後改用實際發送。',
      '「下拉選項」是各頁面選單的內容（車型、成本類別、收款方式…），一行一項，改完重新整理生效。',
      '契約修訂時按最下面的「編輯解約違約金級距」調整天數與比例。',
      '要開官網預訂前，先把「線上預訂」的每車人數與標準車資調成自家的實際價格 —— 客人看到的金額是用這幾個數字算的。'
    ],
    notes: [
      'LINE Token 存好之後只會顯示「（已設定）」，不會再送回瀏覽器。',
      '調整工時門檻會立即影響派車時的預檢與工時報表的判定。',
      '刪掉某個下拉選項不會影響已經用了那個值的舊資料，只是新單開不出來。'
    ]
  },
  async render(el) {
    const s = await GET('/settings');
    const listField = (k, label, hint) => UI.textarea(k, `${label}（一行一項）`, { value: s[k] || '', rows: 5, placeholder: hint });

    el.innerHTML = `
      <form id="f">
        <div class="card">
          <div class="card-head"><h3>公司與登入頁</h3></div>
          <div class="form-grid">
            ${UI.input('company_name', '公司名稱', { value: s.company_name || '' })}
            ${UI.input('ui_login_title', '登入頁標題', { value: s.ui_login_title || '' })}
            ${UI.input('ui_login_sub', '登入頁副標', { value: s.ui_login_sub || '' })}
            ${UI.textarea('ui_demo_hint', '登入頁提示文字（示範帳號等）', { value: s.ui_demo_hint || '', rows: 3 })}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3>排班</h3></div>
          <div class="form-grid">
            ${UI.input('vehicle_buffer_min', '車輛周轉緩衝（分鐘）', { type: 'number', value: s.vehicle_buffer_min })}
            ${UI.input('driver_gap_min', '司機班次最小間隔（分鐘）', { type: 'number', value: s.driver_gap_min })}
          </div>
          <div class="muted">緩衝是車回場、加油、洗車、交接需要的時間。個別車輛可以在車輛資料另外指定。</div>
        </div>

        <div class="card">
          <div class="card-head"><h3>司機工時門檻</h3></div>
          <div class="form-grid">
            ${UI.input('hos_continuous_max_min', '連續駕車上限（分鐘）', { type: 'number', value: s.hos_continuous_max_min })}
            ${UI.input('hos_break_min', '連續駕車後應休息（分鐘）', { type: 'number', value: s.hos_break_min })}
            ${UI.input('hos_daily_drive_max_min', '每日駕車上限（分鐘）', { type: 'number', value: s.hos_daily_drive_max_min })}
            ${UI.input('hos_daily_rest_min', '班間應休息（分鐘）', { type: 'number', value: s.hos_daily_rest_min })}
            ${UI.input('hos_max_consecutive_days', '連續出勤上限（天）', { type: 'number', value: s.hos_max_consecutive_days })}
          </div>
          <div class="muted">預設值依汽車運輸業管理規則的駕駛時間限制設定：連續 4 小時、每日 10 小時、班間休息 10 小時、連續出勤 6 日。</div>
        </div>

        <div class="card">
          <div class="card-head"><h3>法遵與財務</h3></div>
          <div class="form-grid">
            ${UI.input('expiry_warn_days', '證照到期提前提醒（天）', { type: 'number', value: s.expiry_warn_days })}
            ${UI.input('policy_min_death', '旅責險意外死殘最低保額', { type: 'number', value: s.policy_min_death })}
            ${UI.input('policy_min_medical', '旅責險意外醫療最低保額', { type: 'number', value: s.policy_min_medical })}
            ${UI.input('vat_rate', '營業稅率（%）', { type: 'number', value: s.vat_rate })}
            ${UI.input('pax_per_room', '成團試算：每房人數', { type: 'number', value: s.pax_per_room })}
            ${UI.input('audit_retention_days', '稽核軌跡保留天數', { type: 'number', value: s.audit_retention_days })}
            ${UI.input('notify_retention_days', '通知紀錄保留天數', { type: 'number', value: s.notify_retention_days })}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3>線上預訂（官網 /book.html）</h3></div>
          <div class="form-grid">
            ${UI.select('booking_enabled', '開放線上預訂', [['1', '開放'], ['0', '暫停']], { value: s.booking_enabled || '1', plain: true })}
            ${UI.input('booking_min_lead_days', '最少提前幾天才收單', { type: 'number', value: s.booking_min_lead_days })}
            ${UI.input('booking_pax_per_car', '每車可載客數（不含司機）', { type: 'number', value: s.booking_pax_per_car })}
            ${UI.input('booking_day_rate', '標準包車每車每日', { type: 'number', value: s.booking_day_rate })}
            ${UI.input('booking_transfer_rate', '接送機每車單程', { type: 'number', value: s.booking_transfer_rate })}
            ${UI.input('booking_driver_stay', '司機每晚住宿', { type: 'number', value: s.booking_driver_stay })}
            ${UI.textarea('booking_notice', '預訂頁說明文字', { value: s.booking_notice || '', rows: 2 })}
          </div>
          <div class="muted">客人在官網看到的金額由伺服器用這幾個數字算出來，指定了行程就以該行程的建議售價為準。
            送出的預訂會落在「線上預訂」收件匣，不會直接變成訂單。</div>
        </div>

        <div class="card">
          <div class="card-head"><h3>緊急聯絡與出團須知</h3></div>
          <div class="form-grid">
            ${UI.input('emergency_hotline', '24 小時緊急專線', { value: s.emergency_hotline || '', placeholder: '出團資訊包上印的那一支' })}
            ${UI.input('company_phone', '公司電話', { value: s.company_phone || '' })}
            ${UI.input('company_line', '公司 LINE 官方帳號', { value: s.company_line || '' })}
            ${UI.input('passport_min_months', '出國團護照效期須大於（月）', { type: 'number', value: s.passport_min_months })}
            ${UI.textarea('local_notes_domestic', '國內團注意事項（一行一項）', { value: s.local_notes_domestic || '', rows: 4 })}
            ${UI.textarea('local_notes_abroad', '出國團注意事項（一行一項）', { value: s.local_notes_abroad || '', rows: 5 })}
          </div>
          <div class="muted">這幾項會印在訂單的「出團資訊包」上。緊急專線沒填就退而用公司電話 —— 卡片上印一支打不通的號碼等於沒印。</div>
        </div>

        <div class="card">
          <div class="card-head"><h3>LINE 通知</h3></div>
          <div class="form-grid">
            ${UI.input('line_token', 'Channel Access Token', { value: s.line_token || '', full: true, placeholder: '留空＝模擬模式（只留紀錄不送出）' })}
          </div>
          <div class="muted">填入後，派車單與行程通知會實際發送給有填 LINE UID 的司機與客戶。</div>
        </div>

        <div class="card">
          <div class="card-head"><h3>下拉選項</h3></div>
          <div class="form-grid">
            ${listField('vehicle_types', '車型')}
            ${listField('areas', '區域')}
            ${listField('order_sources', '訂單來源')}
            ${listField('cost_categories', '成本類別')}
            ${listField('vendor_categories', '供應商類別')}
            ${listField('issue_categories', '異常類別')}
            ${listField('pay_methods', '收款方式')}
          </div>
        </div>

        <div class="toolbar"><button class="btn" type="button" id="save">儲存設定</button>
          <button class="btn secondary" type="button" id="rules">編輯解約違約金級距</button></div>
      </form>`;

    el.querySelector('#save').onclick = async () => {
      await PUT('/settings', UI.formData(el.querySelector('#f')));
      UI.toast('已儲存，重新整理後生效');
      await App.refreshOptions();
    };

    el.querySelector('#rules').onclick = async () => {
      const r = await GET('/refund/rules');
      const rows = r.domestic.concat(r.abroad);
      const render = e2 => {
        e2.querySelector('#rl').innerHTML = `<div class="leg-row leg-head" style="grid-template-columns:110px 90px 90px 80px 1fr 40px">
            <div>契約</div><div>天數下界</div><div>天數上界</div><div>違約金%</div><div>級距說明</div><div></div></div>`
          + rows.map((x, i) => `<div class="leg-row" data-i="${i}" style="grid-template-columns:110px 90px 90px 80px 1fr 40px">
              <select data-k="contract_type">
                <option value="domestic"${x.contract_type === 'domestic' ? ' selected' : ''}>國內旅遊</option>
                <option value="abroad"${x.contract_type === 'abroad' ? ' selected' : ''}>國外旅遊</option></select>
              <input data-k="min_days" type="number" value="${x.min_days}">
              <input data-k="max_days" type="number" value="${x.max_days}">
              <input data-k="percent" type="number" step="0.1" value="${x.percent}">
              <input data-k="label" value="${UI.esc(x.label)}">
              <button type="button" class="del" data-del="${i}">×</button></div>`).join('');
        e2.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { rows.splice(Number(b.dataset.del), 1); render(e2); });
        e2.querySelectorAll('.leg-row[data-i]').forEach(rw => rw.querySelectorAll('[data-k]').forEach(inp => inp.onchange = () => {
          rows[Number(rw.dataset.i)][inp.dataset.k] = ['min_days', 'max_days', 'percent'].includes(inp.dataset.k) ? Number(inp.value) : inp.value;
        }));
      };
      UI.modal({
        title: '解約違約金級距', wide: true, submitText: '儲存級距',
        body: `<div class="notice info">天數是「出發日 − 通知解約日」。出發後請把下界與上界都填 -1。
          預設值為交通部公告的國內／國外旅遊定型化契約級距。</div>
          <div style="margin-bottom:8px"><button type="button" class="btn small secondary" id="addr">＋ 新增一列</button></div>
          <div id="rl"></div>`,
        onOpen: e2 => {
          e2.querySelector('#addr').onclick = () => { rows.push({ contract_type: 'domestic', min_days: 0, max_days: 0, percent: 0, label: '' }); render(e2); };
          render(e2);
        },
        onSubmit: async () => { await PUT('/refund/rules', { rules: rows }); UI.toast('已儲存級距'); }
      });
    };
  }
});

App.page('audit', {
  title: '稽核軌跡', module: 'settings',
  sub: '誰在什麼時候做了什麼',
  help: {
    intro: '所有會改到資料的操作都留在這裡，包含「明知衝突仍強制排入派車」這種需要事後說明的動作。',
    steps: [
      '要查「這張單是誰改的」，在搜尋框輸入單號（例如 CH2608-0001）。',
      '要查「某個人做了什麼」，搜尋他的姓名，再用日期縮小範圍。',
      '追查強制排入的派車，搜尋「強制排入」就會列出所有明知衝突仍排入的紀錄。'
    ],
    notes: ['預設保留 730 天（可在系統設定調整）。這裡只能看，不能改也不能刪。']
  },
  async render(el) {
    const st = { q: '', from: '', to: '' };
    const body = document.createElement('div');
    el.innerHTML = '';
    el.appendChild(App.filterBar([
      { name: 'from', label: '起', type: 'date', value: '' },
      { name: 'to', label: '迄', type: 'date', value: '' },
      { name: 'q', label: '搜尋', placeholder: '操作內容、人員' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/audit' + App.qs(st));
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>近 500 筆</h3></div>
        ${UI.table(['時間', '人員', '操作'], rows.map(r => `<tr>
          <td class="nowrap">${UI.esc(r.created_at)}</td>
          <td>${UI.esc(r.actor_name || '—')}</td>
          <td>${UI.esc(r.action)}</td></tr>`), '沒有紀錄')}
      </div>`;
    }
    await load();
  }
});
