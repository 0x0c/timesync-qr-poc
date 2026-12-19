/* ショー画面(スマホ側): 同期後、ショー開始T になったら全画面でデモ映像(10秒の演出×3回=30秒)を流す。
 * 全端末が「T からの経過時間」だけで同じ式を描くので、並べたスマホをビデオ通話や動画で見せると同期していることが一目で分かる。
 * 位置(左から何台目か)と台数を選ぶと、光の波が端末から端末へ流れ、音も順番に鳴る。演出の中身は js/demo-fx.js */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('demoCv'), ctx = cv.getContext('2d');
  const beeper = new SPFx.Beeper();
  let on = false;
  let dismissed = false;   // ショー中にタップで閉じたら、自動では開き直さない

  const SP_ = () => window.SPPhone;
  const pos = () => +$('demoPos').value;
  const count = () => Math.max(pos(), +$('demoN').value);

  function draw() {
    if (!on) return;
    const api = SP_(), now = api && api.showNow(), T = api && api.startMs();
    if (now == null) { stop(); return; }
    const W = innerWidth, H = innerHeight, m = Math.min(W, H);
    SPFx.fitCanvas(cv, W, H);
    if (!T || now < T) {
      // T前: 全画面で開始を待つ
      ctx.fillStyle = '#0b1020'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '700 ' + Math.round(m * 0.07) + 'px system-ui,sans-serif';
      ctx.fillText(T ? 'ショー開始まで' : '曲 / Go合図を待っています', W / 2, H * 0.38);
      if (T) {
        ctx.font = '700 ' + Math.round(m * 0.22) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
        ctx.fillText(((T - now) / 1000).toFixed(1), W / 2, H * 0.52);
      }
      ctx.font = Math.round(m * 0.045) + 'px system-ui,sans-serif';
      ctx.fillText('ボタン以外をタップで閉じる', W / 2, H - m * 0.05);
    } else if (now - T >= SPFx.showLen(api.loop())) {
      stop(); return;   // 30秒で終了(無限ループ指定なら終わらない)
    } else {
      const rel = now - T;   // T からの経過ms(マスター側も同じ値で描く)
      beeper.update(rel, pos(), count());
      SPFx.drawPhone(ctx, rel, 0, 0, W, H, pos(), count(),
        '±' + api.totalErr().toFixed(0) + ' ms・' + api.hop() + '段目 ・ ボタン以外をタップで閉じる');
    }
    hud(api, now, T);
    requestAnimationFrame(draw);
  }

  // 左上の表示: マイクの入力、曲との一致、ショーの曲の種類と経過時間(10回/秒)
  let hudAt = 0;
  const mmss = (ms) => { const t = Math.max(0, ms) / 1000, m = Math.floor(t / 60); return m + ':' + (t - m * 60).toFixed(1).padStart(4, '0'); };
  function hud(api, now, T) {
    const t = performance.now(); if (t - hudAt < 100) return; hudAt = t;
    const song = SPFx.song(), M = window.SPPhoneMusic, G = window.SPPhoneGo;
    let txt;
    if (T && now >= T) {
      const rel = now - T, len = SPFx.showLen(api.loop());
      let name = 'デモ演出(Go合図)';
      if (song) {
        const secs = song.show.sections; let k = 0;
        for (let i = 0; i < secs.length; i++) if (secs[i].at <= rel) k = i;
        name = '曲 ' + song.name + (secs.length ? ' ・ 区間' + (k + 1) + '/' + secs.length + '(' + secs[k].label + ')' : '');
      }
      txt = name + '  ' + mmss(rel) + (isFinite(len) ? ' / ' + mmss(len) : '');
    } else txt = T ? '開始まで ' + ((T - now) / 1000).toFixed(1) + ' 秒' + (song ? '(曲 ' + song.name + ')' : '') : '曲 / Go合図を待っています';
    $('hudSong').textContent = txt;
    // マイク: 入力の大きさ(RMS)を dB で。-60〜0 dB をバーに
    const lv = G && G.level();
    const db = lv == null ? null : 20 * Math.log10(Math.max(1e-6, lv));
    $('hudMic').style.width = db == null ? '0' : Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
    $('hudMicV').textContent = db == null ? 'オフ' : G.stalled() ? '止まっている' : Math.round(db) + ' dB';
    // 一致: 一番近い曲の相関。白線が閾値
    const sc = M && M.score().length ? Math.max(0, ...M.score()) : 0, th = M ? M.th() : 0.62;
    const ok = M && M.ready() && M.on();
    $('hudScore').style.width = (ok ? sc * 100 : 0) + '%';
    $('hudScore').style.background = sc >= th ? '#6f6' : '#fc6';
    $('hudTh').style.left = th * 100 + '%';
    $('hudScoreV').textContent = !M || !M.ready() ? '曲データなし' : !ok ? 'オフ' : sc.toFixed(2) + ' / ' + th.toFixed(2);
  }

  // 聞き直す: 時刻の同期はそのまま、ショー(T と曲の演出)とマイクを最初の状態に戻して、次に聞こえた曲ですぐ始める
  async function resetShow() {
    const api = SP_(); if (!api) return;
    api.setStart(0);
    SPFx.setSong(null);
    if (window.SPPhoneMusic) SPPhoneMusic.reset();
    dismissed = false; open();
    if (window.SPPhoneGo) await SPPhoneGo.restart();
  }

  // 中止: 時刻の同期とマイクはそのまま、ショー(T と曲の演出)を消して待機に戻る(ショー画面も閉じる)
  function abortShow() {
    const api = SP_(); if (!api) return;
    api.setStart(0);
    SPFx.setSong(null);
    if (window.SPPhoneMusic) SPPhoneMusic.reset();
    dismissed = false; stop();
  }

  function open() {
    if (on) return;
    on = true; $('demo').hidden = false;
    SP_().keepAwake();
    requestAnimationFrame(draw);
  }
  // ボタンから開く(ユーザー操作なので全画面と音が使える)
  async function start() {
    if (!SP_() || SP_().showNow() == null) return;
    dismissed = false;
    unlockAudio();
    try { await document.documentElement.requestFullscreen(); } catch (e) { /* iOSなど未対応は無視 */ }
    open();
  }
  function stop() {
    on = false; $('demo').hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  // phone.js から毎フレーム呼ばれる: ショー中なら自動で開く
  function auto(now, T, loop) {
    if (T && now >= T && now - T < SPFx.showLen(loop) && !on && !dismissed) open();
  }
  // 音: ブラウザはユーザー操作のときにしか音を出せないので、チェックやボタンの操作で有効にする
  function unlockAudio() { if ($('demoSound').checked) beeper.enable(); else beeper.disable(); }

  // 位置・台数の選択肢(1〜12)。選んだ値は次回のために保存
  ['demoPos', 'demoN'].forEach((id, j) => {
    const sel = $(id);
    for (let i = 1; i <= 12; i++) { const o = document.createElement('option'); o.value = i; o.textContent = (j ? i + '台' : i + '台目'); sel.appendChild(o); }
    sel.value = localStorage.getItem(id) || (j ? 4 : 1);
    sel.onchange = () => localStorage.setItem(id, sel.value);
  });
  $('demoSound').checked = localStorage.getItem('demoSound') === '1';
  $('demoSound').onchange = () => { localStorage.setItem('demoSound', $('demoSound').checked ? '1' : '0'); unlockAudio(); };
  $('demoBtn').onclick = start;
  $('abortBtn').onclick = abortShow;
  $('demo').onclick = () => { dismissed = true; stop(); };

  // ショー中に位置(台目)と台数を変える。設定欄のセレクトと保存値も一緒に更新する
  function setSel(id, v) { const sel = $(id); sel.value = Math.min(12, Math.max(1, v)); localStorage.setItem(id, sel.value); }
  function showCtl() { $('demoCtlPos').textContent = pos() + '/' + count() + '台目'; }
  $('demoCtl').onclick = (e) => {
    e.stopPropagation();   // ボタン操作でショー画面が閉じないように
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.d === 'reset') { resetShow(); return; }
    if (b.dataset.d === 'abort') { abortShow(); return; }
    const d = +b.dataset.v;
    if (b.dataset.d === 'one') { setSel('demoPos', 1); showCtl(); return; }
    if (b.dataset.d === 'pos') {
      setSel('demoPos', pos() + d);
      if (pos() > +$('demoN').value) setSel('demoN', pos());   // 位置が台数を超えたら台数も増やす
    } else {
      setSel('demoN', +$('demoN').value + d);
      if (pos() > +$('demoN').value) setSel('demoPos', +$('demoN').value);   // 台数を減らしたら位置も合わせる
    }
    showCtl();
  };
  ['demoPos', 'demoN'].forEach((id) => $(id).addEventListener('change', showCtl));
  showCtl();
  window.SPDemo = { start, stop, auto, resetShow, abortShow, reset: () => { dismissed = false; stop(); } };
})();
