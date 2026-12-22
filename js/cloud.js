/* クラウドの合図(両ページ共通): 中継(cloud/)につないで、「ショー時刻Tに開始 / 停止」の予告を送る・受け取る。
 * 時計は QR で合わせたショー時刻のまま使うので、合図が届く早さの違いは、Tより前に届くかぎり、ずれにならない。
 * ping/pong で測る中継の時計との差は、合図が「今のマスターの時計」で書かれたものかを確かめるためだけに使う
 * (マスターを開き直すとショー時刻が0からになり、前に同期したスマホでは T の意味が変わるため)。
 * つなぐ先は、このページを配っているのと同じ Worker。部屋は URL の # の後ろに書く(cloud/mkroom.mjs が作る): #room=<部屋>&j=<参加コード>[&k=<マスターの鍵>] */
(function () {
  'use strict';
  const PING_MS = 10000, DEAD_MS = 25000;
  const CLOCK_TOL_MS = 1000;   // 合図の時計とのずれがこれを超えたら、別のマスターの合図とみなす

  const q = new URLSearchParams(location.hash.slice(1));
  const room = q.get('room') || '', j = q.get('j') || '', k = q.get('k') || '';
  const enabled = !!room && !!j;
  const audHash = enabled ? '#' + new URLSearchParams({ room, j }) : '';   // スマホに渡す分(マスターの鍵は入れない)

  /* o.showNow(): 今のショー時刻(同期前は null) / o.onCue(cue): 合図を反映する(版ごとに1回)
   * o.onMismatch(cue): 合図の時計が自分のショー時刻と合わない / o.onInfo(): 表示を更新するとき / o.onError(コード)
   * o.status(): 中継に知らせるこの端末の状態(スマホだけ) / o.onDevices(list): つながっているスマホの一覧(マスターだけ) */
  function connect(o) {
    let ws = null, tries = 0, timer = null, samples = [], heard = 0, pinged = 0, applied = 0, state = null, mismatch = false, told = '', toldAt = 0;
    const url = location.origin.replace(/^http/, 'ws') + '/r/' + encodeURIComponent(room) + '?' + new URLSearchParams(k ? { j, k } : { j });
    const isOpen = () => !!ws && ws.readyState === 1;
    const send = (m) => { if (!isOpen()) return false; ws.send(JSON.stringify(m)); return true; };
    const ping = () => { pinged = performance.now(); send({ t: 'ping', c: pinged }); };

    function drop() { if (ws) { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); ws = null; } }
    function lost() { drop(); timer = setTimeout(open, Math.min(8000, 500 * 2 ** tries++) * (0.5 + Math.random())); o.onInfo(); }
    function open() {
      clearTimeout(timer); drop();
      const w = ws = new WebSocket(url);
      samples = [];   // 画面を消していた間に端末の時計が止まることがあるので、つなぎ直したら測り直す
      heard = performance.now();
      w.onopen = () => { tries = 0; told = ''; for (let i = 0; i < 5; i++) setTimeout(() => { if (ws === w) ping(); }, i * 200); o.onInfo(); };
      w.onmessage = (e) => receive(JSON.parse(e.data));
      w.onclose = lost;
    }
    function receive(m) {
      heard = performance.now();
      if (m.t === 'pong') {
        const rtt = heard - m.c;
        samples.push({ rtt, off: m.s - (m.c + rtt / 2) });
        if (samples.length > 30) samples.shift();
      } else if (m.t === 'state') { if (!state || m.rev >= state.rev) state = m; }
      else if (m.t === 'devices') { if (o.onDevices) o.onDevices(m.list); }
      else if (m.t === 'err' && o.onError) o.onError(m.e);
      follow(); o.onInfo();
    }
    // 中継の時計 − ショー時刻(ms)。往復がいちばん短い測定を使う。まだ分からなければ null
    function relayMinusShow() {
      const now = o.showNow();
      if (now == null || samples.length < 3) return null;
      return samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off + performance.now() - now;
    }
    // まだ反映していない合図があれば反映する(同期や時計の測定が終わっていなければ、終わるまで待つ)
    function follow() {
      if (!state || state.rev <= applied) return;
      const c = state.cue;
      if (!c) { applied = state.rev; mismatch = false; return; }
      const d = relayMinusShow();
      if (d == null) return;
      mismatch = Math.abs(c.at - c.show - d) > CLOCK_TOL_MS;
      if (mismatch) { if (o.onMismatch) o.onMismatch(c); return; }
      applied = state.rev; o.onCue(c);
    }
    // 状態が変わったときだけ知らせる(多くて1秒に1回)
    function tell(now) {
      if (!o.status || !isOpen() || now - toldAt < 1000) return;
      const s = o.status(), text = JSON.stringify(s);
      if (text !== told && send({ t: 'status', ...s })) { told = text; toldAt = now; }
    }
    setInterval(() => {
      const now = performance.now();
      if (isOpen() && now - pinged > PING_MS) ping();
      if (ws && now - heard > DEAD_MS) lost();   // つながって見えても返事がない
      follow(); tell(now); o.onInfo();
    }, 500);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (!isOpen() || performance.now() - heard > PING_MS * 1.5)) open(); });
    open();

    return {
      isOpen, mismatch: () => mismatch,
      rtt: () => (samples.length ? Math.min(...samples.map((s) => s.rtt)) : null),
      ready: () => isOpen() && relayMinusShow() != null,
      // inMs 後のショー時刻に開始 / 停止する合図を送る。送れなければ false
      cue(kind, inMs) {
        const d = relayMinusShow();
        if (d == null) return false;
        const show = Math.round(o.showNow() + inMs);
        return send({ t: kind, show, at: Math.round(show + d) });
      },
      clear: () => send({ t: 'clear' })
    };
  }

  window.SPCloud = { enabled, isMaster: enabled && !!k, audHash, connect };
})();
