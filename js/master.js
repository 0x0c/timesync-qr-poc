/* マスター画面: ショー時刻を符号化したQRを高速に切り替えて表示する */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('qr'), ctx = cv.getContext('2d');
  let t0 = null;           // ショー時刻 0 の performance.now 基準
  let startMs = 0;         // ショー開始時刻T(ショー時刻ms)。「QR表示開始」で決まる
  let started = false;     // 「QR表示開始」を押したか
  let qrOn = true;
  // ショーの長さ: 30秒 / 無限ループ。QRに載せるので、切り替えはこれから同期する端末に伝わる
  const loop = () => $('showLen').value === 'loop';
  let lastDraw = -1e9;
  let nextGap = 0;         // 次のQR切り替えまでの間隔(ms)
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
    if (started) {
      // QR表示開始後: 演出の画面(js/master-demo.js)。T前は開始までのカウント、T から30秒間デモ映像
      document.body.classList.add('demo');
      SPMasterDemo.draw(showNow, startMs, loop());
      cv.style.display = qrOn ? '' : 'none';
      if (qrOn && ts - lastDraw >= nextGap - 2) {
        lastDraw = ts;
        // 切り替え間隔を平均 interval のまま ±25% ばらつかせる。一定間隔だとカメラのフレームと周期がかみ合い、
        // 「切り替えをまたいだ読めないフレーム」ばかりを撮り続ける時間帯ができるため(推定は間隔が不定でも動く)
        nextGap = interval * (0.75 + Math.random() * 0.5);
        // このフレームの表示開始時刻(vsync時刻 ts)をそのまま載せる。ショー開始Tも一緒に載せる
        drawQR(SP.encode(showNow, startMs, loop()));
      }
    }
    $('clock').textContent = 'ショー時刻: ' + (showNow / 1000).toFixed(2) + ' s';
    if (startMs) {
      const rem = (startMs - showNow) / 1000;
      $('tinfo').innerHTML = '<small>ショー開始 T = ' + (startMs / 1000).toFixed(1) + ' s (' + (rem > 0 ? 'あと ' + rem.toFixed(1) + ' s' : -rem * 1000 < SPFx.showLen(loop()) ? (loop() ? 'ショー中・無限ループ' : 'ショー中') : '終了') + ')</small>';
    }
    requestAnimationFrame(frame);
  }

  // QR表示開始: QRを出し始め、指定秒後(既定5秒)をショー開始Tにする。もう一度押すとTを決め直す
  $('setT').onclick = () => {
    startMs = Math.round(showNow + (+$('sec').value || 5) * 1000);
    started = true; qrOn = true; $('toggle').textContent = 'QRを隠す';
    $('idle').hidden = true; $('setT').textContent = 'QR表示をやり直す';
    minimize(true);
    SPMasterDemo.unlockAudio();
  };
  $('toggle').onclick = () => { qrOn = !qrOn; $('toggle').textContent = qrOn ? 'QRを隠す' : 'QRを表示'; };
  $('fs').onclick = () => document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
  // UIの最小化: QR表示開始で自動的に最小化(QRにかからないよう右上のボタンだけにする)。ボタンで開き直せる
  const minimize = (v) => $('ui').classList.toggle('min', v);
  $('uiMinimize').onclick = () => minimize(true);
  $('uiMin').onclick = () => minimize(false);
  // Hキー: 最小化のトグル(入力欄で文字を打っているときは無視)
  addEventListener('keydown', (e) => {
    if ((e.key === 'h' || e.key === 'H') && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) minimize(!$('ui').classList.contains('min'));
  });
  requestAnimationFrame(frame);
})();
