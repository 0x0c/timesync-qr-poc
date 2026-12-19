/* Node で動く自己テスト: マスターのQR生成 → 画像化 → jsQRで復号 → オフセット推定 まで
 * 「実際に画像として復号できるか」と「推定アルゴリズムが正しいか」を確認する。 */
const assert = require('assert');
const path = require('path');
const SP = require(path.join(__dirname, '../js/common.js'));
const qrcode = require(path.join(__dirname, '../vendor/qrcode.js'));
const jsQR = require(path.join(__dirname, '../vendor/jsQR.js'));

// 1) ペイロード
assert.deepStrictEqual(SP.decode(SP.encode(123456, 789000)), { showMs: 123456, startMs: 789000, loop: false, hop: 0, errMs: 0 });
assert.deepStrictEqual(SP.decode(SP.encode(123456, 789000, true)), { showMs: 123456, startMs: 789000, loop: true, hop: 0, errMs: 0 });
// マスターのQRは従来の形式のまま(古い版のスマホでも読める)
assert.strictEqual(SP.encode(123456, 789000, true), 'P1,123456,789000,1');
// 中継QR(同期済みスマホが出す): 段数と累積誤差(切り上げ)が付く
assert.strictEqual(SP.encode(123456, 789000, false, 2, 12.3), 'P1,123456,789000,0,2,13');
assert.deepStrictEqual(SP.decode('P1,123456,789000,1,1,7'), { showMs: 123456, startMs: 789000, loop: true, hop: 1, errMs: 7 });
assert.strictEqual(SP.decode('P1,1,2,0,3'), null);
assert.strictEqual(SP.decode('hello'), null);

// 2) QR画像化 → jsQR で復号(ブラウザのcanvas描画と同じ手順をRGBA配列で再現)
function render(text, px = 6, quiet = 4) {
  const qr = qrcode(0, 'L'); qr.addData(text); qr.make();
  const n = qr.getModuleCount(), size = (n + quiet * 2) * px;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c))
    for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
      const i = (((r + quiet) * px + y) * size + (c + quiet) * px + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 0;
    }
  return { data, size, modules: n };
}
const payload = SP.encode(1234567, 1264567);
const img = render(payload);
const code = jsQR(img.data, img.size, img.size);
assert(code && code.data === payload, 'QR復号に失敗');
console.log('QR: ' + payload + ' → ' + img.modules + 'x' + img.modules + ' モジュール, 復号OK');

// 3) オフセット推定のシミュレーション
//    マスターは 15fps でQRを更新(表示開始時刻 showMs, vsync揺らぎ±1ms)
//    端末カメラは 30fps/60fps(撮影時刻にもジッタ)で撮影。真のオフセットとの誤差を測る。
function sim(camFps, trueOffset, seed) {
  let s = seed; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const est = new SP.OffsetEstimator();
  const qrDt = 1000 / 15, camDt = 1000 / camFps, camPhase = rnd() * camDt;
  const shows = []; for (let k = 0; k < 400; k++) shows.push(Math.floor(trueOffset) - 200 + k * qrDt + rnd() * 1.0); // 表示開始(ショー時刻)
  for (let cap = camPhase; cap < 5000; cap += camDt) {
    const capJ = cap + (rnd() - 0.5) * 2;                  // 撮影時刻の見積もりジッタ ±1ms
    const showAtCap = capJ + trueOffset;                  // ショー時刻で見た撮影時刻
    let k = 0; while (k + 1 < shows.length && shows[k + 1] <= showAtCap) k++;
    est.add(capJ - 0, { showMs: Math.round(shows[k]), startMs: 60000 });
  }
  return est.result();
}
// 注: showMs は ms に丸めて載せるので、丸め誤差(±0.5ms)も含まれる
for (const fps of [30, 60]) {
  const errs = [];
  for (let i = 0; i < 200; i++) {
    const trueOff = 100000 + Math.random() * 1e5;
    const r = sim(fps, trueOff, 1000 + i);
    errs.push(Math.abs(r.offset - trueOff));
  }
  errs.sort((a, b) => a - b);
  console.log('カメラ' + fps + 'fps: 推定誤差 中央値 ' + errs[100].toFixed(1) + ' ms / 95%点 ' + errs[190].toFixed(1) + ' ms / 最大 ' + errs[199].toFixed(1) + ' ms');
  assert(errs[190] < 40, fps + 'fps の95%点が40msを超えた');
}

// 4) 外れた区間が混ざっても収束するか
//    マスターは切り替え間隔を±25%ばらつかせる。端末は時々、撮影時刻が数十msずれたフレーム(外れ値)を拾う。
//    以前は外れ値が1つでも入ると共通部分が空になり、中央値(±8ms以上)に落ちて誤差が増減し続けた。
function simOutlier(camFps, trueOffset, seed, outlierRate) {
  let s = seed; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const est = new SP.OffsetEstimator();
  const camDt = 1000 / camFps, camPhase = rnd() * camDt;
  const shows = []; let t = Math.floor(trueOffset) - 200;
  for (let k = 0; k < 400; k++) { shows.push(t + rnd() * 1.0); t += (1000 / 15) * (0.75 + rnd() * 0.5); }
  for (let cap = camPhase; cap < 8000; cap += camDt) {
    const capJ = cap + (rnd() - 0.5) * 2 + (rnd() < outlierRate ? (rnd() - 0.5) * 120 : 0);
    const showAtCap = cap + trueOffset;
    let k = 0; while (k + 1 < shows.length && shows[k + 1] <= showAtCap) k++;
    est.add(capJ, { showMs: Math.round(shows[k]), startMs: 60000 });
  }
  return est.result();
}
{
  const errs = [], hws = [];
  for (let i = 0; i < 200; i++) {
    const trueOff = 100000 + Math.random() * 1e5;
    const r = simOutlier(30, trueOff, 5000 + i, 0.05);
    errs.push(Math.abs(r.offset - trueOff)); hws.push(r.halfWidth);
  }
  errs.sort((a, b) => a - b); hws.sort((a, b) => a - b);
  console.log('外れ値5%・30fps・8秒: 推定誤差 95%点 ' + errs[190].toFixed(1) + ' ms / ±幅 中央値 ' + hws[100].toFixed(1) + ' ms');
  assert(errs[190] < 15, '外れ値ありの95%点が15msを超えた');
  assert(hws[100] < 8, '外れ値ありで±幅が絞れていない');
}
// 5) 中継(スマホ → スマホ)の誤差の積み重なり
//    k段目の端末の時計 = マスターの時計 + (1段目の推定誤差) + … + (k段目の推定誤差)。
//    各段の推定は独立(カメラの位相が端末ごとに違う)なので、実際のずれは √k 倍程度で増え、
//    画面に出す「累積 ±」(各段の ± の足し算)は最悪値として k 倍で増える。表示遅延の残り(補正しきれない分)は別に k 倍で効く。
{
  const N = 300, K = 4, rows = [];
  const errs = Array.from({ length: K }, () => []), bounds = Array.from({ length: K }, () => []);
  let covered = Array(K).fill(0);
  for (let i = 0; i < N; i++) {
    let errSum = 0, bound = 0;
    for (let k = 0; k < K; k++) {
      const trueOff = 100000 + Math.random() * 1e5;
      const r = simOutlier(30, trueOff, 9000 + i * K + k, 0.05);
      errSum += r.offset - trueOff; bound += r.halfWidth;
      errs[k].push(Math.abs(errSum)); bounds[k].push(bound);
      if (Math.abs(errSum) <= Math.ceil(bound) + 1) covered[k]++;
    }
  }
  for (let k = 0; k < K; k++) {
    errs[k].sort((a, b) => a - b); bounds[k].sort((a, b) => a - b);
    console.log((k + 1) + '段目(30fps): マスターとのずれ 中央値 ' + errs[k][N >> 1].toFixed(1) + ' ms / 95%点 ' + errs[k][Math.floor(N * 0.95)].toFixed(1) +
      ' ms / 表示する累積± 中央値 ' + bounds[k][N >> 1].toFixed(1) + ' ms / ずれが累積±以内 ' + (covered[k] / N * 100).toFixed(0) + '%');
  }
  assert(errs[1][Math.floor(N * 0.95)] < 25, '2段目の95%点が25msを超えた');
}
console.log('ALL OK');
