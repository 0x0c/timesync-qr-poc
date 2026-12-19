/* 共通ロジック: ペイロード形式・時計補正の推定(演出は js/demo-fx.js)
 * ブラウザ(window.SP)と Node(require)の両方で使えます。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SP = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- ペイロード ----------
   * "P1,<showMs>,<startMs>[,<loop>[,<hop>,<errMs>]]"
   *   showMs : このQRを表示し始めた時点の「ショー時刻」(ms, マスター画面の時計)
   *   startMs: ショー開始時刻T(ショー時刻, ms)。未設定は 0
   *   loop   : 1 ならショーを無限ループ(無いか 0 なら30秒で終了)
   *   hop    : 中継の段数。マスターが出すQRは 0(省略)。同期済みのスマホが出すQRは「そのスマホの段数」(1, 2, …)
   *   errMs  : 中継したスマホの累積誤差(±ms, 切り上げ)。これを読んだ端末は自分の推定誤差にこれを足す
   * マスターが QR(従来)方式のときのQRは従来どおり "P1,<showMs>,<startMs>[,1]" で、古い版のスマホでも読める(既定の独自方式は js/gray.js の P2)。 */
  function encode(showMs, startMs, loop, hop, errMs) {
    let s = 'P1,' + Math.round(showMs) + ',' + Math.round(startMs || 0);
    if (hop > 0) return s + ',' + (loop ? 1 : 0) + ',' + Math.round(hop) + ',' + Math.ceil(errMs || 0);
    return s + (loop ? ',1' : '');
  }
  function decode(text) {
    const m = /^P1,(\d+),(\d+)(?:,([01])(?:,(\d+),(\d+))?)?$/.exec(text || '');
    return m ? { showMs: +m[1], startMs: +m[2], loop: m[3] === '1', hop: m[4] ? +m[4] : 0, errMs: m[5] ? +m[5] : 0 } : null;
  }

  /* ---------- 時計オフセット推定 ----------
   * offset = ショー時刻 - この端末の時計(performance.now)。
   * 端末は「撮影した各フレーム(撮影時刻 cap, 読めたQR)」を順に入れる。
   * QRが切り替わった瞬間(=表示開始 showMs)は、直前フレームの撮影時刻 capPrev と
   * 切り替え後の最初のフレームの撮影時刻 cap の間にあるので
   *   offset ∈ ( showMs - cap , showMs - capPrev ]
   * この区間を切り替えごとに求め、共通部分を取るとフレーム間隔より細かく絞れる。
   * ただし外れた区間(撮影時刻のずれ、混ざったフレームの誤読など)が1つでも入ると共通部分は空になり、
   * 以後ずっと絞れなくなる。そこで「いちばん多くの区間が重なる点」を求め、その点を含む区間だけで
   * 共通部分を取る(外れた区間は捨てる)。重なりが過半数に届かないときだけ中点の中央値にフォールバックする。 */
  class OffsetEstimator {
    constructor() { this.prev = null; this.intervals = []; this.frames = 0; this.startMs = 0; this.loop = false; this.hop = 0; this.upErr = 0; }
    add(capMs, payload) {
      this.frames++;
      if (payload.startMs) this.startMs = payload.startMs;
      this.loop = !!payload.loop;
      // 読んでいるQRの出どころ(マスター=0段 / 同期済みスマホ=その段数)と、その時点までの累積誤差
      const src = (payload.hop || 0) + ',' + (payload.errMs || 0);
      if (this.src !== undefined && this.src !== src) { this.intervals = []; this.prev = null; }  // 別の画面に向け直したら最初から
      this.src = src; this.hop = payload.hop || 0; this.upErr = payload.errMs || 0;
      const p = this.prev;
      if (p && payload.showMs !== p.showMs && payload.showMs > p.showMs) {
        // 直前フレームでは前のQRが見えていて、このフレームで次のQRに変わっていた
        const lo = payload.showMs - capMs, hi = payload.showMs - p.capMs;
        if (hi > lo) this.intervals.push([lo, hi]);
      }
      this.prev = { capMs, showMs: payload.showMs };
    }
    get count() { return this.intervals.length; }
    result() {
      const iv = this.intervals;
      if (iv.length < 2) return null;
      // 区間の端を並べて走査し、重なりの数が最大になる位置を探す(同じ位置では終わりを先に数える)
      const ev = [];
      iv.forEach(([lo, hi]) => { ev.push([lo, 1]); ev.push([hi, -1]); });
      ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let cur = 0, best = 0, at = 0;
      for (let i = 0; i < ev.length; i++) {
        cur += ev[i][1];
        if (cur > best && i + 1 < ev.length) { best = cur; at = (ev[i][0] + ev[i + 1][0]) / 2; }
      }
      if (best >= 2 && best * 2 > iv.length) {
        const use = iv.filter((x) => x[0] <= at && at <= x[1]);
        const lo = Math.max.apply(null, use.map((x) => x[0]));
        const hi = Math.min.apply(null, use.map((x) => x[1]));
        return { offset: (lo + hi) / 2, halfWidth: (hi - lo) / 2, method: best === iv.length ? 'intersect' : 'consensus', n: best, total: iv.length };
      }
      const mids = iv.map((x) => (x[0] + x[1]) / 2).sort((a, b) => a - b);
      const med = mids[mids.length >> 1];
      const dev = mids.map((m) => Math.abs(m - med)).sort((a, b) => a - b)[mids.length >> 1];
      return { offset: med, halfWidth: Math.max(8, dev * 3), method: 'median', n: iv.length, total: iv.length };
    }
  }

  /* ---------- 表示用タイムコード ----------
   * ショー時刻(ms)を「時:分:秒.小数」(例: 00:01:23.45)にする。digits は秒の小数桁(既定2 = 1/100秒)。
   * フレーム番号(:FF)ではなく小数秒なのは、ms 単位のずれを見比べるため。表示専用で、QRの中身は ms のまま。 */
  function tc(ms, digits) {
    const d = digits == null ? 2 : digits, u = Math.pow(10, d);
    let t = Math.round(Math.abs(ms) * u / 1000);  // 1/u 秒単位
    const f = t % u; t = (t - f) / u;
    const p2 = (v) => String(v).padStart(2, '0');
    return (ms < 0 && (t || f) ? '-' : '') + p2(Math.floor(t / 3600)) + ':' + p2(Math.floor(t / 60) % 60) + ':' + p2(t % 60) +
      (d ? '.' + String(f).padStart(d, '0') : '');
  }

  return { encode, decode, OffsetEstimator, tc };
});
