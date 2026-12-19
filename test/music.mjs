/* 曲の冒頭で開始(js/musiccue.js)の自己テスト・シミュレーション(Node)。
 *   node test/music.mjs [試行数=6]  (3分ほどかかります)
 * テスト曲(SPMusic.testTrack)の冒頭3秒をテンプレートにして、「スピーカー→部屋→スマホのマイク」を真似た音で照合する:
 *   - 音色の癖(ランダムなイコライザ ±9dB×4か所、スマホのマイクの低域カット)
 *   - 部屋の響き(残響 0 / 0.8 / 1.5秒。直接音と反射音の比も変える)
 *   - 客席のざわめき(声の帯域の雑音を 3〜6Hz で揺らしたもの)を、曲に対して +10 / 0 / -6 dB
 *   - マイクのサンプリング周波数 48k / 44.1k / 16k(テンプレートは 48k で作る)
 * 見るもの: 冒頭を見つけた割合と時刻の誤差、曲の続き(12秒目に冒頭の繰り返しあり)で反応した位置、別の曲(同じ作りで調・テンポ・旋律が違う)と
 *   ざわめきだけのときの最大の相関(= 閾値 TH をこれより上にする)
 * 実機のスピーカー・マイク・会場は再現していません(結果は目安)。 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const M = require('../js/musiccue.js');
const N = +(process.argv[2] || 6);

let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

/* FFT(js/musiccue.js と同じ基数2) */
function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) { const p = i + k, q = p + len / 2, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
        re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
  }
  if (inv) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
const pow2 = (n) => 1 << Math.ceil(Math.log2(n));
// 全体を一度に FFT して、周波数ごとの倍率 g(f) をかける
function filt(x, rate, g) {
  const n = pow2(x.length), re = new Float64Array(n), im = new Float64Array(n);
  re.set(x); fft(re, im);
  for (let k = 0; k < n; k++) { const f = (k <= n / 2 ? k : n - k) * rate / n, a = g(f); re[k] *= a; im[k] *= a; }
  fft(re, im, true); return Float32Array.from(re.subarray(0, x.length));
}
function conv(x, h) {
  const n = pow2(x.length + h.length), ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(x); br.set(h); fft(ar, ai); fft(br, bi);
  for (let k = 0; k < n; k++) { const r = ar[k] * br[k] - ai[k] * bi[k], i = ar[k] * bi[k] + ai[k] * br[k]; ar[k] = r; ai[k] = i; }
  fft(ar, ai, true); return Float32Array.from(ar.subarray(0, x.length));
}
function resample(x, from, to) {
  if (from === to) return x;
  const y = filt(x, from, (f) => (f < to * 0.45 ? 1 : 0)), n = Math.floor(x.length * to / from), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = i * from / to, k = Math.floor(p), a = p - k; out[i] = (y[k] || 0) * (1 - a) + (y[k + 1] || 0) * a; }
  return out;
}
const rms = (x) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / x.length); };
function eq(x, rate) {
  const peaks = Array.from({ length: 4 }, () => ({ fc: 100 * Math.pow(60, rnd()), g: (rnd() * 2 - 1) * 9 }));
  return filt(x, rate, (f) => peaks.reduce((a, p) => a * Math.pow(10, p.g / 20 * Math.exp(-Math.pow(Math.log((f + 1) / p.fc), 2) / 0.3)), 1) / (1 + Math.pow(120 / (f + 1), 4)));
}
// 残響: 直接音 1 + 指数減衰の雑音(rt60 秒、drr: 直接音と反射音のエネルギー比 dB)。高い音ほど早く消える
function rir(rate, rt60, drr) {
  const n = Math.round(rate * rt60), h = new Float32Array(n);
  let e = 0;
  for (let i = Math.round(rate * 0.005); i < n; i++) { const t = i / rate; h[i] = gauss() * Math.pow(10, -3 * t / rt60); e += h[i] * h[i]; }
  const k = Math.pow(10, -drr / 20) / Math.sqrt(e); for (let i = 0; i < n; i++) h[i] *= k;
  h[0] = 1;
  return h;
}
function crowd(n, rate) {
  const out = new Float32Array(n);
  for (let v = 0; v < 6; v++) {
    const w = new Float32Array(n); for (let i = 0; i < n; i++) w[i] = gauss();
    const fc = 300 + rnd() * 900, y = filt(w, rate, (f) => Math.exp(-Math.pow(Math.log((f + 1) / fc), 2) / 0.8));
    const fm = 3 + rnd() * 3, ph = rnd() * 6.28;
    for (let i = 0; i < n; i++) out[i] += y[i] * Math.max(0, Math.sin(2 * Math.PI * fm * i / rate + ph + 0.8 * Math.sin(i / rate * 1.3 + v)));
  }
  return out;
}
// 照合: マイクの音を 2048 サンプルずつ流し込み、見つかった時刻と、全体の最大相関を返す
function run(tpl, x, rate) {
  const d = M.matcher(tpl, rate, { th: 0.2 }), hits = [];
  let max = 0;
  for (let i = 0; i < x.length; i += 2048) {
    const e = Math.min(x.length, i + 2048), r = d.push(x.subarray(i, e), e * 1000 / rate);
    max = Math.max(max, d.score());
    if (r) hits.push(r);
  }
  return { hits, max };
}

const TR = 48000, track = M.testTrack(TR), tpl = M.buildTemplate(track, TR, { name: 'test', synthetic: true });
const onsetMs = tpl.onsetSec * 1000;
console.log('テスト曲: 鳴り始め', onsetMs, 'ms / テンプレート', tpl.frames, '刻み(' + tpl.sec + '秒) / 閾値 TH =', M.TH);

// 同じ曲そのもの(きれいな音)で、曲の続きのどこが冒頭に似ているか
{
  const r = run(tpl, track, TR);
  console.log('きれいな音: ' + r.hits.map((h) => (h.onsetMs / 1000).toFixed(2) + 's(' + h.score.toFixed(2) + ')').join(' '));
}

const results = [];
const conds = [];
for (const rt of [0, 0.8, 1.5]) for (const snr of [10, 0, -6]) conds.push({ rt, snr });
const rates = [48000, 44100, 16000];
const stats = {};
let otherMax = 0, introOnly = [];
for (const c of conds) {
  const key = 'RT60 ' + c.rt + 's / SNR ' + (c.snr > 0 ? '+' : '') + c.snr + 'dB';
  const st = (stats[key] = { ok: 0, n: 0, err: [], fp: [], bodyMax: 0, introMax: [] });
  for (let k = 0; k < N; k++) {
    const rate = rates[k % rates.length];
    let x = resample(track, TR, rate);
    x = eq(x, rate);
    if (c.rt > 0) x = conv(x, rir(rate, c.rt, -2 + rnd() * 8));
    const cr = crowd(x.length, rate), a = rms(x) / rms(cr) * Math.pow(10, -c.snr / 20);
    for (let i = 0; i < x.length; i++) x[i] += cr[i] * a;
    // 録音の始まりを少しずらす(マイクの刻みと曲の刻みが合わないように)
    const cut = Math.floor(rnd() * rate * 0.3), y = x.subarray(cut), shift = cut * 1000 / rate;
    const r = M.matcher(tpl, rate), hits = [];
    let introS = 0, bodyS = 0;
    for (let i = 0; i < y.length; i += 2048) {
      const e = Math.min(y.length, i + 2048), h = r.push(y.subarray(i, e), e * 1000 / rate + shift), s = r.score();
      const tNow = e * 1000 / rate + shift;   // 今の窓の1刻み目 ≒ tNow - 3s
      const t0 = tNow - tpl.sec * 1000 - 64;
      if (Math.abs(t0 - onsetMs) < 300) introS = Math.max(introS, s);
      else if (Math.abs(t0 - onsetMs - 12000 / 1) > 4000) bodyS = Math.max(bodyS, s);   // 繰り返し(12秒目あたり)以外
      if (h) hits.push(h);
    }
    st.n++;
    const first = hits.find((h) => Math.abs(h.onsetMs - onsetMs) < 300);
    if (first) { st.ok++; st.err.push(first.onsetMs - onsetMs); }
    st.fp.push(...hits.filter((h) => h !== first).map((h) => +(h.onsetMs / 1000).toFixed(1)));
    st.bodyMax = Math.max(st.bodyMax, bodyS);
    st.introMax.push(introS);
  }
}
const med = (a) => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const p90 = (a) => { const s = [...a].map(Math.abs).sort((p, q) => p - q); return s.length ? s[Math.floor(s.length * 0.9)] : NaN; };
console.log('\n条件ごと(' + N + ' 回。マイク 48k/44.1k/16k を順に): 検出 / 時刻の誤差 中央値・|誤差|の90% / 冒頭での相関の中央値 / 冒頭と繰り返し以外での最大相関 / 冒頭以外で反応した位置(秒)');
for (const [k, s] of Object.entries(stats)) {
  console.log(k.padEnd(24), (s.ok + '/' + s.n).padStart(5), ' 誤差 ' + med(s.err).toFixed(0).padStart(4) + ' ms・' + p90(s.err).toFixed(0).padStart(4) + ' ms',
    ' 冒頭 ' + med(s.introMax).toFixed(2), ' 続き最大 ' + s.bodyMax.toFixed(2), ' 反応 ' + JSON.stringify([...new Set(s.fp)].sort((a, b) => a - b)));
}

// 別の曲(同じ作り)・ざわめきだけ: 最大の相関
const neg = [];
for (let sd = 2; sd < 2 + N; sd++) {
  const rate = rates[sd % rates.length];
  let x = resample(M.testTrack(TR, { seed: sd, dur: 20 }), TR, rate);
  x = eq(x, rate);
  neg.push(run(tpl, x, rate).max);
}
const cr = crowd(16000 * 20, 16000);
const crMax = run(tpl, cr, 16000).max;
console.log('\n別の曲(' + N + '曲、雑音なし)の最大相関: 中央値 ' + med(neg).toFixed(2) + ' / 最大 ' + Math.max(...neg).toFixed(2) + '  ざわめきだけ: ' + crMax.toFixed(2));
const falseHits = neg.filter((s) => s >= M.TH).length + (crMax >= M.TH ? 1 : 0);
console.log('閾値 ' + M.TH + ' を超えた別の曲・ざわめき: ' + falseHits);

// 判定(CI 用の最低ライン): きれいな条件(残響なし・+10dB)は全部見つけ、別の曲・ざわめきでは反応しないこと
const good = stats['RT60 0s / SNR +10dB'];
let fail = 0;
if (good.ok !== good.n) { console.log('NG: 残響なし・+10dB で見逃し'); fail++; }
if (Math.abs(med(good.err)) > 30) { console.log('NG: 残響なし・+10dB で時刻の誤差が大きい'); fail++; }
if (falseHits) { console.log('NG: 別の曲・ざわめきで反応'); fail++; }
console.log(fail ? '\n結果: NG' : '\n結果: OK');
process.exitCode = fail ? 1 : 0;
