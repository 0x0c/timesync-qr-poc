/* 本番の曲データ(music/)を、手元の音源ファイルで試す(Node)。音源はリポジトリに入れないので、ファイルを渡して使う
 *   node test/music-files.mjs a.mp3 b.mp3 …   (music/index.json と同じ順番)
 * 各曲の頭から 40 秒を、test/music.mjs と同じ方法(音色の癖・残響・客席のざわめき)で崩して、全曲の指紋で照合する。
 * 見るもの: 正しい曲として見つけたか、鳴り始めの時刻の誤差、別の曲として反応しなかったか。実機のスピーカー・マイク・会場は再現していません */
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import fs from 'fs';
const require = createRequire(import.meta.url);
const M = require('../js/musiccue.js');
const files = process.argv.slice(2);
if (!files.length) { console.log('使い方: node test/music-files.mjs a.mp3 b.mp3 …(music/index.json と同じ順番)'); process.exit(1); }
const src = fs.readFileSync(new URL('./music.mjs', import.meta.url), 'utf8');
const H = new Function('M', src.slice(src.indexOf('let seed'), src.indexOf('// 照合:')) + '; return { resample, eq, conv, rir, crowd, rms, rnd };')(M);
const idx = JSON.parse(fs.readFileSync(new URL('../music/index.json', import.meta.url)));
const songs = idx.songs.map((s) => JSON.parse(fs.readFileSync(new URL('../music/' + s.file, import.meta.url))));
const R = 16000, N = +(process.env.N || 4);
const load = (f) => { const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', String(R), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 }); return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)); };
let fail = 0;
files.forEach((f, si) => {
  const song = songs[si], on = song.tpl.onsetSec * 1000, x0 = load(f), end = Math.min(x0.length, Math.round(R * (song.tpl.onsetSec + song.tpl.anchorMs / 1000 + 25)));
  const x = x0.slice(0, end), cr = H.crowd(x.length, R);
  console.log('\n' + song.id + '(' + song.name + '): 鳴り始め ' + song.tpl.onsetSec + ' 秒・指紋の区間 +' + (song.tpl.anchorMs / 1000) + ' 秒');
  for (const rt of [0, 0.8, 1.5]) for (const snr of [10, 0, -6]) {
    let ok = 0; const err = [], wrong = [];
    for (let k = 0; k < N; k++) {
      let y = H.eq(x, R); if (rt) y = H.conv(y, H.rir(R, rt, -2 + H.rnd() * 8));
      const a = H.rms(y) / H.rms(cr) * Math.pow(10, -snr / 20), z = new Float32Array(y.length);
      for (let i = 0; i < y.length; i++) z[i] = y[i] + cr[i] * a;
      const d = M.multiMatcher(songs.map((s) => s.tpl), R, process.env.TH ? { th: +process.env.TH } : undefined);
      let got = null;
      for (let i = 0; i < z.length && !got; i += 2048) {
        const e = Math.min(z.length, i + 2048), r = d.push(z.subarray(i, e), e * 1000 / R);
        if (r) { if (r.index === si && Math.abs(r.onsetMs - on) < 300) got = r; else wrong.push(songs[r.index].id + '@' + (r.onsetMs / 1000).toFixed(1)); }
      }
      if (got) { ok++; err.push(got.onsetMs - on); }
    }
    const med = err.length ? [...err].sort((p, q) => p - q)[Math.floor(err.length / 2)].toFixed(0) + ' ms' : '-';
    console.log('  残響 ' + rt + '秒 / ざわめき ' + (snr > 0 ? '+' : '') + snr + 'dB: ' + ok + '/' + N + '・誤差中央 ' + med + (wrong.length ? '・取り違え ' + wrong.join(' ') : ''));
    if (wrong.some((w) => !w.startsWith(song.id))) fail++;
  }
});
console.log(fail ? '\n別の曲として反応した条件があります' : '\n別の曲としての反応: なし');
