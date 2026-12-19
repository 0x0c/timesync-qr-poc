/* 音の合図(マスター → スマホ): Go(開始)と Stop(停止)を、決まったチャイムで知らせる。
 *   Go  : ド・ミ・ソ・ド(上り)→ 1秒後に ド・ソ・ミ・ド(下り)
 *   Stop: ソ・ド・ソ・ド → 1秒後に ド・ミ・ド・ミ(高い方)
 * (ド C6=1047Hz, ミ E6=1319Hz, ソ G6=1568Hz, 高いド C7=2093Hz。鈴のような音で、どれも1音 160ms)
 *
 * 音でデータは送らない。時計はQRで合っているので、「いつ鳴ったか」だけで時刻が決まるようにする:
 *   マスター: ショー時刻のちょうど1秒刻み e に1つ目のチャイムを鳴らし(押してから最大1秒待つ)、
 *             Go なら T = e + 5秒 にショー開始、Stop なら e + 3秒 にショーを止める。
 *   スマホ  : 聞こえた時刻(自分のショー時刻)から想定の遅れ 0.1秒 を引いて1秒刻みに丸めると e。
 * 音が届くまでの時間・スピーカーやマイクの遅れ・検出の遅れは、合計 -0.4〜+0.6 秒の範囲ならずれにならない
 * (丸めるので、そろい具合はQRの同期と同じ)。2つ目のチャイムだけ聞こえた場合は1秒引く。
 *
 * 検出: 10ms ごとに、4つの音程の強さ(Goertzel)と全体の強さを求め、各チャイムの音の並び(160ms ずつ)に合うかを点数にする。
 *   比  : その時に鳴っているはずの音程が4つの音程の中で占める割合(でたらめなら 0.25)
 *   純度: その音程が全体の音のうち占める割合(雑音や話し声・音楽が大きいと下がる)
 * ブラウザ(window.SPGo)と Node(require)の両方で使えます(音の入出力はブラウザだけ)。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SPGo = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FREQS = [1046.5, 1318.5, 1568.0, 2093.0];   // C6 E6 G6 C7
  // 合図ごとの2つのチャイム(音程の番号の並び)と、e から効くまでの時間。どの2つの並びも4音のうち3音以上が違う
  const CUES = {
    go:   { parts: [[0, 1, 2, 3], [3, 2, 1, 0]], lead: 5000 },
    stop: { parts: [[2, 0, 2, 0], [3, 1, 3, 1]], lead: 3000 }
  };
  const NOTE_MS = 160, SECOND_MS = 1000;             // 1音の間隔、2つ目のチャイムを鳴らすまで
  const GRID_MS = 1000, DELAY_MS = 100;              // 1秒刻み、想定の遅れ
  const HOP_MS = 10;                                 // 解析の刻み
  const USE = 10;                                    // 1音の最初の 100ms(10刻み)だけ見る(残響が次の音に残るため)
  const TAU = 0.12;                                  // 音の減衰(秒)。長いと前の音が残って聞き分けにくい
  const TH_RATIO = 0.85, TH_PURE = 0.15;             // 検出の閾値(test/gosound.js で確かめた)

  /* ---------- 音を作る ----------
   * 鈴の音: 正弦波 + 少しだけ 2.76倍の倍音(ベルらしさ。検出に使う音程とは重ならない)、5ms で立ち上がり 0.3秒ほどで消える */
  function synth(cue, rate, volume) {
    const amp = 0.9 * Math.min(1, Math.max(0.05, (volume == null ? 70 : volume) / 100));
    const len = Math.ceil(rate * (SECOND_MS + NOTE_MS * 4 + 700) / 1000), out = new Float32Array(len);
    const note = (f, t0) => {
      const s0 = Math.round(t0 * rate / 1000), n = Math.round(rate * 0.9);
      for (let i = 0; i < n && s0 + i < len; i++) {
        const t = i / rate, env = Math.min(1, t / 0.005) * Math.exp(-t / TAU);
        out[s0 + i] += amp * env * (Math.sin(2 * Math.PI * f * t) + 0.12 * Math.exp(-t / 0.08) * Math.sin(2 * Math.PI * f * 2.76 * t));
      }
    };
    CUES[cue].parts.forEach((order, p) => order.forEach((k, j) => note(FREQS[k], p * SECOND_MS + j * NOTE_MS)));
    let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(out[i]));
    if (peak > 0.95) for (let i = 0; i < len; i++) out[i] *= 0.95 / peak;
    return out;
  }

  /* ---------- 検出 ----------
   * const d = detector(rate); d.push(f32, tEndMs) → 見つかれば { cue: 'go'|'stop', part: 0|1, onsetMs, ratio, pure } を返す
   *   tEndMs: f32 の最後のサンプルの時刻(呼ぶ側の時計。ブラウザでは performance.now)
   *   onsetMs: 見つかったチャイムの1音目の鳴り始め(同じ時計) */
  const PATTERNS = [];
  Object.keys(CUES).forEach((cue) => CUES[cue].parts.forEach((order, part) => PATTERNS.push({ cue, part, order })));
  function detector(rate) {
    const hop = Math.round(rate * HOP_MS / 1000);
    const coef = FREQS.map((f) => 2 * Math.cos(2 * Math.PI * f / rate));
    const stride = NOTE_MS / HOP_MS, span = stride * 3 + USE;   // 1つの並びにかかる刻み数
    const frames = [];   // { t: 刻みの始まりの時刻, p: [4つの音程の強さ], e: 全体の強さ }
    const buf = new Float32Array(hop);
    let fill = 0, cand = null, quietUntil = -1e9;

    function analyze(t) {
      const p = coef.map((c) => {
        let s1 = 0, s2 = 0;
        for (let i = 0; i < hop; i++) { const s0 = buf[i] + c * s1 - s2; s2 = s1; s1 = s0; }
        return s1 * s1 + s2 * s2 - c * s1 * s2;
      });
      let e = 0; for (let i = 0; i < hop; i++) e += buf[i] * buf[i];
      frames.push({ t, p, e });
      if (frames.length > span + 40) frames.shift();
    }
    function score(order, s) {
      let ratio = 0, pure = 0, n = 0;
      for (let j = 0; j < 4; j++) for (let u = 0; u < USE; u++) {
        const f = frames[s + j * stride + u], k = order[j];
        ratio += f.p[k] / (f.p[0] + f.p[1] + f.p[2] + f.p[3] + 1e-12);
        pure += Math.min(1, 2 * f.p[k] / (hop * f.e + 1e-12));   // 純音なら約1
        n++;
      }
      return { ratio: ratio / n, pure: pure / n };
    }
    function check() {
      const s = frames.length - span;
      if (s < 0) return null;
      let best = null;
      for (const pt of PATTERNS) {
        const r = score(pt.order, s);
        if (r.ratio >= TH_RATIO && r.pure >= TH_PURE && (!best || r.ratio + r.pure > best.ratio + best.pure))
          best = { cue: pt.cue, part: pt.part, onsetMs: frames[s].t, ratio: r.ratio, pure: r.pure };
      }
      // 閾値を超えてから数刻みのうち、いちばん点の高い位置を鳴り始めとする
      if (best && (!cand || best.ratio + best.pure > cand.ratio + cand.pure)) cand = best;
      if (cand && frames[frames.length - 1].t - cand.onsetMs > (span + 4) * HOP_MS) {
        const out = cand; cand = null;
        if (out.onsetMs < quietUntil) return null;   // 同じチャイムを二重に数えない
        quietUntil = out.onsetMs + NOTE_MS * 4;
        return out;
      }
      return null;
    }
    return {
      push(x, tEndMs) {
        let found = null;
        const t0 = tEndMs - x.length * 1000 / rate;   // x[0] の時刻
        for (let i = 0; i < x.length; i++) {
          buf[fill++] = x[i];
          if (fill === hop) {
            fill = 0;
            analyze(t0 + (i + 1 - hop) * 1000 / rate);
            const r = check();
            if (r) found = r;
          }
        }
        return found;
      }
    };
  }

  // スマホ: 聞こえた時刻(自分のショー時刻)から、合図が効く時刻(Go なら T、Stop なら止める時刻)を求める
  function timeFromHeard(cue, part, heardShowMs) {
    const e = heardShowMs - part * SECOND_MS - DELAY_MS;
    return Math.round(e / GRID_MS) * GRID_MS + CUES[cue].lead;
  }
  // マスター: 今(ショー時刻)から、鳴らす時刻 e(1秒刻み。準備に 150ms 見る)と効く時刻 at を決める
  function plan(cue, nowShowMs) {
    const e = Math.ceil((nowShowMs + 150) / GRID_MS) * GRID_MS;
    return { e, at: e + CUES[cue].lead };
  }

  const api = { FREQS, CUES, NOTE_MS, SECOND_MS, GRID_MS, DELAY_MS, synth, detector, timeFromHeard, plan, tap: null };

  /* ---------- 鳴らす(マスター) ----------
   * ブラウザは操作(クリック・キー)の中でしか音を出し始められない。Safari / iOS では、操作の中で AudioContext を作って
   * resume し、何か(無音でよい)を鳴らしておかないと、後から鳴らした音が出ないことがある。
   * そこで最初の操作で prime() を呼んで準備し、鳴らすときに止まっていたら resume を待ってから時刻を計算し直して鳴らす。
   * iOS / iPadOS はマナーモード(消音スイッチ)だと Web Audio が鳴らないので、対応していれば audioSession を playback にする。 */
  let outCtx = null;
  const AC = () => (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext));
  function prime() {
    try {
      if (typeof navigator !== 'undefined' && navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback';
    } catch (e) { /* 未対応は無視 */ }
    try {
      if (!outCtx || outCtx.state === 'closed') outCtx = new (AC())();
      if (outCtx.state !== 'running') outCtx.resume().catch(() => {});
      // 無音を1つ鳴らす(Safari / iOS の解除)
      const b = outCtx.createBuffer(1, 1, outCtx.sampleRate), s = outCtx.createBufferSource();
      s.buffer = b; s.connect(outCtx.destination); s.start(0);
    } catch (e) { outCtx = null; }
    return outCtx;
  }
  const outState = () => (outCtx ? outCtx.state + ' ' + (outCtx.sampleRate / 1000).toFixed(1) + 'kHz' : 'なし');
  // inMs 後(今から)にチャイムを鳴らし始める。出力の遅れ(outputLatency)のぶん早めに出す。
  // 戻り値: Promise<{ seconds: チャイムの長さ, state: 音声の状態 }>。鳴らせなければ reject
  // テスト用: SPGo.tap が関数なら、鳴らす波形と鳴らし始めまでの秒数をそれにも渡す(ヘッドレスでスマホのマイクに流し込む)
  api.prime = prime;
  api.outState = outState;
  api.play = async function (cue, inMs, volume) {
    const due = (typeof performance !== 'undefined' ? performance.now() : 0) + inMs;   // 鳴らし始める時刻(performance.now)
    const ctx = prime(), rate = ctx ? ctx.sampleRate : 48000;
    const w = synth(cue, rate, volume);
    if (typeof api.tap === 'function') api.tap(w, rate, Math.max(0, inMs / 1000));
    if (!ctx) throw new Error('このブラウザでは音を出せません');
    if (ctx.state !== 'running') {
      // 止まっていたら再開を待つ(最大 1 秒)
      await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1000))]).catch(() => {});
      if (ctx.state !== 'running') throw new Error('ブラウザが音を止めています(' + outState() + ')。ページを一度クリックしてからもう一度押してください');
    }
    const buf = ctx.createBuffer(1, w.length, rate); buf.getChannelData(0).set(w);
    const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination);
    const wait = (due - performance.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
    s.start(ctx.currentTime + Math.max(0, wait));
    return { seconds: w.length / rate, state: outState(), late: wait < -0.05 };
  };

  /* ---------- 聞く(スマホ。マイク) ----------
   * エコーキャンセル・ノイズ抑制・自動音量は切る(どれもチャイムや曲を「雑音」として消したり歪めたりする)。
   * onCue({ cue, part, onsetMs(performance.now の基準), ratio, pure }) はチャイムを聞くたびに呼ぶ。onLevel(0〜1) は入力の大きさ(表示用)。
   * onBlock(f32, tEndMs, rate) は届いた音のかたまりごとに呼ぶ(曲の冒頭の照合 js/musiccue.js が同じマイクを使う)。onCue は null でもよい */
  api.listen = async function (onCue, onLevel, onBlock) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }, video: false });
    let ctx;
    try {
      ctx = new (AC())();
      await ctx.resume();
      const rate = ctx.sampleRate, det = onCue ? detector(rate) : null;
      const src = ctx.createMediaStreamSource(stream);
      // ScriptProcessor は非推奨だが iOS Safari を含めどこでも動く。出力は無音にして destination につなぐ(つながないと呼ばれない)
      const sp = ctx.createScriptProcessor(2048, 1, 1), mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(sp); sp.connect(mute); mute.connect(ctx.destination);
      // かたまりの時刻: 呼ばれる時刻は数十ms ばらつく(遅れることはあっても早まることはない)ので、
      // 「今 - それまでに届いたサンプル数ぶんの時間」の直近 約8秒の最小値を、最初のサンプルの時刻とする(サンプル数で数えるのでばらつかない)
      let total = 0, lastAt = performance.now();
      const base = [];
      sp.onaudioprocess = (e) => {
        const x = e.inputBuffer.getChannelData(0);
        lastAt = performance.now();
        total += x.length;
        const span = total * 1000 / rate;
        base.push(performance.now() - span); if (base.length > 200) base.shift();
        let b0 = Infinity; for (let i = 0; i < base.length; i++) if (base[i] < b0) b0 = base[i];
        // このかたまりの最後のサンプルの時刻 ≒ 上の基準 + 経過 - 入力の遅れ(分かる範囲で)
        const tEnd = b0 + span - (ctx.baseLatency || 0) * 1000;
        if (onLevel) { let s = 0; for (let i = 0; i < x.length; i += 4) s += x[i] * x[i]; onLevel(Math.sqrt(s / (x.length / 4))); }
        if (det) { const r = det.push(x, tEnd); if (r) onCue(r); }
        if (onBlock) onBlock(x, tEnd, rate);
      };
      const stop = () => {
        sp.onaudioprocess = null;
        try { src.disconnect(); sp.disconnect(); } catch (e) { /* 無視 */ }
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
      };
      // 状態(見張り用): iOS ではほかの音・画面の切り替えなどで、マイクのトラックが止まったり(muted / ended)、
      // AudioContext が interrupted / suspended になったりして、音が届かなくなることがある
      const track = stream.getAudioTracks()[0];
      const status = () => ({ state: ctx.state, muted: !!(track && track.muted), ended: !track || track.readyState === 'ended', silentMs: performance.now() - lastAt });
      const resume = () => ctx.resume().catch(() => {});
      return { stop, rate, status, resume, ctx, track, label: (track || {}).label || '' };
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      if (ctx) ctx.close().catch(() => {});
      throw e;
    }
  };

  return api;
});
