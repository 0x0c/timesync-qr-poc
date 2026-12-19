/* 共通ロジック: ペイロード形式・時計補正の推定・演出タイムライン
 * ブラウザ(window.SP)と Node(require)の両方で使えます。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SP = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- ペイロード ----------
   * "P1,<showMs>,<startMs>"
   *   showMs : このQRを表示し始めた時点の「ショー時刻」(ms, マスター画面の時計)
   *   startMs: 曲の開始時刻T(ショー時刻, ms)。未設定は 0 */
  function encode(showMs, startMs) {
    return 'P1,' + Math.round(showMs) + ',' + Math.round(startMs || 0);
  }
  function decode(text) {
    const m = /^P1,(\d+),(\d+)$/.exec(text || '');
    return m ? { showMs: +m[1], startMs: +m[2] } : null;
  }

  /* ---------- 時計オフセット推定 ----------
   * offset = ショー時刻 - この端末の時計(performance.now)。
   * 端末は「撮影した各フレーム(撮影時刻 cap, 読めたQR)」を順に入れる。
   * QRが切り替わった瞬間(=表示開始 showMs)は、直前フレームの撮影時刻 capPrev と
   * 切り替え後の最初のフレームの撮影時刻 cap の間にあるので
   *   offset ∈ ( showMs - cap , showMs - capPrev ]
   * この区間を切り替えごとに求め、共通部分を取るとフレーム間隔より細かく絞れる。
   * ノイズで共通部分が空になったら、各区間の中点の中央値にフォールバックする。 */
  class OffsetEstimator {
    constructor() { this.prev = null; this.intervals = []; this.frames = 0; this.startMs = 0; }
    add(capMs, payload) {
      this.frames++;
      if (payload.startMs) this.startMs = payload.startMs;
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
      const lo = Math.max.apply(null, iv.map((x) => x[0]));
      const hi = Math.min.apply(null, iv.map((x) => x[1]));
      if (hi > lo) return { offset: (lo + hi) / 2, halfWidth: (hi - lo) / 2, method: 'intersect', n: iv.length };
      const mids = iv.map((x) => (x[0] + x[1]) / 2).sort((a, b) => a - b);
      const med = mids[mids.length >> 1];
      const dev = mids.map((m) => Math.abs(m - med)).sort((a, b) => a - b)[mids.length >> 1];
      return { offset: med, halfWidth: Math.max(8, dev * 3), method: 'median', n: iv.length };
    }
  }

  /* ---------- 演出タイムライン ----------
   * 曲の開始T からの経過ミリ秒で色を決める。全端末が同じ式なので通信なしでそろう。
   * 0〜4秒: 1秒ごとに色が切り替わる / 4〜8秒: 250msごとの白黒フラッシュ / 8〜14秒: 色相が回る */
  const PALETTE = ['#ff3b6b', '#ffb020', '#2ee6a8', '#3b82ff'];
  function colorAt(elapsedMs) {
    if (elapsedMs < 0) return null;
    if (elapsedMs < 4000) return PALETTE[Math.floor(elapsedMs / 1000) % PALETTE.length];
    if (elapsedMs < 8000) return Math.floor((elapsedMs - 4000) / 250) % 2 === 0 ? '#ffffff' : '#000000';
    if (elapsedMs < 14000) return 'hsl(' + Math.floor(((elapsedMs - 8000) / 6000) * 720) % 360 + ',90%,55%)';
    return null; // 終了
  }

  return { encode, decode, OffsetEstimator, colorAt };
});
