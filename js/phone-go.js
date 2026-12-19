/* 音のGo合図(スマホ側): マイクで聞き、マスターが送ったショー開始T を同期結果に反映する(送受信の中身は js/gosound.js)。
 * T は QR で合わせた自分の時計で数えるので、音の到着・復号の遅れ(1.5秒前後)はずれにならない。
 * 同じ合図(id)は2回目以降を無視する。違う合図(マスターでもう一度 Go を押した)なら T を置き換える。 */
(function () {
  const $ = (id) => document.getElementById(id);
  let rx = null, starting = false, got = 0;

  const info = (s) => { $('goInfo').textContent = s; };
  const label = () => { $('goListen').textContent = rx ? 'マイクを止める' : 'マイクでGo合図を待つ'; };

  function onMsg(m) {
    const api = window.SPPhone;
    if (!api || !api.setStart(m.at)) { info('Go合図を受け取りましたが、まだ同期していません'); return; }
    got++;
    const now = api.showNow(), rem = (m.at - now) / 1000;
    info('Go合図を受信: T = ' + SP.tc(m.at) + (rem > 0 ? '(あと ' + rem.toFixed(1) + ' 秒)' : '(' + (-rem).toFixed(1) + ' 秒前に開始済み。途中から合流)'));
    if (window.SPDemo) SPDemo.reset();   // ショー画面をタップで閉じていても、新しい T では自動で開く
    if ($('goStopMic').checked) stop();
  }

  async function start() {
    if (rx || starting) return;
    starting = true; info('マイクを準備しています…');
    try {
      rx = await SPGo.listen(onMsg, (v) => { $('goLevel').value = v; });
      info('Go合図を待っています(' + (rx.rate / 1000).toFixed(1) + ' kHz' + (rx.label ? '・' + rx.label : '') + ')');
      window.SPPhone && SPPhone.keepAwake();
    } catch (e) {
      rx = null;
      info('マイクを使えません: ' + (e.name === 'NotAllowedError' ? 'マイクの使用が許可されていません' : e.message || e) + '(「再同期」でQRを読めば T を受け取れます)');
    }
    starting = false; label();
  }
  function stop() { if (rx) rx.stop(); rx = null; $('goLevel').value = 0; label(); }

  $('goListen').onclick = () => (rx ? stop() : start());
  label();
  window.SPPhoneGo = { listening: () => !!rx, start, stop, received: () => got };
})();
