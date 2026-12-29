// 離線使用。每個版本有自己的 cache，全部檔案核對無誤才算安裝完成，所以新舊檔案不會混用。
// 不使用 IndexedDB，也不碰別人的 cache：同一個帳號的其他 GitHub Pages 專案共用網域。
'use strict';

// 建置時換成 { version, files: { 路徑: sha256 } }。沒有建置時是 null，全部直接連網。
const MANIFEST = {
 "version": "f1f7d10e37aed2bd",
 "files": {
  "boot.css": "40a5f75982fd7341798dc9771b95d4f2be75846694bd7c2fecf7dc5d671b93f0",
  "boot.js": "50ea8a6a135c2098d75b4cbce96515befeff1167f8c0feb848f0daef0e57d72c",
  "icons/icon-180.png": "f9f7c33e266352f2313e7f98ecd0ce7a15e36e6cbb3466a428f3109d1008df58",
  "icons/icon-192.png": "1142e1dda8b120f5705a3fa28ecfc1d048ae0bcbf2528f7e4f9c153676f6e024",
  "icons/icon-512.png": "65bb0555515576407e96bb7b664bbbc665a5d05a43fc9452c1e54f007bfb7233",
  "icons/maskable-192.png": "51a40a14cb43fce8f763fd7dad4b54b1a3d7e4b25fbfc431e61d6243571124d6",
  "icons/maskable-512.png": "ffa3095a2165cc74733e0adc0a4210ed82ddabb287bd8da4f5677ec329e894d3",
  "index.html": "214c8631163dd43b18190c05b0ab6fe2dffd152210b14bee0a448aed7178d32c",
  "licenses.txt": "82daa85b882bccdf3c91040063079618dba0029c703f9dc5933d810aafcd5830",
  "manifest.webmanifest": "da77c224dfc93c7fc9b2fe64846ff6193a416325eab40e4a1c6d28b591a1b47b",
  "src/app/clipboard.js": "9dc89aa492b703f844ac4cc0948958568eabde03693d4a589e82fa566db8a1cc",
  "src/app/controller.js": "8214e6290074c894c73765778feae14d850f76f71331afef2d5ecede90ee15e1",
  "src/app/history.js": "b6d3257c309577af9074dd7450bbee7e92c831ad6b36255732fd36c9d5f7d9a4",
  "src/app/library-backup.js": "4ed3b46d0dfe5a9cd82e01728df254ce6bc52fb37d39554f38105a1571e79681",
  "src/app/main.js": "e819377908f8a5e643da941c9a5aa5bc8f73b73f66fb7a457a35607ed2f9a328",
  "src/app/notebook-export.js": "bb7a3fb64ec4a26feff9ba5b0455efe55f5eeb288bbc2e46746067c3d7bdcf9f",
  "src/app/notebook-lock.js": "60b27f2a255af75cf2ed858db81a845918bf74bf349bea20702c54a15de63770",
  "src/app/page-sender.js": "e95d141e3eae837cd954b4cf5dc1880b2fb901dbcc43c5ad8e8d228e33741c6f",
  "src/app/part-adjuster.js": "f25eaba4ce4fe4e61fdd82a5a208132abf67a91d217a22160e83cddbc6a4bdbc",
  "src/app/save-queue.js": "e6febb586ab064ff47d0d8c7191621ba57745edd37b2665ca792b93e48d7d8a7",
  "src/app/storage.js": "795547e551a8012c79d0b44dc12a0c982c75ae8ad5f938617f82c07d25928aa7",
  "src/app/text-typing.js": "5251764091fadce1407df8322313b39da0f6cfe181d8800926e5f3cc523f13e6",
  "src/core/paper.js": "bb52c3ec212aeca336099a7f0e357cc604702ad61313e2d45fabdfbc09d8857e",
  "src/core/pens.js": "3a2f1c8b1329d23cee4acb6180a144b47fa0c931178023f44f714316201ab3d5",
  "src/core/units.js": "ec4027e90b887c95073b25385d2690e759546f46689c198e747e50ee0c7b2fca",
  "src/edit/eraser.js": "43f186c55c8a3ffece024f11d0c52f32fd870a762899920e4ab2ed045a6af695",
  "src/edit/objects.js": "91e3df3e9552649839f30ca3a39126be0fbed322f0430ab094997db493327d7e",
  "src/edit/pattern-layout.js": "f42e0d52521fbd336986f821d0de8ea92c202d372ee2d58c272e63b87151c586",
  "src/edit/placed-part.js": "522670fff95e33e2dc4bcf5193659767ee7fbb6763ca718302b229f25df39ff5",
  "src/edit/scribble.js": "05d34bd8d954d5cf8188c6a9b29b7a5ce0b3ab2c269174395b5e6a12be784206",
  "src/edit/selection.js": "4db30a5db3bd2298c55f4f3275d9d0176950ba215dbef1c2940b2166ca37ee0c",
  "src/edit/slice.js": "d5e41d1fab3b0e5695bf7cc3fd39f2ba4d6547c1c94527d66bb0ee47fb321335",
  "src/edit/text.js": "7f061ece4b49c9ad7238f4a23662c371bcfc8e52c5dd78f94047e3c491c5c23c",
  "src/engine/images.js": "ab42e4ec8ae6a57cead35c14d3ebfab1c319a06be94df896eb46406401e5511c",
  "src/engine/ink.js": "d920d8f199ccfe48cead8d43d0dd2fd279549eb58626d65a233a5452aa2c4e75",
  "src/engine/pageImage.js": "5d97357622adbc330efa1e72f4fae7b75190382ccbce6c8e275297e0c0a07a54",
  "src/engine/paint.js": "915b8ef4966b3698884449802dfaae67b96eabed8016127ac543e55018eb9c76",
  "src/engine/pattern.js": "c14a34091d215fda112aa49f0117a4ef9b2f44e82562c107845bc82115467aea",
  "src/engine/text.js": "a209fdda7efc04a09da02daaa3a94218d1f18b298352f34332a20277321902b1",
  "src/format/archive.js": "652d73c93f0405a58718e88a65eeb76a778f2f25bb03e5c2b7cd6b362db0336f",
  "src/format/backup.js": "11c570c5d7790856d45db71c6f6856c23d158458b7a55ded265c54367775616a",
  "src/format/erasures.js": "b5f4fd5a95decf0f385bd735323a6a08bef8827435832ee8f40a80a5151e88a3",
  "src/format/jpeg.js": "23b406a940c8ef5a805665e314697e40b8d8616e25fe90db26de71f16dc8914b",
  "src/format/png.js": "a71ed26862f7986be1306c117d8babf71dc830efedec37edaf9fc9f423b245a5",
  "src/format/strokeInput.js": "2f9986e141c144fe9319f1f75856d8a4ab435aefb0fd488d0d76c69cc8d2bd11",
  "src/format/zip.js": "a9c9e9fe67fc17d3988a396cd5c1c02a234585428b112e22d09f3d134871d672",
  "src/goodnotes/convert.js": "f8c1b0daf6362b99433746b9a2989e4a29fd1264bc582b6989fb136cc3ce77b0",
  "src/goodnotes/wire.js": "2a3d3d6d2e92b0480e0f9addbfe7cf6ad880e010db6e643fb83d13f2cb06f385",
  "src/pdf/export.js": "7e831a89cdbcce44bb6ccff6fc38209aa5669c30cb82d95ab2b52536bd547cc3",
  "src/pdf/image-pdf.js": "47494db9649b489291e98fbf5659dad189089f8139a816e46962281c60e684ec",
  "src/pdf/images.js": "f0303096d51209ffcef5d2eebf80626b44028e4a03f12eca06870c242e056a00",
  "src/pdf/plain-text.js": "b43103dd916f98bea42af0717244f705b604a1c12159872f47647c359b41796c",
  "src/pdf/read.js": "72c3b3ff29c97d09abb50cb88457e3e1a3eb968cab71cf66bf637482267615d0",
  "src/pdf/text-cache.js": "de85dc47ef63492a1877b600cdef25e5eb30e9cb37c1b644c10a92ecf72e3057",
  "src/recognize/circuit.js": "34cc14fabf75450340f17b9967439142a414f156566c0c7109e9a71b6202170f",
  "src/recognize/gates.js": "8dba2f31f57befc5048ff408928e292750d02df77082651642838323a6227935",
  "src/recognize/geometry.js": "52d3d090b3f01baa7cca679aea09f83723d67eeba559f79fcccf1bb80b2b1755",
  "src/recognize/hold.js": "38690503eea57e42cfd5de5fccae36f3fc141d4e55f7a1a8d13662ae54d6bb75",
  "src/recognize/math.js": "b91bff89e0af191ceb58d8def13ee344a9e528f19d0239a19d6f7e1eea7a5566",
  "src/recognize/parts.js": "0a5ad98ae17e40cf2e00ef9859a8f746d621d10f546081e9d4affd99790a44a6",
  "src/recognize/right-angle.js": "6a82f622bfa4ee45a952b4ad5c6c9bd1c75b0ba4b19aac27a69cef4bc693f2e4",
  "src/recognize/shape.js": "167baabbb3f66b9f8c6138a93450a4ceb0dcba8b4ddf5b41b06dd89bf8e52e72",
  "src/recognize/shapeInputs.js": "49b32c3932a9ecb470ad47d42fa4eccf9c63437259c1abac830cb9ded5405bbf",
  "src/recognize/snap.js": "8dabbc966667c864ea4849c5d95354c8df4b4716765f8187606240e33b772e31",
  "src/recognize/symbols.js": "1d16c0e32001bd06e74d5979b117e2ceec88b49cb5213d94bcad05f028d1e38d",
  "src/store/apply.js": "980e6cc379d704f7f2cb784761d398d283f287f00ffd3e714e9880f030269a19",
  "src/store/connection.js": "b5ca0caf34627905c8bfe1b337c4715a0d804459863b6f58ccb37c1e81399f36",
  "src/store/errors.js": "ce1b6890140e807d76f15b8a831f044658770c789d907d67d0b86af33ae0fe87",
  "src/store/rows.js": "e7fe031c625535d0a605c0a83cdcead48e5ec944425024abd23d0749e952def3",
  "src/store/schema.js": "4992aafcca7619478ffe0c0a8a180d633e2d9ec03a61830d9f48fe077632a0c5",
  "src/store/store.js": "84f93f875fa8f8640720cf25ec9ae88f6faaac2604f42212667c6e02fbde9e6e",
  "src/ui/base.css": "a4d26a7c16e0837ce5a5533b59cc85caae4c40251bba34f74a2960e4c0c2b58f",
  "src/ui/dialog.js": "b979b0ee585038bb440637e76dbcabdee374b4d6437c0aea949d694559a8e02b",
  "src/ui/editor/EditorScreen.js": "51269be7d30d03bc1b65bb925d3d60becdf267cc52bda1e5fd0dce6bbf725e98",
  "src/ui/editor/PageOverview.js": "04c59ebb8d7d2f8f20be3fe3ad08a7db29c75290aab7dd595d4ae16cdc16869d",
  "src/ui/editor/color.js": "644da4735b93a998e2ec7a971be7bc6e984adeed19bce84af85ea37c2ccb54d9",
  "src/ui/editor/dropper.js": "fe6c47a374a2f253f1241ca9c27364935ef35a153f9683c06916e8cddfe43be6",
  "src/ui/editor/editor.css": "1eebaf057b0545e020704fda3dfa38968c098220a98b8bb8d90702e62d64d348",
  "src/ui/editor/icons.js": "59f601f9d2ecde515a650f4ab7bd26f43bd6923ceaa2b5aa2d02de02c83ee64d",
  "src/ui/editor/images.js": "6d0a3ae8777425e92df97abc024dedf53327eda2f74c191e90b3539cc16a9c7d",
  "src/ui/editor/logic.js": "1486ee8f2ce48b6a0f8934552013013d80ba8a21cea307d99537624007ef5e2d",
  "src/ui/editor/pageDrag.js": "6ae2f3bed90d4c9b3e6d0a9bc40d80967c2ccd6286059f93ad451dfaf54b6449",
  "src/ui/editor/panels.js": "901c2c189244e650fe1e586cb476008ceefbd6bda56de76266c1a263f5227e41",
  "src/ui/editor/paper.js": "d826bbe5f8e6885aacfc85a54e7eaaf2f9818f96c409dde6c4f9b2ee91179e16",
  "src/ui/editor/parts.js": "5c97e80e7a163181be6f47a747bd7518576ffc1de71cc4582c8be07fe3ba656f",
  "src/ui/editor/pdf.js": "35f1522a5d421ee180cc33ac3f1fa3e6697e657587e1ec6b9155e5c214af1c42",
  "src/ui/editor/prefs.js": "4e3a95b9195f9c782db5e3d0d105e1206aa8f61e891f172b21d7a6b6fb495be3",
  "src/ui/editor/ring-geometry.js": "1e2f4818ae4c8be434bb1b9b1fffbe3ddaf6c90507ca83122f117a2819572e56",
  "src/ui/editor/ring-items.js": "0cc1c8b96944ef7ec36b0a4c9b118bd6803ab93733fd3839ee3d75748bfc92ae",
  "src/ui/editor/ring.css": "c6e7fb75a86fa2acb8330d3fd5cca6ba81dc20020987be11ad2ea4203a157eaf",
  "src/ui/editor/ring.js": "72990d6486b05423b4aaff02c52c3cc2bb9a2dde13711836cc0c9ffef17b3ee7",
  "src/ui/editor/sample.js": "ca87d6e702e5902f6b20a18835669fe39dbfb1e86ef99d6669044d1c5e0fa47c",
  "src/ui/editor/sendPages.js": "33c75d3161ccd150f403cccd7d912bc28060795bb77e14e278586d85d6f3d9d6",
  "src/ui/editor/templates.js": "0337151f8954074a491057e267adb0e39ba0c109ca2c2613bb0699b16605b026",
  "src/ui/editor/typing.js": "797da7c80a4076604ffc0e204a25a900205c258665d365ef6d6a8cc191b8165b",
  "src/ui/export/flow.js": "903823b0219f7d1cc7138a72d794d3a86d39325c18104eaaed39f0243a1ab48d",
  "src/ui/export/panel.js": "9da085f4f1021211111cf12706e2850866afbc52fcddfa3b3369b55bb40c8f7c",
  "src/ui/export/plan.js": "504484b61563088ca775e42a764283d92d19948b176992231cd5f19fb61145dc",
  "src/ui/library/LibraryScreen.js": "3f10c317a1dd2935afd4248880b63b239530a70c205fe09f003d69c4fb19a82e",
  "src/ui/library/backup.js": "2b0ad1768aad20d73915966931ca5ba4cee67a9ea71f21a1afba4bbc2ecfed8c",
  "src/ui/library/dialogs.js": "e9d9a231b3dcf15f12ac8ecf432a977ae773735a870709e38807c984399124ae",
  "src/ui/library/dom.js": "7340cca06085e51d6696f6d49de40b6b4bac3c3e5771a75151786ee146d0cf82",
  "src/ui/library/library.css": "26c6f70475655864b2171ecba083db4488bc43664d7d55a24658e9e7dd394a66",
  "src/ui/library/model.js": "5407b44b77a1a250fbafe727ad6eddb7806e6d0b3160ad51f77a981431ab8582",
  "src/ui/library/preferences.js": "9d63ae5956a48cb54534fbedc8a0c63690271b7eb08d21cac13cce1ffe1058a4",
  "src/ui/library/search-content.js": "a3edd8da5542444cf5fdd08f9b038a6cbf3cf1d25694488d7177acda708146dc",
  "src/ui/library/search-view.js": "87a5ba7cc6f772a6e4ba653411c04f9f307f3a19ba82a7cda66be9d6768c2e44",
  "src/ui/library/search.js": "53ebebb0f2de1815a70ac3b1e6591149a81e4926f2ff581dc459f268a7af70aa",
  "src/ui/library/swipe.js": "8e65890be6ece68c6de6e1ba7c72807a8248e7f9660ef89e5b16448f8ffd7c66",
  "src/ui/library/thumbnails.js": "a37ee40a05c5313c249b35fd6b2eee4909d6f848c7332edfae1f08046d0b3372",
  "src/ui/motion.js": "e3b5179ce517a6b1db5af329318df256f723c97dd9a4298f639a02f54f22e719",
  "src/ui/transition.js": "046935ad4ba79b46a83a433fe1b09bb9adefc3c5be7e91aa420f5d628476e999",
  "src/vendor/ink-engine.js": "7f4d4806653c160190ad8bdc1b9a9d1e0ceda3f8962cf1a9ee731bb64dcf00f5",
  "src/vendor/pdfjs/LICENSE.txt": "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594",
  "src/vendor/pdfjs/cmaps/78-EUC-H.bcmap": "d92a261336dc18b8c03a46eb4d462382d33f4338fa195d303256b2031434c874",
  "src/vendor/pdfjs/cmaps/78-EUC-V.bcmap": "61670bebc4e4827b67230c054fd0d820d6e30c3584d02e386804e62bbedc032a",
  "src/vendor/pdfjs/cmaps/78-H.bcmap": "ece6415b853d61e1b2560165151407d35cf16e6556932b85a13ea75276b77402",
  "src/vendor/pdfjs/cmaps/78-RKSJ-H.bcmap": "696b1f973c97623496703809eaaa5f9b40696c77540057413f4b826a08edfa7b",
  "src/vendor/pdfjs/cmaps/78-RKSJ-V.bcmap": "53cb6d560ab377da48cf65d6dcacb0bdb31f13fab7066c580de38c12a73a7ff9",
  "src/vendor/pdfjs/cmaps/78-V.bcmap": "289000f02fd34872b6975503217f33abae6bee676e7d28f640473a67c8db1712",
  "src/vendor/pdfjs/cmaps/78ms-RKSJ-H.bcmap": "a2442595218f5f8bd8e1b42188e368587d876cfe0cc4cd87196f077c878f72e2",
  "src/vendor/pdfjs/cmaps/78ms-RKSJ-V.bcmap": "f8ddceba96bfd9d3740bd1789ee30d1f47c78371520a8084f71f7df58f19be0b",
  "src/vendor/pdfjs/cmaps/83pv-RKSJ-H.bcmap": "44040051ec818fe09b9703472bea72efd2759d5eeb5ff0d77c718d6bb5e6d1df",
  "src/vendor/pdfjs/cmaps/90ms-RKSJ-H.bcmap": "c13e043e85ff715b75bb03801e8fd0fb8f3a75e4a48496faa6baaf92b5b48ba1",
  "src/vendor/pdfjs/cmaps/90ms-RKSJ-V.bcmap": "499bb916ce1adbe4289b6e5811f4dc20eb238cdc2ffad20cf26ae56716885bab",
  "src/vendor/pdfjs/cmaps/90msp-RKSJ-H.bcmap": "7b8b3b8bbf821702e9a4df9f3596ce292380c8c1b0925dedadbb4e4b2d80498b",
  "src/vendor/pdfjs/cmaps/90msp-RKSJ-V.bcmap": "6296c2b5c07dca8128e96d5296d621a3268803d4fa0e5812a21e52fe2802aacb",
  "src/vendor/pdfjs/cmaps/90pv-RKSJ-H.bcmap": "fb5103f03d3a34547e18d316e52b6d9b26e485c662999222f84d2ba54c2e4fa8",
  "src/vendor/pdfjs/cmaps/90pv-RKSJ-V.bcmap": "7bcb5ad2ba55b9662ce379e16c2d9cc2b82d621a579807353741172e4af615c2",
  "src/vendor/pdfjs/cmaps/Add-H.bcmap": "a2ffab28b990998181bcca9b0e914bb2207820f100ae31d5c469444892e5ad8e",
  "src/vendor/pdfjs/cmaps/Add-RKSJ-H.bcmap": "b29f4b52e2465d0485856d5e69f1ba69927deb2848d8fd328c8035583b35bb7e",
  "src/vendor/pdfjs/cmaps/Add-RKSJ-V.bcmap": "2aa2232c283a3f5d0997c2834a36cead0b79ce2657944cfeed08140c293460ff",
  "src/vendor/pdfjs/cmaps/Add-V.bcmap": "25125d3b1be64e86b2df5b3344170b45a42bcaa0b46e43a34314ef73c166e542",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-0.bcmap": "8c65be9d51a9f269a547dc12460707aaf4031ab67ebe8a2900f4b4cc6b3e450e",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-1.bcmap": "73152bc1a59cc594b414ac6068be48e5512b96ae85920c40e32a99269fdb0c04",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-2.bcmap": "a1b8d353bdef9584c820464e8f1c9e2013d64ebf433cba0aa831dddf515818c2",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-3.bcmap": "2ffc0c75c79fafde506163d3c08c390d183251009f3fbf6ae50d1167d14b9570",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-4.bcmap": "98a1f470c878c6b9691a4d7aef776af8ac9b55f5587c9fafa00547f3bf655716",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-5.bcmap": "ddd6e29955eb8cb545f2ebd09c628c3bbda5023256eda1b728f743c75fb77829",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-6.bcmap": "317bb2db71e0e5b7b0c47b75de1da915c2e22f65f0c0861507f9ca7ba238f8a2",
  "src/vendor/pdfjs/cmaps/Adobe-CNS1-UCS2.bcmap": "e665837f2197c6bd08cd8955ad4d6932cee2398e2e328b25b00e6bfb3bd72af9",
  "src/vendor/pdfjs/cmaps/Adobe-GB1-0.bcmap": "8b81cce8a11d510e505704953cfa4e4ab080c1a0cab991145a3512ee433946b9",
  "src/vendor/pdfjs/cmaps/Adobe-GB1-1.bcmap": "0426983081788ec7202703e71f1efa4b860f75b936994236010b39d89251a81e",
  "src/vendor/pdfjs/cmaps/Adobe-GB1-2.bcmap": "e67b37a83b160ab3831306a71a605893b24454ee81ac9b6123bf2d3984d268d5",
  "src/vendor/pdfjs/cmaps/Adobe-GB1-3.bcmap": "aa299afc3e12a28726147305f191be28c7498078c8b182ece7886ac79cd99078",
  "src/vendor/pdfjs/cmaps/Adobe-GB1-4.bcmap": "8fbd7d74c2ddb1350c1cecce54a73fde3f5453093d4bed445283ec0033d2097f",
  "src/vendor/pdfjs/cmaps/Adobe-GB1-5.bcmap": "c22cb2fcff24112fa31dab2111bdc51957006576d31aad5a25e67793ac01428c",
  "src/vendor/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap": "20507620260c0c935c35afc1e70e5888aa7125d5ec7ffc03cef1959feb2c1641",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-0.bcmap": "464f08905236f5703b1f5cf8358767c8b18e6bcc808840d081f1de2c7ab38134",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-1.bcmap": "4c823848722187d1ffe75ae3f5f9126ccd2d7895a05fad14c919fb119e037008",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-2.bcmap": "7810fb808e367e70429e90a9478fe6a3fdc3e214f25c7582ce9c2da6a242315c",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-3.bcmap": "84deb1828711ad3d390c9899c38abce1bf619d65ff7bf1a326ec95acc45f08f8",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-4.bcmap": "3f8a4f974919c2b8bae5d10175ffa2673be140481e00840542c85d48ef184067",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-5.bcmap": "1d3ce4ff28d977f8cf37a912ae4ec811f4175c3167b1ec0b2567feec3e79e1db",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-6.bcmap": "5609797b9401b30be72ef9645da62a87829f058c3be4b5c623383119f584b1d9",
  "src/vendor/pdfjs/cmaps/Adobe-Japan1-UCS2.bcmap": "66c5d0dc4964f4093e77b194023f3a0f689324028ec8330e1e1d0570bcba7c2f",
  "src/vendor/pdfjs/cmaps/Adobe-Korea1-0.bcmap": "dfb8c3874f0e5a8c3acf597d2c12d2b63e90bc5e4f0fce990ec4c56077d80b32",
  "src/vendor/pdfjs/cmaps/Adobe-Korea1-1.bcmap": "62f277b7b1c441c007797ae707d5c37258d029ce4661a2b911e2e1ee35e6adc1",
  "src/vendor/pdfjs/cmaps/Adobe-Korea1-2.bcmap": "1d77068af462f96d7ad28ad7e7d43eef6423c685b479d7dc25ff5df38db0380d",
  "src/vendor/pdfjs/cmaps/Adobe-Korea1-UCS2.bcmap": "857b723088be97255053562bfa41bd1075a7f7910d3bab59a0645c8bbc7060ff",
  "src/vendor/pdfjs/cmaps/B5-H.bcmap": "718ad0ffbef4c34f8f3f31292c462e519cd567a5511fc8b346c60010d64f4ef9",
  "src/vendor/pdfjs/cmaps/B5-V.bcmap": "b5c37383517477620ced927b6b4ffd4f4cc6230d8051b5b46a21d6768e07f7d8",
  "src/vendor/pdfjs/cmaps/B5pc-H.bcmap": "bab6028aead1d6149400e904ab10cfd319082d826473ed4c582c8eeed920f17e",
  "src/vendor/pdfjs/cmaps/B5pc-V.bcmap": "41543142b9767f3b76133899fc8453282b01ad3c653acaeea42d78c5a7d08c63",
  "src/vendor/pdfjs/cmaps/CNS-EUC-H.bcmap": "e8f89cd61e6486b948205da46499d659ed0aed949b7095fd3c8e95ffe2b0e7a9",
  "src/vendor/pdfjs/cmaps/CNS-EUC-V.bcmap": "cae422bec2ac6dbe86bf921cec942bacd2d0b733ffcca5f91b3ba14e917025a0",
  "src/vendor/pdfjs/cmaps/CNS1-H.bcmap": "e8487971ab20cd16f3de3e8ac56ec994b72b658ad113f2818239dfd5108f501a",
  "src/vendor/pdfjs/cmaps/CNS1-V.bcmap": "42df8076aaa7574505e7304af83a3323ec032c4177d64b1309db8c043d594a8a",
  "src/vendor/pdfjs/cmaps/CNS2-H.bcmap": "bc6024d274d440f0625c69e25f37036ef6cb6689432ceaa160d3432a2a716ca7",
  "src/vendor/pdfjs/cmaps/CNS2-V.bcmap": "2e4f70a8afd23a121030fc2e5b5f3816e903b11e7ba8b8c09654b31c80399c38",
  "src/vendor/pdfjs/cmaps/ETHK-B5-H.bcmap": "d2f10fa519336bc4efcc7b6deb9604b75429946b40d82e311cb3a97a1994c89a",
  "src/vendor/pdfjs/cmaps/ETHK-B5-V.bcmap": "1fea3fd0d9f0f679f80505800851ef2e4131d81127e18c006938ffa2f4c8b247",
  "src/vendor/pdfjs/cmaps/ETen-B5-H.bcmap": "87ee6b3f5bfda5fe26fa35431264c7d73070d10dbbf398a75185d63ae322c18d",
  "src/vendor/pdfjs/cmaps/ETen-B5-V.bcmap": "47dc0d2c21e3bde317947aec1675ceabc1d5460a60bf9c24334b8c407a17172c",
  "src/vendor/pdfjs/cmaps/ETenms-B5-H.bcmap": "d5f5a73da4173b7da9a3a20e16f26f9cd5d12deb1553409919e0cec6fd37fdee",
  "src/vendor/pdfjs/cmaps/ETenms-B5-V.bcmap": "18252fca90f472f479af1bddd60d6ab51c8e1b55dcf6845951426504934543e0",
  "src/vendor/pdfjs/cmaps/EUC-H.bcmap": "f9939cd57fccdc65c5d9f4c205fd497ebdbd283643308da5663801a8c1d9c595",
  "src/vendor/pdfjs/cmaps/EUC-V.bcmap": "1283a50a706507c4436da83ede9ad7a4440be25378f2e96f6c81a430081426a3",
  "src/vendor/pdfjs/cmaps/Ext-H.bcmap": "4000ed4e61a1c668ef453bbd0603cfa383defa793abd46a57ed870d7f527350b",
  "src/vendor/pdfjs/cmaps/Ext-RKSJ-H.bcmap": "e0d2f0df337660e73813238dd4a725f11f0621b90f3273857db253d0e7694caa",
  "src/vendor/pdfjs/cmaps/Ext-RKSJ-V.bcmap": "f617a22b6d67febb187990952006c91a9f5a4db21155d268c656252d0c21985d",
  "src/vendor/pdfjs/cmaps/Ext-V.bcmap": "c2087fb845a9e3acea0c2922cd40e6af67e11957bec74dcd597f1285edd490ce",
  "src/vendor/pdfjs/cmaps/GB-EUC-H.bcmap": "928bad06fd84a48f5ba7150d7716609119fb660f2aaa73eccad81ddab9b9d203",
  "src/vendor/pdfjs/cmaps/GB-EUC-V.bcmap": "a9ad88ac2479da529b16dc48abc5952332e27bc355335f91df5729a587533324",
  "src/vendor/pdfjs/cmaps/GB-H.bcmap": "1018c777a8910b5bb46d7d54a4aee9d51ca5cff8addb2b41c969d9101cb3fd1c",
  "src/vendor/pdfjs/cmaps/GB-V.bcmap": "0b96789143c0bbf9f1641ae7165b3456dccd14dabffcbb0bd654d5bf6f94f863",
  "src/vendor/pdfjs/cmaps/GBK-EUC-H.bcmap": "2103fed28650ede096a2281104a1a8a4304dae0db414342c636867522307123b",
  "src/vendor/pdfjs/cmaps/GBK-EUC-V.bcmap": "a7fd35dd14d9dbdb955f34e6c0630618b6620dfd09d4283b2f65a65ce77fcaea",
  "src/vendor/pdfjs/cmaps/GBK2K-H.bcmap": "3d919ae72af16c5cc6846ec87a4326a9f125e493c59d3628429d35c2c95fe8c4",
  "src/vendor/pdfjs/cmaps/GBK2K-V.bcmap": "b927fdfd595c07ce9158bf2ec13f4641b2e83b01c70989dadfabd6ed7c6ac2dc",
  "src/vendor/pdfjs/cmaps/GBKp-EUC-H.bcmap": "d15ebd8e81fb4fe8a244f1b1e877922e03500ac69eddf5001093e502430451d2",
  "src/vendor/pdfjs/cmaps/GBKp-EUC-V.bcmap": "fdc736d46e642625dccc8ad8c59f2c69fc7db7a13f2e799c6c6b779e707bb97a",
  "src/vendor/pdfjs/cmaps/GBT-EUC-H.bcmap": "dc5f44e48a39f3367ae28665027d8ab1d8cedb5a9dcc5068a900acd6709f60f9",
  "src/vendor/pdfjs/cmaps/GBT-EUC-V.bcmap": "a1ad24e63653b8aa388c18fa5e498f007564e43dde699a9f91ccb4645c999be8",
  "src/vendor/pdfjs/cmaps/GBT-H.bcmap": "8afda745a505763f3ff54c8126eeb48ef376ea9ed07d9f42ff9a22c5c547ec57",
  "src/vendor/pdfjs/cmaps/GBT-V.bcmap": "cdc2ec5c3c7c7033290c9a8894878202f08674eb9b1ae7d36218430326768771",
  "src/vendor/pdfjs/cmaps/GBTpc-EUC-H.bcmap": "7b23e2f7bfdb6c918f567b7324bf858f398bd8cd5f268d74ece19a3c91bf4f32",
  "src/vendor/pdfjs/cmaps/GBTpc-EUC-V.bcmap": "d7a1b13ead9ab511cf2cd01de6ce8b02aa8e8767e84895337d7a3b67f039f93b",
  "src/vendor/pdfjs/cmaps/GBpc-EUC-H.bcmap": "3c4a4eb82f05abe51f6650985c630e180438bfdd491318f5d20d2ec29236e1c3",
  "src/vendor/pdfjs/cmaps/GBpc-EUC-V.bcmap": "215bdfa2842705624b4cf4cd29b8e3c720f1e192365e0305c11030a424c84d7c",
  "src/vendor/pdfjs/cmaps/H.bcmap": "a0233e21047ec00b852125b243cbcf30abee511155b6d8159c24f944384bc9ee",
  "src/vendor/pdfjs/cmaps/HKdla-B5-H.bcmap": "5242bce18fb13ab4cc59b146a03eba36e4ce42667eeff09e10981a9d2aa4996b",
  "src/vendor/pdfjs/cmaps/HKdla-B5-V.bcmap": "2e0537f786c0791d41a925f72bad2d4e7268aa6cbf15a1400a722672cec38e2c",
  "src/vendor/pdfjs/cmaps/HKdlb-B5-H.bcmap": "fdc8159984bf5dbe475c0d5dfcb621ecee4dea07c38c668bd77f4c679e23b9b3",
  "src/vendor/pdfjs/cmaps/HKdlb-B5-V.bcmap": "b249eb9dcb915ab45057c5d4d7aa55ef88d0efbb092af6bae0b2d4705d139abf",
  "src/vendor/pdfjs/cmaps/HKgccs-B5-H.bcmap": "ab64c7fc5e9b2e97750cc4f269b0da14fd8649e49151b7598c8df86599bac591",
  "src/vendor/pdfjs/cmaps/HKgccs-B5-V.bcmap": "02ebdf7cdffb5395fb21091cd58a013a18ae5388922822f9dc6292ef16b98956",
  "src/vendor/pdfjs/cmaps/HKm314-B5-H.bcmap": "bfd8bbde6b36a9da4c1c902c74121a30d9807a7079a00eeea218be6adc223cef",
  "src/vendor/pdfjs/cmaps/HKm314-B5-V.bcmap": "2a64a815cfb6fdd480674a868762e3d161fda17543b20c9209978559f0667164",
  "src/vendor/pdfjs/cmaps/HKm471-B5-H.bcmap": "49d7c037758826b5b6c0fa329c35bbf25d3943197754e72ecd30c6fb04d745e6",
  "src/vendor/pdfjs/cmaps/HKm471-B5-V.bcmap": "be24c109e78aa4fe3c1f27d30aab3ed0741e783fa1b6b6c2719741072b54b132",
  "src/vendor/pdfjs/cmaps/HKscs-B5-H.bcmap": "08599378f41d96b40537adef6e6edcc4a787bc63f5accf47c026df4905a13914",
  "src/vendor/pdfjs/cmaps/HKscs-B5-V.bcmap": "d073542b7dad1c4cbf01c1af5f0cd13218d1281a491956e310c55702fc8705c4",
  "src/vendor/pdfjs/cmaps/Hankaku.bcmap": "b454701f7aecd7856769016dfd04ca64280a060f2c67a2466d50b4395d24974e",
  "src/vendor/pdfjs/cmaps/Hiragana.bcmap": "2ed669394756dd9458651cd9995ab29ab691ecb7686659003306cdf22767a414",
  "src/vendor/pdfjs/cmaps/KSC-EUC-H.bcmap": "6784e16dbc5861c036c23d3e55f0d4ba0975a3e464da0ee8e49bcfff0be070c4",
  "src/vendor/pdfjs/cmaps/KSC-EUC-V.bcmap": "fdb36bad85e9924823d49db374067988e024cf80fc894711f2c9178951cbbe95",
  "src/vendor/pdfjs/cmaps/KSC-H.bcmap": "c1f6d61f1d3304fd539a65ae72624fa567ecc3853bf52e283958a7a2515b3eee",
  "src/vendor/pdfjs/cmaps/KSC-Johab-H.bcmap": "939993d213f68db763bf156217c217ae23af082b91a0eacecf3d11eb4ff8ef8c",
  "src/vendor/pdfjs/cmaps/KSC-Johab-V.bcmap": "5d61967aac0e666def721e8b8d0fed8f95a879a14f2e76ce516c3d11c621e519",
  "src/vendor/pdfjs/cmaps/KSC-V.bcmap": "d7da5afd9f1fe74816d79c9325f0139a4efb6438664ebfdf9a7aa92f3034360f",
  "src/vendor/pdfjs/cmaps/KSCms-UHC-H.bcmap": "5b70d8f6a4fa9e2283dc649f0ff95d906d56efbee50a20e8d2faec3a8fed078e",
  "src/vendor/pdfjs/cmaps/KSCms-UHC-HW-H.bcmap": "a5e6ba22aceb02fdedee11bfb9ed138463d89e85b87810b9f075b469d936f8ec",
  "src/vendor/pdfjs/cmaps/KSCms-UHC-HW-V.bcmap": "890332a6a26880d463a12f2a6ff048bf9cf7e45077cfb1ca8815b89baa7bf411",
  "src/vendor/pdfjs/cmaps/KSCms-UHC-V.bcmap": "1631b531c9a40c8cbe24c2317dba107362e49fa6e18af620414d627c111d570c",
  "src/vendor/pdfjs/cmaps/KSCpc-EUC-H.bcmap": "709480682c55cedbb0124b9960d78e28febeee0df2e34607d61aac6601647ec7",
  "src/vendor/pdfjs/cmaps/KSCpc-EUC-V.bcmap": "031707887d6fc2378a36cdb6775334fd7a236c3f95048d8436abf43fe26fc49d",
  "src/vendor/pdfjs/cmaps/Katakana.bcmap": "3b6ca6642fbf8822da00d5e58a8aa275216d5c32dbf2bd73e934197fc9fc5c53",
  "src/vendor/pdfjs/cmaps/LICENSE.txt": "aa92ab5a472974865a96fd4a4e9c13bb41bf6fe1b309cb6b8da48bc9e19839a2",
  "src/vendor/pdfjs/cmaps/NWP-H.bcmap": "286c6c9e335da330928a01edc3c97a3a623f1f7f3c42762b0a7dc2f651b1a78f",
  "src/vendor/pdfjs/cmaps/NWP-V.bcmap": "3a75fb7b59adfb172710758c425d8ac6c93fd5360a64dd4afd5dd04e60ab4b4d",
  "src/vendor/pdfjs/cmaps/RKSJ-H.bcmap": "a70de61a22a898f693f02cc011c3e3cff2e10aaa7cddb4661e456a21ae859f78",
  "src/vendor/pdfjs/cmaps/RKSJ-V.bcmap": "68c1a64506471a524ea5cfc3b3a9f8f70031989a6bd95427b1351f33ccf50b06",
  "src/vendor/pdfjs/cmaps/Roman.bcmap": "1c6b3ef9d9e5cb1aa329142ce9414b90f9b6d7f9182a2a9e927378dab8f0d43f",
  "src/vendor/pdfjs/cmaps/UniCNS-UCS2-H.bcmap": "779428116752f34e2490a1941d24e4634c71e3c22d053b811d2090ae2fb3c704",
  "src/vendor/pdfjs/cmaps/UniCNS-UCS2-V.bcmap": "1e5cc184b850ea44abc2df8ae5674279df668e8edf5e2a1a2ea2bd77adbd280f",
  "src/vendor/pdfjs/cmaps/UniCNS-UTF16-H.bcmap": "32ff139b3c7b91d6ad25f994701f3ce7b242906022c418fd73e6493fc228bfe5",
  "src/vendor/pdfjs/cmaps/UniCNS-UTF16-V.bcmap": "278eb1e68d1a236c60ef59472cf0176ee0d45f364285e76ca12419a08d46fb9a",
  "src/vendor/pdfjs/cmaps/UniCNS-UTF32-H.bcmap": "bf26eb67fe19ee5ba915799e80ca72408400aa8342fdf6a244a4f44de8f97336",
  "src/vendor/pdfjs/cmaps/UniCNS-UTF32-V.bcmap": "f7da3caf83ceb1cb37936fa10700d9ba6e9c3f72c5bc9724e3ac79bff0c0179e",
  "src/vendor/pdfjs/cmaps/UniCNS-UTF8-H.bcmap": "2f2a742bcd1a84a148a4a518b9eed51a8f9c6ca5ed3bc5e2e41fff97de5dc2d8",
  "src/vendor/pdfjs/cmaps/UniCNS-UTF8-V.bcmap": "b7c3f10780a8c62dd1c8ff6c30dc1e4e23b6cdc87c3a96fcd514cc98ffd3af9d",
  "src/vendor/pdfjs/cmaps/UniGB-UCS2-H.bcmap": "9201569b402e81ad8860650bd86350c4fa28e5dd5971f05fcacaf40f51de18ed",
  "src/vendor/pdfjs/cmaps/UniGB-UCS2-V.bcmap": "f10282335e4d64203bc2a653a3a47d745ec76c8ae04549f4d50180c1899be216",
  "src/vendor/pdfjs/cmaps/UniGB-UTF16-H.bcmap": "386fd39581245c034da016a92d23f3df1117d169f996100050b264fc09a84e35",
  "src/vendor/pdfjs/cmaps/UniGB-UTF16-V.bcmap": "0473cfbba612b92dd9918f0ff8aee9112897c48e0ffdc0eb82da3144ed8ea84a",
  "src/vendor/pdfjs/cmaps/UniGB-UTF32-H.bcmap": "f48a145dc4e3ed1dca1dde7111716a72306a2a4191ab05c6bae3a5c3a961cd2f",
  "src/vendor/pdfjs/cmaps/UniGB-UTF32-V.bcmap": "106acc49b7118bdef944e32107b4f348238f3929a0a15d3b7aab7b9101535993",
  "src/vendor/pdfjs/cmaps/UniGB-UTF8-H.bcmap": "f217b439c80ee5fa1bc2cf6d1defcc319f8d84483d166a00ee199e05a68588df",
  "src/vendor/pdfjs/cmaps/UniGB-UTF8-V.bcmap": "a64df947632878eacc532fa193c735c92a383b7d66e6f8374ac193af7c64fc63",
  "src/vendor/pdfjs/cmaps/UniJIS-UCS2-H.bcmap": "ad2352f40870880fbf7f8ee5abadff743fbd025fbf9830b8ada472d1c5e4da0b",
  "src/vendor/pdfjs/cmaps/UniJIS-UCS2-HW-H.bcmap": "16e87edca954177c0881c874859d6783220925d821b5cdfb8755b61ebd93f9ce",
  "src/vendor/pdfjs/cmaps/UniJIS-UCS2-HW-V.bcmap": "1973457e2c0192819947e56068625b34fb9a72ecc8a476ce6d7eaae5f73e2e5c",
  "src/vendor/pdfjs/cmaps/UniJIS-UCS2-V.bcmap": "42a133d8e2ce9dd6d2288018e01592d2bf2435b326d39b94ea0b6e6a44ac33d3",
  "src/vendor/pdfjs/cmaps/UniJIS-UTF16-H.bcmap": "f6a89c5688978548c83fcee990e205bc63c74274d5c69b49032a3bd4c49a05ee",
  "src/vendor/pdfjs/cmaps/UniJIS-UTF16-V.bcmap": "c67126fc7c73850855186bb0d6482ac0a365057e0b58778c4ab9f234683fef53",
  "src/vendor/pdfjs/cmaps/UniJIS-UTF32-H.bcmap": "96195950ce0fe24443d8eb426fa6b88534ec421d7bef9046f0b2362809cfba73",
  "src/vendor/pdfjs/cmaps/UniJIS-UTF32-V.bcmap": "ed4dafda402bdd19c4d5d8bf2ab41473c0f86f384552b4c7b963d6627daedeb1",
  "src/vendor/pdfjs/cmaps/UniJIS-UTF8-H.bcmap": "798fb0bf06ab0788d1f6a91c2db7de581612eef03c628f10e8f7ecd8f70ab448",
  "src/vendor/pdfjs/cmaps/UniJIS-UTF8-V.bcmap": "1021611424f913b2df0bfdbe94bd327c04e224ec89d8e821c6501ea3d21f4265",
  "src/vendor/pdfjs/cmaps/UniJIS2004-UTF16-H.bcmap": "710a32d7cb43fd6bd9dbf30da5971f8c941590f74441e208d852c2be0e74cc97",
  "src/vendor/pdfjs/cmaps/UniJIS2004-UTF16-V.bcmap": "3b149aff5c5707b57fb3215d1775852c8b1f413ec0f679ea628f25cf87fe098d",
  "src/vendor/pdfjs/cmaps/UniJIS2004-UTF32-H.bcmap": "8d2658e18741af7937d586a57c89729a6fec0d86121197c1f8518aa58b29cdfb",
  "src/vendor/pdfjs/cmaps/UniJIS2004-UTF32-V.bcmap": "6dd475782f2897648a683c48b2fa015a15b8f06856760bddc8a17a63f418bacb",
  "src/vendor/pdfjs/cmaps/UniJIS2004-UTF8-H.bcmap": "691c614ce432b3e62486efb54e5c84c6da5afe9b51b21253bde4758feb484183",
  "src/vendor/pdfjs/cmaps/UniJIS2004-UTF8-V.bcmap": "40a8c7ea2d46711c5f78fc9a878a7db68b1543ba5cd60ecf14f519a2deb829b7",
  "src/vendor/pdfjs/cmaps/UniJISPro-UCS2-HW-V.bcmap": "6826f94d789d7bf1960668c1c5819c34c9585c1b23152fbc19ee81c7df08524b",
  "src/vendor/pdfjs/cmaps/UniJISPro-UCS2-V.bcmap": "493de9fd1a08f7946065d8ab58f0c3c9fe489f5a0f109f2d05a3169b4bd5789f",
  "src/vendor/pdfjs/cmaps/UniJISPro-UTF8-V.bcmap": "6181d382cf736c5e09492e8be9f26f31fa25b7462253f23ab16646af432cad81",
  "src/vendor/pdfjs/cmaps/UniJISX0213-UTF32-H.bcmap": "692044e1fb33445668632bc9fe7386805c624864be1ddeb29d65bb0c99fc630c",
  "src/vendor/pdfjs/cmaps/UniJISX0213-UTF32-V.bcmap": "dd54e16ca7bffb3a886242549b2bf7d78a277087f7c60d2636f118c21a5b0646",
  "src/vendor/pdfjs/cmaps/UniJISX02132004-UTF32-H.bcmap": "f80ea5a989be30ccda5a8804baef6d3b4b044d2b339bf8b31c671b2466171cf6",
  "src/vendor/pdfjs/cmaps/UniJISX02132004-UTF32-V.bcmap": "94c22bd99e771c5fbe0dd8dc39850570d4db0075074aca13e272813edd7cc57f",
  "src/vendor/pdfjs/cmaps/UniKS-UCS2-H.bcmap": "a1081396ab4adb6f4a5b6c15f896963c244c1c9bcb65ce5616d06096a1b9811c",
  "src/vendor/pdfjs/cmaps/UniKS-UCS2-V.bcmap": "6cab547431958fbdc1d401d06ebd4dd61a73f5509a10f974df32bcbca11a2e43",
  "src/vendor/pdfjs/cmaps/UniKS-UTF16-H.bcmap": "42d35b396286499dfae1737a07adb3a64500df37b426580bfb1d3ea872938519",
  "src/vendor/pdfjs/cmaps/UniKS-UTF16-V.bcmap": "5bdb7390c80dcc136cb47d41dc7460082560969c17322ee739fe3020fb642410",
  "src/vendor/pdfjs/cmaps/UniKS-UTF32-H.bcmap": "3a01ec51ed1b828101351e337ffb8250abe11880032e5210f881170fed2588de",
  "src/vendor/pdfjs/cmaps/UniKS-UTF32-V.bcmap": "dfda895eceaed081af030dbbb962b49629eea817fc3c02bae15db93d0c68acd7",
  "src/vendor/pdfjs/cmaps/UniKS-UTF8-H.bcmap": "3fac9c65145f72d7d42157a3b9c5ed6904632184e6a0888f2b828699afd2002f",
  "src/vendor/pdfjs/cmaps/UniKS-UTF8-V.bcmap": "9ecc6cf30dd354b9778ddba163b6cc7302b087ce9f39d1ba73472d2b75ed13ca",
  "src/vendor/pdfjs/cmaps/V.bcmap": "b9ad1c0c09ff14bca52f9a28a9767eb857ad0e8946e64ba14c7387a7eb69866a",
  "src/vendor/pdfjs/cmaps/WP-Symbol.bcmap": "543923bead225732aba30976690ee89095a19628277b5863efecc2c728d5d7bf",
  "src/vendor/pdfjs/fonts/FoxitDingbats.pfb": "845c752392b6c914fb989c75a08b7792b88f542d2499042ef2889f8c814a16ed",
  "src/vendor/pdfjs/fonts/FoxitFixed.pfb": "b6c8fe53f134b8b6d4578cd2d544df4cee9624c4efa8d51a560fb40ea296101b",
  "src/vendor/pdfjs/fonts/FoxitFixedBold.pfb": "f1b7159702973f54fc86254ea38bcf3712b2a736eb3a0995751e9f4bb45ad603",
  "src/vendor/pdfjs/fonts/FoxitFixedBoldItalic.pfb": "8a000945843bd31add06aee63bf9fd41b7578b4f3242a4b7cd46349ad9d24d4d",
  "src/vendor/pdfjs/fonts/FoxitFixedItalic.pfb": "5007faf8320fa1fcc08b8894b356ad976f60b992ba29ee5272578bbdebaf3876",
  "src/vendor/pdfjs/fonts/FoxitSerif.pfb": "4f57d2b9d884af8f907bf22df6019b52d86cbf6214fdbd02b1ae05472a543f35",
  "src/vendor/pdfjs/fonts/FoxitSerifBold.pfb": "0bdf4b04e964139818d51eda03d566ba999fc3ba2421b1c6c51f9dc969022e80",
  "src/vendor/pdfjs/fonts/FoxitSerifBoldItalic.pfb": "a406cac82583bf98175cb62c87ed5e95c45fbb34eece63a10b0a13e793cb2e10",
  "src/vendor/pdfjs/fonts/FoxitSerifItalic.pfb": "610ae0687198045c4db5d1a6650fd5e92536631706382eb8b72e38df578d0ae9",
  "src/vendor/pdfjs/fonts/FoxitSymbol.pfb": "47967d055530e7357088a08403115425643ec2cdfd6201ba8af0fbd7116c1539",
  "src/vendor/pdfjs/fonts/LICENSE_FOXIT.txt": "b578cdd2345840ada550bd12519533812320d5f1d21cf4c1c7e1b1b0a31c98b7",
  "src/vendor/pdfjs/fonts/LICENSE_LIBERATION.txt": "d2c4d5b3e115a519cb58eb691aa64538397e2611f9ebe801392cf9667997e7dc",
  "src/vendor/pdfjs/fonts/LiberationSans-Bold.ttf": "361c61b82d575c5c35fd9157fda8b0194bcfcd0d88ea8521a4fb5dd53d33dddc",
  "src/vendor/pdfjs/fonts/LiberationSans-BoldItalic.ttf": "a224075ac17495ad0a3af3bc0a419ac0704a8b3fd1095456201fb9b095fc281d",
  "src/vendor/pdfjs/fonts/LiberationSans-Italic.ttf": "832b4406dbef23628800d3aaad21048534ac84d7e3ad955be83b8172ed8ef512",
  "src/vendor/pdfjs/fonts/LiberationSans-Regular.ttf": "f8ace1f892b2bd9dc1792ba7f097fa7588f84fed48321480e04de5390828221f",
  "src/vendor/pdfjs/icc/CGATS001Compat-v2-micro.icc": "73e1ba37d2bad5bab2a964f40a9eed96209666efc067c3322626214bbef234a0",
  "src/vendor/pdfjs/icc/LICENSE.txt": "286e4fd7b447330b2c88e23890e3cd0a9d38cb398d4a59cb247f578ccbda3213",
  "src/vendor/pdfjs/pdf.js": "522ad2c83bc8a0010e7f0cc60d0892b77c8d2bf2c9702dc12288311d94270f42",
  "src/vendor/pdfjs/wasm/LICENSE_JBIG2.txt": "9e66b7f1b934a28b37f3bc4dac97915de1674271e79a0a88182a18ed9731b4d1",
  "src/vendor/pdfjs/wasm/LICENSE_OPENJPEG.txt": "a6af136f3e15038a666b61f376612a07d9a4e48cb7c01adbf3e33b3f14ab49b6",
  "src/vendor/pdfjs/wasm/LICENSE_PDFJS_JBIG2.txt": "aad3cce09842e00e9e11ad5e8fef8cc02fbc3a3768fe2f007443b9cee37aaee5",
  "src/vendor/pdfjs/wasm/LICENSE_PDFJS_OPENJPEG.txt": "717fc62da03292dbb4dd0c8280bd4ce7bb8550dcf31d772bc93455fb50313425",
  "src/vendor/pdfjs/wasm/LICENSE_PDFJS_QCMS.txt": "508a77d2e7b51d98adeed32648ad124b7b30241a8e70b2e72c99f92d8e5874d1",
  "src/vendor/pdfjs/wasm/LICENSE_QCMS.txt": "36d847ae882f6574ebc72f56a4f354e4f104fde4a584373496482e97d52d31bc",
  "src/vendor/pdfjs/wasm/jbig2.wasm": "466f45c2a61a698152fb5400c27e56ff2ceb73dcb71fde3fc366a502308eaab0",
  "src/vendor/pdfjs/wasm/openjpeg.wasm": "7ea4b2b04613370ad4e9c1162da750cc88b4b176eac0d0c164b3caff23fc0a46",
  "src/vendor/pdfjs/wasm/qcms_bg.wasm": "663d86126d5f5fcb1c61490f94353e2a8375660b8c5498ab3ebab5a34b08800e",
  "src/vendor/pdfjs/worker.js": "b4c8353ded0d88d2e2009574a29eb4e0c3ff7e942ecdf51ef5f71566a9667f31",
  "src/view/NotebookView.js": "c4eb14ab03dbfec3c73174de7060c8fef7ac131eaf92b527ba85ceeff5e0b917",
  "src/view/geometry.js": "49bab7e030e43008bf5b6af3ea69dd7bdee5fdf74f5dbbb1aa05ea4339d627f8",
  "src/view/gestures.js": "738c1a1bd0a04fb0774bef4b0aaf20a7825945b967c3393b057f1ce76c931582",
  "src/view/live.js": "c4accdf4b5b5048f955c68542e258ae31ae8f4025a86a9e470af43a2da8448f6",
  "src/view/overlay.js": "0e8d85a8dccf96a089f14fc66b7a131bebf68ac0a8714774046f3d205df9fed2",
  "src/view/pageLayers.js": "a30f8d93ea0fc8e244b79685ad488ec0a04a32529b2e90b203dadfe6520c4b4f",
  "src/view/penClock.js": "540012423c2307f125af73d473b0e4822ff7a495ca12c9a31ae6d76189a5d732",
  "src/view/strokes.js": "078110964804f76b8485218a8341cf554e17d7468c0620a3866d39381e8cdf63",
  "src/view/tiles.js": "ffcfd1e9411a8cd40d26cd1ce46cfc64599791eea3fea31a04de87abd4843d1a"
 }
};

const SCOPE = new URL(self.registration.scope);
const PREFIX = `inknote:${SCOPE.pathname}:`;
const CACHE = MANIFEST && PREFIX + MANIFEST.version;
const isOwn = (name) => name.startsWith(PREFIX) && /^[0-9a-f]+$/.test(name.slice(PREFIX.length));
const LEAVE_MILLIS = 6000;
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

/** 沒有回應時（例如在背景凍結，或是還不會回應的舊版）當成還沒存好。 */
function askToLeave(page) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event) => { port1.close(); resolve(event.data.ok === true); };
    setTimeout(() => { port1.close(); resolve(false); }, LEAVE_MILLIS);
    page.postMessage({ type: 'leave' }, [port2]);
  });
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
    // 換版本會影響所有分頁，另一個分頁可能正在書寫。使用者按下更新時，先請其他分頁存好並離開筆記。
    const others = (await pages()).filter((page) => page.id !== event.source?.id);
    const ok = !others.length || (event.data.asksOthers === true && (await Promise.all(others.map(askToLeave))).every(Boolean));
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
