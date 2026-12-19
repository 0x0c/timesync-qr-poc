/* デモモード(スマホ側): 同期後、曲の開始時刻Tを待たずに「ショー時刻」だけで10秒の演出を繰り返す。
 * 全端末が同じ式で描くので、並べたスマホをビデオ通話や動画で見せると同期していることが一目で分かる。
 * 位置(左から何台目か)と台数を選ぶと、光の波が端末から端末へ流れ、音も順番に鳴る。演出の中身は js/demo-fx.js */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('demoCv'), ctx = cv.getContext('2d');
  const beeper = new SPFx.Beeper();
  let on = false;

  const SP_ = () => window.SPPhone;
  const pos = () => +$('demoPos').value;
  const count = () => Math.max(pos(), +$('demoN').value);

  function draw() {
    if (!on) return;
    const api = SP_(), now = api && api.showNow();
    if (now == null) { stop(); return; }
    const W = innerWidth, H = innerHeight, m = Math.min(W, H);
    SPFx.fitCanvas(cv, W, H);
    const s = SPFx.scene(SPFx.phase(now), pos(), count());
    beeper.update(now, pos(), count());

    ctx.fillStyle = s.bg; ctx.fillRect(0, 0, W, H);
    const fg = s.light ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.92)';
    if (s.text) SPFx.drawCountdown(ctx, s, W / 2, H / 2, m * 0.38);
    SPFx.drawSweep(ctx, now, W - m * 0.09 - 18, m * 0.09 + 42, m * 0.09, fg);

    // 下部: ショー時刻(ms)と位置
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.font = '700 ' + Math.round(m * 0.09) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
    ctx.fillText((now / 1000).toFixed(3) + ' s', W / 2, H - m * 0.12);
    ctx.font = Math.round(m * 0.045) + 'px system-ui,sans-serif';
    ctx.fillText(pos() + ' / ' + count() + ' 台目 ・ ±' + api.halfWidth().toFixed(0) + ' ms ・ タップで終了', W / 2, H - m * 0.05);

    requestAnimationFrame(draw);
  }

  async function start() {
    if (!SP_() || SP_().showNow() == null) return;
    on = true; $('demo').hidden = false;
    if ($('demoSound').checked) await beeper.enable(); else beeper.disable();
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
  window.SPDemo = { start, stop };
})();
