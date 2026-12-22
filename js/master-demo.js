/* ショーの画面(マスター側): 同期用QRを出したまま、空いた部分にスマホと同じデモ映像を出す。
 * ショー開始T からの経過時間が基準なので、同期済みのスマホと同じ場面・同じ秒針角度になる。
 * T前は開始までのカウント、T から30秒でショー終了(無限ループ指定なら終わらない)。
 * 下段には台数分のスマホの見本を並べ、各位置の端末がいま何色かを一覧で見せる。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const cv = $('fx'), ctx = cv.getContext('2d');
  const beeper = new SPFx.Beeper();

  const count = () => Math.min(12, Math.max(1, +$('demoN').value || 4));

  function roundRect(x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  const qrHidden = () => $('qr').style.display === 'none';
  const pipPos = () => Math.min(count(), Math.max(1, +$('demoPip').value || 1));

  /* レイアウト
   *   QR表示中: QRを除いた部分が演出の領域
   *   QR非表示: 画面のほとんどを演出に使い、右(縦画面なら右下)にスマホの画面を小窓で出す */
  function layout(W, H) {
    const pad = Math.min(W, H) * 0.04;
    if (!qrHidden()) {
      const q = $('qr').getBoundingClientRect();
      return { a: W >= H ? { x: q.right + pad, y: pad, w: W - q.right - pad * 2, h: H - pad * 2 }
                         : { x: pad, y: q.bottom + pad, w: W - pad * 2, h: H - q.bottom - pad * 2 } };
    }
    const lab = Math.min(W, H) * 0.05;   // 小窓の見出しの高さ
    if (W >= H) {
      const ph = H - pad * 2 - lab, pw = ph / 2;
      const pip = { x: W - pad - pw, y: pad + lab, w: pw, h: ph };
      return { a: { x: pad, y: pad, w: pip.x - pad * 3, h: H - pad * 2 }, pip };
    }
    const pw = W * 0.36, ph = pw * 2;
    const pip = { x: W - pad - pw, y: H - pad - ph, w: pw, h: ph };
    return { a: { x: pad, y: pad, w: W - pad * 2, h: pip.y - lab - pad * 2 }, pip };
  }

  // T前: 開始までの残り時間
  function drawWaiting(now, startMs) {
    const W = innerWidth, H = innerHeight, n = count(), rem = (startMs - now) / 1000;
    ctx.fillStyle = '#0b1020'; ctx.fillRect(0, 0, W, H);
    const L = layout(W, H), a = L.a;
    const say = (txt, x, y, size) => { ctx.font = '700 ' + Math.round(size) + 'px system-ui,sans-serif'; ctx.fillText(txt, x, y); };
    ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (L.pip) {
      const r = L.pip; roundRect(r.x, r.y, r.w, r.h, r.w * 0.08); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(128,128,128,.8)'; ctx.stroke();
      say('待機中', r.x + r.w / 2, r.y + r.h / 2, r.w * 0.12);
    }
    if (a.w < 40 || a.h < 40) return;
    const m = Math.min(a.w, a.h);
    if (!startMs) {
      // Go待ち(T 未設定)。音のGo合図(js/gosound.js)で T が決まる
      say('Go待ち', a.x + a.w / 2, a.y + a.h * 0.4, m * 0.16);
      say(document.body.classList.contains('music') ? '曲が流れ始めたら開始' : '「' + document.getElementById('goMin').textContent + '」かGキーで開始', a.x + a.w / 2, a.y + a.h * 0.58, m * 0.06);
    } else {
      say('ショー開始まで', a.x + a.w / 2, a.y + a.h * 0.32, m * 0.09);
      ctx.font = '700 ' + Math.round(m * 0.26) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
      ctx.fillText(Math.max(0, rem).toFixed(1), a.x + a.w / 2, a.y + a.h * 0.55);
    }
    say('QRを読み取って同期してください(' + n + '台)', a.x + a.w / 2, a.y + a.h * 0.78, m * 0.05);
  }

  // ショー終了後
  function drawEnded() {
    const W = innerWidth, H = innerHeight, L = layout(W, H), a = L.a, m = Math.min(a.w, a.h);
    ctx.fillStyle = '#0b1020'; ctx.fillRect(0, 0, W, H);
    if (a.w < 40 || a.h < 40) return;
    ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.round(m * 0.12) + 'px system-ui,sans-serif';
    ctx.fillText('ショー終了', a.x + a.w / 2, a.y + a.h * 0.45);
    ctx.font = Math.round(m * 0.05) + 'px system-ui,sans-serif';
    ctx.fillText('「QR表示をやり直す」でもう一度', a.x + a.w / 2, a.y + a.h * 0.6);
  }

  // now: マスターのショー時刻, startMs: ショー開始T
  function draw(showNow, startMs, loop) {
    const W = innerWidth, H = innerHeight, n = count();
    SPFx.fitCanvas(cv, W, H);
    if (!startMs || showNow < startMs) { drawWaiting(showNow, startMs); return; }
    if (showNow - startMs >= SPFx.showLen(loop)) { drawEnded(); return; }
    const now = showNow - startMs;   // T からの経過ms。演出はこれだけで決まる(スマホ側も同じ)
    const t = SPFx.phase(now), s = SPFx.scene(t, 1, n);
    beeper.update(now, 1, n, (b) => b.key[0] !== 'w');   // 波の音はスマホ側に任せる

    // 一斉フラッシュは画面全体、それ以外は暗い背景
    ctx.fillStyle = s.part === 'flash' ? s.bg : '#0b1020'; ctx.fillRect(0, 0, W, H);
    const fg = s.part === 'flash' && s.light ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.92)';
    const L = layout(W, H), a = L.a;
    if (L.pip) drawPip(now, L.pip, n, fg);
    if (a.w < 40 || a.h < 40) return;

    // 上段: カウントダウン、または大きな秒針
    const topH = a.h * 0.58, m = Math.min(a.w, topH);
    if (s.text) SPFx.drawCountdown(ctx, s, a.x + a.w / 2, a.y + topH / 2, m * 0.42);
    else SPFx.drawSweep(ctx, now, a.x + a.w / 2, a.y + topH / 2, m * 0.36, fg);

    // T からの経過時間(ms)
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.round(Math.min(a.w / 9, a.h * 0.08)) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
    ctx.fillText(SP.tc(now, 3), a.x + a.w / 2, a.y + topH + a.h * 0.06);

    // 下段: 位置1〜Nのスマホの見本(縦長の角丸)。波や虹が端末を渡っていく様子が見える
    const rowY = a.y + topH + a.h * 0.13, rowH = a.h - (rowY - a.y);
    const gap = Math.min(16, a.w / n * 0.15);
    let pw = (a.w - gap * (n - 1)) / n, ph = pw * 1.9;
    if (ph > rowH * 0.85) { ph = rowH * 0.85; pw = ph / 1.9; }
    const x0 = a.x + (a.w - (pw * n + gap * (n - 1))) / 2;
    for (let i = 1; i <= n; i++) {
      const si = SPFx.scene(t, i, n), x = x0 + (i - 1) * (pw + gap);
      roundRect(x, rowY, pw, ph, pw * 0.14);
      ctx.fillStyle = si.bg; ctx.fill();
      if (si.paint) { ctx.save(); ctx.clip(); ctx.translate(x, rowY); si.paint(ctx, pw, ph); ctx.restore(); roundRect(x, rowY, pw, ph, pw * 0.14); }
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(128,128,128,.6)'; ctx.stroke();
      ctx.fillStyle = si.light ? 'rgba(0,0,0,.8)' : 'rgba(255,255,255,.85)';
      ctx.font = '700 ' + Math.round(pw * 0.32) + 'px system-ui,sans-serif';
      ctx.fillText(si.text || String(i), x + pw / 2, rowY + ph / 2);
    }
  }

  // 小窓: スマホ本体と同じ関数(SPFx.drawPhone)で、指定した位置のスマホの画面を描く
  function drawPip(now, r, n, fg) {
    const p = pipPos(), rad = r.w * 0.08;
    ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.font = '700 ' + Math.round(Math.min(r.w * 0.09, 22)) + 'px system-ui,sans-serif';
    ctx.fillText('スマホ ' + p + '台目の画面', r.x, r.y - 6);
    ctx.save(); roundRect(r.x, r.y, r.w, r.h, rad); ctx.clip();
    SPFx.drawPhone(ctx, now, r.x, r.y, r.w, r.h, p, n, p + ' / ' + n + ' 台目');
    ctx.restore();
    roundRect(r.x, r.y, r.w, r.h, rad); ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(128,128,128,.8)'; ctx.stroke();
  }

  // 音: ブラウザはユーザー操作のときにしか音を出せないので、ボタンやチェックの操作で有効にする
  function unlockAudio() { if ($('demoSound').checked) beeper.enable(); else beeper.disable(); }
  $('demoSound').onchange = unlockAudio;

  window.SPMasterDemo = { draw, unlockAudio };
})();
