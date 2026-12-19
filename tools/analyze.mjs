/* 曲の解析(Node): 音源 → 演出データ(拍・小節頭・盛り上がり・曲の区切り)。tools/music-build.mjs が使う。
 * 時刻はすべて「曲の鳴り始め」(先頭の無音のあと。指紋と同じ基準)からのミリ秒。
 *
 *   拍   : 10ms ごとのスペクトルの立ち上がり(オンセット)の強さ → 自己相関でテンポ → 動的計画法で拍の位置(Ellis 2007 の拍追跡)
 *   小節頭: 4拍ごとの位相のうち、低音(キック)の立ち上がりがいちばん強いもの(4/4 拍子を仮定)
 *   盛り上がり: 100ms ごとの音の大きさ(dB)を1秒でならし、曲の中の 5〜95% を 0〜1 に
 *   区切り: 小節ごとの音色(帯ごとの強さ)と大きさを並べ、前後4小節の違いが大きい所(最短4小節)。音色が似た区間は同じ記号(サビの繰り返しなど)
 * 実際の曲で確かめていない部分(拍子が4/4でない、テンポが揺れるなど)は間違えることがあります。 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const M = require('../js/musiccue.js');

const HOP_MS = 10;

function stft(x, rate) {
  const n = 1024 * Math.max(1, Math.round(rate / 22050)), hop = Math.round(rate * HOP_MS / 1000);
  const nb = 40, lo = 40, hi = Math.min(8000, rate / 2 * 0.9), edges = [];
  for (let b = 0; b <= nb; b++) edges.push(Math.max(1, Math.round(lo * Math.pow(hi / lo, b / nb) * n / rate)));
  for (let b = 1; b <= nb; b++) if (edges[b] <= edges[b - 1]) edges[b] = edges[b - 1] + 1;
  const win = new Float64Array(n); for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
  const re = new Float64Array(n), im = new Float64Array(n), frames = [];
  for (let s = 0; s + n <= x.length; s += hop) {
    for (let i = 0; i < n; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
    M.fft(re, im);
    const L = new Float32Array(nb);
    for (let b = 0; b < nb; b++) { let e = 0; for (let k = edges[b]; k < edges[b + 1]; k++) e += re[k] * re[k] + im[k] * im[k]; L[b] = Math.log10(e / (edges[b + 1] - edges[b]) + 1e-9); }
    frames.push({ L, t: (s + n / 2) / rate * 1000 });   // 窓の中央の時刻
  }
  const lowBands = edges.findIndex((e) => e * rate / n > 150);
  return { frames, nb, lowBands: Math.max(1, lowBands) };
}

const movingAvg = (a, w) => { const o = new Float64Array(a.length); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= w) s -= a[i - w]; o[i] = s / Math.min(i + 1, w); } return o; };
const centered = (a, w) => { const m = movingAvg(a, w), o = new Float64Array(a.length), h = Math.floor(w / 2); for (let i = 0; i < a.length; i++) o[i] = m[Math.min(a.length - 1, i + h)]; return o; };
const pct = (a, p) => { const s = Array.from(a).sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * s.length)))]; };

export function analyze(x, rate, opts = {}) {
  const onset = opts.onset != null ? opts.onset : M.onsetIndex(x, rate);
  const y = x.subarray(onset);
  const { frames, nb, lowBands } = stft(y, rate);
  const N = frames.length;
  // オンセットの強さ(全体と低音)
  const o = new Float64Array(N), ol = new Float64Array(N);
  for (let i = 1; i < N; i++) {
    let a = 0, b = 0;
    for (let k = 0; k < nb; k++) { const d = frames[i].L[k] - frames[i - 1].L[k]; if (d > 0) { a += d; if (k < lowBands) b += d; } }
    o[i] = a; ol[i] = b;
  }
  const om = centered(o, 50);
  let sd = 0; for (let i = 0; i < N; i++) { o[i] = Math.max(0, o[i] - om[i]); sd += o[i] * o[i]; }
  sd = Math.sqrt(sd / N) || 1; for (let i = 0; i < N; i++) o[i] /= sd;

  // テンプ: 自己相関(60〜200 BPM)× 120 BPM あたりを好む重み
  const per = (bpm) => 60000 / bpm / HOP_MS;
  let best = null;
  const ac = (L) => { let s = 0; for (let i = L; i < N; i++) s += o[i] * o[i - L]; return s / (N - L); };
  for (let L = Math.floor(per(200)); L <= Math.ceil(per(60)); L++) {
    const bpm = 60000 / (L * HOP_MS), w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const v = ac(L) * w;
    if (!best || v > best.v) best = { L, v };
  }
  let P = best.L;
  { const a = ac(P - 1), b = ac(P), c = ac(P + 1), den = a - 2 * b + c; if (den < 0) P += 0.5 * (a - c) / den; }
  const bpm = opts.bpm || 60000 / (P * HOP_MS);
  P = per(bpm);

  // 拍の位置: 動的計画法(拍の間隔が P から外れるほど減点)
  const C = new Float64Array(N), back = new Int32Array(N).fill(-1), tight = 100;
  for (let t = 0; t < N; t++) {
    let bestv = 0, bi = -1;
    for (let tau = Math.max(0, Math.round(t - 2 * P)); tau <= t - Math.round(P / 2); tau++) {
      const v = C[tau] - tight * Math.pow(Math.log((t - tau) / P), 2);
      if (bi < 0 || v > bestv) { bestv = v; bi = tau; }
    }
    C[t] = o[t] + (bi >= 0 ? Math.max(0, bestv) : 0);
    back[t] = bi >= 0 && bestv > 0 ? bi : -1;
  }
  let t = N - 1; for (let i = Math.max(0, N - Math.round(P)); i < N; i++) if (C[i] > C[t]) t = i;
  const bi = [];
  while (t >= 0) { bi.push(t); t = back[t]; }
  bi.reverse();
  // 先頭の拍を取りこぼしていたら(曲の頭は拍のことが多い)、間隔 P で前に足す
  while (bi.length && bi[0] - P > -P * 0.25) bi.unshift(Math.max(0, Math.round(bi[0] - P)));
  const beats = bi.map((i) => Math.round(frames[i].t));

  // 小節頭: 4つの位相のうち「低音の立ち上がり」と「和音の変わり目(拍の間の音色が前の拍から変わる量)」が大きいもの
  const beatFeat = bi.map((a, k) => {
    const b = k + 1 < bi.length ? bi[k + 1] : Math.min(N, a + Math.round(P)), f = new Float64Array(nb);
    for (let i = a; i < Math.max(a + 1, b) && i < N; i++) for (let q = lowBands; q < nb; q++) f[q] += frames[i].L[q];
    return f;
  });
  const chg = beatFeat.map((f, k) => { if (!k) return 0; let s = 0; for (let q = lowBands; q < nb; q++) s += Math.abs(f[q] / Math.max(1, (bi[k + 1] || bi[k] + P) - bi[k]) - beatFeat[k - 1][q] / Math.max(1, bi[k] - bi[k - 1])); return s; });
  const low = bi.map((a) => { let s = 0; for (let d = -2; d <= 2; d++) s += ol[Math.min(N - 1, Math.max(0, a + d))]; return s; });
  const z = (a) => { const m = a.reduce((x, v) => x + v, 0) / (a.length || 1), sd2 = Math.sqrt(a.reduce((x, v) => x + (v - m) ** 2, 0) / (a.length || 1)) || 1; return a.map((v) => (v - m) / sd2); };
  const zc = z(chg), zl = z(low);
  let phase = 0, pv = -Infinity;
  for (let ph = 0; ph < 4; ph++) {
    let s = 0, n = 0;
    for (let k = ph; k < bi.length; k += 4) { s += zc[k] + 0.5 * zl[k]; n++; }
    if (n && s / n > pv) { pv = s / n; phase = ph; }
  }
  const bars = []; for (let k = phase; k < beats.length; k += 4) bars.push(k);   // 小節頭の拍の番号

  // 盛り上がり(100ms ごと)
  const hop = Math.round(rate / 10), db = [];
  for (let s = 0; s < y.length; s += hop) { let e = 0; const n = Math.min(hop, y.length - s); for (let i = 0; i < n; i++) e += y[s + i] * y[s + i]; db.push(10 * Math.log10(e / n + 1e-12)); }
  const dbs = centered(db, 10), lo = pct(dbs, 0.05), hi = pct(dbs, 0.95);
  const energy = Array.from(dbs, (v) => Math.round(100 * Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1)))));

  // 区切り: 小節ごとの特徴
  const fr = (ms) => Math.min(N - 1, Math.max(0, Math.round((ms - frames[0].t) / HOP_MS)));
  const barStart = bars.map((k) => beats[k]), barFeat = [];
  const durMs = Math.round(y.length / rate * 1000);
  for (let j = 0; j < barStart.length; j++) {
    const a = fr(barStart[j]), b = fr(j + 1 < barStart.length ? barStart[j + 1] : durMs), f = new Float64Array(nb + 1);
    for (let i = a; i < Math.max(a + 1, b); i++) for (let k = 0; k < nb; k++) f[k] += frames[i].L[k] / Math.max(1, b - a);
    const ea = Math.floor(barStart[j] / 100), eb = Math.max(ea + 1, Math.floor((j + 1 < barStart.length ? barStart[j + 1] : durMs) / 100));
    let e = 0; for (let i = ea; i < eb && i < energy.length; i++) e += energy[i] / 100 / (eb - ea);
    f[nb] = e * 8;   // 大きさは重めに
    barFeat.push(f);
  }
  // 次元ごとに標準化
  const D = nb + 1;
  for (let k = 0; k < D; k++) {
    let m = 0, s = 0; barFeat.forEach((f) => { m += f[k]; }); m /= barFeat.length || 1;
    barFeat.forEach((f) => { s += (f[k] - m) ** 2; }); s = Math.sqrt(s / (barFeat.length || 1)) || 1;
    barFeat.forEach((f) => { f[k] = (f[k] - m) / s * (k === nb ? 3 : 1); });
  }
  const dist = (a, b) => { let s = 0; for (let k = 0; k < D; k++) s += (a[k] - b[k]) ** 2; return Math.sqrt(s / D); };
  const mean = (a, b) => { const f = new Float64Array(D); for (let j = a; j < b; j++) for (let k = 0; k < D; k++) f[k] += barFeat[j][k] / (b - a); return f; };
  const W = 4, nov = barFeat.map((_, j) => (j < 2 || j > barFeat.length - 2 ? 0 : dist(mean(Math.max(0, j - W), j), mean(j, Math.min(barFeat.length, j + W)))));
  const nm = nov.reduce((a, v) => a + v, 0) / (nov.length || 1), ns = Math.sqrt(nov.reduce((a, v) => a + (v - nm) ** 2, 0) / (nov.length || 1));
  const cuts = [0];
  const cand = nov.map((v, j) => ({ v, j })).filter(({ v, j }) => v > nm + 0.5 * ns && v >= Math.max(...nov.slice(Math.max(0, j - 2), j + 3))).sort((a, b) => b.v - a.v);
  for (const c of cand) if (cuts.every((k) => Math.abs(k - c.j) >= 4) && c.j >= 2 && barFeat.length - c.j >= 2) cuts.push(c.j);
  cuts.sort((a, b) => a - b);
  const HUES = [210, 330, 45, 160, 275, 15, 95, 190];
  const groups = [];   // { f, label }
  const sections = cuts.map((a, i) => {
    const b = i + 1 < cuts.length ? cuts[i + 1] : barFeat.length, f = mean(a, b);
    let g = groups.find((G) => dist(G.f, f) < 0.6);
    if (!g) { g = { f, label: String.fromCharCode(65 + groups.length) }; groups.push(g); }
    const at = i === 0 ? 0 : barStart[a], end = b < barStart.length ? barStart[b] : durMs;
    let e = 0; const ea = Math.floor(at / 100), eb = Math.max(ea + 1, Math.floor(end / 100)); for (let k = ea; k < eb && k < energy.length; k++) e += energy[k] / (eb - ea);
    return { at, end, bars: b - a, label: g.label, hue: HUES[(g.label.charCodeAt(0) - 65) % HUES.length], energy: Math.round(e) };
  });
  // 段階: 曲の中での相対(区間の大きさの順位)と絶対の両方で 0(静か)/1/2(盛り上がり)
  const es = sections.map((s) => s.energy), emax = Math.max(...es), emin = Math.min(...es);
  sections.forEach((s) => { const r = (s.energy - emin) / (emax - emin || 1); s.level = s.energy >= 70 && r > 0.6 ? 2 : s.energy >= 35 && r > 0.25 ? 1 : 0; });

  return { v: 1, durMs, bpm: Math.round(bpm * 10) / 10, beats, bars: bars.map((k) => beats[k]), energy: { hopMs: 100, v: energy }, sections, onsetSec: +(onset / rate).toFixed(3) };
}
