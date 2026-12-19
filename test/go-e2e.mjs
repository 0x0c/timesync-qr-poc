/* 音の合図(Go / Stop)のヘッドレス試験(Chromium)
 *   python3 -m http.server 8765 &   (リポジトリの直下で)
 *   node test/go-e2e.mjs [届く音の大きさ=0.3] [雑音=0.02] [届くまでの遅れ秒=0.15]
 * 1) マスターを既定の開始方法「音で開始」(Go待ち)で開く → 2) スマホがQRで同期(「音の合図も聞く」既定オンでマイクも開く。T 未設定のまま待つ) →
 * 3) マスターで Go → 4) スマホがチャイムを聞いて T を求め、マスターと同じ T でショー画面が開くか、ショー時刻がそろっているか →
 * 5) マスターで Stop → 6) スマホが同じ時刻にショーを止めて Go待ちに戻るか
 * マイクは test/go.html が「マスターの波形 × 大きさ + 雑音」に差し替える(実機のスピーカー・マイク・部屋の響きは再現しない) */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const [gain = 0.3, noise = 0.02, lag = 0.15] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 1240, height: 800 } });
const errs = [];
pg.on('pageerror', (e) => errs.push(e.message));
await pg.goto(`http://localhost:${process.env.PORT || 8765}/test/go.html?gain=${gain}&noise=${noise}&lag=${lag}`);
await pg.evaluate(() => go());
await pg.waitForTimeout(2500);
const m = pg.frames().find((f) => f.url().includes('master')), p = pg.frames().find((f) => f.url().includes('phone'));
const fail = (s) => { console.log('NG: ' + s); process.exitCode = 1; };
const mNow = () => m.evaluate(() => SPMaster.showNow());

console.log('master: 開始方法 =', await m.evaluate(() => document.getElementById('startMode').value), '/ T =', await m.evaluate(() => SPMaster.startMs()),
  '/', await m.evaluate(() => document.getElementById('tinfo').textContent));
if (await m.evaluate(() => SPMaster.startMs()) !== 0) fail('Go待ちなのに T が決まっている');

await p.evaluate(() => document.getElementById('start').click());
for (let i = 0; i < 30; i++) { await pg.waitForTimeout(1000); if (await p.evaluate(() => SPPhone.showNow() != null)) break; }
if (await p.evaluate(() => SPPhone.showNow() == null)) { fail('同期できない'); await b.close(); process.exit(1); }
await pg.waitForTimeout(2000);   // 雑音だけを聞かせる(誤検出しないこと)
console.log('phone: 同期済み / T =', await p.evaluate(() => SPPhone.startMs()), '/', await p.evaluate(() => document.getElementById('status').textContent),
  '/ マイク', await p.evaluate(() => (SPPhoneGo.listening() ? 'オン' : 'オフ')), '/ 誤検出', await p.evaluate(() => SPPhoneGo.received()));
if (!(await p.evaluate(() => SPPhoneGo.listening()))) fail('同期のボタンでマイクがオンにならない');
if (await p.evaluate(() => SPPhone.startMs()) !== 0) fail('Go前なのにスマホに T がある');
if (await p.evaluate(() => SPPhoneGo.received()) !== 0) fail('雑音だけで合図を受け取った');

// Go
const goAtPress = await mNow();
await m.evaluate(() => SPMaster.cue('go'));
const at = await m.evaluate(() => SPMaster.startMs()), ge = await m.evaluate(() => SPMaster.lastCue().e);
console.log('master: Go を', (goAtPress / 1000).toFixed(2), 's に押した → チャイム', ge, '/ T =', at);
let pT = 0;
for (let i = 0; i < 60 && !pT; i++) { await pg.waitForTimeout(100); pT = await p.evaluate(() => SPPhone.startMs()); }
console.log('phone: T =', pT, '(マスターの時刻で', ((await mNow() - ge) / 1000).toFixed(2), 's 後に受信)/', await p.evaluate(() => document.getElementById('goInfo').textContent));
if (pT !== at) fail('スマホの T がマスターと違う');
await pg.waitForTimeout(Math.max(0, at - await mNow()) + 800);
console.log('phone: ショー画面', await p.evaluate(() => (document.getElementById('demo').hidden ? '閉じている' : '開いている')), '/', await p.evaluate(() => document.getElementById('status').textContent));
if (await p.evaluate(() => document.getElementById('demo').hidden)) fail('T を過ぎてもショー画面が開かない');
const d = [];
for (let i = 0; i < 5; i++) {
  d.push(await pg.evaluate(() => { const f = [...document.querySelectorAll('iframe')]; return f[1].contentWindow.SPPhone.showNow() - (f[0].contentWindow.SPMaster.showNow()); }));
  await pg.waitForTimeout(150);
}
console.log('phone - master ショー時刻(ms):', d.map((x) => x.toFixed(1)).join(' '));
await pg.screenshot({ path: process.env.SHOT || '/tmp/go-e2e.png' });

// Stop
await m.evaluate(() => SPMaster.cue('stop'));
const st = await m.evaluate(() => SPMaster.lastCue().at);
console.log('master: Stop → 停止', st);
await pg.waitForTimeout(Math.max(0, st - await mNow()) - 300);
console.log('停止 0.3s 前: phone ショー画面', await p.evaluate(() => (document.getElementById('demo').hidden ? '閉じている' : '開いている')), '/', await p.evaluate(() => document.getElementById('goInfo').textContent));
if (await p.evaluate(() => document.getElementById('demo').hidden)) fail('停止時刻より前に止まった');
await pg.waitForTimeout(600);
console.log('停止 0.3s 後: phone ショー画面', await p.evaluate(() => (document.getElementById('demo').hidden ? '閉じている' : '開いている')), '/ T =', await p.evaluate(() => SPPhone.startMs()),
  '/ master T =', await m.evaluate(() => SPMaster.startMs()), '/', await p.evaluate(() => document.getElementById('status').textContent));
if (!(await p.evaluate(() => document.getElementById('demo').hidden)) || await p.evaluate(() => SPPhone.startMs()) !== 0) fail('Stop で止まらない');
if (await m.evaluate(() => SPMaster.startMs()) !== 0) fail('マスターが Go待ちに戻らない');
console.log('受信回数:', await p.evaluate(() => JSON.stringify({ go: SPPhoneGo.received('go'), stop: SPPhoneGo.received('stop') })));
if (errs.length) fail('ページのエラー: ' + errs.join(' / '));
console.log(process.exitCode ? 'go-e2e: NG' : 'go-e2e: ok');
await b.close();
