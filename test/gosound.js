/* Node の自己テスト: 音のGo合図(js/gosound.js)
 * 文字列の形式と、ggwave で「音にする → 雑音・減衰・送受信のサンプリング周波数違い → 4096ずつ区切って復号」できるかを確かめる。
 * マイク・スピーカー・部屋の響きは再現していない(実機で確かめること)。 */
const assert = require('assert');
const path = require('path');
const SPGo = require(path.join(__dirname, '../js/gosound.js'));
const factory = require(path.join(__dirname, '../vendor/ggwave/ggwave.js'));

// 1) 形式
assert.strictEqual(SPGo.decode(SPGo.encode(123456, 'k3')).at, 123456);
assert.deepStrictEqual(SPGo.decode(SPGo.encode(5, 'ab')), { at: 5, id: 'ab' });
const t = SPGo.encode(987654321, 'zz');
assert.ok(t.length <= 16, 'payload length ' + t.length);
assert.strictEqual(SPGo.decode(t.slice(0, -1) + (t.slice(-1) === 'a' ? 'b' : 'a')), null, '検査文字が違えば捨てる');
assert.strictEqual(SPGo.decode('G1,12,ab'), null);
assert.strictEqual(SPGo.decode('hello'), null);

// 線形補間で周波数を変える(マスター 48kHz → スマホ 44.1kHz など)
function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor(x.length * to / from), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = i * from / to, k = Math.floor(p), f = p - k; y[i] = (x[k] || 0) * (1 - f) + (x[k + 1] || 0) * f; }
  return y;
}
// 疑似乱数(再現できるように)
let seed = 1; const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);

(async () => {
  const g = await SPGo.lib(factory);
  const cases = [];
  for (const [txRate, rxRate] of [[48000, 48000], [48000, 44100], [44100, 48000]])
    for (const [gain, noise] of [[1, 0], [0.2, 0.02], [0.05, 0.02], [0.02, 0.02]]) cases.push({ txRate, rxRate, gain, noise });
  let fails = 0;
  for (const c of cases) {
    const text = SPGo.encode(Math.floor(rnd() * 1e7), SPGo.newId());
    const w = resample(SPGo.wave(g, c.txRate, text, 50), c.txRate, c.rxRate);
    const pad = c.rxRate;                                  // 前後1秒の雑音
    const x = new Float32Array(w.length + pad * 2);
    for (let i = 0; i < x.length; i++) x[i] = (rnd() * 2 - 1) * c.noise;
    for (let i = 0; i < w.length; i++) x[pad + i] += w[i] * c.gain;
    const rx = SPGo.receiver(g, c.rxRate);
    let got = null, atS = null;
    for (let i = 0; i + 4096 <= x.length; i += 4096) {
      const r = rx(x.slice(i, i + 4096));
      if (r && !got) { got = r; atS = (i + 4096 - pad) / c.rxRate; }
    }
    rx.close();
    const ok = got === text;
    if (!ok && c.gain >= 0.05) fails++;   // 音量x0.02(雑音より小さい)は読めなくてよい: どこまで読めるかの目安として表示だけ
    console.log((ok ? 'ok  ' : 'NG  ') + c.txRate + '→' + c.rxRate + ' 音量x' + c.gain + ' 雑音±' + c.noise +
      ' 長さ ' + (w.length / c.rxRate).toFixed(2) + 's' + (ok ? ' 復号は鳴り始めから ' + atS.toFixed(2) + 's' : ' got=' + JSON.stringify(got)));
  }
  assert.strictEqual(fails, 0, fails + ' 件読めなかった');
  console.log('gosound: ok');
})().catch((e) => { console.error(e); process.exit(1); });
