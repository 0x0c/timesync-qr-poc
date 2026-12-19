/* 共通ロジック: ペイロード形式・時計補正の推定(演出は js/demo-fx.js)
 * ブラウザ(window.SP)と Node(require)の両方で使えます。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SP = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- ペイロード ----------
   * "P1,<showMs>,<startMs>[,1]"
   *   showMs : このQRを表示し始めた時点の「ショー時刻」(ms, マスター画面の時計)
   *   startMs: ショー開始時刻T(ショー時刻, ms)。未設定は 0
 *   末尾に ",1" が付いたらショーを無限ループ(無ければ30秒で終了) */
  function encode(showMs, startMs, loop) {
    return 'P1,' + Math.round(showMs) + ',' + Math.round(startMs || 0) + (loop ? ',1' : '');
  }
  function decode(text) {
    const m = /^P1,(\d+),(\d+)(?:,([01]))?$/.exec(text || '');
    return m ? { showMs: +m[1], startMs: +m[2], loop: m[3] === '1' } : null;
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
    constructor() { this.prev = null; this.intervals = []; this.frames = 0; this.startMs = 0; this.loop = false; }
    add(capMs, payload) {
      this.frames++;
      if (payload.startMs) this.startMs = payload.startMs;
      this.loop = !!payload.loop;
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

  return { encode, decode, OffsetEstimator };
});
