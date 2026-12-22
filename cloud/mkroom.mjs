/* 部屋のURLを作る(マスターを開くPCで実行)。
 *   node mkroom.mjs https://show-relay.<サブドメイン>.workers.dev [ページのURL]
 * 鍵は .dev.vars の OP_SECRET から作る。無ければ、このとき新しく作って .dev.vars に書く(コミットしない) */
import crypto from 'node:crypto';
import fs from 'node:fs';

const file = new URL('.dev.vars', import.meta.url);
if (!fs.existsSync(file)) {
  fs.writeFileSync(file, 'OP_SECRET=' + crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
  console.log('.dev.vars に鍵(OP_SECRET)を作りました。');
}
const secret = (/^OP_SECRET=(\S+)/m.exec(fs.readFileSync(file, 'utf8')) || [])[1];
if (!secret) { console.error('.dev.vars に OP_SECRET がありません'); process.exit(1); }

const [relay, pages = 'https://0x0c.github.io/timesync-qr-poc'] = process.argv.slice(2);
if (!relay) {
  console.log('デプロイのあと、表示されたURLをつけてもう一度実行してください:\n  node mkroom.mjs https://show-relay.<サブドメイン>.workers.dev');
  process.exit(0);
}
if (!/^https?:\/\/[^/]+\/?$/.test(relay)) { console.error('中継のURLは https://….workers.dev の形で指定してください: ' + relay); process.exit(1); }

const token = (m) => crypto.createHmac('sha256', secret).update(m).digest('hex').slice(0, 32);
const room = crypto.randomBytes(9).toString('base64url');
const hash = `#relay=${encodeURIComponent(relay.replace(/\/$/, ''))}&room=${room}&j=${token('j:' + room)}`;
const base = pages.replace(/\/$/, '');
console.log(`マスター用(人に見せない):\n  ${base}/master.html${hash}&k=${token(room)}\n`);
console.log(`スマホ用(マスターの「参加QR」と同じ):\n  ${base}/phone.html${hash}`);
