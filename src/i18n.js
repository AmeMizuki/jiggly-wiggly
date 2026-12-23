const zh = {
  appName: 'jiggly-wiggly', title: 'jiggly-wiggly：讓圖片晃起來', other: 'English', otherLang: 'en',
  open: '換圖片', pickFile: '選擇圖片檔案', drop: '放開就會載入這張圖', canvas: '圖片預覽，可用滑鼠、手指或觸控筆塗抹晃動區域',
  layers: '圖層', layerN: (n) => `圖層 ${n}`, layerAdd: '新增圖層', layerDrop: '刪除圖層', layerHide: '隱藏圖層', layerShow: '顯示圖層',
  center: '中心點', focus: '集中', focusTip: '越高，晃動越集中在中心點附近',
  tools: '筆刷工具', brush: '筆刷', eraser: '橡皮擦', hand: '拖拉', spring: '回彈晃動', springTip: '放手後晃多久', size: '大小', hardness: '硬度',
  hardnessTip: '硬度越低，塗到的地方晃得越輕',
  undo: '復原', redo: '重做', fill: '塗滿', clear: '清空', showArea: '顯示塗抹範圍',
  style: '晃法', adjust: '微調', reset: '還原這個晃法', play: '播放', pause: '暫停',
  jelly: '果凍', bounce: '彈跳', swing: '搖擺', breathe: '呼吸', pull: '拉扯',
  power: '力道', speed: '速度', angle: '方向', sway: '位移', squash: '擠壓', swell: '脹縮', orbit: '繞圈',
  floppy: '柔軟', damping: '衰減', soften: '邊緣柔化',
  valueOf: (n) => `${n}數值`,
  loop: (c, s) => `${s} 秒晃 ${c} 次，頭尾相接`,
  loopPull: (s) => `${s} 秒拉一次再回彈，頭尾相接`,
  output: '輸出', format: '格式', seconds: '長度', fps: '每秒格數', longEdge: '長邊像素', sec: (s) => `${s} 秒`,
  go: (f) => `輸出 ${f}`, working: (p) => `輸出中 ${p}%，點一下取消`,
  zoomIn: '放大', zoomOut: '縮小', zoomFit: '回到完整畫面',
  pasteLabel: '或在這裡貼上圖片、圖片網址', pasteGo: '載入網址', clip: '讀取剪貼簿',
  loading: '圖片下載中', proxy: '改由 images.weserv.nl 代為下載',
  errUrl: '這不是圖片，也不是圖片網址',
  errCors: '這個網站不讓其他網頁直接讀取圖片。可以交給代抓服務，對方會看到這個網址；或先存下圖片再上傳',
  errFetch: '下載不到這張圖片，確認網址是公開的，或先存下圖片再上傳',
  errNotImage: '這個網址打開的是網頁，不是圖片。在圖片上按右鍵選「複製圖片位址」再貼一次',
  errClip: '瀏覽器沒有允許讀取剪貼簿，請直接貼到上面的框',
  errClipEmpty: '剪貼簿裡沒有圖片或圖片網址',
  keysOpen: '快捷鍵', keySwap: '切換筆刷／橡皮擦', keySize: '筆刷大小', keyHardness: '筆刷硬度', keyPreset: '選擇晃法',
  keyPlay: '播放／暫停', keyShow: '顯示塗抹範圍', keyZoom: '放大、縮小、完整畫面', keyPan: '移動畫面', middle: '按住滑鼠中鍵',
  wheel: '滾輪', keyClear: '清空', keyPaste: '貼上圖片或網址', keyExport: '輸出', keyHelp: '開關這張表',
  panes: '面板', panePaint: '塗抹', hintPinch: '。兩指可放大、移動',
  hintSample: '先拿這顆布丁試試：塗過的地方會晃，越靠近中心點晃越大',
  hintEmpty: '從想晃最大的地方開始塗，第一筆落下的位置就是中心點',
  hintLayer: '在新圖層塗另一個區塊，再幫它選晃法',
  hintCenter: '點一下或拖曳來移動中心點，離它越近晃得越大',
  hintHand: '抓住塗過的地方拉一下再放開，拖其他地方可以甩動整張圖',
  hintPull: '在圖片上拉一下，就會換成重播你的拉法',
  hintTaken: '記下這次拉扯了，晃法選「拉扯」就能重播、輸出',
  info: (w, h, f) => `${w} × ${h}，共 ${f} 格`,
  saved: (name, size) => `已下載 ${name}（${size}）`, again: '再下載一次',
  cancelled: '已取消輸出',
  errEmpty: '還沒有會晃的地方，先在圖片上塗一塗，或顯示隱藏的圖層',
  errStill: '目前的設定不會動，把力道或位移調高一點',
  errOpen: '這個檔案打不開，請換一張 JPG、PNG 或 WebP',
  errExport: '輸出失敗，把長邊像素調小再試一次',
  errWebm: '這個瀏覽器不能製作 WebM，請改用 GIF 或 WebP',
  errGl: '這個瀏覽器不支援 WebGL2，請更新或換一個瀏覽器',
};

const en = {
  appName: 'jiggly-wiggly', title: 'jiggly-wiggly: make a picture wobble', other: '中文', otherLang: 'zh-Hant',
  open: 'Change picture', pickFile: 'Choose a picture file', drop: 'Drop to load this picture', canvas: 'Picture preview. Paint the area to wobble with mouse, finger or pen',
  layers: 'Layers', layerN: (n) => `Layer ${n}`, layerAdd: 'New layer', layerDrop: 'Delete layer', layerHide: 'Hide layer', layerShow: 'Show layer',
  center: 'Centre', focus: 'Focus', focusTip: 'Higher keeps the wobble closer to the centre',
  tools: 'Brush tools', brush: 'Brush', eraser: 'Eraser', hand: 'Pull', spring: 'Rebound', springTip: 'How long it keeps wobbling after you let go', size: 'Size', hardness: 'Hardness',
  hardnessTip: 'A softer brush makes the painted area move less',
  undo: 'Undo', redo: 'Redo', fill: 'Fill', clear: 'Clear', showArea: 'Show painted area',
  style: 'Wobble', adjust: 'Fine-tune', reset: 'Reset this wobble', play: 'Play', pause: 'Pause',
  jelly: 'Jelly', bounce: 'Bounce', swing: 'Swing', breathe: 'Breathe', pull: 'Pull',
  power: 'Strength', speed: 'Speed', angle: 'Direction', sway: 'Shift', squash: 'Squash', swell: 'Swell', orbit: 'Orbit',
  floppy: 'Floppy', damping: 'Damping', soften: 'Soft edge',
  valueOf: (n) => `${n} value`,
  loop: (c, s) => `${c} ${c === 1 ? 'wobble' : 'wobbles'} in ${s} s, loops cleanly`,
  loopPull: (s) => `One pull and rebound in ${s} s, loops cleanly`,
  output: 'Export', format: 'Format', seconds: 'Length', fps: 'Frames/s', longEdge: 'Long edge', sec: (s) => `${s} s`,
  go: (f) => `Export ${f}`, working: (p) => `Exporting ${p}%, tap to cancel`,
  zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomFit: 'Show the whole picture',
  pasteLabel: 'Or paste a picture or its web address here', pasteGo: 'Load address', clip: 'Read clipboard',
  loading: 'Downloading the picture', proxy: 'Download it through images.weserv.nl',
  errUrl: 'That is neither a picture nor a picture address',
  errCors: 'This site does not let other pages read its pictures. A download service can fetch it, but it will see the address. Or save the picture and upload it',
  errFetch: 'Could not download this picture. Check that the address is public, or save the picture and upload it',
  errNotImage: 'This address opens a web page, not a picture. Right-click the picture, choose "Copy image address" and paste again',
  errClip: 'The browser did not allow reading the clipboard. Paste into the box above instead',
  errClipEmpty: 'There is no picture or picture address in the clipboard',
  keysOpen: 'Shortcuts', keySwap: 'Swap brush and eraser', keySize: 'Brush size', keyHardness: 'Brush hardness', keyPreset: 'Pick a wobble',
  keyPlay: 'Play or pause', keyShow: 'Show painted area', keyZoom: 'Zoom in, out, whole picture', keyPan: 'Move the picture', middle: 'Middle-button drag',
  wheel: 'Wheel', keyClear: 'Clear', keyPaste: 'Paste a picture or address', keyExport: 'Export', keyHelp: 'Open or close this list',
  panes: 'Panels', panePaint: 'Paint', hintPinch: '. Pinch to zoom and move',
  hintSample: 'Try it on this pudding: painted areas wobble, most of all near the centre mark',
  hintEmpty: 'Start painting where it should wobble most. The first touch sets the centre',
  hintLayer: 'Paint another area on this layer, then pick its own wobble',
  hintCenter: 'Tap or drag to move the centre. The closer to it, the bigger the wobble',
  hintHand: 'Pull a painted area and let go, or drag anywhere else to shake the picture',
  hintPull: 'Pull the picture and your own pull will be replayed instead',
  hintTaken: 'That pull is saved. Pick the "Pull" wobble to replay and export it',
  info: (w, h, f) => `${w} × ${h}, ${f} frames`,
  saved: (name, size) => `Downloaded ${name} (${size})`, again: 'Download again',
  cancelled: 'Export cancelled',
  errEmpty: 'Nothing wobbles yet. Paint on the picture, or show a hidden layer',
  errStill: 'These settings do not move. Raise Strength or Shift',
  errOpen: 'This file could not be opened. Try a JPG, PNG or WebP',
  errExport: 'Export failed. Try again with a smaller long edge',
  errWebm: 'This browser cannot make WebM. Use GIF or WebP instead',
  errGl: 'This browser has no WebGL2. Update it or try another one',
};

const dict = { 'zh-Hant': zh, en };
const stored = () => { try { return localStorage.getItem('lang'); } catch { return null; } };
let lang = stored() in dict ? stored() : navigator.language.startsWith('zh') ? 'zh-Hant' : 'en';

export const t = (key, ...args) => {
  const v = dict[lang][key];
  return typeof v === 'function' ? v(...args) : v;
};

export function applyLanguage(next = lang) {
  lang = next;
  document.documentElement.lang = lang;
  document.title = t('title');
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-aria]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
    if (el.tagName === 'BUTTON') el.title = t(el.dataset.i18nAria) + (el.dataset.key ? ` (${el.dataset.key})` : '');
  }
}

export function toggleLanguage() {
  applyLanguage(t('otherLang'));
  try { localStorage.setItem('lang', lang); } catch { /* private mode: just not remembered */ }
}
