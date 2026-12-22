/* クラウドの合図の中継(ページの配信も同じ Worker がする。wrangler.toml の [assets]): Cloudflare Worker + Durable Object(部屋1つにつき1個)。無料プランで動く。
 * マスターから「ショー時刻 show(= 中継の時刻 at)に開始 / 停止」を受け取り、部屋の全員に配る。最後の合図は保存し、あとから入った端末にも渡す。
 * 中継の時刻は Date.now()(ms)。端末は ping/pong で自分の時計との差を測り、合図が今のマスターのものかを確かめるのに使う。 */
const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

// 部屋ごとの鍵。計算は mkroom.mjs と同じ
async function token(secret, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg))).slice(0, 32);
}
const safeEq = (a, b) => a.length === b.length && [...a].reduce((s, c, i) => s | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!env.OP_SECRET) return new Response('OP_SECRET is not set', { status: 500 });
    if (url.pathname === '/health') return new Response('ok');
    const m = /^\/r\/([A-Za-z0-9_-]{10,32})$/.exec(url.pathname);
    if (!m) return new Response('not found', { status: 404 });
    // ほかのサイトのページからは使わせない(ブラウザ以外は Origin を偽れるので、守りの本体は下の鍵)
    const origin = req.headers.get('Origin');
    if (origin && origin !== url.origin) return new Response('forbidden', { status: 403 });
    // k: マスター用の鍵(合図を送れる) / j: スマホ用の参加コード(受け取るだけ)
    const k = url.searchParams.get('k') || '', j = url.searchParams.get('j') || '';
    const role = safeEq(await token(env.OP_SECRET, m[1]), k) ? 'op' : safeEq(await token(env.OP_SECRET, 'j:' + m[1]), j) ? 'aud' : null;
    if (!role) return new Response('unauthorized', { status: 401 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
    const r = new Request(req);
    r.headers.set('x-role', role);
    return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(r);
  }
};

const MIN_LEAD_MS = 300;       // これより近い(または過ぎた)時刻の合図は、間に合う時刻まで後ろへずらす
const MAX_LEAD_MS = 61000;     // 開始の予告は1分以内
const TTL_MS = 24 * 3600e3;    // 24時間だれもつながなければ部屋を消す
const MAX_MSG = 1024;

export class Room {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.s = null; }
  async load() { return this.s || (this.s = (await this.ctx.storage.get('s')) || { rev: 0, cue: null }); }
  view() { return JSON.stringify({ t: 'state', rev: this.s.rev, cue: this.s.cue }); }
  send(ws, text) { try { ws.send(text); } catch { /* 切れた接続は無視 */ } }

  async fetch(req) {
    if (this.ctx.getWebSockets().length >= (+this.env.MAX_CONN || 50)) return new Response('room full', { status: 503 });
    const { 0: client, 1: server } = new WebSocketPair();
    const role = req.headers.get('x-role');
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, tok: 40, ts: Date.now() });
    await this.load();
    this.send(server, this.view());
    this.devices();
    await this.ctx.storage.setAlarm(Date.now() + TTL_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  // つながっているスマホの一覧をマスターに知らせる。ago は最後に通信してからの ms(スマホは10秒ごとに ping を送る)
  devices(gone) {
    const now = Date.now(), ops = this.ctx.getWebSockets('op').filter((w) => w !== gone);
    if (!ops.length) return;
    const list = this.ctx.getWebSockets('aud').filter((w) => w !== gone).map((w) => { const a = w.deserializeAttachment(); return a.dev && { ...a.dev, ago: now - a.ts }; }).filter(Boolean);
    for (const w of ops) this.send(w, JSON.stringify({ t: 'devices', list }));
  }

  async webSocketMessage(ws, raw) {
    const now = Date.now(), a = ws.deserializeAttachment();
    // 1接続あたり毎秒20通まで(まとめて40通まで)。超えたら切る
    a.tok = Math.min(40, a.tok + (now - a.ts) / 50) - 1; a.ts = now; ws.serializeAttachment(a);
    if (a.tok < 0) { ws.close(1008, 'rate'); return; }
    if (typeof raw !== 'string' || raw.length > MAX_MSG) { ws.close(1009, 'size'); return; }
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.t === 'ping') { this.send(ws, JSON.stringify({ t: 'pong', c: m.c, s: now })); if (a.role === 'op') this.devices(); return; }
    if (m.t === 'status' && a.role === 'aud') {   // スマホの状態。休止しても残るように接続に持たせる
      const num = (v) => (Number.isFinite(v) ? Math.round(v) : null), str = (v) => String(v || '').slice(0, 24);
      a.dev = { id: str(m.id), name: str(m.name), sync: !!m.sync, err: num(m.err), hop: num(m.hop), rtt: num(m.rtt), start: num(m.start), mismatch: !!m.mismatch, hidden: !!m.hidden };
      ws.serializeAttachment(a); this.devices(); return;
    }
    const err = (e) => this.send(ws, JSON.stringify({ t: 'err', e }));
    if (a.role !== 'op') return err('readonly');

    let cue = null;
    if (m.t === 'start' || m.t === 'stop') {
      if (!Number.isFinite(m.show) || !Number.isFinite(m.at)) return err('bad');
      if (m.at > now + MAX_LEAD_MS) return err('too-far');
      const late = Math.max(0, now + MIN_LEAD_MS - m.at);
      cue = { kind: m.t, show: Math.round(m.show + late), at: Math.round(m.at + late) };
    } else if (m.t !== 'clear') return err('unknown');
    const s = await this.load();
    // 版番号は時刻から作る。部屋が消えて作り直されても、必ず前より大きくなる
    this.s = { rev: Math.max(s.rev + 1, now), cue };
    await this.ctx.storage.put('s', this.s);
    const v = this.view();
    for (const w of this.ctx.getWebSockets()) this.send(w, v);
  }

  // 閉じ返さないと、端末側の切断が終わらない(1005 / 1006 は送れないコード)
  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch { /* すでに閉じている */ }
    this.devices(ws);
  }
  async webSocketError(ws) { this.devices(ws); }

  async alarm() {
    if (this.ctx.getWebSockets().length) { await this.ctx.storage.setAlarm(Date.now() + TTL_MS); return; }
    await this.ctx.storage.deleteAll(); this.s = null;
  }
}
