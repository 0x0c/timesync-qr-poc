/* スマホ側: カメラでQRを数秒撮影 → オフセット推定 → 端末の時計だけで曲の開始時刻Tに発光 */
(function () {
  const $ = (id) => document.getElementById(id);
  const video = $('v'), flash = $('flash');
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });

  let stream = null, scanning = false, busy = false;
  let est = null, scanT0 = 0, lastPayload = null;
  let decoded = 0, tried = 0, decodeMsSum = 0, rvfcSupported = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  let sync = null;      // { offset, halfWidth, startMs }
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

  async function startCamera() {
    const id = $('cam').value;
    const base = id ? { deviceId: { exact: id } } : { facingMode: 'environment' };
    // 高フレームレートを優先し、通らなければ段階的に緩める
    const tries = [
      Object.assign({}, base, { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } }),
      Object.assign({}, base, { width: { ideal: 1280 }, height: { ideal: 720 } }),
      id ? { deviceId: { exact: id } } : true
    ];
    let err;
    for (const v of tries) {
      try { stream = await navigator.mediaDevices.getUserMedia({ video: v, audio: false }); break; } catch (e) { err = e; }
    }
    if (!stream) throw err;
    video.srcObject = stream; await video.play();
    const st = stream.getVideoTracks()[0].getSettings();
    camInfo = (st.width || '?') + 'x' + (st.height || '?') + ' @' + (st.frameRate ? Math.round(st.frameRate) : '?') + 'fps';
    listCameras();
  }
  function stopCamera() { if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; }

  async function begin() {
    $('start').hidden = true; $('again').hidden = true; sync = null; flash.style.display = 'none'; $('clock').hidden = true; video.hidden = false; $('demoBox').hidden = true; window.SPDemo && SPDemo.stop();
    est = new SP.OffsetEstimator(); decoded = tried = decodeMsSum = 0; lastPayload = null;
    try { await startCamera(); } catch (e) { status('カメラを起動できません'); log(String(e) + '\n(HTTPS または localhost で開いているか確認)'); $('start').hidden = false; return; }
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* 未対応は無視 */ }
    scanning = true; scanT0 = performance.now();
    status('スクリーンのQRを撮影してください(3〜5秒)');
    if (rvfcSupported) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(() => onFrame(performance.now(), {}));
  }

  function onFrame(now, meta) {
    if (!scanning) return;
    // 撮影時刻: captureTime があれば最優先(カメラがフレームを撮った時刻)。無ければ表示時刻 now で代用(誤差が増える)
    const cap = meta.captureTime != null ? meta.captureTime : now;
    if (!busy) { busy = true; processFrame(cap); busy = false; }
    if (scanning) {
      if (rvfcSupported) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(() => onFrame(performance.now(), {}));
    }
  }

  function processFrame(cap) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw) return;
    const sc = Math.min(1, 960 / vw);
    work.width = Math.round(vw * sc); work.height = Math.round(vh * sc);
    wctx.drawImage(video, 0, 0, work.width, work.height);
    const img = wctx.getImageData(0, 0, work.width, work.height);
    const t1 = performance.now();
    const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
    decodeMsSum += performance.now() - t1; tried++;
    if (code) {
      const p = SP.decode(code.data);
      if (p) { decoded++; est.add(cap, p); lastPayload = p; }
    }
    const r = est.result();
    const el = (performance.now() - scanT0) / 1000;
    log('カメラ ' + camInfo + '\n経過 ' + el.toFixed(1) + 's / 解析 ' + tried + ' フレーム(読めた ' + decoded + ')\n' +
        '切り替え検出 ' + est.count + ' 回 / 平均デコード ' + (decodeMsSum / Math.max(1, tried)).toFixed(1) + ' ms\n' +
        (r ? '推定オフセット ' + r.offset.toFixed(1) + ' ms (±' + r.halfWidth.toFixed(1) + ' ms, ' + r.method + ')' : '推定中…') +
        (rvfcSupported ? '' : '\n※ requestVideoFrameCallback 非対応: 誤差が大きくなります'));
    // 十分たまったら確定(切り替え10回以上 or 5秒経過で2回以上)
    if (r && (est.count >= 10 || (el >= 5 && est.count >= 2))) finish(r);
    else if (el > 12) { scanning = false; stopCamera(); status('同期できませんでした'); $('again').hidden = false; }
  }

  function finish(r) {
    scanning = false; stopCamera();
    sync = { offset: r.offset, halfWidth: r.halfWidth, startMs: est.startMs };
    $('again').hidden = false; $('clock').hidden = false; video.hidden = true; $('demoBox').hidden = false;
    requestAnimationFrame(tick);
  }

  function tick(ts) {
    if (!sync) return;
    const now = showNow();
    // 同期後のショー時刻(マスター画面の「ショー時刻」と同じ値になるはず)
    $('clockVal').textContent = (now / 1000).toFixed(2) + ' s';
    if (!sync.startMs) { status('同期済み(±' + sync.halfWidth.toFixed(0) + 'ms)/ 曲の開始時刻は未設定'); requestAnimationFrame(tick); return; }
    const el = now - sync.startMs;
    const col = SP.colorAt(el);
    if (el < 0) {
      flash.style.display = 'none';
      status('同期済み(±' + sync.halfWidth.toFixed(0) + 'ms)\n開始まで ' + (-el / 1000).toFixed(1) + ' 秒');
    } else if (col) {
      flash.style.display = 'block'; flash.style.background = col;
    } else {
      flash.style.display = 'none'; status('終了');
    }
    requestAnimationFrame(tick);
  }

  async function keepAwake() {
    try { if (!wakeLock || wakeLock.released) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* 未対応は無視 */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && sync) keepAwake(); });
  // デモモード(js/demo.js)から同期結果を読むための窓口
  window.SPPhone = { showNow: () => (sync ? showNow() : null), halfWidth: () => (sync ? sync.halfWidth : 0), keepAwake };

  $('start').onclick = begin;
  $('again').onclick = begin;
  navigator.mediaDevices && navigator.mediaDevices.enumerateDevices && listCameras();
  $('status').style.whiteSpace = 'pre-line';
})();
