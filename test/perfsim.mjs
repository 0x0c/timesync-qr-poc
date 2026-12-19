/* 同期までの時間のシミュレーション: スマホの「1フレームの解析時間」が長いと、解析中に来たカメラのフレームを捨てるので
 * 読めたフレームが減り、推定の誤差(±幅)が目標以下になるのが遅れる。その遅れを、test/perf.mjs で測った解析時間を入れて見積もる。
 *   node test/perfsim.mjs '<JSON: {locate, strip}(ms)>' [fps=30] ...
 * モデル: マスターは 60Hz の vsync で切り替え(間隔 3〜5 フレームの乱数)、カメラは fps で撮影(位相・撮影時刻に ±1ms のジッタ)。
 *   端末は「解析中なら次のフレームは捨てる」。追跡中は RELOCATE+1 フレームのうち 1 回だけコードを探す(locate)、他は帯だけ(strip)。最初の1回は探す。 */
import { createRequire } from 'module';
const SP = createRequire(import.meta.url)('../js/common.js');
const RELOCATE = 8;
export function run(cost, fps, seed, target) {
  let s = seed; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const est = new SP.OffsetEstimator(), P = 1000 / 60, trueOff = 100000;
  const shows = []; let t = trueOff - 500; for (let k = 0; k < 2000; k++) { shows.push(t); t += P * (3 + Math.floor(rnd() * 3)); }
  const camDt = 1000 / fps * (1 + (rnd() - 0.5) * 0.002); let busyUntil = 0, age = -1, used = 0, seen = 0;
  for (let cap = rnd() * camDt; cap < 30000; cap += camDt) {
    seen++;
    const capJ = cap + (rnd() - 0.5) * 2;
    if (cap < busyUntil) continue;                          // 解析中: このフレームは捨てる
    const loc = age < 0 || age >= RELOCATE;
    busyUntil = cap + (loc ? cost.locate : cost.strip); age = loc ? 0 : age + 1; used++;
    const at = cap + trueOff; let k = 0; while (k + 1 < shows.length && shows[k + 1] <= at) k++;
    est.add(capJ, { showMs: Math.round(shows[k]), startMs: 60000 });
    const r = est.result();
    if (r && r.halfWidth <= target) return { t: cap, used, seen };
  }
  return { t: 30000, used, seen };
}
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
export function table(label, cost, fps) {
  const out = [label.padEnd(26) + `(探す ${cost.locate.toFixed(0)} ms / 帯 ${cost.strip.toFixed(0)} ms, ${fps}fps)`];
  for (const tg of [20, 10, 5]) {
    const ts = [], us = [];
    for (let i = 0; i < 200; i++) { const r = run(cost, fps, 100 + i, tg); ts.push(r.t / 1000); us.push(r.used / (r.t / 1000)); }
    ts.sort((a, b) => a - b);
    out.push(`  ±${tg}ms まで: 中央値 ${med(ts.slice()).toFixed(1)} s / 90%点 ${ts[Math.floor(ts.length * 0.9)].toFixed(1)} s(読めたフレーム ${med(us).toFixed(1)}/s)`);
  }
  return out.join('\n');
}
if (process.argv[1] && process.argv[1].endsWith('perfsim.mjs')) {
  const cost = JSON.parse(process.argv[2]), fps = +(process.argv[3] || 30);
  console.log(table('入力', cost, fps));
}
