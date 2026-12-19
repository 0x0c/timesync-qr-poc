/* スマホ側のズーム(遠くのスクリーンのコードを読むため)。切り出し範囲と自動ズームの計算だけを持つ(DOM には触らない)。
 * ブラウザ(window.SPZoom)と Node(require)の両方で使えます。
 *
 * ズーム倍率 Z = 光学ズーム(カメラの zoom。対応端末だけ)× デジタルズーム d(映像の一部を切り出して読む)
 *   光学ズーム: カメラが実際に画素を増やして写すので、読める距離がそのまま倍率ぶん伸びる(本命)。
 *   デジタルズーム: 画素は増えない。読み取りは「切り出し → 最大2倍に拡大」なので、test/zoom.mjs のシミュレーションでは
 *     読める最小サイズが1割ほど小さくなる程度。主な効果は、プレビューが大きくなって狙いやすいことと、
 *     画面の端に小さく写ったコードを(中央以外も)等倍で読めること。
 *
 * 読み取りの順番(1フレームに1か所だけ読む):
 *   読めた場所があれば基本はそこを読み続け、読めなかったフレームは「読めた場所」と「探す場所(順番に1つずつ)」を交互に試す。
 *   探す場所: 切り出し全体(幅960pxまで縮小)/ 縮小されるときは幅960pxの等倍タイル(半分ずつ重ねた3×3)/ 縮小されないときは中央半分を2倍に拡大 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SPZoom = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const OUT_W = 960;      // 解析する画像の幅の上限(これより大きい切り出しは縮小する)
  const UP_MAX = 2;       // 拡大の上限(シミュレーションでは2倍と3倍でほぼ同じ。大きいほど解析が重い)
  const DIG_MAX = 4;      // デジタルズームの上限
  const FILL = 3;         // 自動ズーム: 切り出しの短辺がコードの約3倍になるまで寄る(手ぶれで外れない余裕)
  const MISS_OUT = 30;    // 自動ズーム: 続けてこのフレーム数読めなければ1段引く(QRの切り替えをまたいだフレームは読めないので余裕を持つ)

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // 映像 vw×vh のうち、中心 (cx, cy)(0〜1)・倍率 d の切り出し範囲。画面外にはみ出さないように寄せる
  function crop(vw, vh, d, cx, cy) {
    d = Math.max(1, d);
    const sw = vw / d, sh = vh / d;
    return { sx: clamp(cx * vw - sw / 2, 0, vw - sw), sy: clamp(cy * vh - sh / 2, 0, vh - sh), sw, sh };
  }
  // 切り出しを解析用の大きさにする倍率(幅 OUT_W まで縮小、小さければ UP_MAX まで拡大)
  const scaleOf = (sw) => Math.min(UP_MAX, OUT_W / sw);

  // 探す場所の一覧(映像座標の矩形)。base は crop() の結果
  function searchRects(base) {
    const out = [base];
    if (base.sw > OUT_W * 1.2) {
      // 縮小して読むと小さいコードが潰れるので、幅 OUT_W の等倍タイルでも探す。
      // タイルは縦横に半分ずつ重ねた3×3(中央から)。タイルの半分より小さいコードは、どこにあってもどれかのタイルに丸ごと入る
      const tw = OUT_W, th = base.sh * OUT_W / base.sw;
      const at = (fx, fy) => ({ sx: base.sx + (base.sw - tw) * fx, sy: base.sy + (base.sh - th) * fy, sw: tw, sh: th });
      out.push(at(0.5, 0.5));
      for (const fy of [0, 0.5, 1]) for (const fx of [0, 0.5, 1]) if (fx !== 0.5 || fy !== 0.5) out.push(at(fx, fy));
    } else {
      out.push({ sx: base.sx + base.sw / 4, sy: base.sy + base.sh / 4, sw: base.sw / 2, sh: base.sh / 2 });
    }
    return out;
  }

  // 読めたコードの4隅(解析画像の座標)を映像の座標に戻す
  function toVideo(corners, rect, sc) { return corners.map((p) => ({ x: rect.sx + p.x / sc, y: rect.sy + p.y / sc })); }
  // 4隅 → 中心(0〜1)と大きさ(映像 px。外接矩形の長辺)
  function measure(corners, vw, vh) {
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    return { ux: (x0 + x1) / 2 / vw, uy: (y0 + y1) / 2 / vh, hx: (x1 - x0) / 2 / vw, hy: (y1 - y0) / 2 / vh, size: Math.max(x1 - x0, y1 - y0) };
  }

  /* 自動ズームの次の状態。
   *   st  : { z(全体の倍率), opt(光学の倍率。1 = カメラを開いたときの画角), cx, cy(デジタル切り出しの中心) }
   *   cam : { optMin, optMax }(光学ズームの範囲。非対応なら 1, 1)
   *   code: measure() の結果(読めなかったフレームは null)、misses: 続けて読めなかったフレーム数
   * 返り値: 新しい st。光学ズームを変えるときは opt が変わる(呼び出し側がカメラに反映する) */
  function auto(st, cam, code, misses, vw, vh) {
    const n = Object.assign({}, st);
    const zMax = cam.optMax * DIG_MAX;
    if (!code) {
      if (misses < MISS_OUT || st.z <= 1.001) return n;
      // 見失った: 1段引く。光学から先に戻す(コードが画面の外に出ている可能性があるので、広く見る)
      n.z = Math.max(1, st.z / 1.6);
      n.opt = clamp(Math.min(st.opt, n.z), Math.max(1, cam.optMin), cam.optMax);
      n.cx = 0.5 + (st.cx - 0.5) * 0.5; n.cy = 0.5 + (st.cy - 0.5) * 0.5;
      return n;
    }
    // デジタルの切り出しはコードを追いかける
    n.cx = code.ux; n.cy = code.uy;
    // code.size は映像(光学ズーム後)の px なので、デジタルの倍率は含まない
    const want = clamp(st.opt * Math.min(vw, vh) / (FILL * code.size), 1, zMax);
    if (want > st.z * 0.75 && want < st.z * 1.4) return n;   // 小さな変化では動かさない(行ったり来たりしないように)
    n.z = want;
    // 光学ズームは画面の中心を軸に寄るので、コードがはみ出さない倍率までにする
    let opt = clamp(want, Math.max(1, cam.optMin), cam.optMax);
    if (opt > st.opt) {
      const r = Math.min(0.45 / (Math.abs(code.ux - 0.5) + code.hx), 0.45 / (Math.abs(code.uy - 0.5) + code.hy));
      opt = Math.max(st.opt, Math.min(opt, st.opt * r));
    }
    if (Math.abs(opt - st.opt) > 0.05) {
      const r = opt / st.opt;   // 寄った後のコードの位置
      n.cx = clamp(0.5 + (code.ux - 0.5) * r, 0, 1); n.cy = clamp(0.5 + (code.uy - 0.5) * r, 0, 1);
      n.opt = opt;
    }
    n.z = Math.min(want, n.opt * DIG_MAX);   // デジタルの上限で頭打ち(コードが端にあって光学で寄れないとき)
    return n;
  }
  // 全体の倍率 z をデジタルの倍率にする(光学で足りない分)
  const digital = (st) => clamp(st.z / st.opt, 1, DIG_MAX);

  return { OUT_W, UP_MAX, DIG_MAX, FILL, MISS_OUT, crop, scaleOf, searchRects, toVideo, measure, auto, digital };
});
