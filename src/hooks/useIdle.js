import { useEffect, useRef, useState } from "react";

// 사용자 조작으로 간주하는 이벤트들. passive 리스너라 스크롤 성능에 영향 없음.
const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "wheel", "scroll"];

/**
 * thresholdMs 동안 사용자 조작(마우스/키보드/터치/스크롤)이 없거나, 탭이 백그라운드로
 * 전환되면 idle=true를 반환한다. API 폴링을 "실제로 화면을 보고 있을 때만" 하도록
 * SubwayDataContext에서 이 값으로 게이팅한다(무조작 상태로 방치돼 API 일일 한도가
 * 새는 것을 막기 위함).
 */
export function useIdle(thresholdMs) {
  const [idle, setIdle] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => {
    function scheduleIdle() {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setIdle(true), thresholdMs);
    }

    function markActive() {
      setIdle(false);
      if (document.visibilityState === "visible") {
        scheduleIdle();
      } else if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === "hidden") {
        // 탭이 백그라운드면 즉시 idle 처리(20초를 기다리지 않음)
        setIdle(true);
        if (timerRef.current) clearTimeout(timerRef.current);
      } else {
        markActive();
      }
    }

    ACTIVITY_EVENTS.forEach((ev) => window.addEventListener(ev, markActive, { passive: true }));
    document.addEventListener("visibilitychange", onVisibilityChange);
    markActive(); // 마운트 시 타이머 시작

    return () => {
      ACTIVITY_EVENTS.forEach((ev) => window.removeEventListener(ev, markActive));
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [thresholdMs]);

  return idle;
}
