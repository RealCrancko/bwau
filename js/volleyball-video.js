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

function raisedHands(points) {
  const pairs = [[15, 11], [16, 12]];
  if (!pairs.every(([w, s]) => visible(points[w]) && visible(points[s]))) return null;
  return pairs.some(([w, s]) => points[w].y < points[s].y);
}

function bentKnee(points, aspect) {
  const angles = [];
  for (const [hip, knee, ankle] of [[23, 25, 27], [24, 26, 28]]) {
    const [a, b, c] = [hip, knee, ankle].map(i => points[i]);
    if (![a, b, c].every(visible)) continue;
    const ax = (a.x - b.x) * aspect, ay = a.y - b.y;
    const cx = (c.x - b.x) * aspect, cy = c.y - b.y;
    const length = Math.hypot(ax, ay) * Math.hypot(cx, cy);
    if (length > 0.0001) angles.push(Math.acos(Math.max(-1, Math.min(1, (ax * cx + ay * cy) / length))) * 180 / Math.PI);
  }
  return angles.length ? Math.min(...angles) < 120 : null;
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

class VolleyballVideo extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `<h1>Volleyball-Videoanalyse</h1><section class="card">
      <label>Video auswählen<input type="file" accept="video/*"></label>
      <p class="small muted">Dein Video bleibt auf diesem Gerät. Wähle eine Szene, pausiere und tippe auf den Oberkörper des Spielers. Die Analyse betrachtet bis zu 20 Sekunden ab dieser Stelle.</p>
      <div style="position:relative"><video hidden playsinline muted controls preload="auto" style="width:100%;height:auto"></video>
      <div data-pick hidden style="position:absolute;inset:0;cursor:crosshair"></div><span hidden aria-hidden="true" style="position:absolute;pointer-events:none;transform:translate(-50%,-50%);border:3px solid white;box-shadow:0 0 0 2px #111;border-radius:50%;width:18px;height:18px"></span></div>
      <button class="btn quiet" type="button" data-mark disabled>Spieler markieren</button><button class="btn" type="button" data-analyze disabled>Spieler analysieren</button>
      <p role="status" aria-live="polite"></p></section><a href="#cardio/volleyball">Zurück zum Volleyball</a>`;
    const file = this.querySelector("input"), video = this.querySelector("video");
    const button = this.querySelector("[data-analyze]"), status = this.querySelector("[role=status]");
    const mark = this.querySelector("span"), picker = this.querySelector("[data-pick]"), choose = this.querySelector("[data-mark]");
    const clear = () => { mark.hidden = true; this.target = null; button.disabled = true; };
    file.onchange = () => {
      this.release();
      clear(); picker.hidden = true; choose.disabled = true; status.textContent = "";
      if (!file.files[0]) { video.removeAttribute("src"); video.load(); video.hidden = true; return; }
      this.url = URL.createObjectURL(file.files[0]); video.src = this.url; video.hidden = false;
    };
    video.onerror = () => { clear(); status.textContent = "Dieses Video lässt sich hier nicht lesen. Versuche einen MP4-Clip."; };
    video.onplay = video.onseeking = () => { if (!this.busy) clear(); };
    video.onloadeddata = () => { choose.disabled = false; };
    choose.onclick = () => {
      clear(); video.pause(); picker.hidden = false; video.controls = false;
      status.textContent = "Tippe im Bild auf den Oberkörper.";
    };
    picker.onclick = event => {
      picker.hidden = true; video.controls = true;
      if (this.busy || video.readyState < 2) return;
      event.preventDefault(); video.pause();
      const bounds = video.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width, y = (event.clientY - bounds.top) / bounds.height;
      this.target = { x, y };
      mark.style.left = (100 * x) + "%"; mark.style.top = (100 * y) + "%";
      mark.hidden = false; button.disabled = false; status.textContent = "Spieler markiert.";
    };
    button.onclick = async () => {
      if (!this.target || this.busy) return;
      this.busy = true; choose.disabled = button.disabled = file.disabled = true; video.pause(); video.controls = false;
      const controller = new AbortController(); this.controller = controller;
      const start = video.currentTime;
      try {
        status.textContent = "Bewegungsmodell wird geladen …";
        const { FilesetResolver, PoseLandmarker } = await import(base + "/vision_bundle.mjs");
        const files = await FilesetResolver.forVisionTasks(base + "/wasm");
        if (controller.signal.aborted) return;
        const detector = await PoseLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: model }, runningMode: "IMAGE", numPoses: 12
        });
        try {
          const samples = Math.min(80, Math.ceil((video.duration - start) * 4));
          if (!Number.isFinite(samples) || samples < 1) throw Error("Wähle eine Stelle vor dem Clipende.");
          let target = this.target, tracked = 0, arms = 0, above = 0, knees = 0, bent = 0;
          for (let i = 0; i < samples; i++) {
            await seek(video, start + i / 4, controller.signal);
            const poses = detector.detect(video).landmarks.map(torso);
            target = nearest(poses, target, video.videoWidth / video.videoHeight);
            if (!target) break;
            tracked++;
            const knee = bentKnee(target.points, video.videoWidth / video.videoHeight);
            if (knee !== null) { knees++; if (knee) bent++; }
            const raised = raisedHands(target.points);
            if (raised !== null) { arms++; if (raised) above++; }
            mark.style.left = (100 * target.x) + "%"; mark.style.top = (100 * target.y) + "%";
            if (!(i % 4)) status.textContent = "Spieler wird verfolgt … " + (i / 4) + " s";
          }
          if (!tracked) throw Error("Spieler nicht eindeutig erkannt. Wähle ein klareres Bild und tippe mittig auf den Oberkörper.");
          status.textContent = `Spieler in ${tracked} von ${samples} geplanten Stichproben verfolgt (4 pro Sekunde). ` +
            (arms ? `In ${above} von ${arms} auswertbaren Bildern war mindestens eine Hand über Schulterhöhe. ` : "Die Hände waren für eine Auswertung zu selten sichtbar. ") +
            (knees ? `In ${bent} von ${knees} Bildern lag ein sichtbarer Kniewinkel unter 120° (Schätzung aus der Kameraperspektive). ` : "") +
            (tracked < samples ? "Verfolgung bei unklarer Zuordnung beendet." : "");
        } finally { detector.close(); }
      } catch (e) {
        if (!controller.signal.aborted) status.textContent = /^(Spieler |Wähle |Videobild )/.test(e.message) ? e.message : "Analyse konnte nicht geladen oder ausgeführt werden. Prüfe die Internetverbindung und versuche einen kürzeren Clip.";
      } finally {
        if (!controller.signal.aborted) {
          this.busy = false; choose.disabled = file.disabled = false; video.controls = true; clear();
        }
      }
    };
  }
  release() { this.controller?.abort(); if (this.url) URL.revokeObjectURL(this.url); this.url = null; }
  disconnectedCallback() { this.release(); }
}
customElements.define("volleyball-video", VolleyballVideo);
