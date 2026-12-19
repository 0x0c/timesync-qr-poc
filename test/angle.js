/* 実験: スクリーンのQRを斜めから撮ったとき、どの角度まで jsQR で読めるか
 *   node test/angle.js
 * カメラ画像(960x720)に、縦軸まわりに θ 度(+横軸まわりに10度)傾けたQRを透視投影で描き、少しぼかす。
 * phone.js の2つの読み方を比べる:
 *   縮小    : 画面全体を半分に縮小して読む(従来の読み方に相当)
 *   中央等倍: 中央の半分を等倍で切り出して読む
 * QRが小さく写るほど、また斜めになるほど、縮小でモジュールが潰れて読めなくなる。 */
const path = require('path');
const qrcode = require(path.join(__dirname, '../vendor/qrcode.js'));
const jsQR = require(path.join(__dirname, '../vendor/jsQR.js'));
const SP = require(path.join(__dirname, '../js/common.js'));

const IW = 960, IH = 720;

// 正面から見たときの幅が W px のQR(余白4モジュール込み)を、θ, φ 度傾けて描く。blur は 3x3 ぼかしの回数
function render(qr, W, thDeg, phDeg, blur) {
  const n = qr.getModuleCount(), N = n + 8, d = 2, f = W * d;
  const th = thDeg * Math.PI / 180, ph = phDeg * Math.PI / 180;
  const nx = Math.sin(th) * Math.cos(ph), ny = Math.sin(ph), nz = -Math.cos(th) * Math.cos(ph); // 面の法線
  const ex = [Math.cos(th), 0, Math.sin(th)];                                                   // 面内の横方向
  const ey = [ny * ex[2] - nz * ex[1], nz * ex[0] - nx * ex[2], nx * ex[1] - ny * ex[0]];        // 面内の縦方向
  let g = new Uint8ClampedArray(IW * IH);
  for (let py = 0; py < IH; py++) for (let px = 0; px < IW; px++) {
    const r = [px - IW / 2 + 0.5, py - IH / 2 + 0.5, f];
    const t = (nz * d) / (nx * r[0] + ny * r[1] + nz * r[2]);   // 視線と面(中心 (0,0,d))の交点
    const P = [t * r[0], t * r[1], t * r[2] - d];
    const x = P[0] * ex[0] + P[1] * ex[1] + P[2] * ex[2], y = -(P[0] * ey[0] + P[1] * ey[1] + P[2] * ey[2]);
    let v = 110;                                                // スクリーン外(ベゼル・背景)
    if (Math.abs(x) <= 0.5 && Math.abs(y) <= 0.5) {
      const mx = Math.floor((x + 0.5) * N) - 4, my = Math.floor((y + 0.5) * N) - 4;
      v = mx >= 0 && my >= 0 && mx < n && my < n && qr.isDark(my, mx) ? 40 : 215; // 画面の黒は真っ黒にならない
    }
    g[py * IW + px] = v;
  }
  for (let k = 0; k < blur; k++) {
    const b = new Uint8ClampedArray(g.length);
    for (let y = 1; y < IH - 1; y++) for (let x = 1; x < IW - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += g[(y + dy) * IW + x + dx];
      b[y * IW + x] = s / 9;
    }
    g = b;
  }
  return g;
}

function toRGBA(g, w, h) {
  const o = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = g[i]; o[i * 4 + 3] = 255; }
  return o;
}
function shrink(g) {   // 縮小(2x2平均)
  const w = IW / 2, h = IH / 2, o = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    o[y * w + x] = (g[2 * y * IW + 2 * x] + g[2 * y * IW + 2 * x + 1] + g[(2 * y + 1) * IW + 2 * x] + g[(2 * y + 1) * IW + 2 * x + 1]) / 4;
  return o;
}
function center(g) {   // 中央の半分を等倍で切り出し
  const w = IW / 2, h = IH / 2, o = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o[y * w + x] = g[(y + h / 2) * IW + x + w / 2];
  return o;
}
const reads = (g) => !!jsQR(toRGBA(g, IW / 2, IH / 2), IW / 2, IH / 2, { inversionAttempts: 'dontInvert' });

const qr = qrcode(0, 'L'); qr.addData(SP.encode(1234567, 1264567)); qr.make();
const angles = [0, 30, 45, 55, 60, 65];
console.log('QR ' + qr.getModuleCount() + 'x' + qr.getModuleCount() + ' モジュール / カメラ画像 ' + IW + 'x' + IH + ' / ○=読めた ×=読めない');
for (const W of [110, 140, 180]) {
  const a = [], b = [];
  for (const th of angles) {
    const g = render(qr, W, th, 10, 1);
    a.push(th + '°' + (reads(shrink(g)) ? '○' : '×'));
    b.push(th + '°' + (reads(center(g)) ? '○' : '×'));
  }
  console.log('正面幅 ' + W + 'px  縮小: ' + a.join(' ') + '  | 中央等倍: ' + b.join(' '));
}
