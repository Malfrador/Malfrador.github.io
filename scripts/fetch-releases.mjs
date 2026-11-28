// Scrapes German cinema starts into public/xinedome/releases.json: upcoming starts from
// insidekino.de, starts earlier this year (films still running) from filmstarts.de.
// Runs in the deploy workflow before the build. On any failure it leaves the existing
// (committed) file untouched and exits 0, so a broken scrape never blocks a deploy.
import { readFile, writeFile } from 'node:fs/promises';

const URL_ = 'https://insidekino.de/DStarts/DStartplan.htm';
const OUT = new URL('../public/xinedome/releases.json', import.meta.url);
const CATS = ['Mainstream', 'Family', 'Arthouse', 'Indies', 'Fremdsprache', 'Doku', 'Event'];
const HEADERS = new Set(['mainstream', 'family', 'arthouse & nische', 'indies', 'fremdsprache', 'dokus', 'events & was']);
const MONTHS = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = s => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
const text = h => decodeEntities(h.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

export function parse(html) {
  const films = [];
  let date = null;
  for (const row of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
    if (cells.length === 1) {
      const m = /(\d{1,2})\.\s*([A-Za-zäÄ]+)\s+(\d{4})/.exec(text(cells[0]));
      const mi = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
      if (mi >= 0) date = `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      continue;
    }
    if (!date || cells.length !== 7) continue;
    cells.forEach((cell, ci) => {
      for (const part of cell.split(/<br\s*\/?>/i)) {
        let t = text(part);
        if (!t) continue;
        // "Title (DIST) 16.12. 75 %" -> title = text before the last "(DIST)" group
        const m = /^(.*\S)\s*\(([^()]+)\)([^()]*)$/.exec(t);
        let title = m ? m[1] : t, dist = m ? m[2] : '', note = m ? m[3].trim() : '';
        let country = '';
        const c = ci === 4 && /^([A-ZÄÖÜ]{3,}):\s*(.+)$/.exec(title);
        if (c) { country = c[1]; title = c[2]; }
        title = title.replace(/\s+-\s*$/, '').trim();
        if (title.length < 2 || HEADERS.has(title.toLowerCase())) continue;
        films.push({ date, title, dist, cat: CATS[ci], ...(country && { country }), ...(note && { note }) });
      }
    });
  }
  return films;
}

// insidekino only lists future starts. Films already released this year come from
// filmstarts.de's monthly start lists ("Kino-Neustarts der Woche vom 5. März 2026").
const FS = 'https://www.filmstarts.de/filme-vorschau/de/monat/monat-';

export function parseFilmstartsMonth(html) {
  const films = [];
  for (const block of html.split('<h2 class="title-inter">').slice(1)) {
    const h = /Woche vom\s+(\d{1,2})\.\s*([A-Za-zä]+)\s+(\d{4})/.exec(text(block.slice(0, block.indexOf('</h2>'))));
    const mi = h ? MONTHS.indexOf(h[2].toLowerCase()) : -1;
    if (mi < 0) continue;
    const date = `${h[3]}-${String(mi + 1).padStart(2, '0')}-${h[1].padStart(2, '0')}`;
    for (const m of block.matchAll(/class="month-movies-link"[^>]*>([\s\S]*?)<\/a>/g)) {
      const title = text(m[1]);
      if (title.length >= 2) films.push({ date, title, dist: '', cat: 'Läuft' });
    }
  }
  return films;
}

async function pastStarts(before) {
  const now = new Date(), y = now.getFullYear(), films = [];
  for (let mo = 1; mo <= now.getMonth() + 1; mo++) {
    const url = `${FS}${y}-${String(mo).padStart(2, '0')}/`;
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (release-plan-scraper)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      films.push(...parseFilmstartsMonth(await r.text()));
    } catch (e) { console.warn(`filmstarts ${url}: ${e.message}`); }
  }
  return films.filter(f => f.date < before);
}

// filmstarts' weekly pages give the original title (when it differs), which OMDb needs:
// it doesn't know German titles. Fetched for WEEKS_BACK..WEEKS_AHEAD around today.
const FS_WEEK = 'https://www.filmstarts.de/filme-vorschau/de/week-';
const WEEKS_BACK = 16, WEEKS_AHEAD = 16;

export function parseFilmstartsWeek(html) {
  const out = [];
  for (const card of html.split('class="card entity-card').slice(1)) {
    const t = /class="meta-title-link"[^>]*>([\s\S]*?)<\/a>/.exec(card);
    const o = /Originaltitel:\s*<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/.exec(card);
    if (t && o) out.push({ title: text(t[1]), orig: text(o[1]) });
  }
  return out;
}

async function originalTitles() {
  const map = new Map();
  const d = new Date(); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 3) % 7));   // this week's Thursday
  for (let w = -WEEKS_BACK; w <= WEEKS_AHEAD; w++) {
    const day = new Date(d.getTime() + w * 7 * 864e5).toISOString().slice(0, 10);
    try {
      const r = await fetch(FS_WEEK + day + '/', { headers: { 'user-agent': 'Mozilla/5.0 (release-plan-scraper)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      for (const f of parseFilmstartsWeek(await r.text())) map.set(norm(f.title), f.orig);
    } catch (e) { console.warn(`filmstarts week ${day}: ${e.message}`); }
  }
  return map;
}

const norm = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

async function main() {
  const res = await fetch(URL_, { headers: { 'user-agent': 'release-plan-scraper' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = new TextDecoder('windows-1252').decode(await res.arrayBuffer());
  const fresh = parse(html);
  if (fresh.length < 50) throw new Error(`only ${fresh.length} films parsed, page layout probably changed`);
  const firstFresh = fresh.reduce((a, f) => f.date < a ? f.date : a, '9999');
  const titles = new Set(fresh.map(f => norm(f.title)));
  const seen = new Set();
  const past = (await pastStarts(firstFresh)).filter(f => {
    const k = norm(f.title); if (titles.has(k) || seen.has(k)) return false; seen.add(k); return true;
  });
  const films = [...past, ...fresh].sort((a, b) => a.date.localeCompare(b.date));
  const origs = await originalTitles();
  let withOrig = 0;
  for (const f of films) {
    const o = origs.get(norm(f.title));
    if (o && norm(o) !== norm(f.title)) { f.orig = o; withOrig++; }
  }
  await writeFile(OUT, JSON.stringify({ source: URL_ + ' + filmstarts.de', fetched: new Date().toISOString(), films }) + '\n');
  console.log(`releases.json: ${films.length} films (${past.length} already released this year, ${withOrig} with original title), ${films[0].date} .. ${films.at(-1).date}`);
}

if (process.argv[2]) {
  // local test: node scripts/fetch-releases.mjs file.htm
  const buf = await readFile(process.argv[2]);
  const films = parse(new TextDecoder('windows-1252').decode(buf));
  console.log(films.length, films.slice(0, 5), films.filter(f => f.cat === 'Mainstream').slice(0, 8).map(f => f.title));
} else {
  try { await main(); } catch (e) { console.warn('fetch-releases skipped:', e.message); }
}
