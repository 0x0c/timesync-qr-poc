/* QRをcanvasに描く(js/codegen.js の QR(従来)方式と、中継画面の「ページのQR」)。vendor/qrcode.js が先に読み込まれている前提 */
window.SPQR = {
  draw(cv, text, px) {
    const ctx = cv.getContext('2d');
    const qr = qrcode(0, 'L');          // 型番は自動、誤り訂正は低(短い文字列なので小さく粗いQRになる)
    qr.addData(text); qr.make();
    const n = qr.getModuleCount(), quiet = 4;
    px = px || 8;
    const size = (n + quiet * 2) * px;
    if (cv.width !== size) cv.width = cv.height = size;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * px, (r + quiet) * px, px, px);
  }
};
