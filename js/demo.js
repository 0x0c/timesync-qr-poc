/* デモモード: 同期後、曲の開始時刻Tを待たずに「ショー時刻」だけで10秒の演出を繰り返す。
 * 全端末が同じ式で描くので、並べたスマホをビデオ通話や動画で見せると同期していることが一目で分かる。
 * 位置(左から何台目か)と台数を選ぶと、光の波が端末から端末へ流れ、音も順番に鳴る。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const CYCLE = 10000;
  const cv = $('demoCv'), ctx = cv.getContext('2d');
  let on = false, audio = null, lastBeepKey = null;

  const SP_ = () => window.SPPhone;
  const pos = () => +$('demoPos').value;
  const count = () => Math.max(pos(), +$('demoN').value);

  /* 演出の区間(1周期 = 10秒、ショー時刻の10秒ごとの区切りで全端末がそろう)
   *   0〜3秒: 3・2・1 のカウントダウン(毎秒ビープ)
   *   3〜5秒: 0.5秒ごとに全端末が白く光る(ビープ)
   *   5〜8秒: 光の波が位置1→N へ2往復ぶん流れる(自分の番で音、位置ごとに音程が上がる)
   *   8〜10秒: 位置ごとに色相をずらした虹が流れる */
  function scene(t) {
    const n = count(), p = pos();
    if (t < 3000) {
      const k = Math.floor(t / 1000);
      return { bg: '#0b1020', text: String(3 - k), ring: 1 - (t % 1000) / 1000, beep: { key: 'c' + k, at: k * 1000, freq: 880 } };
    }
    if (t < 5000) {
      const k = Math.floor((t - 3000) / 500), lit = (t - 3000) % 500 < 140;
      return { bg: lit ? '#ffffff' : '#0b1020', light: lit, beep: { key: 'b' + k, at: 3000 + k * 500, freq: 1320 } };
    }
    if (t < 8000) {
      // 1.5秒で位置0.5→n+0.5 を通過する波を2回
      const u = ((t - 5000) % 1500) / 1500, round = Math.floor((t - 5000) / 1500);
      const head = 0.5 + u * n, d = Math.abs(head - p);
      const hue = Math.round((p - 1) / n * 300);
      const a = Math.max(0, 1 - d / 0.6);
      return {
        bg: 'hsl(' + hue + ',95%,' + Math.round(6 + 54 * a) + '%)', light: a > 0.6,
        beep: head >= p ? { key: 'w' + round, at: 5000 + round * 1500 + (p - 0.5) / n * 1500, freq: 523.25 * Math.pow(2, (p - 1) / 12 * 2) } : null
      };
    }
    const hue = Math.floor((t - 8000) / 1000 * 360 + (p - 1) / n * 360) % 360;
    return { bg: 'hsl(' + hue + ',90%,55%)', light: true };
  }

  function beep(freq, startIn) {
    if (!audio) return;
    const t0 = audio.currentTime + Math.max(0, startIn);
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = freq; o.type = 'sine';
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
    o.connect(g).connect(audio.destination); o.start(t0); o.stop(t0 + 0.15);
  }

  function draw() {
    if (!on) return;
    const api = SP_(), now = api && api.showNow();
    if (now == null) { stop(); return; }
    const dpr = devicePixelRatio || 1, W = innerWidth, H = innerHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const t = ((now % CYCLE) + CYCLE) % CYCLE, s = scene(t);

    // 音: 150ms 先の場面を見て、まだ予約していない音を正確な時刻に予約する(出力遅延のぶん早める)
    if (audio) {
      const ahead = now + 150, ta = ((ahead % CYCLE) + CYCLE) % CYCLE, sa = scene(ta);
      const key = sa.beep && sa.beep.key + '@' + Math.floor(ahead / CYCLE);
      if (key && key !== lastBeepKey) {
        lastBeepKey = key;
        const atShow = Math.floor(ahead / CYCLE) * CYCLE + sa.beep.at;
        beep(sa.beep.freq, (atShow - now) / 1000 - (audio.outputLatency || audio.baseLatency || 0));
      }
    }

    ctx.fillStyle = s.bg; ctx.fillRect(0, 0, W, H);
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.38;
    const fg = s.light ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.92)';

    if (s.text) {
      ctx.lineWidth = Math.max(6, R * 0.06); ctx.strokeStyle = 'rgba(255,255,255,.18)';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = '#2ee6a8';
      ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * s.ring); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '700 ' + Math.round(R * 1.1) + 'px system-ui,sans-serif';
      ctx.fillText(s.text, cx, cy + R * 0.04);
    }

    // 秒針: 1秒で1周。どの区間でも出しておき、並べた端末で針の角度がそろうことを見せる
    const ang = (now % 1000) / 1000 * Math.PI * 2 - Math.PI / 2, r2 = Math.min(W, H) * 0.09;
    const hx = W - r2 - 18, hy = r2 + 42;
    ctx.lineWidth = 3; ctx.strokeStyle = fg;
    ctx.beginPath(); ctx.arc(hx, hy, r2, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + Math.cos(ang) * r2 * 0.9, hy + Math.sin(ang) * r2 * 0.9); ctx.stroke();

    // 下部: ショー時刻(ms)と位置
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.font = '700 ' + Math.round(Math.min(W, H) * 0.09) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
    ctx.fillText((now / 1000).toFixed(3) + ' s', cx, H - Math.min(W, H) * 0.12);
    ctx.font = Math.round(Math.min(W, H) * 0.045) + 'px system-ui,sans-serif';
    ctx.fillText(pos() + ' / ' + count() + ' 台目 ・ ±' + api.halfWidth().toFixed(0) + ' ms ・ タップで終了', cx, H - Math.min(W, H) * 0.05);

    requestAnimationFrame(draw);
  }

  async function start() {
    if (!SP_() || SP_().showNow() == null) return;
    on = true; $('demo').hidden = false; lastBeepKey = null;
    if ($('demoSound').checked) {
      try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); await audio.resume(); } catch (e) { audio = null; }
    } else audio = null;
    try { await document.documentElement.requestFullscreen(); } catch (e) { /* iOSなど未対応は無視 */ }
    SP_().keepAwake();
    requestAnimationFrame(draw);
  }
  function stop() {
    on = false; $('demo').hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  // 位置・台数の選択肢(1〜12)。選んだ値は次回のために保存
  ['demoPos', 'demoN'].forEach((id, j) => {
    const sel = $(id);
    for (let i = 1; i <= 12; i++) { const o = document.createElement('option'); o.value = i; o.textContent = (j ? i + '台' : i + '台目'); sel.appendChild(o); }
    sel.value = localStorage.getItem(id) || (j ? 3 : 1);
    sel.onchange = () => localStorage.setItem(id, sel.value);
  });
  $('demoSound').checked = localStorage.getItem('demoSound') === '1';
  $('demoSound').onchange = () => localStorage.setItem('demoSound', $('demoSound').checked ? '1' : '0');
  $('demoBtn').onclick = start;
  $('demo').onclick = stop;
  window.SPDemo = { start, stop, scene };
})();
