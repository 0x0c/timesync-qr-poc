/* 音のGo合図のヘッドレス試験(Chromium)
 *   python3 -m http.server 8765 &   (リポジトリの直下で)
 *   node test/go-e2e.mjs [届く音の大きさ=0.3] [雑音=0.02]
 * 1) マスターを開始方法「音で開始」(Go待ち)で開く → 2) スマホがQRで同期(T 未設定のまま待つ) → 3) スマホでマイク待機 →
 * 4) マスターで Go → 5) スマホが音で T を受け取り、T にショー画面が開き、マスターとショー時刻がそろっているか
 * マイクは test/go.html が「マスターの波形 × 大きさ + 雑音」に差し替える(実機のスピーカー・マイク・部屋の響きは再現しない) */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const [gain = 0.3, noise = 0.02] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 1240, height: 800 } });
const errs = [];
pg.on('pageerror', (e) => errs.push(e.message));
await pg.goto(`http://localhost:${process.env.PORT || 8765}/test/go.html?gain=${gain}&noise=${noise}`);
await pg.evaluate(() => go());
await pg.waitForTimeout(2500);
const m = pg.frames().find((f) => f.url().includes('master')), p = pg.frames().find((f) => f.url().includes('phone'));
const fail = (s) => { console.log('NG: ' + s); process.exitCode = 1; };

console.log('master: 開始方法 =', await m.evaluate(() => document.getElementById('startMode').value), '/ T =', await m.evaluate(() => SPMaster.startMs()),
  '/', await m.evaluate(() => document.getElementById('tinfo').textContent));
if (await m.evaluate(() => SPMaster.startMs()) !== 0) fail('Go待ちなのに T が決まっている');

await p.evaluate(() => document.getElementById('start').click());
for (let i = 0; i < 30; i++) { await pg.waitForTimeout(1000); if (await p.evaluate(() => SPPhone.showNow() != null)) break; }
if (await p.evaluate(() => SPPhone.showNow() == null)) { fail('同期できない'); await b.close(); process.exit(1); }
console.log('phone: 同期済み / T =', await p.evaluate(() => SPPhone.startMs()), '/', await p.evaluate(() => document.getElementById('status').textContent));
if (await p.evaluate(() => SPPhone.startMs()) !== 0) fail('Go前なのにスマホに T がある');

await p.evaluate(() => document.getElementById('goListen').click());
await pg.waitForTimeout(3000);   // 雑音だけを3秒聞かせる(誤検出しないこと)
console.log('phone: ', await p.evaluate(() => document.getElementById('goInfo').textContent), '/ 誤検出', await p.evaluate(() => SPPhoneGo.received()));
if (await p.evaluate(() => SPPhoneGo.received()) !== 0) fail('雑音だけで合図を受け取った');

await m.evaluate(() => SPMaster.go());
const tGo = Date.now();
await pg.waitForTimeout(200);
const at = await m.evaluate(() => SPMaster.startMs());
console.log('master: Go → T =', at, '(押した時点から', ((at - await m.evaluate(() => SPMaster.showNow())) / 1000 + 0.2).toFixed(1), '秒後)');
let gotMs = null;
for (let i = 0; i < 80; i++) {
  await pg.waitForTimeout(100);
  if (await p.evaluate(() => SPPhone.startMs())) { gotMs = Date.now() - tGo; break; }
}
const pT = await p.evaluate(() => SPPhone.startMs());
console.log('phone: 受信 T =', pT, gotMs != null ? '(Goから ' + (gotMs / 1000).toFixed(2) + ' 秒で受信)' : '(受信できず)', '/', await p.evaluate(() => document.getElementById('goInfo').textContent));
console.log('phone: マイク', await p.evaluate(() => (SPPhoneGo.listening() ? 'オン' : 'オフ(合図を受けて止めた)')));
if (pT !== at) fail('スマホの T がマスターと違う');
// T を過ぎたらショー画面が自動で開くか、マスターとショー時刻がそろっているか
const wait = at - await m.evaluate(() => SPMaster.showNow()) + 800;
if (wait > 0) await pg.waitForTimeout(wait);
console.log('phone: ショー画面', await p.evaluate(() => (document.getElementById('demo').hidden ? '閉じている' : '開いている')), '/', await p.evaluate(() => document.getElementById('status').textContent));
if (await p.evaluate(() => document.getElementById('demo').hidden)) fail('T を過ぎてもショー画面が開かない');
const d = [];
for (let i = 0; i < 5; i++) {
  d.push(await pg.evaluate(() => { const f = [...document.querySelectorAll('iframe')]; return f[1].contentWindow.SPPhone.showNow() - (f[0].contentWindow.SPMaster.showNow()); }));
  await pg.waitForTimeout(150);
}
console.log('phone - master ショー時刻(ms):', d.map((x) => x.toFixed(1)).join(' '));
await pg.screenshot({ path: process.env.SHOT || '/tmp/go-e2e.png' });
if (errs.length) fail('ページのエラー: ' + errs.join(' / '));
console.log(process.exitCode ? 'go-e2e: NG' : 'go-e2e: ok');
await b.close();
