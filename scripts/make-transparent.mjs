// 체크보드 배경(투명 미리보기 패턴)이 픽셀에 그대로 구워진 PNG를 실제 알파 투명으로 바꾼다.
// 테두리에서 시작해 "체크보드처럼 보이는" 픽셀만 타고 들어가는 flood fill이라, 기차 본체(그림자
// 포함 채도/명도가 다름)나 헤드라이트 불빛(따뜻한 색조라 무채색 임계값에 안 걸림)은 안 건드린다.
import sharp from "sharp";

function isCheckerboardLike(r, g, b) {
  const min = Math.min(r, g, b);
  const max = Math.max(r, g, b);
  // 헤드라이트 불빛이 체크보드 위에 반투명하게 겹쳐진 구간은 살짝 노란빛으로 물들어 있어서
  // 순수 무채색 기준보다 허용폭을 넓힌다(그래도 차체의 파랗게 그림자진 회색과는 구분됨).
  return min > 165 && max - min < 40;
}

async function makeTransparent(inPath, outPath) {
  const img = sharp(inPath).ensureAlpha();
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels: c } = info;
  const visited = new Uint8Array(w * h);
  const stack = [];

  for (let x = 0; x < w; x++) {
    stack.push([x, 0], [x, h - 1]);
  }
  for (let y = 0; y < h; y++) {
    stack.push([0, y], [w - 1, y]);
  }

  while (stack.length) {
    const [x, y] = stack.pop();
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const idx = y * w + x;
    if (visited[idx]) continue;
    const i = idx * c;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (!isCheckerboardLike(r, g, b)) continue;
    visited[idx] = 1;
    data[i + 3] = 0; // alpha = 0
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }

  await sharp(data, { raw: { width: w, height: h, channels: c } }).png().toFile(outPath);
  const removed = visited.reduce((a, v) => a + v, 0);
  console.log(`${inPath} -> ${outPath}: ${removed}/${w * h}px made transparent`);
}

// 원본(체크보드 배경 그대로인 소스)은 public/에 두지 않는다 — 빌드 시 그대로 배포되는 폴더라
// 실제로 안 쓰는 원본까지 같이 나가면 낭비라서 scripts/train-icon-sources/에만 보관한다.
const jobs = [
  ["scripts/train-icon-sources/t1.png", "public/train-right.png"],
  ["scripts/train-icon-sources/t2.png", "public/train-left.png"],
  ["scripts/train-icon-sources/t3.png", "public/train-up.png"],
  ["scripts/train-icon-sources/t4.png", "public/train-down.png"],
];

for (const [src, dst] of jobs) {
  await makeTransparent(src, dst);
}
