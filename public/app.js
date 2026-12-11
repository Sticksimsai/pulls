{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const gbp = n => typeof n === 'number' && isFinite(n) ? '£' + n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
const safeUrl = u => typeof u === 'string' && (u.startsWith('https://') || u.startsWith('/api/photo/')) ? u : '';
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const dt = s => s ? new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

let S = { owner: false, autoId: false, boxes: [], cards: [], fx: null };
let rar = 'All', shown = 60, view = 'art';
try { view = localStorage.getItem('mpView') || 'art'; const s = localStorage.getItem('mpSort'); if (s) $('sort').value = s; } catch {}

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) }, body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Request failed (' + r.status + ')'); e.status = r.status; throw e; }
  return j;
}
let tt;
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => el.classList.remove('on'), 2600); }

const total = () => S.cards.reduce((t, c) => t + (c.value_gbp || 0), 0);
const byValue = () => [...S.cards].sort((a, b) => (b.value_gbp || 0) - (a.value_gbp || 0));
const photoOf = c => c.photo_id ? '/api/photo/' + c.photo_id : '';
function imgFor(c, pref = view) {
  const a = safeUrl(c.official_img), p = safeUrl(photoOf(c));
  return pref === 'photo' ? (p || a) : (a || p);
}
function face(c, pref) {
  const u = imgFor(c, pref);
  return u ? `<img src="${esc(u)}" alt="" loading="lazy">` : `<span class="ph"><span>${esc(c.name || 'Unknown card')}</span><small>${esc([c.set_name, c.number].filter(Boolean).join(' · '))}</small></span>`;
}

/* ---------------- grading pile ---------------- */
const PILES = [
  { key: 'grade', title: 'Grade these', sub: 'Worth sending if they look flawless.', cards: {
    'sv10.5w-151': 'PSA 10 about $330. About 1 in 5 graded copies gets a 10.',
    'sv10.5b-110': 'PSA 10 about $305.',
    'M6a-132': 'PSA 9 about $53, PSA 10 $141–194. Even a 9 is worth more than raw.',
    'sv10.5b-158': 'About 63% of graded copies get a 10 (PSA 10 $73–90), so it’s a safe bet.' } },
  { key: 'maybe', title: 'Maybe', sub: 'Only if they look perfect.', cards: {
    'me06-111': 'PSA 10 $50–81. Only pays off as a 10.',
    'me06-108': 'PSA 10 about $52, no gem-rate data yet. A gamble.' } },
  { key: 'hold', title: 'Keep safe, check again later', sub: 'Too new to judge. Sleeve them and look again in a couple of months.', cards: {
    'M6a-134': 'Your most valuable raw card (about $27). No PSA 10 sales yet.',
    'me06-105': 'No graded sales yet.',
    'me06-116': 'No graded sales yet.',
    'me06-131': 'No graded sales yet.' } },
  { key: 'skip', title: 'Don’t grade', sub: 'Sleeve it, but grading would lose money.', cards: {
    'sv10.5b-149': 'Only about 11% get a PSA 10.' } }
];
const gKey = c => (c.tcg_id || '').replace(/^tcgdex:\w+:/, '');
let aside = {}; try { aside = JSON.parse(localStorage.getItem('mpAside') || '{}'); } catch {}
function renderGrading() {
  let n = 0, done = 0;
  $('gPiles').innerHTML = PILES.map(p => {
    const list = S.cards.filter(c => p.cards[gKey(c)]).sort((a, b) => (b.value_gbp || 0) - (a.value_gbp || 0));
    if (!list.length) return '';
    return `<div class="pile ${p.key}"><h3>${esc(p.title)}<small>${esc(p.sub)}</small></h3><div class="gcards">${list.map(c => {
      n++; const on = !!aside[c.id]; if (on) done++;
      return `<article class="gcard${on ? ' on' : ''}" data-id="${c.id}">
        <button class="gface" aria-label="Open ${esc(c.name)}">${face(c, 'art')}</button>
        <div class="gtxt"><b>${esc(c.name)}</b><span>${esc([c.set_name, c.number && '#' + c.number, c.lang === 'Japanese' ? 'Japanese' : ''].filter(Boolean).join(' · '))}</span>
        <span>${esc(c.rarity || '')} · raw ${gbp(c.value_gbp)}</span><p>${esc(p.cards[gKey(c)])}</p>
        <label class="tick"><input type="checkbox" ${on ? 'checked' : ''}> Set aside</label></div></article>`;
    }).join('')}</div></div>`;
  }).join('');
  $('gCount').textContent = n ? `${done} of ${n} set aside` : '';
}
$('gPiles').addEventListener('click', e => {
  const card = e.target.closest('.gcard'); if (!card) return;
  if (e.target.closest('.gface')) return openCard(+card.dataset.id);
});
$('gPiles').addEventListener('change', e => {
  const card = e.target.closest('.gcard'); if (!card) return;
  aside[card.dataset.id] = e.target.checked; try { localStorage.setItem('mpAside', JSON.stringify(aside)); } catch {}
  renderGrading();
});

let CH = null;
async function loadChase() {
  try { CH = await api('/api/chase'); } catch (e) { $('chase').innerHTML = `<p class="glead">Couldn’t load the chase lists: ${esc(e.message)}</p>`; return; }
  renderChase();
}
function renderChase() {
  if (!CH || !S) return;
  const have = new Set(S.cards.map(c => c.tcg_id));
  $('chase').innerHTML = S.boxes.map(b => {
    const list = CH[b.id] || []; if (!list.length) return '';
    return `<div class="cbox"><h4>${esc(b.name)}</h4><div class="crow">${list.map(c => {
      const got = have.has(c.tcg_id), img = safeUrl(c.img);
      return `<figure class="cc${got ? ' got' : ''}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<span class="ph"><span>${esc(c.name)}</span><small>${esc(c.name_local && c.name_local !== c.name ? c.name_local : '')} #${esc(c.number)}</small></span>`}
        ${got ? '<span class="gotb">✓ Pulled</span>' : ''}<figcaption><b>${esc(c.name)}</b><span>#${esc(c.number)}/${esc(c.total)} · ${esc(c.rarity || '')}</span><span class="cv">${c.gbp != null ? gbp(c.gbp) : ''}${c.usd ? ` · $${(+c.usd).toFixed(2)} US` : ''}</span></figcaption></figure>`;
    }).join('')}</div></div>`;
  }).join('') || '<p class="glead">No chase data yet.</p>';
}

/* ---------------- intro ---------------- */
const stage = $('stage'), pack = $('pack'), intro = $('top'); let T = [];
function deal() {
  stage.querySelectorAll('.deal').forEach(f => f.remove());
  const top = byValue().slice(0, 5);
  for (let i = 0; i < 5; i++) {
    const c = top[i], el = document.createElement('div'), k = i - 2;
    el.className = 'deal' + (c ? '' : ' back');
    el.style.cssText = `--x:${k * 96}px;--y:${Math.abs(k) * 14}px;--r:${k * 6 + (i % 2 ? -2 : 2)}deg;z-index:${5 - Math.abs(k)};transition-delay:${i * 90}ms`;
    if (c) el.innerHTML = face(c, 'art');
    stage.insertBefore(el, pack);
  }
}
function countUp(el, to) {
  if (calm) { el.textContent = gbp(to); return; }
  const t0 = performance.now(), d = 1100;
  const f = t => { const p = Math.min(1, (t - t0) / d); el.textContent = gbp(to * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(f); };
  requestAnimationFrame(f);
}
function play() {
  T.forEach(clearTimeout); T = [];
  intro.classList.remove('open', 'show'); pack.classList.remove('torn', 'gone', 'wiggle');
  deal();
  const at = (ms, fn) => T.push(setTimeout(fn, calm ? 0 : ms));
  at(600, () => pack.classList.add('wiggle'));
  at(1500, () => pack.classList.add('torn'));
  at(1900, () => { pack.classList.add('gone'); intro.classList.add('open'); });
  at(2600, () => { intro.classList.add('show'); countUp($('hTotal'), total()); });
}
$('again').addEventListener('click', play);
addEventListener('scroll', () => $('nav').classList.toggle('solid', scrollY > 40), { passive: true });

/* ---------------- report ---------------- */
function renderReport() {
  const tot = total(), spent = S.boxes.reduce((t, b) => t + (b.paid || 0), 0), net = tot - spent;
  $('kValue').textContent = gbp(tot); $('kSpent').textContent = gbp(spent); $('kCards').textContent = S.cards.length;
  const n = $('kNet'); n.textContent = (net < 0 ? '−' : '+') + gbp(Math.abs(net)); n.className = net < 0 ? 'down' : 'up';
  $('kNetL').textContent = net < 0 ? 'Down so far' : 'Up so far';
  $('kPacks').textContent = S.boxes.reduce((t, b) => t + Math.max(0, b.packs - b.opened), 0);
  $('hSub').textContent = S.cards.length ? `${S.cards.length} card${S.cards.length > 1 ? 's' : ''} sleeved and priced.` : 'No cards in the binder yet. Rip a pack and scan your first pull.';
  if (intro.classList.contains('show')) $('hTotal').textContent = gbp(tot);

  const top = byValue().slice(0, 5);
  $('tops').innerHTML = top.length ? top.map(c => `<li data-id="${c.id}">${imgFor(c, 'art') ? `<img src="${esc(imgFor(c, 'art'))}" alt="">` : '<span class="tph"></span>'}<div><div class="n">${esc(c.name)}</div><div class="m">${esc([c.set_name, c.rarity].filter(Boolean).join(' · '))}</div></div><span class="p">${gbp(c.value_gbp)}</span></li>`).join('') : '<p class="empty">Your best pulls will show here.</p>';

  const rows = S.boxes.map(b => ({ b, got: S.cards.filter(c => c.box_id === b.id).reduce((t, c) => t + (c.value_gbp || 0), 0) }));
  $('bars').innerHTML = rows.length ? rows.map(({ b, got }) => `<div class="brow"><div class="lbl"><span>${esc(b.name)}</span><span>${gbp(got)} of ${gbp(b.paid)}</span></div><div class="track"><div class="fill${got >= b.paid ? ' over' : ''}" data-w="${b.paid ? Math.min(100, got / b.paid * 100) : 0}"></div></div></div>`).join('') : '<p class="empty">Add a product to compare.</p>';
  requestAnimationFrame(() => $('bars').querySelectorAll('.fill').forEach(f => f.style.width = Math.max(f.dataset.w > 0 ? 1.5 : 0, +f.dataset.w) + '%'));

  const counts = {};
  S.cards.forEach(c => { const r = c.rarity || 'Unknown'; counts[r] = (counts[r] || 0) + 1; });
  const ent = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  $('rarity').innerHTML = ent.length ? ent.map(([r, n]) => `<span>${esc(r)}<b>${n}</b></span>`).join('') : '<p class="empty">Nothing logged yet.</p>';
}
$('tops').addEventListener('click', e => { const li = e.target.closest('li'); if (li) openCard(+li.dataset.id); });

/* ---------------- stock ---------------- */
function renderBoxes() {
  $('boxes').innerHTML = S.boxes.map(b => {
    const got = S.cards.filter(c => c.box_id === b.id).reduce((t, c) => t + (c.value_gbp || 0), 0);
    const st = b.opened >= b.packs ? 'opened' : b.opened ? 'opening' : 'sealed';
    return `<article class="box" data-id="${esc(b.id)}"><span class="paid">${gbp(b.paid)}</span><h4>${esc(b.name)}</h4>
      <div class="meta">${esc([b.kind, b.lang].filter(Boolean).join(' · '))}</div>
      <div class="row"><span class="pill ${st}">${st[0].toUpperCase() + st.slice(1)}</span><span><b>${b.opened}/${b.packs}</b> packs</span><span>Pulled <b>${gbp(got)}</b></span>
      ${S.owner ? `<span class="step"><button data-step="-1" aria-label="One fewer pack opened">−</button><button data-step="1" aria-label="One more pack opened">+</button></span>` : ''}</div>
      <div class="track"><div class="fill" data-w="${b.packs ? b.opened / b.packs * 100 : 0}"></div></div>
      ${(b.expect || b.market || b.contents) ? `<details><summary>What to expect</summary>${b.contents ? `<p>${esc(b.contents)}</p>` : ''}${b.expect ? `<p>${esc(b.expect)}</p>` : ''}${b.market ? `<p>Market: ${esc(b.market)}</p>` : ''}</details>` : ''}
    </article>`;
  }).join('') || '<p class="empty">No sealed products logged.</p>';
  requestAnimationFrame(() => $('boxes').querySelectorAll('.fill').forEach(f => f.style.width = f.dataset.w + '%'));
  const opts = '<option value="">Not from a logged product</option>' + S.boxes.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  const keepS = $('scanBox').value, keepF = $('fBox').value;
  $('scanBox').innerHTML = opts.replace('Not from a logged product', 'Pulled from: not logged'); $('cBox').innerHTML = opts;
  $('fBox').innerHTML = '<option value="">All products</option>' + S.boxes.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  $('scanBox').value = keepS || (localStorage.getItem('mpBox') || ''); $('fBox').value = keepF;
}
$('boxes').addEventListener('click', async e => {
  const btn = e.target.closest('[data-step]'); if (!btn) return;
  const id = btn.closest('.box').dataset.id, b = S.boxes.find(x => x.id === id);
  const v = Math.max(0, Math.min(b.packs, b.opened + +btn.dataset.step));
  if (v === b.opened) return;
  b.opened = v; renderBoxes(); renderReport();
  try { await api('/api/boxes/' + encodeURIComponent(id), { method: 'PATCH', body: { opened: v } }); } catch (err) { toast(err.message); load(); }
});
$('addBox').addEventListener('click', () => { $('boxForm').reset(); $('boxDlg').showModal(); });
$('boxCancel').addEventListener('click', () => $('boxDlg').close());
$('boxForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  try { await api('/api/boxes', { method: 'POST', body: f }); $('boxDlg').close(); toast('Product added'); load(); } catch (err) { toast(err.message); }
});

/* ---------------- binder ---------------- */
const reveal = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); reveal.unobserve(e.target); } }), { rootMargin: '0px 0px -40px 0px' });
function list() {
  const q = $('q').value.trim().toLowerCase(), s = $('sort').value, fb = $('fBox').value;
  const r = S.cards.filter(c => (rar === 'All' || (c.rarity || 'Unknown') === rar) && (!fb || c.box_id === fb) && (!q || [c.name, c.set_name, c.number, c.variant, c.notes].join(' ').toLowerCase().includes(q)));
  const by = {
    value: (a, b) => (b.value_gbp || 0) - (a.value_gbp || 0),
    new: (a, b) => new Date(b.created_at) - new Date(a.created_at),
    name: (a, b) => String(a.name).localeCompare(b.name),
    set: (a, b) => String(a.set_name).localeCompare(b.set_name) || String(a.number).localeCompare(b.number, undefined, { numeric: true })
  };
  return r.sort(by[s]);
}
let newId = null;
function renderBinder() {
  const rs = ['All', ...new Set(S.cards.map(c => c.rarity || 'Unknown'))]; if (!rs.includes(rar)) rar = 'All';
  $('chips').innerHTML = rs.length > 2 ? rs.map(x => `<button class="chip" data-r="${esc(x)}" aria-pressed="${x === rar}">${esc(x)}</button>`).join('') : '';
  const g = $('grid'), r = list();
  if (!S.cards.length) {
    g.classList.add('blank');
    g.innerHTML = Array.from({ length: 9 }, (_, i) => `<div class="pocket"><div class="slot">${i + 1}</div></div>`).join('');
    $('msg').textContent = S.owner ? 'Empty binder. Tap Scan, snap a card and it lands here.' : 'Empty binder for now.';
  } else {
    g.classList.remove('blank');
    g.innerHTML = r.slice(0, shown).map(c => `<div class="pocket${c.id === newId ? ' new' : ''}" data-id="${c.id}"><button class="card" aria-label="${esc((c.name || 'Card') + ', ' + gbp(c.value_gbp))}">${face(c)}</button><span class="sticker">${gbp(c.value_gbp)}</span><span class="name">${esc(c.name)}</span></div>`).join('');
    $('msg').innerHTML = r.length ? (r.length > shown ? `<button class="btn ghost" id="more">Show ${Math.min(60, r.length - shown)} more</button>` : '') : 'No cards match.';
  }
  [...g.children].forEach((p, i) => { p.style.transitionDelay = calm ? '0s' : `${(i % 9) * 45}ms`; reveal.observe(p); });
  newId = null;
}
const grid = $('grid');
grid.addEventListener('click', e => { const p = e.target.closest('.pocket[data-id]'); if (p) openCard(+p.dataset.id); });
grid.addEventListener('pointermove', e => {
  if (calm || e.pointerType !== 'mouse') return; const b = e.target.closest('.card'); if (!b) return;
  const r = b.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  b.style.setProperty('--ry', ((x - .5) * 12) + 'deg'); b.style.setProperty('--rx', ((.5 - y) * 12) + 'deg');
});
grid.addEventListener('pointerout', e => { const b = e.target.closest('.card'); if (b && !b.contains(e.relatedTarget)) { b.style.setProperty('--rx', '0deg'); b.style.setProperty('--ry', '0deg'); } });
$('msg').addEventListener('click', e => { if (e.target.id === 'more') { shown += 60; renderBinder(); } });
$('chips').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) { rar = b.dataset.r; shown = 60; renderBinder(); } });
$('q').addEventListener('input', () => { shown = 60; renderBinder(); });
$('fBox').addEventListener('change', () => { shown = 60; renderBinder(); });
$('sort').addEventListener('change', () => { try { localStorage.setItem('mpSort', $('sort').value); } catch {} renderBinder(); });
function setView(v) { view = v; try { localStorage.setItem('mpView', v); } catch {} $('showPhoto').setAttribute('aria-pressed', v === 'photo'); $('showArt').setAttribute('aria-pressed', v === 'art'); renderBinder(); }
$('showPhoto').addEventListener('click', () => setView('photo'));
$('showArt').addEventListener('click', () => setView('art'));
$('repriceAll').addEventListener('click', async e => {
  e.target.disabled = true; toast('Checking prices…');
  try { const r = await api('/api/reprice-all', { method: 'POST' }); toast(`Updated ${r.updated} of ${r.of} prices${r.kept ? ` · kept ${r.kept} set by hand` : ''}`); await load(); } catch (err) { toast(err.message); }
  e.target.disabled = false;
});

/* ---------------- card detail ---------------- */
let cur = null;
function openCard(id) {
  const c = S.cards.find(x => x.id === id); if (!c) return; cur = c;
  const art = safeUrl(c.official_img), ph = safeUrl(photoOf(c));
  const inner = u => u ? `<div class="inner"><img src="${esc(u)}" alt=""></div>` : `<div class="inner">${face(c)}</div>`;
  $('dFront').innerHTML = inner(ph || art); $('dBack').innerHTML = inner(ph && art ? art : (ph || art));
  $('flip').classList.remove('flipped');
  $('fliphint').textContent = ph && art ? 'Tap to flip between your photo and the official art' : ph ? 'Your photo' : art ? 'Official art' : '';
  $('dName').textContent = c.name;
  $('dSet').textContent = [c.set_name, c.number && '#' + c.number].filter(Boolean).join(' · ');
  $('dVal').textContent = gbp(c.value_gbp);
  $('dSrc').textContent = c.price_source ? `${c.price_source}${c.checked_at ? ', checked ' + dt(c.checked_at) : ''}` : 'No market price yet';
  loadSold(c);
  const box = S.boxes.find(b => b.id === c.box_id);
  const rows = [['Pulled from', box && box.name], ['Rarity', c.rarity], ['Variant', c.variant], ['Condition', c.condition], ['Language', c.lang], ['Added', dt(c.created_at)]].filter(x => x[1]);
  $('dList').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('dNote').textContent = c.notes || '';
  $('dlg').showModal();
}
/* last sold: fetched live each time a card opens */
const ago = d => { if (!d) return ''; const days = Math.floor((Date.now() - new Date(String(d).replace(/\//g, '-'))) / 86400e3); return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 60 ? days + ' days ago' : Math.round(days / 30) + ' months ago'; };
let soldReq = 0;
async function loadSold(c) {
  const el = $('dSold'), my = ++soldReq;
  el.innerHTML = '<div class="soldHead"><span>Last sold</span></div><div class="skel"></div><div class="skel s2"></div>';
  let m;
  try { m = await api(`/api/cards/${c.id}/market`); } catch (err) { m = { error: err.message }; }
  if (my !== soldReq) return;
  const cm = m.cardmarket, cg = m.cardmarketGBP || {}, tp = m.tcgplayer, tg = m.tcgplayerGBP || {};
  const eur = v => v != null ? `€${(+v).toFixed(2)}` : '';
  const usd = v => v != null ? `$${(+v).toFixed(2)}` : '';
  const last = cg.avg1 ?? cg.avg7 ?? tg.market;
  const lastLbl = cg.avg1 != null ? 'Average Cardmarket sale, last day' : cg.avg7 != null ? 'Average Cardmarket sale, last 7 days' : tg.market != null ? 'TCGplayer market, from recent sales' : '';
  const lastOrig = cg.avg1 != null ? eur(cm.avg1) : cg.avg7 != null ? eur(cm.avg7) : tg.market != null ? usd(tp.market) : '';
  let move = '';
  if (cg.avg1 != null && cg.avg30 != null && cg.avg30 > 0) {
    const pct = (cg.avg1 - cg.avg30) / cg.avg30 * 100;
    move = `<span class="move ${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(0)}% vs 30-day average</span>`;
  }
  const rowsS = [
    ['Last 7 days avg', cg.avg7, eur(cm?.avg7)], ['Last 30 days avg', cg.avg30, eur(cm?.avg30)],
    ['Cardmarket trend', cg.trend, eur(cm?.trend)], ['Cheapest listed now', cg.low, eur(cm?.low)],
    ['TCGplayer market', tg.market, usd(tp?.market)], ['TCGplayer lowest', tg.low, usd(tp?.low)]
  ].filter(r => r[1] != null);
  const upd = [cm?.updated && `Cardmarket updated ${ago(cm.updated)}`, tp?.updated && `TCGplayer updated ${ago(tp.updated)}`].filter(Boolean).join(' · ');
  const links = [['Recent eBay UK sales', m.ebay], ['Cardmarket', m.links?.cardmarket], ['TCGplayer', m.links?.tcgplayer]].filter(x => safeUrl(x[1]));
  el.innerHTML = `<div class="soldHead"><span>Last sold</span>${move}</div>
    ${last != null ? `<div class="soldBig"><b>${gbp(last)}</b><span>${esc(lastLbl)}${lastOrig ? ' · ' + lastOrig : ''}</span></div>`
      : `<p class="sub">${esc(m.error || (c.tcg_id ? 'No recent sales recorded for this card yet.' : 'This card was added by hand, so there’s no sales feed. Check eBay below.'))}</p>`}
    ${rowsS.length ? `<div class="prices">${rowsS.map(([k, g, o]) => `<div><span>${k}</span><b>${gbp(g)}</b><i>${o}</i></div>`).join('')}</div>` : ''}
    ${upd ? `<p class="upd">${esc(upd)}</p>` : ''}
    <div class="dlinks">${links.map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${k} ↗</a>`).join('')}</div>`;
  if (last != null && c.value_gbp != null && Math.abs(last - c.value_gbp) / Math.max(1, c.value_gbp) > 0.1 && S.owner) {
    el.insertAdjacentHTML('beforeend', `<button class="btn small ghost" id="useSold">Set value to ${gbp(last)}</button>`);
    $('useSold').addEventListener('click', async () => {
      try { await api('/api/cards/' + c.id, { method: 'PATCH', body: { value_gbp: last, price_source: lastLbl } }); toast('Value updated'); await load(); openCard(c.id); } catch (err) { toast(err.message); }
    });
  }
}
$('flip').addEventListener('click', () => $('flip').classList.toggle('flipped'));
$('flip').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('flip').classList.toggle('flipped'); } });
$('dX').addEventListener('click', () => $('dlg').close());
$('dlg').addEventListener('click', e => { if (e.target === $('dlg')) $('dlg').close(); });
$('dReprice').addEventListener('click', async () => {
  try { const r = await api(`/api/cards/${cur.id}/reprice`, { method: 'POST' }); toast(r.updated ? 'Price updated' : 'No market price found for this card'); await load(); openCard(cur.id); } catch (err) { toast(err.message); }
});
let delArmed = false;
$('dDel').addEventListener('click', async () => {
  if (!delArmed) { delArmed = true; $('dDel').textContent = 'Tap again to delete'; setTimeout(() => { delArmed = false; $('dDel').textContent = 'Delete'; }, 3000); return; }
  delArmed = false; $('dDel').textContent = 'Delete';
  try { await api('/api/cards/' + cur.id, { method: 'DELETE' }); $('dlg').close(); toast('Card removed'); load(); } catch (err) { toast(err.message); }
});
$('dPhoto').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const photo = await fileToJpeg(f); await api('/api/cards/' + cur.id, { method: 'PATCH', body: { photo } }); toast('Photo added'); await load(); openCard(cur.id); } catch (err) { toast(err.message); }
});
$('dEdit').addEventListener('click', () => {
  $('dlg').close();
  openScanner({ edit: cur });
});

/* ---------------- sign in ---------------- */
function needOwner() { if (S.owner) return true; $('loginErr').textContent = ''; $('login').showModal(); return false; }
$('lockBtn').addEventListener('click', async () => {
  if (S.owner) { await api('/api/logout', { method: 'POST' }); toast('Signed out'); load(); }
  else needOwner();
});
$('loginCancel').addEventListener('click', () => $('login').close());
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { await api('/api/login', { method: 'POST', body: { password: e.target.password.value } }); e.target.reset(); $('login').close(); toast('Signed in'); await load(); }
  catch (err) { $('loginErr').textContent = err.message; }
});

/* ---------------- images ---------------- */
function drawJpeg(src, w, h, max = 1280) {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .85);
}
function fileToJpeg(file, max = 1280) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { try { res(drawJpeg(img, img.naturalWidth, img.naturalHeight, max)); } catch (e) { rej(e); } URL.revokeObjectURL(url); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read that image')); };
    img.src = url;
  });
}
// Crop the video to the on-screen card frame.
function grabFull() {
  const v = $('video'); if (!v.videoWidth) return null;
  const k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement('canvas');
  c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .85);
}
function grabFrame() {
  const v = $('video'), fr = $('frame').getBoundingClientRect(), vr = v.getBoundingClientRect();
  const vw = v.videoWidth, vh = v.videoHeight;
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
  const pad = mode === 'num' ? 0.02 : 0.06;
  let sx = (fr.left - vr.left - ox) / scale, sy = (fr.top - vr.top - oy) / scale, sw = fr.width / scale, sh = fr.height / scale;
  sx -= sw * pad; sy -= sh * pad; sw *= 1 + 2 * pad; sh *= 1 + 2 * pad;
  sx = Math.max(0, sx); sy = Math.max(0, sy); sw = Math.min(vw - sx, sw); sh = Math.min(vh - sy, sh);
  const k = Math.min(1, (mode === 'num' ? 1800 : 2000) / Math.max(sw, sh)), c = document.createElement('canvas');
  c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', mode === 'num' ? .95 : .88);
}

/* ---------------- scanner ---------------- */
let stream = null, shot = null, chosen = null, editing = null, keepPhoto = true;
let mode = 'num'; try { mode = localStorage.getItem('mpMode') || 'num'; } catch {}
function setMode(m) {
  mode = m; try { localStorage.setItem('mpMode', m); } catch {}
  $('mNum').setAttribute('aria-pressed', m === 'num'); $('mCard').setAttribute('aria-pressed', m === 'card');
  $('frame').classList.toggle('num', m === 'num');
  $('hint').textContent = m === 'num' ? 'Fill the box with the card number, e.g. 028/086' : (S.autoId ? 'Line the whole card up inside the frame' : 'Line the card up, then type its number');
}
$('mNum').addEventListener('click', () => { setMode('num'); startCam(); });
$('mCard').addEventListener('click', () => { setMode('card'); startCam(); });

/* on-device OCR for the collector number */
let ocrP = null;
function ocrWorker() {
  if (ocrP) return ocrP;
  ocrP = new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
    sc.onload = res; sc.onerror = () => rej(new Error('Could not load the number reader'));
    document.head.appendChild(sc);
  }).then(async () => {
    const w = await Tesseract.createWorker('eng', 1, { langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int', gzip: true });
    await w.setParameters({ tessedit_pageseg_mode: '11', tessedit_char_whitelist: '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' });
    return w;
  });
  ocrP.catch(() => { ocrP = null; });
  return ocrP;
}
function prep(dataUrl, invert) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => {
      const k = Math.max(1, Math.min(3, 1400 / img.naturalWidth));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
      let lo = 255, hi = 0;
      for (let i = 0; i < p.length; i += 4) { const g = .3 * p[i] + .59 * p[i + 1] + .11 * p[i + 2]; p[i] = g; if (g < lo) lo = g; if (g > hi) hi = g; }
      const span = Math.max(1, hi - lo);
      for (let i = 0; i < p.length; i += 4) { let g = (p[i] - lo) / span * 255; g = g > 135 ? 255 : g < 90 ? 0 : g; if (invert) g = 255 - g; p[i] = p[i + 1] = p[i + 2] = g; }
      x.putImageData(d, 0, 0); res(c);
    };
    img.src = dataUrl;
  });
}
function findNumber(text) {
  const t = String(text).replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/\\/g, '/');
  const m = [...t.matchAll(/(\d{1,3})\s*\/\s*(\d{2,3})/g)].map(x => ({ number: x[1], total: x[2] }))
    .filter(x => +x.total >= 20 && +x.number > 0);
  const codes = [...new Set((String(text).toUpperCase().match(/\b[A-Z]{3}(?=EN|JP|\b)/g) || []).concat(String(text).toUpperCase().match(/[A-Z]{3}(?=EN)/g) || []))];
  if (m.length) return { ...m.sort((a, b) => b.total.length - a.total.length)[0], codes };
  const promo = t.match(/\b(SVP|SWSH|SM|XY|BW|MEP)\s?(\d{2,3})\b/i);
  return promo ? { number: promo[1].toUpperCase() + promo[2], total: null } : null;
}
function bottomStrip(dataUrl) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => {
      const h = Math.round(img.naturalHeight * .17), c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = h;
      c.getContext('2d').drawImage(img, 0, img.naturalHeight - h, img.naturalWidth, h, 0, 0, img.naturalWidth, h);
      res(c.toDataURL('image/jpeg', .95));
    };
    img.src = dataUrl;
  });
}
async function readNumber(dataUrl, whole) {
  const r = await Promise.race([
    api('/api/read-number', { method: 'POST', body: { image: dataUrl, whole: !!whole } }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('Reading took too long')), 30000))
  ]);
  return r.found || null;
}
async function startCam() {
  $('still').hidden = true; $('video').hidden = false; setMode(mode);
  if (stream) return;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    $('video').srcObject = stream; await $('video').play().catch(() => {});
  } catch (e) {
    $('hint').textContent = 'Camera not available here. Use the photo button to pick a picture instead.';
  }
}
function stopCam() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } }
function openScanner(o = {}) {
  if (!needOwner()) return;
  editing = o.edit || null;
  $('scan').hidden = false; document.body.style.overflow = 'hidden';
  $('results').hidden = true; $('confirm').hidden = true; $('viewer').classList.remove('reading');
  if (editing) { shot = null; showConfirm({ tcg_id: editing.tcg_id, name: editing.name, set_name: editing.set_name, number: editing.number, rarity: editing.rarity, img: editing.official_img || photoOf(editing), value_gbp: editing.value_gbp, price_source: editing.price_source }, editing); return; }
  startCam();
}
function closeScanner() { stopCam(); $('scan').hidden = true; document.body.style.overflow = ''; shot = null; editing = null; }
$('fab').addEventListener('click', () => openScanner());
$('heroScan').addEventListener('click', () => S.owner ? openScanner() : needOwner());
$('scanClose').addEventListener('click', closeScanner);
$('scanBox').addEventListener('change', () => { try { localStorage.setItem('mpBox', $('scanBox').value); } catch {} });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('scan').hidden) closeScanner(); });

async function useShot(dataUrl, fromFile, full) {
  if (mode === 'num') return useNumberShot(dataUrl, full || dataUrl);
  keepPhoto = true;
  shot = dataUrl;
  $('still').src = dataUrl; $('still').hidden = false; $('video').hidden = true;
  $('flashS').classList.remove('go'); void $('flashS').offsetWidth; $('flashS').classList.add('go');
  if (navigator.vibrate) navigator.vibrate(30);
  $('viewer').classList.add('reading'); $('hint').textContent = 'Reading the card…';
  let r = null;
  if (S.autoId) { try { r = await Promise.race([api('/api/identify', { method: 'POST', body: { image: dataUrl } }), new Promise((_, rej) => setTimeout(() => rej(new Error('Photo ID took too long')), 30000))]); } catch (err) { r = { results: [], error: err.message }; } }
  if (!r || !r.results?.length) {
    try {
      const f = await readNumber(dataUrl, true);
      if (f) {
        const res = await lookup(f), label = f.number + (f.total ? '/' + f.total : '');
        $('sq').value = label;
        $('viewer').classList.remove('reading');
        if (res.length === 1) { showConfirm(res[0]); return; }
        if (res.length) { showResults({ results: res, readLabel: label }); return; }
      }
    } catch {}
  }
  $('viewer').classList.remove('reading');
  showResults(r || { results: [], error: 'Couldn’t read this card. Type its number below, e.g. 028/086.' });
}
async function lookup(f) {
  const r = await api(`/api/lookup?number=${encodeURIComponent(f.number)}&total=${encodeURIComponent(f.total || '')}&box=${encodeURIComponent($('scanBox').value)}&codes=${encodeURIComponent((f.codes || []).join(','))}`);
  return r.results || [];
}
let fullShot = null;
async function useNumberShot(dataUrl, full) {
  keepPhoto = false; shot = null; fullShot = full || null;
  $('still').src = dataUrl; $('still').hidden = false; $('video').hidden = true;
  $('flashS').classList.remove('go'); void $('flashS').offsetWidth; $('flashS').classList.add('go');
  if (navigator.vibrate) navigator.vibrate(30);
  $('viewer').classList.add('reading'); $('hint').textContent = 'Reading the number…';
  let f = null;
  try { f = await readNumber(dataUrl); } catch (err) { $('viewer').classList.remove('reading'); showResults({ results: [], error: err.message + '. Type the number below.' }); return; }
  if (!f) { $('viewer').classList.remove('reading'); showResults({ results: [], error: 'Couldn’t read the number. Get closer so it fills the box, or type it below.' }); $('sq').value = ''; $('sq').setAttribute('inputmode', 'numeric'); return; }
  const label = f.number + (f.total ? '/' + f.total : '');
  $('hint').innerHTML = `Read <span class="readnum">${esc(label)}</span>`;
  let res = [];
  try { res = await lookup(f); } catch (err) { $('viewer').classList.remove('reading'); showResults({ results: [], error: err.message }); return; }
  $('viewer').classList.remove('reading');
  $('sq').value = label;
  if (res.length === 1) { lastRead = null; showConfirm(res[0]); return; }
  showResults({ results: res, error: res.length ? null : `Read ${label} but found no card with that number. Check it and search again.`, readLabel: label });
}
$('shutter').addEventListener('click', () => {
  if (!stream || !$('video').videoWidth) { $('file').click(); return; }
  const full = mode === 'num' ? grabFull() : null;
  useShot(grabFrame(), false, full);
});
$('file').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; useShot(await fileToJpeg(f, 2400)); });
$('typeIt').addEventListener('click', () => showResults({ results: [] }));

let lastRead = null;
function showResults(r) {
  lastRead = r.read || null;
  $('results').hidden = false; $('confirm').hidden = true;
  const rd = r.read;
  $('readout').innerHTML = r.error ? esc(r.error) : r.readLabel ? `Read <b>${esc(r.readLabel)}</b>. A few sets share that size. Pick yours:` : rd ? `Read as <b>${esc(rd.name || '?')}</b>${rd.number ? ` <b>${esc(rd.number)}${rd.total ? '/' + esc(rd.total) : ''}</b>` : ''}${rd.language && rd.language !== 'English' ? ` (${esc(rd.language)})` : ''}. ${r.results.length ? 'Pick the right one:' : 'No match in the card database. Search, or add it by hand.'}` : 'Search for the card by name and number.';
  if (rd) $('sq').value = [rd.name, rd.number && (rd.number + (rd.total ? '/' + rd.total : ''))].filter(Boolean).join(' ');
  renderCands(r.results || []);
  if (!r.results?.length) setTimeout(() => $('sq').focus(), 50);
}
let cands = [];
function renderCands(list) {
  cands = list;
  $('cands').innerHTML = list.map((c, i) => `<button class="cand" data-i="${i}" style="animation-delay:${i * 40}ms">${safeUrl(c.thumb) ? `<img src="${esc(c.thumb)}" alt="" loading="lazy">` : `<span class="noimg">${esc(c.name_local || c.name)}<small>${esc(c.number)}/${esc(c.total || '')}</small></span>`}<b>${esc(c.name)}</b>${c.name_local && c.name_local !== c.name ? `<span>${esc(c.name_local)}</span>` : ''}<span>${esc(c.set_name)} · ${esc(c.number)}${c.total ? '/' + esc(c.total) : ''}</span><span>${esc(c.rarity || '')}</span><span class="pr">${c.value_gbp != null ? gbp(c.value_gbp) : 'No price'}</span></button>`).join('');
}
$('cands').addEventListener('click', e => { const b = e.target.closest('.cand'); if (b) showConfirm(cands[+b.dataset.i]); });
$('srch').addEventListener('submit', async e => {
  e.preventDefault(); const q = $('sq').value.trim(); if (!q) return;
  $('cands').innerHTML = '<p class="empty">Searching…</p>';
  try { const r = await api('/api/search?q=' + encodeURIComponent(q) + '&box=' + encodeURIComponent($('scanBox').value)); renderCands(r.results); if (!r.results.length) $('cands').innerHTML = '<p class="empty">Nothing found. Try just the name, or add it by hand.</p>'; }
  catch (err) { $('cands').innerHTML = `<p class="empty">${esc(err.message)}</p>`; }
});
$('manual').addEventListener('click', () => showConfirm({ name: lastRead?.name || $('sq').value.replace(/\d+\s*\/\s*\d+|\b\d+$/, '').trim(), number: lastRead?.number || '', rarity: lastRead?.rarity_guess || '', manual: true }));

function showConfirm(c, existing) {
  chosen = c;
  $('results').hidden = true; $('confirm').hidden = false;
  const f = $('cForm'), src = safeUrl(c.img) || shot || '';
  $('cImg').hidden = !src; if (src) $('cImg').src = src;
  $('cTitle').textContent = existing ? 'Edit card' : c.manual ? 'Add by hand' : 'Check and sleeve it';
  f.name.value = c.name || ''; f.set_name.value = c.set_name || ''; f.number.value = c.number ? (c.number + (c.total && !existing ? '/' + c.total : '')) : '';
  f.rarity.value = c.rarity || lastRead?.rarity_guess || '';
  const v = existing?.variant || lastRead?.variant || (c.printings?.includes('holofoil') ? 'Holo' : c.printings?.includes('normal') ? 'Non-holo' : 'Holo');
  f.variant.value = [...f.variant.options].some(o => o.value === v) ? v : 'Holo';
  f.condition.value = existing?.condition || 'Near Mint';
  f.lang.value = existing?.lang || c.lang || (lastRead?.language === 'Japanese' ? 'Japanese' : 'English');
  f.value_gbp.value = c.value_gbp != null ? (+c.value_gbp).toFixed(2) : '';
  f.notes.value = existing?.notes || (c.name_local && c.name_local !== c.name ? c.name_local : '');
  $('cBox').value = existing ? (existing.box_id || '') : $('scanBox').value;
  $('cSrc').textContent = c.price_source ? `Price: ${c.price_source}. Leave it, or type your own.` : 'No market price found. Type an estimate if you know one.';
  if (f.lang.value === 'Japanese' && !existing) $('cSrc').textContent += ' Prices shown are for the English print; Japanese prices often differ.';
  $('cSave').textContent = existing ? 'Save changes' : 'Sleeve it';
  $('cSave').disabled = false;
}
$('cBack').addEventListener('click', () => { if (editing) { closeScanner(); return; } $('confirm').hidden = true; $('results').hidden = false; });

function flyToBinder(src) {
  if (calm || !src || $('cImg').hidden) return;
  const from = $('cImg').getBoundingClientRect();
  const el = document.createElement('img'); el.src = src; el.className = 'fly';
  Object.assign(el.style, { left: from.left + 'px', top: from.top + 'px', width: from.width + 'px', height: from.height + 'px' });
  document.body.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const t = $('fab').getBoundingClientRect();
    Object.assign(el.style, { left: (t.left + t.width / 2 - 20) + 'px', top: (t.top - 10) + 'px', width: '40px', height: '56px', transform: 'rotate(-12deg)', opacity: '0.2' });
  }));
  setTimeout(() => el.remove(), 900);
}

$('cForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const num = String(f.number || '').split('/')[0].trim();
  const typed = f.value_gbp === '' ? null : Number(f.value_gbp);
  const changedPrice = chosen && typed != null && Math.abs(typed - (chosen.value_gbp ?? -1)) > 0.004;
  const body = { ...f, number: num, value_gbp: typed, box_id: f.box_id || null };
  $('cSave').disabled = true;
  try {
    if (editing) {
      if (typed != null && changedPrice) body.price_source = 'Your estimate';
      await api('/api/cards/' + editing.id, { method: 'PATCH', body });
      toast('Saved'); closeScanner(); await load(); return;
    }
    Object.assign(body, {
      tcg_id: chosen.manual ? null : chosen.tcg_id, official_img: chosen.manual ? null : chosen.img,
      price_source: changedPrice || chosen.manual ? (typed != null ? 'Your estimate' : null) : chosen.price_source,
      manual_value: !!changedPrice, photo: (keepPhoto && shot) || (!safeUrl(chosen.img) && fullShot) || undefined
    });
    const r = await api('/api/cards', { method: 'POST', body });
    flyToBinder(safeUrl(chosen.img) || shot);
    toast(`${f.name} sleeved${typed != null ? ' · ' + gbp(typed) : ''}`);
    newId = r.id;
    await load();
    // ready for the next card
    $('confirm').hidden = true; shot = null; chosen = null; lastRead = null; startCam();
  } catch (err) { toast(err.message); $('cSave').disabled = false; if (err.status === 401) { S.owner = false; needOwner(); } }
});

/* ---------------- load ---------------- */
async function load() {
  try {
    S = await api('/api/state');
  } catch (err) {
    $('msg').textContent = 'Couldn’t load the collection: ' + err.message; return;
  }
  document.body.classList.toggle('is-owner', S.owner);
  $('lockTxt').textContent = S.owner ? 'Sign out' : 'Sign in';
  $('fxNote').textContent = S.fx ? `Rates: €1 = £${(+S.fx.EURGBP).toFixed(3)}, $1 = £${(+S.fx.USDGBP).toFixed(3)}${S.fx.live ? '' : ' (fallback rates)'}.` : '';
  $('showPhoto').setAttribute('aria-pressed', view === 'photo'); $('showArt').setAttribute('aria-pressed', view === 'art');
  renderReport(); renderGrading(); renderBoxes(); renderBinder(); if (CH) renderChase();
}
let started = false;
load().then(() => { if (!started) { started = true; play(); loadChase(); } });
setTimeout(() => { if (!started) { started = true; play(); } }, 3500);
}
