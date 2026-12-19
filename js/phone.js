/* スマホ側: カメラでQRを数秒撮影 → オフセット推定 → 端末の時計だけで曲の開始時刻Tに発光 */
(function () {
  const $ = (id) => document.getElementById(id);
  const video = $('v'), flash = $('flash');

  let stream = null, scanning = false, busy = false;
  let est = null, scanT0 = 0, lastPayload = null;
  let decoded = 0, tried = 0, decodeMsSum = 0, rvfcSupported = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  let sync = null;      // { offset, halfWidth, startMs, loop, hop, total }
  let wakeLock = null, camInfo = '';
  // 解析時間の内訳(直近 PERF_N フレーム)。ログと SPPhone.perf() で見る
  const PERF_N = 60, perfHist = [], pfBg = [];   // pfBg: 裏での読み直し(Worker)1回の時間
  let pf = {}, camFrames = 0, firstSyncMs = null, logAt = 0, staleN = 0;
  const vfTs = [];   // VideoFrame の時刻と撮影時刻のフレームが食い違ったか(直近30フレーム)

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
    est = new SP.OffsetEstimator(); decoded = tried = decodeMsSum = camFrames = staleN = 0; vfTs.length = 0; perfHist.length = 0; firstSyncMs = null; lastPayload = null; good = -1; probe = 0; alt = false; track = null; kind = ''; stripReads = 0;
    if ($('decoder').value === 'zxing') { status('読み取りの準備中…'); await initZX(); }
    try { await startCamera(); } catch (e) { status('カメラを起動できません'); log(String(e) + '\n(HTTPS または localhost で開いているか確認)'); $('start').hidden = false; return; }
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* 未対応は無視 */ }
    scanning = true; scanT0 = performance.now();
    status('スクリーンのQRを撮影してください(3〜5秒)\n読めないときは、QRから20cm以上離し、できるだけ正面から写してください');
    if (rvfcSupported) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(() => onFrame(performance.now(), {}));
  }

  function onFrame(now, meta) {
    if (!scanning) return;
    camFrames++;
    // 撮影時刻: captureTime があれば最優先(カメラがフレームを撮った時刻)。無ければ表示時刻 now で代用(誤差が増える)
    const cap = meta.captureTime != null ? meta.captureTime : now;
    if (!busy) { busy = true; processFrame(cap, meta).catch((e) => log(String(e))).finally(() => { busy = false; }); }
    if (scanning) {
      if (rvfcSupported) video.requestVideoFrameCallback(onFrame); else requestAnimationFrame(() => onFrame(performance.now(), {}));
    }
  }

  // 読み取りライブラリ: zxing-wasm(既定。QR・Data Matrix・独自の両土台)/ jsQR(従来。QR・独自のQR土台)。
  // zxing-wasm が読み込めなかったときは jsQR を使う
  let zxState = 'none';   // none / loading / ok / error
  function initZX() {
    initWorker();
    if (zxState === 'loading' || zxState === 'ok' || !window.SPZX || !SPZX.available()) return Promise.resolve();
    zxState = 'loading';
    return SPZX.init().then(() => { zxState = 'ok'; }, () => { zxState = 'error'; });
  }
  const lib = () => ($('decoder').value === 'zxing' && zxState === 'ok' ? 'zxing' : 'jsqr');
  // 試験用の切り替え(URL の ?cap=canvas で従来の取り込み、?worker=0 で Worker を使わない)。実機で新旧を比べるため
  const OPT = new URLSearchParams(location.search);

  /* ---------- コード探しの Worker(js/scan-worker.js) ----------
   * zxing-wasm の解析(1回 数〜数十 ms)を別スレッドで行う。追跡中は、メインスレッドが毎フレーム帯を読み続けている裏で
   * コードの位置を読み直す(以前は読み直すフレームだけ解析を待つので、その間のカメラのフレームを捨てていた)。
   * Worker を作れない・読み込めないときは、従来どおりメインスレッドで解析する */
  const W = { w: null, state: 'none', id: 0, cbs: new Map(), get busy() { return this.cbs.size > 0; } };   // state: none / loading / ok / error
  function initWorker() {
    if (W.state !== 'none' || OPT.get('worker') === '0' || typeof Worker !== 'function') return;
    try {
      W.state = 'loading';
      W.w = new Worker('js/scan-worker.js?v=' + (Date.parse(document.lastModified) || Date.now()));
      W.w.onmessage = (e) => {
        const m = e.data;
        if (m.id === 0) { W.state = m.err ? 'error' : 'ok'; return; }
        if (m.err) W.state = 'error';
        const cb = W.cbs.get(m.id); W.cbs.delete(m.id);
        cb && cb(m);
      };
      W.w.onerror = () => { W.state = 'error'; const cbs = [...W.cbs.values()]; W.cbs.clear(); cbs.forEach((cb) => cb({ res: null, err: 'worker', buf: null, ms: 0 })); };
      // 動作確認(1x1 の画像を読ませる。wasm の読み込みもここで済ませる)
      W.w.postMessage({ id: 0, buf: new Uint8Array(4), w: 1, h: 1, ch: 4, k: 1 });
    } catch (e) { W.state = 'error'; }
  }
  const useWorker = () => W.state === 'ok' && lib() === 'zxing';
  // job(js/scan.js)を Worker に送る。画像の buf は Worker に渡し(コピーしない)、結果と一緒に戻ってくる
  // (Worker は受け取った順に1つずつ処理する。裏での読み直しの途中に探す job を送っても、前の結果のあとに返ってくる)
  function postJob(job, cb) {
    job.id = ++W.id; W.cbs.set(job.id, cb);
    W.w.postMessage(job, [job.buf.buffer]);
  }
  const workerLocate = (job) => new Promise((resolve) => postJob(job, resolve));

  /* ---------- カメラのフレームの取り込み ----------
   * VideoFrame(WebCodecs)が使えれば、映像のフレームから必要な範囲の輝度(YUV の Y 面)だけを copyTo で取り出す。
   * 従来の canvas の drawImage は、切り出す範囲が小さくても毎回フレーム全体の色変換(端末によっては GPU からの読み戻し)が
   * 走るので重い(ヘッドレス Chromium の 1080p で、約530px四方の切り出しが drawImage+getImageData 4.9 ms → copyTo 0.5 ms)。
   * 拡大・縮小は copyTo ではできないので、コード探しの直前に js/scan.js の resample で行う(Worker 側)。
   * フレームの向きや大きさが video の表示と違う(回転の情報が付いているなど)ときや、例外が続くときは従来の方法に戻す */
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });
  let vfBuf = null;
  let vfMode = (OPT.get('cap') !== 'canvas' && typeof VideoFrame === 'function' && VideoFrame.prototype.copyTo) ? 'try' : 'off', vfFails = 0, vfWhy = '';
  const YUV = /^(I420A?|I422A?|I444A?|NV12A?)$/, RGB = /^(RGBA|RGBX|BGRA|BGRX)$/;
  const capLabel = () => (vfMode === 'on' ? 'VideoFrame' : 'canvas' + (vfWhy ? '(' + vfWhy + ')' : ''));
  function vfOff(why) { vfMode = 'off'; vfWhy = why; }
  function openFrame(vw, vh) {
    if (vfMode === 'off') return null;
    let f = null;
    try { f = new VideoFrame(video); } catch (e) { if (++vfFails >= 3) vfOff('VideoFrame を作れない'); return null; }
    const vr = f.visibleRect;
    if (!vr || vr.width !== vw || vr.height !== vh || f.displayWidth !== vw || f.displayHeight !== vh || f.rotation || f.flip) {
      f.close(); vfOff('向き・大きさが違う ' + (vr ? vr.width + 'x' + vr.height : '?') + (f.rotation ? ' 回転' + f.rotation : '')); return null;
    }
    if (!YUV.test(f.format) && !RGB.test(f.format)) { f.close(); vfOff('形式 ' + f.format); return null; }
    return f;
  }
  // VideoFrame f から映像座標の rect を等倍で取り出す。{ img: { data, width, height, ch, stride }, rect(実際に取り出した範囲) }
  // YUV は色差が縦横 1/2 なので、範囲は偶数にそろえる
  async function grabVF(f, rect) {
    const vr = f.visibleRect;
    const x0 = Math.max(0, Math.floor(rect.sx / 2) * 2), y0 = Math.max(0, Math.floor(rect.sy / 2) * 2);
    const x1 = Math.min(vr.width, Math.ceil((rect.sx + rect.sw) / 2) * 2), y1 = Math.min(vr.height, Math.ceil((rect.sy + rect.sh) / 2) * 2);
    const r = { x: vr.x + x0, y: vr.y + y0, width: x1 - x0, height: y1 - y0 };
    const t0 = performance.now();
    // 画像の入れ物は使い回す(毎フレーム数百KBを作ると GC が増える。Worker に渡した入れ物は空になるので作り直す)
    const need = f.allocationSize({ rect: r });
    if (!vfBuf || vfBuf.byteLength < need) vfBuf = new Uint8Array(need);
    const buf = vfBuf;
    const lay = await f.copyTo(buf, { rect: r });
    pf.draw = performance.now() - t0;
    const yuv = YUV.test(f.format), ch = yuv ? 1 : 4;
    vfMode = 'on';
    const data = new Uint8Array(buf.buffer, lay[0].offset, lay[0].stride * (r.height - 1) + r.width * ch);
    return { img: { data, width: r.width, height: r.height, ch, stride: lay[0].stride }, rect: { sx: x0, sy: y0, sw: r.width, sh: r.height } };
  }
  // 従来: canvas に描いて画素を取り出す(scale 倍に拡大・縮小済みの RGBA)
  function grabCanvas(rect, scale) {
    const w = Math.round(rect.sw * scale), h = Math.round(rect.sh * scale);
    if (work.width !== w || work.height !== h) { work.width = w; work.height = h; }
    const t0 = performance.now();
    wctx.drawImage(video, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, w, h);
    const t1 = performance.now();
    const img = wctx.getImageData(0, 0, w, h);
    pf.draw = t1 - t0; pf.pix = performance.now() - t1;
    return { img: { data: img.data, width: w, height: h, ch: 4, stride: w * 4 }, rect };
  }
  // 取り込んだ画像 g と倍率 sc から、コード探しの job(js/scan.js)を作る。
  // VideoFrame の画像は等倍なので Worker 側で sc 倍にする。canvas の画像は sc 倍済み
  const jobOf = (g, k, formats) => ({ buf: g.img.data, w: g.img.width, h: g.img.height, ch: g.img.ch, stride: g.img.stride, k, formats });

  // どこを読むか(js/zoom.js の searchRects): 0 = ズームの切り出し全体、1〜 = 探す場所(等倍タイル3×3、または中央を2倍に拡大)
  // (縮小するとモジュールが潰れるため。test/angle.js の実験では、同じ画像でも等倍切り出しのほうが15〜30°ほど深い角度まで読めた)
  // 読めた場所 good があれば、読めなかったフレームは good と探す場所 probe を交互に試す
  let good = -1, probe = 0, alt = false;
  // コードを1つ探して読む。{ text, format, corners: [左上,右上,右下,左下](sc 倍した画像の座標) }
  // fmtHint: 直前に読めたコードの種類。分かっていれば zxing にはその1種類だけ探させる(読めなければ次は両方)
  let fmtHint = null;
  async function locate(job) {
    if (lib() === 'zxing') {
      job.formats = fmtHint ? [fmtHint] : null;
      let c;
      if (useWorker()) { const m = await workerLocate(job); c = m.res; job.buf = m.buf || job.buf; pf.wk = m.ms; }
      else c = await SPScan.locate(job);
      fmtHint = c ? c.format : null;
      return c;
    }
    const im = SPScan.prepare(job);
    const c = jsQR(im.data, im.width, im.height, { inversionAttempts: 'dontInvert' });
    if (!c) return null;
    const L = c.location;
    return { text: c.data, format: 'QRCode', corners: [L.topLeftCorner, L.topRightCorner, L.bottomRightCorner, L.bottomLeftCorner] };
  }

  // 独自方式(js/gray.js)の追跡: 固定コードの位置が分かったら、次のフレームからは同じ位置のカウンタ帯だけ読む(1 ms 未満)。
  // コードの位置は時々読み直す(手ぶれで位置がずれるのと、マスターが約1秒ごとに基準を更新するため)。
  // track = { corners(sc 倍した切り出しの座標), rect(切り出し。映像の座標), sc, a(固定コードの中身), lastK, age }
  let track = null, kind = '', stripReads = 0;
  // img: 取り込んだ画像(sc 倍した座標を div で割ると img の座標になる。VideoFrame は等倍なので div = sc、canvas は 1)
  function readStrip(img, t, div) {
    const cs = div === 1 ? t.corners : t.corners.map((q) => ({ x: q.x / div, y: q.y / div }));
    const s = SPGray.sample(img.data, img.width, img.height, cs, img.ch, img.stride);
    if (!s) return null;
    // 直前に読んだ値から大きく飛んだら読み違い(位置ずれ)とみなす
    if (t.lastK != null) { const d = (s.k - t.lastK + SPGray.MOD) % SPGray.MOD; if (d > 64 && d < SPGray.MOD - 4) return null; }
    t.lastK = s.k; stripReads++;
    return { showMs: SPGray.showOf(t.a, s.k), startMs: t.a.startMs, loop: t.a.loop, hop: t.a.hop, errMs: t.a.errMs };
  }

  // 固定コードの位置が分かったら、次のフレームからは「コードとカウンタ帯の周り」だけを切り出して読む。
  // フレーム全体(1080p → 960px)を毎回取り込むと重いので、切り出しを小さくする(コードの大きさの約2.6倍四方。外れたら全体の探索に戻る)。
  // track.corners は切り出しの座標なので、切り出しを変えるときに座標も取り直す。切り出しは偶数にそろえる(VideoFrame の YUV の取り出しのため)
  const ROI_MARGIN = 0.8, ROI_MIN_CODE = 150;
  const RELOCATE = 8;      // Worker が無いとき: 追跡中、コードを読み直すのは何フレームに1回か(帯だけ読むのは RELOCATE フレーム続けて、その次の1回はコードから読み直す)
  const RELOCATE_BG = 3;   // Worker があるとき: 帯をこのフレーム数読んだら、Worker が空いていれば裏で読み直す
  const even = (v) => Math.round(v / 2) * 2;
  function roiTrack(code, rect, sc, a, vw, vh) {
    const vc = SPZoom.toVideo(code.corners, rect, sc);
    const m = SPZoom.measure(vc, vw, vh);
    const cxv = m.ux * vw, cyv = m.uy * vh, half = m.size / 2 + m.size * ROI_MARGIN;
    const x0 = Math.max(0, even(cxv - half)), y0 = Math.max(0, even(cyv - half));
    const x1 = Math.min(vw, even(cxv + half)), y1 = Math.min(vh, even(cyv + half));
    const roi = { sx: x0, sy: y0, sw: x1 - x0, sh: y1 - y0 };
    // 切り出しが元の探索範囲より大きくなるなら、元のまま(縮小して読んでいる大きな切り出しを小さくする意味がない)
    if (roi.sw * roi.sh >= rect.sw * rect.sh) return { corners: code.corners, rect, sc, a, lastK: null, age: 0 };
    const k = Math.min(SPZoom.UP_MAX, Math.max(1, ROI_MIN_CODE / m.size));   // 等倍で読む。コードが小さいときだけ拡大(ROI_MIN_CODE px になるまで)
    return { corners: vc.map((q) => ({ x: (q.x - roi.sx) * k, y: (q.y - roi.sy) * k })), rect: roi, sc: k, a, lastK: null, age: 0 };
  }

  // 裏での読み直し(Worker)の結果。追跡中の track がそのままなら位置と基準を更新する(読めなければ追跡をやめて探し直す)
  let relocFound = null;
  function relocated(t, g, sc, vw, vh, m) {
    if (track !== t) return;
    pfBg.push(m.ms); if (pfBg.length > PERF_N) pfBg.shift();
    const code = m.res, a = code && SPGray.decode(code.text);
    if (!a) { track = null; return; }
    relocFound = SPZoom.measure(SPZoom.toVideo(code.corners, g.rect, sc), vw, vh);
    const n = roiTrack(code, g.rect, sc, a, vw, vh);
    n.lastK = t.lastK; track = n;
  }

  async function processFrame(cap, meta) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw) return;
    const t1 = performance.now();
    pf = { draw: 0, pix: 0, dec: 0, strip: 0, w: 0, wk: 0 };
    // 撮影時刻 cap のフレームを確実に読むため、フレームは await より前につかむ(VideoFrame を作るか drawImage する)
    const vf = openFrame(vw, vh);
    // 解析が遅れて、つかんだフレームが撮影時刻 cap のフレームより新しくなっていたら(メディア時刻が違う)、推定には入れない
    // (cap と画像が食い違い、時刻のずれた区間になるため。従来の drawImage では見分けられなかった)
    // ただし、端末によって2つの時刻の基準が違うと全部のフレームが食い違って見えるので、直近30フレームの半分以上が一致しているときだけ捨てる
    let stale = false;
    if (vf && meta && meta.mediaTime != null && vf.timestamp != null) {
      const mis = Math.abs(vf.timestamp - meta.mediaTime * 1e6) > 1000;
      vfTs.push(mis); if (vfTs.length > 30) vfTs.shift();
      stale = mis && vfTs.length >= 10 && vfTs.filter((x) => !x).length * 2 >= vfTs.length;
    }
    // 1フレームにつき1回だけ解析する。読めなければ次のフレームはもう一方の方式で試す。
    // (以前は同じフレームで両方式を続けて試していたが、失敗したフレームだけ解析時間が倍になり、
    //  30fpsのカメラだと「QRの切り替えをまたいだ読めないフレーム」ばかりを拾い続けて抜け出せなくなることがあった)
    const rects = SPZoom.searchRects(SPZoom.crop(vw, vh, SPZoom.digital(zs), zs.cx, zs.cy));
    if (probe >= rects.length) probe = 0;
    if (probe === good) probe = (probe + 1) % rects.length;
    const ri = track ? -1 : (good >= 0 && !alt ? good : probe);
    const sc = track ? track.sc : SPZoom.scaleOf(rects[ri].sw);
    let g;
    if (vf) {
      // フレームはすぐ閉じる(持ったままだとカメラの次のフレームが詰まる端末がある)
      try { g = await grabVF(vf, track ? track.rect : rects[ri]); } catch (e) { if (++vfFails >= 3) vfOff('copyTo 失敗'); return; } finally { vf.close(); }
    } else g = grabCanvas(track ? track.rect : rects[ri], sc);
    const div = vf ? sc : 1, rect = g.rect;
    pf.w = Math.round(g.img.width * div) + 'x' + Math.round(g.img.height * div);
    let p = null, found = relocFound;
    relocFound = null;
    const bg = useWorker();
    if (track && (bg || track.age < RELOCATE)) {
      track.age++;
      const ts = performance.now();
      p = readStrip(g.img, track, div);
      pf.strip = performance.now() - ts;
      if (!p) track = null;
      else if (bg && track.age >= RELOCATE_BG && !W.busy) {
        // 裏で読み直す(このフレームの画像を Worker に渡す。メインスレッドは待たずに次のフレームへ)
        const t = track;
        postJob(jobOf(g, vf ? sc : 1, fmtHint ? [fmtHint] : null), (m) => relocated(t, g, sc, vw, vh, m));
      }
    } else {
      const td = performance.now();
      const job = jobOf(g, vf ? sc : 1);
      const code = await locate(job);
      pf.dec = performance.now() - td;
      if (job.buf !== g.img.data) g.img.data = job.buf;   // Worker から戻ってきた画像
      if (!code) {
        if (!track) { if (ri === probe) probe = (probe + 1) % rects.length; alt = good >= 0 && !alt; }
        track = null;
      } else {
        found = SPZoom.measure(SPZoom.toVideo(code.corners, rect, sc), vw, vh);
        if (ri >= 0) { good = ri; alt = false; }
        const a = SPGray.decode(code.text);
        if (a) {
          kind = code.format === 'DataMatrix' ? '独自(Data Matrix+Grayカウンタ)' : '独自(QR+Grayカウンタ)';
          // 今の画像では code.corners のまま読み、次のフレームからの追跡用に切り出しと座標を取り直す
          const first = { corners: code.corners, a, lastK: track ? track.lastK : null };
          p = g.img.data && g.img.data.byteLength ? readStrip(g.img, first, div) : null;
          track = roiTrack(code, rect, sc, a, vw, vh); track.lastK = first.lastK;
        }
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
    pf.total = performance.now() - t1; pf.ok = !!p;
    perfHist.push(pf); if (perfHist.length > PERF_N) perfHist.shift();
    decodeMsSum += pf.total; tried++;
    if (p && stale) staleN++;
    else if (p) { decoded++; est.add(cap, p); lastPayload = p; }
    const r = est.result();
    const el = (performance.now() - scanT0) / 1000;
    // 画面下のログは 0.2 秒ごとに書き換える(毎フレーム書き換えると、遅い端末ではその描画も解析の時間を食う)
    const done = r && (syncMode() === 'err' ? r.halfWidth <= syncErr() : (est.count >= 10 || (el >= 5 && est.count >= 2)));
    if (done || performance.now() - logAt >= 200) { logAt = performance.now(); log('カメラ ' + camInfo + '\n経過 ' + el.toFixed(1) + 's / 解析 ' + tried + ' フレーム(読めた ' + decoded + ')\n' +
        '切り替え検出 ' + est.count + ' 回 / 平均デコード ' + (decodeMsSum / Math.max(1, tried)).toFixed(1) + ' ms\n' +
        perfLine(el) + '\n' +
        '読んでいるQR: ' + srcLabel(est.hop, est.upErr) + '\n' +
        'ズーム ' + $('zoomVal').textContent + (zAuto() ? ' 自動' : '') + ' / 読んだ場所 ' + (track ? '追跡' : ri) + '\n' +
        'コード: ' + (kind || '-') + ' / 読み取り: ' + (lib() === 'zxing' ? 'zxing-wasm' : 'jsQR' + ($('decoder').value === 'zxing' ? '(zxing-wasm を読み込めなかったため)' : '')) +
        (stripReads ? '(カウンタ読み ' + stripReads + ' 回)' : '') + '\n' +
        (r ? '推定オフセット ' + r.offset.toFixed(1) + ' ms (±' + r.halfWidth.toFixed(1) + ' ms, ' + r.method + ' ' + r.n + '/' + r.total + ')' : '推定中…') +
        (rvfcSupported ? '' : '\n※ requestVideoFrameCallback 非対応: 誤差が大きくなります') +
        (syncMode() === 'err' && r ? '\n目標 ±' + syncErr() + ' ms まで同期を続けます' : '')); }
    // 確定の条件(タイムアウトはなく、条件を満たすまで撮影を続ける)
    //   通常: 切り替え10回以上 or 5秒経過で2回以上
    //   誤差指定: 推定の誤差(±halfWidth)が指定ms以下になったら
    if (done) finish(r);
  }

  // 内訳の1行: 取込(drawImage か VideoFrame.copyTo)/画素(getImageData)/解析(zxing・jsQR。1回あたり。Worker なら結果を待った時間)/帯(カウンタ読み)/1フレーム合計(いずれも直近60フレームの平均)
  // と、カメラのフレームのうち何割を解析できたか(残りは解析中に来たので捨てた)
  function perfSummary() {
    const h = perfHist, n = h.length || 1, avg = (k) => h.reduce((a, x) => a + x[k], 0) / n;
    const dn = h.filter((x) => x.dec > 0), sn = h.filter((x) => x.strip > 0 || (x.dec === 0 && x.total > 0));
    return { n: h.length, draw: avg('draw'), pix: avg('pix'), total: avg('total'),
      dec: dn.reduce((a, x) => a + x.dec, 0) / (dn.length || 1), decN: dn.length, wk: dn.reduce((a, x) => a + x.wk, 0) / (dn.length || 1),
      strip: sn.reduce((a, x) => a + x.strip, 0) / (sn.length || 1), stripN: sn.length,
      // フレーム全体の所要時間(取込+画素+解析): 探して読んだフレーム / 帯だけ読んだフレーム
      locateTotal: dn.reduce((a, x) => a + x.total, 0) / (dn.length || 1), stripTotal: sn.filter((x) => x.dec === 0).reduce((a, x) => a + x.total, 0) / (sn.filter((x) => x.dec === 0).length || 1),
      size: h.length ? h[h.length - 1].w : '-', camFrames, tried, decoded, firstSyncMs, stale: staleN,
      halfWidth: est && est.result() ? est.result().halfWidth : null, switches: est ? est.count : 0,
      // 取り込みの方式(VideoFrame / canvas)と、コード探しをどこでしているか。bg: 裏での読み直し(Worker)1回の平均と回数
      cap: capLabel(), worker: useWorker() ? 'Worker' : 'メインスレッド', bg: pfBg.reduce((a, x) => a + x, 0) / (pfBg.length || 1), bgN: pfBg.length };
  }
  function perfLine(el) {
    const q = perfSummary();
    return '内訳(直近' + q.n + ') 取込 ' + q.draw.toFixed(1) + ' / 画素 ' + q.pix.toFixed(1) + ' / 解析 ' + q.dec.toFixed(1) + '(' + q.decN + '回)' +
      ' / 帯 ' + q.strip.toFixed(1) + '(' + q.stripN + '回)/ 計 ' + q.total.toFixed(1) + ' ms ' + q.size + '\n' +
      '取込 ' + q.cap + ' / 探す ' + q.worker + (q.wk ? '(Worker 内 ' + q.wk.toFixed(1) + ' ms)' : '') + (q.bgN ? '(裏で読み直し ' + q.bg.toFixed(1) + ' ms・' + q.bgN + '回)' : '') + (staleN ? ' / 遅れて捨てた ' + staleN : '') + '\n' +
      'カメラ ' + (camFrames / Math.max(0.1, el)).toFixed(0) + ' fps のうち解析 ' + (tried / Math.max(0.1, el)).toFixed(0) + ' fps・読めた ' + (decoded / Math.max(0.1, el)).toFixed(0) + ' fps';
  }

  function finish(r) {
    scanning = false; stopCamera(); firstSyncMs = performance.now() - scanT0;
    // 段数: マスターのQRで同期したら1段目、k段目のスマホのQRで同期したら k+1 段目。
    // 誤差は段ごとに積み重なるので、自分の推定誤差に中継元の累積誤差を足したものを「累積誤差」とする
    sync = { offset: r.offset, halfWidth: r.halfWidth, startMs: est.startMs, loop: est.loop,
             hop: est.hop + 1, total: r.halfWidth + est.upErr };
    $('again').hidden = false; $('relayBox').hidden = false; $('clock').hidden = false; $('vbox').hidden = true; $('zoomRow').hidden = true; $('demoBox').hidden = false; $('goBox').hidden = false;
    requestAnimationFrame(tick);
  }

  function tick(ts) {
    if (!sync) return;
    const now = showNow();
    // 音のStop合図で決まった時刻になったら、ショーを止めて Go待ちに戻る
    if (sync.stopAt && now >= sync.stopAt) { sync.startMs = 0; sync.stopAt = null; window.SPDemo && SPDemo.reset(); }
    // 同期後のショー時刻(マスター画面の「ショー時刻」と同じ値になるはず)
    $('clockVal').textContent = SP.tc(now);
    const q = '±' + sync.total.toFixed(0) + 'ms・' + hopLabel(sync.hop);
    if (!sync.startMs) { status('同期済み(' + q + ')/ Go合図待ち' + (window.SPPhoneGo && SPPhoneGo.listening() ? '(マイクで聞いています)' : '')); requestAnimationFrame(tick); return; }
    const el = now - sync.startMs;
    if (el < 0) {
      status('同期済み(' + q + ')\n開始まで ' + (-el / 1000).toFixed(1) + ' 秒');
    } else if (el < SPFx.showLen(sync.loop)) {
      const song = window.SPFx && SPFx.song();
      status('ショー中(' + SP.tc(el) + (song ? ' / ' + song.name + ' ' + SP.tc(song.show.durMs, 0) + ')' : sync.loop ? ' / 無限ループ)' : ' / ' + SP.tc(SPFx.SHOW_MS, 0) + ')'));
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
    halfWidth: () => (sync ? sync.halfWidth : 0),
    // 音のGo合図(js/phone-go.js)で受け取ったショー開始T を反映する。同期前なら何もしない(false)
    setStart: (at) => { if (!sync) return false; sync.startMs = at; sync.stopAt = null; return true; },
    // 音のStop合図: ショー時刻 at でショーを止めて Go待ちに戻る
    setStop: (at) => { if (!sync || !sync.startMs) return false; sync.stopAt = at; return true; }, perf: perfSummary, totalErr: () => (sync ? sync.total : 0), hop: () => (sync ? sync.hop : 0), hopLabel, keepAwake };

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
