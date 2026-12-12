import { measure, describe, findMoments, drawJoints, skills, techniqueReport } from "./volleyball-technique.js?v=rally1";
import { ballCandidates, ballPath } from "./volleyball-ball.js?v=rally1";

const base = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21";
const model = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const visible = point => point && (point.visibility ?? 1) >= 0.55;

function torso(points) {
  const anchors = [11, 12, 23, 24].map(i => points[i]);
  if (!anchors.every(visible)) return null;
  const x = anchors.reduce((sum, p) => sum + p.x, 0) / 4;
  const y = anchors.reduce((sum, p) => sum + p.y, 0) / 4;
  const height = Math.abs((anchors[2].y + anchors[3].y - anchors[0].y - anchors[1].y) / 2);
  return height > 0.015 ? { x, y, height, points } : null;
}

function nearest(poses, target, aspect) {
  const ranked = poses.filter(Boolean).map(p => ({
    p, distance: Math.hypot((p.x - target.x) * aspect, p.y - target.y)
  })).sort((a, b) => a.distance - b.distance);
  const first = ranked[0];
  if (!first) return null;
  const scale = target.height ?? first.p.height;
  if (first.distance > scale * (target.height ? 0.95 : 1.15)) return null;
  if (ranked[1] && ranked[1].distance - first.distance < scale * 0.22) return null;
  if (target.height && Math.abs(first.p.height / target.height - 1) > 0.5) return null;
  return first.p;
}

function seek(video, time, signal) {
  if (signal.aborted) return Promise.reject(new Error("Abgebrochen"));
  if (Math.abs(video.currentTime - time) < 0.001 && video.readyState >= 2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const stop = () => finish(new Error("Videobild konnte nicht geladen werden."));
    const ready = () => finish();
    const timeout = setTimeout(stop, 8000);
    function finish(error) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      video.removeEventListener("seeked", ready);
      video.removeEventListener("error", stop);
      error ? reject(error) : resolve();
    }
    video.addEventListener("seeked", ready);
    video.addEventListener("error", stop);
    signal.addEventListener("abort", stop);
    video.currentTime = time;
  });
}

// Read small patches inside the jersey, shorts and head in a downscaled frame.
function appearance(pose, frame) {
  const p = pose.points;
  const midpoint = (a, b) => ({x: (a.x+b.x)/2, y: (a.y+b.y)/2});
  const shoulders = midpoint(p[11],p[12]), hips = midpoint(p[23],p[24]);
  const mix = (a,b,t) => ({x:a.x*(1-t)+b.x*t,y:a.y*(1-t)+b.y*t});
  const samples = [mix(shoulders,hips,.28),mix(shoulders,hips,.67),
    {x:hips.x,y:hips.y+pose.height*.22}, visible(p[0]) ? p[0] : null];
  return samples.map(point => {
    if (!point || point.x<0 || point.x>1 || point.y<0 || point.y>1) return null;
    const x = Math.min(frame.width-1,Math.floor(point.x*frame.width));
    const y = Math.min(frame.height-1,Math.floor(point.y*frame.height));
    const rgb = [0,0,0]; let count=0;
    for(let row=Math.max(0,y-1);row<=Math.min(frame.height-1,y+1);row++) {
      for(let col=Math.max(0,x-1);col<=Math.min(frame.width-1,x+1);col++) {
        const offset=(row*frame.width+col)*4;
        for(let c=0;c<3;c++) rgb[c]+=frame.data[offset+c];
        count++;
      }
    }
    return rgb.map(v=>v/count);
  });
}
function colorGap(a,b) {
  let total=0, count=0;
  a.forEach((v,i)=>{ if(v && b[i]) {
    total+=Math.hypot(v[0]-b[i][0],v[1]-b[i][1],v[2]-b[i][2])/(255*Math.sqrt(3));
    count++;
  }});
  return count>=3 ? total/count : 1;
}
// Predict one step ahead, with the original shirt colours as a fixed reference.
function followPlayer(people, last, before, anchor, aspect) {
  const ranked = [];
  for (const pose of people) {
    const gap = colorGap(pose.colors, anchor.colors);
    const scale = pose.height / last.height;
    if (gap > .18 || scale < .5 || scale > 1.5) continue;
    const dx = (pose.x - last.x) * aspect / last.height;
    const dy = (pose.y - last.y) / last.height;
    if (Math.hypot(dx, dy) > 1.25) continue;
    const vx = before ? (last.x - before.x) * aspect / last.height : 0;
    const vy = before ? (last.y - before.y) / last.height : 0;
    const distance = Math.hypot(dx - .6 * vx, dy - .6 * vy);
    const score = distance + 2.8 * gap + .35 * Math.abs(1 - scale);
    ranked.push({ pose, score });
  }
  ranked.sort((a, b) => a.score - b.score);
  if (!ranked.length || ranked[0].score > 1.35) return null;
  if (ranked[1] && ranked[1].score - ranked[0].score < .18) return null;
  return ranked[0].pose;
}

function findAgain(candidates, signature) {
  const ranked=candidates.map(p=>({p, gap:colorGap(p.colors,signature)})).sort((a,b)=>a.gap-b.gap);
  if (!ranked.length || ranked[0].gap>.115 || (ranked[1] && ranked[1].gap-ranked[0].gap<.055)) return null;
  return ranked[0].p;
}
function bodyBox(p, aspect) {
  const pts = p.points.filter(visible);
  const x = pts.map(q=>q.x), y = pts.map(q=>q.y);
  return [Math.max(0, Math.min(...x, p.x-p.height*.5/aspect)-.008),
    Math.max(0, Math.min(...y, p.y-p.height*1.35)-.008),
    Math.min(1, Math.max(...x, p.x+p.height*.5/aspect)+.008),
    Math.min(1, Math.max(...y, p.y+p.height*2.15)+.008)];
}
// Compare a small jersey patch in successive frames when no pose is available.
function followPatch(previous, frame, box) {
  const {width:w,height:h}=frame;
  const cx=Math.round((box[0]+box[2])*w/2), cy=Math.round((box[1]+(box[3]-box[1])*.36)*h);
  const rx=Math.max(2,Math.min(7,Math.round((box[2]-box[0])*w*.22)));
  const ry=Math.max(2,Math.min(8,Math.round((box[3]-box[1])*h*.13)));
  const radius=Math.min(16,Math.max(5,Math.round((box[3]-box[1])*h*.45)));
  if(cx-rx<0 || cx+rx>=w || cy-ry<0 || cy+ry>=h) return null;
  let best=Infinity, dx=0, dy=0;
  for(let j=-radius;j<=radius;j++) for(let i=-radius;i<=radius;i++) {
    if(cx+i-rx<0 || cx+i+rx>=w || cy+j-ry<0 || cy+j+ry>=h) continue;
    let error=0, count=0;
    for(let y=-ry;y<=ry;y+=2) for(let x=-rx;x<=rx;x+=2) {
      const a=((cy+y)*w+cx+x)*4, b=a+(j*w+i)*4;
      for(let c=0;c<3;c++) error+=Math.abs(previous.data[a+c]-frame.data[b+c]);
      count+=3;
    }
    const score=error/count+Math.hypot(i,j)*.32;
    if(score<best) { best=score; dx=i; dy=j; }
  }
  if(best>25) return null;
  return box.map((v,k)=>Math.min(1,Math.max(0,v+(k%2?dy/h:dx/w))));
}
function drawBox(mark,box,state) {
  mark.hidden=false;
  Object.assign(mark.style,{left:box[0]*100+"%",top:box[1]*100+"%",width:(box[2]-box[0])*100+"%",height:(box[3]-box[1])*100+"%",
    borderColor:state==="pose"?"#83ff57":"#ffcb64",borderStyle:state==="pose"?"solid":"dashed"});
  mark.textContent=state==="pose"?"":state==="patch"?"Geschätzt":"Letzte Position";
}
function trackingGaps(samples) {
  const ranges = [];
  let current = null;
  samples.forEach(({ state }, index) => {
    if (state === "pose") { current = null; return; }
    if (!current) {
      current = { first: index, last: index, lost: false };
      ranges.push(current);
    }
    current.last = index;
    if (state === "lost") current.lost = true;
  });
  return ranges;
}


function clock(seconds) {
  const ticks = Math.round(seconds * 100);
  return Math.floor(ticks / 6000) + ":" + (ticks % 6000 / 100).toFixed(2).padStart(5,"0").replace(".",",");
}

export function scanWindow(duration, start, detail) {
  if (!Number.isFinite(duration) || duration <= 0) throw Error("Wähle ein Video mit lesbarer Dauer.");
  const rate = detail ? 12 : 4;
  const from = detail ? Math.max(0, start - 4) : 0;
  const until = detail ? Math.min(duration, start + 4) : duration;
  const count = Math.ceil((until - from) * rate - 1e-8);
  if (!Number.isSafeInteger(count) || count < 1) throw Error("Wähle ein Video mit lesbarer Dauer.");
  return { rate, from, until, count, time: i => from + i / rate };
}

async function scan(video, detector, target, detail, signal, report) {
  const start = video.currentTime;
  const window = scanWindow(video.duration, start, detail);
  const { count, rate, from } = window;
  const aspect = video.videoWidth / video.videoHeight;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = Math.min(512, Math.max(1, Math.round(256 / aspect)));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  function detect() {
    const people = detector.detect(video).landmarks.map(torso).filter(Boolean);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (const p of people) p.colors = appearance(p, frame);
    return { people, frame };
  }
  const seed = detect();
  const anchor = nearest(seed.people, target, aspect);
  if (!anchor) throw Error("Spieler nicht eindeutig erkannt. Wähle eine klarere Szene und markiere den Oberkörper erneut.");
  const samples = new Array(count);
  const split = Math.min(count, Math.ceil((start - from) * rate));
  const regions = detail ? new Array(count) : null;
  const bridge = [];
  let tracked = 0, processed = 0, recovered = 0;
  for (const direction of [1, -1]) {
    // Bridge the split so the two passes also cover the marked moment.
    let older = direction < 0 ? bridge[1] : null;
    let previous = direction < 0 ? bridge[0] : null;
    let last = anchor, before = null, pending = null, missed = 0;
    let box = bodyBox(anchor, aspect), prior = seed.frame;
    for (let i = direction === 1 ? split : split - 1; i >= 0 && i < count; i += direction) {
      await seek(video, window.time(i), signal);
      const { people, frame } = detect();
      if (detail) {
        if (direction > 0 && bridge.length < 2) bridge.push(frame);
        if (older && previous) regions[i - direction] = ballCandidates(older, previous, frame);
        older = previous;
        previous = frame;
      }
      let player = last && followPlayer(people, last, before, anchor, aspect);
      if (!player) {
        const match = findAgain(people, anchor.colors);
        if (match && pending && nearest([match], pending, aspect)) {
          player = match;
          recovered++;
        }
        pending = match;
      }
      before = last;
      last = player;
      missed = player ? 0 : missed + 1;
      const moved = !player && missed <= rate * 2 && followPatch(prior, frame, box);
      box = player ? bodyBox(player, aspect) : moved || box;
      const state = player ? "pose" : moved ? "patch" : "lost";
      samples[i] = { box, state, technique: player ? measure(player, aspect) : null };
      prior = frame;
      if (player) { pending = null; tracked++; }
      report(samples[i], ++processed, count);
    }
  }
  const path = detail ? ballPath(regions, canvas.width, canvas.height) : null;
  return { ...window, samples, tracked, recovered, start, path };
}

function drawDetail(canvas, video, overlay, box) {
  const width = video.videoWidth, height = video.videoHeight;
  const size = Math.max(width * (box[2] - box[0]), height * (box[3] - box[1]), 1) * 1.18;
  const cropWidth = Math.min(size, width), cropHeight = Math.min(size, height);
  const x = Math.max(0, Math.min(width - cropWidth, width * (box[0] + box[2]) / 2 - cropWidth / 2));
  const y = Math.max(0, Math.min(height - cropHeight, height * (box[1] + box[3]) / 2 - cropHeight / 2));
  canvas.width = 640;
  canvas.height = Math.round(canvas.width * cropHeight / cropWidth);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(video, x, y, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
  const sx = overlay.width / width, sy = overlay.height / height;
  ctx.drawImage(overlay, x * sx, y * sy, cropWidth * sx, cropHeight * sy, 0, 0, canvas.width, canvas.height);
}

function drawBall(canvas, path, index) {
  const point = path?.[index];
  if (!point) return;
  const { width, height } = canvas, ctx = canvas.getContext("2d");
  let first = index;
  while (first > 0 && index - first < 6 && path[first - 1]) first--;
  ctx.beginPath();
  for (let i = first; i <= index; i++) ctx.lineTo(path[i].x * width, path[i].y * height);
  ctx.strokeStyle = "#0d1d35";
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = "#c0fa63";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(point.x * width, point.y * height, 18, 0, 2 * Math.PI);
  ctx.strokeStyle = "#0d1d35";
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.strokeStyle = "#c0fa63";
  ctx.lineWidth = 4;
  ctx.stroke();
}

const template = `
  <div class="spread"><h1>Videoanalyse</h1><a class="link" href="#cardio/volleyball">Volleyball</a></div>
  <section class="card vb-setup">
    <label class="field">Video auf diesem Gerät auswählen<input type="file" accept="video/*"></label>
    <details><summary>Tipps für die Aufnahme</summary><p>Filme im Querformat von außerhalb des Felds, etwa auf Brusthöhe. Für die Annahme eignet sich ein schräger Blick von vorn, für den Schlag eher von der Seite. Lass Hände, Füße und Ball im Bild.</p></details>
    <p class="small muted">Das Video bleibt auf deinem Gerät. Pausiere, sobald du gut zu sehen bist, und markiere deinen Oberkörper. Lass die Seite während der Analyse geöffnet.</p>
  </section>
  <section class="card vb-player" hidden>
    <div class="vb-screen">
      <video playsinline muted controls preload="auto"></video>
      <canvas data-pose width="1280" height="720" hidden></canvas>
      <div data-pick hidden></div><span data-box hidden aria-hidden="true"></span>
    </div>
    <div class="vb-controls" hidden>
      <button class="btn quiet" type="button" data-prev aria-label="Messpunkt zurück">−</button>
      <output data-time></output>
      <button class="btn quiet" type="button" data-next aria-label="Messpunkt vor">+</button>
      <select aria-label="Tempo" data-speed><option value="1">1×</option><option value=".5">0,5×</option><option value=".25">0,25×</option></select>
    </div>
    <div class="stack" data-setup>
      <label class="field">Analyseumfang<select data-range>
        <option value="full">Ganzes Video · 4 Bilder/s</option>
        <option value="detail">Detail mit Ballspur · ±4 s · 12 Bilder/s</option>
      </select></label>
      <button class="btn quiet" type="button" data-mark disabled>Spieler markieren</button>
      <button class="btn" type="button" data-analyze disabled>Analyse starten</button>
    </div>
    <button class="btn quiet" type="button" data-stop hidden>Analyse abbrechen</button>
    <progress hidden></progress><p data-status class="small" role="status"></p>
    <div data-tech class="stack" hidden>
      <div class="row vb-toggles">
        <label><input type="checkbox" data-bones checked> Skelett</label>
        <label data-ball-label hidden><input type="checkbox" data-ball checked> Ballspur · Beta</label>
      </div>
      <p class="small muted" data-flight></p>
      <button class="btn quiet" type="button" data-next-flight hidden>Nächste Ballspur</button>
      <label class="field">Technik<select data-skill></select></label>
      <div class="vb-pair"><button type="button" class="btn ghost" data-moment>Nächste Szene</button>
        <button type="button" class="btn quiet" data-loop aria-pressed="false">Szene loopen</button></div>
      <p class="muted small" data-cue></p>
      <div class="stack" data-highlights hidden>
        <label class="field">Highlights im Video<select data-clips></select></label>
        <button class="btn ghost" type="button" data-play-clip>Szene in Zeitlupe abspielen</button>
      </div>
      <button class="btn" type="button" data-review>Diese Stelle auswerten</button>
      <div class="stack" data-advice hidden>
        <canvas data-closeup aria-label="Vergrößerter Bildausschnitt mit gemessenen Gelenken"></canvas>
        <div class="stack vb-result" data-values role="status"></div>
        <button class="btn ghost" type="button" data-confirm></button>
      </div>
      <p class="small muted">Prüfe, ob der Rahmen bei dir liegt. Die Winkel sind Schätzungen aus der Kameraperspektive. Ballkontakt und Bewegungsart musst du selbst bestätigen.</p>
    </div>
  </section>
  <section data-report class="card" hidden>
    <h2>Dein Technikbericht</h2>
    <div class="stack" data-coach aria-live="polite"></div>
    <button class="btn ghost" type="button" data-export-report hidden>Bericht speichern (.txt)</button>
    <small class="muted">Nur für diese Analyse. Jede bestätigte Stelle zählt einmal. Die Richtwerte sind Orientierungshilfen für das Kamerabild.</small>
    <h2>Spielerverfolgung</h2>
    <div class="vb-quality"><strong data-percent></strong><p data-coverage></p></div>
    <p data-posture class="small"></p>
    <canvas data-strip width="900" height="24" aria-hidden="true"></canvas>
    <p class="small muted">Grün bedeutet zugeordnet, Gelb geschätzt und Rot verloren. Die Quote zeigt die Abdeckung, die Person kann verwechselt werden.</p>
    <div class="stack" data-gaps hidden>
      <label class="field">Unsichere Abschnitte<select data-gap></select></label>
      <button class="btn quiet" type="button" data-jump>Abschnitt ansehen</button>
    </div>
    <button class="btn ghost" type="button" data-reset>Hier neu markieren und analysieren</button>
  </section>`;

class VolleyballVideo extends HTMLElement {
  connectedCallback() {
    this.innerHTML = template;
    const get = selector => this.querySelector(selector);
    const video = get("video"), file = get("input"), mark = get("[data-box]");
    const choose = get("[data-mark]"), picker = get("[data-pick]"), run = get("[data-analyze]");
    const progress = get("progress"), stop = get("[data-stop]"), status = get("[data-status]");
    const skill = get("[data-skill]"), overlay = get("[data-pose]"), advice = get("[data-advice]");
    const gapList = get("[data-gap]"), loopButton = get("[data-loop]"), moment = get("[data-moment]");
    for (const [key, config] of Object.entries(skills)) skill.add(new Option(config.label, key));
    const confirmed = new Map();
    let flights = [];
    const clips = get("[data-clips]"), confirm = get("[data-confirm]");
    const bones = get("[data-bones]"), ball = get("[data-ball]");
    let stopAt = null;
    let result = null, moments = [], target = null, loop = null, reviewed = null;
    const setLoop = range => {
      stopAt = null;
      loop = range;
      loopButton.setAttribute("aria-pressed", String(!!loop));
      loopButton.textContent = loop ? "Loop beenden" : "Szene loopen";
    };
    const clearSelection = () => {
      target = null;
      mark.hidden = run.disabled = true;
    };
    function reset() {
      confirmed.clear();
      result = reviewed = null;
      clearSelection();
      setLoop(null);
      video.pause();
      video.controls = true;
      video.playbackRate = 1;
      get("[data-speed]").value = "1";
      get("[data-setup]").hidden = false;
      for (const el of [get(".vb-controls"), get("[data-tech]"), get("[data-report]"), overlay,
        picker, progress, advice]) el.hidden = true;
      status.textContent = "";
    }
    function position() {
      return (video.currentTime - result.from) * result.rate;
    }
    function currentIndex() {
      return Math.max(0, Math.min(result.count - 1, Math.round(position())));
    }
    function replay() {
      if (!result) return;
      if (stopAt !== null && !video.paused && video.currentTime >= stopAt) {
        stopAt = null;
        video.pause();
      }
      if (loop && !video.paused && video.currentTime >= loop.end) video.currentTime = loop.begin;
      const time = video.currentTime;
      const index = currentIndex();
      get("[data-time]").textContent = clock(time);
      if (reviewed !== index || !video.paused) advice.hidden = true;
      const outside = time < result.from - .001 || time >= result.until;
      get("[data-review]").disabled = loopButton.disabled = outside;
      overlay.hidden = outside || (!bones.checked && !(ball.checked && result.path));
      if (outside) { mark.hidden = true; return; }
      const at = Math.max(0, position());
      const i = Math.min(result.count - 1, Math.floor(at));
      const a = result.samples[i], b = result.samples[i + 1];
      const sample = result.samples[index];
      const blend = b && a.state !== "lost" && b.state !== "lost";
      const box = blend ? a.box.map((v,k) => v + (b.box[k] - v) * (at - i)) : sample.box;
      drawBox(mark, box, sample.state);
      if (!overlay.hidden) {
        const smooth = !video.paused && a.technique && b?.technique;
        const pose = smooth ? a.technique : sample.technique;
        drawJoints(overlay, bones.checked ? pose : null, skill.value,
          smooth ? b.technique : null, at - i);
        if (ball.checked) drawBall(overlay, result.path, index);
      } else overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);
      const closeup = get("[data-closeup]");
      closeup.hidden = advice.hidden || !sample.technique || video.seeking || video.readyState < 2;
      if (!closeup.hidden) drawDetail(closeup, video, overlay, sample.box);
    }
    const animate = () => {
      replay();
      if (!video.paused && this.isConnected && result) this.raf = requestAnimationFrame(animate);
    };
    function jump(index) {
      setLoop(null);
      video.pause();
      video.currentTime = result.time(Math.max(0, Math.min(result.count - 1, index)));
      replay();
    }
    bones.onchange = ball.onchange = replay;
    function coach() {
      const summaries = techniqueReport(result.samples, confirmed);
      get("[data-export-report]").hidden = !confirmed.size;
      get("[data-coach]").innerHTML = summaries.length ? summaries.map(row =>
        `<article class="vb-result stack"><b>${skills[row.mode].label} · ${row.measured} von ${row.total} Stellen messbar</b>
          ${row.drill ? `<p>In ${row.count} von ${row.measured} Messungen: ${row.observation}.</p>
          <p><b>Nächstes Training</b> · ${row.drill}</p>` : "<p>Wähle eine Aufnahme, in der beide Seiten sichtbar sind.</p>"}
        </article>`).join("") : "<p>Werte eine Stelle aus und bestätige die Aktion, um hier deine Übungen zu sehen.</p>";
    }
    get("[data-export-report]").onclick = () => {
      const lines = ["BWAU · Volleyball", "Videobereich " + clock(result.from) + " – " + clock(result.until),
        "Bestätigte Stellen · geschätzte 2D-Winkel aus dem Kamerabild", "", get("[data-coach]").innerText, ""];
      for (const [index, mode] of [...confirmed].sort((a,b) => a[0] - b[0])) {
        const report = describe(result.samples, index, mode, result.rate);
        const values = report.sides?.map(side => side.value).join(" / ") || "–";
        lines.push(clock(result.time(index)) + " · " + skills[mode].label,
          skills[mode].metric + " links / rechts · " + values, report.message, "");
      }
      const link = document.createElement("a");
      const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
      link.href = url;
      link.download = "BWAU-Technikbericht.txt";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    };
    function confirmLabel() {
      confirm.textContent = confirmed.has(reviewed) ? "Aus Bericht entfernen" :
        skills[skill.value].label + " für Bericht bestätigen";
      confirm.disabled = !confirmed.has(reviewed) &&
        !result.samples[reviewed]?.technique?.[skill.value].some(Number.isFinite);
    }
    confirm.onclick = () => {
      if (reviewed === null || !result) return;
      if (confirmed.has(reviewed)) confirmed.delete(reviewed);
      else confirmed.set(reviewed, skill.value);
      confirmLabel();
      coach();
    };
    function review(index = currentIndex()) {
      jump(index);
      reviewed = index;
      confirmLabel();
      const report = describe(result.samples, index, skill.value, result.rate);
      get("[data-values]").innerHTML = `<b>${skills[skill.value].metric} · ${clock(result.time(index))}</b>
        ${report.sides ? `<div class="vb-pair">${report.sides.map((side, i) => `<div>
          <small>${i ? "Rechts" : "Links"}</small><strong>${side.value}</strong>
          <small>${side.trend}</small></div>`).join("")}</div>
          <small class="muted">Vergleich mit 0,5 Sekunden zuvor</small>` : ""}
        <p>${report.message}</p>`;
      advice.hidden = false;
      replay();
    }
    function updateMoments() {
      const config = skills[skill.value];
      moments = findMoments(result.samples, skill.value, result.rate);
      moment.disabled = !moments.length;
      get("[data-highlights]").hidden = !moments.length;
      clips.replaceChildren();
      for (const index of moments)
        clips.add(new Option(clock(result.time(index)) + " · " + config.cue, index));
      get("[data-cue]").textContent = config.cue + " · " +
        (moments.length ? moments.length + (moments.length === 1 ? " Vorschlag" : " Vorschläge") :
          "Keine passende Szene gefunden. Du kannst jede Stelle selbst prüfen.");
      advice.hidden = true;
      replay();
    }
    function showResults() {
      get("[data-setup]").hidden = true;
      get(".vb-controls").hidden = get("[data-tech]").hidden = get("[data-report]").hidden = false;
      const { samples, rate, count, tracked, recovered } = result;
      const aspect = video.videoWidth / video.videoHeight;
      overlay.width = Math.round(1280 * Math.min(aspect, 1));
      overlay.height = Math.round(1280 / Math.max(aspect, 1));
      status.textContent = clock(result.from) + " bis " + clock(result.until) + " · " + rate + " Messpunkte/s";
      get("[data-percent]").textContent = Math.round(tracked / count * 100) + " %";
      get("[data-coverage]").textContent = tracked + " von " + count + " Bildern zugeordnet · " + recovered + " Mal wiedergefunden";
      let arms = 0, raised = 0, legs = 0, bent = 0;
      for (const { technique } of samples) {
        if (!technique) continue;
        if (technique.high.every(Number.isFinite)) {
          arms++;
          if (technique.high.some(height => height > 0)) raised++;
        }
        const knees = technique.ready.filter(Number.isFinite);
        if (knees.length) {
          legs++;
          if (Math.min(...knees) < 120) bent++;
        }
      }
      get("[data-posture]").textContent = [
        arms && `Hand über Schulterhöhe in ${raised} von ${arms} messbaren Bildern.`,
        legs && `Kniewinkel unter 120° in ${bent} von ${legs} messbaren Bildern.`
      ].filter(Boolean).join(" ");
      const strip = get("[data-strip]"), ctx = strip.getContext("2d");
      ctx.fillStyle = "#22865b";
      ctx.fillRect(0, 0, strip.width, strip.height);
      const gaps = trackingGaps(samples);
      gapList.replaceChildren();
      const options = document.createDocumentFragment();
      for (const gap of gaps) {
        const label = clock(result.time(gap.first)) + " – " + clock(result.time(gap.last)) +
          (gap.lost ? " · verloren" : " · geschätzt");
        options.append(new Option(label, gap.first));
        for (let i = gap.first; i <= gap.last; i++) {
          ctx.fillStyle = samples[i].state === "lost" ? "#d44747" : "#f2b444";
          ctx.fillRect(i * strip.width / count, 0, Math.max(1, strip.width / count), strip.height);
        }
      }
      gapList.append(options);
      get("[data-gaps]").hidden = !gaps.length;
      get("[data-ball-label]").hidden = !result.path;
      flights = [];
      result.path?.forEach((point, i, path) => {
        if (point && !path[i-1]) flights.push(i);
      });
      get("[data-next-flight]").hidden = !flights.length;
      const detections = result.path?.filter(Boolean).length;
      get("[data-flight]").textContent = !result.path ? "Für die Ballspur wähle den Detailmodus." :
        detections ? "Grüner Kreis in " + detections + " Bildern · mögliche Ballposition, ohne Kontaktwertung." :
        "Keine eindeutige Ballspur in diesem Abschnitt.";
      coach();
      updateMoments();
      jump(Math.round((result.start - result.from) * rate));
    }

    get("[data-next-flight]").onclick = () => {
      ball.checked = true;
      jump(flights.find(i => i > position() + .5) ?? flights[0]);
      video.scrollIntoView({ block: "center" });
    };
    clips.onchange = () => review(Number(clips.value));
    get("[data-play-clip]").onclick = async () => {
      const index = Number(clips.value);
      jump(index - result.rate);
      stopAt = Math.min(result.until, result.time(index) + 1);
      get("[data-speed]").value = ".5";
      video.playbackRate = .5;
      video.scrollIntoView({ block: "center" });
      try { await video.play(); } catch { stopAt = null; }
    };
    get("[data-prev]").onclick = () => jump(currentIndex() - 1);
    get("[data-next]").onclick = () => jump(currentIndex() + 1);
    get("[data-review]").onclick = () => review();
    get("[data-speed]").onchange = e => { video.playbackRate = Number(e.target.value); };
    skill.onchange = () => { setLoop(null); updateMoments(); };
    moment.onclick = () => {
      const index = moments.find(i => i > position() + .5) ?? moments[0];
      clips.value = String(index);
      review(index);
    };
    loopButton.onclick = async () => {
      if (loop) { setLoop(null); video.pause(); return; }
      const begin = Math.max(result.from, video.currentTime - 1);
      const end = Math.min(result.until, video.currentTime + 1);
      setLoop({ begin, end });
      video.currentTime = begin;
      try { await video.play(); } catch { setLoop(null); }
    };
    get("[data-jump]").onclick = () => {
      jump(Number(gapList.value));
      video.scrollIntoView({ block: "center" });
    };
    get("[data-reset]").onclick = () => {
      reset();
      video.scrollIntoView({ block: "center" });
      choose.click();
    };
    file.onchange = () => {
      this.release();
      reset();
      choose.disabled = true;
      get(".vb-player").hidden = !file.files[0];
      if (!file.files[0]) { video.removeAttribute("src"); video.load(); return; }
      this.url = URL.createObjectURL(file.files[0]);
      video.src = this.url;
    };
    video.onerror = () => {
      this.controller?.abort();
      reset();
      choose.disabled = true;
      status.textContent = "Dieses Video lässt sich hier nicht lesen. Versuche einen MP4-Clip.";
    };
    video.onplay = () => {
      if (!result) clearSelection();
      cancelAnimationFrame(this.raf);
      animate();
    };
    video.onended = () => {
      stopAt = null;
      if (!loop) return;
      video.currentTime = loop.begin;
      video.play().catch(() => setLoop(null));
    };
    video.onseeking = () => {
      if (!this.busy && !result) clearSelection();
      if (loop && (video.currentTime < loop.begin - .01 || video.currentTime > loop.end + .1)) setLoop(null);
      replay();
    };
    video.onpause = () => {
      if (!video.seeking) stopAt = null;
      if (result && !video.ended && !video.seeking && video.currentTime >= result.from && video.currentTime < result.until)
        video.currentTime = result.time(currentIndex());
      replay();
    };
    video.onseeked = video.ontimeupdate = replay;
    video.onloadeddata = () => { choose.disabled = false; };
    choose.onclick = () => {
      clearSelection();
      video.pause();
      picker.hidden = false;
      video.controls = false;
      status.textContent = "Tippe im Bild auf den Oberkörper.";
    };
    picker.onclick = event => {
      picker.hidden = true;
      video.controls = true;
      if (this.busy || video.readyState < 2) return;
      event.preventDefault();
      video.pause();
      const bounds = video.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width, y = (event.clientY - bounds.top) / bounds.height;
      target = { x, y };
      drawBox(mark, [Math.max(0,x-.035), Math.max(0,y-.07), Math.min(1,x+.035), Math.min(1,y+.14)], "pose");
      run.disabled = false;
      status.textContent = "Spieler markiert.";
    };
    stop.onclick = () => {
      this.controller?.abort();
      status.textContent = "Analyse abgebrochen.";
    };
    run.onclick = async () => {
      if (!target || this.busy) return;
      this.busy = file.disabled = get("[data-setup]").hidden = true;
      video.pause();
      video.controls = stop.hidden = progress.hidden = false;
      progress.removeAttribute("value");
      const controller = new AbortController();
      this.controller = controller;
      const start = video.currentTime;
      const detail = get("[data-range]").value === "detail";
      let detector;
      try {
        status.textContent = "Bewegungsmodell wird geladen …";
        const { FilesetResolver, PoseLandmarker } = await import(base + "/vision_bundle.mjs");
        const files = await FilesetResolver.forVisionTasks(base + "/wasm");
        if (controller.signal.aborted) return;
        detector = await PoseLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: model }, runningMode: "IMAGE", numPoses: 12
        });
        if (controller.signal.aborted) return;
        const data = await scan(video, detector, target, detail, controller.signal, (sample, done, count) => {
          drawBox(mark, sample.box, sample.state);
          progress.max = count;
          progress.value = done;
          if (done === 1 || done % 4 === 0)
            status.textContent = (sample.state === "pose" ? "Spieler verfolgt" : "Suche Spieler erneut") +
              " · " + Math.floor(100 * done / count) + " % geprüft";
        });
        if (controller.signal.aborted) return;
        result = data;
        showResults();
      } catch (e) {
        result = null;
        if (!controller.signal.aborted) status.textContent = /^(Spieler |Wähle |Videobild )/.test(e.message) ?
          e.message : "Analyse fehlgeschlagen. Prüfe die Internetverbindung und versuche es erneut.";
      } finally {
        detector?.close();
        if (this.isConnected && this.controller === controller) {
          stop.hidden = progress.hidden = video.controls = true;
          this.busy = file.disabled = false;
          choose.disabled = !!video.error;
          clearSelection();
          if (!result) {
            get("[data-setup]").hidden = false;
            if (!video.error) video.currentTime = start;
          } else replay();
        }
      }
    };
  }
  release() {
    cancelAnimationFrame(this.raf);
    this.controller?.abort();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }
  disconnectedCallback() { this.release(); }
}
customElements.define("volleyball-video", VolleyballVideo);
