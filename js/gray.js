/* 独自方式「固定QR + Grayコードのカウンタ帯」の共通部品(マスターの描画・スマホの読み取り・Nodeテスト)
 * ブラウザ(window.SPGray)と Node(require)の両方で使えます。
 *
 * なぜ: QRは切り替えのたびに大半のモジュールが入れ替わるので、カメラの露光中に切り替わると
 *   「上半分は前のQR・下半分は次のQR」の画像になって読めない。
 *   この方式では、QR(位置合わせ用。中身は約1秒ごとにしか変わらない)の下に大きなセルを並べ、
 *   切り替えごとに 1 増えるカウンタ k を Gray コードで表示する。Gray コードは隣り合う値で1ビットしか違わないので、
 *   露光中に切り替わっても変わるセルは1個だけで、k か k+1 のどちらかとして必ず読める。
 *
 * カウンタ k から表示時刻(ショー時刻)を出す:
 *   マスターは切り替えを vsync(画面の更新)単位で行い、間隔(フレーム数)は seed から決まる擬似乱数(gmin〜gmax)。
 *   固定QR に「基準 k0 の表示時刻 ms0・1フレームの長さ P・seed・gmin・gmax」を載せ、
 *   端末は show(k) = ms0 + P × (k0 から k までのフレーム数) で計算する。
 *   マスターは約1秒ごとに基準を取り直す(P の見積もりずれが積み重ならないように)。
 *
 * 固定QRのペイロード: "P2,<ms0>,<k0>,<P(µs)>,<gmin>,<gmax>,<seed>,<startMs>,<loop>[,<hop>,<errMs>]"
 *   hop・errMs は中継(同期済みのスマホが出す)ときだけ付く。意味は js/common.js の P1 と同じ(段数と累積誤差ms)
 *
 * 帯の形(QRの幅を1とした単位): QRの下に 0.1 あけて、1/7 角のセルを 2行×7列。
 *   左端の列は基準(上=黒、下=白)。残り 2×6=12 セルが 12bit のカウンタ(k mod 4096)。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SPGray = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BITS = 12, MOD = 1 << BITS;
  const GAP = 0.1, COLS = 7, ROWS = 2, CELL = 1 / COLS;
  const gray = (k) => (k ^ (k >> 1)) & (MOD - 1);
  const ungray = (g) => { let k = 0; for (; g; g >>= 1) k ^= g; return k; };

  function encode(a) {
    return 'P2,' + Math.round(a.ms0) + ',' + (a.k0 & (MOD - 1)) + ',' + Math.round(a.P * 1000) + ',' + a.gmin + ',' + a.gmax + ',' + (a.seed >>> 0) + ',' +
      Math.round(a.startMs || 0) + ',' + (a.loop ? 1 : 0) + (a.hop > 0 ? ',' + Math.round(a.hop) + ',' + Math.ceil(a.errMs || 0) : '');
  }
  function decode(text) {
    const m = /^P2,(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),([01])(?:,(\d+),(\d+))?$/.exec(text || '');
    if (!m) return null;
    return { ms0: +m[1], k0: +m[2], P: +m[3] / 1000, gmin: +m[4], gmax: +m[5], seed: +m[6], startMs: +m[7], loop: m[8] === '1', hop: m[9] ? +m[9] : 0, errMs: m[10] ? +m[10] : 0 };
  }

  // k 番目の切り替えから次の切り替えまでのフレーム数(seed と k mod 4096 だけで決まる)
  function gap(seed, gmin, gmax, k) {
    let h = (Math.imul((k & (MOD - 1)) + 1, 0x9e3779b1) ^ seed) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return gmin + (h % (gmax - gmin + 1));
  }
  // カウンタ値 k(mod 4096)の表示時刻。基準 k0 との差は ±2048 の範囲で解釈する
  function showOf(a, k) {
    let d = ((k - a.k0) % MOD + MOD) % MOD;
    if (d >= MOD / 2) d -= MOD;
    let fr = 0;
    if (d >= 0) for (let j = 0; j < d; j++) fr += gap(a.seed, a.gmin, a.gmax, a.k0 + j);
    else for (let j = d; j < 0; j++) fr -= gap(a.seed, a.gmin, a.gmax, a.k0 + j + MOD);
    return a.ms0 + fr * a.P;
  }

  // 帯のセル(QRの幅=1 の座標、左上が QR の左上)。bit: -1 = 黒の基準 / -2 = 白の基準 / 0〜11 = カウンタのビット
  const cells = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++)
    cells.push({ x: c * CELL, y: 1 + GAP + r * CELL, bit: c === 0 ? (r === 0 ? -1 : -2) : r * (COLS - 1) + (c - 1) });
  const height = 1 + GAP + ROWS * CELL;   // 帯まで含めた高さ(QRの幅=1)

  // 描画(ブラウザ)。qr は qrcode.js のオブジェクト(isDark, getModuleCount)。quiet は余白(モジュール数)
  function draw(cv, qr, k, px) {
    const ctx = cv.getContext('2d');
    const n = qr.getModuleCount(), quiet = 4;
    px = px || 8;
    const S = n * px, q = quiet * px;
    const w = S + q * 2, h = Math.round(S * height) + q * 2;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect(q + c * px, q + r * px, px, px);
    const g = gray(k);
    for (const cl of cells) {
      const dark = cl.bit === -1 || (cl.bit >= 0 && ((g >> cl.bit) & 1));
      if (!dark) continue;
      // セルの境界は丸めて隙間ができないようにする
      const x0 = Math.round(q + cl.x * S), y0 = Math.round(q + cl.y * S), x1 = Math.round(q + (cl.x + CELL) * S), y1 = Math.round(q + (cl.y + CELL) * S);
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
  }

  // QRの4隅(画像上の点 {x,y}: 左上・右上・右下・左下)から、QR座標 → 画像座標の射影変換を作る
  function homography(corners) {
    const src = [[0, 0], [1, 0], [1, 1], [0, 1]], A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], u = corners[i].x, v = corners[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    for (let c = 0; c < 8; c++) {
      let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
      if (Math.abs(A[c][c]) < 1e-12) return null;
      for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
    }
    const h = b.map((v, i) => v / A[i][i]);
    return (x, y) => { const w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
  }

  // 帯を読む。rgba: 画像(RGBA)、corners: QRの4隅。読めたら { k, contrast }、帯が画像外・コントラスト不足なら null
  // ch・stride: 画像が輝度(1画素1バイト)なら ch = 1。stride は1行のバイト数(省略時は w × ch)
  function sample(rgba, w, h, corners, ch, stride) {
    ch = ch || 4; stride = stride || w * ch;
    const c0 = ch === 4 ? 1 : 0;
    const H = homography(corners);
    if (!H) return null;
    // セルの中央 60% を 4×4 点で平均(RGBA なら緑チャンネル)
    const mean = (cl) => {
      let s = 0, n = 0;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
        const [x, y] = H(cl.x + CELL * (0.2 + 0.2 * i), cl.y + CELL * (0.2 + 0.2 * j));
        const xi = Math.round(x), yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= w || yi >= h) return NaN;
        s += rgba[yi * stride + xi * ch + c0]; n++;
      }
      return s / n;
    };
    const v = cells.map(mean);
    if (v.some((x) => !(x === x))) return null;
    const black = v[cells.findIndex((c) => c.bit === -1)], white = v[cells.findIndex((c) => c.bit === -2)];
    const contrast = white - black;
    if (contrast < 25) return null;
    const thr = (black + white) / 2;
    let g = 0;
    cells.forEach((c, i) => { if (c.bit >= 0 && v[i] < thr) g |= 1 << c.bit; });
    return { k: ungray(g), contrast };
  }

  return { BITS, MOD, gray, ungray, encode, decode, gap, showOf, cells, height, CELL, draw, homography, sample };
});
