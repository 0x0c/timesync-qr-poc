/* zxing-wasm(vendor/zxing-wasm)の薄いラッパー。master.html(Data Matrix の生成)と phone.html(読み取り)で共通。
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
    // ImageData から QR / Data Matrix を1つ読む。読めたら { text, format, corners: [左上,右上,右下,左下] }
    // 速度のため既定の「tryHarder / tryRotate / tryDownscale」のうち tryHarder と tryRotate を切っている(tryRotate は1次元バーコードを90°回して読む指定で、QR・Data Matrix には効かない。
    // tryHarder を切っても、test/ の斜め・小さい・ぼけ・ローリングシャッターの条件で成功数は変わらず、1回の解析は約1/3になる)。
    // formats: 読むコードの種類(分かっているときは1つに絞ると約半分の時間になる)
    async read(img, formats) {
      const r = await ZXingWASM.readBarcodes(img, { formats: formats || ['QRCode', 'DataMatrix'], tryInvert: false, tryHarder: false, tryRotate: false, maxNumberOfSymbols: 1 });
      const c = r.find((x) => x.isValid);
      return c ? { text: c.text, format: c.format, corners: toPts(c.position) } : null;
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
