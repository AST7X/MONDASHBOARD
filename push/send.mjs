// Envoie les notifications push du Dashboard (lancé par GitHub Actions).
// La configuration vient du secret DASH_PUSH, copié depuis le Dashboard.
import fs from 'node:fs';
import webpush from 'web-push';
import { XMLParser } from 'fast-xml-parser';

const RAW = (process.env.DASH_PUSH || '').trim();
if (!RAW) { console.log('Secret DASH_PUSH absent : rien à envoyer.'); process.exit(0); }

let cfg;
try { cfg = JSON.parse(RAW.startsWith('{') ? RAW : Buffer.from(RAW, 'base64').toString('utf8')); }
catch { console.error('DASH_PUSH illisible : recopie le code depuis le Dashboard.'); process.exit(1); }

const SITE = 'https://ast7x.github.io/MONDASHBOARD/';
webpush.setVapidDetails(SITE, cfg.vapid.pub, cfg.vapid.priv);

const DIR = '.push-state', FILE = DIR + '/state.json';
let st = { seen: {}, sent: {}, recent: [] };
try { st = { ...st, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}

const tz = cfg.tz || 'UTC';
const parts = Object.fromEntries(new Intl.DateTimeFormat('fr-FR', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(p => [p.type, p.value]));
const day = `${parts.year}-${parts.month}-${parts.day}`, hm = `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
console.log(`Heure locale ${day} ${hm} (${tz})`);

const out = [];
const add = (title, body, tag, url) => out.push({ title, body, tag, url: url || SITE });

// 1. Nouvelles publications des médias
const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@' });
const arr = x => (x == null ? [] : Array.isArray(x) ? x : [x]);
const txt = x => (x == null ? '' : typeof x === 'object' ? String(x['#text'] ?? '') : String(x)).trim();
async function readFeed(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (Dashboard notifications)' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = xml.parse(await r.text());
    const items = d.rss ? arr(d.rss.channel?.item) : d.feed ? arr(d.feed.entry) : arr(d['rdf:RDF']?.item);
    return items.slice(0, 15).map(e => {
      let link = e.link;
      if (Array.isArray(link)) link = link.find(l => !l['@rel'] || l['@rel'] === 'alternate') || link[0];
      link = typeof link === 'object' ? link['@href'] || txt(link) : txt(link);
      return { k: txt(e.guid) || txt(e.id) || link, t: txt(e.title), l: link };
    });
  } finally { clearTimeout(t); }
}
let fresh = [];
for (const f of cfg.feeds || []) {
  try {
    const items = await readFeed(f.f), seen = new Set(st.seen[f.f] || []);
    const nw = st.seen[f.f] ? items.filter(x => x.k && !seen.has(x.k)) : [];
    st.seen[f.f] = [...new Set(items.map(x => x.k).concat(st.seen[f.f] || []))].slice(0, 60);
    nw.forEach(x => fresh.push({ ...x, n: f.n, yt: /youtube\.com/.test(f.f) }));
  } catch (e) { console.log(`Flux illisible (${f.n}) : ${e.message}`); }
}
if (cfg.md !== 0) {
  if (fresh.length && fresh.length <= 3) fresh.forEach(x => add((x.yt ? '📺 Nouvelle vidéo · ' : '📰 Nouvel article · ') + x.n, x.t, 'm-' + x.k.slice(-40), x.l));
  else if (fresh.length) add(`📺 ${fresh.length} nouvelles publications`, [...new Set(fresh.map(x => x.n))].slice(0, 4).join(', '), 'media', SITE + '#medias');
}
st.recent = fresh.map(x => ({ n: x.n, d: day })).concat(st.recent || []).slice(0, 80);

// 2. Rappels à heure fixe (une fois par jour)
const once = (id, fn) => { const k = id + ':' + day; if (st.sent[k]) return; st.sent[k] = 1; fn(); };
if (cfg.mt !== 0 && hm >= (cfg.m || '08:00') && hm < '12:00') once('morning', () => {
  const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const r = (st.recent || []).filter(x => x.d >= y), who = [...new Set(r.map(x => x.n))];
  add('☀️ Programme du jour', 'Ouvre ton Dashboard pour voir tes tâches, projets et rendez-vous.' + (r.length ? ` ${r.length} nouveauté${r.length > 1 ? 's' : ''} dans tes médias : ${who.slice(0, 3).join(', ')}.` : ''), 'morning');
});
if (cfg.hab !== 0 && hm >= (cfg.h || '21:00')) once('habits', () => add('✅ Habitudes du jour', 'Pense à cocher tes habitudes avant de dormir.', 'habits', SITE + '#focus'));
const wd = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(new Date());
if (cfg.wk !== 0 && wd === 'Sun' && hm >= '18:00') once('week', () => add('📝 Bilan de la semaine', 'Prends 5 minutes pour faire le point sur ta semaine et fixer tes 3 priorités.', 'week', SITE + '#perso'));
for (const k of Object.keys(st.sent)) if (k.slice(-10) < day) delete st.sent[k];

if (process.env.MANUAL === 'true') add('🔔 Notifications actives', 'Ton Dashboard peut t’envoyer des notifications, même appli fermée.', 'test');

// 3. Envoi
let ok = 0;
for (const sub of cfg.subs || []) for (const n of out) {
  try { await webpush.sendNotification(sub, JSON.stringify(n), { TTL: 86400, urgency: 'normal' }); ok++; }
  catch (e) { console.log(`Envoi refusé (${e.statusCode || e.message})${[404, 410].includes(e.statusCode) ? ' : abonnement expiré, réactive les notifications sur le téléphone et recopie le code.' : ''}`); }
}
console.log(`${out.length} notification(s) préparée(s), ${ok} envoyée(s), ${fresh.length} nouvelle(s) publication(s).`);
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(FILE, JSON.stringify(st));
