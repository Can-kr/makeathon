/**
 * 클라이언트는 절대 공공 API를 직접 부르지 않고, 항상 로컬 프록시(server/proxy.js)를 통해서만 호출합니다.
 * 프록시 주소는 개발 중엔 보통 http://localhost:8787 입니다. 배포 시 환경변수로 바꿔주세요.
 */
const PROXY_BASE = import.meta?.env?.VITE_PROXY_BASE || "http://localhost:8787";

async function getJson(path) {
  const res = await fetch(`${PROXY_BASE}${path}`);
  if (res.status === 429) {
    const err = new Error("quota_exceeded");
    err.quota = true;
    throw err;
  }
  if (!res.ok) throw new Error(`proxy ${res.status}`);
  return res.json();
}

/** 노선 전체 열차의 실시간 위치 (Mode 1: 라이브 2D 노선도) */
export async function fetchLinePositions(lineName) {
  const data = await getJson(`/api/position/${encodeURIComponent(lineName)}`);
  return normalizePositions(data);
}

/**
 * 특정 역을 지나는 열차들의 도착 예정 정보 (Mode 2: 역별 정보). 1~9호선 외 노선은 제외한다.
 * 서울역처럼 공공 API 자체가 특정 역에 대해 1~9호선 데이터를 아예 안 주고 타 노선(경의중앙선 등)만
 * 반환하는 경우가 있어서, "정말 열차가 없는 것"과 "API가 1~9호선 데이터를 안 주는 것"을 구분한다.
 */
export async function fetchStationArrivals(stationName) {
  const data = await getJson(`/api/arrival/${encodeURIComponent(stationName)}`);
  const all = normalizeArrivals(data);
  const arrivals = all.filter((a) => MANAGED_LINES.has(a.lineName));
  return {
    arrivals,
    uncoveredOnly: all.length > 0 && arrivals.length === 0,
  };
}

/** 특정 역·노선·방향·시각의 통계 평균 혼잡도(%) — { value, slotLabel } */
export async function fetchCongestion({ line, station, updown, targetIso }) {
  const qs = new URLSearchParams({ line, station, updown, targetIso }).toString();
  return getJson(`/api/congestion?${qs}`);
}

// ── subwayId(도착정보 API) → 노선 표시명. 도착정보는 subwayNm이 항상 null로 오기 때문에 필요. ──
export const SUBWAY_ID_TO_LINE = {
  1001: "1호선",
  1002: "2호선",
  1003: "3호선",
  1004: "4호선",
  1005: "5호선",
  1006: "6호선",
  1007: "7호선",
  1008: "8호선",
  1009: "9호선",
  1032: "경의중앙선",
  1063: "경의중앙선",
  1065: "공항철도",
  1067: "경춘선",
  1075: "수인분당선",
  1077: "신분당선",
  1081: "경강선",
  1092: "우이신설선",
  1093: "서해선",
};

// 이 앱이 노선도/역 데이터로 다루는 노선(1~9호선). 그 외(신분당선·경의중앙선 등)는 도착정보 목록에서도 제외한다.
export const MANAGED_LINES = new Set([
  "1호선", "2호선", "3호선", "4호선", "5호선", "6호선", "7호선", "8호선", "9호선",
]);

// 혼잡도 데이터셋이 실제로 커버하는 노선(1~8호선). 9호선은 관리 대상이지만 혼잡도는 "정보없음" 처리.
export const CONGESTION_COVERED_LINES = new Set([
  "1호선", "2호선", "3호선", "4호선", "5호선", "6호선", "7호선", "8호선",
]);

// ── 응답 정규화 ──────────────────────────────────────────────

function normalizePositions(raw) {
  const rows = raw?.realtimePositionList || [];
  return rows.map((r) => ({
    trainNo: r.trainNo,
    lineName: r.subwayNm,          // 위치정보 API는 subwayNm이 정상적으로 옴 (예: "2호선")
    statnNm: r.statnNm,            // 현재 위치한(또는 직전) 역명
    updnLine: r.updnLine,          // "0"/"1" — 노선마다 상행/하행 또는 내선/외선 의미
    trainSttus: r.trainSttus,      // 0 진입, 1 도착, 2 출발, 3 전역출발
    directAt: r.directAt,          // 급행 여부
    lstcarAt: r.lstcarAt,          // 막차 여부
    recptnDt: r.recptnDt,
  }));
}

function normalizeArrivals(raw) {
  const rows = raw?.realtimeArrivalList || [];
  return rows.map((r) => {
    const lineName = SUBWAY_ID_TO_LINE[Number(r.subwayId)] ?? r.subwayId;
    const stopsAway = parseStopsAway(r.arvlCd, r.arvlMsg2);
    const eta = parseEtaSeconds(r.barvlDt, r.arvlMsg2, stopsAway);
    return {
      lineName,
      trainLineNm: r.trainLineNm,      // 예: "성수행 - 역삼방면"
      arvlMsg2: r.arvlMsg2,            // 예: "전역 도착", "[3]번째 전역 (청계산입구)", "7분 후"
      arvlMsg3: r.arvlMsg3,
      bstatnNm: r.bstatnNm,             // 종착역
      etaSeconds: eta.seconds,          // 도착예정 초 (barvlDt가 0으로 죽어있으면 메시지 또는 정거장수로 보정)
      etaEstimated: eta.estimated,      // true면 실측 시간이 아니라 정거장수 기반 추정치
      arvlCd: r.arvlCd,
      stopsAway,                        // 몇 정거장 전인지 (숫자 또는 null=알 수 없음, 시간만 제공)
      updnLine: r.updnLine,             // "상행"/"하행"/"내선"/"외선"
      btrainSttus: r.btrainSttus,       // 일반/급행
      btrainNo: r.btrainNo,
    };
  });
}

/** arvlCd(0진입~4전전역출발, 99=그외)와 arvlMsg2 원문으로 "몇 정거장 전"을 추정 */
function parseStopsAway(arvlCd, arvlMsg2) {
  const bracketMatch = arvlMsg2?.match(/\[(\d+)\]\s*번째\s*전역/);
  if (bracketMatch) return Number(bracketMatch[1]);

  switch (String(arvlCd)) {
    case "0": // 진입
    case "1": // 도착
      return 0;
    case "2": // 조회역에서 막 출발함
      return 0;
    case "3": // 전역출발 (목적역 1개 전 역에서 출발)
      return 1;
    case "4": // 전전역출발 (목적역 2개 전 역에서 출발)
      return 2;
    default:
      break;
  }

  if (arvlMsg2?.includes("전전역")) return 2;
  if (arvlMsg2?.includes("전역")) return 1;
  if (arvlMsg2?.includes("진입") || arvlMsg2?.includes("도착")) return 0;

  return null; // "7분 후"처럼 정거장 수 정보가 없는 먼 열차
}

// 역 사이 평균 소요시간(초). 실측 도착 초가 전혀 없는 "N번째 전역" 열차의 도착시각을
// 추정하는 용도로만 쓴다 (서울 지하철 평균 역간 소요시간 통념치 ≈ 2분 30초).
const AVG_SECONDS_PER_STATION = 150;

/**
 * barvlDt(도착예정 초)는 실 데이터에서 근접 열차뿐 아니라 "[N]번째 전역"처럼 몇 정거장
 * 남은 열차도 종종 "0"으로 죽어서 오는 경우가 있다(공공 API 자체의 한계 — barvlDt 필드가
 * 근접 열차용으로만 채워지고, 먼 열차는 arvlMsg2 텍스트나 정거장수로만 표현됨).
 * 우선순위: ① barvlDt가 양수면 그대로 신뢰 → ② arvlMsg2의 "N분 후" 텍스트에서 재추출 →
 * ③ 그것도 없으면 stopsAway(정거장수) x 평균 역간 소요시간으로 추정(estimated=true로 표시).
 */
function parseEtaSeconds(barvlDt, arvlMsg2, stopsAway) {
  const dt = Number(barvlDt ?? 0);
  if (dt > 0) return { seconds: dt, estimated: false };

  const m = arvlMsg2?.match(/(\d+)\s*분(?:\s*(\d+)\s*초)?\s*후/);
  if (m) return { seconds: Number(m[1]) * 60 + Number(m[2] || 0), estimated: false };

  if (stopsAway != null && stopsAway > 0) {
    return { seconds: stopsAway * AVG_SECONDS_PER_STATION, estimated: true };
  }

  return { seconds: dt, estimated: false }; // 진입/도착 등 실제로 0이 맞는 경우
}
