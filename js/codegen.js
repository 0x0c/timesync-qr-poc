/* 同期用コードを canvas に出す部品(マスター js/master.js と スマホの中継 js/relay.js で共通)
 * 方式(スマホは読んだ中身で自動判別する)
 *   gray : 独自(既定)。固定QR + Grayコードのカウンタ帯(js/gray.js)。露光中に切り替わったフレームでも読める
 *   qr   : QR(従来)。切り替えのたびに表示開始のショー時刻を載せる
 *   dm   : Data Matrix。中身は QR と同じ。生成(zxing-wasm)が非同期なので、次の切り替えの時刻を先に決めて作っておく
 * 使い方:
 *   const em = SPCode.create(canvas);
 *   毎フレーム(rAF)で em.frame(ts, show, interval, method, f)
 *     ts: rAF の時刻 / show: このフレームが光るときのショー時刻(ms) / interval: 切り替え間隔の平均(ms)
 *     f = { startMs, loop, hop, errMs }(hop・errMs は中継のときだけ。マスターは 0)
 *   方式・間隔・ショー開始Tなどを変えたら em.reset() */
(function () {
  const METHODS = ['gray', 'qr', 'dm'];
  const DEFAULT = 'gray';
  const LABELS = { gray: '独自(QR+Grayカウンタ)', qr: 'QR(従来)', dm: 'Data Matrix' };

  function create(cv) {
    // 画面の1フレームの長さ P(ms)の見積もり。直近2秒の rAF 時刻から「経過時間 ÷ フレーム数」で求める
    const tsHist = [];
    function framePeriod() {
      if (tsHist.length < 20) return 1000 / 60;
      const d = []; for (let i = 1; i < tsHist.length; i++) d.push(tsHist[i] - tsHist[i - 1]);
      d.sort((a, b) => a - b);
      const med = d[d.length >> 1], span = tsHist[tsHist.length - 1] - tsHist[0];
      return span / Math.max(1, Math.round(span / med));
    }

    // ---- QR(従来): 切り替え間隔を平均 interval のまま ±25% ばらつかせる ----
    // 一定間隔だとカメラのフレームと周期がかみ合い、「切り替えをまたいだ読めないフレーム」ばかりを撮り続ける時間帯ができるため
    let lastDraw = -1e9, nextGap = 0;
    function qrFrame(ts, show, interval, f) {
      if (ts - lastDraw < nextGap - 2) return;
      lastDraw = ts;
      nextGap = interval * (0.75 + Math.random() * 0.5);
      SPQR.draw(cv, SP.encode(show, f.startMs, f.loop, f.hop, f.errMs));
    }

    // ---- Data Matrix: 次の切り替えの時刻(vsync単位)を先に決め、その時刻を載せたシンボルを作っておく ----
    let dmNext = null, dmErr = '';
    function dmSchedule(show, interval, f) {
      const P = framePeriod();
      const n = { show: show + Math.max(1, Math.round(interval * (0.75 + Math.random() * 0.5) / P)) * P, sym: null };
      dmNext = n;
      SPZX.init().then(() => SPZX.dataMatrix(SP.encode(n.show, f.startMs, f.loop, f.hop, f.errMs))).then((m) => { n.sym = m; dmErr = ''; })
        .catch((e) => { dmErr = String(e.message || e); });
    }
    function dmFrame(show, interval, f) {
      if (!dmNext) { dmSchedule(show, interval, f); return; }
      const P = framePeriod();
      if (show < dmNext.show - P / 2) return;
      // 予定どおりのフレームで、シンボルが間に合っていれば表示する(遅れたフレームでは出さずに予定を立て直す)
      if (show - dmNext.show <= P / 2 && dmNext.sym) drawMatrix(dmNext.sym);
      dmSchedule(show, interval, f);
    }
    function drawMatrix(m) {
      const ctx = cv.getContext('2d'), quiet = 2, px = 12;
      const w = (m.width + quiet * 2) * px, h = (m.height + quiet * 2) * px;
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#000';
      for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.dark(x, y)) ctx.fillRect((x + quiet) * px, (y + quiet) * px, px, px);
    }

    // ---- 独自(固定QR + Grayカウンタ): 切り替えは vsync 単位。k 番目から次までのフレーム数は seed で決まる ----
    // g = { k: 次に出すカウンタ, fr: 基準 k0 から k までのフレーム数, a: 基準(固定QRに載せる), qr: 固定QR }
    let g = null;
    function grayFrame(show, interval, f) {
      const P = framePeriod();
      if (g && g.interval !== interval) g = null;
      if (!g) {
        const mean = interval / P;
        const gmin = Math.max(1, Math.round(mean * 0.75)), gmax = Math.max(gmin, Math.round(mean * 1.25));
        g = { k: 0, fr: 0, a: null, qr: null, gmin, gmax, seed: (Math.random() * 0x7fffffff) | 0, interval };
      }
      const due = g.a ? g.a.ms0 + g.fr * g.a.P : show;
      if (show < due - P / 2) return;
      // 約1秒ごと(と最初)に、予定どおり出せたフレームで基準を取り直す(P の見積もりずれが積み重ならないように)。
      // 1フレームの遅れはそのまま出す(スマホ側では外れた区間として捨てられる)。大きく遅れたら基準を取り直す
      const late = show - due > P / 2;
      if (!g.a || show - due > 2 * P || (!late && show - g.a.ms0 >= 1000)) {
        g.a = { ms0: show, k0: g.k, P, gmin: g.gmin, gmax: g.gmax, seed: g.seed, startMs: f.startMs, loop: f.loop, hop: f.hop, errMs: f.errMs };
        g.fr = 0;
        g.qr = qrcode(0, 'L'); g.qr.addData(SPGray.encode(g.a)); g.qr.make();
      }
      SPGray.draw(cv, g.qr, g.k);
      g.fr += SPGray.gap(g.seed, g.gmin, g.gmax, g.k);
      g.k = (g.k + 1) % SPGray.MOD;
    }

    return {
      // 毎フレーム呼ぶ(コードを出さないフレームでも呼ぶと、画面の1フレームの長さの見積もりが保たれる)
      tick(ts) { tsHist.push(ts); while (tsHist.length > 2 && ts - tsHist[0] > 2000) tsHist.shift(); },
      frame(ts, show, interval, method, f) {
        if (method === 'dm') dmFrame(show, interval, f);
        else if (method === 'qr') qrFrame(ts, show, interval, f);
        else grayFrame(show, interval, f);
      },
      reset() { dmNext = null; g = null; lastDraw = -1e9; },
      error: () => dmErr
    };
  }

  // <select> に方式の選択肢を入れ、localStorage(key)の値か既定(独自)を選ぶ。変えたら保存して onChange を呼ぶ
  function bindSelect(sel, key, onChange) {
    sel.innerHTML = METHODS.map((m) => '<option value="' + m + '">' + LABELS[m] + '</option>').join('');
    const saved = localStorage.getItem(key);
    sel.value = METHODS.includes(saved) ? saved : DEFAULT;
    const warm = () => { if (sel.value === 'dm') SPZX.init().catch(() => {}); };   // Data Matrix を選んだら wasm を先に読み込んでおく
    sel.onchange = () => { localStorage.setItem(key, sel.value); warm(); onChange && onChange(sel.value); };
    warm();
  }

  window.SPCode = { create, bindSelect, METHODS, DEFAULT, LABELS };
})();
