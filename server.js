import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initDb, pool } from './db.js';
import { readNumber, warmOcr } from './ocr.js';
import { searchCards, parseQuery, getCard, priceCandidate, identify, rates, marketFor, lookupByNumber, chaseFor } from './pricing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '14mb' }));

/* ---------- auth: one owner password, signed cookie ---------- */
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const COOKIE = 'mp_owner';
const sign = v => v + '.' + crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
function isOwner(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return false;
  const val = decodeURIComponent(raw.slice(COOKIE.length + 1));
  const [exp] = val.split('.');
  return sign(exp) === val && Number(exp) > Date.now();
}
function owner(req, res, next) {
  if (isOwner(req)) return next();
  res.status(401).json({ error: 'Sign in to make changes.' });
}
const tries = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const t = tries.get(ip) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 15 * 60e3) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 8) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes.' });
  const pw = String(req.body?.password || '');
  const want = process.env.ADMIN_PASSWORD || '';
  const ok = want && pw.length === want.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(want));
  if (!ok) { t.n++; tries.set(ip, t); return res.status(401).json({ error: 'Wrong password.' }); }
  tries.delete(ip);
  const exp = String(Date.now() + 90 * 86400e3);
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(sign(exp))}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${90 * 86400}`);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`);
  res.json({ ok: true });
});

const slim = list => list.map(({ raw, ...c }) => c);
const wrap = fn => (req, res) => fn(req, res).catch(e => {
  console.error(e);
  res.status(500).json({ error: e.message || 'Something went wrong.' });
});

/* ---------- read ---------- */
app.get('/api/state', wrap(async (req, res) => {
  const [b, c] = await Promise.all([
    pool.query('SELECT * FROM boxes ORDER BY sort, created_at'),
    pool.query(`SELECT c.*, (SELECT id FROM photos p WHERE p.card_id = c.id ORDER BY id DESC LIMIT 1) AS photo_id
                FROM cards c ORDER BY created_at DESC`)
  ]);
  const fx = await rates();
  res.json({
    owner: isOwner(req),
    autoId: autoIdOn(),
    fx: { EURGBP: fx.EURGBP, USDGBP: fx.USDGBP, live: fx.live, date: fx.date || null },
    boxes: b.rows.map(r => ({ ...r, paid: Number(r.paid) })),
    cards: c.rows.map(r => ({ ...r, value_gbp: r.value_gbp == null ? null : Number(r.value_gbp) }))
  });
}));

app.get('/api/photo/:id', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT mime, data FROM photos WHERE id = $1', [parseInt(req.params.id, 10)]);
  if (!rows[0]) return res.status(404).end();
  res.setHeader('Content-Type', rows[0].mime);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.end(rows[0].data);
}));

async function boxHint(id) {
  if (!id) return { hint: '', lang: 'en' };
  const { rows } = await pool.query('SELECT name, contents, lang FROM boxes WHERE id = $1', [id]);
  const b = rows[0] || {};
  return { hint: [b.name, b.contents].join(' '), lang: b.lang === 'Japanese' ? 'ja' : 'en' };
}
app.get('/api/search', wrap(async (req, res) => {
  const q = parseQuery(req.query.q);
  const { hint, lang } = await boxHint(req.query.box);
  if (!q.name && q.number) {
    let r = await lookupByNumber({ number: q.number, total: q.total, lang, hint });
    if (!req.query.box) r = r.concat(await lookupByNumber({ number: q.number, total: q.total, lang: 'ja', hint }).catch(() => []));
    if (!r.length && lang !== 'en') r = await lookupByNumber({ number: q.number, total: q.total, lang: 'en', hint });
    if (!r.length) r = await searchCards(q).catch(() => []);
    return res.json({ results: slim(r) });
  }
  res.json({ results: slim(await searchCards(q)) });
}));
app.get('/api/lookup', wrap(async (req, res) => {
  const { hint, lang } = await boxHint(req.query.box);
  const codes = String(req.query.codes || '').split(',').filter(Boolean).slice(0, 12);
  const debug = req.query.debug ? { lang, hint } : null;
  let r = await lookupByNumber({ number: req.query.number, total: req.query.total, lang, hint, codes, debug });
  if (debug) return res.json({ debug, results: slim(r) });
  if (!req.query.box) r = r.concat(await lookupByNumber({ number: req.query.number, total: req.query.total, lang: 'ja', hint, codes }).catch(() => []));
  if (!r.length && lang !== 'en') r = await lookupByNumber({ number: req.query.number, total: req.query.total, lang: 'en', hint, codes });
  res.json({ results: slim(r) });
}));

function ebayUrl(c, total) {
  const q = [c.name, c.number && (c.number + (total ? '/' + total : '')), c.lang === 'Japanese' ? 'Japanese' : c.set_name].filter(Boolean).join(' ');
  return 'https://www.ebay.co.uk/sch/i.html?_nkw=' + encodeURIComponent(q) + '&_sacat=183454&LH_Sold=1&LH_Complete=1&_sop=13';
}
app.get('/api/cards/:id/market', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM cards WHERE id = $1', [parseInt(req.params.id, 10)]);
  const c = rows[0];
  if (!c) return res.status(404).json({ error: 'No such card.' });
  let m = null, error = null;
  if (c.tcg_id) { try { m = await marketFor(c.tcg_id, c.variant || ''); } catch (e) { error = 'Couldn’t reach the price data right now.'; } }
  res.json({ ...(m || {}), error, ebay: ebayUrl(c, m?.total) });
}));

app.get('/api/market/:tcgId', wrap(async (req, res) => {
  res.json(await marketFor(String(req.params.tcgId).slice(0, 80), String(req.query.variant || '').slice(0, 30)));
}));

/* ---------- scan: photo → read card → candidates ---------- */
function splitDataUrl(s) {
  const m = String(s || '').match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) return null;
  return { mime: m[1], b64: m[2] };
}
let idOffUntil = 0;
const autoIdOn = () => !!process.env.ANTHROPIC_API_KEY && Date.now() > idOffUntil;
app.post('/api/read-number', owner, wrap(async (req, res) => {
  const img = splitDataUrl(req.body?.image);
  if (!img) return res.status(400).json({ error: 'Send a JPEG or PNG photo.' });
  const t0 = Date.now();
  const found = await Promise.race([
    readNumber(Buffer.from(img.b64, 'base64'), { whole: !!req.body?.whole }),
    new Promise(r => setTimeout(() => r('timeout'), 25000))
  ]);
  console.log('read-number', found === 'timeout' ? 'timeout' : found ? `${found.number}/${found.total} ${found.codes?.join(',')}` : 'none', Date.now() - t0 + 'ms');
  if (found === 'timeout') return res.json({ found: null, error: 'Reading took too long. Type the number instead.' });
  res.json({ found });
}));
app.post('/api/identify', owner, wrap(async (req, res) => {
  const img = splitDataUrl(req.body?.image);
  if (!img) return res.status(400).json({ error: 'Send a JPEG or PNG photo.' });
  if (!autoIdOn()) return res.json({ read: null, error: 'Photo ID is off right now.', results: [] });
  const read = await identify(img.b64, img.mime);
  if (read.error && /credit/i.test(read.error)) idOffUntil = Date.now() + 30 * 60e3;
  if (read.error) return res.json({ read: null, error: read.error, results: [] });
  if (read.is_card === false) return res.json({ read, error: 'That doesn’t look like a Pokémon card.', results: [] });
  let results = [];
  try {
    if (read.language === 'Japanese' && read.name_ja) {
      results = await searchCards({ name: read.name_ja, number: read.number }, 'ja').catch(() => []);
    }
    const en = await searchCards({ name: read.name, number: read.number, total: read.total });
    results = results.concat(en);
  }
  catch (e) { if (!results.length) return res.json({ read, error: e.message, results: [] }); }
  res.json({ read, results: slim(results) });
}));

/* ---------- cards ---------- */
const CARD_FIELDS = ['value_locked', 'name', 'set_name', 'number', 'rarity', 'variant', 'condition', 'lang', 'value_gbp', 'price_source', 'notes', 'box_id', 'tcg_id', 'official_img', 'links', 'price_detail'];
function pick(body) {
  const o = {};
  for (const k of CARD_FIELDS) if (k in body) o[k] = body[k] === '' ? null : body[k];
  if ('value_gbp' in o && o.value_gbp != null) { o.value_gbp = Number(o.value_gbp); if (!isFinite(o.value_gbp)) o.value_gbp = null; }
  for (const k of ['links', 'price_detail']) if (k in o && o[k] != null) o[k] = JSON.stringify(o[k]);
  return o;
}

app.post('/api/cards', owner, wrap(async (req, res) => {
  const body = req.body || {};
  const f = pick(body);
  if (!f.name) return res.status(400).json({ error: 'A card needs a name.' });
  if (f.tcg_id && body.reprice !== false) {
    try {
      const card = await getCard(f.tcg_id);
      const p = await priceCandidate(card, f.variant || '');
      if (p.gbp != null && body.manual_value !== true) { f.value_gbp = p.gbp; f.price_source = p.source; }
      f.price_detail = JSON.stringify(p.detail);
      f.links = JSON.stringify(card.links);
      f.official_img = f.official_img || card.img;
    } catch (e) { console.warn('price on add failed', e.message); }
  }
  f.checked_at = new Date();
  const keys = Object.keys(f);
  const { rows } = await pool.query(
    `INSERT INTO cards (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`,
    keys.map(k => f[k])
  );
  const id = rows[0].id;
  const img = splitDataUrl(body.photo);
  if (img) await pool.query('INSERT INTO photos (card_id, mime, data) VALUES ($1,$2,$3)', [id, img.mime, Buffer.from(img.b64, 'base64')]);
  res.json({ id });
}));

app.patch('/api/cards/:id', owner, wrap(async (req, res) => {
  const f = pick(req.body || {});
  if ('value_gbp' in f && /estimate|sold|sale|research/i.test(f.price_source || '')) f.value_locked = true;
  const keys = Object.keys(f);
  const id = parseInt(req.params.id, 10);
  if (keys.length) await pool.query(`UPDATE cards SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map(k => f[k])]);
  const img = splitDataUrl(req.body?.photo);
  if (img) await pool.query('INSERT INTO photos (card_id, mime, data) VALUES ($1,$2,$3)', [id, img.mime, Buffer.from(img.b64, 'base64')]);
  res.json({ ok: true });
}));

app.delete('/api/cards/:id', owner, wrap(async (req, res) => {
  await pool.query('DELETE FROM cards WHERE id = $1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

async function reprice(row, { force = false } = {}) {
  if (!row.tcg_id) return false;
  if (row.value_locked && !force) return false;
  const card = await getCard(row.tcg_id);
  const p = await priceCandidate(card, row.variant || '');
  if (p.gbp == null) return false;
  await pool.query('UPDATE cards SET value_gbp=$2, price_source=$3, price_detail=$4, checked_at=now(), links=$5, value_locked=false WHERE id=$1',
    [row.id, p.gbp, p.source, JSON.stringify(p.detail), JSON.stringify(card.links)]);
  return true;
}
app.post('/api/cards/:id/reprice', owner, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM cards WHERE id = $1', [parseInt(req.params.id, 10)]);
  if (!rows[0]) return res.status(404).json({ error: 'No such card.' });
  res.json({ updated: await reprice(rows[0], { force: true }) });
}));
app.post('/api/reprice-all', owner, wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM cards WHERE tcg_id IS NOT NULL');
  let n = 0;
  let kept = 0;
  for (const r of rows) { if (r.value_locked) { kept++; continue; } try { if (await reprice(r)) n++; } catch (e) { console.warn('reprice', r.id, e.message); } }
  res.json({ updated: n, of: rows.length - kept, kept });
}));

/* ---------- boxes ---------- */
app.post('/api/boxes', owner, wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'Give the product a name.' });
  const id = (String(b.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'box') + '-' + crypto.randomBytes(2).toString('hex');
  await pool.query(`INSERT INTO boxes (id, name, kind, lang, packs, paid, contents, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, b.name, b.kind || null, b.lang || 'English', parseInt(b.packs, 10) || 1, Number(b.paid) || 0, b.contents || null, 50]);
  res.json({ id });
}));
app.patch('/api/boxes/:id', owner, wrap(async (req, res) => {
  const allowed = ['name', 'kind', 'lang', 'packs', 'opened', 'paid', 'contents', 'market', 'expect', 'sort'];
  const f = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
  if ('opened' in f) f.opened = Math.max(0, parseInt(f.opened, 10) || 0);
  const keys = Object.keys(f);
  if (!keys.length) return res.json({ ok: true });
  await pool.query(`UPDATE boxes SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [req.params.id, ...keys.map(k => f[k])]);
  res.json({ ok: true });
}));
app.delete('/api/boxes/:id', owner, wrap(async (req, res) => {
  await pool.query('DELETE FROM boxes WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

app.get('/healthz', (req, res) => res.send('ok'));
const VER = (process.env.RENDER_GIT_COMMIT || String(Date.now())).slice(0, 10);
const INDEX = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8')
  .replace('/app.js"', `/app.js?v=${VER}"`).replace('/app.css"', `/app.css?v=${VER}"`);
const sendIndex = (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('html').send(INDEX); };
app.get(['/', '/index.html'], sendIndex);
app.use(express.static(path.join(__dirname, 'public'), { index: false, maxAge: '1y', setHeaders: (res, p) => { if (!/\.(js|css)$/.test(p)) res.setHeader('Cache-Control', 'public, max-age=3600'); } }));
app.get('*', sendIndex);

const port = process.env.PORT || 3000;
/* ---------- what each box can give ---------- */
const BOX_SETS = { 'delta-reign': [['en', 'me06']], 'unova-heavy-hitters': [['en', 'sv10.5b'], ['en', 'sv10.5w']], '30th-celebration-jp': [['ja', 'M6a']], 'sv151-pack': [['en', 'sv03.5']] };
async function chaseAll() {
  const out = {};
  for (const [box, sets] of Object.entries(BOX_SETS)) {
    const lists = [];
    for (const [lang, id] of sets) { try { lists.push(...await chaseFor(lang, id, 12)); } catch (e) { console.warn('chase', id, e.message); } }
    out[box] = lists.sort((a, b) => b.best - a.best).slice(0, 12);
  }
  return out;
}
app.get('/api/chase', wrap(async (req, res) => { res.json(await chaseAll()); }));

/* ---------- one-off data fixes (each runs once) ---------- */
const BOX_FOR_SET = [[/delta reign/i, 'delta-reign'], [/30th/i, '30th-celebration-jp'], [/^151$/i, 'sv151-pack'], [/black bolt|white flare/i, 'unova-heavy-hitters']];
// US TCGplayer market for the Japanese M6a cards, from a price guide updated 7 Dec 2026.
const JP_US = { '076': 1.45, '105': 2.98, '106': 3.30, '114': 2.20, '118': 1.76, '132': 17.45, '134': 26.90, '158': 5.02 };
const GRADING = {
  'sv10.5w-151': 'Grading: worth it if flawless. PSA 10 about $330; about 1 in 5 graded copies gets a 10.',
  'sv10.5b-110': 'Grading: worth it if flawless. PSA 10 about $305.',
  'M6a-132': 'Grading: worth it if flawless. PSA 9 about $53, PSA 10 $141–194.',
  'sv10.5b-158': 'Grading: good bet. About 63% of graded copies get a PSA 10 ($73–90).',
  'me06-111': 'Grading: only if perfect. PSA 10 $50–81.',
  'me06-108': 'Grading: a gamble. PSA 10 about $52, no gem-rate data yet.',
  'sv10.5b-149': 'Grading: no. Only about 11% get a PSA 10.'
};
async function once(key, fn) {
  const { rowCount } = await pool.query('SELECT 1 FROM meta WHERE key=$1', [key]);
  if (rowCount) return;
  await fn();
  await pool.query('INSERT INTO meta (key) VALUES ($1) ON CONFLICT DO NOTHING', [key]);
  console.log('data fix done:', key);
}
async function fixes() {
  await once('2026-12-08-prices', async () => {
    const { rows } = await pool.query('SELECT * FROM cards');
    const fx = await rates();
    for (const c of rows) {
      const set = { };
      // old pokemontcg.io ids (stale prices) -> TCGdex
      const m = /^([rz])sv10pt5-(\d+)$/.exec(c.tcg_id || '');
      if (m) { set.tcg_id = `tcgdex:en:sv10.5${m[1] === 'z' ? 'b' : 'w'}-${String(m[2]).padStart(3, '0')}`; set.number = String(m[2]).padStart(3, '0'); }
      if (/^tcgdex:ja:/.test(c.tcg_id || '')) set.lang = 'Japanese';
      if (!c.box_id) { const hit = BOX_FOR_SET.find(([re]) => re.test(c.set_name || '')); if (hit) set.box_id = hit[1]; }
      const key = (set.tcg_id || c.tcg_id || '').replace(/^tcgdex:\w+:/, '');
      if (GRADING[key] && !(c.notes || '').includes('Grading:')) set.notes = [c.notes, GRADING[key]].filter(Boolean).join('\n');
      const jm = /^tcgdex:ja:M6a-(\d+)$/.exec(c.tcg_id || '');
      if (jm && JP_US[jm[1]] != null) {
        set.value_gbp = Math.round(JP_US[jm[1]] * fx.USDGBP * 100) / 100;
        set.price_source = 'TCGplayer US market (researched, 7 Dec 2026)';
        set.value_locked = true; set.checked_at = new Date();
      }
      const keys = Object.keys(set);
      if (keys.length) await pool.query(`UPDATE cards SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [c.id, ...keys.map(k => set[k])]);
      if (set.tcg_id) { try { await reprice({ ...c, ...set }); } catch (e) { console.warn('fix reprice', c.id, e.message); } }
    }
  });
}

initDb()
  .then(() => fixes().catch(e => console.warn('fixes failed', e.message)))
  .then(() => app.listen(port, () => { console.log('My Pulls on :' + port); warmOcr(); chaseAll().then(() => console.log('chase lists ready')).catch(e => console.warn('chase warm', e.message)); }))
  .catch(e => { console.error('Startup failed:', e); process.exit(1); });
