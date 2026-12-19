/* 実験: 遠くのスクリーンのコードが小さく写ったとき、どの大きさまで読めるか(ズーム機能 js/zoom.js の効果を見る)
 *   node test/zoom.mjs            (TH=35 で斜め35°、SIZES=60,70,... で大きさ、TRIALS で回数を変えられる)
 * 1920x1080 のカメラ画像に、正面幅 S px(余白4モジュール込み)のコードを描く(3x3 スーパーサンプリング、ぼかし σ=0.9px、ノイズ σ=4)。
 * 読み方を比べる:
 *   現行          : 全体を960pxに縮小 / 中央の半分を等倍、のどちらかで読めたら○(ズーム機能の前の phone.js)
 *   デジタル等倍   : コードの周り(コードの約3倍の範囲)を等倍で切り出す
 *   デジタル×2/×3 : 同じ範囲を2倍/3倍に拡大して読む(js/zoom.js は2倍まで)
 * 光学ズーム(や 4K 撮影)は実際に画素が増えるので、「倍率 × 正面幅」で読めるかを見ればよい(×2 なら同じ距離で幅が2倍)。
 * zxing-wasm は vendor/zxing-wasm/full.js(ブラウザ用)を Node で読み込んで使う。 */
import fs from 'fs';
import vm from 'vm';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const R = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
vm.runInThisContext(fs.readFileSync(R + '/vendor/zxing-wasm/full.js', 'utf8'));
const { writeBarcode, readBarcodes, prepareZXingModule } = globalThis.ZXingWASM;
const jsQR = require(R + '/vendor/jsQR.js'), qrcode = require(R + '/vendor/qrcode.js');
const SP = require(R + '/js/common.js'), SPGray = require(R + '/js/gray.js');
await prepareZXingModule({ overrides: { wasmBinary: fs.readFileSync(R + '/vendor/zxing-wasm/zxing_full.wasm').buffer }, fireImmediately: true });
const IW = 1920, IH = 1080;
let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = () => { let s = 0; for (let i = 0; i < 6; i++) s += rnd(); return (s - 3) * 1.41; };

// 記号: { w, h(モジュール), dark(x,y) 連続座標可 }
function qrSym(text) { const q = qrcode(0, 'L'); q.addData(text); q.make(); const n = q.getModuleCount(); return { w: n, h: n, dark: (x, y) => { x = Math.floor(x); y = Math.floor(y); return x >= 0 && y >= 0 && x < n && y < n && q.isDark(y, x); }, n }; }
async function dmSym(text) { const r = await writeBarcode(text, { format: 'DataMatrix', options: 'forceSquare', addQuietZones: false }); const { width: w, height: h, data } = r.symbol; return { w, h, dark: (x, y) => { x = Math.floor(x); y = Math.floor(y); return x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 0; }, n: w }; }
function graySym(text, k) { const q = qrSym(text), n = q.n, g = SPGray.gray(k);
  return { w: n, h: n * SPGray.height, n, dark: (x, y) => { if (y < n) return q.dark(x, y); const u = x / n, v = y / n;
    for (const c of SPGray.cells) if (u >= c.x && u < c.x + SPGray.CELL && v >= c.y && v < c.y + SPGray.CELL) return c.bit === -1 || (c.bit >= 0 && ((g >> c.bit) & 1) === 1); return false; } }; }

// 正面幅 S px(余白4モジュール込み)、縦軸まわり th 度、面内回転 rot 度、中心 (cx,cy)。3x3 スーパーサンプリング + ぼかし + ノイズ
function render(sym, S, th, rot, cx, cy, blurSigma, noise) {
  const quiet = 4, W = sym.w + quiet * 2, H = sym.h + quiet * 2, mpx = S / W; // 正面のときの 1モジュールの px
  const d = 3, f = S * d; // 記号の幅 1 を距離 d に置く → 正面幅 S px
  const t = th * Math.PI / 180, cr = Math.cos(rot * Math.PI / 180), sr = Math.sin(rot * Math.PI / 180);
  const g = new Float32Array(IW * IH).fill(110);
  const half = S * Math.max(1, H / W) * 0.8 + 6, x0 = Math.max(0, Math.floor(cx - half)), x1 = Math.min(IW, Math.ceil(cx + half)), y0 = Math.max(0, Math.floor(cy - half)), y1 = Math.min(IH, Math.ceil(cy + half));
  for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) {
    let s = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
      let rx = px + (a + 0.5) / 3 - cx, ry = py + (b + 0.5) / 3 - cy;
      const qx = cr * rx + sr * ry, qy = -sr * rx + cr * ry;          // 面内回転を戻す
      // 視線 (qx,qy,f) と、中心 (0,0,d)・縦軸まわりに t 傾いた面の交点
      const nx = Math.sin(t), nz = -Math.cos(t);
      const tt = (nz * d) / (nx * qx + nz * f);
      const X = tt * qx, Y = tt * qy, Z = tt * f - d;
      const u = X * Math.cos(t) + Z * Math.sin(t), v = Y;             // 面内座標(幅1)
      let val = 110;
      if (Math.abs(u) <= 0.5 && Math.abs(v) <= H / W / 2) {
        const mx = (u + 0.5) * W - quiet, my = (v + H / W / 2) * W - quiet;
        val = sym.dark(mx, my) ? 40 : 215;
      }
      s += val;
    }
    g[py * IW + px] = s / 9;
  }
  // ガウスぼかし(分離)
  const r = Math.ceil(blurSigma * 3), k = []; let ks = 0; for (let i = -r; i <= r; i++) { const v = Math.exp(-i * i / (2 * blurSigma * blurSigma)); k.push(v); ks += v; }
  const tmp = new Float32Array(g);
  const X0 = Math.max(0, x0 - r), X1 = Math.min(IW, x1 + r), Y0 = Math.max(0, y0 - r), Y1 = Math.min(IH, y1 + r);
  for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) { let s = 0; for (let i = -r; i <= r; i++) s += g[y * IW + Math.min(IW - 1, Math.max(0, x + i))] * k[i + r]; tmp[y * IW + x] = s / ks; }
  for (let y = Y0; y < Y1; y++) for (let x = X0; x < X1; x++) { let s = 0; for (let i = -r; i <= r; i++) s += tmp[Math.min(IH - 1, Math.max(0, y + i)) * IW + x] * k[i + r]; g[y * IW + x] = s / ks; }
  const out = new Uint8ClampedArray(IW * IH);
  for (let i = 0; i < out.length; i++) out[i] = g[i] + gauss() * noise;
  return { g: out, mpx };
}
// 切り出して拡大縮小(drawImage 相当: 縮小は面積平均、拡大は双線形)→ RGBA
function grab(g, sx, sy, sw, sh, sc) {
  const w = Math.round(sw * sc), h = Math.round(sh * sc), o = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v;
    if (sc < 1) { const n = Math.round(1 / sc); let s = 0; for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) s += g[(Math.floor(sy) + y * n + b) * IW + Math.floor(sx) + x * n + a]; v = s / (n * n); }
    else { const fx = sx + (x + 0.5) / sc - 0.5, fy = sy + (y + 0.5) / sc - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy;
      const p = (xx, yy) => g[Math.min(IH - 1, Math.max(0, yy)) * IW + Math.min(IW - 1, Math.max(0, xx))];
      v = (p(ix, iy) * (1 - ax) + p(ix + 1, iy) * ax) * (1 - ay) + (p(ix, iy + 1) * (1 - ax) + p(ix + 1, iy + 1) * ax) * ay; }
    const i = (y * w + x) * 4; o[i] = o[i + 1] = o[i + 2] = v; o[i + 3] = 255;
  }
  return { data: o, width: w, height: h, colorSpace: 'srgb' };
}
async function read(lib, img) {
  if (lib === 'zxing') { const r = await readBarcodes(img, { formats: ['QRCode', 'DataMatrix'], tryInvert: false, maxNumberOfSymbols: 1 }); const c = r.find((x) => x.isValid);
    return c ? { text: c.text, corners: [c.position.topLeft, c.position.topRight, c.position.bottomRight, c.position.bottomLeft] } : null; }
  const c = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' }); if (!c) return null; const L = c.location;
  return { text: c.data, corners: [L.topLeftCorner, L.topRightCorner, L.bottomRightCorner, L.bottomLeftCorner] };
}
// 読み方: 切り出し(中心 cx,cy、幅 sw)と倍率 sc
const STRATS = {
  '現行(全体縮小 or 中央1/2等倍)': (cx, cy) => [[0, 0, IW, IH, 0.5], [IW / 4, IH / 4, IW / 2, IH / 2, 1]],
  'デジタル等倍(コード周り)': (cx, cy, S) => [cropAround(cx, cy, S, 1)],
  'デジタル×2拡大': (cx, cy, S) => [cropAround(cx, cy, S, 2)],
  'デジタル×3拡大': (cx, cy, S) => [cropAround(cx, cy, S, 3)],
};
function cropAround(cx, cy, S, up) { // コードの約3倍の範囲(16:9)、出力幅は最大960
  let sw = Math.max(S * 3 * 16 / 9, 160), sc = Math.min(up, 960 / sw); sw = Math.min(sw, IW); const sh = sw * 9 / 16;
  const sx = Math.max(0, Math.min(IW - sw, cx - sw / 2)), sy = Math.max(0, Math.min(IH - sh, cy - sh / 2));
  return [sx, sy, sw, sh, sc];
}
const text = SP.encode(1234567, 1264567, true), gtext = SPGray.encode({ ms0: 1234567, k0: 100, P: 16.667, gmin: 3, gmax: 5, seed: 12345, startMs: 1264567, loop: true });
const syms = { QR: qrSym(text), 'Data Matrix': await dmSym(text), '独自(固定QR+帯)': graySym(gtext, 1234) };
const sizes = (process.env.SIZES || '28,34,40,48,56,64,76,90,110').split(',').map(Number), trials = +(process.env.TRIALS || 8), th = +(process.env.TH || 0);
console.log('画像 ' + IW + 'x' + IH + ' / 傾き ' + th + '° / ぼかし σ=0.9px / ノイズ σ=4 / 各 ' + trials + ' 回 / 数字 = 読めた回数');
for (const [sn, sym] of Object.entries(syms)) for (const lib of ['zxing', 'jsqr']) {
  if (sn === 'Data Matrix' && lib === 'jsqr') continue;
  console.log('\n■ ' + sn + '(' + sym.w + 'x' + sym.h + 'モジュール)× ' + lib + '\n  正面幅px(余白込み): ' + sizes.join(' '));
  const rows = Object.fromEntries(Object.keys(STRATS).map((k) => [k, []]));
  for (const S of sizes) {
    const cnt = Object.fromEntries(Object.keys(STRATS).map((k) => [k, 0]));
    for (let t = 0; t < trials; t++) {
      const cx = IW / 2 + (rnd() - 0.5) * 300, cy = IH / 2 + (rnd() - 0.5) * 160;
      const { g } = render(sym, S, th + (rnd() - 0.5) * 6, (rnd() - 0.5) * 10, cx, cy, 0.9, 4);
      for (const [k, f] of Object.entries(STRATS)) {
        let ok = false;
        for (const [sx, sy, sw, sh, sc] of f(cx, cy, S)) {
          const img = grab(g, sx, sy, sw, sh, sc), c = await read(lib, img);
          if (!c) continue;
          if (sn.startsWith('独自')) { const a = SPGray.decode(c.text), s = a && SPGray.sample(img.data, img.width, img.height, c.corners); ok = !!(s && s.k === 1234); }
          else ok = c.text === text;
          if (ok) break;
        }
        if (ok) cnt[k]++;
      }
    }
    for (const k in cnt) rows[k].push(cnt[k]);
  }
  for (const k in rows) console.log('  ' + rows[k].map((v) => String(v).padStart(3)).join('') + '  ' + k);
}
