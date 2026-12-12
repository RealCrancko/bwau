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
function jointAngle(points, ids, aspect) {
  const [a,b,c] = ids.map(i => points[i]);
  if (![a,b,c].every(p => p && p.visibility >= .7)) return null;
  const ax=(a.x-b.x)*aspect, ay=a.y-b.y, cx=(c.x-b.x)*aspect, cy=c.y-b.y;
  const length=Math.hypot(ax,ay)*Math.hypot(cx,cy);
  if (length <= .0001) return null;
  return Math.round(Math.acos(Math.max(-1,Math.min(1,(ax*cx+ay*cy)/length)))*180/Math.PI);
}
function techniqueMeasures(points, aspect) {
  return {ready:[[23,25,27],[24,26,28]].map(ids=>jointAngle(points,ids,aspect)),
    pass:[[11,13,15],[12,14,16]].map(ids=>jointAngle(points,ids,aspect))};
}
function techniqueText(mode, sample) {
  if (!sample) return "An dieser Stelle wurde keine Körperhaltung erkannt. Wähle eine Stelle mit sichtbaren Gelenken.";
  const ready=mode==="ready", angles=sample[mode];
  const values=angles.flatMap((angle,i)=>angle===null?[]:[(i===0?"links ":"rechts ")+angle+"°"]);
  if (!values.length) return "Die benötigten Gelenke sind für eine Einschätzung zu schlecht sichtbar.";
  const range=angles.filter(x=>x!==null);
  const observation=(ready?"Kniewinkel":"Ellenbogenwinkel")+" im Kamerabild: "+values.join(", ")+". ";
  if (ready) return observation+(Math.min(...range)>=155 ?
    "Deine sichtbaren Beine wirken fast gestreckt. Wenn du auf den Angriff wartest, probiere leicht gebeugte Knie und halte die Hände locker vor dem Körper." :
    "Eine Kniebeugung ist sichtbar. Spiele die Szene weiter: Kommst du aus dieser Position direkt mit dem ersten Schritt zum Ball?");
  return observation+(range.length===1?"Nur ein Arm ist auswertbar. Wähle für den Vergleich eine Stelle mit beiden Unterarmen im Bild." :
    Math.min(...range)<150?"Mindestens ein Arm wirkt angewinkelt. Wenn das der Baggerkontakt ist, prüfe, ob du deine Unterarme vorher zu einer ruhigen Fläche zusammenführen kannst." :
    "Beide Arme wirken weitgehend gestreckt. Achte beim Abspielen darauf, ob deine Unterarme beim Kontakt zusammenbleiben und die Fläche zum Zuspielziel zeigt.");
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

function sampleTime(index) {
  const seconds = (index % 240 / 4).toFixed(2).padStart(5, "0").replace(".", ",");
  return Math.floor(index / 240) + ":" + seconds;
}

class VolleyballVideo extends HTMLElement {
  connectedCallback() {
    this.innerHTML = `<h1>Volleyball-Videoanalyse</h1><section class="card">
      <details><summary>Handy fürs Filmen aufstellen</summary><p>Für Abwehr und Annahme: Querformat, außerhalb des Spielfelds schräg seitlich, möglichst auf Brusthöhe. Richte das Bild auf deinen Spielbereich. Prüfe vor dem Start, ob Füße, Hände und der ankommende Ball ins Bild passen.</p></details><label>Video auswählen<input type="file" accept="video/*"></label>
      <p class="small muted">Dein Video bleibt auf diesem Gerät. Wähle eine Szene, pausiere und tippe auf den Oberkörper des Spielers. BWAU analysiert das ganze Video und sucht den Spieler nach Unterbrechungen automatisch. Lass die Seite währenddessen geöffnet.</p>
      <div style="position:relative"><video hidden playsinline muted controls preload="auto" style="display:block;width:100%;height:auto"></video>
      <div data-pick hidden style="position:absolute;inset:0;cursor:crosshair"></div><span hidden aria-hidden="true" style="position:absolute;pointer-events:none;box-sizing:border-box;border:3px solid white;box-shadow:0 0 2px #111;color:white;font:bold 11px sans-serif;text-shadow:0 1px 3px black"></span></div>
      <button class="btn quiet" type="button" data-mark disabled>Spieler markieren</button><button class="btn" type="button" data-analyze disabled>Spieler analysieren</button>
      <button type="button" class="btn quiet" data-stop hidden>Analyse abbrechen</button><progress hidden style="width:100%"></progress><p role="status" aria-live="polite"></p></section><section class="card" data-tech hidden><div class="stack" data-gaps hidden><h2>Tracking prüfen</h2><label>Unsichere Abschnitte<select data-gap></select></label><button class="btn quiet" type="button" data-jump>Abschnitt ansehen</button></div><h2>Technik ansehen</h2><p>Halte bei der Abwehrbereitschaft oder beim Baggerkontakt an. Prüfe vor der Auswertung, ob der Rahmen bei dir liegt.</p><label>Aktion<select data-skill><option value="ready">Abwehrbereitschaft</option><option value="pass">Baggern</option></select></label><button class="btn quiet" type="button" data-review>Diese Stelle auswerten</button><p data-advice role="status"></p><small>Die Winkel sind Schätzungen aus dem Kamerabild. Ballkontakt und Zielrichtung prüfst du beim Abspielen.</small></section><a href="#cardio/volleyball">Zurück zum Volleyball</a>`;
    const file = this.querySelector("input"), video = this.querySelector("video");
    const button = this.querySelector("[data-analyze]"), status = this.querySelector("[role=status]");
    const mark = this.querySelector("span"), picker = this.querySelector("[data-pick]"), choose = this.querySelector("[data-mark]");
    const progress = this.querySelector("progress"), stop = this.querySelector("[data-stop]");
    stop.onclick = () => { this.controller?.abort(); status.textContent = "Analyse abgebrochen."; };
    const clear = () => { mark.hidden = true; this.target = null; button.disabled = true; };
    let timeline=null;
    const tech=this.querySelector("[data-tech]"), advice=this.querySelector("[data-advice]");
    const gapList = this.querySelector("[data-gap]");
    this.querySelector("[data-jump]").onclick = () => {
      if (!timeline || this.busy || !gapList.options.length) return;
      video.pause();
      video.currentTime = Number(gapList.value) / 4;
      advice.textContent = "";
      video.scrollIntoView({ block: "center" });
    };
    this.querySelector("[data-review]").onclick=()=>{
      if (!timeline || this.busy) return;
      video.pause();
      const i=Math.max(0,Math.min(timeline.length-1,Math.round(video.currentTime*4)));
      video.currentTime=i/4;
      const seconds=(i/4%60).toFixed(2).padStart(5,"0").replace(".",",");
      advice.textContent=Math.floor(i/240)+":"+seconds+" · "+techniqueText(this.querySelector("[data-skill]").value,timeline[i]?.technique);
    };
    this.querySelector("[data-skill]").onchange=()=>{ advice.textContent=""; };
    const replay=()=>{
      if (!timeline || this.busy) return;
      const at=Math.min(timeline.length-1,video.currentTime*4), i=Math.floor(at), a=timeline[i], b=timeline[Math.min(i+1,timeline.length-1)];
      if (!a || !b) return;
      const smooth=a.state!=="lost" && b.state!=="lost";
      drawBox(mark,smooth?a.box.map((v,k)=>v+(b.box[k]-v)*(at-i)):a.box,a.state);
    };
    const animate=()=>{ replay(); if (!video.paused && this.isConnected) this.raf=requestAnimationFrame(animate); };
    file.onchange = () => {
      timeline=null; tech.hidden=true; advice.textContent=""; this.release(); progress.hidden = true;
      clear(); picker.hidden = true; choose.disabled = true; status.textContent = "";
      if (!file.files[0]) { video.removeAttribute("src"); video.load(); video.hidden = true; return; }
      this.url = URL.createObjectURL(file.files[0]); video.src = this.url; video.hidden = false;
    };
    video.onerror = () => { clear(); status.textContent = "Dieses Video lässt sich hier nicht lesen. Versuche einen MP4-Clip."; };
    video.onplay=()=>{ if (!timeline && !this.busy) clear(); cancelAnimationFrame(this.raf); animate(); };
    video.onseeking=()=>{ if (!this.busy && !timeline) clear(); else replay(); };
    video.onseeked=video.ontimeupdate=replay;
    video.onloadeddata = () => { choose.disabled = false; };
    choose.onclick = () => {
      timeline=null; tech.hidden=true; advice.textContent=""; clear(); video.pause(); picker.hidden = false; video.controls = false;
      status.textContent = "Tippe im Bild auf den Oberkörper.";
    };
    picker.onclick = event => {
      picker.hidden = true; video.controls = true;
      if (this.busy || video.readyState < 2) return;
      event.preventDefault(); video.pause();
      const bounds = video.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width, y = (event.clientY - bounds.top) / bounds.height;
      this.target = { x, y };
      drawBox(mark,[Math.max(0,x-.035),Math.max(0,y-.07),Math.min(1,x+.035),Math.min(1,y+.14)],"pose");
      mark.hidden = false; button.disabled = false; status.textContent = "Spieler markiert.";
    };
    button.onclick = async () => {
      if (!this.target || this.busy) return;
      this.busy = true; choose.disabled = button.disabled = file.disabled = true; video.pause(); video.controls = false;
      const controller = new AbortController(); this.controller = controller;
      const start = video.currentTime;
      stop.hidden = false; progress.hidden = false; progress.value = 0; progress.max = 1;
      try {
        status.textContent = "Bewegungsmodell wird geladen …";
        const { FilesetResolver, PoseLandmarker } = await import(base + "/vision_bundle.mjs");
        const files = await FilesetResolver.forVisionTasks(base + "/wasm");
        if (controller.signal.aborted) return;
        const detector = await PoseLandmarker.createFromOptions(files, {
          baseOptions: { modelAssetPath: model }, runningMode: "IMAGE", numPoses: 12
        });
        try {
          const samples = Math.ceil(video.duration * 4);
          if (!Number.isSafeInteger(samples) || samples < 1) throw Error("Wähle ein Video mit lesbarer Dauer.");
          const aspect = video.videoWidth / video.videoHeight;
          const canvas = document.createElement("canvas");
          canvas.width = 256; canvas.height = Math.min(512,Math.max(1,Math.round(256/aspect)));
          const ctx = canvas.getContext("2d",{willReadFrequently:true});
          let frame;
          function candidates() {
            const poses=detector.detect(video).landmarks.map(torso).filter(Boolean);
            ctx.drawImage(video,0,0,canvas.width,canvas.height);
            frame=ctx.getImageData(0,0,canvas.width,canvas.height);
            for(const p of poses) p.colors=appearance(p,frame);
            return poses;
          }
          if (controller.signal.aborted) return;
          const anchor=nearest(candidates(),this.target,aspect);
          if(!anchor) throw Error("Spieler nicht eindeutig erkannt. Wähle eine klarere Szene und markiere den Oberkörper erneut.");
          const seedFrame=frame, boxes=new Array(samples);
          let tracked=0, arms=0, above=0, knees=0, bent=0, processed=0, recovered=0;
          progress.max=samples;
          // Walk both ways from the user-selected frame; process each timestamp only once.
          const split=Math.min(samples,Math.ceil(start*4));
          for(const direction of [1,-1]) {
            let last=anchor, pending=null, box=bodyBox(anchor,aspect), prior=seedFrame, missed=0;
            for(let i=direction===1 ? split : split-1; i>=0 && i<samples; i+=direction) {
              await seek(video,i/4,controller.signal);
              const people=candidates();
              let target=last && nearest(people,last,aspect);
              if(target && colorGap(target.colors,anchor.colors)>.18) target=null;
              if(!target) {
                const match=findAgain(people,anchor.colors);
                if(match && pending && nearest([match],pending,aspect)) { target=match; recovered++; }
                pending=match;
              }
              last=target;
              missed=target?0:missed+1;
              const moved=!target && missed<=8 && followPatch(prior,frame,box);
              box=target?bodyBox(target,aspect):(moved||box);
              const state=target?"pose":moved?"patch":"lost";
              boxes[i]={box,state,technique:target?techniqueMeasures(target.points,aspect):null}; prior=frame;
              drawBox(mark,box,state);
              if(target) {
                pending=null; tracked++;
                const knee=bentKnee(target.points,aspect);
                if(knee!==null) { knees++; if(knee) bent++; }
                const raised=raisedHands(target.points);
                if(raised!==null) { arms++; if(raised) above++; }

              }
              progress.value=++processed;
              if(processed===1 || !(processed%4)) status.textContent=(target ? "Spieler verfolgt" : "Suche Spieler erneut")+
                " · "+Math.floor(100*processed/samples)+" % des Videos geprüft";
            }
          }
          timeline=boxes;
          const gaps = trackingGaps(boxes);
          gapList.replaceChildren();
          const options = document.createDocumentFragment();
          for (const gap of gaps) {
            const label = sampleTime(gap.first) + " – " + sampleTime(gap.last) +
              (gap.lost ? " · Spieler verloren" : " · Position geschätzt");
            options.append(new Option(label, gap.first));
          }
          gapList.append(options);
          this.querySelector("[data-gaps]").hidden = !gaps.length;
          tech.hidden=false; video.currentTime=0;
          status.textContent=`Zum Ansehen auf Play tippen. Grün: erkannt. Gestrichelt: geschätzt oder letzte Position. Gesamtes Video geprüft. Spieler in ${tracked} von ${samples} Bildern zugeordnet (4 Stichproben pro Sekunde), ${recovered}-mal wiedergefunden. `+
            (arms ? `Hand über Schulterhöhe: ${above} von ${arms} auswertbaren Bildern. ` : "Keine auswertbaren Handpositionen. ")+
            (knees ? `Sichtbarer Kniewinkel unter 120°: ${bent} von ${knees} Bildern (Schätzung aus Kameraperspektive).` : "");
        } finally { detector.close(); }
      } catch (e) {
        if (!controller.signal.aborted) status.textContent = /^(Spieler |Wähle |Videobild )/.test(e.message) ? e.message : "Analyse konnte nicht geladen oder ausgeführt werden. Prüfe die Internetverbindung und öffne das Video erneut.";
      } finally {
        if (this.isConnected && this.controller === controller) {
          stop.hidden = true; if (controller.signal.aborted) progress.hidden = true;
          this.busy = false; choose.disabled = file.disabled = false; video.controls = true; clear(); replay();
        }
      }
    };
  }
  release() { cancelAnimationFrame(this.raf); this.controller?.abort(); if (this.url) URL.revokeObjectURL(this.url); this.url = null; }
  disconnectedCallback() { this.release(); }
}
customElements.define("volleyball-video", VolleyballVideo);
