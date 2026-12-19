# zxing-wasm 3.1.9

[zxing-wasm](https://github.com/Sec-ant/zxing-wasm)(ZXing C++ の WebAssembly 版)の配布物をそのまま置いています(MIT。中身の ZXing C++ は Apache-2.0)。

| ファイル | 元のパス | 使うページ |
|---|---|---|
| `full.js` + `zxing_full.wasm` | `dist/iife/full/index.js`, `dist/full/zxing_full.wasm` | master.html(Data Matrix の生成) |
| `reader.js` + `zxing_reader.wasm` | `dist/iife/reader/index.js`, `dist/reader/zxing_reader.wasm` | phone.html(読み取り) |

wasm は既定では CDN から読むので、`js/zx.js` で `locateFile` を上書きしてこのフォルダから読ませています。
