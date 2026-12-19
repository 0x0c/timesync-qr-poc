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
    $('clock').textContent = 'ショー時刻: ' + SP.tc(showNow) + (SPCode.usesZX(method()) && code.error() ? '\nData Matrix を作れません: ' + code.error() : '');
    if (started && !startMs) $('tinfo').innerHTML = '<small>Go待ち(「Go(音)」かGキーで開始)</small>';
    if (startMs) {
      const rem = (startMs - showNow) / 1000;
      $('tinfo').innerHTML = '<small>ショー開始 T = ' + SP.tc(startMs) + ' (' + (rem > 0 ? 'あと ' + rem.toFixed(1) + ' s' : -rem * 1000 < SPFx.showLen(loop()) ? (loop() ? 'ショー中・無限ループ' : 'ショー中') : '終了') + ')</small>';
    }
    requestAnimationFrame(frame);
  }

  // QR表示開始: QRを出し始め、指定秒後(既定5秒)をショー開始Tにする。もう一度押すとTを決め直す
  // ページを開いた時点で一度自動で開始する(既定が無限ループなので、そのまま流しっぱなしにできる)
  // 開始方法が「音で開始」なら T は決めずに(0 = 未設定)Goを待つ。keepUi: 設定パネルを開いたままにする(開始方法の切り替え)
  function start(keepUi) {
    startMs = hold() ? 0 : Math.round(showNow + (+$('sec').value || 5) * 1000);
    started = true; qrOn = true; resetSchedules(); $('toggle').textContent = 'QRを隠す';
    $('idle').hidden = true; $('setT').textContent = 'QR表示をやり直す';
    if (!keepUi) minimize(true);
  }
  $('setT').onclick = () => { start(); SPMasterDemo.unlockAudio(); };

  /* ---------- 音でGo(js/gosound.js) ----------
   * 押した時点の「Goから開始まで」秒後を T にし、QRに載せると同時に音(約1.6秒×2回)でも送る。
   * スマホはQRで合わせた自分の時計で T に始めるので、音の到着の遅れはそろい具合に影響しない。 */
  // 開始方法: sound = 音で開始(既定。T を決めずに待ち、Goボタンで音を鳴らして開始。自動では始まらない)
  //           time = 時間指定(指定秒後に自動で開始)。次回のために保存
  const hold = () => $('startMode').value === 'sound';
  $('startMode').value = localStorage.getItem('startMode') === 'time' ? 'time' : 'sound';
  const showHold = () => document.body.classList.toggle('hold', hold());
  $('startMode').onchange = () => { localStorage.setItem('startMode', $('startMode').value); showHold(); start(true); };   // 切り替えたらその方法でやり直す
  showHold();
  $('goLead').value = localStorage.getItem('goLead') || 5;
  $('goLead').onchange = () => localStorage.setItem('goLead', $('goLead').value);
  $('goVol').value = localStorage.getItem('goVol') || 50;
  $('goVol').onchange = () => localStorage.setItem('goVol', $('goVol').value);
  let lastGo = null;
  function go() {
    if (!hold()) return;   // 音で鳴らすのは「音で開始」のときだけ
    const lead = Math.max(4, +$('goLead').value || 5);
    startMs = Math.round(showNow + lead * 1000);
    if (!started) { started = true; qrOn = true; $('idle').hidden = true; }   // 切り替えの予定はそのまま(同期中のスマホを邪魔しない)
    SPMasterDemo.unlockAudio();
    const id = SPGo.newId(), at = startMs;
    $('goInfo').innerHTML = '<small>Go: T = ' + SP.tc(at) + ' を音で送信中…</small>';
    SPGo.send(at, id, { volume: +$('goVol').value || 50 }).then((r) => {
      lastGo = { at, id, text: r.text, seconds: r.seconds };
      $('goInfo').innerHTML = '<small>Go: T = ' + SP.tc(at) + ' を音で送りました(' + r.seconds.toFixed(1) + ' 秒、' + r.text + ')</small>';
    }).catch((e) => { $('goInfo').innerHTML = '<small>音を出せません: ' + (e.message || e) + '(QRには T が載っています)</small>'; });
  }
  $('goBtn').onclick = go;
  $('goMin').onclick = go;
  // 方式(次回のために保存。既定は独自 Data Matrix土台)
  SPCode.bindSelect($('codeType'), 'codeType', resetSchedules);
  $('showLen').addEventListener('change', resetSchedules);
  // テスト用: マスターのショー時刻(ヘッドレスのテストでスマホ側と比べる)
  window.SPMaster = { showNow: () => (t0 === null ? null : performance.now() - t0), startMs: () => startMs, go, lastGo: () => lastGo };
  $('toggle').onclick = () => { qrOn = !qrOn; resetSchedules(); $('toggle').textContent = qrOn ? 'QRを隠す' : 'QRを表示'; };
  $('fs').onclick = () => document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
  // UIの最小化: 開いた時点とQR表示開始で自動的に最小化(QRにかからないよう右上のボタンだけにする)。ボタンで開き直せる
  const minimize = (v) => $('ui').classList.toggle('min', v);
  $('uiMinimize').onclick = () => minimize(true);
  $('uiMin').onclick = () => minimize(false);
  // Hキー: 最小化のトグル(入力欄で文字を打っているときは無視)
  addEventListener('keydown', (e) => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.key === 'h' || e.key === 'H') minimize(!$('ui').classList.contains('min'));
    if ((e.key === 'g' || e.key === 'G') && !e.repeat) go();   // G: 音でGo
  });
  start();   // 開いた時点から QR 表示(音で開始なら Go待ち、時間指定なら T はその指定秒後)。UI は最小化した状態で始まる
  requestAnimationFrame(frame);
})();
