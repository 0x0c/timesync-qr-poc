/* スマホ側: カメラでQRを数秒撮影 → オフセット推定 → 端末の時計だけで曲の開始時刻Tに発光 */
(function () {
  const $ = (id) => document.getElementById(id);
  const video = $('v'), flash = $('flash');
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });

  let stream = null, scanning = false, busy = false;
  let est = null, scanT0 = 0, lastPayload = null;
  let decoded = 0, tried = 0, decodeMsSum = 0, rvfcSupported = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  let sync = null;      // { offset, halfWidth, startMs, loop, hop, total }
  let wakeLock = null, camInfo = '';

  const log = (s) => { $('log').textContent = s; };
  const status = (s) => { $('status').textContent = s; };
  const showNow = () => performance.now() + sync.offset;

  async function listCameras() {
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
      const sel = $('cam'); sel.length = 1;
      devs.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || 'カメラ' + (i + 1); sel.appendChild(o); });
    } catch (e) { /* 無視 */ }
  }

  // iPhone 13 Pro / 14 Pro 系の広角(メイン)カメラは最短撮影距離が約15〜20cmと長く、
  // QRに近づけるとピントが合わずに読めない。純正カメラのように超広角(マクロ)へ自動で切り替わるのは
  // 「トリプルカメラ」「デュアル広角カメラ」という仮想カメラを選んだときだけなので、自動選択ではそれを優先する。
  const MULTI_CAMS = [/triple|トリプル/i, /dual wide|デュアル広角/i];
  function pickMultiCamera(devs) {
    for (const re of MULTI_CAMS) {
      const d = devs.find((x) => re.test(x.label));
      if (d) return d;
    }
    return null;
  }

  async function openCamera(base) {
    // 高フレームレートを優先し、通らなければ段階的に緩める。
    // 1080p にするのは中央切り出しを等倍で読むため(斜めや遠くで小さく写ったQRは画素数が効く)。
    // zoom: true はズーム(光学)の操作の許可を求める指定(Android Chrome)。通らなければ外して開き直す
    const tries = [
      Object.assign({}, base, { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 }, zoom: true }),
      Object.assign({}, base, { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } }),
      Object.assign({}, base, { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } }),
      Object.assign({}, base, { width: { ideal: 1280 }, height: { ideal: 720 } }),
      base.deviceId ? { deviceId: base.deviceId } : true
    ];
    let err;
    for (const v of tries) {
      try { return await navigator.mediaDevices.getUserMedia({ video: v, audio: false }); } catch (e) { err = e; }
    }
    throw err;
  }

  async function startCamera() {
    const id = $('cam').value;
    stream = await openCamera(id ? { deviceId: { exact: id } } : { facingMode: 'environment' });
    if (!id) {
      // 許可を得た後でないとカメラ名が取れないので、一度開いてから仮想カメラがあれば開き直す
      try {
        const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const multi = pickMultiCamera(devs);
        const cur = stream.getVideoTracks()[0].getSettings().deviceId;
        if (multi && multi.deviceId && multi.deviceId !== cur) {
          stopCamera();
          try { stream = await openCamera({ deviceId: { exact: multi.deviceId } }); }
          catch (e) { stream = await openCamera({ facingMode: 'environment' }); }
        }
      } catch (e) { /* 列挙できなければそのまま */ }
    }
    const track = stream.getVideoTracks()[0];
    // 連続オートフォーカスに対応していれば明示的に指定(Android Chrome など)
    try {
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      if (caps.focusMode && caps.focusMode.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    } catch (e) { /* 未対応は無視 */ }
    initZoom(track);
    video.srcObject = stream; await video.play();
    const st = track.getSettings();
    camInfo = (track.label ? track.label + ' ' : '') + (st.width || '?') + 'x' + (st.height || '?') + ' @' + (st.frameRate ? Math.round(st.frameRate) : '?') + 'fps';
    listCameras();
  }
  function stopCamera() { if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; zcam.track = null; }

  /* ---------- ズーム(js/zoom.js) ----------
   * 光学ズーム: カメラの zoom に対応していれば(Android Chrome、iOS Safari 17 以降は getCapabilities に出る)それを使う。
   * 足りない分・非対応の端末はデジタルズーム(映像の一部を切り出して読み、プレビューも同じ範囲を拡大して見せる)。
   * 「自動」がオンなら、コードが小さく写っているときに寄り、見失ったら引く。スライダーやピンチで動かすと自動はオフになる。 */
  const zcam = { track: null, base: 1, optMin: 1, optMax: 1, busy: false, settle: 0 };
  let zs = { z: 1, opt: 1, cx: 0.5, cy: 0.5 }, misses = 0;
  const zMax = () => zcam.optMax * SPZoom.DIG_MAX;
  const zAuto = () => $('zoomAuto').checked;
  function initZoom(track) {
    zcam.track = track; zcam.cur = 1; zcam.base = 1; zcam.optMin = zcam.optMax = 1; zcam.busy = false;
    zs = { z: 1, opt: 1, cx: 0.5, cy: 0.5 }; misses = 0;
    try {
      const c = track.getCapabilities ? track.getCapabilities() : {}, st = track.getSettings();
      if (c.zoom && c.zoom.max > c.zoom.min) {
        zcam.base = st.zoom || c.zoom.min;
        zcam.optMin = c.zoom.min / zcam.base; zcam.optMax = c.zoom.max / zcam.base;
      }
    } catch (e) { /* 未対応は無視 */ }
    zoomUI();
  }
  // 光学ズームをカメラに反映(非同期。反映中と直後は自動ズームを止める)
  function applyOptical(opt) {
    if (!zcam.track || zcam.optMax <= 1.001) return;
    zcam.busy = true;
    const v = Math.min(zcam.base * zcam.optMax, Math.max(zcam.base * zcam.optMin, zcam.base * opt));
    zcam.track.applyConstraints({ advanced: [{ zoom: v }] })
      .catch(() => { zcam.optMax = 1; zs.opt = 1; })   // 反映できなければデジタルだけにする
      .finally(() => { zcam.busy = false; zcam.settle = performance.now() + 400; zoomUI(); });
  }
  // 手動(スライダー・ピンチ)で全体の倍率を z にする。光学を先に使い、足りない分をデジタルで
  function setZoom(z, manual) {
    if (manual && zAuto()) { $('zoomAuto').checked = false; localStorage.setItem('zoomAuto', '0'); }
    z = Math.min(zMax(), Math.max(1, z));
    const opt = Math.min(zcam.optMax, Math.max(1, z));
    zs = { z, opt, cx: 0.5, cy: 0.5 };
    if (zcam.track && Math.abs(opt - (zcam.cur || 1)) > 0.01) { zcam.cur = opt; applyOptical(opt); }
    good = -1; zoomUI();
  }
  // プレビュー: デジタルの切り出し範囲が枠いっぱいに見えるように拡大する。枠は映像と同じ縦横比にする
  let zoomKey = '';
  function zoomUI() {
    const vw = video.videoWidth || 16, vh = video.videoHeight || 9, box = $('vbox');
    // 毎フレーム呼ばれるので、変わったときだけ書き換える(レイアウトの再計算を避ける)
    const key = [vw, vh, zs.z, zs.opt, zs.cx, zs.cy, zcam.optMax, window.innerWidth, window.innerHeight].join();
    if (key === zoomKey) return;
    zoomKey = key;
    const W = box.parentElement.clientWidth, H = Math.min(window.innerHeight * 0.46, W * vh / vw);
    box.style.width = Math.round(H * vw / vh) + 'px'; box.style.height = Math.round(H) + 'px';
    const d = SPZoom.digital(zs), r = SPZoom.crop(vw, vh, d, zs.cx, zs.cy);
    const ox = d > 1.001 ? (r.sx / vw) / (1 - 1 / d) : 0.5, oy = d > 1.001 ? (r.sy / vh) / (1 - 1 / d) : 0.5;
    video.style.transformOrigin = (ox * 100).toFixed(2) + '% ' + (oy * 100).toFixed(2) + '%';
    video.style.transform = d > 1.001 ? 'scale(' + d.toFixed(3) + ')' : '';
    $('zoom').value = Math.round(100 * Math.log(zs.z) / Math.log(Math.max(1.0001, zMax())));
    $('zoomVal').textContent = '×' + zs.z.toFixed(1) + (zcam.optMax > 1.001 ? '(光学×' + zs.opt.toFixed(1) + ')' : '(デジタル)');
  }
  $('zoom').oninput = () => setZoom(Math.exp(Math.log(zMax()) * $('zoom').value / 100), true);
  $('zoomAuto').checked = localStorage.getItem('zoomAuto') !== '0';
  $('zoomAuto').onchange = () => { localStorage.setItem('zoomAuto', zAuto() ? '1' : '0'); if (!zAuto()) setZoom(zs.z); };
  // ピンチで拡大・縮小
  let pinch = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  $('vbox').addEventListener('touchstart', (e) => { if (e.touches.length === 2) { pinch = { d: dist(e.touches), z: zs.z }; e.preventDefault(); } }, { passive: false });
  $('vbox').addEventListener('touchmove', (e) => { if (pinch && e.touches.length === 2) { setZoom(pinch.z * dist(e.touches) / pinch.d, true); e.preventDefault(); } }, { passive: false });
  $('vbox').addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; });
  window.addEventListener('resize', zoomUI);

  async function begin() {
    $('start').hidden = true; $('again').hidden = true; $('relayBox').hidden = true; window.SPRelay && SPRelay.stop(); sync = null; flash.style.display = 'none'; $('clock').hidden = true; $('vbox').hidden = false; $('zoomRow').hidden = false; $('demoBox').hidden = true; window.SPDemo && SPDemo.reset();
    est = new SP.OffsetEstimator(); decoded = tried = decodeMsSum = 0; lastPayload = null; good = -1; probe = 0; alt = false; track = null; kind = ''; stripReads = 0;
    if ($('decoder').value === 'zxing') { status('読み取りの準備中…'); await initZX(); }
    try { await startCamera(); } catch (e) { status('カメラを起動できません'); log(String(e) + '\n(HTTPS または localhost で開いているか確認)'); $('start').hidden = false; return; }
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* 未対応は無視 */ }
    scanning = true; scanT0 = performance.now();
    status('スクリーンのQRを撮影してください(3〜5秒)\n読めないときは、QRから20cm以上離し、できるだけ正面から写してください');
    if (rvfcSupported) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(() => onFrame(performance.now(), {}));
  }

  function onFrame(now, meta) {
    if (!scanning) return;
    // 撮影時刻: captureTime があれば最優先(カメラがフレームを撮った時刻)。無ければ表示時刻 now で代用(誤差が増える)
    const cap = meta.captureTime != null ? meta.captureTime : now;
    if (!busy) { busy = true; processFrame(cap).catch((e) => log(String(e))).finally(() => { busy = false; }); }
    if (scanning) {
      if (rvfcSupported) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(() => onFrame(performance.now(), {}));
    }
  }

  // 読み取りライブラリ: zxing-wasm(既定。QR・Data Matrix・独自の両土台)/ jsQR(従来。QR・独自のQR土台)。
  // zxing-wasm が読み込めなかったときは jsQR を使う
  let zxState = 'none';   // none / loading / ok / error
  function initZX() {
    if (zxState === 'loading' || zxState === 'ok' || !window.SPZX || !SPZX.available()) return Promise.resolve();
    zxState = 'loading';
    return SPZX.init().then(() => { zxState = 'ok'; }, () => { zxState = 'error'; });
  }
  const lib = () => ($('decoder').value === 'zxing' && zxState === 'ok' ? 'zxing' : 'jsqr');

  // どこを読むか(js/zoom.js の searchRects): 0 = ズームの切り出し全体、1〜 = 探す場所(等倍タイル3×3、または中央を2倍に拡大)
  // (縮小するとモジュールが潰れるため。test/angle.js の実験では、同じ画像でも等倍切り出しのほうが15〜30°ほど深い角度まで読めた)
  // 読めた場所 good があれば、読めなかったフレームは good と探す場所 probe を交互に試す
  let good = -1, probe = 0, alt = false;
  function grab(rect) {
    const sc = SPZoom.scaleOf(rect.sw);
    const w = Math.round(rect.sw * sc), h = Math.round(rect.sh * sc);
    if (work.width !== w || work.height !== h) { work.width = w; work.height = h; }
    wctx.drawImage(video, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, w, h);
    return { img: wctx.getImageData(0, 0, w, h), sc };
  }
  // コードを1つ探して読む。{ text, format, corners: [左上,右上,右下,左下] }
  async function locate(img) {
    if (lib() === 'zxing') return SPZX.read(img);
    const c = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    if (!c) return null;
    const L = c.location;
    return { text: c.data, format: 'QRCode', corners: [L.topLeftCorner, L.topRightCorner, L.bottomRightCorner, L.bottomLeftCorner] };
  }

  // 独自方式(js/gray.js)の追跡: 固定QRの位置が分かったら、次のフレームからは同じ位置のカウンタ帯だけ読む(1 ms 未満)。
  // QRは4フレームに1回読み直す(手ぶれで位置がずれるのと、マスターが約1秒ごとに基準を更新するため)。
  // track = { corners, rect(読んだ領域), a(固定QRの中身), lastK, age }
  let track = null, kind = '', stripReads = 0;
  function readStrip(img, t) {
    const s = SPGray.sample(img.data, img.width, img.height, t.corners);
    if (!s) return null;
    // 直前に読んだ値から大きく飛んだら読み違い(位置ずれ)とみなす
    if (t.lastK != null) { const d = (s.k - t.lastK + SPGray.MOD) % SPGray.MOD; if (d > 64 && d < SPGray.MOD - 4) return null; }
    t.lastK = s.k; stripReads++;
    return { showMs: SPGray.showOf(t.a, s.k), startMs: t.a.startMs, loop: t.a.loop, hop: t.a.hop, errMs: t.a.errMs };
  }

  async function processFrame(cap) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw) return;
    const t1 = performance.now();
    // 1フレームにつき1回だけ解析する。読めなければ次のフレームはもう一方の方式で試す。
    // (以前は同じフレームで両方式を続けて試していたが、失敗したフレームだけ解析時間が倍になり、
    //  30fpsのカメラだと「QRの切り替えをまたいだ読めないフレーム」ばかりを拾い続けて抜け出せなくなることがあった。
    //  2回目の drawImage は次のフレームを描いてしまい、撮影時刻 cap とずれることもあった)
    // 画像の取り込み(drawImage)は await より前に済ませる(撮影時刻 cap のフレームを確実に読むため)
    const rects = SPZoom.searchRects(SPZoom.crop(vw, vh, SPZoom.digital(zs), zs.cx, zs.cy));
    if (probe >= rects.length) probe = 0;
    if (probe === good) probe = (probe + 1) % rects.length;
    const ri = track ? -1 : (good >= 0 && !alt ? good : probe);
    const rect = track ? track.rect : rects[ri];
    const { img, sc } = grab(rect);
    let p = null, found = null;
    if (track && track.age < 4) {
      track.age++;
      p = readStrip(img, track);
      if (!p) track = null;
    } else {
      const code = await locate(img);
      if (!code) {
        if (!track) { if (ri === probe) probe = (probe + 1) % rects.length; alt = good >= 0 && !alt; }
        track = null;
      } else {
        found = SPZoom.measure(SPZoom.toVideo(code.corners, rect, sc), vw, vh);
        if (ri >= 0) { good = ri; alt = false; }
        const a = SPGray.decode(code.text);
        if (a) { track = { corners: code.corners, rect, a, lastK: null, age: 0 }; kind = code.format === 'DataMatrix' ? '独自(Data Matrix+Grayカウンタ)' : '独自(QR+Grayカウンタ)'; p = readStrip(img, track); }
        else { track = null; p = SP.decode(code.text); if (p) kind = code.format === 'DataMatrix' ? 'Data Matrix' : 'QR'; }
      }
    }
    // 自動ズーム: 読めたコードの大きさと位置から寄る・引く(光学ズームの反映中とその直後は待つ)
    misses = p ? 0 : misses + 1;
    if (misses > 90) good = -1;   // 3秒ほど読めなければ、読めた場所を忘れて探し直す
    if (zAuto() && !zcam.busy && performance.now() > zcam.settle && (found || !track)) {
      const n = SPZoom.auto(zs, zcam, found, misses, vw, vh);
      if (n.z !== zs.z) { good = 0; alt = false; if (n.z < zs.z) misses = 0; }
      if (n.opt !== zs.opt) { zcam.cur = n.opt; applyOptical(n.opt); }
      zs = n;
    }
    zoomUI();
    decodeMsSum += performance.now() - t1; tried++;
    if (p) { decoded++; est.add(cap, p); lastPayload = p; }
    const r = est.result();
    const el = (performance.now() - scanT0) / 1000;
    log('カメラ ' + camInfo + '\n経過 ' + el.toFixed(1) + 's / 解析 ' + tried + ' フレーム(読めた ' + decoded + ')\n' +
        '切り替え検出 ' + est.count + ' 回 / 平均デコード ' + (decodeMsSum / Math.max(1, tried)).toFixed(1) + ' ms\n' +
        '読んでいるQR: ' + srcLabel(est.hop, est.upErr) + '\n' +
        'ズーム ' + $('zoomVal').textContent + (zAuto() ? ' 自動' : '') + ' / 読んだ場所 ' + (track ? '追跡' : ri) + '\n' +
        'コード: ' + (kind || '-') + ' / 読み取り: ' + (lib() === 'zxing' ? 'zxing-wasm' : 'jsQR' + ($('decoder').value === 'zxing' ? '(zxing-wasm を読み込めなかったため)' : '')) +
        (stripReads ? '(カウンタ読み ' + stripReads + ' 回)' : '') + '\n' +
        (r ? '推定オフセット ' + r.offset.toFixed(1) + ' ms (±' + r.halfWidth.toFixed(1) + ' ms, ' + r.method + ' ' + r.n + '/' + r.total + ')' : '推定中…') +
        (rvfcSupported ? '' : '\n※ requestVideoFrameCallback 非対応: 誤差が大きくなります'));
    // 確定の条件(タイムアウトはなく、条件を満たすまで撮影を続ける)
    //   通常: 切り替え10回以上 or 5秒経過で2回以上
    //   誤差指定: 推定の誤差(±halfWidth)が指定ms以下になったら
    if (syncMode() === 'err') {
      if (r) log($('log').textContent + '\n目標 ±' + syncErr() + ' ms まで同期を続けます');
      if (r && r.halfWidth <= syncErr()) finish(r);
    } else if (r && (est.count >= 10 || (el >= 5 && est.count >= 2))) finish(r);
  }

  function finish(r) {
    scanning = false; stopCamera();
    // 段数: マスターのQRで同期したら1段目、k段目のスマホのQRで同期したら k+1 段目。
    // 誤差は段ごとに積み重なるので、自分の推定誤差に中継元の累積誤差を足したものを「累積誤差」とする
    sync = { offset: r.offset, halfWidth: r.halfWidth, startMs: est.startMs, loop: est.loop,
             hop: est.hop + 1, total: r.halfWidth + est.upErr };
    $('again').hidden = false; $('relayBox').hidden = false; $('clock').hidden = false; $('vbox').hidden = true; $('zoomRow').hidden = true; $('demoBox').hidden = false;
    requestAnimationFrame(tick);
  }

  function tick(ts) {
    if (!sync) return;
    const now = showNow();
    // 同期後のショー時刻(マスター画面の「ショー時刻」と同じ値になるはず)
    $('clockVal').textContent = (now / 1000).toFixed(2) + ' s';
    const q = '±' + sync.total.toFixed(0) + 'ms・' + hopLabel(sync.hop);
    if (!sync.startMs) { status('同期済み(' + q + ')/ 曲の開始時刻は未設定'); requestAnimationFrame(tick); return; }
    const el = now - sync.startMs;
    if (el < 0) {
      status('同期済み(' + q + ')\n開始まで ' + (-el / 1000).toFixed(1) + ' 秒');
    } else if (el < SPFx.showLen(sync.loop)) {
      status('ショー中(' + (el / 1000).toFixed(1) + (sync.loop ? ' 秒 / 無限ループ)' : ' / ' + SPFx.SHOW_MS / 1000 + ' 秒)'));
    } else {
      status('終了');
    }
    // T から30秒間(無限ループ指定なら終わらず)、ショー画面(js/demo.js)を自動で全画面表示する
    SPDemo.auto(now, sync.startMs, sync.loop);
    requestAnimationFrame(tick);
  }

  async function keepAwake() {
    try { if (!wakeLock || wakeLock.released) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* 未対応は無視 */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && sync) keepAwake(); });
  const hopLabel = (h) => h + '段目' + (h === 1 ? '(マスター直)' : '');
  const srcLabel = (h, e) => (h ? hopLabel(h) + 'のスマホ(累積 ±' + e + 'ms)' : 'マスター');
  // デモモード(js/demo.js)と中継QR(js/relay.js)から同期結果を読むための窓口
  // halfWidth: この端末の推定誤差 / totalErr: 中継元の誤差も足した累積誤差 / hop: 何段目か(1 = マスターから直接)
  window.SPPhone = { showNow: () => (sync ? showNow() : null), startMs: () => (sync ? sync.startMs : 0), loop: () => !!(sync && sync.loop),
    halfWidth: () => (sync ? sync.halfWidth : 0), totalErr: () => (sync ? sync.total : 0), hop: () => (sync ? sync.hop : 0), hopLabel, keepAwake };

  // 同期モードと許容誤差(次回のために保存)
  const syncMode = () => $('syncMode').value;
  const syncErr = () => Math.max(1, +$('syncErr').value || 30);
  $('syncMode').value = localStorage.getItem('syncMode') || 'quick';
  $('syncErr').value = localStorage.getItem('syncErr') || 30;
  const showErrBox = () => { $('syncErrBox').hidden = syncMode() !== 'err'; };
  $('syncMode').onchange = () => { localStorage.setItem('syncMode', syncMode()); showErrBox(); };
  $('syncErr').onchange = () => localStorage.setItem('syncErr', syncErr());
  showErrBox();

  // 読み取りライブラリ(次回のために保存)。zxing-wasm はページを開いた時点で読み込み始める
  $('decoder').value = localStorage.getItem('decoder') || 'zxing';
  $('decoder').onchange = () => { localStorage.setItem('decoder', $('decoder').value); if ($('decoder').value === 'zxing') initZX(); };
  if ($('decoder').value === 'zxing') initZX();

  $('start').onclick = begin;
  $('again').onclick = begin;
  navigator.mediaDevices && navigator.mediaDevices.enumerateDevices && listCameras();
  $('status').style.whiteSpace = 'pre-line';
})();
