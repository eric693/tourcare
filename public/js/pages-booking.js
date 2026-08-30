// 線上預訂收件匣：官網送進來的詢價，確認後轉成訂單

const Booking = {
  async detail(id) {
    const b = await GET('/bookings/' + id);
    const q = b.quote;
    const m = UI.modal({
      title: `線上預訂 ${b.booking_no}`, wide: true, hideFooter: true,
      body: `
        <div class="detail-grid">
          <div><span>狀態</span>${App.statusTag('booking_status', b.status)}</div>
          <div><span>送出時間</span>${UI.esc(b.created_at)}</div>
          <div><span>類別</span>${UI.esc(twLabel('booking_type', b.btype))}</div>
          <div><span>姓名</span>${UI.esc(b.name)}</div>
          <div><span>電話</span>${UI.esc(b.phone || '—')}</div>
          <div><span>Email</span>${UI.esc(b.email || '—')}</div>
          <div><span>LINE</span>${UI.esc(b.line_id || '—')}</div>
          <div><span>日期</span>${UI.esc(b.start_date)}${b.end_date && b.end_date !== b.start_date ? ` ~ ${UI.esc(b.end_date)}` : ''}（${b.days} 天）</div>
          <div><span>人數</span>大人 ${b.pax_adult}${b.pax_child ? `、孩童 ${b.pax_child}` : ''}${b.pax_infant ? `、嬰兒 ${b.pax_infant}` : ''}</div>
          <div><span>行李</span>${b.luggage || 0} 件</div>
          <div><span>行程</span>${UI.esc(b.product_name || b.tour_code || '未指定')}</div>
          <div><span>航班</span>${UI.esc(b.flight_no || '—')}</div>
          <div><span>上車點</span>${UI.esc(b.pickup_point || '—')}</div>
          <div><span>下車點</span>${UI.esc(b.dropoff_point || '—')}</div>
          <div><span>系統試算</span><b>${UI.fmtMoney(b.quote_amount)}</b></div>
          <div><span>已轉訂單</span>${b.order_no ? `<a href="#orders?id=${b.order_id}">${UI.esc(b.order_no)}</a>` : '尚未'}</div>
        </div>
        ${b.note ? `<div class="notice info"><b>客戶送出時填的備註</b>　${UI.esc(b.note)}</div>` : ''}
        ${b.staff_note ? `<div class="notice warn"><b>內部備註</b>　${UI.esc(b.staff_note)}</div>` : ''}
        ${b.reject_reason ? `<div class="notice warn"><b>婉拒原因</b>　${UI.esc(b.reject_reason)}</div>` : ''}

        <div class="section-title">客人送出時看到的報價</div>
        ${q && q.lines ? UI.table(['項目', '金額'],
          q.lines.map(l => `<tr><td>${UI.esc(l.label)}${l.note ? `<div class="muted">${UI.esc(l.note)}</div>` : ''}</td>
            <td class="right">${UI.fmtMoney(l.amount)}</td></tr>`)
          .concat(`<tr><td><b>合計</b></td><td class="right"><b>${UI.fmtMoney(q.total)}</b></td></tr>`))
          : '<div class="muted">沒有留存試算明細</div>'}
        <div class="muted">這是送出當下的系統試算，不是承諾價。轉訂單時可以改成實際報價。</div>

        <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">
          ${b.order_id ? '' : '<button class="btn small" id="convert">轉為訂單</button>'}
          <button class="btn small secondary" id="contacted">標記已聯繫</button>
          <button class="btn small secondary" id="note">編輯內部備註</button>
          <button class="btn small secondary" id="reject">婉拒／無效</button>
          ${b.phone ? `<a class="btn small secondary" href="tel:${UI.esc(b.phone)}">撥打 ${UI.esc(b.phone)}</a>` : ''}
        </div>`
    });
    const el = m.body;
    if (!b.order_id) el.querySelector('#convert').onclick = () => { m.close(); Booking.convert(b); };
    el.querySelector('#contacted').onclick = async () => {
      await PUT('/bookings/' + b.id, { status: 'contacted' });
      UI.toast('已標記為已聯繫'); m.close(); App.reload();
    };
    // 客人送出的備註不開放修改：那是「他當初寫了什麼」的憑據。
    // 內勤聯繫過程要記的事寫在內部備註，兩者分開存。
    el.querySelector('#note').onclick = () => {
      m.close();
      UI.modal({
        title: `內部備註　${b.booking_no}`, submitText: '儲存備註',
        body: `<div class="notice info">客人自己填的備註不會被蓋掉，這裡記的是聯繫過程：打過幾次電話、報了什麼價、談到哪裡。</div>
          <div class="form-grid">${UI.textarea('staff_note', '內部備註', { rows: 4, value: b.staff_note || '' })}</div>`,
        onSubmit: async el2 => {
          await PUT('/bookings/' + b.id, { staff_note: UI.formData(el2).staff_note });
          UI.toast('已儲存'); App.reload();
        }
      });
    };
    el.querySelector('#reject').onclick = () => {
      m.close();
      UI.modal({
        title: '婉拒這筆預訂', submitText: '確定婉拒',
        body: `<div class="form-grid">${UI.textarea('reject_reason', '原因（會留在紀錄上）', { rows: 2, placeholder: '例：該日車輛已滿／重複送單／聯絡不到人' })}</div>`,
        onSubmit: async el2 => {
          await PUT('/bookings/' + b.id, { status: 'rejected', reject_reason: UI.formData(el2).reject_reason });
          UI.toast('已婉拒'); App.reload();
        }
      });
    };
  },

  // 轉訂單。預設落在「詢價中」——線上送進來的還沒收訂金，
  // 直接算成已成立會讓業績與團位都失真。
  convert(b) {
    UI.modal({
      title: `轉為訂單　${b.booking_no}`, wide: true, submitText: '建立訂單',
      body: `<div class="notice info">會依這筆預訂建立一張訂單（來源記為「官網」），並自動把客戶加進客戶名單。
          航班、上下車點與行李件數會寫進訂單備註，排派車時看得到。</div>
        <div class="form-grid">
          ${UI.input('amount', '成交金額', { type: 'number', value: b.quote_amount })}
          ${UI.select('status', '訂單狀態', [['inquiry', '詢價中（尚未收訂）'], ['confirmed', '已成立']], { value: 'inquiry', plain: true })}
        </div>`,
      onSubmit: async el => {
        const v = UI.formData(el);
        const r = await POST(`/bookings/${b.id}/convert`, { amount: v.amount, status: v.status });
        UI.toast(`已建立訂單 ${r.order.order_no}`);
        location.hash = `orders?id=${r.order.id}`;
      }
    });
  }
};

App.page('bookings', {
  title: '線上預訂', module: 'bookings',
  sub: '官網送進來的詢價與預訂，確認過再轉成訂單',
  help: {
    intro: '官網 /book.html 送出的預訂會先落在這裡，不直接變成訂單 —— 網路上什麼都收得到，讓亂填與重複送單直接進訂單表，業績與應收帳款會失真。',
    steps: [
      '新進來的預訂是「待處理」。先看日期、人數與試算金額，判斷排不排得出車。',
      '聯絡客人確認後按「標記已聯繫」；談定就按「轉為訂單」，金額可改成實際報價。',
      '重複送單、聯絡不到、日期排不出來的，按「婉拒／無效」並寫下原因。',
      '聯繫過程記在「內部備註」——客人自己填的備註不會被蓋掉，那是他當初送出什麼的憑據。'
    ],
    notes: [
      '客人看到的金額是伺服器算的試算價，不是承諾價；轉訂單時以實際報價為準。',
      '轉出來的訂單預設是「詢價中」，收到訂金後再改成已成立，業績才算得準。',
      '線上預訂的開關、每車人數、標準車資都在系統設定裡調。'
    ]
  },
  async render(el) {
    const st = { status: App.pageQuery.get('status') || '', btype: '', from: '', to: '', q: '' };
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<a class="btn small secondary" href="/book.html" target="_blank" rel="noopener">開啟官網預訂頁</a><span class="spacer"></span>`;
    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'status', label: '狀態', type: 'select', value: st.status, options: [['', '全部狀態']].concat(twOpts(TW.booking_status)) },
      { name: 'btype', label: '類別', type: 'select', value: '', options: [['', '全部類別']].concat(twOpts(TW.booking_type)) },
      { name: 'from', label: '出發起', type: 'date', value: '' },
      { name: 'to', label: '出發迄', type: 'date', value: '' },
      { name: 'q', label: '搜尋', placeholder: '單號、姓名、電話、Email、航班、備註' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/bookings' + App.qs(st));
      const fresh = rows.filter(r => r.status === 'new').length;
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>共 ${rows.length} 筆${fresh ? `　<span class="badge danger">${fresh} 筆待處理</span>` : ''}</h3></div>
        ${UI.table(['送出時間', '單號', '客人', '聯絡方式', '類別', '出發日', '人數', '試算金額', '狀態'],
          rows.map(r => `<tr data-id="${r.id}" style="cursor:pointer">
            <td class="nowrap">${UI.esc(r.created_at)}</td>
            <td>${UI.esc(r.booking_no)}</td>
            <td>${UI.esc(r.name)}</td>
            <td>${UI.esc(r.phone || r.email || r.line_id || '—')}
              ${r.staff_note ? `<div class="muted">📝 ${UI.esc(r.staff_note.slice(0, 20))}${r.staff_note.length > 20 ? '…' : ''}</div>` : ''}</td>
            <td>${UI.tag(twLabel('booking_type', r.btype))}<div class="muted">${UI.esc(r.product_name || r.tour_code || '')}</div></td>
            <td class="nowrap">${UI.esc(r.start_date)}<div class="muted">${r.days} 天</div></td>
            <td>${r.pax_adult + r.pax_child + r.pax_infant}</td>
            <td class="right">${UI.fmtMoney(r.quote_amount)}</td>
            <td>${App.statusTag('booking_status', r.status)}
              ${r.order_no ? `<div class="muted">${UI.esc(r.order_no)}</div>` : ''}</td>
          </tr>`), '目前沒有線上預訂')}
      </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => Booking.detail(tr.dataset.id));
    }
    await load();
    const openId = App.pageQuery.get('id');
    if (openId) Booking.detail(openId);
  }
});
