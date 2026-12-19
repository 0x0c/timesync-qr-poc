/* 「最新版に更新」ボタン(master.html / phone.html 共通)
 * ブラウザに残った古い版を捨てて、サーバの最新版を読み直す。
 * - Cache Storage と Service Worker があれば消す(今は使っていないが、念のため)
 * - HTML と、版番号(?v=)なしで読む js/updated.js を cache:'reload' で取り直し、HTTPキャッシュを上書きする
 * - URLに ?_r=<時刻> を付けて開き直す。HTMLが必ずサーバから来るので、新しい Last-Modified で JS も新しい版になる
 *   (開いた後は _r をアドレスバーから消す)
 * localStorage(位置・台数・同期モードなどの設定)は消さない。 */
(function () {
  'use strict';
  const u = new URL(location.href);
  if (u.searchParams.has('_r')) {
    u.searchParams.delete('_r');
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);
  }

  async function hardReload(btn) {
    if (btn) { btn.disabled = true; btn.textContent = '更新中…'; }
    const tasks = [];
    if (window.caches) tasks.push(caches.keys().then(ks => Promise.all(ks.map(k => caches.delete(k)))));
    if (navigator.serviceWorker) tasks.push(navigator.serviceWorker.getRegistrations().then(rs => Promise.all(rs.map(r => r.unregister()))));
    for (const p of [location.pathname, 'js/updated.js']) tasks.push(fetch(p, { cache: 'reload' }));
    // どれかが失敗しても、時間がかかっても、再読み込みは必ず行う
    await Promise.race([Promise.allSettled(tasks), new Promise(r => setTimeout(r, 3000))]);
    const next = new URL(location.href);
    next.searchParams.set('_r', Date.now());
    location.replace(next.href);
  }

  const btn = document.getElementById('hardReload');
  if (btn) btn.onclick = () => hardReload(btn);
  window.SPHardReload = hardReload;
})();
