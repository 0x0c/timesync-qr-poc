/* 曲の冒頭で開始(マスター/スマホ共通): 決まった曲の「冒頭の数秒」をマイクで聞き分け、曲が鳴り始めた時刻を求める。
 * 時計は QR で合っているので、各スマホは「曲が鳴り始めた時刻(自分のショー時刻)+ オフセット」をショー開始 T にする。
 * 曲を聞き取れるのは冒頭の数秒(既定3秒)を聞き終えたところなので、ショーは T から数秒たったところに途中から合流する(演出は T からの経過で決まる)。
 *
 * 仕組み(音の指紋の照合。ultrasonic-cue のシミュレーション sim3.py と同じ考え方):
 *   特徴: 10ms ごとに 128ms の窓で FFT し、150〜5000Hz を対数間隔の48帯(約2半音ずつ)に分けた強さの対数(弱い帯は下限で頭打ち = 雑音で揺れにくい)。
 *         各刻みで帯の平均を引き(音量の差を消す)、さらに前後2帯の平均を引く(音程の山を目立たせる)
 *   照合: 曲の冒頭 M 刻み(テンプレート。tools/music-build.mjs が音源ファイルから作る music/<id>.json の tpl)と、
 *         マイクの直近 M 刻みとの相関(帯ごとに時間平均を引く = スピーカーや部屋の音色の癖を消す)。毎刻み計算し、閾値を超えた山の頂上を一致とする
 *   時刻: 一致したときのマイク側の窓の1刻み目の時刻が「曲の鳴り始め」。前後の刻みの点数で放物線補間して 10ms より細かく求める
 * 特徴はサンプリング周波数によらない(窓とずらし幅を時間で決め、帯を Hz で決める)ので、48k/44.1k/16k のどれで作ったテンプレートでも照合できる。
 * ブラウザ(window.SPMusic)と Node(require)の両方で使えます(音の入出力はブラウザだけ。マイクは js/gosound.js の SPGo.listen を共用)。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SPMusic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HOP_MS = 10;
  // 特徴の設定(テンプレートに一緒に保存する。test/music.mjs のシミュレーションで、窓 64→128ms・帯 32→48・下限つき対数・周波数方向の高域通過で、
  // ざわめきの中での一致が 0.57→0.92(+10dB)/ 0.38→0.75(0dB)に上がった。雑音の床を引く方法も試したが効かなかった)
  const CFG = { winMs: 128, floor: 0.3, bandNorm: 1, bands: 48, fLo: 150, fHi: 5000, fhp: 2 };
  const QSCALE = 20;            // テンプレートを int8 にするときの倍率(特徴はおよそ ±6)
  const TH = 0.62;              // 一致とみなす相関の既定(テンプレートに th があればそちら)。test/music.mjs で、似た作りの別の曲・曲の続きの最大(雑音なしで約0.6)より上にした
  const SETTLE = 15;            // 山の頂上から 15 刻み(150ms)下がり続けたら確定

  /* ---------- FFT(基数2、複素数。実数入力は虚部 0 で入れる) ---------- */
  const fftCache = {};
  function fftTables(n) {
    if (fftCache[n]) return fftCache[n];
    const rev = new Uint32Array(n), bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
    return (fftCache[n] = { rev, cos, sin });
  }
  function fft(re, im) {
    const n = re.length, { rev, cos, sin } = fftTables(n);
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let s = 0; s < n; s += size) for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = sin[k * step], a = s + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }

  /* ---------- 特徴(10ms ごとに48帯) ----------
   * const fx = extractor(rate); fx.push(f32, tEndMs, (vec, tMs) => ...)
   *   tEndMs: f32 の最後のサンプルの直後の時刻(呼ぶ側の時計)。省略するとサンプル数から数えた時刻(0 = 最初のサンプル)
   *   tMs: その刻みの窓の最初のサンプルの時刻 */
  function bandEdges(rate, cfg, nfft) {
    const e = [], BANDS = cfg.bands;
    for (let b = 0; b <= BANDS; b++) e.push(Math.round(cfg.fLo * Math.pow(cfg.fHi / cfg.fLo, b / BANDS) * nfft / rate));
    for (let b = 1; b <= BANDS; b++) if (e[b] <= e[b - 1]) e[b] = e[b - 1] + 1;   // 低い帯は最低1本
    return e;
  }
  // 5kHz までしか見ないので、まず 1/dec に間引く(48k・44.1k なら 1/4 で 12k・11.025k。FFT が約4分の1の大きさで済む)
  // 間引く前に折り返しを防ぐ低域通過(Blackman 窓の sinc、5.3kHz)。遅れ (taps-1)/2 サンプルは時刻で差し引く
  function decimation(rate) {
    const dec = Math.max(1, Math.floor(rate / 11000)), taps = dec > 1 ? 24 * dec + 1 : 1, h = new Float64Array(taps);
    if (dec === 1) { h[0] = 1; return { dec, taps, h }; }
    const fc = 5300 / rate, c = (taps - 1) / 2;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const t = k - c, w = 0.42 - 0.5 * Math.cos(2 * Math.PI * k / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * k / (taps - 1));
      h[k] = (t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t)) * w; sum += h[k];
    }
    for (let k = 0; k < taps; k++) h[k] /= sum;
    return { dec, taps, h };
  }
  function extractor(rate, cfg) {
    cfg = cfg || CFG;
    const D = decimation(rate), r2 = rate / D.dec;
    const nfft = Math.pow(2, Math.ceil(Math.log2(r2 * cfg.winMs / 1000)));
    const win = Math.round(r2 * cfg.winMs / 1000), hop = Math.round(r2 * HOP_MS / 1000);
    const hann = new Float64Array(win);
    for (let i = 0; i < win; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / win);
    const BANDS = cfg.bands, edges = bandEdges(r2, cfg, nfft), re = new Float64Array(nfft), im = new Float64Array(nfft);
    const ring = new Float32Array(win), hist = new Float32Array(D.taps);
    let pos = 0, hpos = 0, total = 0, sinceHop = -win + hop;   // 最初の窓は win サンプルそろってから
    function frame() {
      for (let i = 0; i < win; i++) { re[i] = ring[(pos + i) % win] * hann[i]; im[i] = 0; }
      for (let i = win; i < nfft; i++) { re[i] = 0; im[i] = 0; }
      fft(re, im);
      const v = new Float32Array(BANDS);
      let mean = 0, em = 0;
      for (let b = 0; b < BANDS; b++) {
        let e = 0;
        for (let k = edges[b]; k < edges[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k];
        v[b] = e / (edges[b + 1] - edges[b]) / win; em += v[b];
      }
      const fl = cfg.floor * em / BANDS + 1e-10;
      for (let b = 0; b < BANDS; b++) { v[b] = Math.log10(v[b] + fl); mean += v[b]; }
      mean /= BANDS;
      for (let b = 0; b < BANDS; b++) v[b] -= mean;
      if (cfg.fhp) {   // 周波数方向の高域通過: 前後 fhp 帯の平均を引く(音程の山を目立たせる)
        const u = Float32Array.from(v);
        for (let b = 0; b < BANDS; b++) { let a = 0, n = 0; for (let k = Math.max(0, b - cfg.fhp); k <= Math.min(BANDS - 1, b + cfg.fhp); k++) { a += u[k]; n++; } v[b] = u[b] - a / n; }
      }
      return v;
    }
    const delay = (D.taps - 1) / 2;
    return {
      rate, hop, win, dec: D.dec,
      push(x, tEndMs, emit) {
        const n = x.length;
        for (let i = 0; i < n; i++) {
          hist[hpos] = x[i]; hpos = (hpos + 1) % D.taps; total++;
          if (total % D.dec) continue;
          // 間引いた1サンプル(元の total-1-delay 番目のサンプルに当たる)
          let y = 0;
          for (let k = 0; k < D.taps; k++) y += D.h[k] * hist[(hpos - 1 - k + 2 * D.taps) % D.taps];
          ring[pos] = y; pos = (pos + 1) % win; sinceHop++;
          if (sinceHop === hop) {
            sinceHop = 0;
            // 窓の最初のサンプル = 今の間引いたサンプルの (win-1) 個前。元のサンプル番号で total-1-delay-(win-1)*dec
            const back = delay + (win - 1) * D.dec;   // 今のサンプル(x[i])から何サンプル前か
            const tMs = tEndMs == null ? (total - 1 - back) * 1000 / rate : tEndMs - (n - i + back) * 1000 / rate;
            emit(frame(), tMs);
          }
        }
      }
    };
  }

  /* ---------- テンプレート(曲の冒頭の特徴) ----------
   * { v: 1, name, sec, offsetMs, bands, hopMs, frames, q, data(base64 の int8: frames × bands), synthetic? }
   * offsetMs: 曲の鳴り始めからショー開始 T までの時間(既定 0 = 曲の頭が T) */
  function b64enc(u8) {
    if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
    let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s);
  }
  function b64dec(s) {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
    const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u;
  }
  // 曲の鳴り始め: 10ms ごとの大きさが、曲全体の最大の -35dB を初めて超えたところ(先頭の無音を飛ばす)
  function onsetIndex(x, rate) {
    const w = Math.round(rate / 100), rms = [];
    for (let i = 0; i + w <= x.length; i += w) { let s = 0; for (let j = 0; j < w; j++) s += x[i + j] * x[i + j]; rms.push(Math.sqrt(s / w)); }
    let peak = 0; for (const r of rms) if (r > peak) peak = r;
    const th = peak * Math.pow(10, -35 / 20);
    const k = rms.findIndex((r) => r >= th);
    if (k < 0) return 0;
    for (let i = k * w; i < (k + 1) * w; i++) if (Math.abs(x[i]) >= th) return i;   // その10msの中で最初に超えたサンプル
    return k * w;
  }
  function buildTemplate(x, rate, opts) {
    opts = opts || {};
    // onset: 曲の鳴り始め(サンプル番号)。anchor: 指紋にする区間の始まり(既定は onset = 曲の頭)。照合ではいつも曲の鳴り始めの時刻を返す
    const sec = opts.sec || 3, onset = opts.onset != null ? opts.onset : onsetIndex(x, rate), start = opts.anchor != null ? opts.anchor : onset;
    const cfg = Object.assign({}, CFG, opts.cfg || {}), M = Math.round(sec * 1000 / HOP_MS), fx = extractor(rate, cfg), rows = [];
    const seg = x.subarray(start, Math.min(x.length, start + Math.round(rate * (sec + 0.2))));
    fx.push(seg, null, (v) => { if (rows.length < M) rows.push(v); });
    if (rows.length < M) throw new Error('音源が短すぎます(冒頭 ' + sec + ' 秒が必要)');
    const BANDS = cfg.bands, q = new Int8Array(M * BANDS);
    rows.forEach((v, t) => v.forEach((f, b) => { q[t * BANDS + b] = Math.max(-127, Math.min(127, Math.round(f * QSCALE))); }));
    return { v: 1, name: opts.name || '', sec, offsetMs: opts.offsetMs || 0, bands: cfg.bands, hopMs: HOP_MS, frames: M, q: QSCALE,
      cfg, onsetSec: +(onset / rate).toFixed(3), anchorMs: Math.round((start - onset) / rate * 1000), synthetic: !!opts.synthetic, data: b64enc(new Uint8Array(q.buffer)) };
  }
  // テンプレートを照合用に: 帯ごとに時間平均を引き、全体の大きさを1にする
  function prepare(tpl) {
    const cfg = Object.assign({}, CFG, tpl.cfg || {}), BANDS = cfg.bands;
    if (tpl.v !== 1 || tpl.bands !== BANDS || tpl.hopMs !== HOP_MS) throw new Error('テンプレートの形式が違います');
    const raw = new Int8Array(b64dec(tpl.data).buffer), M = tpl.frames, T = new Float32Array(M * BANDS);
    let g = 0; for (let i = 0; i < raw.length; i++) g += raw[i]; g /= raw.length;
    for (let b = 0; b < BANDS; b++) {
      let m = 0; for (let t = 0; t < M; t++) m += raw[t * BANDS + b]; m /= M;
      if (!cfg.bandNorm) m = g;
      for (let t = 0; t < M; t++) T[t * BANDS + b] = (raw[t * BANDS + b] - m) / tpl.q;
    }
    let n = 0; for (let i = 0; i < T.length; i++) n += T[i] * T[i];
    n = Math.sqrt(n); for (let i = 0; i < T.length; i++) T[i] /= n;
    return { M, T, cfg, offsetMs: tpl.offsetMs || 0, anchorMs: tpl.anchorMs || 0, name: tpl.name, sec: tpl.sec, th: tpl.th };
  }

  /* ---------- 照合 ----------
   * const d = matcher(tpl, rate); d.push(f32, tEndMs) → 見つかれば { onsetMs, score } を返す(onsetMs は曲の鳴り始め、呼ぶ側の時計)
   * d.score(): 直近の相関(表示用) */
  // 特徴の刻みを1つずつ受け取って、テンプレートとの相関を求める(extractor とは別にして、複数の曲で特徴を共用できるようにする)
  function correlator(tpl, opts) {
    const P = tpl.T ? tpl : prepare(tpl), M = P.M, T = P.T, th = (opts && opts.th) || P.th || TH;
    const BANDS = P.cfg.bands;
    const ring = new Float32Array(M * BANDS), times = new Float64Array(M);
    const sum = new Float64Array(BANDS), sq = new Float64Array(BANDS);
    let head = 0, count = 0, last = 0, nFrame = 0;
    const stride = (opts && opts.stride) || 1;   // 何刻みごとに相関を取るか(曲の途中の指紋は 2。山の位置は放物線補間で求める)
    const hist = [];     // 直近の { s, t }(山の判定と放物線補間用)
    let peak = null, quietUntil = -1e12;
    // on === false のときは特徴をためるだけで相関を取らない(曲の途中の指紋は、ショーが始まっていないときだけ照合する)
    function onFrame(v, tMs, on) {
      // 一番古い刻みを差し替える(帯ごとの和と二乗和を更新)
      const o = head * BANDS;
      if (count === M) for (let b = 0; b < BANDS; b++) { sum[b] -= ring[o + b]; sq[b] -= ring[o + b] * ring[o + b]; }
      for (let b = 0; b < BANDS; b++) { ring[o + b] = v[b]; sum[b] += v[b]; sq[b] += v[b] * v[b]; }
      times[head] = tMs; head = (head + 1) % M; if (count < M) count++;
      if (count < M) return null;
      if (on === false) { if (hist.length) { hist.length = 0; peak = null; } last = 0; return null; }
      if (++nFrame % stride) return null;
      // 相関: T は帯ごとに平均0なので、Σ T・L は L の帯平均を引かなくても同じ。分母は L の帯平均を引いた大きさ
      let dot = 0, nn = 0;
      for (let t = 0; t < M; t++) {
        const r = ((head + t) % M) * BANDS, tt = t * BANDS;
        for (let b = 0; b < BANDS; b++) dot += T[tt + b] * ring[r + b];
      }
      if (P.cfg.bandNorm) for (let b = 0; b < BANDS; b++) nn += sq[b] - sum[b] * sum[b] / M;
      else { let a = 0, q = 0; for (let b = 0; b < BANDS; b++) { a += sum[b]; q += sq[b]; } nn = q - a * a / (M * BANDS); }
      const s = nn > 1e-9 ? dot / Math.sqrt(nn) : 0;
      last = s;
      const t0 = times[head];   // 窓の1刻み目の時刻 = この位置で一致したときの曲の鳴り始め
      hist.push({ s, t: t0 }); if (hist.length > SETTLE + 3) hist.shift();
      if (s >= th && t0 >= quietUntil && (!peak || s > peak.s)) peak = { s, t: t0 };
      if (peak) {
        // hist は1つずつずれるので、山の位置を数え直す
        const k = hist.findIndex((h) => h.t === peak.t);
        if (k < 0 || hist.length - 1 - k >= SETTLE) {
          let t = peak.t;
          if (k > 0 && k < hist.length - 1) {
            const a = hist[k - 1].s, b = hist[k].s, c = hist[k + 1].s, den = a - 2 * b + c;
            if (den < 0) t += Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) * (hist[k + 1].t - hist[k].t);
          }
          const out = { onsetMs: t - P.anchorMs, score: peak.s, anchorMs: P.anchorMs };   // 指紋の区間が曲の途中からなら、そのぶん戻した時刻 = 曲の鳴り始め
          peak = null; quietUntil = t + P.sec * 1000;   // 同じ所を二重に数えない
          return out;
        }
      }
      return null;
    }
    return { P, onFrame, score: () => last };
  }
  /* 照合(1曲): const d = matcher(tpl, rate); d.push(f32, tEndMs) → 見つかれば { onsetMs, score }(onsetMs は曲の鳴り始め、呼ぶ側の時計)
   * d.score(): 直近の相関(表示用) */
  function matcher(tpl, rate, opts) {
    const c = correlator(tpl, opts), fx = extractor(rate, c.P.cfg);
    return {
      offsetMs: c.P.offsetMs, sec: c.P.sec, name: c.P.name,
      push(x, tEndMs) {
        let found = null;
        fx.push(x, tEndMs, (v, t) => { const r = c.onFrame(v, t); if (r) found = r; });
        return found;
      },
      score: c.score
    };
  }
  /* 照合(複数曲): 特徴は1回だけ計算し、曲ごとに相関を取る。push → { index(何曲目か), onsetMs, score } または null
   * 同じときに2曲が見つかったら一致の高い方。score() は曲ごとの直近の相関の配列。曲どうしの特徴の設定は同じであること */
  function multiMatcher(tpls, rate, opts) {
    // 曲ごとの冒頭の指紋と、曲の途中の指紋(tpl.extra。ショーが始まっていないときだけ照合: setExtra(true))
    const cs = [], xs = [];
    tpls.forEach((t, i) => {
      cs.push(correlator(t, opts));
      (t.extra || []).forEach((e) => xs.push({ i, c: correlator(Object.assign({}, t, { data: e.data, anchorMs: e.anchorMs, th: e.th, extra: undefined }), Object.assign({}, opts, { stride: 2 })) }));
    });
    const fx = extractor(rate, cs[0].P.cfg);
    const key = JSON.stringify(cs[0].P.cfg);
    cs.forEach((c) => { if (JSON.stringify(c.P.cfg) !== key) throw new Error('曲ごとに指紋の設定が違います(作り直してください)'); });
    let extraOn = false;
    return {
      push(x, tEndMs) {
        let found = null;
        fx.push(x, tEndMs, (v, t) => {
          cs.forEach((c, i) => { const r = c.onFrame(v, t); if (r && (!found || r.score > found.score)) found = { index: i, onsetMs: r.onsetMs, score: r.score }; });
          xs.forEach((e) => { const r = e.c.onFrame(v, t, extraOn); if (r && (!found || r.score > found.score)) found = { index: e.i, onsetMs: r.onsetMs, score: r.score, mid: true, anchorMs: r.anchorMs }; });
        });
        return found;
      },
      setExtra(on) { extraOn = !!on; },
      extras: () => xs.length,
      score: () => cs.map((c, i) => Math.max(c.score(), ...xs.filter((e) => e.i === i).map((e) => e.c.score())))
    };
  }

  /* ---------- テスト曲(本番の音源が届くまでの仮の曲。シードで決まるので何度作っても同じ) ----------
   * 120 BPM・4/4(1小節 2秒)。キック・スネア・ハイハット・ベース・和音・メロディ。12秒目から冒頭の2小節をもう一度鳴らす(同じフレーズの繰り返しの試験用) */
  function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function testTrack(rate, opts) {
    opts = opts || {};
    const seed = opts.seed == null ? 1 : opts.seed, dur = opts.structured ? 60 : opts.dur || 24, lead = opts.lead == null ? 0.5 : opts.lead;
    const r = rng(seed), out = new Float32Array(Math.round(rate * (dur + lead)));
    const bpm = 108 + Math.floor(r() * 30), beat = 60 / bpm, bar = beat * 4;
    const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
    let G = 1;   // 今描いている小節の音量(structured のとき、Aメロは小さく)
    const add = (t0, n, fn) => { const s0 = Math.round((t0 + lead) * rate), g = G; for (let i = 0; i < n && s0 + i < out.length; i++) out[s0 + i] += g * fn(i / rate); };
    const noise = rng(seed * 7919 + 1);
    const kick = (t0) => add(t0, Math.round(rate * 0.25), (t) => 0.9 * Math.sin(2 * Math.PI * (50 * t + 70 * 0.04 * (1 - Math.exp(-t / 0.04)))) * Math.exp(-t / 0.12));
    const snare = (t0) => add(t0, Math.round(rate * 0.18), (t) => (0.35 * (noise() * 2 - 1) + 0.3 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t / 0.06));
    const hat = (t0) => add(t0, Math.round(rate * 0.05), (t) => 0.12 * (noise() * 2 - 1) * Math.exp(-t / 0.015));
    const tone = (t0, d, f, amp, harm, decay) => add(t0, Math.round(rate * d), (t) => {
      let s = 0; for (let h = 1; h <= harm; h++) s += Math.sin(2 * Math.PI * f * h * t) / h;
      return amp * s * Math.min(1, t / 0.008) * Math.exp(-t / decay) * Math.min(1, (d - t) / 0.02);
    });
    const root = 45 + Math.floor(r() * 7);   // 曲ごとの調
    const prog = [0, 8, 3, 10].map((k) => root + k);
    const qual = [[0, 3, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]];
    // 1小節ぶんの素材(和音番号 c、パターンの乱数 rr)
    // sect(structured のとき): { drums: キックとスネアを鳴らすか, lead: メロディを1オクターブ上でも重ねるか }
    function barAt(t0, c, rr, fill, sect) {
      const ch = prog[c % 4], q = qual[c % 4], drums = !sect || sect.drums;
      for (let b = 0; b < 4; b++) {
        if (drums && (b === 0 || b === 2 || (fill && rr() < 0.4))) kick(t0 + b * beat);
        if (drums && (b === 1 || b === 3)) snare(t0 + b * beat);
        for (let e = 0; e < 2; e++) hat(t0 + (b + e / 2) * beat);
        tone(t0 + b * beat, beat * 0.9, hz(ch - 12 + (rr() < 0.3 ? 12 : 0)), 0.35, 4, 0.25);   // ベース
      }
      q.forEach((k) => tone(t0, bar * 0.95, hz(ch + 12 + k), 0.09, 3, 0.9));                     // 和音
      const scale = [0, 2, 3, 5, 7, 8, 10];
      for (let n = 0; n < 8; n++) if (rr() < 0.75) {                                              // メロディ(8分)
        const m = ch + 24 + scale[Math.floor(rr() * scale.length)];
        tone(t0 + n * beat / 2, beat / 2 * 0.9, hz(m), 0.16, 2, 0.2);
        if (sect && sect.lead) tone(t0 + n * beat / 2, beat / 2 * 0.9, hz(m + 12), 0.08, 2, 0.2);
      }
    }
    // structured: 冒頭2小節 → Aメロ4(ドラムなし・小さめ)→ サビ4(メロディを重ねる)→ Aメロ4 → サビ4 → 終わりに冒頭2小節。演出の解析の試験用
    if (opts.structured) {
      const plan = [['I', 0], ['I', 1]], V = { drums: false, gain: 0.55 }, C = { drums: true, lead: true, gain: 1 };
      for (const sec of [V, C, V, C]) for (let j = 0; j < 4; j++) plan.push([sec, j]);
      plan.push(['I', 0], ['I', 1]);
      const introSeed = Math.floor(r() * 1e9);
      plan.forEach(([sec, j], k) => {
        const intro = sec === 'I';
        G = intro ? 1 : sec.gain;
        barAt(k * bar, intro ? j : k, rng(intro ? introSeed + j : introSeed + 1000 + k), !intro, intro ? null : sec);
      });
      G = 1;
      let pk = 0; for (let i = 0; i < out.length; i++) pk = Math.max(pk, Math.abs(out[i]));
      const len = Math.min(out.length, Math.round(rate * (lead + plan.length * bar + 1)));
      const o2 = out.subarray(0, len);
      for (let i = 0; i < len; i++) o2[i] *= 0.8 / pk;
      return o2;
    }
    // 小節 0,1 が冒頭。12秒あたりの小節から冒頭の2小節をもう一度(repeat: false で無し)
    const nBars = Math.ceil(dur / bar), introSeed = Math.floor(r() * 1e9), rep = Math.round(12 / bar);
    for (let k = 0; k < nBars; k++) {
      const ik = k < 2 ? k : (opts.repeat !== false && (k === rep || k === rep + 1) ? k - rep : -1);   // 冒頭の何小節目か(-1 = 冒頭でない)
      barAt(k * bar, ik >= 0 ? ik : k, rng(ik >= 0 ? introSeed + ik : introSeed + 1000 + k), ik < 0);
    }
    let pk = 0; for (let i = 0; i < out.length; i++) pk = Math.max(pk, Math.abs(out[i]));
    for (let i = 0; i < out.length; i++) out[i] *= 0.8 / pk;
    return out;
  }

  const api = { HOP_MS, CFG, TH, fft, extractor, buildTemplate, prepare, matcher, multiMatcher, testTrack, onsetIndex, tap: null };

  /* ---------- 曲データを読む(ブラウザ) ----------
   * music/index.json の曲の一覧と、各曲の music/<id>.json({ id, name, test, tpl: 指紋, show: 演出データ })。tools/music-build.mjs が作る
   * 戻り値: Promise<[{ id, name, test, tpl, show }]> */
  let loaded = null;
  api.load = function (base) {
    if (loaded) return loaded;
    // ページの URL に ?songs=test があれば試験用のテスト曲(music-test/)
    base = base || (typeof location !== 'undefined' && /[?&]songs=test\b/.test(location.search) ? 'music-test/' : 'music/');
    const v = typeof document !== 'undefined' ? (Date.parse(document.lastModified) || Date.now()) : Date.now();
    const get = (f) => fetch(base + f + '?v=' + v, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(base + f + ' がありません(' + r.status + ')'); return r.json(); });
    // music/ が無ければテスト曲 music-test/ を読む
    const first = get('index.json').catch((e) => { if (base !== 'music/') throw e; base = 'music-test/'; return get('index.json'); });
    return (loaded = first
      .then((idx) => Promise.all(idx.songs.map((s) => get(s.file))))
      .then((songs) => { if (!songs.length) throw new Error('曲がありません'); songs.forEach((s) => prepare(s.tpl)); return songs; })
      .catch((e) => { loaded = null; throw e; }));
  };

  /* ---------- テスト曲を鳴らす(マスター。ボタンの処理の中で呼ぶ) ----------
   * inMs 後に、テスト曲の鳴り始め(先頭の無音のあと)が出るように鳴らす。戻り値: { durSec, onsetAt(鳴り始めの performance.now) }。止めるときは api.stopTest()
   * 曲を作るのに 0.5秒ほどかかるので、作った曲はとっておく(api.prepareTest() で先に作っておける)。時刻は作り終えてから数える
   * テスト用: SPMusic.tap が関数なら、波形と鳴り始めまでの秒数も渡す(ヘッドレスでスマホのマイクに流し込む) */
  let outCtx = null, testSrc = null;
  const testW = {};
  function ctxOut() {
    // チャイムと同じ出力を使う(SPGo.prime: Safari / iOS の解除・マナーモード対策込み)
    if (window.SPGo && SPGo.prime) return (outCtx = SPGo.prime());
    const AC = window.AudioContext || window.webkitAudioContext;
    try { outCtx = outCtx || new AC(); outCtx.resume(); } catch (e) { outCtx = null; }
    return outCtx;
  }
  // test: 曲データの test({ seed, structured })。省略すると従来のテスト曲
  api.prepareTest = function (test) {
    const rate = outCtx ? outCtx.sampleRate : 48000, key = JSON.stringify(test || {}) + rate;
    if (!testW[key]) { const w = testTrack(rate, test || {}); testW[key] = { rate, w, pre: onsetIndex(w, rate) / rate }; }
    return testW[key];
  };
  api.playTest = function (inMs, volume, test) {
    ctxOut();
    const T = api.prepareTest(test), rate = T.rate, amp = Math.min(1, Math.max(0.05, (volume == null ? 50 : volume) / 100));
    const w = new Float32Array(T.w.length); for (let i = 0; i < w.length; i++) w[i] = T.w[i] * amp;
    const startIn = Math.max(0, inMs / 1000 - T.pre), now = performance.now();
    if (outCtx) {
      api.stopTest();
      const buf = outCtx.createBuffer(1, w.length, rate); buf.getChannelData(0).set(w);
      const s = outCtx.createBufferSource(); s.buffer = buf; s.connect(outCtx.destination);
      s.start(outCtx.currentTime + Math.max(0, startIn - (outCtx.outputLatency || outCtx.baseLatency || 0)));
      testSrc = s;
    }
    if (typeof api.tap === 'function') api.tap(w, rate, startIn);
    return { durSec: w.length / rate, onsetAt: now + (startIn + T.pre) * 1000 };
  };
  api.stopTest = function () { if (testSrc) { try { testSrc.stop(); } catch (e) { /* 無視 */ } testSrc = null; } };

  return api;
});
