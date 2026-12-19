/* 読み取り速度の計測(ヘッドレス Chromium。CPU を遅くして Android の実機に近づける)
 *   python3 -m http.server 8765 &   (リポジトリの直下で)
 *   node test/perf.mjs [CPU倍率=6] [秒=20] [m=graydm] [size=260] [skew=0.25] [move=0]
 * phone.html を test/perf.html の擬似カメラ(1920x1080)で動かし、解析時間の内訳(SPPhone.perf())と、
 * 推定誤差(±halfWidth)が 20 / 10 / 5 ms 以下になるまでの時間を出す。playwright が必要(npm i playwright か、入っている環境で) */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const [rate = 6, secs = 20, M = 'graydm', size = 260, skew = 0.25, move = 0] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 1240, height: 800 } });
pg.on('pageerror', (e) => console.log('ERR', e.message));
await pg.goto(`http://localhost:${process.env.PORT || 8765}/test/perf.html?m=${M}&size=${size}&skew=${skew}&move=${move}${process.env.Q ? '&' + process.env.Q : ''}`);
await pg.evaluate(() => go());
await pg.waitForTimeout(2500);
const m = pg.frames().find((f) => f.url().includes('master')), p = pg.frames().find((f) => f.url().includes('phone'));
await m.evaluate(() => { document.getElementById('sec').value = 600; document.getElementById('setT').click(); });
await pg.waitForTimeout(1500);
const cdp = await pg.context().newCDPSession(pg);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: +rate });
// 同期が確定すると撮影が止まるので、計測中は確定させない(推定の誤差を +1e6 して返し、本当の値は _hw に残す)
await p.evaluate(() => {
  const R = SP.OffsetEstimator.prototype.result;
  SP.OffsetEstimator.prototype.result = function () { const r = R.call(this); window._hw = r ? r.halfWidth : null; return r && Object.assign({}, r, { halfWidth: r.halfWidth + 1e6 }); };
  document.getElementById('start').click();
});
const t0 = Date.now(), reach = {};
let last = null;
while (Date.now() - t0 < secs * 1000) {
  await pg.waitForTimeout(250);
  last = await p.evaluate(() => window.SPPhone && Object.assign(SPPhone.perf(), { halfWidth: window._hw }));
  const t = (Date.now() - t0) / 1000;
  if (last && last.halfWidth != null) for (const th of [20, 10, 5]) if (reach[th] == null && last.halfWidth <= th) reach[th] = t;
}
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
const log = await p.evaluate(() => document.getElementById('log').textContent);
const f = (x) => (x == null ? '-' : x.toFixed(1));
console.log(`CPU×${rate} ${M} size=${size} skew=${skew}: 解析1回 ${f(last.dec)} ms(取込 ${f(last.draw)} / 画素 ${f(last.pix)} / 帯 ${f(last.strip)})・1フレーム平均 ${f(last.total)} ms ${last.size}`);
console.log(`  カメラ ${last.camFrames} フレーム中 解析 ${last.tried}・読めた ${last.decoded}(${secs}s)/ 切り替え ${last.switches} / 最終 ±${f(last.halfWidth)} ms`);
console.log(`  ±20ms まで ${f(reach[20])} s / ±10ms まで ${f(reach[10])} s / ±5ms まで ${f(reach[5])} s`);
console.log('JSON ' + JSON.stringify({ rate: +rate, m: M, locate: last.locateTotal, strip: last.stripTotal, dec: last.dec, decN: last.decN, stripN: last.stripN, size: last.size }));
if (process.env.LOG) console.log(log);
await b.close();
