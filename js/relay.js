/* 中継QR(スマホ側): 同期済みのスマホが、自分の時計(ショー時刻)でマスターと同じ形式の同期用QRを出す。
 * 別のスマホはマスターの代わりにこの画面を撮れば同期できる(ショー開始T・ショーの長さも引き継ぐ)。
 * QRには段数(このスマホが何段目か)と累積誤差も載せる。読んだ端末は「段数+1」段目になり、誤差は足し算で積み重なる。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('relayQr');
  const INTERVAL = 1000 / 15;   // 切り替えは平均 1/15 秒(マスターの既定と同じ)
  // 表示遅延の補正: rAF の時刻 ts に描いたQRが実際に光るのは早くても次の vsync(約1フレーム後)。
  // その分だけ先の時刻を載せる。マスターは補正していないが、中継のたびに1フレームずつ遅れが積み重なるのを防ぐため。
  // (実際の遅延は機種で1〜3フレーム。スローモーション撮影で確かめて調整する)
  const LAG_FRAMES = 1;
  let on = false, last = -1e9, gap = 0, prevTs = null, dts = [], infoAt = 0, wentFs = false;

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
    if (ts - last >= gap - 2) {
      last = ts;
      gap = INTERVAL * (0.75 + Math.random() * 0.5);   // マスターと同じく ±25% ばらつかせる
      const showAtTs = now - performance.now() + ts + frameMs() * LAG_FRAMES;
      SPQR.draw(cv, SP.encode(showAtTs, api.startMs(), api.loop(), api.hop(), api.totalErr()));
    }
    if (ts - infoAt > 200) {
      infoAt = ts;
      const T = api.startMs(), h = api.hop();
      const rem = T ? (T - now) / 1000 : null;
      $('relayInfo').innerHTML =
        '<b>このスマホは ' + api.hopLabel(h) + '(累積 ±' + api.totalErr().toFixed(0) + ' ms)</b><br>' +
        'このQRで同期した端末は <b>' + (h + 1) + '段目</b> になります<br>' +
        (rem == null ? 'ショー開始時刻は未設定' : rem > 0 ? 'ショー開始まで ' + rem.toFixed(1) + ' 秒' : 'ショー中') +
        '<br><small>画面を明るくし、相手のカメラから20cm以上離して正面に向けてください</small>';
    }
    requestAnimationFrame(frame);
  }

  async function start() {
    const api = window.SPPhone;
    if (!api || api.showNow() == null || on) return;
    on = true; last = -1e9; prevTs = null; dts = []; infoAt = 0;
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

  $('relayBtn').onclick = start;
  $('relayClose').onclick = stop;
  window.SPRelay = { start, stop };
})();
