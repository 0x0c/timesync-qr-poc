/* クラウドの合図(スマホ側): 中継から届いた開始・停止の時刻を同期結果に反映する(通信は js/cloud.js)。URL に部屋の指定があるときだけ動く。 */
(function () {
  if (!SPCloud.enabled) return;
  const api = window.SPPhone;
  let last = '';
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
    onInfo: show
  });
  function show() {
    const el = document.getElementById('cloudInfo');
    if (!net) return;
    const rtt = net.rtt();
    el.textContent = 'クラウド: ' + (net.isOpen() ? '接続中' + (rtt == null ? '' : '(往復 ' + rtt.toFixed(0) + ' ms)') : 'つないでいます…') +
      (net.mismatch() ? ' / マスターと時計が合いません。「再同期」してください' : last ? ' / ' + last : '');
  }
  window.SPPhoneCloud = net;
})();
