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
// QR(従来)方式のマスターのQRは従来の形式のまま(古い版のスマホでも読める)。既定の独自方式は P2(js/gray.js)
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
// 6) 独自方式(固定QR + Grayカウンタ, js/gray.js)
{
  const SC = require(path.join(__dirname, '../js/scan.js'));
  const G = require(path.join(__dirname, '../js/gray.js'));
  // ペイロード
  const a = { ms0: 123456, k0: 4000, P: 16.667, gmin: 3, gmax: 5, seed: 987654321, startMs: 130000, loop: true };
  const d = G.decode(G.encode(a));
  assert.deepStrictEqual(d, { ms0: 123456, k0: 4000, P: 16.667, gmin: 3, gmax: 5, seed: 987654321, startMs: 130000, loop: true, hop: 0, errMs: 0 });
  // マスターが出すときは段数・累積誤差を付けない(PR 15 の形式のまま)
  assert.strictEqual(G.encode(a), 'P2,123456,4000,16667,3,5,987654321,130000,1');
  // 中継(同期済みスマホが出す): 段数と累積誤差(切り上げ)が付く
  const r = G.encode(Object.assign({}, a, { hop: 2, errMs: 12.3 }));
  assert.strictEqual(r, 'P2,123456,4000,16667,3,5,987654321,130000,1,2,13');
  assert.deepStrictEqual(G.decode(r), Object.assign({}, d, { hop: 2, errMs: 13 }));
  assert.strictEqual(G.decode('P1,1,2'), null);
  // Gray コード: 隣り合う値(4095→0 の折り返しも)で1ビットだけ違う
  for (let k = 0; k < G.MOD; k++) {
    const x = G.gray(k) ^ G.gray((k + 1) % G.MOD);
    assert(x && !(x & (x - 1)), 'Gray コードが1ビット差になっていない');
    assert.strictEqual(G.ungray(G.gray(k)), k);
  }
  // 切り替え予定: 基準を取り直しても(4096 の折り返しをまたいでも)同じ時刻になる
  let ms = a.ms0;
  for (let j = 0; j < 300; j++) {
    const k = (a.k0 + j) % G.MOD;
    assert(Math.abs(G.showOf(a, k) - ms) < 1e-6, 'showOf が積算と合わない');
    const b = Object.assign({}, a, { k0: k, ms0: ms });
    assert(Math.abs(G.showOf(b, (a.k0 + 10) % G.MOD) - G.showOf(a, (a.k0 + 10) % G.MOD)) < 1e-6, '基準の取り直しで時刻が変わった');
    const gp = G.gap(a.seed, a.gmin, a.gmax, k);
    assert(gp >= 3 && gp <= 5);
    ms += gp * a.P;
  }
  // 画像として読めるか: 透視投影で斜めに写し、露光中の切り替え(ローリングシャッター)で帯の途中から k → k+1 に変わった画像でも
  // k か k+1 として読めること(QRの位置は jsQR で求める)
  const qr = qrcode(0, 'L'); qr.addData(G.encode(a)); qr.make();
  const n = qr.getModuleCount(), quiet = 4, IW = 640, IH = 480;
  const dark = (u, v, k) => {   // QRの幅=1 の座標
    if (u >= 0 && u < 1 && v >= 0 && v < 1) return qr.isDark(Math.floor(v * n), Math.floor(u * n));
    const g = G.gray(k);
    for (const c of G.cells) if (u >= c.x && u < c.x + G.CELL && v >= c.y && v < c.y + G.CELL) return c.bit === -1 || (c.bit >= 0 && ((g >> c.bit) & 1) === 1);
    return false;
  };
  // 正面幅 300px(余白込み)のスクリーンを縦軸まわりに th 度傾けて写す。split の行あたりで k → k+1 に変わる(幅40行で混ざる)
  function shot(k, thDeg, split) {
    const qz = quiet / n, W = 1 + 2 * qz, Hs = (G.height + 2 * qz) / W, S = 300, f = 2 * S, dist = 2, tn = Math.tan(thDeg * Math.PI / 180);
    const img = new Uint8ClampedArray(IW * IH * 4);
    for (let py = 0; py < IH; py++) {
      const mix = Math.min(1, Math.max(0, (py - split) / 40 + 0.5));   // この行の露光のうち k+1 だった割合
      for (let px = 0; px < IW; px++) {
        const r0 = px - IW / 2, r1 = py - IH / 2, lam = dist / (f - r0 * tn);
        const su = lam * r0 / Math.cos(thDeg * Math.PI / 180) + 0.5, sv = lam * r1 + Hs / 2;   // スクリーン上の位置(幅=1)
        let val = 110;
        if (su >= 0 && su <= 1 && sv >= 0 && sv <= Hs) {
          const qu = su * W - qz, qv = sv * W - qz;
          const dk = (dark(qu, qv, k) ? 1 - mix : 0) + (dark(qu, qv, (k + 1) % G.MOD) ? mix : 0);
          val = 215 - 175 * dk + (Math.random() - 0.5) * 6;
        }
        const i = (py * IW + px) * 4; img[i] = img[i + 1] = img[i + 2] = val; img[i + 3] = 255;
      }
    }
    return img;
  }
  let reads = 0, tot = 0;
  for (const th of [0, 30, 45]) for (const k of [5, 4095, 1234]) for (const split of [-1e9, IH * 0.69, IH * 0.74, IH * 0.79]) {
    const img = shot(k, th, split);
    const c = jsQR(img, IW, IH, { inversionAttempts: 'dontInvert' });
    tot++;
    if (!c) continue;
    assert.deepStrictEqual(G.decode(c.data), d);
    const L = c.location, r = G.sample(img, IW, IH, [L.topLeftCorner, L.topRightCorner, L.bottomRightCorner, L.bottomLeftCorner]);
    assert(r, 'カウンタ帯を読めない');
    assert(r.k === k || r.k === (k + 1) % G.MOD, '読み違い: ' + r.k + ' (正 ' + k + ')');
    // 輝度だけの画像(VideoFrame の Y 面と同じ形。1行の後ろに余白あり)でも同じ値を読む
    const ST = IW + 6, lum = new Uint8Array(ST * IH);
    for (let y = 0; y < IH; y++) for (let x = 0; x < IW; x++) lum[y * ST + x] = img[(y * IW + x) * 4 + 1];
    const cs = [L.topLeftCorner, L.topRightCorner, L.bottomRightCorner, L.bottomLeftCorner];
    assert.deepStrictEqual(G.sample(lum, IW, IH, cs, 1, ST), r, '輝度の画像で読んだ値が違う');
    // 2倍に拡大した画像(js/scan.js の resample。読み取り前の拡大と同じ)でも同じ値を読む
    const up = SC.resample(lum, IW, IH, 1, ST, 2);
    assert.strictEqual(G.sample(up.lum, up.w, up.h, cs.map((q) => ({ x: q.x * 2, y: q.y * 2 })), 1).k, r.k, '拡大した画像で読んだ値が違う');
    reads++;
  }
  console.log('独自方式: 斜め0/30/45°・露光中の切り替えありの画像 ' + tot + ' 枚中 ' + reads + ' 枚で k か k+1 を読めた(誤読なし)');
  assert(reads >= tot * 0.9, '独自方式の読み取り率が低い');
}
// 7) 読み取り前の拡大・縮小(js/scan.js): canvas の drawImage と同じ双線形。RGBA(緑)と輝度で同じ結果、等倍はそのまま
{
  const SC = require(path.join(__dirname, '../js/scan.js'));
  const w = 37, h = 23, lum = new Uint8Array(w * h).map((_, i) => (i * 97) % 251), rgba = new Uint8Array(w * h * 4);
  lum.forEach((v, i) => { rgba[i * 4] = 9; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = 200; rgba[i * 4 + 3] = 255; });
  for (const k of [0.5, 0.73, 1, 1.6, 2]) {
    const a = SC.resample(lum, w, h, 1, w, k), b = SC.resample(rgba, w, h, 4, w * 4, k);
    assert.deepStrictEqual(a, b, 'RGBA と輝度で結果が違う k=' + k);
    assert.strictEqual(a.w, Math.round(w * k));
    if (k === 1) assert.deepStrictEqual(Array.from(a.lum), Array.from(lum));
  }
  // 2倍: 出力 (1,0) は元の (0.25, 0) → 0.75*p0 + 0.25*p1
  const u = SC.resample(Uint8Array.from([0, 100]), 2, 1, 1, 2, 2);
  assert.deepStrictEqual(Array.from(u.lum), [0, 25, 75, 100, 0, 25, 75, 100]);   // 高さ1→2行
  const g = SC.toRGBA(Uint8Array.from([0, 77, 255]), 3, 1);
  assert.deepStrictEqual(Array.from(g.data), [0, 0, 0, 255, 77, 77, 77, 255, 255, 255, 255, 255]);
  console.log('読み取り前の拡大・縮小: OK');
}
// 8) ズーム(js/zoom.js): 切り出し範囲と自動ズーム
{
  const Z = require(path.join(__dirname, '../js/zoom.js'));
  const r = Z.crop(1920, 1080, 4, 0.98, 0.5);   // 端に寄せても画面からはみ出さない
  assert.strictEqual(r.sw, 480); assert.strictEqual(r.sx, 1440);
  assert.strictEqual(Z.scaleOf(1920), 0.5); assert.strictEqual(Z.scaleOf(480), 2); assert.strictEqual(Z.scaleOf(200), 2);
  assert.strictEqual(Z.searchRects(Z.crop(1920, 1080, 1, 0.5, 0.5)).length, 10);  // 全体 + 等倍タイル(3×3)
  assert.strictEqual(Z.searchRects(Z.crop(1920, 1080, 2, 0.5, 0.5)).length, 2);   // 切り出し + 中央を2倍に拡大
  const noOpt = { optMin: 1, optMax: 1 }, opt3 = { optMin: 1, optMax: 3 };
  const at = (ux, uy, size) => ({ ux, uy, hx: size / 2 / 1920, hy: size / 2 / 1080, size });
  // 中央の小さいコード(90px): 光学なしならデジタル4倍、光学3倍があれば光学3倍 + デジタル
  let st = Z.auto({ z: 1, opt: 1, cx: 0.5, cy: 0.5 }, noOpt, at(0.5, 0.5, 90), 0, 1920, 1080);
  assert.strictEqual(st.z, 4); assert.strictEqual(st.opt, 1);
  st = Z.auto({ z: 1, opt: 1, cx: 0.5, cy: 0.5 }, opt3, at(0.5, 0.5, 90), 0, 1920, 1080);
  assert.strictEqual(st.z, 4); assert.strictEqual(st.opt, 3); assert(Math.abs(Z.digital(st) - 4 / 3) < 1e-9);
  // 光学で寄った後(コードは 270px に写る)は、それ以上動かない
  const st2 = Z.auto(st, opt3, at(0.5, 0.5, 270), 0, 1920, 1080);
  assert.strictEqual(st2.z, st.z); assert.strictEqual(st2.opt, st.opt);
  // 端のコードは、光学で寄るとはみ出すので光学は控えめにし、デジタルの切り出しで追う
  st = Z.auto({ z: 1, opt: 1, cx: 0.5, cy: 0.5 }, opt3, at(0.85, 0.5, 90), 0, 1920, 1080);
  assert(st.opt < 1.3, '端のコードで光学ズームしすぎ: ' + st.opt);
  assert(st.cx > 0.85 && Z.digital(st) > 1);
  // 大きく写っているコードでは寄らない
  st = Z.auto({ z: 1, opt: 1, cx: 0.5, cy: 0.5 }, opt3, at(0.5, 0.5, 500), 0, 1920, 1080);
  assert.strictEqual(st.z, 1);
  // 見失ったら(MISS_OUT フレーム)1段引く。引くときは光学から戻す
  st = { z: 4, opt: 3, cx: 0.7, cy: 0.5 };
  assert.deepStrictEqual(Z.auto(st, opt3, null, Z.MISS_OUT - 1, 1920, 1080), st);
  const out = Z.auto(st, opt3, null, Z.MISS_OUT, 1920, 1080);
  assert.strictEqual(out.z, 2.5); assert.strictEqual(out.opt, 2.5); assert(out.cx < 0.7);
  console.log('ズーム: 切り出し・自動ズームの計算 OK');
}
console.log('ALL OK');
