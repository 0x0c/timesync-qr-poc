/* zxing-wasm(vendor/zxing-wasm)の薄いラッパー。master.html と phone.html(Data Matrix の生成)で共通。
 * 読み取りは js/scan.js(Worker の js/scan-worker.js でも同じものを使う。Worker が使えないときの読み取りもここで読み込む wasm を使う)。
 * wasm は既定では CDN から読むので、同梱のファイルを読むよう locateFile を上書きする。 */
(function () {
  const v = Date.parse(document.lastModified) || Date.now();
  let ready = null;
  const toPts = (p) => [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map((q) => ({ x: q.x, y: q.y }));
  window.SPZX = {
    available: () => !!window.ZXingWASM,
    // wasm を読み込む(初回だけ。ページを開いた時点で呼んでおくとカメラ起動までに間に合う)
    init() {
      if (!window.ZXingWASM) return Promise.reject(new Error('zxing-wasm が読み込まれていません'));
      if (!ready) {
        ready = Promise.resolve(ZXingWASM.prepareZXingModule({
          overrides: { locateFile: (path) => 'vendor/zxing-wasm/' + path + '?v=' + v },
          fireImmediately: true
        }));
        ready.catch(() => { ready = null; });
      }
      return ready;
    },
    // 文字列から Data Matrix(正方形)を作る。{ width, height, dark(x, y) }
    async dataMatrix(text) {
      const r = await ZXingWASM.writeBarcode(text, { format: 'DataMatrix', options: 'forceSquare', addQuietZones: false });
      if (r.error) throw new Error(r.error);
      const { width, height, data } = r.symbol;
      return { width, height, dark: (x, y) => data[y * width + x] === 0 };
    }
  };
})();
