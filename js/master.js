/* マスター画面: ショー時刻を符号化したコードを高速に切り替えて表示する
 * 方式は「コード」で選ぶ(既定は独自(Data Matrix土台)。描画は js/codegen.js で中継QRと共通。スマホは読んだ中身で自動判別する) */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('qr');
  let t0 = null;           // ショー時刻 0 の performance.now 基準
  let startMs = 0;         // ショー開始時刻T(ショー時刻ms)。「QR表示開始」で決まる
  let started = false;     // 「QR表示開始」を押したか
  let qrOn = true;
  // ショーの長さ: 30秒 / 無限ループ。QRに載せるので、切り替えはこれから同期する端末に伝わる
  const loop = () => $('showLen').value === 'loop';
  let showNow = 0;
  let stopAt = null;       // 音のStopで止めるショー時刻(過ぎたら T を未設定に戻す = Go待ち)

  const code = SPCode.create(cv);   // 同期用コードの描画(js/codegen.js。方式ごとの切り替え予定もここで持つ)
  const method = () => $('codeType').value;
  // 方式・切り替え回数・ショー開始Tを変えたら、それぞれの予定を作り直す
  const resetSchedules = () => code.reset();

  function frame(ts) {
    if (t0 === null) t0 = ts;
    showNow = ts - t0;
    code.tick(ts);
    if (stopAt !== null && showNow >= stopAt) { startMs = 0; stopAt = null; }
    // 曲の演出: 曲が終わったら Go待ちに戻る(次の曲を待つ)。T が無くなったら(Stop など)曲の演出をやめる
    if (SPFx.song() && (!startMs || showNow - startMs >= SPFx.showLen(false))) { if (startMs) { startMs = 0; stopAt = null; } SPFx.setSong(null); }
    const interval = 1000 / Math.max(5, +$('fps').value || 15);
    if (started) {
      // QR表示開始後: 演出の画面(js/master-demo.js)。T前は開始までのカウント、T から30秒間デモ映像
      document.body.classList.add('demo');
      SPMasterDemo.draw(showNow, startMs, loop());
      cv.style.display = qrOn ? '' : 'none';
      if (qrOn) code.frame(ts, showNow, interval, method(), { startMs, loop: loop() });
    }
    $('clock').textContent = 'ショー時刻: ' + SP.tc(showNow) + (SPCode.usesZX(method()) && code.error() ? '\nData Matrix を作れません: ' + code.error() : '');
    if (started && !startMs) $('tinfo').innerHTML = music() ? '<small>曲待ち</small>' : '<small>Go待ち</small>';
    if (startMs) {
      const rem = (startMs - showNow) / 1000;
      $('tinfo').innerHTML = '<small>ショー開始 T = ' + SP.tc(startMs) + ' (' + (rem > 0 ? 'あと ' + rem.toFixed(1) + ' s' : -rem * 1000 < SPFx.showLen(loop()) ? (loop() ? 'ショー中・無限ループ' : 'ショー中') : '終了') + ')</small>';
    }
    requestAnimationFrame(frame);
  }

  // QR表示開始: QRを出し始め、指定秒後(既定5秒)をショー開始Tにする。もう一度押すとTを決め直す
  // ページを開いた時点で一度自動で開始する(既定が無限ループなので、そのまま流しっぱなしにできる)
  // 開始方法が「音で開始」なら T は決めずに(0 = 未設定)Goを待つ。keepUi: 設定パネルを開いたままにする(開始方法の切り替え)
  function start(keepUi) {
    startMs = hold() ? 0 : Math.round(showNow + (+$('sec').value || 5) * 1000); stopAt = null;
    started = true; qrOn = true; resetSchedules(); $('toggle').textContent = 'QRを隠す';
    $('idle').hidden = true; $('setT').textContent = 'QR表示をやり直す';
    if (!keepUi) minimize(true);
  }
  $('setT').onclick = () => { start(); SPMasterDemo.unlockAudio(); };

  /* ---------- 音の合図(js/gosound.js) ----------
   * Go: ショー時刻のちょうど1秒刻み e にGoのチャイムを鳴らし(押してから最大1秒待つ)、T = e + 5秒。T はすぐQRにも載る。
   * Stop: 同じく e にStopのチャイムを鳴らし、e + 3秒 でショーを止めて Go待ちに戻る。
   * スマホは聞こえた時刻を1秒刻みに丸めて e を求め、QRで合わせた自分の時計で数えるので、音の到着の遅れはそろい具合に影響しない。 */
  // 開始方法: sound = 音で開始(既定。T を決めずに待ち、Goボタンで音を鳴らして開始。自動では始まらない)
  //           time = 時間指定(指定秒後に自動で開始)。次回のために保存
  //           cloud = クラウドで開始(T を決めずに待ち、Goボタンで n 秒後の T を中継に送る。js/cloud.js。部屋の指定つきのURLで開いたときだけ選べる)
  //           music = 曲で開始(T を決めずに待ち、スマホが会場の曲の冒頭を聞き分けて開始。js/musiccue.js)
  const hold = () => $('startMode').value !== 'time';
  const music = () => $('startMode').value === 'music';
  const cloud = () => $('startMode').value === 'cloud';
  if (!SPCloud.isMaster) $('startMode').querySelector('[value=cloud]').remove();
  $('startMode').value = SPCloud.isMaster ? 'cloud' : ({ time: 'time', music: 'music' })[localStorage.getItem('startMode')] || 'sound';
  const cloudSec = () => Math.min(60, Math.max(1, +$('cloudSec').value || 10));   // 予告は1分以内(中継も1分より先は断る)
  const showMin = () => {
    $('goMin').textContent = cloud() ? 'Go(' + cloudSec() + '秒後)' : 'Go(音)';
    $('stopMin').textContent = cloud() ? 'Stop' : 'Stop(音)';
  };
  const showHold = () => { document.body.classList.toggle('hold', hold()); document.body.classList.toggle('music', music()); document.body.classList.toggle('cloud', cloud()); showMin(); };
  $('startMode').onchange = () => { localStorage.setItem('startMode', $('startMode').value); showHold(); start(true); };   // 切り替えたらその方法でやり直す
  showHold();
  $('goVol').value = localStorage.getItem('goVol') || 70;
  // 最初の操作(クリック・キー)で音声を準備しておく(Safari / iOS は操作の中で準備しないと鳴らないことがある)
  ['pointerdown', 'keydown'].forEach((t) => addEventListener(t, () => { if (hold() && !cloud()) SPGo.prime(); }, { capture: true }));
  $('goVol').onchange = () => localStorage.setItem('goVol', $('goVol').value);
  let lastCue = null;
  function cue(kind) {
    if (!hold() || cloud() || t0 === null) return;   // 音で鳴らすのは「音で開始」のときだけ
    if (kind === 'stop' && !startMs) return;   // 止めるショーがない
    const now = performance.now() - t0, pl = SPGo.plan(kind, now);
    if (kind === 'go') { startMs = pl.at; stopAt = null; SPFx.setSong(null); } else stopAt = pl.at;
    if (!started) { started = true; qrOn = true; $('idle').hidden = true; }   // 切り替えの予定はそのまま(同期中のスマホを邪魔しない)
    SPMasterDemo.unlockAudio();
    const name = kind === 'go' ? 'Go' : 'Stop';
    const head = name + ': ' + SP.tc(pl.e) + ' にチャイム → ' + SP.tc(pl.at) + (kind === 'go' ? ' に開始' : ' に停止');
    $('goInfo').innerHTML = '<small>' + head + '</small>';
    SPGo.play(kind, pl.e - now, +$('goVol').value || 70).then((r) => {
      $('goInfo').innerHTML = '<small>' + head + '(音声 ' + r.state + (r.late ? '・遅れて鳴らしました' : '') + ')</small>';
    }).catch((e) => {
      $('goInfo').innerHTML = '<small style="color:#f88">' + head + ' — 音を出せません: ' + (e.message || e) + (kind === 'go' ? '(QRには T が載っています)' : '') + '</small>';
      minimize(false);   // 最小化中でも知らせる
    });
    lastCue = { kind, e: pl.e, at: pl.at };
  }
  /* ---------- クラウドで開始(js/cloud.js、中継は cloud/) ----------
   * Go: 今から n 秒後のショー時刻を T として中継に送る。マスター自身も、中継から返ってきた合図で T を決める(スマホと同じ値になる)。
   * Stop: 1秒後のショー時刻で止めて Go待ちに戻る。中継につながっていないスマホには、つながり直したときに届く */
  const STOP_LEAD_MS = 1000;
  let net = null, cloudMsg = '';
  const cloudErr = (s) => { cloudMsg = s; showCloud(); };
  function cloudCue(kind) {
    if (kind === 'stop' && !startMs) return;
    if (!net.ready() || !net.cue(kind, kind === 'start' ? cloudSec() * 1000 : STOP_LEAD_MS)) { cloudErr('中継につながっていないので送れません'); return; }
    SPMasterDemo.unlockAudio();
  }
  function showCloud() {
    if (!net) return;
    const rtt = net.rtt();
    $('cloudInfo').textContent = (net.isOpen() ? '接続中' + (rtt == null ? '' : '(往復 ' + rtt.toFixed(0) + ' ms)') : '中継につないでいます…') + (cloudMsg ? '\n' + cloudMsg : '');
  }
  // つながっているスマホの一覧。切れた端末も、このページを開いている間は「切断」として残す(id で見分ける)
  const LOST_MS = 25000;   // スマホは10秒ごとに通信する。これだけ途絶えたら応答なし
  const devs = new Map();
  function setDevices(list) {
    const now = performance.now();
    devs.forEach((d) => { d.on = false; });
    list.forEach((d) => { const p = devs.get(d.id); if (!p || !p.on || d.ago < now - p.heard) devs.set(d.id, { ...d, on: true, heard: now - d.ago }); });
    showDevices();
  }
  const alive = (d) => net.isOpen() && d.on && performance.now() - d.heard < LOST_MS;
  function devState(d) {
    if (!alive(d)) return ['off', d.on ? '応答なし' : '切断'];
    if (d.hidden) return ['bad', '画面が閉じている'];
    if (!d.sync) return ['wait', '未同期'];
    if (d.mismatch) return ['bad', '要再同期'];
    if (startMs && d.start !== startMs) return ['bad', '合図 未受信'];
    if (startMs) return ['ok', performance.now() - t0 < startMs ? '合図 受信済み' : 'ショー中'];
    return ['ok', '準備OK'];
  }
  let devText = '';
  function showDevices() {
    const all = [...devs.values()], rows = all.map((d) => { const s = devState(d); return [s[0], d.name || '(名前なし)', s[1], d.sync ? '±' + d.err + ' ms' : '-', d.rtt == null ? '-' : '往復 ' + d.rtt + ' ms']; });
    const text = JSON.stringify(rows);
    if (text === devText) return;
    devText = text;
    $('devSum').textContent = 'スマホ ' + all.filter(alive).length + '台(同期済み ' + all.filter((d) => alive(d) && d.sync && !d.mismatch).length + '台)';
    $('devList').firstElementChild.replaceChildren(...rows.map(([cls, ...cells]) => {
      const tr = document.createElement('tr');
      cells.forEach((c, i) => { const td = tr.insertCell(); td.textContent = c; if (i === 1 || cls === 'off') td.className = cls; });
      return tr;
    }));
  }
  if (SPCloud.isMaster) {
    net = SPCloud.connect({
      showNow: () => (t0 === null ? null : performance.now() - t0),
      onCue(c) {
        if (!cloud()) return;
        if (c.kind === 'start') { startMs = c.show; stopAt = null; SPFx.setSong(null); } else if (startMs) stopAt = c.show;
        cloudMsg = SP.tc(c.show) + (c.kind === 'start' ? ' に開始' : ' に停止');
      },
      onMismatch: () => net.clear(),   // マスターを開き直す前の合図が残っていたら消す
      onError: (e) => cloudErr('中継に断られました(' + e + ')'),
      onDevices: setDevices,
      onInfo: () => { showCloud(); showDevices(); }
    });
    $('cloudSec').value = localStorage.getItem('cloudSec') || 10;
    $('cloudSec').onchange = () => { $('cloudSec').value = cloudSec(); localStorage.setItem('cloudSec', cloudSec()); showMin(); };
    showMin();
    const joinUrl = new URL('phone.html' + SPCloud.audHash, location.href).href;
    $('phoneLink').href = joinUrl;
    $('joinBtn').onclick = () => {
      const c = $('joinQr');
      SPQR.draw(c, joinUrl);
      c.style.width = c.style.height = 'min(80vw,80vh)';
      $('joinBox').hidden = false;
    };
    $('joinBox').onclick = () => { $('joinBox').hidden = true; };
  }
  const go = () => (cloud() ? cloudCue('start') : cue('go'));
  const stop = () => (cloud() ? cloudCue('stop') : cue('stop'));

  /* ---------- 曲で開始(js/musiccue.js、曲データは music/) ----------
   * テスト曲: 選んだテスト曲を、押してから約1.5秒後に鳴り始めるように鳴らし、その鳴り始め + オフセットを T として QR に載せる。
   * マイクで曲を聞く: マスターも曲の冒頭を聞き分け、T が決まっていなければ鳴り始め + オフセットを T にする(QR に載り、あとから同期するスマホに届く)
   * どちらも、その曲の演出(js/demo-fx.js の曲の演出)で描き、曲が終わると Go待ちに戻る */
  let songs = null, mic = null, det = null, lastMusic = null;
  const minfo = (s) => { $('musicInfo').innerHTML = '<small>' + s + '</small>'; };
  SPMusic.load().then((s) => {
    songs = s;
    $('musicName').textContent = s.map((x) => x.name).join(' / ');
    s.forEach((x, i) => { const o = document.createElement('option'); o.value = i; o.textContent = x.name + (x.test ? '' : '(本番の曲は会場で流す)'); o.disabled = !x.test; $('musicPick').appendChild(o); });
    const t = s.findIndex((x) => x.test);
    if (t >= 0) { $('musicPick').value = t; setTimeout(() => s.filter((x) => x.test).forEach((x) => SPMusic.prepareTest(x.test)), 500); }   // テスト曲を先に作っておく(1曲0.5秒ほどかかる)
    else { $('musicTest').disabled = true; $('musicTest').title = 'テスト曲がありません(本番の曲は会場で流してください)'; }
  }).catch((e) => { $('musicName').textContent = '曲データを読めません(' + (e.message || e) + ')'; });
  $('musicSwitch').checked = localStorage.getItem('musicSwitch') !== '0';
  $('musicSwitch').onchange = () => localStorage.setItem('musicSwitch', $('musicSwitch').checked ? '1' : '0');
  function setMusicStart(onsetShow, how, idx) {
    const song = songs[idx];
    const cur = SPFx.song();   // ショー中は、同じ曲なら無視し、別の曲ならその曲に切り替える(スマホと同じ)
    if (startMs && (!$('musicSwitch').checked || (cur && cur.id === song.id))) { minfo(how + 'が、ショー中なので無視しました'); return; }
    startMs = Math.round(onsetShow + (song.tpl.offsetMs || 0)); stopAt = null;
    SPFx.setSong(song);
    if (!started) { started = true; qrOn = true; $('idle').hidden = true; }
    lastMusic = { how, onset: onsetShow, at: startMs, song: song.id };
    minfo(how + ': ' + song.name + 'を ' + SP.tc(startMs) + ' に開始');
  }
  $('musicTest').onclick = () => {
    if (!music() || t0 === null || !songs) return;
    const i = +$('musicPick').value, song = songs[i];
    if (!song || !song.test) return;
    SPMasterDemo.unlockAudio();
    const r = SPMusic.playTest(1500, +$('goVol').value || 70, song.test);
    setMusicStart(r.onsetAt - t0, song.name + 'を鳴らしました', i);
  };
  $('musicMic').onclick = async () => {
    if (mic) { mic.stop(); mic = null; det = null; $('musicMic').textContent = 'マイクで曲を聞く'; $('musicScore').value = 0; minfo('マイクを止めました'); return; }
    if (!songs) return;
    try {
      mic = await SPGo.listen(null, null, (x, tEnd, rate) => {
        if (!det) det = SPMusic.multiMatcher(songs.map((s) => s.tpl), rate);
        det.setExtra(!startMs);   // 曲の途中の指紋は、ショーが始まっていないときだけ
        const r = det.push(x, tEnd);
        $('musicScore').value = Math.max(0, ...det.score());
        if (r && t0 !== null && music()) setMusicStart(r.onsetMs - t0, songs[r.index].name + (r.mid ? 'を曲の途中で' : 'の冒頭を') + '検出しました(一致 ' + r.score.toFixed(2) + ')', r.index);
      });
      $('musicMic').textContent = 'マイクを止める'; minfo('曲を聞いています(' + (mic.rate / 1000).toFixed(1) + ' kHz)');
    } catch (e) { mic = null; minfo('マイクを使えません: ' + (e.message || e)); }
  };
  ['goBtn', 'goMin', 'cloudGo'].forEach((id) => { $(id).onclick = go; });
  ['stopBtn', 'stopMin', 'cloudStop'].forEach((id) => { $(id).onclick = stop; });
  // 方式(次回のために保存。既定は独自 Data Matrix土台)
  SPCode.bindSelect($('codeType'), 'codeType', resetSchedules);
  $('showLen').addEventListener('change', resetSchedules);
  // テスト用: マスターのショー時刻(ヘッドレスのテストでスマホ側と比べる)
  window.SPMaster = { showNow: () => (t0 === null ? null : performance.now() - t0), startMs: () => startMs, cloud: () => net, cue, lastCue: () => lastCue, lastMusic: () => lastMusic };
  $('toggle').onclick = () => { qrOn = !qrOn; resetSchedules(); $('toggle').textContent = qrOn ? 'QRを隠す' : 'QRを表示'; };
  $('fs').onclick = () => document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
  // UIの最小化: 開いた時点とQR表示開始で自動的に最小化(QRにかからないよう右上のボタンだけにする)。ボタンで開き直せる
  const minimize = (v) => $('ui').classList.toggle('min', v);
  $('uiMinimize').onclick = () => minimize(true);
  $('uiMin').onclick = () => minimize(false);
  // Hキー: 最小化のトグル(入力欄で文字を打っているときは無視)
  addEventListener('keydown', (e) => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.key === 'h' || e.key === 'H') minimize(!$('ui').classList.contains('min'));
    if ((e.key === 'g' || e.key === 'G') && !e.repeat) go();     // G: Go
    if ((e.key === 's' || e.key === 'S') && !e.repeat) stop();   // S: Stop
  });
  start();   // 開いた時点から QR 表示(音で開始なら Go待ち、時間指定なら T はその指定秒後)。UI は最小化した状態で始まる
  requestAnimationFrame(frame);
})();
