import "./volleyball-video.js?v=rally1";
import { createApi, DEMO } from "./api.js?v=kraft1";
import { VAPID_PUBLIC } from "./config.js?v=mwl20k1e";
import { musclesFor, videoUrl } from "./muscles.js?v=mwl20k1e";
import * as L from "./logic.js?v=stack1";

import { nativeTimer, iPhoneWeb, shortcutURL, nativePause } from "./iphone-timer.js";

import { analyzeWorkout } from "./training-analysis.js?v=stack1";

const systemTheme = matchMedia("(prefers-color-scheme: dark)");
function applyTheme(preference) {
  const dark = preference === "dark" || (preference === "auto" && systemTheme.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#0b111b" : "#f1f4f8";
}
let preference = document.documentElement.dataset.preference || "auto";
systemTheme.addEventListener("change", () => applyTheme(preference));
applyTheme(preference);

const $ = s => document.querySelector(s);
const view = $("#view");
const esc = L.esc;
const muscleLine = ex => {
  const m = musclesFor(ex);
  return `<p class="mline small">${m ? `<span><b>${m.primary.map(esc).join(", ")}</b>${m.secondary.length ? ` <span class="muted">+ ${m.secondary.map(esc).join(", ")}</span>` : ""}</span>` : ""}<a href="${esc(videoUrl(ex))}" target="_blank" rel="noopener"><i class="ph ph-play-circle"></i> Ausführung</a></p>`;
};
const muscleCard = ex => {
  const m = musclesFor(ex);
  return `<div class="card"><h3>Muskeln</h3>
    ${m ? `<div class="mchips">${m.primary.map(x => `<span class="mchip main">${esc(x)}</span>`).join("")}${m.secondary.map(x => `<span class="mchip">${esc(x)}</span>`).join("")}</div>
    <p class="small muted">Kräftig markiert: Hauptmuskeln. Die anderen arbeiten mit.</p>` : '<p class="small muted">Zu dieser Übung sind keine Muskeln hinterlegt.</p>'}
    <a class="btn quiet" href="${esc(videoUrl(ex))}" target="_blank" rel="noopener" style="align-self:flex-start;text-decoration:none"><i class="ph ph-play-circle"></i>Ausführungsvideos</a></div>`;
};
// Feste Farbe pro Person (aus der ID), du selbst bleibst in der Akzentfarbe
const avc = uid => {
  if (uid === S.me) return "me";
  // Der Reihe nach vergeben, damit die ersten sechs Freunde garantiert verschiedene Farben haben
  const i = S.profiles.filter(p => p.id !== S.me).map(p => p.id).sort().indexOf(uid);
  let h = i; if (i < 0) { h = 0; for (const ch of String(uid)) h = (h * 31 + ch.charCodeAt(0)) >>> 0 }
  return "u" + (h % 6);
};
const isAdmin = () => !!S.profile?.is_admin;
const nSets = n => n === 1 ? "1 Satz" : `${n} Sätze`;
const nTrain = n => n === 1 ? "1 Training" : `${n} Trainings`;

// ---------- Zustand ----------
const S = {
  me: null, profile: null, profiles: [], workouts: [], sets: [], settings: new Map(), custom: [], plans: [],
  feed: null, best: null, feedMine: false, lbEx: null, progTab: null, openSettings: null,
  editPlan: null, confirm: null, error: null, importMsg: null, loading: false,
  noteEdit: null, pendingStart: null, feedOpen: new Set(), importLog: [], people: {}, peopleLoading: new Set(), editWo: null, weeks: null, commentOpen: null,
  lbMode: "best", challenges: null, chData: {}, newCh: false, showAllWo: false,
};
let api;

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)) } catch { return null } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)) } catch { } },
};
// Laufendes Training: {workoutId, title, startedAt, items:[{exercise, rows:[{w, r, id}]}]}
let active = store.get("bwau.active");
let rest = store.get("bwau.rest"); // {end, total}
const saveActive = () => store.set("bwau.active", active);
let lastNativeMessage;
function syncNativePause() {
  if (!nativeTimer) return;
  const message = nativePause(rest, active);
  const key = JSON.stringify(message);
  if (lastNativeMessage === key) return;
  lastNativeMessage = key;
  nativeTimer.postMessage(message).catch(() => {
    if (lastNativeMessage === key) lastNativeMessage = undefined;
    toast("iPhone-Timer konnte nicht aktualisiert werden.");
  });
}
function saveRest() {
  store.set("bwau.rest", rest);
  syncNativePause();
}

const parts = () => location.hash.slice(1).split("/").map(p => { try { return decodeURIComponent(p) } catch { return p } });
const route = () => parts()[0] || "training";
const PARENT = { volleyballvideo: "training", cardio: "training", analyse: "training", workout: "profil", person: "feed", uebung: "fortschritt" };
const TABS = [
  ["training", "ph-barbell", "Training"], ["fortschritt", "ph-chart-line-up", "Fortschritt"],
  ["feed", "ph-users-three", "Feed"], ["rangliste", "ph-trophy", "Rangliste"], ["profil", "ph-user-circle", "Profil"],
];

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2600);
}
async function guard(fn) {
  try { S.error = null; return await fn() }
  catch (e) { S.error = e.message || String(e); render(); }
}

// ---------- Daten ----------
const woMap = () => new Map(S.workouts.map(w => [w.id, w]));
const nameOf = id => S.profiles.find(p => p.id === id)?.name || "Unbekannt";
const allExercises = () => [...new Set([...L.DEFAULT_EXERCISES, ...S.custom, ...S.sets.map(s => s.exercise)])].sort((a, b) => a.localeCompare(b, "de"));
function cfgFor(ex) {
  const s = S.settings.get(ex) || {};
  return { min: s.rep_min ?? S.profile?.rep_min ?? 6, max: s.rep_max ?? S.profile?.rep_max ?? 8, machine: L.isMachine(ex), step: s.step ?? (L.isMachine(ex) ? 5 : undefined), custom: s.rep_min != null || s.rep_max != null || s.step != null, note: s.note || "" };
}
function recFor(ex, history, light = false) {
  const e = history.get(ex); if (!e || !e.sessions.length) return null;
  const rec = L.advise(e, cfgFor(ex));
  return light ? L.lightTarget(rec) : rec;
}

async function loadMine() {
  const [profiles, workouts, sets, settings, custom, plans] = await Promise.all([
    api.profiles(), api.myWorkouts(), api.mySets(), api.settings(), api.customExercises(), api.plans()]);
  S.profiles = profiles; S.profile = profiles.find(p => p.id === S.me);
  S.workouts = workouts; S.sets = sets;
  for (const set of sets) set.feedback = store.get(feedbackKey(set)); S.custom = custom; S.plans = plans;
  S.settings = new Map(settings.map(s => [s.exercise, s]));
  S.feed = null; S.best = null;
}

// ---------- Rahmen ----------
function renderNav() {
  const nav = $("#nav"); nav.hidden = !S.me;
  if (!S.me) return;
  const r = PARENT[route()] || route();
  document.title = "BWAU · " + (TABS.find(([id]) => id === r)?.[2] || "Training");
  nav.innerHTML = TABS.map(([id, icon, label]) =>
    `<a href="#${id}" ${r === id ? 'aria-current="page"' : ""}><i class="ph ${icon}" aria-hidden="true"></i>${label}${id === "training" && active ? '<span class="dot" aria-label="Training läuft"></span>' : ""}</a>`).join("");
}

function render() {
  renderNav();
  if (!S.me) { view.innerHTML = loginView(); return }
  const r = route();
  if (r === "volleyballvideo" && view.querySelector("volleyball-video")) { renderTimer(); return; }
  const err = S.error ? `<p class="err" role="alert">${esc(S.error)}</p>` : "";
  let html = "";
  if (r === "training") html = S.editPlan ? planEditor() : active ? workoutView() : S.pendingStart ? dayPickView() : startView();
  else if (r === "fortschritt") html = progressView();
  else if (r === "feed") html = feedView();
  else if (r === "rangliste") html = leaderboardView();
  else if (r === "volleyballvideo") html = "<volleyball-video></volleyball-video>";
  else if (r === "cardio") html = cardioForm();
  else if (r === "analyse") html = summaryView(+parts()[1]);
  else if (r === "workout") html = editWorkoutView(+parts()[1]);
  else if (r === "person") html = personView(parts()[1]);
  else if (r === "uebung") html = exerciseView(parts()[1], parts()[2]);
  else html = profileView();
  view.innerHTML = err + html;
  renderTimer();
}

// ---------- Login ----------
let loginMode = "in";
function loginView() {
  const reg = loginMode === "up";
  return `<form class="login stack" id="loginForm" novalidate>
    <div class="login-brand"><div class="mark" aria-label="BWAU">BWAU</div></div>
    <h1>${reg ? "Konto erstellen" : "Anmelden"}</h1>
    <p class="muted">${reg ? "Neu hier? Such dir einen Namen und eine PIN aus." : "Melde dich mit deinem Namen und deiner PIN an."}</p>
    ${DEMO ? '<p class="demo">Demo-Modus: Noch keine Datenbank verbunden. Alles bleibt nur in diesem Browser.</p>' : ""}
    <label class="field" for="lname">Name<input id="lname" type="text" autocomplete="username" maxlength="20" required></label>
    <label class="field" for="lpin">PIN (4 bis 6 Ziffern)<input id="lpin" type="password" inputmode="numeric" pattern="[0-9]*" autocomplete="${reg ? "new-password" : "current-password"}" maxlength="6" required></label>
    ${S.error ? `<p class="err" role="alert">${esc(S.error)}</p>` : ""}
    <button class="btn block" type="submit">${reg ? "Registrieren" : "Anmelden"}</button>
    <button class="link" type="button" data-act="loginMode">${reg ? "Ich habe schon einen Namen" : "Neu registrieren"}</button>
  </form>`;
}
async function submitLogin() {
  const name = $("#lname").value.trim(), pin = $("#lpin").value.trim();
  if (name.length < 2) { S.error = "Der Name braucht mindestens 2 Zeichen."; return render() }
  if (!/^\d{4,6}$/.test(pin)) { S.error = "Die PIN muss aus 4 bis 6 Ziffern bestehen."; return render() }
  await guard(async () => {
    S.me = loginMode === "up" ? await api.signUp(name, pin) : await api.signIn(name, pin);
    await loadMine(); S.error = null; render();
  });
}

// ---------- Training: Start ----------
// Wann zuletzt, in Worten
function ago(d) {
  const days = Math.round((new Date(new Date().toDateString()) - new Date(new Date(d).toDateString())) / 864e5);
  return days <= 0 ? "heute" : days === 1 ? "gestern" : days < 14 ? `vor ${days} Tagen` : L.fmtD(d);
}
// Die meistgetroffenen Hauptmuskeln einer Übungsliste
function muscleSummary(exercises, n = 3) {
  const cnt = new Map();
  for (const ex of exercises) for (const m of musclesFor(ex)?.primary ?? []) cnt.set(m, (cnt.get(m) || 0) + 1);
  return [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([m]) => m);
}
const cardioActivities = ["Laufen", "Gehen", "Radfahren", "Crosstrainer", "Rudern", "Schwimmen", "Treppensteigen", "Volleyball", "Sonstiges"];
function cardioData(w) {
  const [prefix, activity, distance, ...extra] = w.title.split(" · ");
  if (prefix !== "Cardio" || !cardioActivities.includes(activity) || extra.length || !w.ended_at) return null;
  if (activity === "Volleyball" && distance) {
    const match = /^Aufwärmen (\d+) Min\., Einschlagen (\d+) Min\.$/.exec(distance);
    if (match) {
      const minutes = Math.round((Date.parse(w.ended_at) - Date.parse(w.started_at)) / 60000);
      const warmup = Number(match[1]), hitting = Number(match[2]);
      return { activity, minutes, km: null, warmup, hitting, play: minutes - warmup - hitting };
    }
  }
  if (distance && !/^\d+(?:,\d+)? km$/.test(distance)) return null;
  const minutes = Math.round((Date.parse(w.ended_at) - Date.parse(w.started_at)) / 60000);
  return { activity, minutes, km: distance ? Number(distance.replace(" km", "").replace(",", ".")) : null };
}
function volleyballFields(enabled) {
  return `<fieldset data-phases ${enabled ? "" : "disabled hidden"}><legend>Spielzeit aufschlüsseln (optional)</legend>
    <label>Aufwärmen in Minuten<input type="number" name="warmup" min="0" max="1440" step="1" inputmode="numeric"></label>
    <label>Einschlagen in Minuten<input type="number" name="hitting" min="0" max="1440" step="1" inputmode="numeric"></label>
    <small>Trage beide Zeiten ein, auch wenn eine davon 0 war.</small><output data-play></output></fieldset>`;
}
function endField() {
  return `<details><summary>Training nachtragen</summary>
    <label class="field">Trainingsende<input type="datetime-local" name="finished"></label>
    <small class="muted">Leer lassen, wenn du gerade fertig bist.</small></details>`;
}

function updateDuration(form) {
  const { activity, minutes, warmup, hitting } = form.elements;
  const output = form.querySelector("[data-play]");
  for (const button of form.querySelectorAll("[data-minutes]"))
    button.setAttribute("aria-pressed", String(Number(button.dataset.minutes) === minutes.valueAsNumber));
  output.textContent = "";
  if (activity.value !== "Volleyball" || !minutes.value || !warmup.value || !hitting.value) return;
  const play = minutes.valueAsNumber - warmup.valueAsNumber - hitting.valueAsNumber;
  output.textContent = play < 0 ? "Die Phasen sind länger als die Einheit." : play + " Min. freies Spiel";
}

function cardioForm() {
  const volleyball = parts()[1] === "volleyball";
  if (volleyball) {
    const history = S.workouts.filter(w => cardioData(w)?.activity === "Volleyball")
      .sort((a, b) => b.started_at.localeCompare(a.started_at));
    const last = history.length ? cardioData(history[0]).minutes : null;
    const durations = [...new Set([last, 90, 120].filter(n => Number.isInteger(n) && n > 0 && n <= 1440))];
    return `<h1>Volleyball</h1>
      <a class="vb-video-link" href="#volleyballvideo"><i class="ph ph-video-camera" aria-hidden="true"></i><span><b>Videoanalyse</b><small>Spieler verfolgen und Technik prüfen</small></span><i class="ph ph-caret-right" aria-hidden="true"></i></a>
      <form id="cardioForm" class="card stack"><h2>Training eintragen</h2>
      <input type="hidden" name="activity" value="Volleyball">
      <label>Trainingsdauer in Minuten<input type="number" name="minutes" min="1" max="1440" step="1" inputmode="numeric" required></label>
      <div class="row">${durations.map(n => `<button type="button" class="btn quiet" data-act="vbDuration" aria-pressed="false" data-minutes="${n}">${n} Min.${n === last ? " · wie zuletzt" : ""}</button>`).join("")}</div>
      <details><summary>Aufwärmen und Einschlagen eintragen</summary>${volleyballFields(true)}</details>
      ${endField()}
      <button class="btn" type="submit">Einheit speichern</button></form>
      ${volleyballMonth({ started_at: new Date() })}
      ${history.length ? `<section class="card stack"><h2>Letzte Einheiten</h2>${history.slice(0, 3).map(w => `<a class="vb-session" href="#analyse/${w.id}"><span>${L.fmtD(w.started_at)}</span><b>${cardioData(w).minutes} Min. ›</b></a>`).join("")}</section>` : ""}
      <a href="#training">Zurück zum Training</a>`;
  }
  return `<h1>Cardio eintragen</h1><a class="link" href="#volleyballvideo">Volleyball-Videoanalyse</a><form id="cardioForm" class="card">
    <label>Sportart<select name="activity" id="cardioActivity">${cardioActivities.map(a => `<option>${a}</option>`).join("")}</select></label>
    <label>Dauer in Minuten<input type="number" name="minutes" min="1" max="1440" step="1" inputmode="numeric" required></label>
    <label>Strecke in km (optional)<input type="number" name="km" min="0.01" max="9999" step="0.01" inputmode="decimal"></label>
    ${volleyballFields(false)}
    ${endField()}
    <button class="btn primary" type="submit">Einheit speichern</button><a href="#training">Zurück zum Training</a></form>`;
}
function volleyballMonth(w) {
  const month = new Date(w.started_at);
  const sessions = S.workouts.filter(row => {
    const date = new Date(row.started_at);
    return date.getFullYear() === month.getFullYear() && date.getMonth() === month.getMonth();
  }).map(cardioData).filter(data => data?.activity === "Volleyball");
  const detailed = sessions.filter(data => Number.isFinite(data.play));
  const play = detailed.reduce((sum, data) => sum + data.play, 0);
  return `<section class="card"><h2>${month.toLocaleDateString("de-DE", { month: "long", year: "numeric" })}</h2>
    <p>${sessions.length} ${sessions.length === 1 ? "Einheit" : "Einheiten"} · ${sessions.reduce((sum, data) => sum + data.minutes, 0)} Min. Volleyball</p>
    ${detailed.length ? `<p>Freies Spiel: ${play} Min. aus ${detailed.length} von ${sessions.length} erfassten Einheiten mit Zeitaufteilung.</p>` : ""}</section>`;
}
function cardioSummary(w, data) {
  const previous = S.workouts.filter(o => o.started_at < w.started_at && cardioData(o)?.activity === data.activity)
    .sort((a,b) => b.started_at.localeCompare(a.started_at))[0];
  const prior = previous && cardioData(previous);
  const format = n => n.toLocaleString("de-DE", { maximumFractionDigits: 2 });
  return `<h1>${data.activity === "Volleyball" ? "Volleyball-Auswertung" : "Cardio-Auswertung"}</h1><section class="hero"><span class="hero-k">${L.fmtDT(w.started_at)}</span><h2>${data.activity}</h2>
    <p>${data.minutes} Min.${data.km ? ` · ${format(data.km)} km · Ø ${format(data.km * 60 / data.minutes)} km/h` : ""}</p></section>
    ${data.play != null ? `<section class="card"><h2>Deine Spielzeit</h2><p><b>${data.play} Min. freies Spiel</b> · ${data.warmup} Min. Aufwärmen · ${data.hitting} Min. Einschlagen</p></section>` : ""}
    ${data.activity === "Volleyball" ? volleyballMonth(w) : ""}
    ${prior ? `<section class="card"><h2>Letzte Einheit im Vergleich</h2><p>${L.fmtD(previous.started_at)} · ${prior.minutes} Min.${prior.km ? ` · ${format(prior.km)} km` : ""}</p></section>` : ""}
    <a class="btn" href="#training">Zum Training</a>`;
}

const breakKey = () => "bwau.breaks." + S.me;
function breaks() {
  const saved = store.get(breakKey());
  return Array.isArray(saved) ? saved : [];
}
function paused() {
  return breaks().some(p => !p.end);
}
function weeklyStats(dates, goal, uid = S.me) {
  return L.streak(dates, goal, new Date(), uid === S.me ? breaks() : []);
}
function saveBreaks(rows) {
  try {
    localStorage.setItem(breakKey(), JSON.stringify(rows));
  } catch {
    return toast("Pause konnte auf diesem Gerät nicht gespeichert werden.");
  }
  S.pendingStart = null;
  render();
}
function breakPanel() {
  const rows = breaks();
  const current = rows.find(p => !p.end);
  const today = L.dayKey(new Date());
  const format = key => new Date(key + "T12:00:00").toLocaleDateString("de-DE");
  const info = `<p class="small muted">Wochen mit Pause schützen deine Serie. Erreichst du dein Ziel trotzdem, zählt die Woche mit. Privat auf diesem Gerät gespeichert.</p>`;
  if (current) return `<section class="card recovery on-break">
    <h2><i class="ph ph-moon-stars"></i> Krankenpause</h2>
    <p>Seit ${format(current.start)} · Gute Besserung!</p>${info}
    <button class="btn" data-act="endBreak">Pause heute beenden</button>
    <small>Heute bleibt für die Serie geschützt.</small>
    <button class="link" data-act="undoBreak">Pause rückgängig machen</button>
  </section>`;
  const last = rows.at(-1);
  return `<details class="card recovery">
    <summary>Krankenpause${L.protectedWeek(new Date(), rows) ? " · Woche geschützt" : ""}</summary>
    <form id="breakForm" class="stack">
      ${info}
      <label class="field">Erster Pausentag<input type="date" name="from" required max="${today}" value="${today}"></label>
      <label class="field">Letzter Pausentag · für laufende Pause leer lassen<input type="date" name="until" max="${today}"></label>
      <button class="btn" type="submit">Pause eintragen</button>
    </form>
    ${last ? `<div class="spread small"><span>Zuletzt · ${format(last.start)} – ${format(last.end)}</span>
      <button class="link" data-act="undoBreak">Letzte Pause entfernen</button></div>` : ""}
  </details>`;
}

function weekOverview() {
  const today = new Date();
  const monday = L.weekKey(today);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday + "T12:00:00");
    date.setDate(date.getDate() + index);
    return { date, workouts: [] };
  });
  let minutes = 0;
  for (const w of S.workouts) {
    if (!w.ended_at || L.weekKey(w.started_at) !== monday) continue;
    const index = (new Date(w.started_at).getDay() + 6) % 7;
    days[index].workouts.push(w);
    minutes += Math.max(0, Math.round((Date.parse(w.ended_at) - Date.parse(w.started_at)) / 60000));
  }
  const last = [...days].reverse().find(day => day.workouts.length);
  return `<section class="card training-week">
    <div class="spread"><b>${L.fmtD(days[0].date)} – ${L.fmtD(days[6].date)}</b><span class="small muted">${minutes} Min. gesamt</span></div>
    <div class="day-strip">${days.map(({date, workouts}, index) => `<button data-act="weekDay" data-day="${index}"
      ${workouts.length ? "" : "disabled"} aria-pressed="${last?.date === date}"
      aria-label="${L.fmtDT(date)}, ${nTrain(workouts.length)}" ${date.toDateString() === today.toDateString() ? 'aria-current="date"' : ""}>
      <small>${["Mo","Di","Mi","Do","Fr","Sa","So"][index]}</small><b>${date.getDate()}</b></button>`).join("")}</div>
    ${days.map((day, index) => day.workouts.length ? `<div data-day-log="${index}" ${day === last ? "" : "hidden"}>
      ${day.workouts.map(w => `<a class="vb-session" href="#analyse/${w.id}"><b>${esc(cardioData(w)?.activity ?? w.title)}</b><span>Auswertung ›</span></a>`).join("")}</div>` : "").join("")}
  </section>`;
}

function startView() {
  if (paused()) {
    const stats = weeklyStats(S.workouts.filter(w => w.ended_at).map(w => w.started_at), S.profile?.weekly_goal ?? 3);
    return `<div class="top"><h1>Training</h1>${streakBadge(stats.streak)}</div>
      ${breakPanel()}${weekOverview()}
      <a class="btn quiet" href="#volleyballvideo">Volleyball-Videoanalyse</a>
      <a class="link" href="#cardio">Einheit nachtragen</a>`;
  }
  const routines = []; const seen = new Set();
  for (const w of [...S.workouts].reverse()) {
    if (seen.has(w.title) || !w.ended_at) continue; seen.add(w.title);
    const ex = [...new Set(S.sets.filter(s => s.workout_id === w.id).map(s => s.exercise))];
    if (ex.length) routines.push({ w, ex });
    if (routines.length >= 6) break;
  }
  // Als Nächstes: von den Trainings der letzten 3 Wochen das, was am längsten her ist (Rotation wie Push/Pull)
  const recent = routines.filter(r => Date.now() - new Date(r.w.started_at) < 21 * 864e5);
  const pool = recent.length > 1 ? recent : routines;
  const next = pool.length ? pool.reduce((a, b) => new Date(a.w.started_at) <= new Date(b.w.started_at) ? a : b) : null;
  const rest = routines.filter(r => r !== next);
  const st = weeklyStats(S.workouts.filter(w => w.ended_at).map(w => w.started_at), S.profile?.weekly_goal ?? 3);
  const mine = S.plans.filter(p => p.user_id === S.me), others = S.plans.filter(p => p.user_id !== S.me);
  const planRow = p => `<div class="lrow">
      <button class="lmain" data-act="startPlan" data-id="${p.id}" ${p.items.length ? "" : "disabled"}>
        <span><b>${esc(p.name)}</b><span class="small muted">${p.items.length} Übungen${p.user_id !== S.me ? `, von ${esc(nameOf(p.user_id))}` : p.shared ? ", geteilt" : ""}</span></span>
        <i class="ph ph-play"></i></button>
      ${p.user_id === S.me ? `<button class="lside" data-act="editPlan" data-id="${p.id}" aria-label="${esc(p.name)} bearbeiten"><i class="ph ph-pencil-simple"></i></button>`
                           : `<button class="lside" data-act="copyPlan" data-id="${p.id}" aria-label="${esc(p.name)} übernehmen"><i class="ph ph-copy"></i></button>`}
    </div>`;
  const goal = S.profile?.weekly_goal ?? 3;
  return `<div class="top dashboard-heading"><div><span class="mark">BWAU.</span><h1>Training</h1>
      <p class="muted small">${st.thisWeek >= goal ? "Wochenziel erreicht" : "Einheiten diese Woche"}${st.streak ? ` · ${st.streak} ${st.streak === 1 ? "Woche" : "Wochen"} in Folge` : ""}</p></div>
      <div class="goal-ring" role="img" aria-label="${st.thisWeek} von ${goal} Einheiten" style="--filled:${Math.min(100, st.thisWeek / goal * 100)}%"><b>${st.thisWeek}<small>/${goal}</small></b></div></div>
    ${weekOverview()}
    ${breakPanel()}
    <div class="training-actions">
      <a href="#cardio/volleyball"><i class="ph ph-volleyball" aria-hidden="true"></i>Volleyball</a>
      <a href="#volleyballvideo"><i class="ph ph-video-camera" aria-hidden="true"></i>Videoanalyse</a>
      <a href="#cardio"><i class="ph ph-heartbeat" aria-hidden="true"></i>Cardio</a>
    </div>
    ${next ? `<section class="hero">
        <span class="hero-k">Als Nächstes</span>
        <h2>${esc(next.w.title)}</h2>
        <p>${next.ex.length} Übungen, zuletzt ${ago(next.w.started_at)}</p>
        <div class="hero-m">${muscleSummary(next.ex).map(m => `<span>${esc(m)}</span>`).join("")}</div>
        <button class="btn hero-b" data-act="repeat" data-id="${next.w.id}"><i class="ph ph-play"></i>Starten</button>
      </section>` : `<section class="hero">
        <span class="hero-k">Los geht's</span><h2>Erstes Training</h2>
        <p>Starte leer und füg Übungen hinzu, oder importiere deine Daten im Profil.</p>
        <button class="btn hero-b" data-act="startEmpty"><i class="ph ph-play"></i>Training starten</button></section>`}
    ${rest.length ? `<section class="list"><h2>Weitere Trainings</h2>${rest.map(({ w, ex }) => `<div class="lrow"><button class="lmain" data-act="repeat" data-id="${w.id}">
        <span><b>${esc(w.title)}</b><span class="small muted">${ex.length} Übungen, ${ago(w.started_at)}</span></span><i class="ph ph-caret-right"></i></button></div>`).join("")}</section>` : ""}
    ${next ? `<button class="link" data-act="startEmpty" style="align-self:flex-start"><i class="ph ph-plus"></i> Leeres Training starten</button>` : ""}
    <section class="list"><div class="spread"><h2>Pläne</h2><button class="link" data-act="newPlan"><i class="ph ph-plus"></i> Neuer Plan</button></div>
      ${mine.length ? mine.map(planRow).join("") : `<p class="small muted">Ein Plan legt fest, welche Übungen mit wie vielen Sätzen dran sind.</p>`}</section>
    ${others.length ? `<section class="list"><h2>Von deinen Freunden</h2>${others.map(planRow).join("")}</section>` : ""}`;
}

function makeItems(list, daySets, light) {
  const h = L.historyByExercise(S.sets, woMap());
  return list.map(({ exercise, sets }) => {
    const rec = recFor(exercise, h, light);
    const n = daySets || sets || rec?.last.sets.length || 3;
    return { exercise, rows: Array.from({ length: n }, () => ({ w: rec ? rec.w : "", r: "", id: null })) };
  });
}
function startWorkout(title, list) {
  if (paused()) return toast("Beende zuerst deine Krankenpause unter Training.");
  S.pendingStart = { title, list }; render(); scrollTo(0, 0) }
function dayPickView() {
  const p = S.pendingStart;
  return `${backLink("training")}
    <div><h1>${esc(p.title)}</h1><p class="muted">${p.list.length ? `${p.list.length} Übungen` : "Leeres Training"}. Wie fühlst du dich heute?</p></div>
    <div class="daypick">
      <button class="good" data-act="pickDay" data-v="3"><i class="ph ph-lightning"></i><b>Guter Tag</b><span>3 Sätze pro Übung</span></button>
      <button data-act="pickDay" data-v="2"><i class="ph ph-battery-low"></i><b>Schlechter Tag</b><span>2 Sätze pro Übung</span></button>
      <button class="light-day" data-act="pickDay" data-v="2" data-light="1"><i class="ph ph-barbell"></i><b>Schlechter Tag – weniger Kraft</b><span>2 Sätze · ca. 10 % weniger Gewicht</span></button>
    </div>
    <p class="small muted">Bei „Weniger Kraft“ runden wir auf deine Gewichtsstufen. Die Einheit zählt im Verlauf und lässt deine regulären Empfehlungen unverändert.</p>`;
}
async function beginWorkout(daySets, light) {
  if (paused()) { S.pendingStart = null; return render() }
  const { title, list } = S.pendingStart;
  await guard(async () => {
    const wo = await api.startWorkout(title, light ? "app-light" : "app");
    S.workouts.push(wo); S.pendingStart = null;
    active = { workoutId: wo.id, title, startedAt: wo.started_at, daySets, light, items: makeItems(list, daySets, light) };
    saveActive(); keepAwake(); render(); scrollTo(0, 0);
  });
}

// Day changes apply only to unfilled slots. Completed rows keep their set index.
function trimUnusedThirdSet(rows) {
  const third = rows[2];
  if (rows.length === 3 && !third.id && !third.manual && !third.extra && third.r === "") rows.pop();
}
let changingDay = false;
function changeDay(mode) {
  if (!active || changingDay) return;
  if (active.items.some(it => it.rows.some(r => pendingSets.has(r)))) {
    toast("Dein Satz wird noch gespeichert. Versuch es gleich noch einmal.");
    return render();
  }
  const session = active;
  const light = mode === "light", count = mode === "good" ? 3 : 2;
  const history = L.historyByExercise(S.sets, woMap(), session.workoutId);
  const items = session.items.map(item => {
    const rows = item.rows.map(r => r.id ? { ...r, light: r.light ?? !!session.light } : { ...r });
    if (count === 2) trimUnusedThirdSet(rows);
    const rec = recFor(item.exercise, history, light);
    const changed = light !== !!session.light;
    if (changed) {
      for (const row of rows) {
        if (row.id || row.manual || row.r !== "") continue;
        if (rec) row.w = rec.w;
        else if (light && +row.w > 0) {
          row.beforeLight = row.w;
          const step = cfgFor(item.exercise).step ?? L.defaultStep(item.exercise, +row.w);
          row.w = L.lightTarget({ w: +row.w, c: { step, machine: L.isMachine(item.exercise) } }).w;
        } else if (!light && row.beforeLight != null) {
          row.w = row.beforeLight;
          delete row.beforeLight;
        }
        delete row.tr;
      }
    }
    while (rows.length < count) {
      const last = rows.at(-1);
      const w = changed ? rec?.w ?? last?.w ?? "" : last?.w ?? rec?.w ?? "";
      rows.push({ w, r: "", id: null, beforeLight: last?.beforeLight, tr: changed ? undefined : last?.tr });
    }
    return { ...item, rows, hint: changed ? null : item.hint };
  });
  // Even after switching back, a logged light set protects this workout.
  const source = light || items.some(it => it.rows.some(r => r.id && r.light)) ? "app-light" : "app";
  const workout = woMap().get(session.workoutId);
  changingDay = true;
  $("#view").inert = true;
  return guard(async () => {
    if (workout?.source !== source) await api.updateWorkout(session.workoutId, { source });
    if (active !== session) return;
    if (workout) workout.source = source;
    Object.assign(session, { items, light, daySets: count });
    saveActive();
    render();
    toast("Stimmung geändert · Deine Eingaben bleiben erhalten.");
  }).finally(() => { changingDay = false; $("#view").inert = false });
}

// ---------- Training: Logger ----------
const elapsed = from => {
  const s = Math.max(0, Math.floor((Date.now() - new Date(from)) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")} h` : `${m}:${String(sec).padStart(2, "0")}`;
};
function platesHTML(ex, w) {
  if (!L.isBarbell(ex) || !(w > 20)) return "";
  const p = L.platesPerSide(w); if (!p) return "";
  const cls = x => x === 2.5 ? "p2" : x === 1.25 ? "p1" : "p" + x;
  return `<div class="plates" title="Scheiben pro Seite bei 20-kg-Stange">pro Seite ${p.map(x => `<b class="${cls(x)}">${L.fmtW(x)}</b>`).join("")}</div>`;
}
function workoutView() {
  const h = L.historyByExercise(S.sets, woMap(), active.workoutId);
  const doneCount = active.items.reduce((n, it) => n + it.rows.filter(r => r.id).length, 0);
  const cards = active.items.map((it, i) => {
    const rec = recFor(it.exercise, h, active.light);
    const last = rec?.last;
    return `<section class="card ${rec ? "k " + rec.kind : ""}">
      <div class="spread"><h3><a href="${exLink(S.me, it.exercise)}">${esc(it.exercise)}</a></h3>${rec ? `<span class="chip ${rec.kind}">${chipIcon(rec.kind)}${rec.label}</span>` : '<span class="chip">Neu</span>'}</div>
      ${muscleLine(it.exercise)}
      ${noteHTML(it.exercise)}
      ${last ? `<p class="lastline num">Zuletzt ${L.fmtD(last.d)}: ${last.sets.map(s => `${L.fmtW(s.w)}×${s.r}`).join(", ")}</p>` : '<p class="small muted">Noch kein Verlauf. Trag einfach ein, was du schaffst.</p>'}
      ${rec ? `<div class="target"><span class="big num">${L.fmtW(rec.w)}<small>kg</small></span><span class="small"><b>${rec.goal}</b></span>${platesHTML(it.exercise, rec.w)}</div>` : ""}
      ${rec?.note ? `<p class="note">${esc(rec.note)}</p>` : ""}
      ${it.hint ? `<p class="small" role="status"><i class="ph ph-lightning"></i> ${esc(it.hint)}</p>` : ""}
      <div class="sets num">
        <span class="h">Satz</span><span class="h">kg</span><span class="h">Wdh.</span><span></span>
        ${it.rows.map((r, j) => `
          <span class="i">${j + 1}</span>
          <input id="w-${i}-${j}" type="number" inputmode="decimal" step="${cfgFor(it.exercise).step ?? 0.25}" min="0" value="${r.w}" data-i="${i}" data-j="${j}" data-f="w" aria-label="Gewicht Satz ${j + 1}" class="${r.id ? "done" : ""}" ${r.id ? "readonly" : ""}>
          <input id="r-${i}-${j}" type="number" inputmode="numeric" min="1" value="${r.r}" placeholder="${r.tr ?? (rec ? rec.reps : "")}" data-i="${i}" data-j="${j}" data-f="r" aria-label="Wiederholungen Satz ${j + 1}" class="${r.id ? "done" : ""}" ${r.id ? "readonly" : ""}>
          <button class="tick ${r.id ? "on" : ""}" data-act="tick" data-i="${i}" data-j="${j}" aria-label="${r.id ? "Satz ${j + 1} zurücknehmen" : "Satz ${j + 1} abhaken"}" aria-pressed="${!!r.id}"><i class="ph ph-check"></i></button>${r.id ? feedbackEditor(r.id, r.feedback) : ""}`).join("")}
      </div>
      <div class="spread">
        <button class="link" data-act="addRow" data-i="${i}"><i class="ph ph-plus"></i> Satz</button>
        <span class="row">
          <button class="lside sm" data-act="moveEx" data-i="${i}" data-d="-1" aria-label="${esc(it.exercise)} nach oben" ${i === 0 ? "disabled" : ""}><i class="ph ph-arrow-up"></i></button>
          <button class="lside sm" data-act="moveEx" data-i="${i}" data-d="1" aria-label="${esc(it.exercise)} nach unten" ${i === active.items.length - 1 ? "disabled" : ""}><i class="ph ph-arrow-down"></i></button>
          <button class="link" data-act="removeEx" data-i="${i}" style="color:var(--muted)">Entfernen</button>
        </span>
      </div>
    </section>`;
  }).join("");
  const discard = S.confirm === "discard";
  return `<div class="top"><div><h1>${esc(active.title)}</h1><p class="muted num"><span id="elapsed">${elapsed(active.startedAt)}</span>, ${nSets(doneCount)} erledigt</p></div>
      <button class="btn" data-act="finish"><i class="ph ph-check"></i>Beenden</button></div>
    <label class="field" for="workoutMood">Stimmung ändern
      <select id="workoutMood">
        <option value="good" ${!active.light && active.daySets !== 2 ? "selected" : ""}>Guter Tag · 3 Sätze</option>
        <option value="short" ${!active.light && active.daySets === 2 ? "selected" : ""}>Schlechter Tag · 2 Sätze</option>
        <option value="light" ${active.light ? "selected" : ""}>Weniger Kraft · 2 Sätze · ca. −10 %</option>
      </select>
      ${!active.light && active.items.some(it => it.rows.some(r => r.id && r.light)) ? "Leichte Sätze erfasst. Deine reguläre Empfehlung bleibt geschützt." : ""}
    </label>
    ${cards || '<div class="empty">Noch keine Übung. Füg unten die erste hinzu.</div>'}
    <form class="card" id="addExForm">
      <label class="field" for="newEx">Übung hinzufügen<input id="newEx" type="text" list="exlist" autocomplete="off" placeholder="z. B. Latzug (Kabel)"></label>
      <datalist id="exlist">${allExercises().map(e => `<option value="${esc(e)}">`).join("")}</datalist>
      <button class="btn quiet" type="submit"><i class="ph ph-plus"></i>Hinzufügen</button>
    </form>
    ${discard ? `<div class="card"><p>Training wirklich verwerfen? Alle Sätze daraus werden gelöscht.</p>
        <div class="row"><button class="btn danger" data-act="discardYes">Verwerfen</button><button class="btn quiet" data-act="confirmNo">Behalten</button></div></div>`
      : `<button class="link" data-act="discard" style="color:var(--down)"><i class="ph ph-trash"></i> Training verwerfen</button>`}`;
}
const chipIcon = k => k === "up" ? '<i class="ph ph-arrow-up"></i> ' : k === "down" ? '<i class="ph ph-arrow-down"></i> ' : k === "stall" ? '<i class="ph ph-warning"></i> ' : "";

const reasonLabels = {
  arms: "Arme zuerst müde", grip: "Griffkraft am Limit", otherMuscle: "Anderer Muskel am Limit",
  interrupted: "Satz unterbrochen", otherLimit: "Anderer Grund – Gewicht halten",
  weight: "Gewicht war zu schwer", note: "Nur eine Notiz"
};
const feedbackKey = set => `bwau.setFeedback.${S.me}.${set.workout_id}.${set.id}`;

function feedbackEditor(id, feedback) {
  if (id == null) return "";
  return `<details class="set-feedback" style="grid-column:1/-1">
    <summary class="small muted">${feedback ? esc(reasonLabels[feedback.reason] || "Satznotiz") : "Grund für weniger Wiederholungen"}</summary>
    <label class="field">Was hat dich begrenzt?<select data-reason>
      <option value="">Keine Angabe</option>${Object.entries(reasonLabels).map(([key, label]) =>
        `<option value="${key}" ${feedback?.reason === key ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>
    <label class="field">Optionaler Kommentar<input type="text" data-comment maxlength="200" value="${esc(feedback?.note || "")}" placeholder="z. B. Trizeps war vor der Brust müde"></label>
    <p class="small muted">Der gewählte Grund steuert die Empfehlung. Deine Notiz bleibt auf diesem Gerät.</p>
    <button class="btn quiet" type="button" data-act="saveFeedback" data-id="${esc(id)}">Übernehmen</button>
  </details>`;
}

function adjustUpcoming(item, j) {
  const c = cfgFor(item.exercise);
  const rec = recFor(item.exercise, L.historyByExercise(S.sets, woMap(), active.workoutId));
  item.hint = L.adjustAfterSet(item.rows, j, { ...c, light: active.light, step: rec?.c.step ?? c.step ?? L.defaultStep(item.exercise, +item.rows[j].w) });
}

function applyFeedback(button) {
  const set = S.sets.find(s => String(s.id) === button.dataset.id);
  if (!set) return;
  const editor = button.closest(".set-feedback");
  const note = editor.querySelector("[data-comment]").value.trim().slice(0, 200);
  const reason = editor.querySelector("[data-reason]").value || (note ? "note" : "");
  const feedback = reason ? { reason, note } : null;
  const key = feedbackKey(set);
  try {
    if (feedback) localStorage.setItem(key, JSON.stringify(feedback));
    else localStorage.removeItem(key);
  } catch { toast("Speichern auf diesem Gerät ist fehlgeschlagen."); return }
  set.feedback = feedback;
  if (active?.workoutId === set.workout_id) {
    const item = active.items.find(it => it.rows.some(row => row.id === set.id));
    if (item) {
      const j = item.rows.findIndex(row => row.id === set.id);
      item.rows[j].feedback = feedback;
      if (item.lastAdjustedId === set.id) adjustUpcoming(item, j);
      saveActive();
    }
  }
  render();
  toast(feedback ? "Grund zum Satz gespeichert." : "Angabe entfernt.");
}

const pendingSets = new WeakSet();
async function tick(i, j) {
  const it = active.items[i], row = it.rows[j];
  if (pendingSets.has(row)) return;
  if (row.id) {
    await guard(async () => { await api.deleteSet(row.id); S.sets = S.sets.filter(s => s.id !== row.id); store.set(feedbackKey({ workout_id: active.workoutId, id: row.id }), null); row.id = null; row.light = false; row.feedback = null; active.lastAt = Date.now(); saveActive(); render() });
    return;
  }
  const wIn = $(`#w-${i}-${j}`), rIn = $(`#r-${i}-${j}`);
  const w = parseFloat(String(wIn.value).replace(",", ".")), r = parseInt(rIn.value || rIn.placeholder, 10);
  if (!(w >= 0)) { toast("Trag zuerst das Gewicht ein."); wIn.focus(); return }
  if (!(r > 0)) { toast("Trag zuerst die Wiederholungen ein."); rIn.focus(); return }
  row.w = w; row.r = r;
  row.plannedReps = row.tr ?? (parseInt(rIn.placeholder, 10) || cfgFor(it.exercise).min);
  const seconds = S.profile?.rest_seconds ?? 120;
  const deadline = Date.now() + seconds * 1000;
  const url = iPhoneWeb && store.get("bwau.autoClock") === true ? shortcutURL(deadline) : null;
  pendingSets.add(row);
  const saved = guard(async () => {
    const s = await api.addSet({ workout_id: active.workoutId, exercise: it.exercise, set_index: j, weight: w, reps: r });
    row.id = s.id; row.light = !!active.light; S.sets.push(s); active.lastAt = Date.now(); saveActive();
    // Restliche Sätze an die gerade geschaffte Leistung anpassen
    it.lastAdjustedId = s.id;
    adjustUpcoming(it, j);
    saveActive();
    startRest(seconds, deadline, Boolean(url));
    render();
  });
  try {
    // Launch from the tap itself, while Safari still grants user activation.
    if (url) window.location.href = url;
  } finally {
    await saved;
    pendingSets.delete(row);
  }
}

async function finishWorkout() {
  const n = active.items.reduce((a, it) => a + it.rows.filter(r => r.id).length, 0);
  if (!n) { S.confirm = "discard"; render(); return }
  await guard(async () => {
    await api.finishWorkout(active.workoutId);
    const workoutId = active.workoutId;
    const workout = S.workouts.find(w => w.id === workoutId);
    if (workout) workout.ended_at = new Date().toISOString();
    active = null; saveActive(); rest = null; saveRest(); syncRestPush(); releaseAwake();
    location.hash = "analyse/" + workoutId;
    render(); scrollTo(0, 0);
    await loadMine(); render();
  });
}
async function discardWorkout() {
  await guard(async () => {
    await api.deleteWorkout(active.workoutId);
    active = null; saveActive(); rest = null; saveRest(); syncRestPush(); S.confirm = null; releaseAwake();
    await loadMine(); render();
  });
}

// ---------- Automatisch beenden nach 30 Minuten ohne neuen Satz ----------
// Läuft in der App; Supabase macht dasselbe jede Minute, falls die App zu ist (004_admin_autoend.sql).
const AUTO_END_MS = 30 * 60e3;
let autoEnding = false;
async function checkAutoEnd() {
  if (!active || !S.me || autoEnding) return;
  const last = active.lastAt ?? Date.parse(active.startedAt);
  if (Date.now() - last < AUTO_END_MS) return;
  autoEnding = true;
  const n = active.items.reduce((a, it) => a + it.rows.filter(r => r.id).length, 0);
  try {
    if (n) await api.updateWorkout(active.workoutId, { ended_at: new Date(last).toISOString() });
    else await api.deleteWorkout(active.workoutId);
  } catch { /* Supabase hat es vielleicht schon beendet; reconcileActive räumt auf */ }
  const t = active.title, workoutId = active.workoutId;
  active = null; saveActive(); rest = null; saveRest(); syncRestPush(); releaseAwake();
  await guard(async () => {
    await loadMine();
    if (n && S.workouts.some(w => w.id === workoutId && w.ended_at)) location.hash = "analyse/" + workoutId;
    render();
  });
  toast(n ? `${t} wurde nach 30 Minuten ohne neuen Satz beendet` : `${t} ohne Sätze wurde verworfen`);
  autoEnding = false;
}
// Wenn Supabase das Training inzwischen beendet oder gelöscht hat, den lokalen Stand aufräumen
function reconcileActive() {
  if (!active) return;
  const w = S.workouts.find(x => x.id === active.workoutId);
  if (w && !w.ended_at) {
    if (active.light && active.daySets === 3) {
      active.daySets = 2;
      for (const item of active.items) trimUnusedThirdSet(item.rows);
    }
    for (const item of active.items) {
      const cfg = cfgFor(item.exercise);
      if (!cfg.machine || cfg.step !== 5) continue;
      for (const row of item.rows) {
        if (!row.id && !row.manual && row.r === "" && +row.w > 0) row.w = L.machineWeight(+row.w, cfg);
      }
    }
    saveActive();
    return;
  }
  const t = active.title;
  active = null; saveActive(); rest = null; saveRest(); releaseAwake();
  if (w?.ended_at && route() === "training") location.hash = "analyse/" + w.id;
  setTimeout(() => toast(`${t} wurde nach 30 Minuten ohne neuen Satz automatisch beendet`), 300);
}

// ---------- Pausen-Timer ----------
let audio;
function unlockAudio() {
  if (audio) return;
  try { audio = new (window.AudioContext || window.webkitAudioContext)() } catch { }
}
function beep() {
  if (!audio) return;
  try {
    // Kurzer Ton, der laufende Musik nach Möglichkeit nur kurz leiser macht (Safari 16.4+)
    if (navigator.audioSession) { navigator.audioSession.type = "transient"; setTimeout(() => { navigator.audioSession.type = "auto" }, 1500) }
    audio.resume?.();
    [0, 0.22, 0.44].forEach((t, k) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = k === 2 ? 1046 : 784; o.connect(g); g.connect(audio.destination);
      const at = audio.currentTime + t;
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.35, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
      o.start(at); o.stop(at + 0.2);
    });
  } catch { }
  navigator.vibrate?.([200, 100, 200]);
}
function startRest(sec, end, clockRequested) { rest = { end, total: sec, beeped: false, clockRequested }; saveRest(); renderTimer(); syncRestPush() }
function renderTimer() {
  const el = $("#timer");
  if (!rest || !S.me) { el.hidden = true; return }
  const left = Math.round((rest.end - Date.now()) / 1000);
  if (left <= 0 && !rest.beeped) { rest.beeped = true; saveRest(); if (!nativeTimer) beep() }
  if (left < -8) { rest = null; saveRest(); el.hidden = true; return }
  el.hidden = false;
  el.classList.toggle("over", left <= 0);
  const pct = Math.max(0, Math.min(100, left / rest.total * 100));
  const t = Math.max(0, left), mm = Math.floor(t / 60), ss = String(t % 60).padStart(2, "0");
  const html = left <= 0
    ? `<div class="in"><i class="ph ph-timer" style="font-size:24px"></i><span class="t">Los</span><span style="flex:1">Pause vorbei, nächster Satz.</span><button data-act="restSkip" aria-label="Schließen"><i class="ph ph-x"></i></button></div>`
    : `<div class="in"><span class="t num">${mm}:${ss}</span><div class="bar"><i style="width:${pct}%"></i></div>
       ${iPhoneWeb ? `<button data-act="clockStart" aria-label="Restzeit in Apple Uhr starten">Uhr</button>` : ""}
       <button data-act="restAdd" data-d="-15" aria-label="15 Sekunden weniger">−15</button><button data-act="restAdd" data-d="15" aria-label="15 Sekunden mehr">+15</button>
       <button data-act="restSkip" aria-label="Pause überspringen"><i class="ph ph-skip-forward"></i></button></div>`;
  if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html }
}

// Bildschirm während des Trainings anlassen (wo der Browser es erlaubt)
let wake = null;
async function keepAwake() { try { if (active && !wake && document.visibilityState === "visible") { wake = await navigator.wakeLock?.request("screen"); wake?.addEventListener("release", () => (wake = null)) } } catch { } }
function releaseAwake() { try { wake?.release() } catch { } wake = null }

// ---------- Pläne ----------
function planEditor() {
  const p = S.editPlan;
  return `<div class="top"><h1>${p.id ? "Plan bearbeiten" : "Neuer Plan"}</h1></div>
  <form class="card" id="planForm">
    <label class="field" for="pname">Name<input id="pname" type="text" maxlength="40" value="${esc(p.name)}" placeholder="z. B. Push" required></label>
    <div class="stack">
      ${p.items.map((it, k) => `<div class="row" style="flex-wrap:nowrap">
        <label class="field" for="pex-${k}" style="flex:1;min-width:0">Übung ${k + 1}<input id="pex-${k}" type="text" list="exlist" value="${esc(it.exercise)}" data-k="${k}" data-pf="exercise" autocomplete="off"></label>
        <label class="field" for="pst-${k}" style="width:5.5em">Sätze<input id="pst-${k}" type="number" min="1" max="10" value="${it.sets}" data-k="${k}" data-pf="sets"></label>
        <button type="button" class="tick" style="align-self:flex-end" data-act="planDel" data-k="${k}" aria-label="Übung ${k + 1} entfernen"><i class="ph ph-x"></i></button>
      </div>`).join("")}
      <datalist id="exlist">${allExercises().map(e => `<option value="${esc(e)}">`).join("")}</datalist>
      <button type="button" class="btn quiet" data-act="planAdd"><i class="ph ph-plus"></i>Übung</button>
    </div>
    <label class="check" for="pshared"><input id="pshared" type="checkbox" ${p.shared ? "checked" : ""}> Mit Freunden teilen</label>
    <div class="row"><button class="btn" type="submit">Speichern</button><button type="button" class="btn quiet" data-act="planCancel">Abbrechen</button></div>
  </form>
  ${p.id ? (S.confirm === "deletePlan"
    ? `<div class="card"><p>Plan „${esc(p.name)}“ löschen?</p><div class="row"><button class="btn danger" data-act="planDeleteYes">Löschen</button><button class="btn quiet" data-act="confirmNo">Behalten</button></div></div>`
    : `<button class="link" data-act="planDelete" style="color:var(--down)"><i class="ph ph-trash"></i> Plan löschen</button>`) : ""}`;
}
function readPlanForm() {
  const p = S.editPlan;
  p.name = $("#pname")?.value ?? p.name; p.shared = $("#pshared")?.checked ?? p.shared;
  document.querySelectorAll("[data-pf]").forEach(inp => { const it = p.items[+inp.dataset.k]; if (it) it[inp.dataset.pf] = inp.dataset.pf === "sets" ? Math.max(1, parseInt(inp.value, 10) || 3) : inp.value });
}
async function savePlan() {
  readPlanForm();
  const p = S.editPlan;
  p.items = p.items.map(i => ({ exercise: i.exercise.trim(), sets: i.sets })).filter(i => i.exercise);
  if (!p.name.trim()) { S.error = "Gib dem Plan einen Namen."; return render() }
  await guard(async () => {
    for (const i of p.items) if (!allExercises().includes(i.exercise)) { await api.addExercise(i.exercise); S.custom.push(i.exercise) }
    await api.savePlan({ ...p, name: p.name.trim() });
    S.editPlan = null; S.plans = await api.plans(); render(); toast("Plan gespeichert");
  });
}

// ---------- Fortschritt ----------
function muscleBreakdown(days) {
  const cutoff = new Date();
  cutoff.setHours(0,0,0,0);
  cutoff.setDate(cutoff.getDate() - days + 1);
  const now = Date.now();
  const ids = new Set(S.workouts.filter(w => w.ended_at && Date.parse(w.started_at) >= +cutoff &&
    Date.parse(w.started_at) <= now).map(w => w.id));
  const groups = new Map();
  let unknown = 0;
  for (const set of S.sets) {
    if (!ids.has(set.workout_id)) continue;
    const muscles = musclesFor(set.exercise);
    if (!muscles) { unknown++; continue; }
    for (const muscle of muscles.primary) {
      if (!groups.has(muscle)) groups.set(muscle, { count: 0, exercises: new Map() });
      const row = groups.get(muscle);
      row.count++;
      row.exercises.set(set.exercise, (row.exercises.get(set.exercise) || 0) + 1);
    }
  }
  const sorted = [...groups].sort((a,b) => b[1].count - a[1].count);
  return sorted.map(([name, row]) => `<details class="muscle-row">
    <summary>${esc(name)} <b>${nSets(row.count)}</b>
      <span aria-hidden="true" style="--volume:${100 * row.count / sorted[0][1].count}%"></span>
    </summary>
    ${[...row.exercises].map(([ex,count]) => `<a class="vb-session" href="${exLink(S.me,ex)}">${esc(ex)} <b>${count} ›</b></a>`).join("")}
    </details>`).join("") +
    (unknown ? `<p class="small muted">Ohne Muskelzuordnung · ${nSets(unknown)}</p>` : "") +
    (!sorted.length ? "<p>Keine zugeordneten Sätze in diesem Zeitraum.</p>" : "");
}

function strengthFocus(exercises) {
  const labels = { arms: "Arme", grip: "Griffkraft", otherMuscle: "andere Muskeln" };
  for (const exercise of exercises) {
    const sessions = exercise.sessions.slice(-4);
    for (const [reason, label] of Object.entries(labels)) {
      const limited = session => session.sets.some(set => set.feedback?.reason === reason);
      const count = sessions.filter(limited).length;
      if (count < 2 || !limited(sessions.at(-1))) continue;
      return `<section class="card analysis-next"><h2>Dein Trainingsfokus</h2>
        <p>Bei <b>${esc(exercise.name)}</b> hast du in ${count} der letzten ${sessions.length} Einheiten „${label}“ als Limit markiert.</p>
        <p>Probiere die Übung beim nächsten Mal früher im Training. Vergleiche bei gleichem Gewicht, was dich im letzten Satz begrenzt.</p>
        <a class="link" href="${exLink(S.me,exercise.name)}">Verlauf ansehen</a></section>`;
    }
  }
  const focus = exercises.find(e => e.adv.kind === "stall") || exercises.find(e => e.adv.kind === "up");
  if (!focus) return "";
  return `<section class="card analysis-next"><h2>Dein Trainingsfokus</h2>
    <a href="${exLink(S.me,focus.name)}"><b>${esc(focus.name)}</b></a>
    <p>${esc(focus.adv.note || `Nächster Versuch mit ${L.fmtW(focus.adv.w)} kg. ${focus.adv.goal}`)}</p></section>`;
}

function progressView() {
  const h = L.historyByExercise(S.sets, woMap(), active?.workoutId);
  const list = [...h.values()];
  if (!list.length) return `<h1>Fortschritt</h1><div class="empty">Hier erscheinen deine Empfehlungen, sobald du trainiert hast. Du kannst auch deine alten Hevy-Daten im Profil importieren.<a class="btn quiet" href="#profil">Zum Profil</a></div>`;
  const newest = Math.max(...list.map(e => e.sessions.at(-1).d));
  list.forEach(e => { e.adv = L.advise(e, cfgFor(e.name)); e.last = e.sessions.at(-1) });
  const recent = list.filter(e => (newest - e.last.d) / 864e5 <= 45), old = list.filter(e => !recent.includes(e));
  const titles = [];
  [...S.workouts].reverse().forEach(w => { if (!titles.includes(w.title) && recent.some(e => e.last.title === w.title)) titles.push(w.title) });
  if (!S.progTab || (S.progTab !== "*" && !titles.includes(S.progTab))) S.progTab = titles[0] || "*";
  const order = { up: 0, down: 1, stall: 2, hold: 3 };
  const shown = recent.filter(e => S.progTab === "*" || e.last.title === S.progTab).sort((a, b) => order[a.adv.kind] - order[b.adv.kind] || b.last.d - a.last.d);
  const t = { up: 0, hold: 0, stall: 0, down: 0 }; shown.forEach(e => t[e.adv.kind]++);
  return `<h1>Fortschritt</h1>
    <details class="card muscle-overview">
      <summary>Muskelübersicht</summary>
      <label class="field">Alle abgeschlossenen Trainings<select id="muscleDays">
        <option value="7">Letzte 7 Tage</option><option value="28">Letzte 28 Tage</option></select></label>
      <p class="small muted">Sätze je Hauptmuskel. Eine Übung kann mehrere Muskeln zählen. Tippe auf einen Muskel für die Übungen.</p>
      <div id="muscleRows">${muscleBreakdown(7)}</div>
    </details>
    <div class="tally">${[["up", "Steigern"], ["hold", "Halten"], ["stall", "Stagniert"], ["down", "Runter"]].map(([k, l]) => `<div class="t-${k}"><b class="num">${t[k]}</b><span>${l}</span></div>`).join("")}</div>
    <div class="pills" role="group" aria-label="Training wählen">${[...titles, "*"].map(x => `<button class="pill" data-act="progTab" data-v="${esc(x)}" aria-pressed="${S.progTab === x}">${x === "*" ? "Alle" : esc(x)}</button>`).join("")}</div>
    ${paused() ? "" : strengthFocus(shown)}
    <div class="stack">${shown.map(progressCard).join("")}</div>
    ${old.length ? `<details><summary>Länger als 45 Tage nicht gemacht (${old.length})</summary><div class="stack" style="margin-top:8px">${old.sort((a, b) => b.last.d - a.last.d).map(progressCard).join("")}</div></details>` : ""}
    <p class="small muted">Steigern, wenn dein bester Satz das obere Ende des Bereichs erreicht. Runter nach zweimal unter dem unteren Ende. Stagniert nach 4 Einheiten ohne neue Bestleistung beim selben Gewicht.</p>`;
}
function progressCard(e) {
  const a = e.adv, L1 = e.last, open = S.openSettings === e.name, c = cfgFor(e.name);
  const prevBest = Math.max(0, ...e.sessions.slice(0, -1).map(s => s.e1));
  const pr = e.sessions.length > 1 && L1.e1 > prevBest + 0.01;
  const key = encodeURIComponent(e.name);
  return `<article class="card k ${a.kind}">
    <div class="spread"><h3><a href="${exLink(S.me, e.name)}">${esc(e.name)}</a></h3><span class="chip ${a.kind}">${chipIcon(a.kind)}${a.label}</span></div>
    <div class="pbody">
      <div><span class="big num">${L.fmtW(a.w)}<small>kg</small></span><p class="small"><b>${a.goal}</b></p></div>
      <div class="spark">${L.sparkSVG(e.sessions.slice(-12).map(s => s.e1), 110, 40)}<span>ca. ${Math.round(L1.e1)} kg${pr ? ' <span class="pr">Rekord</span>' : ""}</span></div>
    </div>
    ${platesHTML(e.name, a.w)}
    ${a.note ? `<p class="note">${esc(a.note)}</p>` : ""}
    <div class="spread"><p class="lastline num">Zuletzt ${L.fmtD(L1.d)}: ${L1.sets.map(s => `${L.fmtW(s.w)}×${s.r}`).join(", ")}</p>
      <button class="lside" data-act="openSettings" data-v="${key}" aria-expanded="${open}" aria-label="Bereich und Stufe anpassen${c.custom ? " (eigene Werte)" : ""}"><i class="ph ph-sliders-horizontal"></i></button></div>
    ${open ? `<div class="settings" data-ex="${key}">
      <label class="field" for="smin">Wdh. min<input id="smin" type="number" min="1" max="30" value="${c.min}" data-s="rep_min"></label>
      <label class="field" for="smax">Wdh. max<input id="smax" type="number" min="1" max="50" value="${c.max}" data-s="rep_max"></label>
      <label class="field" for="sstep">Stufe kg<input id="sstep" type="number" min="0.5" max="20" step="0.25" value="${a.c.step}" data-s="step"></label>
      ${c.custom ? `<button class="link" data-act="resetSettings" data-v="${key}">Zurücksetzen</button>` : ""}</div>` : ""}
  </article>`;
}

// ---------- Feed ----------
function initials(n) { return esc((n || "?").trim().slice(0, 1).toUpperCase()) }
function when(d) {
  const min = Math.round((Date.now() - new Date(d)) / 60000);
  if (min < 60) return min <= 1 ? "gerade eben" : `vor ${min} Min.`;
  if (min < 12 * 60) return `vor ${Math.round(min / 60)} Std.`;
  return ago(d) === "gestern" ? "gestern" : L.fmtDT(d);
}
function feedView() {
  if (!S.feed) { loadFeed(); return `<h1>Feed</h1><p class="muted">Lädt die letzten Trainings …</p>` }
  const best = new Set((S.best || []).map(b => b.user_id + "|" + b.exercise + "|" + b.workout_id));
  const list = S.feed.filter(w => !S.feedMine || w.user_id === S.me).filter(w => w.sets.length || !w.ended_at || cardioData(w));
  // Rekord nur, wenn die Person die Übung schon einmal vorher gemacht hat (sonst ist das erste Training voller „Rekorde“)
  const isRecord = (w, ex) => best.has(w.user_id + "|" + ex + "|" + w.id)
    && S.feed.some(o => o.user_id === w.user_id && o.started_at < w.started_at && o.sets.some(s => s.exercise === ex));
  const card = w => {
    const by = new Map();
    for (const s of w.sets) { const b = by.get(s.exercise); if (!b || L.e1rm(s.weight, s.reps) > L.e1rm(b.weight, b.reps)) by.set(s.exercise, s) }
    const rows = [...by.values()];
    const live = !w.ended_at && Date.now() - new Date(w.started_at) < 4 * 3600e3;
    const mins = Math.round(((w.ended_at ? new Date(w.ended_at) : live ? Date.now() : NaN) - new Date(w.started_at)) / 60000);
    const vol = w.sets.reduce((t, s) => t + s.weight * s.reps, 0);
    const recs = rows.filter(s => isRecord(w, s.exercise)).length;
    const open = S.feedOpen.has(w.id), shown = open ? rows : rows.slice(0, 3);
    const muscles = muscleSummary(rows.map(s => s.exercise));
    // Gerade gestartet, noch kein Satz: nur eine schlanke Zeile statt lauter Nullen
    const cardio = cardioData(w);
    if (cardio) return `<article class="post slim"><a class="who" href="#person/${w.user_id}"><span class="av ${avc(w.user_id)}">${initials(nameOf(w.user_id))}</span><span><b>${esc(nameOf(w.user_id))}</b><span class="small muted">${esc(w.title)} · ${cardio.minutes} Min. · ${when(w.ended_at)}</span></span></a></article>`;
    if (!rows.length) return `<article class="post slim"><div class="spread"><a class="who" href="#person/${w.user_id}"><span class="av ${avc(w.user_id)}">${initials(nameOf(w.user_id))}</span>
        <span><b>${esc(nameOf(w.user_id))}</b><span class="small muted">startet ${esc(w.title)}, ${when(w.started_at)}</span></span></a><span class="chip live"><i class="ph ph-record"></i>Trainiert gerade</span></div></article>`;
    return `<article class="post">
      <div class="spread"><a class="who" href="#person/${w.user_id}"><span class="av ${avc(w.user_id)}">${initials(nameOf(w.user_id))}</span>
        <span><b>${esc(nameOf(w.user_id))}</b><span class="small muted">${when(w.started_at)}</span></span></a>
        <span class="row">${live ? '<span class="chip live"><i class="ph ph-record"></i>Trainiert gerade</span>' : ""}
        ${isAdmin() && w.user_id !== S.me ? `<button class="lside" data-act="adminDelWo" data-id="${w.id}" aria-label="Training von ${esc(nameOf(w.user_id))} löschen (Admin)"><i class="ph ph-trash"></i></button>` : ""}</span></div>
      ${S.confirm === "adminDelWo" + w.id ? `<div class="confirm"><p>Training „${esc(w.title)}“ von ${esc(nameOf(w.user_id))} mit allen Sätzen löschen?</p>
        <div class="row"><button class="btn danger" data-act="adminDelWoYes" data-id="${w.id}">Löschen</button><button class="btn quiet" data-act="confirmNo">Behalten</button></div></div>` : ""}
      <h2 class="post-t">${esc(w.title)}</h2>
      <div class="kpis num">
        <div><b>${Number.isFinite(mins) ? mins : "–"}</b><span>${live ? "Min. bisher" : "Minuten"}</span></div>
        <div><b>${w.sets.length}</b><span>Sätze</span></div>
        <div><b>${vol >= 1000 ? L.fmtW(Math.round(vol / 100) / 10) : L.fmtW(Math.round(vol))}</b><span>${vol >= 1000 ? "Tonnen" : "kg"} bewegt</span></div>
        ${recs ? `<div class="gold"><b>${recs}</b><span>${recs === 1 ? "Rekord" : "Rekorde"}</span></div>` : ""}
      </div>
      ${muscles.length ? `<div class="mchips">${muscles.map(m => `<span class="mchip">${esc(m)}</span>`).join("")}</div>` : ""}
      ${rows.length ? `<div class="lifts num">${shown.map(s => `<span><a href="${exLink(w.user_id, s.exercise)}">${esc(s.exercise)}</a>${isRecord(w, s.exercise) ? ' <i class="ph ph-trophy gold-i" aria-label="Rekord"></i>' : ""}</span><span>${L.fmtW(s.weight)} × ${s.reps}</span>`).join("")}</div>
        ${rows.length > 3 ? `<button class="link small" data-act="feedOpen" data-id="${w.id}">${open ? "Weniger anzeigen" : `Alle ${rows.length} Übungen`}</button>` : ""}` : ""}
      ${socialHTML(w)}
    </article>`;
  };
  return `<h1>Feed</h1>
    ${weekStrip()}
    <div class="pills"><button class="pill" data-act="feedMine" data-v="0" aria-pressed="${!S.feedMine}">Alle</button><button class="pill" data-act="feedMine" data-v="1" aria-pressed="${S.feedMine}">Nur ich</button></div>
    ${list.length ? `<div class="stack">${list.map(card).join("")}</div>` : `<div class="empty">Noch keine Trainings. Sobald jemand ein Training beendet, taucht es hier auf.</div>`}`;
}

async function loadFeed() {
  await guard(async () => { [S.feed, S.best, S.profiles, S.weeks] = await Promise.all([api.feed(), api.bestLifts(), api.profiles(), api.weekWorkouts(new Date(Date.now() - 400 * 864e5).toISOString())]); if (route() === "feed") render() });
}

// ---------- Rangliste ----------
function leaderboardView() {
  const modes = `<div class="pills"><button class="pill" data-act="lbMode" data-v="best" aria-pressed="${S.lbMode === "best"}">Bestenliste</button><button class="pill" data-act="lbMode" data-v="ch" aria-pressed="${S.lbMode === "ch"}">Challenges</button></div>`;
  return `<h1>Rangliste</h1>${modes}` + (S.lbMode === "ch" ? challengesView() : bestView());
}
function bestView() {
  if (!S.best) { loadBest(); return `<p class="muted">Lädt …</p>` }
  const byEx = new Map();
  S.best.forEach(b => { (byEx.get(b.exercise) ?? byEx.set(b.exercise, []).get(b.exercise)).push(b) });
  if (!byEx.size) return `<div class="empty">Noch keine Sätze eingetragen. Die Rangliste füllt sich mit dem ersten Training.</div>`;
  const exs = [...byEx.keys()].sort((a, b) => byEx.get(b).length - byEx.get(a).length || a.localeCompare(b, "de"));
  if (!S.lbEx || !byEx.has(S.lbEx)) S.lbEx = exs.find(e => /^Bankdrücken \(Langhantel\)$/.test(e)) || exs[0];
  const rows = byEx.get(S.lbEx).sort((a, b) => b.e1rm - a.e1rm);
  return `
    <label class="field" for="lbEx">Übung<select id="lbEx">${exs.map(e => `<option value="${esc(e)}" ${e === S.lbEx ? "selected" : ""}>${esc(e)} (${byEx.get(e).length})</option>`).join("")}</select></label>
    <div class="card" style="gap:0">${rows.map((r, k) => `<a class="rank ${k === 0 ? "first" : ""} ${r.user_id === S.me ? "mine" : ""}" href="${exLink(r.user_id, r.exercise)}">
        <span class="pos num">${k + 1}</span><span class="av ${avc(r.user_id)}">${initials(nameOf(r.user_id))}</span>
        <div style="min-width:0"><h3>${esc(nameOf(r.user_id))}</h3><p class="small muted num">${L.fmtW(r.weight)} kg × ${r.reps}, ${L.fmtD(r.performed_at)}</p></div>
        <div class="val num"><b>${L.fmtW(Math.round(r.e1rm))}</b> <span class="small muted">kg</span></div></a>`).join("")}</div>
    <p class="small muted">Geschätztes Maximalgewicht für 1 Wiederholung (1RM), berechnet aus dem besten Satz mit bis zu 15 Wiederholungen.</p>`;
}
async function loadBest() { await guard(async () => { [S.best, S.profiles] = await Promise.all([api.bestLifts(), api.profiles()]); if (route() === "rangliste") render() }) }

// ---------- Profil ----------
function profileView() {
  const p = S.profile || {};
  const n = S.workouts.filter(w => w.ended_at).length;
  return `<div class="top"><div><h1>${esc(p.name)}</h1><p class="muted">${nTrain(n)}, ${nSets(S.sets.length)}${isAdmin() ? " <span class=\"chip\">Admin</span>" : ""}</p></div><span class="av me" style="width:48px;height:48px;font-size:1.4rem">${initials(p.name)}</span></div>
    ${(() => { const st = weeklyStats(S.workouts.filter(w => w.ended_at).map(w => w.started_at), p.weekly_goal ?? 3); return `<div class="card"><div class="spread"><h3>Diese Woche</h3>${streakBadge(st.streak)}</div>${pips(st.thisWeek, p.weekly_goal ?? 3)}</div>` })()}
    ${DEMO ? '<p class="demo">Demo-Modus: Noch keine Datenbank verbunden. Daten bleiben nur in diesem Browser, Freunde sehen sie nicht.</p>' : ""}
    ${breakPanel()}
    <section class="card"><h2>Darstellung</h2>
      <div class="theme-switch" role="group" aria-label="Farbschema auf diesem Gerät">
        ${[["auto","System","devices"],["light","Hell","sun"],["dark","Dunkel","moon"]].map(([key,label,icon]) =>
          `<button data-act="theme" data-theme="${key}" aria-pressed="${preference === key}"><i class="ph ph-${icon}" aria-hidden="true"></i>${label}</button>`).join("")}
      </div>
    </section>
    <form class="card" id="profileForm">
      <h2>Einstellungen</h2>
      <div class="row" style="align-items:flex-end">
        <label class="field" for="prmin" style="width:7em">Wdh. min<input id="prmin" type="number" min="1" max="30" value="${p.rep_min ?? 6}"></label>
        <label class="field" for="prmax" style="width:7em">Wdh. max<input id="prmax" type="number" min="1" max="50" value="${p.rep_max ?? 8}"></label>
        <label class="field" for="prrest" style="width:8em">Pause (Sek.)<input id="prrest" type="number" min="15" max="600" step="15" value="${p.rest_seconds ?? 120}"></label>
        <label class="field" for="prgoal" style="width:8em">Wochenziel<input id="prgoal" type="number" min="1" max="7" value="${p.weekly_goal ?? 3}"></label>

      </div>
      <p class="small muted">Der Wiederholungsbereich gilt für alle Übungen, außer du stellst ihn unter Fortschritt pro Übung anders ein.</p>
      <button class="btn" type="submit">Speichern</button>
    </form>
    ${pushCard()}
    ${myWorkoutsCard()}
    <div class="card">
      <h2>Daten importieren</h2>
      <p class="small muted">Hevy: die CSV auswählen. Alpha Progression: Körpergewicht, Übungen, Plan und Trainings einzeln kopieren und nacheinander hier einfügen, die Reihenfolge ist egal. Schon importierte Trainings werden übersprungen.</p>
      <label class="btn quiet" for="hevyFile" style="align-self:flex-start"><i class="ph ph-upload-simple"></i>Dateien auswählen<input id="hevyFile" type="file" multiple accept=".csv,.txt,text/csv,text/plain" hidden></label>
      <label class="field" for="importText">Oder Text einfügen<textarea id="importText" rows="3" autocomplete="off"></textarea></label>
      <button class="btn quiet" data-act="importPaste" style="align-self:flex-start">Text importieren</button>
      ${S.importMsg ? `<p class="small" role="status">${esc(S.importMsg)}</p>` : ""}
      ${S.importLog.length ? `<ul class="importlog small">${S.importLog.map(x => `<li><i class="ph ph-check"></i> ${esc(x)}</li>`).join("")}</ul>` : ""}
    </div>
    ${calendarCard()}
    <div class="card"><h2>Meine Daten</h2>
      <p class="small muted">Alle deine Sätze als CSV-Datei, zum Beispiel für Excel oder eine andere App.</p>
      <button class="btn quiet" data-act="exportCsv" style="align-self:flex-start"><i class="ph ph-download-simple"></i>Als CSV exportieren</button></div>
    <form class="card" id="pinForm">
      <h2>PIN ändern</h2>
      <label class="field" for="newPin">Neue PIN (4 bis 6 Ziffern)<input id="newPin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></label>
      <button class="btn quiet" type="submit" style="align-self:flex-start">PIN ändern</button>
    </form>
    <div class="card">
      <h2>Auf den Home-Bildschirm</h2>
      <p class="small muted">In Safari auf Teilen tippen, dann „Zum Home-Bildschirm“. Dann startet BWAU wie eine App im Vollbild.</p>
    </div>
    <button class="btn danger" data-act="logout"><i class="ph ph-sign-out"></i>Abmelden</button>`;
}
function myWorkoutsCard() {
  const list = S.workouts.filter(w => w.ended_at).slice().reverse();
  if (!list.length) return "";
  const shown = S.showAllWo ? list : list.slice(0, 8);
  const count = id => S.sets.filter(s => s.workout_id === id).length;
  return `<div class="card"><h2>Meine Trainings</h2>
    <div class="wolist">${shown.map(w => `<a href="#${cardioData(w) ? "analyse" : "workout"}/${w.id}"><span>${esc(w.title)} <span class="small muted">${L.fmtDT(w.started_at)}</span></span><span class="small muted num">${cardioData(w) ? cardioData(w).minutes + " Min." : nSets(count(w.id))} <i class="ph ph-pencil-simple"></i></span></a>`).join("")}</div>
    ${list.length > 8 ? `<button class="link" data-act="showAllWo">${S.showAllWo ? "Weniger anzeigen" : `Alle ${list.length} anzeigen`}</button>` : ""}</div>`;
}
async function importData(getText) {
  S.importMsg = "Lese Daten …"; render();
  await guard(async () => {
    const text = await getText();
    const hevy = /exercise_title/.test(text.slice(0, 2000));
    const ap = hevy ? null : L.parseAlphaProgression(text);
    const list = hevy ? L.hevyToWorkouts(L.parseCSV(text)) : ap.workouts;
    if (!list.length && !(ap && (ap.plans.length || ap.bodyweight || ap.exercises.length)))
      throw new Error("Das Format wurde nicht erkannt oder es stehen keine Daten darin. Unterstützt: Hevy und die vier Teile von Alpha Progression.");
    const parts = [];
    if (list.length) {
      const res = await api.importWorkouts(list, (d, t) => { S.importMsg = `Importiere ${d} von ${t} Trainings …`; render() });
      parts.push(res.added ? `${nTrain(res.added)} importiert${res.skipped ? `, ${res.skipped} waren schon da` : ""}` : "Alle Trainings waren schon da");
    }
    if (ap) {
      // Wiederholungsziele aus dem Export übernehmen, eigene Einstellungen bleiben unangetastet
      for (const [ex, target] of ap.targets) if (S.settings.get(ex)?.rep_max == null) await api.saveSetting(ex, { rep_min: Math.max(1, target - 2), rep_max: target, step: null });
      let newPlans = 0, newEx = 0;
      for (const p of ap.plans) if (!S.plans.some(x => x.user_id === S.me && x.name === p.name)) { await api.savePlan({ name: p.name, items: p.items, shared: false }); newPlans++ }
      for (const ex of new Set(ap.exercises)) if (!allExercises().includes(ex)) { await api.addExercise(ex); newEx++ }
      if (ap.plans.length) parts.push(newPlans ? `${newPlans} ${newPlans === 1 ? "Plan" : "Pläne"} angelegt` : "Alle Pläne waren schon da");
      if (ap.exercises.length) parts.push(newEx ? `${newEx} eigene ${newEx === 1 ? "Übung" : "Übungen"} angelegt` : "Alle Übungen waren schon da");
      if (ap.bodyweights.length) parts.push("Körpergewicht wird nicht übernommen");
    }
    await loadMine();
    S.importMsg = null;
    S.importLog.push(parts.join(", ") + ".");
    render();
  });
  if (S.error) { S.importMsg = null; render() }
}

// ---------- Unterseiten: Hilfen ----------
const backLink = fallback => `<button class="link back" data-act="back" data-v="${fallback}"><i class="ph ph-caret-left"></i> Zurück</button>`;
const exLink = (uid, ex) => `#uebung/${uid}/${encodeURIComponent(ex)}`;
const localISO = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}` };
// Trainingsdaten einer Person (eigene sofort, andere werden nachgeladen)
function dataFor(uid) {
  if (uid === S.me) return { workouts: S.workouts, sets: S.sets };
  if (S.people[uid]) return S.people[uid];
  if (!S.peopleLoading.has(uid)) {
    S.peopleLoading.add(uid);
    guard(async () => { const [workouts, sets] = await Promise.all([api.userWorkouts(uid), api.userSets(uid)]); S.people[uid] = { workouts, sets }; S.peopleLoading.delete(uid); render() });
  }
  return null;
}

// ---------- Übungsseite ----------
function exerciseView(uid, ex) {
  const d = dataFor(uid);
  if (!d) return `${backLink("fortschritt")}<p class="muted">Lädt …</p>`;
  const h = L.historyByExercise(d.sets, new Map(d.workouts.map(w => [w.id, w])), uid === S.me ? active?.workoutId : undefined);
  const e = h.get(ex);
  if (!e) return `${backLink("fortschritt")}<h1 class="h1s">${esc(ex)}</h1>${muscleCard(ex)}<div class="empty">Zu dieser Übung gibt es noch keine Sätze.</div>`;
  let best = 0; const prs = [];
  for (const s of e.sessions) if (s.e1 > best + 0.01) { best = s.e1; prs.push(s) }
  let top = null;
  for (const s of e.sessions) for (const x of s.sets) if (x.r <= 15 && (!top || L.e1rm(x.w, x.r) > L.e1rm(top.w, top.r))) top = { ...x, d: s.d };
  const rec = uid === S.me ? L.advise(e, cfgFor(ex)) : null;
  const who = uid === S.me ? "" : `<p class="muted">von <a href="#person/${uid}">${esc(nameOf(uid))}</a></p>`;
  return `${backLink(uid === S.me ? "fortschritt" : "person/" + uid)}
    <div><h1 class="h1s">${esc(ex)}</h1>${who}</div>
    <div class="stats num">
      <div><b>${Math.round(best)}</b><span>kg 1RM geschätzt</span></div>
      ${top ? `<div><b>${L.fmtW(top.w)}×${top.r}</b><span>bester Satz</span></div>` : ""}
      <div><b>${e.sessions.length}</b><span>Einheiten</span></div>
    </div>
    ${rec ? `<div class="card k ${rec.kind}"><div class="spread"><h3>Nächstes Mal</h3><span class="chip ${rec.kind}">${chipIcon(rec.kind)}${rec.label}</span></div>
      <div class="target"><span class="big num">${L.fmtW(rec.w)}<small>kg</small></span><span class="small"><b>${rec.goal}</b></span>${platesHTML(ex, rec.w)}</div></div>` : ""}
    ${muscleCard(ex)}
    ${uid === S.me ? `<div class="card"><h3>Notiz</h3>${noteHTML(ex)}</div>` : ""}
    ${e.sessions.length > 1 ? `<div class="card"><h3>Verlauf</h3>${L.chartSVG(e.sessions.map(s => ({ d: s.d, v: s.e1 })))}<p class="small muted">Geschätztes 1RM pro Einheit</p></div>` : ""}
    <div class="card"><h3>Rekorde</h3><div class="lifts num">${prs.slice().reverse().slice(0, 6).map(s => `<span>${L.fmtD(s.d)}</span><span>ca. ${Math.round(s.e1)} kg</span>`).join("")}</div></div>
    <div class="card"><h3>Alle Einheiten</h3><div class="lifts num">${e.sessions.slice().reverse().map(s => `<span>${L.fmtD(s.d)} <span class="muted small">${esc(s.title)}</span></span><div>${s.sets.map((x, j) => `<div>Satz ${j + 1}: ${L.fmtW(x.w)} kg × ${x.r}${uid === S.me ? feedbackEditor(x.id, x.feedback) : ""}</div>`).join("")}</div>`).join("")}</div></div>`;
}

// ---------- Profil der anderen ----------
function personView(uid) {
  const p = S.profiles.find(x => x.id === uid);
  const d = dataFor(uid);
  if (!d) return `${backLink("feed")}<p class="muted">Lädt …</p>`;
  const done = d.workouts.filter(w => w.ended_at);
  const st = weeklyStats(done.map(w => w.started_at), p?.weekly_goal ?? 3, uid);
  const h = L.historyByExercise(d.sets, new Map(d.workouts.map(w => [w.id, w])));
  const lifts = [...h.values()].sort((a, b) => b.sessions.length - a.sessions.length).slice(0, 8)
    .map(e => ({ name: e.name, e1: Math.max(...e.sessions.map(s => s.e1)) }));
  const plans = S.plans.filter(x => x.user_id === uid && x.shared);
  const setsOf = id => d.sets.filter(s => s.workout_id === id).length;
  return `${backLink("feed")}
    <div class="top"><div><h1>${esc(p?.name || "Unbekannt")}</h1><p class="muted">${nTrain(done.length)}${uid === S.me ? ", das bist du" : ""}</p></div>
      <span class="av ${avc(uid)}" style="width:48px;height:48px;font-size:1.4rem">${initials(p?.name)}</span></div>
    <div class="card"><div class="spread"><h3>Diese Woche</h3>${streakBadge(st.streak)}</div>${pips(st.thisWeek, p?.weekly_goal ?? 3)}</div>
    ${lifts.length ? `<div class="card"><h3>Meistgemachte Übungen</h3><div class="lifts num">${lifts.map(l => `<span><a href="${exLink(uid, l.name)}">${esc(l.name)}</a></span><span>ca. ${Math.round(l.e1)} kg</span>`).join("")}</div></div>` : ""}
    ${done.length ? `<div class="card"><h3>Letzte Trainings</h3><div class="lifts num">${done.slice(-5).reverse().map(w => `<span>${esc(w.title)} <span class="muted small">${L.fmtDT(w.started_at)}</span></span><span>${nSets(setsOf(w.id))}</span>`).join("")}</div></div>` : ""}
    ${plans.length && uid !== S.me ? `<div class="card"><h3>Geteilte Pläne</h3>${plans.map(pl => `<div class="spread"><span>${esc(pl.name)}</span><button class="btn quiet" data-act="copyPlan" data-id="${pl.id}"><i class="ph ph-copy"></i>Übernehmen</button></div>`).join("")}</div>` : ""}`;
}
const pips = (n, goal) => `<div class="pips" aria-label="${n} von ${goal} Trainings">${Array.from({ length: Math.max(goal, n) }, (_, k) => `<i class="${k < n ? "on" : ""}"></i>`).join("")}<span class="small muted num">${n} von ${goal}</span></div>`;
const streakBadge = n => n > 0 ? `<span class="streak num"><i class="ph ph-fire"></i>${n} ${n === 1 ? "Woche" : "Wochen"}</span>` : `<span class="small muted">Noch keine Serie</span>`;

// ---------- Training bearbeiten ----------
function buildEditWo(id) {
  const w = S.workouts.find(x => x.id === id); if (!w) return null;
  const groups = [];
  for (const s of S.sets.filter(s => s.workout_id === id).sort((a, b) => a.id - b.id)) {
    let g = groups.find(g => g.exercise === s.exercise);
    if (!g) groups.push(g = { exercise: s.exercise, rows: [] });
    g.rows.push({ id: s.id, w: s.weight, r: s.reps, w0: s.weight, r0: s.reps, del: false });
  }
  return { id, title: w.title, groups };
}
function editWorkoutView(id) {
  if (active?.workoutId === id) return `${backLink("profil")}<div class="empty">Dieses Training läuft gerade. Bearbeite es im Training-Tab.<a class="btn quiet" href="#training">Zum Training</a></div>`;
  if (S.editWo?.id !== id) S.editWo = buildEditWo(id);
  const e = S.editWo, w = S.workouts.find(x => x.id === id);
  if (!e) return `${backLink("profil")}<div class="empty">Dieses Training gibt es nicht oder es gehört jemand anderem.</div>`;
  return `${backLink("profil")}
    <h1 class="h1s">Training bearbeiten</h1>
    ${w.ended_at ? `<a class="btn quiet" href="#analyse/${w.id}">Trainingsanalyse ansehen</a>` : ""}
    <form class="stack" id="ewForm">
      <div class="card">
        <label class="field" for="ewTitle">Name<input id="ewTitle" type="text" maxlength="40" value="${esc(e.title)}"></label>
        <p class="small muted">${L.fmtDT(w.started_at)}, ${new Date(w.started_at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} Uhr</p>
      </div>
      ${e.groups.map((g, gi) => `<section class="card">
        <h3>${esc(g.exercise)}</h3>
        <div class="sets num">
          <span class="h">Satz</span><span class="h">kg</span><span class="h">Wdh.</span><span></span>
          ${g.rows.map((r, k) => `<span class="i">${k + 1}</span>
            <input id="ew-${gi}-${k}-w" type="number" inputmode="decimal" step="0.25" min="0" value="${r.w}" data-g="${gi}" data-k="${k}" data-ef="w" aria-label="Gewicht Satz ${k + 1}" ${r.del ? 'class="gone" disabled' : ""}>
            <input id="ew-${gi}-${k}-r" type="number" inputmode="numeric" min="1" value="${r.r}" data-g="${gi}" data-k="${k}" data-ef="r" aria-label="Wiederholungen Satz ${k + 1}" ${r.del ? 'class="gone" disabled' : ""}>
            <button type="button" class="tick" data-act="ewDel" data-g="${gi}" data-k="${k}" aria-label="${r.del ? "Satz behalten" : "Satz löschen"}"><i class="ph ${r.del ? "ph-arrow-counter-clockwise" : "ph-trash"}"></i></button>`).join("")}
        </div>
        <button type="button" class="link" data-act="ewAddRow" data-g="${gi}"><i class="ph ph-plus"></i> Satz</button>
      </section>`).join("")}
      <div class="card">
        <label class="field" for="ewNewEx">Übung hinzufügen<input id="ewNewEx" type="text" list="exlist" autocomplete="off"></label>
        <datalist id="exlist">${allExercises().map(x => `<option value="${esc(x)}">`).join("")}</datalist>
        <button type="button" class="btn quiet" data-act="ewAddEx" style="align-self:flex-start"><i class="ph ph-plus"></i>Hinzufügen</button>
      </div>
      <div class="row"><button class="btn" type="submit">Speichern</button><button type="button" class="btn quiet" data-act="back" data-v="profil">Abbrechen</button></div>
    </form>
    <div class="row">
      <button class="btn quiet" data-act="shareWo" data-id="${id}"><i class="ph ph-share-network"></i>Teilen</button>
      <button class="btn quiet" data-act="planFromWo" data-id="${id}"><i class="ph ph-users-three"></i>Als Plan teilen</button>
    </div>
    ${S.confirm === "delWo" ? `<div class="card"><p>Training „${esc(e.title)}“ mit allen Sätzen löschen?</p><div class="row"><button class="btn danger" data-act="delWoYes">Löschen</button><button class="btn quiet" data-act="confirmNo">Behalten</button></div></div>`
      : `<button class="link" data-act="delWo" style="color:var(--down)"><i class="ph ph-trash"></i> Training löschen</button>`}`;
}
async function saveEditWo() {
  const e = S.editWo, w = S.workouts.find(x => x.id === e.id);
  const title = ($("#ewTitle").value || "").trim() || w.title;
  const num = v => parseFloat(String(v).replace(",", "."));
  await guard(async () => {
    for (const g of e.groups) for (const r of g.rows) {
      if (r.del || r.id && num(r.w) === +r.w0 && +r.r === +r.r0) continue;
      if (!r.id && r.w === "" && r.r === "") continue;
      if (!(num(r.w) >= 0 && parseInt(r.r, 10) > 0)) throw new Error(`Bei ${g.exercise} fehlt ein Gewicht oder eine Wiederholungszahl.`);
    }
    if (title !== w.title) await api.updateWorkout(e.id, { title });
    for (const g of e.groups) for (const [k, r] of g.rows.entries()) {
      const wv = num(r.w), rv = parseInt(r.r, 10);
      if (r.id && r.del) await api.deleteSet(r.id);
      else if (r.id && (wv !== +r.w0 || rv !== +r.r0)) await api.updateSet(r.id, { weight: wv, reps: rv, set_index: k });
      else if (!r.id && !r.del && wv >= 0 && rv > 0) await api.addSet({ workout_id: e.id, exercise: g.exercise, set_index: k, weight: wv, reps: rv, performed_at: w.started_at });
    }
    S.editWo = null; await loadMine(); location.hash = "profil"; toast("Training gespeichert");
  });
}

// ---------- Challenges ----------
function challengesView() {
  if (!S.challenges) { loadChallenges(); return `<p class="muted">Lädt …</p>` }
  const today = localISO(new Date());
  const form = S.newCh ? `<form class="card" id="chForm">
      <h3>Neue Challenge</h3>
      <label class="field" for="chTitle">Name<input id="chTitle" type="text" maxlength="60" placeholder="z. B. Bank-November" required></label>
      <label class="field" for="chEx">Übung<input id="chEx" type="text" list="exlist" autocomplete="off" value="Bankdrücken (Langhantel)" required></label>
      <datalist id="exlist">${allExercises().map(x => `<option value="${esc(x)}">`).join("")}</datalist>
      <label class="field" for="chMetric">Gewertet wird<select id="chMetric"><option value="gain_pct">Steigerung in Prozent (fair bei unterschiedlicher Stärke)</option><option value="gain_kg">Steigerung in kg</option></select></label>
      <div class="row"><label class="field" for="chStart" style="flex:1">Start<input id="chStart" type="date" value="${today}"></label>
        <label class="field" for="chEnd" style="flex:1">Ende<input id="chEnd" type="date" value="${localISO(Date.now() + 27 * 864e5)}"></label></div>
      <div class="row"><button class="btn" type="submit">Erstellen und mitmachen</button><button type="button" class="btn quiet" data-act="newCh" data-v="0">Abbrechen</button></div>
    </form>` : `<button class="btn ghost block" data-act="newCh" data-v="1"><i class="ph ph-plus"></i>Neue Challenge</button>`;
  const card = ch => {
    const members = ch.challenge_members.map(m => m.user_id), joined = members.includes(S.me);
    const days = Math.round((new Date(ch.ends_on + "T00:00:00") - new Date(today + "T00:00:00")) / 864e5);
    const startIn = Math.round((new Date(ch.starts_on + "T00:00:00") - new Date(today + "T00:00:00")) / 864e5);
    const state = startIn > 0 ? `startet in ${startIn} ${startIn === 1 ? "Tag" : "Tagen"}` : days < 0 ? "beendet" : days === 0 ? "letzter Tag" : `noch ${days} ${days === 1 ? "Tag" : "Tage"}`;
    const sets = S.chData[ch.id];
    const rows = sets ? L.challengeStandings(ch, sets, members) : null;
    const val = r => r.score == null ? '<span class="small muted">noch keine Wertung</span>'
      : ch.metric === "gain_kg" ? `<b>${r.kg >= 0 ? "+" : "−"}${L.fmtW(Math.abs(Math.round(r.kg * 10) / 10))}</b> <span class="small muted">kg</span>`
      : `<b>${r.pct >= 0 ? "+" : "−"}${L.fmtW(Math.abs(Math.round(r.pct * 10) / 10))}</b> <span class="small muted">%</span>`;
    return `<article class="card">
      <div class="spread"><h3>${esc(ch.title)}</h3><span class="chip ${days < 0 ? "" : "up"}">${state}</span></div>
      <p class="small muted">${esc(ch.exercise)}, ${L.fmtD(ch.starts_on + "T12:00")} bis ${L.fmtD(ch.ends_on + "T12:00")}, ${ch.metric === "gain_kg" ? "Steigerung in kg" : "Steigerung in %"}</p>
      ${rows ? (rows.length ? `<div>${rows.map((r, k) => `<a class="rank ${k === 0 && r.score != null ? "first" : ""} ${r.user_id === S.me ? "mine" : ""}" href="${exLink(r.user_id, ch.exercise)}">
          <span class="pos num">${k + 1}</span><span class="av ${avc(r.user_id)}">${initials(nameOf(r.user_id))}</span>
          <div style="min-width:0"><h3>${esc(nameOf(r.user_id))}</h3><p class="small muted num">${r.base != null ? `von ca. ${Math.round(r.base)} kg` : "noch kein Satz"}${r.now != null ? ` auf ${Math.round(r.now)} kg` : ""}</p></div>
          <div class="val num">${val(r)}</div></a>`).join("")}</div>` : '<p class="small muted">Noch niemand dabei.</p>') : '<p class="small muted">Lädt Wertung …</p>'}
      <div class="row">
        ${days >= 0 ? (joined ? `<button class="btn quiet" data-act="leaveCh" data-id="${ch.id}">Austreten</button>` : `<button class="btn" data-act="joinCh" data-id="${ch.id}"><i class="ph ph-plus"></i>Mitmachen</button>`) : ""}
        ${ch.created_by === S.me || isAdmin() ? (S.confirm === "delCh" + ch.id
          ? `<button class="btn danger" data-act="delChYes" data-id="${ch.id}">Wirklich löschen</button><button class="btn quiet" data-act="confirmNo">Behalten</button>`
          : `<button class="link" data-act="delCh" data-id="${ch.id}" style="color:var(--muted)">Löschen</button>`) : ""}
      </div>
    </article>`;
  };
  const running = S.challenges.filter(c => c.ends_on >= today), done = S.challenges.filter(c => c.ends_on < today);
  return `${form}
    ${running.length ? `<div class="stack">${running.map(card).join("")}</div>` : `<div class="empty">Gerade läuft keine Challenge. Leg eine an, zum Beispiel: Wer steigert sein Bankdrücken bis Monatsende am meisten?</div>`}
    ${done.length ? `<details><summary>Beendet (${done.length})</summary><div class="stack" style="margin-top:8px">${done.map(card).join("")}</div></details>` : ""}
    <p class="small muted">Gewertet wird das beste geschätzte 1RM im Zeitraum gegenüber dem besten davor. Wer die Übung vorher noch nie gemacht hat, startet mit seiner ersten Einheit im Zeitraum.</p>`;
}
async function loadChallenges() {
  await guard(async () => {
    [S.challenges, S.profiles] = await Promise.all([api.challenges(), api.profiles()]);
    render();
    for (const ch of S.challenges) {
      const ids = ch.challenge_members.map(m => m.user_id);
      S.chData[ch.id] = ids.length ? await api.exerciseSets(ch.exercise, ids) : [];
    }
    if (route() === "rangliste") render();
  });
}
async function createChallenge() {
  const title = $("#chTitle").value.trim(), exercise = L.normName($("#chEx").value || ""), metric = $("#chMetric").value;
  const starts_on = $("#chStart").value, ends_on = $("#chEnd").value;
  if (!title || !exercise) { S.error = "Gib der Challenge einen Namen und eine Übung."; return render() }
  if (!starts_on || !ends_on || ends_on < starts_on) { S.error = "Das Ende muss nach dem Start liegen."; return render() }
  await guard(async () => { await api.createChallenge({ title, exercise, metric, starts_on, ends_on }); S.newCh = false; S.challenges = null; render(); toast("Challenge erstellt") });
}

// ---------- Feed: Reaktionen & Kommentare ----------
const KINDS = [["fire", "ph-fire", "Feuer"], ["strong", "ph-barbell", "Stark"], ["clap", "ph-hands-clapping", "Applaus"]];
function socialHTML(w) {
  const rs = w.reactions || [], cs = (w.comments || []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
  return `<div class="reacts">${KINDS.map(([k, icon, label]) => {
      const n = rs.filter(r => r.kind === k).length, mine = rs.some(r => r.kind === k && r.user_id === S.me);
      const who = rs.filter(r => r.kind === k).map(r => nameOf(r.user_id)).join(", ");
      return `<button class="react" data-act="react" data-id="${w.id}" data-v="${k}" aria-pressed="${mine}" aria-label="${label}${who ? ": " + esc(who) : ""}" title="${esc(who)}"><i class="ph ${icon}"></i>${n ? `<span class="num">${n}</span>` : ""}</button>`;
    }).join("")}
    <button class="react" data-act="toggleComment" data-id="${w.id}" aria-expanded="${S.commentOpen === w.id}" aria-label="Kommentieren"><i class="ph ph-chat-circle"></i>${cs.length ? `<span class="num">${cs.length}</span>` : ""}</button>
    <span class="react-sep"></span>
    ${w.user_id !== S.me && w.sets.length ? `<button class="react" data-act="copyWo" data-id="${w.id}" aria-label="Dieses Training nachmachen"><i class="ph ph-play"></i>Nachmachen</button>` : ""}
    ${w.user_id === S.me && w.sets.length ? `<button class="react" data-act="planFromWo" data-id="${w.id}" aria-label="Als Plan mit Freunden teilen"><i class="ph ph-users-three"></i></button>` : ""}
    ${w.sets.length ? `<button class="react" data-act="shareWo" data-id="${w.id}" aria-label="Training teilen"><i class="ph ph-share-network"></i></button>` : ""}
    ${w.user_id === S.me && w.ended_at ? `<a class="react" href="#workout/${w.id}" aria-label="Training bearbeiten"><i class="ph ph-pencil-simple"></i></a>` : ""}
  </div>
  ${cs.length ? `<div class="comments">${cs.map(c => `<p><a href="#person/${c.user_id}"><b>${esc(nameOf(c.user_id))}</b></a> ${esc(c.body)}${c.user_id === S.me || isAdmin() ? ` <button class="link" data-act="delComment" data-id="${c.id}" data-w="${w.id}" aria-label="Kommentar löschen" style="color:var(--muted);padding:0"><i class="ph ph-x"></i></button>` : ""}</p>`).join("")}</div>` : ""}
  ${S.commentOpen === w.id ? `<form class="row" id="cform" data-id="${w.id}" style="flex-wrap:nowrap"><input id="cbody" type="text" maxlength="300" placeholder="Kommentar" aria-label="Kommentar" autocomplete="off" style="flex:1;min-width:0"><button class="btn" type="submit" aria-label="Senden"><i class="ph ph-paper-plane-right"></i></button></form>` : ""}`;
}
function weekStrip() {
  if (!S.weeks) return "";
  const by = new Map();
  S.weeks.forEach(w => { (by.get(w.user_id) ?? by.set(w.user_id, []).get(w.user_id)).push(w.started_at) });
  const rows = S.profiles.map(p => ({ p, goal: p.weekly_goal ?? 3, ...weeklyStats(by.get(p.id) ?? [], p.weekly_goal ?? 3, p.id) }))
    .sort((a, b) => b.thisWeek / b.goal - a.thisWeek / a.goal || b.streak - a.streak);
  if (!rows.length) return "";
  return `<section class="week"><h2>Diese Woche</h2><div class="weekstrip">${rows.map(x => {
      const pct = Math.min(100, Math.round(x.thisWeek / x.goal * 100));
      return `<a class="wk" href="#person/${x.p.id}" aria-label="${esc(x.p.name)}: ${x.thisWeek} von ${x.goal} Trainings${x.streak ? `, ${x.streak} Wochen in Folge` : ""}">
        <span class="ring ${pct >= 100 ? "full" : ""}" style="--p:${pct}"><span class="av ${avc(x.p.id)}">${initials(x.p.name)}</span></span>
        <span class="nm">${esc(x.p.name)}</span><span class="small muted num">${x.thisWeek}/${x.goal}${x.streak ? ` <i class="ph ph-fire streak-i"></i>${x.streak}` : ""}</span></a>`;
    }).join("")}</div></section>`;
}


// ---------- Notiz pro Übung (bleibt dauerhaft, z. B. Sitzeinstellung) ----------
function noteHTML(ex) {
  const note = cfgFor(ex).note;
  if (S.noteEdit === ex) return `<form class="row noteform" id="noteForm" style="flex-wrap:nowrap">
      <input id="noteInput" type="text" maxlength="200" value="${esc(note)}" placeholder="z. B. Sitz 3, Griff eng" aria-label="Notiz zu ${esc(ex)}" style="flex:1;min-width:0">
      <button class="btn" type="submit">Speichern</button><button class="btn quiet" type="button" data-act="noteCancel" aria-label="Abbrechen"><i class="ph ph-x"></i></button></form>`;
  return note
    ? `<button class="notebtn" data-act="noteEdit" data-v="${encodeURIComponent(ex)}"><i class="ph ph-note-pencil"></i>${esc(note)}</button>`
    : `<button class="link small notelink" data-act="noteEdit" data-v="${encodeURIComponent(ex)}"><i class="ph ph-note-pencil"></i> Notiz</button>`;
}

// ---------- Zusammenfassung nach dem Training ----------
const fmtVol = v => v >= 1000 ? `${L.fmtW(Math.round(v / 100) / 10)} t` : `${L.fmtW(Math.round(v))} kg`;
const weightText = w => w === 0 ? "ohne Zusatzgewicht" : `mit ${L.fmtW(w)} kg`;
function compareExercise(e) {
  const { current, previous, priorReps } = e;
  if (!previous) return `Erste erfasste Einheit: Dein bester Satz ${weightText(current.ww)} lag bei ${current.top} Wdh.`;
  const when = L.fmtD(previous.d);
  if (priorReps === null) return `Am ${when} lag dein Arbeitsgewicht bei ${L.fmtW(previous.ww)} kg. Damals hast du keinen Satz ${weightText(current.ww)} erfasst.`;
  const change = current.top - priorReps;
  if (!change) return `Dein bester Satz ${weightText(current.ww)} lag wie am ${when} bei ${current.top} Wdh.`;
  return `Dein bester Satz ${weightText(current.ww)}: ${current.top} Wdh., ${Math.abs(change)} ${change > 0 ? "mehr" : "weniger"} als am ${when} (${priorReps} Wdh.).`;
}

function analysisCard(e) {
  const { current, previous, advice } = e;
  const feedback = current.sets.map((s, i) => {
    if (!s.feedback) return "";
    const reason = reasonLabels[s.feedback.reason] || "Notiz";
    const note = s.feedback.note ? ` · ${esc(s.feedback.note)}` : "";
    return `<li><b>Satz ${i + 1}</b> · ${esc(reason)}${note}${L.hasExternalLimit(s.feedback) ? " · Bei der Gewichtsempfehlung ausgeklammert." : ""}</li>`;
  }).join("");
  const performance = s => s ? `${L.fmtW(s.w)} kg × ${s.r}` : "–";
  const rows = Array.from({ length: Math.max(current.sets.length, previous?.sets.length || 0) }, (_, i) =>
    `<tr><th scope="row">${i + 1}</th><td>${performance(current.sets[i])}</td>${previous ? `<td>${performance(previous.sets[i])}</td>` : ""}</tr>`).join("");
  return `<article class="card analysis-card">
    <div class="spread"><h3><a href="${exLink(S.me,e.name)}">${esc(e.name)}</a></h3>${e.record ? '<span class="chip"><i class="ph ph-trophy"></i> Rekord</span>' : ""}</div>
    <p>${compareExercise(e)}</p>
    ${e.record ? `<p class="small">Geschätztes 1RM: ${L.fmtW(Math.round(e.record.estimate * 10) / 10)} kg, bisher ${L.fmtW(Math.round(e.record.priorBest * 10) / 10)} kg (Sätze bis 15 Wdh.).</p>` : ""}
    ${feedback ? `<ul class="analysis-notes small">${feedback}</ul>` : ""}
    <div class="analysis-next"><b>Nächste Einheit</b><p>${esc(advice.label)} · ${L.fmtW(advice.w)} kg · ${esc(advice.goal)}</p>${advice.note ? `<p class="small muted">${esc(advice.note)}</p>` : ""}</div>
    <details><summary>Sätze im Detail</summary><table class="analysis-sets num"><thead><tr><th>Satz</th><th>Diese Einheit</th>${previous ? `<th>${L.fmtD(previous.d)}</th>` : ""}</tr></thead><tbody>${rows}</tbody></table>
    <p class="small muted">Aktueller Zielbereich: ${e.cfg.min}–${e.cfg.max} Wdh.</p></details>
    </article>`;
}

function healthPayload(workout) {
  if (!workout?.ended_at || cardioData(workout)) return null;
  const start = Date.parse(workout.started_at), end = Date.parse(workout.ended_at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start: new Date(start).toISOString(), sekunden: Math.max(1, Math.round((end - start) / 1000)) };
}
const healthKey = id => "bwau.healthRequested." + S.me + "." + id;
function healthCard(workout) {
  if (!iPhoneWeb || !healthPayload(workout)) return "";
  return `<section class="card"><h2>Apple Health</h2>
    <button class="btn quiet" data-act="exportHealth" data-id="${workout.id}">${store.get(healthKey(workout.id)) ? "Erneut an Health übergeben" : "Krafttraining in Health eintragen"}</button>
    <a class="btn quiet" download="BWAU Krafttraining.shortcut" href="ios/shortcuts/BWAU%20Krafttraining.shortcut">Kurzbefehl herunterladen</a><details><summary>Manuell einrichten</summary><ol>
    <li>Öffne Kurzbefehle, tippe auf + und nenne den Kurzbefehl genau <b>BWAU Krafttraining</b>.</li>
    <li>Wandle die Kurzbefehleingabe mit „Wörterbuch aus Eingabe abrufen“ in ein Wörterbuch um.</li>
    <li>Lies mit „Wörterbuchwert abrufen“ den Schlüssel <b>start</b> aus. Lies mit einer zweiten solchen Aktion <b>sekunden</b> aus demselben Wörterbuch aus.</li>
    <li>Füge „Training protokollieren“ hinzu und wähle „Traditionelles Krafttraining“. Setze das Startdatum auf den Wert von <b>start</b> und die Dauer auf den Wert von <b>sekunden</b> mit der Einheit Sekunden. Lass Strecke und Kalorien leer.</li>
    <li>Tippe anschließend hier auf den Health-Button und erlaube Kurzbefehle beim ersten Aufruf, Trainings zu schreiben.</li></ol></details></section>`;
}

function summaryView(id) {
  const workout = S.workouts.find(w => w.id === id && w.ended_at);
  if (!workout) return `<div class="empty">Diese Trainingsanalyse ist nicht verfügbar.</div><a href="#profil">Zum Profil</a>`;
  const cardio = cardioData(workout);
  if (cardio) return cardioSummary(workout, cardio);
  const report = analyzeWorkout(workout, S.workouts, S.sets, cfgFor);
  const { exercises, totals, minutes, volumeChange } = report;
  const highlight = exercises.filter(e => e.priorReps !== null && e.current.top > e.priorReps)
    .sort((a, b) => (b.current.top - b.priorReps) - (a.current.top - a.priorReps))[0];
  const records = exercises.filter(e => e.record).length;
  const comparison = volumeChange !== null ? `Volumen gegenüber dem ${L.fmtD(report.previousPlan.started_at)}: ${volumeChange > 0 ? "+" : ""}${volumeChange} % bei gleichen Übungen und Satzzahlen.` : "";
  return `<section class="hero"><span class="hero-k">Trainingsanalyse · ${L.fmtDT(workout.started_at)}${workout.source === "app-light" ? " · Weniger Kraft" : ""}</span>
    <h2>${esc(workout.title)}</h2><p>${exercises.length} ${exercises.length === 1 ? "Übung" : "Übungen"}${Number.isFinite(minutes) ? ` · ${minutes < 1 ? "unter 1 Min." : minutes + " Min."}` : ""}</p></section>
    <div class="kpis sum num"><div><b>${totals.sets}</b><span>Sätze</span></div><div><b>${totals.reps}</b><span>Wiederholungen</span></div>
    <div><b>${fmtVol(totals.volume)}</b><span>Trainingsvolumen</span></div><div><b>${records}</b><span>Neue 1RM-Schätzrekorde</span></div></div>
    ${totals.sets ? healthCard(workout) : ""}
    ${totals.sets ? `<section class="card"><h2>Deine Einheit im Überblick</h2>
      ${highlight ? `<p>Größtes Wiederholungsplus bei gleichem Gewicht: <b>${esc(highlight.name)}</b> (+${highlight.current.top - highlight.priorReps} Wdh. im besten Satz).</p>` : ""}
      <p>${totals.within} von ${totals.sets} Sätzen lagen im aktuellen Wiederholungsbereich der jeweiligen Übung. ${totals.below} darunter, ${totals.above} darüber.</p>
      ${comparison ? `<p class="small muted">${comparison}</p>` : ""}</section>
      ${exercises.map(analysisCard).join("")}` : '<p class="empty">Für diese Einheit wurden keine Sätze erfasst.</p>'}
    <a class="btn block" href="#training">Fertig</a>`;
}

// ---------- Trainingskalender ----------
function calendarCard() {
  const weeks = 16, days = new Set(S.workouts.filter(w => w.ended_at).map(w => new Date(w.started_at).toDateString()));
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - (weeks - 1) * 7);
  const pauses = breaks();
  let count = 0, cells = "";
  for (let wk = 0; wk < weeks; wk++) for (let d = 0; d < 7; d++) {
    const day = new Date(start); day.setDate(start.getDate() + wk * 7 + d);
    const on = days.has(day.toDateString()), future = day > new Date();
    if (on) count++;
    const key = L.dayKey(day);
    const recovery = !future && pauses.some(p => p.start <= key && (!p.end || key <= p.end));
    cells += `<i class="${recovery ? "recovery-day " : ""}${on ? "on" : ""}${future ? " fut" : ""}" style="grid-column:${wk + 1};grid-row:${d + 1}" title="${day.toLocaleDateString("de-DE")}${recovery ? " · Krankenpause" : ""}"></i>`;
  }
  return `<div class="card"><div class="spread"><h2>Trainingskalender</h2><span class="small muted num">${count} in ${weeks} Wochen</span></div>
    <div class="cal" role="img" aria-label="${count} Trainings in den letzten ${weeks} Wochen">${cells}</div>
    ${cells.includes("recovery-day") ? '<small class="muted">Umrandete Tage · Krankenpause</small>' : ""}
    <div class="spread small muted"><span>${L.fmtD(start)}</span><span>heute</span></div></div>`;
}

// ---------- Trainings teilen ----------
// Training aus dem Feed oder aus den eigenen Daten, immer mit Sätzen
function woById(id) {
  const f = S.feed?.find(w => w.id === id);
  if (f) return f;
  const w = S.workouts.find(x => x.id === id);
  return w && { ...w, user_id: S.me, sets: S.sets.filter(s => s.workout_id === id).sort((a, b) => a.id - b.id) };
}
// Übungen in Reihenfolge mit Satzzahl, z. B. für Plan oder Nachmachen
function woExercises(w) {
  const out = [];
  for (const s of w.sets) { const e = out.find(x => x.exercise === s.exercise); e ? e.sets++ : out.push({ exercise: s.exercise, sets: 1 }) }
  return out;
}
async function shareWorkout(w) {
  if (!w) return;
  const best = new Map();
  for (const s of w.sets) { const b = best.get(s.exercise); if (!b || L.e1rm(s.weight, s.reps) > L.e1rm(b.weight, b.reps)) best.set(s.exercise, s) }
  const mins = w.ended_at ? Math.round((new Date(w.ended_at) - new Date(w.started_at)) / 60000) : null;
  const who = w.user_id === S.me ? "Mein Training" : `Training von ${nameOf(w.user_id)}`;
  const text = [`${who}: ${w.title}, ${L.fmtDT(w.started_at)}${mins ? `, ${mins} Min.` : ""}`,
    ...[...best.values()].map(s => `${s.exercise}: ${L.fmtW(s.weight)} kg × ${s.reps}`),
    "", "Mit BWAU geloggt: https://realcrancko.github.io/bwau/"].join("\n");
  try {
    if (navigator.share) { await navigator.share({ title: w.title, text }); return }
  } catch (e) { if (e?.name === "AbortError") return }
  try { await navigator.clipboard.writeText(text); toast("Zusammenfassung kopiert, du kannst sie jetzt einfügen") }
  catch { toast("Teilen geht in diesem Browser nicht") }
}

// ---------- Export ----------
function exportCsv() {
  const wo = woMap();
  const cell = v => /[;"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const rows = [["Datum", "Training", "Übung", "Satz", "Gewicht (kg)", "Wiederholungen"]];
  for (const s of [...S.sets].sort((a, b) => (wo.get(a.workout_id)?.started_at ?? "").localeCompare(wo.get(b.workout_id)?.started_at ?? "") || a.set_index - b.set_index)) {
    const w = wo.get(s.workout_id);
    rows.push([w ? new Date(w.started_at).toLocaleString("de-DE") : "", w?.title ?? "", s.exercise, (s.set_index ?? 0) + 1, String(s.weight).replace(".", ","), s.reps]);
  }
  // Semikolon und Komma als Dezimaltrenner, damit deutsches Excel die Datei direkt richtig öffnet
  const blob = new Blob(["﻿" + rows.map(r => r.map(cell).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `bwau-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast(`${nSets(S.sets.length)} exportiert`);
}

// ---------- Push-Benachrichtigungen ----------
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && typeof Notification !== "undefined";
const pushOn = () => store.get("bwau.push") === true && typeof Notification !== "undefined" && Notification.permission === "granted";
let swReg = null;
async function initSW() { try { if ("serviceWorker" in navigator) swReg = await navigator.serviceWorker.register("sw.js") } catch { } }
function b64urlBytes(s) {
  const b = atob((s + "=".repeat((4 - s.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}
async function enablePush() {
  if (!pushSupported()) throw new Error("Dieses Gerät oder dieser Browser unterstützt keine Benachrichtigungen.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Benachrichtigungen wurden nicht erlaubt. Du kannst das in den iPhone-Einstellungen unter Mitteilungen → BWAU ändern.");
  swReg ??= await navigator.serviceWorker.register("sw.js");
  await navigator.serviceWorker.ready;
  const sub = (await swReg.pushManager.getSubscription()) ?? await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlBytes(VAPID_PUBLIC) });
  await api.savePushSub(sub);
  store.set("bwau.push", true);
}
async function disablePush() {
  const sub = await swReg?.pushManager.getSubscription();
  if (sub) { await api.deletePushSub(sub.endpoint).catch(() => { }); await sub.unsubscribe() }
  store.set("bwau.push", false);
}
// Pausen-Ende in Supabase planen bzw. löschen, damit die Nachricht auch bei gesperrtem Handy kommt
function syncRestPush() {
  if (nativeTimer || !pushOn()) return;
  const next = active?.items.find(it => it.rows.some(r => !r.id))?.exercise;
  (rest ? api.schedulePush(rest.end, "Pause vorbei", next ? `Weiter mit ${next}` : "Weiter geht's.") : api.cancelPush()).catch(() => { });
}
function pushCard() {
  if (nativeTimer) return `<div class="card"><h2>iPhone-Pausentimer</h2>
    <p class="small muted">Die Satzpause erscheint auf dem Sperrbildschirm und auf unterstützten iPhones in der Dynamic Island.</p>
    <div class="row"><button class="btn quiet" data-act="nativeSound">Pausenton einrichten</button>
    <button class="link" data-act="nativeTest">Ton testen</button></div></div>`;
  let body;
  if (DEMO) body = `<p class="small muted">Im Demo-Modus nicht verfügbar.</p>`;
  else if (!pushSupported()) body = standalone()
    ? `<p class="small muted">Dieses Gerät unterstützt keine Benachrichtigungen. Auf dem iPhone braucht es mindestens iOS 16.4.</p>`
    : `<p class="small muted">Öffne BWAU über das Icon auf deinem Home-Bildschirm. Nur dort erlaubt das iPhone Benachrichtigungen.</p>`;
  else if (pushOn()) body = `<p class="small muted">Aktiv auf diesem Gerät. Wenn die Pause vorbei ist, kommt eine Mitteilung, auch bei gesperrtem Handy.</p>
      <p class="small muted">Für den Ton auf den Kopfhörern: iPhone-Einstellungen, Mitteilungen, BWAU, dann „Töne“ einschalten.</p>
      <div class="row"><button class="btn quiet" data-act="pushTest"><i class="ph ph-bell-ringing"></i>Test senden</button><button class="link" data-act="pushOff" style="color:var(--muted)">Ausschalten</button></div>`;
  else body = `<p class="small muted">Bekomm eine Mitteilung, wenn die Pause vorbei ist, auch wenn das Handy gesperrt ist.</p>
      <button class="btn" data-act="pushOn" style="align-self:flex-start" ${S.pushMsg ? "disabled" : ""}><i class="ph ph-bell"></i>${S.pushMsg || "Aktivieren"}</button>`;
  const clock = iPhoneWeb ? `<details class="card"><summary>Uhr-Timer für die Dynamic Island</summary>
    <p>Erstelle in Apples App „Kurzbefehle“ einmal den Kurzbefehl <b>BWAU Pause</b>.</p>
    <ol><li>Füge die Aktion „Timer starten“ aus der App „Uhr“ hinzu.</li>
    <li>Halte die Dauer gedrückt, wähle „Kurzbefehleingabe“ als Variable und stelle die Einheit auf <b>Sekunden</b>.</li></ol>
    <p>Prüfe mit dem Test, ob in Apple Uhr ein Timer über zehn Sekunden läuft. Meldet Kurzbefehle „nicht gefunden“, kontrolliere den Namen. Ist die Dauer falsch, prüfe die Variable und die Einheit Sekunden.</p>
    <a class="btn quiet" href="shortcuts://run-shortcut?name=BWAU%20Pause&amp;input=text&amp;text=10">Mit 10 Sekunden testen</a>
    <label class="row"><input type="checkbox" id="autoClock" ${store.get("bwau.autoClock") === true ? "checked" : ""}> Uhr beim Abhaken automatisch starten</label>
    <p class="small muted">Aus: BWAU startet seinen eigenen Pausentimer und bleibt im Training. Ein: Der iPhone-Uhr-Timer startet über die App Kurzbefehle.</p>
    <p class="small muted">iOS kann das Öffnen von Kurzbefehle bestätigen lassen. Einen bereits gestarteten Uhr-Timer änderst oder stoppst du in Apple Uhr.</p></details>` : "";
  return `<div class="card"><h2>Benachrichtigungen</h2>${body}</div>${clock}`;
}

// ---------- Ereignisse ----------
document.addEventListener("pointerdown", unlockAudio, { once: true });

document.addEventListener("click", async ev => {
  const b = ev.target.closest("[data-act]"); if (!b) return;
  const a = b.dataset.act, i = +b.dataset.i, j = +b.dataset.j;
  if (b.tagName === "BUTTON" && b.type !== "submit") ev.preventDefault();
  switch (a) {
    case "endBreak": {
      const today = L.dayKey(new Date());
      return saveBreaks(breaks().map(p => p.end ? p : { ...p, end: today }));
    }
    case "undoBreak":
      if (window.confirm("Letzte Krankenpause entfernen und Serie neu berechnen?")) saveBreaks(breaks().slice(0, -1));
      return;
    case "theme":
      preference = b.dataset.theme;
      store.set("bwau.theme", preference);
      applyTheme(preference);
      for (const option of b.parentElement.children) option.setAttribute("aria-pressed", String(option === b));
      return;
    case "weekDay": {
      const week = b.closest(".training-week");
      for (const day of week.querySelectorAll("[data-day]")) day.setAttribute("aria-pressed", String(day === b));
      for (const log of week.querySelectorAll("[data-day-log]")) log.hidden = log.dataset.dayLog !== b.dataset.day;
      return;
    }
    case "vbDuration":
      b.form.elements.minutes.value = b.dataset.minutes;
      return updateDuration(b.form);
    case "exportHealth": {
      const id = Number(b.dataset.id);
      const payload = healthPayload(S.workouts.find(w => w.id === id));
      if (!iPhoneWeb || !payload || !S.sets.some(set => set.workout_id === id)) return;
      if (store.get(healthKey(id)) && !window.confirm("Du hast diese Einheit schon an Kurzbefehle übergeben. Prüfe zuerst Health, um doppelte Einträge zu vermeiden. Erneut übergeben?")) return;
      store.set(healthKey(id), true);
      b.textContent = "Erneut an Health übergeben";
      window.location.href = "shortcuts://run-shortcut?name=BWAU%20Krafttraining&input=text&text=" + encodeURIComponent(JSON.stringify(payload));
      return;
    }
    case "clockStart": {
      if (!iPhoneWeb || !rest) return;
      const url = shortcutURL(rest.end);
      if (!url) return;
      if (rest.clockRequested && !window.confirm("Erneut an Uhr senden? Ein weiterer Timer kann starten.")) return;
      rest.clockRequested = true;
      saveRest();
      window.location.href = url;
      return;
    }
    case "nativeSound":
    case "nativeTest": {
      if (!nativeTimer) return;
      return guard(async () => toast(await nativeTimer.postMessage({ action: a === "nativeTest" ? "test" : "permission" })));
    }
    case "loginMode": loginMode = loginMode === "in" ? "up" : "in"; S.error = null; return render();
    case "startEmpty": return startWorkout("Training", []);
    case "repeat": {
      const w = S.workouts.find(x => x.id === +b.dataset.id);
      const ex = []; S.sets.filter(s => s.workout_id === w.id).forEach(s => { const e = ex.find(x => x.exercise === s.exercise); e ? e.sets++ : ex.push({ exercise: s.exercise, sets: 1 }) });
      return startWorkout(w.title, ex);
    }
    case "startPlan": { const p = S.plans.find(x => x.id === +b.dataset.id); return startWorkout(p.name, p.items) }
    case "newPlan": S.editPlan = { name: "", shared: false, items: [{ exercise: "", sets: 3 }] }; S.confirm = null; return render();
    case "editPlan": S.editPlan = structuredClone(S.plans.find(x => x.id === +b.dataset.id)); S.confirm = null; return render();
    case "copyPlan": { const p = S.plans.find(x => x.id === +b.dataset.id); S.editPlan = { name: p.name, shared: false, items: structuredClone(p.items) }; return render() }
    case "planAdd": readPlanForm(); S.editPlan.items.push({ exercise: "", sets: 3 }); render(); return $(`#pex-${S.editPlan.items.length - 1}`)?.focus();
    case "planDel": readPlanForm(); S.editPlan.items.splice(+b.dataset.k, 1); return render();
    case "planCancel": S.editPlan = null; S.error = null; return render();
    case "planDelete": readPlanForm(); S.confirm = "deletePlan"; return render();
    case "planDeleteYes": return guard(async () => { await api.deletePlan(S.editPlan.id); S.editPlan = null; S.confirm = null; S.plans = await api.plans(); render(); toast("Plan gelöscht") });
    case "confirmNo": S.confirm = null; return render();
    case "saveFeedback": return applyFeedback(b);
    case "tick": return tick(i, j);
    case "addRow": { const it = active.items[i], last = it.rows.at(-1); it.rows.push({ w: last ? last.w : "", r: "", id: null, extra: true, tr: last?.tr }); saveActive(); return render() }
    case "removeEx": {
      const it = active.items[i];
      if (it.rows.some(r => r.id)) { toast("Nimm erst die abgehakten Sätze zurück."); return }
      active.items.splice(i, 1); saveActive(); return render();
    }
    case "finish": return finishWorkout();
    case "discard": S.confirm = "discard"; return render();
    case "discardYes": return discardWorkout();
    case "restAdd": rest.end += +b.dataset.d * 1000; rest.total = Math.max(rest.total, Math.round((rest.end - Date.now()) / 1000)); rest.beeped = false; saveRest(); syncRestPush(); return renderTimer();
    case "restSkip": rest = null; saveRest(); syncRestPush(); return renderTimer();
    case "pushOn": S.pushMsg = "Wird aktiviert …"; render(); return guard(async () => { try { await enablePush(); S.pushMsg = null; toast("Benachrichtigungen aktiv") } catch (e) { S.pushMsg = null; throw e } render() });
    case "pushOff": return guard(async () => { await disablePush(); render(); toast("Benachrichtigungen aus") });
    case "pushTest": return guard(async () => { await api.schedulePush(Date.now() + 10000, "BWAU", "Test: Benachrichtigungen funktionieren."); toast("Kommt in etwa 10 Sekunden. Du kannst das Handy sperren.") });
    case "progTab": S.progTab = b.dataset.v; return render();
    case "openSettings": { const n = decodeURIComponent(b.dataset.v); S.openSettings = S.openSettings === n ? null : n; return render() }
    case "resetSettings": {
      const n = decodeURIComponent(b.dataset.v), cur = S.settings.get(n);
      // Notiz behalten, nur Bereich und Stufe zurücksetzen
      return guard(async () => {
        if (cur?.note) { await api.saveSetting(n, { rep_min: null, rep_max: null, step: null }); S.settings.set(n, { ...cur, rep_min: null, rep_max: null, step: null }) }
        else { await api.deleteSetting(n); S.settings.delete(n) }
        render();
      });
    }
    case "noteEdit": S.noteEdit = decodeURIComponent(b.dataset.v); render(); return $("#noteInput")?.focus();
    case "noteCancel": S.noteEdit = null; return render();
    case "moveEx": {
      const k = i + +b.dataset.d; if (k < 0 || k >= active.items.length) return;
      [active.items[i], active.items[k]] = [active.items[k], active.items[i]]; saveActive(); return render();
    }
    case "exportCsv": return exportCsv();
    case "feedMine": S.feedMine = b.dataset.v === "1"; return render();
    case "back": if (S.pendingStart) { S.pendingStart = null; return render() } if (history.length > 1) history.back(); else location.hash = b.dataset.v || "training"; return;
    case "feedOpen": { const id = +b.dataset.id; S.feedOpen.has(id) ? S.feedOpen.delete(id) : S.feedOpen.add(id); return render() }
    case "adminDelWo": S.confirm = "adminDelWo" + b.dataset.id; return render();
    case "adminDelWoYes": return guard(async () => { await api.deleteWorkout(+b.dataset.id); S.confirm = null; S.feed = S.feed.filter(w => w.id !== +b.dataset.id); render(); toast("Training gelöscht") });
    case "shareWo": return shareWorkout(woById(+b.dataset.id));
    case "copyWo": { const w = woById(+b.dataset.id); location.hash = "training"; return startWorkout(w.title, woExercises(w)) }
    case "planFromWo": {
      const w = woById(+b.dataset.id), items = woExercises(w);
      const have = S.plans.find(p => p.user_id === S.me && p.name === w.title);
      return guard(async () => {
        await api.savePlan(have ? { ...have, items, shared: true } : { name: w.title, items, shared: true });
        S.plans = await api.plans(); render();
        toast(have ? `Plan „${w.title}“ aktualisiert und geteilt` : `Plan „${w.title}“ angelegt, deine Freunde sehen ihn jetzt`);
      });
    }
    case "pickDay": return beginWorkout(+b.dataset.v, b.dataset.light === "1");
    case "lbMode": S.lbMode = b.dataset.v; S.confirm = null; return render();
    case "newCh": S.newCh = b.dataset.v === "1"; return render();
    case "joinCh": return guard(async () => { await api.joinChallenge(+b.dataset.id); S.challenges = null; render() });
    case "leaveCh": return guard(async () => { await api.leaveChallenge(+b.dataset.id); S.challenges = null; render() });
    case "delCh": S.confirm = "delCh" + b.dataset.id; return render();
    case "delChYes": return guard(async () => { await api.deleteChallenge(+b.dataset.id); S.confirm = null; S.challenges = null; render(); toast("Challenge gelöscht") });
    case "react": {
      const w = S.feed.find(x => x.id === +b.dataset.id), k = b.dataset.v;
      const mine = w.reactions.some(r => r.kind === k && r.user_id === S.me);
      w.reactions = mine ? w.reactions.filter(r => !(r.kind === k && r.user_id === S.me)) : [...w.reactions, { kind: k, user_id: S.me }];
      render();
      return guard(() => mine ? api.unreact(w.id, k) : api.react(w.id, k));
    }
    case "toggleComment": { const id = +b.dataset.id; S.commentOpen = S.commentOpen === id ? null : id; render(); return $("#cbody")?.focus() }
    case "delComment": {
      const w = S.feed.find(x => x.id === +b.dataset.w), id = +b.dataset.id;
      w.comments = w.comments.filter(c => c.id !== id); render();
      return guard(() => api.deleteComment(id));
    }
    case "importPaste": {
      const text = $("#importText").value;
      if (!text.trim()) { toast("Füg zuerst den kopierten Text ein."); return }
      return importData(() => text);
    }
    case "showAllWo": S.showAllWo = !S.showAllWo; return render();
    case "ewDel": { const g = S.editWo.groups[+b.dataset.g], r = g.rows[+b.dataset.k]; if (!r.id) g.rows.splice(+b.dataset.k, 1); else r.del = !r.del; return render() }
    case "ewAddRow": { const g = S.editWo.groups[+b.dataset.g], last = g.rows.at(-1); g.rows.push({ id: null, w: last ? last.w : "", r: "", del: false }); return render() }
    case "ewAddEx": {
      const name = L.normName($("#ewNewEx").value || ""); if (!name) return;
      if (!S.editWo.groups.some(g => g.exercise === name)) S.editWo.groups.push({ exercise: name, rows: [{ id: null, w: "", r: "", del: false }] });
      if (!allExercises().includes(name)) guard(async () => { await api.addExercise(name); S.custom.push(name) });
      return render();
    }
    case "delWo": S.confirm = "delWo"; return render();
    case "delWoYes": return guard(async () => { await api.deleteWorkout(S.editWo.id); S.editWo = null; S.confirm = null; await loadMine(); location.hash = "profil"; toast("Training gelöscht") });
    case "logout": await api.signOut(); S.me = null; active = null; saveActive(); rest = null; saveRest(); location.hash = ""; return render();
  }
});

document.addEventListener("input", ev => {
  const t = ev.target;
  if (t.form?.id === "cardioForm") return updateDuration(t.form);
  if (t.dataset.ef && S.editWo) { const r = S.editWo.groups[+t.dataset.g]?.rows[+t.dataset.k]; if (r) r[t.dataset.ef] = t.value; return }
  if (t.dataset.f && active) { const row = active.items[+t.dataset.i]?.rows[+t.dataset.j]; if (row) { row[t.dataset.f] = t.value; if (t.dataset.f === "w") row.manual = true; saveActive() } }
});

document.addEventListener("change", ev => {
  if (ev.target.id === "workoutMood") return changeDay(ev.target.value);
  if (ev.target.id === "muscleDays") {
    $("#muscleRows").innerHTML = muscleBreakdown(Number(ev.target.value));
    return;
  }
  if (ev.target.id !== "cardioActivity") return;
  const distance = ev.target.form.elements.km;
  distance.disabled = ev.target.value === "Volleyball";
  distance.closest("label").hidden = distance.disabled;
  const phases = ev.target.form.querySelector("[data-phases]");
  phases.hidden = phases.disabled = !distance.disabled;
});

document.addEventListener("change", async ev => {
  const t = ev.target;
  if (iPhoneWeb && t.id === "autoClock") { store.set("bwau.autoClock", t.checked); return }
  if (t.id === "lbEx") { S.lbEx = t.value; return render() }
  if (t.id === "hevyFile" && t.files.length) { for (const file of [...t.files]) await importData(() => file.text()); return }
  const box = t.closest(".settings");
  if (box && t.dataset.s) {
    const ex = decodeURIComponent(box.dataset.ex), v = parseFloat(t.value);
    if (!(v > 0)) return;
    const cur = S.settings.get(ex) || { exercise: ex };
    const next = { ...cur, [t.dataset.s]: v };
    await guard(async () => { await api.saveSetting(ex, { rep_min: next.rep_min ?? null, rep_max: next.rep_max ?? null, step: next.step ?? null }); S.settings.set(ex, next); render(); $("#" + t.id)?.focus() });
  }
});

document.addEventListener("submit", async ev => {
  ev.preventDefault();
  const f = ev.target;
  if (f.id === "breakForm") {
    const rows = breaks();
    const start = f.elements.from.value;
    const end = f.elements.until.value || null;
    const today = L.dayKey(new Date());
    if (!start || start > today || (end && (end > today || end < start))) return toast("Prüfe Anfang und Ende der Pause.");
    if (!end && active) return toast("Beende zuerst dein laufendes Training oder trage ein Enddatum ein.");
    if (rows.some(p => (!end || p.start <= end) && (!p.end || p.end >= start)))
      return toast("Der Zeitraum überschneidet sich mit einer gespeicherten Pause.");
    return saveBreaks([...rows, { start, end }]);
  }
  if (f.id === "cardioForm") {
    if (f.querySelector('button[type="submit"]').disabled || !f.reportValidity()) return;
    const { activity, minutes, km, finished } = f.elements;
    const end = finished.value ? new Date(finished.value).getTime() : Date.now();
    if (!Number.isFinite(end) || end > Date.now()) return toast("Prüfe das Trainingsende. Es darf nicht in der Zukunft liegen.");
    const { warmup, hitting } = f.elements;
    let phases = [];
    if (activity.value === "Volleyball" && (warmup.value || hitting.value)) {
      if (!warmup.value || !hitting.value) return toast("Bitte beide Phasen eintragen oder beide leer lassen.");
      if (warmup.valueAsNumber + hitting.valueAsNumber > minutes.valueAsNumber)
        return toast("Aufwärmen und Einschlagen dauern zusammen länger als die Einheit.");
      phases = [`Aufwärmen ${warmup.valueAsNumber} Min., Einschlagen ${hitting.valueAsNumber} Min.`];
    }
    const title = ["Cardio", activity.value, ...phases, ...(km?.value && activity.value !== "Volleyball" ? [km.valueAsNumber.toLocaleString("de-DE", { useGrouping: false }) + " km"] : [])].join(" · ");
    f.querySelector('button[type="submit"]').disabled = true;
    try {
      const w = await api.addCardio({ title, started_at: new Date(end - minutes.valueAsNumber * 60000).toISOString(), ended_at: new Date(end).toISOString() });
      S.workouts.push(w);
      S.workouts.sort((a,b) => a.started_at.localeCompare(b.started_at));
      S.feed = null;
      location.hash = "analyse/" + w.id;
    } catch (error) {
      f.querySelector('button[type="submit"]').disabled = false;
      toast(error.message || "Speichern fehlgeschlagen.");
    }
    return;
  }
  if (f.id === "loginForm") return submitLogin();
  if (f.id === "planForm") return savePlan();
  if (f.id === "noteForm") {
    const ex = S.noteEdit, note = $("#noteInput").value.trim().slice(0, 200);
    return guard(async () => { await api.saveSetting(ex, { note: note || null }); S.settings.set(ex, { ...(S.settings.get(ex) || { exercise: ex }), note: note || null }); S.noteEdit = null; render() });
  }
  if (f.id === "ewForm") return saveEditWo();
  if (f.id === "chForm") return createChallenge();
  if (f.id === "cform") {
    const body = $("#cbody").value.trim(); if (!body) return;
    const w = S.feed.find(x => x.id === +f.dataset.id);
    return guard(async () => { const c = await api.comment(w.id, body); w.comments = [...(w.comments || []), c]; S.commentOpen = null; render() });
  }
  if (f.id === "addExForm") {
    const name = L.normName($("#newEx").value || ""); if (!name) return;
    await guard(async () => {
      if (!allExercises().includes(name)) { await api.addExercise(name); S.custom.push(name) }
      active.items.push(...makeItems([{ exercise: name }], active.daySets, active.light)); saveActive(); render();
      $("#newEx")?.focus();
    });
  }
  if (f.id === "profileForm") {
    const num = (id, d) => { const v = parseFloat($(id).value); return v > 0 ? v : d };
    const patch = { rep_min: Math.round(num("#prmin", 6)), rep_max: Math.round(num("#prmax", 8)), rest_seconds: Math.round(num("#prrest", 120)), weekly_goal: Math.min(7, Math.max(1, Math.round(num("#prgoal", 3)))) };
    if (patch.rep_min > patch.rep_max) { S.error = "Wdh. min darf nicht größer als Wdh. max sein."; return render() }
    await guard(async () => { await api.updateProfile(patch); Object.assign(S.profile, patch); render(); toast("Gespeichert") });
  }
  if (f.id === "pinForm") {
    const pin = $("#newPin").value.trim();
    if (!/^\d{4,6}$/.test(pin)) { S.error = "Die PIN muss aus 4 bis 6 Ziffern bestehen."; return render() }
    await guard(async () => { await api.changePin(pin); render(); toast("PIN geändert") });
  }
});

addEventListener("storage", event => {
  if (S.me && event.key === breakKey() && !active && !S.editPlan && route() === "training") {
    S.pendingStart = null;
    render();
  }
});
addEventListener("hashchange", () => {
  S.error = null; S.confirm = null;
  const r = route();
  if (r === "feed") S.feed = null;
  if (r === "rangliste") { S.best = null; S.challenges = null }
  if (r !== "workout") S.editWo = null;
  if (r === "person" || r === "uebung") { const uid = parts()[1]; if (uid !== S.me) delete S.people[uid] }
  render(); scrollTo(0, 0);
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { keepAwake(); renderTimer(); checkAutoEnd() } });
setInterval(() => {
  if (!S.me) return;
  renderTimer();
  const el = document.getElementById("elapsed"); if (el && active) el.textContent = elapsed(active.startedAt);
  checkAutoEnd();
}, 250);

// ---------- Start ----------
(async () => {
  try {
    api = await createApi();
    if (!nativeTimer) initSW();
    S.me = await api.session();
    if (S.me) { await loadMine(); reconcileActive() }
    if (S.me && !S.profile) { await api.signOut(); S.me = null }
    if (S.me) syncNativePause();
    else nativeTimer?.postMessage({ action: "cancel" }).catch(() => {});
  } catch (e) { S.error = "Die App konnte nicht starten: " + (e.message || e) }
  if (active && S.me) keepAwake();
  render();
})();
