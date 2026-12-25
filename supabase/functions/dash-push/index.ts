// Notifications du Dashboard, même appli fermée.
// Appelée toutes les 15 min par pg_cron (en-tête x-cron-key), ou par l'appli pour un seul appareil ({ run: id }).
import webpush from "npm:web-push@3.6.7";
import { XMLParser } from "npm:fast-xml-parser@4.5.0";

const SITE = "https://ast7x.github.io/MONDASHBOARD/";
const URL_ = Deno.env.get("SUPABASE_URL")!, KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, apikey, authorization, x-client-info", "access-control-allow-methods": "POST, OPTIONS" };
const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "content-type": "application/json" } });

async function rpc(fn: string, args: Record<string, unknown> = {}) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: KEY, authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify(args) });
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${await r.text()}`);
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@" });
const arr = (x: any) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const txt = (x: any) => (x == null ? "" : typeof x === "object" ? String(x["#text"] ?? "") : String(x)).trim();
const feedCache = new Map<string, Promise<any[]>>();
function readFeed(url: string) {
  if (!feedCache.has(url)) feedCache.set(url, (async () => {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { "user-agent": "Mozilla/5.0 (Dashboard notifications)" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = xml.parse(await r.text());
    const items = d.rss ? arr(d.rss.channel?.item) : d.feed ? arr(d.feed.entry) : arr(d["rdf:RDF"]?.item);
    return items.slice(0, 15).map((e: any) => {
      let link = e.link;
      if (Array.isArray(link)) link = link.find((l: any) => !l["@rel"] || l["@rel"] === "alternate") || link[0];
      link = typeof link === "object" ? link["@href"] || txt(link) : txt(link);
      return { k: txt(e.guid) || txt(e.id) || link, t: txt(e.title), l: link };
    });
  })());
  return feedCache.get(url)!;
}

const dayDiff = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
const list = (a: string[], n = 3) => a.slice(0, n).join(", ") + (a.length > n ? "…" : "");

// Envoi suivi : chaque notification est notée, l'iPhone confirme ensuite l'affichage (dash_push_ack).
// Renvoie "ok", "gone" (abonnement mort) ou "ko" (refus ou panne : à retenter).
async function push(id: string, sub: any, n: any, ttl: number): Promise<string> {
  const no = await rpc("dash_srv_out", { p_id: id, p_msg: n }).catch((e) => { console.log("journal", String(e)); return null; });
  let code = 0;
  for (let i = 0; i < 2; i++) {
    try { const r = await webpush.sendNotification(sub, JSON.stringify({ ...n, n: no }), { TTL: ttl, urgency: "high" }); code = r.statusCode; break; }
    catch (e: any) { code = e.statusCode || 0; console.log("envoi refusé", code, String(e.body || e.message).slice(0, 200)); if (code >= 400 && code < 500) break; }
  }
  if (no) await rpc("dash_srv_out_res", { p_n: no, p_http: code }).catch(() => {});
  return code >= 200 && code < 300 ? "ok" : [404, 410].includes(code) ? "gone" : "ko";
}

async function handle(row: any, manual: boolean) {
  const cfg = row.cfg || {}, st = { seen: {}, sent: {}, recent: [], ...(row.state || {}) } as any;
  const tz = cfg.tz || "Europe/Paris";
  const P = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  const day = `${P.year}-${P.month}-${P.day}`, hm = `${P.hour === "24" ? "00" : P.hour}:${P.minute}`;
  const out: any[] = [];
  const add = (title: string, body: string, tag: string, url?: string) => out.push({ title, body, tag, url: url || SITE });
  const once = (id: string, fn: () => void) => { const k = id + ":" + day; if (st.sent[k]) return; st.sent[k] = 1; fn(); };

  if (!st.test) { st.test = 1; add("🔔 Notifications actives", "Ton Dashboard t’enverra ses notifications, même appli fermée.", "test"); }

  // 1. Médias
  const fresh: any[] = [];
  for (const f of cfg.feeds || []) {
    try {
      const items = await readFeed(f.f), prev = st.seen[f.f], seen = new Set(prev || []);
      if (prev) items.filter((x: any) => x.k && !seen.has(x.k)).forEach((x: any) => fresh.push({ ...x, n: f.n, yt: /youtube\.com/.test(f.f) }));
      st.seen[f.f] = [...new Set(items.map((x: any) => x.k).concat(prev || []))].slice(0, 60);
    } catch (e) { console.log(`flux illisible ${f.n}: ${e}`); }
  }
  for (const k of Object.keys(st.seen)) if (!(cfg.feeds || []).some((f: any) => f.f === k)) delete st.seen[k];
  if (cfg.md !== 0) {
    if (fresh.length && fresh.length <= 3) fresh.forEach((x) => add((x.yt ? "📺 Nouvelle vidéo · " : "📰 Nouvel article · ") + x.n, x.t, "m-" + String(x.k).slice(-40), x.l));
    else if (fresh.length) add(`📺 ${fresh.length} nouvelles publications`, list([...new Set(fresh.map((x) => x.n))], 4), "media", SITE + "#medias");
  }
  st.recent = fresh.map((x) => ({ n: x.n, d: day })).concat(st.recent || []).slice(0, 80);

  // 2. Matin : programme du jour + rappels de projets
  const morning = hm >= (cfg.m || "08:00") && hm < "12:00";
  const proj = (cfg.proj || []).filter((p: any) => p.due).map((p: any) => ({ ...p, d: dayDiff(day, p.due) }));
  if (cfg.mt !== 0 && morning) once("morning", () => {
    const ev = (cfg.ev || {})[day] || [], y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const rec = (st.recent || []).filter((x: any) => x.d >= y), who = [...new Set(rec.map((x: any) => x.n))] as string[];
    const parts: string[] = [];
    if (ev.length) parts.push(`📅 ${list(ev)}`);
    const td = proj.filter((p: any) => p.d === 0); if (td.length) parts.push(`🎯 À rendre : ${list(td.map((p: any) => p.t))}`);
    if (cfg.td) parts.push(`☑️ ${cfg.td} tâche${cfg.td > 1 ? "s" : ""}`);
    if (rec.length) parts.push(`📺 ${rec.length} nouveauté${rec.length > 1 ? "s" : ""} (${list(who)})`);
    add("☀️ Ta journée", parts.length ? parts.join(" · ") : "Rien d’urgent aujourd’hui. Bonne journée !", "morning");
  });
  if (cfg.pr !== 0 && morning) once("proj", () => {
    const late = proj.filter((p: any) => p.d < 0), soon = proj.filter((p: any) => p.d > 0 && p.d === (p.rm ?? 1));
    if (late.length) add(`⚠️ ${late.length} projet${late.length > 1 ? "s" : ""} en retard`, list(late.map((p: any) => `${p.t} (${-p.d} j)`)), "proj-late", SITE + "#projets");
    soon.forEach((p: any) => add(p.d === 1 ? "⏰ À rendre demain" : `⏰ À rendre dans ${p.d} jours`, p.t, "proj-" + p.t.slice(0, 30), SITE + "#projets"));
  });
  // veille au soir : projets pour demain
  if (cfg.pr !== 0 && hm >= "19:00") once("projeve", () => {
    const tm = proj.filter((p: any) => p.d === 1);
    if (tm.length) add("🌙 Demain, à rendre", list(tm.map((p: any) => p.t)), "proj-eve", SITE + "#projets");
  });
  if (cfg.hab !== 0 && hm >= (cfg.h || "21:00")) once("habits", () => {
    const left: string[] = Array.isArray(cfg.hbt) ? cfg.hbt : [];
    if (Array.isArray(cfg.hbt) && !left.length) return; // tout est déjà coché
    add("✅ Habitudes du jour", left.length ? `${left.length} sans réponse : ${list(left)}. Fait ou pas fait ?` : "Pense à cocher tes habitudes avant de dormir.", "habits", SITE + "#focus");
  });
  if (cfg.hab !== 0 && cfg.hbn && P.weekday === "Mon" && morning) once("habweek", () => {
    const lastMon = new Date(Date.parse(day + "T12:00:00Z") - 7 * 864e5).toISOString().slice(0, 10), w = cfg.hbw || {};
    if (w.w === lastMon && w.n) add(`📊 Habitudes : ${w.met}/${w.n} respectée${w.met > 1 ? "s" : ""}`, list((w.l || []).map((x: any) => `${x.ok >= x.g ? "✓" : "✗"} ${x.n} ${x.ok}/${x.g}`), 4) + (w.met === w.n ? " 🏆" : ""), "habweek", SITE + "#focus");
    else add("📊 Bilan des habitudes", "Ouvre le Dashboard pour voir si tu as respecté tes habitudes la semaine dernière.", "habweek", SITE + "#focus");
  });
  // pas du jour, le soir (données envoyées par le raccourci iPhone)
  if (cfg.stp && /^[0-9a-f]{32}$/.test(cfg.hk || "") && hm >= (cfg.stt || "20:30") && !st.sent["steps:" + day]) {
    const h = await rpc("dash_srv_health", { p_id: cfg.hk, p_day: day }).catch(() => null);
    if (h && h.s != null) {
      st.sent["steps:" + day] = 1;
      const g = +cfg.hg || 10000, n = (x: number) => Math.round(x).toLocaleString("fr-FR"), kc = h.k ? ` · ${n(h.k)} kcal brûlées` : "";
      if (h.s >= g) add("🎉 Objectif de pas atteint !", `${n(h.s)} pas aujourd’hui${kc}. Bravo !`, "steps", SITE + "#sante");
      else { const r = g - h.s, mn = Math.max(5, Math.round(r / 100 / 5) * 5); add(`👟 Encore ${n(r)} pas`, `Tu es à ${n(h.s)} / ${n(g)} pas aujourd’hui${kc}. Une marche d’environ ${mn} min et c’est bon !`, "steps", SITE + "#sante"); }
    }
  }
  // bilan santé du lundi : semaine passée vs semaine d'avant
  if (cfg.hrp !== 0 && /^[0-9a-f]{32}$/.test(cfg.hk || "") && P.weekday === "Mon" && morning && !st.sent["hweek:" + day]) {
    const D = (n: number) => new Date(Date.parse(day + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
    const r = await rpc("dash_srv_health_range", { p_id: cfg.hk, p_from: D(-14), p_to: D(-1) }).catch(() => null);
    if (Array.isArray(r)) {
      st.sent["hweek:" + day] = 1;
      const g = +cfg.hg || 10000, n = (x: number) => Math.round(x).toLocaleString("fr-FR");
      const wk = (a: string, b: string) => { const x = r.filter((y: any) => y.d >= a && y.d <= b && y.s != null); return { n: x.length, avg: x.length ? x.reduce((s: number, y: any) => s + +y.s, 0) / x.length : 0, ok: x.filter((y: any) => +y.s >= g).length }; };
      const A = wk(D(-7), D(-1)), B = wk(D(-14), D(-8)), sl = cfg.slw && cfg.slw.w === D(-7) && cfg.slw.n ? cfg.slw.a : 0;
      if (A.n || sl) {
        const parts: string[] = [];
        if (A.n) parts.push(`👟 ${n(A.avg)} pas/jour${B.avg ? ` (${A.avg >= B.avg ? "+" : "−"}${Math.abs(Math.round((A.avg - B.avg) / B.avg * 100))} %)` : ""}`, `🎯 objectif ${A.ok}/${A.n} j`);
        if (sl) parts.push(`😴 ${Math.floor(sl)} h ${String(Math.round((sl % 1) * 60)).padStart(2, "0")} de sommeil en moyenne`);
        add("❤️ Ton bilan santé de la semaine", parts.join(" · "), "hweek", SITE + "#sante");
      }
    }
  }
  // abonnements : prévenir la veille du prélèvement
  if (cfg.sbn !== 0 && Array.isArray(cfg.subs) && cfg.subs.length && hm >= "09:00" && hm < "21:00") once("subs", () => {
    const T = new Date(Date.parse(day + "T12:00:00Z") + 864e5), ty = T.getUTCFullYear(), tm = T.getUTCMonth(), td = T.getUTCDate(), dim = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
    const due = cfg.subs.filter((x: any) => (x.c === "y" ? +x.m === tm + 1 : true) && Math.min(+x.d || 1, dim) === td);
    const n = (x: number) => (Math.round(x * 100) / 100).toLocaleString("fr-FR") + " " + (cfg.cur || "€");
    if (due.length === 1) add("💳 Prélèvement demain", `${due[0].t} · ${n(+due[0].a)}`, "subs", SITE + "#analyse");
    else if (due.length) add(`💳 ${due.length} prélèvements demain`, list(due.map((x: any) => `${x.t} ${n(+x.a)}`), 4) + ` · total ${n(due.reduce((s: number, x: any) => s + +x.a, 0))}`, "subs", SITE + "#analyse");
  });
  // rappel du matin pour noter sa nuit
  if (cfg.sln && cfg.sld !== day && hm >= (cfg.slt || "09:30") && hm < "13:00") once("sleep", () => add("😴 Comment as-tu dormi ?", "Note tes heures de sommeil en 2 secondes dans l’onglet Santé.", "sleep", SITE + "#sante"));
  // notes du soir : rappel pour écrire + relecture de la dernière note
  if (cfg.nbn === 1 && cfg.nbd !== day && hm >= (cfg.nbt || "21:30")) once("notes", () => {
    const x = cfg.nbx, y = new Date(Date.parse(day + "T12:00:00Z") - 864e5).toISOString().slice(0, 10);
    const quand = x ? (x.d === y ? "Hier" : "Le " + new Date(x.d + "T12:00:00Z").toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" })) : "";
    add("📝 Tes notes du soir", x && x.t ? `${quand}, tu as écrit : « ${x.t.length > 140 ? x.t.slice(0, 140) + "…" : x.t} » · Et aujourd’hui, que retiens-tu ?` : "Qu’est-ce que tu retiens de ta journée ? Prends 2 minutes pour l’écrire.", "notes", SITE + "#perso");
  });
  if (cfg.wk !== 0 && P.weekday === "Sun" && hm >= "18:00") once("week", () => add("📝 Bilan de la semaine", "Prends 5 minutes pour faire le point et fixer tes 3 priorités.", "week", SITE + "#perso"));
  for (const k of Object.keys(st.sent)) if (k.slice(-10) < day) delete st.sent[k];

  // 3. Envoi
  let sent = 0, gone = false;
  for (const n of out) {
    const r = await push(row.id, row.sub, n, 86400);
    if (r === "ok") sent++; else if (r === "gone") { gone = true; break; }
  }
  if (gone) await rpc("dash_srv_drop", { p_id: row.id });
  await rpc("dash_srv_state", { p_id: row.id, p_state: st });
  return { sent, gone, manual };
}

// Dernières vidéos de chaînes YouTube, pour l'onglet Médias ({ yt: ["UC…"] }).
async function ytChannel(id: string) {
  const r = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, { signal: AbortSignal.timeout(10000), headers: { "user-agent": "Mozilla/5.0 (Dashboard)" } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const d = xml.parse(await r.text()).feed || {};
  return {
    n: txt(d.title),
    v: arr(d.entry).slice(0, 8).map((e: any) => {
      const g = e["media:group"] || {}, vid = txt(e["yt:videoId"]);
      return { id: vid, t: txt(e.title), d: txt(e.published), i: `https://i.ytimg.com/vi/${vid}/mqdefault.jpg`, vu: +(g["media:community"]?.["media:statistics"]?.["@views"] || 0), sh: /\/shorts\//.test(JSON.stringify(e.link || "")) };
    }),
  };
}


// SMS Orange Money reçu (déclencheur SQL) : notification immédiate.
function omNum(x: string) { let s = String(x || "").replace(/\s/g, ""); if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, ""); else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ""); else s = s.replace(",", "."); return parseFloat(s) || 0; }
function omHash(s: string) { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
// Prix réel d'un achat par carte : baisse du solde de la carte, sinon conversion (1 € = 655,957 FCFA).
function omCard(o: any, prev: number | null) {
  const cv = o.cu === "EUR" ? o.am * 655.957 : /^(XOF|FCFA|CFA)$/.test(o.cu) ? o.am : 0, df = prev != null && o.card != null ? prev - o.card : 0;
  return Math.round(df > 0 && (!cv || Math.abs(df - cv) <= cv * .25) ? df : cv);
}
// Lit un SMS (mêmes règles que omParse dans l'appli) : d = sortie, x = annulation, r = carte rechargée, c = achat par carte.
// Recharger la carte Mastercard déplace l'argent : seuls les frais sont une dépense.
function omOp(body: string): any {
  // Wave, saisi dans le raccourci iPhone : WAVE|type|montant|date
  const w = String(body || "").match(/^WAVE\|(d|i|g|s|om|to)\|(\d+)\|/);
  if (w) return { k: w[1] === "d" ? "d" : "w", wv: w[1], id: "h" + omHash(body), a: w[1] === "d" ? +w[2] : 0, am: +w[2], who: "" };
  const b = String(body || "").replace(/\s+/g, " ").trim(), A = "(\\d[\\d\\s.,]*\\d|\\d)\\s*(?:FCFA|XOF)";
  const R = (re: string) => b.match(new RegExp(re, "i")), T = "([A-Z]{2}\\d{6}\\.\\d{4}\\.[A-Z0-9]+)";
  if (!/FCFA|XOF/i.test(b) || /en cours/i.test(b)) return null;
  const id = (R("ID\\s*:?\\s*" + T) || [])[1] || "h" + omHash(b);
  let m;
  if (/annul/i.test(b) && /succ|effectu/i.test(b)) { const r = R("transaction\\s+" + T); m = R("de " + A); return r && m ? { k: "x", id, ref: r[1], a: omNum(m[1]), who: "" } : null; }
  if (/carte/i.test(b) && /recharg/i.test(b)) { m = R("nouveau solde\\s*:?\\s*" + A); return m ? { k: "r", id, card: omNum(m[1]), who: "" } : null; }
  if ((m = b.match(/votre paiement de ([\d.,\s]*\d)\s*([A-Z]{3,4}) chez (.+?) a [ée]t[ée] effectu/i))) { const c = R("nouveau solde est de\\s*" + A); return { k: "c", id, am: omNum(m[1]), px: m[1].trim().replace(".", ","), cu: m[2].toUpperCase(), who: m[3].trim(), card: c ? omNum(c[1]) : null }; }
  const f = R("frais\\s*:?\\s*" + A), fee = f ? omNum(f[1]) : 0, out = (a: string, who = "") => ({ k: "d", id, a: omNum(a) + fee, who });
  if ((m = R("transfert de " + A + " vers (?:le )?(\\+?\\d[\\d ]*\\d)"))) return out(m[1], m[2].replace(/\s/g, ""));
  if ((m = R("paiement de " + A + " (?:chez|a|à) (.+?) effectu"))) return /mastercard/i.test(m[2]) ? { k: "d", id, a: fee, mv: omNum(m[1]), who: "" } : out(m[1], m[2].trim());
  if (R("d[ée]p[ôo]t de " + A) || R("(?:re[çc]u|recevez|reception)[^0-9]{0,40}" + A)) return null;
  if ((m = R("(?:retrait|achat|paiement|facture|forfait|pass|recharge) de " + A))) return out(m[1]);
  return null;
}
const omKnown = (cfg: any, who: string) => (who && cfg.omr && cfg.omr[omHash(who)]) || "";
// Dépenses du mois = total connu de l'appli + SMS arrivés depuis qu'elle l'a calculé. px : prix réel de chaque achat par carte.
function budSpent(cfg: any, day: string, sms: string[]) {
  const bl = cfg.bl || {}, same = bl.m === day.slice(0, 7), ops = new Map<string, any>(), px: Record<string, number> = {};
  let d = same ? +bl.d || 0 : 0, cb: number | null = bl.cb ?? null;
  for (const b of sms) {
    const o = omOp(b); if (!o || ops.has(o.id)) continue;
    if (o.k === "c") { o.a = px[o.id] = omCard(o, cb); }
    if (o.card != null) cb = o.card;
    if (o.k === "r") ops.set(o.id, { a: 0 });
    // argent passé d'Orange Money à Wave : la sortie Orange Money n'était pas une dépense
    else if (o.wv === "om") { const r = [...ops.values()].reverse().find((x) => !x.wv && x.a >= o.am && x.a <= o.am * 1.03 + 1); if (r) r.a -= o.am; else if (same) d -= o.am; ops.set(o.id, { a: 0, wv: 1 }); }
    else if (o.k === "x") { const r = ops.get(o.ref); if (r) r.a = 0; else if (same && /^PP/.test(o.ref) && o.ref.slice(2, 6) === day.slice(2, 4) + day.slice(5, 7)) d -= o.a; ops.set(o.id, { a: 0 }); }
    else ops.set(o.id, { wv: o.wv, a: omKnown(cfg, o.who) === "i" ? 0 : o.a });
  }
  for (const o of ops.values()) d += o.a;
  return { spent: Math.max(0, d), px };
}
function budAlert(cfg: any, st: any, day: string, spent: number) {
  const bl = cfg.bl || {}, lim = +bl.lim || 0, m = day.slice(0, 7); if (!lim || bl.on === 0) return null;
  const old = st.bl && st.bl.m === m && st.bl.lim === lim ? st.bl.lv : 0, seen = Math.max(old, bl.m === m ? +bl.lv || 0 : 0);
  const lv = spent > lim ? 100 : spent >= lim * .8 ? 80 : 0;
  if (lv <= seen) return null;
  st.bl = { m, lim, lv };
  const f = (n: number) => Math.round(n).toLocaleString("fr-FR") + " " + (cfg.cur || "FCFA");
  const left = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate() - +day.slice(8), j = left ? ` pour les ${left} jours qui restent` : "";
  return { tag: `bud-${m}-${lv}`, url: SITE + "#analyse", ...(lv === 100
    ? { title: "⚠️ Budget du mois dépassé", body: `${f(spent)} dépensés sur ${f(lim)}, soit ${f(spent - lim)} de trop.` }
    : { title: `💸 ${Math.floor(spent / lim * 100)} % du budget utilisé`, body: `${f(spent)} dépensés sur ${f(lim)}. Il te reste ${f(lim - spent)}${j}.` }) };
}
function omNotif(body: string, cur: string, known = "", op: any = null, price = 0) {
  const Q = known ? `Classé en ${known === "i" ? "investissement" : "dépense"}, comme d’habitude.` : "Dépense ou investissement ? Touche pour classer.";
  const b = String(body || "").replace(/\s+/g, " ").trim(), A = "(\\d[\\d\\s.,]*\\d|\\d)\\s*(?:FCFA|XOF)";
  const R = (re: string) => b.match(new RegExp(re, "i"));
  const f = (n: number) => Math.round(n).toLocaleString("fr-FR") + " " + (cur || "FCFA");
  if (op && op.wv) { const t = ({ d: ["Dépense", "Comptée dans ton budget."], i: ["Investissement", "Ajouté à tes investissements."], g: ["Reçu", "Ajouté à tes gains."], s: ["Solde", "Ton solde Wave est à jour."], om: ["Depuis Orange Money", "Cet argent reste à toi : il ne compte pas comme une dépense."], to: ["Vers Orange Money", "Cet argent reste à toi."] } as any)[op.wv]; return { title: `🌊 Wave · ${t[0]} : ${f(op.am)}`, body: t[1] }; }
  if (!/FCFA|XOF/i.test(b) || /en cours/i.test(b)) return null;
  const sm = R("nouveau solde\\s*:?\\s*" + A), sol = sm ? " · solde " + f(omNum(sm[1])) : "";
  const fm = R("frais\\s*:?\\s*" + A), fee = fm ? omNum(fm[1]) : 0, fs = fee ? ` (frais ${f(fee)})` : "";
  if (op && op.k === "c") { const p = `${op.px} ${op.cu}`, r = op.card != null ? ` · reste ${f(op.card)} sur ta carte` : ""; return { title: `💳 ${price ? f(price) : p} chez ${op.who}`, body: `Payé par carte${price && p !== `${op.px} XOF` ? ` (${p})` : ""}${r}. ${Q}` }; }
  if (op && op.mv) return { title: `💳 ${f(op.mv)} vers ta carte`, body: `Cet argent reste à toi. ${op.a ? `Seuls les frais (${f(op.a)}) comptent dans tes dépenses.` : "Rien n’est compté dans tes dépenses."}` };
  let m;
  if (/annul/i.test(b) && /succ|effectu/i.test(b)) { m = R("de " + A); return { title: "↩️ Opération annulée", body: (m ? f(omNum(m[1])) + " remboursés" : "Ton argent est revenu") + sol + ". Retirée de ton budget." }; }
  if (/carte/i.test(b) && /recharg/i.test(b)) return null;
  if ((m = R("paiement de " + A + " (?:chez|a|à) (.+?) effectu"))) return { title: `💳 Achat de ${f(omNum(m[1]) + fee)}`, body: `${m[2].trim()}${fs}${sol}. ${Q}` };
  if ((m = R("transfert de " + A + " vers (?:le )?(\\+?\\d[\\d ]*\\d)"))) return { title: `📤 Transfert de ${f(omNum(m[1]) + fee)}`, body: `Vers …${m[2].replace(/\s/g, "").slice(-3)}${fs}${sol}. ${Q}` };
  if ((m = R("retrait de " + A))) return { title: `🏧 Retrait de ${f(omNum(m[1]) + fee)}`, body: `${sol.replace(/^ · /, "")}. ${Q}` };
  if ((m = R("d[ée]p[ôo]t de " + A)) || (m = R("(?:re[çc]u|recevez)[^0-9]{0,40}" + A))) return { title: `💰 +${f(omNum(m[1]))} reçus`, body: `Ajouté à tes gains${sol}.` };
  if ((m = R("(?:achat|paiement|facture|forfait|pass|recharge) de " + A))) return { title: `💳 Achat de ${f(omNum(m[1]) + fee)}`, body: `${fs.trim()}${sol}. ${Q}`.replace(/^( · |\. )/, "") };
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const body = await req.clone().json().catch(() => ({}));
    if (Array.isArray(body.yt)) {
      const ids = [...new Set(body.yt.filter((x: unknown) => typeof x === "string" && /^UC[\w-]{22}$/.test(x as string)))].slice(0, 12) as string[];
      const out: Record<string, unknown> = {};
      await Promise.all(ids.map(async (id) => { try { out[id] = await ytChannel(id); } catch (e) { out[id] = { err: String(e) }; } }));
      return j({ ok: true, ch: out });
    }
    let conf = await rpc("dash_srv_cfg");
    if (!conf.vapid_pub) {
      const k = webpush.generateVAPIDKeys();
      await rpc("dash_srv_setcfg", { p_k: "vapid_priv", p_v: k.privateKey });
      await rpc("dash_srv_setcfg", { p_k: "vapid_pub", p_v: k.publicKey });
      conf = await rpc("dash_srv_cfg");
    }
    webpush.setVapidDetails(SITE, conf.vapid_pub, conf.vapid_priv);
    if (req.headers.get("x-cron-key") === conf.cron_key && body.sms && typeof body.sms.hk === "string") {
      const rows = (await rpc("dash_srv_list")).filter((r: any) => r.cfg && r.cfg.hk === body.sms.hk);
      let sent = 0;
      for (const r of rows) {
        try {
          const op = omOp(body.sms.b), msgs: any[] = [], bl = r.cfg.bl || {}, st = r.state || {};
          const day = new Intl.DateTimeFormat("en-CA", { timeZone: r.cfg.tz || "Africa/Bamako", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
          let bs = { spent: 0, px: {} as Record<string, number> };
          if (op && (op.k === "c" || (op.k === "d" && +bl.lim))) {
            const from = bl.m === day.slice(0, 7) && bl.t ? bl.t : day.slice(0, 7) + "-01T00:00:00Z";
            bs = budSpent(r.cfg, day, await rpc("dash_srv_sms", { p_id: r.cfg.hk, p_from: from }));
          }
          const n = r.cfg.omn === 0 ? null : omNotif(body.sms.b, r.cfg.cur, op ? omKnown(r.cfg, op.who) : "", op, op ? bs.px[op.id] || 0 : 0);
          if (n) msgs.push({ ...n, tag: "om-" + Date.now(), url: SITE + "#analyse" });
          if (op && (op.k === "d" || op.k === "c")) {
            const al = budAlert(r.cfg, st, day, bs.spent);
            if (al) { await rpc("dash_srv_state", { p_id: r.id, p_state: st }); msgs.push(al); }
          }
          for (const x of msgs) { const y = await push(r.id, r.sub, x, 43200); if (y === "ok") sent++; else if (y === "gone") { await rpc("dash_srv_drop", { p_id: r.id }); break; } }
        } catch (e) { console.log("orange money", String(e)); }
      }
      return j({ ok: true, om: sent });
    }
    if (req.headers.get("x-cron-key") === conf.cron_key && body.timers) {
      const due = await rpc("dash_srv_timers");
      let sent = 0;
      for (const t of due || []) {
        const x = await push(t.id, t.sub, { title: t.title, body: t.body, tag: "pomo", url: SITE + "#focus" }, 600);
        if (x === "ok") sent++; else if (x === "gone") await rpc("dash_srv_drop", { p_id: t.id });
      }
      return j({ ok: true, timers: sent });
    }
    const rows = await rpc("dash_srv_list");
    if (req.headers.get("x-cron-key") === conf.cron_key) {
      const res = [];
      for (const r of rows) { try { res.push(await handle(r, false)); } catch (e) { console.log("appareil en échec", String(e)); } }
      return j({ ok: true, devices: rows.length, res });
    }
    if (typeof body.run === "string" && /^[0-9a-f]{64}$/.test(body.run)) {
      const r = rows.find((x: any) => x.id === body.run);
      if (!r) return j({ ok: false, error: "inconnu" }, 404);
      return j({ ok: true, ...(await handle(r, true)) });
    }
    return j({ ok: true, pub: conf.vapid_pub });
  } catch (e) { console.log(String(e)); return j({ ok: false, error: "erreur serveur" }, 500); }
});
