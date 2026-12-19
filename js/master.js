/* マスター画面: ショー時刻を符号化したQRを高速に切り替えて表示する */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('qr'), ctx = cv.getContext('2d');
  let t0 = null;           // ショー時刻 0 の performance.now 基準
  let startMs = 0;         // 曲の開始時刻T(ショー時刻ms)
  let qrOn = true;
  let lastDraw = -1e9;
  let showNow = 0;

  function drawQR(text) {
    const qr = qrcode(0, 'L');          // 型番は自動、誤り訂正は低(短い文字列なので小さく粗いQRになる)
    qr.addData(text); qr.make();
    const n = qr.getModuleCount(), quiet = 4, px = 8;
    const size = (n + quiet * 2) * px;
    cv.width = cv.height = size;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * px, (r + quiet) * px, px, px);
  }

  function frame(ts) {
    if (t0 === null) t0 = ts;
    showNow = ts - t0;
    const interval = 1000 / Math.max(5, +$('fps').value || 15);
    const played = startMs && showNow >= startMs;
    const col = startMs ? SP.colorAt(showNow - startMs) : null;
    if (col) {                       // 演出中は画面全体を演出色にする
      cv.style.display = 'none'; document.body.classList.remove('demo');
      document.body.style.background = $('stage').style.background = col;
    } else {
      document.body.style.background = $('stage').style.background = '#000';
      // デモ演出(js/master-demo.js): QRはそのまま出し、空いた部分にスマホと同じ演出を描く
      document.body.classList.toggle('demo', SPMasterDemo.isOn());
      if (SPMasterDemo.isOn()) SPMasterDemo.draw(showNow);
      cv.style.display = qrOn ? '' : 'none';
      if (qrOn && ts - lastDraw >= interval - 2) {
        lastDraw = ts;
        // このフレームの表示開始時刻(vsync時刻 ts)をそのまま載せる
        drawQR(SP.encode(showNow, startMs));
      }
    }
    $('clock').textContent = 'ショー時刻: ' + (showNow / 1000).toFixed(2) + ' s';
    if (startMs) {
      const rem = (startMs - showNow) / 1000;
      $('tinfo').innerHTML = '<small>T = ' + (startMs / 1000).toFixed(1) + ' s (' + (rem > 0 ? 'あと ' + rem.toFixed(1) + ' s' : '開始済み') + ')</small>';
    }
    requestAnimationFrame(frame);
  }

  $('setT').onclick = () => { startMs = Math.round(showNow + (+$('sec').value || 30) * 1000); };
  $('toggle').onclick = () => { qrOn = !qrOn; $('toggle').textContent = qrOn ? 'QRを隠す' : 'QRを表示'; };
  $('fs').onclick = () => document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
  $('hideui').onclick = () => $('ui').classList.add('hide');
  addEventListener('keydown', (e) => { if (e.key === 'h' || e.key === 'H') $('ui').classList.toggle('hide'); });
  requestAnimationFrame(frame);
})();
