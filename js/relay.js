/* 中継QR(スマホ側): 同期済みのスマホが、自分の時計(ショー時刻)でマスターと同じ形式の同期用コードを出す。
 * 方式は「コード」で選ぶ(既定は独自(Data Matrix土台)。描画は js/codegen.js でマスターと共通)。
 * 別のスマホはマスターの代わりにこの画面を撮れば同期できる(ショー開始T・ショーの長さも引き継ぐ)。
 * 「ページのQR」に切り替えると phone.html のURLのQRを出す(まだページを開いていない人に、標準カメラで読んでもらう)。
 * QRには段数(このスマホが何段目か)と累積誤差も載せる。読んだ端末は「段数+1」段目になり、誤差は足し算で積み重なる。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('relayQr');
  const INTERVAL = 1000 / 15;   // 切り替えは平均 1/15 秒(マスターの既定と同じ)
  const code = SPCode.create(cv);
  const method = () => $('relayCode').value;
  // 表示遅延の補正: rAF の時刻 ts に描いたQRが実際に光るのは早くても次の vsync(約1フレーム後)。
  // その分だけ先の時刻を載せる。マスターは補正していないが、中継のたびに1フレームずつ遅れが積み重なるのを防ぐため。
  // (実際の遅延は機種で1〜3フレーム。スローモーション撮影で確かめて調整する)
  const LAG_FRAMES = 1;
  let mode = 'sync';   // 'sync': 同期用QR / 'url': phone.html のURLのQR
  let on = false, prevTs = null, dts = [], infoAt = 0, wentFs = false;

  const frameMs = () => {
    if (dts.length < 5) return 1000 / 60;
    const s = dts.slice().sort((a, b) => a - b);
    return s[s.length >> 1];
  };

  function frame(ts) {
    if (!on) return;
    const api = window.SPPhone, now = api && api.showNow();
    if (now == null) { stop(); return; }
    if (!$('demo').hidden) { stop(); return; }   // ショーが始まってショー画面が開いたら閉じる
    if (prevTs !== null) { const d = ts - prevTs; if (d > 4 && d < 100) { dts.push(d); if (dts.length > 60) dts.shift(); } }
    prevTs = ts;
    code.tick(ts);
    if (mode === 'sync') {
      const showAtTs = now - performance.now() + ts + frameMs() * LAG_FRAMES;
      code.frame(ts, showAtTs, INTERVAL, method(), { startMs: api.startMs(), loop: api.loop(), hop: api.hop(), errMs: api.totalErr() });
      cv.style.setProperty('--ar', cv.width / cv.height);   // 独自方式は縦長(QRの下にカウンタ帯)
    }
    if (mode === 'url') {
      if (!infoAt) {
        infoAt = ts;
        SPQR.draw(cv, pageUrl());
        cv.style.setProperty('--ar', 1);
        $('relayInfo').innerHTML = '<b>参加ページ(phone.html)のQR</b><br>スマホの標準カメラで読むとページが開きます<br>' +
          '<small>開いたら「切り替え」で同期用QRに戻し、そのページから同期してもらいます</small>';
      }
    } else if (ts - infoAt > 200) {
      infoAt = ts;
      const T = api.startMs(), h = api.hop();
      const rem = T ? (T - now) / 1000 : null;
      $('relayInfo').innerHTML =
        (SPCode.usesZX(method()) && code.error() ? '<b>Data Matrix を作れません: ' + code.error() + '</b><br>' : '') +
        '<b>このスマホは ' + api.hopLabel(h) + '(累積 ±' + api.totalErr().toFixed(0) + ' ms)</b><br>' +
        'このQRで同期した端末は <b>' + (h + 1) + '段目</b> になります<br>' +
        (rem == null ? 'ショー開始時刻は未設定' : rem > 0 ? 'ショー開始まで ' + rem.toFixed(1) + ' 秒' : 'ショー中') +
        '<br><small>画面を明るくし、相手のカメラから20cm以上離して正面に向けてください</small>';
    }
    requestAnimationFrame(frame);
  }

  // このページ(phone.html)のURL。?_r= などのクエリは付けない。# はクラウドの部屋の指定だけ付ける(js/cloud.js)
  const pageUrl = () => { const u = new URL(location.href); u.search = ''; u.hash = SPCloud.audHash; return u.href; };
  function setMode(m) {
    mode = m; code.reset(); infoAt = 0;
    $('relayMode').textContent = mode === 'sync' ? 'ページのQRに切り替え' : '同期用QRに切り替え';
  }

  async function start() {
    const api = window.SPPhone;
    if (!api || api.showNow() == null || on) return;
    on = true; prevTs = null; dts = []; setMode('sync');
    $('relay').hidden = false;
    api.keepAwake();
    wentFs = false;
    try { await document.documentElement.requestFullscreen(); wentFs = true; } catch (e) { /* iOSなど未対応は無視 */ }
    requestAnimationFrame(frame);
  }
  function stop() {
    if (!on) return;
    on = false; $('relay').hidden = true;
    if (wentFs && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  SPCode.bindSelect($('relayCode'), 'relayCodeType', () => code.reset());   // 方式(次回のために保存。既定は独自 Data Matrix土台)
  $('relayBtn').onclick = start;
  $('relayClose').onclick = stop;
  $('relayMode').onclick = () => setMode(mode === 'sync' ? 'url' : 'sync');
  window.SPRelay = { start, stop };
})();
