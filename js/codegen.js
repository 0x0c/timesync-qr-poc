/* 同期用コードを canvas に出す部品(マスター js/master.js と スマホの中継 js/relay.js で共通)
 * 方式(スマホは読んだ中身で自動判別する)
 *   gray : 独自。固定QR + Grayコードのカウンタ帯(js/gray.js)。露光中に切り替わったフレームでも読める
 *   graydm: 独自(既定)。土台(位置合わせ用の固定コード)を Data Matrix にしたもの。カウンタ帯と中身は gray と同じ。
 *          シミュレーションでは小さく写ったとき・斜め・ピンぼけで QR 土台より読める。読む側は zxing-wasm が必要(jsQR では読めない)
 *   qr   : QR(従来)。切り替えのたびに表示開始のショー時刻を載せる
 *   dm   : Data Matrix。中身は QR と同じ。生成(zxing-wasm)が非同期なので、次の切り替えの時刻を先に決めて作っておく
 * 使い方:
 *   const em = SPCode.create(canvas);
 *   毎フレーム(rAF)で em.frame(ts, show, interval, method, f)
 *     ts: rAF の時刻 / show: このフレームが光るときのショー時刻(ms) / interval: 切り替え間隔の平均(ms)
 *     f = { startMs, loop, hop, errMs }(hop・errMs は中継のときだけ。マスターは 0)
 *   方式・間隔・ショー開始Tなどを変えたら em.reset() */
(function () {
  const METHODS = ['gray', 'graydm', 'qr', 'dm'];
  const DEFAULT = 'graydm';
  const LABELS = { gray: '独自(QR+Grayカウンタ)', graydm: '独自(Data Matrix+Grayカウンタ)', qr: 'QR(従来)', dm: 'Data Matrix' };
  const usesZX = (m) => m === 'dm' || m === 'graydm';   // 生成に zxing-wasm を使う方式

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

    // ---- 独自(固定コード + Grayカウンタ): 切り替えは vsync 単位。k 番目から次までのフレーム数は seed で決まる ----
    // 土台(位置合わせ用の固定コード)は QR(gray)か Data Matrix(graydm)。中身は基準 a(SPGray.encode)。
    // g = { k: 次に出すカウンタ, cur: 表示中の土台, pend: 作成中の土台 }。土台 = { a: 基準, fr: k0 から次の k までのフレーム数, sym, err }
    // Data Matrix は生成が非同期なので、基準を取り直したら(その時点のフレームを k0 として)新しい土台を作り始め、
    // できるまでは前の土台のまま出し続ける(前の土台の基準も、どの k に対しても正しい時刻を表すので混ぜてよい)
    let g = null;
    function grayAnchor(show, P, f, dm) {
      const a = { ms0: show, k0: g.k, P, gmin: g.gmin, gmax: g.gmax, seed: g.seed, startMs: f.startMs, loop: f.loop, hop: f.hop, errMs: f.errMs };
      const b = { a, fr: 0, sym: null, err: false };
      const text = SPGray.encode(a);
      if (!dm) { const q = qrcode(0, 'L'); q.addData(text); q.make(); b.sym = q; return b; }
      SPZX.init().then(() => SPZX.dataMatrix(text)).then((m) => {
        // SPGray.draw は qrcode.js と同じ形(getModuleCount, isDark(行, 列))で受け取る
        b.sym = { getModuleCount: () => m.width, isDark: (r, c) => m.dark(c, r) }; dmErr = '';
      }).catch((e) => { b.err = true; dmErr = String(e.message || e); });
      return b;
    }
    function grayFrame(show, interval, f, dm) {
      const P = framePeriod();
      if (g && (g.interval !== interval || g.dm !== dm)) g = null;
      if (!g) {
        const mean = interval / P;
        const gmin = Math.max(1, Math.round(mean * 0.75)), gmax = Math.max(gmin, Math.round(mean * 1.25));
        g = { k: 0, cur: null, pend: null, gmin, gmax, seed: (Math.random() * 0x7fffffff) | 0, interval, dm };
      }
      const ref = g.cur || g.pend;
      const due = ref ? ref.a.ms0 + ref.fr * ref.a.P : show;
      if (show < due - P / 2) return;
      // 約1秒ごと(と最初)に、予定どおり出せたフレームで基準を取り直す(P の見積もりずれが積み重ならないように)。
      // 1フレームの遅れはそのまま出す(スマホ側では外れた区間として捨てられる)。
      // 大きく遅れたら今の土台は捨てて基準を取り直す(Data Matrix ができるまでは描き替えない = 前の画面のまま)
      const late = show - due > P / 2;
      if (!ref || show - due > 2 * P) { g.cur = null; g.pend = grayAnchor(show, P, f, dm); }
      else if (g.pend && g.pend.err) { if (show - g.pend.a.ms0 >= 1000) g.pend = grayAnchor(show, P, f, dm); }
      else if (!g.pend && !late && show - g.cur.a.ms0 >= 1000) g.pend = grayAnchor(show, P, f, dm);
      if (g.pend && g.pend.sym) { g.cur = g.pend; g.pend = null; }
      if (g.cur) SPGray.draw(cv, g.cur.sym, g.k);
      const n = SPGray.gap(g.seed, g.gmin, g.gmax, g.k);
      if (g.cur) g.cur.fr += n;
      if (g.pend) g.pend.fr += n;
      g.k = (g.k + 1) % SPGray.MOD;
    }

    return {
      // 毎フレーム呼ぶ(コードを出さないフレームでも呼ぶと、画面の1フレームの長さの見積もりが保たれる)
      tick(ts) { tsHist.push(ts); while (tsHist.length > 2 && ts - tsHist[0] > 2000) tsHist.shift(); },
      frame(ts, show, interval, method, f) {
        if (method === 'dm') dmFrame(show, interval, f);
        else if (method === 'qr') qrFrame(ts, show, interval, f);
        else grayFrame(show, interval, f, method === 'graydm');
      },
      reset() { dmNext = null; g = null; lastDraw = -1e9; },
      error: () => dmErr
    };
  }

  // <select> に方式の選択肢を入れ、localStorage(key)の値か既定(独自 Data Matrix土台)を選ぶ。変えたら保存して onChange を呼ぶ
  function bindSelect(sel, key, onChange) {
    sel.innerHTML = METHODS.map((m) => '<option value="' + m + '">' + LABELS[m] + '</option>').join('');
    const saved = localStorage.getItem(key);
    sel.value = METHODS.includes(saved) ? saved : DEFAULT;
    const warm = () => { if (usesZX(sel.value)) SPZX.init().catch(() => {}); };   // Data Matrix を使う方式を選んだら wasm を先に読み込んでおく
    sel.onchange = () => { localStorage.setItem(key, sel.value); warm(); onChange && onChange(sel.value); };
    warm();
  }

  window.SPCode = { create, bindSelect, METHODS, DEFAULT, LABELS, usesZX };
})();
