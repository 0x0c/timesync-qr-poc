/* デモ演出の共通部品(phone.html と master.html で共用)
 * 演出はショー時刻だけで決まるので、同期済みのスマホとマスター画面が通信なしで同じ場面を出す。 */
(function () {
  const CYCLE = 10000;
  const SHOW_MS = 30000;   // ショーの長さ: ショー開始Tから30秒(10秒の演出を3回)で終了。無限ループ指定のときは終わらない
  const showLen = (loop) => (loop ? Infinity : SHOW_MS);

  /* 演出の区間(1周期 = 10秒、ショー時刻の10秒ごとの区切りで全端末がそろう)
   *   0〜3秒: 3・2・1 のカウントダウン(毎秒ビープ)
   *   3〜5秒: 0.5秒ごとに全端末が白く光る(ビープ)
   *   5〜8秒: 光の波が位置1→N へ流れる×2(自分の番で音、位置ごとに音程が上がる)
   *   8〜10秒: 位置ごとに色相をずらした虹が流れる
   * t: 周期内の経過ms, p: 位置(1〜n), n: 台数 */
  function scene(t, p, n) {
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
  const phase = (now) => ((now % CYCLE) + CYCLE) % CYCLE;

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
    // 下部: ショー時刻(ms)と位置
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.font = '700 ' + Math.round(m * 0.09) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
    ctx.fillText((now / 1000).toFixed(3) + ' s', W / 2, H - m * 0.12);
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

  window.SPFx = { CYCLE, SHOW_MS, showLen, scene, phase, Beeper, drawCountdown, drawSweep, drawPhone, fitCanvas };
})();
