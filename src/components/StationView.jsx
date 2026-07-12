import { useEffect, useMemo, useState } from "react";
import { LINE_NAMES, LINE_COLORS, allStationsOfLine } from "../data/lines";
import { fetchCongestion, MANAGED_LINES, CONGESTION_COVERED_LINES } from "../api/subwayApi";
import { classifyCongestion, etaToIso } from "../utils/congestion";
import { useSubwayData } from "../context/SubwayDataContext";

const TRAINS_PER_GROUP = 3;

const SELECTABLE_LINES = LINE_NAMES.filter((name) => MANAGED_LINES.has(name));

export default function StationView({ initialStation, initialLine }) {
  const { arrivalsByStation, arrivalStatus: status, idle, setActiveStation } = useSubwayData();
  const [selectedLine, setSelectedLine] = useState(initialLine || SELECTABLE_LINES[0]);
  const lineStations = useMemo(() => allStationsOfLine(selectedLine), [selectedLine]);
  const [station, setStation] = useState(initialStation || lineStations[0]);
  const [congestionByKey, setCongestionByKey] = useState({});

  const cached = arrivalsByStation[station];
  const arrivals = cached?.arrivals ?? [];
  const uncoveredOnly = cached?.uncoveredOnly ?? false;

  useEffect(() => {
    if (initialLine) setSelectedLine(initialLine);
    if (initialStation) setStation(initialStation);
  }, [initialStation, initialLine]);

  // 지금 보고 있는 역을 컨텍스트에 등록 → 그 역만 10초마다 갱신된다. 최근에 이미 본 역으로
  // 돌아오면(10초 이내) 캐시를 그대로 쓰고 새로 요청하지 않는다.
  useEffect(() => {
    setActiveStation(station);
  }, [station, setActiveStation]);

  function handleLineChange(name) {
    setSelectedLine(name);
    const stations = allStationsOfLine(name);
    if (!stations.includes(station)) setStation(stations[0]);
  }

  useEffect(() => {
    let cancelled = false;
    const list = cached?.arrivals ?? [];
    if (list.length === 0) {
      setCongestionByKey({});
      return;
    }

    async function loadCongestion() {
      const grouped = groupByLineAndDirection(list);
      const visibleTrains = Object.values(grouped).flatMap((trains) =>
        trains.slice(0, TRAINS_PER_GROUP).map((t, i) => [t, i])
      );

      const results = await Promise.all(
        visibleTrains.map(async ([t, i]) => {
          const key = trainKey(t, i);
          if (!CONGESTION_COVERED_LINES.has(t.lineName)) {
            return [key, { value: null, reason: "이 노선은 통계 미제공" }];
          }
          try {
            const r = await fetchCongestion({
              line: t.lineName,
              station,
              updown: t.updnLine,
              targetIso: etaToIso(t.etaSeconds),
            });
            return [key, r];
          } catch {
            return [key, { value: null, reason: "조회 실패" }];
          }
        })
      );
      if (!cancelled) setCongestionByKey(Object.fromEntries(results));
    }

    loadCongestion();
    return () => {
      cancelled = true;
    };
  }, [station, cached]);

  const grouped = useMemo(() => groupByLineAndDirection(arrivals), [arrivals]);
  const hasCache = station in arrivalsByStation;

  return (
    <div className="station-view">
      <div className="line-picker">
        {SELECTABLE_LINES.map((name) => (
          <button
            key={name}
            className={`line-chip ${name === selectedLine ? "active" : ""}`}
            style={{ "--chip-color": LINE_COLORS[name] }}
            onClick={() => handleLineChange(name)}
          >
            {name}
          </button>
        ))}
      </div>

      <div className="station-picker">
        <label htmlFor="station-select">역 선택 ({selectedLine})</label>
        <select
          id="station-select"
          value={station}
          onChange={(e) => setStation(e.target.value)}
        >
          {lineStations.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </select>
        <span className={`status-dot ${status}`} />
      </div>

      {status === "quota" && (
        <p className="quota-banner">
          ⚠ 서울시 열차 API 일일 호출 한도(1000건)를 초과해 도착정보를 새로 받아올 수 없습니다. 자정 이후
          초기화됩니다.
        </p>
      )}

      {!hasCache && status === "loading" && (
        <p className="empty">도착정보를 불러오는 중…</p>
      )}

      {idle && (
        <p className="empty">⏸ 20초간 조작이 없어 갱신을 잠시 멈췄습니다(움직이면 재개)</p>
      )}

      {Object.entries(grouped).map(([groupKey, trains]) => {
        const [lineName, updnLine] = groupKey.split("|");
        return (
          <section key={groupKey} className="line-arrivals">
            <h3>
              <span className="line-dot" style={{ background: LINE_COLORS[lineName] }} />
              {lineName} <span className="direction-badge">{updnLine}</span>
            </h3>
            <div className="train-cards">
              {trains.slice(0, TRAINS_PER_GROUP).map((t, i) => {
                const key = trainKey(t, i);
                const cong = congestionByKey[key];
                const tier = classifyCongestion(cong?.value);
                return (
                  <article key={key} className="train-card">
                    <div className="eta">
                      <span className="eta-number">{t.etaEstimated ? "≈" : ""}{formatEta(t.etaSeconds)}</span>
                      <span className="eta-unit">분 후</span>
                    </div>
                    <div className="stops-away">{stopsAwayText(t)}</div>
                    <div className="destination">{t.bstatnNm ? `${t.bstatnNm}행` : t.trainLineNm}</div>
                    {tier ? (
                      <span className="congestion-badge" style={{ background: tier.color }}>
                        {tier.label} {cong.value != null ? `(${Math.round(cong.value)}%)` : ""}
                      </span>
                    ) : (
                      <span className="congestion-badge unknown">
                        {cong?.reason || "혼잡도 정보 없음"}
                      </span>
                    )}
                  </article>
                );
              })}
              {trains.length === 0 && <p className="empty">접근 중인 열차 정보가 없습니다.</p>}
            </div>
          </section>
        );
      })}

      {arrivals.length === 0 && hasCache && status === "ok" && uncoveredOnly && (
        <p className="empty warn">
          ⚠ 공공 API가 이 역에 대해 1~9호선 실시간 도착정보를 아예 제공하지 않습니다 (경의중앙선 등 다른
          노선 데이터만 존재 — 원본 API 자체의 한계이며, 저희 쪽에서 숨긴 것이 아닙니다).
        </p>
      )}
      {arrivals.length === 0 && hasCache && status === "ok" && !uncoveredOnly && (
        <p className="empty">이 역을 지나는 열차 도착 정보가 없습니다.</p>
      )}

      <p className="disclaimer">
        ※ 혼잡도는 열차 개별 실측값이 아니라, 해당 역·노선·방향·요일·30분 시간대의 통계 평균(서울교통공사
        지하철혼잡도정보, 분기 단위 갱신 — 원본 데이터셋 자체가 30분 단위로만 제공되어 그보다 세분화할 수
        없습니다)입니다. 각 열차의 도착 예정 시각이 속한 30분대 평균값을 근사치로 보여줍니다.
        <br />
        ※ "≈" 표시가 붙은 도착시간은 공공 API가 해당 열차의 초단위 도착예정시간을 제공하지 않아, 정거장
        수 × 역간 평균 소요시간(2분 30초)으로 추정한 값입니다. 1~9호선 외 노선(신분당선·경의중앙선 등)은
        이 앱의 데이터 범위 밖이라 목록에 표시하지 않습니다. 9호선은 혼잡도 통계 데이터셋 자체에 없어
        "이 노선은 통계 미제공"으로 표시됩니다.
        <br />
        ※ 도착정보는 지금 보고 있는 역만 10초마다 갱신됩니다. 서울시 API가 계정당 하루 1000건 한도라
        관리 대상 역(400개 가까이) 전부를 동시에 10초마다 받아오는 건 불가능해서(계산상 몇십 초 만에
        한도 소진), 최근 10초 안에 이미 봤던 역으로 돌아오면 새로 요청하지 않고 캐시를 그대로 보여주는
        방식으로 절충했습니다. 처음 보는 역은 전환 시 1회 호출이 발생합니다.
        <br />
        ※ 10초 간격이라도 탭을 계속 열어두면 3시간 안에 하루 한도(1000건)를 넘길 수 있어서, 20초 동안
        마우스/키보드/터치 조작이 없거나 탭이 백그라운드로 가면 갱신을 자동으로 멈춥니다. 다시 조작하면
        즉시 재개됩니다.
      </p>
    </div>
  );
}

function trainKey(t, i) {
  return `${t.lineName}|${t.updnLine}|${i}`;
}

function groupByLineAndDirection(arrivals) {
  return arrivals
    .slice()
    .sort((a, b) => a.etaSeconds - b.etaSeconds)
    .reduce((acc, a) => {
      const key = `${a.lineName}|${a.updnLine}`;
      (acc[key] = acc[key] || []).push(a);
      return acc;
    }, {});
}

function stopsAwayText(t) {
  if (t.stopsAway === 0) return "현재역 진입/도착";
  if (t.stopsAway != null) return `${t.stopsAway}정거장 전`;
  return t.arvlMsg2 || "운행 중";
}

function formatEta(seconds) {
  return Math.max(0, Math.round(seconds / 60));
}
