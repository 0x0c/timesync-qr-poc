/* 曲の冒頭で開始(スマホ側): マイクで曲の冒頭を聞き分け、曲が鳴り始めた時刻(自分のショー時刻)+ オフセットをショー開始 T にする。
 * 曲は複数(music/index.json の一覧。tools/music-build.mjs で音源から作る)。どの曲かも聞き分け、その曲の演出(js/demo-fx.js の曲の演出)で光る。
 * 照合は js/musiccue.js。マイクは「音の合図」と共用(js/phone-go.js が SPGo.listen で開き、届いた音をここの feed に渡す)。
 * 同期済みなら受け付ける。ショー中は、同じ曲なら始め直さず(曲の中の繰り返しなど)、別の曲ならその曲にすぐ切り替える(「ショー中に別の曲で切り替え」がオンのとき。既定オン)。
 * 曲が終わる(曲の長さが過ぎる)と Go待ちに戻り、次の曲を待つ。Stop の合図で止めたときも同じ。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const hits = [];   // 検出した { index, onsetMs(performance.now の基準), score }(試験用)
  let songs = null, det = null, detRate = 0, found = 0, lastT = null, lastSong = null, lastScore = [], shownAt = 0;
  const info = (s) => { $('musicInfo').textContent = s; };
  const on = () => $('musicOn').checked;

  $('musicOn').checked = localStorage.getItem('musicOn') !== '0';
  $('musicSwitch').checked = localStorage.getItem('musicSwitch') !== '0';
  $('musicSwitch').onchange = () => localStorage.setItem('musicSwitch', $('musicSwitch').checked ? '1' : '0');
  $('musicOn').onchange = () => { localStorage.setItem('musicOn', on() ? '1' : '0'); det = null; };

  SPMusic.load().then((s) => {
    songs = s;
    $('musicName').textContent = s.map((x) => x.name).join(' / ');
  }).catch((e) => { $('musicName').textContent = '曲データを読めません(' + (e.message || e) + ')'; });

  function onMatch(r) {
    const api = window.SPPhone, song = songs[r.index];
    if (!api || api.showNow() == null) { info(song.name + 'の冒頭が聞こえましたが、まだ同期していません'); return; }
    // ショー中: 同じ曲なら始め直さない(曲の中の繰り返しで誤って始め直さないため)。別の曲が聞こえたら、その曲にすぐ切り替える
    const cur = SPFx.song(), during = !!api.startMs();
    if (during && (!$('musicSwitch').checked || (cur && cur.id === song.id))) { info(song.name + 'の冒頭が聞こえました(一致 ' + r.score.toFixed(2) + ')が、ショー中なので無視しました'); return; }
    // onsetMs は performance.now の基準。自分のショー時刻に直す
    const heard = r.onsetMs + (api.showNow() - performance.now());
    const at = Math.round(heard + (song.tpl.offsetMs || 0));
    SPFx.setSong(song);
    api.setStart(at);
    if (window.SPDemo) SPDemo.reset();   // ショー画面をタップで閉じていても、新しい T では自動で開く
    found++; lastT = at; lastSong = song.id;
    const late = (api.showNow() - at) / 1000;
    info((during ? '曲が変わりました。' : '') + song.name + (r.mid ? 'の途中(' + Math.round((api.showNow() - heard) / 1000) + ' 秒あたり)' : '') + 'を検出(一致 ' + r.score.toFixed(2) + '): ' + SP.tc(at) + ' に開始' + (late > 0 ? '(' + late.toFixed(1) + ' 秒前。途中から合流)' : '(あと ' + (-late).toFixed(1) + ' 秒)'));
  }

  // マイクの音(js/phone-go.js から)。tEnd は performance.now の基準
  function feed(x, tEnd, rate) {
    if (!songs || !on()) return;
    if (!det || detRate !== rate) { det = SPMusic.multiMatcher(songs.map((s) => s.tpl), rate); detRate = rate; }
    // 曲の途中の指紋は、同期済みでショーが始まっていないときだけ照合する(曲の途中から聞いても、そこから始める)
    const api = window.SPPhone;
    if (det.setExtra) det.setExtra(!!(api && api.showNow() != null && !api.startMs()));
    const r = det.push(x, tEnd);
    lastScore = det.score();
    const now = performance.now();
    if (now - shownAt > 100) { shownAt = now; $('musicScore').value = Math.max(0, ...lastScore); }
    if (r) { hits.push(r); onMatch(r); }
  }

  // 曲が終わったら Go待ちに戻る。T が無くなったら(Stop など)曲の演出をやめる
  setInterval(() => {
    const api = window.SPPhone, song = SPFx.song();
    if (!api || !song) return;
    const T = api.startMs(), now = api.showNow();
    if (!T) { SPFx.setSong(null); return; }
    if (now != null && now - T >= SPFx.showLen(false)) {
      SPFx.setSong(null); api.setStart(0);
      info(song.name + 'が終わりました。次の曲を待っています');
    }
  }, 100);

  // ショー画面の「聞き直す」: 照合をやり直す(途中まで聞いた音を捨てる)。T と曲の演出は呼び出し側で消す
  function reset() { det = null; lastScore = []; $('musicScore').value = 0; info('曲を待っています'); }
  // 一致の閾値(曲ごとに違うので、表示用に一番低いもの)
  const th = () => (songs ? Math.min(...songs.map((s) => s.tpl.th || SPMusic.TH || 0.62)) : 0.62);

  window.SPPhoneMusic = { feed, reset, th, on, found: () => found, lastT: () => lastT, lastSong: () => lastSong, score: () => lastScore, ready: () => !!songs, hits: () => hits.slice(), songs: () => songs };
})();
