/**
 * 혼잡도(%) → 4단계 등급.
 * 기준(사용자 지정): 0~44 여유 · 45~64 약간 혼잡 · 65~85 혼잡 · 86~ 매우 혼잡
 */
export const CONGESTION_TIERS = [
  { key: "spare", label: "여유", max: 45, color: "#3DBE7A" },
  { key: "moderate", label: "약간 혼잡", max: 65, color: "#E8B339" },
  { key: "busy", label: "혼잡", max: 86, color: "#E8752F" },
  { key: "packed", label: "매우 혼잡", max: Infinity, color: "#D8394C" },
];

export function classifyCongestion(percent) {
  if (percent == null || Number.isNaN(percent)) return null;
  return CONGESTION_TIERS.find((t) => percent < t.max) || CONGESTION_TIERS[CONGESTION_TIERS.length - 1];
}

/** 도착예정(초 후) → 그 시점의 ISO 문자열. 30분 슬롯 매칭은 서버(proxy)가 담당한다. */
export function etaToIso(secondsFromNow, base = new Date()) {
  return new Date(base.getTime() + secondsFromNow * 1000).toISOString();
}
