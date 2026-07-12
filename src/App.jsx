import { useState } from "react";
import LineMapView from "./components/LineMapView";
import StationView from "./components/StationView";
import { SubwayDataProvider } from "./context/SubwayDataContext";
import "./App.css";

const MODES = [
  { key: "map", label: "① 실시간 노선도" },
  { key: "station", label: "② 역별 정보 · 혼잡도" },
];

export default function App() {
  const [mode, setMode] = useState("map");
  const [focusStation, setFocusStation] = useState(null);
  const [focusLine, setFocusLine] = useState(null);

  function handleSelectStation(name, lineName) {
    setFocusStation(name);
    setFocusLine(lineName);
    setMode("station");
  }

  return (
    <SubwayDataProvider>
      <div className="app-shell">
        <header className="app-header">
          <h1>서울도시철도 지하철 실시간 현황판</h1>
          <nav className="mode-menu">
            {MODES.map((m) => (
              <button
                key={m.key}
                className={mode === m.key ? "active" : ""}
                onClick={() => setMode(m.key)}
              >
                {m.label}
              </button>
            ))}
          </nav>
        </header>

        <main className="app-main">
          {mode === "map" && <LineMapView onSelectStation={handleSelectStation} />}
          {mode === "station" && <StationView initialStation={focusStation} initialLine={focusLine} />}
        </main>
      </div>
    </SubwayDataProvider>
  );
}
