/* クラウドの合図(js/cloud.js + cloud/)のヘッドレス試験(Chromium + ローカルの中継)
 *   node cloud/mkroom.mjs   (cloud/.dev.vars が無ければ作る)
 *   (cd cloud && npx wrangler@4 dev --port 8787) &   (ページもここから配られる)
 *   node test/cloud-e2e.mjs
 * マスター1台とスマホ3台を1ページに並べ、スマホのカメラをマスターのコードに差し替える。
 * スマホ2は中継からの受信を 0.8 秒遅らせ、スマホ3はショーが始まってから開く。実際の回線・実機のカメラと画面の遅れは再現しない */
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
const { chromium } = createRequire(import.meta.url)('playwright');
const SITE = 'http://localhost:8787', SEC = 5;
const fail = (s) => { console.log('NG: ' + s); process.exitCode = 1; };
const check = (ok, s) => (ok ? console.log('ok: ' + s) : fail(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const [masterUrl, phoneUrl] = execFileSync('node', [new URL('../cloud/mkroom.mjs', import.meta.url).pathname, SITE], { encoding: 'utf8' }).match(/http:\/\/localhost\S+/g);
const q = new URLSearchParams(new URL(masterUrl).hash.slice(1)), room = `${SITE}/r/${q.get('room')}`;
for (const p of ['/README.md', '/editor.html', '/cloud/.dev.vars', '/.git/HEAD']) check((await fetch(SITE + p)).status === 404, p + ' は配らない');
check(!phoneUrl.includes('k='), 'スマホ用URLにマスターの鍵が入っていない');
check((await fetch(room)).status === 401, '鍵なしは 401');
check((await fetch(`${room}?j=${q.get('j')}`, { headers: { Origin: 'https://example.com' } })).status === 403, 'ほかのサイトからは 403');
// 送って返事を待つ
const ask = (params, msgs, type) => new Promise((res, rej) => {
  const ws = new WebSocket(`${room.replace('http', 'ws')}?${params}`);
  ws.onopen = () => msgs.forEach((m) => ws.send(JSON.stringify(m)));
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === type) { ws.close(); res(m); } };
  ws.onerror = () => rej(new Error('つながらない')); setTimeout(() => rej(new Error('返事がない')), 3000);
});
const start = (inMs) => ({ t: 'start', show: 1, at: Date.now() + inMs });
check((await ask(`j=${q.get('j')}`, [start(5000)], 'err')).e === 'readonly', 'スマホ用の参加コードでは合図を送れない');
check((await ask(`k=${q.get('k')}`, [start(65000)], 'err')).e === 'too-far', '1分より先の開始は断られる');

const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const pg = await b.newPage({ viewport: { width: 1700, height: 800 } });
const errs = [];
pg.on('pageerror', (e) => errs.push(e.message));
await pg.addInitScript(() => {
  // 同じブラウザに並べるので、端末の id だけは枠ごとに分ける
  const get = Storage.prototype.getItem;
  Storage.prototype.getItem = function (k) { return k === 'deviceId' ? window.name.toUpperCase() + 'TEST' : get.call(this, k); };
  const slow = +new URLSearchParams(location.search).get('slow');
  if (!slow) return;
  const W = window.WebSocket;
  window.WebSocket = class extends W { set onmessage(f) { super.onmessage = f && ((e) => setTimeout(f, slow, e)); } };
});
await pg.route('**/blank', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0;background:#222">' }));
await pg.goto(SITE + '/blank');
await pg.evaluate(() => localStorage.setItem('goAuto', '0'));
const add = async (id, url, w, h) => {
  await pg.evaluate(([id, url, w, h]) => new Promise((r) => {
    const f = document.createElement('iframe'); f.name = f.id = id; f.style.cssText = `width:${w}px;height:${h}px`; f.onload = r; f.src = url; document.body.appendChild(f);
  }), [id, url, w, h]);
  return pg.frame(id);
};
const m = await add('m', masterUrl, 600, 600);
const addPhone = async (id, url) => {
  const f = await add(id, url, 330, 700);
  await f.waitForFunction(() => window.SPPhoneCloud);
  await f.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => parent.document.getElementById('m').contentDocument.getElementById('qr').captureStream(30);
    navigator.mediaDevices.enumerateDevices = async () => [];
    document.getElementById('start').click();
  });
  await f.waitForFunction(() => SPPhone.showNow() != null, null, { timeout: 40000 });
  return f;
};
const text = (f, id) => f.evaluate((id) => document.getElementById(id).textContent, id);
const T = (f) => f.evaluate(() => (window.SPPhone || SPMaster).startMs());
const showing = (f) => f.evaluate(() => !document.getElementById('demo').hidden);
const mNow = () => m.evaluate(() => SPMaster.showNow());

await m.waitForFunction(() => window.SPMaster && SPMaster.cloud().ready());
const p1 = await addPhone('p1', phoneUrl), p2 = await addPhone('p2', phoneUrl.replace('phone.html', 'phone.html?slow=800'));
await sleep(3000);
const devices = () => m.evaluate(() => document.getElementById('devSum').textContent + ' ' + [...document.querySelectorAll('#devList tr')].map((r) => [...r.cells].map((c) => c.textContent).join(' ')).join(' / '));
check(/2台\(同期済み 2台\).*準備OK.*準備OK/.test(await devices()), '一覧: ' + await devices());
check(!(await T(m)) && !(await T(p1)) && !(await T(p2)), 'Goの前は開始時刻が決まっていない');

await m.evaluate((s) => { const e = document.getElementById('cloudSec'); e.value = s; e.onchange(); }, SEC);
const pressed = await mNow();
await m.evaluate(() => document.getElementById('cloudGo').click());
await sleep(2000);
const at = await T(m);
check(Math.abs(at - pressed - SEC * 1000) < 200, `Goボタン(${await text(m, 'goMin')})から ${((at - pressed) / 1000).toFixed(2)} 秒後が開始時刻`);
check(await T(p1) === at && await T(p2) === at, '2台とも開始時刻がマスターと同じ(受信が0.8秒遅れても)');
check(/合図 受信済み.*合図 受信済み/.test(await devices()), '一覧: ' + await devices());
console.log('  スマホ1:', await text(p1, 'cloudInfo'), '\n  スマホ2:', await text(p2, 'cloudInfo'));
await sleep(at - await mNow() - 400);
check(!(await showing(p1)) && !(await showing(p2)), '開始の直前はまだ始まっていない');
await sleep(900);
check(await showing(p1) && await showing(p2), '開始時刻を過ぎたら2台ともショー画面になる');
const diff = await pg.evaluate(() => ['p1', 'p2'].map((id) => document.getElementById(id).contentWindow.SPPhone.showNow() - document.getElementById('m').contentWindow.SPMaster.showNow()));
check(diff.every((d) => Math.abs(d) < 30), 'マスターとのショー時刻の差 ' + diff.map((d) => d.toFixed(1) + ' ms').join(' / '));
const p3 = await addPhone('p3', phoneUrl);
await p3.waitForFunction(() => /途中から合流/.test(document.getElementById('cloudInfo').textContent), null, { timeout: 5000 });
await sleep(300);
check(await T(p3) === at && await showing(p3), 'あとから入ったスマホも同じ時刻で合流する');
if (process.env.SHOT) await pg.screenshot({ path: process.env.SHOT });

await m.evaluate(() => document.getElementById('cloudStop').click());
await sleep(2300);
check(!(await T(m)) && !(await T(p1)) && !(await T(p2)) && !(await T(p3)), 'Stop で全部 Go待ちに戻る');

// マスターを開き直す(ショー時刻が0からになる): 前に同期したスマホは、新しい合図で始めずに再同期を促す
await m.evaluate(() => document.getElementById('cloudGo').click());
await sleep(1000);
await m.evaluate(() => location.reload());
await sleep(2000);
await m.waitForFunction(() => window.SPMaster && SPMaster.cloud() && SPMaster.cloud().ready());
await sleep(1500);
check(!(await T(m)), 'マスターを開き直したら、前の合図では始まらない');
await m.evaluate(() => document.getElementById('cloudGo').click());
await sleep(2000);
const at2 = await T(m);
check(/要再同期/.test(await devices()), '一覧: ' + await devices());
check(at2 > 0 && await T(p1) !== at2 && /再同期/.test(await text(p1, 'cloudInfo')), '前のマスターで同期したスマホ: ' + await text(p1, 'cloudInfo'));
await p1.evaluate(() => { SPDemo.stop(); document.getElementById('again').click(); });
await sleep(8000);
check(await T(p1) === at2 && !/再同期/.test(await text(p1, 'cloudInfo')), '再同期したら新しい開始時刻になる');
await pg.evaluate(() => document.getElementById('p3').remove());
await sleep(1500);
check(/P3 (切断|応答なし)/.test(await devices()), '一覧: ' + await devices());
if (errs.length) fail('ページのエラー: ' + errs.join(' / '));
console.log('cloud-e2e: ' + (process.exitCode ? 'NG' : 'ok'));
await b.close();
