// Compact moving regions in three frames. Retain coordinates, never the video.
export function ballCandidates(before, current, after) {
  const { width, height, data } = current;
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (let i = width; i < mask.length - width; i++) {
    const k = i * 4;
    const value = data[k] + data[k+1] + data[k+2];
    if (Math.abs(value - before.data[k] - before.data[k+1] - before.data[k+2]) < 45 ||
        Math.abs(value - after.data[k] - after.data[k+1] - after.data[k+2]) < 45) continue;
    mask[i] = 1;
    count++;
  }
  if (count > mask.length * .12) return [];
  const candidates = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const queue = [i];
    mask[i] = 0;
    let left = width, top = height, right = 0, bottom = 0;
    for (let j = 0; j < queue.length; j++) {
      const k = queue[j], x = k % width, y = Math.floor(k / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let row = k-width; row <= k+width; row += width) {
        for (let next = row - 1; next <= row + 1; next++) {
          if (mask[next] && Math.abs(next % width - x) <= 1) {
            queue.push(next);
            mask[next] = 0;
          }
        }
      }
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (queue.length < 4 || Math.max(w,h) > 18 || Math.max(w,h) > 2 * Math.min(w,h)) continue;
    if (queue.length < .38 * w * h) continue;
    candidates.push({ x: (left+right)/2, y: (top+bottom)/2, size: Math.sqrt(queue.length) });
  }
  return candidates.length <= 35 ? candidates : [];
}

// Require a continuous trajectory with similar size and velocity. Drop ambiguous frames.
export function ballPath(frames, width, height) {
  const path = Array(frames.length).fill(null);
  let tracks = [];
  for (let i = 1; i < frames.length; i++) {
    const next = [];
    for (const point of frames[i] || []) {
      for (const previous of frames[i-1] || []) {
        const dx = point.x - previous.x, dy = point.y - previous.y;
        const speed = Math.hypot(dx, dy);
        if (speed < 2 || speed > 55 || Math.abs(Math.log(point.size / previous.size)) > .65) continue;
        const matches = tracks.filter(t => t.point === previous &&
          Math.hypot(dx - t.dx, dy - t.dy) <= 3.3 + speed * .23);
        const best = matches.sort((a,b) => b.points.length - a.points.length)[0];
        const points = best ? [...best.points.slice(-8), point] : [previous, point];
        next.push({ point, dx, dy, points });
      }
    }
    tracks = next;
    const good = tracks.filter(t => t.points.length >= 6 &&
      Math.hypot(t.point.x - t.points[0].x, t.point.y - t.points[0].y) >= 22);
    if (good.length !== 1) continue;
    const chain = good[0].points;
    chain.forEach((p,j) => {
      const index = i - chain.length + 1 + j;
      path[index] ??= { x: p.x / width, y: p.y / height };
    });
  }
  return path;
}
