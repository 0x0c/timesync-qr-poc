/* 曲で開始のヘッドレス試験(Chromium)
 *   python3 -m http.server 8765 &   (リポジトリの直下で)
 *   node test/music-e2e.mjs [届く音の大きさ=0.3] [雑音=0.02] [届くまでの遅れ秒=0.02]
 * 1) マスターを開始方法「曲で開始」で開く(T 未設定) → 2) スマホがQRで同期(マイクも自動でオン) →
 * 3) マスターで「テスト曲を鳴らす」(曲を選ぶ。マスターは鳴り始めを T にする) → 4) スマホが冒頭を聞き分けて T を求める。マスターの T との差(= 届くまでの遅れ + 誤差)を見る →
 * 5) ショー中にもう一度テスト曲 → スマホは T を変えない(始め直さない) → 6) Stop のチャイムで止める → 7) もう一度テスト曲 → 新しい T で始まる
 * マイクは test/go.html が「マスターの波形 × 大きさ + 雑音」に差し替える(実機のスピーカー・マイク・部屋の響きは再現しない) */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = createRequire(process.cwd() + '/')('playwright')); }
const [gain = 0.3, noise = 0.02, lag = 0.02] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 1240, height: 800 } });
const errs = [];
pg.on('pageerror', (e) => errs.push(e.message));
await pg.goto(`http://localhost:${process.env.PORT || 8765}/test/go.html?mode=music&songs=test&gain=${gain}&noise=${noise}&lag=${lag}`);
await pg.evaluate(() => go());
await pg.waitForTimeout(2500);
const m = pg.frames().find((f) => f.url().includes('master')), p = pg.frames().find((f) => f.url().includes('phone'));
const fail = (s) => { console.log('NG: ' + s); process.exitCode = 1; };
const mNow = () => m.evaluate(() => SPMaster.showNow());
const pInfo = () => p.evaluate(() => document.getElementById('musicInfo').textContent);
const demo = () => p.evaluate(() => (document.getElementById('demo').hidden ? '閉じている' : '開いている'));

console.log('master: 開始方法 =', await m.evaluate(() => document.getElementById('startMode').value), '/ T =', await m.evaluate(() => SPMaster.startMs()),
  '/ 曲 =', await m.evaluate(() => document.getElementById('musicName').textContent));
if (await m.evaluate(() => SPMaster.startMs()) !== 0) fail('曲で開始なのに T が決まっている');

await p.evaluate(() => document.getElementById('start').click());
for (let i = 0; i < 30; i++) { await pg.waitForTimeout(1000); if (await p.evaluate(() => SPPhone.showNow() != null)) break; }
if (await p.evaluate(() => SPPhone.showNow() == null)) { fail('同期できない'); await b.close(); process.exit(1); }
await pg.waitForTimeout(1500);
console.log('phone: 同期済み / マイク', await p.evaluate(() => SPPhoneGo.listening()), '/ 曲', await p.evaluate(() => document.getElementById('musicName').textContent), '/ T =', await p.evaluate(() => SPPhone.startMs()));
if (!(await p.evaluate(() => SPPhoneGo.listening()))) fail('マイクがオンにならない');

const syncErr = async () => {
  const d = [];
  for (let i = 0; i < 5; i++) {
    d.push(await pg.evaluate(() => { const f = [...document.querySelectorAll('iframe')]; return f[1].contentWindow.SPPhone.showNow() - (f[0].contentWindow.SPMaster.showNow()); }));
    await pg.waitForTimeout(100);
  }
  return d.reduce((a, x) => a + x, 0) / d.length;
};
const diffs = [];
async function playAndWait(label, idx, prevT = 0) {
  await m.evaluate((i) => { document.getElementById('musicPick').value = i; document.getElementById('musicTest').click(); }, idx);
  const at = await m.evaluate(() => SPMaster.startMs()), t0 = await mNow();
  console.log(label + ': master がテスト曲を鳴らした → T =', at, '(鳴り始めまで', ((at - t0) / 1000).toFixed(2), 's)');
  let pT = 0;
  const waitMs = await p.evaluate((i) => SPPhoneMusic.songs()[i].tpl.anchorMs, idx) + 8000;   // 指紋の区間の終わり + 余裕
  for (let i = 0; i < waitMs / 100 && (!pT || pT === prevT); i++) { await pg.waitForTimeout(100); pT = await p.evaluate(() => SPPhone.startMs()); }
  if (pT === prevT) pT = 0;
  if (!pT) { fail(label + ': スマホが曲の冒頭を聞き分けられない(一致 ' + (await p.evaluate(() => SPPhoneMusic.score())).map((v) => v.toFixed(2)).join('/') + ')'); return null; }
  const se = await syncErr(), d = pT - at - se - lag * 1000;   // スマホの時計のずれと、届くまでの遅れを引いた、聞き分けの誤差
  diffs.push(d);
  console.log('  phone: T =', pT, '(マスターの', ((await mNow() - at) / 1000).toFixed(2), 's 後に検出)/ 差', (pT - at).toFixed(0), 'ms = 時計のずれ', se.toFixed(1), '+ 届く遅れ', lag * 1000, '+ 聞き分けの誤差', d.toFixed(1), 'ms');
  console.log('  ', await pInfo());
  const ms = await m.evaluate(() => SPMaster.lastMusic().song), ps = await p.evaluate(() => SPPhoneMusic.lastSong()), fx = await p.evaluate(() => (SPFx.song() || {}).id);
  console.log('   曲: master', ms, '/ phone', ps, '/ phone の演出', fx);
  if (ms !== ps || ps !== fx) fail(label + ': スマホが別の曲として聞き分けた・演出が違う');
  return pT;
}
const T1 = await playAndWait('1回目(テスト曲2)', 1);
await pg.waitForTimeout(500);
console.log('phone: ショー画面', await demo(), '/', await p.evaluate(() => document.getElementById('status').textContent.replace(/\n/g, ' ')));
if (T1 && (await demo()) !== '開いている') fail('ショー画面が開かない(途中から合流するはず)');
await pg.screenshot({ path: process.env.SHOT || '/tmp/music-e2e.png' });

// ショー中にもう一度鳴らす → スマホは聞き分けるが始め直さない(マスターも T を変えない)
await pg.evaluate(() => stopMusic());
await m.evaluate(() => { document.getElementById('musicPick').value = 1; document.getElementById('musicTest').click(); });
await pg.waitForTimeout(await p.evaluate(() => SPPhoneMusic.songs()[1].tpl.anchorMs) + 5500);
const T1b = await p.evaluate(() => SPPhone.startMs());
console.log('ショー中にもう一度: phone T =', T1b, '/', await pInfo());
if (T1 && T1b !== T1) fail('ショー中に始め直した');
if (!/無視/.test(await pInfo())) fail('ショー中のテスト曲を聞き分けていない(無視したという表示がない)');

// ショー中に別の曲 → すぐその曲に切り替わる(スマホもマスターも)
await m.evaluate(() => SPMusic.stopTest()); await pg.evaluate(() => stopMusic());
await pg.waitForTimeout(500);
const TS = await playAndWait('ショー中に別の曲(テスト曲3)', 2, T1);
if (T1 && TS && TS <= T1) fail('ショー中に別の曲に切り替わらない');

// 「ショー中に別の曲で切り替え」をオフ → 別の曲でも切り替えない
await m.evaluate(() => SPMusic.stopTest()); await pg.evaluate(() => stopMusic());
await p.evaluate(() => { const c = document.getElementById('musicSwitch'); c.checked = false; c.onchange(); });
await pg.waitForTimeout(500);
await m.evaluate(() => { document.getElementById('musicPick').value = 1; document.getElementById('musicTest').click(); });
await pg.waitForTimeout(await p.evaluate(() => SPPhoneMusic.songs()[1].tpl.anchorMs) + 5500);
const TO = await p.evaluate(() => SPPhone.startMs());
console.log('切り替えオフで別の曲: phone T =', TO, '(前', TS + ')/', await pInfo());
if (TS && TO !== TS) fail('切り替えオフなのに切り替わった');
await p.evaluate(() => { const c = document.getElementById('musicSwitch'); c.checked = true; c.onchange(); });
await m.evaluate(() => SPMusic.stopTest()); await pg.evaluate(() => stopMusic());

// Stop → Go待ちに戻る
await m.evaluate(() => SPMaster.cue('stop'));
const st = await m.evaluate(() => SPMaster.lastCue().at);
await pg.waitForTimeout(Math.max(0, st - await mNow()) + 500);
console.log('Stop 後: phone T =', await p.evaluate(() => SPPhone.startMs()), '/ master T =', await m.evaluate(() => SPMaster.startMs()), '/ ショー画面', await demo());
if (await p.evaluate(() => SPPhone.startMs()) !== 0) fail('Stop で Go待ちに戻らない');
await m.evaluate(() => SPMusic.stopTest()); await pg.evaluate(() => stopMusic());
await pg.waitForTimeout(1000);

const T2 = await playAndWait('2回目(テスト曲3)', 2);
if (T1 && T2 && T2 <= T1) fail('2回目の T が新しくない');

// スマホ自身の時計で: マイクに鳴り始めが届いた時刻(試験側が流し込んだ時刻)と、検出した鳴り始め
const fed = await pg.evaluate(() => musicHeard), hits = await p.evaluate(() => SPPhoneMusic.hits());
console.log('スマホの時計で 検出 - 届いた時刻(ms):', hits.map((h) => { const f = fed.reduce((a, x) => (Math.abs(x - h.onsetMs) < Math.abs(a - h.onsetMs) ? x : a), Infinity); return (h.onsetMs - f).toFixed(1); }).join(' '),
  '(phone 内の時刻どうし。届く遅れ・時計のずれを含まない)');
// 曲が終わったら Go待ちに戻る(スマホもマスターも)
const dur = await p.evaluate(() => SPFx.showLen(false));
await pg.waitForTimeout(Math.max(0, T2 + dur - await p.evaluate(() => SPPhone.showNow())) + 600);
console.log('曲の終わり(' + (dur / 1000).toFixed(1) + ' 秒)の後: phone T =', await p.evaluate(() => SPPhone.startMs()), '/ 演出', await p.evaluate(() => (SPFx.song() ? SPFx.song().id : 'なし')), '/ master T =', await m.evaluate(() => SPMaster.startMs()), '/', await pInfo());
if (await p.evaluate(() => SPPhone.startMs()) !== 0 || await m.evaluate(() => SPMaster.startMs()) !== 0) fail('曲が終わっても Go待ちに戻らない');
// ショー画面の表示と「聞き直す」: 同期はそのまま、ショーとマイクを戻して、次に聞こえた曲ですぐ切り替える
await m.evaluate(() => SPMusic.stopTest()); await pg.evaluate(() => stopMusic());
await pg.waitForTimeout(1000);
const T3 = await playAndWait('3回目(テスト曲2)', 1);
await pg.evaluate(() => stopMusic());
await pg.waitForTimeout(300);
const hud = () => p.evaluate(() => ['hudSong', 'hudMicV', 'hudScoreV'].map((id) => document.getElementById(id).textContent).join(' | '));
console.log('ショー画面の表示:', await hud());
if (T3 && !/曲 .*\d:\d\d\.\d \/ \d:\d\d\.\d/.test(await hud())) fail('ショー画面に曲と経過時間が出ていない');
if (/オフ/.test(await hud())) fail('ショー画面のマイク表示がオフ');
const off0 = await p.evaluate(() => SPPhone.showNow() - performance.now());
await p.evaluate(() => document.querySelector('#demoCtl button[data-d=reset]').click());
await pg.waitForTimeout(800);
const r = await p.evaluate(() => ({ T: SPPhone.startMs(), song: SPFx.song(), mic: SPPhoneGo.listening(), sync: SPPhone.showNow() != null, open: !document.getElementById('demo').hidden }));
console.log('聞き直す: phone T =', r.T, '/ 演出', r.song ? r.song.id : 'なし', '/ マイク', r.mic, '/ 同期', r.sync, '/ ショー画面', r.open ? '開いている' : '閉じている', '/', await hud());
if (r.T !== 0 || r.song || !r.mic || !r.sync || !r.open) fail('聞き直すでショーとマイクが戻らない、または同期が消えた');
if (Math.abs(await p.evaluate(() => SPPhone.showNow() - performance.now()) - off0) > 1) fail('聞き直すで時計がずれた');
await m.evaluate(() => { document.getElementById('musicPick').value = 2; document.getElementById('musicTest').click(); });
const want = await p.evaluate(() => SPPhoneMusic.songs()[2].id);
let TR = 0;
for (let i = 0; i < (await p.evaluate(() => SPPhoneMusic.songs()[2].tpl.anchorMs) + 8000) / 100 && !TR; i++) { await pg.waitForTimeout(100); TR = await p.evaluate(() => SPPhone.startMs()); }
console.log('聞き直した後の曲: phone T =', TR, '/ 曲', await p.evaluate(() => SPPhoneMusic.lastSong()), '(期待', want + ')/', await pInfo());
if (!TR || await p.evaluate(() => SPPhoneMusic.lastSong()) !== want || await p.evaluate(() => (SPFx.song() || {}).id) !== want) fail('聞き直した後に別の曲ですぐ切り替わらない');
await m.evaluate(() => SPMusic.stopTest()); await pg.evaluate(() => stopMusic());
await pg.waitForTimeout(500);

// ショーの中止: 同期とマイクはそのまま、T と演出を消してショー画面を閉じる
await p.evaluate(() => document.querySelector('#demoCtl button[data-d=abort]').click());
await pg.waitForTimeout(500);
const ab = await p.evaluate(() => ({ T: SPPhone.startMs(), song: SPFx.song(), mic: SPPhoneGo.listening(), sync: SPPhone.showNow() != null, open: !document.getElementById('demo').hidden }));
console.log('中止: phone T =', ab.T, '/ 演出', ab.song ? ab.song.id : 'なし', '/ マイク', ab.mic, '/ 同期', ab.sync, '/ ショー画面', ab.open ? '開いている' : '閉じている');
if (ab.T !== 0 || ab.song || !ab.mic || !ab.sync || ab.open) fail('中止で待機に戻らない');

// マイクが止まったとき(iPhone で起きることがある)の見張り: AudioContext を止める → 再開、トラックを止める → 開き直す
for (const [label, act] of [['AudioContext を止める', () => SPPhoneGo.rx().ctx.suspend()], ['マイクのトラックを止める', () => SPPhoneGo.rx().track.stop()]]) {
  const before = await p.evaluate(() => SPPhoneGo.rx());
  await p.evaluate(act);
  await pg.waitForTimeout(1200);
  const mid = await p.evaluate(() => SPPhoneGo.stalled());
  await pg.waitForTimeout(4500);
  const st = await p.evaluate(() => ({ s: SPPhoneGo.rx() && SPPhoneGo.rx().status(), info: document.getElementById('goInfo').textContent, hud: document.getElementById('hudMicV').textContent }));
  console.log('見張り(' + label + '): 途中', mid ? '止まっている' : '動いている', '→', st.s && st.s.silentMs < 1000 && !st.s.ended ? '復帰' : '復帰しない', '/', st.info, '/ 表示', st.hud);
  if (!st.s || st.s.silentMs > 1000 || st.s.ended) fail('マイクが止まったまま(' + label + ')');
}
// 曲の途中から: ショーが始まっていないとき、曲の途中(24秒目から)を聞かせても、曲の途中の指紋でその曲と鳴り始めが分かる
await p.evaluate(() => document.querySelector('#demoCtl button[data-d=abort]') && SPDemo.abortShow());
await pg.waitForTimeout(500);
const nh = await p.evaluate(() => SPPhoneMusic.hits().length);
const info0 = await p.evaluate(() => ({ test: SPPhoneMusic.songs()[1].test, id: SPPhoneMusic.songs()[1].id, extras: (SPPhoneMusic.songs()[1].tpl.extra || []).length }));
const from = 24;
const full = await m.evaluate(({ test, from }) => {
  const rate = 22050, x = SPMusic.testTrack(rate, test), on = SPMusic.onsetIndex(x, rate) / rate * 1000;
  SPMusic.tap(x.subarray(Math.round(from * rate)), rate, 0.3);
  return on;
}, { test: info0.test, from });
let TM = 0;
for (let i = 0; i < 250 && !TM; i++) { await pg.waitForTimeout(100); TM = await p.evaluate(() => SPPhone.startMs()); }
const hm = (await p.evaluate(() => SPPhoneMusic.hits())).slice(nh), fedM = (await pg.evaluate(() => musicHeard)).slice(-1)[0];
const expect = fedM - (from * 1000 - full);   // 流し込んだ所(曲の15秒目)から戻した、曲の鳴り始め(phone の時計)
console.log('曲の途中(' + from + '秒目)から: 曲の途中の指紋', info0.extras, '個 / phone T =', TM, '/ 曲', await p.evaluate(() => SPPhoneMusic.lastSong()), '(期待', info0.id + ')/', await pInfo(),
  '/ 鳴り始めの誤差', hm[0] ? (hm[0].onsetMs - expect).toFixed(1) + ' ms' : '-');
if (!TM || await p.evaluate(() => SPPhoneMusic.lastSong()) !== info0.id) fail('曲の途中から聞いても始まらない');
else if (!hm[0] || Math.abs(hm[0].onsetMs - expect) > 60) fail('曲の途中から: 鳴り始めの誤差が 60ms を超えた');
await pg.evaluate(() => stopMusic());

console.log('聞き分けの誤差(ms):', diffs.map((x) => x.toFixed(1)).join(' '));
if (diffs.some((x) => Math.abs(x) > 60)) fail('聞き分けの誤差が 60ms を超えた');
if (errs.length) fail('ページのエラー: ' + errs.join(' / '));
console.log(process.exitCode ? 'music-e2e: NG' : 'music-e2e: ok');
await b.close();
