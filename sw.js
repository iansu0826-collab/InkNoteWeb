// 離線使用。每個版本有自己的 cache，全部檔案核對無誤才算安裝完成，所以新舊檔案不會混用。
// 不使用 IndexedDB，也不碰別人的 cache：同一個帳號的其他 GitHub Pages 專案共用網域。
'use strict';

// 建置時換成 { version, files: { 路徑: sha256 } }。沒有建置時是 null，全部直接連網。
const MANIFEST = {
 "version": "dfae0aaf0ba6233b",
 "files": {
  "boot.css": "fc59927a371e3024bbab4d80430f6745eaabfaf6d6c19c56dfc23b1bc500d68e",
  "boot.js": "0c77b4ab941cb7a98a56e8c962d44d68227c9026702b16dc1da406e6a4cfb1e3",
  "icons/icon-180.png": "f9f7c33e266352f2313e7f98ecd0ce7a15e36e6cbb3466a428f3109d1008df58",
  "icons/icon-192.png": "1142e1dda8b120f5705a3fa28ecfc1d048ae0bcbf2528f7e4f9c153676f6e024",
  "icons/icon-512.png": "65bb0555515576407e96bb7b664bbbc665a5d05a43fc9452c1e54f007bfb7233",
  "icons/maskable-192.png": "51a40a14cb43fce8f763fd7dad4b54b1a3d7e4b25fbfc431e61d6243571124d6",
  "icons/maskable-512.png": "ffa3095a2165cc74733e0adc0a4210ed82ddabb287bd8da4f5677ec329e894d3",
  "index.html": "4bf2beb4f2584e4bdb89f012f5b8ed6f6b5b35611283e90c4bcbbbb59cc30713",
  "licenses.txt": "82daa85b882bccdf3c91040063079618dba0029c703f9dc5933d810aafcd5830",
  "manifest.webmanifest": "da77c224dfc93c7fc9b2fe64846ff6193a416325eab40e4a1c6d28b591a1b47b",
  "src/app/controller.js": "054eebd7433b49dfd0af65eb99f926a2ba1ced83623ebcb27884ba832053dec4",
  "src/app/history.js": "bacc5e345724ffea204d98baeae212983a557ef0f5bcc65caeb7be5c2501f295",
  "src/app/main.js": "b78bb2562ac930dd3e921c91e8eb19fe067c49c16121fadc0704d873d8ede5b7",
  "src/app/notebook-lock.js": "60b27f2a255af75cf2ed858db81a845918bf74bf349bea20702c54a15de63770",
  "src/app/save-queue.js": "e6febb586ab064ff47d0d8c7191621ba57745edd37b2665ca792b93e48d7d8a7",
  "src/app/storage.js": "f93a39d4c6ce4452711cb6e8e0a14c1accab27e4211b66065839440ad14d9df4",
  "src/core/pens.js": "4436c193981f8ea70f51a1d0b717dfd3099e012a925ec89e136e7463b05a2e57",
  "src/core/units.js": "ec4027e90b887c95073b25385d2690e759546f46689c198e747e50ee0c7b2fca",
  "src/edit/eraser.js": "41255805ece3f7aea6135213392594beb3bbc4e43f617f24688e8c348025f6ba",
  "src/edit/selection.js": "4cbf26c035f852fb3d95289063b2363f6aa2b148a95769052e55252d480036b5",
  "src/edit/slice.js": "d5e41d1fab3b0e5695bf7cc3fd39f2ba4d6547c1c94527d66bb0ee47fb321335",
  "src/engine/ink.js": "6352b48f055427d5591875bb65f2bfcd2a72a4e28c8707bd6525bbefaffdfa51",
  "src/engine/paint.js": "85a831b66d5d38b93e136e13cb2279765bb088b93805a12e7ff7a0fbce339556",
  "src/engine/pattern.js": "75ed03a5efa519f3b37d040efaa871e9639ca47eb18b0530842d159e16b32e18",
  "src/format/archive.js": "e50d69c3b3f92a1d0217632678d95bbe3c57b4698688b67a87a22f6946889d68",
  "src/format/erasures.js": "b5f4fd5a95decf0f385bd735323a6a08bef8827435832ee8f40a80a5151e88a3",
  "src/format/strokeInput.js": "2f9986e141c144fe9319f1f75856d8a4ab435aefb0fd488d0d76c69cc8d2bd11",
  "src/format/zip.js": "7099660fbb614b88050d6642e18011113e7daa51f3c93500c0723f37c69979b6",
  "src/pdf/export.js": "6bd58729112e992fd9a98537a2e744341d550907600204b7c0227c3f53b1b310",
  "src/recognize/circuit.js": "34cc14fabf75450340f17b9967439142a414f156566c0c7109e9a71b6202170f",
  "src/recognize/gates.js": "8dba2f31f57befc5048ff408928e292750d02df77082651642838323a6227935",
  "src/recognize/geometry.js": "52d3d090b3f01baa7cca679aea09f83723d67eeba559f79fcccf1bb80b2b1755",
  "src/recognize/hold.js": "38690503eea57e42cfd5de5fccae36f3fc141d4e55f7a1a8d13662ae54d6bb75",
  "src/recognize/math.js": "b91bff89e0af191ceb58d8def13ee344a9e528f19d0239a19d6f7e1eea7a5566",
  "src/recognize/shape.js": "d84c0ba208c964941678232df52206d96b13139bbda5269a4ce6c7ac99702059",
  "src/recognize/shapeInputs.js": "49b32c3932a9ecb470ad47d42fa4eccf9c63437259c1abac830cb9ded5405bbf",
  "src/recognize/snap.js": "447b72f0e3cd5ea65620053bcf6aaf4240f7acffeb8323a1a0e4bec2844eb826",
  "src/recognize/symbols.js": "153eca088c96475a3e9de566ddd51aa917080fecdc1d0f5782df44b9b4154fbb",
  "src/store/apply.js": "a6425a44e65456fc1c3828eb0a109da4bd1920555df43b45c0197025bab62640",
  "src/store/connection.js": "b5ca0caf34627905c8bfe1b337c4715a0d804459863b6f58ccb37c1e81399f36",
  "src/store/errors.js": "ce1b6890140e807d76f15b8a831f044658770c789d907d67d0b86af33ae0fe87",
  "src/store/rows.js": "27d55b2429fa1d139a892f3838d074b0988a0c5b4d340a44103c7239fbd25e48",
  "src/store/schema.js": "d611320b0ad75845e3e9f6f840e173d44ef41a6298d68f15369cd2efc4a1a7fa",
  "src/store/store.js": "6a486e6c5b65d0e3b159d2dfbbf92c218586ed9281e906a4b1580ceb309b5cd2",
  "src/ui/base.css": "a3fd1e17c1cc343bbd29e881efb5317c169b2e74622acb481a0fcf0006966fcc",
  "src/ui/dialog.js": "f0a0c0db8f30216293b09d6967893472416c78e15535553e856e5c2ab88d8518",
  "src/ui/editor/EditorScreen.js": "74ef97c058d90e3c471007bea57db85af15cee1188f4d1db9e6bc7588ec5c463",
  "src/ui/editor/PageOverview.js": "0d0a65486947033d9e3fb7af18c842e540d1413d9318694b51d8f768df83fc27",
  "src/ui/editor/color.js": "644da4735b93a998e2ec7a971be7bc6e984adeed19bce84af85ea37c2ccb54d9",
  "src/ui/editor/editor.css": "18256c98e0bf639e5959cad904389bc1f0b8f8d36bf83d41fe08ab6208454e70",
  "src/ui/editor/exporting.js": "cb36123347ded25515ca97d8000d010eeac4fc5b90fd6e17a87b0a59af7cfad3",
  "src/ui/editor/icons.js": "10200754ed712ec8a9e345781aac590e02a3a012af9cd45de7e41746fea54198",
  "src/ui/editor/logic.js": "ff07f054cb9a1fdf6c4c7feca65481dfa4f55460a734427e094410e474f98a3e",
  "src/ui/editor/pageDrag.js": "daec5b30125792cc6bcbfcefd6ced904fac3383f113405aecde01f460696e490",
  "src/ui/editor/panels.js": "42abeb57c657cf0be4ef355a90581b6a4cd9373adb46b16de3cbf455b3aa7b16",
  "src/ui/editor/prefs.js": "1d9dc23ea4d8645fd609de522b7ef727f2a06294356f7730c61c286bcc9eb82c",
  "src/ui/library/LibraryScreen.js": "364c3a314cc16b0657715ff813582711abfb15f2086f6a829ca74fc21f9ad4e9",
  "src/ui/library/dialogs.js": "b262ffeecd68fbddf2c822ad9e9f1c7b8de1ab1f2a35c9947f387c7d40ddddf7",
  "src/ui/library/dom.js": "6babe671b1943023a5b5fb2086d692627b90134139710c8e1bdb9ba2100f7a07",
  "src/ui/library/library.css": "1a7dcf2d9722d6b7adde7c5dbd5b13767178b14ef590b2b2f35a026364200be9",
  "src/ui/library/model.js": "438914a2422bfd71c0e15597e482420107af1dae005f904e18245292f50fc8fd",
  "src/ui/library/preferences.js": "8ac30177b8d40eaf7283953b02e82724a72c1fdb1c7e90e1d30c697636d13e8a",
  "src/ui/library/thumbnails.js": "d819f63e6822182bf975c3a0f975d5d60b02f75affe79ee9b3e64641a3704cfd",
  "src/vendor/ink-engine.js": "7c032749f95068ce93052d75d15a184c34740adcba40ce171348baf9af156e77",
  "src/view/NotebookView.js": "1ad4bfa03a7e9098768aa1a5054a9638e3eecbedcc2d7f36caed57fba848e026",
  "src/view/geometry.js": "dd65e0adf33074b83ad50a957e002d13f9f4ba67ba5658c6fdf970cf7529df39",
  "src/view/gestures.js": "1bbaf1ce963e4d05d003009c70047fcf5dcad24cf657892d7357cb8bcc51d74d",
  "src/view/live.js": "b09bc11069871d6b764ff43ec82dcbe1d1ea4ab8ffa880ae17e9ba6d51d542b3",
  "src/view/overlay.js": "3e23178972035922ffd8aeb0ca54af8e7ff2e8243818731a213606b2ae4964ef",
  "src/view/pageLayers.js": "a223442cbacf0f9e4d28d329956f7343e7e18eec3cc6c5ed7e4603d3c6da304d",
  "src/view/penClock.js": "540012423c2307f125af73d473b0e4822ff7a495ca12c9a31ae6d76189a5d732",
  "src/view/strokes.js": "b605c6106917f8c9d0a6829fd91b6d72404e15fdc124250cd930a89b40b0b06e",
  "src/view/tiles.js": "0fd0cf7641c1f8fd4a03341fc2dc5964d933d7896319ddff6bec631065e61fef"
 }
};

const SCOPE = new URL(self.registration.scope);
const PREFIX = `inknote:${SCOPE.pathname}:`;
const CACHE = MANIFEST && PREFIX + MANIFEST.version;
const isOwn = (name) => name.startsWith(PREFIX) && /^[0-9a-f]+$/.test(name.slice(PREFIX.length));
const urlOf = (path) => new URL(path, SCOPE).href;

async function matches(bytes, path) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') === MANIFEST.files[path];
}

/** 下載一個檔案，內容與清單相同才放進 cache。 */
async function download(cache, path) {
  const response = await fetch(urlOf(path), { cache: 'reload', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`${path}：${response.status}`);
  const bytes = await response.arrayBuffer();
  if (!(await matches(bytes, path))) throw new Error(`${path} 的內容與清單不同`);
  // 重新包裝，去掉轉址與壓縮的標記。
  const clean = new Response(bytes, { headers: { 'Content-Type': response.headers.get('Content-Type') ?? 'application/octet-stream' } });
  await cache.put(urlOf(path), clean.clone());
  return clean;
}

async function install() {
  const cache = await caches.open(CACHE);
  const paths = Object.keys(MANIFEST.files);
  // 上次中斷或同一版本已有的檔案不用重新下載。失敗時也不刪除：這個 cache 可能正由使用中的版本提供。
  // 等全部結束才回報失敗，已下載的部分下次才用得上。
  const results = await Promise.allSettled(paths.map(async (path) => {
    const existing = await cache.match(urlOf(path));
    if (!existing || !(await matches(await existing.arrayBuffer(), path))) await download(cache, path);
  }));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
  // 下載途中 cache 可能被清掉，重新打開確認一次。
  const saved = await caches.open(CACHE);
  for (const path of paths) if (!(await saved.match(urlOf(path)))) throw new Error(`沒有存到 ${path}`);
  if (self.registration.active) for (const page of await pages()) page.postMessage({ type: 'update-ready', version: MANIFEST.version });
}

/** 這個專案打開的分頁。matchAll 也會列出同網域的其他專案。 */
async function pages() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return windows.filter((page) => page.url.startsWith(SCOPE.href));
}

async function activate() {
  // 有更新的版本正在下載時先不清理，等它啟用時再清。
  if (!self.registration.installing && !self.registration.waiting) {
    for (const name of await caches.keys()) if (isOwn(name) && name !== CACHE) await caches.delete(name);
  }
  // 第一次安裝時立刻接手，之後不必重新載入就能離線。換版本時頁面原本就有控制者。
  await self.clients.claim();
}

async function serve(request, path) {
  // 整個 cache 被系統清掉時全部連網，仍是同一個版本。
  if (!(await caches.has(CACHE))) return fetch(request);
  const cache = await caches.open(CACHE);
  return (await cache.match(urlOf(path))) ?? download(cache, path);
}

self.addEventListener('install', (event) => {
  event.waitUntil(MANIFEST ? install() : self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  if (MANIFEST) event.waitUntil(activate());
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'activate') return;
  event.waitUntil((async () => {
    // 換版本會影響所有分頁，另一個分頁可能正在書寫。
    const ok = (await pages()).length <= 1;
    event.ports[0]?.postMessage({ ok });
    if (ok) await self.skipWaiting();
  })());
});

self.addEventListener('fetch', (event) => {
  if (!MANIFEST || event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;
  const path = url.pathname.slice(SCOPE.pathname.length) || 'index.html';
  if (Object.hasOwn(MANIFEST.files, path)) event.respondWith(serve(event.request, path));
});
