/* コード探し(zxing-wasm)を別スレッドで動かす Worker。phone.js が new Worker('js/scan-worker.js?v=…') で作る。
 * メインスレッドはカメラのフレームを取り込んで帯を読むだけにし、重いコード探しをここで並行して行う
 * (探している間に来たフレームを捨てずに済み、画面の操作も固まらない)。
 * 受け取る: job(js/scan.js)+ id。返す: { id, res, err, ms, buf }。buf(画像)は使い終わったら送り返す(メインスレッドで帯を読むため) */
const q = self.location.search;
importScripts('../vendor/zxing-wasm/reader.js' + q, 'scan.js' + q);
const ready = ZXingWASM.prepareZXingModule({
  overrides: { locateFile: (path) => new URL('../vendor/zxing-wasm/' + path + q, self.location.href).href },
  fireImmediately: true
});
self.onmessage = async (e) => {
  const job = e.data;
  let res = null, err = null;
  const t0 = performance.now();
  try { await ready; res = await SPScan.locate(job); } catch (x) { err = String(x && x.message || x); }
  self.postMessage({ id: job.id, res, err, ms: performance.now() - t0, buf: job.buf }, [job.buf.buffer]);
};
