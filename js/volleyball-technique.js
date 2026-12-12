const legs = [[23, 25, 27], [24, 26, 28]];
const arms = [[11, 13, 15], [12, 14, 16]];
export const skills = {
  ready: { label: "Abwehr", metric: "Kniewinkel", chains: legs, cue: "Knie gebeugt" },
  pass: { label: "Baggern", metric: "Ellenbogenwinkel", chains: arms, cue: "Handgelenke nah beieinander" },
  set: { label: "Pritschen", metric: "Ellenbogenwinkel", chains: arms, cue: "Beide Hände oben" },
  hit: { label: "Angriff", metric: "Ellenbogenwinkel", chains: arms, cue: "Ein Arm hoch und gestreckt" }
};

function angle(a, b, c, aspect) {
  if (!a || !b || !c) return null;
  const ax = (a.x - b.x) * aspect, ay = a.y - b.y;
  const cx = (c.x - b.x) * aspect, cy = c.y - b.y;
  const length = Math.hypot(ax, ay) * Math.hypot(cx, cy);
  if (length <= .0001) return null;
  const cosine = Math.max(-1, Math.min(1, (ax * cx + ay * cy) / length));
  return Math.round(Math.acos(cosine) * 180 / Math.PI);
}

export function measure(pose, aspect) {
  const joints = {};
  for (const id of [11,12,13,14,15,16,23,24,25,26,27,28]) {
    const point = pose.points[id];
    if (point?.visibility >= .7 && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)
      joints[id] = { x: point.x, y: point.y };
  }
  const angles = chains => chains.map(([a,b,c]) => angle(joints[a], joints[b], joints[c], aspect));
  const elbows = angles(arms);
  const high = arms.map(([s,,w]) => joints[w] && joints[s] ?
    (joints[s].y - joints[w].y) / pose.height : null);
  const left = joints[15], right = joints[16];
  const separation = left && right ?
    Math.hypot((left.x - right.x) * aspect, left.y - right.y) / pose.height : null;
  return { joints, ready: angles(legs), pass: elbows, set: elbows, hit: elbows, high, separation };
}

// Use geometric cues solely to suggest places to inspect. Ball contact is unknown.
function cueScore(m, mode) {
  if (!m) return null;
  const angles = m[mode];
  if (mode === "hit") {
    const raised = angles.filter((v, i) => v >= 145 && m.high[i] > .65);
    return raised.length === 1 ? raised[0] : null;
  }
  if (angles.includes(null)) return null;
  if (mode === "ready") return Math.max(...angles) <= 150 ? 180 - Math.max(...angles) : null;
  if (mode === "set") return m.high.every(h => h > .25) ? Math.min(...m.high) : null;
  if (m.separation <= .55 && m.high.every(h => h !== null && h <= .25))
    return Math.min(...angles) - 60 * m.separation;
  return null;
}

export function findMoments(samples, mode, rate) {
  const moments = [];
  let best = null, previous = -Infinity;
  for (let i = 0; i < samples.length; i++) {
    const score = cueScore(samples[i].technique, mode);
    if (score === null) continue;
    if (i - previous > rate * .5) {
      if (best) moments.push(best.index);
      best = null;
    }
    if (!best || score > best.score) best = { index: i, score };
    previous = i;
  }
  if (best) moments.push(best.index);
  return moments;
}

function guidance(mode, m) {
  const [left, right] = m[mode];
  if (mode === "hit") {
    const side = m.high.findIndex((h, i) => h > .5 && m.hit[i] !== null);
    if (side < 0 || m.high.every(h => h > .5))
      return "Der Schlagarm ist hier nicht eindeutig. Wähle die Stelle, an der die Schlaghand am höchsten ist.";
    return (side ? "Der rechte" : "Der linke") + " Arm erscheint oben " +
      (m.hit[side] < 150 ? "noch gebeugt. Prüfe in Zeitlupe, ob du den Ball erst nach der Streckung erreichst." :
      "weitgehend gestreckt. Prüfe in der Seitenansicht, ob der Kontakt leicht vor der Schulter liegt.");
  }
  if (left === null || right === null)
    return "Nur eine Seite ist messbar. Wähle für den Vergleich eine Szene, in der beide Seiten sichtbar sind.";
  if (mode === "ready") return Math.min(left, right) >= 155 ?
    "Beide Knie wirken fast gestreckt. Probiere vor dem gegnerischen Schlag eine tiefere Ausgangsposition." :
    "Kniebeugung ist sichtbar. Beobachte, ob du zum Ball starten kannst, ohne vorher noch einmal tief zu gehen.";
  if (mode === "set") return m.high.every(h => h > .25) ?
    "Beide Hände sind über Schulterhöhe. Prüfe, ob sie den Ball vor der Stirn annehmen und sich zusammen zum Ziel strecken." :
    "Wähle die Ballannahme vor der Stirn. Hier sind die Hände noch nicht beide deutlich über Schulterhöhe.";
  if (m.separation > .55) return "Die Handgelenke liegen im Bild auseinander. Prüfe beim Kontakt, ob beide Unterarme eine gemeinsame Fläche bilden.";
  return Math.min(left, right) < 150 ?
    "Mindestens ein Arm wirkt gebeugt. Prüfe, ob du die Unterarme schon vor dem Kontakt zusammenführen und ruhig halten kannst." :
    "Die Arme wirken gestreckt und die Hände liegen nah beieinander. Prüfe, ob die Unterarmfläche zum Ziel zeigt.";
}

export function describe(samples, index, mode, rate) {
  const m = samples[index]?.technique;
  if (!m) return { message: "Die Zuordnung ist unsicher. Wähle ein Bild mit grünem Rahmen." };
  const values = m[mode];
  if (values.every(v => v === null)) return { message: "Gelenke verdeckt oder zu klein. Wähle eine andere Stelle." };
  // Only compare contiguous observations from the same side, over half a second.
  const steps = rate / 2;
  const sides = values.map((value, side) => {
    if (value === null) return { value: "–", trend: "verdeckt" };
    const previous = samples.slice(Math.max(0, index - steps), index)
      .map(s => s.technique?.[mode][side]);
    if (previous.length !== steps || !previous.every(Number.isFinite))
      return { value: value + "°", trend: "kein Vergleich" };
    const delta = value - previous[0];
    const trend = Math.abs(delta) < 10 ? "ähnlicher Winkel" :
      Math.abs(delta) + "° " + (delta > 0 ? "mehr gestreckt" : "mehr gebeugt");
    return { value: value + "°", trend };
  });
  return { sides, message: guidance(mode, m) };
}

export function drawJoints(canvas, measurement, mode) {
  const ctx = canvas.getContext("2d");
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  if (!measurement) return;
  skills[mode].chains.forEach((ids, side) => {
    if (measurement[mode][side] === null) return;
    const points = ids.map(id => measurement.joints[id]);
    ctx.beginPath();
    for (const point of points) ctx.lineTo(point.x * width, point.y * height);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#101318";
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = side ? "#ffd46a" : "#51edff";
    ctx.lineWidth = 5;
    ctx.stroke();
    for (const point of points) {
      ctx.beginPath();
      ctx.arc(point.x * width, point.y * height, 6, 0, Math.PI * 2);
      ctx.fillStyle = "#fff";
      ctx.fill();
    }
  });
}
