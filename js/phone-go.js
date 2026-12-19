/* 音の合図(スマホ側): マイクでマスターのチャイム(Go / Stop)を聞き、同期結果に反映する(チャイムと検出は js/gosound.js)。
 * 同じマイクの音を、曲の冒頭の照合(js/phone-music.js)にも渡す。
 * 聞こえた時刻を1秒刻みに丸めて、マスターが鳴らした時刻を求める。開始・停止の時刻は QR で合わせた自分の時計で数えるので、
 * 音の到着・検出の遅れはずれにならない。Go/Stop はそれぞれ2つのチャイムからなり、両方聞こえても同じ時刻になるので1回として扱う。
 * 「音の合図も聞く」(既定オン)なら、「カメラを起動して同期」「再同期」を押したときにマイクもオンにする(ユーザー操作のときでないと音を扱えない)。 */
(function () {
  const $ = (id) => document.getElementById(id);
  let rx = null, starting = false;
  const got = { go: 0, stop: 0 }, applied = {};

  const info = (s) => { $('goInfo').textContent = s; };
  const label = () => { $('goListen').textContent = rx ? 'マイクを止める' : 'マイクで合図を聞く'; };

  function onCue(c) {
    const api = window.SPPhone;
    if (!api || api.showNow() == null) { info((c.cue === 'go' ? 'Go' : 'Stop') + 'の合図が聞こえましたが、まだ同期していません'); return; }
    // onsetMs は performance.now の基準。自分のショー時刻に直して、合図が効く時刻を求める
    const heard = c.onsetMs + (api.showNow() - performance.now());
    const at = SPGo.timeFromHeard(c.cue, c.part, heard);
    if (applied[c.cue] === at) return;   // 同じ合図の2つ目のチャイム
    applied[c.cue] = at;
    got[c.cue]++;
    const rem = (at - api.showNow()) / 1000;
    const when = rem > 0 ? '(あと ' + rem.toFixed(1) + ' 秒)' : '(' + (-rem).toFixed(1) + ' 秒前)';
    if (c.cue === 'go') {
      if (window.SPFx) SPFx.setSong(null);   // チャイムの Go は従来の演出
      api.setStart(at);
      if (window.SPDemo) SPDemo.reset();   // ショー画面をタップで閉じていても、新しい T では自動で開く
      info('Goの合図を受信: ' + SP.tc(at) + ' に開始' + (rem > 0 ? when : '(' + (-rem).toFixed(1) + ' 秒前に開始済み。途中から合流)'));
    } else {
      info(api.setStop(at) ? 'Stopの合図を受信: ' + SP.tc(at) + ' に停止' + when : 'Stopの合図を受信(ショーは始まっていません)');
    }
  }

  async function start() {
    if (rx || starting) return;
    starting = true; info('マイクを準備しています…');
    try {
      rx = await SPGo.listen(onCue, (v) => { $('goLevel').value = v; }, (x, t, rate) => { if (window.SPPhoneMusic) SPPhoneMusic.feed(x, t, rate); });
      info('合図を聞いています(' + (rx.rate / 1000).toFixed(1) + ' kHz' + (rx.label ? '・' + rx.label : '') + ')');
    } catch (e) {
      rx = null;
      info('マイクを使えません: ' + (e.name === 'NotAllowedError' ? 'マイクの使用が許可されていません' : e.message || e) + '(Go は「再同期」でQRを読めば受け取れます)');
    }
    starting = false; label();
  }
  function stop() { if (rx) rx.stop(); rx = null; $('goLevel').value = 0; label(); info('マイクを止めました'); }

  $('goListen').onclick = () => (rx ? stop() : start());
  $('goAuto').checked = localStorage.getItem('goAuto') !== '0';
  $('goAuto').onchange = () => localStorage.setItem('goAuto', $('goAuto').checked ? '1' : '0');
  // 同期を始めるボタンで、マイクも一緒にオンにする(既定)
  ['start', 'again'].forEach((id) => $(id).addEventListener('click', () => { if ($('goAuto').checked) start(); }));
  label();
  window.SPPhoneGo = { listening: () => !!rx, start, stop, received: (k) => (k ? got[k] : got.go + got.stop) };
})();
