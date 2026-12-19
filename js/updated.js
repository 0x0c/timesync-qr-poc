/* 最終更新日時の表示(master.html / phone.html 共通)
 * GitHub Pages が返す Last-Modified(= document.lastModified)を表示する。
 * ヘッダが無いとブラウザは「今」を返すので、その場合は GitHub の最新コミット日時で代用する。 */
(function () {
  'use strict';
  function fmt(d) {
    return d.toLocaleString('ja-JP', {
      timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    }) + ' (JST)';
  }
  const el = document.createElement('div');
  el.id = 'updated';
  el.style.cssText = 'font-size:12px;opacity:.6;margin-top:6px';
  el.textContent = '最終更新: -';
  // マスターはUIパネル内(最小化で一緒に隠れる)、スマホはページ下部に置く
  (document.getElementById('ui') || document.getElementById('wrap') || document.body).appendChild(el);

  const lm = new Date(document.lastModified);
  if (!isNaN(lm) && Math.abs(Date.now() - lm) > 5000) { el.textContent = '最終更新: ' + fmt(lm); return; }
  fetch('https://api.github.com/repos/0x0c/timesync-qr-poc/commits?per_page=1')
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(c => { el.textContent = '最終更新: ' + fmt(new Date(c[0].commit.committer.date)); })
    .catch(() => { el.textContent = '最終更新: 不明'; });
})();
