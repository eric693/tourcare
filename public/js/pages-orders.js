// 訂單：包車單／團體報名、旅客名冊、收款、解約退費結算

const Orders = {
  form(o) {
    const isNew = !o || !o.id;
    const p = o || { otype: 'charter', contract_type: 'domestic', status: 'inquiry', pax_adult: 1, order_date: UI.today() };
    UI.modal({
      title: isNew ? '新增訂單' : `編輯訂單 ${p.order_no}`, wide: true,
      body: `<div class="form-grid">
        ${UI.select('otype', '訂單類型', twOpts(TW.order_type), { value: p.otype })}
        ${UI.input('order_date', '接單日', { type: 'date', value: p.order_date || UI.today() })}
        ${UI.select('status', '狀態', twOpts(TW.order_status), { value: p.status })}
        ${UI.input('customer_name', '客戶名稱', { value: p.customer_name || '', required: true })}
        ${UI.input('contact', '聯絡方式', { value: p.contact || '', placeholder: '電話／LINE' })}
        ${UI.select('customer_id', '綁定客戶檔案', App.customerOptions(), { value: p.customer_id || '' })}
        ${UI.select('source', '來源渠道', [['', '未填']].concat(App.listOptions('order_sources')), { value: p.source || '' })}
        ${UI.select('product_id', '行程商品', App.productOptions(), { value: p.product_id || '' })}
        ${UI.select('tour_id', '所屬出團梯次', App.tourOptions(), { value: p.tour_id || '' })}
        ${UI.input('start_date', '出發日', { type: 'date', value: p.start_date || '', required: true })}
        ${UI.input('end_date', '結束日', { type: 'date', value: p.end_date || '' })}
        ${UI.input('pax_adult', '大人', { type: 'number', value: p.pax_adult ?? 1 })}
        ${UI.input('pax_child', '孩童', { type: 'number', value: p.pax_child || 0 })}
        ${UI.input('pax_infant', '嬰兒', { type: 'number', value: p.pax_infant || 0 })}
        ${UI.input('amount', '團費總額', { type: 'number', value: p.amount || 0 })}
        ${UI.input('deposit_due', '應收訂金', { type: 'number', value: p.deposit_due || 0 })}
        ${UI.input('deposit_due_date', '訂金到期日', { type: 'date', value: p.deposit_due_date || '' })}
        ${UI.input('balance_due_date', '尾款到期日', { type: 'date', value: p.balance_due_date || '' })}
        ${UI.select('contract_type', '適用契約', twOpts(TW.contract_type), { value: p.contract_type || 'domestic' })}
        ${UI.select('country', '目的地國家', [['', '未指定／國內']].concat(App.countryOptions()), { value: p.country || '' })}
        ${UI.textarea('note', '備註', { value: p.note || '', rows: 2 })}
      </div>
      <div class="muted" style="margin-top:8px">「適用契約」決定旅客解約時的違約金級距（國內與國外的級距不同）；
        選「國外旅遊」時，旅客名冊會多檢查護照號碼、護照效期與英文姓名。</div>`,
      onOpen: el => {
        // 選了出國的行程或梯次，契約與目的地自動切到國外 —— 忘了切的代價是退費算錯級距
        const sync = () => {
          const pid = el.querySelector('[name=product_id]').value;
          const tid = el.querySelector('[name=tour_id]').value;
          const prod = (App.opt.products || []).find(x => String(x.id) === pid);
          const tour = (App.opt.tours || []).find(x => String(x.id) === tid);
          const src = tour && (tour.is_abroad || tour.country) ? tour : prod;
          if (!src) return;
          const abroad = tour ? !!tour.is_abroad : !!(prod.region && prod.region !== '國內');
          if (abroad && el.querySelector('[name=contract_type]').value === 'domestic') {
            el.querySelector('[name=contract_type]').value = 'abroad';
          }
          if (src.country && !el.querySelector('[name=country]').value) {
            el.querySelector('[name=country]').value = src.country;
          }
        };
        el.addEventListener('change', sync);
      },
      onSubmit: async el => {
        const v = UI.formData(el);
        if (isNew) await POST('/orders', v); else await PUT('/orders/' + p.id, v);
        UI.toast('已儲存');
        await App.refreshOptions();
        App.reload();
      }
    });
  },

  // 旅客名冊
  paxDialog(orderId, pax) {
    const p = pax || {};
    UI.modal({
      title: pax ? `編輯旅客 ${pax.name}` : '新增旅客',
      wide: true,
      body: `<div class="form-grid">
        ${UI.input('name', '中文姓名', { value: p.name || '', required: true })}
        ${UI.input('name_en', '英文姓名', { value: p.name_en || '', placeholder: '出國團必填，須與護照一致' })}
        ${UI.input('id_no', '身分證字號', { value: p.id_no || '', placeholder: '國內團投保必填' })}
        ${UI.input('nationality', '國籍', { value: p.nationality || '中華民國' })}
        ${UI.input('passport_no', '護照號碼', { value: p.passport_no || '', placeholder: '出國團必填' })}
        ${UI.input('passport_expiry', '護照效期', { type: 'date', value: p.passport_expiry || '' })}
        ${UI.select('visa_status', '簽證狀態', [['', '未確認']].concat(App.listOptions('visa_statuses')), { value: p.visa_status || '' })}
        ${UI.input('birthday', '出生日期', { type: 'date', value: p.birthday || '' })}
        ${UI.select('gender', '性別', [['', '未填'], ['男', '男'], ['女', '女']], { value: p.gender || '' })}
        ${UI.select('pax_type', '身分', [['adult', '大人'], ['child', '孩童'], ['infant', '嬰兒']], { value: p.pax_type || 'adult' })}
        ${UI.input('phone', '聯絡電話', { value: p.phone || '' })}
        ${UI.input('emergency_name', '緊急聯絡人', { value: p.emergency_name || '' })}
        ${UI.input('emergency_phone', '緊急聯絡電話', { value: p.emergency_phone || '' })}
        ${UI.input('diet', '飲食需求', { value: p.diet || '', placeholder: '素食／不吃牛／過敏' })}
        ${UI.input('room_type', '房型', { value: p.room_type || '', placeholder: '雙人房／單人房差' })}
        ${UI.textarea('note', '備註', { value: p.note || '', rows: 2 })}
      </div>
      <div class="muted" style="margin-top:8px">出國團的護照效期須距回國日六個月以上（可在系統設定調整），
        不足時航空公司在櫃檯就會拒絕辦理登機。</div>`,
      onSubmit: async el => {
        const v = UI.formData(el);
        if (pax) await PUT('/pax/' + pax.id, v); else await POST(`/orders/${orderId}/pax`, v);
        UI.toast('已儲存');
        Orders.detail(orderId, true);
      }
    });
  },

  payDialog(o) {
    UI.modal({
      title: `收款　${o.order_no}`,
      body: `<div class="form-grid">
        ${UI.input('pay_date', '收款日', { type: 'date', value: UI.today() })}
        ${UI.select('kind', '款別', twOpts(TW.payment_kind), { value: 'deposit' })}
        ${UI.input('amount', '金額', { type: 'number', value: '' })}
        ${UI.select('method', '方式', App.listOptions('pay_methods'), { value: '匯款' })}
        ${UI.select('receipt_type', '憑證', twOpts(TW.receipt_type), { value: 'invoice' })}
        ${UI.input('receipt_no', '憑證號碼', { value: '' })}
        ${UI.textarea('note', '備註', { value: '', rows: 2 })}
      </div>
      <div class="muted" style="margin-top:8px">代收轉付的部分開「代收轉付收據」，服務費開統一發票；這個選擇會影響營業稅試算。</div>`,
      onSubmit: async el => {
        await POST(`/orders/${o.id}/payments`, UI.formData(el));
        UI.toast('已登錄收款');
        Orders.detail(o.id, true);
      }
    });
  },

  // 解約退費：先試算、確認後才寫回
  cancelDialog(o, received) {
    let last = null;
    UI.modal({
      title: `取消訂單　${o.order_no}`, wide: true, submitText: '確認取消並結算',
      body: `<div class="form-grid">
        ${UI.input('cancel_date', '旅客通知解約日', { type: 'date', value: UI.today() })}
        ${UI.input('non_refundable', '已支付且不可退還的費用', { type: 'number', value: '' , placeholder: '留空＝以已付供應商金額估算'})}
        ${UI.textarea('cancel_reason', '取消原因', { value: '', rows: 2, full: true })}
      </div>
      <div id="rf" style="margin-top:12px"></div>
      ${UI.checkbox('create_refund_payment', '同時登錄退款紀錄', true, { full: true })}`,
      onOpen: el => {
        const run = async () => {
          const v = UI.formData(el);
          const q = App.qs({ cancel_date: v.cancel_date, non_refundable: v.non_refundable });
          const r = await GET(`/orders/${o.id}/refund-preview${q}`);
          last = r;
          el.querySelector('#rf').innerHTML = `
            <div class="notice info">${UI.esc(r.explain)}</div>
            <div class="stat-grid">
              <div><span>團費總額</span><b>${UI.fmtMoney(r.amount)}</b></div>
              <div><span>已收金額</span><b>${UI.fmtMoney(r.received)}</b></div>
              <div><span>適用級距</span><b>${UI.esc(r.rule_label)}（${r.percent}%）</b></div>
              <div><span>級距違約金</span><b>${UI.fmtMoney(r.penalty_by_rule)}</b></div>
              <div><span>不可退費用</span><b>${UI.fmtMoney(r.non_refundable)}</b></div>
              <div><span>合計違約金</span><b>${UI.fmtMoney(r.penalty)}</b></div>
              <div><span>應退旅客</span><b class="ok">${UI.fmtMoney(r.refund)}</b></div>
              <div><span>尚須向旅客請求</span><b class="${r.claim ? 'danger' : ''}">${UI.fmtMoney(r.claim)}</b></div>
            </div>
            <div class="muted">依旅遊定型化契約，旅行業得請求違約金，另得請求已代繳規費及已支付且無法退還的費用。
            上述金額為系統試算，實際仍以雙方協議為準。</div>`;
        };
        el.addEventListener('change', run);
        run();
      },
      onSubmit: async el => {
        if (!last) return false;
        const v = UI.formData(el);
        await POST(`/orders/${o.id}/cancel`, {
          cancel_date: v.cancel_date, cancel_reason: v.cancel_reason,
          penalty_amount: last.penalty, refund_amount: last.refund,
          create_refund_payment: v.create_refund_payment
        });
        UI.toast('已取消並結算');
        App.reload();
      }
    });
  },

  // 出團資訊包與緊急聯絡卡：出發前給旅客的那一頁。
  // 可以直接列印（旅客帶著走），也可以發成 LINE 訊息。
  async infopack(orderId) {
    const p = await GET(`/orders/${orderId}/infopack`);
    const m = UI.modal({
      title: `出團資訊包　${p.order.order_no}`, wide: true, hideFooter: true,
      body: `<div class="toolbar no-print">
          <button class="btn small" id="print" type="button">🖨 列印／存成 PDF</button>
          <button class="btn small secondary" id="send" type="button">以 LINE 發送給旅客</button>
        </div>
        <div class="infopack" id="pack">
          <h2>${UI.esc(p.company.name)}　出團資訊</h2>
          <div class="muted">${UI.esc(p.order.order_no)}　${UI.esc(p.order.customer_name)}　產出於 ${UI.esc(p.generated_at)}</div>

          <div class="detail-grid">
            <div><span>行程</span>${UI.esc(p.trip.product_name || p.trip.tour_name || '—')}</div>
            <div><span>團號</span>${UI.esc(p.trip.tour_code || '—')}</div>
            <div><span>日期</span>${UI.esc(p.order.start_date)}${p.order.end_date && p.order.end_date !== p.order.start_date ? ` ~ ${UI.esc(p.order.end_date)}` : ''}</div>
            <div><span>人數</span>大人 ${p.order.pax_adult}${p.order.pax_child ? `、孩童 ${p.order.pax_child}` : ''}${p.order.pax_infant ? `、嬰兒 ${p.order.pax_infant}` : ''}</div>
            <div><span>目的地</span>${UI.esc(p.order.country || p.trip.city || '—')}</div>
            <div><span>名冊</span>已建 ${p.pax_count} 位</div>
          </div>

          <h3>上車資訊</h3>
          ${p.pickups.length ? UI.table(['時間', '地點', '車輛', '司機', '航班'],
            p.pickups.map(d => `<tr>
              <td class="nowrap">${UI.esc(d.time)}</td>
              <td>${UI.esc(d.place)}${d.to ? ` → ${UI.esc(d.to)}` : ''}${d.note ? `<div class="muted">${UI.esc(d.note)}</div>` : ''}</td>
              <td>${UI.esc(d.vehicle || '—')}</td>
              <td>${UI.esc(d.driver || '—')}${d.driver_phone ? `<div class="muted">${UI.esc(d.driver_phone)}</div>` : ''}</td>
              <td>${d.flight_no ? `${UI.esc(d.flight_no)}${d.terminal ? `<div class="muted">${UI.esc(d.terminal)}</div>` : ''}${d.meet_sign ? `<div class="muted">舉牌：${UI.esc(d.meet_sign)}</div>` : ''}` : '—'}</td>
            </tr>`)) : '<div class="notice warn">還沒有派車，上車時間與車輛資訊要等排定後才會出現。</div>'}

          <h3>緊急聯絡卡</h3>
          ${UI.table(['角色', '姓名', '電話'], p.contacts.map(c => `<tr>
            <td>${UI.esc(c.role)}</td><td>${UI.esc(c.name || '—')}${c.note ? `（${UI.esc(c.note)}）` : ''}</td>
            <td>${c.phone ? `<b>${UI.esc(c.phone)}</b>` : '<span class="muted">未設定</span>'}</td></tr>`))}
          ${p.contacts.every(c => c.phone) ? '' : '<div class="notice warn">有聯絡人沒有電話。緊急聯絡卡上打不通的號碼等於沒有，請先補齊。</div>'}

          ${p.trip.itinerary.length ? `<h3>行程摘要</h3><ol>${p.trip.itinerary.map(x => `<li>${UI.esc(x)}</li>`).join('')}</ol>` : ''}

          <h3>注意事項</h3>
          <ul>${p.notes.map(n => `<li>${UI.esc(n)}</li>`).join('') || '<li class="muted">系統設定裡還沒填注意事項</li>'}</ul>

          ${p.reminders.length ? `<h3>提醒</h3><ul>${p.reminders.map(n => `<li>${UI.esc(n)}</li>`).join('')}</ul>` : ''}
        </div>`
    });
    // 列印時只留資訊包本身：加一個 body class，CSS 把其他東西藏起來
    m.body.querySelector('#print').onclick = () => {
      document.body.classList.add('printing');
      m.body.closest('.modal-mask').classList.add('print-target');
      window.print();
      setTimeout(() => document.body.classList.remove('printing'), 500);
    };
    m.body.querySelector('#send').onclick = async () => {
      const r = await GET(`/orders/${orderId}/infopack-text`);
      UI.modal({
        title: '發送出團資訊', wide: true, submitText: '發送給旅客',
        body: `<div class="notice ${r.line_enabled ? 'info' : 'warn'}">${r.line_enabled
          ? '已設定 LINE，按發送會實際送出給綁定的客戶。'
          : '尚未設定 LINE Token，發送會走模擬模式（只留紀錄）。'}</div>
          <textarea name="text" rows="18" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;font:inherit">${UI.esc(r.text)}</textarea>`,
        onSubmit: async el2 => {
          const out = await POST(`/orders/${orderId}/send-infopack`, { text: el2.querySelector('[name=text]').value });
          UI.toast(out.status === 'sent' ? '已發送' : out.status === 'failed' ? `失敗：${out.error}` : '已記錄（模擬模式）', out.status === 'failed');
        }
      });
    };
  },

  async detail(id, reopen) {
    const d = await GET('/orders/' + id);
    const o = d.order;
    const check = await GET(`/orders/${id}/pax-check`).catch(() => ({ problems: [] }));

    const m = UI.modal({
      title: `訂單 ${o.order_no}　${o.customer_name}`, wide: true, hideFooter: true,
      body: `
        <div class="detail-grid">
          <div><span>狀態</span>${App.statusTag('order_status', o.status)}　${UI.tag(twLabel('order_type', o.otype))}</div>
          <div><span>出發／結束</span>${UI.esc(o.start_date)}${o.end_date && o.end_date !== o.start_date ? ` ~ ${UI.esc(o.end_date)}` : ''}</div>
          <div><span>人數</span>大人 ${o.pax_adult}／孩童 ${o.pax_child}／嬰兒 ${o.pax_infant}</div>
          <div><span>聯絡方式</span>${UI.esc(o.contact || '—')}</div>
          <div><span>行程</span>${UI.esc(d.product ? d.product.name : '—')}</div>
          <div><span>梯次</span>${d.tour ? `<a href="#tours?id=${d.tour.id}">${UI.esc(d.tour.tour_code)} ${UI.esc(d.tour.name)}</a>` : '—'}</div>
          <div><span>適用契約</span>${UI.esc(twLabel('contract_type', o.contract_type))}
            ${o.contract_type === 'abroad' ? UI.tag('出國', 'primary') : ''}</div>
          <div><span>目的地</span>${UI.esc(o.country || (d.product && d.product.country) || '國內')}</div>
          <div><span>來源</span>${UI.esc(o.source || '—')}</div>
        </div>

        <div class="section-title">帳務</div>
        <div class="stat-grid">
          <div><span>團費總額</span><b>${UI.fmtMoney(d.revenue)}</b></div>
          <div><span>代收轉付${d.pass_through_locked ? '（人工確認）' : '（依成本推算）'}</span><b>${UI.fmtMoney(d.pass_through)}</b></div>
          <div><span>應稅服務費</span><b>${UI.fmtMoney(d.service_revenue)}</b></div>
          <div><span>成本合計</span><b>${UI.fmtMoney(d.cost)}</b></div>
          <div><span>毛利</span><b class="${UI.moneyClass(d.gross)}">${UI.fmtMoney(d.gross)}（${UI.fmtPct(d.margin)}）</b></div>
          <div><span>已收</span><b>${UI.fmtMoney(d.received)}</b></div>
          <div><span>未收</span><b class="${d.outstanding > 0 ? 'danger' : ''}">${UI.fmtMoney(d.outstanding)}</b></div>
          <div><span>應收訂金</span><b>${UI.fmtMoney(o.deposit_due)}${o.deposit_due_date ? `<div class="muted">${UI.esc(o.deposit_due_date)} 前</div>` : ''}</b></div>
        </div>
        ${d.cost_shared ? `<div class="muted">其中 ${UI.fmtMoney(d.cost_shared)} 為分攤所屬梯次的團體成本（全團 ${d.shared_basis.total_pax} 人，本單 ${d.shared_basis.my_pax} 人）。</div>` : ''}
        ${o.status === 'cancelled' ? `<div class="notice danger">已於 ${UI.esc(o.cancel_date)} 取消：${UI.esc(o.cancel_reason || '未填原因')}。
          違約金 ${UI.fmtMoney(o.penalty_amount)}、退款 ${UI.fmtMoney(o.refund_amount)}。</div>` : ''}

        <div class="section-title">旅客名冊（${d.pax_list.length} 位）</div>
        ${check.problems && check.problems.length
          ? check.problems.map(p => `<div class="notice ${p.level === 'high' ? 'danger' : 'warn'}">${UI.esc(p.message)}</div>`).join('')
          : '<div class="notice ok">✓ 名冊資料齊全，可以投保</div>'}
        ${UI.table(o.contract_type === 'abroad'
          ? ['姓名', '身分', '護照號碼', '護照效期', '簽證', '生日', '緊急聯絡', '投保', '']
          : ['姓名', '身分', '身分證字號', '生日', '緊急聯絡', '飲食／房型', '投保', ''],
          d.pax_list.map(p => `<tr>
            <td>${UI.esc(p.name)}${p.name_en ? `<div class="muted">${UI.esc(p.name_en)}</div>` : ''}</td>
            <td>${UI.esc({ adult: '大人', child: '孩童', infant: '嬰兒' }[p.pax_type] || p.pax_type)}</td>
            ${o.contract_type === 'abroad' ? `
              <td class="${p.passport_no ? '' : 'danger'}">${UI.esc(p.passport_no || '缺')}</td>
              <td class="${p.passport_expiry ? '' : 'danger'}">${UI.esc(p.passport_expiry || '缺')}</td>
              <td>${p.visa_status ? UI.tag(p.visa_status, /已辦妥|免簽|不需要/.test(p.visa_status) ? 'ok' : 'warn') : UI.tag('未確認', 'warn')}</td>`
              : `<td>${UI.esc(p.id_no || '—')}</td>`}
            <td>${UI.esc(p.birthday || '—')}</td>
            <td>${UI.esc(p.emergency_name || '')} ${UI.esc(p.emergency_phone || '')}</td>
            ${o.contract_type === 'abroad' ? '' : `<td>${UI.esc([p.diet, p.room_type].filter(Boolean).join('／') || '—')}</td>`}
            <td>${p.insured ? UI.tag('已投保', 'ok') : UI.tag('未投保', 'warn')}</td>
            <td><button class="btn tiny secondary" data-pax="${p.id}">編輯</button>
                <button class="btn tiny danger" data-paxdel="${p.id}">刪除</button></td>
          </tr>`), '尚未建立旅客名冊')}
        <div style="margin-top:8px"><button class="btn small secondary" id="addpax">＋ 新增旅客</button>
          <a class="btn small secondary" href="/api/export/roster?order_id=${o.id}">⬇ 匯出投保名冊</a></div>

        <div class="section-title">收款紀錄</div>
        ${UI.table(['日期', '款別', '方式', '金額', '憑證', '備註', ''],
          d.payments.map(p => `<tr>
            <td>${UI.esc(p.pay_date)}</td>
            <td>${UI.esc(twLabel('payment_kind', p.kind))}</td>
            <td>${UI.esc(p.method)}</td>
            <td class="right ${p.amount < 0 ? 'danger' : ''}">${UI.fmtMoney(p.amount)}</td>
            <td>${UI.esc(twLabel('receipt_type', p.receipt_type))}${p.receipt_no ? `<div class="muted">${UI.esc(p.receipt_no)}</div>` : ''}</td>
            <td class="muted">${UI.esc(p.note || '')}</td>
            <td><button class="btn tiny danger" data-paydel="${p.id}">刪除</button></td>
          </tr>`), '尚無收款紀錄')}

        <div class="section-title">派車</div>
        ${UI.table(['出車', '單號', '車輛', '司機', '狀態'],
          d.dispatches.map(x => `<tr>
            <td class="nowrap">${UI.esc(x.start_at)}</td>
            <td><a href="#dispatches?id=${x.id}">${UI.esc(x.dispatch_no)}</a></td>
            <td>${UI.esc(x.plate || '—')}</td>
            <td>${UI.esc(x.driver_name || '—')}</td>
            <td>${App.statusTag('dispatch_status', x.status)}</td>
          </tr>`), '尚未派車')}

        <div class="section-title">成本明細</div>
        ${UI.table(['日期', '類別', '項目', '供應商', '金額', '代收轉付', '付款'],
          d.lines.map(c => `<tr>
            <td>${UI.esc(c.cost_date)}</td><td>${UI.esc(c.category)}</td><td>${UI.esc(c.title)}</td>
            <td>${UI.esc(c.vendor_name || '—')}</td>
            <td class="right">${UI.fmtMoney(c.amount)}</td>
            <td>${c.is_pass_through ? UI.tag('是', 'primary') : '—'}</td>
            <td>${c.paid ? UI.tag('已付', 'ok') : UI.tag('未付', 'warn')}</td>
          </tr>`), '尚未登錄成本')}

        <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn small" id="edit">編輯訂單</button>
          <button class="btn small secondary" id="pay">登錄收款</button>
          <button class="btn small secondary" id="trip">行程通知</button>
          <button class="btn small secondary" id="infopack">出團資訊包</button>
          ${o.status !== 'cancelled' ? '<button class="btn small danger" id="cancel">取消訂單並結算退費</button>' : ''}
        </div>`
    });

    const el = m.body;
    el.querySelector('#edit').onclick = () => { m.close(); Orders.form(o); };
    el.querySelector('#pay').onclick = () => { m.close(); Orders.payDialog(o); };
    el.querySelector('#addpax').onclick = () => { m.close(); Orders.paxDialog(o.id, null); };
    const cancelBtn = el.querySelector('#cancel');
    if (cancelBtn) cancelBtn.onclick = () => { m.close(); Orders.cancelDialog(o, d.received); };
    el.querySelector('#trip').onclick = async () => {
      const r = await GET(`/orders/${o.id}/trip-text`);
      UI.modal({
        title: '行程通知', wide: true, submitText: '發送給旅客',
        body: `<div class="notice ${r.line_enabled ? 'info' : 'warn'}">${r.line_enabled
          ? '已設定 LINE，按發送會實際送出給綁定的客戶。'
          : '尚未設定 LINE Token，發送會走模擬模式（只留紀錄）。'}</div>
          <textarea name="text" rows="16" style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;font:inherit">${UI.esc(r.text)}</textarea>`,
        onSubmit: async el2 => {
          const out = await POST(`/orders/${o.id}/notify`, { text: el2.querySelector('[name=text]').value });
          UI.toast(out.status === 'sent' ? '已發送' : out.status === 'failed' ? `失敗：${out.error}` : '已記錄（模擬模式）', out.status === 'failed');
        }
      });
    };
    el.querySelector('#infopack').onclick = () => { m.close(); Orders.infopack(o.id); };
    el.querySelectorAll('[data-pax]').forEach(b => b.onclick = () => {
      const p = d.pax_list.find(x => String(x.id) === b.dataset.pax);
      m.close(); Orders.paxDialog(o.id, p);
    });
    el.querySelectorAll('[data-paxdel]').forEach(b => b.onclick = async () => {
      if (!await UI.confirm('確定刪除這位旅客？')) return;
      await DEL('/pax/' + b.dataset.paxdel);
      m.close(); Orders.detail(o.id);
    });
    el.querySelectorAll('[data-paydel]').forEach(b => b.onclick = async () => {
      if (!await UI.confirm('確定刪除這筆收款紀錄？')) return;
      await DEL('/payments/' + b.dataset.paydel);
      m.close(); Orders.detail(o.id);
    });
  }
};

App.page('orders', {
  title: '訂單與旅客', module: 'orders',
  sub: '包車單、團體報名、旅客名冊、收款與解約退費',
  help: {
    intro: '一張訂單就是一筆生意。團體報名要選「所屬出團梯次」，系統會控管團位並把團體成本按人數分攤回來。',
    steps: [
      '「新增訂單」填客戶、出發日、人數與團費；狀態先放「詢價中」，確定成交再改「已成立」。',
      '點開訂單建立旅客名冊 —— 身分證字號與生日是投保必填，缺了會在名冊檢查提醒。',
      '收到訂金／尾款用「登錄收款」記帳；出發前用「行程通知」把車輛與司機資訊送給旅客。',
      '旅客要解約時按「取消訂單並結算退費」，系統依契約級距算出違約金與應退金額。'
    ],
    notes: [
      '出發日與結束日過了，狀態會每天自動往前推進（已成立→出團中→已完成），不必人工點。',
      '已有收款紀錄的訂單不能直接刪除，只能走取消流程，帳才留得住。'
    ]
  },
  async render(el) {
    const st = {
      from: App.pageQuery.get('from') || '', to: App.pageQuery.get('to') || '',
      status: App.pageQuery.get('status') || '', otype: '', q: '', unpaid: '', undispatched: '',
      contract_type: '', country: ''
    };
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 新增訂單</button><span class="spacer"></span>`;
    bar.appendChild(App.exportBtn('orders', () => ({ from: st.from || UI.addDays(UI.today(), -90), to: st.to || UI.addDays(UI.today(), 90) }), '⬇ 匯出訂單損益'));

    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'status', label: '狀態', type: 'select', value: st.status, options: [['', '全部狀態']].concat(twOpts(TW.order_status)) },
      { name: 'otype', label: '類型', type: 'select', value: '', options: [['', '全部類型']].concat(twOpts(TW.order_type)) },
      { name: 'contract_type', label: '國內外', type: 'select', value: '', options: [['', '全部'], ['domestic', '國內旅遊'], ['abroad', '國外旅遊']] },
      { name: 'country', label: '目的地', type: 'select', value: '', options: App.countryOptions('全部目的地') },
      { name: 'from', label: '出發日起', type: 'date', value: st.from },
      { name: 'to', label: '出發日迄', type: 'date', value: st.to },
      { name: 'unpaid', label: '款項', type: 'select', value: '', options: [['', '全部'], ['1', '只看未收齊']] },
      { name: 'undispatched', label: '派車', type: 'select', value: '', options: [['', '全部'], ['1', '只看未派車']] },
      { name: 'q', label: '搜尋', placeholder: '單號、客戶、電話、目的地' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);
    bar.querySelector('#add').onclick = () => Orders.form(null);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/orders' + App.qs(st));
      const sum = k => rows.reduce((s, r) => s + r[k], 0);
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>共 ${rows.length} 張</h3>
          <span class="badge">團費 ${UI.fmtMoney(sum('amount'))}</span>
          <span class="badge ${sum('outstanding') > 0 ? 'warn' : 'ok'}">未收 ${UI.fmtMoney(sum('outstanding'))}</span></div>
        ${UI.table(['出發日', '單號', '客戶', '類型', '人數', '團費', '已收', '未收', '名冊', '派車', '狀態'],
          rows.map(r => {
            const pax = r.pax_adult + r.pax_child + r.pax_infant;
            return `<tr data-id="${r.id}" style="cursor:pointer">
              <td class="nowrap"><strong>${UI.esc(r.start_date)}</strong>${r.end_date && r.end_date !== r.start_date ? `<div class="muted">至 ${UI.esc(r.end_date)}</div>` : ''}</td>
              <td>${UI.esc(r.order_no)}</td>
              <td>${UI.esc(r.customer_name)}<div class="muted">${UI.esc(r.contact || '')}</div></td>
              <td>${UI.tag(twLabel('order_type', r.otype))}${r.contract_type === 'abroad' ? UI.tag(r.country || '出國', 'primary') : ''}
                ${r.tour_code ? `<div class="muted">${UI.esc(r.tour_code)}</div>` : ''}</td>
              <td>${pax}</td>
              <td class="right">${UI.fmtMoney(r.amount)}</td>
              <td class="right">${UI.fmtMoney(r.received)}</td>
              <td class="right ${r.outstanding > 0 ? 'danger' : ''}">${UI.fmtMoney(r.outstanding)}</td>
              <td>${r.pax_listed >= pax ? UI.tag('齊', 'ok') : UI.tag(`${r.pax_listed}/${pax}`, 'warn')}</td>
              <td>${r.dispatch_count ? UI.tag(r.dispatch_count + ' 趟', 'ok')
                : (['confirmed', 'ongoing'].includes(r.status) ? UI.tag('未派', 'danger') : '—')}</td>
              <td>${App.statusTag('order_status', r.status)}</td>
            </tr>`;
          }), '沒有符合條件的訂單')}
      </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => Orders.detail(tr.dataset.id));
    }

    await load();
    const openId = App.pageQuery.get('id');
    if (openId) Orders.detail(openId);
  }
});

App.page('issues', {
  title: '異常與客訴', module: 'issues',
  sub: '車輛故障、客訴、供應商問題、行程異動',
  help: {
    intro: '把出過的狀況記下來，才知道哪一台車、哪一位司機、哪一家供應商一直在出問題。處理費用會計入當月損益。',
    steps: ['發生狀況先開一筆，狀態放「待處理」。', '處理中補上經過與花費。', '結案時填處理結果，狀態改「已結案」。']
  },
  async render(el) {
    const st = { status: '', category: '', severity: '', q: '' };
    const body = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'toolbar';
    bar.innerHTML = `<button class="btn small" id="add">＋ 記錄異常</button>`;
    el.innerHTML = '';
    el.appendChild(bar);
    el.appendChild(App.filterBar([
      { name: 'status', label: '狀態', type: 'select', value: '', options: [['', '全部']].concat(twOpts(TW.issue_status)) },
      { name: 'category', label: '類別', type: 'select', value: '', options: App.listOptions('issue_categories', '全部類別') },
      { name: 'severity', label: '嚴重度', type: 'select', value: '', options: [['', '全部']].concat(twOpts(TW.severity)) },
      { name: 'q', label: '搜尋', placeholder: '標題、內容' }
    ], v => { Object.assign(st, v); load(); }));
    el.appendChild(body);

    const form = i => {
      const p = i || { issue_date: UI.today(), severity: 'normal', status: 'open' };
      UI.modal({
        title: i ? `異常 ${i.issue_no}` : '記錄異常', wide: true,
        body: `<div class="form-grid">
          ${UI.input('issue_date', '發生日', { type: 'date', value: p.issue_date })}
          ${UI.select('category', '類別', App.listOptions('issue_categories'), { value: p.category || '其他' })}
          ${UI.select('severity', '嚴重度', twOpts(TW.severity), { value: p.severity })}
          ${UI.select('status', '狀態', twOpts(TW.issue_status), { value: p.status })}
          ${UI.select('handler_id', '負責人', App.staffOptions(), { value: p.handler_id || '' })}
          ${UI.input('cost', '處理花費', { type: 'number', value: p.cost || 0 })}
          ${UI.input('title', '標題', { value: p.title || '', required: true, full: true })}
          ${UI.textarea('detail', '狀況說明', { value: p.detail || '', rows: 3 })}
          ${UI.textarea('resolution', '處理結果', { value: p.resolution || '', rows: 3 })}
        </div>`,
        onSubmit: async el2 => {
          const v = UI.formData(el2);
          if (i) await PUT('/issues/' + i.id, v); else await POST('/issues', v);
          UI.toast('已儲存'); load();
        }
      });
    };
    bar.querySelector('#add').onclick = () => form(null);

    async function load() {
      body.innerHTML = '<div class="empty">載入中...</div>';
      const rows = await GET('/issues' + App.qs(st));
      body.innerHTML = `<div class="card">
        <div class="card-head"><h3>共 ${rows.length} 件</h3>
          <span class="badge danger">待處理 ${rows.filter(r => r.status === 'open').length}</span>
          <span class="badge">花費合計 ${UI.fmtMoney(rows.reduce((s, r) => s + r.cost, 0))}</span></div>
        ${UI.table(['日期', '單號', '類別', '嚴重度', '標題', '關聯', '負責人', '花費', '狀態'],
          rows.map(r => `<tr data-id="${r.id}" style="cursor:pointer">
            <td>${UI.esc(r.issue_date)}</td>
            <td>${UI.esc(r.issue_no)}</td>
            <td>${UI.tag(r.category)}</td>
            <td>${App.statusTag('severity', r.severity)}</td>
            <td>${UI.esc(r.title)}</td>
            <td class="muted">${UI.esc(r.order_no || r.dispatch_no || '—')}</td>
            <td>${UI.esc(r.handler_name || '—')}</td>
            <td class="right">${UI.fmtMoney(r.cost)}</td>
            <td>${App.statusTag('issue_status', r.status)}</td>
          </tr>`), '目前沒有異常紀錄')}
      </div>`;
      body.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = () => form(rows.find(r => String(r.id) === tr.dataset.id)));
    }
    await load();
  }
});
