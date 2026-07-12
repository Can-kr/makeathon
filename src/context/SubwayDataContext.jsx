import { createContext, useContext, useEffect, useRef, useState } from "react";
import { findLineSegments } from "../data/lines";
import { fetchLinePositions, fetchStationArrivals } from "../api/subwayApi";
import { useIdle } from "../hooks/useIdle";

const ARRIVAL_POLL_MS = 10000; // 역별 정보(모드 2): 지금 보고 있는 역만
const POSITION_POLL_MS = 30000; // 노선도(모드 1): 지금 보고 있는 노선만, 노선당 최소 30초 간격
const IDLE_MS = 20000; // 이 시간 동안 조작 없으면(또는 탭이 백그라운드면) 폴링을 멈춘다

/**
 * 관리 중인 역이 서울 도심 232개+코레일 확장 구간까지 400개에 가깝고, 노선도 9개 노선인데,
 * 서울시 열차 API는 계정당 일일 1000건 한도다. "전 역/전 노선을 계속" 받아오는 건 산수상
 * 불가능하다. 그래서 두 모드 모두 "지금 실제로 보고 있는 대상"만 불러온다:
 *   - 모드 1(노선도): 지금 선택된 노선(activeLine)만, 노선별로 최소 30초 간격을 두고 갱신.
 *   - 모드 2(역별 정보): 지금 선택된 역(activeStation)만, 역별로 최소 10초 간격을 두고 갱신.
 * 최근에 이미 받아온 대상으로 다시 전환하면(간격 이내) 캐시를 그대로 쓰고 새로 요청하지 않는다.
 *
 * 그래도 10초/30초 간격 자체는 "탭을 계속 열어두면" 한도를 소진할 수 있다(10초 간격이면
 * 탭 하나만 3시간 가까이 방치해도 1000건 한도에 닿는다). 그래서 useIdle로 20초 동안 조작이
 * 없거나 탭이 백그라운드로 가면 두 폴링 모두 멈추고, 다시 조작하면 즉시 재개한다.
 */
const SubwayDataContext = createContext(null);

export function SubwayDataProvider({ children }) {
  const [trainsByLine, setTrainsByLine] = useState({});
  const [arrivalsByStation, setArrivalsByStation] = useState({});
  const [positionStatus, setPositionStatus] = useState("idle");
  const [arrivalStatus, setArrivalStatus] = useState("idle");
  const [activeLine, setActiveLine] = useState(null);
  const [activeStation, setActiveStation] = useState(null);
  const lineLastFetchedAt = useRef({}); // 노선명 -> timestamp
  const stationLastFetchedAt = useRef({}); // 역명 -> timestamp
  const lineInFlight = useRef(new Set());
  const arrivalInFlight = useRef(new Set());
  const idle = useIdle(IDLE_MS);

  // 노선 위치 (모드 1) — 지금 선택된 노선만, 노선당 최소 30초 간격
  useEffect(() => {
    if (!activeLine || idle) return; // 무조작 상태면 폴링 자체를 걸지 않는다
    let cancelled = false;

    async function load(force) {
      const last = lineLastFetchedAt.current[activeLine] || 0;
      if (!force && Date.now() - last < POSITION_POLL_MS) return; // 캐시가 아직 신선함 → 재요청 생략
      if (lineInFlight.current.has(activeLine)) return; // 중복 호출 방지(StrictMode 등)
      lineInFlight.current.add(activeLine);
      setPositionStatus((s) => (s === "ok" || s === "quota" ? s : "loading"));
      try {
        const raw = await fetchLinePositions(activeLine);
        if (cancelled) return;
        lineLastFetchedAt.current[activeLine] = Date.now();
        setTrainsByLine((prev) => ({ ...prev, [activeLine]: raw }));
        setPositionStatus("ok");
      } catch (err) {
        if (!cancelled) setPositionStatus(err?.quota ? "quota" : "error");
      } finally {
        lineInFlight.current.delete(activeLine);
      }
    }

    load(false); // 캐시 있으면 재사용, 없거나 30초 이상 지났으면 즉시 fetch
    const timer = setInterval(() => load(true), POSITION_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeLine, idle]);

  // 역 도착정보 (모드 2) — 지금 보고 있는 역만, 역당 최소 10초 간격
  useEffect(() => {
    if (!activeStation || idle) return; // 무조작 상태면 폴링 자체를 걸지 않는다
    let cancelled = false;

    async function load(force) {
      const last = stationLastFetchedAt.current[activeStation] || 0;
      if (!force && Date.now() - last < ARRIVAL_POLL_MS) return; // 캐시가 아직 신선함 → 재요청 생략
      if (arrivalInFlight.current.has(activeStation)) return; // 중복 호출 방지(StrictMode 등)
      arrivalInFlight.current.add(activeStation);
      setArrivalStatus((s) => (s === "ok" || s === "quota" ? s : "loading"));
      try {
        const data = await fetchStationArrivals(activeStation);
        if (cancelled) return;
        stationLastFetchedAt.current[activeStation] = Date.now();
        setArrivalsByStation((prev) => ({ ...prev, [activeStation]: data }));
        setArrivalStatus("ok");
      } catch (err) {
        if (!cancelled) setArrivalStatus(err?.quota ? "quota" : "error");
      } finally {
        arrivalInFlight.current.delete(activeStation);
      }
    }

    load(false); // 캐시 있으면 재사용, 없거나 오래됐으면 즉시 fetch
    const timer = setInterval(() => load(true), ARRIVAL_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeStation, idle]);

  return (
    <SubwayDataContext.Provider
      value={{
        trainsByLine,
        arrivalsByStation,
        positionStatus,
        arrivalStatus,
        positionPollMs: POSITION_POLL_MS,
        arrivalPollMs: ARRIVAL_POLL_MS,
        idle,
        setActiveLine,
        setActiveStation,
      }}
    >
      {children}
    </SubwayDataContext.Provider>
  );
}

export function useSubwayData() {
  const ctx = useContext(SubwayDataContext);
  if (!ctx) throw new Error("useSubwayData must be used within SubwayDataProvider");
  return ctx;
}

/** LineMapView용: raw position → segment 매핑 */
export function mapTrainsToSegments(raw, segments, progressByStatus) {
  return raw
    .map((r) => {
      for (const seg of segments) {
        const idx = seg.stations.indexOf(r.statnNm);
        if (idx !== -1) {
          return {
            segmentId: seg.id,
            trainNo: r.trainNo,
            stationIndex: idx,
            progress: progressByStatus[String(r.trainSttus)] ?? 0,
            express: r.directAt === "1",
            updnLine: r.updnLine,
          };
        }
      }
      return null;
    })
    .filter(Boolean);
}

export { findLineSegments };
