/* プロセスの CPU を間欠的に止めて遅くする(SIGSTOP / SIGCONT のくり返し)。test/bench.mjs が子プロセスとして使う。
 *   node test/slow.mjs <pid> <倍率>   … 倍率 6 なら 2ms 動かして 10ms 止める
 * Chrome DevTools の CPU スロットリングはメインスレッドだけで Worker を遅くしないので、Worker を使う版と比べるときはこちらを使う。
 * プロセス全体(全スレッド)を同じ割合で止めるので、マルチコアの端末で Worker が並列に動く効果はそのまま残る */
const [pid, rate] = process.argv.slice(2).map(Number);
const ON = 2, OFF = ON * (rate - 1);
const sab = new Int32Array(new SharedArrayBuffer(4));
const sleep = (ms) => Atomics.wait(sab, 0, 0, ms);
let run = true;
const stop = () => { run = false; };
process.on('SIGTERM', stop); process.on('SIGINT', stop); process.on('disconnect', stop);
(async () => {
  while (run) {
    try { process.kill(pid, 'SIGCONT'); } catch (e) { break; }
    sleep(ON);
    if (OFF > 0) { try { process.kill(pid, 'SIGSTOP'); } catch (e) { break; } sleep(OFF); }
    await new Promise((r) => setImmediate(r));   // シグナル(終了)を受け取れるように
  }
  try { process.kill(pid, 'SIGCONT'); } catch (e) { /* 終了済み */ }
  process.exit(0);
})();
