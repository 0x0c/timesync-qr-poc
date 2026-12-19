/* 音のGo合図(マスター → スマホ)。ggwave(vendor/ggwave、FSK + Reed-Solomon)で短い文字列を音にして送る。
 *
 * 時計合わせはこれまでどおりQRで行い、音で送るのは「ショー開始時刻T(ショー時刻ms)」だけ。
 * スマホは同期済みの自分の時計で T に始めるので、音が届くまでの時間(1mあたり約2.9ms)や
 * 復号にかかる時間(1回の送信が約1.6秒)はそろい具合に影響しない。そのぶんマスターは「今 + 数秒」を T にして送る。
 *
 * 形式: "G1,<T(ms)>,<id(2文字)><検査(1文字)>"  例 "G1,123456,k3x"
 *   id   : 押すたびに変わる記号(同じ合図を2回受け取っても1回として扱うため)
 *   検査 : 前の文字の合計 mod 36(ggwave の誤り訂正に加えて、別の音を合図と取り違えないため)
 * ブラウザ(window.SPGo)と Node(require)の両方で使えます(音の入出力はブラウザだけ)。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SPGo = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const B36 = '0123456789abcdefghijklmnopqrstuvwxyz';
  const sum36 = (s) => { let n = 0; for (let i = 0; i < s.length; i++) n += s.charCodeAt(i); return B36[n % 36]; };
  function encode(at, id) {
    const s = 'G1,' + Math.max(0, Math.round(at)) + ',' + String(id || '00').slice(0, 2).padStart(2, '0');
    return s + sum36(s);
  }
  function decode(text) {
    const m = /^(G1,(\d{1,10}),([0-9a-z]{2}))([0-9a-z])$/.exec(text || '');
    if (!m || sum36(m[1]) !== m[4]) return null;
    return { at: +m[2], id: m[3] };
  }
  const newId = () => B36[Math.floor(Math.random() * 36)] + B36[Math.floor(Math.random() * 36)];

  // 可聴域の「速い」方式(約1.6秒/回)。iPhone は超音波域の録音・再生が不安定なので可聴域にする
  const PROTOCOL = 'GGWAVE_PROTOCOL_AUDIBLE_FAST';

  /* ---------- ggwave の読み込み(WASMは ggwave.js に内蔵) ---------- */
  let libP = null;
  function lib(factory) {
    if (!libP) {
      const f = factory || (typeof ggwave_factory === 'function' ? ggwave_factory : null);   // eslint-disable-line no-undef
      if (!f) return Promise.reject(new Error('ggwave を読み込めません'));
      libP = f().then((g) => { try { g.disableLog(); } catch (e) { /* 無視 */ } return g; });
    }
    return libP;
  }
  // サンプリング周波数ごとに1つ(送受信どちらにも使える)
  function instance(g, rate) {
    g._sp = g._sp || {};
    if (g._sp[rate] == null) {
      const p = g.getDefaultParameters();
      p.sampleRateInp = rate; p.sampleRateOut = rate;
      g._sp[rate] = g.init(p);
    }
    return g._sp[rate];
  }
  // 文字列 → 波形(Float32Array, rate Hz)。volume は 1〜100
  function wave(g, rate, text, volume) {
    const w = g.encode(instance(g, rate), text, g.ProtocolId[PROTOCOL], volume || 50);
    return new Float32Array(w.buffer.slice(w.byteOffset, w.byteOffset + w.byteLength));
  }
  // 受信器: 波形を少しずつ入れ、復号できた文字列を返す(できなければ null)
  function receiver(g, rate) {
    const p = g.getDefaultParameters();
    p.sampleRateInp = rate; p.sampleRateOut = rate;
    const inst = g.init(p);   // ggwave は同時に持てるインスタンス数に上限があるので、使い終わったら close() で解放する
    const rx = (f32) => {
      const r = g.decode(inst, new Int8Array(f32.buffer, f32.byteOffset, f32.byteLength));
      if (!r || !r.length) return null;
      let s = ''; for (let i = 0; i < r.length; i++) s += String.fromCharCode(r[i] & 255);
      return s;
    };
    rx.close = () => { try { g.free(inst); } catch (e) { /* 無視 */ } };
    return rx;
  }

  /* ---------- 送信(マスター。ボタンを押した処理の中で呼ぶこと: ブラウザは操作なしでは音を出せない) ---------- */
  let outCtx = null;
  const AC = () => (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext));
  function unlockOut() {
    try { outCtx = outCtx || new (AC())(); outCtx.resume(); } catch (e) { outCtx = null; }
    return outCtx;
  }
  // T を repeats 回(間に gap 秒)鳴らす。戻り値: 鳴り終わるまでの秒数
  // テスト用: SPGo.tap が関数なら、鳴らす波形をそれにも渡す(ヘッドレスでスマホ側のマイクに流し込む)
  const api = { encode, decode, newId, PROTOCOL, lib, wave, receiver, tap: null };
  api.send = async function (at, id, opt) {
    const o = Object.assign({ volume: 50, repeats: 2, gap: 0.25 }, opt || {});
    const ctx = unlockOut();
    const g = await lib();
    const text = encode(at, id);
    const rate = ctx ? ctx.sampleRate : 48000;
    const w = wave(g, rate, text, o.volume);
    const dur = w.length / rate;
    if (ctx) {
      const buf = ctx.createBuffer(1, w.length, rate); buf.getChannelData(0).set(w);
      const t0 = ctx.currentTime + 0.05;
      for (let i = 0; i < o.repeats; i++) {
        const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination); s.start(t0 + i * (dur + o.gap));
      }
    }
    if (typeof api.tap === 'function') api.tap(w, rate, o.repeats, o.gap);
    return { text, seconds: o.repeats * dur + (o.repeats - 1) * o.gap, once: dur };
  };

  /* ---------- 受信(スマホ。マイク) ----------
   * エコーキャンセル・ノイズ抑制・自動音量は切る(どれも ggwave の音を「雑音」として消したり歪めたりする)。
   * onMsg({at, id, text}) は合図を復号するたびに呼ぶ(同じ id は1回だけ)。onLevel(0〜1) は入力の大きさ(表示用)。 */
  api.listen = async function (onMsg, onLevel) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }, video: false });
    let ctx;
    try {
      ctx = new (AC())();
      await ctx.resume();
      const g = await lib();
      const rx = receiver(g, ctx.sampleRate);
      const src = ctx.createMediaStreamSource(stream);
      // ScriptProcessor は非推奨だが iOS Safari を含めどこでも動く。出力は無音にして destination につなぐ(つながないと呼ばれない)
      const sp = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(sp); sp.connect(mute); mute.connect(ctx.destination);
      const seen = new Set();
      sp.onaudioprocess = (e) => {
        const x = e.inputBuffer.getChannelData(0);
        if (onLevel) { let s = 0; for (let i = 0; i < x.length; i += 4) s += x[i] * x[i]; onLevel(Math.sqrt(s / (x.length / 4))); }
        const text = rx(new Float32Array(x));
        const m = text && decode(text);
        if (m && !seen.has(m.id + m.at)) { seen.add(m.id + m.at); onMsg(Object.assign({ text }, m)); }
      };
      const stop = () => {
        sp.onaudioprocess = null;
        try { src.disconnect(); sp.disconnect(); } catch (e) { /* 無視 */ }
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
        rx.close();
      };
      return { stop, rate: ctx.sampleRate, label: (stream.getAudioTracks()[0] || {}).label || '' };
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      if (ctx) ctx.close().catch(() => {});
      throw e;
    }
  };

  return api;
});
