/* 擬似カメラ映像(MJPEG)を作る。test/bench.mjs が Chromium の擬似カメラ(--use-file-for-fake-video-capture)として流す。
 *   python3 -m http.server 8765 &   (リポジトリの直下で)
 *   node test/camgen.mjs <出力.mjpeg> [秒=30] [size=260] [skew=0.25] [move=0] [方式=graydm]
 * 映像はカメラの別プロセスで再生されるので、ページの CPU を遅くしてもカメラのフレームレートは落ちない(実機と同じ) */
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const [out, secs = 30, size = 260, skew = 0.25, move = 0, method = 'graydm'] = process.argv.slice(2);
const b = await chromium.launch();
const pg = await b.newPage();
pg.on('pageerror', (e) => console.log('ERR', e.message));
await pg.goto(`http://localhost:${process.env.PORT || 8765}/test/camgen.html`);
await pg.evaluate((o) => setup(o), { SIZE: +size, SKEW: +skew, MOVE: +move, METHOD: method });
const fd = fs.openSync(out, 'w');
const n = Math.round(secs * 30);
for (let i = 0; i < n; i++) fs.writeSync(fd, Buffer.from(await pg.evaluate((i) => frame(i), i), 'base64'));
fs.closeSync(fd);
console.log(out, n, 'frames', (fs.statSync(out).size / 1e6).toFixed(1), 'MB');
await b.close();
