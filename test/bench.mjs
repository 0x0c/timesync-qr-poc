/* 読み取りの計測(実機に近い形): Chromium の擬似カメラで test/camgen.mjs の映像(1920x1080, 30fps)を流し、
 * phone.html の CPU だけを遅くして(test/slow.mjs。Worker も含めて遅くなる)、1フレームの解析時間・解析できたフレーム数・同期の誤差を出す。
 *   python3 -m http.server 8765 &   (リポジトリの直下で)
 *   node test/camgen.mjs /tmp/cam.mjpeg 30
 *   node test/bench.mjs /tmp/cam.mjpeg [CPU倍率=6] [秒=15] [クエリ(例: worker=0)]
 * 精度の確認: 同期の推定に入れた区間のうち、最後の推定オフセットを含まないもの(読み違い・ずれ)の数も出す */
import { createRequire } from 'module';
import { fork } from 'child_process';
import path from 'path';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const [file, rate = 6, secs = 15, query = ''] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + path.resolve(file)] });
const ctx = await b.newContext({ viewport: { width: 420, height: 800 } });
await ctx.addInitScript((ZOOM) => {
  localStorage.setItem('decoder', 'zxing'); localStorage.setItem('syncMode', 'err'); localStorage.setItem('syncErr', '0.001'); localStorage.setItem('zoomAuto', ZOOM);
}, process.env.ZOOM || '0');   // ZOOM=1 で自動ズームをオン
const pg = await ctx.newPage();
pg.on('pageerror', (e) => console.log('ERR', e.message));
await pg.goto(`http://localhost:${process.env.PORT || 8765}/phone.html${query ? '?' + query : ''}`);
await pg.waitForFunction(() => window.SPPhone && window.SPZX);
await pg.waitForTimeout(1500);
// 推定に入れたフレームを記録する
await pg.evaluate(() => {
  window._adds = [];
  const A = SP.OffsetEstimator.prototype.add;
  SP.OffsetEstimator.prototype.add = function (cap, p) { window._adds.push([performance.now(), p.showMs]); return A.call(this, cap, p); };
  const R = SP.OffsetEstimator.prototype.result;
  // 同期が確定すると撮影が止まるので確定させない(誤差を +1e6 して返し、本当の値は _r に残す)
  SP.OffsetEstimator.prototype.result = function () { const r = R.call(this); window._r = r; window._iv = this.intervals; return r && Object.assign({}, r, { halfWidth: r.halfWidth + 1e6 }); };
});
const bs = await b.newBrowserCDPSession();
const pi = (await bs.send('SystemInfo.getProcessInfo')).processInfo.filter((p) => p.type === 'renderer');
const slow = +rate > 1 ? pi.map((p) => fork(new URL('./slow.mjs', import.meta.url).pathname, [String(p.id), String(rate)])) : [];
await pg.evaluate(() => { window._t0 = performance.now(); document.getElementById('start').click(); });
const t0 = Date.now(), reach = {};
let last = null;
while (Date.now() - t0 < secs * 1000) {
  await pg.waitForTimeout(250);
  last = await pg.evaluate(() => Object.assign(SPPhone.perf(), { hw: window._r ? window._r.halfWidth : null }));
  const t = (Date.now() - t0) / 1000;
  if (last.hw != null) for (const th of [20, 10, 5, 3]) if (reach[th] == null && last.hw <= th) reach[th] = t;
}
slow.forEach((c) => c.kill('SIGTERM'));
await new Promise((r) => setTimeout(r, 300));
const res = await pg.evaluate(() => ({ r: window._r, iv: window._iv, adds: window._adds.length, first: window._adds.length ? (window._adds[0][0] - window._t0) / 1000 : null, log: document.getElementById('log').textContent }));
const bad = res.r ? res.iv.filter(([lo, hi]) => res.r.offset < lo - 0.5 || res.r.offset > hi + 0.5).length : null;
const f = (x) => (x == null ? '-' : (+x).toFixed(1));
const el = secs;
console.log(`CPU×${rate} ${query || '(既定)'} [取込 ${last.cap || 'canvas'} / 探す ${last.worker || 'メインスレッド'}]: 探すフレーム ${f(last.locateTotal)} ms・帯だけ ${f(last.stripTotal)} ms(取込 ${f(last.draw)} / 画素 ${f(last.pix)} / 解析 ${f(last.dec)} / 帯 ${f(last.strip)})${last.size}`);
console.log(`  カメラ ${(last.camFrames / el).toFixed(1)} fps / 解析 ${(last.tried / el).toFixed(1)} fps / 読めた ${(last.decoded / el).toFixed(1)} fps / 区間 ${res.iv ? res.iv.length : 0}(推定と矛盾 ${bad})/ 遅れて捨てた ${last.stale || 0} / 最終 ±${f(last.hw)} ms`);
console.log(`  最初に読めるまで ${res.first == null ? '-' : res.first.toFixed(2)} s / ±20ms まで ${f(reach[20])} s / ±10ms ${f(reach[10])} s / ±5ms ${f(reach[5])} s / ±3ms ${f(reach[3])} s`);
console.log('JSON ' + JSON.stringify({ rate: +rate, q: query, locate: last.locateTotal, strip: last.stripTotal, cam: last.camFrames / el, tried: last.tried / el, ok: last.decoded / el, iv: res.iv ? res.iv.length : 0, bad, stale: last.stale || 0, first: res.first, hw: last.hw, reach }));
if (process.env.LOG) console.log(res.log);
await b.close();
