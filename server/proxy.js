/**
 * 아주 작은 프록시 서버.
 * 역할: (1) API 키를 서버에만 보관, (2) 공공 API의 CORS/HTTP-Mixed-Content 문제를 대신 해결,
 *       (3) 혼잡도 전체 데이터셋(분기 파일, 1671행)을 메모리에 캐싱해 매 요청마다 재호출하지 않음.
 * React 앱은 절대 공공 API를 직접 호출하지 않고, 항상 이 서버(/api/...)로만 요청합니다.
 *
 * 실행: node proxy.js  (또는 npm start)
 */
const dotenv = require('dotenv');
const pathModule = require('path');
// Load server/.env explicitly (so proxy works regardless of process cwd)
dotenv.config({ path: pathModule.join(__dirname, '.env') });
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 8787;

app.use(cors({ origin: process.env.CLIENT_ORIGIN || "*" }));

const SUBWAY_KEY_FROM_ENV = process.env.SEOUL_SUBWAY_API_KEY;
const CONGESTION_KEY = process.env.SEOUL_CONGESTION_API_KEY;

function loadKeysFromEnv() {
  // 지원: SEOUL_SUBWAY_API_KEYS (콤마 구분), 또는 SEOUL_SUBWAY_API_KEY 단일
  const list = [];
  const envList = process.env.SEOUL_SUBWAY_API_KEYS;
  if (envList) {
    envList.split(",").forEach((s) => {
      const t = s.trim();
      if (t) list.push(t);
    });
  }
  const single = process.env.SEOUL_SUBWAY_API_KEY;
  if (single) list.push(single);
  return list;
}

const ENV_KEYS = loadKeysFromEnv();

// 예비 키들 (1차 키가 일일 한도 소진되면 순서대로 다음 키로 자동 전환)
// 실제 값은 server/.env에 보관(git에 커밋되지 않음). server/.env.example 참고.
const POSITION_FALLBACK_2 = process.env.SEOUL_SUBWAY_POSITION_FALLBACK_2 || ""; // 실시간 열차정보 키 코드#2
const POSITION_FALLBACK_3 = process.env.SEOUL_SUBWAY_POSITION_FALLBACK_3 || ""; // 실시간 열차정보 키 코드#3
const ARRIVAL_FALLBACK_2 = process.env.SEOUL_SUBWAY_ARRIVAL_FALLBACK_2 || ""; // 실시간 도착정보 키 코드#2
const ARRIVAL_FALLBACK_3 = process.env.SEOUL_SUBWAY_ARRIVAL_FALLBACK_3 || ""; // 실시간 도착정보 키 코드#3

// 베이스 키 리스트 (env 키들, 순서 유지)
function buildBaseKeys() {
  const seen = new Set();
  const out = [];
  for (const k of ENV_KEYS) {
    if (!k) continue;
    const s = String(k);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}
const BASE_KEYS = buildBaseKeys();


// ─────────────────────────────────────────────────────────────
// 아래 URL들은 실제로 curl로 라이브 호출해 응답을 확인한 값입니다.
// ─────────────────────────────────────────────────────────────
const ENDPOINTS = {
  // 실시간 열차 위치정보 (전체 노선의 모든 열차) — 노선명 예: "2호선"
  realtimePosition: (lineName, key) =>
    `http://swopenapi.seoul.go.kr/api/subway/${key}/json/realtimePosition/0/100/${encodeURIComponent(
      lineName
    )}`,

  // 실시간 도착정보 (특정 역을 통과하는 열차들의 도착예정) — 역명 예: "강남"
  realtimeArrival: (stationName, key) =>
    `http://swopenapi.seoul.go.kr/api/subway/${key}/json/realtimeStationArrival/0/100/${encodeURIComponent(
      stationName
    )}`,

  // 서울교통공사_지하철혼잡도정보 (공공데이터포털 파일데이터 개방표준 API, odcloud)
  // 요일구분 x 30분단위 x 호선 x 역 x 상하구분 평균 혼잡도(%). 분기 단위 갱신 파일이라 캐싱한다.
  congestionAll: () =>
    `https://api.odcloud.kr/api/15071311/v1/uddi:93f3aca2-a46a-4e30-b797-aa1870dbfa2a?page=1&perPage=2000&serviceKey=${CONGESTION_KEY}`,
};

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // 일부 API가 JSON 요청에도 XML을 줄 수 있어 원문을 그대로 전달
    return { raw: text };
  }
}

// ── 서울시 열차 API(위치/도착정보)는 계정당 일일 호출 1000건 한도가 있다.
// 여러 키를 시도해서 한 키가 소진되면 다음 키로 자동 전환한다. 한 번 소진/무효로 판명된 키는
// 이 프로세스가 떠 있는 동안(=자정 리셋 전까지) 다시 두드리지 않고 바로 건너뛴다 — 안 그러면
// 요청마다 죽은 키에 매번 호출을 낭비하게 된다.
const deadKeys = new Set();

function isQuotaError(data) {
  return Boolean(data) && (data.code === "ERROR-337" || /호출건수|호출 ?한도/.test(data.message || ""));
}

function isInvalidKeyError(data) {
  if (!data) return false;
  // examples: { status:500, code: 'INFO-100', message: '인증키가 유효하지 않습니다.' }
  if (typeof data.code === 'string' && /^INFO-\d+/.test(data.code)) return true;
  if (typeof data.message === 'string' && /인증키|인증 키|인증.+유효|유효하지/.test(data.message)) return true;
  // sometimes API may return text/html or other raw text containing 인증 관련 메시
  try {
    const s = JSON.stringify(data);
    if (/인증키|인증 키|인증.+유효|유효하지/.test(s)) return true;
  } catch (e) {}
  return false;
}

async function tryFetchWithKeyList(urlBuilder, keys, validate) {
  // 중복 제거 + 이미 죽은 것으로 확인된 키는 아예 시도 목록에서 제외
  const seen = new Set();
  const keyList = (keys || [])
    .filter(Boolean)
    .map((k) => String(k))
    .filter((k) => {
      if (seen.has(k) || deadKeys.has(k)) return false;
      seen.add(k);
      return true;
    });

  if (keyList.length === 0) {
    const err = new Error("일일 호출 한도 초과 (모든 키가 이미 소진된 것으로 확인됨)");
    err.quota = true;
    throw err;
  }

  // 상세 로그: 어떤 키들을 시도하는지
  console.log(`[proxy] tryFetchWithKeyList will try keys: ${keyList.map((k, i) => (i === 0 ? `${k}(1st)` : k)).join(', ')}`);

  for (const key of keyList) {
    try {
      console.log(`[proxy] trying key ${key} ...`);
      const url = typeof urlBuilder === "function" ? urlBuilder(key) : urlBuilder.replace("{KEY}", key);
      const data = await fetchJson(url);

      // 인증키가 유효하지 않음 => 이 키는 죽은 것으로 기록하고 다음 키 시도
      if (isInvalidKeyError(data)) {
        console.warn(`[proxy] key ${key} seems invalid (authentication error), marking dead, trying next key`);
        deadKeys.add(key);
        continue;
      }

      // 할당량 에러 => 이 키는 죽은 것으로 기록하고(자정까지) 다음 키 시도
      if (isQuotaError(data)) {
        console.warn(`[proxy] key ${key} quota exceeded, marking dead until restart, trying next key if available`);
        deadKeys.add(key);
        continue;
      }

      // optional validator per-endpoint: validate(data) should return true for acceptable response
      if (typeof validate === 'function') {
        try {
          const ok = validate(data);
          if (!ok) {
            console.warn(`[proxy] key ${key} returned response that failed validation, trying next key`);
            continue;
          }
        } catch (e) {
          console.warn(`[proxy] validator threw for key ${key}: ${String(e)}, trying next key`);
          continue;
        }
      }

      console.log(`[proxy] successful with key ${key}`);
      return { data, usedKey: key };
    } catch (err) {
      const msg = String(err || "");
      if (/upstream 429|upstream 403/.test(msg)) {
        console.warn(`[proxy] upstream ${msg} for key ${key}, trying next key if available`);
        continue;
      }
      // 기타 에러는 키 교체로 해결되지 않을 수 있으므로 바로 throw
      throw err;
    }
  }

  // 모든 키를 시도했지만 소진되었거나 실패함
  const err = new Error("일일 호출 한도 초과 (모든 키 소진 또는 업스트림 제한)");
  err.quota = true;
  throw err;
}


// ── 기기/탭이 몇 개든 실제 업스트림 호출은 "보고 있는 노선/역" 단위로만 나가게 하는 캐시 ──
// 클라이언트(SubwayDataContext)의 20초 무조작 정지는 탭 하나의 낭비를 막을 뿐, 사용자가
// 늘어나면 그만큼 프록시를 두드리는 문제는 그대로였다. 여기서 노선별/역별로 짧은 TTL 캐시 +
// in-flight 요청 공유를 둬서, 같은 노선/역을 보는 사람이 몇 명이든(기기가 몇 대든) 그 TTL
// 동안은 업스트림에 딱 한 번만 나가도록 한다 — 서버 기준 트래픽이 기기 수와 무관해진다.
const positionCache = new Map(); // lineName -> { payload, at }
const positionInFlight = new Map(); // lineName -> Promise
const POSITION_CACHE_TTL_MS = 25000; // 클라 폴링 간격(30초)보다 짧게 잡아 데이터 신선도 유지

const arrivalCache = new Map(); // stationName -> { payload, at }
const arrivalInFlight = new Map(); // stationName -> Promise
const ARRIVAL_CACHE_TTL_MS = 8000; // 클라 폴링 간격(10초)보다 짧게 잡아 데이터 신선도 유지

async function fetchPositionPayload(lineName) {
  // 1차(env) → 2차 → 3차 순서로 시도
  const keys = [...BASE_KEYS, POSITION_FALLBACK_2, POSITION_FALLBACK_3].filter(Boolean);
  const result = await tryFetchWithKeyList(
    (key) => ENDPOINTS.realtimePosition(lineName, key),
    keys,
    // validator for position: valid if not an error and includes expected fields or non-empty structure
    (data) => {
      if (!data) return false;
      if (typeof data.code === 'string' && /^INFO-|^ERROR-/.test(data.code)) return false;
      if (Array.isArray(data.realtimePosition) || Array.isArray(data.realtimePositionList)) return true;
      try {
        const keys = Object.keys(data);
        if (keys.length === 0) return false;
      } catch (e) {
        return false;
      }
      return true;
    }
  );

  // 혼잡도 정보를 각 열차/역 항목에 병합
  const payload = result.data || result;
  try {
    const list = payload.realtimePositionList || payload.realtimePosition || null;
    if (Array.isArray(list)) {
      for (const item of list) {
        const station = item.statnNm || item.stationName || null;
        const updn = item.updnLine || item.updn || null;
        const cong = station ? await getCongestionValue(lineName, station, updn) : { value: null };
        item.congestion = cong;
      }
    }
  } catch (e) {
    console.warn('[proxy] failed to attach congestion to position payload:', String(e));
  }
  return payload;
}

async function getPositionPayloadCached(lineName) {
  const cached = positionCache.get(lineName);
  if (cached && Date.now() - cached.at < POSITION_CACHE_TTL_MS) return cached.payload;
  if (positionInFlight.has(lineName)) return positionInFlight.get(lineName);
  const p = fetchPositionPayload(lineName)
    .then((payload) => {
      positionCache.set(lineName, { payload, at: Date.now() });
      return payload;
    })
    .finally(() => positionInFlight.delete(lineName));
  positionInFlight.set(lineName, p);
  return p;
}

// ── 노선 전체 열차 위치 ──────────────────────────────────────
app.get("/api/position/:lineName", async (req, res) => {
  try {
    const payload = await getPositionPayloadCached(req.params.lineName);
    res.json(payload);
  } catch (err) {
    if (err.quota) {
      res.status(429).json({ error: "quota_exceeded", detail: "서울시 열차 API 일일 호출 한도(모든 키 소진 또는 쿨다운 중)" });
    } else {
      res.status(502).json({ error: "realtimePosition upstream 실패", detail: String(err) });
    }
  }
});

async function fetchArrivalPayload(stationName) {
  // 1차(env) → 2차 → 3차 순서로 시도
  const keys = [...BASE_KEYS, ARRIVAL_FALLBACK_2, ARRIVAL_FALLBACK_3].filter(Boolean);
  const result = await tryFetchWithKeyList(
    (key) => ENDPOINTS.realtimeArrival(stationName, key),
    keys,
    // validator for arrival: accept if structure looks like arrival payload or non-empty object
    (data) => {
      if (!data) return false;
      if (typeof data.code === 'string' && /^INFO-|^ERROR-/.test(data.code)) return false;
      if (Array.isArray(data.realtimeArrival) || Array.isArray(data.realtimeArrivalList)) return true;
      try {
        const keys = Object.keys(data);
        if (keys.length === 0) return false;
      } catch (e) {
        return false;
      }
      return true;
    }
  );

  // 혼잡도 정보를 각 도착 항목에 병합
  const payload = result.data || result;
  try {
    const list = payload.realtimeArrivalList || payload.realtimeArrival || null;
    if (Array.isArray(list)) {
      for (const item of list) {
        const station = stationName || item.statnNm || null;
        const lineName = item.subwayNm || item.trainLineNm || item.trnLineNm || null;
        const updn = item.updnLine || item.updn || null;
        const cong = lineName && station ? await getCongestionValue(lineName, station, updn) : { value: null };
        item.congestion = cong;
      }
    }
  } catch (e) {
    console.warn('[proxy] failed to attach congestion to arrival payload:', String(e));
  }
  return payload;
}

async function getArrivalPayloadCached(stationName) {
  const cached = arrivalCache.get(stationName);
  if (cached && Date.now() - cached.at < ARRIVAL_CACHE_TTL_MS) return cached.payload;
  if (arrivalInFlight.has(stationName)) return arrivalInFlight.get(stationName);
  const p = fetchArrivalPayload(stationName)
    .then((payload) => {
      arrivalCache.set(stationName, { payload, at: Date.now() });
      return payload;
    })
    .finally(() => arrivalInFlight.delete(stationName));
  arrivalInFlight.set(stationName, p);
  return p;
}

// ── 특정 역 도착정보 ─────────────────────────────────────────
app.get("/api/arrival/:stationName", async (req, res) => {
  try {
    const payload = await getArrivalPayloadCached(req.params.stationName);
    res.json(payload);
  } catch (err) {
    if (err.quota) {
      res.status(429).json({ error: "quota_exceeded", detail: "서울시 열차 API 일일 호출 한도(모든 키 소진 또는 쿨다운 중)" });
    } else {
      res.status(502).json({ error: "realtimeArrival upstream 실패", detail: String(err) });
    }
  }
});

// ── 혼잡도: 전체 데이터셋 메모리 캐시 ────────────────────────
let congestionCache = null; // rows: [{요일구분, 호선, 역번호, 출발역, 상하구분, "5시30분":..., ...}]
let congestionCacheAt = 0;
const CONGESTION_TTL_MS = 6 * 60 * 60 * 1000; // 분기 파일이라 6시간마다만 갱신

async function loadCongestionCache() {
  const now = Date.now();
  if (congestionCache && now - congestionCacheAt < CONGESTION_TTL_MS) return congestionCache;
  const json = await fetchJson(ENDPOINTS.congestionAll());
  congestionCache = Array.isArray(json.data) ? json.data : [];
  congestionCacheAt = now;
  console.log(`[proxy] 혼잡도 캐시 갱신: ${congestionCache.length}행`);
  return congestionCache;
}

function dayTypeLabel(date) {
  const d = date.getDay();
  if (d === 0) return "일요일";
  if (d === 6) return "토요일";
  return "평일";
}

// 30분 슬롯 → 실제 데이터 컬럼명. 새벽 1~4시대는 컬럼 자체가 없음(미운행) → null.
function slotToColumnLabel(date) {
  const h = date.getHours();
  const m = date.getMinutes();
  const half = m >= 30 ? "30" : "00";
  if (h >= 1 && h <= 4) return null;
  if (h === 5 && half === "00") return "5시30분"; // 첫차 이전 → 가장 이른 가용 슬롯으로 근사
  const hourLabel = h === 0 ? "00" : String(h);
  return `${hourLabel}시${half}분`;
}

// 도착정보 API의 updnLine 문자열 → 혼잡도 데이터의 상하구분 문자열
const UPDN_TO_DIRECTION = {
  상행: "상선",
  하행: "하선",
  내선: "내선",
  외선: "외선",
};

// 혼잡도 조회 헬퍼: 특정 노선/역/상하구분에 대해 캐시된 혼잡도 값을 반환
async function getCongestionValue(line, station, updown, targetDate) {
  try {
    const rows = await loadCongestionCache();
    const target = targetDate ? new Date(targetDate) : new Date();
    const slotLabel = slotToColumnLabel(target);
    if (!slotLabel) return { value: null, slotLabel: null, reason: '야간 미운행 시간대' };
    const direction = UPDN_TO_DIRECTION[updown] || updown || null;
    const dt = dayTypeLabel(target);
    const row = rows.find(
      (r) => r['호선'] === line && r['출발역'] === station && (direction ? r['상하구분'] === direction : true) && r['요일구분'] === dt
    );
    if (!row) return { value: null, slotLabel, reason: '해당 노선/역의 혼잡도 통계 없음' };
    const raw = row[slotLabel];
    const value = raw != null ? Number(raw) : null;
    return { value: Number.isFinite(value) ? value : null, slotLabel };
  } catch (e) {
    return { value: null, slotLabel: null, reason: String(e) };
  }
}

app.get("/api/congestion", async (req, res) => {
  const { line, station, updown, targetIso } = req.query;
  try {
    const rows = await loadCongestionCache();
    const target = targetIso ? new Date(targetIso) : new Date();
    const slotLabel = slotToColumnLabel(target);
    const direction = UPDN_TO_DIRECTION[updown] || updown;
    const dt = dayTypeLabel(target);

    if (!slotLabel) {
      return res.json({ value: null, slotLabel: null, reason: "야간 미운행 시간대" });
    }

    const row = rows.find(
      (r) => r["호선"] === line && r["출발역"] === station && r["상하구분"] === direction && r["요일구분"] === dt
    );
    if (!row) {
      return res.json({ value: null, slotLabel, reason: "해당 노선/역의 혼잡도 통계 없음" });
    }
    const raw = row[slotLabel];
    const value = raw != null ? Number(raw) : null;
    res.json({ value: Number.isFinite(value) ? value : null, slotLabel });
  } catch (err) {
    res.status(502).json({ error: "congestion upstream 실패", detail: String(err) });
  }
});

app.listen(PORT, () => {
  console.log(`[proxy] listening on http://localhost:${PORT}`);
  console.log(`[proxy] BASE_KEYS: ${JSON.stringify(BASE_KEYS)}, CONGESTION_KEY set: ${Boolean(CONGESTION_KEY)}`);
  loadCongestionCache().catch((err) => console.error("[proxy] 혼잡도 초기 캐시 실패:", String(err)));
});
