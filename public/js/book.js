// 官網線上預訂頁
//
// 這一頁的重點只有一件事：客人在按下送出之前，就知道要付多少錢、這些錢是怎麼來的。
// 所以金額不是最後才算，而是任何一格改動就重算一次；而且是伺服器算的 ——
// 前端算出來的價格既守不住（改個數字就能改價），也遲早會跟後台的算法分岔。

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => 'NT$ ' + Math.round(Number(n) || 0).toLocaleString('zh-TW');

let CFG = null;
let btype = 'charter';
let quoteTimer = null;
let sending = false;

async function api(path, body) {
  const res = await fetch('/api' + path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '連線失敗，請稍後再試');
  return data;
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function contactHtml() {
  const bits = [];
  if (CFG.phone) bits.push(`電話 <a href="tel:${esc(CFG.phone)}">${esc(CFG.phone)}</a>`);
  if (CFG.hotline && CFG.hotline !== CFG.phone) bits.push(`24 小時專線 ${esc(CFG.hotline)}`);
  if (CFG.line) bits.push(`LINE ${esc(CFG.line)}`);
  return bits.join('　');
}

// ---- 類型切換：不同服務要問的東西不一樣，問不到的就不要放在畫面上 ----
function applyType() {
  document.querySelectorAll('.type').forEach(b => b.classList.toggle('on', b.dataset.t === btype));
  $('card-flight').style.display = btype === 'transfer' ? '' : 'none';
  $('wrap-tour').style.display = btype === 'tour' ? '' : 'none';
  $('wrap-product').style.display = btype === 'tour' ? 'none' : '';
  // 接送機與團體報名都是單日／固定日期，結束日只有包車才問
  $('wrap-end').style.display = btype === 'charter' ? '' : 'none';
  $('contact-step').textContent = (btype === 'transfer' ? '4' : '3') + '. 怎麼聯絡您';
  $('step2-hint').textContent = btype === 'tour'
    ? '選擇梯次後，報價會依該梯次公告的每人團費計算。'
    : btype === 'transfer' ? '接送機以趟次計價，依人數與行李決定車輛大小。'
    : '指定行程後，報價會依該行程的價格計算；不指定就用標準車資。';
  $('basis-hint').textContent = btype === 'tour'
    ? '團體行程以人數計價。' : `依人數自動計算車輛數（每車最多 ${CFG.pax_per_car} 位）。`;
  refreshQuote();
}

function readForm() {
  const v = {};
  ['product_id', 'tour_id', 'start_date', 'end_date', 'pax_adult', 'pax_child', 'pax_infant',
    'luggage', 'flight_no', 'pickup_point', 'dropoff_point', 'name', 'phone', 'email', 'line_id',
    'note', 'website', 'round_trip'].forEach(k => { const el = $(k); if (el) v[k] = el.value.trim(); });
  v.btype = btype;
  if (btype !== 'charter') v.end_date = v.start_date;
  if (btype !== 'tour') v.tour_id = '';
  if (btype === 'tour') v.product_id = '';
  return v;
}

// ---- 即時試算 ----
async function refreshQuote() {
  clearTimeout(quoteTimer);
  quoteTimer = setTimeout(async () => {
    const v = readForm();
    if (!v.start_date) { $('lines').innerHTML = '<div class="quote-note">選好日期與人數就會出現報價。</div>'; $('total').textContent = '—'; return; }
    try {
      const q = await api('/public/booking/quote', v);
      $('lines').innerHTML = q.lines.length
        ? q.lines.map(l => `<div class="quote-line"><span>${esc(l.label)}${l.note ? `<br><span class="quote-note">${esc(l.note)}</span>` : ''}</span><span>${money(l.amount)}</span></div>`).join('')
        : '<div class="quote-note">這個組合需要專人報價，送出後我們會與您確認。</div>';
      $('total').textContent = money(q.total);
      $('notice').textContent = q.notice || '';
    } catch (e) {
      $('lines').innerHTML = `<div class="quote-note">${esc(e.message)}</div>`;
      $('total').textContent = '—';
    }
  }, 250);
}

function showMsg(text, ok) {
  const m = $('msg');
  m.textContent = text;
  m.className = 'msg show ' + (ok ? 'ok' : 'err');
}

async function submit() {
  if (sending) return;
  const v = readForm();
  // 必填的兩件事在前端先擋一次：不是為了安全（伺服器一樣會擋），
  // 是為了讓錯誤訊息就出現在按鈕旁邊，而不是等一次來回。
  if (!v.name) return showMsg('請留下您的稱呼');
  if (!v.phone && !v.email && !v.line_id) return showMsg('請至少留下一種聯絡方式');
  if (!v.start_date) return showMsg('請選擇出發日期');
  sending = true;
  $('submit').disabled = true;
  $('submit').textContent = '送出中…';
  try {
    const r = await api('/public/booking/request', v);
    $('app').style.display = 'none';
    $('done').style.display = '';
    $('done-no').textContent = r.booking_no ? `預訂編號　${r.booking_no}` : '';
    $('done-msg').textContent = r.message || '我們會盡快與您聯繫。';
    $('done-contact').innerHTML = contactHtml() ? `急件請直接聯繫我們：${contactHtml()}` : '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    showMsg(e.message);
  } finally {
    sending = false;
    $('submit').disabled = false;
    $('submit').textContent = '送出預訂需求';
  }
}

async function boot() {
  try { CFG = await api('/public/booking/config'); }
  catch { document.getElementById('foot').textContent = '目前無法載入預訂資料，請稍後再試。'; return; }

  document.title = `線上預訂｜${CFG.company_name}`;
  $('brand').textContent = `${CFG.company_name}　線上預訂`;
  $('foot').innerHTML = `${esc(CFG.company_name)}　${contactHtml()}`;

  if (!CFG.enabled) {
    $('closed').style.display = '';
    $('closed-contact').innerHTML = contactHtml();
    return;
  }
  $('app').style.display = '';

  // 最早可訂的日期由後台設定決定，直接鎖在日期選擇器上，
  // 不要讓客人選了才被退回來 —— 那是最容易讓人放棄的一種錯誤訊息。
  const min = addDays(today(), CFG.min_lead_days || 0);
  $('start_date').min = min;
  $('end_date').min = min;
  $('start_date').value = addDays(min, 6);
  $('end_date').value = addDays(min, 6);

  $('product_id').innerHTML = '<option value="">尚未決定／自訂行程</option>'
    + CFG.products.filter(p => p.category !== '團體行程')
      .map(p => `<option value="${p.id}">${esc(p.name)}（${esc(p.category)}／${p.days} 天${p.base_price ? `／約 ${money(p.base_price)}` : ''}）</option>`).join('');
  $('tour_id').innerHTML = '<option value="">請選擇梯次</option>'
    + CFG.tours.map(t => `<option value="${t.id}">${esc(t.tour_code)} ${esc(t.name)}　${t.start_date}`
      + `${t.seats_left !== null ? `（剩 ${t.seats_left} 位）` : ''}</option>`).join('');
  if (!CFG.tours.length) {
    $('tour_id').innerHTML = '<option value="">目前沒有開放報名的梯次</option>';
  }

  document.querySelectorAll('.type').forEach(b => b.onclick = () => { btype = b.dataset.t; applyType(); });
  // 選了梯次就把日期帶過來：梯次的出發日是固定的，讓客人自己填只會填錯
  $('tour_id').addEventListener('change', () => {
    const t = CFG.tours.find(x => String(x.id) === $('tour_id').value);
    if (t) { $('start_date').value = t.start_date; $('end_date').value = t.end_date || t.start_date; }
    refreshQuote();
  });
  $('start_date').addEventListener('change', () => {
    // 結束日永遠不早於出發日：讓它自己跟上，比跳一個錯誤訊息友善
    if ($('end_date').value < $('start_date').value) $('end_date').value = $('start_date').value;
    refreshQuote();
  });
  $('form').addEventListener('input', refreshQuote);
  $('form').addEventListener('change', refreshQuote);
  $('submit').onclick = submit;
  $('again').onclick = () => location.reload();

  applyType();
}

boot();
