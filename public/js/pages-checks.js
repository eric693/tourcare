// 交車／還車驗車紀錄：車況、里程、油量、照片與簽收
//
// 這個畫面的成敗只有一件事：現場願不願意做。所以拍照走手機相機、簽名直接用手指畫，
// 表單能自動帶的都自動帶（里程、地點、時間），要打的字愈少愈好。

const CHECK_ITEMS = ['行照', '保險卡', '備胎', '千斤頂', '滅火器', '行車紀錄器',
  '充電線', '雨傘', '面紙', '嘔吐袋', '兒童安全座椅'];

const Checks = {
  // 手機相機拍出來的照片動輒 4~8MB，原檔上傳在現場的網路下常常傳不完。
  // 長邊壓到 1600px、JPEG 品質 0.75，車損細節看得清楚，檔案大約 300KB。
  compress(file, maxDim = 1600, quality = 0.75) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * scale);
        cv.height = Math.round(img.height * scale);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        resolve(cv.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('這個檔案不是圖片')); };
      img.src = url;
    });
  },

  // 派車單明細裡的驗車紀錄清單
  async renderList(box, d) {
    if (!box) return;
    let rows = [];
    try { rows = await GET('/vehicle-checks' + App.qs({ dispatch_id: d.id })); }
    catch (e) { box.innerHTML = `<div class="notice warn">${UI.esc(e.message)}</div>`; return; }
    const hasIn = rows.some(r => r.kind === 'in');
    box.innerHTML = (rows.length ? UI.table(['類別', '時間', '里程', '油量', '車況', '照片', '簽收', ''],
      rows.map(r => `<tr>
        <td>${r.kind === 'in' ? UI.tag('還車', 'ok') : UI.tag('交車', 'primary')}</td>
        <td class="nowrap">${UI.esc(r.check_at)}</td>
        <td class="right">${UI.fmtNum(r.odo)} km</td>
        <td>${r.fuel_level}%</td>
        <td>${r.damage ? UI.tag('有車損', 'danger') : UI.esc(r.cleanliness || '正常')}</td>
        <td>${r.photo_count ? r.photo_count + ' 張' : '<span class="muted">未拍照</span>'}</td>
        <td>${r.signed ? UI.tag('已簽收', 'ok') : UI.tag('未簽', 'warn')}</td>
        <td><button class="btn tiny secondary" data-view="${r.id}">開啟</button></td>
      </tr>`))
      : '<div class="notice warn">這張派車單還沒有驗車紀錄。交車與還車各留一份，車損與里程之後才有憑據。</div>')
      + (rows.length && !hasIn && d.status === 'done'
        ? '<div class="notice warn">已完成出車但沒有還車紀錄，車況與里程沒有人簽收。</div>' : '');
    box.querySelectorAll('[data-view]').forEach(b => b.onclick = () => Checks.view(b.dataset.view));
  },

  // 驗車表單。新增與修改共用同一份欄位定義 —— 現場常常先存檔再回頭補里程或車損，
  // 兩邊欄位若不一樣，補的時候就會發現有些東西改不到。
  //   form(dispatch, kind)      新增（存檔後直接接著開照片與簽名）
  //   form(null, null, check)   修改既有的一筆
  form(d, kind, cur) {
    const edit = !!cur;
    const now = UI.toLocalInput(new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
    const isIn = edit ? cur.kind === 'in' : kind === 'in';
    const v0 = cur || {};
    UI.modal({
      title: `${edit ? '修改' : ''}${isIn ? '還車' : '交車'}驗車　${(cur && cur.dispatch_no) || (d && d.dispatch_no) || ''}`,
      wide: true, submitText: edit ? '儲存修改' : '儲存並拍照',
      body: `<div class="notice info">
          ${isIn ? '收車後檢查：里程、油量、有沒有新的車損，並請司機或旅客簽收。'
                 : '出車前檢查：把車現在的樣子拍下來，之後才說得清楚哪些刮痕本來就有。'}
        </div>
        <div class="form-grid">
          ${UI.input('check_at', '檢查時間', { type: 'datetime-local', value: edit ? UI.toLocalInput(v0.check_at) : now })}
          ${UI.input('place', '地點', { value: edit ? v0.place : (isIn ? (d.place_to || '') : (d.place_from || '')) })}
          ${UI.input('odo', '里程（km）', { type: 'number', value: edit ? v0.odo : (isIn ? (d.odo_end || '') : (d.odo_start || '')) })}
          ${UI.input('fuel_level', '油量（%）', { type: 'number', value: edit ? v0.fuel_level : 100 })}
          ${UI.select('cleanliness', '車內清潔', ['良好', '正常', '需清潔'], { value: v0.cleanliness || '正常', plain: true })}
          ${UI.input('signer_name', '簽收人', { value: edit ? v0.signer_name : (d.driver_name || '') })}
          ${UI.checkList('items', '隨車配件清點', CHECK_ITEMS, { value: v0.items || '', hint: '勾起來的表示現場確認過在車上' })}
          ${UI.textarea('damage', '車損描述（沒有就留空）', { rows: 2, value: v0.damage || '', placeholder: '例：左前保桿新增一道約 10 公分刮痕' })}
          ${UI.textarea('note', '備註', { rows: 2, value: v0.note || '' })}
        </div>`,
      onSubmit: async (el, close) => {
        const v = UI.formData(el);
        const payload = { ...v, check_at: String(v.check_at || '').replace('T', ' ') };
        if (edit) {
          await PUT('/vehicle-checks/' + cur.id, payload);
          UI.toast('已儲存');
          close();
          App.reload();
          return;
        }
        const r = await POST('/vehicle-checks', {
          ...payload, dispatch_id: d.id, vehicle_id: d.vehicle_id, kind: isIn ? 'in' : 'out'
        });
        UI.toast('已建立驗車紀錄');
        close();
        Checks.media(r.id);
      }
    });
  },

  // 照片與簽名。分成兩步是刻意的：先把資料存下來，
  // 拍照傳到一半失敗時，至少里程與車損還在。
  async media(checkId) {
    const c = await GET('/vehicle-checks/' + checkId);
    const m = UI.modal({
      title: `車況照片與簽收　${twLabel('check_kind', c.kind)}`, wide: true, hideFooter: true,
      body: `<div class="notice info">照片會自動壓縮後上傳（長邊 1600px）。建議至少四張：車頭、車尾、左右兩側；有車損再單獨拍一張近照。</div>
        <div class="upload-row">
          <label class="btn small">📷 拍照或選擇照片
            <input type="file" accept="image/*" capture="environment" multiple hidden id="pick"></label>
          <span class="muted" id="up-state"></span>
        </div>
        <div class="photo-grid" id="grid"></div>
        <div class="section-title">簽收</div>
        <div class="muted">請司機或旅客在框內簽名，代表已確認上述車況與里程。</div>
        <canvas id="sig" width="600" height="200" style="width:100%;max-width:600px;height:200px;border:1px dashed var(--border);border-radius:8px;touch-action:none;background:#fff"></canvas>
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn small secondary" id="sig-clear" type="button">清除簽名</button>
          <button class="btn small" id="sig-save" type="button">儲存簽名</button>
          <span class="spacer"></span>
          <button class="btn small secondary" id="done" type="button">完成</button>
        </div>`
    });
    const el = m.body;
    const state = el.querySelector('#up-state');

    const drawGrid = async () => {
      const cur = await GET('/vehicle-checks/' + checkId);
      const photos = cur.photos.filter(p => p.ptype === 'photo');
      const sig = cur.photos.find(p => p.ptype === 'signature');
      el.querySelector('#grid').innerHTML = photos.length
        ? photos.map(p => `<figure><img src="/api/check-photos/${p.id}" alt="車況照片">
            <button class="del" data-del="${p.id}" type="button" title="刪除">×</button></figure>`).join('')
        : '<div class="muted">還沒有照片</div>';
      el.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        if (!await UI.confirm('確定刪除這張照片？')) return;
        await DEL('/check-photos/' + b.dataset.del);
        drawGrid();
      });
      state.textContent = `已上傳 ${photos.length} 張${sig ? '，已簽收' : '，尚未簽收'}`;
    };

    el.querySelector('#pick').onchange = async e => {
      const files = [...e.target.files];
      e.target.value = '';
      for (let i = 0; i < files.length; i++) {
        state.textContent = `上傳中 ${i + 1}/${files.length}…`;
        try {
          const data = await Checks.compress(files[i]);
          await POST(`/vehicle-checks/${checkId}/photos`, { data, ptype: 'photo' });
        } catch (err) { UI.err(err); }
      }
      drawGrid();
    };

    // 簽名板：滑鼠與手指同一套 pointer 事件，不必分兩種寫法
    const cv = el.querySelector('#sig');
    const ctx = cv.getContext('2d');
    ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
    let drawing = false, dirty = false;
    const pos = ev => {
      const r = cv.getBoundingClientRect();
      return [(ev.clientX - r.left) * cv.width / r.width, (ev.clientY - r.top) * cv.height / r.height];
    };
    cv.addEventListener('pointerdown', ev => {
      drawing = true; dirty = true; cv.setPointerCapture(ev.pointerId);
      ctx.beginPath(); ctx.moveTo(...pos(ev));
    });
    cv.addEventListener('pointermove', ev => { if (drawing) { ctx.lineTo(...pos(ev)); ctx.stroke(); } });
    cv.addEventListener('pointerup', () => { drawing = false; });
    el.querySelector('#sig-clear').onclick = () => { ctx.clearRect(0, 0, cv.width, cv.height); dirty = false; };
    el.querySelector('#sig-save').onclick = async () => {
      if (!dirty) return UI.err(new Error('請先簽名'));
      // 簽名畫在透明底上，PNG 直接存會是白字看不見，先鋪一層白底
      const out = document.createElement('canvas');
      out.width = cv.width; out.height = cv.height;
      const o = out.getContext('2d');
      o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height);
      o.drawImage(cv, 0, 0);
      await POST(`/vehicle-checks/${checkId}/photos`, { data: out.toDataURL('image/png'), ptype: 'signature' });
      UI.toast('簽名已儲存');
      drawGrid();
    };
    el.querySelector('#done').onclick = () => { m.close(); App.reload(); };
    drawGrid();
  },

  async view(checkId) {
    const c = await GET('/vehicle-checks/' + checkId);
    const photos = c.photos.filter(p => p.ptype === 'photo');
    const sig = c.photos.find(p => p.ptype === 'signature');
    const m = UI.modal({
      title: `驗車紀錄　${twLabel('check_kind', c.kind)}`, wide: true, hideFooter: true,
      body: `<div class="detail-grid">
          <div><span>派車單</span>${UI.esc(c.dispatch_no || '—')}</div>
          <div><span>車輛</span>${UI.esc(c.plate || '—')}</div>
          <div><span>時間</span>${UI.esc(c.check_at)}</div>
          <div><span>地點</span>${UI.esc(c.place || '—')}</div>
          <div><span>里程</span>${UI.fmtNum(c.odo)} km</div>
          <div><span>油量</span>${c.fuel_level}%</div>
          <div><span>車內清潔</span>${UI.esc(c.cleanliness || '—')}</div>
          <div><span>配件清點</span>${UI.esc(c.items || '未清點')}</div>
          <div><span>檢查人</span>${UI.esc(c.checker_name || '—')}</div>
          <div><span>簽收人</span>${UI.esc(c.signer_name || '—')}</div>
        </div>
        ${c.damage ? `<div class="notice danger"><b>車損</b>　${UI.esc(c.damage)}</div>` : '<div class="notice ok">✓ 未登記車損</div>'}
        ${c.note ? `<div class="notice info">${UI.esc(c.note)}</div>` : ''}
        <div class="section-title">車況照片（${photos.length} 張）</div>
        <div class="photo-grid">${photos.length
          ? photos.map(p => `<figure><a href="/api/check-photos/${p.id}" target="_blank" rel="noopener">
              <img src="/api/check-photos/${p.id}" alt="車況照片"></a></figure>`).join('')
          : '<div class="muted">沒有照片</div>'}</div>
        <div class="section-title">簽收</div>
        ${sig ? `<img src="/api/check-photos/${sig.id}" alt="簽名" style="max-width:320px;border:1px solid var(--border);border-radius:8px">`
              : '<div class="notice warn">尚未簽收</div>'}
        <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn small" id="edit" type="button">編輯內容</button>
          <button class="btn small secondary" id="media" type="button">補拍照片／簽名</button>
          <button class="btn small danger" id="del" type="button">刪除這筆紀錄</button>
        </div>`
    });
    m.body.querySelector('#edit').onclick = () => { m.close(); Checks.form(null, null, c); };
    m.body.querySelector('#media').onclick = () => { m.close(); Checks.media(c.id); };
    m.body.querySelector('#del').onclick = async () => {
      if (!await UI.confirm('刪除後照片與簽名一併移除，確定嗎？')) return;
      await DEL('/vehicle-checks/' + c.id);
      UI.toast('已刪除'); m.close(); App.reload();
    };
  }
};
