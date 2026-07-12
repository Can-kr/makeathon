/**
 * 1회성 데이터 생성 스크립트.
 * 서울교통공사_지하철혼잡도정보(odcloud) 데이터셋의 "역번호"가 각 노선 안에서
 * 완전히 순차적이라는 점을 이용해, 손으로 입력하지 않고 1~8호선 본선 역 순서를
 * 프로그램적으로 추출한다.
 *
 * 실행: node scripts/generate-lines.mjs
 * 결과: src/data/lines.generated.json
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

const SERVICE_KEY =
  process.env.SEOUL_CONGESTION_API_KEY ||
  "02378de426b9169ce5f1234a16dcc4c82cc47022f5ab712771a5386160e1aedd";

const UDDI = "uddi:93f3aca2-a46a-4e30-b797-aa1870dbfa2a";
const URL = `https://api.odcloud.kr/api/15071311/v1/${UDDI}?page=1&perPage=2000&serviceKey=${SERVICE_KEY}`;

// 각 노선의 "본선" 역번호 상한. 이 값을 넘는 역번호는 지선(분기)으로 간주해 제외한다.
// (2호선: 201~243이 본선 순환, 244 이상은 성수/신정 지선 및 부가코드)
const MAIN_LINE_MAX = {
  "2호선": 243,
};

function main() {
  return fetch(URL)
    .then((res) => res.json())
    .then((json) => {
      const rows = json.data;
      const byLine = new Map();

      for (const row of rows) {
        const line = row["호선"];
        const dir = row["상하구분"];
        const stanNo = Number(row["역번호"]);
        const name = row["출발역"];

        // 방향은 노선당 하나만 채택 (역번호 순서는 방향에 무관하게 동일 역=동일 역번호)
        const preferredDir = { "2호선": "내선" }[line] ?? (dir === "상선" ? "상선" : dir);
        if (dir !== preferredDir && !(line === "2호선" && dir === "내선")) continue;
        if (line === "2호선" && dir !== "내선") continue;
        if (line !== "2호선" && dir !== "상선") continue;

        const max = MAIN_LINE_MAX[line];
        if (max && stanNo > max) continue;

        if (!byLine.has(line)) byLine.set(line, new Map());
        byLine.get(line).set(stanNo, name);
      }

      const result = {};
      for (const [line, stationMap] of byLine.entries()) {
        const ordered = [...stationMap.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, name]) => name);
        result[line] = ordered;
      }

      const outPath = join(__dirname, "..", "src", "data", "lines.generated.json");
      writeFileSync(outPath, JSON.stringify(result, null, 2), "utf-8");

      console.log("생성 완료:", outPath);
      for (const [line, stations] of Object.entries(result)) {
        console.log(`  ${line}: ${stations.length}개 역`);
      }
    });
}

main().catch((err) => {
  console.error("실패:", err);
  process.exit(1);
});
