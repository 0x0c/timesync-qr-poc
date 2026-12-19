/* Node の自己テスト: 音の合図(js/gosound.js。Go と Stop のチャイム)
 * チャイムを作り、減衰・雑音・響き(遅れた反射)・送受信のサンプリング周波数違い・音の遅れを加えて、
 * 2048 ずつ区切って検出器に入れ、(1) 正しい合図を見つけるか (2) 求めた時刻がマスターと一致するか
 * (3) 雑音や、同じ音程を使ったでたらめなメロディで誤検出しないか を確かめる。
 * 実機のスピーカー・マイク・部屋は再現していない(実機で確かめること)。 */
const assert = require('assert');
const path = require('path');
const SPGo = require(path.join(__dirname, '../js/gosound.js'));

let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor(x.length * to / from), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = i * from / to, k = Math.floor(p), f = p - k; y[i] = (x[k] || 0) * (1 - f) + (x[k + 1] || 0) * f; }
  return y;
}
// 検出器に「時刻 0 から始まる録音」を 2048 ずつ入れ、見つかったものを返す
function run(x, rate) {
  const d = SPGo.detector(rate), out = [];
  for (let i = 0; i + 2048 <= x.length; i += 2048) { const r = d.push(x.subarray(i, i + 2048), (i + 2048) * 1000 / rate); if (r) out.push(r); }
  return out;
}

// 1) マスターの予定: 1秒刻みに鳴らし、Go は +5秒、Stop は +3秒
assert.deepStrictEqual(SPGo.plan('go', 12345), { e: 13000, at: 18000 });
assert.deepStrictEqual(SPGo.plan('go', 12900), { e: 14000, at: 19000 });   // 準備に 150ms 見る
assert.deepStrictEqual(SPGo.plan('stop', 20000), { e: 21000, at: 24000 });
// 聞こえた時刻の遅れが -0.4〜+0.6 秒なら同じ時刻になる
for (const dly of [-390, 0, 100, 300, 590]) {
  assert.strictEqual(SPGo.timeFromHeard('go', 0, 13000 + dly), 18000, 'go ' + dly);
  assert.strictEqual(SPGo.timeFromHeard('go', 1, 14000 + dly), 18000, 'go 2つ目 ' + dly);
  assert.strictEqual(SPGo.timeFromHeard('stop', 1, 22000 + dly), 24000, 'stop 2つ目 ' + dly);
}

// 2) 検出: 合図 × 条件
const conds = [];
for (const [txRate, rxRate] of [[48000, 48000], [48000, 44100], [44100, 48000]])
  for (const [gain, noise, echo] of [[1, 0, 0], [0.2, 0.02, 0], [0.05, 0.02, 0], [0.05, 0.02, 1], [0.03, 0.02, 1], [0.01, 0.02, 0]])
    conds.push({ txRate, rxRate, gain, noise, echo });
let ng = 0, worst = 0;
const cnt = {};
for (const cue of ['go', 'stop']) for (const c of conds) {
  const w = resample(SPGo.synth(cue, c.txRate, 50), c.txRate, c.rxRate);
  const r = c.rxRate, e0 = 13000, lag = 50 + rnd() * 400;     // マスターが鳴らした時刻 e0、届くまで lag ms
  const x = new Float32Array(r * 18);
  for (let i = 0; i < x.length; i++) x[i] = (rnd() * 2 - 1) * c.noise;
  const at0 = Math.round((e0 + lag) * r / 1000);
  // 響き: 23ms 後に 0.5、61ms 後に 0.3、130ms 後に 0.15 の反射
  const taps = c.echo ? [[0, 1], [23, 0.5], [61, 0.3], [130, 0.15]] : [[0, 1]];
  for (const [ms, g] of taps) { const o = at0 + Math.round(ms * r / 1000); for (let i = 0; i < w.length && o + i < x.length; i++) x[o + i] += w[i] * g * c.gain; }
  const found = run(x, r);
  const want = SPGo.plan(cue, e0 - 500).at;
  const times = found.map((f) => SPGo.timeFromHeard(f.cue, f.part, f.onsetMs));
  const ok = found.length > 0 && found.every((f, i) => f.cue === cue && times[i] === want);
  const must = c.gain >= 0.05;   // 0.03(響きあり)・0.01 は見つからなくてもよい: どこまで聞こえるかの目安として表示だけ
  if (!ok && must) ng++;
  if (ok) worst = Math.max(worst, ...found.map((f) => Math.abs(f.onsetMs - (e0 + lag + f.part * 1000))));
  const k = 'x' + c.gain + (c.echo ? '+響き' : ''); cnt[k] = cnt[k] || [0, 0]; cnt[k][0] += ok; cnt[k][1]++;
  if (!ok && must) console.log('NG', cue, JSON.stringify(c), found);
}
console.log('検出(届く音の大きさ別、雑音±0.02、Go/Stop × 3つの周波数の組):', Object.entries(cnt).map(([k, v]) => k + ' ' + v[0] + '/' + v[1]).join(', '));
console.log('鳴り始めの検出のずれ(最大):', worst.toFixed(0), 'ms(1秒刻みに丸めるので ±400ms まで影響なし)');
assert.strictEqual(ng, 0, ng + ' 件見つからない・取り違えた');

// 3) 誤検出: 雑音だけ 60 秒 / 同じ4音程を含むでたらめなメロディ 120 秒(音の長さ 80〜300ms、ほかの音程も混ぜる)
{
  const r = 48000;
  const noise = new Float32Array(r * 60); for (let i = 0; i < noise.length; i++) noise[i] = (rnd() * 2 - 1) * 0.05;
  assert.strictEqual(run(noise, r).length, 0, '雑音で誤検出');
  const m = new Float32Array(r * 120), pitch = SPGo.FREQS.concat([880, 987.8, 1174.7, 1760, 2349.3]);
  for (let t = 0; t < 119;) {
    const f = pitch[Math.floor(rnd() * pitch.length)], dur = 0.08 + rnd() * 0.22, s0 = Math.floor(t * r);
    for (let i = 0; i < r * 0.6 && s0 + i < m.length; i++) { const tt = i / r; m[s0 + i] += 0.3 * Math.exp(-tt / 0.25) * Math.sin(2 * Math.PI * f * tt); }
    t += dur;
  }
  for (let i = 0; i < m.length; i++) m[i] += (rnd() * 2 - 1) * 0.01;
  const fp = run(m, r);
  console.log('でたらめなメロディ 120 秒での誤検出:', fp.length, '回', fp.map((f) => f.cue + f.part + ' ' + f.ratio.toFixed(2) + '/' + f.pure.toFixed(2)).join(', '));
  assert.ok(fp.length <= 1, 'メロディで誤検出 ' + fp.length);
}
console.log('gosound: ok');
