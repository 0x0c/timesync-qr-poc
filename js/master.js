/* マスター画面: ショー時刻を符号化したコードを高速に切り替えて表示する
 * 方式(「コード」で選ぶ。スマホは読んだ中身で自動判別する)
 *   qr   : QR(従来)。切り替えのたびに表示開始のショー時刻を載せる
 *   dm   : Data Matrix。中身は QR と同じ。生成(zxing-wasm)が非同期なので、次の切り替えの時刻を先に決めて作っておく
 *   gray : 独自(既定)。固定QR + Grayコードのカウンタ帯(js/gray.js)。露光中に切り替わったフレームでも読める */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('qr');
  let t0 = null;           // ショー時刻 0 の performance.now 基準
  let startMs = 0;         // ショー開始時刻T(ショー時刻ms)。「QR表示開始」で決まる
  let started = false;     // 「QR表示開始」を押したか
  let qrOn = true;
  // ショーの長さ: 30秒 / 無限ループ。QRに載せるので、切り替えはこれから同期する端末に伝わる
  const loop = () => $('showLen').value === 'loop';
  let lastDraw = -1e9;
  let nextGap = 0;         // 次のQR切り替えまでの間隔(ms)
  let showNow = 0;

  const drawQR = (text) => SPQR.draw(cv, text);
  const method = () => $('codeType').value;

  // 画面の1フレームの長さ P(ms)の見積もり。直近2秒の rAF 時刻から「経過時間 ÷ フレーム数」で求める
  const tsHist = [];
  function framePeriod() {
    if (tsHist.length < 20) return 1000 / 60;
    const d = []; for (let i = 1; i < tsHist.length; i++) d.push(tsHist[i] - tsHist[i - 1]);
    d.sort((a, b) => a - b);
    const med = d[d.length >> 1], span = tsHist[tsHist.length - 1] - tsHist[0];
    return span / Math.max(1, Math.round(span / med));
  }

  // ---- Data Matrix: 次の切り替えの時刻(vsync単位)を先に決め、その時刻を載せたシンボルを作っておく ----
  let dmNext = null, dmErr = '';
  function dmSchedule(show, interval) {
    const P = framePeriod();
    const n = { show: show + Math.max(1, Math.round(interval * (0.75 + Math.random() * 0.5) / P)) * P, sym: null };
    dmNext = n;
    SPZX.init().then(() => SPZX.dataMatrix(SP.encode(n.show, startMs, loop()))).then((m) => { n.sym = m; dmErr = ''; })
      .catch((e) => { dmErr = String(e.message || e); });
  }
  function dmFrame(show, interval) {
    if (!dmNext) { dmSchedule(show, interval); return; }
    const P = framePeriod();
    if (show < dmNext.show - P / 2) return;
    // 予定どおりのフレームで、シンボルが間に合っていれば表示する(遅れたフレームでは出さずに予定を立て直す)
    if (show - dmNext.show <= P / 2 && dmNext.sym) drawMatrix(dmNext.sym);
    dmSchedule(show, interval);
  }
  function drawMatrix(m) {
    const ctx = cv.getContext('2d'), quiet = 2, px = 12;
    const w = (m.width + quiet * 2) * px, h = (m.height + quiet * 2) * px;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#000';
    for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.dark(x, y)) ctx.fillRect((x + quiet) * px, (y + quiet) * px, px, px);
  }

  // ---- 独自(固定QR + Grayカウンタ): 切り替えは vsync 単位。k 番目から次までのフレーム数は seed で決まる ----
  // g = { k: 次に出すカウンタ, fr: 基準 k0 から k までのフレーム数, a: 基準(固定QRに載せる), qr: 固定QR }
  let g = null;
  function grayFrame(show, interval) {
    const P = framePeriod();
    if (!g) {
      const mean = interval / P;
      const gmin = Math.max(1, Math.round(mean * 0.75)), gmax = Math.max(gmin, Math.round(mean * 1.25));
      g = { k: 0, fr: 0, a: null, qr: null, gmin, gmax, seed: (Math.random() * 0x7fffffff) | 0, interval };
    }
    const due = g.a ? g.a.ms0 + g.fr * g.a.P : show;
    if (show < due - P / 2) return;
    // 約1秒ごと(と最初)に、予定どおり出せたフレームで基準を取り直す(P の見積もりずれが積み重ならないように)。
    // 1フレームの遅れはそのまま出す(スマホ側では外れた区間として捨てられる)。大きく遅れたら基準を取り直す
    const late = show - due > P / 2;
    if (!g.a || show - due > 2 * P || (!late && show - g.a.ms0 >= 1000)) {
      g.a = { ms0: show, k0: g.k, P, gmin: g.gmin, gmax: g.gmax, seed: g.seed, startMs, loop: loop() };
      g.fr = 0;
      g.qr = qrcode(0, 'L'); g.qr.addData(SPGray.encode(g.a)); g.qr.make();
    }
    SPGray.draw(cv, g.qr, g.k);
    g.fr += SPGray.gap(g.seed, g.gmin, g.gmax, g.k);
    g.k = (g.k + 1) % SPGray.MOD;
  }
  // 方式・切り替え回数・ショー開始Tを変えたら、それぞれの予定を作り直す
  const resetSchedules = () => { dmNext = null; g = null; };

  function frame(ts) {
    if (t0 === null) t0 = ts;
    showNow = ts - t0;
    tsHist.push(ts); while (tsHist.length > 2 && ts - tsHist[0] > 2000) tsHist.shift();
    const interval = 1000 / Math.max(5, +$('fps').value || 15);
    if (started) {
      // QR表示開始後: 演出の画面(js/master-demo.js)。T前は開始までのカウント、T から30秒間デモ映像
      document.body.classList.add('demo');
      SPMasterDemo.draw(showNow, startMs, loop());
      cv.style.display = qrOn ? '' : 'none';
      if (!qrOn) { /* 何もしない */ }
      else if (method() === 'dm') dmFrame(showNow, interval);
      else if (method() === 'gray') { if (g && g.interval !== interval) g = null; grayFrame(showNow, interval); }
      else if (ts - lastDraw >= nextGap - 2) {
        lastDraw = ts;
        // 切り替え間隔を平均 interval のまま ±25% ばらつかせる。一定間隔だとカメラのフレームと周期がかみ合い、
        // 「切り替えをまたいだ読めないフレーム」ばかりを撮り続ける時間帯ができるため(推定は間隔が不定でも動く)
        nextGap = interval * (0.75 + Math.random() * 0.5);
        // このフレームの表示開始時刻(vsync時刻 ts)をそのまま載せる。ショー開始Tも一緒に載せる
        drawQR(SP.encode(showNow, startMs, loop()));
      }
    }
    $('clock').textContent = 'ショー時刻: ' + (showNow / 1000).toFixed(2) + ' s' + (method() === 'dm' && dmErr ? '\nData Matrix を作れません: ' + dmErr : '');
    if (startMs) {
      const rem = (startMs - showNow) / 1000;
      $('tinfo').innerHTML = '<small>ショー開始 T = ' + (startMs / 1000).toFixed(1) + ' s (' + (rem > 0 ? 'あと ' + rem.toFixed(1) + ' s' : -rem * 1000 < SPFx.showLen(loop()) ? (loop() ? 'ショー中・無限ループ' : 'ショー中') : '終了') + ')</small>';
    }
    requestAnimationFrame(frame);
  }

  // QR表示開始: QRを出し始め、指定秒後(既定5秒)をショー開始Tにする。もう一度押すとTを決め直す
  $('setT').onclick = () => {
    startMs = Math.round(showNow + (+$('sec').value || 5) * 1000);
    started = true; qrOn = true; resetSchedules(); $('toggle').textContent = 'QRを隠す';
    $('idle').hidden = true; $('setT').textContent = 'QR表示をやり直す';
    minimize(true);
    SPMasterDemo.unlockAudio();
  };
  // 方式(次回のために保存)。Data Matrix を選んだら wasm を先に読み込んでおく
  $('codeType').value = localStorage.getItem('codeType') || 'gray';
  $('codeType').onchange = () => { localStorage.setItem('codeType', method()); resetSchedules(); lastDraw = -1e9; if (method() === 'dm') SPZX.init().catch(() => {}); };
  if (method() === 'dm') SPZX.init().catch(() => {});
  $('showLen').addEventListener('change', resetSchedules);
  // テスト用: マスターのショー時刻(ヘッドレスのテストでスマホ側と比べる)
  window.SPMaster = { showNow: () => (t0 === null ? null : performance.now() - t0) };
  $('toggle').onclick = () => { qrOn = !qrOn; resetSchedules(); $('toggle').textContent = qrOn ? 'QRを隠す' : 'QRを表示'; };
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
