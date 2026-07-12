/**
 * 노선 좌표 계산 — 공식 노선도 이미지(seoul-metro-map.jpg, 2000×2000) 위의
 * 색상 노선을 따라 waypoints 폴리라인을 정의하고, 역을 그 경로 위에 배치한다.
 */

function perpendicularDistance(pt, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq;
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(pt.x - projX, pt.y - projY);
}

/**
 * Douglas-Peucker 선 단순화. 역 좌표가 촘촘해질수록 실측 오차나 아주 작은 실제 굴곡까지
 * 전부 꺾임으로 그려져 시각적으로 지저분해지므로, 원래 경로 모양(주요 꺾임)은 유지하면서
 * tolerance(px) 이내로 거의 일직선인 중간점은 제거해 부드럽게 이어지도록 한다.
 * 역 마커(STATION_COORDS)는 buildLineGeometry에서 이 단순화된 경로 위로 투영된 좌표를 쓰므로
 * 점과 선이 항상 정확히 겹친다(아래 buildLineGeometry 주석 참고).
 */
export function simplifyPath(points, tolerance) {
  if (points.length < 3) return points;
  let maxDist = 0;
  let index = 0;
  const end = points.length - 1;
  for (let i = 1; i < end; i++) {
    const d = perpendicularDistance(points[i], points[0], points[end]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > tolerance) {
    const left = simplifyPath(points.slice(0, index + 1), tolerance);
    const right = simplifyPath(points.slice(index), tolerance);
    return [...left.slice(0, -1), ...right];
  }
  return [points[0], points[end]];
}

function segmentLengths(points, closed) {
  const pts = closed ? [...points, points[0]] : points;
  const lens = [];
  for (let i = 0; i < pts.length - 1; i++) {
    lens.push(Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y));
  }
  return { pts, lens, total: lens.reduce((a, b) => a + b, 0) || 1 };
}

/** 경로 위 비율(0~1) 지점 */
export function pointAtRatio(waypoints, closed, ratio) {
  const { pts, lens, total } = segmentLengths(waypoints, closed);
  const r = closed ? (((ratio % 1) + 1) % 1) : Math.max(0, Math.min(1, ratio));
  let dist = r * total;
  for (let i = 0; i < lens.length; i++) {
    if (dist <= lens[i] || i === lens.length - 1) {
      const t = lens[i] === 0 ? 0 : dist / lens[i];
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
    }
    dist -= lens[i];
  }
  return pts[0];
}

/** 점을 폴리라인에 투영 → { t, x, y, dist } */
function projectOntoPolyline(waypoints, closed, point) {
  const { pts, lens, total } = segmentLengths(waypoints, closed);
  let best = { t: 0, x: pts[0].x, y: pts[0].y, dist: Infinity };
  let acc = 0;
  for (let i = 0; i < lens.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let u = len2 === 0 ? 0 : ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2;
    u = Math.max(0, Math.min(1, u));
    const px = a.x + u * dx;
    const py = a.y + u * dy;
    const d = Math.hypot(point.x - px, point.y - py);
    if (d < best.dist) {
      best = { t: (acc + u * lens[i]) / total, x: px, y: py, dist: d };
    }
    acc += lens[i];
  }
  return best;
}

/** t0→t1 구간의 SVG path (이미지 노선 색상 경로를 따라감) */
function polylineSegmentD(waypoints, closed, t0, t1, steps = 24) {
  const d0 = Math.min(t0, t1);
  const d1 = Math.max(t0, t1);
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = d0 + ((d1 - d0) * i) / steps;
    pts.push(pointAtRatio(waypoints, closed, t));
  }
  return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
}

/**
 * 각 노선 세그먼트별 역의 t값(0~1)과 공유 좌표 registry 생성.
 * manualAnchors는 각 역의 t값(폴리라인 위 어느 지점인지)을 잡는 데만 쓰고, 실제 화면에 찍는
 * 좌표는 항상 pointAtRatio(waypoints, t)로 그 노선이 "그려지는 선" 위의 지점을 쓴다 — waypoints가
 * simplifyPath로 단순화되면서 앵커 원본 좌표와 선이 살짝 어긋날 수 있는데(9호선 등에서 점이 선을
 * 안 지나가는 문제), 점을 실측 좌표 대신 선 위 투영 좌표로 스냅해서 항상 선과 정확히 겹치게 한다.
 */
export function buildLineGeometry(lines, manualAnchors = {}) {
  const stationCoords = new Map();

  const stationTByLine = new Map(); // `${lineId}:${stationIndex}` → t

  for (const line of lines) {
    const closed = line.shape === "loop";
    const n = line.stations.length;
    const tByIndex = new Array(n).fill(null);

    for (let i = 0; i < n; i++) {
      const name = line.stations[i];
      if (manualAnchors[name]) {
        tByIndex[i] = projectOntoPolyline(line.waypoints, closed, manualAnchors[name]).t;
      }
    }

    const anchorIndices = tByIndex.map((t, i) => (t != null ? i : -1)).filter((i) => i !== -1);

    for (let i = 0; i < n; i++) {
      if (tByIndex[i] != null) continue;
      let before = -1;
      let after = -1;
      for (const a of anchorIndices) {
        if (a < i) before = a;
        if (a > i && after === -1) after = a;
      }
      if (before !== -1 && after !== -1) {
        const tb = tByIndex[before];
        const ta = tByIndex[after];
        const frac = (i - before) / (after - before);
        tByIndex[i] = tb + (ta - tb) * frac;
      } else if (before !== -1) {
        tByIndex[i] = Math.min(1, tByIndex[before] + (i - before) * 0.012);
      } else if (after !== -1) {
        tByIndex[i] = Math.max(0, tByIndex[after] - (after - i) * 0.012);
      } else {
        tByIndex[i] = n <= 1 ? 0 : i / (closed ? n : n - 1);
      }
    }

    for (let i = 0; i < n; i++) {
      const name = line.stations[i];
      stationTByLine.set(`${line.id}:${i}`, tByIndex[i]);
      if (!stationCoords.has(name)) {
        const pos = pointAtRatio(line.waypoints, closed, tByIndex[i]);
        stationCoords.set(name, pos);
      }
    }
  }

  return { stationCoords, stationTByLine };
}

/** 이미지 노선 색상 경로를 따라 SVG path 생성 */
export function pathString(line, coordRegistry, stationTByLine) {
  const closed = line.shape === "loop";
  const n = line.stations.length;
  if (n < 2) return "";

  const parts = [];
  for (let i = 0; i < n - 1; i++) {
    const t0 = stationTByLine.get(`${line.id}:${i}`);
    const t1 = stationTByLine.get(`${line.id}:${i + 1}`);
    parts.push(polylineSegmentD(line.waypoints, closed, t0, t1));
  }
  if (closed) {
    const t0 = stationTByLine.get(`${line.id}:${n - 1}`);
    const t1 = stationTByLine.get(`${line.id}:0`);
    parts.push(polylineSegmentD(line.waypoints, true, t0, t1));
  }
  return parts.join(" ");
}
