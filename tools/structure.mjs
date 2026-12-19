/* 曲の構成の推定(Node。tools/analyze.mjs が使う): 小節ごとの特徴 → 区間 { at, end, bars, label, role, hue, energy, level }
 *   1) 小節どうしの似かた S(音名 = 和音・メロディの 65% + 音色 35%)
 *   2) 区切り: S の市松模様カーネル(前後4小節)で「前と後ろが違う所」+ 大きさの変化。4小節単位の区切り(フレーズ)を優先し、
 *      区間は 4〜16小節(長すぎる区間は途中の区切り候補で分ける)
 *   3) 同じ記号: 区間どうしを小節ごとに並べて似かたの平均(±1小節ずらしも見る)が高いものを同じ記号に
 *   4) 役割: 2回以上出てくる記号のうち一番盛り上がるものを「サビ」、サビの直前を「Bメロ」、それより前の繰り返しを「Aメロ」、
 *      最初のサビより前で繰り返さない頭を「イントロ」、最後のサビのあとを「アウトロ」、2回目のサビのあとで1回だけの区間を「Cメロ」、残りを「間奏」
 * 推定なので、曲によっては外れます(とくに Aメロ と Bメロ の境目、サビが2種類ある曲)。 */
export const ROLES = { intro: 'イントロ', verse: 'Aメロ', pre: 'Bメロ', chorus: 'サビ', bridge: 'Cメロ', inter: '間奏', outro: 'アウトロ' };
const HUE = { intro: 230, verse: 200, pre: 275, chorus: 340, bridge: 160, inter: 45, outro: 230 };

export function structure({ barStart, barChroma, barTimbre, barEnergy, durMs }) {
  const n = barStart.length;
  if (n < 4) return [{ at: 0, end: durMs, bars: n, label: 'A', role: 'verse', hue: HUE.verse, energy: 50, level: 1 }];
  // 特徴をそろえる: 音名は大きさ1、音色は次元ごとに標準化して大きさ1
  const unit = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return Float64Array.from(v, (x) => x / s); };
  const C = barChroma.map((c) => { const m = c.reduce((a, x) => a + x, 0) / 12; return unit(c.map((x) => x - m * 0.5)); });
  const D = barTimbre[0].length, mu = new Float64Array(D), sd = new Float64Array(D);
  barTimbre.forEach((f) => f.forEach((x, k) => { mu[k] += x / n; }));
  barTimbre.forEach((f) => f.forEach((x, k) => { sd[k] += (x - mu[k]) ** 2 / n; }));
  const T = barTimbre.map((f) => unit(Array.from(f, (x, k) => (x - mu[k]) / (Math.sqrt(sd[k]) || 1))));
  const dot = (a, b) => { let s = 0; for (let k = 0; k < a.length; k++) s += a[k] * b[k]; return s; };
  const S = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) S[i][j] = S[j][i] = 0.65 * dot(C[i], C[j]) + 0.35 * dot(T[i], T[j]);
  const E = barEnergy;

  // 2) 区切りの強さ(j 小節目の頭で区切る)
  const K = 4, nov = new Float64Array(n);
  for (let j = 2; j < n - 1; j++) {
    let s = 0, c = 0;
    for (let a = 1; a <= K; a++) for (let b = 1; b <= K; b++) {
      const p = j - a, q = j + b - 1, r = j - b, t = j + a - 1;
      if (p < 0 || q >= n || r < 0 || t >= n) continue;
      s += S[p][r] + S[t][q] - S[p][q] - S[t][r]; c++;
    }
    let e0 = 0, e1 = 0, c0 = 0, c1 = 0;
    for (let a = 1; a <= K; a++) { if (j - a >= 0) { e0 += E[j - a]; c0++; } if (j + a - 1 < n) { e1 += E[j + a - 1]; c1++; } }
    nov[j] = (c ? s / c : 0) + Math.abs(e1 / (c1 || 1) - e0 / (c0 || 1)) / 100;
  }
  // 4小節単位の位相(区切りの強さの和が一番大きい位相)を優先する
  let ph = 0, pv = -Infinity;
  for (let q = 0; q < 4; q++) { let s = 0; for (let j = q; j < n; j += 4) s += nov[j]; if (s > pv) { pv = s; ph = q; } }
  const score = Array.from(nov, (v, j) => v * ((j - ph) % 4 === 0 ? 1.4 : (j - ph) % 2 === 0 ? 1.0 : 0.6));
  const m = score.reduce((a, v) => a + v, 0) / n, s2 = Math.sqrt(score.reduce((a, v) => a + (v - m) ** 2, 0) / n);
  const cuts = [0];
  const cand = Array.from(score, (v, j) => ({ v, j })).filter(({ v, j }) => j >= 4 && n - j >= 4 && v > m + 0.3 * s2).sort((a, b) => b.v - a.v);
  for (const c of cand) if (cuts.every((k) => Math.abs(k - c.j) >= 4)) cuts.push(c.j);
  cuts.sort((a, b) => a - b);
  // 長すぎる区間(16小節超)は、中の一番強い候補(4小節単位)で分ける
  for (let again = true; again;) {
    again = false;
    const ends = cuts.concat([n]);
    for (let i = 0; i < cuts.length; i++) {
      const a = cuts[i], b = ends[i + 1];
      if (b - a <= 16) continue;
      let bj = -1, bv = -Infinity;
      for (let j = a + 4; j <= b - 4; j++) if ((j - ph) % 4 === 0 && score[j] > bv) { bv = score[j]; bj = j; }
      if (bj > 0) { cuts.push(bj); cuts.sort((x, y) => x - y); again = true; break; }
    }
  }
  const segs = cuts.map((a, i) => ({ a, b: i + 1 < cuts.length ? cuts[i + 1] : n }));

  // 3) 同じ記号: 小節ごとに並べた似かた(±1小節ずらし)の平均
  const simSeg = (A, B) => {
    const L = Math.min(A.b - A.a, B.b - B.a);
    let best = -1;
    for (let d = -1; d <= 1; d++) {
      let s = 0, c = 0;
      for (let k = 0; k < L; k++) { const i = A.a + k, j = B.a + k + d; if (j >= B.a && j < B.b && j < n) { s += S[i][j]; c++; } }
      if (c >= Math.max(2, L - 1)) best = Math.max(best, s / c);
    }
    return best;
  };
  const pairs = [];
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) pairs.push(simSeg(segs[i], segs[j]));
  const pm = pairs.reduce((a, v) => a + v, 0) / (pairs.length || 1), psd = Math.sqrt(pairs.reduce((a, v) => a + (v - pm) ** 2, 0) / (pairs.length || 1));
  const TH = Math.max(0.5, Math.min(0.9, pm + 0.8 * psd));
  const groups = [];
  segs.forEach((g, i) => {
    let best = null, bv = TH;
    for (const G of groups) { const v = Math.min(...G.members.map((k) => simSeg(segs[k], g))); if (v >= bv - 0.05 && simSeg(segs[G.members[0]], g) >= bv) { bv = simSeg(segs[G.members[0]], g); best = G; } }
    if (!best) { best = { label: String.fromCharCode(65 + groups.length), members: [] }; groups.push(best); }
    best.members.push(i); g.label = best.label; g.group = best;
    let e = 0; for (let k = g.a; k < g.b; k++) e += E[k] / (g.b - g.a); g.energy = e;
  });

  // 4) 役割
  const segE = segs.map((g) => g.energy), med = segE.slice().sort((a, b) => a - b)[segE.length >> 1];
  const gE = (G) => G.members.reduce((a, k) => a + segs[k].energy, 0) / G.members.length;
  let chorus = null;
  for (const G of groups) if (G.members.length >= 2 && gE(G) >= med && (!chorus || gE(G) > gE(chorus) + 3 || (Math.abs(gE(G) - gE(chorus)) <= 3 && G.members.length > chorus.members.length))) chorus = G;
  if (!chorus) chorus = groups.reduce((a, G) => (gE(G) > gE(a) ? G : a), groups[0]);
  segs.forEach((g) => { g.role = g.group === chorus ? 'chorus' : null; });
  // サビの続き(サビの直後で、サビと同じくらい盛り上がって似ている区間)もサビ
  for (let i = 1; i < segs.length; i++) if (!segs[i].role && segs[i - 1].role === 'chorus' && segs[i].energy >= gE(chorus) - 8 && simSeg(segs[i], segs[chorus.members[0]]) >= TH - 0.15) segs[i].role = 'chorus';
  const ch = segs.map((g, i) => (g.role === 'chorus' ? i : -1)).filter((i) => i >= 0);
  const firstC = ch[0], lastC = ch[ch.length - 1];
  segs.forEach((g, i) => {
    if (g.role) return;
    if (segs[i + 1] && segs[i + 1].role === 'chorus' && g.b - g.a <= 12 && g.energy < gE(chorus)) g.role = 'pre';
  });
  segs.forEach((g, i) => {
    if (g.role) return;
    if (i > lastC) g.role = 'outro';
    else if (i < firstC) g.role = g.group.members.length >= 2 || segs.slice(0, i).some((x) => x.role) ? 'verse' : 'intro';
    else g.role = g.group.members.length >= 2 ? 'verse' : (ch.filter((c) => c < i).length >= 2 ? 'bridge' : 'inter');
  });
  // 最初の区間がイントロでなく、静かで短いならイントロ
  if (segs[0].role === 'verse' && segs[0].b - segs[0].a <= 8 && segs[0].energy < med - 10 && segs[0].group.members.length === 1) segs[0].role = 'intro';
  // 最後のサビ(続けて出てくるサビのかたまりの最後)
  let lastRun = lastC; while (lastRun > 0 && segs[lastRun - 1].role === 'chorus') lastRun--;

  return segs.map((g, i) => {
    const at = i === 0 ? 0 : barStart[g.a], end = g.b < n ? barStart[g.b] : durMs;
    const level = g.role === 'chorus' ? 2 : g.role === 'pre' || g.role === 'bridge' ? 1 : g.role === 'verse' ? (g.energy >= 60 ? 1 : 0) : g.role === 'inter' ? (g.energy >= 70 ? 2 : g.energy >= 40 ? 1 : 0) : 0;
    return { at, end, bars: g.b - g.a, label: g.label, role: g.role, last: g.role === 'chorus' && i >= lastRun ? true : undefined,
      hue: (HUE[g.role] + (g.label.charCodeAt(0) - 65) * 12) % 360, energy: Math.round(g.energy), level };
  });
}
