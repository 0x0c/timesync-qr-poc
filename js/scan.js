/* 読み取りの重い部分(画像の縮小・拡大とコード探し)。スマホのメインスレッドと Worker(js/scan-worker.js)の両方で使う。
 * ブラウザ(window.SPScan / Worker の self.SPScan)と Node(require)の両方で読み込めます。
 *
 * 画像は「輝度(1画素1バイト, ch=1)」か「RGBA(ch=4)」のどちらか。
 *   輝度: カメラの映像を VideoFrame.copyTo で切り出したもの(YUV の Y 面。色変換も全体の取り込みもしないので速い)
 *   RGBA: VideoFrame が使えない端末の従来の取り込み(canvas の drawImage + getImageData)
 * job = { buf, w, h, ch, stride, k, formats }
 *   buf を幅 w・高さ h(1行 stride バイト)の画像として、k 倍に拡大・縮小してから zxing-wasm で探す(k = 1 ならそのまま)。
 *   返り値の corners は k 倍した画像の座標(呼び出し側の SPZoom.toVideo(corners, rect, k) で映像の座標に戻せる) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SPScan = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const G = typeof self !== 'undefined' ? self : globalThis;

  // zxing-wasm の設定(js/zx.js の read と同じ)。tryHarder・tryRotate は切っている(test/ の条件で成功数が変わらず、約1/3の時間になる)
  const OPTS = { tryInvert: false, tryHarder: false, tryRotate: false, maxNumberOfSymbols: 1 };
  const toPts = (p) => [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map((q) => ({ x: q.x, y: q.y }));

  // 画素 (x, y) の輝度。RGBA は緑チャンネル(SPGray.sample と同じ)
  // 拡大・縮小: canvas の drawImage(既定の画質)と同じく、出力の画素の中心を元画像の座標に戻して双線形で補間する
  function resample(src, w, h, ch, stride, k) {
    const ow = Math.max(1, Math.round(w * k)), oh = Math.max(1, Math.round(h * k));
    const out = new Uint8Array(ow * oh), c0 = ch === 4 ? 1 : 0;
    const xs0 = new Int32Array(ow), xs1 = new Int32Array(ow), fx = new Float32Array(ow);
    for (let x = 0; x < ow; x++) {
      let sx = (x + 0.5) / k - 0.5; if (sx < 0) sx = 0; if (sx > w - 1) sx = w - 1;
      const i = Math.floor(sx); xs0[x] = i * ch + c0; xs1[x] = Math.min(w - 1, i + 1) * ch + c0; fx[x] = sx - i;
    }
    for (let y = 0; y < oh; y++) {
      let sy = (y + 0.5) / k - 0.5; if (sy < 0) sy = 0; if (sy > h - 1) sy = h - 1;
      const j = Math.floor(sy), fy = sy - j, r0 = j * stride, r1 = Math.min(h - 1, j + 1) * stride, o = y * ow;
      for (let x = 0; x < ow; x++) {
        const a = src[r0 + xs0[x]], b = src[r0 + xs1[x]], c = src[r1 + xs0[x]], d = src[r1 + xs1[x]], f = fx[x];
        const t = a + (b - a) * f, u = c + (d - c) * f;
        out[o + x] = (t + (u - t) * fy + 0.5) | 0;
      }
    }
    return { lum: out, w: ow, h: oh };
  }
  // 輝度(詰めて並んだ w×h)を zxing-wasm に渡せる形(RGBA の灰色)にする。zxing 側で輝度に戻すと元の値と同じになる
  function toRGBA(lum, w, h) {
    const px = new Uint8ClampedArray(w * h * 4), u = new Uint32Array(px.buffer);
    for (let i = 0; i < u.length; i++) u[i] = 0xff000000 | (lum[i] * 0x010101);
    return { width: w, height: h, data: px };
  }
  // job の画像を zxing-wasm に渡す形にする
  function prepare(job) {
    const { buf, w, h, ch, k } = job, stride = job.stride || w * ch, src = new Uint8Array(buf.buffer || buf, buf.byteOffset || 0);
    if (ch === 4 && k === 1 && stride === w * 4) return { width: w, height: h, data: new Uint8ClampedArray(src.buffer, src.byteOffset, w * h * 4) };
    if (ch === 1 && k === 1) {
      if (stride === w) return toRGBA(src, w, h);
      const lum = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) lum.set(src.subarray(y * stride, y * stride + w), y * w);
      return toRGBA(lum, w, h);
    }
    const r = resample(src, w, h, ch, stride, k);
    return toRGBA(r.lum, r.w, r.h);
  }
  // コードを1つ探して読む。{ text, format, corners } か null
  async function locate(job) {
    const img = prepare(job);
    const r = await G.ZXingWASM.readBarcodes(img, Object.assign({ formats: job.formats || ['QRCode', 'DataMatrix'] }, OPTS));
    const c = r.find((x) => x.isValid);
    return c ? { text: c.text, format: c.format, corners: toPts(c.position) } : null;
  }

  return { OPTS, resample, toRGBA, prepare, locate };
});
