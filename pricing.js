// Card lookup (Pokémon TCG API), prices in GBP, and photo identification (Anthropic).

const TCG = 'https://api.pokemontcg.io/v2';
const FX_FALLBACK = { EURGBP: 0.85, USDGBP: 0.77 };
let fx = { ...FX_FALLBACK, at: 0, live: false };

export async function rates() {
  if (Date.now() - fx.at < 12 * 3600e3) return fx;
  try {
    const r = await fetch('https://api.frankfurter.app/latest?base=EUR&symbols=GBP,USD', { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error('fx ' + r.status);
    const j = await r.json();
    fx = { EURGBP: j.rates.GBP, USDGBP: j.rates.GBP / j.rates.USD, at: Date.now(), live: true, date: j.date };
  } catch (e) {
    console.warn('FX lookup failed, using fallback rates:', e.message);
    fx = { ...fx, at: Date.now() - 11 * 3600e3 }; // retry in about an hour
  }
  return fx;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function tcgFetch(path) {
  const headers = {};
  if (process.env.POKEMONTCG_API_KEY) headers['X-Api-Key'] = process.env.POKEMONTCG_API_KEY;
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(TCG + path, { headers, signal: AbortSignal.timeout(20000) });
      if (r.ok) return r.json();
      last = new Error('Card database answered ' + r.status);
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) { last = e; }
    await sleep(700 * (i + 1));
  }
  throw last;
}

/* ---- TCGdex: free, multilingual; used when pokemontcg.io is down or has no match ---- */
const DEX = 'https://api.tcgdex.net/v2';
async function dexFetch(path) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(DEX + path, { signal: AbortSignal.timeout(15000) });
      if (r.status === 404) return null;
      if (r.ok) return r.json();
      last = new Error('TCGdex answered ' + r.status);
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) { last = e; }
    await sleep(500 * (i + 1));
  }
  throw last;
}
async function dexSearch({ name, number }, lang = 'en') {
  if (!name && !number) return [];
  const tries = [];
  const n = number ? String(number).replace(/^0+(?=\d)/, '') : null;
  if (name && n) tries.push(`name=${encodeURIComponent(name)}&localId=${encodeURIComponent(n)}`);
  if (name) tries.push(`name=${encodeURIComponent(name)}`);
  for (const q of tries) {
    const list = await dexFetch(`/${lang}/cards?${q}&pagination:itemsPerPage=24`);
    if (Array.isArray(list) && list.length) {
      const full = await Promise.all(list.slice(0, 18).map(c => dexFetch(`/${lang}/cards/${encodeURIComponent(c.id)}`).catch(() => null)));
      return Promise.all(full.filter(Boolean).reverse().map(c => dexCandidate(c, lang)));
    }
  }
  return [];
}
const enNames = new Map();
async function englishName(c) {
  const id = Array.isArray(c.dexId) ? c.dexId[0] : null;
  if (!id) return null;
  if (!enNames.has(id)) enNames.set(id, fetch(`https://pokeapi.co/api/v2/pokemon-species/${id}`, { signal: AbortSignal.timeout(8000) })
    .then(r => r.ok ? r.json() : null).then(j => j?.names?.find(n => n.language?.name === 'en')?.name || null).catch(() => null));
  const base = await enNames.get(id);
  if (!base) return null;
  const n = String(c.name || '');
  const pre = n.startsWith('メガ') ? 'Mega ' : n.startsWith('アローラ') ? 'Alolan ' : n.startsWith('ガラル') ? 'Galarian ' : n.startsWith('ヒスイ') ? 'Hisuian ' : n.startsWith('パルデア') ? 'Paldean ' : '';
  const suf = /ex$/i.test(n) ? ' ex' : /VMAX$/.test(n) ? ' VMAX' : /VSTAR$/.test(n) ? ' VSTAR' : /V$/.test(n) ? ' V' : /GX$/.test(n) ? '-GX' : /EX$/.test(n) ? '-EX' : '';
  return pre + base + suf;
}
async function dexCandidate(c, lang = 'en') {
  const p = await dexPrice(c, '');
  const en = lang !== 'en' ? await englishName(c) : null;
  const img = c.image ? c.image + '/high.webp' : null;
  return {
    tcg_id: `tcgdex:${lang}:${c.id}`, name: en || c.name, name_local: lang !== 'en' ? c.name : null, number: c.localId, total: c.set?.cardCount?.official,
    set_name: lang === 'ja' ? `${c.set?.name || ''} (Japanese)`.trim() : c.set?.name, lang: lang === 'ja' ? 'Japanese' : 'English', series: null, release: null, rarity: c.rarity && c.rarity !== 'None' ? c.rarity : null,
    img, thumb: c.image ? c.image + '/low.webp' : null, symbol: null,
    printings: Object.entries(c.variants || {}).filter(([, v]) => v).map(([k]) => k === 'holo' ? 'holofoil' : k === 'normal' ? 'normal' : k === 'reverse' ? 'reverseHolofoil' : k),
    value_gbp: p.gbp, price_source: p.source,
    links: {
      cardmarket: c.pricing?.cardmarket?.idProduct ? `https://www.cardmarket.com/en/Pokemon/Products?idProduct=${c.pricing.cardmarket.idProduct}` : null,
      tcgplayer: (() => { const tp = c.pricing?.tcgplayer || {}; const id = Object.values(tp).find(v => v && typeof v === 'object' && v.productId)?.productId; return id ? `https://www.tcgplayer.com/product/${id}` : null; })()
    },
    raw: { tcgdex: c }
  };
}
async function dexPrice(c, variant = '') {
  const { EURGBP, USDGBP, live, date } = await rates();
  const v = variant.toLowerCase(), reverse = v.includes('reverse'), holo = v.includes('holo') && !reverse;
  const cm = c.pricing?.cardmarket || {}, tp = c.pricing?.tcgplayer || {};
  const detail = { fx: { EURGBP: +EURGBP.toFixed(4), USDGBP: +USDGBP.toFixed(4), live, date } };
  let gbp = null, source = null;
  const pickCm = k => (reverse && cm[k + '-holo'] > 0) ? cm[k + '-holo'] : (cm[k] > 0 ? cm[k] : null);
  const trend = pickCm('trend') || pickCm('avg30') || pickCm('avg');
  if (trend) { detail.cardmarket = { trendEUR: trend, avg30EUR: pickCm('avg30') ?? null, lowEUR: pickCm('low') ?? null, updated: cm.updated }; gbp = trend * EURGBP; source = 'Cardmarket trend'; }
  const row = reverse ? (tp['reverse-holofoil'] || tp.reverseHolofoil || tp.reverse) : (tp.holofoil || tp.holo || tp.normal || tp['1st-edition-holofoil']);
  if (row && (row.marketPrice || row.midPrice)) {
    detail.tcgplayer = { marketUSD: row.marketPrice ?? null, lowUSD: row.lowPrice ?? null, midUSD: row.midPrice ?? null, updated: tp.updated };
    if (gbp == null) { gbp = (row.marketPrice ?? row.midPrice) * USDGBP; source = 'TCGplayer market'; }
  }
  return { gbp: gbp == null ? null : Math.round(gbp * 100) / 100, source, detail };
}

const clean = s => String(s || '').replace(/["\\]/g, '').trim();

// Search by free text: "Charizard ex 199" or "pikachu" or "199/165".
export async function searchCards(q, lang = 'en') {
  let res = [], err = null;
  try { res = await dexSearch(q, lang); } catch (e) { err = e; console.warn('TCGdex search failed:', e.message); }
  if (!res.length && lang === 'en') {
    try { res = await ptcgSearch(q); }
    catch (e) { console.warn('pokemontcg.io search failed:', e.message); if (err) throw new Error('The card databases are not answering right now. Try again in a minute, or add it by hand.'); }
  }
  if (q.total) res.sort((a, b) => (String(b.total) === String(q.total)) - (String(a.total) === String(q.total)));
  return res;
}
async function ptcgSearch({ name, number, total }) {
  const parts = [];
  if (name) parts.push(`name:"${clean(name)}"`);
  if (number) parts.push(`number:${clean(number).replace(/^0+(?=\d)/, '')}`);
  if (total) parts.push(`set.printedTotal:${parseInt(total, 10)}`);
  if (!parts.length) return [];
  const tries = [parts.join(' ')];
  if (total && parts.length > 1) tries.push(parts.filter(p => !p.startsWith('set.')).join(' '));
  if (name && number) tries.push(`name:"${clean(name)}"`);
  if (name) tries.push(`name:"${clean(name)}*"`);
  for (const q of tries) {
    const j = await tcgFetch(`/cards?q=${encodeURIComponent(q)}&pageSize=24&orderBy=-set.releaseDate`);
    if (j.data?.length) return Promise.all(j.data.map(toCandidate));
  }
  return [];
}

export function parseQuery(text) {
  const t = String(text || '').trim();
  const m = t.match(/(\d{1,3})\s*\/\s*(\d{1,3})/);
  let number, total, name = t;
  if (m) { number = m[1]; total = m[2]; name = t.replace(m[0], '').trim(); }
  else {
    const n = t.match(/(?:^|\s)#?(\d{1,3}|[A-Z]{2,4}\d{1,3})$/i);
    if (n) { number = n[1]; name = t.slice(0, n.index).trim(); }
  }
  return { name: name || undefined, number, total };
}

export async function getCard(id) {
  if (String(id).startsWith('tcgdex:')) {
    const [, lang, cid] = String(id).split(':');
    const c = await dexFetch(`/${lang}/cards/${encodeURIComponent(cid)}`);
    if (!c) throw new Error('Card not found');
    return dexCandidate(c, lang);
  }
  const j = await tcgFetch(`/cards/${encodeURIComponent(id)}`);
  return toCandidate(j.data);
}
// Price a candidate from getCard for a given variant.
export async function priceCandidate(cand, variant = '') {
  if (cand.raw?.tcgdex) return dexPrice(cand.raw.tcgdex, variant);
  return priceFor({ cardmarket: cand.raw?.cardmarket, tcgplayer: cand.raw?.tcgplayer }, variant);
}

// Pick the best GBP figure for a card and variant.
export async function priceFor(card, variant = '') {
  const { EURGBP, USDGBP, live, date } = await rates();
  const v = variant.toLowerCase();
  const cm = card.cardmarket?.prices || {};
  const tp = card.tcgplayer?.prices || {};
  const reverse = v.includes('reverse');
  const detail = { fx: { EURGBP: +EURGBP.toFixed(4), USDGBP: +USDGBP.toFixed(4), live, date } };
  let gbp = null, source = null;

  const cmTrend = reverse ? (cm.reverseHoloTrend || cm.reverseHoloAvg30) : (cm.trendPrice || cm.avg30 || cm.averageSellPrice);
  const key = reverse ? 'reverseHolofoil' : (['holofoil', 'normal', '1stEditionHolofoil', 'unlimitedHolofoil'].find(k => tp[k]) || Object.keys(tp).find(k => k !== 'reverseHolofoil'));
  const tpRow = key && tp[key];
  const cmGbp = cmTrend ? cmTrend * EURGBP : null, tpGbp = (tpRow?.market || tpRow?.mid) ? (tpRow.market || tpRow.mid) * USDGBP : null;
  if (cmTrend) detail.cardmarket = { trendEUR: cmTrend, avg30EUR: (reverse ? cm.reverseHoloAvg30 : cm.avg30) || null, lowEUR: (reverse ? cm.reverseHoloLow : cm.lowPrice) || null, updated: card.cardmarket.updatedAt };
  if (tpGbp != null) detail.tcgplayer = { marketUSD: tpRow.market ?? null, lowUSD: tpRow.low ?? null, midUSD: tpRow.mid ?? null, printing: key, updated: card.tcgplayer.updatedAt };
  // Use whichever market was updated most recently (pokemontcg.io's Cardmarket feed can lag by months).
  const age = d => d ? (Date.now() - new Date(String(d).replace(/\//g, '-'))) / 86400e3 : Infinity;
  const cmAge = age(card.cardmarket?.updatedAt), tpAge = age(card.tcgplayer?.updatedAt);
  if (cmGbp != null && (tpGbp == null || cmAge <= tpAge + 7)) { gbp = cmGbp; source = 'Cardmarket trend'; }
  else if (tpGbp != null) { gbp = tpGbp; source = 'TCGplayer market'; }
  const used = source === 'Cardmarket trend' ? cmAge : tpAge;
  if (gbp != null && used > 60) source += ` (data from ${Math.round(used / 30)} months ago)`;
  return { gbp: gbp == null ? null : Math.round(gbp * 100) / 100, source, detail };
}

async function toCandidate(c) {
  const p = await priceFor(c);
  return {
    tcg_id: c.id,
    name: c.name,
    number: c.number,
    total: c.set?.printedTotal,
    set_name: c.set?.name,
    series: c.set?.series,
    release: c.set?.releaseDate,
    rarity: c.rarity || null,
    img: c.images?.large || c.images?.small || null,
    thumb: c.images?.small || null,
    symbol: c.set?.images?.symbol || null,
    printings: Object.keys(c.tcgplayer?.prices || {}),
    value_gbp: p.gbp,
    price_source: p.source,
    links: { cardmarket: c.cardmarket?.url || null, tcgplayer: c.tcgplayer?.url || null },
    raw: { cardmarket: c.cardmarket || null, tcgplayer: c.tcgplayer || null }
  };
}

// Ask Claude to read the card in the photo.
export async function identify(base64, mime = 'image/jpeg') {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { error: 'Auto-identify is off: no ANTHROPIC_API_KEY set.' };
  const prompt = `This is a photo of a Pokémon trading card. Read it carefully and reply with JSON only, no prose:
{"name": card name in English (translate Japanese names to their official English name), including suffixes like "ex", "V", "VMAX", "Mega"; "name_ja": the name exactly as printed if the card is Japanese, else null; "number": the collector number before the slash, e.g. "199"; "total": the number after the slash, e.g. "165", or null; "set_code": the small set code printed near the number if visible, e.g. "MEW" or "M6a", or null; "language": "English" or "Japanese" or other; "rarity_guess": one of Common, Uncommon, Rare, Holo Rare, Double Rare, Ultra Rare, Illustration Rare, Special Illustration Rare, Hyper Rare, Art Rare, Special Art Rare, Promo, or null; "variant": "Holo", "Reverse Holo", "Non-holo", "Full Art" or null; "is_card": true if this is a Pokémon card at all; "confidence": 0-1}
If you cannot read a field, use null.`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
      max_tokens: 500,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } },
        { type: 'text', text: prompt }
      ] }]
    }),
    signal: AbortSignal.timeout(45000)
  });
  if (!r.ok) {
    const t = await r.text();
    console.error('Anthropic error', r.status, t.slice(0, 300));
    if (/credit balance/i.test(t)) return { error: 'Photo ID is off: the Anthropic account has no credit. Use Read number instead.' };
    return { error: 'The identify service answered ' + r.status };
  }
  const j = await r.json();
  const text = (j.content || []).map(c => c.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return { error: 'Could not read the card from that photo.' };
  try { return JSON.parse(m[0]); } catch { return { error: 'Could not read the card from that photo.' }; }
}

/* ---- Recent sales for one card: Cardmarket daily / 7-day / 30-day sale averages and TCGplayer market ---- */
const marketCache = new Map();
export async function marketFor(tcgId, variant = '') {
  const key = tcgId + '|' + variant;
  const hit = marketCache.get(key);
  if (hit && Date.now() - hit.at < 3 * 3600e3) return hit.data;
  const cand = await getCard(tcgId);
  const { EURGBP, USDGBP, live, date } = await rates();
  const v = variant.toLowerCase(), reverse = v.includes('reverse');
  let cm = null, tp = null;
  if (cand.raw?.tcgdex) {
    const c = cand.raw.tcgdex, m = c.pricing?.cardmarket, t = c.pricing?.tcgplayer || {};
    const g = k => { const x = reverse && m?.[k + '-holo'] > 0 ? m[k + '-holo'] : m?.[k]; return x > 0 ? x : null; };
    if (m) cm = { avg1: g('avg1'), avg7: g('avg7'), avg30: g('avg30'), trend: g('trend'), low: g('low'), updated: m.updated };
    const row = reverse ? (t['reverse-holofoil'] || t.reverseHolofoil || t.reverse) : (t.holofoil || t.holo || t.normal || t['1st-edition-holofoil']);
    if (row) tp = { market: row.marketPrice ?? null, low: row.lowPrice ?? null, mid: row.midPrice ?? null, updated: t.updated };
  } else {
    const m = cand.raw?.cardmarket?.prices, t = cand.raw?.tcgplayer?.prices || {};
    const p = (a, b) => { const x = reverse ? m?.[b] : m?.[a]; return x > 0 ? x : null; };
    if (m) cm = { avg1: p('avg1', 'reverseHoloAvg1'), avg7: p('avg7', 'reverseHoloAvg7'), avg30: p('avg30', 'reverseHoloAvg30'), trend: p('trendPrice', 'reverseHoloTrend'), low: p('lowPrice', 'reverseHoloLow'), updated: cand.raw.cardmarket.updatedAt };
    const k = reverse ? 'reverseHolofoil' : (['holofoil', 'normal', '1stEditionHolofoil', 'unlimitedHolofoil'].find(x => t[x]) || Object.keys(t)[0]);
    if (k && t[k]) tp = { market: t[k].market ?? null, low: t[k].low ?? null, mid: t[k].mid ?? null, updated: cand.raw.tcgplayer.updatedAt };
  }
  const toGbp = (o, rate) => o && Object.fromEntries(Object.entries(o).map(([k, x]) => [k, typeof x === 'number' ? Math.round(x * rate * 100) / 100 : x]));
  const data = { cardmarket: cm, cardmarketGBP: toGbp(cm, EURGBP), tcgplayer: tp, tcgplayerGBP: toGbp(tp, USDGBP), links: cand.links, fx: { EURGBP, USDGBP, live, date }, total: cand.total };
  marketCache.set(key, { at: Date.now(), data });
  return data;
}

/* ---- Identify by collector number: 028/086 → sets with 86 official cards → card 028 ---- */
const setsCache = {};
async function dexSets(lang) {
  const c = setsCache[lang];
  if (c && Date.now() - c.at < 24 * 3600e3) return c.sets;
  const sets = (await dexFetch(`/${lang}/sets`)) || [];
  if (sets.length) setsCache[lang] = { at: Date.now(), sets };
  return sets;
}
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const setInfo = {};
async function setAbbr(lang, id) {
  const k = lang + ':' + id;
  if (!setInfo[k]) setInfo[k] = dexFetch(`/${lang}/sets/${encodeURIComponent(id)}`).then(d => d?.abbreviation?.official || null).catch(() => null);
  return setInfo[k];
}
export async function lookupByNumber({ number, total, lang = 'en', hint = '', codes = [], debug = null }) {
  const n = String(number || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  if (!n) return [];
  const t = total ? parseInt(total, 10) : null;
  const sets = await dexSets(lang);
  const h = norm(hint);
  const named = s => h && norm(s.name).length > 2 && h.includes(norm(s.name));
  let pool = t ? sets.filter(s => s.cardCount?.official === t) : sets.filter(named);
  if (!pool.length && t) pool = sets.filter(named);
  // keep only sets named in the product you're opening (e.g. Black Bolt / White Flare for the Unova box)
  if (h && pool.some(named)) pool = pool.filter(named);
  // the set code printed by the number (BLK, WHT, MEW...) settles the rest
  const cs = codes.map(c => String(c).toUpperCase()).filter(c => /^[A-Z]{2,4}$/.test(c));
  if (cs.length && pool.length > 1) {
    const ab = await Promise.all(pool.map(s => setAbbr(lang, s.id)));
    const hit = pool.filter((s, i) => ab[i] && cs.includes(ab[i].toUpperCase()));
    if (hit.length) pool = hit;
  }
  pool = pool.map((s, i) => ({ s, i })).sort((a, b) => b.i - a.i).slice(0, 8).map(x => x.s);
  if (debug) debug.pool = pool.map(s => s.id), debug.sets = sets.length;
  const ids = [n.padStart(3, '0'), n];
  const found = await Promise.all(pool.map(async s => {
    for (const id of [...new Set(ids)]) {
      const c = await dexFetch(`/${lang}/cards/${encodeURIComponent(s.id + '-' + id)}`).catch(() => null);
      if (c) return dexCandidate(c, lang);
    }
    return null;
  }));
  return found.filter(Boolean);
}

/* ---------- chase cards: the most valuable secret rares a set can give ---------- */
const chaseCache = new Map();
async function pool6(items, fn, n = 5) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch { out[k] = null; } } }));
  return out;
}
export async function chaseFor(lang, setId, limit = 12) {
  const key = `${lang}:${setId}`, hit = chaseCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.list;
  const set = await dexFetch(`/${lang}/sets/${encodeURIComponent(setId)}`);
  if (!set) return [];
  const official = set.cardCount?.official || 0;
  const briefs = (set.cards || []).filter(c => parseInt(c.localId, 10) > official);
  const { USDGBP } = await rates();
  const full = await pool6(briefs, async b => {
    const c = await dexFetch(`/${lang}/cards/${encodeURIComponent(b.id)}`);
    if (!c) return null;
    const cand = await dexCandidate(c, lang);
    const tp = c.pricing?.tcgplayer || {}; const row = tp.holofoil || tp.holo || tp.normal;
    const usd = row?.marketPrice ?? row?.midPrice ?? null;
    const best = Math.max(cand.value_gbp || 0, usd ? usd * USDGBP : 0);
    return { tcg_id: cand.tcg_id, name: cand.name, name_local: cand.name_local, number: cand.number, total: official, rarity: cand.rarity,
      set_name: cand.set_name, img: cand.img, gbp: cand.value_gbp, usd, best: Math.round(best * 100) / 100 };
  });
  const list = full.filter(x => x && x.best > 0).sort((a, b) => b.best - a.best).slice(0, limit);
  if (list.length) chaseCache.set(key, { at: Date.now(), list });
  return list;
}
