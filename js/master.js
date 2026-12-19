/* マスター画面: ショー時刻を符号化したコードを高速に切り替えて表示する
 * 方式は「コード」で選ぶ(既定は独自(Data Matrix土台)。描画は js/codegen.js で中継QRと共通。スマホは読んだ中身で自動判別する) */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('qr');
  let t0 = null;           // ショー時刻 0 の performance.now 基準
  let startMs = 0;         // ショー開始時刻T(ショー時刻ms)。「QR表示開始」で決まる
  let started = false;     // 「QR表示開始」を押したか
  let qrOn = true;
  // ショーの長さ: 30秒 / 無限ループ。QRに載せるので、切り替えはこれから同期する端末に伝わる
  const loop = () => $('showLen').value === 'loop';
  let showNow = 0;

  const code = SPCode.create(cv);   // 同期用コードの描画(js/codegen.js。方式ごとの切り替え予定もここで持つ)
  const method = () => $('codeType').value;
  // 方式・切り替え回数・ショー開始Tを変えたら、それぞれの予定を作り直す
  const resetSchedules = () => code.reset();

  function frame(ts) {
    if (t0 === null) t0 = ts;
    showNow = ts - t0;
    code.tick(ts);
    const interval = 1000 / Math.max(5, +$('fps').value || 15);
    if (started) {
      // QR表示開始後: 演出の画面(js/master-demo.js)。T前は開始までのカウント、T から30秒間デモ映像
      document.body.classList.add('demo');
      SPMasterDemo.draw(showNow, startMs, loop());
      cv.style.display = qrOn ? '' : 'none';
      if (qrOn) code.frame(ts, showNow, interval, method(), { startMs, loop: loop() });
    }
    $('clock').textContent = 'ショー時刻: ' + (showNow / 1000).toFixed(2) + ' s' + (SPCode.usesZX(method()) && code.error() ? '\nData Matrix を作れません: ' + code.error() : '');
    if (startMs) {
      const rem = (startMs - showNow) / 1000;
      $('tinfo').innerHTML = '<small>ショー開始 T = ' + (startMs / 1000).toFixed(1) + ' s (' + (rem > 0 ? 'あと ' + rem.toFixed(1) + ' s' : -rem * 1000 < SPFx.showLen(loop()) ? (loop() ? 'ショー中・無限ループ' : 'ショー中') : '終了') + ')</small>';
    }
    requestAnimationFrame(frame);
  }

  // QR表示開始: QRを出し始め、指定秒後(既定5秒)をショー開始Tにする。もう一度押すとTを決め直す
  // ページを開いた時点で一度自動で開始する(既定が無限ループなので、そのまま流しっぱなしにできる)
  function start() {
    startMs = Math.round(showNow + (+$('sec').value || 5) * 1000);
    started = true; qrOn = true; resetSchedules(); $('toggle').textContent = 'QRを隠す';
    $('idle').hidden = true; $('setT').textContent = 'QR表示をやり直す';
    minimize(true);
  }
  $('setT').onclick = () => { start(); SPMasterDemo.unlockAudio(); };
  // 方式(次回のために保存。既定は独自 Data Matrix土台)
  SPCode.bindSelect($('codeType'), 'codeType', resetSchedules);
  $('showLen').addEventListener('change', resetSchedules);
  // テスト用: マスターのショー時刻(ヘッドレスのテストでスマホ側と比べる)
  window.SPMaster = { showNow: () => (t0 === null ? null : performance.now() - t0) };
  $('toggle').onclick = () => { qrOn = !qrOn; resetSchedules(); $('toggle').textContent = qrOn ? 'QRを隠す' : 'QRを表示'; };
  $('fs').onclick = () => document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
  // UIの最小化: 開いた時点とQR表示開始で自動的に最小化(QRにかからないよう右上のボタンだけにする)。ボタンで開き直せる
  const minimize = (v) => $('ui').classList.toggle('min', v);
  $('uiMinimize').onclick = () => minimize(true);
  $('uiMin').onclick = () => minimize(false);
  // Hキー: 最小化のトグル(入力欄で文字を打っているときは無視)
  addEventListener('keydown', (e) => {
    if ((e.key === 'h' || e.key === 'H') && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) minimize(!$('ui').classList.contains('min'));
  });
  start();   // 開いた時点から QR 表示(T はその指定秒後)。UI は最小化した状態で始まる
  requestAnimationFrame(frame);
})();
