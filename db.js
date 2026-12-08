import pg from 'pg';

const { Pool, Client } = pg;

// DATABASE_URL may point at a shared Postgres instance. DB_NAME, when set,
// makes the app create and use its own database inside that instance.
function withDatabase(url, name) {
  const u = new URL(url);
  u.pathname = '/' + name;
  return u.toString();
}

function sslFor(url) {
  // Render internal hostnames (no dot) need no SSL; external ones do.
  const host = new URL(url).hostname;
  if (process.env.PGSSL === 'disable' || host === 'localhost' || host === '127.0.0.1') return false;
  return host.includes('.') ? { rejectUnauthorized: false } : false;
}

export let pool;

export async function initDb() {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL is not set');
  const name = process.env.DB_NAME;
  let url = base;
  if (name) {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error('DB_NAME must be lowercase letters, digits and underscores');
    const admin = new Client({ connectionString: base, ssl: sslFor(base) });
    await admin.connect();
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rowCount) {
      await admin.query(`CREATE DATABASE ${name}`);
      console.log(`Created database ${name}`);
    }
    await admin.end();
    url = withDatabase(base, name);
  }
  pool = new Pool({ connectionString: url, ssl: sslFor(url), max: Number(process.env.PGPOOL_MAX) || 5 });
  await migrate();
  await seed();
}

async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS boxes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT,
      lang TEXT,
      packs INT NOT NULL DEFAULT 0,
      opened INT NOT NULL DEFAULT 0,
      paid NUMERIC(10,2) NOT NULL DEFAULT 0,
      contents TEXT,
      market TEXT,
      expect TEXT,
      sort INT NOT NULL DEFAULT 99,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS cards (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      set_name TEXT,
      number TEXT,
      rarity TEXT,
      variant TEXT,
      condition TEXT DEFAULT 'Near Mint',
      lang TEXT DEFAULT 'English',
      value_gbp NUMERIC(10,2),
      price_source TEXT,
      price_detail JSONB,
      checked_at TIMESTAMPTZ,
      notes TEXT,
      box_id TEXT REFERENCES boxes(id) ON DELETE SET NULL,
      tcg_id TEXT,
      official_img TEXT,
      links JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS photos (
      id SERIAL PRIMARY KEY,
      card_id INT REFERENCES cards(id) ON DELETE CASCADE,
      mime TEXT NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS photos_card ON photos(card_id);
    ALTER TABLE cards ADD COLUMN IF NOT EXISTS value_locked BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
}

// The four sealed products logged on 8 Dec 2026. Only inserted into an empty table.
const STARTING_BOXES = [
  { id: 'delta-reign', sort: 1, name: 'Mega Evolution: Delta Reign Booster Box', kind: 'Booster box', lang: 'English', packs: 36, paid: 230,
    contents: '36 booster packs, 10 cards each',
    market: 'US shops list it at $250–300 (released 6 Nov 2026). Checked 8 Dec 2026.',
    expect: 'About 7–8 ex, 4 Illustration Rares, 3 Ultra Rares; roughly a 1-in-3 chance of a Special Illustration Rare. Average hits about $95 a box. Chase: Mega Rayquaza ex SIR and gold Mega Rayquaza ex.' },
  { id: 'unova-heavy-hitters', sort: 2, name: 'Unova Heavy Hitters Premium Collection', kind: 'Premium collection', lang: 'English', packs: 12, paid: 155,
    contents: '6 Black Bolt + 6 White Flare packs, Zekrom ex, Reshiram ex, Victini and Zoroark promos, oversize Kyurem ex',
    market: 'TCGplayer market about $178–180; US retail $159.99. Checked 8 Dec 2026.',
    expect: 'About 2 Illustration Rares and 0–1 Ultra Rare across 12 packs; about a 1-in-7 chance of an SIR. Average about $8 a pack, so roughly $95 in packs plus the 5 promos. Chase: Victini and Zekrom ex Black White Rares.' },
  { id: '30th-celebration-jp', sort: 3, name: '30th Celebration Booster Box (M6a)', kind: 'Booster box', lang: 'Japanese', packs: 20, paid: 130,
    contents: '20 packs',
    market: 'Japanese retail ¥7,200; a Tokyo shop lists it sealed at ¥28,500 (about $185). Checked 8 Dec 2026.',
    expect: 'Guaranteed 1 SAR, about 2 classic reprints, 4–5 ex, about 4 ARs, 20 Pikachu; about a 1-in-4 chance of a Futuristic Rare. Contents about ¥24,500 at Japanese shop prices. Chase: Mew ex FUR, Pikachu ex SAR, Charizard and Lugia reprints.' },
  { id: 'sv151-pack', sort: 4, name: 'Scarlet & Violet 151 Booster Pack', kind: 'Single pack', lang: 'English', packs: 1, paid: 35,
    contents: '10 cards',
    market: 'UK shops around £17–18. Checked 8 Dec 2026.',
    expect: 'One guaranteed holo-or-better; a small chance of an SIR. Chase: Charizard ex SIR (~$375), Blastoise and Venusaur ex SIRs.' }
];

async function seed() {
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM boxes');
  if (rows[0].n > 0) return;
  for (const b of STARTING_BOXES) {
    await pool.query(
      `INSERT INTO boxes (id, name, kind, lang, packs, paid, contents, market, expect, sort)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
      [b.id, b.name, b.kind, b.lang, b.packs, b.paid, b.contents, b.market, b.expect, b.sort]
    );
  }
  console.log('Seeded starting sealed stock');
}
