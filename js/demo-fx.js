/* デモ演出の共通部品(phone.html と master.html で共用)
 * 演出はショー時刻だけで決まるので、同期済みのスマホとマスター画面が通信なしで同じ場面を出す。 */
(function () {
  const CYCLE = 10000;
  const SHOW_MS = 30000;   // ショーの長さ: ショー開始Tから30秒(10秒の演出を3回)で終了。無限ループ指定のときは終わらない
  /* 曲の演出(曲で開始のとき): setSong(曲データ) の間は、10秒の演出の代わりに曲の演出データ(tools/music-build.mjs が解析した
   * 拍・小節頭・盛り上がり・区切り)で描き、ショーの長さは曲の長さになる。setSong(null) で元の演出に戻る */
  let song = null;
  const setSong = (s) => { song = s || null; };
  const showLen = (loop) => (song ? song.show.durMs : loop ? Infinity : SHOW_MS);
  // 並んだ時刻の配列 a で、t 以下の最後の位置(なければ -1)
  function last(a, t) { let lo = 0, hi = a.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
  /* 曲の場面: t は曲の鳴り始めからの ms(T からの経過 + オフセット)。p: 位置(1〜n), n: 台数(4台を想定した色の流れ)
   * 区間の段階(静0・中1・強2)ごとに、いくつかの見せ方から区間ごとに選ぶ(長い区間は8小節ごとに変える)。
   *   静: 呼吸(ゆっくり明暗・4台で色のグラデーション) / 星(暗い画面に瞬く点) / 潮(ゆっくりした光の帯が4台を渡る)
   *   中: 追いかけ(拍ごとに1台ずつ点く) / 交互(奇数・偶数の台が拍で入れ替わる) / メーター(拍に合わせて下から満ちる)
   *   強: 波(拍で強く光り、小節頭で光の波が1→4台へ) / 輪(拍ごとに中心から輪が広がる) / 縞(斜めの縞が流れる) / 上下(画面を上下に分けて拍で入れ替え)
   * 緩急: 盛り上がる区間の前2小節は点滅が細かくなりながら明るくなり(ため)、直前の半拍は真っ暗、入った瞬間に白く光る。
   *       曲の最後の4秒はゆっくり暗くなる。区間の色は「似た区間は同じ色」(サビの繰り返しは同じ色)
   * 戻り値の paint(ctx, W, H) は背景の上に描く模様(なければ背景だけ) */
  const PAT = [['breath', 'stars', 'tide'], ['chase', 'alt', 'meter'], ['wave', 'rings', 'stripes', 'split']];
  const hsl = (h, s, l) => 'hsl(' + Math.round(((h % 360) + 360) % 360) + ',' + Math.round(s) + '%,' + Math.round(Math.max(0, Math.min(95, l))) + '%)';
  const rnd = (k) => { const x = Math.sin(k * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  function plan(show) {
    if (show._plan) return show._plan;
    const used = {};
    show._plan = show.sections.map((q, i) => {
      // 同じ名前の区間は同じ見せ方から始め、強の区間は出てくるたびにずらす
      const list = PAT[q.level] || PAT[0], key = q.label + q.level;
      const k = used[key] = used[key] === undefined ? (q.label.charCodeAt(0) + i * (q.level === 2 ? 1 : 0)) % list.length : used[key] + (q.level === 2 ? 1 : 0);
      return list[k % list.length];
    });
    return show._plan;
  }
  function barEnergy(show) {
    if (show._barE) return show._barE;
    const v = show.energy.v, h = show.energy.hopMs, b = show.bars;
    show._barE = b.map((at, i) => {
      const i0 = Math.floor(at / h), i1 = Math.max(i0 + 1, Math.floor((b[i + 1] || show.durMs) / h));
      let sum = 0, c = 0; for (let k = i0; k < i1 && k < v.length; k++) { sum += v[k]; c++; }
      return c ? sum / c / 100 : 0;
    });
    return show._barE;
  }
  // 次に演出が切り替わるまでの ms(区間の変わり目、サビの中の見せ方の切り替え、盛り上がる前のため)。表示用
  function songNext(show, t) {
    const secs = show.sections, si = Math.max(0, last(secs.map((q) => q.at), t)), sec = secs[si], next = secs[si + 1];
    const beat = 60000 / show.bpm, bar = beat * 4, c = [];
    if (next) {
      c.push(next.at);
      if (next.level === 2 && next.level > sec.level) c.push(next.at - bar * 2, next.at - beat * 0.5);
    }
    if (sec.role === 'chorus' || (!sec.role && sec.level === 2)) {
      const every = sec.role === 'chorus' && sec.last ? 4 : 8, b0 = last(show.bars, sec.at), bi = last(show.bars, t);
      const k = b0 + every * (Math.floor((bi - b0) / every) + 1);
      if (k < show.bars.length) c.push(show.bars[k]);
    }
    if (!next) c.push(show.durMs - 4000, show.durMs);
    const f = c.filter((v) => v > t);
    return f.length ? Math.min(...f) - t : null;
  }
  function songScene(show, t, p, n) {
    if (t < 0) return { part: 'song', bg: '#0b1020' };
    const secs = show.sections, si = Math.max(0, last(secs.map((q) => q.at), t)), sec = secs[si], next = secs[si + 1];
    const bi = last(show.beats, t), beat = bi >= 1 ? show.beats[bi] - show.beats[bi - 1] : 60000 / show.bpm;
    const sinceBeat = bi >= 0 ? t - show.beats[bi] : t, u = Math.min(1, sinceBeat / beat);
    const pulse = Math.exp(-sinceBeat / Math.max(80, beat * 0.35));
    const e = (show.energy.v[Math.min(show.energy.v.length - 1, Math.max(0, Math.floor(t / show.energy.hopMs)))] || 0) / 100;
    const ba = last(show.bars, t), barAt = ba >= 0 ? show.bars[ba] : 0, sinceBar = t - barAt, bar = beat * 4;
    const kBeat = Math.max(0, Math.round(sinceBar / beat)) % 4;   // 小節の中の何拍目か(0〜3)
    const x = n > 1 ? (p - 1) / (n - 1) : 0;   // 位置 0〜1(4台なら 0, 1/3, 2/3, 1)
    const barsIn = Math.max(0, last(show.bars, t) - last(show.bars, sec.at));
    // 小節ごとの盛り上がり(小節の平均)。強い区間でも静かな小節は一段落とす(区間の中の緩急)
    const bE = barEnergy(show), be = ba >= 0 ? bE[ba] : e;
    let level = sec.level;
    const role = sec.role;   // 曲の構成(tools/structure.mjs): intro / verse(Aメロ) / pre(Bメロ) / chorus(サビ) / bridge(Cメロ) / inter(間奏) / outro
    if (!role || role === 'inter') {
      if (level === 2 && be < 0.7) level = 1;
      else if (level === 1 && be < 0.3) level = 0;
    }
    const pats = PAT[level] || PAT[0];
    let pat = level === sec.level ? plan(show)[si] : pats[(si + Math.floor(barsIn / 4)) % pats.length];
    if (level === 2 && barsIn >= 8) pat = pats[(pats.indexOf(pat) + Math.floor(barsIn / 8)) % pats.length];
    // 役割があれば役割で選ぶ: Aメロは落ち着いて、Bメロで高まり、サビで爆発(最後のサビはさらに強く・速く切り替え)
    const nth = secs.slice(0, si).filter((q) => q.role === role).length;   // 同じ役割の何回目か
    if (role === 'intro') pat = ['tide', 'stars'][nth % 2];
    else if (role === 'verse') pat = sec.level >= 1 ? ['chase', 'alt'][nth % 2] : ['breath', 'tide'][nth % 2];
    else if (role === 'pre') pat = 'build';
    else if (role === 'chorus') { const cp = PAT[2], every = sec.last ? 4 : 8; pat = cp[(nth + Math.floor(barsIn / every)) % cp.length]; }
    else if (role === 'bridge') pat = ['rings', 'tide'][nth % 2];
    else if (role === 'outro') pat = ['breath', 'stars'][nth % 2];
    const H0 = sec.hue, label = sec.label;
    const out = (bg, L, paint) => ({ part: 'song', bg, light: L > 58, section: '区間' + (si + 1) + '/' + secs.length, kind: label, paint });

    // 曲の終わり: 最後の4秒で暗くなる
    const fadeEnd = Math.max(0, Math.min(1, (show.durMs - t) / 4000));
    // 盛り上がる区間の手前: ため(2小節)→ 暗転(半拍)。入った瞬間は白く光る(drop)
    if (next && next.level === 2 && next.level > sec.level) {
      const left = next.at - t;
      if (left < beat * 0.5) return out('#000', 0);
      if (left < bar * 2) {
        const g = 1 - left / (bar * 2);                       // 0→1 で盛り上がる
        const div = g < 0.5 ? 2 : g < 0.75 ? 4 : 8;           // 8分 → 16分 → 32分 と細かく
        const ph = (sinceBeat / (beat / div)) % 1, on = ph < 0.45;
        const L = on ? 15 + 60 * g : 4 + 8 * g;
        return out(hsl(next.hue + x * 40, 90 - 70 * g, L), L);
      }
    }
    if (sec.level === 2 && t - sec.at < beat && (si === 0 || secs[si - 1].level < 2)) {
      const L = 95 - 50 * (t - sec.at) / beat;
      return out(hsl(H0, 30, L), L);
    }

    // 最後のサビ: 小節頭ごとに全台が白く光る
    if (role === 'chorus' && sec.last && kBeat === 0 && sinceBar < beat * 0.25) { const L = 92 - 30 * sinceBar / (beat * 0.25); return out(hsl(H0, 15, L), L); }
    let L = 10, bg, paint;
    switch (pat) {
      case 'build': {    // Bメロ: 区間の中でだんだん明るく、光が台を渡る速さも 1小節 → 1拍 → 半拍 と上がる。色はサビの色へ近づく
        const len = Math.max(1, sec.end - sec.at), g = Math.min(1, (t - sec.at) / len), div = g < 0.4 ? 0.25 : g < 0.75 ? 1 : 2;
        const step = beat / div, k = Math.floor((t - sec.at) / step), mine = ((k % n) + n) % n === p - 1, ph2 = ((t - sec.at) % step) / step;
        const nh = next ? next.hue : H0, hue = H0 + ((((nh - H0) % 360) + 540) % 360 - 180) * g;
        L = mine ? 12 + (30 + 40 * g) * (1 - 0.5 * ph2) : 4 + 10 * g;
        bg = hsl(hue + x * 30, 85, L); break;
      }
      case 'breath': {   // 1小節で1呼吸。4台で少しずつ遅れて、色もずれる
        const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * (sinceBar / bar - x * 0.25));
        L = (6 + 16 * w * (0.5 + e)) * fadeEnd; bg = hsl(H0 + x * 50, 75, L); break;
      }
      case 'stars': {    // 暗い画面に点が瞬く(拍ごとに入れ替わる)
        L = 5 * fadeEnd; bg = hsl(H0, 60, L);
        const seed = bi * 13 + p * 101;
        paint = (c, W, Hh) => {
          const m = Math.min(W, Hh);
          for (let i = 0; i < 14; i++) {
            const a = Math.max(0, Math.sin(Math.PI * Math.min(1, (u + rnd(seed + i * 7)) % 1))) * (0.4 + 0.6 * e) * fadeEnd;
            c.fillStyle = hsl(H0 + 40 * rnd(seed + i), 70, 50 + 40 * a); c.globalAlpha = a;
            c.beginPath(); c.arc(rnd(seed + i * 3) * W, rnd(seed + i * 5) * Hh, m * (0.01 + 0.025 * rnd(seed + i * 11)), 0, 7); c.fill();
          }
          c.globalAlpha = 1;
        };
        break;
      }
      case 'tide': {     // 光の帯が 2小節かけて 1→4台 を渡り、戻る
        const pos = 0.5 - 0.5 * Math.cos(Math.PI * ((t - sec.at) / (bar * 2) % 2)), d = Math.abs(pos - x);
        L = (5 + 24 * Math.max(0, 1 - d * 2.2) * (0.6 + 0.6 * e)) * fadeEnd; bg = hsl(H0 + 30 * pos, 70, L);
        const off = (pos - x) * 2;
        paint = (c, W, Hh) => {
          const gx = W * (0.5 + off), g = c.createLinearGradient(gx - W, 0, gx + W, 0);
          g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,' + (0.18 * fadeEnd) + ')'); g.addColorStop(1, 'rgba(255,255,255,0)');
          c.fillStyle = g; c.fillRect(0, 0, W, Hh);
        };
        break;
      }
      case 'chase': {    // 拍ごとに1台ずつ(1→4)点く。直前の台は残光
        const turn = ((bi % n) + n) % n, mine = turn === p - 1, prev = (turn + n - 1) % n === p - 1;
        L = mine ? 15 + (45 + 25 * e) * (1 - u * 0.6) : prev ? 14 * (1 - u) + 6 : 5;
        bg = hsl(H0 + x * 60, 90, L); break;
      }
      case 'alt': {      // 奇数・偶数の台が拍で入れ替わる。小節ごとに色を返す
        const mine = (bi + p) % 2 === 0;
        L = mine ? 12 + (35 + 25 * e) * pulse : 4;
        bg = hsl(H0 + (ba % 2) * 35 + x * 20, 85, L); break;
      }
      case 'meter': {    // 拍の間に下から満ちていく(高さは盛り上がりで)
        L = 6; bg = hsl(H0, 70, L);
        const lvl = Math.min(1, u * (0.6 + 0.6 * e)), col = hsl(H0 + x * 50 + kBeat * 20, 90, 35 + 25 * pulse);
        paint = (c, W, Hh) => { c.fillStyle = col; c.fillRect(0, Hh * (1 - lvl), W, Hh * lvl); };
        break;
      }
      case 'wave': {     // 拍で強く光り、小節頭で光の波が1→4台へ1拍で流れる
        L = 8 + 58 * pulse; let sat = 85;
        const head = sinceBar / beat * (n + 1) - 0.5, a = Math.max(0, 1 - Math.abs(head - (p - 1)) / 0.8);
        if (sinceBar < beat * 1.2 && a > 0) { L = Math.max(L, 30 + 55 * a); sat = 100 - 50 * a; }
        bg = hsl(H0 + x * 60, sat, L); break;
      }
      case 'rings': {    // 拍ごとに中心から輪が広がる。4台で色がずれる
        L = 8 + 14 * pulse; bg = hsl(H0 + x * 70, 80, L);
        const col = hsl(H0 + x * 70 + 180, 95, 60), r = u;
        paint = (c, W, Hh) => {
          const m = Math.hypot(W, Hh) / 2;
          for (let k = 0; k < 2; k++) {
            const rr = ((r + k * 0.5) % 1) * m;
            c.lineWidth = Math.min(W, Hh) * (0.06 + 0.08 * e) * (1 - (r + k * 0.5) % 1);
            c.strokeStyle = col; c.globalAlpha = 1 - ((r + k * 0.5) % 1);
            c.beginPath(); c.arc(W / 2, Hh / 2, rr, 0, 7); c.stroke();
          }
          c.globalAlpha = 1;
        };
        break;
      }
      case 'stripes': {  // 斜めの縞が流れる(1拍で1本ぶん。4台でつながって見えるよう位置でずらす)
        L = 10 + 20 * pulse; bg = hsl(H0, 85, L);
        const col = hsl(H0 + 40, 95, 45 + 30 * pulse), shift = (t / beat + (p - 1) * 0.37) % 1;
        paint = (c, W, Hh) => {
          const sw = Math.max(W, Hh) / 3;
          c.save(); c.fillStyle = col; c.translate(W / 2, Hh / 2); c.rotate(-Math.PI / 5);
          const R = Math.hypot(W, Hh);
          for (let k = -6; k <= 6; k++) c.fillRect((k + shift) * sw - sw * 0.25, -R, sw * 0.5, 2 * R);
          c.restore();
        };
        break;
      }
      case 'split': {    // 上下に分け、拍で入れ替え。4台で補色側へグラデーション
        L = 10 + 30 * pulse; bg = hsl(H0 + x * 90, 90, L);
        const top = kBeat % 2 === 0, col = hsl(H0 + x * 90 + 150, 95, 40 + 35 * pulse);
        paint = (c, W, Hh) => { c.fillStyle = col; c.fillRect(0, top ? 0 : Hh / 2, W, Hh / 2); };
        break;
      }
      default: L = 10; bg = hsl(H0, 80, L);
    }
    return out(bg, L, paint);
  }

  /* 演出の区間(1周期 = 10秒、ショー時刻の10秒ごとの区切りで全端末がそろう)
   *   0〜3秒: 3・2・1 のカウントダウン(毎秒ビープ)
   *   3〜5秒: 0.5秒ごとに全端末が白く光る(ビープ)
   *   5〜8秒: 光の波が位置1→N へ流れる×2(自分の番で音、位置ごとに音程が上がる)
   *   8〜10秒: 位置ごとに色相をずらした虹が流れる
   * t: 周期内の経過ms, p: 位置(1〜n), n: 台数 */
  /* 手で作った演出(キュー): show.cues = [{ at: 曲の鳴り始めからの ms, end, fx, c1, c2, rate }](at の順)。end まで(なければ次のキューまで)続き、end から次のキューまでは消灯。全台が同じ表示。
   * エディタ(editor.html)で作る。rate は拍の数(0.25 = 16分, 0.5 = 8分, 1 = 4分, 2 = 2拍, 4 = 1小節 …)
   *   solid: c1 一色 / fade: c1 → c2(キューの長さで) / pulse: rate 拍ごとに c1 で光って c2 へ消える / strobe: rate 拍ごとに c1 と c2 を点滅
   *   breath: rate 拍で c2 ↔ c1 をゆっくり往復 / rainbow: rate 拍で色相が一周 / rings: rate 拍ごとに輪が広がる(c1 の輪、c2 の背景)
   *   stripes: 斜めの縞が rate 拍で1本ぶん流れる / split: 上下に分けて rate 拍ごとに入れ替え / wipe: rate 拍ごとに c1 が下から満ちる / black: 消灯 */
  const FX = { solid: '一色', fade: 'フェード', pulse: 'パルス', strobe: '点滅', breath: '呼吸', rainbow: '虹', rings: '輪', stripes: '縞', split: '上下', wipe: 'ワイプ', black: '消灯' };
  const rgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); const v = m ? parseInt(m[1], 16) : 0; return [v >> 16 & 255, v >> 8 & 255, v & 255]; };
  const mix = (a, b, k) => { const x = rgb(a), y = rgb(b); k = Math.max(0, Math.min(1, k)); return 'rgb(' + x.map((v, i) => Math.round(v + (y[i] - v) * k)).join(',') + ')'; };
  const lum = (h) => { const [r, g, b] = rgb(h); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
  function cueAt(show, t) { const c = show.cues; let i = -1; for (let k = 0; k < c.length; k++) if (c[k].at <= t) i = k; else break; return i; }
  function cueScene(show, t) {
    const cues = show.cues, i = cueAt(show, t);
    if (i < 0) return { part: 'song', bg: '#000000' };
    const q = cues[i], end = q.end != null ? q.end : i + 1 < cues.length ? cues[i + 1].at : show.durMs, c1 = q.c1 || '#ffffff', c2 = q.c2 || '#000000';
    if (t >= end) return { part: 'song', bg: '#000000' };   // キューの終わり(end)から次のキューまでは消灯
    // 速さ rate: unit が 'bar' なら小節の数、'bpm' なら bpm で1拍ごと、それ以外は拍の数
    const meter = (show.grid && show.grid.meter) || 4, n = q.rate || 1, r = q.unit === 'bpm' ? 1 : q.unit === 'bar' ? n * meter : n;
    const beat = q.bpm > 0 ? 60000 / q.bpm : 60000 / show.bpm, per = Math.max(20, beat * r);
    // 拍の位置: 解析した拍の時刻から(テンポの揺れに合わせる)。rate が1拍未満なら拍の間を等分
    const bi = last(show.beats, t), b0 = bi >= 0 ? show.beats[bi] : 0; let bl = bi >= 0 && bi + 1 < show.beats.length ? show.beats[bi + 1] - b0 : beat;
    let ph;   // rate 拍の周期の中の位置 0〜1
    if (q.bpm > 0) { bl = 60000 / q.bpm; ph = ((t - q.at) / bl / r) % 1; }   // BPM 指定: キューの始まりから一定の間隔(曲の拍は使わない)
    else if (q.unit === 'bar' && show.bars && last(show.bars, t) >= 0) {   // 小節: 小節の頭にそろえる
      const B = show.bars, j = last(B, t), x0 = B[j], xl = j + 1 < B.length ? B[j + 1] - x0 : beat * meter, k = Math.max(0, j - Math.max(0, last(B, q.at)));
      ph = ((k % n) + (t - x0) / xl) / n; ph = ph - Math.floor(ph);
    } else if (r < 1) ph = (((t - b0) / bl) % r) / r;
    else { const qi = bi >= 0 ? last(show.beats, q.at) : 0, k = Math.max(0, bi - Math.max(0, qi)); ph = ((k % r) + (t - b0) / bl) / r; ph = ph - Math.floor(ph); }
    const out = (bg, light, paint) => ({ part: 'song', bg, light, paint });
    switch (q.fx) {
      case 'black': return out('#000000', false);
      case 'fade': return out(mix(c1, c2, (t - q.at) / Math.max(1, end - q.at)), lum(c1) > 0.6);
      case 'pulse': return out(mix(c2, c1, Math.exp(-ph * r * bl / Math.max(60, Math.min(per, beat) * 0.35))), lum(c1) > 0.6 && ph < 0.2);
      case 'strobe': return out(ph < 0.45 ? c1 : c2, ph < 0.45 && lum(c1) > 0.6);
      case 'breath': return out(mix(c2, c1, 0.5 - 0.5 * Math.cos(2 * Math.PI * ph)), false);
      case 'rainbow': return out(hsl(ph * 360, 90, 55), true);
      case 'rings': return out(c2, false, (c, W, H) => {
        const m = Math.hypot(W, H) / 2; c.strokeStyle = c1;
        for (let k = 0; k < 2; k++) { const u = (ph + k * 0.5) % 1; c.lineWidth = Math.min(W, H) * 0.12 * (1 - u); c.globalAlpha = 1 - u; c.beginPath(); c.arc(W / 2, H / 2, u * m, 0, 7); c.stroke(); }
        c.globalAlpha = 1;
      });
      case 'stripes': return out(c2, false, (c, W, H) => {
        const sw = Math.max(W, H) / 3, R = Math.hypot(W, H);
        c.save(); c.fillStyle = c1; c.translate(W / 2, H / 2); c.rotate(-Math.PI / 5);
        for (let k = -6; k <= 6; k++) c.fillRect((k + ph) * sw - sw * 0.25, -R, sw * 0.5, 2 * R);
        c.restore();
      });
      case 'split': { const k = Math.floor(((t - q.at) / per)) % 2; return out(c2, false, (c, W, H) => { c.fillStyle = c1; c.fillRect(0, k ? H / 2 : 0, W, H / 2); }); }
      case 'wipe': return out(c2, false, (c, W, H) => { c.fillStyle = c1; c.fillRect(0, H * (1 - ph), W, H * ph); });
      default: return out(c1, lum(c1) > 0.6);
    }
  }

  function scene(t, p, n) {
    // 曲の演出は全台が同じ表示(位置や台数で変えるのはデモ表示だけ)。手で作ったキューがあればそれを使う
    if (song) { const ts = t + ((song.tpl && song.tpl.offsetMs) || 0); return song.show.cues && song.show.cues.length ? cueScene(song.show, ts) : songScene(song.show, ts, 1, 1); }
    if (t < 3000) {
      const k = Math.floor(t / 1000);
      return { part: 'count', bg: '#0b1020', text: String(3 - k), ring: 1 - (t % 1000) / 1000, beep: { key: 'c' + k, at: k * 1000, freq: 880 } };
    }
    if (t < 5000) {
      const k = Math.floor((t - 3000) / 500), lit = (t - 3000) % 500 < 140;
      return { part: 'flash', bg: lit ? '#ffffff' : '#0b1020', light: lit, beep: { key: 'b' + k, at: 3000 + k * 500, freq: 1320 } };
    }
    if (t < 8000) {
      // 1.5秒で位置0.5→n+0.5 を通過する波を2回
      const u = ((t - 5000) % 1500) / 1500, round = Math.floor((t - 5000) / 1500);
      const head = 0.5 + u * n, d = Math.abs(head - p);
      const hue = Math.round((p - 1) / n * 300);
      const a = Math.max(0, 1 - d / 0.6);
      return {
        part: 'wave', bg: 'hsl(' + hue + ',95%,' + Math.round(6 + 54 * a) + '%)', light: a > 0.6,
        beep: head >= p ? { key: 'w' + round, at: 5000 + round * 1500 + (p - 0.5) / n * 1500, freq: 523.25 * Math.pow(2, (p - 1) / 6) } : null
      };
    }
    const hue = Math.floor((t - 8000) / 1000 * 360 + (p - 1) / n * 360) % 360;
    return { part: 'rainbow', bg: 'hsl(' + hue + ',90%,55%)', light: true };
  }
  const phase = (now) => (song ? now : ((now % CYCLE) + CYCLE) % CYCLE);

  /* ビープ音: 150ms 先の場面を見て、まだ予約していない音を正確な時刻に予約する(出力遅延のぶん早める) */
  class Beeper {
    constructor() { this.audio = null; this.last = null; }
    async enable() {
      try { this.audio = this.audio || new (window.AudioContext || window.webkitAudioContext)(); await this.audio.resume(); } catch (e) { this.audio = null; }
    }
    disable() { if (this.audio) this.audio.suspend(); this.audio = null; }
    // filter(beep) が false の音は鳴らさない(マスターは波の音を鳴らさない、など)
    update(now, p, n, filter) {
      const a = this.audio; if (!a) return;
      const ahead = now + 150, sa = scene(phase(ahead), p, n);
      if (!sa.beep || (filter && !filter(sa.beep))) return;
      const key = sa.beep.key + '@' + Math.floor(ahead / CYCLE);
      if (key === this.last) return;
      this.last = key;
      const atShow = Math.floor(ahead / CYCLE) * CYCLE + sa.beep.at;
      const t0 = a.currentTime + Math.max(0, (atShow - now) / 1000 - (a.outputLatency || a.baseLatency || 0));
      const o = a.createOscillator(), g = a.createGain();
      o.frequency.value = sa.beep.freq; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
      o.connect(g).connect(a.destination); o.start(t0); o.stop(t0 + 0.15);
    }
  }

  // カウントダウンの数字とリング
  function drawCountdown(ctx, s, cx, cy, R) {
    ctx.lineWidth = Math.max(6, R * 0.06); ctx.strokeStyle = 'rgba(255,255,255,.18)';
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#2ee6a8';
    ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * s.ring); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '700 ' + Math.round(R * 1.1) + 'px system-ui,sans-serif';
    ctx.fillText(s.text, cx, cy + R * 0.04);
  }

  // 秒針: 1秒で1周。並べた端末とマスターで針の角度がそろうことを見せる
  function drawSweep(ctx, now, x, y, r, color) {
    const ang = phase(now) % 1000 / 1000 * Math.PI * 2 - Math.PI / 2;
    ctx.lineWidth = Math.max(3, r * 0.05); ctx.strokeStyle = color; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = Math.max(5, r * 0.09);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(ang) * r * 0.9, y + Math.sin(ang) * r * 0.9); ctx.stroke();
  }

  /* スマホのデモ画面1枚ぶんを (x,y,W,H) に描く。スマホ本体(js/demo.js)と、
   * マスターの小窓(js/master-demo.js)で同じ関数を使うので、見た目も中身も同じになる */
  function drawPhone(ctx, now, x, y, W, H, p, n, footer) {
    const s = scene(phase(now), p, n), m = Math.min(W, H);
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, W, H); ctx.clip(); ctx.translate(x, y);
    ctx.fillStyle = s.bg; ctx.fillRect(0, 0, W, H);
    if (s.paint) s.paint(ctx, W, H);
    const fg = s.light ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.92)';
    if (s.text) drawCountdown(ctx, s, W / 2, H / 2, m * 0.38);
    drawSweep(ctx, now, W - m * 0.09 - m * 0.05, m * 0.09 + m * 0.11, m * 0.09, fg);
    if (song) {   // 曲名と区間
      ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = '600 ' + Math.round(m * 0.05) + 'px system-ui,sans-serif';
      ctx.fillText(song.name, m * 0.05, H - m * 0.36);
    }
    // 下部: ショー時刻(ms)と位置
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.font = '700 ' + Math.round(m * 0.09) + 'px ui-monospace,SFMono-Regular,Menlo,monospace';
    ctx.fillText(SP.tc(now, 3), W / 2, H - m * 0.12);
    if (footer) {
      ctx.font = Math.round(m * 0.045) + 'px system-ui,sans-serif';
      ctx.fillText(footer, W / 2, H - m * 0.05);
    }
    ctx.restore();
  }

  function fitCanvas(cv, W, H) {
    const dpr = devicePixelRatio || 1, w = Math.round(W * dpr), h = Math.round(H * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  window.SPFx = { FX, cueScene, nextChange: (rel) => { if (song) { const ts = rel + ((song.tpl && song.tpl.offsetMs) || 0), cs = song.show.cues; if (cs && cs.length) { const c = cs.flatMap((q) => (q.end != null ? [q.at, q.end] : [q.at])).filter((v) => v > ts); return c.length ? Math.min(...c) - ts : null; } return songNext(song.show, ts); } const t = ((rel % CYCLE) + CYCLE) % CYCLE; return [3000, 5000, 8000, CYCLE].find((v) => v > t) - t; }, CYCLE, SHOW_MS, showLen, setSong, song: () => song, songScene, scene, phase, Beeper, drawCountdown, drawSweep, drawPhone, fitCanvas };
})();
