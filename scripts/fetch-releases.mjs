// Scrapes the German release plan from insidekino.de into public/xinedome/releases.json.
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

// insidekino only lists future starts. Films already in cinemas are carried over from the
// previously deployed file so they stay searchable for KEEP_DAYS after release.
const PREV = 'https://schuemann.dev/xinedome/releases.json';
const KEEP_DAYS = 70;
async function previous() {
  try { const r = await fetch(PREV); if (r.ok) return (await r.json()).films || []; } catch {}
  try { return JSON.parse(await readFile(OUT, 'utf8')).films || []; } catch { return []; }
}

async function main() {
  const res = await fetch(URL_, { headers: { 'user-agent': 'release-plan-scraper' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = new TextDecoder('windows-1252').decode(await res.arrayBuffer());
  const fresh = parse(html);
  if (fresh.length < 50) throw new Error(`only ${fresh.length} films parsed, page layout probably changed`);
  const firstFresh = fresh.reduce((a, f) => f.date < a ? f.date : a, '9999');
  const cutoff = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString().slice(0, 10);
  const titles = new Set(fresh.map(f => f.title.toLowerCase()));
  const kept = (await previous()).filter(f => f.date >= cutoff && f.date < firstFresh && !titles.has(f.title.toLowerCase()));
  const films = [...kept, ...fresh].sort((a, b) => a.date.localeCompare(b.date));
  await writeFile(OUT, JSON.stringify({ source: URL_, fetched: new Date().toISOString(), films }) + '\n');
  console.log(`releases.json: ${films.length} films (${kept.length} carried over), ${films[0].date} .. ${films.at(-1).date}`);
}

if (process.argv[2]) {
  // local test: node scripts/fetch-releases.mjs file.htm
  const buf = await readFile(process.argv[2]);
  const films = parse(new TextDecoder('windows-1252').decode(buf));
  console.log(films.length, films.slice(0, 5), films.filter(f => f.cat === 'Mainstream').slice(0, 8).map(f => f.title));
} else {
  try { await main(); } catch (e) { console.warn('fetch-releases skipped:', e.message); }
}
