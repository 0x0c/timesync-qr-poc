/* デモ演出の共通部品(phone.html と master.html で共用)
 * 演出はショー時刻だけで決まるので、同期済みのスマホとマスター画面が通信なしで同じ場面を出す。 */
(function () {
  const CYCLE = 10000;
  const SHOW_MS = 30000;   // ショーの長さ: ショー開始Tから30秒(10秒の演出を3回)で終了。無限ループ指定のときは終わらない
  /* 曲の演出(曲で開始のとき): setSong(曲データ) の間は、10秒の演出の代わりに曲の演出データ(tools/music-build.mjs が解析した
   * 拍・小節頭・盛り上がり・区切り)で描き、ショーの長さは曲の長さになる。setSong(null) で元の演出に戻る */
  let song = null;
  const setSong = (s) => { song = s || null; };
  const showLen = (loop) => (song ? song.show.durMs : loop ? Infinity : SHOW_MS);
  // 並んだ時刻の配列 a で、t 以下の最後の位置(なければ -1)
  function last(a, t) { let lo = 0, hi = a.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
  /* 曲の場面: t は曲の鳴り始めからの ms(T からの経過 + オフセット)
   *   静(段階0): 区間の色でゆっくり明暗(1小節で1呼吸)
   *   中(段階1): 拍ごとに明るく光って消える(盛り上がりで明るさが変わる)
   *   強(段階2): 拍で強く光り、小節頭ごとに光の波が位置1→N へ1拍で流れる。位置ごとに色をずらす
   * 区間の色は「似た区間は同じ色」(サビの繰り返しは同じ色) */
  function songScene(show, t, p, n) {
    const secs = show.sections, si = Math.max(0, last(secs.map((q) => q.at), t)), sec = secs[si];
    const bi = last(show.beats, t), beat = bi >= 1 ? show.beats[bi] - show.beats[bi - 1] : 60000 / show.bpm;
    const sinceBeat = bi >= 0 ? t - show.beats[bi] : 1e9;
    const pulse = Math.exp(-sinceBeat / Math.max(80, beat * 0.35));
    const e = (show.energy.v[Math.min(show.energy.v.length - 1, Math.max(0, Math.floor(t / show.energy.hopMs)))] || 0) / 100;
    const ba = last(show.bars, t), sinceBar = ba >= 0 ? t - show.bars[ba] : 1e9;
    let hue = sec.hue, sat = 85, L;
    if (t < 0) return { part: 'song', bg: '#0b1020' };
    if (sec.level === 0) {
      L = 8 + 14 * (0.5 - 0.5 * Math.cos(2 * Math.PI * ((t - (ba >= 0 ? show.bars[ba] : 0)) / (beat * 4)))) * (0.5 + e);
    } else if (sec.level === 1) {
      hue = (hue + (ba % 2) * 25) % 360;
      L = 6 + (25 + 35 * e) * pulse;
    } else {
      hue = (hue + (p - 1) / Math.max(1, n) * 60) % 360;
      L = 8 + 58 * pulse;
      const head = 0.5 + sinceBar / beat * n, a = Math.max(0, 1 - Math.abs(head - p) / 0.7);
      if (sinceBar < beat * 1.2 && a > 0) { L = Math.max(L, 30 + 50 * a); sat = 100 - 40 * a; }
    }
    return { part: 'song', bg: 'hsl(' + Math.round(hue) + ',' + Math.round(sat) + '%,' + Math.round(Math.min(90, L)) + '%)', light: L > 58, section: sec.label };
  }

  /* 演出の区間(1周期 = 10秒、ショー時刻の10秒ごとの区切りで全端末がそろう)
   *   0〜3秒: 3・2・1 のカウントダウン(毎秒ビープ)
   *   3〜5秒: 0.5秒ごとに全端末が白く光る(ビープ)
   *   5〜8秒: 光の波が位置1→N へ流れる×2(自分の番で音、位置ごとに音程が上がる)
   *   8〜10秒: 位置ごとに色相をずらした虹が流れる
   * t: 周期内の経過ms, p: 位置(1〜n), n: 台数 */
  function scene(t, p, n) {
    if (song) return songScene(song.show, t + ((song.tpl && song.tpl.offsetMs) || 0), p, n);
    if (t < 3000) {
      const k = Math.floor(t / 1000);
      return { part: 'count', bg: '#0b1020', text: String(3 - k), ring: 1 - (t % 1000) / 1000, beep: { key: 'c' + k, at: k * 1000, freq: 880 } };
    }
    if (t < 5000) {
      const k = Math.floor((t - 3000) / 500), lit = (t - 3000) % 500 < 140;
      return { part: 'flash', bg: lit ? '#ffffff' : '#0b1020', light: lit, beep: { key: 'b' + k, at: 3000 + k * 500, freq: 1320 } };
    }
    if (t < 8000) {
      // 1.5秒で位置0.5→n+0.5 を通過する波を2回
      const u = ((t - 5000) % 1500) / 1500, round = Math.floor((t - 5000) / 1500);
      const head = 0.5 + u * n, d = Math.abs(head - p);
      const hue = Math.round((p - 1) / n * 300);
      const a = Math.max(0, 1 - d / 0.6);
      return {
        part: 'wave', bg: 'hsl(' + hue + ',95%,' + Math.round(6 + 54 * a) + '%)', light: a > 0.6,
        beep: head >= p ? { key: 'w' + round, at: 5000 + round * 1500 + (p - 0.5) / n * 1500, freq: 523.25 * Math.pow(2, (p - 1) / 6) } : null
      };
    }
    const hue = Math.floor((t - 8000) / 1000 * 360 + (p - 1) / n * 360) % 360;
    return { part: 'rainbow', bg: 'hsl(' + hue + ',90%,55%)', light: true };
  }
  const phase = (now) => (song ? now : ((now % CYCLE) + CYCLE) % CYCLE);

  /* ビープ音: 150ms 先の場面を見て、まだ予約していない音を正確な時刻に予約する(出力遅延のぶん早める) */
  class Beeper {
    constructor() { this.audio = null; this.last = null; }
    async enable() {
      try { this.audio = this.audio || new (window.AudioContext || window.webkitAudioContext)(); await this.audio.resume(); } catch (e) { this.audio = null; }
    }
    disable() { if (this.audio) this.audio.suspend(); this.audio = null; }
    // filter(beep) が false の音は鳴らさない(マスターは波の音を鳴らさない、など)
    update(now, p, n, filter) {
      const a = this.audio; if (!a) return;
      const ahead = now + 150, sa = scene(phase(ahead), p, n);
      if (!sa.beep || (filter && !filter(sa.beep))) return;
      const key = sa.beep.key + '@' + Math.floor(ahead / CYCLE);
      if (key === this.last) return;
      this.last = key;
      const atShow = Math.floor(ahead / CYCLE) * CYCLE + sa.beep.at;
      const t0 = a.currentTime + Math.max(0, (atShow - now) / 1000 - (a.outputLatency || a.baseLatency || 0));
      const o = a.createOscillator(), g = a.createGain();
      o.frequency.value = sa.beep.freq; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
      o.connect(g).connect(a.destination); o.start(t0); o.stop(t0 + 0.15);
    }
  }

  // カウントダウンの数字とリング
  function drawCountdown(ctx, s, cx, cy, R) {
    ctx.lineWidth = Math.max(6, R * 0.06); ctx.strokeStyle = 'rgba(255,255,255,.18)';
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#2ee6a8';
    ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * s.ring); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.round(R * 1.1) + 'px system-ui,sans-serif';
    ctx.fillText(s.text, cx, cy + R * 0.04);
  }

  // 秒針: 1秒で1周。並べた端末とマスターで針の角度がそろうことを見せる
  function drawSweep(ctx, now, x, y, r, color) {
    const ang = phase(now) % 1000 / 1000 * Math.PI * 2 - Math.PI / 2;
    ctx.lineWidth = Math.max(3, r * 0.05); ctx.strokeStyle = color; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = Math.max(5, r * 0.09);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(ang) * r * 0.9, y + Math.sin(ang) * r * 0.9); ctx.stroke();
  }

  /* スマホのデモ画面1枚ぶんを (x,y,W,H) に描く。スマホ本体(js/demo.js)と、
   * マスターの小窓(js/master-demo.js)で同じ関数を使うので、見た目も中身も同じになる */
  function drawPhone(ctx, now, x, y, W, H, p, n, footer) {
    const s = scene(phase(now), p, n), m = Math.min(W, H);
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, W, H); ctx.clip(); ctx.translate(x, y);
    ctx.fillStyle = s.bg; ctx.fillRect(0, 0, W, H);
    const fg = s.light ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.92)';
    if (s.text) drawCountdown(ctx, s, W / 2, H / 2, m * 0.38);
    drawSweep(ctx, now, W - m * 0.09 - m * 0.05, m * 0.09 + m * 0.11, m * 0.09, fg);
    if (song) {   // 曲名と区間
      ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = '600 ' + Math.round(m * 0.05) + 'px system-ui,sans-serif';
      ctx.fillText(song.name + (s.section ? ' ・ ' + s.section : ''), m * 0.05, H - m * 0.36);
    }
    // 下部: ショー時刻(ms)と位置
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.font = '700 ' + Math.round(m * 0.09) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
    ctx.fillText(SP.tc(now, 3), W / 2, H - m * 0.12);
    if (footer) {
      ctx.font = Math.round(m * 0.045) + 'px system-ui,sans-serif';
      ctx.fillText(footer, W / 2, H - m * 0.05);
    }
    ctx.restore();
  }

  function fitCanvas(cv, W, H) {
    const dpr = devicePixelRatio || 1, w = Math.round(W * dpr), h = Math.round(H * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  window.SPFx = { CYCLE, SHOW_MS, showLen, setSong, song: () => song, songScene, scene, phase, Beeper, drawCountdown, drawSweep, drawPhone, fitCanvas };
})();
