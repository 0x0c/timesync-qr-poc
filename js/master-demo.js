/* デモ演出(マスター側): 同期用QRを出したまま、空いた部分にスマホと同じデモ演出を出す。
 * マスターのショー時刻がそのまま基準なので、同期済みのスマホと同じ場面・同じ秒針角度になる。
 * 下段には台数分のスマホの見本を並べ、各位置の端末がいま何色かを一覧で見せる。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('fx'), ctx = cv.getContext('2d');
  const beeper = new SPFx.Beeper();
  let on = false;

  const count = () => Math.min(12, Math.max(1, +$('demoN').value || 3));

  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  // QRの位置を除いた「演出を描ける領域」
  function area(W, H) {
    const q = $('qr').getBoundingClientRect(), pad = Math.min(W, H) * 0.04;
    return W >= H ? { x: q.right + pad, y: pad, w: W - q.right - pad * 2, h: H - pad * 2 }
                  : { x: pad, y: q.bottom + pad, w: W - pad * 2, h: H - q.bottom - pad * 2 };
  }

  function draw(now) {
    const W = innerWidth, H = innerHeight, n = count();
    SPFx.fitCanvas(cv, W, H);
    const t = SPFx.phase(now), s = SPFx.scene(t, 1, n);
    beeper.update(now, 1, n, (b) => b.key[0] !== 'w');   // 波の音はスマホ側に任せる

    // 一斉フラッシュは画面全体、それ以外は暗い背景
    ctx.fillStyle = s.part === 'flash' ? s.bg : '#0b1020'; ctx.fillRect(0, 0, W, H);
    const fg = s.part === 'flash' && s.light ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.92)';
    const a = area(W, H);
    if (a.w < 40 || a.h < 40) return;

    // 上段: カウントダウン、または大きな秒針
    const topH = a.h * 0.58, m = Math.min(a.w, topH);
    if (s.text) SPFx.drawCountdown(ctx, s, a.x + a.w / 2, a.y + topH / 2, m * 0.42);
    else SPFx.drawSweep(ctx, now, a.x + a.w / 2, a.y + topH / 2, m * 0.36, fg);

    // ショー時刻(ms)
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.round(Math.min(a.w / 9, a.h * 0.08)) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
    ctx.fillText((now / 1000).toFixed(3) + ' s', a.x + a.w / 2, a.y + topH + a.h * 0.06);

    // 下段: 位置1〜Nのスマホの見本(縦長の角丸)。波や虹が端末を渡っていく様子が見える
    const rowY = a.y + topH + a.h * 0.13, rowH = a.h - (rowY - a.y);
    const gap = Math.min(16, a.w / n * 0.15);
    let pw = (a.w - gap * (n - 1)) / n, ph = pw * 1.9;
    if (ph > rowH * 0.85) { ph = rowH * 0.85; pw = ph / 1.9; }
    const x0 = a.x + (a.w - (pw * n + gap * (n - 1))) / 2;
    for (let i = 1; i <= n; i++) {
      const si = SPFx.scene(t, i, n), x = x0 + (i - 1) * (pw + gap);
      roundRect(x, rowY, pw, ph, pw * 0.14);
      ctx.fillStyle = si.bg; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(128,128,128,.6)'; ctx.stroke();
      ctx.fillStyle = si.light ? 'rgba(0,0,0,.8)' : 'rgba(255,255,255,.85)';
      ctx.font = '700 ' + Math.round(pw * 0.32) + 'px system-ui,sans-serif';
      ctx.fillText(si.text || String(i), x + pw / 2, rowY + ph / 2);
    }
  }

  async function set(v) {
    on = v;
    document.body.classList.toggle('demo', on);
    $('demoT').textContent = on ? 'デモ演出を止める' : 'デモ演出を表示(D)';
    if (on && $('demoSound').checked) await beeper.enable(); else beeper.disable();
  }
  $('demoT').onclick = () => set(!on);
  $('demoSound').onchange = () => { if (on) set(true); };
  addEventListener('keydown', (e) => { if (e.key === 'd' || e.key === 'D') set(!on); });

  window.SPMasterDemo = { isOn: () => on, draw, set };
})();
