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
function omNum(x: string) { let s = String(x || "").replace(/\s/g, ""); if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, ""); else s = s.replace(",", "."); return parseFloat(s) || 0; }
function omNotif(body: string, cur: string) {
  const b = String(body || "").replace(/\s+/g, " ").trim(), A = "(\\d[\\d\\s.,]*\\d|\\d)\\s*(?:FCFA|XOF)";
  const R = (re: string) => b.match(new RegExp(re, "i"));
  const f = (n: number) => Math.round(n).toLocaleString("fr-FR") + " " + (cur || "FCFA");
  if (!/FCFA|XOF/i.test(b) || /en cours/i.test(b)) return null;
  const sm = R("nouveau solde\\s*:?\\s*" + A), sol = sm ? " · solde " + f(omNum(sm[1])) : "";
  const fm = R("frais\\s*:?\\s*" + A), fee = fm ? omNum(fm[1]) : 0, fs = fee ? ` (frais ${f(fee)})` : "";
  let m;
  if (/annul/i.test(b) && /succ|effectu/i.test(b)) { m = R("de " + A); return { title: "↩️ Opération annulée", body: (m ? f(omNum(m[1])) + " remboursés" : "Ton argent est revenu") + sol + ". Retirée de ton budget." }; }
  if (/carte/i.test(b) && /recharg/i.test(b)) return null;
  if ((m = R("paiement de " + A + " (?:chez|a|à) (.+?) effectu"))) return { title: `💳 Achat de ${f(omNum(m[1]) + fee)}`, body: `${/mastercard/i.test(m[2]) ? "Carte Mastercard" : m[2].trim()}${fs}${sol}. Dépense ou investissement ? Touche pour classer.` };
  if ((m = R("transfert de " + A + " vers (?:le )?(\\+?\\d[\\d ]*\\d)"))) return { title: `📤 Transfert de ${f(omNum(m[1]) + fee)}`, body: `Vers …${m[2].replace(/\s/g, "").slice(-3)}${fs}${sol}. Dépense ou investissement ? Touche pour classer.` };
  if ((m = R("retrait de " + A))) return { title: `🏧 Retrait de ${f(omNum(m[1]) + fee)}`, body: `${sol.replace(/^ · /, "")}. Dépense ou investissement ? Touche pour classer.` };
  if ((m = R("d[ée]p[ôo]t de " + A)) || (m = R("(?:re[çc]u|recevez)[^0-9]{0,40}" + A))) return { title: `💰 +${f(omNum(m[1]))} reçus`, body: `Ajouté à tes gains${sol}.` };
  if ((m = R("(?:achat|paiement|facture|forfait|pass|recharge) de " + A))) return { title: `💳 Achat de ${f(omNum(m[1]) + fee)}`, body: `${fs.trim()}${sol}. Dépense ou investissement ? Touche pour classer.`.replace(/^\. /, "") };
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
      const rows = (await rpc("dash_srv_list")).filter((r: any) => r.cfg && r.cfg.hk === body.sms.hk && r.cfg.omn !== 0);
      let sent = 0;
      for (const r of rows) {
        const n = omNotif(body.sms.b, r.cfg.cur);
        if (!n) continue;
        const x = await push(r.id, r.sub, { ...n, tag: "om-" + Date.now(), url: SITE + "#analyse" }, 43200);
        if (x === "ok") sent++; else if (x === "gone") await rpc("dash_srv_drop", { p_id: r.id });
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
