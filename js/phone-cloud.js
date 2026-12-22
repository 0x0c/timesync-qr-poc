/* クラウドの合図(スマホ側): 中継から届いた開始・停止の時刻を同期結果に反映する(通信は js/cloud.js)。URL に部屋の指定があるときだけ動く。 */
(function () {
  if (!SPCloud.enabled) return;
  const api = window.SPPhone;
  let last = '';
  // 端末の名前: 機種 + 端末ごとの2文字。マスターの一覧とこの画面の両方に出して、どの端末か分かるようにする
  let id = localStorage.getItem('deviceId');
  if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join(''); localStorage.setItem('deviceId', id); }
  const ua = navigator.userAgent;
  let model = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : 'PC';
  if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) navigator.userAgentData.getHighEntropyValues(['model']).then((v) => { if (v.model) model = v.model; }).catch(() => {});
  const name = () => model.slice(0, 20) + '-' + id.slice(0, 2);
  const net = SPCloud.connect({
    showNow: api.showNow,
    onCue(c) {
      if (c.kind === 'start') {
        SPFx.setSong(null);
        api.setStart(c.show);
        SPDemo.reset();   // ショー画面をタップで閉じていても、新しい T では自動で開く
        const rem = (c.show - api.showNow()) / 1000;
        last = SP.tc(c.show) + ' に開始(' + (rem > 0 ? rem.toFixed(1) + ' 秒前に受信)' : '途中から合流)');
      } else if (api.setStop(c.show)) last = SP.tc(c.show) + ' に停止';
    },
    status: () => ({ id, name: name(), sync: api.showNow() != null, err: Math.ceil(api.totalErr()), hop: api.hop(), rtt: net.rtt(), start: api.startMs(), mismatch: net.mismatch(), hidden: document.visibilityState !== 'visible' }),
    onInfo: show
  });
  function show() {
    const el = document.getElementById('cloudInfo');
    if (!net) return;
    const rtt = net.rtt();
    el.textContent = 'クラウド(' + name() + '): ' + (net.isOpen() ? '接続中' + (rtt == null ? '' : '(往復 ' + rtt.toFixed(0) + ' ms)') : 'つないでいます…') +
      (net.mismatch() ? ' / マスターと時計が合いません。「再同期」してください' : last ? ' / ' + last : '');
  }
  window.SPPhoneCloud = net;
})();
