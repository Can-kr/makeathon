import { useEffect, useMemo, useRef, useState } from "react";
import { LINES, LINE_NAMES, STATION_COORDS, STATION_T_BY_LINE, findLineSegments } from "../data/lines";
import { pathString } from "../utils/subwayGeometry";
import { useSubwayData, mapTrainsToSegments } from "../context/SubwayDataContext";

const MAP_IMAGE_SIZE = 2000;
const BASE_VIEWBOX = { x: -60, y: -60, w: MAP_IMAGE_SIZE + 120, h: MAP_IMAGE_SIZE + 120 };
const MAX_W = BASE_VIEWBOX.w * 1.6;
const DRAG_THRESHOLD_PX = 4;

// 배경: 지금은 이미지 없이 흰 배경만 쓴다. 나중에 다시 이미지를 깔고 싶으면 이 값만
// "/seoul-metro-map.jpg" 같은 경로로 채우면 되고, null이면 흰 배경으로 남는다.
const BACKGROUND_IMAGE_SRC = null;

// 역 마커 하나 크기(지도 좌표계 px) 기준: 짧은 변 1배 · 긴 변 2배 → 잘 안 보여서 1.5배 키움.
// 상/하행 이미지는 세로가 긴 축(짧은변×긴변), 좌/우행 이미지는 가로가 긴 축(긴변×짧은변)이라
// 방향에 따라 실제로 그리는 width/height를 서로 바꿔 쓴다(위/아래·좌/우를 완전히 분리 처리).
const ICON_SCALE = 1.5;
const STATION_ICON_SIZE = 18;
const TRAIN_ICON_SHORT = STATION_ICON_SIZE * ICON_SCALE;
const TRAIN_ICON_LONG = STATION_ICON_SIZE * 2 * ICON_SCALE;
const TRAIN_ICON_OFFSET = TRAIN_ICON_LONG / 2 + 6; // 노선에서 옆으로 띄우는 거리

// TODO: 실제 열차 아이콘으로 교체 예정 — 지금은 방향별 임시 플레이스홀더.
// 사용자가 준 4장을 이 경로 이름으로 그대로 덮어쓰면 됨(방향 매핑이 다르면 파일명만 바꿔 맞추면 됨).
const TRAIN_ICONS = {
  up: { src: "/train-up.png", w: TRAIN_ICON_SHORT, h: TRAIN_ICON_LONG, angle: -90 },
  down: { src: "/train-down.png", w: TRAIN_ICON_SHORT, h: TRAIN_ICON_LONG, angle: 90 },
  left: { src: "/train-left.png", w: TRAIN_ICON_LONG, h: TRAIN_ICON_SHORT, angle: 180 },
  right: { src: "/train-right.png", w: TRAIN_ICON_LONG, h: TRAIN_ICON_SHORT, angle: 0 },
};

/**
 * 실제 진행방향 각도(도, 0=오른쪽·90=아래·-90=위·180/-180=왼쪽)에 가장 가까운 상/하/좌/우
 * 아이콘을 고르고, 그 아이콘 기준 각도와의 잔여 회전값을 함께 돌려준다.
 * 정확히 상/하/좌/우면 잔여 회전 0(이미지 그대로), 대각선이면 가장 가까운 쪽 이미지를 그만큼
 * 회전해서 씀 — 8방향용 이미지를 따로 안 만들어도 모든 각도를 커버한다.
 */
function pickTrainIcon(dirX, dirY) {
  const angle = (Math.atan2(dirY, dirX) * 180) / Math.PI;
  let best = null;
  let bestDiff = Infinity;
  for (const key of Object.keys(TRAIN_ICONS)) {
    const icon = TRAIN_ICONS[key];
    let diff = Math.abs(angle - icon.angle);
    if (diff > 180) diff = 360 - diff;
    if (diff < bestDiff) {
      bestDiff = diff;
      best = icon;
    }
  }
  let residual = angle - best.angle;
  if (residual > 180) residual -= 360;
  if (residual < -180) residual += 360;
  return { icon: best, rotation: residual };
}

const UNIQUE_STATIONS = (() => {
  const map = new Map();
  for (const seg of LINES) {
    for (const name of seg.stations) {
      if (!map.has(name)) map.set(name, { name, ...STATION_COORDS.get(name), lines: [] });
      map.get(name).lines.push(seg);
    }
  }
  return [...map.values()];
})();

export default function LineMapView({ selectedLineName, onSelectStation }) {
  const { trainsByLine: rawTrainsByLine, positionStatus: status, idle, setActiveLine } = useSubwayData();
  const [focusLineName, setFocusLineName] = useState(selectedLineName || LINE_NAMES[0]);
  const focusSegments = useMemo(() => findLineSegments(focusLineName), [focusLineName]);
  const [viewBox, setViewBox] = useState(BASE_VIEWBOX);
  const [isPanning, setIsPanning] = useState(false);
  const svgRef = useRef(null);
  const dragRef = useRef({ dragging: false, moved: false, startX: 0, startY: 0, startBox: BASE_VIEWBOX });

  // 지금 선택된 노선만 컨텍스트에 등록 → 그 노선만 최소 30초 간격으로 갱신된다.
  useEffect(() => {
    setActiveLine(focusLineName);
  }, [focusLineName, setActiveLine]);

  const focusTrains = useMemo(() => {
    const raw = rawTrainsByLine[focusLineName];
    // 이동(진행률) 애니메이션 없이 "지금 보고된 역"에만 정적으로 표시하므로 progress는 쓰지 않는다.
    return raw ? mapTrainsToSegments(raw, focusSegments, {}) : [];
  }, [rawTrainsByLine, focusLineName, focusSegments]);

  function zoomAt(clientX, clientY, factor) {
    const rect = svgRef.current.getBoundingClientRect();
    // 최대 확대는 "지도 이미지 1배율"(이미지 1px = 화면 1px)까지만 — 그 이상은 더 확대해도
    // 실제 정보가 늘지 않으니 화면에 실제로 그려지는 CSS 폭을 최소 viewBox 폭으로 못박는다.
    const minW = rect.width;
    setViewBox((vb) => {
      const px = (clientX - rect.left) / rect.width;
      const py = (clientY - rect.top) / rect.height;
      const anchorX = vb.x + px * vb.w;
      const anchorY = vb.y + py * vb.h;
      let w = vb.w * factor;
      w = Math.min(Math.max(w, minW), MAX_W);
      const h = w * (BASE_VIEWBOX.h / BASE_VIEWBOX.w);
      return { x: anchorX - px * w, y: anchorY - py * h, w, h };
    });
  }

  function handleWheel(e) {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, e.deltaY > 0 ? 1.15 : 1 / 1.15);
  }

  function handleMouseDown(e) {
    dragRef.current = { dragging: true, moved: false, startX: e.clientX, startY: e.clientY, startBox: viewBox };
    setIsPanning(true);
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }

  function handleMouseMove(e) {
    const d = dragRef.current;
    if (!d.dragging) return;
    const dxScreen = e.clientX - d.startX;
    const dyScreen = e.clientY - d.startY;
    if (Math.hypot(dxScreen, dyScreen) > DRAG_THRESHOLD_PX) d.moved = true;
    const rect = svgRef.current.getBoundingClientRect();
    const dx = dxScreen * (d.startBox.w / rect.width);
    const dy = dyScreen * (d.startBox.h / rect.height);
    setViewBox({ ...d.startBox, x: d.startBox.x - dx, y: d.startBox.y - dy });
  }

  function handleMouseUp() {
    dragRef.current.dragging = false;
    setIsPanning(false);
    window.removeEventListener("mousemove", handleMouseMove);
    window.removeEventListener("mouseup", handleMouseUp);
  }

  function handleClickCapture(e) {
    if (dragRef.current.moved) {
      e.stopPropagation();
      dragRef.current.moved = false;
    }
  }

  function resetView() {
    setViewBox(BASE_VIEWBOX);
  }

  const viewBoxAttr = `${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`;

  return (
    <div className="line-map-view">
      <div className="line-map-toolbar">
        {LINE_NAMES.map((name) => (
          <button
            key={name}
            className={`line-chip ${name === focusLineName ? "active" : ""}`}
            style={{ "--chip-color": findLineSegments(name)[0].color }}
            onClick={() => setFocusLineName(name)}
          >
            {name}
          </button>
        ))}
        <span className={`status-dot ${status}`} title={statusLabel(status)} />
      </div>

      {status === "quota" && (
        <p className="quota-banner">
          ⚠ 서울시 열차 API 일일 호출 한도(1000건)를 초과했습니다. 자정 이후 초기화되며, 그 전까지는 최근에
          받아온 열차 위치가 그대로 표시됩니다.
        </p>
      )}

      <svg
        ref={svgRef}
        viewBox={viewBoxAttr}
        className={`line-map-svg ${isPanning ? "panning" : ""}`}
        role="img"
        aria-label="서울 지하철 실시간 노선도"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onClickCapture={handleClickCapture}
      >
        <rect x={0} y={0} width={MAP_IMAGE_SIZE} height={MAP_IMAGE_SIZE} fill="#ffffff" />
        {BACKGROUND_IMAGE_SRC && (
          <image
            href={BACKGROUND_IMAGE_SRC}
            x={0}
            y={0}
            width={MAP_IMAGE_SIZE}
            height={MAP_IMAGE_SIZE}
            opacity={0.55}
            style={{ pointerEvents: "none" }}
          />
        )}

        {/* 예전 배경 이미지에 찍혀있던 제목 자리를 대신하는 타이틀 텍스트 */}
        <text x={50} y={110} className="map-title-text" style={{ pointerEvents: "none" }}>
          <tspan fill="#000000">이탈리안 </tspan>
          <tspan fill="#B0125A">B</tspan>
          <tspan fill="#1B5E20">L</tspan>
          <tspan fill="#8A6D00">T</tspan>
          <tspan fill="#000000">에 </tspan>
          <tspan fill="#2B1810">쿠키 하나</tspan>
        </text>

        {/* 1~9호선을 전부 한번에 겹쳐 보여주는 배경 레이어(옅게) — 선택한 노선은 아래서 한 번 더 그려 최상단에 표시 */}
        {LINES.map((seg) => (
          <path
            key={`all-${seg.id}`}
            d={pathString(seg, STATION_COORDS, STATION_T_BY_LINE)}
            className="line-track-all"
            style={{ stroke: seg.color }}
          />
        ))}

        {focusSegments.map((seg) => (
          <path
            key={seg.id}
            d={pathString(seg, STATION_COORDS, STATION_T_BY_LINE)}
            className="line-track-focus"
            style={{ stroke: seg.color }}
          />
        ))}

        {UNIQUE_STATIONS.map((s) => {
          const onFocusLine = s.lines.some((l) => l.name === focusLineName);
          const clickLine = s.lines.find((l) => l.name === focusLineName) || s.lines[0];
          return (
            <g
              key={s.name}
              transform={`translate(${s.x}, ${s.y})`}
              className="station-node"
              onClick={() => onSelectStation?.(s.name, clickLine.name)}
            >
              <circle r={14} className="station-hit" />
              {/* 대략적인 위치 확인용: 모든 역에 항상 찍히는 작은 점 */}
              <circle r={4} className="station-dot-all" />
              {onFocusLine && (
                <circle r={9} className="station-dot focus" style={{ fill: clickLine.color }} />
              )}
            </g>
          );
        })}

        {/* 임시: 모든 역 이름 표시(배경 이미지 대조/검증용 — 실제 릴리스에서 배경 이미지를 뺄 때 같이 정리) */}
        {UNIQUE_STATIONS.map((s) => (
          <text key={`label-${s.name}`} x={s.x} y={s.y - 12} className="station-label-all">
            {s.name}
          </text>
        ))}

        {focusTrains.map((t, i) => {
          const seg = LINES.find((l) => l.id === t.segmentId);
          if (!seg) return null;
          const vis = trainVisual(seg, STATION_COORDS, t.stationIndex, t.updnLine);
          const { icon, rotation } = pickTrainIcon(vis.travelDirX, vis.travelDirY);
          return (
            <image
              key={`${t.segmentId}-${t.trainNo}-${i}`}
              href={icon.src}
              x={vis.x - icon.w / 2}
              y={vis.y - icon.h / 2}
              width={icon.w}
              height={icon.h}
              className="train-marker-img"
              transform={rotation ? `rotate(${rotation} ${vis.x} ${vis.y})` : undefined}
            />
          );
        })}
      </svg>

      <div className="zoom-controls">
        <button onClick={() => zoomAt(svgRef.current.getBoundingClientRect().left + svgRef.current.getBoundingClientRect().width / 2, svgRef.current.getBoundingClientRect().top + svgRef.current.getBoundingClientRect().height / 2, 1 / 1.4)}>+</button>
        <button onClick={() => zoomAt(svgRef.current.getBoundingClientRect().left + svgRef.current.getBoundingClientRect().width / 2, svgRef.current.getBoundingClientRect().top + svgRef.current.getBoundingClientRect().height / 2, 1.4)}>−</button>
        <button className="zoom-reset" onClick={resetView}>초기화</button>
      </div>

      <p className="hint">
        역을 클릭하면 해당 역의 상세 정보 모드로 이동합니다 · 드래그로 이동, 휠로 확대/축소 · 노선 왼쪽
        아이콘은 상행, 오른쪽은 하행 열차 위치(이동 애니메이션 없이 위치만 표시) ·{" "}
        {focusTrains.length}대 열차 표시 중 · 선택한 노선만 최소 30초 간격으로 갱신
        {idle && " · ⏸ 20초간 조작이 없어 갱신을 잠시 멈췄습니다(움직이면 재개)"}
      </p>
      <p className="map-attribution">
        노선도 이미지 출처: 서울특별시 (
        <a href="https://mediahub.seoul.go.kr/archives/2009879" target="_blank" rel="noreferrer">
          공공누리 제4유형
        </a>
        , 출처표시·비상업적 이용·변경금지 — 원본 이미지를 그대로 사용하고 그 위에 실시간 정보만 별도로
        얹었습니다)
      </p>
    </div>
  );
}

function statusLabel(status) {
  return {
    idle: "대기",
    loading: "갱신 중",
    ok: "실시간 연결됨",
    error: "연결 실패 (프록시 서버 확인)",
    quota: "API 일일 호출 한도 초과",
  }[status];
}

/**
 * 열차가 "지금 보고된 역"의 어느 쪽에 있는지만 정적으로 표시한다(구간 사이 이동 애니메이션 없음).
 * 상행이면 노선 진행방향 기준 왼쪽, 하행이면 오른쪽에 아이콘을 띄운다.
 * updnLine 값의 실제 의미(상행/하행 vs 내선/외선)는 노선마다 달라서 항상 지리적으로 정확한
 * "왼쪽=상행"은 아닐 수 있지만, 최소한 같은 노선 안에서는 방향별로 항상 같은 쪽에 표시된다.
 */
function trainVisual(segment, coordRegistry, stationIndex, updnLine) {
  const stations = segment.stations;
  const n = stations.length;
  const closed = segment.shape === "loop";
  const idxA = ((stationIndex % n) + n) % n;
  const idxB = closed ? (idxA + 1) % n : Math.min(idxA + 1, n - 1);
  const a = coordRegistry.get(stations[idxA]);
  const b = coordRegistry.get(stations[idxB]);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const dirX = dx / len;
  const dirY = dy / len;
  // 진행방향 기준 왼쪽/오른쪽 수직 벡터
  const leftX = dirY;
  const leftY = -dirX;
  const rightX = -dirY;
  const rightY = dirX;
  const isUp = String(updnLine) === "1";
  const perpX = isUp ? leftX : rightX;
  const perpY = isUp ? leftY : rightY;
  // 상행/하행은 같은 선로 위를 반대 방향으로 달리므로, 아이콘이 실제로 향하는 방향은
  // 하행이면 배열 순방향(dirX,dirY) 그대로, 상행이면 그 반대로 뒤집는다.
  const travelDirX = isUp ? -dirX : dirX;
  const travelDirY = isUp ? -dirY : dirY;
  return {
    x: a.x + perpX * TRAIN_ICON_OFFSET,
    y: a.y + perpY * TRAIN_ICON_OFFSET,
    travelDirX,
    travelDirY,
  };
}
