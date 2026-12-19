/* 曲で開始の曲データを作る: 音源ファイル → 曲の冒頭の指紋 + 演出データ(拍・小節頭・盛り上がり・区切り)→ music/ に書き出す
 *   node tools/music-build.mjs a.mp3 b.mp3 … [--names "名前1,名前2,…"] [--sec 3] [--offset 0] [--th 0.62]
 *   node tools/music-build.mjs --test --out music-test   (仮のテスト曲3つ。試験用で、ページの URL に ?songs=test を付けると使う)
 *   node tools/music-build.mjs --test --wav DIR  (テスト曲を WAV にも書き出す。PA や別の端末で鳴らして試す用)
 * 書き出すもの: music/index.json(曲の一覧)と music/<id>.json(1曲ぶん: 指紋 tpl と演出データ show)。前の曲データは消します(--out で別のフォルダ)。
 * 音源は ffmpeg で読めるものなら何でも(mp3 / m4a / wav …)。ffmpeg が無い場合は WAV だけ読めます。
 *   --skip    先頭の何秒を飛ばしてから「曲の鳴り始め」を探すか(既定0。前置きなど、本番で流れない部分を飛ばす。曲ごとにカンマ区切りでも書ける)。
 *             飛ばした位置の前後(-1〜+3秒)で、いちばん大きく音が立ち上がる所を鳴り始めにする
 *   --range   鳴り始めから何秒の範囲で、指紋にする区間を探すか(既定15)。範囲の中で「曲のほかの所・ほかの曲と一番似ていない」3秒を自動で選ぶ。
 *             選んだ区間が遅いほど、開始が分かるのも遅れる(区間の終わり + 約0.2秒)。ショーは曲の鳴り始めを T として、途中から合流する
 *   --sec     指紋にする長さ(秒。既定3。長いほど取り違えにくいが、開始が分かるのがその分遅れる。2秒以下はシミュレーションで見逃しが多い)
 *   --offset  曲の鳴り始め(先頭の無音のあと)から、ショー開始 T までのミリ秒(既定0 = 曲の頭が T)
 *   --th      一致とみなす相関。既定は曲ごとに自動(ほかの曲との一致の最大 + 0.12、同じ曲のほかの所 + 0.05、0.4 のうち大きい方。上限 0.62)
 *   --every   曲の途中の指紋の間隔(秒。既定8。0 で作らない)。ショーが始まっていないときは、曲の途中から聞いても、どこを流れているかが分かって途中から始まる。
 *             同じ曲のほかの所(サビの繰り返しなど)やほかの曲と似ている区間は使わない
 *   --ids     曲の id(カンマ区切り。既定 song1, song2, …)
 * 指紋も演出データも特徴量だけで、音そのものは入りません(元の音には戻せない)。
 * 作ったあと、それぞれの指紋で全曲を照合して「冒頭以外で冒頭に似ている箇所」と「ほかの曲との取り違え」を表示します。 */
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { analyze } from './analyze.mjs';
import { ROLES } from './structure.mjs';
const require = createRequire(import.meta.url);
const M = require('../js/musiccue.js');

const args = process.argv.slice(2), opt = {}, files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) { const k = args[i].slice(2); opt[k] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true; }
  else files.push(args[i]);
}
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const dir = opt.out || path.join(root, 'music');
const RATE = 22050;   // 指紋も解析も 5〜8kHz までしか見ないので 22.05kHz で読む

function readWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('WAV ではありません(ffmpeg を入れてください)');
  let p = 12, fmt = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4), len = buf.readUInt32LE(p + 4), d = p + 8;
    if (id === 'fmt ') fmt = { tag: buf.readUInt16LE(d), ch: buf.readUInt16LE(d + 2), rate: buf.readUInt32LE(d + 4), bits: buf.readUInt16LE(d + 14) };
    if (id === 'data' && fmt) {
      const bps = fmt.bits / 8, n = Math.floor(len / bps / fmt.ch), x = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < fmt.ch; c++) {
          const o = d + (i * fmt.ch + c) * bps;
          s += fmt.bits === 16 ? buf.readInt16LE(o) / 32768 : fmt.bits === 32 && fmt.tag === 3 ? buf.readFloatLE(o) : fmt.bits === 24 ? (buf.readIntLE(o, 3) / 8388608) : NaN;
        }
        x[i] = s / fmt.ch;
      }
      if (Number.isNaN(x[0])) throw new Error('この WAV の形式(' + fmt.bits + 'bit)は読めません(ffmpeg を入れてください)');
      return { x, rate: fmt.rate };
    }
    p = d + len + (len & 1);
  }
  throw new Error('WAV の data が見つかりません');
}
function load(file) {
  try {
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
    return { x: new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), rate: RATE };
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error('ffmpeg で読めません: ' + (e.stderr ? e.stderr.toString() : e.message));
    return readWav(fs.readFileSync(file));
  }
}
function writeWav(file, x, rate) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  fs.writeFileSync(file, b);
}

const names = opt.names ? String(opt.names).split(',').map((s) => s.trim()) : [];
const songs = [];
if (opt.test) {
  for (let k = 1; k <= 3; k++) {
    const test = { seed: k, structured: true }, x = M.testTrack(RATE, test);
    songs.push({ id: 'test' + k, name: names[k - 1] || 'テスト曲' + k + '(仮)', x, rate: RATE, test });
    if (opt.wav) { fs.mkdirSync(opt.wav, { recursive: true }); writeWav(path.join(opt.wav, 'test' + k + '.wav'), x, RATE); }
  }
  if (opt.wav) console.log('テスト曲を書き出しました: ' + opt.wav + '/test1〜3.wav');
} else if (files.length) {
  const ids = opt.ids ? String(opt.ids).split(',').map((s) => s.trim()) : [];
  files.forEach((f, i) => { const { x, rate } = load(f); songs.push({ id: ids[i] || 'song' + (i + 1), name: names[i] || path.basename(f).replace(/\.[^.]+$/, ''), x, rate }); });
} else {
  console.log('使い方: node tools/music-build.mjs a.mp3 b.mp3 … [--names "名前1,名前2"] [--sec 3] [--offset 0] [--th 0.62]  /  node tools/music-build.mjs --test');
  process.exit(1);
}

const sec = +(opt.sec || 3), offsetMs = Math.round(+(opt.offset || 0)), range = +(opt.range || 15);
const skips = String(opt.skip || 0).split(',').map(Number);

/* 指紋にする区間を選ぶ: 鳴り始めから range 秒の中で、0.5秒おきの候補ごとに「同じ曲のほかの所(±1.5秒は除く)とほかの曲」との
 * 相関の最大を求め、いちばん小さい(= 取り違えにくい)ものを選ぶ。静かすぎる候補は除き、遅い候補は少しだけ不利にする(開始が分かるのが遅れるため) */
const cfg = M.CFG, B = cfg.bands, MF = Math.round(sec * 1000 / M.HOP_MS);
function features(x, rate) {
  const fx = M.extractor(rate, cfg), rows = [];
  fx.push(x, null, (v, t) => rows.push({ v, t }));
  const F = new Float32Array(rows.length * B); rows.forEach((r, i) => F.set(r.v, i * B));
  // 帯ごとの累積和(窓の帯平均と大きさを素早く出す)
  const S = new Float64Array((rows.length + 1) * B), Q = new Float64Array((rows.length + 1) * B);
  for (let i = 0; i < rows.length; i++) for (let b = 0; b < B; b++) { const v = F[i * B + b]; S[(i + 1) * B + b] = S[i * B + b] + v; Q[(i + 1) * B + b] = Q[i * B + b] + v * v; }
  return { F, S, Q, n: rows.length, t0: rows.length ? rows[0].t : 0 };
}
function tplAt(f, c) {   // 候補 c(刻み)の指紋: 帯ごとに平均を引き、大きさ 1
  const T = new Float32Array(MF * B); let nn = 0;
  for (let b = 0; b < B; b++) { const m = (f.S[(c + MF) * B + b] - f.S[c * B + b]) / MF; for (let t = 0; t < MF; t++) { const v = f.F[(c + t) * B + b] - m; T[t * B + b] = v; nn += v * v; } }
  const k = 1 / Math.sqrt(nn || 1); for (let i = 0; i < T.length; i++) T[i] *= k;
  return { T, power: nn / (MF * B) };
}
function corrAt(f, T, L) {
  let dot = 0, nn = 0;
  for (let t = 0; t < MF; t++) { const o = (L + t) * B, tt = t * B; for (let b = 0; b < B; b++) dot += T[tt + b] * f.F[o + b]; }
  for (let b = 0; b < B; b++) { const sm = f.S[(L + MF) * B + b] - f.S[L * B + b], sq = f.Q[(L + MF) * B + b] - f.Q[L * B + b]; nn += sq - sm * sm / MF; }
  return nn > 1e-9 ? dot / Math.sqrt(nn) : 0;
}
function choose(s, all) {
  const f = s.feat, c0 = Math.max(0, Math.round((s.onset / s.rate * 1000 - f.t0) / M.HOP_MS)), c1 = Math.min(f.n - MF - 1, c0 + Math.round(range * 1000 / M.HOP_MS) - MF);
  const cands = [];
  for (let c = c0; c <= c1; c += 50) cands.push({ c, ...tplAt(f, c) });
  const pmed = cands.map((q) => q.power).sort((a, b) => a - b)[Math.floor(cands.length / 2)];
  let best = null;
  for (const q of cands) {
    if (q.power < pmed * 0.3) continue;   // 静かすぎる・変化が少なすぎる
    let worst = 0, where = '', wSelf = 0, wOther = 0;
    for (const o of all) {
      for (let L = 0; L + MF < o.feat.n; L += 5) {
        if (o === s && Math.abs(L - q.c) < 150) continue;
        const r = corrAt(o.feat, q.T, L);
        if (o === s) wSelf = Math.max(wSelf, r); else wOther = Math.max(wOther, r);
        if (r > worst) { worst = r; where = (o === s ? '同じ曲' : o.id) + ' ' + ((o.feat.t0 + L * M.HOP_MS) / 1000).toFixed(1) + '秒'; }
      }
    }
    const cost = worst + 0.01 * (q.c - c0) / 100;   // 1秒遅いごとに 0.01 不利
    q.worst = worst; q.where = where; q.wSelf = wSelf; q.wOther = wOther;
    if (!best || cost < best.cost) best = Object.assign(q, { cost });
  }
  return { best, cands };
}

/* 鳴り始め(テスト曲以外): 飛ばした位置の前後(-1〜+3秒)で、直前0.2秒より大きく立ち上がる所(10ms ごとの dB の差が最大)。
 * 前置きのあとに短い無音があって曲が始まる、のような形を想定。見つからなければ飛ばした位置からの最初の音 */
function onsetNear(x, rate, skip) {
  const w = Math.round(rate / 100), db = [];
  for (let i = 0; i + w <= x.length; i += w) { let e = 0; for (let j = 0; j < w; j++) e += x[i + j] * x[i + j]; db.push(10 * Math.log10(e / w + 1e-12)); }
  // 最大の -60dB より小さい所は -60dB とみなす(ファイルの頭の完全な無音からの立ち上がりを、曲の始まりと取り違えないため)
  let mx = -Infinity; for (const v of db) if (v > mx) mx = v;
  for (let i = 0; i < db.length; i++) db[i] = Math.max(db[i], mx - 60);
  const k0 = Math.max(20, Math.round(skip / w) - 100), k1 = Math.min(db.length - 5, Math.round(skip / w) + 300);
  let best = -1, bv = 12;   // 12dB 以上の立ち上がりだけ
  for (let k = k0; k < k1; k++) {
    let past = 0; for (let j = k - 20; j < k; j++) past += db[j] / 20;
    let fut = 0; for (let j = k; j < k + 5; j++) fut += db[j] / 5;
    if (fut - past > bv) { bv = fut - past; best = k; }
  }
  if (best < 0) return skip + M.onsetIndex(x.subarray(skip), rate);
  let past = 0; for (let j = best - 20; j < best; j++) past += db[j] / 20;
  let k = best; while (k > best - 5 && db[k - 1] > past + 12) k--;   // 立ち上がりの最初の10ms
  return k * w;
}
songs.forEach((s, i) => {
  const skip = Math.round((skips[i] != null && !Number.isNaN(skips[i]) ? skips[i] : skips[0] || 0) * s.rate);
  s.onset = s.test ? M.onsetIndex(s.x, s.rate) : onsetNear(s.x, s.rate, skip);
  s.feat = features(s.x, s.rate);
});
for (const s of songs) {
  const { best, cands } = choose(s, songs);
  const anchor = Math.round(s.onset + ((s.feat.t0 + best.c * M.HOP_MS) / 1000 * s.rate - s.onset));
  s.choice = best;
  s.tpl = M.buildTemplate(s.x, s.rate, { sec, offsetMs, name: s.name, synthetic: !!s.test, onset: s.onset, anchor: Math.max(s.onset, anchor) });
  s.tplNote = '指紋: 鳴り始めから ' + (s.tpl.anchorMs / 1000).toFixed(1) + '〜' + (s.tpl.anchorMs / 1000 + sec).toFixed(1) + ' 秒(候補 ' + cands.length + ' のうち、ほかの所との一致が最小 ' + best.worst.toFixed(2) + '・' + best.where + ')。開始が分かるのは鳴り始めの約 ' + (s.tpl.anchorMs / 1000 + sec + 0.3).toFixed(1) + ' 秒後';
}
/* 曲の途中の指紋: 1秒おきの候補を、粗くした特徴(4刻み×2帯をまとめる)で「同じ曲のほかの所・ほかの曲」との相関の最大を求め、
 * 小さい(= 取り違えにくい)ものから、互いに every 秒以上離して選ぶ。似た所の多い区間(サビの繰り返しなど)は選ばれない */
const every = opt.every != null ? +opt.every : 8;
function pooled(f) {
  const PT = 4, PB = 2, n = Math.floor(f.n / PT), b2 = B / PB, P = new Float32Array(n * b2);
  for (let i = 0; i < n; i++) for (let b = 0; b < b2; b++) { let v = 0; for (let t = 0; t < PT; t++) for (let k = 0; k < PB; k++) v += f.F[((i * PT + t) * B) + b * PB + k]; P[i * b2 + b] = v / (PT * PB); }
  const S = new Float64Array((n + 1) * b2), Q = new Float64Array((n + 1) * b2);
  for (let i = 0; i < n; i++) for (let b = 0; b < b2; b++) { const v = P[i * b2 + b]; S[(i + 1) * b2 + b] = S[i * b2 + b] + v; Q[(i + 1) * b2 + b] = Q[i * b2 + b] + v * v; }
  return { P, S, Q, n, B: b2, M: Math.round(MF / PT), PT };
}
function pTpl(g, c) {
  const M = g.M, b2 = g.B, T = new Float32Array(M * b2); let nn = 0;
  for (let b = 0; b < b2; b++) { const m = (g.S[(c + M) * b2 + b] - g.S[c * b2 + b]) / M; for (let t = 0; t < M; t++) { const v = g.P[(c + t) * b2 + b] - m; T[t * b2 + b] = v; nn += v * v; } }
  const k = 1 / Math.sqrt(nn || 1); for (let i = 0; i < T.length; i++) T[i] *= k;
  return { T, power: nn / (M * b2) };
}
function pCorr(g, T, L) {
  const M = g.M, b2 = g.B; let dot = 0, nn = 0;
  for (let t = 0; t < M; t++) { const o = (L + t) * b2, tt = t * b2; for (let b = 0; b < b2; b++) dot += T[tt + b] * g.P[o + b]; }
  for (let b = 0; b < b2; b++) { const sm = g.S[(L + M) * b2 + b] - g.S[L * b2 + b], sq = g.Q[(L + M) * b2 + b] - g.Q[L * b2 + b]; nn += sq - sm * sm / M; }
  return nn > 1e-9 ? dot / Math.sqrt(nn) : 0;
}
if (every > 0) {
  const t0 = Date.now();
  songs.forEach((s) => { s.pool = pooled(s.feat); });
  for (const s of songs) {
    const g = s.pool, f = s.feat, hop = M.HOP_MS * g.PT;
    const main0 = (s.tpl.onsetSec * 1000 + s.tpl.anchorMs - f.t0) / hop;   // 冒頭の指紋の位置(粗い刻み)
    const c0 = Math.ceil(main0 + MF / g.PT + 1000 / hop), c1 = g.n - g.M - 1, cands = [];
    for (let c = c0; c <= c1; c += Math.round(1000 / hop)) { const q = pTpl(g, c); cands.push({ c, ...q }); }
    if (!cands.length) continue;
    const pmed = cands.map((q) => q.power).sort((a, b) => a - b)[Math.floor(cands.length / 2)];
    for (const q of cands) {
      q.self = 0; q.other = 0;
      if (q.power < pmed * 0.3) { q.self = 1; continue; }
      for (const o of songs) for (let L = 0; L + o.pool.M < o.pool.n; L += 2) {
        if (o === s && Math.abs(L - q.c) < Math.round(1500 / hop)) continue;
        const r = pCorr(o.pool, q.T, L);
        if (o === s) { if (r > q.self) q.self = r; } else if (r > q.other) q.other = r;
      }
    }
    const pick = [];
    for (const q of cands.slice().sort((a, b) => Math.max(a.self, a.other) - Math.max(b.self, b.other))) {
      if (Math.max(q.self, q.other) > 0.55) break;   // これより似ている所がある区間は使わない
      if (pick.some((p) => Math.abs(p.c - q.c) * hop < every * 1000)) continue;
      pick.push(q);
    }
    pick.sort((a, b) => a.c - b.c);
    // 選んだものは細かい特徴(全刻み・全帯)でも確かめる。粗い特徴では似ていなくても、細かく見ると似ている所がある(繰り返しのフレーズなど)
    s.tpl.extra = [];
    for (const q of pick) {
      const c = q.c * g.PT, full = tplAt(f, c);
      let self = 0, other = 0;
      for (const o of songs) for (let L = 0; L + MF < o.feat.n; L += 3) {
        if (o === s && Math.abs(L - c) < 150) continue;
        const r = corrAt(o.feat, full.T, L);
        if (o === s) { if (r > self) self = r; } else if (r > other) other = r;
      }
      const thq = Math.max(0.45, self + 0.1, other + 0.12);
      if (thq > M.TH) continue;   // 細かく見ると、ほかの所と似すぎている
      const at = Math.round((f.t0 + c * M.HOP_MS) / 1000 * s.rate);
      const t = M.buildTemplate(s.x, s.rate, { sec, offsetMs, onset: s.onset, anchor: at, cfg: s.tpl.cfg });
      s.tpl.extra.push({ anchorMs: t.anchorMs, data: t.data, th: +thq.toFixed(2) });
    }
    console.log('■ ' + s.id + ': 曲の途中の指紋 ' + s.tpl.extra.length + ' 個(候補 ' + cands.length + '): ' + s.tpl.extra.map((e) => (e.anchorMs / 1000).toFixed(0) + 's(' + e.th + ')').join(' '));
  }
  console.log('  (' + ((Date.now() - t0) / 1000).toFixed(0) + ' 秒)');
}

for (const s of songs) {
  // 閾値: 曲ごとに決める。似ている所が少ない曲ほど下げて、ざわめきの中でも見つけやすくする
  //   ほかの曲との一致の最大 + 0.12、同じ曲のほかの所との一致の最大 + 0.05、0.4 の大きい方(上限は既定の TH)。--th で全曲同じ値にできる
  s.tpl.th = opt.th ? +opt.th : +Math.min(M.TH, Math.max(0.4, s.choice.wOther + 0.12, s.choice.wSelf + 0.05)).toFixed(2);
  s.show = analyze(s.x, s.rate, { onset: Math.round(s.tpl.onsetSec * s.rate) });   // 指紋と同じ鳴り始め(ms に丸めた値)から
  const secs = s.show.sections.map((q) => (q.at / 1000).toFixed(1) + 's ' + (ROLES[q.role] || q.label) + (q.last ? '(最後)' : '')).join(' / ');
  console.log('\n■ ' + s.id + ': ' + s.name + '(' + (s.x.length / s.rate).toFixed(1) + ' 秒、鳴り始め ' + s.tpl.onsetSec.toFixed(2) + ' 秒)');
  console.log('  ' + s.tplNote + '。閾値 ' + s.tpl.th);
  console.log('  テンポ ' + s.show.bpm + ' BPM・拍 ' + s.show.beats.length + '・小節 ' + s.show.bars.length + ' / 区切り: ' + secs);
}

// 取り違えの確認: それぞれの指紋で全曲を照合する
const th = (t) => t.th || M.TH;
console.log('\n照合の確認(曲を頭から流して、指紋の所以外で閾値の 0.8 倍以上に反応した所。時刻はそこを鳴り始めとみなした時刻):');
let bad = 0;
for (const a of songs) {
  for (const b of songs) {
    const d = M.matcher(a.tpl, b.rate, { th: th(a.tpl) * 0.8 }), hits = [];
    for (let i = 0; i < b.x.length; i += 2048) { const e = Math.min(b.x.length, i + 2048), r = d.push(b.x.subarray(i, e), e * 1000 / b.rate); if (r) hits.push(r); }
    const on = b.tpl.onsetSec * 1000;
    const self = a === b ? hits.find((h) => Math.abs(h.onsetMs - on) < 50) : null;
    if (a === b) console.log('  ' + a.id + ' の鳴り始め: ' + (self ? 'ずれ ' + (self.onsetMs - on).toFixed(1) + ' ms・一致 ' + self.score.toFixed(2) : '照合できません(指紋の区間が無音に近い、など)'));
    hits.filter((h) => h !== self).forEach((h) => {
      const over = h.score >= th(a.tpl);
      if (over && a !== b) bad++;
      console.log('    ' + a.id + ' の指紋が ' + (a === b ? '同じ曲' : b.id) + ' の ' + (h.onsetMs / 1000).toFixed(2) + ' 秒あたりに反応・一致 ' + h.score.toFixed(2) + (over ? '  ← 閾値以上' + (a === b ? '(Go待ちの間に流れると始まる。ショー中は無視)' : '(別の曲で始まってしまう)') : ''));
    });
  }
}
if (bad) console.log('注意: 別の曲で閾値を超えた所があります。--sec を長くするか --th を上げてください');

fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(dir)) if (/\.json$/.test(f)) fs.unlinkSync(path.join(dir, f));
const index = { v: 1, songs: [] };
for (const s of songs) {
  const file = s.id + '.json';
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ v: 1, id: s.id, name: s.name, test: s.test || null, tpl: s.tpl, show: s.show }) + '\n');
  index.songs.push({ id: s.id, name: s.name, file });
}
fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 1) + '\n');
console.log('\n書き出しました: ' + path.relative(process.cwd(), dir) + '/index.json と ' + songs.map((s) => s.id + '.json(' + fs.statSync(path.join(dir, s.id + '.json')).size + ' バイト)').join(', '));
