/* MotionCheck Video（旧名 checkEditor） — 複数動画の連結・トリム・キー区間のタイミング編集・構図ガイド */
(() => {
  'use strict';

  // ====================================================================
  // 定数・ユーティリティ
  // ====================================================================
  const MIN_SPEED = 0.1;
  const MAX_SPEED = 16;
  const EPS = 1e-4;

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const round3 = (v) => Math.round(v * 1000) / 1000;
  let uidSeq = 1;
  const uid = () => uidSeq++;

  function fmt(t) {
    if (!isFinite(t)) t = 0;
    const neg = t < 0; t = Math.abs(t);
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return (neg ? '-' : '') + String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0');
  }
  // 伸縮率（After Effects のタイムストレッチと同じ考え方）：2倍 = 2倍の長さ（半分の速さ）。
  // 内部では再生速度 speed（= 1 / 伸縮率）で持つ。
  function fmtStretch(speed) {
    const st = 1 / speed;
    return st.toFixed(2).replace(/\.?0+$/, '') + '倍';
  }
  function parseTime(str) {
    str = String(str).trim();
    if (!str) return NaN;
    const parts = str.split(':').map(Number);
    if (parts.some((p) => !isFinite(p))) return NaN;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }
  // 文字で出せないアイコン（index.html の先頭の <symbol id="…"> を使う。色は文字の色）
  function icon(id, size = 14) {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('class', 'ico');
    s.setAttribute('width', size);
    s.setAttribute('height', size);
    s.setAttribute('aria-hidden', 'true');
    const u = document.createElementNS(NS, 'use');
    u.setAttribute('href', '#' + id);
    s.append(u);
    return s;
  }
  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
    return e;
  }
  /*
   * お知らせ（toast）と、ドラッグ中の数字（showTip）を出す場所：動画ビューの、上の中央（1211v から。それまでは、押したボタンの上・カーソルの上・画面の下）
   *   タイムラインのクリップに重ねないため。ソースの一覧を広げているときも、同じ場所（広げた一覧の上）に出す
   *   ビューが見えていないとき（ダイアログ・人物マスクの画面・字幕エディタなどで隠れている、スクロールで外れている）は null
   */
  function viewSpot() {
    const s = $('#stage'), r = s.getBoundingClientRect(), top = Math.max(0, r.top), bottom = Math.min(window.innerHeight, r.bottom);
    if (r.width < 120 || bottom - top < 80) return null;
    const x = r.left + r.width / 2, e = document.elementFromPoint(x, (top + bottom) / 2);
    return e && (s.contains(e) || e.closest('.clips-panel')) ? { x, y: top + 12, w: r.width - 24 } : null;
  }
  let toastTimer = 0;
  // anchor（押したボタン）：ソースの一覧のボタンなら、そのボタンの近くに出す（クリップには重ならない）。ビューが見えていないときは、どのボタンでも近くに出す。
  // どのボタンを押しても同じ位置になるよう、並び全体の中央にそろえる（アイコンには重ねない）
  function toast(msg, anchor, ms = 1800) {
    let t = $('.toast');
    if (!t) { t = el('div', { class: 'toast' }); document.body.append(t); }
    t.textContent = msg;
    t.classList.remove('anchored', 'in-view');
    t.classList.toggle('multi', String(msg).includes('\n')); // 複数行のお知らせ（改行をそのまま出す）
    t.style.left = t.style.top = t.style.maxWidth = '';
    const at = anchor && anchor.isConnected && anchor.closest('.clips-panel') ? null : viewSpot();
    if (at) {
      const d = $('.drag-tip');
      t.classList.add('in-view');
      t.style.left = at.x + 'px';
      t.style.top = at.y + (d ? d.offsetHeight + 6 : 0) + 'px'; // ドラッグ中の数字が出ていれば、その下
      t.style.maxWidth = Math.min(560, at.w) + 'px';
    } else if (anchor && anchor.isConnected) {
      const group = anchor.closest('.acts, .pc-acts') || anchor;
      const g = group.getBoundingClientRect();
      t.classList.add('anchored');
      const w = t.offsetWidth, h = t.offsetHeight;
      const x = clamp(g.left + g.width / 2 - w / 2, 8, window.innerWidth - w - 8);
      const y = g.top - h - 8 >= 4 ? g.top - h - 8 : g.bottom + 8; // 上に入らなければ下
      t.style.left = x + 'px';
      t.style.top = y + 'px';
    }
    t.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.opacity = '0'; }, ms);
  }
  // claude.ai で公開したページでは、保存はページの downloads 機能を通す。
  // ローカルで開いた場合（window.claude なし）は通常のダウンロードにする。
  const hosted = !!(window.claude && window.claude.use);
  const downloadsP = hosted ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null);
  async function download(blob, name) {
    if (hosted) {
      const dl = await downloadsP;
      if (!dl) { showMessage('この表示ではファイルを保存できません。'); return false; }
      try { await dl.save({ filename: name, data: blob }); return true; }
      catch (e) {
        if (e && e.code === 'declined') return false;
        if (e && e.code === 'rate_limited') { toast('少し待ってからもう一度お試しください'); return false; }
        showMessage('保存できませんでした' + (e && e.message ? `：${e.message}` : ''));
        return false;
      }
    }
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return true;
  }
  // confirm() の代わり：続けるかどうかを聞く（OK のボタンを押したら true）
  function askDialog(msg, okLabel, cancelLabel = 'やめる') {
    return new Promise((resolve) => {
      const okBtn = el('button', { class: 'btn primary', type: 'button' }, okLabel);
      const ngBtn = el('button', { class: 'btn', type: 'button' }, cancelLabel);
      const d = el('dialog', { class: 'ask-dialog' },
        el('p', { class: 'msg', style: 'white-space:pre-wrap;margin:0 0 14px' }, msg),
        el('div', { class: 'dlg-actions' }, okBtn, ngBtn));
      document.body.append(d);
      okBtn.onclick = () => d.close('ok');
      ngBtn.onclick = () => d.close('');
      d.addEventListener('close', () => { d.remove(); resolve(d.returnValue === 'ok'); });
      d.showModal();
    });
  }
  // alert() の代わり（公開ページでは alert が表示されないため）
  function showMessage(msg) {
    let d = $('#msgDialog');
    if (!d) {
      d = el('dialog', { id: 'msgDialog' },
        el('p', { class: 'msg', style: 'white-space:pre-wrap;margin:0 0 14px' }),
        el('form', { method: 'dialog' }, el('button', { class: 'btn primary' }, 'OK')));
      document.body.append(d);
    }
    d.querySelector('.msg').textContent = msg;
    if (!d.open) d.showModal();
  }

  // ====================================================================
  // 状態
  // ====================================================================
  /** @type {Clip[]} 並び順どおりのクリップ */
  /*
   * コンポジションタイムラインの映像トラックは、はじめは A・B・C の 3 本。「＋ 映像」で、D・E… と、いくつでも足せる（1210zz から）。
   *   それぞれに別々のクリップを並べ、重ねて表示する。A・B・C は、いつもある（消せるのは、足したものだけ）
   *   clips      : いま編集中のトラック（activeTrack）のクリップ。ソース表示・編集はこれを使う（左の一覧は、素材 = bin）
   *   stackOrder : 重ねる順番（下から上）
   *   トラックごと: 表示 / 非表示、不透明度、音声 off
   *   再生中の状態: pieces（区間）, total（長さ）, idx（再生位置の区間）, video（映している動画）
   */
  const BASE_TIDS = ['A', 'B', 'C'];
  const TID_RE = /^[A-Z]{1,3}$/;
  const tidAt = (n) => { let t = ''; for (let k = n + 1; k > 0; k = Math.floor(k / 26)) { k--; t = String.fromCharCode(65 + (k % 26)) + t; } return t; }; // 0 → A、25 → Z、26 → AA
  const makeTrackLook = () => ({ visible: true, opacity: 1, muted: false }); // トラックの設定の、はじめの値
  /*
   * マスク（手描きの範囲）：クリップが 1 つずつ持つ（1211w から。それまでは、トラックが 1 つ持って、トラック全体にかかっていた）
   *   c.mask = null か { on, invert, feather, pts, stay }。形と描き方は、webcodecs-export.js の clipMask
   *   変えるときは、中身を書き換えずに、新しいものに入れ替える（画面の更新は、入れ替わったかどうかで見る）
   */
  const hasMask = (c) => !!c && !!c.mask && c.mask.pts.length >= 3;
  const maskLive = (c) => hasMask(c) && c.mask.on;
  const copyMask = (m) => (m ? JSON.parse(JSON.stringify(m)) : null);
  function maskFromDoc(m) {
    if (!m || !Array.isArray(m.pts)) return null;
    const pts = m.pts.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [p[0], p[1]]);
    return pts.length < 3 ? null : { on: !!m.on, invert: !!m.invert, feather: Number.isFinite(m.feather) ? clamp(m.feather, 0, 200) : 0, pts, ...(m.stay ? { stay: true } : {}) };
  }
  // 保存されていたトラックの、クリップの並び。1211v までのプロジェクトは、トラックがマスクを持っているので、同じ見た目になるように、クリップに 1 つずつ写す
  function clipDocs(td) {
    const list = td.clips || [], m = maskFromDoc(td.mask);
    if (!m) return list;
    const moves = (d) => d.flipH || d.flipV || clipHasTf({ tf: { ...tfDefault(), ...(d.tf || {}) }, tfKeys: Array.isArray(d.tfKeys) ? d.tfKeys : [] }); // 動かしているクリップ：前は、マスクは動かなかった
    return list.map((d) => (d.gap || d.mask ? d : { ...d, mask: { ...m, ...(moves(d) ? { stay: true } : {}) } }));
  }
  const trackPool = new Map(); // 名前 → トラック。消したトラックを、元に戻す・もう一度足すときも、同じものを使う
  function makeTrack(id) {
    let tr = trackPool.get(id);
    if (!tr) { tr = { id }; trackPool.set(id, tr); }
    return Object.assign(tr, { clips: [], ...makeTrackLook(), pieces: [], total: 0, idx: -1, video: null, holdWallStart: 0 });
  }
  const tracks = BASE_TIDS.map(makeTrack);
  const trackIds = () => tracks.map((t) => t.id);
  let stackOrder = BASE_TIDS.slice();
  let activeTid = 'A';
  const trackById = (id) => tracks.find((t) => t.id === id);
  const activeTrack = () => trackById(activeTid);
  const allClips = () => tracks.flatMap((t) => t.clips);
  // トラックの一覧を、ids のとおりにそろえる（いまあるものは、中身もそのまま）
  function setTrackList(ids) {
    for (const tr of tracks) if (!ids.includes(tr.id)) { releaseTrack(tr); tr.clips = []; }
    tracks.splice(0, tracks.length, ...ids.map((id) => trackById(id) || makeTrack(id)));
  }
  /*
   * 素材（ソース）の一覧：読み込んだ動画・PNG 連番の置き場（左のパネル）。版 1210zf から
   *   ・中身は、クリップと同じ形（c.bin = true。自分の動画要素を持つ）。タイムライン（トラック）には入らない＝再生・書き出しには出ない
   *   ・タイムラインのクリップは、素材から作る写し（placeSource）。同じ素材を、何度でも置ける。置くのは、素材のイン点〜アウト点
   *   ・素材を一覧から外しても、タイムラインに置いたクリップは残る（クリップは、自分で動画ファイルを開いている）
   *   ・allClips() は、タイムラインのクリップだけ。動画要素を持つものすべて（止める・音量を合わせる など）は everyClip()
   */
  let bin = [];
  const isBin = (c) => !!c && c.bin === true;
  /*
   * 素材のタグと、絞り込み（1210zy から）
   *   ・自動のタグ：素材の種類から決まる（動画・静止画・連番・音声。MP4 の動画には「MP4」、アルファ付きの QuickTime には「MOV」「アルファ」、音声ファイルには「MP3」「WAV」も）。保存しない。外せない
   *   ・自分で付けたタグ：c.tags（文字の配列）。プロジェクトに保存する。元に戻す（Ctrl+Z）も効く
   *   ・絞り込み（srcFilter）：検索の言葉（名前とタグ。空白で区切ると、全部を含むもの）と、押したタグ。
   *     種類のタグ（動画・静止画・連番・音声）どうしは「どれか」、ほかのタグは「全部付いているもの」。並び・保存・再生には関わらない
   *   ・srcPick：一覧で一緒に選んでいる素材（Ctrl・Shift を押しながらのクリック）。まとめてタグを付ける・まとめて置く
   */
  const SRC_KINDS = ['動画', '静止画', '連番', '音声'], AUTO_TAGS = [...SRC_KINDS, 'プロジェクト', 'まとめ', 'MP4', 'MOV', 'アルファ', 'MP3', 'WAV'];
  const isMovSeq = (c) => !!(c && c.seq && c.seq.mov); // アルファ付きなどの QuickTime（quicktime.js。1211d から）：1 枚ずつ取り出すので、作りは連番と同じ
  /*
   * プロジェクトの素材（1211e から）：プロジェクトファイル（.mcvproj）を、1 本の動画の素材にしたもの。
   *   nests：その素材の File → { name, doc, key, handle, handles, mtime, newer, res, seq, clear, video, made }（作りは、下の「プロジェクトを、1 本の素材にする」）
   *     made：プロジェクトファイルではなく、タイムラインのクリップを「まとめる」で 1 本にしたもの（1211u から）
   *   1211t から：動画にせず、中のタイムラインを、そのまま映す（seq.comp。comp.js）。File は、中身のない目印。video = true なら、これまでどおり、作った動画
   */
  const isComp = (c) => !!(c && c.seq && c.seq.comp); // 動画にしていない、プロジェクトの素材
  const silentSeq = (c) => !!(c && c.seq && !c.seq.comp); // 音声を持てない素材（連番・静止画・アルファ付きの QuickTime）
  const seqVideo = (seq) => (seq.makeVideo ? seq.makeVideo() : new window.ImageSequence.SeqVideo(seq)); // video 要素の代わり
  const nests = new WeakMap();
  const nestOf = (c) => (c && c.file ? nests.get(c.file) || null : null);
  const NEST_TITLE = 'プロジェクトを素材にしています';
  const srcFilter = { q: '', tags: new Set() };
  const srcPick = { ids: new Set(), anchor: null };
  const tagNorm = (t) => String(t).normalize('NFKC').toLowerCase();
  const isMp4 = (c) => !!c.file && (/\.mp4$/i.test(c.file.name || '') || c.file.type === 'video/mp4');
  /*
   * 音声ファイル（mp3・wav など。1211a から）
   *   ・素材（左の一覧）に入る。c.snd = true（中身は、動画と同じ video 要素。絵がないだけなので、ソース表示での再生・イン点・アウト点は、動画と同じ）
   *   ・タイムラインでは、クリップではなく、♪ の段の「音のブロック」になる（aclips。a.snd = true。placeSound）
   */
  const SND_RE = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac)$/i;
  const isSoundFile = (f) => SND_RE.test(f.name || '') || (/^audio\//.test(f.type || '') && !/\.(mp4|mov|m4v|webm|mkv|ogv|avi)$/i.test(f.name || ''));
  const sndTag = (c) => (/\.mp3$/i.test(c.name) ? ['MP3'] : /\.wav$/i.test(c.name) ? ['WAV'] : []);
  const autoTags = (c) => (nestOf(c) ? [nestOf(c).made ? 'まとめ' : 'プロジェクト'] : c.snd ? ['音声', ...sndTag(c)] : c.still ? ['静止画'] : isMovSeq(c) ? ['動画', 'MOV', ...(c.seq.mov.has ? ['アルファ'] : [])] : c.seq ? ['連番'] : isMp4(c) ? ['動画', 'MP4'] : ['動画']);
  const srcTags = (c) => [...autoTags(c), ...(c.tags || [])];
  // 入力した文字を、タグに分ける（空白・読点・コンマで区切る。先頭の # は取る）
  const parseTags = (text) => [...new Set(String(text).normalize('NFC').split(/[\s,，、]+/).map((t) => t.replace(/^[#＃]+/, '').slice(0, 40)).filter(Boolean))];
  const everyClip = () => [...allClips(), ...bin];
  const anyMedia = () => bin.length > 0 || tracks.some((t) => t.clips.length > 0);
  const trackOf = (c) => (c && trackById(c.track)) || activeTrack();
  let clips = tracks[0].clips;
  /** id → Clip（削除後も undo 用に保持） */
  const clipById = new Map();

  const state = {
    mode: 'source',            // 'source' | 'program'
    selectedId: null,          // 選択クリップ
    selOkey: null,             // 選んでいる、クリップの不透明度のキー（opKeys の id。選んでいなければ null）
    selVkey: null,             // 選んでいる、音量のキー（aclips の vkeys の id。選んでいなければ null）
    selAudio: null,            // 選んでいる、分離した音のブロック（aclips の id。選んでいなければ null）
    selectedKeyId: null,       // 選択キー
    selectedSeg: 0,            // 選択区間 index（クリップ内）
    playing: false,
    progT: 0,                  // 全体（連結後）の現在時刻
    pieceIdx: -1,
    holdWallStart: 0,
    exporting: null,
  };

  // コンポジション設定（環境設定の「コンポジション設定」タブ）。このブラウザに覚えておく
  const REC_PREFS_KEY = 'checkEditor.recPrefs';
  const RES_PRESETS = ['auto', '1920x1080', '1280x720', '3840x2160', '1080x1920', '1080x1080', '1080x1350', 'custom'];
  const recPrefs = (() => {
    try { const v = JSON.parse(localStorage.getItem(REC_PREFS_KEY) || 'null'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
  })();
  const viewDragOk = (v) => { const n = Math.round(+v); return n >= 1 ? Math.min(n, 100) : 1; };
  const settings = {
    res: RES_PRESETS.includes(recPrefs.res) ? recPrefs.res : 'auto',
    customW: recPrefs.customW >= 16 ? Math.round(recPrefs.customW) : 1920, customH: recPrefs.customH >= 16 ? Math.round(recPrefs.customH) : 1080,
    fit: recPrefs.fit === 'cover' ? 'cover' : 'contain', fps: [24, 30, 60].includes(recPrefs.fps) ? recPrefs.fps : 30,
    noAudio: recPrefs.noAudio === true, // 完成動画から音声をすべて削除
    // 読み込んだ素材の音声を、はじめは off にしておくか。1211s から、はじめは on。
    //   前の版の clipMuted は、ほかの設定を変えただけでも「off」と保存されていて、自分で選んだのか区別できないので、別の名前（srcMuted）で覚え直す
    clipMuted: recPrefs.srcMuted === true,
    // 読み込んだ素材を、タイムライン（編集中のトラックの最後）にも並べるか（環境設定の「一般」）。null = 決めていない：スマホ用の画面のときだけ並べる（autoPlaceOn）
    autoPlace: (() => { try { const v = localStorage.getItem('checkEditor.autoPlace'); return v === '1' ? true : v === '0' ? false : null; } catch { return null; } })(),
    imgFormat: (() => { try { return localStorage.getItem('checkEditor.imgFormat') === 'jpg' ? 'jpg' : 'png'; } catch { return 'png'; } })(), // 「画像保存」の形式（環境設定の「一般」で選ぶ）
    viewDrag: (() => { try { return viewDragOk(localStorage.getItem('checkEditor.viewDrag')); } catch { return 1; } })(), // 動画ビューを左右にドラッグしたとき、20px ごとに進むフレーム数（環境設定の「一般」）
    badge: true,               // クリップ尺の倍率を表示（最初は右上）
    frameNo: true,             // クリップのフレーム番号を表示（最初は左下）
    // 重ねて表示を置く隅（'tl' 左上 / 'tr' 右上 / 'bl' 左下 / 'br' 右下）。環境設定の「重ねて表示」で選び、このブラウザに覚えておく
    ...(() => {
      const def = { badgePos: 'tr', frameNoPos: 'bl', pipPos: 'tl' };
      try {
        const v = JSON.parse(localStorage.getItem('checkEditor.ovPos') || 'null');
        const ps = v && [v.badgePos, v.frameNoPos, v.pipPos];
        if (ps && ps.every((p) => ['tl', 'tr', 'bl', 'br'].includes(p)) && new Set(ps).size === 3) return { badgePos: v.badgePos, frameNoPos: v.frameNoPos, pipPos: v.pipPos };
      } catch { /* 覚えていない・読めない */ }
      return def;
    })(),
    rulerUnit: (() => { try { return localStorage.getItem('checkEditor.rulerUnit') === 'sec' ? 'sec' : 'frames'; } catch { return 'frames'; } })(), // コンポジションタイムラインの目盛り：'frames'（フレーム）/ 'sec'（秒）
    pip: false,                // サムネイル表示（小窓。最初は非表示・左上）
    pipScale: 0.3333,          // 元動画の大きさ（縦横の倍率。0.3333 = 画面の1/9）
    pipTrack: 'orig',          // 小窓に出すもの：'orig'（元の速さの元動画）/ トラックの名前（そのタイムライン）
  };

  const guides = {
    enabled: true,
    thirds: true, phi: false, diagonals: false, center: false, triangles: false, spiral: false,
    dynamic: false, dsGrid: false,
    spiralOrient: 0, grid: false, gridCols: 4, gridRows: 4, safe: false,
    maskRatio: 0, color: '#ffffff', opacity: 0.7, width: 1,
  };

  /*
   * Clip
   *  in/out        : トリム範囲（ソース秒）
   *  startSpeed    : イン点から最初のキーまでの区間の速度
   *  keys[]        : { id, t, speed（このキーから次の区切りまでの速度）, hold（このキーで静止する秒数） }
   *  holdStart/End : 先頭・末尾の静止秒数
   *  tf / tfKeys   : 動き（位置・スケール・回転）のアニメーション（tfAt 参照）
   *  op / opKeys   : クリップの不透明度のアニメーション（opAt 参照）
   */
  // seq を渡すと PNG 連番のクリップ（image-sequence.js の SeqVideo が video 要素の代わり）
  function createClip(file, seq) {
    let url = null, video;
    if (seq) video = seqVideo(seq);
    else {
      url = URL.createObjectURL(file);
      video = document.createElement('video');
      video.src = url;
      video.preload = 'auto';
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
    }
    installSeekChain(video);
    video.addEventListener('seeked', () => { video._shownTime = video.currentTime; });
    const clip = {
      id: uid(), file, name: seq ? seq.name : nests.has(file) ? nests.get(file).name : file.name, size: seq ? seq.size : file.size, url, video,
      seq: seq || null,          // PNG 連番：{ files, fps, ... }（動画なら null）
      duration: 0, width: 0, height: 0, ready: false,
      in: 0, out: 0, startSpeed: 1, holdStart: 0, holdEnd: 0, keys: [],
      muted: !!settings.clipMuted && !nests.has(file), volume: 1, // 音声は、はじめは on（環境設定で変えられる）。プロジェクトの素材は、いつも on（音の on / off は、中のプロジェクトで決めてある）。プロジェクトを開いたときは、保存した値に戻す
      flipH: false, flipV: false, // 左右反転・上下反転
      reverse: false,            // 逆再生（後ろから前へ映す。音声は出さない）
      tf: { x: 0, y: 0, s: 1, r: 0 }, tfKeys: [], marks: [], // 動き（位置・スケール・回転）。tfAt 参照
      op: 1, opKeys: [],         // 不透明度（0〜1）。opAt 参照
      key: keyDefault(),         // 色抜き（キーイング）：{ on, color, tol, soft }
      pm: null,                  // 人物マスク：{ id, mode, grow, soft, fit }（中身は person-mask.js の store）
      mask: null,                // マスク（手描きの範囲）：{ on, invert, feather, pts, stay }。hasMask のところを参照
      track: activeTid,          // 入っているトラックの名前
      thumbs: [], thumb: '',
      scrub: null,               // スクラブ用の作り置き画像（buildScrubCache 参照）
      hasAudio: seq ? !!(seq.comp && seq.comp.hasAudio) : null, // true / false（音声トラックなし）/ null（不明）。連番は音声なし
      audio: null,
    };
    video._clip = clip;
    clipById.set(clip.id, clip);
    if (!seq) detectAudio(file).then((v) => {
      if (v != null) { clip.hasAudio = v; refreshAll(); }
    }).catch(() => {});
    return clip;
  }

  /*
   * 動画ファイルに音声トラックが入っているかを、コンテナの情報から調べる。
   *  MP4 / MOV : hdlr ボックスのハンドラ種別が 'soun' のトラックがあるか
   *  WebM / MKV: 最初の Cluster より前の CodecID が 'A_' で始まるトラックがあるか
   * 判定できない形式・構造のときは null（不明）を返す。
   */
  async function detectAudio(file) {
    const CH = 8 * 1024 * 1024;
    const read = async (a, b) => new Uint8Array(await file.slice(a, b).arrayBuffer());
    const head = await read(0, Math.min(file.size, CH));
    if (head.length < 16) return null;
    const isMp4 = head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70; // 'ftyp'
    const isMkv = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (isMp4 || /\.(mov|qt)$/i.test(file.name)) {
      const parts = [head];
      if (file.size > CH) parts.push(await read(Math.max(CH, file.size - CH), file.size)); // moov が末尾にある場合
      let sawHandler = false;
      for (const b of parts) {
        for (let i = 0; i + 16 <= b.length; i++) {
          if (b[i] !== 0x68 || b[i + 1] !== 0x64 || b[i + 2] !== 0x6c || b[i + 3] !== 0x72) continue; // 'hdlr'
          const t = String.fromCharCode(b[i + 12], b[i + 13], b[i + 14], b[i + 15]);
          if (t === 'soun') return true;
          if (t === 'vide') sawHandler = true;
        }
      }
      return sawHandler ? false : null;
    }
    if (isMkv) {
      let end = head.length;
      for (let i = 0; i + 4 <= head.length; i++) {
        if (head[i] === 0x1f && head[i + 1] === 0x43 && head[i + 2] === 0xb6 && head[i + 3] === 0x75) { end = i; break; } // Cluster
      }
      let sawVideo = false;
      for (let i = 0; i + 4 <= end; i++) {
        if (head[i] !== 0x86 || (head[i + 1] & 0x80) === 0 || head[i + 3] !== 0x5f) continue; // CodecID
        if (head[i + 2] === 0x41) return true;   // 'A_'
        if (head[i + 2] === 0x56) sawVideo = true; // 'V_'
      }
      return sawVideo && end < head.length ? false : null;
    }
    return null;
  }

  // クリップ内の区間（キーで区切られた範囲）
  function clipSegments(c) {
    const keys = c.keys.filter((k) => k.t > c.in + EPS && k.t < c.out - EPS).sort((a, b) => a.t - b.t);
    const bounds = [c.in, ...keys.map((k) => k.t), c.out];
    const segs = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      segs.push({
        index: i,
        a: bounds[i], b: bounds[i + 1],
        speed: i === 0 ? c.startSpeed : keys[i - 1].speed,
        startKey: i === 0 ? null : keys[i - 1],
        endKey: i < keys.length ? keys[i] : null,
      });
    }
    return segs;
  }
  function setSegSpeed(c, seg, speed) {
    speed = clamp(speed, MIN_SPEED, MAX_SPEED);
    if (seg.startKey) seg.startKey.speed = speed; else c.startSpeed = speed;
  }
  /*
   * フレームの単位
   *   完成動画は settings.fps のフレームの並び。区間（再生・静止）の長さは必ず整数フレームにする。
   *   秒で持っている値（伸縮率から出る長さ、静止の秒数）は、ここでフレーム数に四捨五入する。
   *   こうすると、カットの切れ目が必ずフレームの境目に来て、合計も整数フレームになる（書き出しと表示が1フレームずれない）。
   */
  const toFrames = (sec) => Math.round(sec * settings.fps);
  const snapOut = (t) => Math.round(t * settings.fps) / settings.fps; // 完成動画のフレームの境目へ
  // 再生する区間のフレーム数（最低1フレーム。静止画・空白のクリップは再生区間を持たない）
  const playFrames = (c, sec) => (c.still || c.gap || sec <= EPS ? 0 : Math.max(1, toFrames(sec)));
  function clipOutFrames(c) {
    let n = toFrames(c.holdStart) + toFrames(c.holdEnd);
    for (const s of clipSegments(c)) n += playFrames(c, (s.b - s.a) / s.speed) + (s.endKey ? toFrames(s.endKey.hold) : 0);
    return n;
  }
  function clipOutDuration(c) { return clipOutFrames(c) / settings.fps; }

  /*
   * 元の動画のフレームの区切り
   *   srcBounds(c)[j] = j 番目（0 から）のフレームが始まる時刻。最後の要素はクリップの終わり。
   *   動画：ファイルの各フレームの時刻（frameTimes）。PNG 連番：1枚ずつ。分からない形式：出力の fps で割る。
   *   イン点・アウト点・キーは、必ずこの区切りの上に置く（フレームの途中には置かない）。
   */
  function srcBounds(c) {
    const key = c.seq ? 'seq' : c.frameTimes && c.frameTimes.length ? 'ft' : 'fps' + settings.fps;
    if (c._bounds && c._boundsKey === key && c._boundsDur === c.duration) return c._bounds;
    let b;
    if (c.seq) {
      const n = c.seq.files.length;
      b = Float64Array.from({ length: n + 1 }, (_, j) => j / c.seq.fps);
    } else if (key === 'ft') {
      const ft = c.frameTimes, n = ft.length;
      b = new Float64Array(n + 1);
      b.set(ft);
      b[0] = 0; // 最初のフレームは 0 秒から映る
      b[n] = Math.max(c.duration, ft[n - 1] + 1e-3);
    } else {
      const fps = settings.fps, n = Math.max(1, Math.round(c.duration * fps));
      b = Float64Array.from({ length: n + 1 }, (_, j) => Math.min(c.duration, j / fps));
      b[n] = c.duration;
    }
    c._bounds = b; c._boundsKey = key; c._boundsDur = c.duration;
    return b;
  }
  const srcFrameCount = (c) => srcBounds(c).length - 1;
  // t にもっとも近い区切りの番号（0 〜 フレーム数）
  function nearestBound(c, t) {
    const b = srcBounds(c);
    let lo = 0, hi = b.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; }
    return t - b[lo] <= b[hi] - t ? lo : hi;
  }
  // t に映っているフレームの番号（0 から。t 以前で最も新しいフレーム。書き出しと同じ選び方）
  function srcFrameAt(c, t) {
    const b = srcBounds(c);
    let lo = 0, hi = b.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t + 0.0005) lo = m; else hi = m; }
    return Math.min(lo, b.length - 2);
  }
  // 元の動画のフレームレート（表示用）
  function srcFps(c) {
    if (c.seq) return Math.round(c.seq.fps * 1000) / 1000;
    const ft = c.frameTimes;
    if (ft && ft.length > 1) return Math.round(((ft.length - 1) / (ft[ft.length - 1] - ft[0])) * 100) / 100;
    return null;
  }

  // ====================================================================
  // 動き（位置・スケール・回転）のアニメーション
  // ====================================================================
  /*
   *  c.tf     : キーがないときの値
   *  c.tfKeys : [{ id, t, x, y, s, r, ease }]
   *     t    : クリップの頭からの時間（完成後の秒。静止や伸縮も含めた、コンポジションタイムライン上の時間）
   *     x, y : 画面の中心からのずれ（画面の幅・高さに対する割合。0.1 = 幅の10%右 / 高さの10%下）
   *     s    : 倍率（1 = 100%）   r : 回転（度、時計回り）
   *     ease : このキーの前後をなめらかに動かす（イーズイン・アウト）
   *  キーとキーの間は補間する。最初のキーより前・最後のキーより後は、そのキーの値のまま。
   *  プレビュー（コンポジション表示）、実時間で録画、フレーム落ちなしの書き出し、ffmpeg のすべてに入る。
   */
  const keyDefault = () => ({ on: false, color: '#ffffff', tol: 20, soft: 15 }); // 色抜きの初期値（白を抜く）
  const TF_PROPS = ['x', 'y', 's', 'r'];
  const tfDefault = () => ({ x: 0, y: 0, s: 1, r: 0 });
  const tfPick = (k) => ({ x: k.x, y: k.y, s: k.s, r: k.r });
  const tfTool = { on: false, sig: '', hover: null, drag: null }; // プレビューをドラッグして動かすツール
  const maskTool = { on: false, sig: '', mask: null, drawing: null }; // クリップのマスク（手描きの範囲）を描くツール
  const keyPick = { clip: null };          // 色抜きの色を、プレビューから拾っている最中のクリップ
  let tfVersion = 0;                      // 動きを変えるたびに増やす（表示の更新用）
  function tfSorted(c) { return c.tfKeys.slice().sort((a, b) => a.t - b.t); }
  // 0→1 の補間カーブ。a, b は始点・終点での傾き（1 = 直線のまま、0 = なめらかに止まる）
  function easeCurve(u, a, b) {
    const u2 = u * u, u3 = u2 * u;
    return a * (u3 - 2 * u2 + u) + (3 * u2 - 2 * u3) + b * (u3 - u2);
  }
  function tfAt(c, t) {
    const ks = tfSorted(c);
    if (!ks.length) return { ...c.tf };
    if (t <= ks[0].t) return tfPick(ks[0]);
    if (t >= ks[ks.length - 1].t) return tfPick(ks[ks.length - 1]);
    let i = 0;
    while (t >= ks[i + 1].t) i++;
    const k0 = ks[i], k1 = ks[i + 1];
    const f = easeCurve((t - k0.t) / (k1.t - k0.t), k0.ease ? 0 : 1, k1.ease ? 0 : 1);
    const o = {};
    for (const p of TF_PROPS) o[p] = k0[p] + (k1[p] - k0[p]) * f;
    return o;
  }
  const tfIdentity = (v) => Math.abs(v.x) < 1e-6 && Math.abs(v.y) < 1e-6 && Math.abs(v.s - 1) < 1e-6 && Math.abs(v.r) < 1e-6;
  function clipHasTf(c) { return c.tfKeys.length ? c.tfKeys.some((k) => !tfIdentity(k)) : !tfIdentity(c.tf); }
  // 描画・書き出し用：動きがないクリップは null（変形しない）
  function tfForDraw(c, tLocal) { return c && clipHasTf(c) ? tfAt(c, tLocal) : null; }
  function tfKeyNear(c, t) { return c.tfKeys.find((k) => Math.abs(k.t - t) < 0.5 / settings.fps) || null; }
  /*
   * クリップの不透明度のアニメーション（1211f から）
   *   c.op     : キーがないときの値（0〜1）
   *   c.opKeys : [{ id, t（クリップの頭からの、完成後の秒。スライドのキーと同じ）, v（0〜1） }]。いつも t の順
   *   キーとキーの間は、まっすぐに変わる。最初のキーより前・最後のキーより後ろは、そのキーの値のまま。
   *   トラックの不透明度とは、掛け合わせになる。プレビュー・録画・通常レンダリング・キャッシュ再生のすべてに入る。
   */
  function opAt(c, t) {
    const ks = c.opKeys;
    if (!ks.length) return c.op;
    if (t <= ks[0].t) return ks[0].v;
    for (let i = 1; i < ks.length; i++) if (t < ks[i].t) { const p = ks[i - 1], q = ks[i]; return p.v + (q.v - p.v) * (t - p.t) / (q.t - p.t); }
    return ks[ks.length - 1].v;
  }
  const clipHasOp = (c) => (c.opKeys.length ? c.opKeys.some((k) => k.v < 1) : c.op < 1);
  const opKeyNear = (c, t) => c.opKeys.find((k) => Math.abs(k.t - t) < 0.5 / settings.fps) || null;
  // コンポジションの、いまの位置での不透明度
  function opNow(c) {
    if (!c || !clipHasOp(c)) return 1;
    const st = clipStartOut(c);
    return st == null ? 1 : opAt(c, state.progT - st);
  }

  // ====================================================================
  // 全体（連結後のタイムライン）の構築
  // ====================================================================
  let pieces = [];
  let totalDur = 0;

  // 各トラックの区間を作る。pieces は編集中のトラックのもの、totalDur は一番長いトラックの長さ
  function buildPieces() {
    for (const tr of tracks) buildTrackPieces(tr);
    pieces = activeTrack().pieces;
    totalDur = Math.max(0, ...tracks.map((tr) => tr.total));
  }
  // 表示しているトラックのどれかに、再生・書き出しできる区間があるか（編集中のトラックが空でもよい）
  const anyPieces = () => tracks.some((tr) => tr.visible && tr.pieces.length > 0);
  // 再生・書き出しの終わり（表示しているトラックのうち一番長いもの）
  function playEnd() {
    const vis = tracks.filter((tr) => tr.visible && tr.total > 0);
    return vis.length ? Math.max(...vis.map((tr) => tr.total)) : totalDur;
  }
  // 区間は整数フレーム：p.f0（始まりのフレーム番号）, p.frames（フレーム数）, p.outStart / p.outDur（秒 = フレーム ÷ fps）
  //   再生区間の p.speed は、整数フレームに合わせた実際の速さ。p.nominal が設定した伸縮率（表示用）
  function buildTrackPieces(tr) {
    const fps = settings.fps;
    const pieces = [];
    let f = 0;
    for (const c of tr.clips) {
      if (!c.ready) continue;
      const push = (p, n) => {
        if (n < 1) return;
        p.clip = c; p.f0 = f; p.frames = n; p.outStart = f / fps; p.outDur = n / fps;
        if (p.type === 'play') { p.nominal = p.speed; p.speed = (p.srcEnd - p.srcStart) / p.outDur; }
        pieces.push(p);
        f += n;
      };
      // 逆再生（p.rev）：区間の並びを逆にして、それぞれを後ろから前へ映す（srcTimeInPiece）。
      //   頭の静止は、使う範囲の最後のフレーム。終わりの静止は、最初のフレーム
      const rev = !!c.reverse && !c.still && !c.gap;
      const mid = [];
      for (const s of clipSegments(c)) {
        mid.push([{ type: 'play', srcStart: s.a, srcEnd: s.b, speed: s.speed, seg: s, rev }, playFrames(c, (s.b - s.a) / s.speed)]);
        if (s.endKey) mid.push([{ type: 'hold', src: s.b, key: s.endKey }, toFrames(s.endKey.hold)]);
      }
      if (rev) mid.reverse();
      const lastSrc = Math.max(c.in, c.out - 0.001);
      push({ type: 'hold', src: rev ? lastSrc : c.in, holdKind: 'start' }, toFrames(c.holdStart));
      for (const [p, n] of mid) push(p, n);
      push({ type: 'hold', src: rev ? c.in : lastSrc, holdKind: 'end' }, toFrames(c.holdEnd));
    }
    tr.pieces = pieces;
    tr.frames = f;
    tr.total = f / fps;
  }
  // トラックの、時刻 t の区間（終わったトラックは -1。全体の最後の瞬間だけは最後の区間）
  function trackPieceAt(tr, t) {
    const ps = tr.pieces;
    if (!ps.length) return -1;
    if (t >= tr.total - EPS) return tr.total >= totalDur - EPS ? ps.length - 1 : -1;
    for (let i = 0; i < ps.length; i++) if (t < ps[i].outStart + ps[i].outDur - EPS) return i;
    return ps.length - 1;
  }
  function pieceIndexAt(t) {
    if (!pieces.length) return -1;
    for (let i = 0; i < pieces.length; i++) {
      if (t < pieces[i].outStart + pieces[i].outDur - EPS) return i;
    }
    return pieces.length - 1;
  }
  // クリップが全体の中で始まる時刻（全体に入っていなければ null）
  function clipStartOut(c) {
    const p = trackOf(c).pieces.find((q) => q.clip === c);
    return p ? p.outStart : null;
  }
  function srcTimeInPiece(p, t) {
    if (p.type === 'hold') return p.src;
    if (p.rev) {
      // 逆再生：区間の n フレーム目（0 から）は、ふつうに再生したときの、後ろから n フレーム目と同じ絵
      const fps = settings.fps;
      const n = clamp(Math.floor((t - p.outStart) * fps + 1e-6), 0, p.frames - 1);
      return clamp(p.srcStart + ((p.frames - 1 - n) / fps) * p.speed, p.srcStart, Math.max(p.srcStart, p.srcEnd - 0.001));
    }
    // 区間の終わりちょうど（＝次のフレームの始まり）は含めない：最後のフレームで止める
    return clamp(p.srcStart + (t - p.outStart) * p.speed, p.srcStart, Math.max(p.srcStart, p.srcEnd - 0.001));
  }
  // 元の動画の時刻 → 完成動画の時刻（再生する区間の中。srcTimeInPiece の逆）
  function outTimeInPiece(p, srcT) {
    const d = (srcT - p.srcStart) / p.speed;
    return p.rev ? Math.max(p.outStart, p.outStart + p.outDur - 1 / settings.fps - d) : p.outStart + d;
  }
  /*
   * スロー再生（見るときの速さ。1211y から）
   *   再生だけをゆっくりにする。クリップの伸縮率・長さ・書き出し・チェック動画の録画には、影響しない。
   *   ・動画（video 要素）は playbackRate に掛ける。静止・逆再生・何もない所は、時計の進みに掛ける。素材の中のプロジェクト（comp.js）と
   *     PNG 連番は、playbackRate を受け取って、自分で進める
   *   ・動画の速さには下限（0.0625 倍）がある。長く引き伸ばしたクリップをスローにして、それを下回る区間は、
   *     完成動画のフレームごとに、動画をその位置へ動かして映す（nativePlay が false になる。slowShow）
   *   ・分離した音・読み上げの声（ring）も、音の高さを保って遅くする
   */
  const VIEW_RATES = [1, 0.5, 0.25, 0.125], MIN_RATE = 0.0625;
  let viewRate = 1, slowPick = 0.5; // slowPick：y キーで切り替えるスロー（最後に選んだもの）
  const rateOf = (p) => clamp(p.speed * viewRate, MIN_RATE, 16); // その区間の動画の、いまの再生の速さ
  // いま、ふつうに再生する区間か（動画そのものを再生して進める。静止と逆再生は、時計で進める）
  const nativePlay = (p) => p.type === 'play' && !p.rev && p.speed * viewRate >= MIN_RATE - 1e-9;
  /*
   * 早回しの区間で、動画の処理が間に合わないとき
   *   動画（video 要素）は、速度を上げると、そのぶん速く絵を作らなければならない（60fps の素材を尺0.28倍にすると、毎秒 214 枚）。
   *   処理が追いつかないと、動画は自分で待ちに入り（読み込み中）、溜まったぶんを作り終えるまで進まない。長い間、止まって見える。
   *   速度を上げた区間（尺0.67倍以下）で、動画が実時間から 0.75 秒おくれたら（または、2 秒たっても動き出さなかったら）、
   *   そのクリップは、その速度では「追いつけない」と覚える（lagSpeed。ページを開いている間）。
   *   追いつけない区間は、動画に時刻を決めさせない（先導にしない）：時計（または、ほかのトラック）で実時間どおりに進め、
   *   動画は、おくれたらその位置へ飛ばす（間に合わない絵は飛ばす。逆再生の区間と同じ考え方）。
   *   iPhone・iPad は、再生中に位置を動かすのに時間がかかる（1 秒前後）ので、これまでどおり
   */
  const FAST_LAG_SPEED = 1.5, FAST_LAG_SEC = 0.75, FAST_LAG_START_SEC = 2;
  const lagPiece = (p) => !!p && nativePlay(p) && p.clip.lagSpeed != null && p.speed * viewRate >= p.clip.lagSpeed - 1e-6;

  // ====================================================================
  // 出力解像度
  // ====================================================================
  const screen = $('#screen');
  const sctx = screen.getContext('2d');
  const overlay = $('#overlay');
  const octx = overlay.getContext('2d');
  const stage = $('#stage');

  function outputSize() {
    if (settings.res === 'auto') {
      const c = allClips().find((x) => x.ready && !x.gap && !x.ink) || bin.find((x) => x.ready && !x.snd); // A → B → C の順で最初のクリップ（空白は除く）。タイムラインが空のときは、最初の素材
      return sizeFor(c);
    }
    return sizeFor(null);
  }
  function sizeFor(c) { // c：自動のときに、大きさを合わせるクリップ
    if (settings.res === 'auto') return c && c.width && c.height ? [c.width & ~1, c.height & ~1] : [1920, 1080];
    if (settings.res === 'custom') return [Math.max(16, settings.customW & ~1), Math.max(16, settings.customH & ~1)];
    return settings.res.split('x').map(Number);
  }
  function applyOutputSize() {
    const [w, h] = outputSize();
    if (screen.width !== w || screen.height !== h) {
      screen.width = w;
      screen.height = h;
      syncAnnoSize();
    }
    $('#resLabel').textContent = `${w} × ${h}`;
    stage.style.setProperty('--ar', `${w} / ${h}`);
    layoutStage();
  }
  function layoutStage() {
    const W = stage.clientWidth, H = stage.clientHeight;
    const ar = screen.width / screen.height;
    const pad = document.body.classList.contains('fit-view') ? 0 : 16; // 画面にフィット中は余白なし
    let w = W - pad, h = w / ar;
    if (h > H - pad) { h = H - pad; w = h * ar; }
    w = Math.max(10, w); h = Math.max(10, h);
    const x = (W - w) / 2, y = (H - h) / 2;
    for (const c of [screen, overlay]) {
      c.style.left = x + 'px';
      c.style.top = y + 'px';
      c.style.width = w + 'px';
      c.style.height = h + 'px';
    }
    const dpr = window.devicePixelRatio || 1;
    overlay.width = Math.round(w * dpr);
    overlay.height = Math.round(h * dpr);
    drawOverlay();
  }
  new ResizeObserver(layoutStage).observe(stage);

  function drawOverlay() {
    octx.clearRect(0, 0, overlay.width, overlay.height);
    const dpr = window.devicePixelRatio || 1;
    if (guides.enabled) {
      octx.save();
      octx.scale(dpr, dpr);
      window.drawCompositionGuides(octx, { x: 0, y: 0, w: overlay.width / dpr, h: overlay.height / dpr }, guides);
      octx.restore();
    }
    if (tfTool.on) drawTfBox(dpr);
    if (maskTool.on) drawMaskOutline(dpr);
    if (textTool.on) drawTextSel(dpr);
    if (anno.draft) drawPathEdit(dpr);
  }
  // 動きツールで動かすクリップ（再生位置のクリップ）と、その頭からの時間
  function tfToolTarget() {
    if (state.mode !== 'program') return null;
    const p = pieces[state.pieceIdx];
    if (!p) return null;
    const st = clipStartOut(p.clip);
    if (st == null) return null;
    return { clip: p.clip, t: clamp(state.progT - st, 0, clipOutDuration(p.clip)) };
  }
  // 動きツールの枠（画面に収めた映像の板の位置）。ガイドと同じく画面に重ねるだけで、録画や書き出しには入らない
  /*
   * スライドのマニピュレータ（プレビューに重ねる操作用の図。ガイドと同じく、録画や書き出しには入らない）
   *   中心の丸：自由に移動 ／ 赤い矢印：横だけ ／ 緑の矢印：縦だけ ／ 斜めの四角：拡大縮小 ／ 輪：回転 ／ 枠の角：拡大縮小
   *   大きさは画面上でいつも同じ（CSS px）。クリップの中心が画面の外へ出たときは、画面の端に寄せて、いつでもつかめるようにする
   */
  const GIZ = { ring: 60, arrow: 44, head: 11, scale: 38, center: 6.5, corner: 4.5 };
  // u：CSS px → 重ねる画面（overlay）の px
  function tfGizmoGeom(u) {
    const tg = tfToolTarget();
    if (!tg) return null;
    const v = tfAt(tg.clip, tg.t);
    const W = screen.width, H = screen.height;
    const k = overlay.width / W;
    const cx = (W / 2 + v.x * W) * k, cy = (H / 2 + v.y * H) * k;
    const a = (v.r * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const pt = (dx, dy) => [cx + v.s * k * (dx * cos - dy * sin), cy + v.s * k * (dx * sin + dy * cos)];
    const pts = [pt(-W / 2, -H / 2), pt(W / 2, -H / 2), pt(W / 2, H / 2), pt(-W / 2, H / 2)];
    const m = Math.min((GIZ.ring + 8) * u, overlay.width / 2, overlay.height / 2);
    const gx = clamp(cx, m, overlay.width - m), gy = clamp(cy, m, overlay.height - m);
    return { tg, v, cx, cy, a, pts, gx, gy };
  }
  // 押した・重ねた位置が、マニピュレータのどこか：'move' | 'x' | 'y' | 'scale' | 'rotate' | 'corner' | null
  function tfGizmoHit(clientX, clientY, coarse) {
    const r = overlay.getBoundingClientRect();
    if (!r.width) return null;
    const u = overlay.width / r.width;
    const g = tfGizmoGeom(u);
    if (!g) return null;
    const tol = (coarse ? 16 : 8) * u; // 指のときは広めに
    const px = (clientX - r.left) * u, py = (clientY - r.top) * u;
    const x = px - g.gx, y = py - g.gy;
    const d = Math.hypot(x, y);
    const sq = GIZ.scale * Math.SQRT1_2 * u;
    if (d <= GIZ.center * u + tol * 0.6) return 'move';
    if (Math.hypot(x - sq, y + sq) <= tol + 3 * u) return 'scale';
    const len = (GIZ.arrow + GIZ.head) * u + tol * 0.5;
    if (Math.abs(y) <= tol && x > 0 && x <= len) return 'x';
    if (Math.abs(x) <= tol && y < 0 && -y <= len) return 'y';
    if (Math.abs(d - GIZ.ring * u) <= tol) return 'rotate';
    if (g.pts.some(([qx, qy]) => Math.hypot(px - qx, py - qy) <= tol + 2 * u)) return 'corner';
    return null;
  }
  function drawTfBox(dpr) {
    const u = overlay.clientWidth ? overlay.width / overlay.getBoundingClientRect().width : dpr;
    const g = tfGizmoGeom(u);
    if (!g) return;
    const { pts, gx, gy, cx, cy, a } = g;
    const hot = (tfTool.drag && tfTool.drag.part) || tfTool.hover;
    const TEAL = '#4fd1c5', RED = '#ff6b6b', GREEN = '#63d471', YEL = '#f6c84c', DARK = 'rgba(0,0,0,.6)';
    octx.save();
    octx.lineJoin = 'round';
    octx.lineCap = 'round';
    // どんな絵の上でも見えるように、暗いふち → 色 の順に 2 度描く
    const line = (color, w, path) => {
      octx.beginPath(); path();
      octx.strokeStyle = DARK; octx.lineWidth = (w + 2) * u; octx.stroke();
      octx.strokeStyle = color; octx.lineWidth = w * u; octx.stroke();
    };
    const shape = (color, path) => {
      octx.beginPath(); path(); octx.closePath();
      octx.fillStyle = color; octx.fill();
      octx.strokeStyle = DARK; octx.lineWidth = 1 * u; octx.stroke();
    };
    // 枠（画面に収めた映像の板）と、角のつまみ（拡大縮小）
    octx.lineWidth = 1.5 * u;
    octx.strokeStyle = TEAL;
    octx.setLineDash([6 * u, 4 * u]);
    octx.beginPath();
    pts.forEach(([x, y], i) => (i ? octx.lineTo(x, y) : octx.moveTo(x, y)));
    octx.closePath();
    octx.stroke();
    // 中心が画面の外にあるとき：マニピュレータから本当の中心へ点線
    if (Math.abs(gx - cx) > 0.5 || Math.abs(gy - cy) > 0.5) { octx.beginPath(); octx.moveTo(gx, gy); octx.lineTo(cx, cy); octx.stroke(); }
    octx.setLineDash([]);
    const cs = (hot === 'corner' ? GIZ.corner + 1.5 : GIZ.corner) * u;
    for (const [x, y] of pts) shape(hot === 'corner' ? '#fff' : TEAL, () => octx.rect(x - cs, y - cs, cs * 2, cs * 2));
    // 輪（回転）と、クリップの上の向きを示すつまみ
    const R = GIZ.ring * u;
    line(hot === 'rotate' ? '#ffe9a8' : YEL, hot === 'rotate' ? 3 : 2, () => octx.arc(gx, gy, R, 0, Math.PI * 2));
    shape(hot === 'rotate' ? '#fff' : YEL, () => octx.arc(gx + R * Math.sin(a), gy - R * Math.cos(a), 5 * u, 0, Math.PI * 2));
    // 矢印（横：赤、縦：緑）
    const A = GIZ.arrow * u, Hd = GIZ.head * u, hw = 5.5 * u;
    line(hot === 'x' ? '#ffb3b3' : RED, hot === 'x' ? 3.5 : 2.5, () => { octx.moveTo(gx + 11 * u, gy); octx.lineTo(gx + A, gy); });
    shape(hot === 'x' ? '#ffb3b3' : RED, () => { octx.moveTo(gx + A + Hd, gy); octx.lineTo(gx + A, gy - hw); octx.lineTo(gx + A, gy + hw); });
    line(hot === 'y' ? '#b9f2c0' : GREEN, hot === 'y' ? 3.5 : 2.5, () => { octx.moveTo(gx, gy - 11 * u); octx.lineTo(gx, gy - A); });
    shape(hot === 'y' ? '#b9f2c0' : GREEN, () => { octx.moveTo(gx, gy - A - Hd); octx.lineTo(gx - hw, gy - A); octx.lineTo(gx + hw, gy - A); });
    // 斜めの四角（拡大縮小）
    const sq = GIZ.scale * Math.SQRT1_2 * u, ss = (hot === 'scale' ? 6.5 : 5) * u;
    line(hot === 'scale' ? '#fff' : TEAL, 1.5, () => { octx.moveTo(gx + 8 * u, gy - 8 * u); octx.lineTo(gx + sq, gy - sq); });
    shape(hot === 'scale' ? '#fff' : TEAL, () => octx.rect(gx + sq - ss, gy - sq - ss, ss * 2, ss * 2));
    // 中心（自由に移動）
    shape(hot === 'move' ? '#fff' : '#e6e9ef', () => octx.arc(gx, gy, (hot === 'move' ? GIZ.center + 1.5 : GIZ.center) * u, 0, Math.PI * 2));
    octx.restore();
  }

  let checkerPat = null;
  function fillChecker(g, W, H) {
    if (!checkerPat) {
      const c = document.createElement('canvas'); c.width = c.height = 2;
      const x = c.getContext('2d'); x.fillStyle = '#5a5f6b'; x.fillRect(0, 0, 2, 2); x.fillStyle = '#3f434d'; x.fillRect(0, 0, 1, 1); x.fillRect(1, 1, 1, 1);
      checkerPat = c;
    }
    const s = Math.max(8, Math.round(H / 45));
    g.save();
    g.imageSmoothingEnabled = false;
    const p = g.createPattern(checkerPat, 'repeat');
    p.setTransform(new DOMMatrix().scale(s, s));
    g.fillStyle = p;
    g.fillRect(0, 0, W, H);
    g.restore();
  }
  // いま動画が出している絵の、元の動画の中の時刻（人物マスクは、絵と同じフレームのものを重ねる）
  //   再生中の currentTime は、映っている絵より少し先へ進んでいるので、絵そのものに付いている時刻を読む
  function shownTime(v) {
    if (v.isSeq) return v.shownTime(); // PNG 連番・静止画：いま持っている絵の時刻（次の絵の読み込みを待っている間は、前の絵のまま）
    if (!v.paused && typeof VideoFrame !== 'undefined') {
      try { const f = new VideoFrame(v), t = f.timestamp / 1e6; f.close(); if (Math.abs(t - v.currentTime) < 1) return t; } catch (e) { /* 下の方法で */ }
    }
    return v.currentTime;
  }
  const pmOn = (c) => !!(c && c.pm && window.PersonMask && window.PersonMask.active(c.pm));
  function drawImageFit(img, vw, vh, clip, s) {
    const W = screen.width, H = screen.height;
    sctx.fillStyle = '#000';
    sctx.fillRect(0, 0, W, H);
    if (clip && ((clip.key && clip.key.on) || pmOn(clip)) && !keyPick.clip) {
      fillChecker(sctx, W, H); // 抜けた所が分かるように
      [img, vw, vh] = window.ClipJoinerOverlay.keyedImage(clip, img, vw, vh, s);
    }
    // コンポジション表示では、クリップの動き（位置・スケール・回転）を入れる
    let tf = null;
    if (clip && state.mode === 'program') {
      const st = clipStartOut(clip);
      if (st != null) tf = tfForDraw(clip, state.progT - st);
    }
    // 左右反転・上下反転と動きは、書き出しと同じ描き方（webcodecs-export.js の drawLayer）
    window.ClipJoinerOverlay.drawLayer(sctx, W, H, img, vw, vh, 0, settings.fit, !!(clip && clip.flipH), !!(clip && clip.flipV), tf);
  }
  // キャンバスに描けるもの（PNG 連番は、いま表示しているフレームの画像）
  const drawable = (v) => (v.isSeq ? v.image() : v);
  // 動画の、いま表示できる画像（シーク中は作り置き）。まだ何もなければ null
  // 最後に頼んだ位置へのシークが終わっているか（頼んだ位置が、出したシークと同じで、シーク中でない）
  //   _seekTarget は、シークが終わった後、描画ループが 1 回描いてから消える。それを待たずに「届いた」と分かる
  const seekArrived = (v) => !v.seeking && (v._seekTarget == null || v._seekTarget === v._seekIssued);
  function frameImage(video) {
    const ready = !video.seeking && video.readyState >= 2 && video.videoWidth;
    const arrived = ready && seekArrived(video);
    if (arrived) video._shownTime = video.currentTime;
    const c = video._clip;
    // 逆再生の区間：再生中は、ファイルから作っておいた絵を出す（止まっているときも、動画が届くまではその絵）
    if (c && c.reverse && c.revSrc && state.mode === 'program' && (state.playing || !arrived)) {
      const rp = revPieceOf(video);
      const f = rp ? revImage(video, rp) : null;
      if (f) return f; // 4 つ目は、その絵の時刻
    }
    if (c && c.scrub && !state.exporting && !arrived && !(state.playing && c.reverse)) {
      const target = vTime(video);
      const shown = video._shownTime != null ? video._shownTime : -1;
      if (Math.abs(target - shown) > c.scrub.interval / 2) {
        const bmp = scrubBitmap(c, target);
        if (bmp) return [bmp, c.width || bmp.width, c.height || bmp.height, bmp._t];
      }
    }
    return ready ? [drawable(video), video.videoWidth, video.videoHeight, pmOn(c) ? shownTime(video) : null] : null;
  }
  // 再生の状態表示（?diag）用の数（下の diagTick）
  const diag = { el: null, t0: 0, last: 0, frames: 0, draws: 0, maxGap: 0, drawMs: 0, drawMax: 0, held: 0, frozen: 0, sysPause: 0, errs: {}, leadStall: 0, leadStalls: 0, stalling: false, silent: '', primes: 0, kicks: 0 };
  let layerCv = null;
  function layerCanvas() {
    if (!layerCv) layerCv = document.createElement('canvas');
    if (layerCv.width !== screen.width || layerCv.height !== screen.height) { layerCv.width = screen.width; layerCv.height = screen.height; }
    return layerCv;
  }
  // いまの位置での、クリップのスライド・マスク（compositeLayer に渡す形）
  const tfNow = (c) => { const st = clipStartOut(c); return st == null ? null : tfForDraw(c, state.progT - st); };
  const maskNow = (c) => (maskLive(c) ? window.ClipJoinerOverlay.clipMask(c, tfNow(c), screen.width, screen.height) : null);
  // 1 本のトラックの絵を、画面の大きさのキャンバスに描く（動き・反転・色抜き・人物マスクを入れる。不透明度と範囲のマスクは入れない）。s：その絵の、元の動画の中の時刻
  function drawTrackLayer(g, c, img, w, h, s) {
    const O = window.ClipJoinerOverlay, tf = tfNow(c);
    const [kimg, kw, kh] = keyPick.clip === c ? [img, w, h] : O.keyedImage(c, img, w, h, s); // 色抜き・人物マスク（色を拾っている間は元の絵）
    O.drawLayer(g, screen.width, screen.height, kimg, kw, kh, 0, settings.fit, !!c.flipH, !!c.flipV, tf);
  }
  /*
   * 追従するトラックの「控えの絵」
   *   再生中に追従するトラックの動画がシークする間は、直前の絵を控えておいて、それを重ねる。
   *   シーク中の動画そのものは描かない（iPhone・iPad では、絵が届くまで画面全体が待たされて、先導するトラックまでコマ落ちして見える）。
   *   全体を止めて待つこともしない（先導するトラックは、なめらかに進める）。
   */
  const videoSteady = (v) => !v.seeking && v._seekTarget == null && v.readyState >= 2 && !!v.videoWidth && !v._settle;
  function snapTrack(tr) {
    const v = tr.video;
    if (!v || !state.playing || state.mode !== 'program' || !tr.visible) return;
    if (!videoSteady(v)) return; // 描けないときは、前の控えのまま
    const W = screen.width, H = screen.height;
    if (!tr.snap) tr.snap = document.createElement('canvas');
    if (tr.snap.width !== W || tr.snap.height !== H) { tr.snap.width = W; tr.snap.height = H; }
    const g = tr.snap.getContext('2d');
    g.clearRect(0, 0, W, H);
    drawTrackLayer(g, v._clip, drawable(v), v.videoWidth, v.videoHeight, pmOn(v._clip) ? shownTime(v) : null);
    tr.snapAt = performance.now();
    tr.snapClip = v._clip;
    tr.snapMask = maskNow(v._clip);
  }
  const snapUsable = (tr) => !!tr.snap && !!tr.snapAt && performance.now() - tr.snapAt < 5000 && tr.snap.width === screen.width && tr.snap.height === screen.height;
  // コンポジション表示：表示しているトラックを下から順に重ねる（不透明度・マスク）
  function drawComposite() {
    const W = screen.width, H = screen.height;
    const layers = [];
    for (const id of stackOrder) {
      const tr = trackById(id);
      if (!tr.visible || !tr.video || tr.idx < 0) continue;
      const revSeek = state.playing && !!revPieceOf(tr.video) && !(tr.video._clip.revSrc && tr.video._clip.revSrc.src); // 逆再生を、動画のシークで映している
      if (state.playing && (tr.id !== leadTid || revSeek) && !videoSteady(tr.video) && snapUsable(tr)) { layers.push([tr, null, null]); diag.held++; continue; }
      const f = frameImage(tr.video);
      if (!f) { diag.frozen++; if (anno.dirty) drawAnnotations(); return; } // 届くまで前の絵のまま
      layers.push([tr, tr.video._clip, f]);
    }
    sctx.fillStyle = '#000';
    sctx.fillRect(0, 0, W, H);
    const O = window.ClipJoinerOverlay;
    for (const [tr, c, f] of layers) {
      if (!c) O.compositeLayer(sctx, layerCanvas(), W, H, (g) => g.drawImage(tr.snap, 0, 0), tr.opacity * opNow(tr.snapClip), tr.snapMask);
      else O.compositeLayer(sctx, layerCanvas(), W, H, (g) => drawTrackLayer(g, c, f[0], f[1], f[2], f[3]), tr.opacity * opNow(c), maskNow(c));
    }
    drawOverlays();
    if (texts.length) drawTexts(sctx, W, H, textTime()); // テキストは、いちばん上（書き出しと同じ順）
    drawAnnotations();
  }
  function drawFrame(video) {
    if (state.cachePlay && state.mode === 'program') { drawCacheFrame(); return; } // キャッシュ再生中は、作り置きの絵
    if (!video) { sctx.fillStyle = '#000'; sctx.fillRect(0, 0, screen.width, screen.height); return; }
    if (video._clip && video._clip.snd) { drawSoundCard(video._clip, vTime(video)); drawOverlays(); drawAnnotations(); return; } // 音声ファイル：波形
    const ready = !video.seeking && video.readyState >= 2 && video.videoWidth;
    const arrived = ready && seekArrived(video);
    if (arrived) video._shownTime = video.currentTime;
    // シークが追いついていない間（スクラブ中など）は、作り置きの画像を表示する。
    // 1フレーム送り程度のずれなら、作り置き（低解像度）には切り替えない。
    const c = video._clip;
    if (c && c.scrub && !state.exporting && !arrived) {
      const target = vTime(video);
      const shown = video._shownTime != null ? video._shownTime : -1;
      if (Math.abs(target - shown) > c.scrub.interval / 2) {
        const bmp = scrubBitmap(c, target);
        if (bmp) { drawImageFit(bmp, c.width || bmp.width, c.height || bmp.height, c, bmp._t); drawOverlays(); drawAnnotations(); return; }
      }
    }
    if (!ready) { if (anno.dirty) drawAnnotations(); return; }
    drawImageFit(drawable(video), video.videoWidth, video.videoHeight, c, pmOn(c) ? shownTime(video) : null);
    drawOverlays();
    drawAnnotations();
  }

  // ====================================================================
  // 絵の記憶：いま表示している絵を 1 枚だけ覚えておき、あとで表示して見比べる
  //   記憶：動画ビューに出ている絵（重ねた結果・小窓・鉛筆の書き込みを含む。構図ガイドは含まない）を、そのまま写す
  //   表示：記憶した絵を、動画ビューいっぱいに出す。ボタン（またはキー）を押している間だけ出す。
  //         短く押したときは出したままにして、もう一度押すと戻す（押して離すだけで見比べられる・置いたままにもできる）
  //         再生する・位置を動かす・ソース／コンポジションを切り替えると、表示は自動で戻る（止まって見えるのを防ぐ）
  //   覚えるのはメモリの中だけ。ページを閉じる・読み込み直すと消える
  // ====================================================================
  const mem = { canvas: null, label: '', show: false, want: false, pressed: false, pressAt: 0, wasOn: false, pos: { k: '', t: 0 }, clip: '', clipWarned: false }; // clip：クリップボードへ送れたか（'ok' / 'ng' / 'none' = 使えない環境 / '' = まだ）
  // いま見ている場所（表示・クリップ・位置）。表示中にこれが変わったら、表示を戻す
  const memPos = () => {
    if (state.mode === 'program') return { k: 'p', t: state.progT };
    const c = selectedClip();
    return { k: `s${c ? c.id : ''}`, t: c ? vTime(c.video) : 0 };
  };
  const memMoved = () => { const p = memPos(); return p.k !== mem.pos.k || Math.abs(p.t - mem.pos.t) > 0.004; };
  function memStore() {
    if (state.exporting && state.exporting.offline) return;
    if (!anyMedia()) { toast('クリップがありません'); return; }
    setMemShow(false);
    mem.want = true; // 描画ループが、次に絵を描いた直後に写す（記憶した絵を表示中に押しても、元の絵を写せる）
    memClipStart();
  }
  /*
   * 記憶した絵を、OS のクリップボードにも送る（ほかのツールで、貼り付けられるように。1210zi から）
   *   形式は PNG（クリップボードに書ける画像は、PNG だけ）。記憶するたびに、クリップボードの中身は入れ替わる
   *   押した操作の中で clipboard.write を呼んでおき、絵は、写せたあとに渡す（Safari は、操作の中で呼ばないと書けない）
   *   書けない環境（古いブラウザ・許可がない・ほかのページの中に埋め込まれている）では、記憶だけする（知らせるのは、はじめの 1 回）
   */
  let memClip = null; // 待っている書き込み：{ resolve, reject }（絵を渡す口）か、'late'（写したあとに、書く）
  function memClipDone(ok, err) {
    // 書けないと、すぐに分かることがある（許可がないとき）。まだ絵を写していなければ、写したあとに知らせる（記憶のお知らせに、上書きされないように）
    if (mem.want) { mem.clipLate = [ok, err]; return; }
    mem.clip = ok ? 'ok' : 'ng';
    if (ok) { toast(`いまの絵を記憶しました（${mem.label}）。クリップボードにもコピーしました`, null, 2400); return; }
    if (err) console.warn('clipboard', err);
    if (mem.clipWarned) return;
    mem.clipWarned = true;
    toast(`いまの絵を記憶しました（${mem.label}）\nクリップボードには、コピーできませんでした（このブラウザ・この開き方では、使えません）`, null, 4200);
  }
  function memClipStart() {
    memClip = null;
    mem.clip = '';
    mem.clipLate = null;
    if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') { mem.clip = 'none'; return; }
    let h = null;
    const blob = new Promise((resolve, reject) => { h = { resolve, reject }; });
    blob.catch(() => { /* 下で知らせる */ });
    try {
      navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(() => memClipDone(true), (e) => memClipDone(false, e));
      memClip = h;
      // 絵を写せなかったとき（画面がまだない）は、待たせたままにしない
      setTimeout(() => { if (memClip === h) { memClip = null; h.reject(new Error('no frame')); } }, 4000);
    } catch (e) {
      memClip = 'late'; // 「あとで渡す」形を受け取れないブラウザ：写したあとに、書く
    }
  }
  function memClipFeed(canvas) {
    const h = memClip;
    memClip = null;
    if (!h) { if (mem.clip === 'none') memClipDone(false); return; }
    canvas.toBlob((b) => {
      if (h === 'late') {
        if (!b) { memClipDone(false); return; }
        try { navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]).then(() => memClipDone(true), (e) => memClipDone(false, e)); } catch (e) { memClipDone(false, e); }
      } else if (b) h.resolve(b); else h.reject(new Error('png'));
    }, 'image/png');
  }
  function memCapture() {
    mem.want = false;
    if (!screen.width || !screen.height) return;
    if (!mem.canvas) mem.canvas = document.createElement('canvas');
    mem.canvas.width = screen.width;
    mem.canvas.height = screen.height;
    mem.canvas.getContext('2d').drawImage(screen, 0, 0);
    const n = parseInt($('#tcFrames').textContent, 10);
    mem.label = (state.mode === 'program' ? 'コンポジション' : 'ソース') + (n ? ` ${n} フレーム目` : '');
    mem.stamp = frameStamp(); // 保存するときのファイル名用（記憶したときの 分-秒-フレーム）
    mem.where = state.mode === 'program' ? 'コンポジション' : 'ソース';
    $('#memSaveBtn').disabled = false;
    const b = $('#memShowBtn');
    b.disabled = false;
    b.title = `記憶した絵（${mem.label}）を表示します (d)。押している間だけ表示します。短く押すと表示したままになり、もう一度押すと元の絵に戻ります`;
    toast(`いまの絵を記憶しました（${mem.label}）`);
    memClipFeed(mem.canvas); // クリップボードにも送る（送れたら、お知らせを書き直す）
    if (mem.clipLate) { const [o, e] = mem.clipLate; mem.clipLate = null; memClipDone(o, e); }
  }
  function memDraw() {
    const W = screen.width, H = screen.height, m = mem.canvas;
    const k = Math.min(W / m.width, H / m.height);
    sctx.save();
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = 'source-over';
    sctx.fillStyle = '#000';
    sctx.fillRect(0, 0, W, H);
    sctx.drawImage(m, (W - m.width * k) / 2, (H - m.height * k) / 2, m.width * k, m.height * k);
    sctx.restore();
  }
  function setMemShow(on) {
    on = !!on && !!mem.canvas;
    if (mem.show === on) return;
    mem.show = on;
    mem.pos = memPos();
    const b = $('#memShowBtn');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    const badge = $('#memBadge');
    badge.textContent = `記憶した絵を表示中（${mem.label}）`;
    badge.hidden = !on;
  }
  // 押した：表示する。離した：長く押していたか、もともと表示中だったら戻す（短く押しただけなら、表示したまま）
  function memPress() {
    if (!mem.canvas) { toast('まだ絵を記憶していません（「記憶」ボタン、または s キー）'); return; }
    if (state.playing) stop();
    mem.pressed = true;
    mem.pressAt = performance.now();
    mem.wasOn = mem.show;
    setMemShow(true);
  }
  function memRelease() {
    if (!mem.pressed) return;
    mem.pressed = false;
    if (mem.wasOn || performance.now() - mem.pressAt > 350) setMemShow(false);
  }
  // 描画ループから：絵を描いた直後に呼ぶ
  function memTick() {
    if (mem.want) memCapture();
    if (!mem.show) return;
    if (state.playing || memMoved() || (state.exporting && state.exporting.offline)) { mem.pressed = false; setMemShow(false); return; }
    memDraw();
  }

  // ====================================================================
  // 動画ビューの状態表示（読み込み中・キャッシュ中）。画面の上に重ねるだけで、録画や書き出しには入らない
  // ====================================================================
  let stallSince = 0, lastStatus = '', lastRecover = 0;
  function updateStageStatus(now) {
    const msgs = [];
    const c = state.mode === 'source' ? selectedClip() : (pieces[state.pieceIdx] || {}).clip;
    const v = state.mode === 'source' ? (c && c.video) : state.cachePlay ? pcache.video : activeVideo; // キャッシュ再生中は、作り置きの動画を見る
    let loading = false;
    // 早回しに処理が追いつけない区間（lagPiece）を映しているトラック：動画の待ちは「読み込み中」と見なさない（時計で進めて、おくれたら飛ばしている）
    const lagTr = state.mode === 'program' && state.playing && !state.cachePlay ? tracks.filter((tr) => tr.visible && tr.video && tr.idx >= 0 && lagPiece(tr.pieces[tr.idx])) : [];
    if (c && c.failed) msgs.push('この動画は読み込めません');
    else if (state.pendingPlay || (c && !c.ready)) loading = true;
    else if (state.playing && v && !lagTr.some((tr) => tr.video === v) && (v.seeking || v.readyState < 3 || v.paused) && !(state.mode === 'program' && !state.cachePlay && (pieces[state.pieceIdx] || {}).type === 'hold')) {
      if (!stallSince) stallSince = now;
      if (now - stallSince > 400) loading = true; // 一瞬の待ちは出さない
      // 2秒たっても進まなければ、キャッシュを解放して（メモリと、同時に開いている動画を減らす）、再生をかけ直す
      if (now - stallSince > 2000 && now - lastRecover > 2000) {
        lastRecover = now;
        releaseCaches();
        playEl(v);
        if (!v.seeking && v.readyState < 2) requestSeek(v, v.currentTime);
      }
    } else stallSince = 0;
    if (loading) msgs.push('読み込み中…');
    // 直前の 3 秒に、おくれたぶんを飛ばした
    if (lagTr.some((tr) => now - (tr.video._syncSeekAt || 0) < 3000)) msgs.push('早回しに処理が追いつかないため、絵を飛ばしています');
    const building = everyClip().filter((x) => x.scrub && !x.scrub.done);
    if (building.length) {
      const total = building.reduce((a, x) => a + x.scrub.n, 0);
      const done = building.reduce((a, x) => a + x.scrub.count, 0);
      const pct = Math.floor((done / Math.max(1, total)) * 100);
      msgs.push(`キャッシュ中 ${pct}%` + (building.some((x) => x.scrub.yielding) ? '（再生を優先して一時停止中）' : ''));
    }
    const text = msgs.join('　');
    if (text !== lastStatus) {
      lastStatus = text;
      const box = $('#stageStatus');
      box.textContent = text;
      box.hidden = !text;
    }
  }

  // ====================================================================
  // 重ねて表示：右上の伸縮率、左上の元のソース動画
  // ====================================================================
  function badgeTextForPiece(p) {
    if (!p) return null;
    return p.type === 'hold' ? '静止' : (p.rev ? '逆再生 ' : '') + '尺' + fmtStretch(p.nominal); // 例：尺1倍、尺0.5倍、逆再生 尺1倍
  }
  function currentBadgeText() {
    if (state.mode === 'program') return badgeTextForPiece(pieces[state.pieceIdx]);
    const c = selectedClip();
    if (!c || !c.ready) return null;
    const t = vTime(c.video);
    if (t < c.in - 1e-3 || t > c.out + 1e-3) return null; // トリムで使わない部分
    const segs = clipSegments(c);
    const seg = segs.find((s) => t >= s.a - 1e-6 && t < s.b) || segs[segs.length - 1];
    return seg ? '尺' + fmtStretch(seg.speed) : null;
  }
  // 元動画用の video 要素はクリップごとに1つ（切り替えのたびに読み込み直さない）
  function pipVideoFor(c) {
    if (!c.pipVideo) {
      let v;
      if (c.seq) { v = seqVideo(c.seq); v.muted = true; }
      else {
        v = document.createElement('video');
        v.muted = true;
        v.playsInline = true;
        v.preload = 'auto';
        v.src = c.url;
      }
      installSeekChain(v);
      c.pipVideo = v;
    }
    return c.pipVideo;
  }
  let pipClip = null;
  function pipTarget(c) {
    const first = pieces.find((q) => q.clip === c);
    const d = state.progT - (first ? first.outStart : 0);
    // 逆再生のクリップは、元の速さのまま、後ろから（完成動画のフレームごとに 1 枚）
    if (c.reverse) return clamp(c.out - 0.001 - Math.floor(d * settings.fps + 1e-6) / settings.fps, c.in, c.out - 0.001);
    return clamp(c.in + d, c.in, c.out - 0.001); // アウト点の手前で止める
  }
  // 元動画を表示するときは、全クリップの小窓用の動画を先に読み込んでおく（切り替わった瞬間に黒くならないように）
  function preloadPips() {
    if (!settings.pip) return;
    for (const c of clips) if (c.ready) pipVideoFor(c);
  }
  // 再生・停止・スクラブに合わせて、元動画を元の速さで追従させる
  function updatePip() {
    // キャッシュ再生中：小窓は作り置きに入っている。小窓用の動画は動かさない
    if (state.cachePlay) { if (pipClip && pipClip.pipVideo && !pipClip.pipVideo.paused) pipClip.pipVideo.pause(); return; }
    const p = state.mode === 'program' && settings.pip && settings.pipTrack === 'orig' ? pieces[state.pieceIdx] : null;
    const c = p ? p.clip : null;
    if (pipClip && pipClip !== c && pipClip.pipVideo && !pipClip.pipVideo.paused) pipClip.pipVideo.pause();
    pipClip = c;
    if (!c) return;
    const v = pipVideoFor(c);
    const target = pipTarget(c);
    const atEnd = target >= c.out - 0.02;
    if (state.playing && !atEnd && !c.reverse) {
      if (v.paused) { requestSeek(v, target); v.playbackRate = viewRate; v.play().catch(() => {}); return; }
      if (v.seeking) return;
      // 小さなずれはシークせずに再生速度を少し変えて追いつく（シーク中は映像が止まるため）
      const drift = target - v.currentTime;
      if (Math.abs(drift) > 0.6) { v._adj = 0; requestSeek(v, Math.min(target + seekAhead(v, viewRate), c.out - 0.02)); }
      else nudgeRate(v, viewRate, drift);
    } else {
      if (!v.paused) v.pause();
      if (v.playbackRate !== 1) v.playbackRate = 1;
      if (Math.abs(vTime(v) - target) > (c.reverse ? 0.001 : 0.02)) requestSeek(v, target);
    }
  }
  // 小窓に出す画像を選ぶ。シーク中や読み込み中は、真っ黒にせず
  //   1) 目的の位置に近いスクラブ用の作り置き画像、2) 直前に映っていた画像 の順に使う
  function pipImage(c) {
    const v = c.pipVideo;
    const target = pipTarget(c);
    const fresh = v && v.readyState >= 2 && v.videoWidth && seekArrived(v);
    if (fresh) {
      // 直前の画像として小さく写しておく
      const sw = Math.min(v.videoWidth, 640), sh = Math.round(sw * v.videoHeight / v.videoWidth);
      let snap = c.pipSnap;
      if (!snap || snap.width !== sw || snap.height !== sh) { snap = c.pipSnap = document.createElement('canvas'); snap.width = sw; snap.height = sh; }
      if (c.pipSnapTime !== v.currentTime) { snap.getContext('2d').drawImage(drawable(v), 0, 0, sw, sh); c.pipSnapTime = v.currentTime; }
      return [drawable(v), v.videoWidth, v.videoHeight];
    }
    if (c.scrub) {
      const far = c.pipSnapTime == null || Math.abs(target - c.pipSnapTime) > c.scrub.interval / 2;
      if (far) {
        const bmp = scrubBitmap(c, target);
        if (bmp) return [bmp, bmp.width, bmp.height];
      }
    }
    if (c.pipSnap) return [c.pipSnap, c.pipSnap.width, c.pipSnap.height];
    return [null, 0, 0];
  }
  // 小窓にタイムラインを描く。シーク中などで新しい絵がないときは、直前の絵を使う（黒くしない）
  function drawTrackPip(tr) {
    const O = window.ClipJoinerOverlay;
    const W = screen.width, H = screen.height;
    const { bw, bh } = O.pipGeom(W, H, settings.pipScale);
    let snap = tr.pipSnap;
    if (!snap || snap.width !== bw || snap.height !== bh) {
      snap = tr.pipSnap = document.createElement('canvas');
      snap.width = bw; snap.height = bh;
      snap.getContext('2d').fillRect(0, 0, bw, bh);
    }
    const sg = snap.getContext('2d');
    if (trackPieceAt(tr, state.progT) < 0) { sg.fillStyle = '#000'; sg.fillRect(0, 0, bw, bh); }
    else if (tr.video) {
      const f = frameImage(tr.video);
      if (f) {
        const c = tr.video._clip;
        const st = clipStartOut(c);
        const tf = st == null ? null : tfForDraw(c, state.progT - st);
        sg.fillStyle = '#000';
        sg.fillRect(0, 0, bw, bh);
        sg.globalAlpha = opNow(c);
        O.drawLayer(sg, bw, bh, f[0], f[1], f[2], 0, settings.fit, !!c.flipH, !!c.flipV, tf);
        sg.globalAlpha = 1;
      }
    }
    O.drawPipTimeline(sctx, W, H, settings.pipScale, `タイムライン ${tr.id}`, (g) => g.drawImage(snap, 0, 0), settings.pipPos);
  }
  function drawOverlays() {
    const W = screen.width, H = screen.height;
    const O = window.ClipJoinerOverlay;
    if (!O) return;
    if (pipTrackId() && state.mode === 'program') drawTrackPip(trackById(pipTrackId()));
    else if (settings.pip && state.mode === 'program' && pipClip) {
      const [img, iw, ih] = pipImage(pipClip);
      O.drawPip(sctx, W, H, img, iw, ih, 0, settings.pipScale, '元の速さ', pipClip.flipH, pipClip.flipV, settings.pipPos);
    }
    if (settings.badge) {
      const t = currentBadgeText();
      if (t) O.drawBadge(sctx, W, H, t, settings.badgePos);
    }
    if (settings.frameNo) {
      const t = currentFrameText();
      if (t) O.drawFrameNo(sctx, W, H, t, settings.frameNoPos);
    }
  }
  // ====================================================================
  // クリップのフレーム番号（左下）
  //   動画：ファイルの各フレームの時刻（frameTimes）から、いま映っているのが何フレーム目かを出す（ソースの fps のまま正確）
  //   PNG 連番：何枚目か。ファイル名の番号が違うときは、それも出す
  // ====================================================================
  async function loadFrameTimes(c) {
    if (c.seq || c.snd || c.frameTimes || !window.ClipJoinerOffline || !window.ClipJoinerOffline.frameTimes) return;
    try { c.frameTimes = await window.ClipJoinerOffline.frameTimes(c.file); }
    catch { c.frameTimes = null; c.frameTimesFailed = true; }
    // 同じ動画ファイルを開いている、ほかのもの（素材と、そこから置いたクリップ）にも渡す
    for (const x of everyClip()) if (x !== c && !x.seq && x.file === c.file && !x.frameTimes) { x.frameTimes = c.frameTimes; x.frameTimesFailed = c.frameTimesFailed; }
    refreshAll(); // フレームの区切りが分かったので、フレーム数の表示を更新
  }
  function frameLabel(c, srcT) {
    if (!c || c.gap) return null;
    if (c.still) return '静止画';
    if (c.snd) return `音声\n${c.name}`;
    // 2 段で出す：上の段にフレーム番号、下の段にファイル名（省略せずに全部）。段の区切りは改行
    const name = c.name;
    if (c.seq) {
      const S = window.ImageSequence;
      const i = S.frameIndex(c.seq, srcT), n = c.seq.files.length;
      const num = c.seq.nums ? c.seq.nums[i] : null;
      const file = num != null && num !== i + 1 ? `（#${String(num).padStart(c.seq.digits, '0')}）` : '';
      // 連番は、いま映っている 1 枚のファイル名を出す（分からないときは、連番の名前と番号）
      const fname = !isComp(c) && c.seq.files[i] && c.seq.files[i].name;
      return fname ? `${i + 1} / ${n}\n${fname}` : `${i + 1} / ${n}${file}\n${name}`;
    }
    const ft = c.frameTimes;
    if (ft && ft.length) {
      // srcT 以前で最も新しいフレーム（書き出しと同じ選び方）
      let lo = 0, hi = ft.length;
      const t = srcT + 0.0005;
      while (lo < hi) { const m = (lo + hi) >> 1; if (ft[m] <= t) lo = m + 1; else hi = m; }
      return `${Math.max(1, lo)} / ${ft.length}\n${name}`;
    }
    if (!c.frameTimesFailed) return null; // 調べている途中
    // フレームの時刻が分からない形式：出力の fps で数える
    const fps = settings.fps;
    return `${Math.floor(srcT * fps + 1e-3) + 1} / ${Math.round(c.duration * fps)}（${fps}fps 換算）\n${name}`;
  }
  function currentFrameText() {
    if (state.mode === 'program') {
      const p = pieces[state.pieceIdx];
      return p ? frameLabel(p.clip, srcTimeInPiece(p, state.progT)) : null;
    }
    const c = selectedClip();
    return c && c.ready ? frameLabel(c, vTime(c.video)) : null;
  }

  // ====================================================================
  // テキスト（文字のレイヤー）と、音声入力
  // ====================================================================
  /*
   *  コンポジションの上に、文字を重ねる。いちばん上のレイヤー（映像のトラックと「重ねて表示」より手前）で、
   *  プレビュー・チェック動画の録画・通常レンダリングのすべてに入る（ffmpeg で直接書き出すときは入らない）。
   *  texts[] : { id, text, t0（始まり・秒）, dur（長さ・秒）, x, y（文字のかたまりの中心。画面の幅・高さに対する 0〜1）,
   *              size（文字の大きさ。画面の高さに対する %）, color, bg（黒い帯を敷く） }
   *    t0・dur は、完成動画のフレームの境目に置く。並びの後ろのものほど、手前に描く。
   *  音声入力は、字幕エディタと同じ音声認識（Whisper。subtitle-worker.js）を、このブラウザの中で動かす。声は外へ送らない。
   */
  let workArea = null; // ワークエリア（playRange の説明を参照）
  let texts = [], tlMarks = []; // tlMarks：目盛りのマーク（cmdMark の説明を参照）
  const textTool = { on: false, selId: null, visible: true, ver: 0, sig: '', fresh: null };
  const textStyle = { size: 6, color: '#ffffff', bg: true }; // 次に置く文字の見た目（最後に使ったもの）
  const TEXT_FONT = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Meiryo", "Noto Sans JP", "Noto Sans CJK JP", sans-serif';
  const TEXT_DEFAULT_SEC = 3; // クリップのない所に置いたときの長さ
  const textById = (id) => texts.find((x) => x.id === id) || null;
  const selectedText = () => textById(textTool.selId);
  const textLaneOn = () => texts.length > 0 || textTool.on;
  const textShownAt = (x, t) => t >= x.t0 - EPS && t < x.t0 + x.dur - EPS;
  // いま映っているフレームの頭の時刻（再生中の位置はフレームの途中にあるので、書き出しと同じフレームに直す。最後の瞬間は、最後のフレーム）
  function textTime() {
    const fps = settings.fps, n = Math.max(1, Math.round(totalDur * fps));
    return clamp(Math.floor(state.progT * fps + 1e-6), 0, n - 1) / fps;
  }
  const textMeasure = document.createElement('canvas').getContext('2d');
  // 文字のかたまりの寸法（W × H の画面に描くとき）。bx, by, bw, bh は、帯（文字のまわりの余白を含む四角）
  function textLayout(x, W, H) {
    const px = Math.max(4, (x.size / 100) * H);
    const lines = String(x.text || '').split('\n');
    const g = textMeasure;
    g.font = `700 ${px}px ${TEXT_FONT}`;
    const lh = px * 1.3;
    let w = px * 0.6;
    for (const l of lines) w = Math.max(w, g.measureText(l).width);
    const h = lh * lines.length;
    const padX = px * 0.45, padY = px * 0.18;
    const cx = x.x * W, cy = x.y * H;
    return { px, lines, lh, w, h, cx, cy, bx: cx - w / 2 - padX, by: cy - h / 2 - padY, bw: w + padX * 2, bh: h + padY * 2 };
  }
  const colorIsDark = (hex) => {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? (parseInt(m[1], 16) * 299 + parseInt(m[2], 16) * 587 + parseInt(m[3], 16) * 114) / 1000 < 110 : false;
  };
  function drawTextItem(g, x, W, H) {
    if (!x.text) return;
    const L = textLayout(x, W, H);
    g.save();
    g.font = `700 ${L.px}px ${TEXT_FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (x.bg) {
      g.fillStyle = 'rgba(0,0,0,0.62)';
      g.beginPath();
      if (g.roundRect) g.roundRect(L.bx, L.by, L.bw, L.bh, L.px * 0.18); else g.rect(L.bx, L.by, L.bw, L.bh);
      g.fill();
    }
    // 縁取り：帯がないときは太く（絵の上でも読めるように）。黒い文字には白い縁
    g.lineJoin = 'round';
    g.lineWidth = Math.max(1, L.px * (x.bg ? 0.07 : 0.16));
    g.strokeStyle = colorIsDark(x.color) ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.92)';
    g.fillStyle = x.color;
    L.lines.forEach((l, i) => {
      const y = L.cy - L.h / 2 + L.lh * (i + 0.5);
      g.strokeText(l, L.cx, y);
      g.fillText(l, L.cx, y);
    });
    g.restore();
  }
  // t（フレームの頭の時刻）に出ている文字を、全部描く。プレビューと、通常レンダリング（job.drawOver）の両方から使う
  function drawTexts(g, W, H, t) {
    if (!textTool.visible) return;
    for (const x of texts) if (textShownAt(x, t)) drawTextItem(g, x, W, H);
  }
  const textsInOutput = () => textTool.visible && texts.some((x) => x.text);
  /*
   * 読み上げの声（1210z）：字幕エディタで作った声を、テキストに付けて持つ（x.say = { id, dur }。音の中身は sayBufs に置く）
   *   ・声は、その文字の出始め（x.t0）から鳴る。文字を動かす・消す・複製すると、声も一緒に動く・消える・複製される
   *   ・プレビューの再生（sayTick）、チェック動画の録画（元動画の音と同じ道を通す）、通常レンダリング（job.mixAudio → sayMixInto）に入る
   *   ・テキストを非表示（目のボタン）にしても、声は鳴る（声だけを使うこともできる）。声のオン／オフは、テキストの段の ♪
   *   ・sayOpt.gain：声の大きさ（1 = そのまま）。sayOpt.duck：声が鳴っている間の、元動画の音の大きさ（1 = 変えない）
   *   ・元に戻す（Ctrl+Z）のために、音の中身は消さずに持っておく（プロジェクトには、使っているものだけ入れる）
   */
  const sayBufs = new Map(); // 声の id → { buf: AudioBuffer（モノラル） }
  const sayOpt = { on: true, gain: 1, duck: 1 };
  const sayLive = new Map(); // 鳴っている声：テキストの id → { node, sayId, at（鳴らし始めた audioCtx の時刻）, off（声のどこから鳴らしたか） }
  let sayBus = null, sayDuckK = 1, sayTry = null;
  const sayOf = (x) => (x && x.say && sayBufs.get(x.say.id)) || null;
  const sayCount = () => texts.reduce((n, x) => n + (sayOf(x) ? 1 : 0), 0);
  const sayInOutput = () => sayOpt.on && !settings.noAudio && sayCount() > 0;
  // 音の中身（モノラルの波形）を、声として登録する。返り値：声の id
  function sayBuf(sr, pcm) {
    const rate = clamp(Math.round(+sr) || 24000, 8000, 96000);
    const data = pcm instanceof Float32Array ? pcm : Float32Array.from(pcm);
    const buf = new AudioBuffer({ length: Math.max(1, data.length), sampleRate: rate, numberOfChannels: 1 });
    buf.getChannelData(0).set(data.subarray(0, buf.length));
    return buf;
  }
  function sayPut(sr, pcm, id) {
    const buf = sayBuf(sr, pcm);
    // id は文字で、ほかのプロジェクトの声とも重ならないもの（プロジェクトに入れて、開き直しても同じ id を使うため）
    id = id ? String(id) : 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    sayBufs.set(id, { buf });
    return id;
  }
  /*
   * 決まった波形（読み上げの声・分離した音）を、いまの再生の速さで鳴らす
   *   buf の from 秒から dur 秒ぶんを、頭が完成動画の t0 秒になる位置で。off：その中の、いまの位置
   *   ・ふつうの速さ：そのまま鳴らす（BufferSource）
   *   ・スロー再生：BufferSource で遅くすると、音が低くなる。音の高さを保つため、いまの位置を含む 60 秒までを WAV にして、audio 要素で鳴らす
   *     （動画の音と同じく、ブラウザが高さを保って遅くする）。端末に再生を断られたら（iPhone・iPad）、低くなっても、BufferSource で鳴らす
   */
  const SLOW_PART = 60;
  const slowParts = new Map(); // 「波形の名前＋範囲」→ { url, used }
  let slowTape = false;
  function slowFree(all = true) {
    for (const [k, q] of slowParts) if (all || !q.used) { URL.revokeObjectURL(q.url); slowParts.delete(k); }
  }
  function slowWav(buf, from, dur) {
    const sr = buf.sampleRate, i0 = Math.round(from * sr), n = Math.max(1, Math.min(buf.length - i0, Math.round(dur * sr)));
    const ch = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i)), C = ch.length;
    const b = new DataView(new ArrayBuffer(44)), str = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); b.setUint32(4, 36 + n * C * 2, true); str(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, C, true);
    b.setUint32(24, sr, true); b.setUint32(28, sr * C * 2, true); b.setUint16(32, C * 2, true); b.setUint16(34, 16, true); str(36, 'data'); b.setUint32(40, n * C * 2, true);
    const d = new Int16Array(n * C);
    for (let c = 0; c < C; c++) for (let i = 0, x = ch[c]; i < n; i++) d[i * C + c] = clamp(x[i0 + i], -1, 1) * 32767;
    return new Blob([b, d], { type: 'audio/wav' });
  }
  function ring(buf, from, off, dur, t0, key, out) {
    const rate = viewRate;
    if (rate === 1 || slowTape) {
      const node = audioCtx.createBufferSource(), at = audioCtx.currentTime;
      node.buffer = buf;
      node.playbackRate.value = rate;
      node.connect(out);
      node.start(0, from + off, dur - off);
      return { rate, end: dur, pos: () => (audioCtx.currentTime - at) * rate + off, stop() { try { node.stop(); } catch (_) { /* 止め済み */ } try { node.disconnect(); } catch (_) { /* */ } } };
    }
    const a = Math.floor(off / SLOW_PART) * SLOW_PART, b = Math.min(dur, a + SLOW_PART), id = [key, from, a, b].join('|');
    let q = slowParts.get(id);
    if (!q) {
      if (slowParts.size > 12) slowFree(false);
      slowParts.set(id, q = { url: URL.createObjectURL(slowWav(buf, from + a, b - a)), used: 0 });
    }
    q.used++;
    const el = document.createElement('audio'), node = audioCtx.createMediaElementSource(el), born = performance.now();
    node.connect(out);
    let on = true, run = false;
    const r = {
      rate, end: b,
      pos: () => (run || performance.now() - born > 1500 ? a + el.currentTime : state.progT - t0), // 動き出すまでは、ずれを見ない
      stop() { if (!on) return; on = false; q.used--; el.pause(); node.disconnect(); el.removeAttribute('src'); el.load(); },
    };
    el.preload = 'auto';
    el.defaultPlaybackRate = rate;
    el.src = q.url;
    el.playbackRate = rate;
    el.addEventListener('loadedmetadata', () => {
      if (!on) return;
      el.currentTime = clamp(state.progT - t0 - a, 0, b - a);
      el.play().then(() => { run = true; if (r.began) r.began(); }, (e) => { if (on && e && e.name === 'NotAllowedError') { slowTape = true; r.rate = 0; } });
    }, { once: true });
    return r;
  }
  // 鳴っている音が、いまの位置（その波形の中の時刻 x）と速さに合っているか。ずれていたら（シーク・繰り返し・動画の待ち）、鳴らし直す
  const ringOk = (r, x) => r.rate === viewRate && x < r.end && Math.abs(r.pos() - x) < (viewRate === 1 ? 0.25 : 0.12);
  function sayStop(tid) {
    const s = sayLive.get(tid);
    if (!s) return;
    s.ring.stop();
    sayLive.delete(tid);
  }
  function sayStopAll() { for (const tid of [...sayLive.keys()]) sayStop(tid); }
  // 声が鳴っている間は、元動画の音を小さくする
  function sayDuckSync() {
    const k = sayLive.size ? clamp(sayOpt.duck, 0, 1) : 1;
    if (k === sayDuckK) return;
    sayDuckK = k;
    for (const c of everyClip()) updateClipGain(c);
  }
  // 再生に合わせて、声を鳴らす・止める（メインループから、毎回呼ぶ）
  function sayTick() {
    if (!sayLive.size && !(state.playing && texts.length)) return;
    // キャッシュ再生（作り置きの動画）の間は、鳴らさない：作り置きの音声に、もう声が入っている
    const on = state.playing && state.mode === 'program' && !state.cachePlay && sayInOutput() && audioCtx && audioCtx.state === 'running' && !(state.exporting && state.exporting.offline);
    const t = state.progT;
    for (const [tid, s] of sayLive) {
      const x = textById(tid), e = on ? sayOf(x) : null;
      // 位置がずれたら（シーク・繰り返し・動画の待ち）、いったん止めて、下で鳴らし直す
      const ok = e && x.say.id === s.sayId && t >= x.t0 - 0.03 && t < x.t0 + e.buf.duration - 0.02
        && ringOk(s.ring, t - x.t0);
      if (!ok) sayStop(tid);
    }
    if (on) {
      if (!sayBus) {
        sayBus = audioCtx.createGain();
        sayBus.connect(monitorGain); // スピーカーへ
        sayBus.connect(recBus);      // チェック動画の録画へ（元動画の音と同じ道）
      }
      sayBus.gain.value = clamp(sayOpt.gain, 0, 2);
      for (const x of texts) {
        if (sayLive.has(x.id)) continue;
        const e = sayOf(x);
        if (!e) continue;
        const off = t - x.t0;
        if (off < 0 || off >= e.buf.duration - 0.04) continue;
        try {
          sayLive.set(x.id, { ring: ring(e.buf, 0, off, e.buf.duration, x.t0, 'say:' + x.say.id, sayBus), sayId: x.say.id });
        } catch (err) { console.warn(err); }
      }
    }
    sayDuckSync();
  }
  // 書き出しの音声（channels = [L, R]）に、声を重ねる。声のある所は、元の音を小さく（つなぎ目は 30ms でなめらかに）
  function sayMixInto(ch, sr, opt = sayOpt, items = texts.map((x) => ({ x, e: sayOf(x) }))) {
    const len = ch[0].length, g = clamp(opt.gain, 0, 2), duck = clamp(opt.duck, 0, 1);
    const list = items.filter((v) => v.e && v.x.t0 * sr < len);
    if (!list.length) return;
    if (duck < 1) {
      const env = new Float32Array(len).fill(1), ramp = Math.max(1, Math.round(sr * 0.03));
      for (const { x, e } of list) {
        const a = Math.round(x.t0 * sr), b = Math.min(len, Math.round((x.t0 + e.buf.duration) * sr));
        for (let i = Math.max(0, a - ramp); i < Math.min(len, b + ramp); i++) {
          const f = i < a ? (a - i) / ramp : i >= b ? (i - b + 1) / ramp : 0; // 0：声の中、1：声から離れた所
          env[i] = Math.min(env[i], duck + (1 - duck) * Math.min(1, f));
        }
      }
      for (let i = 0; i < len; i++) { ch[0][i] *= env[i]; ch[1][i] *= env[i]; }
    }
    for (const { x, e } of list) {
      const src = e.buf.getChannelData(0), k = e.buf.sampleRate / sr, o = Math.round(x.t0 * sr);
      const n = Math.min(len - o, Math.floor((src.length - 1) / k));
      for (let i = Math.max(0, -o); i < n; i++) {
        const p = i * k, j = p | 0, v = (src[j] + (src[j + 1] - src[j]) * (p - j)) * g; // 速さ（1 秒あたりの数）が違うときは、間をうめる
        ch[0][o + i] += v; ch[1][o + i] += v;
      }
    }
  }
  // ====================================================================
  // 音の分離（タイムラインのクリップの音を、映像から切り離して、別のブロックにする。1210zg から）
  // ====================================================================
  /*
   *  c.sep   : 音を分離しているクリップの、組の id（分離していなければ null）。分離している間、クリップ自身の音は出ない
   *  atracks : 音声トラック（♪ の段）[{ id, on }]。はじめは 1 本。「＋ 音声」で、いくつでも足せる（1210zz から）
   *     1 本だけで、音のブロックがないときは、段を出さない（atrackKeep = true：「＋ 音声」で出したので、空でも出しておく）
   *  aclips  : 音のブロック [{ id, key, name, group, t0, in, out, volume, track, snd }]
   *     vkeys    : 音量のアニメーション（1211b から）[{ id, t（ブロックの頭からの秒。フレームの頭にそろえる）, v（音量 0〜2） }]。ないときは、全体が volume
   *     snd      : true なら、音声ファイル（mp3・wav など）を置いたもの（1211a から）。元のクリップはない（group は空。「分離をやめる」もない）
   *     track    : 入っている音声トラックの番号（atracks の id）
   *     key      : 音の中身（sepMedia）の鍵。同じ動画ファイルなら、同じ
   *     group    : どのクリップから分けたか（c.sep と同じ値。切って増えたブロックも、同じ組のまま）
   *     t0       : コンポジションの上の、始まりの時刻（秒）。クリップと違って、好きな位置に置ける（重ねてもよい）
   *     in / out : 元の動画の中の、鳴らす範囲（秒）。速さは、いつも等倍（クリップの伸縮・静止・逆再生は、付いてこない）
   *  音の中身は、動画ファイルから読み出した波形（AudioBuffer）。
   *    プレビューの再生（sepTick）、チェック動画の録画（元動画の音と同じ道を通す）、通常レンダリング（job.mixAudio → sepMixInto）に入る。
   *    ffmpeg のコマンドには入らない（読み上げの声と同じ）。再生・書き出しの終わり（映像の終わり）より後ろは、鳴らない
   *  「分離をやめる」と、その組のブロックをすべて消して、クリップの音を、映像に付いた元の状態に戻す（分けて編集した音は残らない）
   *  スマホ用の画面では、見るだけ（分離・移動・切る操作は、パソコン用の画面で）
   */
  let aclips = [];
  const sepMedia = new Map(); // 鍵 → { file, buf（AudioBuffer。読めていなければ null）, state: 'idle' | 'load' | 'ok' | 'fail', peaks, wait }
  const sepKeys = new Map();  // File → 鍵
  let atracks = [{ id: 1, on: true }], atrackKeep = false;
  const atrackOf = (a) => atracks.find((t) => t.id === a.track) || atracks[0];
  const atrackName = (t) => (atracks.length > 1 ? `♪${t.id}` : '♪');
  // ♪ の段の on / off（off の間は、録画・書き出しにも入らない）。段ごとに持つ。ここは、全部まとめて見る・変えるとき用
  const sepOpt = { get on() { return atracks.some((t) => t.on); }, set on(v) { for (const t of atracks) t.on = !!v; } };
  const sepLive = new Map();  // 鳴っているブロック：id → { node, gain, at（鳴らし始めた audioCtx の時刻）, off（ブロックのどこから鳴らしたか）, sig }
  let sepBus = null;
  const SEP_SR = 48000, SEP_PEAK_HZ = 200;
  const aclipById = (id) => aclips.find((a) => a.id === id) || null;
  const selAclip = () => (state.selAudio != null ? aclipById(state.selAudio) : null);
  const aclipDur = (a) => Math.max(0, a.out - a.in);
  // ---- 音量のアニメーション：キーとキーの間は、まっすぐに変わる。最初のキーより前・最後のキーより後ろは、そのキーの音量のまま
  const volKeys = (a) => a.vkeys || [];
  function volAt(a, t) {
    const ks = volKeys(a);
    if (!ks.length) return a.volume;
    if (t <= ks[0].t) return ks[0].v;
    for (let i = 1; i < ks.length; i++) if (t < ks[i].t) { const p = ks[i - 1], q = ks[i]; return p.v + (q.v - p.v) * (t - p.t) / (q.t - p.t); }
    return ks[ks.length - 1].v;
  }
  const volSort = (ks) => ks.sort((x, y) => x.t - y.t);
  const aclipFrames = (a) => Math.max(1, Math.round(aclipDur(a) * settings.fps));
  const volKeyNear = (a, t) => volKeys(a).find((k) => Math.abs(k.t - t) < 0.5 / settings.fps) || null;
  // 白い線は、ブロックの何フレーム目か（0 から）。out：ブロックの外
  function volPos(a) {
    const fps = settings.fps, f = Math.round(state.progT * fps) - Math.round(a.t0 * fps), n = aclipFrames(a);
    return { f, n, t: f / fps, out: f < 0 || f >= n };
  }
  let sndDrag = false; // 音声ファイルの素材をドラッグしている間：置く先の ♪ の段を、なくても出しておく
  const audioLaneOn = () => aclips.length > 0 || atracks.length > 1 || atrackKeep || sndDrag;
  // 音のブロックの終わり（秒）。映像のトラックが、どれも空のときの、タイムラインの長さに使う
  const aclipsEnd = () => aclips.reduce((m, a) => Math.max(m, a.t0 + aclipDur(a)), 0);
  // 置く段：その時間が空いている、いちばん上の段。どこも空いていなければ、いちばん上の段に重ねる
  const freeAtrack = (t0, d) => atracks.find((t) => !aclips.some((x) => atrackOf(x) === t && x.t0 < t0 + d - EPS && x.t0 + aclipDur(x) > t0 + EPS)) || atracks[0];
  const sepWord = (at) => { const l = aclips.filter((a) => atrackOf(a) === at); return l.some((a) => a.snd) || (!l.length && aclips.some((a) => a.snd)) ? '音' : '分離した音'; }; // 段・ボタンに出す呼び名
  const audioLanes = () => (audioLaneOn() ? atracks.length : 0);
  const sepBuf = (a) => { const m = sepMedia.get(a.key); return m && m.state === 'ok' ? m.buf : null; };
  const sepInOutput = () => !settings.noAudio && aclips.some((a) => atrackOf(a).on);
  // 音を分離できるクリップ：タイムラインに置いた動画で、音声が入っているもの（素材・空白・画像・PNG 連番は、できない）
  const canSep = (c) => !!c && !isBin(c) && !c.gap && !c.still && !silentSeq(c) && c.hasAudio !== false && !!c.ready;
  const sepSig = (a) => `${a.key}|${a.t0}|${a.in}|${a.out}`;
  function sepKeyOf(file) {
    let k = sepKeys.get(file);
    if (!k) { k = 'a' + uid(); sepKeys.set(file, k); sepMedia.set(k, { file, buf: null, state: 'idle', peaks: null, wait: null }); }
    return k;
  }
  // 波形の絵のための、山の高さ（1 秒あたり SEP_PEAK_HZ 個。0〜255）
  function sepPeaks(buf) {
    const n = Math.max(1, Math.ceil(buf.duration * SEP_PEAK_HZ)), step = buf.sampleRate / SEP_PEAK_HZ;
    const out = new Uint8Array(n), L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    for (let i = 0; i < n; i++) {
      let mx = 0;
      const e = Math.min(L.length, Math.floor((i + 1) * step));
      for (let j = Math.floor(i * step); j < e; j += 4) { const v = Math.max(Math.abs(L[j]), Math.abs(R[j])); if (v > mx) mx = v; }
      out[i] = Math.min(255, Math.round(mx * 255));
    }
    return out;
  }
  // 音の中身を読む（動画ファイルを丸ごと読んで、波形にする。通常レンダリングの音声と同じ読みかた）。読めたら true
  function sepLoad(key) {
    const m = sepMedia.get(key);
    if (!m) return Promise.resolve(false);
    if (m.state === 'ok') return Promise.resolve(true);
    if (m.wait) return m.wait;
    m.state = 'load';
    m.wait = (async () => {
      try {
        const ctx = new OfflineAudioContext(2, 1, SEP_SR);
        const n = nests.get(m.file); // プロジェクトの素材：中の音を混ぜたもの
        const buf = await ctx.decodeAudioData(await (n && n.seq ? await n.seq.audioFile() : m.file).arrayBuffer());
        m.buf = buf; m.peaks = sepPeaks(buf); m.state = 'ok';
      } catch (e) { m.buf = null; m.peaks = null; m.state = 'fail'; } // 音声トラックなし・読めない形式
      m.wait = null;
      return m.state === 'ok';
    })();
    return m.wait;
  }
  // まだ読んでいない音があれば、読み始める（プロジェクトを開いた後・元に戻した後）。読めたら、描き直す
  function sepNeed() {
    for (const a of aclips) {
      const m = sepMedia.get(a.key);
      if (m && m.state === 'idle') sepLoad(a.key).then(() => { if (aclips.some((x) => x.key === a.key)) renderProgramTimeline(); });
    }
  }
  function selectAclip(id) {
    state.selAudio = aclipById(id) ? id : null;
    state.selVkey = null;
    if (state.selAudio != null) setTab('clip'); // プロパティに、このブロックの情報を出す
    refreshAll();
  }
  // クリップの音を分離する：クリップの映像が動き始める位置に、使っている範囲（イン点〜アウト点）の音のブロックを置く
  async function sepClip(c, anchor) {
    if (blockedWhileRec()) return false;
    if (!canSep(c)) { toast('このクリップの音は、分離できません（タイムラインに置いた動画で、音声が入っているものだけ）', anchor, 3200); return false; }
    if (c.sep) { toast(`${c.name}：もう、音を分離しています`, anchor); return false; }
    const key = sepKeyOf(c.file), m = sepMedia.get(key);
    if (m.state !== 'ok') toast(`${c.name}：音を読み込んでいます…`, anchor, 4000);
    const ok = await sepLoad(key);
    if (!ok) { toast(`${c.name}：音を読めませんでした（音声が入っていないか、このブラウザでは読めない形式です）`, anchor, 4200); return false; }
    if (c.sep || !allClips().includes(c) || blockedWhileRec()) return false; // 読み込みを待っている間に、変わった
    buildPieces();
    const ps = trackOf(c).pieces.filter((p) => p.clip === c);
    if (!ps.length) return false;
    const out = Math.min(c.out, m.buf.duration);
    if (out - c.in < 1 / settings.fps) { toast(`${c.name}：使っている範囲に、音がありません`, anchor, 3200); return false; }
    stop();
    commit();
    const group = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); // 開き直しても重ならないもの（プロジェクトに入れる）
    c.sep = group;
    c.muted = false; // 音を使うために分けるので、音声off だったクリップは on にしておく（分離をやめると、音は on で映像に戻る）
    const first = ps.find((p) => p.type === 'play') || ps[0];
    const a = { id: uid(), key, name: c.name, group, t0: first.outStart, in: c.in, out, volume: c.volume };
    a.track = freeAtrack(a.t0, aclipDur(a)).id;
    aclips.push(a);
    state.selAudio = a.id;
    updateClipGain(c);
    if (state.mode !== 'program') setMode('program'); // ♪ の段は、コンポジションのタイムラインにある
    toast(`${c.name}：音を分離しました（下の ♪ の段。ドラッグで移動、b キーで切れます）`, anchor, 3200);
    refreshAll();
    return true;
  }
  /*
   * 音声ファイルの素材を、♪ の段に置く（1211a から）。list：素材の並び（続けて並べる）
   *   t：始まりの時刻（秒。省くと、白い線の位置）。at：音声トラック（省くと、その時間が空いている、いちばん上の段）
   *   置くのは、素材のイン点〜アウト点。置いた数を返す
   */
  function placeSounds(list, { t = state.progT, at = null, anchor, noCommit, go } = {}) {
    const ok = list.filter((s) => s && s.snd && bin.includes(s) && s.ready && s.out - s.in > 1e-3);
    if (blockedWhileRec()) return 0;
    if (!ok.length) { const s = list[0]; if (s) toast(s.failed ? `${s.name}：読み込めなかった素材は、置けません` : `${s.name}：読み込みが終わってから、置いてください`, anchor); return 0; }
    stop();
    if (!noCommit) commit();
    buildPieces();
    let pos = Math.max(0, snapOut(totalDur > 0 ? Math.min(t, totalDur - 1 / settings.fps) : totalDur || aclips.length ? t : 0)), a = null;
    const p0 = pos;
    for (const s of ok) {
      a = { id: uid(), key: sepKeyOf(s.file), name: s.name, group: '', t0: pos, in: s.in, out: s.out, volume: s.volume, snd: true };
      a.track = (at && atracks.includes(at) ? at : freeAtrack(pos, s.out - s.in)).id;
      aclips.push(a);
      pos = Math.ceil((pos + aclipDur(a)) * settings.fps - 1e-6) / settings.fps;
    }
    if (go) { state.selAudio = a.id; if (state.mode !== 'program') setMode('program'); setTab('clip'); }
    const over = totalDur > 0 && pos > playEnd() + 1 / settings.fps;
    toast(`${ok.length > 1 ? `${ok.length} 個の音声` : ok[0].name}：♪ の段の ${Math.round(p0 * settings.fps) + 1} フレーム目に置きました${over ? '\n映像の終わりより後ろは、鳴りません' : ''}`, anchor, over ? 3600 : undefined);
    refreshAll();
    return ok.length;
  }
  // 音声ファイルの絵（素材の一覧・ソースタイムラインに出す、波形）。14 枚に分けたものと、全体の 1 枚
  function soundThumbs(c) {
    const m = sepMedia.get(sepKeyOf(c.file));
    if (!m || !m.peaks) return;
    const pk = m.peaks, W = 160, H = 90, top = peakTop(pk);
    const pic = (a, b) => {
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const g = cv.getContext('2d');
      g.fillStyle = '#15392f'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#a8ecd0';
      for (let x = 0; x < W; x += 2) { const h = Math.max(1, (peakIn(pk, a + (x / W) * (b - a), a + ((x + 2) / W) * (b - a)) / top) * (H - 10)); g.fillRect(x, (H - h) / 2, 1.5, h); }
      return cv.toDataURL('image/png');
    };
    c.thumb = pic(0, pk.length);
    c.thumbs = Array.from({ length: THUMB_N }, (_, i) => pic((i / THUMB_N) * pk.length, ((i + 1) / THUMB_N) * pk.length));
  }
  const peakTop = (pk) => Math.max(8, peakIn(pk, 0, pk.length)); // 小さい音でも形が見えるように、いちばん大きい所に合わせる
  const peakIn = (pk, a, b) => { let m = 0; for (let i = Math.floor(a), e = Math.max(i + 1, Math.floor(b)); i < e && i < pk.length; i++) if (pk[i] > m) m = pk[i]; return m; };
  // ソース表示：絵の代わりに、波形と名前を出す（鳴り終わった所までは、明るく）。波形は、同じ間は使い回す
  let sndCard = null;
  function drawSoundCard(c, t) {
    const W = screen.width, H = screen.height, m = sepMedia.get(sepKeyOf(c.file)), pk = m && m.peaks, sig = `${c.id}|${W}x${H}|${pk ? 1 : 0}`;
    if (!sndCard || sndCard.sig !== sig) {
      const make = (col) => {
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const g = cv.getContext('2d'), n = 240, w = (W * 0.9) / n, top = pk ? peakTop(pk) : 1;
        g.fillStyle = col;
        for (let i = 0; i < n; i++) { const h = Math.max(2, pk ? (peakIn(pk, (i / n) * pk.length, ((i + 1) / n) * pk.length) / top) * H * 0.5 : 0); g.fillRect(W * 0.05 + i * w, (H - h) / 2, w * 0.7, h); }
        return cv;
      };
      sndCard = { sig, dim: make('#2f7a62'), lit: make('#a8ecd0') };
    }
    const x = W * 0.05 + W * 0.9 * (c.duration ? clamp(t / c.duration, 0, 1) : 0);
    sctx.fillStyle = '#0f1a17'; sctx.fillRect(0, 0, W, H);
    sctx.drawImage(sndCard.dim, 0, 0);
    if (x >= 1) sctx.drawImage(sndCard.lit, 0, 0, x, H, 0, 0, x, H);
    sctx.fillStyle = '#fff'; sctx.fillRect(x - H / 720, H * 0.2, H / 360, H * 0.6);
    sctx.font = `${Math.round(H * 0.04)}px sans-serif`; sctx.textAlign = 'center'; sctx.fillStyle = '#dfe6e3';
    sctx.fillText(`♪ ${c.name}`, W / 2, H * 0.13, W * 0.9);
    sctx.textAlign = 'start';
  }
  // 分離をやめる：その組のブロックをすべて消して、クリップの音を、映像に付いた元の状態に戻す
  function unsepGroup(group, anchor) {
    if (blockedWhileRec() || !group) return false;
    const cs = allClips().filter((c) => c.sep === group), n = aclips.filter((a) => a.group === group).length;
    if (!cs.length && !n) return false;
    stop();
    commit();
    for (const c of cs) c.sep = null;
    aclips = aclips.filter((a) => a.group !== group);
    if (!selAclip()) state.selAudio = null;
    sepStopAll();
    for (const c of cs) updateClipGain(c);
    toast(cs.length ? `${cs[0].name}：音を、映像に付いた元の状態に戻しました（分けて編集した音は消しました。Ctrl+Z で戻せます）` : '分離した音を消しました（元のクリップは、もうありません。Ctrl+Z で戻せます）', anchor, 3600);
    refreshAll();
    return true;
  }
  // ブロックを、コンポジションの時刻 t で 2 つに切る（フレームの境目で）
  function splitAclip(a, t, anchor) {
    if (blockedWhileRec() || !a) return null;
    const fps = settings.fps;
    const cut = (Math.round(t * fps) - Math.round(a.t0 * fps)) / fps; // ブロックの頭からの秒
    if (cut < 1 / fps - EPS || cut > aclipDur(a) - 1 / fps + EPS) { toast('白い線を、選んだ音のブロックの中（端から 1 フレーム以上、内側）に置いてから、押してください', anchor, 3400); return null; }
    stop();
    commit();
    const r = { ...a, id: uid(), t0: a.t0 + cut, in: a.in + cut };
    if (volKeys(a).length) { // 音量のキーも分ける。切った所に、そこの音量のキーを足して、聞こえ方が変わらないようにする
      const ks = a.vkeys, h = 0.5 / fps, L = ks.filter((k) => k.t < cut - h), Rk = ks.filter((k) => k.t >= cut - h);
      const tl = cut - 1 / fps, vl = volAt(a, tl), vr = volAt(a, cut);
      if (Rk.length && !L.some((k) => Math.abs(k.t - tl) < h)) L.push({ id: uid(), t: tl, v: vl });
      if (L.length && !Rk.some((k) => Math.abs(k.t - cut) < h)) Rk.unshift({ id: uid(), t: cut, v: vr });
      a.vkeys = volSort(L);
      r.vkeys = Rk.map((k) => ({ id: uid(), t: Math.max(0, k.t - cut), v: k.v }));
    }
    a.out = a.in + cut;
    aclips.splice(aclips.indexOf(a) + 1, 0, r);
    state.selVkey = null;
    state.selAudio = r.id; // 後ろ側を選ぶ（続けて、動かしたり消したりできるように）
    sepStopAll();
    toast(`♪ ${a.name}：${Math.round(r.t0 * fps) + 1} フレーム目で切りました`, anchor);
    refreshAll();
    return r;
  }
  /*
   * ブロックを複製する（1211r から）。鳴らす範囲・音量・音量のキーも写す。分離した音は、組（group）も同じ：「分離をやめる」と、いっしょに消える
   *   置くのは、同じ段の、すぐ後ろ。ほかのブロックがあるときは、その後ろの、入る所。
   *   完成動画の終わりより後ろになるとき（全体に敷いた BGM など）は、見えない所に置かないように、元と同じ位置に（空いている段があれば、そこへ）
   */
  const cloneAclip = (a) => ({ ...a, id: uid(), ...(a.vkeys ? { vkeys: a.vkeys.map((k) => ({ ...k, id: uid() })) } : {}) });
  function duplicateAclip(a, anchor) {
    if (blockedWhileRec() || !a || !aclips.includes(a)) return null;
    stop();
    commit();
    buildPieces();
    const fps = settings.fps, up = (t) => Math.ceil(t * fps - 1e-6) / fps, d = aclipDur(a), c = cloneAclip(a);
    c.t0 = up(a.t0 + d);
    for (const x of aclips.filter((x) => atrackOf(x) === atrackOf(a)).sort((p, q) => p.t0 - q.t0)) {
      if (x.t0 < c.t0 + d - EPS && x.t0 + aclipDur(x) > c.t0 + EPS) c.t0 = up(x.t0 + aclipDur(x));
    }
    const over = totalDur > 0 && c.t0 > totalDur - 0.5 / fps;
    if (over) { c.t0 = a.t0; c.track = freeAtrack(a.t0, d).id; }
    aclips.splice(aclips.indexOf(a) + 1, 0, c);
    state.selVkey = null;
    state.selAudio = c.id; // 続けて動かせるように、複製したほうを選ぶ
    sepStopAll();
    toast(over ? `♪ ${a.name}：複製しました。後ろに置く所がないので、同じ位置に重ねました（ドラッグで動かせます。重なっている間は、音が大きくなります）`
      : `♪ ${a.name}：複製して、${Math.round(c.t0 * fps) + 1} フレーム目に置きました`, anchor, over ? 4500 : undefined);
    refreshAll();
    return c;
  }
  function removeAclip(a, anchor) {
    if (blockedWhileRec() || !a || !aclips.includes(a)) return false;
    stop();
    commit();
    aclips.splice(aclips.indexOf(a), 1);
    if (state.selAudio === a.id) state.selAudio = null;
    sepStopAll();
    toast(`♪ ${a.name}：音のブロックを削除しました（Ctrl+Z で戻せます）`, anchor);
    refreshAll();
    return true;
  }
  // ブロックの始まりを、f フレーム目（1 から）にする
  function moveAclip(a, frame) {
    if (blockedWhileRec() || !a) return false;
    const fps = settings.fps, f = Math.max(0, Math.round(frame) - 1);
    if (Math.round(a.t0 * fps) === f) return false;
    stop();
    commit();
    a.t0 = f / fps;
    sepStopAll();
    refreshAll();
    return true;
  }
  function sepStop(id) {
    const s = sepLive.get(id);
    if (!s) return;
    s.ring.stop();
    try { s.gain.disconnect(); } catch (_) { /* */ }
    sepLive.delete(id);
  }
  function sepStopAll() { for (const id of [...sepLive.keys()]) sepStop(id); }
  // 鳴っているブロックの音量。キーがあるときは、この先の変わり方を、まとめて予約する（画面の更新の間隔で、音が段々にならないように）
  function volLive(s, a) {
    const ks = volKeys(a), g = s.gain.gain, sig = ks.map((k) => k.t + ':' + k.v).join();
    if (s.vsig !== sig) {
      s.vsig = sig;
      g.cancelScheduledValues(0);
      if (ks.length) {
        const now = audioCtx.currentTime, cur = Math.max(0, s.ring.pos()), k1 = s.ring.rate || 1;
        g.setValueAtTime(clamp(volAt(a, cur), 0, 2), now);
        for (const k of ks) if (k.t > cur) g.linearRampToValueAtTime(clamp(k.v, 0, 2), now + (k.t - cur) / k1);
      }
    }
    if (!ks.length) g.value = clamp(a.volume, 0, 2);
  }
  // 再生に合わせて、分離した音を鳴らす・止める（メインループから、毎回呼ぶ。読み上げの声と同じやりかた）
  function sepTick() {
    if (!sepLive.size && !(state.playing && aclips.length)) return;
    // キャッシュ再生（作り置きの動画）の間は、鳴らさない：作り置きの音声に、もう入っている
    const on = state.playing && state.mode === 'program' && !state.cachePlay && sepInOutput() && audioCtx && audioCtx.state === 'running' && !(state.exporting && state.exporting.offline);
    const t = state.progT, end = playEnd();
    for (const [id, s] of sepLive) {
      const a = on ? aclipById(id) : null;
      // 位置がずれたら（シーク・繰り返し・動画の待ち）、いったん止めて、下で鳴らし直す
      const ok = a && atrackOf(a).on && sepBuf(a) && s.sig === sepSig(a) && t >= a.t0 - 0.03 && t < a.t0 + aclipDur(a) - 0.02 && t < end
        && ringOk(s.ring, t - a.t0);
      if (!ok) sepStop(id); else volLive(s, a);
    }
    if (!on) return;
    if (!sepBus) {
      sepBus = audioCtx.createGain();
      sepBus.connect(monitorGain); // スピーカーへ
      sepBus.connect(recBus);      // チェック動画の録画へ（元動画の音と同じ道）
    }
    sepBus.gain.value = sayDuckK; // 読み上げの声が鳴っている間は、小さくする（クリップの音と同じ）
    for (const a of aclips) {
      if (sepLive.has(a.id) || !atrackOf(a).on) continue;
      const buf = sepBuf(a);
      if (!buf) continue;
      const off = t - a.t0, d = aclipDur(a);
      if (off < 0 || off >= d - 0.04 || t >= end) continue;
      try {
        const gain = audioCtx.createGain();
        const s = { ring: ring(buf, a.in, off, d, a.t0, 'sep:' + a.key, gain), gain, sig: sepSig(a), vsig: null };
        s.ring.began = () => { s.vsig = null; }; // 動き出した時から、音量の変わり方を予約し直す
        volLive(s, a);
        gain.connect(sepBus);
        sepLive.set(a.id, s);
      } catch (err) { console.warn(err); }
    }
  }
  // 書き出しの音声（channels = [L, R]）に、分離した音を重ねる（つなぎ目は 3ms でなめらかに。クリップの音と同じ）
  //   list・bufOf：ブロックと、その波形の読み方（プロジェクトの素材の中のブロックを重ねるとき。compOpen）
  async function sepMixInto(ch, sr, list = aclips.filter((x) => atrackOf(x).on), bufOf = async (a) => { await sepLoad(a.key); return sepBuf(a); }) {
    const len = ch[0].length, FADE = Math.max(1, Math.round(sr * 0.003));
    for (const a of list) {
      const buf = await bufOf(a);
      if (!buf) continue;
      const k = buf.sampleRate / sr, keyed = volKeys(a).length > 0;
      let g = clamp(a.volume, 0, 2);
      const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
      const o = Math.round(a.t0 * sr), n = Math.min(len - o, Math.round(aclipDur(a) * sr)), s0 = a.in * buf.sampleRate;
      for (let i = Math.max(0, -o); i < n; i++) {
        const p = s0 + i * k, j = p | 0;
        if (j + 1 >= L.length) break;
        if (keyed) g = clamp(volAt(a, i / sr), 0, 2);
        const fr = p - j, f = Math.min(1, i / FADE, (n - 1 - i) / FADE) * g;
        ch[0][o + i] += (L[j] + (L[j + 1] - L[j]) * fr) * f;
        ch[1][o + i] += (R[j] + (R[j + 1] - R[j]) * fr) * f;
      }
    }
  }
  // タイムラインのブロック：左右のドラッグで時間を、上下のドラッグで音声トラックを動かす。動かさずに離すと、選ぶだけ
  function startAclipDrag(e, a, block) {
    if (e.button !== 0) return;
    if (document.body.classList.contains('mobile')) return; // スマホ用の画面では、見るだけ（なぞると、再生位置）
    e.stopPropagation();
    closeAclipMenu();
    if (blockedWhileRec()) return;
    stop();
    if (state.mode !== 'program') setMode('program');
    const fps = settings.fps, W = progTl.clientWidth || 1, x0 = e.clientX, y0 = e.clientY, f0 = Math.round(a.t0 * fps);
    const N = Math.max(1, Math.round((totalDur || tlDur()) * fps));
    const lanes = [...progTrack.querySelectorAll('.alane')], home = block.parentElement;
    let moved = false, to = home, last = e, copy = null; // copy：Alt＋ドラッグ（複製して動かす）で、元の場所に残すほう
    const track0 = a.track;
    const move = (ev) => {
      last = ev;
      const df = Math.round(((ev.clientX - x0) / W) * tlDur() * fps);
      if (!moved) {
        if (Math.abs(ev.clientX - x0) < 3 && !(lanes.length > 1 && Math.abs(ev.clientY - y0) >= 6)) return;
        commit();
        moved = true;
        if (e.altKey) {
          copy = cloneAclip(a);
          aclips.splice(aclips.indexOf(a), 0, copy);
          const g = block.cloneNode(true), w0 = block.querySelector('canvas'), w1 = g.querySelector('canvas');
          if (w0 && w1 && w0.width && w0.height) w1.getContext('2d').drawImage(w0, 0, 0);
          g.classList.remove('sel');
          home.insertBefore(g, block);
        }
        home.classList.add('from');
      }
      a.t0 = clamp(f0 + df, 0, N - 1) / fps;
      block.style.left = pct(a.t0, tlDur());
      to = lanes.find((l) => ev.clientY < l.getBoundingClientRect().bottom + 2) || lanes[lanes.length - 1];
      block.style.transform = to === home ? '' : `translateY(${to.offsetTop - home.offsetTop}px)`;
      for (const l of lanes) l.classList.toggle('drop-lane', l === to && l !== home);
      showTip(ev.clientX, ev.clientY, `${copy ? '複製 → ' : ''}${to === home ? '' : `音声トラック ♪${to._atrack.id}：`}${Math.round(a.t0 * fps) + 1} フレーム目から（${Math.max(1, Math.round(aclipDur(a) * fps))} フレーム）`);
      if (lanes.length > 1) scroller.at(ev.clientY);
    };
    const scroller = laneAutoScroll(() => move(last));
    drag(e, move, () => {
      scroller.stop();
      if (moved) { a.track = to._atrack.id; sepStopAll(); }
      if (copy && to === home && Math.round(a.t0 * fps) === f0) { aclips.splice(aclips.indexOf(copy), 1); a.track = track0; copy = null; } // 元の場所に戻して離した：複製しない
      if (copy) toast(`♪ ${a.name}：複製しました`);
      selectAclip(a.id);
      // ダブルクリック：その位置に、音量のキーを打つ（1 回目で画面を描き直すので、dblclick は使わずに、自分で数える）
      const now = performance.now(), dbl = !moved && aclipTap.id === a.id && now - aclipTap.at < 420 && Math.abs(x0 - aclipTap.x) < 5;
      aclipTap = moved || dbl ? { id: null, at: 0, x: 0 } : { id: a.id, at: now, x: x0 };
      if (dbl) addVolKey(a, clamp(Math.floor(progTimeFromX(x0) * fps + 1e-6) - Math.round(a.t0 * fps), 0, aclipFrames(a) - 1));
    });
  }
  let aclipTap = { id: null, at: 0, x: 0 };
  // ---- 音量のキーを打つ・動かす・消す
  function volChanged(a) { volVersion++; refreshAll(); }
  // f：ブロックの何フレーム目か（0 から。省くと、白い線の位置）。v：音量（省くと、いまの音量）
  function addVolKey(a, f, v, anchor) {
    if (!a || blockedWhileRec()) return null;
    const p = volPos(a), fps = settings.fps;
    if (f == null) {
      if (p.out) { toast('白い線を、選んだ音のブロックの中に置いてから、打ってください', anchor, 3000); return null; }
      f = p.f;
    }
    const t = f / fps, had = volKeyNear(a, t);
    if (had && v == null) { state.selVkey = had.id; toast('この位置には、もう音量のキーがあります', anchor); refreshAll(); return had; }
    if (state.playing) stop();
    commit();
    const k = had || { id: uid(), t, v: volAt(a, t) };
    if (v != null) k.v = clamp(v, 0, 2);
    if (!had) a.vkeys = volSort([...volKeys(a), k]);
    state.selVkey = k.id;
    toast(`♪ ${a.name}：${Math.round(a.t0 * fps) + f + 1} フレーム目に、音量のキー（${Math.round(k.v * 100)}%）`, anchor);
    volChanged(a);
    return k;
  }
  function deleteVolKey(a, id) {
    if (!a || blockedWhileRec()) return false;
    const k = volKeys(a).find((x) => x.id === id);
    if (!k) return false;
    commit();
    a.vkeys = a.vkeys.filter((x) => x !== k);
    if (!a.vkeys.length) { a.volume = k.v; delete a.vkeys; } // 最後のキーを消したら、その音量のまま（スライドのキーと同じ）
    if (state.selVkey === id) state.selVkey = null;
    volChanged(a);
    return true;
  }
  function clearVolKeys(a, anchor) {
    if (!a || !volKeys(a).length || blockedWhileRec()) return false;
    commit();
    delete a.vkeys;
    state.selVkey = null;
    toast(`♪ ${a.name}：音量のキーを全部消しました（音量は、全体で ${Math.round(a.volume * 100)}%）`, anchor);
    volChanged(a);
    return true;
  }
  /*
   * フェードイン・フェードアウト：0% と、いまの音量のキーを 2 つ打つ
   *   フェードアウトの終わりは、ブロックの終わり。ブロックが映像の終わりより後ろへはみ出しているときは、映像の終わり（そこから先は鳴らないので）
   *   もう付いているフェードにかけ直すと、長さだけが変わる
   */
  function fadeVol(a, dir, frames, anchor) {
    if (!a || blockedWhileRec()) return false;
    buildPieces();
    const fps = settings.fps, N = aclipFrames(a), f0 = Math.round(a.t0 * fps);
    const vis = totalDur > 0 ? Math.round(playEnd() * fps) - f0 : N;
    const end = vis >= 2 && vis < N ? vis : N; // 聞こえる終わり
    if (end < 2) { toast('ブロックが短すぎて、フェードを付けられません', anchor); return false; }
    const n = clamp(Math.round(frames) || 1, 1, end - 1), h = 0.5 / fps;
    if (state.playing) stop();
    commit();
    let ks = volKeys(a).slice();
    if (dir < 0) { // イン
      const t = n / fps, old = ks.length > 1 && ks[0].t < h && ks[0].v === 0;
      const v = (old ? ks[1].v : volAt(a, t)) || 1;
      if (old) ks = ks.slice(2);
      ks = [{ id: uid(), t: 0, v: 0 }, { id: uid(), t, v }, ...ks.filter((k) => k.t > t + h)];
    } else {
      const z = (end - 1) / fps, t = (end - 1 - n) / fps, L = ks.length, old = L > 1 && ks[L - 1].v === 0 && ks[L - 2].v > 0;
      const v = (old ? ks[L - 2].v : volAt(a, t)) || 1;
      if (old) ks = ks.slice(0, -2);
      ks = [...ks.filter((k) => k.t < t - h), { id: uid(), t, v }, { id: uid(), t: z, v: 0 }];
    }
    a.vkeys = volSort(ks);
    state.selVkey = null;
    toast(`♪ ${a.name}：${dir < 0 ? 'フェードイン' : 'フェードアウト'}（${n} フレーム）${dir > 0 && end < N ? '。映像の終わりに合わせました' : ''}`, anchor, dir > 0 && end < N ? 3200 : undefined);
    volChanged(a);
    return true;
  }
  // 白い線を、ブロックの t 秒の所へ
  function seekAclip(a, t) {
    stop();
    if (state.mode !== 'program') setMode('program');
    seekProgram(a.t0 + t);
  }
  // ブロックの上に出す、音量の線と点（キーがあるときだけ）。上の端が 200%、真ん中が 100%、下の端が 0%
  const volY = (v) => 10 + (1 - clamp(v, 0, 2) / 2) * 80;
  function drawVolLine(block, a) {
    for (const e of block.querySelectorAll('.avol, .avk')) e.remove();
    const ks = volKeys(a), d = aclipDur(a);
    if (!ks.length || !(d > 0)) return;
    const X = (t) => clamp(t / d, 0, 1) * 100;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    svg.setAttribute('class', 'avol'); svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
    pl.setAttribute('points', [[0, ks[0].v], ...ks.map((k) => [X(k.t), k.v]), [100, ks[ks.length - 1].v]].map(([x, v]) => `${x.toFixed(3)},${volY(v).toFixed(2)}`).join(' '));
    svg.append(pl);
    block.insertBefore(svg, block.querySelector('.label'));
    const f0 = Math.round(a.t0 * settings.fps);
    for (const k of ks) {
      const p = el('div', { class: 'avk' + (k.id === state.selVkey ? ' sel' : ''), 'data-vk': k.id, style: `left:clamp(4px, ${X(k.t).toFixed(3)}%, calc(100% - 4px));top:${volY(k.v)}%`,
        title: `音量のキー：${f0 + Math.round(k.t * settings.fps) + 1} フレーム目、${Math.round(k.v * 100)}%\n上下のドラッグで音量、左右のドラッグで時間（Shift を押しながらだと、どちらか片方だけ）。Delete で削除` });
      p.addEventListener('pointerdown', (e) => startVolKeyDrag(e, a, k, block));
      p.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!document.body.classList.contains('mobile')) openAclipMenu(a.id, e.clientX, e.clientY, k.id);
      });
      block.append(p);
    }
  }
  function startVolKeyDrag(e, a, k, block) {
    if (e.button !== 0 || document.body.classList.contains('mobile')) return;
    e.stopPropagation();
    closeAclipMenu();
    if (blockedWhileRec()) return;
    stop();
    if (state.mode !== 'program') setMode('program');
    const fps = settings.fps, W = progTl.clientWidth || 1, H = block.clientHeight * 0.8 || 1, x0 = e.clientX, y0 = e.clientY, t0 = k.t, v0 = k.v, n = aclipFrames(a);
    let moved = false;
    drag(e, (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved) {
        if (Math.hypot(dx, dy) < 3) return;
        commit();
        moved = true;
        state.selVkey = k.id;
      }
      const one = ev.shiftKey ? (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y') : '';
      const t = one === 'y' ? t0 : clamp(Math.round((t0 + (dx / W) * tlDur()) * fps), 0, n - 1) / fps;
      if (!a.vkeys.some((x) => x !== k && Math.abs(x.t - t) < 0.5 / fps)) k.t = t; // ほかのキーと同じフレームには、重ねない
      k.v = one === 'x' ? v0 : Math.abs(dy) < 2 ? v0 : clamp(Math.round((v0 - (dy / H) * 2) * 20) / 20, 0, 2); // 5% ずつ
      volSort(a.vkeys);
      drawVolLine(block, a);
      showTip(ev.clientX, ev.clientY, `音量 ${Math.round(k.v * 100)}%：${Math.round(a.t0 * fps) + Math.round(k.t * fps) + 1} フレーム目`);
    }, () => {
      if (state.selAudio !== a.id) selectAclip(a.id);
      state.selVkey = k.id;
      seekAclip(a, k.t);
      volChanged(a);
    }, { capture: progTl });
  }
  function drawAwave(cv, a, w) {
    const m = sepMedia.get(a.key);
    if (!m || !m.peaks || !(w > 0)) return;
    const W = clamp(Math.round(w), 1, 4096), H = 32;
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d'), pk = m.peaks, d = aclipDur(a);
    g.fillStyle = '#a8ecd0';
    for (let x = 0; x < W; x++) {
      const i0 = Math.floor((a.in + (x / W) * d) * SEP_PEAK_HZ), i1 = Math.max(i0 + 1, Math.floor((a.in + ((x + 1) / W) * d) * SEP_PEAK_HZ));
      let mx = 0;
      for (let i = i0; i < i1 && i < pk.length; i++) if (pk[i] > mx) mx = pk[i];
      const h = Math.max(1, (mx / 255) * H);
      g.fillRect(x, (H - h) / 2, 1, h);
    }
  }
  function renderAudioLane(at) {
    const lane = el('div', { class: 'alane' + (at.on && !settings.noAudio ? '' : ' off'), 'data-atrack': at.id });
    lane._atrack = at;
    const list = aclips.filter((a) => atrackOf(a) === at);
    if (!list.length) lane.append(el('div', { class: 'lane-empty' }, `音声トラック ${atrackName(at)}：空（左の「ソース」の音声ファイルを、ここへドラッグ。クリップを右クリック →「分」で分けた音も入ります）`));
    // 時間が重なるものは、段を分けて見せる（最大 3 段。テキストの段と同じ）
    const rowEnd = [], rowOf = new Map();
    for (const a of list.slice().sort((p, q) => p.t0 - q.t0)) {
      let r = rowEnd.findIndex((end) => end <= a.t0 + EPS);
      if (r < 0) { r = rowEnd.length; rowEnd.push(0); }
      rowEnd[r] = a.t0 + aclipDur(a);
      rowOf.set(a, r);
    }
    const rows = clamp(rowEnd.length, 1, 3), fps = settings.fps, W = progTl.clientWidth || 800;
    for (const a of list) {
      const r = rowOf.get(a) % rows, d = aclipDur(a);
      const f1 = Math.round(a.t0 * fps) + 1, n = Math.max(1, Math.round(d * fps));
      const m = sepMedia.get(a.key), st = m ? m.state : 'fail';
      const cv = el('canvas', { class: 'awave' });
      const b = el('div', {
        class: 'aclip' + (a.id === state.selAudio ? ' sel' : '') + (st === 'ok' ? '' : ' wait'), 'data-id': a.id,
        style: `left:${pct(a.t0, tlDur())};width:${pct(d, tlDur())};top:${(r / rows) * 100}%;height:${100 / rows}%`,
        title: `♪ ${a.name}（${a.snd ? '音声ファイル' : '分離した音'}）\n${f1}〜${f1 + n - 1} フレーム目（${n} フレーム）\nドラッグで移動${atracks.length > 1 ? '（上下で、ほかの音声トラックへ）' : ''}。Alt を押しながらドラッグで、複製。選んでから b キーで、白い線の位置を切る。ダブルクリックで、音量のキーを打つ。Delete で削除。右クリックで、操作のメニュー`,
      }, cv, el('span', { class: 'label' }, '♪ ' + a.name + (st === 'ok' ? '' : st === 'fail' ? '（音を読めません）' : '（読み込み中…）')));
      if (tlDur() > 0) drawAwave(cv, a, (W * d) / tlDur());
      drawVolLine(b, a);
      b.addEventListener('pointerdown', (e) => startAclipDrag(e, a, b));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!document.body.classList.contains('mobile')) openAclipMenu(a.id, e.clientX, e.clientY);
      });
      lane.append(b);
    }
    return lane;
  }
  function audioLaneHead(at) {
    const live = at.on && !settings.noAudio, nm = atrackName(at), first = at === atracks[0];
    const name = el('button', { class: 'lh-btn lh-name', title: '音声トラック（音声ファイルと、クリップから分離した音を置く段です。クリップを右クリック →「分」で、ここに分けられます）', disabled: true }, nm);
    const sw = el('button', { class: 'lh-btn lh-sep' + (at.on ? ' on' : ''), id: first ? 'sepToggle' : null, title: at.on ? 'この段の音：on（押すと off。off の間は、録画・書き出しにも入りません）' : 'この段の音：off（押すと on）' }, at.on ? 'on' : 'off');
    sw.addEventListener('click', (e) => {
      e.stopPropagation();
      if (blockedWhileRec()) return;
      commit();
      at.on = !at.on;
      sepStopAll();
      toast(`${sepWord(at)}${atracks.length > 1 ? `（${nm}）` : ''}：${at.on ? 'on' : 'off'}`);
      refreshAll();
    });
    return el('div', { class: 'lane-head audio-head' + (live ? '' : ' off'), 'data-atrack': at.id },
      el('div', { class: 'lh-row' }, name, sw, el('span', { class: 'lh-note' }, `${sepWord(at)} ${aclips.filter((a) => atrackOf(a) === at).length}`),
        atracks.length > 1 || atrackKeep ? laneDelBtn(`音声トラック ${nm} を消す`, () => removeAudioTrack(at)) : null));
  }
  // 音声トラック（♪ の段）を足す・消す
  function addAudioTrack() {
    if (blockedWhileRec()) return null;
    commit();
    let at = atracks[0];
    if (!audioLaneOn()) atrackKeep = true; // まだ段が出ていない：1 本目を出す
    else {
      let id = 1;
      while (atracks.some((t) => t.id === id)) id++;
      at = { id, on: true };
      atracks.push(at);
    }
    if (state.mode !== 'program') setMode('program');
    refreshAll();
    revealLane(progTrack.querySelector(`.alane[data-atrack="${at.id}"]`));
    toast(`音声トラック ${atrackName(at)} を足しました`);
    return at;
  }
  function removeAudioTrack(at) {
    if (blockedWhileRec() || !atracks.includes(at)) return false;
    stop();
    commit();
    const nm = atrackName(at), n = aclips.filter((a) => atrackOf(a) === at).length;
    aclips = aclips.filter((a) => atrackOf(a) !== at);
    if (atracks.length > 1) atracks.splice(atracks.indexOf(at), 1);
    else { atracks = [{ id: 1, on: true }]; atrackKeep = false; }
    if (!selAclip()) state.selAudio = null;
    sepStopAll();
    toast(`音声トラック ${nm} を消しました${n ? `（入っていた音のブロック ${n} つも消えています）` : ''}。Ctrl+Z で戻せます`, null, n ? 3600 : 2200);
    refreshAll();
    return true;
  }
  // ブロックの右クリックのメニュー（見た目は、素材のメニューと同じ）
  let aclipMenu = null;
  function closeAclipMenu() {
    if (!aclipMenu) return;
    aclipMenu.el.remove();
    aclipMenu = null;
  }
  function openAclipMenu(id, x, y, vk) {
    closeAclipMenu();
    closeClipMenu();
    const a = aclipById(id);
    if (!a || blockedWhileRec()) return;
    if (state.selAudio !== id) selectAclip(id);
    const box = el('div', { class: 'clip-menu aclip-menu', role: 'menu' });
    const item = (icon, label, fn, opt = {}) => {
      const b = el('button', { class: opt.danger ? 'danger' : '', role: 'menuitem' }, el('span', { class: 'cm-icon' }, icon), el('span', {}, label));
      b.addEventListener('click', (e) => { e.stopPropagation(); closeAclipMenu(); const cur = aclipById(id); if (cur) fn(cur); });
      return b;
    };
    box.append(
      el('div', { class: 'cm-title' }, `♪ ${a.name}`),
      item('⧉', '複製（すぐ後ろに置く）', (cur) => duplicateAclip(cur)),
      item('✂', '白い線の位置で切る (b)', (cur) => splitAclip(cur, state.progT)),
      item('◆', '白い線の位置に、音量のキーを打つ (k)', (cur) => addVolKey(cur)),
      ...(vk ? [item('◇', 'この音量のキーを削除', (cur) => deleteVolKey(cur, vk), { danger: true })] : []),
      ...(volKeys(a).length ? [item('◇', '音量のキーを全部消す', (cur) => clearVolKeys(cur), { danger: true })] : []),
      item('✕', 'この音のブロックを削除 (Delete)', (cur) => removeAclip(cur), { danger: true }),
      ...(a.snd ? [] : [el('div', { class: 'cm-sep' }),
        item('↩', '分離をやめる（音を、映像に戻す）', (cur) => unsepGroup(cur.group), { danger: true })]),
    );
    aclipMenu = { el: box, id };
    document.body.append(box);
    const r = box.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
    let top = y - r.height - 14;
    if (top < 8) top = Math.min(y + 18, H - r.height - 8);
    box.style.left = clamp(x - r.width / 2, 8, Math.max(8, W - r.width - 8)) + 'px';
    box.style.top = Math.max(8, top) + 'px';
  }
  document.addEventListener('pointerdown', (e) => { if (aclipMenu && !aclipMenu.el.contains(e.target)) closeAclipMenu(); }, true);
  window.addEventListener('resize', closeAclipMenu);
  window.addEventListener('blur', closeAclipMenu);
  // プロパティ：選んでいる音のブロック
  function renderAclipInspector(box, a) {
    const fps = settings.fps, d = aclipDur(a);
    const f1 = Math.round(a.t0 * fps) + 1, n = Math.max(1, Math.round(d * fps));
    const m = sepMedia.get(a.key);
    const pieces = aclips.filter((x) => x.group === a.group).length;
    box.append(el('div', { class: 'group', id: 'aclipGroup' },
      el('div', { class: 'group-title' }, el('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, '♪ ' + a.name), a.snd ? el('span', { class: 'src-tag', title: '音声ファイルを置いた、音のブロックです' }, '音声ファイル') : el('span', { class: 'src-tag', title: 'クリップから分離した音のブロックです' }, '分離した音')),
      el('dl', { class: 'kv' },
        el('dt', {}, '位置'), el('dd', {}, `${f1}〜${f1 + n - 1} フレーム目`),
        el('dt', {}, '長さ'), el('dd', {}, `${n} フレーム（${fmt(d)}・${fps}fps）`),
        el('dt', {}, a.snd ? '元の音声の範囲' : '元の動画の範囲'), el('dd', {}, `${fmt(a.in)} 〜 ${fmt(a.out)}`),
      ),
      m && m.state === 'fail' ? el('p', { class: 'note', style: 'color:var(--danger)' }, '音を読めませんでした。このブロックは、鳴りません。') : null,
      el('div', { class: 'row' }, el('span', { class: 'lbl' }, '始まり'),
        el('div', { class: 'time-field' },
          numInput(f1, { step: 1, min: 1, width: 64, onchange: (v) => { if (!moveAclip(a, v)) refreshAll(); } }),
          el('span', { class: 'muted' }, 'フレーム目から'))),
      atracks.length > 1 ? el('div', { class: 'row' }, el('span', { class: 'lbl' }, 'トラック'), (() => {
        const sel = el('select', { id: 'aclipTrack', title: 'このブロックを入れる音声トラック（タイムラインで、上下にドラッグしても移せます）' }, ...atracks.map((t) => el('option', { value: t.id }, atrackName(t))));
        sel.value = String(atrackOf(a).id);
        sel.addEventListener('change', () => { if (blockedWhileRec()) { refreshAll(); return; } commit(); a.track = +sel.value; sepStopAll(); refreshAll(); });
        return sel;
      })()) : null,
      el('div', { class: 'row' },
        el('button', { class: 'btn small', id: 'aclipDupBtn', title: 'このブロックを複製して、すぐ後ろに置きます（音量・音量のキーも写します）。Alt を押しながらドラッグしても、複製できます', onclick: (e) => duplicateAclip(a, e.currentTarget) }, '⧉ 複製'),
        el('button', { class: 'btn small', id: 'aclipSplitBtn', title: '白い線の位置で、このブロックを 2 つに切ります (b)', onclick: (e) => splitAclip(a, state.progT, e.currentTarget) }, '✂ 切る'),
        el('button', { class: 'btn small', id: 'aclipDelBtn', title: 'このブロックを削除 (Delete)', onclick: (e) => removeAclip(a, e.currentTarget) }, '✕ 削除')),
      el('p', { class: 'note' }, 'タイムラインのいちばん下の ♪ の段で、ブロックを左右にドラッグすると、鳴らす位置を動かせます。速さは、いつも等倍です（クリップの伸縮・静止・逆再生は、付いてきません）。映像の終わりより後ろは、鳴りません。'),
    ));
    box.append(el('div', { class: 'group', id: 'aclipVolGroup' }));
    renderVolPanel(true);
    if (a.snd) return;
    box.append(el('div', { class: 'group' },
      el('div', { class: 'group-title' }, '分離をやめる'),
      el('p', { class: 'note' }, `音を、映像に付いた元の状態に戻します。分けて編集した音（この組のブロック ${pieces} つ）は、消えます。`),
      el('div', { class: 'row' }, el('button', { class: 'btn small', id: 'aclipUnsepBtn', onclick: (e) => unsepGroup(a.group, e.currentTarget) }, '分離をやめる（音を戻す）')),
    ));
  }
  // プロパティの「音量」：キーがないときは、ブロック全体の音量。キーがあるときは、白い線の位置の音量（変えると、そこにキーができる。スライドと同じ）
  let volVersion = 0, volPanelSig = '', fadeFrames = 0; // fadeFrames：フェードの長さ（0 = まだ決めていない。1 秒ぶんにする）
  function renderVolPanel(force) {
    const box = $('#aclipVolGroup'), a = selAclip();
    if (!box || !a) return;
    const p = volPos(a), ks = volKeys(a), fps = settings.fps;
    const sig = `${a.id}|${ks.length ? (p.out ? 'out' : p.f) : '-'}|${volVersion}|${fps}`;
    if (!force) { // 再生中・入力中・押している最中は、作り直さない（renderTfPanel と同じ）
      if (sig === volPanelSig || state.playing) return;
      if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'range') return;
      if (box.matches(':active')) return;
    }
    volPanelSig = sig;
    box.innerHTML = '';
    const f0 = Math.round(a.t0 * fps), key = ks.length && !p.out ? volKeyNear(a, p.t) : null, off = ks.length > 0 && p.out;
    box.append(el('div', { class: 'group-title' }, ks.length ? '音量のアニメーション' : '音量',
      ks.length ? el('button', { class: 'btn small', id: 'volClearBtn', title: 'このブロックの音量のキーを全部消して、全体を同じ音量に戻します', onclick: (e) => clearVolKeys(a, e.currentTarget) }, 'キーを全部消す') : null));
    if (off) box.append(el('p', { class: 'note' }, '白い線が、このブロックの外にあります。'),
      el('button', { class: 'btn small', id: 'volHeadBtn', onclick: () => seekAclip(a, 0) }, 'このブロックの頭へ移動して編集'));
    else {
      const v = ks.length ? volAt(a, p.t) : a.volume;
      const num = numInput(Math.round(v * 100), { step: 5, min: 0, max: 200, width: 64, onchange: (x) => setVol(clamp(x / 100, 0, 2), true) });
      num.id = 'aclipVolNum';
      const vol = el('input', { type: 'range', min: 0, max: 2, step: 0.05, value: v, id: 'aclipVol' });
      let done = false;
      const setVol = (x, end) => {
        if (blockedWhileRec()) { volChanged(a); return; }
        if (ks.length && state.playing) stop();
        if (!done) { commit(); done = true; }
        if (!ks.length) a.volume = x;
        else {
          let k = volKeyNear(a, p.t);
          if (!k) { k = { id: uid(), t: p.t, v: x }; a.vkeys = volSort([...volKeys(a), k]); }
          k.v = x;
          state.selVkey = k.id;
          const b = progTrack.querySelector(`.aclip[data-id="${a.id}"]`);
          if (b) drawVolLine(b, a);
        }
        if (end) { done = false; volChanged(a); }
      };
      vol.addEventListener('input', () => { num.value = Math.round(vol.value * 100); setVol(+vol.value); });
      vol.addEventListener('change', () => { if (done) { done = false; volChanged(a); } });
      if (ks.length) box.append(el('div', { class: 'row tf-now' }, el('span', { class: 'lbl' }, '現在位置'), el('span', {}, `${f0 + p.f + 1} フレーム目`),
        key ? el('span', { class: 'tf-onkey', title: 'この位置に、音量のキーがあります' }, '◆ キー') : el('span', { class: 'muted' }, '（キーの間）')));
      box.append(el('div', { class: 'row vol-row' }, el('span', { class: 'lbl' }, '音量'), vol, num, el('span', { class: 'muted' }, '%')));
    }
    const step = (dir) => { const h = 0.5 / fps, k = dir < 0 ? ks.filter((x) => x.t < p.t - h).pop() : ks.find((x) => x.t > p.t + h); if (k) { state.selVkey = k.id; seekAclip(a, k.t); volChanged(a); } };
    if (!off) box.append(el('div', { class: 'row tf-keybar' },
      ks.length ? el('button', { class: 'btn small', title: '前の音量のキーへ', disabled: !ks.some((x) => x.t < p.t - 0.5 / fps), onclick: () => step(-1) }, '◀◆') : null,
      key ? el('button', { class: 'btn small on', id: 'volKeyBtn', title: 'この位置の音量のキーを削除', onclick: () => deleteVolKey(a, key.id) }, '◆ キーを削除')
        : el('button', { class: 'btn small', id: 'volKeyBtn', title: '白い線の位置に、いまの音量でキーを打つ (k)', onclick: (e) => addVolKey(a, null, null, e.currentTarget) }, '◆ キーを打つ'),
      ks.length ? el('button', { class: 'btn small', title: '次の音量のキーへ', disabled: !ks.some((x) => x.t > p.t + 0.5 / fps), onclick: () => step(1) }, '◆▶') : null));
    const fr = numInput(fadeFrames || fps, { step: 1, min: 1, width: 56, onchange: (x) => { fadeFrames = Math.max(1, Math.round(x)); } });
    fr.id = 'fadeFrames';
    const go = (dir) => (e) => { fadeFrames = Math.max(1, Math.round(+fr.value) || fps); fadeVol(a, dir, fadeFrames, e.currentTarget); };
    box.append(el('div', { class: 'row vol-fade' }, el('span', { class: 'lbl' }, 'フェード'), fr, el('span', { class: 'muted' }, 'フレーム'),
      el('button', { class: 'btn small', id: 'fadeInBtn', title: 'ブロックの頭で、0% からだんだん大きくします', onclick: go(-1) }, 'イン'),
      el('button', { class: 'btn small', id: 'fadeOutBtn', title: 'ブロックの終わり（映像の終わりのほうが早いときは、映像の終わり）で、だんだん小さくして 0% にします', onclick: go(1) }, 'アウト')));
    if (ks.length) {
      const ul = el('ul', { class: 'key-list', id: 'volKeyList' });
      for (const k of ks) ul.append(el('li', { class: k === key ? 'sel' : '', title: 'クリックでこのキーへ移動', onclick: (e) => { if (!e.target.closest('input,button')) { state.selVkey = k.id; seekAclip(a, k.t); volChanged(a); } } },
        el('span', { class: 'dia', style: 'color:var(--vol)' }, '◆'),
        el('span', { class: 'grow' }, `${f0 + Math.round(k.t * fps) + 1} フレーム目`),
        numInput(Math.round(k.v * 100), { step: 5, min: 0, max: 200, width: 58, onchange: (x) => { if (blockedWhileRec()) { volChanged(a); return; } commit(); k.v = clamp(x / 100, 0, 2); volChanged(a); } }),
        el('span', { class: 'muted' }, '%'),
        el('button', { class: 'btn small danger', title: '削除', onclick: () => deleteVolKey(a, k.id) }, '✕')));
      box.append(ul);
    }
    box.append(el('p', { class: 'note' }, ks.length
      ? 'キーとキーの間は、音量がなめらかに変わります。値を変えると、白い線の位置のキーになります（なければ、できます）。♪ の段の点を上下にドラッグすると音量、左右で時間が変わります。'
      : '「◆ キーを打つ」（k）か、ブロックのダブルクリックでキーを打つと、途中で音量を変えられます。'));
  }
  // ✂・b キー：音のブロックを選んでいるときは、そのブロックを切る。そうでなければ、クリップを切る
  function cmdCut(anchor) {
    const a = selAclip();
    if (a && state.mode === 'program') return splitAclip(a, state.progT, anchor);
    return cmdSplit(undefined, anchor);
  }
  // 選んだ文字の声を、その場で聞く（もう一度押すと止める）
  function sayPreview(id) {
    if (sayTry) { try { sayTry.stop(); } catch (_) { /* */ } const same = sayTry._tid === id; sayTry = null; if (same) return false; }
    const e = sayOf(textById(id));
    if (!e) return false;
    ensureAudio();
    if (!audioCtx) return false;
    const node = audioCtx.createBufferSource(), g = audioCtx.createGain();
    node.buffer = e.buf; g.gain.value = clamp(sayOpt.gain, 0, 2);
    node.connect(g); g.connect(audioCtx.destination);
    node._tid = id;
    node.onended = () => { if (sayTry === node) sayTry = null; };
    node.start();
    sayTry = node;
    return true;
  }
  function sayRemove(id) {
    const x = textById(id);
    if (!x || !x.say || blockedWhileRec()) return;
    commit();
    delete x.say;
    sayStop(id);
    textTool.ver++;
    renderTextPanel(true);
    renderProgramTimeline();
    toast('この文字の、読み上げの声を外しました（Ctrl+Z で戻せます）');
  }
  // プロジェクトに入れる形（使っている声だけ。16 ビットの数にして、文字にする）
  function sayDoc(list = texts) {
    const bufs = {};
    for (const x of list) {
      const e = sayOf(x);
      if (!e || bufs[x.say.id]) continue;
      const f = e.buf.getChannelData(0), i16 = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) i16[i] = Math.round(clamp(f[i], -1, 1) * 32767);
      const u8 = new Uint8Array(i16.buffer);
      let bin = '';
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      bufs[x.say.id] = { sr: e.buf.sampleRate, pcm16: btoa(bin) };
    }
    return { on: sayOpt.on, gain: sayOpt.gain, duck: sayOpt.duck, bufs };
  }
  function sayLoadDoc(d, clear) {
    sayStopAll();
    if (clear) sayBufs.clear(); // プロジェクトを開いたとき（元に戻す履歴も消えるので、前の声は要らない）
    Object.assign(sayOpt, { on: true, gain: 1, duck: 1 });
    if (!d || typeof d !== 'object') return;
    sayOpt.on = d.on !== false;
    if (isFinite(d.gain)) sayOpt.gain = clamp(+d.gain, 0, 2);
    if (isFinite(d.duck)) sayOpt.duck = clamp(+d.duck, 0, 1);
    for (const [id, v] of Object.entries(d.bufs || {})) { const f = sayPcm(v); if (f) sayPut(v.sr, f, id); }
  }
  // プロジェクトファイルの中の声 { sr, pcm16 } を、波形にする。読めなければ null
  function sayPcm(v) {
    try {
      const bin = atob(String(v.pcm16 || '')), u8 = new Uint8Array(bin.length & ~1);
      for (let i = 0; i < u8.length; i++) u8[i] = bin.charCodeAt(i);
      const i16 = new Int16Array(u8.buffer), f = new Float32Array(i16.length);
      for (let i = 0; i < f.length; i++) f[i] = i16[i] / 32767;
      return f.length ? f : null;
    } catch (e) { console.warn('読み上げの声を読めませんでした', e); return null; }
  }
  // 選んでいる文字の枠（プレビューに重ねるだけ。録画・書き出しには入らない）
  function drawTextSel(dpr) {
    const x = selectedText();
    if (!x || state.mode !== 'program' || !textShownAt(x, textTime())) return;
    const L = textLayout(x, overlay.width, overlay.height);
    const m = 3 * dpr;
    octx.save();
    octx.lineWidth = 1.5 * dpr;
    octx.setLineDash([6 * dpr, 4 * dpr]);
    octx.strokeStyle = '#000a';
    octx.strokeRect(L.bx - m + dpr, L.by - m + dpr, L.bw + m * 2, L.bh + m * 2);
    octx.strokeStyle = '#ffd426';
    octx.strokeRect(L.bx - m, L.by - m, L.bw + m * 2, L.bh + m * 2);
    octx.restore();
  }
  // 画面の点（0〜1）にある文字（手前のものから）
  function textAtPoint(p) {
    const W = screen.width, H = screen.height, t = textTime(), m = H * 0.012;
    for (let i = texts.length - 1; i >= 0; i--) {
      const x = texts[i];
      if (!textShownAt(x, t)) continue;
      const L = textLayout(x, W, H);
      if (p[0] * W >= L.bx - m && p[0] * W <= L.bx + L.bw + m && p[1] * H >= L.by - m && p[1] * H <= L.by + L.bh + m) return x;
    }
    return null;
  }
  // 文字の入っていないものは、選ぶのをやめたときに片づける
  function pruneTexts(keepId) {
    const n = texts.length;
    texts = texts.filter((x) => x.id === keepId || x.text.trim() || sayOf(x)); // 文字がなくても、読み上げの声が付いていれば残す
    return texts.length !== n;
  }
  let textTlTimer = 0;
  const textTlSoon = () => { if (!textTlTimer) textTlTimer = requestAnimationFrame(() => { textTlTimer = 0; renderProgramTimeline(); }); };
  function textChanged() { textTool.ver++; textTlSoon(); }
  function selectText(id, opts = {}) {
    if (id !== textTool.selId) { voiceStop(true); pruneTexts(id); }
    textTool.selId = id;
    const x = selectedText();
    if (x && opts.show !== false && state.mode === 'program' && !textShownAt(x, textTime())) seekProgram(x.t0);
    textTool.ver++;
    renderTextPanel(true);
    renderProgramTimeline();
    // 押した直後は、ブラウザがフォーカスを動かすので、そのあとで入力欄へ移る
    if (opts.focus) setTimeout(() => { if (textTool.selId === id) { $('#textBody').focus(); $('#textBody').select(); } }, 0);
  }
  function setTextTool(on, quiet) {
    if (on && blockedWhileRec()) return;
    if (on && state.exporting) { toast('書き出し中は使えません'); return; }
    if (on) setSrcWide(false);
    if (on && anno.on) setPencil(false);
    if (on && maskTool.on) setMaskTool(false, true);
    if (on && tfTool.on) setTfTool(false, true);
    textTool.on = on;
    if (on && state.mode !== 'program') setMode('program');
    if (!on) { voiceStop(true); if (pruneTexts(null)) textTool.selId = selectedText() ? textTool.selId : null; }
    $('#textToolBtn').classList.toggle('on', on);
    $('#textTools').hidden = !on;
    placeToolMenus(on);
    stage.classList.toggle('text-tool', on);
    if (on) setTab('clip');
    textTool.ver++;
    renderTextPanel(true);
    renderProgramTimeline();
    drawOverlay();
    if (!quiet) toast(on ? 'テキスト：プレビューを押した所に、文字を置けます（x で終了）' : 'テキストを終了しました');
  }
  // 文字を置く。pos：画面の点（0〜1）。省くと、画面の下寄りの中央
  function addText(pos, init = {}) {
    if (blockedWhileRec()) return null;
    buildPieces();
    if (!totalDur) { toast('先に、動画を追加してください'); return null; }
    stop();
    if (!textTool.on) setTextTool(true, true);
    if (!textTool.on) return null;
    pruneTexts(null);
    commit();
    const fps = settings.fps, N = Math.max(1, Math.round(totalDur * fps));
    const f0 = clamp(Math.round(state.progT * fps), 0, N - 1);
    // 長さの初期値：いま映っているクリップの終わりまで（参考画と同じ決まり）。クリップのない所では 3 秒
    const def = refDefaultDuration(f0 / fps, null);
    const len = clamp(Math.round((def && def.d ? def.d : TEXT_DEFAULT_SEC) * fps), 1, N - f0);
    const x = {
      id: uid(), text: '', t0: f0 / fps, dur: len / fps,
      x: pos ? clamp(pos[0], 0.03, 0.97) : 0.5, y: pos ? clamp(pos[1], 0.03, 0.97) : 0.86,
      size: textStyle.size, color: textStyle.color, bg: textStyle.bg, ...init,
    };
    texts.push(x);
    textTool.fresh = x.id;
    selectText(x.id, { focus: !init.text, show: false });
    return x;
  }
  function removeText(id) {
    const x = textById(id);
    if (!x || blockedWhileRec()) return;
    commit();
    texts = texts.filter((y) => y !== x);
    if (textTool.selId === id) { voiceStop(true); textTool.selId = null; }
    textTool.ver++;
    renderTextPanel(true);
    renderProgramTimeline();
    toast('テキストを削除しました（Ctrl+Z で戻せます）');
  }
  function duplicateText(id) {
    const x = textById(id);
    if (!x || blockedWhileRec()) return;
    commit();
    const y = { ...x, id: uid(), y: clamp(x.y + (x.size / 100) * 1.6 > 0.97 ? x.y - (x.size / 100) * 1.6 : x.y + (x.size / 100) * 1.6, 0.03, 0.97) };
    texts.push(y);
    selectText(y.id);
  }
  // プレビューを押したとき：文字の上なら選んで動かす。何もない所なら、そこに新しく置く
  const textBlurInput = () => { if (document.activeElement === $('#textBody')) $('#textBody').blur(); };
  function startTextPointer(e) {
    const p0 = screenPoint(e);
    const hit = textAtPoint(p0);
    if (!hit) {
      e.preventDefault();
      if (p0[0] >= 0 && p0[0] <= 1 && p0[1] >= 0 && p0[1] <= 1) addText(p0);
      return;
    }
    if (hit.id !== textTool.selId) selectText(hit.id, { show: false });
    const ox = hit.x, oy = hit.y;
    let moved = false;
    drag(e, (ev) => {
      const p = screenPoint(ev);
      const dx = p[0] - p0[0], dy = p[1] - p0[1];
      if (!moved) {
        const r = screen.getBoundingClientRect();
        if (Math.hypot(dx * r.width, dy * r.height) < 3) return;
        commit();
        moved = true;
        textBlurInput(); // 動かしたあとの Ctrl+Z が、入力欄ではなく「動かす前に戻す」になるように
      }
      hit.x = clamp(ox + dx, 0, 1);
      hit.y = clamp(oy + dy, 0, 1);
      textTool.ver++;
    });
  }
  // タイムラインの文字のブロック：ドラッグで時間を動かす（kind 'move'）、右端で長さを変える（'len'）。動かさずに離すと、選ぶだけ
  function startTextBlockDrag(e, x, kind, block) {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (blockedWhileRec()) return;
    stop();
    unpickClip(); // テキストを選んだら、クリップの選択は外す（マークの付け先）
    if (state.mode !== 'program') setMode('program');
    const mobile = document.body.classList.contains('mobile');
    const fps = settings.fps, W = progTl.clientWidth || 1;
    const x0 = e.clientX, f0 = Math.round(x.t0 * fps), n0 = Math.round(x.dur * fps);
    const N = Math.max(1, Math.round(totalDur * fps));
    let moved = false;
    drag(e, (ev) => {
      const df = Math.round(((ev.clientX - x0) / W) * tlDur() * fps);
      if (!moved) { if (Math.abs(ev.clientX - x0) < 3 || mobile) return; commit(); moved = true; textBlurInput(); }
      if (kind === 'move') x.t0 = clamp(f0 + df, 0, N - 1) / fps;
      else x.dur = Math.max(1, n0 + df) / fps;
      block.style.left = pct(x.t0, tlDur());
      block.style.width = pct(x.dur, tlDur());
      textTool.ver++;
      const a = Math.round(x.t0 * fps) + 1, n = Math.round(x.dur * fps);
      showTip(ev.clientX, ev.clientY, kind === 'move' ? `${a} フレーム目から（${n} フレーム）` : `${n} フレーム（${a}〜${a + n - 1} フレーム目）`);
    }, () => {
      if (mobile) return;
      if (!textTool.on) setTextTool(true, true);
      selectText(x.id, { show: !moved });
    });
  }
  function renderTextLane() {
    const lane = el('div', { class: 'tlane' + (textTool.visible ? '' : ' off') });
    if (!texts.length) {
      lane.append(el('div', { class: 'lane-empty' }, 'テキスト：まだありません（プレビューを押した所に置けます）'));
      return lane;
    }
    // 時間が重なるものは、段を分けて見せる（最大 3 段）
    const rowEnd = [], rowOf = new Map();
    for (const x of texts.slice().sort((a, b) => a.t0 - b.t0)) {
      let r = rowEnd.findIndex((end) => end <= x.t0 + EPS);
      if (r < 0) { r = rowEnd.length; rowEnd.push(0); }
      rowEnd[r] = x.t0 + x.dur;
      rowOf.set(x, r);
    }
    const rows = clamp(rowEnd.length, 1, 3), fps = settings.fps;
    for (const x of texts) {
      const r = rowOf.get(x) % rows;
      const a = Math.round(x.t0 * fps) + 1, n = Math.round(x.dur * fps);
      const grip = el('div', { class: 'tgrip' });
      const sv = sayOf(x); // 読み上げの声が付いている
      const b = el('div', {
        class: 'tclip' + (x.id === textTool.selId && textTool.on ? ' sel' : '') + (sv ? ' say' : ''), 'data-id': x.id,
        style: `left:${pct(x.t0, tlDur())};width:${pct(x.dur, tlDur())};top:${(r / rows) * 100}%;height:${100 / rows}%`,
        title: `${x.text || '（文字なし）'}\n${a}〜${a + n - 1} フレーム目（${n} フレーム）。ドラッグで時間を移動、右端で長さを変更` + (sv ? `\n♪ 読み上げの声 ${sv.buf.duration.toFixed(1)} 秒` : ''),
      }, el('span', { class: 'label' }, (sv ? '♪ ' : '') + (x.text.replace(/\n/g, ' ') || '（文字なし）')), grip);
      b.addEventListener('pointerdown', (e) => startTextBlockDrag(e, x, 'move', b));
      grip.addEventListener('pointerdown', (e) => startTextBlockDrag(e, x, 'len', b));
      lane.append(b);
    }
    return lane;
  }
  function textLaneHead() {
    const name = el('button', { class: 'lh-btn lh-name', title: 'テキスト（押すと、テキストの道具をオン／オフ）' }, 'Ｔ');
    name.addEventListener('click', (e) => { e.stopPropagation(); setTextTool(!textTool.on); });
    const eye = el('button', { class: 'lh-btn lh-eye' + (textTool.visible ? ' on' : ''), title: textTool.visible ? 'テキストを表示中（押すと非表示。非表示の間は、書き出しにも入りません）' : 'テキストを非表示（押すと表示）' }, textTool.visible ? '👁' : '–');
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      if (blockedWhileRec()) return;
      commit();
      textTool.visible = !textTool.visible;
      toast(`テキスト：${textTool.visible ? '表示' : '非表示'}`);
      renderProgramTimeline();
    });
    // 読み上げの声があるときだけ：声のオン／オフ
    let say = null;
    if (sayCount()) {
      say = el('button', { class: 'lh-btn lh-say' + (sayOpt.on ? ' on' : ''), id: 'sayToggle', title: sayOpt.on ? `読み上げの声：on（${sayCount()} 件。押すと off。off の間は、録画・書き出しにも入りません）` : '読み上げの声：off（押すと on）' }, '♪');
      say.addEventListener('click', (e) => {
        e.stopPropagation();
        if (blockedWhileRec()) return;
        commit();
        sayOpt.on = !sayOpt.on;
        toast(`読み上げの声：${sayOpt.on ? 'on' : 'off'}`);
        renderTextPanel(true);
        renderProgramTimeline();
      });
    }
    return el('div', { class: 'lane-head text-head' + (textTool.on ? ' active' : '') + (textTool.visible ? '' : ' off') },
      el('div', { class: 'lh-row' }, name, eye, say, el('span', { class: 'lh-note' }, `テキスト${texts.length ? ' ' + texts.length : ''}`)));
  }
  // プロパティの「テキスト」の欄を、選んでいる文字に合わせる。force：入力中の欄も書き直す
  function renderTextPanel(force) {
    const x = selectedText();
    $('#textEdit').hidden = !x;
    $('#textHint').hidden = !!x;
    // 読み上げの声：全体の設定（声があるときだけ出す）と、選んでいる文字の声
    const nSay = sayCount();
    $('#sayOpts').hidden = !nSay;
    if (nSay) {
      $('#sayOn').checked = sayOpt.on;
      if (force || document.activeElement !== $('#sayGain')) $('#sayGain').value = Math.round(sayOpt.gain * 100);
      if (force || document.activeElement !== $('#sayDuck')) $('#sayDuck').value = Math.round(sayOpt.duck * 100);
      $('#sayGainOut').textContent = Math.round(sayOpt.gain * 100) + '%';
      $('#sayDuckOut').textContent = Math.round(sayOpt.duck * 100) + '%';
      $('#sayCountNote').textContent = `${nSay} 件`;
    }
    const xe = sayOf(x);
    $('#textSayRow').hidden = !xe;
    if (xe) $('#textSayInfo').textContent = `${xe.buf.duration.toFixed(1)} 秒`;
    if (!x) return;
    const fps = settings.fps;
    const put = (elm, v) => { if (force || document.activeElement !== elm) { const s = String(v); if (elm.value !== s) elm.value = s; } };
    put($('#textBody'), x.text);
    put($('#textSize'), +x.size.toFixed(1));
    put($('#textStart'), Math.round(x.t0 * fps) + 1);
    put($('#textLen'), Math.round(x.dur * fps));
    $('#textBg').checked = !!x.bg;
    $$('#textColors .swatch').forEach((b) => b.classList.toggle('on', b.dataset.color === x.color));
  }
  (function wireTextPanel() {
    const body = $('#textBody');
    let typing = false; // 入力 1 回ぶん（欄に入ってから出るまで）を、元に戻す 1 回にまとめる
    body.addEventListener('focus', () => { typing = false; });
    body.addEventListener('input', () => {
      const x = selectedText();
      if (!x) return;
      if (!typing) { if (textTool.fresh !== x.id) commit(); typing = true; textTool.fresh = null; }
      x.text = body.value;
      textChanged();
    });
    body.addEventListener('blur', () => { typing = false; });
    const num = (elm, apply) => {
      let committed = false;
      elm.addEventListener('input', () => {
        const x = selectedText();
        if (!x || elm.value === '' || !isFinite(+elm.value)) return;
        if (!committed) { commit(); committed = true; }
        apply(x, +elm.value);
        textChanged();
      });
      const end = () => { committed = false; renderTextPanel(true); };
      elm.addEventListener('change', end);
      elm.addEventListener('blur', end);
      elm.addEventListener('keydown', (e) => { if (e.key === 'Enter') elm.blur(); });
    };
    num($('#textSize'), (x, v) => { x.size = clamp(v, 1, 40); textStyle.size = x.size; });
    num($('#textStart'), (x, v) => { x.t0 = clamp(Math.round(v) - 1, 0, Math.max(0, Math.round(totalDur * settings.fps) - 1)) / settings.fps; });
    num($('#textLen'), (x, v) => { x.dur = Math.max(1, Math.round(v)) / settings.fps; });
    const edit = (fn) => { const x = selectedText(); if (!x || blockedWhileRec()) return; commit(); fn(x); textChanged(); renderTextPanel(true); };
    $$('#textColors .swatch').forEach((b) => b.addEventListener('click', () => edit((x) => { x.color = b.dataset.color; textStyle.color = x.color; })));
    $('#textBg').addEventListener('change', (e) => edit((x) => { x.bg = e.target.checked; textStyle.bg = x.bg; }));
    // いまの位置から／いまの位置まで
    $('#textFromHere').addEventListener('click', () => edit((x) => {
      const fps = settings.fps, f = Math.round(textTime() * fps), end = Math.round((x.t0 + x.dur) * fps);
      x.t0 = f / fps;
      x.dur = Math.max(1, end > f ? end - f : Math.round(x.dur * fps)) / fps;
    }));
    $('#textToHere').addEventListener('click', () => edit((x) => {
      const fps = settings.fps, f = Math.round(textTime() * fps), a = Math.round(x.t0 * fps);
      if (f < a) { toast('いまの位置が、始まりより前です'); return; }
      x.dur = (f - a + 1) / fps;
    }));
    $('#textAdd').addEventListener('click', () => addText(null));
    $('#textDup').addEventListener('click', () => duplicateText(textTool.selId));
    $('#textDel').addEventListener('click', () => removeText(textTool.selId));
    // 読み上げの声
    $('#textSayPlay').addEventListener('click', () => sayPreview(textTool.selId));
    $('#textSayDel').addEventListener('click', () => sayRemove(textTool.selId));
    $('#sayOn').addEventListener('change', (e) => { if (blockedWhileRec()) { e.target.checked = sayOpt.on; return; } commit(); sayOpt.on = e.target.checked; renderTextPanel(true); renderProgramTimeline(); });
    for (const [id, key, k] of [['sayGain', 'gain', 2], ['sayDuck', 'duck', 1]]) {
      let grabbed = false; // スライダーを動かしている間は、元に戻す 1 回にまとめる
      $('#' + id).addEventListener('input', (e) => { if (!grabbed) { commit(); grabbed = true; } sayOpt[key] = clamp(+e.target.value / 100, 0, k); renderTextPanel(false); });
      $('#' + id).addEventListener('change', () => { grabbed = false; });
    }
    $('#textToolBtn').addEventListener('click', () => setTextTool(!textTool.on));
    stage.addEventListener('dblclick', (e) => { if (textTool.on && textAtPoint(screenPoint(e))) { $('#textBody').focus(); $('#textBody').select(); } });
  })();

  // ---- 音声入力（このブラウザの中で音声認識。声は外へ送らない） ----
  const VOICE_KEY = 'checkEditor.textVoice';
  const VOICE_MAX_SEC = 120;
  const VOICE_MODELS = { 'whisper-base': '約 80MB', 'whisper-small': '約 250MB' };
  const voice = {
    state: 'idle', // idle（待ち）/ rec（録音中）/ busy（文字にしている）
    stream: null, rec: null, chunks: [], worker: null, job: 0, textId: null, t0: 0, timer: 0, parts: [],
    conf: (() => { try { return { model: 'whisper-small', lang: 'ja', ok: {}, ...JSON.parse(localStorage.getItem(VOICE_KEY) || '{}') }; } catch (_) { return { model: 'whisper-small', lang: 'ja', ok: {} }; } })(),
    makeWorker: () => new Worker('subtitle-worker.js', { type: 'module' }), // テストでは差し替える
  };
  if (!VOICE_MODELS[voice.conf.model]) voice.conf.model = 'whisper-small';
  const voiceSave = () => { try { localStorage.setItem(VOICE_KEY, JSON.stringify(voice.conf)); } catch (_) { /* 保存できなくても使える */ } };
  function voiceUi(text, kind, ratio) {
    const st = $('#voiceStatus'), b = $('#voiceBtn');
    st.hidden = !text;
    st.className = 'voice-status' + (kind ? ' ' + kind : '');
    $('#voiceText').textContent = text || '';
    $('#voiceBar').hidden = ratio == null;
    if (ratio != null) $('#voiceBar').firstElementChild.style.width = (clamp(ratio, 0, 1) * 100).toFixed(1) + '%';
    b.classList.toggle('rec', voice.state === 'rec');
    b.textContent = voice.state === 'rec' ? '■ 止めて文字にする' : voice.state === 'busy' ? '✕ 中止' : '🎤 音声入力';
    b.title = voice.state === 'rec' ? '録音を止めて、話した内容を文字にします' : voice.state === 'busy' ? '文字にするのをやめます' : 'マイクに向かって話した内容を、文字にして入れます。声は、このブラウザの中だけで処理します（どこにも送りません）';
    $('#voiceModel').disabled = $('#voiceLang').disabled = voice.state !== 'idle';
  }
  function voiceRelease() {
    clearInterval(voice.timer); voice.timer = 0;
    if (voice.stream) { for (const t of voice.stream.getTracks()) t.stop(); voice.stream = null; }
  }
  // 録音・認識をやめる（quiet：何も知らせない）
  function voiceStop(quiet) {
    if (voice.state === 'idle') return;
    const was = voice.state;
    voice.state = 'idle';
    if (was === 'rec' && voice.rec) { voice.rec.onstop = null; try { voice.rec.stop(); } catch (_) { /* もう止まっている */ } }
    if (was === 'busy' && voice.worker) { voice.worker.postMessage({ type: 'cancel', id: voice.job }); }
    voice.job++;
    voiceRelease();
    voiceUi(quiet ? '' : '音声入力をやめました');
  }
  function micErrorText(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'マイクを使う許可がありません。アドレス欄の左のマークから、このサイトのマイクを「許可」にしてください（この表示ではマイクを使えないこともあります）';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'マイクが見つかりません。マイクをつないでから、もう一度押してください';
    if (n === 'NotReadableError') return 'マイクを使えませんでした（ほかのアプリが使っているかもしれません）';
    return 'マイクを使えませんでした' + (e && e.message ? `（${e.message}）` : '');
  }
  async function voiceStart() {
    const x = selectedText();
    if (!x || voice.state !== 'idle' || blockedWhileRec()) return;
    // claude.ai のページ（アーティファクト）には、音声認識の部品を置けない
    if (hosted) { voiceUi('claude.ai の公開ページでは、音声入力は使えません（公開サイトで開くと使えます）', 'err'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder || !window.Worker) { voiceUi('このブラウザ（またはこの表示）では、音声入力を使えません', 'err'); return; }
    // はじめて使うモデル：ダウンロードがあることを先に知らせる
    if (!voice.conf.ok[voice.conf.model]) {
      const d = $('#voiceDialog');
      $('#voiceDlgSize').textContent = VOICE_MODELS[voice.conf.model];
      d.returnValue = 'cancel';
      d.showModal();
      await new Promise((res) => d.addEventListener('close', res, { once: true }));
      if (d.returnValue !== 'ok') return;
      voice.conf.ok[voice.conf.model] = true;
      voiceSave();
    }
    stop();
    const job = ++voice.job;
    voice.state = 'busy';
    voiceUi('マイクを準備しています…');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { if (job === voice.job) { voice.state = 'idle'; voiceUi(micErrorText(e), 'err'); } return; }
    if (job !== voice.job) { for (const t of stream.getTracks()) t.stop(); return; }
    voice.stream = stream;
    voice.textId = x.id;
    voice.chunks = [];
    try { voice.rec = new MediaRecorder(stream); }
    catch (e) { voice.state = 'idle'; voiceRelease(); voiceUi('このブラウザでは録音できませんでした', 'err'); return; }
    voice.rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) voice.chunks.push(ev.data); };
    voice.rec.onstop = () => voiceRecognize(job);
    voice.rec.start();
    voice.state = 'rec';
    voice.t0 = performance.now();
    const tick = () => {
      const s = Math.floor((performance.now() - voice.t0) / 1000);
      voiceUi(`● 録音中 ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}（話し終えたら、もう一度押します）`, 'rec');
      if (s >= VOICE_MAX_SEC) voiceFinish();
    };
    tick();
    voice.timer = setInterval(tick, 250);
  }
  function voiceFinish() {
    if (voice.state !== 'rec') return;
    voice.state = 'busy';
    clearInterval(voice.timer); voice.timer = 0;
    voiceUi('聞き取りの準備をしています…');
    try { voice.rec.stop(); } catch (_) { voiceRecognize(voice.job); }
  }
  async function voiceRecognize(job) {
    const blob = new Blob(voice.chunks, { type: (voice.rec && voice.rec.mimeType) || 'audio/webm' });
    voiceRelease();
    if (job !== voice.job) return;
    const fail = (msg) => { if (job !== voice.job) return; voice.state = 'idle'; voiceUi(msg, 'err'); };
    let audio;
    try {
      // 16kHz・モノラルに直す（音声認識が受け取る形）
      const ab = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await blob.arrayBuffer());
      const n = Math.max(1, Math.ceil(ab.duration * 16000));
      const off = new OfflineAudioContext(1, n, 16000);
      const src = off.createBufferSource();
      src.buffer = ab;
      src.connect(off.destination);
      src.start();
      audio = (await off.startRendering()).getChannelData(0).slice();
    } catch (e) { fail('録音した音を読み込めませんでした。もう一度お試しください'); return; }
    if (job !== voice.job) return;
    if (audio.length < 16000 * 0.3) { fail('録音が短すぎます。押してから話し、話し終えてからもう一度押してください'); return; }
    if (!voice.worker) {
      try {
        voice.worker = voice.makeWorker();
        voice.worker.onmessage = (ev) => voiceMessage(ev.data || {});
        voice.worker.onerror = () => { voice.worker = null; fail('音声認識を始められませんでした（この表示では使えないか、インターネットにつながっていません）'); };
      } catch (e) { voice.worker = null; fail('音声認識を始められませんでした（この表示では使えません）'); return; }
    }
    voice.parts = [];
    voiceUi('音声認識を準備しています…');
    voice.worker.postMessage({ type: 'run', id: job, audio, model: voice.conf.model, language: voice.conf.lang }, [audio.buffer]);
  }
  function voiceMessage(m) {
    if (m.id !== voice.job || voice.state !== 'busy') return;
    if (m.type === 'status') voiceUi(m.text);
    else if (m.type === 'download') voiceUi(`音声認識のモデルをダウンロード中… ${m.total ? Math.floor((m.loaded / m.total) * 100) + '%' : ''}（はじめの 1 回だけ）`, '', m.total ? m.loaded / m.total : 0);
    else if (m.type === 'segments') { for (const s of m.segments || []) voice.parts.push(s.text); voiceUi('音声を聞き取っています…', '', m.total ? m.done / m.total : null); }
    else if (m.type === 'error') { voice.state = 'idle'; voiceUi(/fetch|network|load/i.test(m.message || '') ? '音声認識のモデルを読み込めませんでした（インターネットにつながっているか、確かめてください）' : `音声認識に失敗しました（${m.message || '理由不明'}）`, 'err'); }
    else if (m.type === 'done') {
      voice.state = 'idle';
      const said = voice.parts.join(voice.conf.lang === 'ja' ? '' : ' ').replace(/\s+/g, ' ').trim();
      if (!said) { voiceUi('聞き取れませんでした。マイクに近づいて、もう一度お試しください', 'err'); return; }
      voiceInsert(said);
      voiceUi(`文字にしました：「${said.length > 24 ? said.slice(0, 24) + '…' : said}」`);
    }
  }
  // 聞き取った文字を、録音を始めたときに選んでいたテキストへ入れる（欄を開いていれば、カーソルの位置に）
  function voiceInsert(said) {
    const x = textById(voice.textId);
    if (!x) return;
    commit();
    const body = $('#textBody');
    if (x.id === textTool.selId) {
      // カーソルの位置（選んでいる範囲）に入れる。マイクのボタンを押して入力欄から離れても、位置は残っている
      const a = body.selectionStart != null ? Math.min(body.selectionStart, body.value.length) : body.value.length;
      const b = body.selectionEnd != null ? Math.max(a, Math.min(body.selectionEnd, body.value.length)) : a;
      x.text = body.value.slice(0, a) + said + body.value.slice(b);
      body.value = x.text;
      body.focus();
      body.setSelectionRange(a + said.length, a + said.length);
    } else x.text += said;
    textTool.fresh = null;
    textChanged();
  }
  (function wireVoice() {
    $('#voiceModel').value = voice.conf.model;
    $('#voiceLang').value = voice.conf.lang;
    $('#voiceModel').addEventListener('change', (e) => { voice.conf.model = e.target.value; voiceSave(); });
    $('#voiceLang').addEventListener('change', (e) => { voice.conf.lang = e.target.value; voiceSave(); });
    $('#voiceBtn').addEventListener('click', () => { if (voice.state === 'idle') voiceStart(); else if (voice.state === 'rec') voiceFinish(); else voiceStop(false); });
    voiceUi('');
  })();

  // ====================================================================
  // 鉛筆ツール：書き込みは別のキャンバスに描き、表示する画面（＝録画される画面）に重ねる
  // ====================================================================
  // 書き込みは「操作の記録」として持つ（元に戻す / やり直しのため）。
  //   stroke: { tool: 'pen' | 'eraser', color, width（1080p 換算の px）, pts: [[x, y], ...]（0〜1 の相対座標） }
  //   clear : { clear: true }（全部消す。これも元に戻せる）
  const anno = {
    canvas: document.createElement('canvas'), on: false, tool: 'pen', ink: 'pen', // ink：線を引く道具（'pen' 鉛筆 ／ 'path' パス）。消しゴムから戻る先
    draft: null, cursor: null, base: document.createElement('canvas'), baseInk: false, // 引いている途中のパス（drawDraft）
    color: '#ff3b30', width: 6,
    actions: [], redo: [], dirty: false, hasInk: false,
    len: 0, placing: false, // len：静止画として置く長さ（フレーム。0 = 決めていない）
  };
  anno.ctx = anno.canvas.getContext('2d');
  const INK_SEC = 1; // 書き込みを静止画として置くときの長さ（はじめの値）
  const ERASER_SCALE = 4; // 消しゴムはペンより太く
  function syncAnnoSize() {
    if (anno.canvas.width !== screen.width || anno.canvas.height !== screen.height) {
      anno.canvas.width = screen.width;
      anno.canvas.height = screen.height;
      redrawAnno(); // 相対座標で持っているので、新しいサイズで描き直す
    }
  }
  function strokeStyle(g, st) {
    const W = anno.canvas.width, H = anno.canvas.height;
    g.globalCompositeOperation = st.tool === 'eraser' ? 'destination-out' : 'source-over';
    g.strokeStyle = g.fillStyle = st.tool === 'eraser' ? '#000' : st.color;
    g.lineWidth = Math.max(1, st.width * (st.tool === 'eraser' ? ERASER_SCALE : 1) * (H / 1080));
    g.lineCap = 'round';
    g.lineJoin = 'round';
    return [W, H];
  }
  function drawStroke(g, st, from = 0) {
    const [W, H] = strokeStyle(g, st);
    if (st.tool === 'path') { tracePath(g, pathSegs(st, W, H), st.closed); g.stroke(); return; }
    const p = st.pts;
    if (from === 0) { g.beginPath(); g.arc(p[0][0] * W, p[0][1] * H, g.lineWidth / 2, 0, Math.PI * 2); g.fill(); }
    if (p.length > 1) {
      g.beginPath();
      const s0 = Math.max(0, from - 1);
      g.moveTo(p[s0][0] * W, p[s0][1] * H);
      for (let i = s0 + 1; i < p.length; i++) g.lineTo(p[i][0] * W, p[i][1] * H);
      g.stroke();
    }
    g.globalCompositeOperation = 'source-over';
  }
  function redrawAnno() {
    const g = anno.ctx;
    g.clearRect(0, 0, anno.canvas.width, anno.canvas.height);
    let start = 0;
    for (let i = anno.actions.length - 1; i >= 0; i--) if (anno.actions[i].clear) { start = i + 1; break; }
    let ink = false;
    for (let i = start; i < anno.actions.length; i++) { drawStroke(g, anno.actions[i]); if (anno.actions[i].tool === 'pen' || anno.actions[i].tool === 'path') ink = true; }
    anno.hasInk = ink;
    anno.dirty = true;
    if (anno.draft) { // 引いている途中のパス：ほかの書き込みを取っておいて、その上に描く
      anno.base.width = anno.canvas.width; anno.base.height = anno.canvas.height;
      anno.base.getContext('2d').drawImage(anno.canvas, 0, 0);
      anno.baseInk = ink;
      drawDraft();
    }
  }
  function refreshScreen() {
    if (activeVideo) drawFrame(activeVideo); else drawFrame(null);
    updatePencilButtons();
  }
  function drawAnnotations() {
    anno.dirty = false;
    if (anno.hasInk) sctx.drawImage(anno.canvas, 0, 0);
  }
  function updatePencilButtons() {
    const d = anno.draft;
    $('#penUndo').disabled = !anno.actions.length && !(d && d.hist.length);
    $('#penRedo').disabled = d ? !d.redo.length && !d.again : !anno.redo.length;
    $('#penClear').disabled = $('#penPlace').disabled = !anno.hasInk;
    if (document.activeElement !== $('#penLen')) $('#penLen').value = anno.len || Math.max(1, toFrames(INK_SEC));
    const path = anno.ink === 'path';
    $('#toolPen').classList.toggle('on', anno.tool !== 'eraser');
    $('#toolPen').textContent = path ? 'パス' : '✎';
    $('#toolPen').title = path ? 'パス' : 'ペン';
    $('#pencilBtn').classList.toggle('on', anno.on && !path);
    $('#pathBtn').classList.toggle('on', anno.on && path);
    $('#propPencilName').textContent = path ? 'パス' : '✎ 鉛筆';
    $('#propPencilNote').hidden = path;
    $('#propPathNote').hidden = $('#pathRow').hidden = !path;
    $('#pathDone').disabled = !(d && d.nodes.length > 1);
    const q = d && d.nodes[d.sel];
    $('#pathCorner').disabled = !q;
    $('#pathCorner').textContent = q && q.t === 'corner' ? '曲線にする' : '角にする';
    $('#toolEraser').classList.toggle('on', anno.tool === 'eraser');
    stage.classList.toggle('eraser', anno.on && anno.tool === 'eraser');
  }
  function setPencil(on) {
    if (on) setSrcWide(false);
    if (on && tfTool.on) setTfTool(false, true);
    if (on && maskTool.on) setMaskTool(false, true);
    if (on && textTool.on) setTextTool(false, true);
    if (!on) finishPath(); // 引いている途中のパスは、確定する
    anno.on = on;
    $('#pencilTools').hidden = !on;
    placeToolMenus(on);
    stage.classList.toggle('pencil', on);
    updatePencilButtons();
    const path = anno.ink === 'path';
    toast(on ? (path ? PATH_HELP : '鉛筆：プレビューをドラッグして書き込めます（p で終了）') : path ? 'パスを終了しました' : '鉛筆を終了しました', null, on && path ? 3500 : undefined);
  }
  const PATH_HELP = 'パス：押した所に点を置くと、なめらかな曲線でつながります\n（Enter か、最後の点をもう一度押すと確定。Shift+P で終了）';
  function setTool(tool) {
    if (tool !== 'path') finishPath();
    const was = anno.ink;
    anno.tool = tool;
    if (tool !== 'eraser') anno.ink = tool;
    if (!anno.on) setPencil(true);
    else if (was !== 'path' && tool === 'path') toast(PATH_HELP, null, 3500);
    stage.classList.remove('path-hit');
    updatePencilButtons();
  }
  // 上のバーの「鉛筆」「パス」：押すとオン、もう一度押すとオフ。もう片方がオンのときは、切り替える
  function toggleInk(ink) {
    if (anno.on && anno.ink === ink) setPencil(false);
    else if (!anno.on && anno.ink === ink) setPencil(true);
    else setTool(ink);
  }
  function pushAction(a) {
    anno.actions.push(a);
    anno.redo.length = 0;
    if (anno.actions.length > 500) anno.actions.shift();
  }
  function clearAnnotations() {
    finishPath();
    if (!anno.hasInk) return;
    pushAction({ clear: true });
    redrawAnno();
    refreshScreen();
  }
  function undoAnno() {
    if (anno.placing) return;
    if (draftUndo()) return;
    if (!anno.actions.length) { refreshScreen(); return; }
    const a = topOf(anno.actions);
    if (a.placed && onTimeline(a.placed)) { // 静止画として置いたところまで戻った：配置も、いっしょに戻す
      if (blockedWhileRec()) return;
      if (topOf(undoStack) === a.before) undo();
      else toast('置いたあとに、タイムラインを編集しています。\n鉛筆を終了してから、Ctrl+Z で順に戻してください');
      return;
    }
    anno.redo.push(anno.actions.pop());
    redrawAnno();
    refreshScreen();
  }
  function redoAnno() {
    if (anno.placing || draftRedo()) return;
    if (!anno.redo.length) return;
    const a = topOf(anno.redo);
    if (a.placed && !onTimeline(a.placed)) { // 静止画として置いたところ：配置も、いっしょにやり直す
      if (blockedWhileRec()) return;
      if (a.after && topOf(redoStack) === a.after) redo(); else { anno.redo.length = 0; updatePencilButtons(); }
      return;
    }
    anno.actions.push(anno.redo.pop());
    redrawAnno();
    refreshScreen();
  }
  function screenPoint(e) {
    const r = screen.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  }

  // ====================================================================
  // パスツール（1211m から）：点を置いて、なめらかな曲線を引く。書き込みの 1 つなので、色・太さ・消しゴム・静止画として置く は、鉛筆と同じ
  // ====================================================================
  /*
   * 記録：{ tool: 'path', color, width, closed, nodes: [{ x, y, t, hi, ho }] }（座標は 0〜1。hi / ho は、点からの差）
   *   t：'auto' 押しただけの点。前後の点から、曲線を自動で決める ／ 'smooth' ハンドルを引いた点（左右がまっすぐ） ／ 'free' ハンドルの左右が別々 ／ 'corner' 角
   * 引いている間は anno.draft に持つ（点と曲線を直せる）。確定すると、書き込み（anno.actions）に入る
   */
  function pathSegs(st, W, H) {
    const ns = st.nodes, n = ns.length, P = ns.map((q) => [q.x * W, q.y * H]), out = [];
    if (n < 2) return out;
    const has = (i) => st.closed || (i > 0 && i < n - 1);
    // 自動の点の向き：前・いま・次の 3 点を通る円の接線（円周に点を置くと、円になる）
    const tan = ns.map((q, i) => {
      if (q.t !== 'auto' || !has(i)) return null;
      const a = P[(i + n - 1) % n], b = P[i], c = P[(i + 1) % n];
      const d1 = Math.hypot(b[0] - a[0], b[1] - a[1]), d2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
      if (d1 < 1e-6 || d2 < 1e-6) return null;
      const x = ((b[0] - a[0]) / d1) * d2 + ((c[0] - b[0]) / d2) * d1, y = ((b[1] - a[1]) / d1) * d2 + ((c[1] - b[1]) / d2) * d1, l = Math.hypot(x, y);
      return l < 1e-6 * (d1 + d2) ? [-(b[1] - a[1]) / d1, (b[0] - a[0]) / d1] : [x / l, y / l];
    });
    for (let i = 0; i < (st.closed ? n : n - 1); i++) {
      const j = (i + 1) % n, a = P[i], b = P[j], dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy), u = d ? [dx / d, dy / d] : [0, 0];
      const man = (q, k) => (q[k] && (q.t === 'smooth' || q.t === 'free') ? [q[k][0] * W, q[k][1] * H] : null);
      const arc = (t, s) => { if (!t) return null; const L = (s * d * (2 / 3)) / (1 + Math.max(0, t[0] * u[0] + t[1] * u[1])); return [t[0] * L, t[1] * L]; }; // 円弧に合う長さ
      let h1 = man(ns[i], 'ho') || arc(tan[i], 1), h2 = man(ns[j], 'hi') || arc(tan[j], -1);
      const flip = (h) => { const k = 2 * (h[0] * u[0] + h[1] * u[1]); return [h[0] - k * u[0], h[1] - k * u[1]]; }; // 端・角：反対側の曲がり方に、左右対称に合わせる
      if (!h1 && !h2) { h1 = [dx / 3, dy / 3]; h2 = [-dx / 3, -dy / 3]; } else if (!h1) h1 = flip(h2); else if (!h2) h2 = flip(h1);
      out.push([a, [a[0] + h1[0], a[1] + h1[1]], [b[0] + h2[0], b[1] + h2[1]], b]);
    }
    return out;
  }
  function tracePath(g, segs, closed) {
    g.beginPath();
    segs.forEach((s, i) => { if (!i) g.moveTo(...s[0]); g.bezierCurveTo(...s[1], ...s[2], ...s[3]); });
    if (closed) g.closePath();
  }
  // 引いている線を、書き込みのキャンバスに描き直す（ほかの書き込みは anno.base に取ってあるので、点を動かしている間も軽い）
  function drawDraft() {
    const cv = anno.canvas, g = anno.ctx, d = anno.draft;
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(anno.base, 0, 0);
    if (d && d.nodes.length > 1) drawStroke(g, d);
    anno.hasInk = anno.baseInk || !!(d && d.nodes.length > 1);
    anno.dirty = true;
  }
  let draftRaf = 0;
  function showDraft() {
    if (!draftRaf) draftRaf = requestAnimationFrame(() => { draftRaf = 0; if (anno.draft) drawDraft(); refreshScreen(); drawOverlay(); });
  }
  const draftState = () => JSON.stringify([anno.draft.nodes, anno.draft.closed, anno.draft.sel]);
  const setDraftState = (s) => { [anno.draft.nodes, anno.draft.closed, anno.draft.sel] = JSON.parse(s); };
  function draftCommit(before) { const d = anno.draft; d.hist.push(before); d.redo.length = 0; d.again = false; }
  // 確定する（点が 1 つだけなら、なかったことにする）
  function finishPath() {
    const d = anno.draft;
    if (!d) return false;
    anno.draft = null;
    anno.cursor = null;
    if (d.nodes.length > 1) pushAction({ tool: 'path', color: d.color, width: d.width, nodes: d.nodes, closed: d.closed, hist: d.hist });
    redrawAnno();
    refreshScreen();
    drawOverlay();
    return d.nodes.length > 1;
  }
  function draftUndo() {
    const d = anno.draft;
    if (!d) { // パスツールのときに戻すと、確定した線は、また直せるようになる
      const a = topOf(anno.actions);
      if (!(anno.on && anno.tool === 'path' && a && a.tool === 'path')) return false;
      anno.actions.pop();
      anno.draft = { tool: 'path', color: a.color, width: a.width, nodes: JSON.parse(JSON.stringify(a.nodes)), closed: a.closed, sel: a.nodes.length - 1, hist: a.hist.slice(), redo: [], again: true };
      redrawAnno();
    } else {
      if (!d.hist.length) { anno.draft = null; redrawAnno(); return false; }
      d.redo.push(draftState());
      setDraftState(d.hist.pop());
      d.again = false;
    }
    showDraft();
    return true;
  }
  function draftRedo() {
    const d = anno.draft;
    if (!d) return false;
    if (d.redo.length) { d.hist.push(draftState()); setDraftState(d.redo.pop()); showDraft(); return true; }
    if (d.again) finishPath();
    return d.again || d.nodes.length > 0;
  }
  function draftDelete() {
    const d = anno.draft;
    if (!d || !d.nodes.length) return;
    const b = draftState(), i = clamp(d.sel, 0, d.nodes.length - 1);
    draftCommit(b);
    d.nodes.splice(i, 1);
    if (d.nodes.length < 3) d.closed = false;
    d.sel = Math.max(0, Math.min(i, d.nodes.length - 1));
    showDraft();
  }
  function draftCorner(i = anno.draft ? anno.draft.sel : 0) {
    const d = anno.draft, q = d && d.nodes[i];
    if (!q) return;
    draftCommit(draftState());
    d.sel = i;
    q.t = q.t === 'corner' ? 'auto' : 'corner';
    q.hi = q.ho = null;
    showDraft();
  }
  // 選んでいる点のハンドル（画面の px。点からの差）
  function draftHandles(W, H) {
    const d = anno.draft, n = d.nodes.length, q = d.nodes[d.sel];
    if (!q || q.t === 'corner') return {};
    const s = pathSegs(d, W, H), i = d.sel, a = [q.x * W, q.y * H], o = {};
    const inS = i > 0 ? s[i - 1] : d.closed ? s[n - 1] : null, outS = i < n - 1 || d.closed ? s[i] : null;
    if (inS) o.hi = [inS[2][0] - a[0], inS[2][1] - a[1]]; else if (q.hi) o.hi = [q.hi[0] * W, q.hi[1] * H];
    if (outS) o.ho = [outS[1][0] - a[0], outS[1][1] - a[1]]; else if (q.ho) o.ho = [q.ho[0] * W, q.ho[1] * H];
    return o;
  }
  // 押した所にあるもの：{ h: 'hi' | 'ho' }（ハンドル） ／ { i }（点）
  function draftHit(e) {
    const d = anno.draft;
    if (!d || !d.nodes.length) return null;
    const r = screen.getBoundingClientRect(), W = r.width, H = r.height, x = e.clientX - r.left, y = e.clientY - r.top, tol = e.pointerType === 'touch' ? 18 : 9;
    const h = draftHandles(W, H), q = d.nodes[d.sel];
    let best = null, bd = tol;
    const near = (px, py, v) => { const k = Math.hypot(px - x, py - y); if (k < bd) { bd = k; best = v; } };
    d.nodes.forEach((p, i) => near(p.x * W, p.y * H, { i }));
    if (!best) for (const k of ['hi', 'ho']) if (h[k]) near(q.x * W + h[k][0], q.y * H + h[k][1], { h: k });
    return best;
  }
  function startPath(e) {
    syncAnnoSize();
    let d = anno.draft, hit = draftHit(e);
    if (d && d.closed && !hit) { finishPath(); d = null; } // 閉じた線の外を押した：確定して、次の線を始める
    const p0 = screenPoint(e), x0 = e.clientX, y0 = e.clientY;
    if (!d) {
      d = anno.draft = { tool: 'path', color: anno.color, width: anno.width, nodes: [], closed: false, sel: 0, hist: [], redo: [] };
      redrawAnno();
    }
    const before = draftState();
    let moved = false, saved = false;
    const save = () => { if (!saved) { saved = true; draftCommit(before); } };
    const far = (ev) => (moved = moved || Math.hypot(ev.clientX - x0, ev.clientY - y0) > 4);
    anno.cursor = null;
    if (hit && hit.i != null && e.altKey) { e.preventDefault(); draftCorner(hit.i); return; }
    if (!hit) { // 点を置く。そのままドラッグすると、曲線の向きと強さ（ハンドル）
      save();
      const q = { x: p0[0], y: p0[1], t: 'auto', hi: null, ho: null };
      d.nodes.push(q);
      d.sel = d.nodes.length - 1;
      showDraft();
      drag(e, (ev) => {
        if (!far(ev)) return;
        const p = screenPoint(ev);
        q.t = 'smooth'; q.ho = [p[0] - q.x, p[1] - q.y]; q.hi = [-q.ho[0], -q.ho[1]];
        showDraft();
      }, null, { capture: stage });
      return;
    }
    if (hit.h) { // ハンドルを動かす。Alt を押しながらだと、片側だけ
      const q = d.nodes[d.sel], r = screen.getBoundingClientRect(), W = r.width, H = r.height, h = draftHandles(W, H), other = hit.h === 'hi' ? 'ho' : 'hi';
      drag(e, (ev) => {
        if (!far(ev)) return;
        save();
        const p = screenPoint(ev), v = [(p[0] - q.x) * W, (p[1] - q.y) * H], l = Math.hypot(...v) || 1;
        const free = ev.altKey || q.t === 'free', ol = h[other] ? Math.hypot(...h[other]) : l;
        const o = free ? h[other] : [(-v[0] / l) * ol, (-v[1] / l) * ol];
        q.t = free ? 'free' : 'smooth';
        q[hit.h] = [v[0] / W, v[1] / H];
        q[other] = o ? [o[0] / W, o[1] / H] : null;
        showDraft();
      }, null, { capture: stage });
      return;
    }
    // 点：ドラッグで動かす。押しただけのときは、始めの点なら閉じる、最後の点なら確定（ダブルクリックでも）
    const i = hit.i, q = d.nodes[i], n = d.nodes.length, o = [q.x - p0[0], q.y - p0[1]];
    d.sel = i;
    showDraft();
    drag(e, (ev) => {
      if (!far(ev)) return;
      save();
      const p = screenPoint(ev);
      q.x = p[0] + o[0]; q.y = p[1] + o[1];
      showDraft();
    }, () => {
      if (moved || d.closed || anno.draft !== d) return;
      if (i === 0 && n > 2) { save(); d.closed = true; showDraft(); toast('線を閉じました（Enter で確定）'); } else if (i === n - 1 && n > 1) finishPath();
    }, { capture: stage });
  }
  function pathHover(e) {
    if (!anno.on || anno.tool !== 'path') return;
    const hit = e && !e.buttons ? draftHit(e) : null;
    anno.cursor = e && !e.buttons && e.pointerType !== 'touch' && !hit ? screenPoint(e) : null;
    stage.classList.toggle('path-hit', !!hit);
    if (anno.draft) drawOverlay();
  }
  stage.addEventListener('pointermove', pathHover);
  stage.addEventListener('pointerleave', () => pathHover(null));
  // 点・ハンドル・次の線の見当（画面に重ねるだけ。録画にも、置いた絵にも入らない）
  function drawPathEdit(dpr) {
    const d = anno.draft;
    if (!d || !d.nodes.length) return;
    const g = octx, W = overlay.width, H = overlay.height, two = (f) => { g.strokeStyle = '#000a'; g.lineWidth = 3 * dpr; f(); g.strokeStyle = '#fff'; g.lineWidth = 1.2 * dpr; f(); };
    g.save();
    if (anno.cursor && !d.closed) {
      const s = pathSegs({ nodes: [...d.nodes, { x: anno.cursor[0], y: anno.cursor[1], t: 'auto' }] }, W, H);
      g.setLineDash([5 * dpr, 4 * dpr]);
      two(() => { tracePath(g, s.slice(-1)); g.stroke(); });
      g.setLineDash([]);
    }
    const q = d.nodes[d.sel], h = draftHandles(W, H);
    for (const k of ['hi', 'ho']) {
      if (!h[k]) continue;
      const a = [q.x * W, q.y * H], b = [a[0] + h[k][0], a[1] + h[k][1]];
      two(() => { g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke(); });
      g.beginPath(); g.arc(...b, 4.5 * dpr, 0, 7); g.fillStyle = '#ffd60a'; g.fill(); g.strokeStyle = '#000'; g.lineWidth = dpr; g.stroke();
    }
    d.nodes.forEach((p, i) => {
      const r = (i === d.sel ? 5 : 4) * dpr, x = p.x * W, y = p.y * H;
      g.beginPath();
      if (p.t === 'corner') g.rect(x - r, y - r, r * 2, r * 2); else g.arc(x, y, r, 0, 7);
      g.fillStyle = i === d.sel ? '#4f8cff' : '#fff'; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1.4 * dpr; g.stroke();
    });
    g.restore();
  }

  function startStroke(e) {
    if (anno.tool === 'path') { startPath(e); return; }
    syncAnnoSize();
    const st = { tool: anno.tool, color: anno.color, width: anno.width, pts: [screenPoint(e)] };
    const g = anno.ctx;
    drawStroke(g, st);
    if (st.tool === 'pen') anno.hasInk = true;
    anno.dirty = true;
    drag(e, (ev) => {
      const n = st.pts.length;
      const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
      for (const ce of (evs.length ? evs : [ev])) st.pts.push(screenPoint(ce));
      drawStroke(g, st, n);
      anno.dirty = true;
    }, () => {
      pushAction(st);
      if (st.tool === 'eraser') redrawAnno(); // 消し切ったかどうか（hasInk）を正しくする
      updatePencilButtons();
    });
  }

  /*
   * 書き込みを、静止画としてタイムラインに置く（1210zw から）
   *   線だけの透明な PNG（出力の大きさ）を、いまの位置から anno.len フレームの静止画のクリップにする。画面の書き込みは消す（二重に見えないように）。
   *   置く先（#penTrack）：
   *     ・自動：いまの位置が空いていて、映像より手前に出るトラック。ないときは、何も入っていないトラックを、いちばん手前に出して使う
   *     ・トラックの名前：そのトラック。いまの位置にほかのクリップがあるときは、置かない（位置がずれるため）
   *   ほかのクリップの時刻は変えない：空白の中に置き、足りないときは長さのほうを縮める。完成動画の終わりも、越えない
   *   いまの位置に、前に置いた書き込みがあるとき：見えているとおりに、前の書き込みと重ねた 1 枚にする
   *     （同じ位置から始まるなら置き換え、途中なら、そこで前の書き込みを切って、残りの長さで置く）
   *   元に戻す：配置と、画面の書き込みは、いっしょに戻す（anno.actions の placed。before・after は、編集の履歴のどこで置いたかの目印）
   */
  const topOf = (a) => a[a.length - 1];
  const onTimeline = (id) => allClips().some((c) => c.id === id);
  const inkPlain = (c) => c.ink && !clipHasTf(c) && !clipHasOp(c) && !c.opKeys.length && !c.flipH && !c.flipV && !c.key.on && !c.pm && !c.mask && !c.holdStart;
  // トラック tr の k フレーム目に置けるか。{ kind: 'end' | 'gap' | 'ink' | 'busy', i, acc, clip, free（置ける長さ） }
  function inkSpot(tr, k) {
    const list = tr.clips;
    let acc = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i], n = clipOutFrames(c);
      if (k < acc + n) {
        if (!c.gap) return { kind: inkPlain(c) ? 'ink' : 'busy', i, acc, clip: c, free: acc + n - k };
        let j = i, end = acc;
        while (j < list.length && list[j].gap) end += clipOutFrames(list[j++]);
        return { kind: 'gap', i, j, acc, end, free: j < list.length ? end - k : Infinity };
      }
      acc += n;
    }
    return { kind: 'end', i: list.length, acc, free: Infinity };
  }
  // 自動のときの置く先。{ tr, raise（いちばん手前に出す） } か null
  function inkTrack(k) {
    const order = stackOrder.slice().reverse().map(trackById), used = (tr) => tr.clips.some((c) => !c.gap);
    const fit = (tr) => tr.opacity >= 1 && (tr.visible || !used(tr));
    for (const tr of order) {
      const s = inkSpot(tr, k);
      if (fit(tr) && s.kind !== 'busy') return { tr };
      if (tr.visible && (s.kind === 'busy' || s.kind === 'ink')) break; // ここより奥に置くと、隠れる
    }
    const tr = order.find((t) => !used(t) && fit(t));
    return tr ? { tr, raise: true } : null;
  }
  async function inkBlob(under) {
    const W = anno.canvas.width, H = anno.canvas.height;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(anno.canvas, 0, 0);
    const d = g.getImageData(0, 0, W, H).data;
    let any = false;
    for (let i = 3; i < d.length; i += 4) if (d[i]) { any = true; break; }
    if (!any) return null; // 消しゴムで、全部消してある
    if (under) {
      const b = await createImageBitmap(under.file);
      g.clearRect(0, 0, W, H);
      window.ClipJoinerOverlay.drawLayer(g, W, H, b, b.width, b.height, 0, settings.fit, false, false, null);
      g.drawImage(anno.canvas, 0, 0);
      b.close();
    }
    return new Promise((res) => cv.toBlob(res, 'image/png'));
  }
  async function placeInk(anchor) {
    if (blockedWhileRec() || anno.placing) return null;
    if (state.exporting) { toast('書き出し中です。終わってから置いてください', anchor); return null; }
    finishPath();
    if (!anno.hasInk) { toast('先に、鉛筆かパスで書き込んでください', anchor); return null; }
    anno.placing = true;
    try {
      stop();
      syncAnnoSize();
      const fps = settings.fps, blank = await blankFile();
      buildPieces();
      const F = Math.round(totalDur * fps);
      let k = Math.max(0, Math.round(snapOut(refStartTime()) * fps));
      if (F && k >= F) k = F - 1; // 終わりの位置では、最後のフレームが映っている
      const want = $('#penTrack').value;
      const to = want === 'auto' ? inkTrack(k) : { tr: trackById(want) };
      if (!to) { toast('いまの位置では、どのトラックにもクリップがあるため、映像の手前に置けません。\nタイムラインの「＋ 映像」でトラックを足すか、置く先を選んでください（書き込みは残っています）', anchor, 5000); return null; }
      const tr = to.tr, s = inkSpot(tr, k);
      if (s.kind === 'busy') { toast(`トラック ${tr.id} の、いまの位置には「${s.clip.name}」があるため、置けません。\nほかのトラックか、「自動」を選んでください（書き込みは残っています）`, anchor, 5000); return null; }
      const blob = await inkBlob(s.kind === 'ink' ? s.clip : null);
      if (!blob) { toast('書き込みが残っていません（消しゴムで消えています）', anchor); return null; }
      const len = anno.len || Math.max(1, toFrames(INK_SEC));
      const N = s.kind === 'ink' ? s.free : Math.max(1, Math.min(len, s.free, F ? F - k : len));
      const used = new Set(everyClip().map((c) => String(c.name).toLowerCase()));
      const sec = Math.floor(k / fps), p2 = (n) => String(n).padStart(2, '0');
      const base = `pencil_${p2(Math.floor(sec / 60))}-${p2(sec % 60)}-${p2(Math.floor(k - sec * fps + 1e-6))}`;
      let name = base + '.png';
      for (let n = 2; used.has(name); n++) name = `${base}_${n}.png`;
      const c = makeStillClip(new File([blob], name, { type: 'image/png', lastModified: Date.now() }), N / fps, tr, false);
      c.ink = true;
      if (!c.video.readyState) await new Promise((res) => { for (const ev of ['loadedmetadata', 'error']) c.video.addEventListener(ev, res, { once: true }); }); // 絵の用意ができてから、書き込みと入れ替える
      commit();
      const before = topOf(undoStack), list = tr.clips;
      const mk = (n) => makeStillClip(blank, n / fps, tr, true);
      if (s.kind === 'ink') {
        if (k > s.acc) { setStillDuration(s.clip, (k - s.acc) / fps); list.splice(s.i + 1, 0, c); } else list.splice(s.i, 1, c);
      } else if (s.kind === 'gap') {
        const rest = s.end - k - N;
        list.splice(s.i, s.j - s.i, ...(k > s.acc ? [mk(k - s.acc)] : []), c, ...(rest > 0 ? [mk(rest)] : []));
      } else list.push(...(k > s.acc ? [mk(k - s.acc)] : []), c);
      tr.visible = true;
      const up = to.raise && topOf(stackOrder) !== tr.id;
      if (up) { stackOrder.splice(stackOrder.indexOf(tr.id), 1); stackOrder.push(tr.id); }
      pushAction({ clear: true, placed: c.id, before, after: null });
      redrawAnno();
      refreshAll();
      if (state.mode !== 'program') setMode('program');
      seekProgram(k / fps);
      refreshScreen();
      const over = stackOrder.slice(stackOrder.indexOf(tr.id) + 1).some((id) => { const t = trackById(id), q = inkSpot(t, k); return t.visible && (q.kind === 'busy' || q.kind === 'ink'); });
      const why = [];
      if (s.kind === 'ink') why.push('前の書き込みと、1 枚にまとめました');
      else if (N < len) why.push(N === s.free ? '後ろのクリップにかからない長さにしました' : '完成動画の終わりまでの長さにしました');
      if (up) why.push(`トラック ${tr.id} を、いちばん手前に重ねました`);
      if (over) why.push('手前のトラックの映像に、隠れています（トラックの ▲ で手前に出せます）');
      toast(`書き込みを、トラック ${tr.id} の ${k + 1} フレーム目から ${N} フレームの静止画として置きました${why.length ? '\n' + why.join('\n') : ''}`, anchor, why.length ? 4500 : 3000);
      return c;
    } catch (e) {
      console.error(e);
      toast('書き込みを、静止画にできませんでした（書き込みは残っています）', anchor, 4000);
      return null;
    } finally { anno.placing = false; }
  }

  // ====================================================================
  // 音声（Web Audio 経由。書き出し時に録音できるようにする）
  // ====================================================================
  let audioCtx = null, monitorGain = null, recDest = null, recBus = null;
  function ensureAudio() {
    if (!audioCtx) {
      try {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        monitorGain = audioCtx.createGain();
        monitorGain.connect(audioCtx.destination);
        recDest = audioCtx.createMediaStreamDestination();
        recBus = audioCtx.createGain(); // 録画に入る元動画の音（音量はここで調整）
        recBus.connect(recDest);
      } catch (e) { console.warn(e); audioCtx = null; return; }
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    for (const c of clipById.values()) attachAudio(c);
  }
  function attachAudio(c) {
    if (!audioCtx || c.audio || silentSeq(c)) return; // PNG 連番には音声がない
    try {
      if (isComp(c)) { // プロジェクトの素材：中の音を鳴らす要素ができたら、つなぐ（comp.js）
        const gain = audioCtx.createGain();
        gain.connect(monitorGain);
        gain.connect(recBus);
        c.video.setOut(audioCtx, gain);
        c.audio = { gain };
        updateClipGain(c);
        return;
      }
      const src = audioCtx.createMediaElementSource(c.video);
      const gain = audioCtx.createGain();
      src.connect(gain);
      gain.connect(monitorGain);
      gain.connect(recBus);
      c.audio = { src, gain };
      updateClipGain(c);
    } catch (e) { console.warn('audio attach failed', e); }
  }
  // トラックを非表示・音声off にしたときは、そのトラックの音も出さない
  const trackSilent = (c) => { if (isBin(c)) return false; const tr = trackOf(c); return tr.muted || !tr.visible; }; // 素材（左の一覧）は、トラックに入っていない
  function updateClipGain(c) {
    const off = c.muted || !!c.sep || settings.noAudio || trackSilent(c); // c.sep：音を分離している（音は、♪ の段のブロックが鳴らす）
    if (c.audio) c.audio.gain.gain.value = off ? 0 : c.volume * sayDuckK; // sayDuckK：読み上げの声が鳴っている間は、小さくする
    else c.video.volume = clamp(c.volume * sayDuckK, 0, 1);
    applyElMute(c);
  }
  /*
   * 音の出る動画を同時に再生できない端末（iPhone・iPad）への対応
   *   iOS は、消音していない動画を 2 本同時に再生すると、先に再生していた方を止めてしまう（音量 0 でも同じ）。
   *   タイムラインを重ねて再生すると、止める・かけ直すの繰り返しになり、ひどくかくつく・止まる原因になる。
   *   そこで、こういう端末では「音を出す 1 本」だけを残し、ほかの動画は消音（muted）にして再生する。
   *   音を出す 1 本：編集中のトラック → 先導するトラック → 上に重なっているトラックの順で、いまのクリップの音が on のもの。
   *   ほかの端末でも、再生中の動画が勝手に止められたら、同じ扱いに切り替える（tickProgram）。
   *   ※ この扱いの間は、重ねた 2 本目以降の音は鳴らない（通常レンダリングの書き出しには、設定どおり全部入る）
   */
  const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_MOBILE = IS_IOS || /Android/i.test(navigator.userAgent);
  let singleAudio = IS_IOS;
  const clipSounds = (c) => !!c && !silentSeq(c) && c.hasAudio !== false && !c.muted && !c.sep && !c.reverse && !settings.noAudio && !trackSilent(c);
  function applyElMute(c) {
    if (silentSeq(c)) return;
    const off = c.muted || !!c.sep || settings.noAudio || trackSilent(c);
    const want = silentFallback || !!c.denied || (singleAudio && c.polMute !== false) || (c.audio ? false : off);
    if (c.video.muted !== want) c.video.muted = want;
    // 消音している動画は、速度を少し変えるときに音程を保つ処理をさせない（その処理で再生が引っかかる端末がある）
    if (singleAudio) {
      const k = 'preservesPitch' in c.video ? 'preservesPitch' : 'webkitPreservesPitch' in c.video ? 'webkitPreservesPitch' : null;
      if (k && c.video[k] !== !want) c.video[k] = !want;
    }
  }
  function audioOwnerVideo() {
    if (state.mode !== 'program') { const c = selectedClip(); return c && clipSounds(c) ? c.video : null; }
    const order = [activeTrack(), trackById(leadTid), ...stackOrder.slice().reverse().map((id) => trackById(id))];
    for (const tr of order) if (tr && tr.visible && tr.video && tr.idx >= 0 && clipSounds(tr.video._clip)) return tr.video;
    return null;
  }
  // 音を出す 1 本を決め直す。動画を再生する直前に必ず呼ぶ（消音していない動画が 2 本同時に動かないように）
  function applyAudioPolicy() {
    if (!singleAudio) return;
    const owner = audioOwnerVideo();
    let own = null;
    for (const c of everyClip()) {
      if (silentSeq(c)) continue;
      if (c.video === owner) { own = c; continue; }
      if (c.polMute !== true) { c.polMute = true; applyElMute(c); }
    }
    if (own && own.polMute !== false) {
      own.polMute = false;
      // 再生中の動画の消音を解くと止められることがあるので、いったん止めてから解き、かけ直す
      const wasPlaying = !own.video.paused && own.video.muted;
      if (wasPlaying) own.video.pause();
      applyElMute(own);
      if (wasPlaying) tryPlay(own.video);
    }
  }
  /*
   * 音を出したままでは再生が進まないとき（iPhone・iPad）の逃げ道
   *   音の出る先導の動画が、端末に繰り返し止められる・再生を始めても動き出さないときは、全部を消音にして再生を続ける
   *   （全部が消音なら、重ねた再生は問題なく進む）。止まったままにしない。
   *   クリップやトラックの音声を切り替えるか、クリップを足し引きすると、次の再生でもう一度音を出してみる。
   */
  let silentFallback = false, silentClipCount = 0, leadPauseRun = 0;
  function goSilent(reason) {
    if (silentFallback) return;
    silentFallback = true;
    silentClipCount = everyClip().length;
    diag.silent = reason;
    for (const c of everyClip()) applyElMute(c);
    toast('音を出したままでは再生が進まないので、消音で再生します');
  }
  function resetSilent() {
    if (!silentFallback) return;
    silentFallback = false;
    diag.silent = '';
    for (const c of everyClip()) applyElMute(c);
  }
  // 動画を再生する。端末に断られたら記録し、「音を出す再生」を断られたときは、消音にして再生を続ける
  //   （iPhone・iPad は、画面を押した直後でないと、音の出る動画の再生を断ることがある。止まったままにしない）
  function tryPlay(v) {
    let p;
    try { p = v.play(); } catch (e) { p = Promise.reject(e); }
    if (!p || !p.catch) return;
    p.catch((e) => {
      const name = (e && e.name) || 'Error';
      diag.errs[name] = (diag.errs[name] || 0) + 1;
      if (name !== 'NotAllowedError' || v.muted || !state.playing) return;
      const c = v._clip;
      if (c && !c.seq) { c.denied = true; applyElMute(c); } else v.muted = true;
      v.play().catch(() => {});
    });
  }
  function playEl(v) {
    if (deferredPlays) { deferredPlays.push(v); return; }
    applyAudioPolicy();
    tryPlay(v);
  }
  let deferredPlays = null; // seekProgram の間：全トラックの行き先を決めてから、まとめて再生する
  function setSingleAudio(on) {
    if (singleAudio === on) return;
    singleAudio = on;
    for (const c of everyClip()) { c.polMute = undefined; applyElMute(c); }
    if (on) applyAudioPolicy();
  }
  // 再生速度を少し変えて、ずれ（秒。正なら遅れている）を詰める。
  //   速度を毎フレーム細かく変えると再生が乱れる端末があるので、段階（±6% / ±15%）で切り替え、十分に詰まるまでそのままにする
  //   iPhone・iPad は、速度を変えるたびに再生が引っかかりやすいので、変え始める幅を広くし（約 1 フレーム）、立て続けには変えない。
  //   再生を始めた直後だけは細かく合わせる（tight）
  const GENTLE_SYNC = IS_IOS;
  function nudgeRate(v, base, drift, tight) {
    const g = GENTLE_SYNC;
    const on1 = g && !tight ? 0.05 : 0.03, off = g ? 0.015 : 0.01, on2 = g ? 0.16 : 0.12, dn2 = g ? 0.07 : 0.05;
    const a = Math.abs(drift), sg = Math.sign(drift);
    let adj = v._adj || 0;
    if (a < off || (adj && Math.sign(adj) !== sg)) adj = 0;
    // 3 段目（+40%）：消音している動画が大きく遅れたときだけ（音が出ないので、速くしても音は乱れない。シークより軽い）
    if (sg > 0 && v.muted && (a > 0.4 || (adj === 3 && a > 0.2))) adj = 3;
    else if (a > on2) adj = sg * 2;
    else if (a > on1 && adj === 0) adj = sg;
    else if (Math.abs(adj) >= 2 && a < dn2) adj = sg;
    else if (Math.abs(adj) === 3) adj = sg * 2;
    v._adj = adj;
    const step = Math.abs(adj) === 3 ? 0.4 : Math.abs(adj) === 2 ? 0.15 : 0.06;
    const want = clamp(base * (adj === 0 ? 1 : 1 + Math.sign(adj) * step), 0.0625, 16);
    if (Math.abs(v.playbackRate - want) > 1e-4) {
      const now = performance.now();
      if (g && now - (v._rateAt || 0) < 400) return;
      v._rateAt = now;
      v.playbackRate = want;
      v._nRate = (v._nRate || 0) + 1;
    }
  }
  // 再生中の動画をシークするとき、シークにかかる時間のぶん先をねらう（終わった時に、また遅れていないように）。
  //   _seekLat：シークそのものにかかった時間、_seekBias：シークの後に実際に残ったずれから覚えた上乗せ
  const seekAhead = (v, rate) => clamp((v._seekLat != null ? v._seekLat : 0.12) + (v._seekBias || 0), 0, 1.2) * rate;
  // 書き出しに音声トラックを入れるか（全削除の設定、または全クリップの音声を削除済みなら入れない）
  function clipAudible(c) {
    return !c.muted && !c.sep && !c.reverse && c.hasAudio !== false && !trackSilent(c); // 逆再生のクリップ・音を分離したクリップは、音声を出さない
  }
  // クリップの音が入るか（ffmpeg のコマンドは、これで決める。読み上げの声は、コマンドには入らない）
  function clipsHaveAudio() {
    return !settings.noAudio && allClips().some((c) => c.ready && clipAudible(c));
  }
  // 完成動画に音声が入るか：クリップの音か、分離した音か、読み上げの声があれば入る
  function outputHasAudio() {
    return clipsHaveAudio() || sepInOutput() || sayInOutput();
  }
  // 素材の一覧の音声表示：音声on / 音声off / 音声none（音声トラックなし）
  function audioBadge(c) {
    const st = c.hasAudio === false ? 'none' : (c.muted || c.reverse || settings.noAudio) ? 'off' : 'on';
    const title = st === 'none' ? 'この動画には音声が入っていません'
      : st === 'off' ? (c.reverse && !c.muted ? '逆再生のクリップは、音声が出ません' : c.muted ? 'このクリップの音声はoffです' : '環境設定の「コンポジション設定」で完成動画の音声offが設定されています')
      : '音声が入ります';
    return el('span', { class: 'badge-audio ' + st, title }, '音声' + st);
  }
  // クリップごとの左右反転・上下反転
  function toggleFlip(c, key, anchor) {
    commit();
    c[key] = !c[key];
    toast(`${c.name}：${key === 'flipH' ? '左右反転' : '上下反転'}${c[key] ? 'オン' : 'オフ'}`, anchor);
    refreshAll();
    if (activeVideo) drawFrame(activeVideo);
  }
  // クリップごとの逆再生（後ろから前へ映す）。長さ・イン点・アウト点はそのまま。音声は出さない
  function toggleReverse(c, anchor) {
    if (blockedWhileRec()) return;
    if (c.still || c.gap) return;
    stop();
    commit();
    c.reverse = !c.reverse;
    if (!c.reverse) revRelease(c);
    resetSilent();
    updateClipGain(c);
    toast(`${c.name}：逆再生${c.reverse ? 'オン' + (c.hasAudio === false || c.muted ? '' : '（このクリップの音声は出ません）') : 'オフ'}`, anchor, c.reverse ? 2600 : 1800);
    if (state.mode === 'program') seekProgram(state.progT);
    refreshAll();
  }
  function flipCss(c) {
    if (!c.flipH && !c.flipV) return '';
    return `transform:scale(${c.flipH ? -1 : 1},${c.flipV ? -1 : 1});`;
  }
  function toggleClipAudio(c, anchor) {
    commit();
    c.muted = !c.muted;
    resetSilent();
    updateClipGain(c);
    toast(`${c.name}：${c.muted ? '音声off' : '音声on'}`, anchor);
    refreshAll();
  }

  /*
   * 素材の音声の on / off（1211s から、一緒に選んでいる素材は、まとめて）。変わるのは、このあと置くクリップ。置いてあるクリップは、そのまま
   *   静止画・音声ファイル・音声の入っていない動画には、切り替えがないので、飛ばす
   */
  const srcHasSwitch = (c) => !c.still && !c.snd && c.hasAudio !== false;
  function setSourcesAudio(list, on, anchor) {
    const l = list.filter(srcHasSwitch);
    if (!l.length) { toast('選んだ素材には、音声を切り替えられるものがありません', anchor); return; }
    commit();
    for (const c of l) { c.muted = !on; updateClipGain(c); }
    resetSilent();
    toast(`${l.length} 個の素材：音声${on ? 'on' : 'off'}${l.some((c) => sourceUses(c) > 0) ? '\n置いてあるクリップは、変わりません' : ''}`, anchor);
    refreshAll();
  }
  // 素材の ♪：一緒に選んでいる素材の ♪ を押したら、選んでいる全部を、押した素材の新しい状態にそろえる
  const audioPicks = (c) => { const l = pickedSources(); return l.length > 1 && l.includes(c) ? l.filter(srcHasSwitch) : [c]; };
  function toggleSourceAudio(c, anchor) {
    const l = audioPicks(c);
    if (l.length > 1) setSourcesAudio(l, c.muted, anchor); else toggleClipAudio(c, anchor);
  }
  // プロパティ：何個かの素材を一緒に選んでいるときの、音声の on / off
  function pickedAudioGroup() {
    const l = pickedSources();
    if (l.length < 2) return null;
    const t = l.filter(srcHasSwitch), on = t.filter((c) => !c.muted).length;
    return el('div', { class: 'group', id: 'srcAudioGroup' },
      el('div', { class: 'group-title' }, `選んだ ${l.length} 個の素材の音声`),
      t.length ? el('div', { class: 'row' },
        el('button', { class: 'btn small', id: 'srcAudioOn', disabled: on === t.length, onclick: (e) => setSourcesAudio(pickedSources(), true, e.currentTarget) }, '♪ まとめて on'),
        el('button', { class: 'btn small', id: 'srcAudioOff', disabled: !on, onclick: (e) => setSourcesAudio(pickedSources(), false, e.currentTarget) }, '♪ まとめて off')) : null,
      el('p', { class: 'note' }, t.length ? `いま、on ${on} 個・off ${t.length - on} 個${t.length < l.length ? `（ほかの ${l.length - t.length} 個は、静止画・音声ファイルか、音声の入っていない素材）` : ''}。このあとタイムラインに置くクリップの、はじめの on / off です。` : '選んだ素材は、静止画・音声ファイルか、音声の入っていない素材です。'));
  }

  // ====================================================================
  // シーク（ドラッグ中も画面を更新するため、前のシークが終わってから次を出す）
  // ====================================================================
  // 連続して currentTime を書き換えると、ブラウザは前のシークを中断し続けるため
  // マウスを離すまで映像が変わらない。シーク中に来た位置は保留し、
  // シークが完了（seeked）した時点で最新の位置へ次のシークを出す。
  // フレームの始まりの時刻ちょうどにシークすると、ブラウザが1つ前のフレームを出すことがある（MP4 で約3回に1回）。
  // 0.5ms だけ後ろへずらして、必ずその時刻のフレームを出す（書き出しの「t + 0.5ms 以前で最も新しいフレーム」と同じ）。
  const SEEK_NUDGE = 0.0005;
  const setVideoTime = (v, t) => { v.currentTime = v.isSeq ? t : t + SEEK_NUDGE; };
  function requestSeek(v, t) {
    v._seekTarget = t;
    if (!v.seeking) { v._seekIssued = t; setVideoTime(v, t); }
  }
  // 表示・編集用の現在位置（保留中のシーク先があればそれ）
  function vTime(v) {
    return v._seekTarget != null ? v._seekTarget : v.currentTime;
  }
  /*
   * 動画の下準備（iPhone・iPad）
   *   iPhone・iPad の Safari は、一度も再生していない動画の位置を動かすと（フレーム送り・スクラブ）、
   *   シークがいつまでも終わらないことがある。そうなると、絵が変わらず、そのあと再生を押しても「読み込み中」のまま進まない。
   *   読み込んだ直後に、消音のまま一瞬だけ再生して止めておく（再生できる状態まで読み込ませる）。
   *   消音・インライン再生は、画面に触れていなくても始められる。断られたとき（省電力モードなど）は、
   *   次に画面に触れたとき（primeAll）にもう一度試す。
   *   アドレスの最後に ?prime を付けると、ほかのブラウザでも同じ動きをする（テスト用）
   */
  const PRIME = IS_IOS || /[?&]prime\b/.test(location.search);
  // 再生が、いま使っている動画か（ソース表示：選んでいるクリップ。コンポジション表示：各トラックが映している動画と、小窓の元動画）
  const usedByPlayback = (v) => (state.mode === 'source' ? v === activeVideo : tracks.some((tr) => tr.video === v) || !!(pipClip && pipClip.pipVideo === v));
  function primeVideo(v) {
    if (!PRIME || !v || v.isSeq || v._primed || v._priming || !v.paused || !v.src) return;
    if (state.playing || state.pendingPlay || state.exporting) return; // 再生・書き出しの最中は触らない（再生すれば、それで下準備になる）
    if ((v._primeTries || 0) >= 4 || v.readyState < 1) return;
    v._primeTries = (v._primeTries || 0) + 1;
    v._priming = true;
    const want = vTime(v);
    const wasMuted = v.muted;
    v.muted = true;
    let p;
    try { p = v.play(); } catch (e) { p = Promise.reject(e); }
    let ended = false;
    // 片づけ：動画を止めて、消音を元に戻し、頼まれていた位置へ戻す。
    //   keep（再生が、この動画をもう使っている）：止めず、位置も動かさない（再生の側が、位置を決める）。消音だけ元に戻す
    //   moved でなければ、位置は動いていないので、シークしない
    const end = (keep, moved) => {
      ended = true;
      v._priming = false;
      v._primeCancel = null;
      const c = v._clip;
      if (!keep) v.pause();
      if (c && c.video === v) applyElMute(c); else v.muted = wasMuted;
      if (keep || !moved) return;
      // 再生した分だけ位置が進んでいるので、頼まれていた位置へ戻す（その間にフレーム送りされていたら、その位置へ）
      const t = v._seekTarget != null ? v._seekTarget : want;
      v._seekTarget = t;
      v._seekIssued = t;
      setVideoTime(v, t);
    };
    // 再生を始めるので、こちらから下準備をやめる（cancelPrimes）。断られたわけではないので、試した回数には数えない
    v._primeCancel = () => {
      v._primeTries--;
      end(false, v._seekTarget != null || v.currentTime !== want);
    };
    const settle = (ok) => {
      if (ok && !v._primed) { v._primed = true; diag.primes++; } // やめた後に「再生できた」と分かったときも、下準備は済み
      if (ended) return;
      // その間に再生が始まっていて、この動画を使っていたら、そのまま。使っていない動画（別のクリップなど）は、止めて元に戻す
      end(state.playing && usedByPlayback(v), true);
    };
    Promise.resolve(p).then(() => settle(true), () => settle(false));
  }
  // 進行中の下準備を、全部やめる（再生を始める直前に呼ぶ）。
  //   画面を押すと、まず primeAll が下準備を始める。その動画は「動いている」ので、そのままでは、
  //   再生ボタンが「停止」として働く・消音のまま再生が始まる・使わない動画が裏で動き続ける。
  //   止めて消音を元に戻してから、ふつうに再生を始める（再生すれば、それで下準備になる）
  function cancelPrimes() {
    if (!PRIME) return;
    for (const c of everyClip()) {
      if (c.video._primeCancel) c.video._primeCancel();
      if (c.pipVideo && c.pipVideo._primeCancel) c.pipVideo._primeCancel();
    }
  }
  function primeAll() {
    if (!PRIME) return;
    for (const c of allClips()) {
      if (c.seq || !c.ready) continue;
      primeVideo(c.video);
      if (c.pipVideo && settings.pip) primeVideo(c.pipVideo); // 小窓の元動画は、小窓を出しているときだけ
    }
  }
  if (PRIME) for (const ev of ['touchend', 'click', 'keydown']) document.addEventListener(ev, primeAll, true);
  /*
   * 終わらないシークの立て直し（描画ループから）
   *   シークが 2.5 秒たっても終わらないとき：下準備がまだなら下準備を、済んでいればシークを出し直す。
   *   立て直しは 1 回のシークにつき 3 回まで（重い動画の、本当に時間のかかるシークを、何度もやり直さない）
   */
  function seekWatch(now) {
    if (state.exporting) return;
    for (const c of everyClip()) {
      const v = c.video;
      if (c.seq || v._seekT0 == null) continue;
      if (!v.seeking) { v._seekT0 = null; continue; } // 終わった知らせを取りこぼした
      if (now - v._seekT0 < 2500 || now - (v._kickAt || 0) < 2500 || (v._kicks || 0) >= 3) continue;
      v._kickAt = now;
      v._kicks = (v._kicks || 0) + 1;
      diag.kicks++;
      if (PRIME && !v._primed && v.paused && !state.playing && !state.pendingPlay) primeVideo(v);
      else {
        const t = v._seekTarget != null ? v._seekTarget : v._seekIssued;
        if (t != null) { v._seekTarget = t; v._seekIssued = t; setVideoTime(v, t); }
      }
    }
  }
  /*
   * 再生中の絵の更新を、止めない（パソコン・Android の Chrome / Edge）
   *   動画は画面に出さず、絵だけをキャンバスに写している。Chrome は、画面に出ていない動画の絵を、
   *   キャンバスが取りに来たときに新しくするが、再生の開始とシークが重なったあと（最後まで再生してから、もう一度再生したとき
   *   など）に、動画は進んでいるのに絵が 0.25 秒新しくならないことがある（毎回、再生を始めて約 1 秒の所で、絵が止まって見える）。
   *   「次の絵が出たら知らせる」（requestVideoFrameCallback）を頼んでいる間は、Chrome が絵を毎回新しくするので、
   *   再生している間だけ、頼み続ける。止めたら、頼むのをやめる（止まっている動画の分まで、画面の更新を起こさない）。
   *   iPhone・iPad は、この現象が出ていないので、これまでどおり（動きを変えない）
   */
  // ====================================================================
  // コマ落ちの計測（再生中）
  //   再生中の動画が「新しい絵を出した」という知らせ（requestVideoFrameCallback）には、その絵の正確な時刻が付いている。
  //   続けて出た 2 枚の間に、出るはずだった絵が抜けていたら「コマ落ち」、
  //   次の絵が出るまでに時間がかかったら「引っかかり」（絵が止まった）として数える。
  //   ・コンポジション表示：完成動画のフレームで数える（落ちたコマ = 使うはずの絵が 1 度も出なかった、完成動画のフレーム）。
  //     元の動画が完成動画より細かいとき（60fps の素材を 30fps の完成動画で見る、速度を上げている、など）は、
  //     絵を間引いて映すのがふつうなので、完成動画の 0.75 フレームに満たない飛びは数えない
  //   ・ソース表示：元の動画のフレームで数える（60fps を超える素材は、1/60 秒を 1 コマと見なす）
  //   ・再生を始めた時・位置を動かした時の最初の 1 枚は数えない（そこから数え直す）。
  //     クリップの変わり目は続きとして数える（次のクリップの出だしが遅れたら、引っかかり）
  //   ・複数のトラックで同じフレームが落ちても、1 コマ。同じ時に止まっても、1 回
  //   ・知らせは、画面の書き換え 1 回につき 1 度だけ届く。60fps の素材では、知らせの間に動画が絵を 2 枚出すことがあり、
  //     そのとき知らせは 1 枚飛ぶが、絵そのものは画面に描けている。知らせに付いている「出した絵の枚数」（presentedFrames）が
  //     余分に増えていて、その間に画面を描いていれば、そのぶんは落ちたと数えない
  //   ・iPhone・iPad は、この知らせを使っていないので計測しない。PNG 連番・静止画も計測しない
  // ====================================================================
  const DROP_OK = !IS_IOS && typeof HTMLVideoElement !== 'undefined' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  const STALL_MS = 100; // これより長く絵が変わらなかったら「引っかかり」（フレームの間隔が長い素材では、その 2.5 倍）
  let dropGen = 0;      // 再生を始めた・位置を動かしたら進める（前の絵との続きとして数えない）
  const drop = { frames: 0, stalls: 0, maxStall: 0, fed: 0, events: 0, seen: new Set(), at: [], mode: 'program', stallEnd: -1e9, shown: '' };
  const dropTotal = { frames: 0, stalls: 0, fed: 0 }; // ページを開いてからの合計（録画の結果に使う）
  const dropLive = new Set(); // いま数えている動画
  let drawSeq = 0;            // 画面を描いた回数（loop が数える）
  let dropLoopAt = 0;         // 前に loop が回った時
  function dropStart() {
    dropGen++;
    drop.frames = drop.stalls = drop.maxStall = drop.fed = drop.events = 0;
    drop.seen.clear();
    drop.at = [];
    drop.mode = state.mode;
    drop.stallEnd = -1e9;
    drop.stallEv = null;
    dropLive.clear();
  }
  function dropCut() { dropGen++; dropLive.clear(); }
  // 前の絵（完成動画のフレーム n0。元の動画の時刻 end0 まで映る）と、今の絵（フレーム n1。時刻 start1 から映る）の間で、
  // 使うはずの絵が 1 度も出なかった、完成動画のフレームを返す。srcOf(k) = フレーム k が使う、元の動画の時刻（書き出しと同じ選び方）
  function dropBetween(n0, end0, n1, start1, srcOf) {
    const lost = [];
    for (let k = n0 + 1; k <= n1 && lost.length < 3000; k++) {
      const st = srcOf(k) + 0.0005;
      if (st >= end0 && st < start1) lost.push(k);
    }
    return lost;
  }
  // いま、その動画が映す番か（番なら、コンポジション表示では区間を返す。ソース表示では true）
  function dropTarget(v) {
    if (state.mode !== 'program') return v === activeVideo;
    const tr = tracks.find((t) => t.video === v && t.idx >= 0);
    const p = tr ? tr.pieces[tr.idx] : null;
    return p && nativePlay(p) && p.clip === v._clip ? p : false;
  }
  const dropLimit = (d, v) => Math.max(STALL_MS, (2500 * (d.end > d.start && d.start >= 0 ? d.end - d.start : d.dur || 0)) / Math.max(0.0625, v.playbackRate || 1));
  // 絵が止まった理由（止まっている最中の、その動画の様子から見分ける）
  //   hold：ほかのトラックより先に進んだので、止めて待たせた　seek：ほかのトラックに合わせ直すシーク
  //   paused：動画が止められた　wait：動画の処理（読み込み・デコード）が間に合わず、動画が自分で待った
  //   busy：画面の処理が詰まって、描けなかった　video：動画は動いているのに、絵が出てこなかった
  const DROP_WHY = { hold: 'ほかのトラックに合わせるために待った', seek: 'ほかのトラックに合わせ直した', paused: '動画が止められた', wait: '動画の処理が間に合わなかった', busy: '画面の処理が詰まった', video: '絵が出てこなかった' };
  let dropJank = { at: -1e9, ms: 0 }; // 画面の書き換え（loop）の間が大きく空いた、最後の時と長さ
  function dropWhy(d, v, now) {
    if (v._hold) return 'hold';
    if (v.seeking || v._seekTarget != null) return 'seek';
    if (v.paused) return 'paused';
    if (v.readyState < 3 || (v._waitAt || 0) > d.wall) return 'wait';
    if ((dropJank.at > d.wall && dropJank.ms > 80) || (dropLoopAt && now - dropLoopAt > 80)) return 'busy';
    return 'video';
  }
  const dropTrackId = (v) => { const tr = state.mode === 'program' ? tracks.find((t) => t.video === v) : null; return tr ? tr.id : ''; };
  function dropStall(d, v, now, gap) {
    if (!d.late) {
      d.late = true;
      const who = { id: dropTrackId(v), why: dropWhy(d, v, now) };
      // ほかのトラックと同じ時に止まったぶんは、まとめて 1 回（どのトラックかは、全部覚える）
      if (d.wall > drop.stallEnd + 50) {
        drop.stalls++; dropTotal.stalls++; drop.events++;
        const c = v._clip, src = drop.mode === 'source';
        const t = src ? Math.max(0, d.start) : state.progT;
        const f = src ? (c.frameTimes && c.frameTimes.length ? srcFrameAt(c, t) + 1 : 0) : Math.floor(t * settings.fps + 1e-6) + 1;
        drop.stallEv = { t, f, stall: true, ms: Math.round(gap), who: [who] };
        if (drop.at.length < 200) drop.at.push(drop.stallEv);
      } else if (drop.stallEv && !drop.stallEv.who.some((w) => w.id === who.id)) drop.stallEv.who.push(who);
      d.ev = drop.stallEv;
    }
    drop.stallEnd = Math.max(drop.stallEnd, now);
    if (d.ev && gap > d.ev.ms) d.ev.ms = Math.round(gap);
    if (gap > drop.maxStall) drop.maxStall = gap;
  }
  function dropLose(key, t, f, ev, id) {
    if (drop.seen.has(key) || drop.seen.size >= 200000) return ev;
    drop.seen.add(key);
    drop.frames++; dropTotal.frames++;
    if (ev) ev.n++;
    else {
      ev = { t, f, n: 1, id };
      drop.events++;
      if (drop.at.length < 200) drop.at.push(ev);
    }
    return ev;
  }
  // 動画が新しい絵を出した（now = 知らせが届いた時、mt = その絵の、元の動画の中の時刻、pf = 動画がこれまでに出した絵の枚数）
  function dropFeed(v, now, mt, pf) {
    const c = v._clip;
    const p = DROP_OK && c && state.playing && !v._priming && !document.hidden && mt >= 0 ? dropTarget(v) : false;
    if (!p) { if (v._dp) { v._dp = null; dropLive.delete(v); } return; }
    const piece = p === true ? null : p;
    // 位置を動かしている途中に届いた絵は、動かす前の位置のことがある：見ない（動かし終わって最初に出た絵から、続きを数える）
    if (v.seeking || v._seekTarget != null) return;
    if (piece && (mt < piece.srcStart - 0.0005 || mt >= piece.srcEnd - 0.0005)) return; // 区間の外の絵（位置を合わせている途中）
    const known = !!(c.frameTimes && c.frameTimes.length);
    let start = mt, end = mt + (v._minDt || 0);
    if (known) { const b = srcBounds(c), i = srcFrameAt(c, mt); start = b[i]; end = b[i + 1]; }
    const fps = settings.fps;
    const n = piece ? clamp(Math.floor((piece.outStart + (start - piece.srcStart) / piece.speed) * fps + 0.02), piece.f0, piece.f0 + piece.frames - 1) : 0;
    const d = v._dp;
    if (!d || d.gen !== dropGen || d.p !== piece) {
      // 最初の 1 枚：ここから数える
      v._dp = { gen: dropGen, p: piece, mt, start, end, n, dur: 0, wall: now, late: false, pf, seq: drawSeq };
      dropLive.add(v);
      drop.fed++; dropTotal.fed++;
      return;
    }
    if (!(mt > d.mt + 1e-6)) {
      // 同じ絵、または戻った（ほかのトラックに合わせ直した）。戻ったら、そこから数え直す
      if (mt < d.mt - 1e-6) Object.assign(d, { mt, start, end, n, wall: now, late: false, pf, seq: drawSeq });
      return;
    }
    drop.fed++; dropTotal.fed++;
    // フレームの時刻が分からない動画：絵の間隔のいちばん短いものを、1 フレームの長さと見なす
    if (!known) {
      const dt = mt - d.mt;
      if (d.mt >= 0 && dt > 0.002 && !(dt >= v._minDt)) { v._minDt = dt; end = mt + dt; }
    }
    // 引っかかり：次の絵が出るまでに、時間がかかった
    const gap = now - d.wall;
    if (gap > dropLimit(d, v)) dropStall(d, v, now, gap);
    // コマ落ち：前の絵と今の絵の間に、出なかった絵がある
    if (start > d.end + 0.0005 && (known || v._minDt)) {
      // 知らせは飛んだが、動画は絵を出していて、その間に画面も描いた枚数（落ちたと数えない）
      const shown = Math.max(0, Math.min(pf - d.pf - 1, drawSeq - d.seq)) || 0;
      const tid = dropTrackId(v);
      let ev = null;
      if (piece) {
        if (((start - d.end) / piece.speed) * fps >= 0.75) {
          for (const k of dropBetween(d.n, d.end, n, start, (k) => srcTimeInPiece(piece, k / fps)).slice(shown)) ev = dropLose(k, k / fps, k + 1, ev, tid);
        }
      } else {
        const sf = Math.min(60, known ? srcFps(c) || 60 : 1 / v._minDt);
        const m = Math.min(3000, Math.floor((start - d.end) * sf + 0.25));
        for (let j = shown; j < m; j++) {
          const t = d.end + j / sf;
          ev = dropLose(Math.round(t * 1000), t, known ? srcFrameAt(c, t) + 1 : 0, ev, tid);
        }
      }
    }
    Object.assign(d, { mt, start, end, n, wall: now, late: false, ev: null, pf, seq: drawSeq });
  }
  // 再生中に、次の区間（クリップの変わり目など）へ進んだ：続きとして数える
  function dropEnter(v, p) {
    const c = v._clip;
    if (!DROP_OK || !c || !state.playing) return;
    const known = !!(c.frameTimes && c.frameTimes.length);
    const b = known ? srcBounds(c) : null, i = known ? srcFrameAt(c, p.srcStart) : 0;
    const dur = known ? b[i + 1] - b[i] : v._minDt || 0;
    // 動画がもう区間の頭の絵を出していれば、その絵は映った。まだなら（シークが要る）、頭の絵から数える
    const shown = !v.seeking && v._seekTarget == null && Math.abs(v.currentTime - p.srcStart) < 0.02;
    const at = known ? b[i] : p.srcStart;
    v._dp = shown
      ? { gen: dropGen, p, mt: at, start: at, end: at + dur, n: p.f0, dur, wall: performance.now(), late: false }
      : { gen: dropGen, p, mt: -1, start: -1, end: p.srcStart, n: p.f0 - 1, dur, wall: performance.now(), late: false };
    dropLive.add(v);
  }
  // 絵が止まったままの動画がないか（次の絵が出るのを待たずに、止まっている間に数える）
  function dropWatch(now) {
    for (const v of dropLive) {
      const d = v._dp;
      if (!d || d.gen !== dropGen) { dropLive.delete(v); continue; }
      if (d.late || v.ended) continue;
      const p = dropTarget(v);
      if (!p || (p === true ? null : p) !== d.p) continue;
      // 区間（動画）の終わりまで行って、次へ進むのを待っているだけ
      if (v.currentTime >= (d.p ? d.p.srcEnd : v._clip.duration) - 0.05) continue;
      const gap = now - d.wall;
      if (gap > dropLimit(d, v)) dropStall(d, v, now, gap);
    }
  }
  function dropDetail() {
    const tail = 'PNG 連番・静止画は計測しません。';
    if (!drop.fed) return `再生中のコマ落ちを計測します。\n再生すると、絵が飛んだフレームの数（コマ落ち）と、絵が止まった回数（引っかかり）を数えて、ここに出します。\n${tail}`;
    const L = [];
    L.push(drop.frames ? `コマ落ち：${drop.frames} コマ（${drop.mode === 'source' ? '元の動画' : '完成動画'}のフレームで数えています）` : 'コマ落ち：なし');
    L.push(drop.stalls ? `引っかかり：${drop.stalls} 回（絵が ${STALL_MS / 1000} 秒以上止まった回数。最長 ${(drop.maxStall / 1000).toFixed(2)} 秒）` : '引っかかり：なし');
    if (drop.at.length) {
      // 1 か所ずつ：どこで・どのトラックが・なぜ
      const at = (a) => (a.f ? a.f + ' フレーム目' : fmt(a.t));
      const one = (a) => (a.stall
        ? `${at(a)}：止まり ${(a.ms / 1000).toFixed(2)} 秒（${a.who.map((w) => (w.id ? w.id + '：' : '') + DROP_WHY[w.why]).join('、')}）`
        : `${at(a)}：コマ落ち ${a.n} コマ${a.id ? `（${a.id}）` : ''}`);
      L.push('位置：');
      for (const a of drop.at.slice(0, 6)) L.push('　' + one(a));
      if (drop.events > 6) L.push(`　ほか ${drop.events - 6} か所`);
    }
    L.push(state.playing ? '再生中です（数は増えていきます）。' : `直前の再生の結果です。再生を始めるたびに数え直します。${tail}`);
    return L.join('\n');
  }
  const dropLampEl = $('#dropLamp');
  function renderDrop() {
    const key = `${drop.fed > 0}|${drop.frames}|${drop.stalls}|${Math.round(drop.maxStall / 10)}|${state.playing}|${drop.mode}`;
    if (key === drop.shown) return;
    drop.shown = key;
    const parts = [drop.frames ? String(drop.frames) : 'なし'];
    if (drop.stalls) parts.push(`引っかかり ${drop.stalls}`);
    dropLampEl.dataset.state = !drop.fed ? 'idle' : drop.frames || drop.stalls ? 'bad' : 'ok';
    $('#dropText').textContent = drop.fed ? parts.join('・') : '—';
    dropLampEl.title = dropDetail();
  }
  if (DROP_OK) {
    dropLampEl.hidden = false;
    dropLampEl.addEventListener('click', () => toast(dropDetail(), null, 7000));
    document.addEventListener('visibilitychange', dropCut); // 裏に回っている間は絵が出ない。戻ってきたら、そこから数え直す
  }
  // 録画の結果に添える、録画中のコマ落ち（since = 録画を始めた時の dropTotal の控え）
  function dropNote(since) {
    if (!DROP_OK || !since) return null;
    const f = dropTotal.frames - since.frames, s = dropTotal.stalls - since.stalls;
    if (!f && !s) return dropTotal.fed > since.fed ? '録画中のコマ落ち：なし' : null;
    const what = [f ? `コマ落ちが ${f} コマ` : '', s ? `引っかかり（絵が止まる）が ${s} 回` : ''].filter(Boolean).join('、');
    return `⚠ 録画中の再生で、${what}ありました。録画した動画にも、そのまま入っています。フレームを落とさずに残すには、「▶ 通常レンダリング」で書き出してください。`;
  }

  function keepFramesFresh(v) {
    if (IS_IOS || !v.requestVideoFrameCallback || !v.cancelVideoFrameCallback) return;
    v._vfOn = true; // 状態表示（?diag）の「枚/秒」も、この数え方を使う
    let id = 0;
    // 次の知らせを先に頼んでから、コマ落ちを数える（数える途中で失敗しても、知らせは途切れない）
    const cb = (now, md) => {
      v._vf = (v._vf || 0) + 1;
      id = v.paused ? 0 : v.requestVideoFrameCallback(cb);
      if (md) dropFeed(v, now, md.mediaTime, md.presentedFrames);
    };
    v.addEventListener('waiting', () => { v._waitAt = performance.now(); }); // 動画が、処理が間に合わずに自分で待った（引っかかりの理由に使う）
    v.addEventListener('play', () => { if (!id) id = v.requestVideoFrameCallback(cb); });
    v.addEventListener('pause', () => { if (id) { v.cancelVideoFrameCallback(id); id = 0; } });
  }
  function installSeekChain(v) {
    keepFramesFresh(v);
    v.addEventListener('playing', () => { v._primed = true; }, { once: true }); // 一度でも再生すれば、下準備は済み
    v.addEventListener('seeking', () => {
      if (v._seekT0 == null) v._seekT0 = performance.now();
      v._settleK = (v._settleK || 0) + 1;
      if (!v.paused) v._settle = true; // 再生中のシーク：新しい絵が届くまで、この動画は描かない（videoSteady）
    });
    v.addEventListener('seeked', () => {
      if (v._seekT0 != null) {
        const lat = Math.min(1.5, (performance.now() - v._seekT0) / 1000);
        v._seekLat = v._seekLat == null ? lat : v._seekLat * 0.6 + lat * 0.4;
        v._seekT0 = null;
      }
      v._kicks = 0;
      if (v._settle) {
        const k = v._settleK;
        const done = () => { if (v._settleK === k) v._settle = false; };
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(done);
        setTimeout(done, 300);
      }
      // すぐ次のシークを出すと、届いたフレームが描画される前に消えてしまうので、
      // 描画ループ（先に登録済みの rAF）で1回描いてから次へ進む
      requestAnimationFrame(() => {
        if (v.seeking) return;
        const t = v._seekTarget;
        // シーク中に新しい位置が来ていたら、そこへ進む（再生中に巻き戻さないよう、出した位置と比べる）
        if (t != null && t !== v._seekIssued) { v._seekIssued = t; setVideoTime(v, t); }
        else v._seekTarget = null;
      });
    });
  }

  // ====================================================================
  // 再生エンジン
  // ====================================================================
  let activeVideo = null;

  // 選んでいるもの：編集中のトラックのクリップか、素材（左の一覧）。ソース表示は、これを映す
  function selectedClip() { const c = clipById.get(state.selectedId); return c && (clips.includes(c) || bin.includes(c)) ? c : null; }

  function pauseAllExcept(v) {
    for (const c of everyClip()) if (c.video !== v && !c.video.paused) c.video.pause();
  }

  // 「チェック動画の録画」中か（録画中は再生・スクラブの操作がそのまま録画される）
  function liveRec() { return !!(state.exporting && !state.exporting.offline); }
  function blockedWhileRec() {
    if (!liveRec()) return false;
    toast('録画中は、再生・停止・スクラブだけ操作できます');
    return true;
  }
  function setMode(mode) {
    if (state.mode === mode) return;
    if (mode !== 'program' && blockedWhileRec()) return;
    stop();
    if (mode !== 'program' && tfTool.on) setTfTool(false, true); // 動きツールはコンポジション表示だけ
    if (mode !== 'program' && maskTool.on) setMaskTool(false, true);
    if (mode !== 'program' && textTool.on) setTextTool(false, true);
    state.mode = mode;
    syncTlFold();
    if (mode === 'program') {
      renderProgramTimeline(); // 目盛りの間隔は、タイムラインの幅で決める。隠れている間は幅がわからないので、出したときに描き直す
      seekProgram(state.progT);
    } else {
      const c = selectedClip();
      activeVideo = c ? c.video : null;
      pauseAllExcept(activeVideo);
    }
    renderAllTimes();
  }

  // ソース／コンポジションの切り替えを、画面に映す：スイッチは 2 か所（タイムラインの見出しと、動画ビューの上の段。上の段は、スマホ用の画面と、再生画面を広げたときだけ出る）にあり、いつも同じほうが選ばれる。
  // タイムラインは、表示しているほうだけを出す（見ていないほうは folded で隠す。パソコン用の画面では、隠しても場所は取るので、切り替えても高さが変わらない）
  function syncTlFold() {
    const src = state.mode !== 'program';
    for (const [id, on] of [['#modeSource', src], ['#modeProgram', !src], ['#tlModeSource', src], ['#tlModeProgram', !src]]) {
      $(id).classList.toggle('active', on);
      $(id).setAttribute('aria-pressed', String(on));
    }
    $('#tlSrcSec').classList.toggle('folded', !src);
    $('#tlProgSec').classList.toggle('folded', src);
    document.body.classList.toggle('view-program', !src); // 見出しの中のソース用・全体用の部品の出し分け／スマホ用の画面の、録画・レンダリングのボタン（style.css）
  }
  // 録画・レンダリングのボタンの置き場：パソコン用の画面は上のバー、スマホ用の画面はソース／コンポジションの段（ソース表示でも出す。押すと、コンポジションを録画・レンダリングする）
  function placeExportBtns() {
    const mobile = document.body.classList.contains('mobile');
    const host = mobile ? $('#mobileExport') : $('.export-actions');
    const btns = [$('#recBtn'), $('#exportFinish'), $('#renderBtn')];
    if (btns[0].parentElement === host) return;
    if (mobile) host.append(...btns); else host.prepend(...btns);
  }
  function play() {
    if (state.exporting && !state.exporting.running) return;
    setSrcWide(false);
    cancelPrimes();
    for (const c of everyClip()) if (c.denied) { c.denied = false; applyElMute(c); }
    if (silentFallback && everyClip().length !== silentClipCount) resetSilent();
    leadPauseRun = 0;
    stepQueued = 0;
    setStepHold(0);
    ensureAudio();
    dropStart(); // コマ落ちは、再生を始めるたびに数え直す
    if (state.mode === 'source') {
      const c = selectedClip();
      if (!c || !c.ready) {
        // 読み込みが終わる前に押されたら、終わりしだい再生する
        if (c) { state.pendingPlay = true; syncPlayBtn(); }
        return;
      }
      const v = c.video;
      if (vTime(v) >= c.duration - 0.05) requestSeek(v, 0);
      v.playbackRate = viewRate;
      activeVideo = v;
      pauseAllExcept(v);
      playEl(v);
      state.playing = true;
    } else {
      buildPieces();
      // 再生できる区間がどのトラックにもないとき：読み込み中のクリップがあれば、終わりしだい再生する。
      //   編集中のトラックが空でも、ほかのトラックにクリップがあれば再生する（空の C を選んだまま再生、など）
      if (!anyPieces()) {
        if (allClips().some((c) => !c.ready && !c.failed)) { state.pendingPlay = true; syncPlayBtn(); }
        else if (aclips.length) toast('映像のトラックが空なので、再生できません。\n動画・静止画か「＋ 空白」を置くと、その長さだけ、音も鳴ります', null, 4200);
        return;
      }
      if (cacheWanted()) {
        // キャッシュ再生：作り置きがなければ（編集して古くなっていれば）、先に作る。出来たら、再生を始める
        if (!cacheValid()) { buildCache().then((ok) => { if (ok && cacheWanted() && !state.playing) play(); }); return; }
        startCachePlay();
      } else {
        if (!inPlayRange(state.progT)) state.progT = playRange().a;
        state.playing = true;
        state.lastTick = 0;
        seekProgram(state.progT);
      }
    }
    state.playStartedAt = performance.now();
    if (DIAG) diagReset();
    syncPlayBtn();
  }
  function stop() {
    if (!inStep) stepQueued = 0;
    const wasCache = state.cachePlay;
    state.playing = false;
    state.pendingPlay = false;
    // キャッシュ再生を止めた：元の動画を、止めた位置（フレームの頭）へ合わせる
    if (wasCache) leaveCachePlay();
    // 再生の開始待ち（スマホなどで読み込みが遅いとき）の動画も含めて、必ず全部止める
    for (const c of everyClip()) {
      c.video.pause();
      c.video._hold = false;
      if (c.pipVideo) c.pipVideo.pause();
    }
    syncPlayBtn();
  }
  // 実際に動いている動画があるか（状態とずれていても、ボタンで止められるように）
  //   下準備で一瞬だけ動かしている動画は、数えない（数えると、再生ボタンの最初の 1 回が「停止」になって、再生が始まらない）
  const anyVideoPlaying = () => everyClip().some((c) => !c.video.paused && !c.video.ended && !c.video._priming);
  const isPlayingNow = () => state.playing || !!state.pendingPlay || anyVideoPlaying();
  // 再生ボタン：再生中（開始待ちも含む）は停止ボタンにする
  function syncPlayBtn() {
    const on = isPlayingNow();
    const b = $('#playBtn');
    if (b.classList.contains('playing') === on && b.dataset.synced) return;
    b.dataset.synced = '1';
    b.classList.toggle('playing', on);
    b.title = on ? '停止 (Space)' : '再生 (Space)';
    b.setAttribute('aria-label', on ? '停止' : '再生');
  }
  // 繰り返し再生：最後まで再生したら、先頭に戻って続ける（コンポジション表示は全体、ソース表示は選んでいるクリップの元動画）
  let loopOn = false;
  function setLoop(on, quiet) {
    loopOn = !!on;
    const b = $('#loopBtn');
    b.classList.toggle('on', loopOn);
    b.setAttribute('aria-pressed', String(loopOn));
    b.title = `繰り返し再生 (l)：${loopOn ? 'オン' : 'オフ'}。オンにすると、最後まで再生したあと、先頭に戻って再生を続けます`;
    try { localStorage.setItem('checkEditor.loop', loopOn ? '1' : '0'); } catch { /* 覚えられない環境 */ }
    if (!quiet) toast('繰り返し再生：' + (loopOn ? 'オン' : 'オフ'), b);
  }
  // スロー再生：見るときの速さを変える（再生中なら、止めずに、その場で変える）
  const rateName = (r) => (r === 1 ? 'ふつう' : `1/${Math.round(1 / r)}`);
  function setViewRate(r, quiet) {
    if (!VIEW_RATES.includes(r) || blockedWhileRec()) return;
    if (r !== 1) slowPick = r;
    if (r !== viewRate) {
      viewRate = r;
      sayStopAll(); sepStopAll(); // 次の回から、新しい速さで鳴らし直す
      if (r === 1) slowFree();
      if (state.playing) applyViewRate();
    }
    syncSlowBtn();
    if (!quiet) toast(r === 1 ? '再生の速さ：ふつう' : `スロー再生：${rateName(r)} の速さ`, $('#slowBtn'));
  }
  function applyViewRate() {
    const now = performance.now();
    dropCut();
    if (state.mode === 'source') { if (activeVideo) activeVideo.playbackRate = viewRate; return; }
    if (state.cachePlay) { if (pcache.video) pcache.video.playbackRate = viewRate; return; }
    syncStartAt = leadMovedAt = now;
    for (const tr of tracks) {
      const p = tr.video && tr.idx >= 0 ? tr.pieces[tr.idx] : null;
      if (!p) continue;
      const v = p.clip.video;
      tr.pace = null;
      if (nativePlay(p)) {
        v.playbackRate = rateOf(p);
        v._adj = 0; v._dr = null;
        if (v.paused && !v._hold) { // 下限より遅い区間だった：動画の再生に戻す
          const src = srcTimeInPiece(p, state.progT);
          if (Math.abs(vTime(v) - src) > 0.02) requestSeek(v, src);
          playEl(v);
        }
      } else {
        if (!v.paused) v.pause();
        v._hold = false;
        tr.holdWallStart = now - ((state.progT - p.outStart) * 1000) / viewRate;
      }
    }
  }
  function syncSlowBtn() {
    const b = $('#slowBtn'), on = viewRate !== 1;
    b.classList.toggle('on', on);
    b.textContent = on ? rateName(viewRate) : 'スロー';
    b.title = `スロー再生 (y)：${on ? rateName(viewRate) + ' の速さ' : 'オフ'}。押すと、再生の速さを選べます。見るときの速さだけを変えます（クリップの長さや、書き出す動画は変わりません）`;
    b.setAttribute('aria-label', 'スロー再生：' + (on ? rateName(viewRate) + ' の速さ' : 'オフ'));
    for (const x of document.querySelectorAll('#slowMenu [data-rate]')) { const me = +x.dataset.rate === viewRate; x.classList.toggle('on', me); x.setAttribute('aria-checked', String(me)); x.querySelector('.cm-icon').textContent = me ? '✓' : ''; }
  }
  // 最後まで来た：先頭から続ける（再生は止めない）
  function loopRestart() {
    dropCut();
    const a = playRange().a;
    state.progT = a;
    state.lastTick = 0;
    state.playStartedAt = performance.now();
    seekProgram(a);
  }
  function togglePlay() {
    if (state.exporting && state.exporting.offline) return;
    // 再生中・開始待ち・（状態とずれて）動画だけ動いているとき：どれも「停止」
    if (!isPlayingNow()) { play(); return; }
    stop();
    // 止めた位置を、いま映っているフレームの頭にそろえる
    if (state.mode === 'program') seekProgram(Math.floor(state.progT * settings.fps + 1e-6) / settings.fps);
  }

  /*
   * コンポジション表示の再生（トラックが複数あるとき）
   *   先導するトラック（lead）を1本決め、その動画の進み方で全体の時刻 progT を進める（1本のときと同じ動き）。
   *   ほかのトラックの動画は progT に合わせて再生し、ずれたら速さを少し変えて追いつかせる（大きくずれたらシーク）。
   *   表示しているトラックがどれも区間を持たない時刻は、時計で進める。
   */
  let leadTid = null;
  let leadMovedAt = 0;  // 先導する動画の時刻が最後に進んだ時（performance.now）
  let syncStartAt = 0;  // 再生を始めた時・位置を動かした時
  let leadCT = -1;
  let leadWas = null;   // 前の回に先導していた動画
  let leadPaused = false; // 先導する動画が（端末に）止められている
  // 小窓に出しているタイムライン（なければ null）
  const pipTrackId = () => (settings.pip && settings.pipTrack !== 'orig' && trackById(settings.pipTrack) ? settings.pipTrack : null);
  // 動画を動かすトラック：表示中、または小窓に出しているもの
  const trackRuns = (tr) => tr.visible || pipTrackId() === tr.id;
  function enterTrackPiece(tr, i, t, forceSeek) {
    const p = tr.pieces[i];
    if (!p) return;
    const prev = tr.video ? tr.pieces[tr.idx] : null;
    tr.idx = i;
    const v = p.clip.video;
    if (tr.video && tr.video !== v) tr.video.pause();
    tr.video = v;
    v._hold = false;
    const src = srcTimeInPiece(p, t);
    if (nativePlay(p)) {
      const contiguous = prev && !forceSeek && prev.clip === p.clip && nativePlay(prev) &&
        Math.abs(prev.srcEnd - p.srcStart) < EPS && v.currentTime >= p.srcStart - 0.05 && v.currentTime < p.srcStart + 0.35;
      // 止まっているときに位置を動かしたら、1 フレームに満たないずれでもシークする
      //   （60fps の 1 フレームは 0.0167 秒。0.02 秒まで見逃すと、コマ送りが 2 回に 1 回しか絵に出ない）
      if (!contiguous && Math.abs(vTime(v) - src) > (forceSeek && !state.playing ? 0.001 : 0.02)) requestSeek(v, src);
      v.playbackRate = rateOf(p);
      v._adj = 0;
      if (!forceSeek) dropEnter(v, p);
      if (state.playing && v.paused) playEl(v);
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(vTime(v) - src) > 0.001) requestSeek(v, src);
      tr.holdWallStart = performance.now() - ((t - p.outStart) * 1000) / viewRate;
    }
    // 次のクリップを先読みシーク
    const next = tr.pieces.slice(i + 1).find((q) => q.clip !== p.clip);
    if (next && next.clip.video.paused) {
      const ns = srcTimeInPiece(next, next.outStart);
      if (Math.abs(vTime(next.clip.video) - ns) > 0.02) requestSeek(next.clip.video, ns);
    }
  }
  /*
   * 逆再生の区間のプレビュー
   *   動画（video 要素）は、後ろ向きには再生できない。逆再生の区間は、時計で進めながら、その時刻のフレームを 1 枚ずつ出す。
   *   絵は、ファイルから直接デコードして作る（ClipJoinerOffline.openReverseSource：後ろから前へ、少し先のぶんまで作っておく）。
   *   それが使えないとき（PNG 連番、WebCodecs のないブラウザ、デコードできない形式、回転の情報がある動画）は、
   *   動画を 1 フレームずつその位置へ動かして映す（間に合わないフレームは飛ばす）。
   *   止まっているとき・コマ送り・スクラブは、ふつうのクリップと同じ（動画をその位置へ動かして映す）。
   */
  function revSource(c) {
    if (c.seq || c.revSrc === false) return null;
    if (!c.revSrc) {
      const O = window.ClipJoinerOffline;
      if (!O || !O.supported() || !O.openReverseSource || /[?&]norevcache\b/.test(location.search)) { c.revSrc = false; return null; }
      const h = c.revSrc = { src: null };
      O.openReverseSource(c.file, { maxW: 1920, maxH: 1080 }).then((s) => {
        if (c.revSrc !== h) { s.close(); return; }
        if (s.rotation) { s.close(); c.revSrc = false; return; } // 回転の情報がある動画：向きを直す処理は video 要素に任せる
        h.src = s;
        revPrewarmSoon(); // 使えるようになった：いまの位置のぶんを作り始める
      }, () => { if (c.revSrc === h) c.revSrc = false; });
    }
    return c.revSrc.src;
  }
  // 作っておいた絵を捨てる（逆再生をやめた・クリップを消した・再生位置が離れた）
  function revRelease(c, keep) {
    if (!c.revSrc) return;
    if (keep) { if (c.revSrc.src) c.revSrc.src.clear(); return; }
    if (c.revSrc.src) c.revSrc.src.close();
    c.revSrc = null;
  }
  // その動画が、いま逆再生の区間を映しているなら、その区間
  function revPieceOf(v) {
    const tr = tracks.find((t) => t.video === v && t.idx >= 0);
    const p = tr ? tr.pieces[tr.idx] : null;
    return p && p.rev && p.clip === v._clip ? p : null;
  }
  // 逆再生の区間の、いま出せる絵（[画像, 幅, 高さ]。なければ null → 動画そのものを描く）
  function revImage(v, p) {
    const c = v._clip, rs = c.revSrc && c.revSrc.src;
    if (!rs) return null;
    const src = state.playing ? srcTimeInPiece(p, state.progT) : vTime(v);
    const bmp = rs.peek(src, state.playing ? rs.W : 0) || (state.playing && v._revPiece === p ? rs.shown() : null); // まだ出来ていないフレームは、直前の絵のまま
    if (!bmp) return null;
    rs.show(bmp);
    v._revPiece = p;
    return [bmp, c.width || bmp.width, c.height || bmp.height, bmp._t];
  }
  // 再生中：逆再生の区間の、時刻 t のフレームを出す
  function revShow(tr, p, t) {
    const v = p.clip.video, src = srcTimeInPiece(p, t);
    const rs = revSource(p.clip);
    if (rs && !rs.error) { rs.want(src, p.speed * viewRate); return; } // 絵は revImage が出す（動画は動かさない）
    if (rs && rs.error) { revRelease(p.clip); p.clip.revSrc = false; } // 途中でデコードできなくなった：動画を動かす方式へ
    else if (p.clip.revSrc && !p.clip.seq) return; // 用意している途中：すぐ使えるようになる
    // 動画を 1 フレームずつ動かす。動かしている間は、直前の絵を重ねておく（ほかのトラックの絵を止めない）
    if (Math.abs(vTime(v) - src) > 0.001) { snapTrack(tr); requestSeek(v, src); }
  }
  // 再生中：動画の速さの下限より遅い区間（長く引き伸ばしたクリップの、スロー再生）。完成動画のフレームごとに、その絵へ動かす
  function slowShow(tr, p, t) {
    const v = p.clip.video, src = srcTimeInPiece(p, Math.max(p.outStart, Math.floor(t * settings.fps + 1e-6) / settings.fps));
    if (Math.abs(vTime(v) - src) > 0.001) { snapTrack(tr); requestSeek(v, src); }
  }
  // 先導するトラックが逆再生の区間に入った直後：最初の絵が出来ているか（出来ていなければ、時計を進めずに待つ。長くても 1.5 秒）
  function revReady(tr, p, now) {
    if (tr.revPiece !== p || tr.revGen !== dropGen) { tr.revPiece = p; tr.revGen = dropGen; tr.revSince = now; tr.revGo = false; } // dropGen：位置を動かすたびに変わる
    if (tr.revGo) return true;
    const c = p.clip;
    const rs = revSource(c);
    if ((!rs && (c.revSrc === false || c.seq)) || now - tr.revSince > 1500) { tr.revGo = true; return true; } // 動画を動かして映す方式・待ちきれない：進める
    if (rs) {
      const src = srcTimeInPiece(p, state.progT);
      rs.want(src);
      if (rs.peek(src) || rs.error) { tr.revGo = true; return true; }
    }
    return false;
  }
  // 逆再生の区間に近づいたら、先に絵を作り始める（入った瞬間に止まらないように）。離れたクリップの絵は捨てる
  function revPrewarm() {
    const near = new Set();
    if (state.mode === 'program' && !(state.exporting && state.exporting.offline)) {
      for (const tr of tracks) {
        if (!trackRuns(tr) || tr.idx < 0) continue;
        for (let i = tr.idx; i < tr.pieces.length && i <= tr.idx + 3; i++) {
          const q = tr.pieces[i];
          if (q.outStart > state.progT + 2) break;
          if (!q.rev) continue;
          near.add(q.clip);
          const rs = revSource(q.clip);
          if (rs) rs.want(srcTimeInPiece(q, Math.max(state.progT, q.outStart)));
          break;
        }
      }
    }
    for (const c of allClips()) if (c.revSrc && !near.has(c)) revRelease(c, true);
  }
  let revTimer = 0;
  function revPrewarmSoon() {
    if (state.playing) { revPrewarm(); return; }
    // 止まっているとき（スクラブ・コマ送りの最中）：位置が落ち着いてから
    clearTimeout(revTimer);
    revTimer = setTimeout(revPrewarm, 300);
  }
  function releaseTrack(tr) {
    if (tr.video && !tr.video.paused) tr.video.pause();
    tr.video = null;
    tr.idx = -1;
  }
  // どのトラックでも映していない動画を止める
  function pauseUnused() {
    const used = new Set(tracks.map((tr) => tr.video).filter(Boolean));
    for (const c of everyClip()) if (!used.has(c.video) && !c.video.paused) c.video.pause();
  }
  const runningTrack = (tr) => tr && tr.visible && tr.video && tr.idx >= 0 && tr.pieces[tr.idx];
  // 先導するトラック：いまの先導 → 音を出す動画のトラック → 編集中のトラック → 上に重なっているトラックの順
  //   音を出す動画のトラックを最初に選ぶ：音の出る動画は、速度の変更やシークで合わせると音が乱れる。
  //   iPhone・iPad では、音の出る動画は動き出しが遅く、再生中のシークにも時間がかかるので、追従させると追いつけない
  //   （シークを繰り返して、コマ落ちして見える）。音のない動画は、止めて待たせる・速度を変えるのが軽い
  //   早回しに処理が追いつけない区間（lagPiece）を映しているトラックは、先導にしない（lagging = true のときだけ、それも選ぶ：画面に映す動画を決めるため）
  function currentLead(lagging) {
    const ok = (tr) => runningTrack(tr) && (lagging || !lagPiece(tr.pieces[tr.idx]));
    const cur = trackById(leadTid);
    if (ok(cur)) return cur;
    const ov = audioOwnerVideo();
    if (ov) { const tr = tracks.find((t) => t.video === ov); if (ok(tr)) return tr; }
    if (ok(activeTrack())) return activeTrack();
    for (let k = stackOrder.length - 1; k >= 0; k--) { const tr = trackById(stackOrder[k]); if (ok(tr)) return tr; }
    return null;
  }
  // 早回しの区間を先導している動画が、実時間どおりに進んでいるかを見る（tickProgram から、毎回呼ぶ）。追いつけていなければ true
  //   動き出すまでの時間は数えない（動画ごとに違う）：動き出した時から数える。実時間より先へ進んだら、そこから数え直す
  function leadLagging(lead, p, v, now, moving) {
    if (IS_IOS || v.isSeq || p.speed * viewRate < FAST_LAG_SPEED || moving || v.paused) { lead.pace = null; return false; }
    const pc = lead.pace;
    if (!pc || pc.p !== p || pc.sync !== syncStartAt) { lead.pace = { p, sync: syncStartAt, wall: now, src: v.currentTime, run: false }; return false; }
    const lag = (now - pc.wall) / 1000 - (v.currentTime - pc.src) / (p.speed * viewRate);
    if (!pc.run) {
      if (v.currentTime !== pc.src) { pc.run = true; pc.wall = now; pc.src = v.currentTime; }
      return lag > FAST_LAG_START_SEC;
    }
    if (lag <= 0) { pc.wall = now; pc.src = v.currentTime; }
    return lag > FAST_LAG_SEC;
  }
  // 先導しないトラックを progT に合わせる
  function syncTrack(tr, t) {
    if (!trackRuns(tr)) { releaseTrack(tr); return; }
    const i = trackPieceAt(tr, t);
    if (i < 0) { releaseTrack(tr); return; }
    if (i !== tr.idx || !tr.video) { snapTrack(tr); enterTrackPiece(tr, i, t, !(tr.video && i === tr.idx + 1)); return; }
    const p = tr.pieces[i], v = p.clip.video;
    const src = srcTimeInPiece(p, t);
    if (!state.playing || !nativePlay(p)) {
      if (!v.paused) v.pause();
      if (state.playing && p.rev) revShow(tr, p, t);
      else if (state.playing && p.type === 'play') slowShow(tr, p, t);
      else if (Math.abs(vTime(v) - src) > 0.001) requestSeek(v, src);
      return;
    }
    const rate = rateOf(p);
    const now = performance.now();
    if (v._hold) {
      // 先に進みすぎたので止めて、先導が追いつくのを待っている。追いついたら（動き出すまでの時間のぶん手前で）再生に戻す
      const ahead = v.currentTime - src;
      if (!v.paused || v.seeking || v._seekTarget != null || ahead > 3 || ahead < -0.5) v._hold = false; // 状況が変わった：下のふつうの合わせ方へ
      else {
        if (ahead <= (v._resLead != null ? v._resLead : 0.06) * rate) {
          v._hold = false;
          v._adj = 0; v._dr = null;
          v.playbackRate = rate;
          v._resFrom = v.currentTime;
          playEl(v);
        }
        return;
      }
    }
    if (v.paused) {
      if (Math.abs(vTime(v) - src) > 0.03) { snapTrack(tr); requestSeek(v, src); }
      v.playbackRate = rate;
      v._adj = 0; v._dr = null;
      playEl(v);
      return;
    }
    if (v.seeking || v._seekTarget != null) return;
    const ct = v.currentTime;
    if (ct !== v._ct) { v._ct = ct; v._ctAt = now; }
    const leadMoving = now - leadMovedAt <= 150, selfMoving = now - (v._ctAt || 0) <= 150;
    const raw = src - ct;
    // 待たせた後に再生へ戻してから、動き出すまでにできたずれを覚えて、次はそのぶん手前で戻す
    if (v._resFrom != null && ct > v._resFrom + 0.1 * rate) {
      v._resLead = clamp((v._resLead != null ? v._resLead : 0.06) + (raw / rate) * 0.7, 0, 0.6);
      v._resFrom = null;
    }
    // 先に進みすぎたとき（動き出すのが先導より早かった、先導が読み込みで止まった、など）は、
    // 戻るシークや速度の変更はせず、この動画を止めて、先導が追いつくのを待つ（シークは絵が長く止まり、速度の変更はスマホで引っかかる）
    //   先導が端末に止められているときは、ここでは待たない（tickProgram が、ほかを消音にしてかけ直す）
    if (selfMoving && !leadPaused && raw < -Math.max((leadMoving ? 0.2 : 0.12) * rate, viewRate < 1 ? 0.03 : 0) && raw > -3 * rate) {
      v.pause();
      v._hold = true;
      v._adj = 0; v._dr = null;
      v._nHold = (v._nHold || 0) + 1;
      return;
    }
    // 再生を始めた直後・位置を動かした直後は、先導する動画とこの動画の両方が動き出すまで、ずれを直さない
    //   （動き出すまでの時間は動画ごとに違う。待たずに比べると、要らないシークや速度の変更をしてしまう）
    const sinceStart = now - syncStartAt;
    if (sinceStart < 1500 && (!leadMoving || !selfMoving)) return;
    // シークの後、動き出してから残っているずれを覚えて、次のシークでねらう先に足す
    if (v._calibFrom != null && ct > v._calibFrom + 0.1 * rate) {
      v._seekBias = clamp((v._seekBias || 0) + (raw / rate) * 0.7, -0.1, 1);
      v._calibFrom = null;
    }
    v._dr = v._dr == null ? raw : v._dr + (raw - v._dr) * 0.25; // 時刻の読みのばらつきをならす
    const drift = GENTLE_SYNC ? v._dr : raw;
    // 大きくずれたらシーク。ただし立て続けにはシークしない（シークのたびに絵が止まる。その間は速度で詰める）
    //   iPhone・iPad は、再生中のシークに 1 秒前後かかり、終わった時にはまた遅れている。よほど離れたときだけにする
    const seekAt = GENTLE_SYNC ? Math.max(1.2, rate * 0.5) : Math.max(0.35 * Math.max(viewRate, 0.3), rate * 0.25); // スローのときは、詰めるのにも時間がかかるので、早めにシークする
    if (Math.abs(raw) > seekAt && now - (v._syncSeekAt || 0) > (GENTLE_SYNC ? 4000 : 1500)) {
      snapTrack(tr);
      v._adj = 0; v._dr = null; v._syncSeekAt = now;
      const to = Math.min(src + seekAhead(v, rate), Math.max(src, p.srcEnd - 0.02));
      v._calibFrom = to;
      v._nSeek = (v._nSeek || 0) + 1;
      requestSeek(v, to);
    } else nudgeRate(v, rate, drift, sinceStart < 2500);
  }
  function afterTracksMoved() {
    state.pieceIdx = trackPieceAt(activeTrack(), state.progT);
    const lead = currentLead();
    leadTid = lead ? lead.id : null;
    const shown = lead || currentLead(true); // 先導がいなくても（早回しに追いつけない区間だけを映している）、画面に映す動画は決める
    activeVideo = shown ? shown.video : null;
    pauseUnused();
    if (!deferredPlays) applyAudioPolicy();
    revPrewarmSoon();
  }

  function tickProgram(now) {
    const dt = state.lastTick ? Math.min(0.1, (now - state.lastTick) / 1000) : 0;
    state.lastTick = now;
    const R = playRange(), end = R.b;
    const lead = currentLead();
    if (lead) {
      leadTid = lead.id;
      const p = lead.pieces[lead.idx];
      const v = p.clip.video;
      let done = false;
      if (nativePlay(p)) {
        // 追従していた動画が、再生の途中で先導になった（前の先導が終わった・早回しに追いつけず先導を外れた）：
        //   合わせるために変えていた速度を戻し、待たせていた（止めていた）なら再生に戻す
        //   （止めたままにすると、下の「端末に止められた」と取り違えて、音を 1 本に絞ってしまう）
        if (v !== leadWas) {
          if (leadWas && (v._hold || v._adj)) {
            const held = v._hold;
            v._hold = false; v._adj = 0; v._dr = null;
            v.playbackRate = rateOf(p);
            if (held && v.paused && !v.seeking && v._seekTarget == null) playEl(v);
          }
          leadWas = v;
        }
        if (v.currentTime !== leadCT) { leadCT = v.currentTime; leadMovedAt = now; diag.stalling = false; }
        else if (DIAG && leadMovedAt) {
          const st = now - Math.max(leadMovedAt, syncStartAt);
          if (st > diag.leadStall) diag.leadStall = st;
          if (st > 400 && !diag.stalling) { diag.stalling = true; diag.leadStalls++; }
        }
        leadPaused = v.paused;
        // 位置を動かしている途中（シーク中・シークの順番待ち）は、動画の時刻がまだ前の位置のことがある：その時刻では進めない・終わりとも見なさない
        //   （再生が終わった直後にもう一度再生を押すと、末尾へ合わせるシークがまだ終わっておらず、
        //     頭へのシークは順番待ちで、動画の時刻は末尾のまま。それを「最後まで再生した」と見て、すぐ止まっていた）
        const moving = v.seeking || (v._seekTarget != null && v._seekTarget !== v._seekIssued);
        if (!moving) {
          const t = p.outStart + (v.currentTime - p.srcStart) / p.speed;
          state.progT = clamp(t, p.outStart, p.outStart + p.outDur);
          if (v.currentTime >= p.srcEnd - 0.008 || v.ended) done = true;
        }
        // 早回しの区間：動画が実時間に追いつけていない。次の回から、この動画には時刻を決めさせない（時計で進めて、動画を合わせる）
        if (!done && leadLagging(lead, p, v, now, moving)) {
          p.clip.lagSpeed = Math.min(p.clip.lagSpeed != null ? p.clip.lagSpeed : Infinity, p.speed * viewRate);
          lead.pace = null;
          diag.lagged = (diag.lagged || 0) + 1;
        }
        // 再生中なのに止まっている：端末が止めた（音の出る動画を同時に再生できない端末など）。ほかを消音にして、かけ直す
        if (!done && v.paused && !v.seeking) {
          if (!lead.pausedSince) lead.pausedSince = now;
          else if (now - lead.pausedSince > 250) {
            lead.pausedSince = 0;
            if (!singleAudio && tracks.some((tr) => tr !== lead && tr.video && !tr.video.paused && !tr.video.muted)) setSingleAudio(true);
            else if (singleAudio && !v.muted && ++leadPauseRun >= 2) goSilent('止め'); // かけ直しても、また止められた
            diag.sysPause++;
            playEl(v);
          }
        } else lead.pausedSince = 0;
        // 音の出る先導が、再生を始めて（または最後に進んで）から 2 秒たっても進まない
        if (singleAudio && !silentFallback && !done && !v.paused && !v.seeking && !v.muted && now - Math.max(leadMovedAt, syncStartAt) > 2000) {
          goSilent('進まない');
          v.pause();
          playEl(v);
          leadMovedAt = now;
        }
      } else {
        // 静止・逆再生（と、動画の速さの下限より遅い区間）：時計で進める
        leadWas = v;
        leadMovedAt = now;
        leadPaused = false;
        // 逆再生：区間に入った直後は、最初の絵が出来るまで進めない（長くても 1.5 秒）。その後は、間に合わない絵は飛ばして、実時間どおりに進める
        if (p.rev && !revReady(lead, p, now)) lead.holdWallStart = now - ((state.progT - p.outStart) * 1000) / viewRate;
        // （区間に入った時刻は performance.now()、ここの now は画面の書き換えの時刻。入った直後は now の方が少し前のことがある：区間の頭より前へは戻さない）
        state.progT = Math.max(p.outStart, p.outStart + ((now - lead.holdWallStart) / 1000) * viewRate);
        if (state.progT >= p.outStart + p.outDur) done = true;
        else if (p.rev) revShow(lead, p, state.progT);
        else if (p.type === 'play') slowShow(lead, p, state.progT);
      }
      if (done && R.on && p.outStart + p.outDur >= end - 1e-6) state.progT = end; // ワークエリアの終わりが、区間の切れ目：次の区間（次のカットの絵）には入らない
      else if (done) {
        if (lead.idx + 1 < lead.pieces.length) enterTrackPiece(lead, lead.idx + 1, lead.pieces[lead.idx + 1].outStart, false);
        else { state.progT = Math.max(state.progT, lead.total); releaseTrack(lead); leadTid = null; }
      }
    } else {
      // 映しているトラックがない時刻（または、早回しに追いつけない区間だけを映している）：時計で進める
      leadWas = null;
      leadMovedAt = now;
      leadPaused = false;
      state.progT += dt * viewRate;
    }
    if (state.progT >= end - 1e-6) {
      const autoStop = liveRec() && $('#recAutoStop').checked; // 録画を「最後まで再生したら止める」にしているときは、繰り返さない
      if (loopOn && !autoStop && end - R.a > 2 / settings.fps) { loopRestart(); return; }
      state.progT = end;
      stop();
      if (R.on) seekProgram(end - 1 / settings.fps); // 範囲の最後のフレームで止める
      if (autoStop) finishExport();
    }
    for (const tr of tracks) if (tr.id !== leadTid) syncTrack(tr, state.progT);
    afterTracksMoved();
  }

  /*
   * キャッシュ再生
   *   タイムラインの再生は、動画（video 要素）を、その場で伸び縮みさせ・重ね合わせて映す。重い編集（大きな早回し、逆再生、
   *   何本も重ねる、大きい動画）では、処理が間に合わず、コマ落ちや引っかかりが出る。
   *   キャッシュ再生をオンにすると、再生の前に、タイムライン全体を 1 本の動画に作り置きして（通常レンダリングと同じ作り方。
   *   1 フレームずつ正確に作る）、再生では、その動画を映すだけにする。ふつうの速さの動画 1 本なので、軽い。
   *   ・作り置きに入るもの：重ねた絵（不透明度・マスク・変形・キーイング）、右上の倍率・フレーム番号・小窓、テキスト、音声
   *     （画面に出ているものと同じ）。鉛筆の書き込みは、作り置きの上に、いつもどおり重ねる
   *   ・編集の内容（cacheSig）が変わったら、作り置きは捨てる。次に再生するとき、作り直す
   *   ・止まっているとき・コマ送り・スクラブは、これまでどおり（元の動画から、その位置の絵を出す）
   *   ・作り置きは、メモリの中だけ（ページを閉じると消える）。長いタイムラインでは、画質を下げて 600MB ほどに収める
   *   ・チェック動画の録画の間は、使わない（録画は、音声を動画ごとに取り込んでいる）
   */
  const CACHE_MAX_BYTES = 600e6;
  const pcache = { rateHd: 20e6, rate4k: 40e6, on: false, video: null, url: '', sig: '', frames: 0, from: 0, dur: 0, bytes: 0, bitrate: 0, seconds: 0, building: false, checkAt: 0, builds: 0 };
  const cacheCan = () => !!(window.ClipJoinerOffline && window.ClipJoinerOffline.supported());
  // 作り置きの中身を決めるもの全部（編集の内容・コンポジション設定・表示の設定）。これが変わったら、作り置きは使えない
  function cacheSig() {
    buildPieces();
    return snapshot(false) + JSON.stringify([outputSize(), settings, playEnd(), allClips().map((c) => [c.id, !!c.ready, !!c.failed, c.hasAudio, !!c.frameTimes, isMovSeq(c) && c.seq.mov.premul])]);
  }
  // ワークエリアがあるときは、その範囲だけを作り置きする（from〜dur 秒）。範囲を狭めたときは、そのまま使える
  const cacheCovers = () => { const r = playRange(); return pcache.from <= r.a + EPS && pcache.dur >= r.b - EPS; };
  const cacheValid = () => !!pcache.video && cacheCovers() && pcache.sig === cacheSig();
  // いまの再生で、キャッシュを使うか
  const cacheWanted = () => pcache.on && state.mode === 'program' && cacheCan() && !state.exporting;
  function dropCache() {
    const v = pcache.video;
    if (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 手放せなくても続ける */ } }
    if (pcache.url) URL.revokeObjectURL(pcache.url);
    Object.assign(pcache, { video: null, url: '', sig: '', frames: 0, from: 0, dur: 0, bytes: 0 });
    syncCacheBtn();
  }
  function syncCacheBtn() {
    const b = $('#cacheBtn');
    if (!b) return;
    const ready = pcache.on && !!pcache.video && !pcache.stale;
    b.classList.toggle('on', pcache.on);
    b.classList.toggle('ready', ready);
    b.setAttribute('aria-pressed', pcache.on ? 'true' : 'false');
    b.disabled = !cacheCan();
    b.title = !cacheCan() ? 'キャッシュ再生：このブラウザでは使えません（パソコンの Chrome / Edge で使えます）'
      : !pcache.on ? 'キャッシュ再生 (r)：オフ。オンにすると、再生の前にタイムラインを一度キャッシュに取り込み、それを再生します（重い編集でも、コマ落ち・引っかかりが出にくくなります）'
        : ready ? `キャッシュ再生 (r)：オン（キャッシュ済み。${pcache.frames} フレーム・約 ${Math.max(1, Math.round(pcache.bytes / 1e6))}MB）。編集すると、次の再生で作り直します`
          : 'キャッシュ再生 (r)：オン。次の再生の前に、タイムラインをキャッシュに取り込みます';
  }
  function setCacheMode(on, quiet) {
    on = !!on && cacheCan();
    if (pcache.building) return; // 作っている最中は、切り替えない（「中止」でやめられる）
    if (pcache.on === on) { syncCacheBtn(); return; }
    if (!on && state.cachePlay) leaveCachePlay();
    pcache.on = on;
    pcache.stale = false;
    if (!on) dropCache();
    syncCacheBtn();
    if (!quiet) toast(on ? 'キャッシュ再生：オン（再生の前に、タイムラインをキャッシュに取り込みます）' : 'キャッシュ再生：オフ');
  }
  // 止まっている間：編集で作り置きが使えなくなったら、ボタンの「キャッシュ済み」を消す（作り置きも手放す）
  setInterval(() => {
    if (!pcache.on || !pcache.video || state.playing || state.exporting || pcache.building) return;
    if (pcache.sig !== cacheSig()) dropCache();
  }, 700);
  // キャッシュ用の書き出しの内容：画面に出ているものと同じ（テキストは、表示していれば必ず重ねる）
  function cacheJob(W, H, bitrate) {
    const job = programJob(W, H);
    job.bitrate = bitrate;
    job.drawOver = texts.length ? (g, t, w, h) => drawTexts(g, w, h, t) : undefined;
    return job;
  }
  // タイムラインを作り置きする。できたら true
  async function buildCache() {
    if (state.exporting || pcache.building) return false;
    buildPieces();
    if (!anyPieces()) return false;
    dropCache();
    applyOutputSize();
    const [W, H] = outputSize();
    const sig = cacheSig();
    const range = playRange(), dur = range.b - range.a;
    // 画質：選んでいる画質と、20 Mbps（4K 級は 40 Mbps）の高い方。長いタイムラインは、全体が 600MB ほどに収まるまで下げる
    const want = Math.max(+$('#bitrate').value || 8e6, W * H > 2560 * 1440 ? pcache.rate4k : pcache.rateHd);
    const bitrate = Math.round(clamp((CACHE_MAX_BYTES * 8) / Math.max(1, dur), 4e6, want));
    const controller = new AbortController();
    state.exporting = { offline: true, controller, running: false, cache: true };
    pcache.building = true;
    setExportBusy(true);
    renderVeil(true, 0, '準備中…', 'キャッシュ作成中');
    try {
      const res = await window.ClipJoinerOffline.render({ ...cacheJob(W, H, bitrate), range }, ({ ratio, text }) => renderVeil(true, ratio, rangeLabel(range) + text, 'キャッシュ作成中'), controller.signal);
      const url = URL.createObjectURL(res.blob);
      const v = document.createElement('video');
      v.preload = 'auto';
      v.playsInline = true;
      try {
        await new Promise((ok, ng) => {
          v.addEventListener('loadeddata', ok, { once: true });
          v.addEventListener('error', () => ng(new Error('作ったキャッシュを読み込めません')), { once: true });
          v.src = url;
        });
      } catch (e) { URL.revokeObjectURL(url); throw e; }
      if (controller.signal.aborted) { URL.revokeObjectURL(url); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }
      Object.assign(pcache, { video: v, url, sig, frames: res.frames, from: range.a, dur: range.a + res.frames / settings.fps, bytes: res.blob.size, bitrate, seconds: res.seconds, stale: false });
      pcache.builds++;
      cacheWatchFrames(v);
      return true;
    } catch (e) {
      if (e && e.name === 'AbortError') toast('キャッシュの作成を中止しました');
      else {
        console.error(e);
        setCacheMode(false, true);
        showMessage('キャッシュを作れませんでした: ' + ((e && e.message) || e) + '\nキャッシュ再生をオフにしました（ふつうの再生は使えます）。');
      }
      return false;
    } finally {
      state.exporting = null;
      pcache.building = false;
      setExportBusy(false);
      renderVeil(false);
      syncCacheBtn();
    }
  }
  // 作り置きの動画が出した絵で、コマ落ちを数える（作り置きのフレーム = 完成動画のフレーム）
  function cacheWatchFrames(v) {
    if (!DROP_OK) return;
    let id = 0;
    const cb = (now, md) => {
      id = v.paused || pcache.video !== v ? 0 : v.requestVideoFrameCallback(cb);
      if (md) cacheDropFeed(v, now, md.mediaTime, md.presentedFrames);
    };
    v.addEventListener('play', () => { if (!id && pcache.video === v) id = v.requestVideoFrameCallback(cb); });
    v.addEventListener('pause', () => { if (id) { v.cancelVideoFrameCallback(id); id = 0; } });
  }
  function cacheDropFeed(v, now, mt, pf) {
    if (!state.playing || !state.cachePlay || document.hidden || v.seeking || !(mt >= 0)) return;
    const fps = settings.fps, n = Math.floor((mt + pcache.from) * fps + 0.5);
    const d = v._dp;
    // 再生を始めた時・位置を動かした時の最初の 1 枚は、動き出すまでの待ちを含む：そこから数え直す（引っかかりと数えない）
    if (!d || d.gen !== dropGen) { v._dp = { gen: dropGen, n, wall: now, pf, seq: drawSeq, first: true }; drop.fed++; dropTotal.fed++; return; }
    if (n <= d.n) { if (n < d.n) Object.assign(d, { n, wall: now, pf, seq: drawSeq }); return; }
    drop.fed++; dropTotal.fed++;
    const gap = now - d.wall;
    if (!d.first && gap > Math.max(STALL_MS, 2500 / fps / viewRate)) {
      drop.stalls++; dropTotal.stalls++; drop.events++;
      if (drop.at.length < 200) drop.at.push({ t: d.n / fps, f: d.n + 1, stall: true, ms: Math.round(gap), who: [{ id: '', why: v.readyState < 3 || (dropJank.at > d.wall && dropJank.ms > 80) ? 'busy' : 'video' }] });
      if (gap > drop.maxStall) drop.maxStall = gap;
    }
    if (n > d.n + 1) {
      const shown = Math.max(0, Math.min(pf - d.pf - 1, drawSeq - d.seq)) || 0; // 知らせは飛んだが、絵は出ていたぶん
      let ev = null;
      for (let k = d.n + 1 + shown; k < n; k++) ev = dropLose(k, k / fps, k + 1, ev, '');
    }
    Object.assign(d, { n, wall: now, pf, seq: drawSeq, first: false });
  }
  // （作り置きの動画の 0 秒は、完成動画の pcache.from 秒）
  // 作り置きの動画の位置を、完成動画の時刻 t（フレームの頭）へ。フレームの境目ちょうどは、前後どちらの絵にもなりうるので、少し中へ入れる
  function cacheSeek(t) {
    const v = pcache.video, fps = settings.fps;
    const end = Math.min(playEnd(), pcache.dur);
    state.progT = clamp(Math.floor(clamp(t, 0, end) * fps + 1e-6) / fps, pcache.from, Math.max(pcache.from, end - 1 / fps));
    v.currentTime = state.progT - pcache.from + 0.25 / fps;
    state.pieceIdx = trackPieceAt(activeTrack(), state.progT);
    dropCut();
  }
  function startCachePlay() {
    const v = pcache.video;
    if (!inPlayRange(state.progT)) state.progT = playRange().a;
    // 映していた動画・小窓の動画は止める（位置はそのまま。止めたあと、いつもどおり合わせ直す）
    for (const c of everyClip()) { if (!c.video.paused) c.video.pause(); c.video._hold = false; if (c.pipVideo && !c.pipVideo.paused) c.pipVideo.pause(); }
    state.cachePlay = true;
    state.playing = true;
    state.lastTick = 0;
    pcache.checkAt = performance.now();
    v.playbackRate = viewRate;
    v.muted = false;
    cacheSeek(state.progT);
    const p = v.play();
    if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError' && state.cachePlay) { v.muted = true; v.play().catch(() => {}); } });
  }
  // キャッシュ再生をやめる。resume：再生中なら、同じ位置から、ふつうの再生で続ける（編集で、作り置きが使えなくなった）
  function leaveCachePlay(resume) {
    if (!state.cachePlay) return;
    state.cachePlay = false;
    if (pcache.video) pcache.video.pause();
    if (state.mode !== 'program') return;
    if (resume && state.playing) { state.lastTick = 0; dropStart(); }
    seekProgram(state.playing ? state.progT : Math.floor(state.progT * settings.fps + 1e-6) / settings.fps);
  }
  function tickCache(now) {
    const v = pcache.video, fps = settings.fps;
    // 再生中に編集した：作り置きは古い。ふつうの再生に切り替える
    if (now - pcache.checkAt > 500) {
      pcache.checkAt = now;
      if (pcache.sig !== cacheSig()) { pcache.stale = true; leaveCachePlay(true); syncCacheBtn(); return; }
    }
    const R = playRange(), end = Math.min(R.b, pcache.dur), vt = v.currentTime + pcache.from;
    if (!v.seeking) state.progT = clamp(vt, 0, end);
    if (!v.seeking && (v.ended || vt >= end - 0.002)) {
      if (loopOn && end - R.a > 2 / fps) { state.playStartedAt = now; cacheSeek(R.a); if (v.paused) v.play().catch(() => {}); return; }
      state.progT = R.on ? end - 1 / fps : end; // 範囲の終わり：最後のフレームで止める
      stop();
      return;
    }
    if (v.paused && !v.seeking) v.play().catch(() => {}); // 端末に止められた
    state.pieceIdx = trackPieceAt(activeTrack(), state.progT);
  }
  function drawCacheFrame() {
    const v = pcache.video;
    if (!v || v.seeking || v.readyState < 2) { if (anno.dirty) drawAnnotations(); return; } // 届くまで、前の絵のまま
    sctx.drawImage(v, 0, 0, screen.width, screen.height);
    drawAnnotations();
  }

  function seekProgram(t) {
    if (!inStep) stepQueued = 0;
    // キャッシュ再生の最中に位置を動かした：作り置きの動画を、その位置へ（元の動画は、止めたまま）
    if (state.cachePlay && state.playing && pcache.video) { cacheSeek(t); return; }
    buildPieces();
    // 止まっているときの位置は、必ず完成動画のフレームの境目（見えている絵 = 書き出されるフレーム）
    state.progT = clamp(snapOut(clamp(t, 0, totalDur)), 0, totalDur);
    leadTid = null;
    leadCT = -1;
    leadWas = null;
    syncStartAt = performance.now();
    dropCut();
    deferredPlays = [];
    for (const tr of tracks) {
      tr.snapAt = 0; // 位置を動かしたら、控えの絵は使わない
      if (tr.video) { const tv = tr.video; tv._dr = null; tv._calibFrom = null; tv._hold = false; tv._ct = tv.currentTime; tv._ctAt = 0; }
      const i = trackRuns(tr) ? trackPieceAt(tr, state.progT) : -1;
      if (i < 0) releaseTrack(tr);
      else enterTrackPiece(tr, i, state.progT, true);
    }
    const plays = deferredPlays;
    deferredPlays = null;
    afterTracksMoved(); // ここで、音を出す 1 本を決める
    for (const v of plays) tryPlay(v);
  }
  function seekSource(t) {
    if (!inStep) stepQueued = 0;
    const c = selectedClip();
    if (!c || !c.ready) return;
    requestSeek(c.video, clamp(t, 0, c.duration));
    activeVideo = c.video;
    dropCut();
  }

  // 現在の「ソース位置」と対象クリップ（I/O/K 用）
  function currentSourcePos() {
    if (state.mode === 'source') {
      const c = selectedClip();
      return c ? { clip: c, t: vTime(c.video) } : null;
    }
    const p = pieces[state.pieceIdx];
    if (!p) return null;
    return { clip: p.clip, t: srcTimeInPiece(p, state.progT) };
  }

  function step(dt) {
    if (state.exporting && state.exporting.offline) return;
    stop();
    if (state.mode === 'source') {
      const c = selectedClip();
      if (c) seekSource(vTime(c.video) + dt);
    } else {
      seekProgram(state.progT + dt);
      const p = pieces[state.pieceIdx];
      if (p && p.clip.id !== state.selectedId) { state.autoSel = state.selectedId = p.clip.id; state.selectedKeyId = null; state.selectedSeg = 0; refreshAll(); }
    }
  }

  /*
   * コマ送りは、1 コマずつ必ず画面に出す（溜めない）
   *   前のコマ送りの絵が画面に出るまで、次のコマ送りは受け付けない（溜めずに捨てる）。
   *   受け付けてしまうと、シークが終わる前に次の位置が来て、間のコマを飛ばして最新の位置へ進む（飛んで見える）。
   *   処理が詰まった後にまとめて届いたキーも、まとめては進まない（数コマが一気に進まない）。
   *   キーの押しっぱなし・ボタンの長押し・ホイールは、間に合わなかった分を捨てる。離した後に進み続けることもない。
   *   押し直した 1 回（tap）だけは、1 回分だけ覚えておき、前の絵が出た後に進む（素早い 2 度押しは 2 コマ）。
   *   覚えるのは最後の 1 回だけ。ほかの操作で位置を動かしたら忘れる。
   *   「画面に出た」＝シークが終わり、その絵を描画ループが描いた直後（stepDrawn）。次の画面更新までは待たない
   *   押し続け（キー・ボタン）：押してから HOLD_DELAY ミリ秒たつと、絵が出しだい次のコマへ進む（stepHold）。
   *     時計で一定間隔に進めると、絵が出るのを待つ分と噛み合わず、遅くなる（80 ミリ秒ごとの時計で、
   *     1 コマに 90 ミリ秒かかると、1 回おきにしか進まない）。速さの上限は 1 秒に 20 コマ（HOLD_MIN）。
   *     キーの押し続け：OS のキーの繰り返しが届き始めたら、同じ仕組みで進める（速さは OS の繰り返しの間隔に左右されない）。
   *     繰り返しが届いている間だけ続ける（keyStepHold）。キーを離した知らせが届かなくても（ほかのキーと重なったときなど）、
   *     繰り返しが途絶えれば止まる
   */
  const HOLD_DELAY = 300; // 押し続けて、繰り返しが始まるまで
  const HOLD_MIN = 40;    // 押し続けたときの、コマ送りの最短の間隔（画面更新の区切りに合わせると 50 ミリ秒 = 1 秒に 20 コマ）
  let stepBusy = false, stepBusyAt = 0, stepQueued = 0, inStep = false;
  let stepHold = 0, stepHoldTimer = null;
  // ボタン：押し続けて HOLD_DELAY たったら始める。dir = 0 でやめる
  function setStepHold(dir) {
    if (stepHoldTimer != null) { clearTimeout(stepHoldTimer); stepHoldTimer = null; }
    stepHold = 0;
    if (dir) stepHoldTimer = setTimeout(() => { stepHoldTimer = null; stepHold = dir; }, HOLD_DELAY);
  }
  // キー：OS の繰り返しが届くたびに呼ぶ。届かなくなって KEY_HOLD_LOST たったら、やめる
  const KEY_HOLD_LOST = 700;
  function keyStepHold(dir) {
    if (stepHoldTimer != null) clearTimeout(stepHoldTimer);
    stepHold = dir;
    stepHoldTimer = setTimeout(() => { stepHoldTimer = null; stepHold = 0; }, KEY_HOLD_LOST);
  }
  const STEP_WAIT_MAX = 2500; // これだけ待ってもシークが終わらないときは、受け付ける（固まったままにしない）
  function stepVideos() {
    if (state.mode === 'source') { const c = selectedClip(); return c ? [c.video] : []; }
    const vs = tracks.filter((tr) => trackRuns(tr) && tr.video).map((tr) => tr.video);
    if (settings.pip && pipClip && pipClip.pipVideo && !pipTrackId()) vs.push(pipClip.pipVideo); // 小窓の元動画も、絵が出るのを待つ
    return vs;
  }
  function stepGate() {
    if (stepBusy && performance.now() - stepBusyAt < STEP_WAIT_MAX) return false;
    stepBusy = true;
    stepBusyAt = performance.now();
    return true;
  }
  // 描画ループが絵を描いた直後に呼ぶ：シークが終わった絵を描いたなら、次のコマ送りを受け付ける
  //   覚えていた 1 回（押し直し）があれば、ここで進む。押し続けているときも、ここで次へ進む
  function stepDrawn(now) {
    if (stepBusy) {
      if (stepVideos().some((v) => !seekArrived(v) || v.readyState < 2)) return;
      stepBusy = false;
    }
    if (stepQueued) { const d = stepQueued; stepQueued = 0; stepFrame(d); }
    else if (stepHold && now - stepBusyAt >= HOLD_MIN) stepFrame(stepHold);
  }

  /*
   * フレーム送り（dir = +1 / -1）
   *   ソース表示：そのクリップの実際の次・前のフレームへ（動画はファイルのフレームの時刻、PNG 連番は1枚ずつ）。
   *              出力の fps とは関係なく、60fps の素材でも1フレームずつ、24fps でも止まらずに進む
   *   コンポジション表示  ：完成動画の1フレーム（出力の fps）ずつ。早送りの区間では元のフレームが飛ぶのが正しい動き
   */
  function stepFrame(dir, tap) {
    if (state.exporting && state.exporting.offline) return;
    if (!stepGate()) { if (tap) stepQueued = dir; return; }
    inStep = true;
    try {
      const fps = settings.fps;
      if (state.mode !== 'source') {
        // 出力のフレームの区切りにそろえてから進む（端数がたまって進まない・飛ぶのを防ぐ）
        const f = Math.round(state.progT * fps);
        step((f + dir) / fps - state.progT);
        return;
      }
      const c = selectedClip();
      if (!c || !c.ready) return;
      stop();
      const t = vTime(c.video);
      const b = srcBounds(c);
      const target = b[clamp(srcFrameAt(c, t) + dir, 0, b.length - 2)];
      seekSource(target);
    } finally { inStep = false; }
  }

  /*
   * 再生の状態表示（アドレスの最後に ?diag を付けて開いたときだけ）
   *   手元で再現できない端末（iPhone など）で、どこで引っかかっているかを見るためのもの。
   *   描画：画面を描き直した回数と、いちばん長く空いた間隔。合成：1 回の重ね描きにかかった時間
   *   控え：追従するトラックを控えの絵で描いた回数。待ち：絵が届かず描き直さなかった回数。止め：端末に動画を止められた回数
   *   トラックごと：動画が実際に出した枚数（枚/秒）、先導とのずれ、再生速度、速度を変えた回数、シークした回数
   */
  const DIAG = /[?&]diag\b/.test(location.search);
  const APP_NAME = 'MotionCheck Video';
  const BUILD = '1211y'; // どの版を開いているかを見分けるための番号（環境設定の「このツールについて」にも出す）
  const BUILD_DATE = '2026-12-31 12:30:25'; // 作った日時（日本時間）。BUILD を上げるときに、一緒に直す
  { const b = document.getElementById('buildId'); if (b) b.textContent = BUILD; }
  // 公開用と開発用のサイト：同じファイルを 2 つのサイトに出している（main → 開発用、release → 公開用。README の「公開」）。
  // 開発用のサイトで開いているときだけ、上のバーに「開発版」の目印を出す（版ごとの確認用のアドレス 〜-preview-check.… も開発用として扱う）
  const DEV_HOST = 'preview-check.kouitimizuno.workers.dev';
  const IS_DEV_SITE = location.protocol === 'https:' && (location.hostname === DEV_HOST || location.hostname.endsWith('-' + DEV_HOST));
  if (IS_DEV_SITE) {
    document.body.classList.add('dev-site');
    const d = document.getElementById('devBadge'); if (d) d.hidden = false;
    document.title = '【開発版】' + document.title;
  }
  { const b = document.getElementById('buildDate'); if (b) b.textContent = BUILD_DATE; }
  // 最近のエラーの控え（「このツールについて」の「環境の情報をコピー」に入れる。どこにも送らない）
  const errLog = [];
  function logErr(m) { errLog.push(`${new Date().toLocaleTimeString('ja-JP')} ${String(m).slice(0, 300)}`); if (errLog.length > 20) errLog.shift(); }
  window.addEventListener('error', (e) => logErr((e.message || 'error') + (e.filename ? `（${e.filename.split('/').pop()}:${e.lineno}）` : '')));
  window.addEventListener('unhandledrejection', (e) => logErr('Promise: ' + ((e.reason && e.reason.message) || e.reason)));
  function diagReset() {
    diag.held = diag.frozen = diag.sysPause = 0;
    diag.errs = {};
    diag.leadStall = diag.leadStalls = 0; diag.stalling = false;
    for (const c of everyClip()) if (!c.seq) c.video._nRate = c.video._nSeek = c.video._nHold = c.video._nPause = c.video._nWait = 0;
  }
  function diagTick(now, drew) {
    if (!diag.el) {
      diag.el = el('pre', { id: 'diagBox', style: 'position:fixed;left:0;bottom:0;z-index:99999;margin:0;padding:4px 6px;font:10px/1.35 ui-monospace,Menlo,monospace;color:#fff;background:rgba(0,0,0,.82);pointer-events:none;white-space:pre;max-width:100vw;overflow:hidden' });
      document.body.appendChild(diag.el);
      diag.t0 = diag.last = now;
    }
    diag.frames++;
    if (drew) diag.draws++;
    diag.maxGap = Math.max(diag.maxGap, now - diag.last);
    diag.last = now;
    for (const tr of tracks) {
      const v = tr.video;
      if (v && !v.isSeq && !v._vfOn && v.requestVideoFrameCallback) {
        v._vfOn = true;
        const cb = () => { v._vf = (v._vf || 0) + 1; v.requestVideoFrameCallback(cb); };
        v.requestVideoFrameCallback(cb);
      }
      if (v && !v.isSeq && !v._evOn) {
        v._evOn = true;
        v.addEventListener('pause', () => { if (state.playing && !v._hold) v._nPause = (v._nPause || 0) + 1; });
        v.addEventListener('waiting', () => { if (state.playing) v._nWait = (v._nWait || 0) + 1; });
        v.addEventListener('stalled', () => { if (state.playing) v._nWait = (v._nWait || 0) + 1; });
      }
    }
    const span = now - diag.t0;
    if (span < 500) return;
    const errs = Object.entries(diag.errs).map(([k, n]) => `${k.replace(/Error$/, '')}${n}`).join(' ') || 'なし';
    const lines = [`diag ${BUILD} iOS=${IS_IOS ? 1 : 0} 音1本=${singleAudio ? 1 : 0} 画面${screen.width}x${screen.height} dpr${window.devicePixelRatio} ${settings.fps}fps ${state.playing ? '再生中' : '停止'}`];
    lines.push(`画面更新${Math.round((diag.frames * 1000) / span)}回/秒 最長${Math.round(diag.maxGap)}ms 描画${Math.round((diag.draws * 1000) / span)}回/秒 平均${(diag.drawMs / Math.max(1, diag.draws)).toFixed(1)}ms 最長${diag.drawMax.toFixed(0)}ms`);
    lines.push(`控え${diag.held} 待ち${diag.frozen} 止め${diag.sysPause} 先導の止まり${diag.leadStalls}回 最長${Math.round(diag.leadStall)}ms 断り:${errs} 音:${audioCtx ? audioCtx.state : 'なし'}${diag.silent ? ' 消音に切替(' + diag.silent + ')' : ''}`);
    lines.push(`位置${state.progT.toFixed(2)}秒 再生開始から${state.playing ? ((now - (state.playStartedAt || now)) / 1000).toFixed(1) : '-'}秒 編集中${activeTid} クリップ${allClips().length} 下準備${PRIME ? diag.primes : '-'} 立て直し${diag.kicks} 裏デコーダー${bg.decoders} 裏動画${bg.videos} 譲り${bg.parks} 解放${bg.releases}`);
    for (const tr of tracks) {
      const v = tr.video;
      if (!v || tr.idx < 0) continue;
      const p = tr.pieces[tr.idx];
      const lead = tr.id === leadTid;
      let t = `${tr.id} ${lead ? '先導' : '追従'} ${v.muted ? '消音' : '音'} rs${v.readyState}${v._hold ? ' 待機' : v.paused ? ' 停止' : ''}${v.seeking ? ` シーク中${v._seekT0 != null ? Math.round(now - v._seekT0) + 'ms' : ''}` : ''}${PRIME ? (v._primed ? ' 準備済' : v._priming ? ' 準備中' : ' 準備前') : ''} ns${v.networkState}`;
      if (!v.isSeq) {
        if (v._vfOn) { t += ` ${(((v._vf || 0) - (v._vfLast || 0)) * 1000 / span).toFixed(1)}枚/秒`; v._vfLast = v._vf || 0; }
        const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
        if (q) t += ` 落${q.droppedVideoFrames}/${q.totalVideoFrames}`;
        if (!lead && p && p.type === 'play') t += ` ずれ${Math.round((srcTimeInPiece(p, state.progT) - v.currentTime) * 1000)}ms`;
        t += ` 速度${v.playbackRate.toFixed(2)} 変更${v._nRate || 0} シーク${v._nSeek || 0} 待機${v._nHold || 0} 止${v._nPause || 0} 待${v._nWait || 0}`;
        let ahead = 0;
        try { for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.05 && v.buffered.end(i) > v.currentTime) ahead = v.buffered.end(i) - v.currentTime; } catch (e) { /* ignore */ }
        const c = v._clip;
        const mbps = c && c.file && c.duration ? (c.file.size * 8) / c.duration / 1e6 : 0;
        t += `\n  ${v.videoWidth}x${v.videoHeight} ${c ? srcFps(c) : '?'}fps ${mbps.toFixed(0)}Mbps 先読み${ahead.toFixed(1)}秒 位置${v.currentTime.toFixed(2)} 音声${c && c.hasAudio === false ? 'なし' : c && c.muted ? 'off' : 'あり'}${v.error ? ' エラー' + v.error.code : ''}`;
      }
      lines.push(t);
    }
    diag.el.textContent = lines.join('\n');
    diag.t0 = now; diag.frames = 0; diag.draws = 0; diag.maxGap = 0; diag.drawMs = 0; diag.drawMax = 0;
  }

  let drawAcc = 0, lastLoopAt = 0;
  // メインループ
  function loop(now) {
    seekWatch(now);
    applyAudioPolicy();
    sayTick();
    sepTick();
    drawSeq++;
    if (window.PersonMask) window.PersonMask.still = !state.playing && !state.exporting; // 止まっている間は、人物マスクの絵を使い回す
    if (DROP_OK) {
      if (dropLoopAt && now - dropLoopAt > 80) dropJank = { at: now, ms: now - dropLoopAt };
      dropLoopAt = now;
      if (state.playing) dropWatch(now);
      renderDrop();
    }
    if (state.mode === 'program') {
      if (state.playing) { if (state.cachePlay) tickCache(now); else tickProgram(now); }
      updatePip();
      // スマホ・タブレット：再生中の描き直しは、完成動画のフレームレートまでにする
      //   （60fps の素材を 30fps の完成動画で見るとき、画面を 1 秒に 60 回描き直しても、見える絵は書き出しと違うだけで負担が倍になる）
      let draw = true;
      if (IS_MOBILE && state.playing) {
        const period = 1000 / settings.fps;
        drawAcc += Math.min(100, now - (lastLoopAt || now));
        if (drawAcc < period - 2) draw = false;
        else drawAcc = Math.min(drawAcc - period, period);
      } else drawAcc = 0;
      lastLoopAt = now;
      if (!draw) { drawSeq--; if (DIAG) diagTick(now, false); }
      else if (DIAG) {
        const t0 = performance.now();
        if (state.cachePlay) drawCacheFrame(); else drawComposite();
        const d = performance.now() - t0;
        diag.drawMs += d; diag.drawMax = Math.max(diag.drawMax, d);
        diagTick(now, true);
      } else if (state.cachePlay) drawCacheFrame();
      else drawComposite();
    } else {
      const c = selectedClip();
      activeVideo = c ? c.video : null;
      // 再生が終わったら止める。開始直後（動き出すまで）は「止まっている」と見なさない
      if (state.playing && c && c.video.ended && loopOn) {
        // 繰り返し再生：元動画の先頭から続ける
        dropCut();
        state.playStartedAt = performance.now();
        requestSeek(c.video, 0);
        playEl(c.video);
      } else if (state.playing && c && (c.video.ended || (c.video.paused && performance.now() - (state.playStartedAt || 0) > 1000))) stop();
      if (pipClip) updatePip();
      drawFrame(activeVideo);
    }
    stepDrawn(now);
    memTick();
    renderPlayheads();
    syncPlayBtn();
    mc3dLinkTick();
    if (tfTool.on) {
      const tg = tfToolTarget();
      const sig = tg ? `${tg.clip.id}|${tg.t.toFixed(4)}|${tfVersion}|${overlay.width}x${overlay.height}` : '';
      if (sig !== tfTool.sig) { tfTool.sig = sig; drawOverlay(); }
    }
    if (maskTool.on) maskTick();
    if (textTool.on || textTool.sig) {
      const sig = textTool.on ? `${textTool.selId}|${textTool.ver}|${state.mode === 'program' ? textTime().toFixed(4) : ''}|${overlay.width}x${overlay.height}` : '';
      if (sig !== textTool.sig) { textTool.sig = sig; drawOverlay(); }
    }
    renderTfPanel(false);
    renderOpPanel(false);
    renderVolPanel(false);
    updateStageStatus(now);
    if (state.exporting && state.exporting.running) updateExportProgress();
    if (mic.stream) updateMicMeters();
    requestAnimationFrame(loop);
  }

  // ====================================================================
  // Undo / Redo
  // ====================================================================
  const undoStack = [], redoStack = [];
  // withBin = false：タイムラインの中身だけ（キャッシュ再生の作り置きが、まだ使えるかを見るとき。素材の一覧を変えても、作り直さない）
  function snapshot(withBin = true) {
    return JSON.stringify({
      work: withBin && workArea ? workArea : undefined, bin: withBin ? bin.map((c) => ({ id: c.id, in: c.in, out: c.out, muted: c.muted, volume: c.volume, hold: c.still ? c.holdEnd : undefined, tags: c.tags && c.tags.length ? c.tags.slice() : undefined })) : undefined,
      active: activeTid,
      stack: stackOrder.slice(),
      marks: tlMarks.length ? tlMarks : undefined, texts: texts.map((x) => ({ ...x })), textVisible: textTool.visible, say: { ...sayOpt },
      aclips: aclips.length ? aclips.map((a) => ({ ...a })) : undefined, atracks: atracks.length > 1 || atrackKeep || !atracks[0].on || atracks[0].id !== 1 ? { list: atracks.map((t) => ({ ...t })), keep: atrackKeep } : undefined, // 分離した音（ないときは、これまでと同じ中身にする）
      tracks: tracks.map((tr) => ({ id: tr.id, order: tr.clips.map((c) => c.id), visible: tr.visible, opacity: tr.opacity, muted: tr.muted })),
      clips: allClips().map((c) => ({
        id: c.id, in: c.in, out: c.out, startSpeed: c.startSpeed, holdStart: c.holdStart, holdEnd: c.holdEnd,
        muted: c.muted, volume: c.volume, flipH: !!c.flipH, flipV: !!c.flipV, reverse: !!c.reverse, keys: c.keys.map((k) => ({ ...k })),
        tf: { ...c.tf }, tfKeys: c.tfKeys.map((k) => ({ ...k })), op: c.op !== 1 ? c.op : undefined, opKeys: c.opKeys.length ? c.opKeys.map((k) => ({ ...k })) : undefined, key: { ...c.key }, sep: c.sep || undefined, pm: c.pm ? { ...c.pm } : undefined, mask: c.mask || undefined, marks: c.marks.length ? c.marks : undefined,
      })),
    });
  }
  function restore(snap) {
    const s = JSON.parse(snap);
    bin = (s.bin || []).map((d) => {
      const c = clipById.get(d.id);
      if (c) { Object.assign(c, { in: d.in, out: d.out, muted: d.muted, volume: d.volume }); if (c.still && d.hold != null) c.holdEnd = d.hold; c.tags = Array.isArray(d.tags) ? d.tags : []; updateClipGain(c); }
      return c;
    }).filter(Boolean);
    for (const d of s.clips) {
      const c = clipById.get(d.id);
      if (!c) continue;
      Object.assign(c, { in: d.in, out: d.out, startSpeed: d.startSpeed, holdStart: d.holdStart, holdEnd: d.holdEnd, muted: d.muted, volume: d.volume, flipH: !!d.flipH, flipV: !!d.flipV, reverse: !!d.reverse, keys: d.keys });
      c.tf = d.tf ? { ...d.tf } : tfDefault();
      c.key = d.key ? { ...d.key } : keyDefault();
      c.pm = d.pm ? { ...d.pm } : null;
      c.mask = d.mask || null;
      c.tfKeys = d.tfKeys || [];
      c.marks = d.marks || [];
      c.op = d.op == null ? 1 : d.op;
      c.opKeys = d.opKeys || [];
      c.sep = d.sep || null;
      updateClipGain(c);
    }
    aclips = (s.aclips || []).map((a) => ({ ...a }));
    atracks = s.atracks ? s.atracks.list : [{ id: 1, on: true }];
    atrackKeep = !!s.atracks && s.atracks.keep;
    if (!selAclip()) state.selAudio = null;
    sepStopAll();
    setTrackList(s.tracks.map((d) => d.id));
    for (const d of s.tracks) {
      const tr = trackById(d.id);
      Object.assign(tr, { visible: d.visible, opacity: d.opacity, muted: d.muted });
      tr.clips = d.order.map((id) => clipById.get(id)).filter(Boolean);
      for (const c of tr.clips) { c.track = tr.id; updateClipGain(c); }
    }
    stackOrder = s.stack.slice();
    activeTid = s.active;
    tlMarks = s.marks || [];
    workArea = s.work || null;
    texts = (s.texts || []).map((x) => ({ ...x }));
    textTool.visible = s.textVisible !== false;
    if (s.say) Object.assign(sayOpt, s.say);
    if (!selectedText()) { voiceStop(true); textTool.selId = null; }
    textTool.ver++;
    renderTextPanel(true);
    clips = activeTrack().clips;
    if (!selectedClip()) state.selectedId = state.autoSel = clips[0] ? clips[0].id : bin[0] ? bin[0].id : null;
    opVersion++;
    tfVersion++;
    refreshAll();
  }
  /** 変更の直前に呼ぶ */
  function commit() {
    markProjectDirty();
    undoStack.push(snapshot());
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
  }
  function undo() {
    if (!undoStack.length) return;
    const ink = topOf(anno.actions), back = ink && ink.placed && onTimeline(ink.placed) && topOf(undoStack) === ink.before; // 書き込みを静止画として置いた操作：画面の書き込みも戻す
    redoStack.push(snapshot());
    if (back) { ink.after = topOf(redoStack); anno.redo.push(anno.actions.pop()); redrawAnno(); updatePencilButtons(); }
    restore(undoStack.pop());
    toast('元に戻しました');
  }
  function redo() {
    if (!redoStack.length) return;
    const ink = topOf(anno.redo), again = ink && ink.placed && ink.after && topOf(redoStack) === ink.after;
    undoStack.push(snapshot());
    if (again) { ink.before = topOf(undoStack); anno.actions.push(anno.redo.pop()); redrawAnno(); updatePencilButtons(); }
    restore(redoStack.pop());
    toast('やり直しました');
  }

  // ====================================================================
  // ファイル読み込み
  // ====================================================================
  // place = true：素材の一覧に入れるのと同時に、編集中のトラックの最後にも並べる（環境設定が off でも。字幕入りの動画を戻すとき）
  function addFiles(files, place = false, viaAdd = false) {
    if (blockedWhileRec()) return;
    const list = Array.from(files);
    const proj = list.find(isProjectFile); // プロジェクトファイル（.mcvproj）・OTIO（.otio）をドロップ・選んだとき：開く
    if (proj) { openProjectFile(proj, fileHandles.get(proj) || null, { ask: viaAdd }); return; }
    const snds = list.filter(isSoundFile);
    const vids = list.filter((f) => !snds.includes(f)).filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|ogv|avi)$/i.test(f.name));
    const pngs = list.filter((f) => window.ImageSequence.isPng(f));
    const imgs = list.filter((f) => !vids.includes(f) && !pngs.includes(f) && isStillFile(f)); // JPEG・WebP：いつも静止画
    if (!vids.length && !pngs.length && !imgs.length && !snds.length) { toast('動画ファイル・PNG の連番・静止画（PNG・JPEG・WebP）・音声ファイル（mp3・wav）が見つかりません'); return; }
    if (snds.length) addSounds(snds, place, vids.length + pngs.length + imgs.length > 0);
    if (vids.some(window.QuickTime.isMov)) { // QuickTime：ブラウザが開けない形式（ProRes 4444・Animation など）かどうかを、先に見る
      Promise.all(vids.map((f) => window.QuickTime.open(f))).then((qs) => {
        if (blockedWhileRec()) return;
        addClips(vids.map((f, i) => [f, qs[i]]), place);
        const got = qs.filter(Boolean), al = got.filter((q) => q.mov.has), snd = got.filter((q) => q.mov.audio);
        if (got.length) toast(`QuickTime ${got.length > 1 ? `${got.length} 本` : `「${got[0].name}」`}を読み込みました（${[...new Set(got.map((q) => q.mov.name))].join('・')}${al.length ? '。アルファ付き' : ''}）` + (snd.length ? '\n音声は、読み込みません（音声ファイルを、別に読み込んでください）' : ''), null, snd.length ? 4600 : 3000);
      });
    } else if (vids.length) addClips(vids.map((f) => [f, null]), place);
    // PNG：番号でまとめて、2 枚以上あるものは連番、1 枚だけのものは静止画（1210zj から。それまでは、1 枚でも連番にしていた）
    const { sequences } = window.ImageSequence.groupSequences(pngs);
    const seqs = sequences.filter((s) => s.files.length > 1);
    const stills = [...sequences.filter((s) => s.files.length === 1).map((s) => s.files[0]), ...imgs];
    if (stills.length) addStills(stills, place);
    if (seqs.length) addSequences(seqs, place);
  }
  // 音声ファイル（mp3・wav など）を、素材に入れる。「タイムラインにも並べる」が on のときは、♪ の段にも置く（白い線の位置から、続けて）
  function makeSoundSource(file) {
    const c = createClip(file, null);
    return Object.assign(c, { snd: true, bin: true, track: null, muted: false, hasAudio: true, frameTimesFailed: true });
  }
  function addSounds(files, place, quiet) {
    commit();
    const list = files.map(makeSoundSource), auto = place || autoPlaceOn();
    bin.push(...list);
    showAdded(list);
    if (!selectedClip()) state.selectedId = list[0].id;
    const t = state.progT;
    Promise.all(list.map((c) => hookClip(c))).then(() => {
      const ok = list.filter((c) => c.ready && bin.includes(c)), bad = list.filter((c) => c.failed);
      if (ok.length && auto) placeSounds(ok, { t, noCommit: true });
      if (bad.length) toast(`${bad.map((c) => c.name).join('、')}：このブラウザでは開けない音声です` + (ok.length ? `（ほかの ${ok.length} 個は、読み込みました）` : ''), null, 4200);
      else if (ok.length && !auto && !quiet) toast(`音声${ok.length > 1 ? ` ${ok.length} 個` : `「${ok[0].name}」`}を読み込みました（左の「ソース」から、♪ の段に置きます）`);
    });
    refreshAll();
  }
  // 静止画として読める画像（PNG は、連番かどうかを見てから決めるので、ここには入れない）
  const isStillFile = (f) => /\.(jpe?g|webp)$/i.test(f.name) || f.type === 'image/jpeg' || f.type === 'image/webp';
  // PNG 連番：フレームの速さを聞いてからクリップにする。「連番にしない」を選んだときは、1 枚ずつ静止画にする
  async function addSequences(sequences, place = false) {
    if (!sequences.length) return;
    const fps = await askSeqFps(sequences);
    if (!fps) return;
    if (fps === 'still') { addStills(sequences.flatMap((s) => s.files), place); return; }
    for (const s of sequences) s.fps = fps;
    addClips(sequences.map((s) => [s.files[0], s]));
    toast(`PNG 連番 ${sequences.length} 本を読み込みました（${fps}fps）`);
  }
  /*
   * 静止画（PNG 1 枚・JPEG・WebP）を、素材（左の一覧）に入れる。1210zj から
   *   タイムラインに置くと、静止画のクリップになる（長さは、素材ごとに決められる。はじめは STILL_SEC 秒。置いたあとは、右端のドラッグで変える）。
   *   「読み込んだ素材を、タイムラインにも並べる」が on のとき：編集中のトラックの最後にも置く
   */
  const STILL_SEC = 2;      // 静止画を置いたときの長さ（はじめの値。参考画の長さのはじめの値と同じ）
  const STILL_MANY = 20;    // 一度に読み込める静止画の枚数（JPEG の連番を、フォルダごと落としたときなどに、素材が何百枚にもならないように）
  function addStills(files, place = false) {
    if (files.length > STILL_MANY) {
      showMessage(`静止画が ${files.length} 枚あります。一度に読み込めるのは、${STILL_MANY} 枚までです。\n\n連番の絵は、PNG の連番にすると、1 本のクリップとして読み込めます（JPEG・WebP の連番は、読み込めません）。`);
      return;
    }
    commit();
    const auto = place || autoPlaceOn();
    const D = Math.max(1, toFrames(STILL_SEC)) / settings.fps;
    let first = true;
    const added = [];
    for (const f of files) {
      const s = makeStillSource(f, D);
      bin.push(s);
      let c = s;
      added.push(s);
      if (auto) { c = makeStillClip(f, D, activeTrack(), false); clips.push(c); }
      if (first && !selectedClip()) state.selectedId = c.id;
      first = false;
    }
    applyOutputSize();
    showAdded(added);
    refreshAll();
    toast(`静止画 ${files.length} 枚を読み込みました${auto ? '' : '（左の「ソース」から、タイムラインに置きます）'}`);
  }
  /*
   * クリップボードの画像を貼り付ける（1210zn から）
   *   Ctrl+V（Mac は ⌘V）か、「貼り付け」ボタンで、クリップボードの画像を、静止画の素材として読み込む。
   *   元のファイルが無い絵なので、プロジェクトを保存するときに、画像ファイルとして、プロジェクトファイルと同じ場所にも保存する（下の savePastedNear）。
   *   プロジェクトファイルの中にも、ほかの静止画と同じように入っている（開くときは、そちらを使う）
   *   pasted：貼り付けた画像（File）→ { saved：画像ファイルとして保存したか }
   */
  const pasted = new WeakMap();
  const PASTE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  const pasteKey = () => (/Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘V' : 'Ctrl+V');
  function pasteName(name, type, used) {
    const ext = type === 'image/jpeg' ? '.jpg' : type === 'image/webp' ? '.webp' : '.png';
    let base;
    // 名前の付いていない絵（画面の写し・ほかのツールでコピーした絵。ブラウザは image.png という名前で渡す）：日時で名前を付ける
    if (!name || /^image\.[a-z0-9]+$/i.test(name)) {
      const d = new Date(), p = (n) => String(n).padStart(2, '0');
      base = `paste_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    } else base = name.replace(/\.[A-Za-z0-9]+$/, '');
    let out = base + ext;
    for (let n = 2; used.has(out.toLowerCase()); n++) out = `${base}_${n}${ext}`;
    used.add(out.toLowerCase());
    return out;
  }
  async function pastedFile(blob, name, used) {
    let b = blob;
    if (!PASTE_TYPES.includes(b.type)) { // BMP・GIF など：PNG にして読む
      const bmp = await createImageBitmap(b);
      const cv = document.createElement('canvas');
      cv.width = bmp.width; cv.height = bmp.height;
      cv.getContext('2d').drawImage(bmp, 0, 0);
      b = await new Promise((res) => cv.toBlob(res, 'image/png'));
      if (!b) throw new Error('png');
    }
    return new File([b], pasteName(name, b.type, used), { type: b.type, lastModified: Date.now() });
  }
  // items：[{ blob, name }]。読み込めた枚数を返す
  async function addPastedImages(items, anchor) {
    if (blockedWhileRec()) return 0;
    const used = new Set(everyClip().filter((c) => c.still).map((c) => String(c.name).toLowerCase()));
    const files = [];
    for (const it of items) { try { files.push(await pastedFile(it.blob, it.name, used)); } catch { /* 読めない画像 */ } }
    if (!files.length) { toast('貼り付けた画像を、読めませんでした', anchor); return 0; }
    if (files.length > STILL_MANY) { addStills(files); return 0; } // 多すぎるときの案内は、addStills が出す
    for (const f of files) pasted.set(f, { saved: false });
    addStills(files);
    toast(`クリップボードの画像を、静止画の素材として読み込みました（${files.length === 1 ? files[0].name : files.length + ' 枚'}）。\nプロジェクトを保存すると、画像ファイルとして、プロジェクトファイルと同じ場所にも保存します`, anchor, 4200);
    return files.length;
  }
  document.addEventListener('paste', (e) => {
    const t = e.target, tag = ((t && t.tagName) || '').toLowerCase();
    if (tag === 'textarea' || tag === 'select' || (tag === 'input' && !['button', 'checkbox', 'radio', 'range', 'color', 'file'].includes(t.type)) || (t && t.isContentEditable)) return;
    if (document.querySelector('dialog[open]') || overlayOpen()) return;
    const cd = e.clipboardData;
    if (!cd) return;
    const imgs = [];
    for (const f of cd.files || []) if (f.type.startsWith('image/')) imgs.push({ blob: f, name: f.name });
    if (!imgs.length) for (const it of cd.items || []) {
      if (it.kind !== 'file' || !it.type.startsWith('image/')) continue;
      const f = it.getAsFile();
      if (f) imgs.push({ blob: f, name: f.name });
    }
    if (!imgs.length) return; // 画像でないもの（文字など）は、何もしない
    e.preventDefault();
    addPastedImages(imgs);
  });
  // 「貼り付け」ボタン：クリップボードを読む（ブラウザが、読んでよいかを聞くことがある）
  async function pasteFromButton(anchor) {
    if (blockedWhileRec()) return;
    if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
      toast(`このブラウザでは、ボタンからは貼り付けられません。${pasteKey()} で貼り付けてください`, anchor, 4000);
      return;
    }
    let items;
    try { items = await navigator.clipboard.read(); }
    catch (e) {
      toast(`クリップボードを読めませんでした（許可されなかったか、この表示では使えません）。${pasteKey()} でも貼り付けられます`, anchor, 4500);
      return;
    }
    const imgs = [];
    for (const it of items) {
      const type = it.types.find((x) => PASTE_TYPES.includes(x)) || it.types.find((x) => x.startsWith('image/'));
      if (!type) continue;
      try { imgs.push({ blob: await it.getType(type), name: '' }); } catch { /* 読めない形式 */ }
    }
    if (!imgs.length) { toast('クリップボードに、画像がありません（画像をコピーしてから、押してください）', anchor, 3500); return; }
    await addPastedImages(imgs, anchor);
  }
  // まだ画像ファイルにしていない、貼り付けた静止画（all = true：保存済みのものも）
  function pastedFiles(all) {
    const out = [];
    for (const c of everyClip()) if (c.still && c.file && pasted.has(c.file) && !out.includes(c.file) && (all || !pasted.get(c.file).saved)) out.push(c.file);
    return out;
  }
  const SEQ_FPS_KEY = 'checkEditor.seqFps';
  function askSeqFps(sequences) {
    const d = $('#seqDialog');
    const list = $('#seqList');
    list.innerHTML = '';
    for (const s of sequences) {
      list.append(el('li', {},
        el('b', {}, s.name), ` ${s.files.length} 枚`,
        s.missing ? el('span', { class: 'seq-warn' }, `（番号の抜け ${s.missing} 枚：あるフレームを順につなぎます）`) : null));
    }
    let last = '24';
    try { last = localStorage.getItem(SEQ_FPS_KEY) || '24'; } catch { /* 覚えられない環境 */ }
    const sel = $('#seqFps'), custom = $('#seqFpsCustom');
    if ([...sel.options].some((o) => o.value === last)) { sel.value = last; custom.hidden = true; }
    else { sel.value = 'custom'; custom.hidden = false; custom.value = last; }
    const upd = () => {
      const f = sel.value === 'custom' ? parseFloat(custom.value) : parseFloat(sel.value);
      const n = Math.max(...sequences.map((s) => s.files.length));
      $('#seqDur').textContent = isFinite(f) && f > 0 ? `→ 長さ ${fmt(n / f)}${sequences.length > 1 ? '（一番長い連番）' : ''}` : '';
    };
    sel.onchange = () => { custom.hidden = sel.value !== 'custom'; upd(); };
    custom.oninput = upd;
    upd();
    d.returnValue = 'cancel';
    d.showModal();
    return new Promise((resolve) => {
      d.addEventListener('close', () => {
        if (d.returnValue === 'still') { resolve('still'); return; } // 連番にしないで、1 枚ずつ静止画として読み込む
        if (d.returnValue !== 'ok') { resolve(null); return; }
        const f = sel.value === 'custom' ? parseFloat(custom.value) : parseFloat(sel.value);
        if (!isFinite(f) || f <= 0 || f > 240) { toast('フレームの速さ（fps）を正しく入れてください'); resolve(null); return; }
        try { localStorage.setItem(SEQ_FPS_KEY, String(f)); } catch { /* 覚えられない環境 */ }
        resolve(f);
      }, { once: true });
    });
  }
  // 読み込んだ素材を、タイムラインにも並べるか（決めていなければ、スマホ用の画面のときだけ。指では、ドラッグで置きにくいので）
  const autoPlaceOn = () => (settings.autoPlace == null ? document.body.classList.contains('mobile') : !!settings.autoPlace);
  // items: [[File, seq | null], ...]
  //   読み込んだものは、素材（左の一覧）になる。タイムラインには、あとで素材から置く（placeSource）。
  //   「読み込んだ素材を、タイムラインにも並べる」が on のとき：
  //     1210ze までと同じに、編集中のトラックの最後へクリップを並べ、読み込めたら、その写しを素材の一覧に入れる
  function addClips(items, place = false) {
    commit();
    const auto = place || autoPlaceOn();
    let first = true, chain = Promise.resolve();
    for (const [f, seq] of items) {
      const c = createClip(f, seq);
      if (auto) clips.push(c);
      else { c.bin = true; c.track = null; bin.push(c); showAdded([c]); }
      if (first && !selectedClip()) state.selectedId = c.id;
      first = false;
      const done = hookClip(c);
      // 素材の一覧には、読み込んだ順に入れる（読み込みが返ってこない動画があっても、30 秒で次へ）
      if (auto) chain = chain.then(() => Promise.race([done, new Promise((r) => setTimeout(r, 30000))])).then(() => { if (c.ready && allClips().includes(c)) { showAdded([addSourceFrom(c)]); renderSourceList(); } });
    }
    refreshAll();
  }
  // クリップの読み込みが済んだときの処理をつなぐ。
  //   saved（プロジェクトに保存されていた編集内容）を渡すと、読み込めたときに、その内容を入れる（渡さなければ、動画の全体を使う）。
  //   読み込めた・読み込めなかった が決まったら終わる Promise を返す
  function hookClip(c, saved) {
    if (audioCtx) attachAudio(c);
    const done = new Promise((resolve) => {
      c.video.addEventListener('loadedmetadata', async () => {
        // 画面録画などの WebM は長さの情報がない（Infinity）ことがある。最後までシークさせて長さを確定させる
        if (!isFinite(c.video.duration)) await probeDuration(c.video);
        c.duration = c.video.duration;
        c.width = c.video.videoWidth;
        c.height = c.video.videoHeight;
        if (!isFinite(c.duration)) c.duration = 0;
        if (c.snd) { // 音声ファイル：中身（波形）を読む。長さは、読んだ中身に合わせる（mp3 は、ファイルに書いてある長さが、ずれていることがある）
          const key = sepKeyOf(c.file);
          c.duration = await sepLoad(key) ? sepMedia.get(key).buf.duration : 0;
          soundThumbs(c);
        }
        if (saved) applyClipDoc(c, saved);
        else { c.in = 0; c.out = c.duration; }
        c.ready = c.duration > 0;
        if (!c.ready) { c.failed = true; toast(`${c.name}: 読み込めませんでした`); }
        if (c.hasAudio == null) {
          const v = c.video;
          if ('mozHasAudio' in v) c.hasAudio = !!v.mozHasAudio;
          else if (v.audioTracks && 'length' in v.audioTracks) c.hasAudio = v.audioTracks.length > 0;
        }
        const wantPlay = state.pendingPlay; // 読み込み前に押された再生（下の selectClip で消えないように先に覚える）
        if (!saved || c.track === activeTid) { // プロジェクトを開いたとき：編集中でないトラックのクリップは、選ばない
          if (!selectedClip()) selectClip(c.id);
          else if (c.id === state.selectedId) selectClip(c.id);
        }
        applyOutputSize();
        refreshAll();
        // コンポジション表示のまま追加したとき：タイムラインに入ったので、いまの位置の絵を出し直す
        // （これをしないと、次に位置を動かすまで、プレビューが黒いまま＝読み込めていないように見える）
        if (c.ready && state.mode === 'program' && !state.playing && !state.exporting) seekProgram(state.progT);
        if (!c.snd) makeThumbs(c);
        loadFrameTimes(c);
        preloadPips();
        if (c.ready && !wantPlay && (!c.bin || c.id === state.selectedId)) primeVideo(c.video); // 素材は、選んでいるものだけ（再生の準備は、動画の読み込みを進める）
        if (wantPlay && c.ready && (state.mode === 'program' || c.id === state.selectedId)) { state.pendingPlay = false; play(); }
        else if (wantPlay && !(c.failed && c.id === state.selectedId)) state.pendingPlay = true;
        resolve();
      }, { once: true });
      c.video.addEventListener('error', () => {
        c.failed = true;
        if (state.pendingPlay && (state.selectedId === c.id || !clips.some((x) => x.ready))) state.pendingPlay = false;
        const cc = window.QuickTime.codecOf(c.file);
        toast(`${c.name}: このブラウザでは再生できない形式です${cc ? `（${cc}）` : ''}`);
        refreshAll();
        resolve();
      }, { once: true });
    });
    updateClipGain(c);
    return done;
  }

  // 長さが分からない動画の長さを確定させる（いったん最後へシークすると durationchange で長さが入る）
  function probeDuration(v) {
    return new Promise((res) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(to);
        v.removeEventListener('durationchange', onChange);
        v.removeEventListener('timeupdate', onChange);
        v.currentTime = 0;
        res();
      };
      const onChange = () => { if (isFinite(v.duration)) done(); };
      const to = setTimeout(done, 10000);
      v.addEventListener('durationchange', onChange);
      v.addEventListener('timeupdate', onChange);
      v.currentTime = 1e101;
    });
  }

  // サムネイル/フィルムストリップ生成
  const thumbQueue = [];
  let thumbBusy = false;
  // 仮のサムネイル（キーフレームだけ。軽い）はすぐ作り、正確なサムネイルは順番待ちで作る
  function makeThumbs(c) { if (!c.seq) quickThumbs(c); thumbQueue.push(c); runThumbs(); }
  async function runThumbs() {
    if (thumbBusy) return;
    thumbBusy = true;
    while (thumbQueue.length) {
      // 選択中のクリップ（ソースタイムラインに出すもの）を先に作る
      let si = thumbQueue.findIndex((x) => x.id === state.selectedId);
      if (si < 0) si = thumbQueue.findIndex((x) => x.still); // 静止画はすぐできるので、動画より先に
      const c = thumbQueue.splice(si > 0 ? si : 0, 1)[0];
      try { await genThumbs(c); } catch (e) { console.warn(e); }
      // 同じ動画ファイルを開いている、ほかのもの（素材と、そこから置いたクリップ）で、まだ絵がないものにも渡す
      for (const x of everyClip()) if (x !== c && sameMedia(x, c) && !x.thumb && !thumbQueue.includes(x)) { x.thumbs = c.thumbs; x.thumb = c.thumb; }
      renderSourceList();
      if (c.id === state.selectedId) renderSourceTimeline();
      if (!c.scrub && (!c.seq || isComp(c))) { scrubQueue.push(c); runScrub(); }
    }
    thumbBusy = false;
  }

  // ====================================================================
  // スクラブ用の作り置き画像
  // ====================================================================
  // 読み込み後、裏で動画を高速再生しながら小さな JPEG を一定間隔で作り置きする。
  // 圧縮動画の任意位置へのシークは重いので、ドラッグ中はこの画像を表示し、
  // 正確なフレームが届いたら差し替える。取りこぼした区間だけシークで補う。
  const SCRUB_W = 384;          // 作り置き画像の幅（px）
  const SCRUB_MAX_FRAMES = 1200;
  const SCRUB_LRU = 90;         // デコード済み画像を保持する枚数
  const scrubQueue = [];
  let scrubBusy = false;
  // 裏の作業が開いているもの（状態表示 ?diag 用）：デコーダーの数・補助の動画の数・再生に譲って手放した回数・解放した回数
  const bg = { decoders: 0, videos: 0, parks: 0, releases: 0 };
  /*
   * キャッシュの解放
   *   メモリと、同時に開いている動画を減らす：スクラブ用に展開した画像（作り置きの JPEG は残すので、次に使うときに展開し直す）と、
   *   サムネイル表示（小窓）用に先読みした動画のうち、いま出していないもの。編集内容は変わらない。
   *   再生が「読み込み中」のまま 2 秒進まないときは自動で（updateStageStatus）、環境設定の「キャッシュを解放」からは手動で呼ぶ
   */
  function releaseCaches() {
    let images = 0, videos = 0;
    for (const c of everyClip()) {
      const sc = c.scrub;
      if (sc) {
        for (const b of sc.bitmaps.values()) { try { b.close(); } catch (e) { /* 閉じ済み */ } images++; }
        sc.bitmaps.clear();
        sc.last = null;
      }
      const pv = c.pipVideo;
      if (pv && !silentSeq(c) && c !== pipClip) {
        try { pv.pause(); if (isComp(c)) pv.release(); else { pv.removeAttribute('src'); pv.load(); } } catch (e) { /* 手放せなくても続ける */ }
        c.pipVideo = null;
        c.pipSnap = null;
        videos++;
      }
    }
    bg.releases++;
    return { images, videos };
  }
  // 再生中・書き出し中は、裏の作り置きを止めて動画の処理を譲る
  // 再生中・書き出し中・コマ送りの最中は、裏の作り置き（スクラブ用の画像・サムネイル）を休む
  //   （同じ動画を裏でシークして描くので、コマ送りのシークと描画が遅くなる）
  function decodersBusy() { return state.playing || !!state.exporting; }
  function playbackBusy() { return state.playing || !!state.exporting || stepBusy || !!stepHold || performance.now() - stepBusyAt < 600; }
  async function runScrub() {
    if (scrubBusy) return;
    scrubBusy = true;
    while (scrubQueue.length) {
      const c = scrubQueue.shift();
      if (c.scrub || !c.ready) continue;
      try { await buildScrubCache(c); } catch (e) { console.warn('scrub cache', e); }
    }
    scrubBusy = false;
  }
  function updateScrubProgress(c) {
    const bar = document.querySelector(`.clip-item[data-id="${c.id}"] .scrub-bar`);
    if (!bar) return;
    const p = c.scrub ? c.scrub.progress : 0;
    bar.hidden = !c.scrub || c.scrub.done;
    bar.firstChild.style.width = (p * 100).toFixed(0) + '%';
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function buildScrubCache(c) {
    const interval = Math.max(0.1, c.duration / SCRUB_MAX_FRAMES);
    const n = Math.floor(c.duration / interval) + 1;
    const sc = { interval, n, frames: new Array(n), bitmaps: new Map(), decoding: new Set(), progress: 0, done: false, count: 0 };
    c.scrub = sc;
    for (const x of everyClip()) if (x !== c && x.seq === c.seq && x.file === c.file && !x.scrub) x.scrub = sc; // 同じ動画ファイルを開いている、ほかのものにも
    updateScrubProgress(c);
    const cw = SCRUB_W, ch = Math.max(2, Math.round(SCRUB_W * (c.height || 9) / (c.width || 16)));
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const cx = cv.getContext('2d');
    // いまキャンバスに描いてある画像を i 番目として保存する
    const store = (i) => {
      sc.frames[i] = 'pending';
      cv.toBlob((b) => {
        if (!b) { sc.frames[i] = null; return; }
        sc.frames[i] = b;
        sc.count++;
        sc.progress = Math.min(1, sc.count / n);
        updateScrubProgress(c);
      }, isComp(c) ? 'image/webp' : 'image/jpeg', 0.7); // プロジェクトの素材は、透明な所がある
    };
    // 1) ファイルから直接、順番にデコードして作る（再生や画面の状態に左右されないので途中で止まらない）
    const O = window.ClipJoinerOffline;
    const openAt = (t) => (isComp(c) ? c.seq.openSource({}, []) : O.openFrameSource(c.file, t));
    let src = null;
    if (O && O.supported() && O.openFrameSource) {
      try { src = await openAt(0); } catch (e) { src = null; }
    }
    if (src) {
      bg.decoders++;
      try {
        for (let i = 0; i < n; i++) {
          const t = Math.min(i * interval, Math.max(0, c.duration - 0.001));
          // 再生・書き出しに譲る間は、デコーダーも手放す。開いたまま待つと、同時に開ける数の少ない端末
          // （iPhone・iPad）で、再生する動画の分が足りなくなり、「読み込み中」のまま止まることがある。
          // コマ送りの合間に休むだけのときは、開いたまま待つ（毎回開き直すと重い）
          while (playbackBusy()) {
            if (src && decodersBusy()) { src.close(); src = null; bg.decoders--; bg.parks++; }
            sc.yielding = true;
            await sleep(200);
          }
          sc.yielding = false;
          if (!src) { src = await openAt(t); bg.decoders++; } // 続きの位置から開き直す
          const img = await src.frameAt(t);
          if (!img) continue;
          if (isComp(c)) cx.clearRect(0, 0, cw, ch);
          else { cx.fillStyle = '#000'; cx.fillRect(0, 0, cw, ch); }
          O.drawSourceFrame(cx, img, src, cw, ch);
          store(i);
          if (i % 6 === 5) await sleep(0); // 画面を固めない
        }
      } catch (e) {
        console.warn('scrub cache (decode)', e); // 残りは下の方法で補う
      } finally {
        if (src) { src.close(); bg.decoders--; }
      }
    }

    // 2) 直接デコードできない形式、または取りこぼしがあるとき：video 要素で補う
    if (!c.seq && sc.frames.some((f, i) => !f && !sc.frames[i - 1] && !sc.frames[i + 1])) {
      await fillWithVideoElement(c, sc, cx, cw, ch, store);
    }
    await sleep(80); // toBlob の完了待ち
    sc.done = true;
    sc.progress = 1;
    updateScrubProgress(c);
  }
  // video 要素で、足りない位置だけシークして取り込む（遅いが確実）
  async function fillWithVideoElement(c, sc, cx, cw, ch, store) {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.src = c.url;
    bg.videos++;
    try {
      await new Promise((res, rej) => { v.addEventListener('loadeddata', res, { once: true }); v.addEventListener('error', rej, { once: true }); setTimeout(res, 10000); });
      const seekTo = (t) => new Promise((res) => {
        const done = () => { clearTimeout(to); res(); };
        const to = setTimeout(done, 3000);
        v.addEventListener('seeked', done, { once: true });
        v.currentTime = t;
      });
      for (let i = 0; i < sc.n; i++) {
        if (sc.frames[i] || sc.frames[i - 1] || sc.frames[i + 1]) continue;
        // 再生・書き出しに譲る間は、この動画も手放す（上のデコーダーと同じ理由）
        let parked = false;
        while (playbackBusy()) {
          if (!parked && decodersBusy()) { parked = true; v.removeAttribute('src'); v.load(); bg.videos--; bg.parks++; }
          sc.yielding = true;
          await sleep(200);
        }
        sc.yielding = false;
        if (parked) {
          v.src = c.url;
          bg.videos++;
          await new Promise((res) => { v.addEventListener('loadeddata', res, { once: true }); setTimeout(res, 10000); });
        }
        await seekTo(Math.min(i * sc.interval, Math.max(0, c.duration - 0.03)));
        if (v.readyState < 2) continue;
        cx.drawImage(v, 0, 0, cw, ch);
        store(i);
      }
    } catch (e) {
      console.warn('scrub cache (video)', e);
    } finally {
      if (v.hasAttribute('src')) bg.videos--;
      v.removeAttribute('src');
      v.load();
    }
  }
  // 時刻 t に最も近い作り置き画像（デコード済み）を返す。未デコードなら裏でデコードを始め、近いものを返す
  function scrubBitmap(c, t) {
    const sc = c.scrub;
    const i = clamp(Math.round(t / sc.interval), 0, sc.n - 1);
    requestScrubDecode(sc, i);
    const exact = sc.bitmaps.get(i);
    if (exact) {
      sc.bitmaps.delete(i); sc.bitmaps.set(i, exact); // LRU 更新
      sc.last = exact;
      return exact;
    }
    // ちょうどの画像がまだない（取りこぼし・デコード中）ときは ±3 枚以内の近いものを使う
    for (let d = 1; d <= 3; d++) {
      for (const j of [i - d, i + d]) {
        if (j < 0 || j >= sc.n) continue;
        const b = sc.bitmaps.get(j);
        if (b) { sc.last = b; return b; }
        if (!(sc.frames[i] instanceof Blob)) requestScrubDecode(sc, j);
      }
    }
    return sc.last || null;
  }
  function requestScrubDecode(sc, j) {
    const b = sc.frames[j];
    if (!(b instanceof Blob) || sc.bitmaps.has(j) || sc.decoding.has(j)) return;
    sc.decoding.add(j);
    createImageBitmap(b).then((bmp) => {
      bmp._t = j * sc.interval; // 何秒の絵か（人物マスクが、絵と同じフレームのものを選ぶ）
      sc.bitmaps.set(j, bmp);
      while (sc.bitmaps.size > SCRUB_LRU) {
        const [k, old] = sc.bitmaps.entries().next().value;
        sc.bitmaps.delete(k);
        if (old !== sc.last) old.close();
      }
    }).catch(() => {}).finally(() => sc.decoding.delete(j));
  }
  const THUMB_N = 14; // ソースタイムラインのフレーム数
  const THUMB_H = 144; // サムネイルの高さ（px）。広げたソースの一覧でも、ぼやけないように（1210zx までは 72）
  // できたサムネイルを、表示中のソースタイムラインにすぐ入れる
  function showFilmThumb(c, i) {
    const film = $('#filmstrip');
    if (c.id !== state.selectedId || film.dataset.clip !== String(c.id)) return;
    const cell = film.children[i];
    if (cell) { cell.style.backgroundImage = `url(${c.thumbs[i]})`; cell.classList.remove('pending'); }
  }
  // まずキーフレームだけで仮のサムネイルを出す（すぐ表示するため）。そのあと正確な位置の画像で置き換える
  async function quickThumbs(c) {
    const O = window.ClipJoinerOffline;
    if (!O || !O.keyframeImages || !c.width) return;
    const N = THUMB_N;
    const times = Array.from({ length: N }, (_, i) => Math.min(c.duration - 0.05, (c.duration * (i + 0.5)) / N));
    const cv = document.createElement('canvas');
    cv.height = THUMB_H;
    cv.width = Math.round(THUMB_H * (c.width / c.height));
    const g = cv.getContext('2d');
    try {
      await O.keyframeImages(c.file, times, (j, f, src) => {
        if (c.thumbs[j]) return; // 正確な画像がもうある
        g.fillStyle = '#000';
        g.fillRect(0, 0, cv.width, cv.height);
        O.drawSourceFrame(g, f, src, cv.width, cv.height);
        c.thumbs[j] = cv.toDataURL('image/jpeg', 0.6);
        if (j === Math.floor(N / 5) && !c.thumb) { c.thumb = c.thumbs[j]; renderSourceList(); }
        showFilmThumb(c, j);
      });
    } catch (e) { /* 読めない形式は、正確な画像の作成だけにまかせる */ }
  }
  // PNG 連番のサムネイル：必要なフレームだけを読んで縮小する
  async function genSeqThumbs(c) {
    const S = window.ImageSequence;
    const N = THUMB_N;
    const cv = document.createElement('canvas');
    cv.height = THUMB_H;
    cv.width = Math.round(THUMB_H * ((c.width || 16) / (c.height || 9)));
    const g = cv.getContext('2d');
    for (let i = 0; i < N; i++) {
      const t = Math.min(c.duration - 0.001, (c.duration * (i + 0.5)) / N);
      try {
        const b = await S.decodeFrame(c.seq, S.frameIndex(c.seq, t));
        g.clearRect(0, 0, cv.width, cv.height);
        g.drawImage(b, 0, 0, cv.width, cv.height);
        c.thumbs[i] = cv.toDataURL('image/webp', 0.8); // 透明はそのまま（チェック柄の上に表示）
        if (c.still) { c.thumbs = Array(N).fill(c.thumbs[i]); c.thumb = c.thumbs[i]; for (let j = 0; j < N; j++) showFilmThumb(c, j); break; } // 静止画は、どこも同じ絵
        if (i === Math.floor(N / 5)) c.thumb = c.thumbs[i];
        showFilmThumb(c, i);
      } catch { /* 読めないフレームは飛ばす */ }
    }
  }
  function genThumbs(c) {
    if (c.seq) return genSeqThumbs(c);
    return new Promise((resolve) => {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.src = c.url;
      const N = THUMB_N;
      const cv = document.createElement('canvas');
      const ar = (c.width || 16) / (c.height || 9);
      cv.height = THUMB_H;
      cv.width = Math.round(THUMB_H * ar);
      const cx = cv.getContext('2d');
      let i = 0;
      let timer = setTimeout(done, 15000);
      const kick = () => { clearTimeout(timer); timer = setTimeout(done, 15000); }; // 進んでいる間は打ち切らない
      let parked = false, finished = false;
      bg.videos++;
      function done() { if (finished) return; finished = true; clearTimeout(timer); if (!parked) bg.videos--; v.removeAttribute('src'); v.load(); resolve(); }
      function next() {
        if (finished) return;
        if (i >= N) return done();
        kick();
        // 再生中・書き出し中は休む（裏で別の動画をシークすると、スマホでは再生がコマ落ちする）。
        // 休む間は、動画も手放す（開いたままだと、同時に開ける数の少ない端末で、再生する動画の分が足りなくなる）
        if (playbackBusy()) {
          if (!parked && decodersBusy()) { parked = true; bg.videos--; bg.parks++; v.removeAttribute('src'); v.load(); }
          setTimeout(next, 250);
          return;
        }
        if (parked) { parked = false; bg.videos++; v.src = c.url; v.addEventListener('loadeddata', next, { once: true }); return; }
        v.currentTime = Math.min(c.duration - 0.05, (c.duration * (i + 0.5)) / N);
      }
      v.addEventListener('seeked', () => {
        if (parked || finished) return;
        try {
          cx.drawImage(v, 0, 0, cv.width, cv.height);
          c.thumbs[i] = cv.toDataURL('image/jpeg', 0.6);
          if (i === Math.floor(N / 5)) c.thumb = c.thumbs[i];
          showFilmThumb(c, i); // 全部できるのを待たずに、できた順に表示する
        } catch (e) { /* ignore */ }
        i++;
        next();
      });
      v.addEventListener('loadeddata', next, { once: true });
      v.addEventListener('error', () => { if (!parked) done(); });
    });
  }

  // ====================================================================
  // 編集操作
  // ====================================================================
  function selectClip(id, { keepTime = false } = {}) {
    state.selAudio = null; state.autoSel = null;
    if (state.selectedId !== id) {
      state.selectedId = id;
      state.selectedKeyId = null;
      state.selectedSeg = 0;
    }
    const c = selectedClip();
    if (state.mode === 'source' && c) {
      stop();
      activeVideo = c.video;
      pauseAllExcept(c.video);
      if (!keepTime && c.ready && (vTime(c.video) < c.in || vTime(c.video) > c.out)) requestSeek(c.video, c.in);
    }
    refreshAll();
  }

  // イン点・アウト点・キーは、いちばん近いフレームの区切りへ（最低1フレームは残す）
  function setIn(c, t) {
    const b = srcBounds(c);
    c.in = b[clamp(nearestBound(c, t), 0, nearestBound(c, c.out) - 1)];
  }
  function setOut(c, t) {
    const b = srcBounds(c);
    c.out = b[clamp(nearestBound(c, t), nearestBound(c, c.in) + 1, b.length - 1)];
  }
  /*
   * 速度のキー（キーを打って、キーとキーの間の区間ごとに伸縮率・静止を変える）
   *   いまは隠している（false）。機能は残してあり、true に戻すと、再生ボタンの並びの「◆ キー」・k キー・
   *   「プロパティ」のキー一覧・ソースタイムラインの凡例が、速度のキー用に戻る。
   *   隠している間：「◆ キー」と k は、動き（位置・スケール・回転）のキーを打つ。伸縮率はクリップ全体にかける。
   *   すでに速度のキーを持っているクリップ（元に戻す・テスト用の addKey）は、そのまま編集できる。
   */
  const SPEED_KEYS = false;
  document.body.classList.toggle('no-speed-keys', !SPEED_KEYS);
  function addKey(c, t) {
    const j = nearestBound(c, t);
    t = srcBounds(c)[j];
    if (j <= nearestBound(c, c.in) || j >= nearestBound(c, c.out)) { toast('キーはイン点とアウト点の間に打ってください'); return null; }
    if (c.keys.some((k) => nearestBound(c, k.t) === j)) { toast('同じ位置にキーがあります'); return null; }
    commit();
    // 新しいキーは、それまでその位置を含んでいた区間の速度を引き継ぐ
    const seg = clipSegments(c).find((s) => t > s.a && t < s.b);
    const k = { id: uid(), t, speed: seg ? seg.speed : 1, hold: 0 };
    c.keys.push(k);
    c.keys.sort((a, b) => a.t - b.t);
    state.selectedKeyId = k.id;
    const segs = clipSegments(c);
    state.selectedSeg = Math.max(0, segs.findIndex((s) => s.startKey === k));
    refreshAll();
    return k;
  }
  function deleteKey(c, keyId) {
    const k = c.keys.find((x) => x.id === keyId);
    if (!k) return;
    commit();
    c.keys = c.keys.filter((x) => x !== k);
    state.selectedKeyId = null;
    state.selectedSeg = 0;
    refreshAll();
  }
  function removeClip(id, anchor) {
    const c = clipById.get(id);
    if (!c) return;
    stop();
    commit();
    revRelease(c);
    toast(`${c.name}：削除しました（Ctrl+Z で戻せます）`, anchor);
    const idx = clips.indexOf(c);
    clips.splice(idx, 1);
    c.video.pause();
    if (state.selectedId === id) state.selectedId = state.autoSel = clips[Math.min(idx, clips.length - 1)]?.id ?? null;
    applyOutputSize();
    refreshAll();
  }
  // anchor（押したボタン）を渡したときは、移動したことをボタンの上に表示する
  function moveClip(id, toIndex, anchor) {
    const c = clipById.get(id);
    const from = clips.indexOf(c);
    if (from < 0) return;
    const to = clamp(toIndex > from ? toIndex - 1 : toIndex, 0, clips.length - 1);
    if (to === from) return;
    commit();
    if (anchor) toast(`${c.name}：${to + 1} 番目に移動しました`, anchor);
    clips.splice(from, 1);
    clips.splice(to, 0, c);
    applyOutputSize();
    refreshAll();
  }
  function duplicateClip(id, anchor) {
    const src = clipById.get(id);
    if (!src) return;
    commit();
    toast(`${src.name}：複製しました（すぐ後ろに追加）`, anchor);
    const c = cloneClip(src);
    clips.splice(clips.indexOf(src) + 1, 0, c);
    refreshAll();
  }
  // 同じ動画ファイルを、もう 1 つのクリップとして開く（編集内容も写す）。複製と、クリップを切るときに使う
  function cloneClip(src, onLoad) {
    const c = createClip(src.file, src.seq);
    c.track = src.track;
    Object.assign(c, {
      in: src.in, out: src.out, startSpeed: src.startSpeed, holdStart: src.holdStart, holdEnd: src.holdEnd,
      muted: src.muted, volume: src.volume, flipH: !!src.flipH, flipV: !!src.flipV, reverse: !!src.reverse, keys: src.keys.map((k) => ({ ...k, id: uid() })),
      tf: { ...src.tf }, tfKeys: src.tfKeys.map((k) => ({ ...k, id: uid() })), op: src.op, opKeys: src.opKeys.map((k) => ({ ...k, id: uid() })),
      marks: src.marks, frameTimes: src.frameTimes, frameTimesFailed: src.frameTimesFailed, key: { ...src.key }, pm: src.pm ? { ...src.pm } : null, mask: copyMask(src.mask),
      thumbs: src.thumbs, thumb: src.thumb, hasAudio: src.hasAudio, scrub: src.scrub,
    });
    if (src.handle) c.handle = src.handle;
    // 静止画・空白：その印も写す（写さないと、1 フレームの連番になってしまう）。絵は 1 枚だけなので、読み込みを待たずに使える
    if (src.still || src.gap) Object.assign(c, { still: !!src.still, gap: !!src.gap, duration: src.duration, width: src.width, height: src.height, ready: !!src.ready });
    if (src.memo) c.memo = src.memo;
    if (src.ink) c.ink = true;
    c.video.addEventListener('loadedmetadata', () => {
      c.duration = isFinite(c.video.duration) && c.video.duration > 0 ? c.video.duration : src.duration;
      c.width = c.video.videoWidth; c.height = c.video.videoHeight; c.ready = true;
      if (onLoad) onLoad(c);
      refreshAll();
    }, { once: true });
    if (audioCtx) attachAudio(c);
    updateClipGain(c);
    return c;
  }

  // ====================================================================
  // 素材（左の一覧）から、タイムラインに置く
  // ====================================================================
  /*
   * 素材を、タイムラインに置く：同じ動画ファイルを、もう 1 つのクリップとして開いて（cloneClip）、トラックの index 番目に入れる。
   *   置くのは、素材のイン点〜アウト点（ソース表示で、置く前に決められる）。音声の on / off も、素材のものを写す。
   *   opt.go = true：置いたクリップを選んで、その頭へ移動する（ドラッグで置いたとき）
   */
  function placeSource(src, tr, index, opt = {}) {
    if (!src || !bin.includes(src) || blockedWhileRec()) return null;
    if (src.snd) return placeSounds([src], opt) ? src : null; // 音声ファイル：♪ の段へ
    if (!src.ready) { toast(src.failed ? `${src.name}：読み込めなかった素材は、置けません` : `${src.name}：読み込みが終わってから、置いてください`, opt.anchor); return null; }
    tr = tr || activeTrack();
    const at = index == null ? tr.clips.length : clamp(index, 0, tr.clips.length);
    stop();
    if (!opt.noCommit) commit(); // noCommit：何本かをまとめて置くときの、2 本目から（1 回の Ctrl+Z で、全部戻る）
    const c = cloneClip(src, (n) => {
      applyOutputSize();
      if (!n.frameTimes && !n.frameTimesFailed) loadFrameTimes(n); // 素材のフレームの時刻が、まだ分かっていなかったとき：自分で調べる
      if (!n.thumbs.length) makeThumbs(n);
      buildPieces();
      if (state.mode === 'program' && !state.playing && !state.exporting) {
        const st = opt.go && state.selectedId === n.id ? clipStartOut(n) : null;
        seekProgram(st != null ? st : state.progT);
      }
      preloadPips();
      primeVideo(n.video);
    });
    c.track = tr.id;
    tr.clips.splice(at, 0, c);
    updateClipGain(c);
    if (opt.go) {
      if (tr.id !== activeTid) setActiveTrack(tr.id, false);
      state.selectedId = c.id; state.selectedKeyId = null; state.selectedSeg = 0;
    }
    refreshAll();
    toast(`${src.name}：タイムライン ${tr.id} の ${at + 1} 番目に置きました`, opt.anchor);
    return c;
  }
  // タイムラインのクリップから、素材を作る（「タイムラインにも並べる」で読み込んだとき・素材の一覧がない古いプロジェクトを開いたとき）
  function addSourceFrom(c) {
    const s = cloneClip(c);
    // 同じ動画を 2 つ開くことになるので、素材のほうは、選ぶまで中身を先読みしない（長さ・大きさだけ読む。スマホ・タブレットの負担を増やさない）
    if (!s.seq) s.video.preload = 'metadata';
    Object.assign(s, {
      bin: true, track: null, duration: c.duration, width: c.width, height: c.height,
      in: 0, out: c.duration, startSpeed: 1, holdStart: 0, holdEnd: 0, keys: [], flipH: false, flipV: false, reverse: false,
      tf: tfDefault(), tfKeys: [], op: 1, opKeys: [], key: keyDefault(), pm: null, mask: null,
    });
    updateClipGain(s);
    bin.push(s);
    return s;
  }
  // 素材を、一覧から外す。タイムラインに置いたクリップは、そのまま残る
  function removeSource(id, anchor) {
    const c = clipById.get(id);
    const i = bin.indexOf(c);
    if (i < 0 || blockedWhileRec()) return;
    if (state.selectedId === id) stop();
    commit();
    const vis = visibleSources(), vi = vis.indexOf(c); // 絞り込んでいるときは、見えている中の次の素材を選ぶ
    bin.splice(i, 1);
    if (vi >= 0) vis.splice(vi, 1);
    c.video.pause();
    const used = sourceUses(c) > 0;
    toast(`${c.name}：素材の一覧から外しました（${used ? `タイムラインに置いた${c.snd ? '音' : 'クリップ'}は、そのままです。` : ''}Ctrl+Z で戻せます）`, anchor);
    if (state.selectedId === id) {
      const next = vis[Math.min(Math.max(vi, 0), vis.length - 1)] || bin[Math.min(i, bin.length - 1)] || clips[0] || null;
      state.selectedId = next ? next.id : null;
      if (state.mode === 'source') { activeVideo = next ? next.video : null; pauseAllExcept(activeVideo); if (!next) drawFrame(null); }
    }
    applyOutputSize();
    refreshAll();
  }
  /*
   * Delete（1211p から）：1 つだけ選んでいるクリップ・空白を消す。左のソースで素材を選んでいるときは、その素材（何本か選んでいれば全部）を、一覧から外す
   *   白い線に付いてきて自動で選ばれただけのクリップ（点線の枠）は、消さない。消したあと、次のクリップは自動の選択になるので、続けて押しても、次々には消えない
   */
  function removeSelected(c) {
    if (blockedWhileRec()) return;
    if (isBin(c)) {
      const list = pickedSources();
      if (list.length < 2) { removeSource(c.id); return; }
      stop();
      commit();
      const vis = visibleSources(), after = vis.slice(vis.indexOf(list[list.length - 1]) + 1).concat(vis.slice().reverse()).find((x) => !list.includes(x));
      for (const s of list) { bin.splice(bin.indexOf(s), 1); s.video.pause(); }
      srcPick.ids.clear();
      const next = after || bin[0] || clips[0] || null;
      state.selectedId = next ? next.id : null;
      if (state.mode === 'source') { activeVideo = next ? next.video : null; pauseAllExcept(activeVideo); if (!next) drawFrame(null); }
      applyOutputSize();
      refreshAll();
      toast(`${list.length} 本の素材を、一覧から外しました（タイムラインに置いたクリップは、そのままです。Ctrl+Z で戻せます）`, null, 3000);
      return;
    }
    if (state.autoSel === c.id) { toast('消したいクリップを押して選んでから（青い実線の枠）、Delete を押してください', null, 3000); return; }
    removeClip(c.id);
    const next = selectedClip();
    if (state.mode === 'source') { activeVideo = next ? next.video : null; pauseAllExcept(activeVideo); if (!next) drawFrame(null); }
    else seekProgram(Math.min(state.progT, totalDur));
  }
  // 使っていない素材（1211j から）：タイムラインのどのトラックにも、♪ の段（分離した音も）にもないもの。読み込みの途中のものは、入れない
  //   絞り込んでいるときは、見えている素材の中だけ
  const unusedSources = () => visibleSources().filter((s) => (s.ready || s.failed) && !sourceUses(s) && !aclips.some((a) => a.key === sepKeys.get(s.file)) && !inGroups(s));
  function removeUnusedSources(anchor) {
    if (blockedWhileRec()) return 0;
    const out = unusedSources(), part = srcFilterOn() ? '（絞り込みで見えているものだけ）' : '';
    if (!out.length) { toast(`使っていない素材は、ありません${part}`, anchor); return 0; }
    const selOut = out.some((s) => s.id === state.selectedId);
    if (selOut) stop();
    commit();
    for (const s of out) { bin.splice(bin.indexOf(s), 1); s.video.pause(); srcPick.ids.delete(s.id); }
    if (selOut) {
      const next = visibleSources()[0] || bin[0] || clips[0] || null;
      state.selectedId = next ? next.id : null;
      if (state.mode === 'source') { activeVideo = next ? next.video : null; pauseAllExcept(activeVideo); if (!next) drawFrame(null); }
    }
    applyOutputSize();
    refreshAll();
    toast(`使っていない素材 ${out.length} 個を、一覧から削除しました${part}\nCtrl+Z で戻せます。元のファイルは、消えません`, anchor, 3600);
    return out.length;
  }
  // 同じ動画ファイル（同じ PNG 連番）から作ったものか
  //   静止画は、同じ画像ファイルかどうか（置くたびに、1 枚だけの連番を作り直すので、連番では比べられない）
  const sameMedia = (a, b) => !!a && !!b && !a.gap && !b.gap && (a.still || b.still ? !!a.still && !!b.still && a.file === b.file : a.seq || b.seq ? a.seq === b.seq : a.file === b.file);
  // その素材を、タイムラインで使っている数
  const sourceUses = (s) => (s.snd ? aclips.filter((a) => a.snd && a.key === sepKeys.get(s.file)).length : allClips().filter((x) => sameMedia(x, s)).length);
  // タイムラインに置いた「まとめ」「プロジェクト」の中で使っている素材か（まとめると、タイムラインからは消えるが、使っている）
  function inGroups(s) {
    const n = nestOf(s), same = (r) => { const f = r.file || (r.files && r.files[0]); return !!f && (f === s.file || (!!s.file.size && f.name === s.file.name && f.size === s.file.size)); };
    const has = (doc) => (doc.media || []).some((m) => m.kind === 'nest' && (m.key === n.key || (m.doc && has(m.doc))));
    return [...new Set(allClips().map(nestOf).filter(Boolean))].some((g) => g !== n && (n ? has(g.doc) : !!g.res && [...g.res.values()].some((r) => r.state === 'ok' && same(r))));
  }
  const placeWhere = (s) => (s.snd ? '♪ の段（白い線の位置）に置く' : `タイムライン ${activeTid} の最後に置く`);

  // ====================================================================
  // クリップを切る（分割）
  // ====================================================================
  /*
   * コンポジションの現在位置で、クリップを 2 つに分ける。
   *   切れ目は、現在位置のフレームの頭（前のクリップ＝ひとつ前のフレームまで、後ろのクリップ＝いま映っているフレームから）。
   *   後ろのクリップは、同じ動画ファイルをもう 1 つ開いたもの（複製と同じ）。
   * 切っても、タイムラインの長さと、映る絵は変えない：
   *   ・元の動画の側の切れ目は、フレームの区切りに置く（イン点・アウト点と同じ決まり）
   *   ・伸縮している区間で、分けた長さがフレーム数に合わないときは、伸縮率をわずかに直して合わせる
   *   ・静止（フリーズ）の途中・前後は、同じ絵のまま分ける形がないので、切らない
   * splitPlan は、切れるかどうかと切り方を返すだけ（何も変えない）。
   */
  function splitPlan(tr, T) {
    buildPieces();
    const fps = settings.fps, k = Math.round(T * fps);
    const at = (f) => tr.pieces.find((p) => f >= p.f0 && f < p.f0 + p.frames);
    const q = at(k);
    if (!q) return { err: 'none' };
    const c = q.clip;
    if (c.gap || c.still) return { err: 'still', clip: c };
    const first = tr.pieces.find((p) => p.clip === c);
    if (k <= first.f0) return { err: 'edge', clip: c };
    const prev = at(k - 1);
    if (prev.type !== 'play') return { err: 'hold', clip: c };
    const plan = { clip: c, k, tLocal: (k - first.f0) / fps, holdStart: 0 };
    if (c.reverse) {
      // 逆再生：前のクリップ（先に映る方）が、元の動画の後ろ側。いま映っているフレームは、後ろのクリップに入れる
      if (clipSegments(c).length > 1) return { err: 'revkeys', clip: c };
      if (q !== prev) return { err: 'hold', clip: c };
      const b = srcBounds(c);
      let j = srcFrameAt(c, srcTimeInPiece(q, k / fps));
      if (b[j + 1] >= q.srcEnd - EPS) j--; // 引き伸ばしていて、まだ最後のフレームが映っているとき：前のクリップに 1 フレームは残す
      const s = b[j + 1];
      if (!(s > q.srcStart + EPS && s < q.srcEnd - EPS)) return { err: 'thin', clip: c };
      const kL = k - q.f0, kR = q.frames - kL;
      const fit = (len, n) => (playFrames(c, len / q.nominal) === n ? q.nominal : clamp(len / (n / fps), MIN_SPEED, MAX_SPEED));
      Object.assign(plan, { s, seg: q.seg, rev: true, speedL: fit(q.srcEnd - s, kL), speedR: fit(s - q.srcStart, kR) });
      return plan;
    }
    if (q === prev) {
      // 再生している区間の途中：いま映っているフレームの頭で切る
      const b = srcBounds(c);
      let j = srcFrameAt(c, srcTimeInPiece(q, k / fps));
      if (b[j] <= q.srcStart + EPS) j++; // 引き伸ばしていて、まだ区間の最初のフレームが映っているとき：前のクリップに 1 フレームは残す
      const s = b[j];
      if (!(s > q.srcStart + EPS && s < q.srcEnd - EPS)) return { err: 'thin', clip: c };
      const kL = k - q.f0, kR = q.frames - kL;
      const fit = (len, n) => (playFrames(c, len / q.nominal) === n ? q.nominal : clamp(len / (n / fps), MIN_SPEED, MAX_SPEED));
      Object.assign(plan, { s, seg: q.seg, speedL: fit(s - q.srcStart, kL), speedR: fit(q.srcEnd - s, kR) });
    } else if (q.type === 'play') {
      Object.assign(plan, { s: q.srcStart, speedR: q.nominal }); // キーの位置（区間の境目）
    } else if (q.key) {
      Object.assign(plan, { s: q.key.t, speedR: q.key.speed, holdStart: q.key.hold }); // キーの静止の直前：静止は、後ろのクリップの頭の静止になる
    } else return { err: 'hold', clip: c };
    return plan;
  }
  const SPLIT_ERR = {
    none: '現在位置（白い線）に、このトラックのクリップがありません',
    edge: 'クリップの先頭です。切りたい位置へ移動してから押してください',
    hold: '静止（フリーズ）しているところでは切れません。動いているところで切ってください',
    thin: 'ここでは切れません（元の動画の 1 フレームを、引き伸ばしているところです）',
    still: '静止画・空白は切れません（長さは、右端をドラッグして変えられます）',
    revkeys: '逆再生のクリップに速度のキーがあるときは、切れません',
    other: '現在位置（白い線）を、このクリップの上へ移動してから押してください',
  };
  // only：このクリップだけを対象にする（タイムラインのクリップのボタンから）。省くと、編集中のトラックで、現在位置にあるクリップ
  function cmdSplit(only, anchor) {
    if (blockedWhileRec()) return null;
    stop();
    buildPieces();
    const fps = settings.fps;
    const tr = only ? trackOf(only) : activeTrack();
    let T = state.progT;
    if (state.mode === 'source') {
      // ソース表示：いま映っているフレームの頭を、コンポジションの位置に直す
      const c = only || selectedClip();
      if (!c || !c.ready) { toast('切るクリップがありません', anchor); return null; }
      if (isBin(c)) { toast('素材は、切れません（タイムラインに置いたクリップを選んでから、押してください）', anchor); return null; }
      const s = srcBounds(c)[srcFrameAt(c, vTime(c.video))];
      const p = tr.pieces.find((x) => x.clip === c && x.type === 'play' && s >= x.srcStart - EPS && s < x.srcEnd - EPS);
      if (!p) { toast('イン点〜アウト点の間で、切りたい位置へ移動してから押してください', anchor); return null; }
      const off = Math.ceil(((s - p.srcStart) / p.speed) * fps - 1e-6);
      T = (p.f0 + (p.rev ? p.frames - off : off)) / fps; // 逆再生：そのフレームより前（元の動画の側）が映り始める位置
    }
    const plan = splitPlan(tr, T);
    if (!plan.err && only && plan.clip !== only) plan.err = 'other';
    if (plan.err) { toast(SPLIT_ERR[plan.err], anchor); return null; }
    const c = plan.clip, s = plan.s, tL = plan.tLocal;
    commit();
    if (tr.id !== activeTid) setActiveTrack(tr.id, false);
    const keys = c.keys.slice();
    const tfBefore = c.tfKeys.length ? tfAt(c, tL) : null;
    const r = cloneClip(c, () => { if (state.mode === 'program') seekProgram(state.progT); });
    // 読み込みを待たずに、タイムラインへ入れる（長さ・大きさは、同じファイルなので分かっている）
    Object.assign(r, { duration: c.duration, width: c.width, height: c.height, ready: true });
    r.sep = c.sep || null; // 音を分離しているクリップを切っても、両方とも分離したまま（同じ組。「分離をやめる」で、両方に音が戻る）
    updateClipGain(r);
    if (plan.rev) {
      // 逆再生：後ろのクリップ（後に映る方）は、元のイン点から切れ目まで。前のクリップは、切れ目から元のアウト点まで
      Object.assign(r, { in: c.in, out: s, holdStart: 0, holdEnd: c.holdEnd, startSpeed: plan.speedR, keys: [] });
      c.startSpeed = plan.speedL;
      c.keys = [];
      c.in = s; c.holdEnd = 0;
    } else {
    // 後ろのクリップ：切れ目から、元のアウト点まで
    Object.assign(r, {
      in: s, out: c.out, holdStart: plan.holdStart, holdEnd: c.holdEnd, startSpeed: plan.speedR,
      keys: keys.filter((x) => x.t > s + EPS).map((x) => ({ ...x, id: uid() })),
    });
    // 前のクリップ：元のイン点から、切れ目まで
    if (plan.seg) setSegSpeed(c, plan.seg, plan.speedL);
    c.keys = keys.filter((x) => x.t < s - EPS);
    c.out = s; c.holdEnd = 0;
    }
    // スライド（位置・スケール・回転）のキー：切れ目の値を、両方のクリップに持たせる（切れ目をまたぐ動きを保つ）
    if (tfBefore) {
      const eps = 0.5 / fps, all = c.tfKeys;
      const cut = (t) => ({ id: uid(), t, ...tfBefore, ease: false });
      c.tfKeys = all.filter((x) => x.t < tL - eps);
      if (all.some((x) => x.t >= tL - eps)) c.tfKeys.push(cut(tL));
      r.tfKeys = all.filter((x) => x.t > tL + eps).map((x) => ({ ...x, id: uid(), t: x.t - tL }));
      const on = all.find((x) => Math.abs(x.t - tL) <= eps);
      r.tfKeys.unshift(on ? { ...on, id: uid(), t: 0 } : cut(0));
    }
    // 不透明度のキー：切った所に、そこの値のキーを足して、見え方が変わらないようにする（音量のキーと同じ）
    if (c.opKeys.length) {
      const h = 0.5 / fps, ks = c.opKeys, L = ks.filter((k) => k.t < tL - h), Rk = ks.filter((k) => k.t >= tL - h);
      const tl = tL - 1 / fps, vl = opAt(c, tl), vr = opAt(c, tL);
      if (Rk.length && !L.some((k) => Math.abs(k.t - tl) < h)) L.push({ id: uid(), t: tl, v: vl });
      if (L.length && !Rk.some((k) => Math.abs(k.t - tL) < h)) Rk.unshift({ id: uid(), t: tL, v: vr });
      c.opKeys = volSort(L);
      r.opKeys = Rk.map((k) => ({ id: uid(), t: Math.max(0, k.t - tL), v: k.v }));
    }
    const list = tr.clips;
    list.splice(list.indexOf(c) + 1, 0, r);
    state.selectedId = r.id; state.selectedKeyId = null; state.selectedSeg = 0;
    // 伸縮している区間で、切れ目がフレームの数に合わなかったとき：合わせるために伸縮率を直したことを知らせる
    const fixed = plan.seg && (Math.abs(plan.speedL - plan.seg.speed) > 1e-9 || Math.abs(plan.speedR - plan.seg.speed) > 1e-9);
    toast(`${c.name}：${plan.k + 1} フレーム目の頭で切りました（Ctrl+Z で戻せます）` + (fixed ? `\n切れ目に合わせて、伸縮率を ${fmtStretch(plan.speedL)}・${fmtStretch(plan.speedR)} に直しました` : ''), anchor, fixed ? 4000 : 1800);
    if (state.mode === 'source') { activeVideo = r.video; pauseAllExcept(r.video); requestSeek(r.video, s); refreshAll(); }
    else { refreshAll(); seekProgram(plan.k / fps); }
    return r;
  }

  // ====================================================================
  // 描画: 素材（ソース）の一覧
  // ====================================================================
  /*
   * 左のパネル：素材（ソース）の一覧（版 1210zf から。それまでは、編集中のトラックのクリップの一覧だった）
   *   ・押す：選ぶ（ソース表示は、その素材を映す。「プロパティ」に、その素材のイン点・アウト点）
   *   ・コンポジションのタイムラインへドラッグ：そのトラックの、目印の線の位置に置く（startSourceDrag）
   *   ・ダブルクリック、＋：編集中のトラックの最後に置く
   *   ・♪：置いたときの音声の on / off（ソース表示で聞く音も）／ ✕：一覧から外す（置いたクリップは残る）
   *   ・スマホ用の画面：指ではドラッグで置けないので、選んでから、下の「＋ A に置く」で置く（renderMobileSrcActs）
   */
  const srcListEl = $('#srcList');
  // ---- 絞り込み（スマホ用の画面には、検索の欄がないので、いつも全部を出す）
  const srcFilterOn = () => !document.body.classList.contains('mobile') && (!!srcFilter.q.trim() || srcFilter.tags.size > 0);
  function srcMatches(c) {
    if (!srcFilterOn()) return true;
    const tags = srcTags(c), hay = [c.name, ...tags].map(tagNorm).join('\n');
    if (!tagNorm(srcFilter.q).split(/[\s,、]+/).filter(Boolean).every((w) => hay.includes(w.replace(/^#+(?=.)/, '')))) return false;
    const want = [...srcFilter.tags], kinds = want.filter((t) => SRC_KINDS.includes(t));
    if (kinds.length && !kinds.some((t) => tags.includes(t))) return false;
    return want.every((t) => SRC_KINDS.includes(t) || tags.includes(t));
  }
  const visibleSources = () => bin.filter(srcMatches);
  function clearSrcFilter(quiet) {
    srcFilter.q = ''; srcFilter.tags.clear();
    $('#srcSearch').value = '';
    if (!quiet) renderSourceList();
  }
  // 読み込んだ素材が、いまの絞り込みで見えないときは、絞り込みを解除する（読み込めていないように見えるため）
  function showAdded(list) {
    if (!srcFilterOn() || list.every(srcMatches)) return;
    clearSrcFilter(true);
    toast('読み込んだ素材を出すため、絞り込みを解除しました');
  }
  // 付いているタグの全部（自動のタグ → 自分で付けたタグ）と、それぞれの本数
  function allSrcTags() {
    const n = new Map();
    for (const c of bin) for (const t of srcTags(c)) n.set(t, (n.get(t) || 0) + 1);
    const own = [...n.keys()].filter((t) => !AUTO_TAGS.includes(t)).sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
    return [...AUTO_TAGS.filter((t) => n.has(t)), ...own].map((t) => [t, n.get(t)]);
  }
  // 一緒に選んでいる素材（一覧の順）。1 つだけのときは、その 1 つ。絞り込みで見えなくなったものは、入れない
  function pickedSources() {
    const sel = selectedClip();
    if (!isBin(sel) || !bin.includes(sel)) return [];
    if (srcPick.ids.size < 2 || !srcPick.ids.has(sel.id) || !srcMatches(sel)) return [sel];
    return bin.filter((c) => srcPick.ids.has(c.id) && srcMatches(c));
  }
  function clickSource(c, e) {
    const multi = !document.body.classList.contains('mobile');
    let next = c.id;
    if (multi && e.shiftKey) {
      const vis = visibleSources(), a = Math.max(0, vis.findIndex((x) => x.id === srcPick.anchor)), b = vis.indexOf(c);
      srcPick.ids = new Set(vis.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.id));
    } else if (multi && (e.ctrlKey || e.metaKey)) {
      const ids = new Set(pickedSources().map((x) => x.id));
      if (ids.has(c.id) && ids.size > 1) { ids.delete(c.id); next = ids.has(state.selectedId) ? state.selectedId : [...ids].pop(); } else ids.add(c.id);
      srcPick.ids = ids;
      srcPick.anchor = c.id;
    } else {
      srcPick.ids = new Set([c.id]);
      srcPick.anchor = c.id;
    }
    selectClip(next);
    setTab('clip'); // プロパティに、この素材の情報を出す
  }
  // ---- タグを付ける・外す
  function addTags(list, text) {
    const known = allSrcTags().map(([t]) => t);
    // 大文字・小文字、全角・半角だけが違うタグは、先にあるほうの書き方にそろえる
    const names = [...new Set(parseTags(text).map((t) => known.find((k) => tagNorm(k) === tagNorm(t)) || AUTO_TAGS.find((k) => tagNorm(k) === tagNorm(t)) || t))];
    const own = names.filter((t) => !AUTO_TAGS.includes(t));
    if (!names.length || blockedWhileRec()) return false;
    if (!own.length) { toast(`「${names.join('・')}」は、素材の種類から自動で付くタグです`); return false; }
    if (list.every((c) => own.every((t) => (c.tags || []).includes(t)))) { toast(`「${own.join('・')}」は、もう付いています`); return false; }
    commit();
    for (const c of list) c.tags = [...new Set([...(c.tags || []), ...own])];
    refreshAll();
    toast(`${list.length > 1 ? `${list.length} 個の素材に、` : ''}タグ「${own.join('・')}」を付けました`);
    return true;
  }
  function removeTag(list, t) {
    if (blockedWhileRec()) return;
    commit();
    for (const c of list) c.tags = (c.tags || []).filter((x) => x !== t);
    refreshAll();
  }
  // プロパティの「タグ」の欄。何個かを一緒に選んでいるときは、全部に付ける・外す
  function tagGroup() {
    const list = pickedSources(), n = list.length;
    const count = new Map();
    for (const c of list) for (const t of srcTags(c)) count.set(t, (count.get(t) || 0) + 1);
    const part = (t) => (count.get(t) < n ? el('small', {}, ` ${count.get(t)}/${n}`) : null);
    const inp = el('input', { type: 'text', id: 'tagInput', list: 'tagKnown', maxlength: 200, autocomplete: 'off', placeholder: 'タグ（例：S01 レイアウト）', 'aria-label': '付けるタグ' });
    const go = () => { if (addTags(list, inp.value)) { const f = $('#tagInput'); if (f) f.focus(); } else inp.select(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); go(); } });
    // 自分で付けたもの：外せる（「音声」「MP3」「WAV」は、1211a で自動のタグになった。前の版で、動画に付けてあったものは、外せるように）
    const mine = (t) => !AUTO_TAGS.includes(t) || !list.some((c) => autoTags(c).includes(t));
    const own = [...count.keys()].filter(mine).sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
    return el('div', { class: 'group', id: 'tagGroup' },
      el('div', { class: 'group-title' }, n > 1 ? `選んだ ${n} 個の素材のタグ` : 'タグ'),
      el('div', { class: 'tag-row' },
        ...AUTO_TAGS.filter((t) => count.has(t) && !mine(t)).map((t) => el('span', { class: 'tag auto', title: '素材の種類から、自動で付くタグです（外せません）' }, t, part(t))),
        ...own.map((t) => el('span', { class: 'tag' }, t, part(t), el('button', { type: 'button', title: `「${t}」を外す`, 'aria-label': `「${t}」を外す`, onclick: () => removeTag(list, t) }, '✕')))),
      el('div', { class: 'row tag-add' }, inp, el('button', { class: 'btn small', id: 'tagAddBtn', type: 'button', onclick: go }, '付ける'),
        el('datalist', { id: 'tagKnown' }, ...allSrcTags().filter(([t]) => !AUTO_TAGS.includes(t)).map(([t]) => el('option', { value: t })))),
      el('p', { class: 'note' }, '空白で区切ると、いくつかをまとめて付けられます。' + (document.body.classList.contains('mobile') ? '' : '左の一覧で、Ctrl（Mac は ⌘）か Shift を押しながら押すと、何個かの素材を一緒に選べます。')));
  }
  /*
   * ソースの一覧を、動画ビューの所まで広げる（パソコン用の画面）。もう一度押すか、Esc・W で戻る
   *   タイムラインとプロパティは、そのまま出ているので、広げたままタイムラインへドラッグして置ける。
   *   動画ビューが隠れるので、再生・録画・書き出しを始めたとき、動画ビューの上で使うツールをオンにしたときは、元の幅に戻す
   */
  const srcWideOn = () => document.body.classList.contains('src-wide') && !document.body.classList.contains('mobile');
  function setSrcWide(on) {
    if (on === document.body.classList.contains('src-wide')) return;
    if (on) {
      if (document.body.classList.contains('mobile') || blockedWhileRec()) return;
      if (state.exporting) { toast('書き出し中は使えません'); return; }
      stop();
      if (anno.on) setPencil(false);
      if (tfTool.on) setTfTool(false, true);
      if (maskTool.on) setMaskTool(false, true);
      if (textTool.on) setTextTool(false, true);
      if (fitViewOn()) setFitView(false);
    }
    document.body.classList.toggle('src-wide', on);
    const b = $('#srcWideBtn');
    b.textContent = on ? '元の幅に戻す' : '広げる';
    b.title = on ? '一覧を、元の幅に戻します（W / Esc）' : '一覧を、動画ビューの所まで広げて、ソースをたくさん出します（W）';
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    renderSourceList();
    const li = srcListEl.querySelector('.src-item.selected');
    if (li) li.scrollIntoView({ block: 'nearest' });
  }
  // 素材を、動画ビューで見る（一覧を元の幅に戻して、ソース表示で再生する）
  function viewSource(c) {
    if (!c.ready || blockedWhileRec()) return;
    setSrcWide(false);
    selectClip(c.id);
    setMode('source');
    setTab('clip');
    play();
  }
  // 広げた一覧の絵：マウスを左右に動かすと、その素材の始めから終わりまでの絵を出す（ソースタイムラインと同じ、作り置きの 14 枚）
  function hoverThumb(box, c) {
    const show = (url) => { if (url) { if (c.seq) box.style.setProperty('--thumb', `url(${url})`); else box.style.backgroundImage = `url(${url})`; } };
    box.addEventListener('pointermove', (e) => {
      if (!srcWideOn() || c.still || e.pointerType === 'touch' || e.buttons) return;
      const r = box.getBoundingClientRect();
      show(c.thumbs[clamp(Math.floor(((e.clientX - r.left) / r.width) * THUMB_N), 0, THUMB_N - 1)]);
    });
    box.addEventListener('pointerleave', () => show(c.thumb));
  }
  function renderSrcTools(shown) {
    for (const t of srcFilter.tags) if (!bin.some((c) => srcTags(c).includes(t))) srcFilter.tags.delete(t);
    const on = srcFilterOn();
    $('#srcTools').hidden = !bin.length && !srcWideOn();
    $('#srcTagBar').replaceChildren(
      ...allSrcTags().map(([t, n]) => el('button', { type: 'button', class: 'tag' + (srcFilter.tags.has(t) ? ' on' : '') + (AUTO_TAGS.includes(t) ? ' auto' : ''), 'aria-pressed': String(srcFilter.tags.has(t)), 'data-tag': t,
        title: srcFilter.tags.has(t) ? `「${t}」での絞り込みをやめる` : `「${t}」の付いた素材だけを出す`,
        onclick: () => { if (!srcFilter.tags.delete(t)) srcFilter.tags.add(t); renderSourceList(); } }, t, el('small', {}, ` ${n}`))),
      on ? el('button', { type: 'button', class: 'tag clear', id: 'srcFilterClear', title: '検索の言葉と、押したタグを消して、全部の素材を出します', onclick: () => clearSrcFilter() }, '✕ 解除') : '');
    $('#srcNone').hidden = !(on && bin.length && !shown);
  }
  $('#srcSearch').addEventListener('input', (e) => { srcFilter.q = e.target.value; renderSourceList(); });
  $('#srcSearch').addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing) { if (e.target.value) { e.preventDefault(); e.target.value = srcFilter.q = ''; renderSourceList(); } else e.target.blur(); } });
  $('#srcWideBtn').addEventListener('click', () => setSrcWide(!srcWideOn()));
  {
    const size = $('#srcSize'), set = () => srcListEl.style.setProperty('--card', size.value + 'px');
    try { const v = parseInt(localStorage.getItem('checkEditor.srcSize'), 10); if (v >= +size.min && v <= +size.max) size.value = v; } catch { /* 記憶できない環境 */ }
    set();
    size.addEventListener('input', () => { set(); try { localStorage.setItem('checkEditor.srcSize', size.value); } catch { /* 記憶できない環境 */ } });
  }
  function renderSourceList() {
    srcListEl.innerHTML = '';
    const mobile = document.body.classList.contains('mobile');
    const wide = srcWideOn(), shown = bin.filter(srcMatches).length, picks = pickedSources();
    renderSrcTools(shown);
    $('#unusedBtn').hidden = !bin.length;
    $('#unusedBtn').disabled = !unusedSources().length;
    $('#emptyHint').style.display = bin.length ? 'none' : '';
    $('#srcCount').textContent = bin.length ? (srcFilterOn() ? `(${shown} / ${bin.length})` : `(${bin.length})`) : '';
    $('#mobileSrcCount').textContent = $('#srcCount').textContent; // スマホ用の画面のタブ「ソース」にも、本数を出す
    bin.forEach((c, i) => {
      if (!srcMatches(c)) return;
      const n = c.ready ? clipOutFrames(c) : 0;
      const tags = wide ? srcTags(c) : c.tags || []; // 狭い一覧には、自分で付けたタグだけ（種類は、印で分かる）
      const trimmed = c.ready && !c.still && (c.in > 0.001 || c.out < c.duration - 0.001);
      const uses = sourceUses(c);
      const li = el('li', { class: 'clip-item src-item' + (c.id === state.selectedId ? ' selected' : '') + (picks.length > 1 && picks.includes(c) ? ' picked' : '') + (clipMenu && clipMenu.id === c.id ? ' menu-open' : ''), 'data-id': c.id,
        title: mobile ? '長押しでメニュー' : 'ドラッグで、コンポジションのタイムラインに置きます（ダブルクリックで、' + (c.snd ? '♪ の段の、白い線の位置に置く' : '編集中のトラックの最後に置く') + '）\n右クリックでメニュー' },
        el('div', { class: 'idx' }, String(i + 1)),
        el('div', { class: 'thumb' + (c.seq ? ' alpha' : ''), style: c.thumb ? (c.seq ? `--thumb:url(${c.thumb});` : `background-image:url(${c.thumb});`) : '' },
          el('div', { class: 'scrub-bar', hidden: !c.scrub || c.scrub.done, title: 'スクラブ用プレビューを準備中' },
            el('i', { style: `width:${c.scrub ? (c.scrub.progress * 100).toFixed(0) : 0}%` }))),
        el('div', { class: 'meta' },
          el('div', { class: 'name', title: c.name }, c.name),
          el('div', { class: 'dur' },
            el('span', { class: 'dur-frames', title: c.ready ? '置いたときの長さ（イン点〜アウト点。完成動画のフレーム数）' : '' }, c.ready ? `${n}フレーム` : c.failed ? '読み込めません' : '読み込み中…'),
            c.ready ? el('span', { class: 'dur-time' }, fmt(n / settings.fps)) : null,
            fpsBadge(c),
            c.still || c.snd ? null : audioBadge(c),
            c.snd ? el('span', { class: 'badge-seq snd', title: '音声ファイルです。タイムラインに置くと、♪ の段の、音のブロックになります' }, '音声')
              : c.still ? el('span', { class: 'badge-seq still', title: '静止画です。タイムラインに置くと、この長さの静止画のクリップになります（長さは、プロパティで変えられます）' }, '静止画')
              : nestOf(c) ? el('span', { class: 'badge-seq nest', title: nestOf(c).made ? 'タイムラインのクリップを、1 本にまとめたものです' : `プロジェクトファイルを、1 本の素材にしたものです${nestOf(c).newer ? '。\n元のプロジェクトが、読み込んだあとに保存されています（プロパティの「最新の内容に更新」）' : ''}` }, nestOf(c).newer ? '更新あり' : nestOf(c).made ? 'まとめ' : 'プロジェクト')
              : isMovSeq(c) ? (c.seq.mov.has ? el('span', { class: 'badge-seq', title: `${c.seq.mov.name}。透明の情報（アルファチャンネル）が付いています` }, 'アルファ') : null)
              : c.seq ? el('span', { class: 'badge-seq', title: `PNG 連番 ${c.seq.files.length} 枚・${c.seq.fps}fps` }, `連番 ${c.seq.fps}fps`) : null,
            trimmed ? el('span', { class: 'badge-flip', title: `置く範囲：${nearestBound(c, c.in) + 1}〜${nearestBound(c, c.out)} フレーム目（元は ${srcFrameCount(c)} フレーム）` }, 'in-out') : null,
            uses ? el('span', { class: 'badge-used', title: `タイムラインの ${uses} か所で使っています` }, `使用 ${uses}`) : inGroups(c) ? el('span', { class: 'badge-used', title: 'タイムラインの「まとめ」や「プロジェクト」の中で使っています' }, 'まとめの中') : null),
          tags.length ? el('div', { class: 'tag-row', title: `タグ：${tags.join('・')}` }, ...tags.map((t) => el('span', { class: 'tag' + (AUTO_TAGS.includes(t) ? ' auto' : '') }, t))) : null,
        ),
        el('div', { class: 'acts' },
          el('div', { class: 'acts-row' },
            wide ? el('button', { class: 'src-view', title: '動画ビューで見る（一覧を元の幅に戻して、再生します）', disabled: !c.ready, onclick: (e) => { e.stopPropagation(); viewSource(c); } }, '▶') : null,
            el('button', { class: 'src-add', title: placeWhere(c), disabled: !c.ready, onclick: (e) => { e.stopPropagation(); placeSource(c, null, null, { anchor: e.currentTarget }); } }, '＋'),
            c.still || c.snd ? null : c.hasAudio === false
              ? el('button', { class: 'audio-off', disabled: true, title: isMovSeq(c) && c.seq.mov.audio ? '音声none（この形式の QuickTime の音声は、読み込みません）' : '音声none（この動画には音声が入っていません）' }, '♪')
              : el('button', { class: c.muted ? 'audio-off' : '', title: (audioPicks(c).length > 1 ? `一緒に選んでいる素材を、まとめて ` : '') + (c.muted ? '音声on（置いたクリップの音声を、はじめから on にする）' : '音声off'), onclick: (e) => { e.stopPropagation(); toggleSourceAudio(c, e.currentTarget); } }, '♪'),
            el('button', { class: 'src-del', title: '素材の一覧から外す（タイムラインに置いたクリップは、そのまま）', onclick: (e) => { e.stopPropagation(); removeSource(c.id, e.currentTarget); } }, '✕')),
        ),
      );
      attachClipMenu(li, c.id);
      hoverThumb(li.querySelector('.thumb'), c);
      li.addEventListener('click', (e) => clickSource(c, e));
      // ダブルクリックで置くのは、パソコン用の画面だけ（スマホ用は、続けて 2 回押しただけで増えてしまうので、下の「＋ A に置く」で置く）
      li.addEventListener('dblclick', (e) => { if (!e.target.closest('.acts') && !document.body.classList.contains('mobile')) placeSource(c, null, null, {}); });
      li.addEventListener('pointerdown', (e) => { if (!e.target.closest('.acts')) startSourceDrag(e, c); });
      srcListEl.append(li);
    });
    renderMobileSrcActs();
  }
  /*
   * 素材を、コンポジションのタイムラインへドラッグして置く（パソコン用の画面。マウス・ペン）
   *   動かし始めたら（6px）、コンポジション表示に切り替えて、タイムラインを出す。
   *   落とす場所は、マウスのある段（トラック）の、目印の線の位置（クリップとクリップの間・最後）。タイムラインの外で離すと、何もしない
   */
  function startSourceDrag(e, c) {
    // 指（タッチ）では、ドラッグしない（一覧のスクロールと取り違えるため。指では、長押しのメニュー・プロパティの「タイムラインに置く」で置く）
    if (e.button !== 0 || e.pointerType === 'touch' || document.body.classList.contains('mobile')) return;
    const x0 = e.clientX, y0 = e.clientY;
    let on = false, dead = false, target = null;
    // 一緒に選んでいる素材をドラッグしたときは、全部を、一覧の順に続けて置く
    const picks = pickedSources(), list = picks.length > 1 && picks.includes(c) ? picks : [c];
    const ghost = el('div', { class: 'src-ghost' }, c.thumb && !c.seq ? el('i', { style: `background-image:url(${c.thumb})` }) : null, el('span', {}, c.name), list.length > 1 ? el('b', {}, `ほか ${list.length - 1} 個`) : null);
    const mark = el('div', { class: 'drop-mark' });
    const clear = () => { mark.remove(); for (const l of progTrack.querySelectorAll('.drop-lane')) l.classList.remove('drop-lane'); };
    let last = null;
    const scroller = laneAutoScroll(() => { if (last && !dead) mv(last); });
    const mv = (ev) => {
      last = ev;
      if (dead) { window.removeEventListener('pointermove', mv); return; }
      if (!on) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        if (blockedWhileRec()) { dead = true; return; }
        if (!c.ready) { dead = true; toast(c.failed ? `${c.name}：読み込めなかった素材は、置けません` : `${c.name}：読み込みが終わってから、ドラッグしてください`); return; }
        on = true;
        closeClipMenu();
        stop();
        if (c.snd) sndDrag = true; // ♪ の段を出す（まだないとき）
        if (state.mode !== 'program') setMode('program'); else if (c.snd) renderProgramTimeline();
        if (c.snd) revealLane(progTrack.querySelector('.alane'));
        document.body.append(ghost);
        document.body.classList.add('src-dragging');
      }
      ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 10}px)`;
      // マウスが、タイムラインの段の上にあるか（左右は、見えている範囲の中）
      const box = progTrack.getBoundingClientRect(), view = tlZoom.z > 1 ? tlViewRect() : { left: box.left, right: box.right };
      const lanes = c.snd ? [...progTrack.querySelectorAll('.lane, .alane')] : [...progTrack.querySelectorAll('.lane')].filter((l) => l._track);
      const sr = progScroll.getBoundingClientRect(), vTop = Math.max(box.top, sr.top), vBottom = Math.min(box.bottom, sr.top + progScroll.clientHeight); // 縦も、見えている範囲の中
      const inside = lanes.length && ev.clientY >= vTop - 4 && ev.clientY <= vBottom + 4 && ev.clientX >= view.left - 4 && ev.clientX <= view.right + 4;
      clear();
      target = null;
      if (!inside) { scroller.stop(); hideTip(); return; }
      scroller.at(ev.clientY);
      const lane = lanes.find((l) => ev.clientY < l.getBoundingClientRect().bottom + 2) || lanes[lanes.length - 1];
      if (c.snd) { // 音声ファイル：♪ の段の、マウスのある時刻から。映像の段の上では、空いている ♪ の段へ
        const D = tlDur(), F = Math.round((totalDur || D) * settings.fps);
        const f = D > 0 ? clamp(Math.round(((ev.clientX - box.left) / box.width) * D * settings.fps), 0, Math.max(0, F - 1)) : 0, t = f / settings.fps;
        const at = lane._atrack || freeAtrack(t, c.out - c.in), al = progTrack.querySelector(`.alane[data-atrack="${at.id}"]`);
        target = { snd: true, at, t };
        al.classList.add('drop-lane');
        al.append(mark);
        mark.style.left = (D > 0 ? (t / D) * box.width : 0) + 'px';
        showTip(ev.clientX, vTop, `音声トラック ${atrackName(at)}：${f + 1} フレーム目から（${Math.max(1, toFrames(c.out - c.in))} フレーム）`);
        return;
      }
      const blocks = [...lane.querySelectorAll('.pclip')].map((b) => { const q = b.getBoundingClientRect(); return { clip: b._clip, left: q.left, right: q.right, mid: (q.left + q.right) / 2 }; });
      const before = blocks.find((o) => ev.clientX < o.mid) || null;
      const endX = blocks.length ? Math.max(...blocks.map((o) => o.right)) : box.left;
      target = { track: lane._track, before: before ? before.clip : null };
      lane.classList.add('drop-lane');
      lane.append(mark);
      mark.style.left = ((before ? before.left : endX) - box.left) + 'px';
      showTip(ev.clientX, vTop, `タイムライン ${lane._track.id}：${before ? `「${before.clip.name}」の前へ置く` : '最後へ置く'}`);
    };
    window.addEventListener('pointermove', mv);
    const up = (ev) => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const was = on, t = target;
      dead = true;
      scroller.stop();
      ghost.remove();
      clear();
      hideTip();
      document.body.classList.remove('src-dragging');
      const lane0 = sndDrag;
      sndDrag = false;
      if (!was || !t || ev.type === 'pointercancel') { if (lane0) renderProgramTimeline(); return; }
      // 音声ファイルと、映像の素材を、一緒に選んでいるとき：音声は ♪ の段へ、映像はタイムラインへ
      const snds = list.filter((x) => x.snd && x.ready), pics = list.filter((x) => !x.snd);
      if (t.snd) {
        const n = placeSounds(snds, { t: t.t, at: t.at, go: true });
        let k = 0;
        for (const x of pics) if (x.ready && placeSource(x, null, null, { noCommit: true })) k++;
        if (list.length > 1) toast(`${n} 個の音声を ♪ の段に${k ? `、${k} 個の素材を、タイムライン ${activeTid} の最後に` : ''}置きました` + (n + k < list.length ? `（読み込めていない ${list.length - n - k} 個は、置いていません）` : ''));
        return;
      }
      let at = t.before ? t.track.clips.indexOf(t.before) : t.track.clips.length;
      if (at < 0) at = t.track.clips.length;
      const ready = pics.filter((x) => x.ready);
      const t0 = t.track.clips.slice(0, at).reduce((m, x) => m + (x.ready ? clipOutFrames(x) : 0), 0) / settings.fps; // 音声を一緒に置く位置：映像の、置いた所
      let done = 0;
      for (const x of ready) if (placeSource(x, t.track, at + done, { go: done === ready.length - 1, noCommit: done > 0 })) done++;
      if (snds.length) { buildPieces(); done += placeSounds(snds, { t: t0, noCommit: done > 0 }); }
      if (list.length > 1) toast(`${done} 個の素材を、タイムライン ${t.track.id}${snds.length ? ' と ♪ の段' : ''} に置きました` + (done < list.length ? `（読み込めていない ${list.length - done} 個は、置いていません）` : ''));
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  /*
   * 素材のメニュー：一覧の素材を右クリック、または指で長押し（0.5 秒）して出す
   *   タイムラインに置く、音声 on / off、一覧から外す
   *   音声は、押してもメニューを開いたままにする（続けて切り替えられるように）。画面のほかの所を押すと閉じる
   *   （タイムラインに置いたクリップの操作は、タイムラインのクリップを右クリックして出すボタン。openTlActs）
   */
  const CLIP_MENU_HOLD = 500;
  let clipMenu = null; // { el, id, armed }
  function closeClipMenu() {
    if (!clipMenu) return;
    clipMenu.el.remove();
    clipMenu = null;
    $$('.clip-item.menu-open').forEach((x) => x.classList.remove('menu-open'));
  }
  function renderClipMenu() {
    if (!clipMenu) return;
    const c = clipById.get(clipMenu.id);
    if (!c || !bin.includes(c)) { closeClipMenu(); return; }
    const item = (icon, label, stateText, fn, opt = {}) => {
      const b = el('button', { class: (opt.on ? 'on ' : '') + (opt.danger ? 'danger' : ''), disabled: !!opt.disabled, role: 'menuitem' },
        el('span', { class: 'cm-icon' }, icon), el('span', {}, label), stateText ? el('span', { class: 'cm-state' }, stateText) : null);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!clipMenu || !clipMenu.armed) return; // 長押しの指を離した時の誤操作を防ぐ
        if (blockedWhileRec()) { closeClipMenu(); return; }
        fn();
      });
      return b;
    };
    const id = c.id;
    clipMenu.el.replaceChildren(...[
      el('div', { class: 'cm-title' }, `${bin.indexOf(c) + 1}. ${c.name}`),
      item('＋', placeWhere(c), '', () => { closeClipMenu(); placeSource(clipById.get(id), null, null, {}); }, { disabled: !c.ready }),
      c.still || c.snd ? null : c.hasAudio === false
        ? item('♪', '音声', 'なし', () => {}, { disabled: true })
        : item('♪', audioPicks(c).length > 1 ? `音声（選んだ ${audioPicks(c).length} 個）` : '音声', c.muted ? 'off' : 'on', () => { toggleSourceAudio(c); renderClipMenu(); }, { on: !c.muted }),
      document.body.classList.contains('mobile') ? null : item('#', 'タグを付ける', '', () => { closeClipMenu(); if (!srcPick.ids.has(id)) srcPick.ids.clear(); selectClip(id); setTab('clip'); const f = $('#tagInput'); if (f) f.focus(); }, { disabled: !c.ready }),
      el('div', { class: 'cm-sep' }),
      item('✕', '素材の一覧から外す', '', () => { closeClipMenu(); removeSource(id); }, { danger: true }),
    ].filter(Boolean));
  }
  function openClipMenu(id, x, y) {
    closeClipMenu();
    const c = clipById.get(id);
    if (!c || !bin.includes(c) || blockedWhileRec()) return;
    const box = el('div', { class: 'clip-menu', role: 'menu' });
    clipMenu = { el: box, id, armed: false };
    if (state.selectedId !== id) selectClip(id);
    document.body.append(box);
    renderClipMenu();
    const li = document.querySelector(`.clip-item[data-id="${id}"]`);
    if (li) li.classList.add('menu-open');
    // 指（カーソル）の真下には置かない：上に出し、入らなければ下に出す
    const r = box.getBoundingClientRect();
    const W = window.innerWidth, H = window.innerHeight;
    let top = y - r.height - 14;
    if (top < 8) top = Math.min(y + 18, H - r.height - 8);
    box.style.left = clamp(x - r.width / 2, 8, Math.max(8, W - r.width - 8)) + 'px';
    box.style.top = Math.max(8, top) + 'px';
    // 開いた時の指・ボタンを離してから、押せるようにする
    const m = clipMenu;
    const arm = () => { setTimeout(() => { m.armed = true; }, 60); window.removeEventListener('pointerup', arm, true); window.removeEventListener('pointercancel', arm, true); };
    window.addEventListener('pointerup', arm, true);
    window.addEventListener('pointercancel', arm, true);
    setTimeout(() => { m.armed = true; }, 900);
  }
  document.addEventListener('pointerdown', (e) => { if (clipMenu && clipMenu.armed && !clipMenu.el.contains(e.target)) closeClipMenu(); }, true);
  window.addEventListener('resize', closeClipMenu);
  window.addEventListener('blur', closeClipMenu);
  function attachClipMenu(elm, id) {
    let timer = null, sx = 0, sy = 0, fired = false;
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    elm.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.acts')) return;
      fired = false; sx = e.clientX; sy = e.clientY;
      cancel();
      // マウスの長押しでは出さない（素材は、押したまま動かしてタイムラインへ置くので、動かす前に出てしまう。マウスは右クリックで出す）
      if (e.pointerType === 'mouse') return;
      timer = setTimeout(() => { timer = null; fired = true; openClipMenu(id, sx, sy); }, CLIP_MENU_HOLD);
    });
    elm.addEventListener('pointermove', (e) => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
    ['pointerup', 'pointercancel', 'pointerleave', 'dragstart'].forEach((ev) => elm.addEventListener(ev, cancel));
    elm.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.acts')) return;
      e.preventDefault();
      cancel();
      if (!(clipMenu && clipMenu.id === id && fired)) openClipMenu(id, e.clientX || sx, e.clientY || sy); // Android は長押しで contextmenu も来る
      fired = true;
    });
    // 長押しでメニューを出した後の click では、選択や移動をしない
    elm.addEventListener('click', (e) => { if (fired) { fired = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  }

  // クリップの元のフレームレート（連番は「連番 24fps」の印があるので出さない。静止画・空白にはフレームレートがない）
  // QuickTime のアルファの読み方（ストレート・合成済み）。同じファイルを使っているクリップ全部に効く
  function movAlphaGroup(c) {
    const m = c.seq.mov, NAME = { straight: 'ストレート', premul: '合成済み' };
    const btn = (mode, text, title) => el('button', { class: 'btn' + (m.mode === mode ? ' on' : ''), 'data-alpha': mode, 'aria-pressed': String(m.mode === mode), title, onclick: () => setMovAlpha(c.seq, mode) }, text);
    return el('div', { class: 'group', id: 'movAlpha' },
      el('div', { class: 'group-title' }, 'アルファの読み方'),
      el('div', { class: 'speed-presets' },
        btn('auto', `自動（${NAME[m.guess]}）`, 'ファイルの絵を何枚か見て、決めたもの'),
        btn('straight', 'ストレート', '色と透明を、別々に持っているもの'),
        btn('premul', '合成済み', '色が、黒の背景と混ぜてあるもの（After Effects の「合成チャンネル」。プリマルチプライ）')),
      el('p', { class: 'note' }, '輪郭に黒いふちが出るときは「合成済み」、輪郭が明るくにじむときは「ストレート」にしてください。'));
  }
  function setMovAlpha(seq, mode) {
    if (blockedWhileRec() || seq.mov.mode === mode) return;
    markProjectDirty();
    if (window.QuickTime.setAlpha(seq, mode)) {
      stop();
      const redo = new Set();
      for (const c of everyClip()) {
        if (c.seq !== seq) continue;
        for (const v of [c.video, c.pipVideo]) if (v) v.currentTime = v.currentTime; // 絵を、読み直す
        redo.add(c);
      }
      const first = [...redo][0];
      if (first) genSeqThumbs(first).then(() => { for (const c of redo) { c.thumbs = first.thumbs; c.thumb = first.thumb; } refreshAll({ skipInspector: true }); });
    }
    refreshAll();
  }
  function fpsBadge(c) {
    if (!c.ready || (c.seq && !isMovSeq(c) && !isComp(c)) || c.still || c.gap) return null;
    const f = srcFps(c);
    return f ? el('span', { class: 'badge-fps', title: `元の動画のフレームレート：${f}fps` + (Math.abs(f - settings.fps) > 0.01 ? `（完成動画は ${settings.fps}fps）` : '') }, `${f}fps`) : null;
  }
  // スマホ用：選んだ素材を、タイムラインに置く・一覧から外す（一覧のボタンは、マウスを乗せないと出ないため。指では、ドラッグで置けない）
  const mobileBtn = (text, title, fn, disabled) => { const b = el('button', { class: 'btn small', title, disabled: !!disabled }, text); onTap(b, () => { if (!blockedWhileRec()) fn(b); }); return b; };
  function renderMobileSrcActs() {
    const box = $('#mobileSrcActs');
    box.innerHTML = '';
    const c = selectedClip();
    if (!isBin(c)) return;
    box.append(
      el('span', { class: 'name' }, `${bin.indexOf(c) + 1}. ${c.name}`, fpsBadge(c)),
      mobileBtn(`＋ ${c.snd ? '♪' : activeTid} に置く`, placeWhere(c), (b) => placeSource(c, null, null, { anchor: b }), !c.ready),
      mobileBtn('✕ 外す', '素材の一覧から外す（タイムラインに置いたクリップは、そのまま）', (b) => removeSource(c.id, b)),
    );
  }
  // スマホ用：タイムラインで選んだクリップの順番と削除（タイムラインのクリップのボタンは、右クリックで出すので、指では出せない）
  function renderMobileTlActs() {
    const box = $('#mobileTlActs');
    box.innerHTML = '';
    const c = selectedClip();
    if (!c || isBin(c) || !document.body.classList.contains('mobile')) return;
    const i = clips.indexOf(c);
    box.append(
      el('span', { class: 'name' }, `${activeTid}-${i + 1}. ${c.name}`, fpsBadge(c)),
      mobileBtn('←', '前へ', (b) => moveClip(c.id, i - 1, b), i === 0),
      mobileBtn('→', '後ろへ', (b) => moveClip(c.id, i + 2, b), i === clips.length - 1),
      mobileBtn('✕ 削除', 'このクリップを、タイムラインから削除', (b) => removeClip(c.id, b)),
    );
  }

  // ====================================================================
  // 描画: インスペクタ（クリップ）
  // ====================================================================
  function numInput(value, { step = 0.01, min, max, width = 70, onchange }) {
    const inp = el('input', { type: 'number', step, class: 'num', style: `width:${width}px`, value: round3(value) });
    if (min != null) inp.min = min;
    if (max != null) inp.max = max;
    inp.addEventListener('change', () => { const v = parseFloat(inp.value); if (isFinite(v)) onchange(v); });
    return inp;
  }
  function timeInput(value, onchange) {
    const inp = el('input', { type: 'text', value: fmt(value), title: '分:秒 または 秒で入力' });
    inp.addEventListener('change', () => { const v = parseTime(inp.value); if (isFinite(v)) onchange(v); else inp.value = fmt(value); });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    return inp;
  }
  // スライダーは伸縮率の対数（中央付近が 1倍）
  const speedToSlider = (s) => Math.log2(1 / s);
  const sliderToSpeed = (v) => 1 / Math.pow(2, v);

  function renderInspector() {
    const box = $('#clipInspector');
    const c = selectedClip();
    box.innerHTML = '';
    { const a = selAclip(); if (a) { renderAclipInspector(box, a); return; } }
    if (!c) { box.append(el('p', { class: 'muted' }, bin.length ? '素材（左の一覧）か、タイムラインのクリップを選択してください。' : 'クリップを選択してください。')); return; }
    if (!c.ready) { box.append(el('p', { class: 'muted' }, c.failed ? '読み込めませんでした。' : '読み込み中…')); return; }
    const isSrc = isBin(c); // 素材（左の一覧）：情報と、置く範囲（イン点・アウト点）だけ。伸縮・反転・スライドなどは、タイムラインに置いたクリップで
    // 静止画の長さ（素材：タイムラインに置いたときの長さ。タイムラインのクリップ：そのクリップの長さ）
    const stillLenGroup = () => {
      const inp = numInput(Math.max(1, clipOutFrames(c)), { step: 1, min: 1, max: 100000, width: 80, onchange: (v) => { commitLen(c); setStillDuration(c, clamp(Math.round(v), 1, 100000) / settings.fps); refreshAll(); } });
      inp.id = 'stillLen';
      return el('div', { class: 'group', id: 'stillLenGroup' },
        el('div', { class: 'group-title' }, c.gap ? '空白の長さ' : '静止画の長さ'),
        el('div', { class: 'row' }, el('span', { class: 'lbl' }, '長さ'), el('div', { class: 'time-field' }, inp, el('span', { class: 'muted' }, `フレーム（${fmt(clipOutDuration(c))}・${settings.fps}fps）`))),
        el('p', { class: 'note' }, isSrc
          ? 'タイムラインに置いたときの長さです。置いたあとは、タイムラインのクリップの右端をドラッグしても変えられます。'
          : 'タイムラインのクリップの右端をドラッグしても、変えられます。'));
    };
    // 空白（何も映らない区間）：長さだけ
    if (c.gap && !isSrc) {
      box.append(
        el('div', { class: 'group', id: 'gapInfo' },
          el('div', { class: 'group-title' }, '空白'),
          el('dl', { class: 'kv' },
            el('dt', {}, '種類'), el('dd', {}, '空白（何も映らない区間）'),
            el('dt', {}, '完成時の長さ'), el('dd', {}, `${clipOutFrames(c)} フレーム（${fmt(clipOutDuration(c))}・${settings.fps}fps）`)),
          el('p', { class: 'note' }, 'この区間は、このトラックには何も映りません（ほかのトラックのクリップは、そのまま映ります）。タイムラインの「＋ 空白」で置けます。いらなくなったら、右クリックで出る ✕ で削除できます。')),
        stillLenGroup());
      return;
    }
    if (isSrc && c.still) {
      const uses = sourceUses(c);
      box.append(
        el('div', { class: 'group' },
          el('div', { class: 'group-title' }, el('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, c.name), el('span', { class: 'src-tag', title: '左の一覧の素材です。タイムラインに置くと、クリップになります' }, '素材')),
          el('dl', { class: 'kv' },
            el('dt', {}, '種類'), el('dd', {}, '静止画'),
            el('dt', {}, '解像度'), el('dd', {}, `${c.width} × ${c.height}`),
            el('dt', {}, '置いたときの長さ'), el('dd', {}, `${clipOutFrames(c)} フレーム（${fmt(clipOutDuration(c))}・${settings.fps}fps）`))),
        tagGroup(),
        ...[pickedAudioGroup()].filter(Boolean),
        stillLenGroup(),
        el('div', { class: 'group' },
          el('div', { class: 'group-title' }, 'タイムラインに置く'),
          el('div', { class: 'row' },
            el('button', { class: 'btn primary', id: 'srcPlaceBtn', title: 'この静止画を、編集中のトラックの最後に置きます', onclick: (e) => placeSource(c, null, null, { anchor: e.currentTarget }) }, `＋ タイムライン ${activeTid} の最後に置く`)),
          el('p', { class: 'note' }, `左の一覧から、コンポジションのタイムラインへドラッグしても置けます（置きたいトラックの、置きたい位置へ）。静止画のクリップとして置かれます。同じ素材を、何度でも置けます。${uses ? `いま、タイムラインの ${uses} か所で使っています。` : ''}反転・スライド・キーイングなどは、置いたあと、タイムラインのクリップを選んで変えます。`)));
      return;
    }

    const segs = clipSegments(c);
    if (state.selectedSeg >= segs.length) state.selectedSeg = segs.length - 1;
    const seg = segs[state.selectedSeg];

    // 基本情報
    box.append(el('div', { class: 'group' },
      el('div', { class: 'group-title' }, el('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, c.name), isSrc ? el('span', { class: 'src-tag', title: '左の一覧の素材です。タイムラインに置くと、クリップになります' }, '素材') : null),
      // 静止画：元の長さ・使用範囲はない（絵が 1 枚あるだけ）
      c.still ? el('dl', { class: 'kv' },
        el('dt', {}, '種類'), el('dd', {}, c.ink ? '静止画（鉛筆の書き込み）' : '静止画'),
        el('dt', {}, '解像度'), el('dd', {}, `${c.width} × ${c.height}`),
        el('dt', {}, '完成時の長さ'), el('dd', {}, `${clipOutFrames(c)} フレーム（${fmt(clipOutDuration(c))}・${settings.fps}fps）`),
      ) : el('dl', { class: 'kv' },
        ...(c.snd ? [el('dt', {}, '種類'), el('dd', {}, '音声')] : []),
        ...(nestOf(c) ? [el('dt', {}, '種類'), el('dd', {}, nestOf(c).made ? 'まとめ' : 'プロジェクト')] : []),
        ...(isMovSeq(c) ? [el('dt', {}, '形式'), el('dd', {}, c.seq.mov.name + (c.seq.mov.has ? '（アルファ付き）' : ''))] : []),
        el('dt', {}, '元の長さ'), el('dd', {}, `${srcFrameCount(c)} フレーム（${fmt(c.duration)}${srcFps(c) ? `・${srcFps(c)}fps` : ''}）`),
        ...(c.snd ? [] : [el('dt', {}, '解像度'), el('dd', {}, `${c.width} × ${c.height}`)]),
        el('dt', {}, '使用範囲'), el('dd', {}, `${nearestBound(c, c.in) + 1}〜${nearestBound(c, c.out)} フレーム目（計 ${nearestBound(c, c.out) - nearestBound(c, c.in)}）`),
        el('dt', {}, isSrc ? '置いたときの長さ' : '完成時の長さ'), el('dd', {}, `${clipOutFrames(c)} フレーム（${fmt(clipOutDuration(c))}・${settings.fps}fps）`),
      ),
    ));

    if (nestOf(c)) box.append(nestGroup(c));
    if (isMovSeq(c) && c.seq.mov.has) box.append(movAlphaGroup(c));
    if (isSrc) box.append(...[tagGroup(), pickedAudioGroup()].filter(Boolean));
    if (c.still) box.append(stillLenGroup());
    // トリム
    const trim = el('div', { class: 'group' },
      el('div', { class: 'group-title' }, 'in点とout点',
        el('button', { class: 'btn small', onclick: () => { commit(); cutRange(c, 'in', () => { c.in = 0; }); cutRange(c, 'out', () => { c.out = c.duration; }); refreshAll(); } }, 'リセット')),
      el('div', { class: 'row' }, el('span', { class: 'lbl' }, 'イン点'),
        el('div', { class: 'time-field' },
          numInput(nearestBound(c, c.in) + 1, { step: 1, min: 1, max: srcFrameCount(c), width: 64, onchange: (v) => { commit(); cutRange(c, 'in', () => setIn(c, srcBounds(c)[clamp(Math.round(v) - 1, 0, srcFrameCount(c) - 1)])); refreshAll(); } }),
          el('span', { class: 'muted', title: fmt(c.in) }, 'フレーム目から'),
          el('button', { class: 'btn small', title: 'いま映っているフレームをイン点に (i)', onclick: () => cmdSetIn() }, '現在位置'))),
      el('div', { class: 'row' }, el('span', { class: 'lbl' }, 'アウト点'),
        el('div', { class: 'time-field' },
          numInput(nearestBound(c, c.out), { step: 1, min: 1, max: srcFrameCount(c), width: 64, onchange: (v) => { commit(); cutRange(c, 'out', () => setOut(c, srcBounds(c)[clamp(Math.round(v), 1, srcFrameCount(c))])); refreshAll(); } }),
          el('span', { class: 'muted', title: fmt(c.out) }, 'フレーム目まで'),
          el('button', { class: 'btn small', title: 'いま映っているフレームをアウト点に（そのフレームまで使う） (o)', onclick: () => cmdSetOut() }, '現在位置'))),
      el('p', { class: 'note' }, `頭 ${nearestBound(c, c.in)} フレーム / お尻 ${srcFrameCount(c) - nearestBound(c, c.out)} フレーム をカット中。「現在位置」は、いま映っているフレームから（イン点）／ いま映っているフレームまで（アウト点）です。`),
    );
    if (!c.still) box.append(trim); // 静止画には、イン点・アウト点・伸縮・フリーズがない（長さは、上の「静止画の長さ」）
    if (isSrc) {
      const uses = sourceUses(c);
      box.append(el('div', { class: 'group' },
        el('div', { class: 'group-title' }, 'タイムラインに置く'),
        el('div', { class: 'row' },
          el('button', { class: 'btn primary', id: 'srcPlaceBtn', title: c.snd ? 'イン点〜アウト点の範囲を、♪ の段の、白い線の位置に置きます' : 'イン点〜アウト点の範囲を、編集中のトラックの最後に置きます', onclick: (e) => placeSource(c, null, null, { anchor: e.currentTarget }) }, `＋ ${placeWhere(c)}`)),
        el('p', { class: 'note' }, `左の一覧から、コンポジションのタイムラインへドラッグしても置けます（${c.snd ? '♪ の段の、置きたい位置へ' : '置きたいトラックの、置きたい位置へ'}）。置くのは、イン点〜アウト点の範囲です。同じ素材を、何度でも置けます。${uses ? `いま、タイムラインの ${uses} か所で使っています。` : ''}伸縮率・反転・スライドなどは、置いたあと、タイムラインのクリップを選んで変えます。`)));
      return;
    }

    // 区間（速度）。速度のキーを隠している間は、クリップ全体の伸縮率（キーを持っているクリップだけ、区間ごと）
    const speedKeysUi = SPEED_KEYS || c.keys.length > 0;
    const segGroup = el('div', { class: 'group' },
      el('div', { class: 'group-title' }, speedKeysUi ? 'キー区間のタイミング' : 'クリップの伸縮率（速度）',
        el('button', { class: 'btn small', title: speedKeysUi ? '全区間を伸縮率1倍に戻す（静止も解除）' : '伸縮率を1倍に戻す（静止も解除）', onclick: () => {
          commitLen(c); c.startSpeed = 1; c.keys.forEach((k) => { k.speed = 1; k.hold = 0; }); c.holdStart = c.holdEnd = 0; refreshAll();
        } }, speedKeysUi ? '全部1倍に' : '1倍に戻す')),
    );
    if (segs.length === 1 && SPEED_KEYS) segGroup.append(el('p', { class: 'note' }, 'k キーでキーを打つと、キーとキーの間の区間ごとに伸縮率（長さ）を変えられます。キーがなくてもクリップ全体の伸縮率は変えられます。'));
    // 区間セレクタ
    if (segs.length > 1) {
      const sel = el('select', { onchange: (e) => { state.selectedSeg = +e.target.value; state.selectedKeyId = segs[state.selectedSeg].startKey?.id ?? null; refreshAll(); } },
        segs.map((s, i) => el('option', { value: i, selected: i === state.selectedSeg }, `区間 ${i + 1}: ${nearestBound(c, s.a) + 1}〜${nearestBound(c, s.b)} フレーム目（尺${fmtStretch(s.speed)}）`)));
      sel.style.width = '100%';
      segGroup.append(sel);
    }
    if (seg) {
      const srcLen = seg.b - seg.a;
      const outLen = srcLen / seg.speed;
      const cls = Math.abs(seg.speed - 1) < 0.005 ? 'same' : seg.speed < 1 ? '' : 'fast';
      const slider = el('input', { type: 'range', min: speedToSlider(MAX_SPEED), max: speedToSlider(MIN_SPEED), step: 0.01, value: speedToSlider(seg.speed) });
      const speedLabel = el('span', { style: 'min-width:48px;text-align:right;font-variant-numeric:tabular-nums' }, fmtStretch(seg.speed));
      let sliderCommitted = false, slideHold = null;
      slider.addEventListener('input', () => {
        if (!sliderCommitted) { commit(); slideHold = holdAround(c); sliderCommitted = true; }
        let s = sliderToSpeed(+slider.value);
        if (Math.abs(1 / s - 1) < 0.04) s = 1; // 1倍にスナップ
        setSegSpeed(c, seg, s);
        speedLabel.textContent = fmtStretch(clamp(s, MIN_SPEED, MAX_SPEED));
        if (slideHold) settleLen(slideHold);
        refreshAll({ skipInspector: true });
      });
      slider.addEventListener('change', () => { sliderCommitted = false; slideHold = null; refreshAll(); });
      segGroup.append(el('div', { class: 'seg-card ' + cls },
        el('div', { class: 'row' }, el('span', { class: 'lbl' }, '範囲'), `${nearestBound(c, seg.a) + 1}〜${nearestBound(c, seg.b)} フレーム目（元 ${nearestBound(c, seg.b) - nearestBound(c, seg.a)} フレーム・${fmt(seg.a)} – ${fmt(seg.b)}）`),
        el('div', { class: 'row' }, el('span', { class: 'lbl', title: '2倍 = 2倍の長さ（半分の速さ）。After Effects のタイムストレッチと同じ考え方です' }, '伸縮率'), slider, speedLabel),
        el('div', { class: 'speed-presets' },
          [0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8].map((st) => el('button', { class: 'btn' + (Math.abs(1 / seg.speed - st) < 0.001 ? ' on' : ''), onclick: () => { commitLen(c); setSegSpeed(c, seg, 1 / st); refreshAll(); } }, fmtStretch(1 / st)))),
        el('div', { class: 'row' }, el('span', { class: 'lbl' }, '完成時の長さ'),
          numInput(playFrames(c, outLen), { step: 1, min: 1, width: 80, onchange: (v) => { commitLen(c); setSegSpeed(c, seg, srcLen / (Math.max(1, Math.round(v)) / settings.fps)); refreshAll(); } }), 'フレーム',
          el('span', { class: 'muted' }, (() => {
            const n = playFrames(c, outLen), n1 = playFrames(c, srcLen);
            return `（${fmt(n / settings.fps)}${n > n1 ? `・${n - n1} フレーム延長` : n < n1 ? `・${n1 - n} フレーム短縮` : ''}）`;
          })())),
      ));
    }
    if (!c.still) box.append(segGroup);

    // キー一覧
    const keyGroup = el('div', { class: 'group' },
      el('div', { class: 'group-title' }, speedKeysUi ? `キー (${c.keys.length})` : '静止（フリーズフレーム）',
        SPEED_KEYS ? el('button', { class: 'btn small', onclick: () => cmdAddKey() }, '◆ 現在位置に追加 [k]') : null));
    const ul = el('ul', { class: 'key-list' });
    const holdRow = (label, value, set) => el('li', {},
      el('span', { class: 'dia', style: 'color:var(--in)' }, '■'), el('span', { class: 'grow' }, label),
      el('span', { class: 'muted' }, '静止'), numInput(toFrames(value), { step: 1, min: 0, width: 58, onchange: (v) => { commitLen(c); set(Math.max(0, Math.round(v)) / settings.fps); refreshAll(); } }), 'フレーム');
    ul.append(holdRow(`イン ${nearestBound(c, c.in) + 1} フレーム目`, c.holdStart, (v) => { c.holdStart = v; }));
    for (const k of c.keys) {
      const inRange = k.t > c.in + EPS && k.t < c.out - EPS;
      ul.append(el('li', {
        class: (k.id === state.selectedKeyId ? 'sel' : '') + (inRange ? '' : ' out-range'),
        onclick: (e) => {
          if (e.target.closest('input,button')) return;
          selectKey(c, k.id, true);
        },
        title: inRange ? 'クリックでこのキーへ移動' : 'トリム範囲外のため無効',
      },
      el('span', { class: 'dia' }, '◆'),
      el('span', { class: 'grow', title: fmt(k.t) }, `${nearestBound(c, k.t) + 1} フレーム目`),
      el('span', { class: 'muted' }, '静止'),
      numInput(toFrames(k.hold), { step: 1, min: 0, width: 58, onchange: (v) => { commitLen(c); k.hold = Math.max(0, Math.round(v)) / settings.fps; refreshAll(); } }), 'フレーム',
      el('button', { class: 'btn small danger', title: '削除', onclick: () => deleteKey(c, k.id) }, '✕')));
    }
    ul.append(holdRow(`アウト ${nearestBound(c, c.out)} フレーム目`, c.holdEnd, (v) => { c.holdEnd = v; }));
    keyGroup.append(ul, el('p', { class: 'note' }, speedKeysUi
      ? '「静止」にフレーム数を入れると、その位置の映像がそのフレーム数だけ止まります（フリーズフレーム。完成動画のフレーム数です）。'
      : 'クリップの頭（イン点）やお尻（アウト点）の絵を、指定したフレーム数だけ止めたままにする機能です。'));
    if (!c.still) box.append(keyGroup);

    // 音声
    const vol = el('input', { type: 'range', min: 0, max: 2, step: 0.05, value: c.volume });
    vol.addEventListener('input', () => { c.volume = +vol.value; updateClipGain(c); });
    vol.addEventListener('change', () => { refreshAll(); });
    {
      // 動き：ふだんは音声の下。動きツールを使っている間は、クリップの情報のすぐ下（道具のメニューの近く）
      const tfg = el('div', { class: 'group', id: 'tfGroup' });
      if (tfTool.on && box.firstElementChild) box.firstElementChild.after(tfg); else box.append(tfg);
      tfg.after(el('div', { class: 'group', id: 'opGroup' })); // 不透明度：スライドのすぐ下
    }
    // 色抜き（キーイング）
    {
      const k = c.key;
      const setKey = (patch, msg) => { commit(); Object.assign(k, patch); if (msg) toast(msg); refreshAll(); };
      const keySlider = (label, prop, title) => {
        const inp = el('input', { type: 'range', min: 0, max: 100, step: 1, value: k[prop], title });
        const out = el('span', { style: 'min-width:30px;text-align:right;font-variant-numeric:tabular-nums' }, String(k[prop]));
        let committed = false;
        inp.addEventListener('input', () => { if (!committed) { commit(); committed = true; } k[prop] = +inp.value; out.textContent = inp.value; });
        inp.addEventListener('change', () => { committed = false; });
        return el('div', { class: 'row' }, el('span', { class: 'lbl', title }, label), inp, out);
      };
      const colorInp = el('input', { type: 'color', value: k.color, title: '抜く色' });
      colorInp.addEventListener('change', () => setKey({ color: colorInp.value, on: true }));
      const keyEl = el('div', { class: 'group', id: 'keyingGroup' },
        el('div', { class: 'group-title' }, 'キーイング',
          el('button', { class: 'btn small', title: `このクリップの色抜きの設定を、タイムライン ${c.track} のすべてのクリップに写します`, onclick: () => {
            commit();
            const list = trackOf(c).clips.filter((x) => !x.gap);
            for (const x of list) x.key = { ...k };
            toast(`タイムライン ${c.track} の ${list.length} クリップに、同じ色抜きを設定しました`);
            refreshAll();
          } }, `${c.track} の全クリップへ`)),
        el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: k.on, onchange: (e) => setKey({ on: e.target.checked }) }), '指定した色を透明にする'),
        el('div', { class: 'row' }, el('span', { class: 'lbl' }, '抜く色'), colorInp,
          el('button', { class: 'btn small' + (keyPick.clip === c ? ' on' : ''), title: 'プレビューを押して、その場所の色を「抜く色」にします', onclick: () => startKeyPick(c) }, '画面から拾う')),
        el('div', { class: 'speed-presets' },
          [['白', '#ffffff'], ['黒', '#000000'], ['緑', '#00ff00'], ['青', '#0000ff']].map(([n, col]) =>
            el('button', { class: 'btn' + (k.on && k.color.toLowerCase() === col ? ' on' : ''), onclick: () => setKey({ color: col, on: true }) }, n))),
        keySlider('範囲', 'tol', '抜く色に近い色を、どこまで透明にするか（大きいほど広く抜けます）'),
        keySlider('境目', 'soft', '境目のやわらかさ（大きいほど、境目が半透明になります）'),
      );
      // 置き場所：クリップの情報（ファイルの説明）のすぐ下。スライドを使っている間は、その欄の次
      ((tfTool.on && box.querySelector('#tfGroup')) || box.firstElementChild).after(keyEl);
    }
    if (!c.gap) { box.querySelector('#keyingGroup').after(personMaskGroup(c)); if (!maskTool.on && !isBin(c)) box.querySelector('#pmGroup').after(maskGroup(c)); }
    maskTool.sig = ''; // 道具のメニューも、合わせ直す（loop）
    renderTfPanel(true);
    renderOpPanel(true);
    box.append(el('div', { class: 'group' },
      el('div', { class: 'group-title' }, 'クリップ反転'),
      el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: !!c.flipH, onchange: (e) => toggleFlip(c, 'flipH', e.target.closest('label')) }), '左右反転'),
      el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: !!c.flipV, onchange: (e) => toggleFlip(c, 'flipV', e.target.closest('label')) }), '上下反転'),
    ));
    if (!c.still && !c.gap) box.append(el('div', { class: 'group' },
      el('div', { class: 'group-title' }, '逆再生'),
      el('label', { class: 'chk' }, el('input', { type: 'checkbox', id: 'revChk', checked: !!c.reverse, onchange: (e) => toggleReverse(c, e.target.closest('label')) }), '逆再生（後ろから前へ再生）'),
      c.reverse ? el('p', { class: 'note' }, 'イン点〜アウト点の範囲を、後ろから前へ映します。長さ・伸縮率はそのままです。このクリップの音声は出ません（完成動画でも無音）。') : null,
    ));
    box.append(el('div', { class: 'group' },
      el('div', { class: 'group-title' }, '音声on/off'),
      c.hasAudio === false ? el('p', { class: 'note' }, 'この動画には音声が入っていません（音声none）。完成動画のこの部分は無音になります。') : null,
      el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: c.muted, disabled: c.hasAudio === false || !!c.sep, onchange: (e) => { commit(); c.muted = e.target.checked; updateClipGain(c); refreshAll(); } }), 'このクリップの音声off'),
      // 音の分離（タイムラインに置いた動画だけ。スマホ用の画面では、出さない）
      c.sep ? el('p', { class: 'note', id: 'sepNote' }, 'このクリップの音は、分離しています（タイムラインのいちばん下の ♪ の段）。クリップ自身の音は出ません。音量・位置は、♪ の段のブロックを選んで変えます。') : null,
      canSep(c) && !document.body.classList.contains('mobile') ? el('div', { class: 'row' },
        c.sep
          ? el('button', { class: 'btn small', id: 'unsepBtn', title: '音を、映像に付いた元の状態に戻します。分けて編集した音は、消えます', onclick: (e) => unsepGroup(c.sep, e.currentTarget) }, '分離をやめる（音を戻す）')
          : el('button', { class: 'btn small', id: 'sepBtn', title: 'このクリップの音を、映像から切り離して、タイムラインのいちばん下の ♪ の段に置きます。分けた音は、動かしたり、切ったりできます', onclick: (e) => sepClip(c, e.currentTarget) }, '音を分離')) : null,
      el('div', { class: 'row' },
        el('button', { class: 'btn small', onclick: () => { commit(); clips.forEach((x) => { x.muted = true; updateClipGain(x); }); toast('全クリップ：音声off'); refreshAll(); } }, '全クリップ音声off'),
        el('button', { class: 'btn small', onclick: () => { commit(); clips.forEach((x) => { x.muted = false; updateClipGain(x); }); toast('全クリップ：音声on'); refreshAll(); } }, '全クリップ音声on')),
      settings.noAudio ? el('p', { class: 'note', style: 'color:var(--danger)' }, '環境設定の「コンポジション設定」で完成動画の音声offが設定されています。') : null,
      el('div', { class: 'row' }, el('span', { class: 'lbl' }, '音量'), vol),
    ));
  }

  // ====================================================================
  // 動き（位置・スケール・回転）の編集
  // ====================================================================
  // 編集するクリップ（選択中）と、その頭からの時間
  function tfEditTarget() {
    const c = selectedClip();
    if (!c || !c.ready) return null;
    const start = clipStartOut(c);
    if (start == null) return null;
    const dur = clipOutDuration(c);
    let t;
    if (state.mode === 'program') {
      t = state.progT - start;
      // 再生位置がこのクリップの外（コンポジション表示で別のクリップを見ている）
      if (t < -EPS || t > dur + EPS) return { c, t: clamp(t, 0, dur), dur, start, outside: true };
    } else {
      // ソース表示：いまのソース位置が全体のどこになるか（使わない部分なら頭か終わり）
      const srcT = vTime(c.video);
      const p = pieces.find((q) => q.clip === c && q.type === 'play' && srcT >= q.srcStart - EPS && srcT <= q.srcEnd + EPS);
      t = p ? outTimeInPiece(p, srcT) - start : (srcT < c.in) !== !!c.reverse ? 0 : dur;
    }
    return { c, t: clamp(t, 0, dur), dur, start };
  }
  // 編集の前に：録画中は止める。ソース表示ならコンポジション表示の同じ位置へ切り替える（動きはコンポジション表示で見えるため）
  function tfBegin() {
    if (blockedWhileRec()) return null;
    const tg = tfEditTarget();
    if (!tg || tg.outside) return null;
    stop();
    if (state.mode !== 'program') { setMode('program'); seekProgram(tg.start + tg.t); }
    return tg;
  }
  // 値を書き込む。キーがなければクリップ全体の値、キーがあれば現在位置のキー（なければ作る）
  function writeTf(c, t, vals) {
    if (!c.tfKeys.length) { Object.assign(c.tf, vals); return; }
    let k = tfKeyNear(c, t);
    if (!k) { k = { id: uid(), t: snapOut(t), ...tfAt(c, t), ease: false }; c.tfKeys.push(k); }
    Object.assign(k, vals);
  }
  function tfChanged() {
    tfVersion++;
    renderTfPanel(true);
    renderProgramTimeline();
    renderSourceList();
  }
  function setTfValues(c, vals) {
    const tg = tfBegin();
    if (!tg || tg.c !== c) return;
    commit();
    writeTf(c, tg.t, vals);
    tfChanged();
  }
  function addTfKey(c) {
    const tg = tfBegin();
    if (!tg || tg.c !== c) return;
    if (tfKeyNear(c, tg.t)) { toast('この位置にはもうキーがあります'); return; }
    commit();
    c.tfKeys.push({ id: uid(), t: snapOut(tg.t), ...tfAt(c, tg.t), ease: false });
    toast(`スライドのキーを打ちました（クリップの頭から ${fmt(tg.t)}）`);
    tfChanged();
  }
  function deleteTfKey(c, id) {
    if (blockedWhileRec()) return;
    const k = c.tfKeys.find((x) => x.id === id);
    if (!k) return;
    commit();
    c.tfKeys = c.tfKeys.filter((x) => x !== k);
    if (!c.tfKeys.length) c.tf = tfPick(k); // 最後のキーを消したら、その値のまま止める
    tfChanged();
  }
  function resetTf(c) {
    if (blockedWhileRec()) return;
    if (!c.tfKeys.length && tfIdentity(c.tf)) return;
    commit();
    c.tf = tfDefault();
    c.tfKeys = [];
    toast(`${c.name}：スライドをリセットしました`);
    tfChanged();
  }
  function seekTfTime(c, t) {
    const start = clipStartOut(c);
    if (start == null) return;
    stop();
    if (state.mode !== 'program') setMode('program');
    seekProgram(start + t);
    if (state.selectedId !== c.id) { state.selectedId = c.id; state.selectedKeyId = null; state.selectedSeg = 0; refreshAll(); }
  }
  function stepTfKey(c, t, dir) {
    const ks = tfSorted(c);
    const half = 0.5 / settings.fps;
    const k = dir < 0 ? ks.filter((x) => x.t < t - half && x.t > -EPS).pop() : ks.find((x) => x.t > t + half);
    if (k) seekTfTime(c, k.t);
  }

  let tfPanelSig = '';
  function renderTfPanel(force) {
    const box = $('#tfGroup');
    if (!box) return;
    const tg = tfEditTarget();
    const fps = settings.fps;
    const sig = tg ? `${tg.c.id}|${tg.outside ? 'out' : Math.round(tg.t * fps * 2)}|${tfVersion}|${state.mode}|${tfTool.on}|${screen.width}x${screen.height}` : 'none';
    if (!force) {
      if (sig === tfPanelSig) return;
      // 再生中は作り直さない（止まったときに更新する）。
      // iPhone の Safari は、タップの瞬間に画面の部品が新しく現れると「マウスを乗せただけ」と見なして
      // クリックを送らないため、毎フレーム作り直していると、再生中だけボタンが効かなくなる
      if (state.playing) return;
      // 入力中・押している最中は作り直さない
      if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'checkbox') return;
      if (box.matches(':active')) return;
    }
    tfPanelSig = sig;
    box.innerHTML = '';
    box.append(el('div', { class: 'group-title' }, 'スライド（位置・スケール・回転）',
      tg ? el('button', { class: 'btn small', title: 'このクリップのスライドをすべて消して、元の位置・大きさに戻す', onclick: () => resetTf(tg.c) }, 'リセット') : null));
    if (!tg) { box.append(el('p', { class: 'note' }, '読み込みが終わると編集できます。')); return; }
    if (tg.outside) {
      box.append(el('p', { class: 'note' }, '再生位置が、このクリップの外にあります。'),
        el('button', { class: 'btn small', onclick: () => seekTfTime(tg.c, 0) }, 'このクリップの頭へ移動して編集'));
      return;
    }
    const { c, t, dur } = tg;
    const W = screen.width, H = screen.height;
    const v = tfAt(c, t);
    const key = tfKeyNear(c, t);
    const ks = tfSorted(c);
    const half = 0.5 / fps;
    const hasPrev = ks.some((x) => x.t < t - half && x.t > -EPS), hasNext = ks.some((x) => x.t > t + half);
    const r1 = (n) => Math.round(n * 10) / 10;
    const inp = (val, opt) => numInput(val, { width: 68, ...opt });
    box.append(
      el('div', { class: 'row tf-now' }, el('span', { class: 'lbl' }, '現在位置'),
        el('span', {}, `クリップの頭から ${fmt(t)}`),
        key ? el('span', { class: 'tf-onkey', title: 'この位置にキーがあります' }, '◆ キー') : ks.length ? el('span', { class: 'muted' }, '（キーの間）') : null),
      el('div', { class: 'row' }, el('span', { class: 'lbl', title: '画面の中心からのずれ（出力の解像度の px）。右・下がプラス' }, '位置'),
        'X', inp(r1(v.x * W), { step: 1, onchange: (n) => setTfValues(c, { x: n / W }) }),
        'Y', inp(r1(v.y * H), { step: 1, onchange: (n) => setTfValues(c, { y: n / H }) }), el('span', { class: 'muted' }, 'px')),
      el('div', { class: 'row' }, el('span', { class: 'lbl' }, 'スケール'),
        inp(r1(v.s * 100), { step: 1, min: 1, onchange: (n) => setTfValues(c, { s: clamp(n / 100, 0.01, 20) }) }), el('span', { class: 'muted' }, '%')),
      el('div', { class: 'row' }, el('span', { class: 'lbl', title: '時計回りがプラス' }, '回転'),
        inp(r1(v.r), { step: 1, onchange: (n) => setTfValues(c, { r: n }) }), el('span', { class: 'muted' }, '°')),
      el('div', { class: 'row tf-keybar' },
        el('button', { class: 'btn small', title: '前のスライドのキーへ', disabled: !hasPrev, onclick: () => stepTfKey(c, t, -1) }, '◀◆'),
        key
          ? el('button', { class: 'btn small on', title: 'この位置のスライドのキーを削除', onclick: () => deleteTfKey(c, key.id) }, '◆ キーを削除')
          : el('button', { class: 'btn small', title: '現在位置に、いまの値でスライドのキーを打つ', onclick: () => addTfKey(c) }, '◆ キーを打つ'),
        el('button', { class: 'btn small', title: '次のスライドのキーへ', disabled: !hasNext, onclick: () => stepTfKey(c, t, 1) }, '◆▶'),
        el('button', { class: 'btn small tf-prop' + (tfTool.on ? ' on' : ''), title: 'プレビューにマニピュレータを出して、移動・拡大縮小・回転する（t）', onclick: () => setTfTool(!tfTool.on) }, '✥ 画面で動かす')),
    );
    if (ks.length) {
      const ul = el('ul', { class: 'key-list' });
      for (const k of ks) {
        const outside = k.t > dur + EPS || k.t < -EPS;
        ul.append(el('li', {
          class: (k === key ? 'sel' : '') + (outside ? ' out-range' : ''),
          title: (outside ? 'クリップの範囲の外にあるキーです（イン点・アウト点を広げると、また出ます）' : 'クリックでこのキーへ移動') + `\n位置 X ${Math.round(k.x * W)} Y ${Math.round(k.y * H)} px ／ スケール ${r1(k.s * 100)}% ／ 回転 ${r1(k.r)}°`,
          onclick: (e) => { if (!e.target.closest('input,button,label')) seekTfTime(c, clamp(k.t, 0, dur)); },
        },
        el('span', { class: 'dia', style: 'color:var(--tf)' }, '◆'),
        el('span', { class: 'grow' }, k.t < -EPS ? `頭の ${fmt(-k.t)} 前` : fmt(k.t)),
        el('span', { class: 'muted tf-vals' }, `${r1(k.s * 100)}%  ${r1(k.r)}°`),
        el('label', { class: 'chk', title: 'このキーの前後をなめらかに動かす（イーズイン・アウト）' },
          el('input', { type: 'checkbox', checked: !!k.ease, onchange: (e) => { if (blockedWhileRec()) { e.target.checked = !!k.ease; return; } commit(); k.ease = e.target.checked; tfChanged(); } }), 'なめらか'),
        el('button', { class: 'btn small danger', title: '削除', onclick: () => deleteTfKey(c, k.id) }, '✕')));
      }
      box.append(ul);
    }
    box.append(el('p', { class: 'note' },
      'キーがないときは、値を変えるとクリップ全体にかかります。「◆ キーを打つ」と、キーとキーの間が動くアニメーションになります（キーがあるときに値を変えると、現在位置のキーが自動で作られます）。',
      el('br'),
      '「✥ 画面で動かす」をオンにすると、プレビューのドラッグで移動、Shift+ドラッグで拡大縮小、Alt+ドラッグで回転できます。コンポジション表示と書き出しに反映されます。コンポジションタイムラインの ◆ はドラッグで時間をずらせます。'));
  }

  // ====================================================================
  // クリップの不透明度の編集（キー・フェード）。値の決まりは opAt
  // ====================================================================
  let opVersion = 0, opPanelSig = '', opFade = 0; // opFade：フェードの長さ（0 = まだ決めていない。1 秒ぶんにする）
  function opChanged() { opVersion++; refreshAll(); }
  // 値を書き込む。キーがなければクリップ全体の値、キーがあれば現在位置のキー（なければ作る）
  function writeOp(c, t, v) {
    if (!c.opKeys.length) { c.op = v; return; }
    let k = opKeyNear(c, t);
    if (!k) { k = { id: uid(), t: snapOut(t), v }; c.opKeys = volSort([...c.opKeys, k]); }
    k.v = v;
    state.selOkey = k.id;
  }
  function addOpKey(c, anchor) {
    const tg = tfBegin();
    if (!tg || tg.c !== c) return null;
    const had = opKeyNear(c, tg.t);
    if (had) { state.selOkey = had.id; toast('この位置には、もう不透明度のキーがあります', anchor); opChanged(); return had; }
    commit();
    const k = { id: uid(), t: snapOut(tg.t), v: opAt(c, tg.t) };
    c.opKeys = volSort([...c.opKeys, k]);
    state.selOkey = k.id;
    toast(`不透明度のキーを打ちました（クリップの ${Math.round(k.t * settings.fps) + 1} フレーム目：${Math.round(k.v * 100)}%）`, anchor);
    opChanged();
    return k;
  }
  function deleteOpKey(c, id) {
    const k = c.opKeys.find((x) => x.id === id);
    if (!k || blockedWhileRec()) return false;
    commit();
    c.opKeys = c.opKeys.filter((x) => x !== k);
    if (!c.opKeys.length) c.op = k.v; // 最後のキーを消したら、その値のまま（スライドのキーと同じ）
    if (state.selOkey === id) state.selOkey = null;
    opChanged();
    return true;
  }
  function resetOp(c, anchor) {
    if (blockedWhileRec() || (!c.opKeys.length && c.op === 1)) return;
    commit();
    c.op = 1; c.opKeys = [];
    state.selOkey = null;
    toast(`${c.name}：不透明度を 100% に戻しました`, anchor);
    opChanged();
  }
  /*
   * フェードイン・フェードアウト：0% と、いまの不透明度のキーを 2 つ打つ（音量のフェードと同じ）
   *   もう付いているフェードにかけ直すと、長さだけが変わる。クリップが短くなって、終わりの外へ出たキーは、アウトをかけ直すと片づける
   */
  function fadeOp(c, dir, frames, anchor) {
    if (blockedWhileRec()) return false;
    const fps = settings.fps, N = clipOutFrames(c), h = 0.5 / fps;
    if (N < 2) { toast('クリップが短すぎて、フェードを付けられません', anchor); return false; }
    const n = clamp(Math.round(frames) || 1, 1, N - 1);
    stop();
    if (state.mode !== 'program') tfBegin(); // 不透明度は、コンポジション表示で見える
    commit();
    let ks = c.opKeys.slice();
    if (dir < 0) { // イン
      const t = n / fps, old = ks.length > 1 && ks[0].t < h && ks[0].v === 0;
      const v = (old ? ks[1].v : opAt(c, t)) || 1;
      if (old) ks = ks.slice(2);
      ks = [{ id: uid(), t: 0, v: 0 }, { id: uid(), t, v }, ...ks.filter((k) => k.t > t + h)];
    } else {
      const z = (N - 1) / fps, t = (N - 1 - n) / fps, L = ks.length, old = L > 1 && ks[L - 1].v === 0 && ks[L - 2].v > 0;
      const v = (old ? ks[L - 2].v : opAt(c, t)) || 1;
      if (old) ks = ks.slice(0, -2);
      ks = [...ks.filter((k) => k.t < t - h), { id: uid(), t, v }, { id: uid(), t: z, v: 0 }];
    }
    c.opKeys = volSort(ks);
    state.selOkey = null;
    toast(`${c.name}：${dir < 0 ? 'フェードイン' : 'フェードアウト'}（${n} フレーム）`, anchor);
    opChanged();
    return true;
  }
  // タイムラインのクリップに出す、不透明度の線と点（キーがあるときだけ）。上の端が 100%、下の端が 0%
  function drawOpLine(block, c, dur, tr) {
    for (const e of block.querySelectorAll('.opl, .opk')) e.remove();
    const ks = c.opKeys, X = (t) => clamp(t / dur, 0, 1) * 100, fps = settings.fps;
    if (!ks.length || !(dur > 0)) return;
    const NS = 'http://www.w3.org/2000/svg', box = el('div', { class: 'opl' + (c.tfKeys.length ? ' up' : '') }), svg = document.createElementNS(NS, 'svg'), pl = document.createElementNS(NS, 'polyline');
    svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none');
    const pts = ks.filter((k) => k.t <= dur + EPS && k.t > -EPS).map((k) => [X(k.t), k.v]);
    pl.setAttribute('points', [[0, opAt(c, 0)], ...pts, [100, opAt(c, dur)]].map(([x, v]) => `${x.toFixed(3)},${((1 - v) * 100).toFixed(2)}`).join(' '));
    svg.append(pl);
    box.append(svg);
    for (const k of ks) {
      if (k.t > dur + EPS || k.t < -EPS) continue;
      const p = el('div', { class: 'opk' + (k.id === state.selOkey ? ' sel' : ''), 'data-ok': k.id, style: `left:clamp(4px, ${X(k.t).toFixed(3)}%, calc(100% - 4px));top:${((1 - k.v) * 100).toFixed(2)}%`,
        title: `不透明度のキー：クリップの ${Math.round(k.t * fps) + 1} フレーム目、${Math.round(k.v * 100)}%\n上下のドラッグで不透明度、左右のドラッグで時間（Shift を押しながらだと、どちらか片方だけ）。Delete で削除` });
      p.addEventListener('pointerdown', (e) => { if (e.button !== 0 || document.body.classList.contains('mobile')) return; useTrack(tr); startOpKeyDrag(e, c, k, block, dur, tr); });
      box.append(p);
    }
    block.append(box);
  }
  const OP_DRAG_PX = 40; // 上下のドラッグ：この距離で 100% ぶん（クリップの帯は低いので、帯の高さどおりだと、細かく合わせられない）
  function startOpKeyDrag(e, c, k, block, dur, tr) {
    e.stopPropagation();
    if (blockedWhileRec()) return;
    const fps = settings.fps, W = progTl.getBoundingClientRect().width || 1, x0 = e.clientX, y0 = e.clientY, t0 = k.t, v0 = k.v, last = Math.max(0, Math.round(dur * fps) - 1);
    let moved = false;
    drag(e, (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved) {
        if (Math.hypot(dx, dy) < 3) return;
        stop();
        if (state.mode !== 'program') setMode('program');
        commit();
        moved = true;
        state.selOkey = k.id;
      }
      const one = ev.shiftKey ? (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y') : '';
      const t = one === 'y' ? t0 : clamp(Math.round((t0 + (dx / W) * tlDur()) * fps), 0, last) / fps;
      if (!c.opKeys.some((x) => x !== k && Math.abs(x.t - t) < 0.5 / fps)) k.t = t; // ほかのキーと同じフレームには、重ねない
      k.v = one === 'x' || Math.abs(dy) < 3 ? v0 : clamp(Math.round((v0 - dy / OP_DRAG_PX) * 20) / 20, 0, 1); // 5% ずつ
      volSort(c.opKeys);
      drawOpLine(block, c, dur, tr);
      showTip(ev.clientX, progTl.getBoundingClientRect().top, `不透明度 ${Math.round(k.v * 100)}%：クリップの ${Math.round(k.t * fps) + 1} フレーム目`);
    }, () => {
      state.selAudio = null;
      state.selOkey = k.id;
      seekTfTime(c, Math.min(k.t, dur));
      opChanged();
    }, { capture: progTl });
  }
  function renderOpPanel(force) {
    const box = $('#opGroup');
    if (!box) return;
    const tg = tfEditTarget(), fps = settings.fps;
    const sig = tg ? `${tg.c.id}|${tg.outside ? 'out' : tg.c.opKeys.length ? Math.round(tg.t * fps * 2) : '-'}|${opVersion}|${state.mode}|${fps}` : 'none';
    if (!force) { // 再生中・入力中・押している最中は、作り直さない（renderTfPanel と同じ）
      if (sig === opPanelSig || state.playing) return;
      if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'range') return;
      if (box.matches(':active')) return;
    }
    opPanelSig = sig;
    box.innerHTML = '';
    if (!tg) { box.append(el('div', { class: 'group-title' }, '不透明度')); return; }
    const { c, dur } = tg, ks = c.opKeys, off = ks.length > 0 && !!tg.outside; let t = tg.t; const key = ks.length && !off ? opKeyNear(c, t) : null, h = 0.5 / fps;
    box.append(el('div', { class: 'group-title' }, ks.length ? '不透明度のアニメーション' : '不透明度',
      ks.length || c.op !== 1 ? el('button', { class: 'btn small', id: 'opResetBtn', title: 'このクリップの不透明度のキーをすべて消して、100% に戻す', onclick: (e) => resetOp(c, e.currentTarget) }, 'リセット') : null));
    const go = (k) => { state.selOkey = k.id; seekTfTime(c, clamp(k.t, 0, dur)); opChanged(); };
    if (off) box.append(el('p', { class: 'note' }, '再生位置が、このクリップの外にあります。'),
      el('button', { class: 'btn small', id: 'opHeadBtn', onclick: () => seekTfTime(c, 0) }, 'このクリップの頭へ移動して編集'));
    else {
      const v = opAt(c, t);
      let done = false;
      const set = (x, end) => {
        if (blockedWhileRec()) { opChanged(); return; }
        if (!done) {
          if (ks.length && state.playing) { stop(); const n = tfEditTarget(); if (!n || n.c !== c || n.outside) { opChanged(); return; } t = n.t; } // 再生中：止めた位置に書き込む
          commit(); done = true;
        }
        writeOp(c, t, x);
        const b = [...progTrack.querySelectorAll('.pclip')].find((q) => q._clip === c);
        if (b && c.opKeys.length) drawOpLine(b, c, dur, trackOf(c));
        if (end) { done = false; if (state.mode !== 'program') tfBegin(); opChanged(); } // 不透明度は、コンポジション表示で見える
      };
      const num = numInput(Math.round(v * 100), { step: 5, min: 0, max: 100, width: 64, onchange: (x) => set(clamp(x / 100, 0, 1), true) });
      num.id = 'clipOpNum';
      const sl = el('input', { type: 'range', min: 0, max: 100, step: 1, value: Math.round(v * 100), id: 'clipOp' });
      sl.addEventListener('input', () => { num.value = sl.value; set(sl.value / 100); });
      sl.addEventListener('change', () => { if (done) set(sl.value / 100, true); });
      if (ks.length) box.append(el('div', { class: 'row tf-now' }, el('span', { class: 'lbl' }, '現在位置'), el('span', { title: 'クリップの頭から数えたフレーム' }, `${Math.min(Math.round(t * fps) + 1, clipOutFrames(c))} / ${clipOutFrames(c)} フレーム`),
        key ? el('span', { class: 'tf-onkey', title: 'この位置に、不透明度のキーがあります' }, '◆ キー') : el('span', { class: 'muted' }, '（キーの間）')));
      box.append(el('div', { class: 'row vol-row' }, el('span', { class: 'lbl' }, '不透明度'), sl, num, el('span', { class: 'muted' }, '%')));
      const step = (dir) => { const k = dir < 0 ? ks.filter((x) => x.t < t - h && x.t > -EPS).pop() : ks.find((x) => x.t > t + h); if (k) go(k); };
      box.append(el('div', { class: 'row tf-keybar' },
        ks.length ? el('button', { class: 'btn small', title: '前の不透明度のキーへ', disabled: !ks.some((x) => x.t < t - h && x.t > -EPS), onclick: () => step(-1) }, '◀◆') : null,
        key ? el('button', { class: 'btn small on', id: 'opKeyBtn', title: 'この位置の不透明度のキーを削除', onclick: () => deleteOpKey(c, key.id) }, '◆ キーを削除')
          : el('button', { class: 'btn small', id: 'opKeyBtn', title: '現在位置に、いまの不透明度でキーを打つ', onclick: (e) => addOpKey(c, e.currentTarget) }, '◆ キーを打つ'),
        ks.length ? el('button', { class: 'btn small', title: '次の不透明度のキーへ', disabled: !ks.some((x) => x.t > t + h), onclick: () => step(1) }, '◆▶') : null));
    }
    const fr = numInput(opFade || fps, { step: 1, min: 1, width: 56, onchange: (x) => { opFade = Math.max(1, Math.round(x)); } });
    fr.id = 'opFadeFrames';
    const fade = (dir) => (e) => { opFade = Math.max(1, Math.round(+fr.value) || fps); fadeOp(c, dir, opFade, e.currentTarget); };
    box.append(el('div', { class: 'row vol-fade' }, el('span', { class: 'lbl' }, 'フェード'), fr, el('span', { class: 'muted' }, 'フレーム'),
      el('button', { class: 'btn small', id: 'opFadeInBtn', title: 'クリップの頭で、0% からだんだん見えるようにします', onclick: fade(-1) }, 'イン'),
      el('button', { class: 'btn small', id: 'opFadeOutBtn', title: 'クリップの終わりで、だんだん消して 0% にします', onclick: fade(1) }, 'アウト')));
    if (ks.length) {
      const ul = el('ul', { class: 'key-list', id: 'opKeyList' });
      for (const k of ks) {
        const out = k.t > dur + EPS || k.t < -EPS;
        ul.append(el('li', { class: (k === key ? 'sel' : '') + (out ? ' out-range' : ''), title: out ? 'クリップの範囲の外にあるキーです（イン点・アウト点を広げると、また出ます）' : 'クリックでこのキーへ移動', onclick: (e) => { if (!e.target.closest('input,button')) go(k); } },
          el('span', { class: 'dia', style: 'color:var(--op)' }, '◆'),
          el('span', { class: 'grow' }, k.t < -EPS ? `頭の ${Math.round(-k.t * fps)} フレーム前` : `${Math.round(k.t * fps) + 1} フレーム目`),
          numInput(Math.round(k.v * 100), { step: 5, min: 0, max: 100, width: 58, onchange: (x) => { if (!blockedWhileRec()) { commit(); k.v = clamp(x / 100, 0, 1); } opChanged(); } }),
          el('span', { class: 'muted' }, '%'),
          el('button', { class: 'btn small danger', title: '削除', onclick: () => deleteOpKey(c, k.id) }, '✕')));
      }
      box.append(ul);
    }
    box.append(el('p', { class: 'note' }, ks.length
      ? 'キーとキーの間は、だんだん変わります。値を変えると、現在位置のキーになります（なければ、できます）。タイムラインのクリップの点を上下にドラッグすると不透明度、左右で時間が変わります。'
      : 'このクリップだけの不透明度です（トラックの不透明度とは、掛け合わせになります）。「◆ キーを打つ」か「フェード」で、途中で変えられます。'));
  }

  // ====================================================================
  // マスクの道具：プレビューをなぞって、クリップの表示する範囲を描く（1211w から、クリップごと）
  // ====================================================================
  // かける相手：編集中のトラックの、白い線の位置のクリップ（スライドの道具と同じ）。空白・読み込み中は null
  function maskTarget() {
    const tg = tfToolTarget();
    return tg && !tg.clip.gap && tg.clip.ready ? tg : null;
  }
  const maskSpace = (tg, pts, back) => window.ClipJoinerOverlay.maskPlace(pts, tg.clip, tfForDraw(tg.clip, tg.t), screen.width, screen.height, back);
  const roundPts = (pts) => pts.map(([x, y]) => [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000]);
  function setMaskTool(on, quiet) {
    if (on && blockedWhileRec()) return;
    if (on && anno.on) setPencil(false);
    if (on && tfTool.on) setTfTool(false, true);
    if (on) setSrcWide(false);
    const sel = selectedClip(), want = on && sel && !isBin(sel) && !sel.gap && sel.ready && state.autoSel !== sel.id && trackOf(sel) ? sel : null; // 自分で選んだクリップ
    maskTool.on = on;
    if (on && state.mode !== 'program') setMode('program');
    if (want) { // 白い線が、選んだクリップの外にあるときは、そのクリップの頭へ（見えていないと、なぞれない）
      setActiveTrack(want.track, false);
      state.selectedId = want.id; state.autoSel = null;
      buildPieces();
      const st = clipStartOut(want), f = Math.round(state.progT * settings.fps), f0 = Math.round(st * settings.fps);
      if (f < f0 || f >= f0 + clipOutFrames(want)) { stop(); seekProgram(st); }
    }
    $('#maskToolBtn').classList.toggle('on', on);
    $('#maskTools').hidden = !on;
    placeToolMenus(on);
    stage.classList.toggle('mask-tool', on);
    syncMaskTools();
    refreshAll(); // プロパティの「マスク」の欄は、道具を使っている間は、道具のメニューに替わる
    drawOverlay();
    const tg = on ? maskTarget() : null;
    if (!quiet) toast(!on ? 'マスクの編集を終了しました' : tg ? `マスク：プレビューをなぞって、「${tg.clip.name}」の表示する範囲を描きます` : 'マスク：クリップのある所へ、白い線を動かしてから、プレビューをなぞってください');
  }
  function syncMaskTools() {
    const tg = maskTool.on ? maskTarget() : null, c = tg && tg.clip, m = hasMask(c) ? c.mask : null;
    $('#maskHint').textContent = c ? `「${c.name}」：なぞって範囲を描く` : '白い線の位置に、クリップがありません';
    $('#maskOn').checked = !!m && m.on;
    $('#maskInvert').checked = !!m && m.invert;
    $('#maskFollow').checked = !m || !m.stay;
    $('#maskFeather').value = m ? m.feather : 0;
    for (const id of ['maskOn', 'maskInvert', 'maskFollow', 'maskFeather', 'maskClear', 'maskAll']) $('#' + id).disabled = !m;
    $('#maskAll').textContent = `${c ? c.track : activeTid} の全クリップへ`;
    $('#maskOnly').disabled = !c || !trackOf(c).clips.some((x) => x !== c && hasMask(x));
  }
  // 毎回の描画で：相手のクリップ・マスク・スライドが変わったら、メニューと、範囲の線を直す
  function maskTick() {
    const tg = maskTarget(), c = tg && tg.clip, tf = tg ? tfForDraw(c, tg.t) : null;
    const sig = tg ? `${c.id}|${c.track}|${c.name}|${c.flipH ? 1 : 0}${c.flipV ? 1 : 0}|${tf ? [tf.x, tf.y, tf.s, tf.r].join() : ''}|${overlay.width}x${overlay.height}` : '-';
    if (sig === maskTool.sig && (tg ? c.mask : null) === maskTool.mask) return;
    maskTool.sig = sig;
    maskTool.mask = tg ? c.mask : null;
    syncMaskTools();
    drawOverlay();
  }
  function setMask(c, patch) {
    if (!hasMask(c)) return;
    commit();
    c.mask = { ...c.mask, ...patch };
    refreshAll();
  }
  // 絵に付いて動く ／ 画面に固定。いまの見た目が変わらないように、範囲を直す
  function followMask(tg, follow) {
    const c = tg.clip;
    if (!hasMask(c) || !c.mask.stay === follow) return;
    const { stay, ...m } = c.mask, tf = tfForDraw(c, tg.t), s = tf ? tf.s : 1;
    commit();
    c.mask = { ...m, pts: roundPts(maskSpace(tg, m.pts, follow)), feather: follow ? m.feather / s : m.feather * s, ...(follow ? {} : { stay: true }) };
    refreshAll();
  }
  function clearMask(c, anchor) {
    if (!hasMask(c)) return;
    commit();
    c.mask = null;
    toast(`「${c.name}」のマスクを消しました（Ctrl+Z で戻せます）`, anchor);
    refreshAll();
  }
  function maskToAll(c, anchor) {
    if (!hasMask(c)) return;
    const list = trackOf(c).clips.filter((x) => !x.gap && x !== c);
    commit();
    for (const x of list) x.mask = copyMask(c.mask);
    toast(`タイムライン ${c.track} の ${list.length + 1} クリップに、同じマスクを付けました`, anchor);
    refreshAll();
  }
  function maskOnlyHere(c, anchor) {
    const list = trackOf(c).clips.filter((x) => x !== c && hasMask(x));
    if (!list.length) return;
    commit();
    for (const x of list) x.mask = null;
    toast(`タイムライン ${c.track} の、ほかの ${list.length} クリップから、マスクを外しました（Ctrl+Z で戻せます）`, anchor);
    refreshAll();
  }
  // プロパティの「マスク」の欄（道具を使っていないとき）
  function maskGroup(c) {
    const g = el('div', { class: 'group', id: 'maskGroup' }, el('div', { class: 'group-title' }, 'マスク')), has = hasMask(c);
    const draw = el('button', { class: 'btn' + (has ? ' small' : ''), id: 'maskDraw', title: '上のバーの「マスク」と同じです。プレビューをなぞって、このクリップの表示する範囲を描きます', onclick: () => setMaskTool(true) }, has ? '直す…' : 'マスクを描く');
    if (!has) { g.append(el('p', { class: 'note' }, 'プレビューをなぞって、このクリップの表示する範囲を決めます。ほかのクリップには、かかりません。'), draw); return g; }
    g.append(
      el('label', { class: 'chk' }, el('input', { type: 'checkbox', id: 'maskUse', checked: c.mask.on, onchange: (e) => setMask(c, { on: e.target.checked }) }), 'マスクを使う'),
      el('div', { class: 'row' }, draw, el('button', { class: 'btn small', id: 'maskRemove', title: 'このクリップのマスクを消します（Ctrl+Z で戻せます）', onclick: (e) => clearMask(c, e.currentTarget) }, '消す')));
    return g;
  }
  // マスクを変えたクリップを、選んだことにする（プロパティに出ているものと、食い違わないように）
  function pickMasked(c) {
    if (state.selectedId === c.id) return false;
    Object.assign(state, { selectedId: c.id, autoSel: null, selAudio: null, selectedKeyId: null, selectedSeg: 0 });
    return true;
  }
  function startMaskDraw(e) {
    if (blockedWhileRec()) return;
    if (state.mode !== 'program') setMode('program');
    buildPieces();
    const tg = maskTarget();
    if (!tg) { toast('この位置には、マスクをかけるクリップがありません。\nクリップのある所へ、白い線を動かしてから、なぞってください', null, 3000); return; }
    stop();
    const c = tg.clip;
    if (pickMasked(c)) refreshAll();
    const pts = [screenPoint(e)];
    maskTool.drawing = pts;
    drag(e, (ev) => {
      const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
      for (const ce of (evs.length ? evs : [ev])) {
        const p = screenPoint(ce), q = pts[pts.length - 1];
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.003) pts.push([clamp(p[0], -0.05, 1.05), clamp(p[1], -0.05, 1.05)]);
      }
      drawOverlay();
    }, () => {
      maskTool.drawing = null;
      // 小さすぎる範囲（クリックしただけ）は使わない
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      if (pts.length < 3 || Math.max(...xs) - Math.min(...xs) < 0.01 || Math.max(...ys) - Math.min(...ys) < 0.01 || !trackOf(c).clips.includes(c)) { drawOverlay(); return; }
      commit();
      const m = c.mask || { invert: false, feather: 0 };
      c.mask = { ...m, on: true, pts: roundPts(m.stay ? pts : maskSpace(tg, pts, true)) }; // 絵に付いて動くもの：スライド・反転をする前の位置に直して、覚える
      refreshAll();
      drawOverlay();
      toast(`「${c.name}」のマスクを描きました（${m.invert ? '範囲の外だけ表示' : '範囲の中だけ表示'}）`);
    });
  }
  // マスクの範囲を画面に重ねて示す（録画や書き出しには入らない）
  function drawMaskOutline(dpr) {
    const tg = maskTool.drawing ? null : maskTarget();
    const pts = maskTool.drawing || (tg && hasMask(tg.clip) ? (tg.clip.mask.stay ? tg.clip.mask.pts : maskSpace(tg, tg.clip.mask.pts, false)) : null);
    if (!pts || pts.length < 2) return;
    const W = overlay.width, H = overlay.height;
    octx.save();
    octx.lineWidth = 2 * dpr;
    octx.strokeStyle = '#ffcf4a';
    octx.setLineDash([7 * dpr, 5 * dpr]);
    octx.beginPath();
    pts.forEach(([x, y], i) => (i ? octx.lineTo(x * W, y * H) : octx.moveTo(x * W, y * H)));
    if (!maskTool.drawing) octx.closePath();
    octx.stroke();
    octx.restore();
  }

  // ====================================================================
  // 人物マスク（roto-lab.html を画面いっぱいに重ねて開いて作り、クリップに付ける。データと描き方は person-mask.js）
  //   c.pm = { id, mode, grow, soft, fit }。マスクの中身は、元の動画のフレームの時刻ごとに持つので、切る・伸縮・逆再生をしても、絵とずれない
  //   PNG 連番は 1 枚ずつの時刻（n ÷ fps 秒）、静止画は 1 枚だけのマスクとして、同じ形で持つ（1210zv から）
  // ====================================================================
  const noPmLab = hosted || location.protocol === 'file:'; // マスクを作る画面は、サイトとして開いたときだけ（別のページとワーカーを使うため）
  const PM_MODES = [['person', '人物だけ', '人物を残して、背景を透明にします（下のタイムラインが見えます）'], ['bg', '背景だけ', '背景を残して、人物を透明にします'], ['off', 'オフ', 'マスクは残したまま、元の絵を表示します']];
  // クリップが使っているフレームのうち、マスクのない枚数
  function pmMissing(c) {
    const d = window.PersonMask.get(c.pm.id), b = srcBounds(c);
    let n = 0;
    for (let j = srcFrameAt(c, c.in), end = nearestBound(c, c.out); j < end; j++) if (window.PersonMask.find(d, b[j]) < 0) n++;
    return n;
  }
  function personMaskGroup(c) {
    const P = window.PersonMask, has = !!(c.pm && P.get(c.pm.id));
    const g = el('div', { class: 'group', id: 'pmGroup' }, el('div', { class: 'group-title' }, '人物マスク'));
    const note = (t) => el('p', { class: 'note' }, t);
    const openBtn = (label, cls) => el('button', { class: 'btn' + cls, id: 'pmOpen', title: c.still ? 'マスクを作る画面を開きます。人物を四角で囲むと、AI がマスクを作ります' : 'マスクを作る画面を開きます。人物を四角で囲むと、AI がクリップの中を追いかけてマスクを作ります', onclick: () => openPersonMask(c) }, label);
    if (!has) {
      if (noPmLab) g.append(note('人物マスクを作る画面は、公開サイト（Cloudflare）で開いたときに使えます（AI モデルのダウンロードが必要なため、このページでは使えません）。'));
      else g.append(note(c.still ? '人物を囲むと、AI が人物と背景を分けます。絵は外に送りません。' : `人物を囲むと、AI がクリップの中を追いかけて、人物と背景を分けます。${c.seq ? '絵' : '動画'}は外に送りません。`), el('div', { class: 'row' }, openBtn('人物マスクを作る…', '')));
      return g;
    }
    const pm = c.pm;
    const set = (patch) => { commit(); Object.assign(pm, patch); refreshAll(); };
    const slider = (label, prop, min, max, title) => {
      const inp = el('input', { type: 'range', min, max, step: 0.5, value: pm[prop], title, id: 'pm_' + prop });
      const out = el('span', { style: 'min-width:44px;text-align:right;font-variant-numeric:tabular-nums' }, `${pm[prop]} px`);
      let committed = false;
      inp.addEventListener('input', () => { if (!committed) { commit(); committed = true; } pm[prop] = +inp.value; out.textContent = `${inp.value} px`; });
      inp.addEventListener('change', () => { committed = false; });
      return el('div', { class: 'row' }, el('span', { class: 'lbl', title }, label), inp, out);
    };
    const miss = pmMissing(c);
    g.append(
      el('div', { class: 'seg-toggle', id: 'pmModes', role: 'group', 'aria-label': '人物マスクの見せ方' }, PM_MODES.map(([m, label, title]) => el('button', { class: pm.mode === m ? 'active' : '', 'aria-pressed': String(pm.mode === m), title, onclick: () => { if (pm.mode !== m) set({ mode: m }); } }, label))),
      slider('広げる', 'grow', -10, 10, '輪郭を広げます（マイナスは、縮めます）'),
      slider('ぼかし', 'soft', 0, 20, '境目のぼかし（大きいほど、境目がやわらかくなります）'),
      el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: pm.fit !== false, onchange: (e) => set({ fit: e.target.checked }) }), '輪郭を映像の色の境目に合わせる'),
      miss ? el('p', { class: 'note', id: 'pmMiss', style: 'color:var(--warn, #f0a92c)' }, `マスクのないフレームが ${miss} あります（そのフレームは、元の絵のまま映ります）。「直す・続きを作る」で足せます。`) : '',
      el('div', { class: 'row' }, noPmLab ? null : openBtn(c.still ? '直す…' : '直す・続きを作る…', ' small'),
        el('button', { class: 'btn small', id: 'pmRemove', title: 'このクリップから、人物マスクを外します（Ctrl+Z で戻せます）', onclick: () => { commit(); c.pm = null; toast('人物マスクを外しました（Ctrl+Z で戻せます）'); refreshAll(); } }, '外す')));
    return g;
  }
  let pmFrame = null;
  async function openPersonMask(c) {
    if (blockedWhileRec()) return;
    if (state.exporting) { toast('書き出し中です。終わってから開いてください'); return; }
    stop();
    const lab = () => (pmFrame && pmFrame.contentWindow && pmFrame.contentWindow.RotoLab) || null;
    // ほかのクリップで作ったマスクを、まだ使っていないとき：開くと消えるので、確かめる
    if (lab() && lab().pending() && lab().pending() !== c.id && !(await askDialog('ほかのクリップで作った人物マスクを、まだ「使う」にしていません。\nこのクリップを開くと、そのマスクは消えます。', '開く'))) return;
    const info = { key: c.id, file: c.seq || c.file, // PNG 連番・静止画（1 枚の連番）は、連番のまま渡す
      name: c.name, from: c.in, to: c.out, pm: c.pm ? { ...c.pm } : null, data: c.pm ? window.PersonMask.get(c.pm.id) : null };
    const ov = $('#pmOverlay');
    ov.hidden = false;
    const send = () => { try { lab().open(info); } catch (e) { console.error(e); } };
    if (!pmFrame) {
      pmFrame = el('iframe', { src: 'roto-lab.html', title: '人物マスク' });
      ov.append(pmFrame);
      pmFrame.addEventListener('load', () => { if (lab()) send(); else pmFrame.contentWindow.addEventListener('rotolab-ready', send, { once: true }); }, { once: true });
    } else send();
    pmFrame.focus();
  }
  function closePersonMask() {
    $('#pmOverlay').hidden = true;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }
  // マスクを作る画面の「使う」：できたマスクを、開いたときのクリップに付ける。返り値：新しいマスクの id（クリップがもうないときは null）
  function usePersonMask(key, data, look) {
    const c = allClips().find((x) => x.id === key);
    if (!c || !data) return null;
    commit();
    c.pm = { mode: c.pm && c.pm.mode !== 'off' ? c.pm.mode : 'person', ...look, id: window.PersonMask.put(data) };
    state.selectedId = c.id;
    closePersonMask();
    refreshAll();
    toast(`${c.name}：人物マスクを付けました（右の「人物マスク」で、人物だけ・背景だけを切り替えられます）`, null, 3500);
    return c.pm.id;
  }

  // 色抜き：プレビューを押して、その場所の色を「抜く色」にする
  function startKeyPick(c) {
    if (blockedWhileRec()) return;
    if (keyPick.clip === c) { endKeyPick(); return; }
    stop();
    if (anno.on) setPencil(false);
    if (tfTool.on) setTfTool(false, true);
    if (maskTool.on) setMaskTool(false, true);
    keyPick.clip = c;
    stage.classList.add('key-pick');
    renderInspector();
    toast('プレビューで、抜きたい色の場所を押してください（Esc でやめる）');
  }
  function endKeyPick() {
    keyPick.clip = null;
    stage.classList.remove('key-pick');
    renderInspector();
  }
  function pickKeyColor(e) {
    const c = keyPick.clip;
    const O = window.ClipJoinerOverlay;
    const W = screen.width, H = screen.height;
    // そのクリップの、色抜きをしていない絵を、画面と同じ位置に描いて色を読む
    let v = null, tf = null;
    if (state.mode === 'source') { if (selectedClip() === c) v = c.video; }
    else {
      const tr = trackOf(c);
      if (tr.video && tr.video._clip === c) { v = tr.video; const st = clipStartOut(c); tf = st == null ? null : tfForDraw(c, state.progT - st); }
    }
    const f = v ? frameImage(v) : null;
    if (!f) { toast('このクリップが映っている位置で、もう一度押してください'); return; }
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    O.drawLayer(g, W, H, f[0], f[1], f[2], 0, settings.fit, !!c.flipH, !!c.flipV, tf);
    const [px, py] = screenPoint(e);
    const x = clamp(Math.round(px * W), 1, W - 2), y = clamp(Math.round(py * H), 1, H - 2);
    const d = g.getImageData(x - 1, y - 1, 3, 3).data; // まわり 3×3 の平均（ノイズ対策）
    let r = 0, gg = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
    if (!n) { toast('そこには、このクリップの絵がありません'); return; }
    const hex = '#' + [r, gg, b].map((s) => Math.round(s / n).toString(16).padStart(2, '0')).join('');
    commit();
    Object.assign(c.key, { color: hex, on: true });
    endKeyPick();
    refreshAll();
    toast(`抜く色を ${hex} にしました`);
  }

  // 動きツール：プレビューをドラッグしてクリップを動かす
  function setTfTool(on, quiet) {
    if (on && blockedWhileRec()) return;
    if (on && anno.on) setPencil(false);
    if (on && maskTool.on) setMaskTool(false, true);
    if (on && textTool.on) setTextTool(false, true);
    if (on) setSrcWide(false);
    tfTool.on = on;
    if (on && state.mode !== 'program') setMode('program');
    $('#tfToolBtn').classList.toggle('on', on);
    $('#tfToolHint').hidden = !on;
    placeToolMenus(on);
    stage.classList.toggle('tf-tool', on);
    tfTool.sig = '';
    tfTool.hover = null;
    stage.dataset.tfPart = '';
    drawOverlay();
    renderInspector(); // 動きツールの間は、「動き」の欄をクリップの情報のすぐ下へ
    renderTfPanel(true);
    if (!quiet) toast(on ? 'スライド：マニピュレータの中心・矢印で移動、四角と枠の角で拡大縮小、輪で回転（t で終了）' : 'スライドを終了しました');
  }
  function startTfDrag(e) {
    if (blockedWhileRec()) return;
    if (state.mode !== 'program') setMode('program');
    buildPieces();
    const tg = tfToolTarget();
    if (!tg) return;
    stop();
    const c = tg.clip;
    if (state.selectedId !== c.id) { state.selectedId = c.id; state.selectedKeyId = null; state.selectedSeg = 0; refreshAll(); }
    const r = screen.getBoundingClientRect();
    const W = screen.width, H = screen.height;
    const v0 = tfAt(c, tg.t);
    const x0 = e.clientX, y0 = e.clientY;
    // マニピュレータのどこを押したか。何もない所は、これまでどおり：ドラッグで移動、Shift で拡大縮小、Alt で回転
    const hit = tfGizmoHit(x0, y0, e.pointerType === 'touch');
    const mode = hit || (e.shiftKey ? 'shiftscale' : e.altKey ? 'rotate' : 'move');
    const u = overlay.width / r.width;
    const g = tfGizmoGeom(u);
    const ccx = r.left + (0.5 + v0.x) * r.width, ccy = r.top + (0.5 + v0.y) * r.height; // クリップの中心（画面の外のこともある）
    const gax = g ? r.left + g.gx / u : ccx, gay = g ? r.top + g.gy / u : ccy;           // マニピュレータの中心
    // 回す・拡大縮小の軸：マニピュレータを押したときはその中心、枠の角や何もない所はクリップの中心
    const cx = hit === 'rotate' || hit === 'scale' ? gax : ccx, cy = hit === 'rotate' || hit === 'scale' ? gay : ccy;
    const d0 = Math.max(4, Math.hypot(x0 - cx, y0 - cy));
    let prevA = Math.atan2(y0 - cy, x0 - cx), acc = 0;
    let committed = false;
    tfTool.drag = { part: hit || (mode === 'shiftscale' ? 'scale' : mode) };
    stage.classList.add('tf-dragging');
    drawOverlay();
    drag(e, (ev) => {
      if (!committed) { commit(); committed = true; }
      let vals, label;
      if (mode === 'move' || mode === 'x' || mode === 'y') {
        // 矢印は、その向きだけ動かす
        vals = { x: mode === 'y' ? v0.x : v0.x + (ev.clientX - x0) / r.width, y: mode === 'x' ? v0.y : v0.y + (ev.clientY - y0) / r.height };
        label = `位置 X ${Math.round(vals.x * W)}  Y ${Math.round(vals.y * H)} px`;
      } else if (mode === 'scale' || mode === 'corner') {
        // 中心から離すと大きく、近づけると小さく（押した位置を 1 倍として、中心からの距離の比）
        const s = clamp((v0.s * Math.hypot(ev.clientX - cx, ev.clientY - cy)) / d0, 0.01, 20);
        vals = { s };
        label = `スケール ${(s * 100).toFixed(1)}%`;
      } else if (mode === 'shiftscale') {
        // 右・上へ動かすと大きく、左・下へ動かすと小さく
        const s = clamp(v0.s * Math.pow(2, (ev.clientX - x0 - (ev.clientY - y0)) / 200), 0.01, 20);
        vals = { s };
        label = `スケール ${(s * 100).toFixed(1)}%`;
      } else {
        const a = Math.atan2(ev.clientY - cy, ev.clientX - cx);
        let da = a - prevA;
        if (da > Math.PI) da -= 2 * Math.PI;
        if (da < -Math.PI) da += 2 * Math.PI;
        acc += da;
        prevA = a;
        let rr = v0.r + (acc * 180) / Math.PI;
        if (ev.shiftKey) rr = Math.round(rr / 15) * 15; // Shift で15°刻み
        vals = { r: rr };
        label = `回転 ${rr.toFixed(1)}°`;
      }
      writeTf(c, tg.t, vals);
      tfVersion++;
      showTip(ev.clientX, ev.clientY, label, true);
    }, () => {
      stage.classList.remove('tf-dragging');
      tfTool.drag = null;
      drawOverlay();
      if (committed) tfChanged();
    });
  }
  // マニピュレータに重ねたら、つかめる所を明るくして、カーソルを変える
  function tfHover(e) {
    if (!tfTool.on || tfTool.drag) return;
    const part = e && !liveRec() ? tfGizmoHit(e.clientX, e.clientY, e.pointerType === 'touch') : null;
    if (part === tfTool.hover) return;
    tfTool.hover = part;
    stage.dataset.tfPart = part || '';
    drawOverlay();
  }
  stage.addEventListener('pointermove', tfHover);
  stage.addEventListener('pointerleave', () => tfHover(null));

  function selectKey(c, keyId, seekTo) {
    state.selectedKeyId = keyId;
    const segs = clipSegments(c);
    const idx = segs.findIndex((s) => s.startKey && s.startKey.id === keyId);
    if (idx >= 0) state.selectedSeg = idx;
    if (seekTo) {
      const k = c.keys.find((x) => x.id === keyId);
      if (k) {
        if (state.mode === 'source') { stop(); seekSource(k.t); }
        else { buildPieces(); const p = pieces.find((q) => q.clip === c && q.type === 'play' && q.seg.startKey && q.seg.startKey.id === keyId); if (p) { stop(); seekProgram(p.outStart); } }
      }
    }
    refreshAll();
  }

  // ====================================================================
  // 描画: ソースタイムライン
  // ====================================================================
  const srcTl = $('#srcTl');
  const strip = $('#strip');
  const speedLane = $('#speedLane');
  const keyLayer = $('#keyLayer');

  const pct = (t, d) => (d > 0 ? (t / d) * 100 : 0) + '%';

  function renderSourceTimeline() {
    const c = selectedClip();
    speedLane.innerHTML = '';
    keyLayer.innerHTML = '';
    const film = $('#filmstrip');
    if (!c || !c.ready) {
      $('#srcTlInfo').textContent = 'クリップ未選択';
      film.innerHTML = '';
      $('#shadeL').style.width = '0';
      $('#shadeR').style.width = '0';
      $('#handleIn').style.display = $('#handleOut').style.display = 'none';
      return;
    }
    const d = c.duration;
    $('#srcTlInfo').replaceChildren(
      el('span', { class: 'src-name' }, `${c.name}  ｜  ${srcFps(c) && !c.still && !c.gap ? `${srcFps(c)}fps  ｜  ` : ''}`),
      `使用 ${nearestBound(c, c.in) + 1}〜${nearestBound(c, c.out)} フレーム目（${nearestBound(c, c.out) - nearestBound(c, c.in)} フレーム）`);
    // フレームの枠は先に全部作り、サムネイルはできたものから入れる（showFilmThumb）
    const filled = c.thumbs.filter(Boolean).length;
    if (film.dataset.clip !== String(c.id) || film.childElementCount !== THUMB_N || film.dataset.filled !== String(filled)) {
      film.dataset.clip = c.id;
      film.dataset.filled = filled;
      film.innerHTML = '';
      for (let i = 0; i < THUMB_N; i++) {
        const u = c.thumbs[i];
        film.append(u ? el('div', { style: `background-image:url(${u})` }) : el('div', { class: 'pending' }));
      }
    }
    for (const d of film.children) d.style.transform = flipCss(c).replace(/^transform:|;$/g, '') || '';
    $('#shadeL').style.width = pct(c.in, d);
    $('#shadeR').style.width = pct(d - c.out, d);
    const hi = $('#handleIn'), ho = $('#handleOut');
    hi.style.display = ho.style.display = '';
    hi.style.left = pct(c.in, d);
    ho.style.left = pct(c.out, d);

    clipSegments(c).forEach((s, i) => {
      const cls = Math.abs(s.speed - 1) < 0.005 ? '' : s.speed < 1 ? ' slow' : ' fast';
      const g = el('div', {
        class: 'sg' + cls + (i === state.selectedSeg ? ' sel' : ''),
        style: `left:${pct(s.a, d)};width:${pct(s.b - s.a, d)}`,
        title: `区間 ${i + 1}: ${nearestBound(c, s.a) + 1}〜${nearestBound(c, s.b)} フレーム目 / 尺${fmtStretch(s.speed)} / 完成 ${playFrames(c, (s.b - s.a) / s.speed)} フレーム`,
      }, fmtStretch(s.speed));
      g.addEventListener('pointerdown', (e) => { e.stopPropagation(); state.selectedSeg = i; state.selectedKeyId = s.startKey ? s.startKey.id : null; setTab('clip'); refreshAll(); });
      speedLane.append(g);
    });

    for (const m of c.marks) if (m.h == null && !isBin(c)) keyLayer.append(el('div', { class: 'tlm-line src', style: `left:${pct(m.s, d)}` }));
    for (const k of c.keys) {
      const inRange = k.t > c.in + EPS && k.t < c.out - EPS;
      const kd = el('div', { class: 'key' + (k.id === state.selectedKeyId ? ' sel' : '') + (inRange ? '' : ' out-range'), style: `left:${pct(k.t, d)}`, title: `キー ${fmt(k.t)}（ドラッグで移動 / Delete で削除）` },
        el('div', { class: 'line' }),
        k.hold > 0 ? el('div', { class: 'hold-tag' }, `静止${k.hold}s`) : null);
      kd.addEventListener('pointerdown', (e) => startKeyDrag(e, c, k));
      keyLayer.append(kd);
    }
  }

  function srcTimeFromX(clientX, c) {
    const r = srcTl.getBoundingClientRect();
    return clamp((clientX - r.left) / r.width, 0, 1) * c.duration;
  }

  // ドラッグ共通
  const tip = el('div', { class: 'drag-tip' });
  // ドラッグ中の数字。動画ビューに出す（viewSpot）。x, y：ビューが見えていないときの場所。here：ビューの中のドラッグ（カーソルのそばに出す）
  function showTip(x, y, text, here) {
    const at = here ? null : viewSpot();
    tip.textContent = text;
    tip.classList.toggle('in-view', !!at);
    tip.style.left = (at ? at.x : x) + 'px';
    tip.style.top = (at ? at.y : y) + 'px';
    if (tip.isConnected) return;
    document.body.append(tip);
    const t = $('.toast.in-view');
    if (t && at) t.style.opacity = '0'; // 前のお知らせに重ねない
  }
  function hideTip() { tip.remove(); }
  /*
   * 横のドラッグで、カーソルがウインドウ（最大化しているときは画面）の端に着いたとき：
   *   カーソルはそれ以上動かせないので、端に置いている間、その向きへ「動かし続けた」ことにする（端の押し込み）。
   *   push = 押し込みで足した量（ピクセル）。ドラッグする側は、マウスの位置に push を足した位置で計算する。
   *   端から外へ出るほど速く、置いている時間が長いほど速くなる。
   *   onTick() が false を返したら（これ以上は変わらない＝上限・下限）、その回のぶんは足さない
   */
  const EDGE_PUSH_PX = 3; // 端から何ピクセル以内を「端」と見なすか
  function edgePusher(onTick) {
    let x = null, push = 0, raf = 0, last = 0, since = 0;
    const over = () => {
      if (x === null) return 0;
      const W = window.innerWidth;
      if (x >= W - EDGE_PUSH_PX) return x - (W - EDGE_PUSH_PX) + 1;
      if (x <= EDGE_PUSH_PX - 1) return x - EDGE_PUSH_PX;
      return 0;
    };
    const step = (now) => {
      raf = 0;
      const o = over();
      if (!o) { since = 0; return; }
      if (!since) { since = now; last = now; }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const v = Math.min(1600, (70 + Math.abs(o) * 8) * Math.min(4, 1 + (now - since) / 800)); // ピクセル / 秒
      const before = push;
      push += Math.sign(o) * v * dt;
      if (dt && onTick() === false) push = before;
      raf = requestAnimationFrame(step);
    };
    return {
      at(cx) { x = cx; if (!raf && over()) raf = requestAnimationFrame(step); },
      get push() { return push; },
      get active() { return !!raf; },
      stop() { x = null; if (raf) cancelAnimationFrame(raf); raf = 0; },
    };
  }
  // opt.capture：ポインターをつかむ要素（ドラッグ中に描き直される要素でつかむと、描き直しで外れてしまう。その時は、残る親を渡す）
  // opt.pushX：端の押し込みを使う。onMove に渡すのは { clientX（押し込みを足した位置）, clientY, tipX（実際のカーソルの位置）, … }
  function drag(e, onMove, onEnd, opt = {}) {
    e.preventDefault();
    const target = opt.capture || e.currentTarget;
    try { if (target && target.isConnected) target.setPointerCapture(e.pointerId); } catch (_) { /* 要素が再描画で外れた場合は無視 */ }
    let lastEv = e;
    const emit = () => onMove(pusher ? { clientX: lastEv.clientX + pusher.push, clientY: lastEv.clientY, tipX: clamp(lastEv.clientX, 0, window.innerWidth), ctrlKey: lastEv.ctrlKey, shiftKey: lastEv.shiftKey, altKey: lastEv.altKey, metaKey: lastEv.metaKey, pointerType: lastEv.pointerType, pointerId: lastEv.pointerId } : lastEv);
    const pusher = opt.pushX ? edgePusher(emit) : null;
    const move = (ev) => { lastEv = ev; if (pusher) pusher.at(ev.clientX); emit(); };
    const up = (ev) => {
      if (pusher) pusher.stop();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      hideTip();
      onEnd && onEnd(ev);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up); // 指の操作をブラウザに取り上げられたときも、終わらせる
  }

  function startHandleDrag(e, which) {
    if (blockedWhileRec()) return;
    const c = selectedClip();
    if (!c || !c.ready) return;
    stop();
    if (state.mode !== 'source') setMode('source');
    commit();
    const hold = holdAround(c, which === 'in' ? inSide(c) : outSide(c), true), keys = headKeys(c, which === 'in' ? inSide(c) : outSide(c)); // となりの空白で受け止める
    drag(e, (ev) => {
      const t = srcTimeFromX(ev.clientX, c);
      if (which === 'in') setIn(c, t); else setOut(c, t);
      keys();
      if (hold) settleLen(hold);
      // 映すのは、使う範囲の最初のフレーム / 最後のフレーム
      const b = srcBounds(c), ji = nearestBound(c, c.in), jo = nearestBound(c, c.out);
      seekSource(which === 'in' ? c.in : b[jo - 1]);
      showTip(ev.clientX, srcTl.getBoundingClientRect().top + 26, which === 'in' ? `IN ${ji + 1} フレーム目から（${fmt(c.in)}）` : `OUT ${jo} フレーム目まで（${fmt(c.out)}）`);
      refreshAll({ skipInspector: true });
    }, () => refreshAll());
  }
  $('#handleIn').addEventListener('pointerdown', (e) => startHandleDrag(e, 'in'));
  $('#handleOut').addEventListener('pointerdown', (e) => startHandleDrag(e, 'out'));

  function startKeyDrag(e, c, k) {
    if (blockedWhileRec()) { e.stopPropagation(); return; }
    e.stopPropagation();
    stop();
    if (state.mode !== 'source') setMode('source');
    state.selectedKeyId = k.id;
    selectKey(c, k.id, false);
    let moved = false;
    const x0 = e.clientX;
    commit();
    drag(e, (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      const j = nearestBound(c, srcTimeFromX(ev.clientX, c));
      const t = srcBounds(c)[j];
      // 他のキーと重ならないように（同じフレームには置かない）
      if (c.keys.some((x) => x !== k && nearestBound(c, x.t) === j)) return;
      k.t = t;
      c.keys.sort((a, b) => a.t - b.t);
      seekSource(t);
      showTip(ev.clientX, srcTl.getBoundingClientRect().top + 18, `◆ ${j + 1} フレーム目（${fmt(t)}）`);
      refreshAll({ skipInspector: true });
    }, () => {
      if (!moved) { undoStack.pop(); seekSource(k.t); }
      selectKey(c, k.id, false);
    });
  }

  // ストリップのクリック/ドラッグでシーク
  strip.addEventListener('pointerdown', (e) => {
    if (blockedWhileRec()) return;
    const c = selectedClip();
    if (!c || !c.ready) return;
    stop();
    if (state.mode !== 'source') setMode('source');
    seekSource(srcTimeFromX(e.clientX, c));
    drag(e, (ev) => seekSource(srcTimeFromX(ev.clientX, c)));
  });

  // ====================================================================
  // 描画: コンポジションタイムライン
  // ====================================================================
  const progTl = $('#progTl');
  const progTrack = $('#progTrack');
  /*
   * タイムラインの拡大・縮小（コンポジションタイムライン。寄る・引く）
   *   寄る（1 倍より上）：#progTl の幅を、倍率のぶん広げる（1 倍 = 全体が見える）。はみ出したぶんは、外側の #progScroll が横にスクロールする。
   *     スクロールバーは、いつも出しておく（出たり消えたりすると、タイムラインの高さと、映像の大きさが変わるため。1210zu から）
   *   引く（1 倍より下。1210zu から）：#progTl の幅はそのままで、表示する長さ（tlZoom.view 秒）を、完成動画より長くする。終わりの右に、空きができる。
   *     長さは秒で持つので、引いたままクリップを伸び縮みさせても、目盛りは動かない。いちばん引くと、完成動画の 10 倍の長さ
   *   タイムラインの中の位置は、どれも #progTl の幅（= tlDur() 秒）に対する割合（%）で置いてあり、マウスの位置 → 時刻も #progTl の矩形から求めるので、
   *   幅を変えるだけで、クリップ・目盛り・再生位置・ドラッグが、そのまま拡大した大きさで動く。
   *   ・操作：見出しの － ＋（まん中は倍率。押すと全体）、Ctrl + ホイール（マウスの位置を中心に）、キーの - と +
   *   ・－ ＋・キーは、再生位置（白い線）が見えていればそこを中心に、見えていなければ、見えている範囲のまん中を中心に
   *   ・いちばん寄ったとき：1 フレームが 24px
   *   ・再生位置が動いて、見えている範囲から出たら、追いかける（再生中は、ページをめくるように。コマ送りは、端に寄せる）
   *   ・再生位置をドラッグしていて、見えている範囲の端まで来たら、その向きへ少しずつ送る
   *   ・倍率は、表示だけのもの（プロジェクトには保存しない）。スマホ用の画面では使わない
   */
  const progScroll = $('#progScroll');
  /*
   * 段（トラック）が多いとき（1210zz から）：タイムラインの高さは、画面の 1/3 ほどまで。そこから先は、縦にスクロールする
   *   縦に動くのは #progScroll。左の設定欄（#laneHeads）は、同じ量だけ動かす。目盛りは、上に残る（CSS の sticky）
   *   タイムラインの上のホイールはコマ送りなので、縦に送るのは、左の設定欄の上のホイールか、右のスクロールバー
   */
  const progWrap = progScroll.closest('.prog-wrap'), laneHeadsEl = $('#laneHeads');
  function syncLaneScroll() {
    const y = progScroll.scrollTop;
    if (laneHeadsEl.scrollTop !== y) laneHeadsEl.scrollTop = y;
    progTl.style.setProperty('--tl-sy', y + 'px');
  }
  progScroll.addEventListener('scroll', syncLaneScroll, { passive: true });
  laneHeadsEl.addEventListener('scroll', () => { if (Math.abs(progScroll.scrollTop - laneHeadsEl.scrollTop) >= 1) progScroll.scrollTop = laneHeadsEl.scrollTop; }, { passive: true }); // Tab キーで、隠れた欄へ移ったとき
  laneHeadsEl.addEventListener('wheel', (e) => {
    if (e.ctrlKey || progScroll.scrollHeight <= progScroll.clientHeight + 1) return;
    e.preventDefault();
    progScroll.scrollTop += e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
  }, { passive: false });
  // その段が、見えるところまで縦に送る
  function revealLane(lane) {
    if (!lane) return;
    const top = lane.offsetTop, bottom = top + lane.offsetHeight + 22, H = progScroll.clientHeight; // 22：目盛りの高さ（段の offsetTop は、目盛りの下から数える）
    if (top < progScroll.scrollTop) progScroll.scrollTop = top; else if (bottom > progScroll.scrollTop + H) progScroll.scrollTop = bottom - H;
    syncLaneScroll();
  }
  // 段をまたぐドラッグの間、上下の端まで来たら、その向きへ少しずつ送る。送ったら tick を呼ぶ
  function laneAutoScroll(tick) {
    let y = null, raf = 0;
    const step = () => {
      raf = 0;
      if (y == null) return;
      const r = progScroll.getBoundingClientRect(), top = r.top + 30, bottom = r.top + progScroll.clientHeight - 14;
      const d = y < top ? -Math.min(8, 1 + (top - y) / 5) : y > bottom ? Math.min(8, 1 + (y - bottom) / 5) : 0, was = progScroll.scrollTop;
      if (!d) return;
      progScroll.scrollTop = was + d;
      if (progScroll.scrollTop === was) return;
      syncLaneScroll();
      tick();
      if (!raf) raf = requestAnimationFrame(step);
    };
    return { at(cy) { y = cy; if (!raf) raf = requestAnimationFrame(step); }, stop() { y = null; if (raf) cancelAnimationFrame(raf); raf = 0; } };
  }
  // big：寄っている倍率（1 以上）。view：引いているときに表示する長さ（秒。0 = 引いていない）。z：いまの倍率（1 より下は、引いている）
  const tlZoom = { big: 1, view: 0, lastT: null, scrubX: null, soon: 0, get z() { return totalDur > 0 && this.view > totalDur + EPS ? totalDur / this.view : this.big; } };
  const TL_ZOOM_STEP = 1.5, TL_ZOOM_FRAME_PX = 24, TL_ZOOM_MIN = 0.1;
  // タイムラインの左端から右端までの長さ（秒）。引いているときは、完成動画より長い
  // 映像のトラックが、どれも空のときは、音のブロックの終わりまで（目盛りと、ブロックを出すため。再生は、映像を置いてから）
  const tlDur = () => Math.max(totalDur || aclipsEnd(), tlZoom.view);
  const tlZoomOff = () => document.body.classList.contains('mobile');
  function tlZoomMax() {
    const F = Math.max(1, Math.round(totalDur * settings.fps));
    return Math.max(1, (F * TL_ZOOM_FRAME_PX) / (progScroll.clientWidth || 800));
  }
  // 拡大して、左へスクロールしているとき：クリップの名前・空のトラックの説明が、見えている範囲に残るように、左からの位置をずらす
  function tlStick() {
    const z = tlZoom.z > 1 && !tlZoomOff();
    const L = z ? progScroll.scrollLeft : 0, V = progScroll.clientWidth;
    for (const e of progTrack.querySelectorAll('.lane-empty')) { e.style.left = z ? L + 'px' : ''; e.style.right = z ? 'auto' : ''; e.style.width = z ? V + 'px' : ''; }
    for (const lab of progTrack.querySelectorAll('.pc-head > .label, .tclip > .label')) {
      const inHead = lab.parentElement.classList.contains('pc-head');
      const host = inHead ? lab.closest('.pclip') : lab.parentElement;
      const base = inHead ? 4 : 6;
      const hidden = z ? Math.max(0, L - host.offsetLeft) : 0;
      lab.style.left = hidden ? Math.min(base + hidden, Math.max(base, host.offsetWidth - 48)) + 'px' : '';
    }
  }
  let tlStickSoon = 0;
  progScroll.addEventListener('scroll', () => { if (!tlStickSoon) tlStickSoon = requestAnimationFrame(() => { tlStickSoon = 0; tlStick(); }); }, { passive: true });
  function syncTlZoomUI() {
    const z = tlZoom.z, max = tlZoomMax();
    $('#tlZoomOut').disabled = z <= TL_ZOOM_MIN + 1e-6 || !totalDur;
    $('#tlZoomIn').disabled = z >= max - 1e-6 || !totalDur;
    const fit = $('#tlZoomFit');
    fit.textContent = z === 1 ? '全体' : '×' + (z >= 10 ? Math.round(z) : z > 1 ? Math.round(z * 10) / 10 : Math.round(z * 100) / 100);
    fit.disabled = z === 1;
    fit.title = z === 1 ? 'タイムラインの全体が、ちょうど収まる大きさにします（いまは、その大きさです）' : `タイムラインの全体が、ちょうど収まる大きさに戻します（いまは ${fit.textContent.slice(1)} 倍）`;
  }
  // anchorX：拡大・縮小の中心にする、画面の上の横の位置（clientX）。省くと、再生位置（見えていなければ、見えている範囲のまん中）
  function setTlZoom(z, anchorX) {
    buildPieces();
    z = tlZoomOff() || !totalDur ? 1 : clamp(z, TL_ZOOM_MIN, tlZoomMax());
    if (Math.abs(z - 1) < 0.001) z = 1;
    const D0 = tlDur();
    const sr = progScroll.getBoundingClientRect(), r = progTl.getBoundingClientRect();
    if (anchorX == null) {
      const px = r.left + (totalDur > 0 ? clamp(state.progT / D0, 0, 1) : 0) * r.width;
      anchorX = px >= sr.left - 1 && px <= sr.right + 1 ? px : sr.left + sr.width / 2;
    }
    const at = r.width > 0 ? clamp((anchorX - r.left) / r.width, 0, 1) * D0 : 0; // 中心にする時刻（秒）
    tlZoom.big = Math.max(1, z);
    tlZoom.view = z < 1 ? totalDur / z : 0;
    progTl.style.width = z > 1 ? (z * 100) + '%' : '';
    progScroll.scrollLeft = z <= 1 ? 0 : (at / totalDur) * progTl.getBoundingClientRect().width - (anchorX - sr.left);
    syncTlZoomUI();
    // 目盛りの間隔は幅で決まるので、描き直す（ホイールで続けて変えたときは、1 回にまとめる）
    if (!tlZoom.soon) tlZoom.soon = requestAnimationFrame(() => { tlZoom.soon = 0; renderProgramTimeline(); });
  }
  // いまの倍率から f 倍にする。全体がちょうど収まる所（1 倍）をまたぐときは、いったんそこで止める（引きすぎずに、全体の表示に戻せるように）
  function tlZoomBy(f, anchorX) {
    buildPieces();
    const z0 = tlZoom.z, z = z0 * f;
    setTlZoom((z0 > 1 && z < 1) || (z0 < 1 && z > 1) ? 1 : z, anchorX);
  }
  // 見えている範囲の左右の端（clientX）。拡大していないときは、タイムラインの端と同じ
  function tlViewRect() {
    const sr = progScroll.getBoundingClientRect(), r = progTl.getBoundingClientRect();
    return { left: Math.max(sr.left, r.left), right: Math.min(sr.left + progScroll.clientWidth, r.right) };
  }
  // 再生位置を追いかける（renderPlayheads から、描き直しのたびに呼ぶ）。progT：白い線の時刻
  function tlFollow(progT) {
    if (tlZoom.z <= 1 || !totalDur || state.mode !== 'program') { tlZoom.lastT = null; return; }
    const W = progTl.offsetWidth, V = progScroll.clientWidth, L = progScroll.scrollLeft;
    if (tlZoom.scrubX != null) {
      // 再生位置をドラッグしている：端の近くにいる間、その向きへ送って、マウスの下の時刻へ合わせ直す
      const v = tlViewRect(), EDGE = 28;
      const o = tlZoom.scrubX > v.right - EDGE ? tlZoom.scrubX - (v.right - EDGE) : tlZoom.scrubX < v.left + EDGE ? tlZoom.scrubX - (v.left + EDGE) : 0;
      if (o) {
        const before = progScroll.scrollLeft;
        progScroll.scrollLeft = before + Math.sign(o) * clamp(Math.abs(o) * 0.35, 2, 36);
        if (progScroll.scrollLeft !== before) progSeekAt(clamp(tlZoom.scrubX, v.left, v.right));
      }
      tlZoom.lastT = state.progT;
      return;
    }
    // 動いていない間は、手でスクロールした位置のまま（拡大した直後も：Ctrl + ホイールで、再生位置から離れた所へ寄ったときに、引き戻さない）
    if (tlZoom.lastT == null) { tlZoom.lastT = progT; return; }
    if (Math.abs(progT - tlZoom.lastT) < 1e-7) return;
    tlZoom.lastT = progT;
    const x = (progT / totalDur) * W, m = Math.min(48, V * 0.1);
    if (state.playing) { if (x > L + V - m || x < L) progScroll.scrollLeft = x - m; }
    else if (x < L + m) progScroll.scrollLeft = x - m;
    else if (x > L + V - m) progScroll.scrollLeft = x - V + m;
  }
  $('#tlZoomOut').addEventListener('click', (e) => { tlZoomBy(1 / TL_ZOOM_STEP); e.currentTarget.blur(); });
  $('#tlZoomIn').addEventListener('click', (e) => { tlZoomBy(TL_ZOOM_STEP); e.currentTarget.blur(); });
  $('#tlZoomFit').addEventListener('click', (e) => { setTlZoom(1); e.currentTarget.blur(); });
  // Ctrl + ホイール（トラックパッドのピンチも、ブラウザからは Ctrl + ホイールとして届く）：マウスの位置を中心に拡大・縮小
  progScroll.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    if (tlZoomOff() || document.querySelector('dialog[open]')) return;
    let d = e.deltaY;
    if (e.deltaMode === 1) d *= 40; else if (e.deltaMode === 2) d *= 800;
    if (d) tlZoomBy(Math.exp(-clamp(d, -300, 300) * 0.0022), e.clientX);
  }, { passive: false });

  // 表示の順番：上に重なるトラックを上に（重ね順の逆）
  const laneOrder = () => stackOrder.slice().reverse();
  function renderProgramTimeline() {
    buildPieces();
    progTrack.innerHTML = '';
    const ruler = $('#ruler');
    ruler.innerHTML = '';
    const cnt = (tr) => tr.clips.filter((c) => c.ready).length;
    $('#progTlInfo').textContent = allClips().length
      ? `${tracks.length <= 6 ? tracks.map((tr) => `${tr.id} ${cnt(tr)}`).join(' / ') : `映像 ${tracks.length} 本・${tracks.reduce((n, tr) => n + cnt(tr), 0)}`} クリップ ｜ 合計 ${Math.round(playEnd() * settings.fps)} フレーム（${fmt(playEnd())}・${settings.fps}fps）` // 1210zr：ここに「音声off」は出さない（出たり消えたりで、右の説明が次の行に落ちて、レイアウトが動くため）
      : '';
    renderLaneHeads();

    // 目盛り
    if (tlDur() > 0) {
      const W = progTl.clientWidth || 800, D = tlDur(); // D：引いているときは、終わりの右まで（.over = 終わりより右の数字）
      if (settings.rulerUnit === 'sec') {
        const target = (D / W) * 90;
        const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
        const stepS = steps.find((s) => s >= target) || 1200;
        for (let t = 0; t <= D + EPS; t += stepS) ruler.append(el('span', { class: t > totalDur + EPS ? 'over' : '', style: `left:${pct(t, D)}` }, fmt(t).replace(/\.00$/, '')));
      } else {
        // フレーム番号（1 から。N フレーム目の始まりの位置に書く）
        const fps = settings.fps, F = Math.round(D * fps), last = Math.round(totalDur * fps);
        const target = (F / W) * 56;
        const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
        const stepF = steps.find((s) => s >= target) || 10000;
        const tick = (n) => ruler.append(el('span', { class: n > last ? 'over' : '', style: `left:${pct((n - 1) / fps, D)}`, title: `${n} フレーム目（${fmt((n - 1) / fps)}）` }, String(n)));
        tick(1);
        for (let n = stepF; n <= F; n += stepF) if (n > 1) tick(n);
      }
      for (const m of tlMarks) {
        const k = Math.round(m.t * settings.fps), left = pct(k / settings.fps, D);
        if (k / settings.fps > D + EPS) continue; // 引いて見える範囲より後ろ
        ruler.append(markEl(m, k, left, null));
        progTrack.append(el('div', { class: 'tlm-line', style: `left:${left}` }));
      }
    }
    renderWork();
    const curTf = tfToolTarget();
    // テキストの段：いちばん上（文字があるとき・テキストの道具を使っているときだけ出す）
    progTl.classList.toggle('with-text', textLaneOn());
    progTl.classList.toggle('with-audio', audioLaneOn()); // 分離した音の段：いちばん下（分離した音・足した音声トラックがあるときだけ出す）
    // 高さは、段の数で決める。多いときは、#progScroll が縦にスクロールする（左の設定欄は、いっしょに動かす）
    progTl.style.height = 19 + 40 * (tracks.length + (textLaneOn() ? 1 : 0) + audioLanes()) + 'px';
    progWrap.classList.toggle('tall', progScroll.scrollHeight > progScroll.clientHeight + 1);
    // クリップがなくなったら、拡大をやめる。長さが変わったら、ボタン（いちばん寄れる所）を合わせ直す
    if ((tlZoom.big > 1 || tlZoom.view) && (!totalDur || tlZoomOff())) { tlZoom.big = 1; tlZoom.view = 0; progTl.style.width = ''; }
    syncTlZoomUI();
    if (textLaneOn()) progTrack.append(renderTextLane());
    for (const id of laneOrder()) {
      const tr = trackById(id);
      const lane = el('div', { class: 'lane' + (id === activeTid ? ' active' : '') + (tr.visible ? '' : ' off'), 'data-track': id });
      lane._track = tr;
      progTrack.append(lane);
      if (!tr.pieces.length) {
        lane.append(el('div', { class: 'lane-empty' }, tr.clips.length ? '読み込み中…' : document.body.classList.contains('mobile') ? (autoPlaceOn() ? `トラック ${id}：空（左の「${id}」を押してから、上の「＋ 動画」）` : `トラック ${id}：空（左の「${id}」を押してから、ソースの「＋ ${id} に置く」）`) : `トラック ${id}：空（左の素材を、ここへドラッグ）`));
        continue;
      }
      renderLaneClips(tr, lane, curTf);
    }
    if (audioLaneOn()) { for (const at of atracks) progTrack.append(renderAudioLane(at)); sepNeed(); }
    if (tlZoom.z < 1) progTrack.append(el('div', { class: 'tl-over', style: `left:${pct(totalDur, tlDur())}` })); // 引いているとき：完成動画の終わりより右
    syncTlActs();
    tlStick();
    syncLaneScroll();
    markTail(); // まとめて選んでいるクリップの印
  }
  /*
   * タイムラインのクリップの操作ボタン（.pc-acts）：クリップを右クリックすると出る（1210y から。それまでは、マウスを乗せると出た）
   *   出ている間は、ボタンを続けて押せる（タイムラインを描き直しても、同じクリップに出し直す：syncTlActs）
   *   しまうのは：マウスがそのクリップ（とボタン）から離れたとき・ほかの所を押したとき・Esc
   *   スマホ用の画面では出さない（これまでどおり。指の長押しは、クリップの移動）
   */
  let tlActsId = null;
  function syncTlActs() {
    if (tlActsId == null) return;
    const block = [...progTrack.querySelectorAll('.pclip')].find((b) => b._clip && b._clip.id === tlActsId);
    if (!block) { tlActsId = null; return; }
    block.classList.add('acts-open');
    placeTlActs(block, block.querySelector('.pc-acts'));
  }
  function closeTlActs() {
    if (tlActsId == null) return;
    tlActsId = null;
    for (const b of progTrack.querySelectorAll('.pclip.acts-open')) b.classList.remove('acts-open');
  }
  function openTlActs(c) {
    closeTlActs();
    if (!c || blockedWhileRec()) return;
    tlActsId = c.id;
    syncTlActs();
  }
  document.addEventListener('pointerdown', (e) => { if (tlActsId != null && !(e.target.closest && e.target.closest('.pclip.acts-open .pc-acts'))) closeTlActs(); }, true);
  // マウスが離れたかどうかは、場所で調べる（ドラッグ中はタイムラインがポインターをつかんでいて、再生位置の線も上に重なるので、e.target では分からない）
  document.addEventListener('pointermove', (e) => {
    if (tlActsId == null || e.pointerType !== 'mouse') return;
    const block = progTrack.querySelector('.pclip.acts-open');
    if (!block) return;
    const inside = (r) => e.clientX >= r.left - 4 && e.clientX <= r.right + 4 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4;
    if (!inside(block.getBoundingClientRect()) && !inside(block.querySelector('.pc-acts').getBoundingClientRect())) closeTlActs();
  });
  window.addEventListener('blur', closeTlActs);
  function renderLaneClips(tr, lane, curTf) {
    const list = tr.clips;
    // クリップごとのブロック
    const byClip = new Map();
    for (const p of tr.pieces) {
      if (!byClip.has(p.clip)) byClip.set(p.clip, []);
      byClip.get(p.clip).push(p);
    }
    for (const [c, ps] of byClip) {
      const start = ps[0].outStart;
      const end = ps[ps.length - 1].outStart + ps[ps.length - 1].outDur;
      const ci = list.indexOf(c);
      const block = el('div', { class: 'pclip' + (c.gap ? ' gap' : '') + (c.id === state.selectedId && tr.id === activeTid && !selAclip() ? ' sel' + (state.autoSel === c.id ? ' auto' : '') : ''), style: `left:${pct(start, tlDur())};width:${pct(end - start, tlDur())}` });
      block._clip = c;
      // クリップ名の帯：ドラッグで移動（順番・トラック。動かさずに離すと、選ぶだけ）。スマホ用の画面では、長押ししてから動かす（progTl の pointerdown）
      const head = el('div', { class: 'pc-head', title: `${tr.id}-${ci + 1}. ${c.name}\nドラッグで移動（順番・トラック。クリックで選択、Shift+クリックで、足して選択）\n最後のクリップ・となりに空白のあるクリップは、左右にドラッグで、時間をずらせます（空白が入る・伸び縮みする）\n右クリックで、操作のボタン（移動・複製・切る・削除・反転・逆再生・音声）` },
        el('span', { class: 'label' }, `${ci + 1}. ${c.name}`),
        // 音声が on のクリップの印（左の一覧が素材だけになったので、クリップごとの音声の状態は、ここに出す。off・音声なしは、何も出さない）
        c.sep ? el('span', { class: 'pc-audio pc-sep', title: '音を分離しています（音は、いちばん下の ♪ の段。右クリックで出る「戻」で、元に戻せます）' }, '♪↓')
          : !c.gap && !c.still && !c.muted && !c.reverse && !settings.noAudio && c.hasAudio !== false ? el('span', { class: 'pc-audio', title: '音声on（右クリックで出る ♪ で切り替え）' }, '♪') : null,
        maskLive(c) ? el('span', { class: 'pc-mask', title: 'マスクを使っています（プロパティの「マスク」で、直す・外す）' }, icon('icoMask', 11)) : null);
      head.addEventListener('pointerdown', (e) => { if (document.body.classList.contains('mobile')) return; useTrack(tr); startClipReorder(e, c); });
      const body = el('div', { class: 'pc-body' });
      block.append(head, body);
      // 右クリックで出るボタン（左右へ移動・複製・切る・削除・反転・逆再生・音声）。1210y までは、マウスを乗せると出た
      const B = (title, text, fn, opts = {}) => {
        const b = el('button', { class: opts.cls || '', title, disabled: !!opts.disabled }, text);
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        b.addEventListener('click', (e) => { e.stopPropagation(); if (blockedWhileRec()) return; if (tr.id !== activeTid) setActiveTrack(tr.id, false); fn(b, e); });
        return b;
      };
      const last = list.length - 1;
      const acts = el('div', { class: 'pc-acts' },
        B('左へ', '←', (b) => moveClip(c.id, ci - 1, b), { disabled: ci <= 0 }),
        B('右へ', '→', (b) => moveClip(c.id, ci + 2, b), { disabled: ci >= last }),
        c.gap ? null : B('このクリップから後ろを、全部選ぶ（まとめて動かせます。Shift を押しながらだと、全トラック） (a)', '⇥', (b, e) => selectTail(c, e.shiftKey, b), { cls: tail && tail.id === c.id ? 'on' : '' }),
        B('複製', '⧉', (b) => duplicateClip(c.id, b)),
        c.gap ? null : B('まとめる：このクリップ（一緒に選んでいるものがあれば、全部）を、1 本にまとめます (Ctrl+G)', '▣', (b) => groupClips(b, c), { cls: 'grp-btn' }),
        nestOf(c) ? B('ばらす：この 1 本を、中のクリップに戻します (Ctrl+Shift+G)', '⊞', (b) => ungroupClip(c, b), { cls: 'ungrp-btn' }) : null,
        B('現在位置（白い線）で切る：このクリップを 2 つに分けます (b)', '✂', (b) => cmdSplit(c, b), { cls: 'pc-split' }),
        B('削除', '✕', (b) => removeClip(c.id, b)),
        B(c.flipH ? '左右反転を戻す' : '左右反転', '⇋', (b) => toggleFlip(c, 'flipH', b), { cls: c.flipH ? 'on' : '' }),
        B(c.flipV ? '上下反転を戻す' : '上下反転', '⇅', (b) => toggleFlip(c, 'flipV', b), { cls: c.flipV ? 'on' : '' }),
        c.still || c.gap ? null : B(c.reverse ? '逆再生を戻す' : '逆再生（後ろから前へ再生）', '逆', (b) => toggleReverse(c, b), { cls: 'rev-btn' + (c.reverse ? ' on' : '') }),
        c.hasAudio === false
          ? B('音声none（この動画には音声が入っていません）', '♪', () => {}, { cls: 'audio-off', disabled: true })
          : c.sep ? B('音を分離しています（音量・位置は、いちばん下の ♪ の段のブロックで）', '♪', () => {}, { cls: 'audio-off', disabled: true })
          : B(c.muted ? '音声on' : '音声off', '♪', (b) => toggleClipAudio(c, b), { cls: c.muted ? 'audio-off' : '' }),
        // 音の分離：このクリップの音を、いちばん下の ♪ の段に分ける ／ 元に戻す
        !canSep(c) ? null
          : c.sep ? B('分離をやめる：音を、映像に付いた元の状態に戻します（分けて編集した音は、消えます）', '戻', (b) => unsepGroup(c.sep, b), { cls: 'sep-btn on' })
          : B('音を分離：このクリップの音を、いちばん下の ♪ の段に分けます（分けた音は、動かしたり、切ったりできます）', '分', (b) => sepClip(c, b), { cls: 'sep-btn' }));
      acts.addEventListener('pointerdown', (e) => { useTrack(tr); startClipReorder(e, c); }); // ボタンの間はドラッグで移動
      block.append(acts);
      // 動きのキー（◆）：クリックでその位置へ、ドラッグで時間をずらす
      const dur = end - start;
      for (const k of c.tfKeys) {
        if (k.t > dur + EPS || k.t < -EPS) continue;
        const on = curTf && curTf.clip === c && Math.abs(curTf.t - k.t) < 0.5 / settings.fps;
        const d = el('div', { class: 'tfk' + (on ? ' sel' : ''), style: `left:${pct(k.t, dur)}`, title: `スライドのキー ${fmt(k.t)}（クリックで移動・ドラッグで時間をずらす）` });
        d.addEventListener('pointerdown', (e) => { useTrack(tr); startTfKeyDrag(e, c, k, dur); });
        block.append(d);
      }
      drawOpLine(block, c, dur, tr);
      for (const m of c.marks) { const k = markFrame(ps, m); if (k != null) block.append(markEl(m, k, pct(k / settings.fps - start, dur), c)); }
      // 再生する区間の、いちばん左といちばん右：その端をドラッグすると、イン点・アウト点（Ctrl を押しながらだと、長さ＝伸縮率）
      const plays = ps.filter((x) => x.type === 'play');
      const trimKey = (e) => e.ctrlKey || e.metaKey;
      for (const p of ps) {
        const nom = p.type === 'play' ? p.nominal : 1; // 設定した伸縮率（フレームに合わせた実際の速さではなく）
        const cls = p.type === 'hold' ? ' hold' : Math.abs(nom - 1) < 0.005 ? '' : nom < 1 ? ' slow' : ' fast';
        const pe = el('div', { class: 'piece' + cls, style: `left:${pct(p.outStart - start, end - start)};width:${pct(p.outDur, end - start)}` },
          el('span', { class: 'sp' }, c.gap ? '' : p.type === 'hold' ? `静止 ${p.frames}フレーム` : (p.rev ? '◂逆再生 ' : '') + (Math.abs(nom - 1) < 0.005 ? '' : fmtStretch(nom))));
        pe.title = p.type === 'hold' ? `静止 ${p.frames} フレーム（${p.outDur.toFixed(2)}秒。右端ドラッグでフレーム単位に伸縮）` : `${p.rev ? '逆再生 ' : ''}${fmt(p.rev ? p.srcEnd : p.srcStart)}${p.rev ? '→' : '–'}${fmt(p.rev ? p.srcStart : p.srcEnd)} 尺${fmtStretch(nom)} → ${p.frames} フレーム（${p.outDur.toFixed(2)}秒。端をドラッグでイン点・アウト点、Ctrl＋ドラッグで長さ＝伸縮率）`;
        const edgeL = p === plays[0], edgeR = p === plays[plays.length - 1];
        const grip = el('div', { class: 'grip' + (edgeR ? ' trim' : '') });
        grip.addEventListener('pointerdown', (e) => { useTrack(tr); if (edgeR && !trimKey(e)) startTrimDrag(e, p, grip, 'R'); else startPieceDrag(e, p, grip); });
        pe.append(grip);
        if (edgeL) {
          const gl = el('div', { class: 'grip grip-l trim' });
          gl.addEventListener('pointerdown', (e) => { useTrack(tr); if (trimKey(e)) startPieceDrag(e, p, gl, -1); else startTrimDrag(e, p, gl, 'L'); });
          pe.append(gl);
        }
        body.append(pe);
      }
      lane.append(block);
    }
  }

  // ====================================================================
  // トラックの切り替えと設定、足す・消す
  // ====================================================================
  // 編集するトラックを切り替える（ソース表示・プロパティがそのトラックになる。素材を「＋」で置く先も）
  function setActiveTrack(id, render = true) {
    if (activeTid === id) return;
    activeTid = id;
    clips = activeTrack().clips;
    buildPieces();
    const i = trackPieceAt(activeTrack(), state.progT);
    const c = i >= 0 ? activeTrack().pieces[i].clip : clips[0];
    // 素材（左のソース）を選んでいるときは、選んだままにする（素材を選ぶ → 置く先のトラックを選ぶ → ＋・「タイムラインに置く」の順で使えるように）
    const keepSrc = isBin(clipById.get(state.selectedId)) && bin.includes(clipById.get(state.selectedId));
    if (!keepSrc) {
      state.selectedId = state.autoSel = c ? c.id : null;
      state.selectedKeyId = null;
      state.selectedSeg = 0;
    }
    state.pieceIdx = i;
    if (state.mode === 'source' && !keepSrc) { stop(); activeVideo = c ? c.video : null; pauseAllExcept(activeVideo); }
    if (maskTool.on) syncMaskTools();
    if (render) refreshAll();
  }
  // タイムライン上の操作の前に：そのトラックを編集中にする（ドラッグ中なので画面は作り直さない）
  let trackSwitchedInDrag = false;
  function useTrack(tr) {
    if (tr.id === activeTid) return;
    setActiveTrack(tr.id, false);
    trackSwitchedInDrag = true;
    window.addEventListener('pointerup', () => { if (trackSwitchedInDrag) { trackSwitchedInDrag = false; refreshAll(); } }, { once: true });
  }
  function setTrackProp(tr, key, value, msg) {
    if (blockedWhileRec()) return;
    commit();
    tr[key] = value;
    if (key === 'muted') resetSilent();
    for (const c of tr.clips) updateClipGain(c);
    if (key === 'visible' && state.mode === 'program') seekProgram(state.progT);
    if (msg) toast(msg);
    refreshAll();
  }
  function moveTrackInStack(tr, dir) {
    if (blockedWhileRec()) return;
    const i = stackOrder.indexOf(tr.id), j = i + dir;
    if (j < 0 || j >= stackOrder.length) return;
    commit();
    [stackOrder[i], stackOrder[j]] = [stackOrder[j], stackOrder[i]];
    toast(`トラック ${tr.id} を${dir > 0 ? '上' : '下'}に重ねました（重ね順：下から ${stackOrder.join(' → ')}）`);
    refreshAll();
  }
  // 映像トラックを足す：いちばん手前（タイムラインのいちばん上）に、空のトラックを出して、編集中にする
  function addVideoTrack() {
    if (blockedWhileRec()) return null;
    stop();
    commit();
    let n = 0;
    while (trackById(tidAt(n))) n++;
    const tr = makeTrack(tidAt(n));
    tracks.push(tr);
    stackOrder.push(tr.id);
    if (state.mode !== 'program') setMode('program');
    setActiveTrack(tr.id, false);
    refreshAll();
    revealLane(progTrack.querySelector(`.lane[data-track="${tr.id}"]`));
    toast(`映像トラック ${tr.id} を、いちばん手前に足しました`, null, 2200);
    return tr;
  }
  // 足した映像トラックを、入っているクリップごと消す（A・B・C は消さない）
  function removeVideoTrack(tr) {
    if (blockedWhileRec() || !tracks.includes(tr) || BASE_TIDS.includes(tr.id)) return false;
    stop();
    commit();
    const i = stackOrder.indexOf(tr.id), n = tr.clips.filter((c) => !c.gap).length;
    if (activeTid === tr.id) setActiveTrack(stackOrder[i - 1] || stackOrder[i + 1], false);
    for (const c of tr.clips) { revRelease(c); c.video.pause(); }
    stackOrder.splice(i, 1);
    setTrackList(trackIds().filter((id) => id !== tr.id));
    toast(`映像トラック ${tr.id} を消しました${n ? `（入っていたクリップ ${n} つも消えています）` : ''}。Ctrl+Z で戻せます`, null, n ? 3600 : 2200);
    applyOutputSize();
    refreshAll();
    if (state.mode === 'program') seekProgram(state.progT);
    return true;
  }
  function laneDelBtn(title, fn) {
    const b = el('button', { class: 'lh-btn lh-del', title: title + '（Ctrl+Z で戻せます）', 'aria-label': title }, '✕');
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    return b;
  }
  // トラックを選ぶメニュー（サムネイル表示・フレームの保存・鉛筆の置く先・参考画）の中身を、いまあるトラックに合わせる
  let trackMenuKey = BASE_TIDS.join();
  function syncTrackMenus() {
    const key = trackIds().join();
    if (key === trackMenuKey) return;
    trackMenuKey = key;
    if (settings.pipTrack !== 'orig' && !trackById(settings.pipTrack)) settings.pipTrack = 'orig';
    for (const [id, label, def] of [['#pipTrackBar', (t) => `タイムライン ${t}`, 'orig'], ['#frameWhat', (t) => `タイムライン ${t} だけ（透明を残す）`, 'all'], ['#penTrack', (t) => t, 'auto'], ['#refTrack', (t) => t, 'C']]) {
      const sel = $(id), was = id === '#pipTrackBar' ? settings.pipTrack : sel.value;
      const own = [...sel.options].filter((o) => TID_RE.test(o.value));
      const next = own[own.length - 1].nextSibling;
      for (const t of trackIds()) sel.insertBefore(el('option', { value: t }, label(t)), next);
      for (const o of own) o.remove();
      sel.value = was;
      if (sel.selectedIndex < 0) sel.value = def;
    }
  }
  // レーンの左の設定欄：名前（押すと編集中に）、表示、音声、マスク、重ね順、不透明度
  function renderLaneHeads() {
    const box = $('#laneHeads');
    box.innerHTML = '';
    syncTrackMenus();
    // トラックを足すボタン：パソコン用は、目盛りの左の空き。スマホ用は、いちばん下（指で押せる大きさ。音声の段は、見るだけなので出さない）
    const mobileUi = document.body.classList.contains('mobile');
    const addBtn = (id, text, title, fn) => { const b = el('button', { id, title }, text); b.addEventListener('click', (e) => { e.stopPropagation(); fn(); }); return b; };
    const adds = el('div', { class: 'lane-add' }, addBtn('addVTrack', '＋ 映像', '映像トラックを足します（D・E …。いくつでも足せます）。いちばん手前に重なります', addVideoTrack),
      mobileUi ? null : addBtn('addATrack', '＋ 音声', '音声トラック（♪ の段）を足します。いくつでも足せます。分離した音のブロックを、段に分けて置けます', addAudioTrack));
    const hasDel = tracks.length > BASE_TIDS.length;
    box.classList.toggle('has-del', hasDel);
    // ワークエリア（cmdWork）：再生・レンダリングする範囲を、白い線の位置で決める。スマホ用には出さない
    if (!mobileUi) adds.append(el('span', { class: 'wa-group' + (playRange().on ? ' on' : ''), id: 'waGroup', role: 'group', 'aria-label': 'ワークエリア（再生・レンダリングする範囲）' },
      el('span', { class: 'wa-lbl', title: playRange().on ? `ワークエリア：${rangeText(playRange())}\nこの範囲だけを、再生・レンダリングします` : 'ワークエリア：再生・レンダリングする範囲（いまは、全体）' }, '範囲'),
      addBtn('waIn', '始', 'ワークエリアの始まりを、現在位置（白い線）のフレームにします (Shift+I)。\nこの範囲だけを、再生・レンダリングします', () => cmdWork('in')),
      addBtn('waOut', '終', 'ワークエリアの終わりを、現在位置（白い線）のフレームにします (Shift+O)。そのフレームも入ります', () => cmdWork('out')),
      (() => { const b = addBtn('waClear', '✕', 'ワークエリアを解除します（全体を再生・レンダリングします）', () => cmdWork(null)); b.disabled = !workArea; return b; })()));
    if (!mobileUi) box.append(adds);
    if (textLaneOn()) box.append(textLaneHead());
    const audioHeads = audioLaneOn() ? atracks.map(audioLaneHead) : [];
    laneOrder().forEach((id, row) => {
      const tr = trackById(id);
      const si = stackOrder.indexOf(id);
      const btn = (cls, title, text, fn, disabled) => {
        const b = el('button', { class: 'lh-btn ' + cls, title, disabled: !!disabled }, text);
        b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
        return b;
      };
      // 不透明度：数値（%）で入れる。打っている間もプレビューに反映し、元に戻す 1 回ぶんにまとめる
      const op = el('input', { type: 'number', class: 'lh-opn', min: 0, max: 100, step: 1, inputmode: 'numeric', value: Math.round(tr.opacity * 100), title: `トラック ${id} の不透明度（0〜100 %。数値の上で左右にドラッグ、または ↑↓ キーでも変えられます）`, 'aria-label': `トラック ${id} の不透明度（%）` });
      let opCommitted = false;
      op.addEventListener('input', () => {
        if (liveRec()) { op.value = Math.round(tr.opacity * 100); return; }
        if (op.value === '' || !isFinite(+op.value)) return; // 打っている途中（空）は、まだ変えない
        const n = clamp(Math.round(+op.value), 0, 100);
        if (Math.round(tr.opacity * 100) === n) return;
        if (!opCommitted) { commit(); opCommitted = true; }
        tr.opacity = n / 100;
      });
      // 入力を終えたら（Enter・ほかの場所を押す）、範囲に収めた値を書き直す
      op.addEventListener('change', () => { opCommitted = false; op.value = Math.round(tr.opacity * 100); });
      op.addEventListener('blur', () => { opCommitted = false; op.value = Math.round(tr.opacity * 100); });
      op.addEventListener('focus', () => op.select());
      op.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') op.blur(); });
      op.addEventListener('click', (e) => e.stopPropagation());
      // 数値の上でマウスの左ボタンを押したまま左右に動かす：動かしたぶんだけ増減（1px = 1 %。右へ動かすと増える）
      //   動かさずに離したときは、これまでどおり数値を打てる（欄を選ぶ）。指・ペンは、これまでどおり押して数値を打つ
      let opArmed = false;
      op.addEventListener('mousedown', (e) => { if (opArmed) e.preventDefault(); }); // 文字の選択・欄の選択は、離したときに決める
      op.addEventListener('pointerdown', (e) => {
        opArmed = e.pointerType === 'mouse' && e.button === 0;
        if (!opArmed) return;
        const x0 = e.clientX, v0 = Math.round(tr.opacity * 100);
        let moved = false;
        try { op.setPointerCapture(e.pointerId); } catch (_) { /* つかめなくても、window で追う */ }
        let cx = x0;
        const apply = () => {
          const raw = v0 + Math.round(cx + pusher.push - x0);
          const n = clamp(raw, 0, 100);
          tr.opacity = n / 100;
          op.value = n;
          return n === raw; // 0・100 に着いたら、端の押し込みはそこまで
        };
        const pusher = edgePusher(() => (moved ? apply() : false));
        const move = (ev) => {
          cx = ev.clientX;
          if (!moved) {
            if (Math.abs(cx - x0) < 3 || liveRec()) return;
            moved = true;
            if (document.activeElement === op) op.blur();
            commit();
            document.body.classList.add('scrub-x');
          }
          pusher.at(cx);
          apply();
        };
        const up = () => {
          pusher.stop();
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          opArmed = false;
          document.body.classList.remove('scrub-x');
          if (!moved && document.activeElement !== op) op.focus(); // 押しただけ：数値を打つ
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      });
      box.append(el('div', { class: 'lane-head' + (id === activeTid ? ' active' : '') + (tr.visible ? '' : ' off'), 'data-track': id },
        el('div', { class: 'lh-row' },
          btn('lh-name', `トラック ${id}（押すと、このトラックを編集します。左の素材の「＋」・ダブルクリックで置く先も、このトラックになります）`, id, () => setActiveTrack(id)),
          btn('lh-eye' + (tr.visible ? ' on' : ''), tr.visible ? '表示中（押すと非表示）' : '非表示（押すと表示）', tr.visible ? '👁' : '–', () => setTrackProp(tr, 'visible', !tr.visible, `トラック ${id}：${tr.visible ? '非表示' : '表示'}`)),
          btn('lh-audio' + (tr.muted ? ' audio-off' : ' on'), tr.muted ? 'このトラックの音声off（押すと音声on）' : 'このトラックの音声on（押すと音声off）', '♪', () => setTrackProp(tr, 'muted', !tr.muted, `トラック ${id}：音声${tr.muted ? 'on' : 'off'}`)),
          btn('lh-up', '上に重ねる', '▲', () => moveTrackInStack(tr, 1), si >= stackOrder.length - 1),
          btn('lh-down', '下に重ねる', '▼', () => moveTrackInStack(tr, -1), si <= 0),
          el('label', { class: 'lh-op', title: '不透明度' }, op, el('span', { class: 'lh-pct', 'aria-hidden': 'true' }, '%')),
          !hasDel ? null : BASE_TIDS.includes(id) ? el('span', { class: 'lh-nodel' }) : laneDelBtn(`映像トラック ${id} を消す`, () => removeVideoTrack(tr))),
      ));
    });
    box.append(...audioHeads); // 分離した音の段：いちばん下
    if (mobileUi) box.append(adds);
  }

  // ボタンはクリップの中央に出す。タイムラインの左右の端からはみ出すときだけ内側へずらす
  function placeTlActs(block, acts) {
    acts.style.left = '50%';
    acts.style.display = 'flex'; // 幅を測るため（表示されるときと同じ）
    const b = block.getBoundingClientRect(), t = tlViewRect(); // 拡大しているときは、見えている範囲の端
    const w = acts.offsetWidth;
    acts.style.display = '';
    const center = clamp(b.left + b.width / 2, t.left + w / 2, t.right - w / 2);
    acts.style.left = (center - b.left) + 'px';
  }
  function progTimeFromX(clientX) {
    const r = progTl.getBoundingClientRect();
    return Math.min(totalDur, clamp((clientX - r.left) / r.width, 0, 1) * tlDur()); // 引いているとき、終わりより右は、終わりの位置
  }

  /*
   * 長さの変化を、となりの空白で受け止める（1211c から）
   *   クリップの長さを変えたとき（端のドラッグ・イン点とアウト点・伸縮率・静止・静止画の長さ）、となりの空白がその分だけ伸び縮みして、
   *   その先のクリップの位置は変わらない。それまでは、後ろのクリップが全部ずれた
   *   ・side 'R'（右端が動く）：後ろの空白。前にだけ空白があるクリップを縮めたときは、後ろに空白を作る
   *   ・side 'L'（左端が動く）：前の空白（クリップの終わりの位置は、そのまま）。前に空白がなければ、'R' と同じ
   *   ・空白の長さを変えたとき：その後ろにある、いちばん近い空白（間のクリップだけが、まとめて動く）
   *   ・空白が足りないとき：端のドラッグは、そこで止まる（room）。数字で変えたときは、足りない分だけ、後ろがずれる（お知らせを出す）
   *   ・となりに空白がないクリップは、これまでどおり（後ろがずれる）。端のドラッグで Alt を押している間も、同じ（free）
   *   0 フレームになった空白は、並びから抜く（ドラッグの途中で戻せば、また入る）
   *   ・イン点・アウト点を決めたとき（keep。1211n から）：となりに空白がなくても、切った分の空白を作る。クリップの残った所も、ほかのクリップも、動かない
   *     （In / Out・i / o・プロパティの数字・ソースタイムラインのつまみ。クリップの端のドラッグは、上のとおり）。最後のクリップの後ろには、作らない
   * holdAround は、変える前に呼ぶ。返り値の apply を、変えたあとに呼ぶ（何度呼んでも、はじめの状態から計算する）。関係する空白がなければ null
   */
  function holdAround(c, side = 'R', keep = false) {
    const tr = c && !isBin(c) ? trackOf(c) : null, list = tr ? tr.clips : [], base = list.slice(), i = base.indexOf(c);
    if (i < 0) return null;
    const fps = settings.fps, L0 = clipOutFrames(c);
    const gl = !c.gap && base[i - 1] && base[i - 1].gap ? base[i - 1] : null;
    const j = c.gap ? base.findIndex((x, k) => k > i && x.gap) : base[i + 1] && base[i + 1].gap ? i + 1 : -1;
    const gr = j > 0 ? base[j] : null, beyond = gr ? keep || j < base.length - 1 : i < base.length - 1;
    if (c.gap || c.still) keep = false;
    const left = side === 'L' && (!!gl || keep);
    if (!left && !(beyond && (gl || gr || keep))) return null;
    const a0 = gl ? clipOutFrames(gl) : 0, b0 = gr ? clipOutFrames(gr) : 0, ha = gl ? gl.holdEnd : 0, hb = gr ? gr.holdEnd : 0;
    let extra = null, extraL = null;
    const blank = () => (gl || gr ? (gl || gr).file : blankNow());
    const grown = () => clipOutFrames(c) - L0;
    const apply = (free) => {
      if (list.some((x) => x !== extra && x !== extraL && !base.includes(x))) return { push: 0, text: '' }; // 途中で、ほかのクリップが入った：触らない
      let a = a0, b = b0, made = 0, madeL = 0, push = 0, rest = free ? 0 : grown();
      if (left && !free && !gl) { if (rest < 0) { madeL = -rest; rest = 0; } }
      else if (left && !free) { a = a0 - rest; rest = a < 0 ? -a : 0; a = Math.max(0, a); }
      if (rest && beyond) {
        if (gr) { b = b0 - rest; if (b < 0) { push = -b; b = 0; } } else if (rest < 0) made = -rest; else push = rest;
      }
      if (gl) { if (a === a0) gl.holdEnd = ha; else setStillDuration(gl, a / fps); }
      if (gr) { if (b === b0) gr.holdEnd = hb; else setStillDuration(gr, b / fps); }
      const make = (g, n) => { if (!g) { g = makeStillClip(blank(), n / fps, tr, true); updateClipGain(g); } else setStillDuration(g, n / fps); return g; };
      if (made > 0) extra = make(extra, made);
      if (madeL > 0) extraL = make(extraL, madeL);
      const next = [];
      for (const x of base) {
        if (x === c && madeL > 0) next.push(extraL);
        if (!(x === gl && a <= 0) && !(x === gr && b <= 0)) next.push(x);
        if (x === c && made > 0) next.push(extra);
      }
      list.splice(0, list.length, ...next);
      for (const x of [gl, gr, extra, extraL]) if (x && !next.includes(x) && x.video) x.video.pause();
      const t = [];
      if (left && !free && (gl || madeL)) t.push(`前の空白 ${gl ? a : madeL}`);
      if (!free && gr && (!left || b !== b0)) t.push(`後ろの空白 ${b}`);
      if (made > 0) t.push(`後ろの空白 ${made}`);
      return { push, text: t.length ? ` ／ ${t.join('・')} フレーム` : '' };
    };
    return { apply, grown, room: left ? a0 : gr ? b0 : Infinity };
  }
  // 数字・ボタンで長さを変えるとき：commit の代わりに呼ぶ。次に画面を描き直すとき（refreshAll）に、空白で受け止める
  let lenHold = null;
  function commitLen(c, side) { commit(); lenHold = holdAround(c, side); }
  function settleLen(h = lenHold) {
    if (h === lenHold) lenHold = null;
    if (!h) return;
    const { push } = h.apply();
    if (push > 0) toast(`空白が ${push} フレーム足りないので、後ろのクリップが、その分だけ後ろへずれました`, null, 3400);
  }
  /*
   * イン点（逆再生は、アウト点）を変えて、クリップの頭の位置が動くとき：スライドと不透明度のキーを、絵からずれないように、その分だけずらす（1211o から）
   *   キーの t は、クリップの頭から数えるので、そのままだと、切った分だけ絵とずれる。頭より前へ出たキー（t が負）は、消さずに隠す：
   *   絵の動きは、切る前と同じ。範囲を元に戻すと、キーも元の所に出る。変える前に呼び、返ってきた関数を、変えたあとに呼ぶ（何度でも）
   */
  function headKeys(c, side) {
    if (side !== 'L' || !(c.tfKeys.length || c.opKeys.length)) return () => {};
    const L0 = clipOutFrames(c), base = [...c.tfKeys, ...c.opKeys].map((k) => [k, k.t]);
    return () => {
      const d = (clipOutFrames(c) - L0) / settings.fps;
      for (const [k, t] of base) k.t = d ? snapOut(t + d) : t;
      tfVersion++; opVersion++;
    };
  }
  // イン点・アウト点を決める（fn が c.in / c.out を変える）：キーは絵に付けたまま、切った分は空白で受け止める
  function cutRange(c, which, fn) {
    const side = which === 'in' ? inSide(c) : outSide(c), hold = holdAround(c, side, true), keys = headKeys(c, side);
    fn();
    keys();
    settleLen(hold);
  }
  const inSide = (c) => (c.reverse ? 'R' : 'L'), outSide = (c) => (c.reverse ? 'L' : 'R'); // イン点・アウト点は、タイムラインのどちらの端か（逆再生は、反対）
  const FULL_TIP = ' ／ 空白がなくなりました（Alt を押しながらだと、後ろのクリップをずらして続けます）';

  /*
   * クリップの端（再生する区間の左端・右端）をドラッグ：イン点・アウト点を変える。edge 'L' = 左端、'R' = 右端
   *   動かした長さ（完成動画のフレーム数）に伸縮率を掛けたぶん、元の動画の側の位置を動かす。位置は、元の動画のフレームの区切りにそろう。
   *   となりに空白があれば、空白が伸び縮みして、ほかのクリップは動かない（holdAround）。なければ、後ろのクリップが、長さが変わったぶん前後にずれる。
   *   逆再生のクリップは、左端がアウト点・右端がイン点。ドラッグ中は、その端のフレームを映す
   */
  function startTrimDrag(e, p, grip, edge) {
    if (blockedWhileRec()) { e.stopPropagation(); return; }
    e.stopPropagation();
    stop();
    const c = p.clip;
    selectClip(c.id, { keepTime: true });
    const which = (edge === 'L') !== !!c.reverse ? 'in' : 'out';
    const pxPerSec = progTl.getBoundingClientRect().width / tlDur();
    const x0 = e.clientX, in0 = c.in, out0 = c.out, sp = p.nominal;
    let moved = false, hold = null, keys = null;
    grip.classList.add('active');
    drag(e, (ev) => {
      const fps = settings.fps;
      let dn = Math.round(((ev.clientX - x0) / pxPerSec) * fps); // 動かしたフレーム数（完成動画のフレーム）
      if (!moved) { if (!dn) return; moved = true; commit(); hold = holdAround(c, edge); keys = headKeys(c, edge); }
      const free = !hold || ev.altKey, room = free ? Infinity : hold.room, up = edge === 'R' ? 1 : -1; // up：長くなる向き
      let want, full = false;
      const set = () => {
        const ds = (dn / fps) * sp;
        c.in = in0; c.out = out0;
        // 右端：右へ動かすと長く。左端：右へ動かすと短く
        want = which === 'in' ? in0 + (edge === 'L' ? ds : -ds) : out0 + (edge === 'R' ? ds : -ds);
        if (which === 'in') setIn(c, want); else setOut(c, want);
      };
      if (dn * up > room) { dn = room * up; full = true; }
      set();
      while (!free && dn * up > 0 && hold.grown() > room) { dn -= up; full = true; set(); } // 元の動画のフレームの区切りの都合で、1 フレーム多くなったとき
      keys();
      const held = hold ? hold.apply(free) : null;
      // 元の動画の端・反対側の点に当たって、これ以上は動かないか（端の押し込みを、そこで止める）
      const sb = srcBounds(c), wj = nearestBound(c, want);
      const stuck = which === 'in' ? (want < sb[0] - 1e-6 || wj > nearestBound(c, out0) - 1) : (want > sb[sb.length - 1] + 1e-6 || wj < nearestBound(c, in0) + 1);
      buildPieces();
      const mine = trackOf(c).pieces.filter((q) => q.clip === c && q.type === 'play');
      const q = edge === 'L' ? mine[0] : mine[mine.length - 1];
      const ji = nearestBound(c, c.in), jo = nearestBound(c, c.out);
      // 映すのは、その端のフレーム（左端：クリップの再生の最初、右端：最後）
      if (q) seekProgram(edge === 'L' ? q.outStart : q.outStart + q.outDur - 1 / fps);
      showTip(ev.tipX, progTl.getBoundingClientRect().top, (which === 'in' ? `IN ${ji + 1} フレーム目から（${fmt(c.in)}）` : `OUT ${jo} フレーム目まで（${fmt(c.out)}）`) + ` ／ ${clipOutFrames(c)} フレーム` + (held ? held.text : '') + (full ? FULL_TIP : ''));
      renderProgramTimeline();
      renderSourceList();
      renderSourceTimeline();
      return !stuck && !full;
    }, () => { grip.classList.remove('active'); refreshAll(); }, { capture: progTl, pushX: true });
  }

  // 区間の端を Ctrl＋ドラッグ（静止の区間は、そのまま右端をドラッグ）：長さ（伸縮率・静止のフレーム数）を変える。dir = -1 は左端（左へ動かすと長く）
  function startPieceDrag(e, p, grip, dir = 1) {
    if (blockedWhileRec()) { e.stopPropagation(); return; }
    e.stopPropagation();
    stop();
    const c = p.clip;
    selectClip(c.id, { keepTime: true });
    if (p.type === 'play') {
      const segs = clipSegments(c);
      state.selectedSeg = segs.findIndex((s) => Math.abs(s.a - p.srcStart) < EPS);
      state.selectedKeyId = p.seg.startKey ? p.seg.startKey.id : null;
    } else if (p.key) state.selectedKeyId = p.key.id;
    const pxPerSec = progTl.getBoundingClientRect().width / tlDur();
    const x0 = e.clientX;
    const d0 = p.outDur;
    const srcLen = p.type === 'play' ? p.srcEnd - p.srcStart : 0;
    const segRef = p.seg;
    commit();
    const hold = holdAround(c, dir < 0 ? 'L' : 'R');
    grip.classList.add('active');
    drag(e, (ev) => {
      // 長さはフレーム単位で変える
      const fps = settings.fps, free = !hold || ev.altKey;
      let n = Math.max(p.type === 'play' ? 1 : 0, Math.round((d0 + (dir * (ev.clientX - x0)) / pxPerSec) * fps));
      let label, stuck = false, full = false;
      if (!free && n - Math.round(d0 * fps) > hold.room) { n = Math.round(d0 * fps) + hold.room; full = true; } // 空白がなくなる所で止まる
      if (p.type === 'play') {
        const raw = srcLen / (n / fps);
        let sp = clamp(raw, MIN_SPEED, MAX_SPEED);
        stuck = sp !== raw || n <= 1; // 伸縮率の上限・下限、または 1 フレームまで縮めた
        if (Math.abs(sp - 1) < 0.03) sp = 1;
        setSegSpeed(c, segRef, sp);
        if (!free && hold.grown() > hold.room) { sp = clamp(raw, MIN_SPEED, MAX_SPEED); setSegSpeed(c, segRef, sp); } // 1 倍に吸い付くと、空白をはみ出すとき
        label = `${playFrames(c, srcLen / sp)} フレーム ／ 尺${fmtStretch(sp)}`;
      } else {
        const v = n / fps;
        if (p.key) p.key.hold = v; else if (p.holdKind === 'start') c.holdStart = v; else c.holdEnd = v;
        label = `${c.gap ? '空白' : '静止'} ${n} フレーム`;
        stuck = n <= 0;
      }
      const held = hold ? hold.apply(free) : null;
      showTip(ev.tipX, progTl.getBoundingClientRect().top, label + (held ? held.text.replace('後ろの空白', c.gap ? '次の空白' : '後ろの空白') : '') + (full ? FULL_TIP : ''));
      // ドラッグ中はスケールを固定して描画（総尺が変わって目盛りが動くのを避けるため再計算は最小限）
      renderProgramTimeline();
      renderSourceList();
      return !stuck && !full;
    }, () => { grip.classList.remove('active'); refreshAll(); }, { capture: progTl, pushX: true });
  }

  // コンポジションタイムラインの位置へ移動（そのクリップを選択）
  function progSeekAt(x) {
    seekProgram(progTimeFromX(x));
    const p = pieces[state.pieceIdx];
    if (p && p.clip.id !== state.selectedId) { state.autoSel = state.selectedId = p.clip.id; state.selectedKeyId = null; state.selectedSeg = 0; refreshAll(); }
  }
  // タイムラインのクリップを選ぶ（1211i から：再生位置＝白い線は、動かさない。それまでは、押した位置へ移動していた）
  //   pickHold：選んだときの白い線の位置。白い線を動かすまでの間、In・Out・◆ キーが、選んでいない（白い線の下の）クリップに効かないようにする
  let pickHold = null;
  function pickClip(c) {
    const tr = trackOf(c);
    if (tr.id !== activeTid) setActiveTrack(tr.id, false);
    state.selAudio = null;
    if (state.selectedId !== c.id) { state.selectedId = c.id; state.selectedKeyId = null; state.selectedSeg = 0; }
    state.autoSel = null;
    pickHold = { id: c.id, t: state.progT };
    refreshAll();
  }
  // 選んだクリップが、白い線の所にないとき：お知らせを出して true（In・Out・◆ キー用）
  function pickedElsewhere(pos) {
    if (state.mode !== 'program' || !pickHold || pickHold.id !== state.selectedId || Math.abs(pickHold.t - state.progT) > EPS || (pos && pos.clip.id === state.selectedId)) return false;
    toast('白い線が、選んだクリップの外にあります。白い線を、クリップの中へ動かしてから、押してください', null, 3200);
    return true;
  }
  /*
   * マーク（1211n から）：* で、選んでいるクリップ、または目盛りの、いまのフレームに付ける。同じフレームでもう一度押すと消える
   *   ・「選んでいる」のは、自分で押して選んだクリップだけ。白い線に付いてきて自動で選ばれたもの（state.autoSel）は、選んでいないのと同じ（枠を細くして見分ける）
   *   ・目盛りのマーク tlMarks [{ id, t }]：t はタイムラインの秒（フレームの頭）。クリップを動かしても、その場所のまま
   *   ・クリップのマーク c.marks [{ id, s, h, k }]：s は元の動画の時刻。絵に付いているので、クリップを動かす・切る・速さを変える・逆再生にすると、いっしょに動く。
   *       使う範囲の外に出たマークは、消さずに隠す。静止の途中は、静止の始まりからの秒 h と、どの静止か k（start / end / key）で覚える
   *   配列は書き換えずに作り直す（元に戻す・複製で、同じ配列を使い回せるように）。録画・書き出しの絵には入らない
   */
  function pickedClip() {
    const c = selectedClip();
    return c && !isBin(c) && !c.gap && !selAclip() && state.autoSel !== c.id ? c : null;
  }
  function unpickClip() {
    const c = pickedClip();
    if (!c) return;
    state.autoSel = c.id;
    renderProgramTimeline();
  }
  const clipPieces = (c) => trackOf(c).pieces.filter((p) => p.clip === c);
  // クリップのマークが、タイムラインの何フレーム目か（0 から）。いま使っていない所のマークは null
  function markFrame(ps, m) {
    const fps = settings.fps;
    for (const p of ps) {
      if (p.type === 'hold') {
        if (m.h == null || (p.holdKind || 'key') !== m.k || (!p.holdKind && Math.abs(p.src - m.s) > 1e-3)) continue;
        const n = Math.round(m.h * fps);
        if (n < p.frames) return p.f0 + n;
      } else if (m.h == null && m.s >= p.srcStart - 5e-4 && m.s < p.srcEnd - 5e-4) {
        return clamp(Math.round(outTimeInPiece(p, m.s) * fps), p.f0, p.f0 + p.frames - 1);
      }
    }
    return null;
  }
  function toggleClipMark(c, k) {
    const ps = clipPieces(c), p = ps.find((q) => k >= q.f0 && k < q.f0 + q.frames);
    if (!p) return null;
    const old = c.marks.filter((m) => markFrame(ps, m) === k);
    if (old.length) { c.marks = c.marks.filter((m) => !old.includes(m)); return false; }
    c.marks = [...c.marks, p.type === 'hold' ? { id: uid(), s: p.src, h: (k - p.f0) / settings.fps, k: p.holdKind || 'key' } : { id: uid(), s: srcTimeInPiece(p, k / settings.fps) }];
    return true;
  }
  function cmdMark() {
    if (blockedWhileRec()) return;
    buildPieces();
    const fps = settings.fps, said = (where, on) => toast(`${where}${on ? 'に、マークを付けました' : 'の、マークを消しました'}`);
    if (state.mode === 'source') {
      const c = selectedClip();
      if (!c || isBin(c) || c.gap || c.still) { toast('マークは、タイムラインに置いたクリップか、コンポジションの目盛りに付けます', null, 3000); return; }
      const j = srcFrameAt(c, vTime(c.video)), k = markFrame(clipPieces(c), { s: srcBounds(c)[j] });
      if (k == null) { toast('イン点〜アウト点の外には、マークを付けられません'); return; }
      commit();
      const ps = clipPieces(c), old = c.marks.filter((m) => m.h == null && srcFrameAt(c, m.s) === j);
      c.marks = old.length ? c.marks.filter((m) => !old.includes(m)) : [...c.marks, { id: uid(), s: srcBounds(c)[j] }];
      said(`${c.name}：${k - ps[0].f0 + 1} フレーム目`, !old.length);
      refreshAll({ skipInspector: true });
      return;
    }
    const F = Math.round(totalDur * fps);
    if (!F) return;
    const k = clamp(Math.floor(state.progT * fps + 1e-6), 0, F - 1);
    // まとめて選んでいるときは、そのうち、白い線の所にあるクリップ全部
    const many = tailInfo(), group = many && many.clips.size ? [...many.clips].filter((c) => !c.gap) : null, one = pickedClip();
    if (group || one) {
      const hit = (group || [one]).filter((c) => clipPieces(c).some((p) => k >= p.f0 && k < p.f0 + p.frames));
      if (!hit.length) { toast('白い線が、選んだクリップの外にあります。白い線をクリップの中へ動かすか、Esc で選択を外すと（目盛りに付きます）、マークを付けられます', null, 4000); return; }
      commit();
      const on = hit.map((c) => toggleClipMark(c, k));
      said(hit.length > 1 ? `${hit.length} 本のクリップ` : `${hit[0].name}：${k - clipPieces(hit[0])[0].f0 + 1} フレーム目`, on.some(Boolean));
    } else {
      commit();
      const old = tlMarks.filter((m) => Math.round(m.t * fps) === k);
      tlMarks = old.length ? tlMarks.filter((m) => !old.includes(m)) : [...tlMarks, { id: uid(), t: k / fps }];
      said(`タイムラインの ${k + 1} フレーム目`, !old.length);
    }
    renderProgramTimeline();
  }
  /*
   * ワークエリア（1211q から）：タイムラインの一部だけを、再生・レンダリングする範囲 { a, b }（秒。フレームの頭。b は、最後のフレームの次）
   *   ・効くもの：コンポジション表示の再生・繰り返し・キャッシュ再生、通常レンダリング、チェック動画の録画、ffmpeg のコマンド
   *   ・効かないもの（いつも全体）：コマ送り・スクラブ、字幕エディタへ渡す動画、絵コンテ、OTIO、プロジェクトを素材にするとき
   *   ・編集で完成動画が短くなり、範囲がまるごと外に出たときは、ないものとして扱う（覚えてはいる。長くなれば、また効く）
   */
  function playRange() {
    const end = playEnd();
    if (workArea) {
      const a = Math.min(workArea.a, end), b = Math.min(workArea.b, end);
      if (b - a > 0.5 / settings.fps && (a > EPS || b < end - EPS)) return { a, b, on: true };
    }
    return { a: 0, b: end, on: false };
  }
  // いまの位置から再生を始めてよいか（範囲の外・範囲の最後のフレームなら、頭から）
  function inPlayRange(t) {
    const r = playRange();
    return r.on ? t >= r.a - EPS && t < r.b - 1 / settings.fps - EPS : t < r.b - 0.02;
  }
  const rangeText = (r) => { const f = (x) => Math.round(x * settings.fps); return `${f(r.a) + 1}〜${f(r.b)} フレーム目・${f(r.b) - f(r.a)} フレーム`; };
  const rangeLabel = (r) => (r.on ? `ワークエリア（${rangeText(r)}）｜ ` : '');
  function workOk([a, b]) {
    if (![a, b].every((x) => typeof x === 'number' && isFinite(x) && x >= 0)) return null;
    a = snapOut(a); b = snapOut(b);
    return b - a > 0.5 / settings.fps ? { a, b } : null;
  }
  // 範囲が変わったあと：作り置き（キャッシュ再生）が足りなくなったら、手放す
  function workChanged() {
    if (pcache.video && !cacheCovers()) { if (state.cachePlay) leaveCachePlay(true); dropCache(); }
    renderProgramTimeline();
  }
  // which：'in' = いまのフレームから、'out' = いまのフレームまで（そのフレームも入る）、null = 解除
  function cmdWork(which) {
    if (blockedWhileRec()) return;
    buildPieces();
    if (which && state.mode !== 'program') { toast('ワークエリアは、コンポジション表示で決めます（m で切り替え）'); return; }
    if (which ? !totalDur : !workArea) return;
    commit();
    if (!which) workArea = null;
    else {
      const fps = settings.fps, k = clamp(Math.floor(state.progT * fps + 1e-6), 0, Math.round(totalDur * fps) - 1);
      let { a, b } = workArea || { a: 0, b: totalDur };
      if (which === 'in') { a = k / fps; if (b < a + 0.5 / fps) b = totalDur; } else { b = (k + 1) / fps; if (a > b - 0.5 / fps) a = 0; }
      workArea = { a, b };
    }
    workChanged();
    toast(!which ? 'ワークエリアを解除しました（全体を再生・レンダリングします）' : playRange().on ? `ワークエリア：${rangeText(playRange())}` : 'ワークエリア：全体');
  }
  // 目盛りの上の帯（両端のつまみ・帯のドラッグ）と、範囲の外の影
  function renderWork() {
    for (const x of progTl.querySelectorAll('.wa, .wa-shade')) x.remove();
    const D = tlDur(), on = playRange().on;
    for (const id of ['#renderBtn', '#recBtn']) $(id).classList.toggle('ranged', on);
    if (!workArea || !(D > 0) || workArea.a >= D) return;
    const { a } = workArea, b = Math.min(workArea.b, D);
    const bar = el('div', { class: 'wa', style: `left:${pct(a, D)};width:${pct(b - a, D)}`, title: `ワークエリア：${rangeText({ a, b })}\nこの範囲だけを、再生・レンダリングします。端をドラッグで変更、帯をドラッグで移動、右クリックで解除` },
      el('i', { class: 'wa-l' }), el('i', { class: 'wa-r' }));
    bar.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.button === 0) startWorkDrag(e, e.target.classList.contains('wa-l') ? 'a' : e.target.classList.contains('wa-r') ? 'b' : 'move');
    });
    bar.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); cmdWork(null); });
    $('#ruler').append(bar);
    progTrack.append(el('div', { class: 'wa-shade', style: `left:0;width:${pct(a, D)}` }), el('div', { class: 'wa-shade', style: `left:${pct(b, D)};right:0` }));
  }
  function startWorkDrag(e, part) {
    if (blockedWhileRec()) return;
    const fps = settings.fps, F = Math.round(totalDur * fps), f = (x) => Math.round(x * fps), a0 = f(workArea.a), b0 = Math.min(f(workArea.b), F), x0 = e.clientX;
    if (b0 <= a0) return;
    // くっつく所：カットの切れ目・白い線・目盛りのマーク
    const cuts = [0, F, f(state.progT), ...tlMarks.map((m) => f(m.t)), ...tracks.flatMap((tr) => tr.pieces.flatMap((p) => [f(p.outStart), f(p.outStart + p.outDur)]))];
    let moved = false;
    drag(e, (ev) => {
      const perPx = (tlDur() * fps) / progTl.getBoundingClientRect().width, d = (ev.clientX - x0) * perPx;
      if (!moved) { if (Math.abs(ev.clientX - x0) < 3) return; moved = true; commit(); }
      const near = (n) => cuts.reduce((s, c) => (Math.abs(c - n) <= 6 * perPx && Math.abs(c - n) < Math.abs(s - n) ? c : s), Infinity);
      const fit = (n) => { const c = near(n); return isFinite(c) ? c : Math.round(n); };
      let a = a0, b = b0;
      if (part === 'a') a = clamp(fit(a0 + d), 0, b0 - 1);
      else if (part === 'b') b = clamp(fit(b0 + d), a0 + 1, F);
      else { a = clamp(Math.round(a0 + d), 0, F - (b0 - a0)); b = a + b0 - a0; }
      workArea = { a: a / fps, b: b / fps };
      renderWork();
      showTip(clamp(ev.clientX, 60, window.innerWidth - 60), progTl.getBoundingClientRect().top - 26, `範囲 ${rangeText(workArea)}`);
    }, () => { if (moved) workChanged(); }, { capture: progTl });
  }

  // マークの印。押すと、そのフレームへ。右クリックで消す（c：クリップのマーク。なければ、目盛りのマーク）
  function markEl(m, k, left, c) {
    const d = el('div', { class: 'tlm' + (c ? ' in-clip' : ''), style: `left:${left}`, title: `マーク：${c ? 'クリップの ' + (k - clipPieces(c)[0].f0 + 1) : k + 1} フレーム目（押すと移動・右クリックで消す）` });
    d.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      stop();
      if (state.mode !== 'program') setMode('program');
      if (c && !liveRec()) pickClip(c);
      seekProgram(k / settings.fps);
      const p = pieces[state.pieceIdx];
      if (!c && p && p.clip.id !== state.selectedId) state.autoSel = state.selectedId = p.clip.id;
      refreshAll();
    });
    d.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (blockedWhileRec()) return;
      commit();
      if (c) c.marks = c.marks.filter((x) => x.id !== m.id); else tlMarks = tlMarks.filter((x) => x.id !== m.id);
      toast('マークを消しました（Ctrl+Z で戻せます）');
      refreshAll({ skipInspector: true });
    });
    return d;
  }
  const markDoc = (list) => list.map((m) => (m.h == null ? [m.s] : [m.s, m.h, m.k]));
  function marksFromDoc(list) {
    const num = (x) => typeof x === 'number' && isFinite(x) && x >= 0;
    return (Array.isArray(list) ? list : []).filter((m) => Array.isArray(m) && num(m[0]) && (m.length < 2 || (num(m[1]) && ['start', 'end', 'key'].includes(m[2]))))
      .map((m) => (m.length < 2 ? { id: uid(), s: m[0] } : { id: uid(), s: m[0], h: m[1], k: m[2] }));
  }
  const CLIP_HOLD_MS = 500; // 長押しと見なす時間（素材の一覧の長押しメニューと同じ）
  // クリップの右クリックは、操作のボタンを出すだけ（下の contextmenu）。再生位置・クリップ・端・キーは動かさない
  //   （再生位置が動くと、「✂ 現在位置で切る」の切る場所が変わってしまう）
  progTl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 2 && e.target.closest && e.target.closest('.pclip')) e.stopPropagation();
  }, true);
  progTl.addEventListener('pointerdown', (e) => {
    // スマホ用の画面では、クリップ名の帯も、ほかの所と同じ（なぞると再生位置、長押しでクリップの移動）
    const mobileUi = document.body.classList.contains('mobile');
    if (e.target.closest(mobileUi ? '.grip, .pc-acts, .tfk, .tclip' : '.grip, .pc-head, .pc-acts, .tfk, .tclip, .aclip')) return;
    buildPieces();
    if (!totalDur) return;
    if (state.selAudio != null && !e.target.closest('#ruler, .alane')) { state.selAudio = null; refreshAll(); } // ほかの所を押したら、音のブロックの選択は外す（目盛りと ♪ の段は、そのまま：白い線を動かしながら、音量のキーを打てるように）
    const lane = e.target.closest('.lane');
    const clipEl = e.target.closest('.pclip'); // 下の操作でタイムラインを描き直すので、先に調べておく
    const onClip = !!clipEl;
    // 長押しでクリップを動かせるのは、指・ペンのとき（スマホ用の画面では、マウスでも）
    const holdClip = clipEl && e.button === 0 && (e.pointerType !== 'mouse' || mobileUi) ? clipEl._clip : null;
    if (lane && lane._track) useTrack(lane._track);
    stop();
    if (state.mode !== 'program') setMode('program');
    // クリップの上を押したときは、選ぶだけ（白い線は、横になぞり始めてから動かす）。録画中は、選ぶ用がないので、これまでどおり移動
    // マウスで、目盛りのほかの所をドラッグ：囲んで、まとめて選ぶ（1211j から。白い線は動かさない）。空いている所は、動かさずに離したら、その位置へ移動
    const canBox = e.button === 0 && e.pointerType === 'mouse' && !mobileUi && !liveRec() && !e.target.closest('#ruler');
    let boxing = null, scrub = !canBox && (!onClip || !!liveRec());
    if (scrub) { progSeekAt(e.clientX); if (!onClip && !e.target.closest('#ruler') && !liveRec()) unpickClip(); } else if (onClip) pickClip(clipEl._clip);
    if (onClip) setTab('clip'); // タイムラインのクリップを選んだら、プロパティにそのクリップの情報を出す
    const x0 = e.clientX, y0 = e.clientY;
    let mover = null, last = e;
    // マウスでクリップの本体をドラッグ：動かし始めが上下なら、クリップの移動（順番・トラック）。左右なら、囲んで選ぶ（1211i までは、再生位置）
    //   向きは、動かし始め（6px）で 1 回だけ決める。囲んでいる途中で上下に動いても、クリップは動かない
    let dirClip = clipEl && e.button === 0 && e.pointerType === 'mouse' ? clipEl._clip : null;
    // 動かさずに押し続けたら（長押し）、クリップの移動に切り替える。先に動かしたら、これまでどおり再生位置を動かす
    let timer = holdClip ? setTimeout(() => {
      timer = 0;
      if (liveRec()) return;
      mover = clipMover(holdClip, x0);
      if (!mover) return;
      try { if (navigator.vibrate) navigator.vibrate(15); } catch (_) { /* 振動できない環境 */ }
      mover.move(last);
    }, CLIP_HOLD_MS) : 0;
    drag(e, (ev) => {
      last = ev;
      if (mover) { mover.move(ev); return; }
      if (boxing) { boxing.move(ev); return; }
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (dirClip && Math.hypot(dx, dy) >= 6) {
        const c = dirClip;
        dirClip = null; // 向きを決めるのは 1 回だけ
        if (Math.abs(dy) > Math.abs(dx) * 1.2 && !liveRec()) {
          if (timer) { clearTimeout(timer); timer = 0; }
          mover = clipMover(c, x0);
          if (mover) { mover.move(ev); return; }
        }
      }
      if (timer && Math.hypot(dx, dy) > 8) { clearTimeout(timer); timer = 0; }
      if (canBox) { if (Math.hypot(dx, dy) >= 6) { boxing = boxSelect(x0, y0); boxing.move(ev); } return; }
      if (!scrub && Math.abs(dx) < 6) return;
      scrub = true;
      // 拡大しているとき：見えている範囲の外までは飛ばさない（端まで来たら、tlFollow が少しずつ送る）
      if (tlZoom.z > 1) { const v = tlViewRect(); tlZoom.scrubX = ev.clientX; progSeekAt(clamp(ev.clientX, v.left, v.right)); }
      else progSeekAt(ev.clientX);
    }, (ev) => {
      tlZoom.scrubX = null;
      if (timer) clearTimeout(timer);
      if (mover) mover.end(!!ev && ev.type === 'pointercancel');
      else if (boxing) boxing.end(!!ev && ev.type === 'pointercancel');
      else if (canBox && !onClip) { progSeekAt(x0); unpickClip(); } // 何もない所を押したら、クリップの選択を外す
    });
  });
  // クリップの右クリック：操作のボタンを出す（ブラウザのメニューは出さない）
  // 指で長押ししたときは、ブラウザのメニューを出さないだけ（クリップの移動のじゃまになる）
  progTl.addEventListener('contextmenu', (e) => {
    // 押している間は、タイムラインがポインターをつかんでいる（e.target がタイムラインになる）ので、場所からも探す
    const under = () => { for (const x of document.elementsFromPoint(e.clientX, e.clientY)) { const b = x.closest('.pclip'); if (b) return b; } return null; };
    const block = e.target.closest('.pclip') || under();
    if (!block || !progTrack.contains(block)) return;
    e.preventDefault();
    if (document.body.classList.contains('mobile') || e.pointerType === 'touch') return;
    openTlActs(block._clip);
  });

  /*
   * コンポジションタイムラインのクリップを動かす：順番（同じトラックの中）と、トラック
   *   パソコン（マウス）：クリップ名の帯を左ドラッグ（startClipReorder）。
   *     クリップの本体は、上下に動かし始めたときだけ、クリップの移動になる（左右は、囲んで選ぶ。上の progTl の pointerdown）
   *   スマホ・タブレット（指）：クリップを長押ししてから、そのまま動かす（上の progTl の pointerdown）
   *   落とす場所は、指・マウスのある段（トラック）の、目印の線の位置
   * clipMover は、動かしている間の見た目（move）と、離したときの入れ替え（end）を受け持つ
   *
   * 左右にずらす（1210zn から）：同じ段の中で左右に動かすと、順番は変えずに、クリップの始まる時刻をずらす。
   *   ・ずらせるのは、トラックの最後のクリップ（右へ。前に空白が入る）と、となりに空白のあるクリップ（空白の分だけ）
   *   ・前の空白と後ろの空白が、動かした分だけ伸び縮みする（その先のクリップは動かない）。0 フレームになった空白は消す
   *   ・となりのクリップ（空白でないもの）の真ん中を越えるまで動かすと、これまでどおり、順番の入れ替えになる
   *   ・空白そのもの・となりに空白のない途中のクリップは、これまでどおり（順番の入れ替えだけ）
   */
  // クリップ c を、d フレームずらす（＋ 右、－ 左）。動かせる範囲に丸める。動いたフレーム数を返す
  async function slideClip(tr, c, d) {
    const blank = await blankFile();
    const list = tr.clips, fps = settings.fps;
    const i = list.indexOf(c);
    if (i < 0 || c.gap) return 0;
    const gl = list[i - 1] && list[i - 1].gap ? list[i - 1] : null;
    const gr = list[i + 1] && list[i + 1].gap ? list[i + 1] : null;
    const hasNext = !!list[i + (gr ? 2 : 1)];
    d = clamp(Math.round(d), gl ? -clipOutFrames(gl) : 0, !hasNext ? Infinity : gr ? clipOutFrames(gr) : 0);
    if (!d || !isFinite(d)) return 0;
    stop();
    commit();
    const drop = (g) => { list.splice(list.indexOf(g), 1); g.video.pause(); };
    const res = { d, left: 0, right: null, dropped: 0 };
    if (gl) {
      const n = clipOutFrames(gl) + d;
      if (n <= 0) { drop(gl); res.dropped++; } else { setStillDuration(gl, n / fps); res.left = n; }
    } else if (d > 0) { list.splice(list.indexOf(c), 0, makeStillClip(blank, d / fps, tr, true)); res.left = d; }
    if (gr) {
      const n = clipOutFrames(gr) - d;
      if (n <= 0) { drop(gr); res.dropped++; res.right = hasNext ? 0 : null; } else { setStillDuration(gr, n / fps); res.right = n; }
    } else if (d < 0 && hasNext) { list.splice(list.indexOf(c) + 1, 0, makeStillClip(blank, -d / fps, tr, true)); res.right = -d; }
    for (const x of list) updateClipGain(x);
    return res;
  }
  function clipMover(c, x0) {
    const t = tailInfo();
    if (t && t.clips.has(c)) return tailMover(x0); // まとめて選んでいるクリップ（指で長押ししたとき）
    const block = [...progTrack.querySelectorAll('.pclip')].find((b) => b._clip === c);
    if (!block) return null;
    const srcTr = trackOf(c);
    // 左右にずらせる範囲（フレーム）。となりの空白の長さまで。最後のクリップは、右へはいくらでも
    const sl = (() => {
      const list = srcTr.clips, i = list.indexOf(c);
      if (c.gap || i < 0) return null;
      const gl = list[i - 1] && list[i - 1].gap ? list[i - 1] : null;
      const gr = list[i + 1] && list[i + 1].gap ? list[i + 1] : null;
      const prev = list[i - (gl ? 2 : 1)] || null, next = list[i + (gr ? 2 : 1)] || null;
      const min = gl ? -clipOutFrames(gl) : 0, max = !next ? Infinity : gr ? clipOutFrames(gr) : 0;
      if (!(min < 0 || max > 0)) return null;
      const frames = Math.max(1, clipOutFrames(c));
      return { min, max, prev, next, glF: gl ? clipOutFrames(gl) : 0, grF: gr ? clipOutFrames(gr) : 0, hasGr: !!gr, pxF: block.getBoundingClientRect().width / frames };
    })();
    const tr = progTrack.getBoundingClientRect();
    const srcTop = block.parentElement.getBoundingClientRect().top;
    // 段（トラック）ごとに、ほかのクリップの位置を覚えておく（動かしている間は描き直さない）
    const lanes = [...progTrack.querySelectorAll('.lane')].map((lane) => {
      const r = lane.getBoundingClientRect();
      const others = [...lane.querySelectorAll('.pclip')].filter((b) => b._clip !== c).map((b) => { const q = b.getBoundingClientRect(); return { clip: b._clip, left: q.left, right: q.right, mid: (q.left + q.right) / 2 }; });
      return { lane, track: lane._track, top: r.top, bottom: r.bottom, others, endX: others.length ? Math.max(...others.map((o) => o.right)) : tr.left };
    });
    const mark = el('div', { class: 'drop-mark' });
    let started = false, target = null, last = null;
    const sy0 = progScroll.scrollTop, scroller = laneAutoScroll(() => { if (last) move(last); }); // 段が多いとき：上下の端で、縦に送る
    const move = (ev) => {
      last = ev;
      scroller.at(ev.clientY);
      if (!started) {
        started = true;
        stop();
        block.classList.add('dragging');
        document.body.classList.add('clip-moving');
      }
      // 指・マウスのある段。段の外（上・下）へ出たら、いちばん近い段
      const sy = progScroll.scrollTop - sy0;
      const ln = lanes.find((l) => ev.clientY < l.bottom + 2 - sy) || lanes[lanes.length - 1];
      // 同じ段の中で、となりのクリップ（空白でないもの）の真ん中を越えていない間は、左右にずらす
      if (sl && ln.track === srcTr && sl.pxF > 0) {
        const L = sl.prev && ln.others.find((o) => o.clip === sl.prev), Rr = sl.next && ln.others.find((o) => o.clip === sl.next);
        if (!(L && ev.clientX < L.mid) && !(Rr && ev.clientX > Rr.mid)) {
          const d = clamp(Math.round((ev.clientX - x0) / sl.pxF), sl.min, sl.max);
          target = { slide: d };
          block.style.transform = `translate(${d * sl.pxF}px, 0px)`;
          for (const l of lanes) l.lane.classList.remove('drop-lane');
          mark.remove();
          const nl = Math.max(0, sl.glF + d), nr = sl.next ? (sl.hasGr ? sl.grF - d : Math.max(0, -d)) : null;
          showTip(ev.clientX, tr.top, !d ? (ev.clientX < x0 && !sl.min ? 'これより左へは、ずらせません' : ev.clientX > x0 && !sl.max ? 'これより右へは、ずらせません' : 'そのまま')
            : `${d > 0 ? '右' : '左'}へ ${Math.abs(d)} フレーム（前の空白 ${nl} フレーム${nr != null ? `・後ろの空白 ${nr} フレーム` : ''}）`);
          return;
        }
      }
      const before = ln.others.find((o) => ev.clientX < o.mid) || null;
      target = { ln, before };
      block.style.transform = `translate(${ev.clientX - x0}px, ${ln.top - srcTop}px)`;
      for (const l of lanes) l.lane.classList.toggle('drop-lane', l === ln && l.track !== srcTr);
      if (mark.parentElement !== ln.lane) ln.lane.append(mark);
      mark.style.left = ((before ? before.left : ln.endX) - tr.left) + 'px';
      const where = before ? `「${before.clip.name}」の前へ` : '最後へ';
      showTip(ev.clientX, tr.top, ln.track === srcTr ? where : `トラック ${ln.track.id}：${where}`);
    };
    const end = (cancel) => {
      scroller.stop();
      mark.remove();
      block.classList.remove('dragging');
      block.style.transform = '';
      for (const l of lanes) l.lane.classList.remove('drop-lane');
      document.body.classList.remove('clip-moving');
      hideTip();
      if (!started || !target || cancel) return;
      if (target.slide != null) {
        // 左右にずらす：前後の空白を、動かした分だけ伸び縮みさせる
        if (!target.slide) { renderProgramTimeline(); return; }
        slideClip(srcTr, c, target.slide).then((r) => {
          if (!r) { renderProgramTimeline(); return; }
          if (srcTr.id !== activeTid) setActiveTrack(srcTr.id, false);
          buildPieces();
          state.selAudio = null; state.autoSel = null; state.selectedId = c.id; state.selectedKeyId = null; state.selectedSeg = 0;
          const st = clipStartOut(c);
          if (st != null) {
            if (state.mode !== 'program') setMode('program');
            seekProgram(st);
          }
          refreshAll();
          const parts = [];
          parts.push(r.left ? `前の空白 ${r.left} フレーム` : '前の空白なし');
          if (r.right != null) parts.push(r.right ? `後ろの空白 ${r.right} フレーム` : '後ろの空白なし');
          toast(`${c.name} を、${r.d > 0 ? '右' : '左'}へ ${Math.abs(r.d)} フレームずらしました（${parts.join('・')}${r.dropped ? '。0 フレームになった空白は、消しました' : ''}）`, null, 3200);
        });
        return;
      }
      const dst = target.ln.track;
      const to = target.before ? dst.clips.indexOf(target.before.clip) : dst.clips.length;
      if (dst === srcTr) {
        const from = dst.clips.indexOf(c);
        if (to === from || to === from + 1) { renderProgramTimeline(); return; }
        if (srcTr.id !== activeTid) setActiveTrack(srcTr.id, false);
        moveClip(c.id, to);
      } else {
        // ほかのトラックへ：元のトラックから抜いて、移す先の、目印の位置に入れる
        commit();
        srcTr.clips.splice(srcTr.clips.indexOf(c), 1);
        dst.clips.splice(to, 0, c);
        c.track = dst.id;
        updateClipGain(c);
        setActiveTrack(dst.id, false);
        applyOutputSize();
      }
      // 動かしたクリップの頭へ
      buildPieces();
      state.autoSel = null; state.selectedId = c.id; state.selectedKeyId = null; state.selectedSeg = 0;
      const st = clipStartOut(c);
      if (st != null) {
        if (state.mode !== 'program') setMode('program');
        seekProgram(st);
      }
      refreshAll();
      const n = dst.clips.indexOf(c) + 1;
      toast(dst === srcTr ? `${c.name} を ${n} 番目に移動しました` : `${c.name} を、トラック ${dst.id} の ${n} 番目に移動しました`);
    };
    return { move, end };
  }
  /*
   * 後ろのクリップを、まとめて選んで動かす（1211h から）
   *   tail：{ id, all }。id のクリップと、同じトラックの、それより後ろのクリップ全部（間の空白も）を選んでいる。
   *     all：全トラック。そのクリップの始まり以降に始まる、ほかのトラックのクリップと、♪ の段のブロック・テキストも入る
   *   選んだどれかをドラッグすると、間隔を変えずに、まとめて動く。
   *     ・左右：先頭のクリップの前の空白が、動かした分だけ伸び縮みする（右へは、いくらでも。左へは、空白がなくなるまで）
   *     ・上下（all でないとき）：ほかのトラックへ移す。空いている所なら、動かした時刻のまま。クリップがある所なら、目印の位置に入れる
   * ドラッグで囲んで選んだもの（1211j から）も、同じ仕組み：tail = { pick }。pick は、選んだクリップ・音・テキストの id
   *     ・間に選んでいないクリップがあってもよい。左右は、選んでいないクリップにぶつかる所まで（その間の空白が、伸び縮みする）
   *     ・1 つのトラックのクリップだけなら、となりを越えて並べ替えたり、ほかのトラックへ移したりもできる
   *   どれが入るかは、そのつど並びから求める（途中で編集しても、合わなくならないように）
   */
  let tail = null;
  function tailInfo() {
    if (!tail) return null;
    const fps = settings.fps, pick = tail.pick || null;
    const c0 = pick ? null : clipById.get(tail.id), home0 = c0 && tracks.find((t) => t.clips.includes(c0));
    if (!pick && !home0) { tail = null; return null; }
    const pos = tracks.map((tr) => { let f = 0; return { tr, at: tr.clips.map((x) => { const q = { c: x, f0: f, n: clipOutFrames(x) }; f += q.n; return q; }) }; });
    const T0 = pick ? 0 : pos.find((q) => q.tr === home0).at.find((q) => q.c === c0).f0;
    const groups = [];
    for (const { tr, at } of pos) {
      if (!pick && !tail.all && tr !== home0) continue;
      const first = pick ? -1 : tr === home0 ? at.findIndex((q) => q.c === c0) : at.findIndex((q) => q.f0 >= T0 && !q.c.gap);
      if (!pick && first < 0) continue;
      const on = (q, i) => (pick ? pick.has(q.c.id) : i >= first);
      const real = at.filter((q, i) => { q.on = !q.c.gap && on(q, i); return !q.c.gap; }), sel = real.filter((q) => q.on);
      if (!sel.length) continue;
      // 動かせる範囲（フレーム）：選んでいないクリップ・タイムラインの頭にぶつかる所まで
      let min = -Infinity, max = Infinity;
      real.forEach((q, i) => {
        if (!q.on) return;
        const a = real[i - 1], b = real[i + 1];
        if (!a || !a.on) min = Math.max(min, -(q.f0 - (a ? a.f0 + a.n : 0)));
        if (b && !b.on) max = Math.min(max, b.f0 - q.f0 - q.n);
      });
      // 選んだクリップにはさまれた空白（と、後ろを全部選んだときの、いちばん後ろの空白）は、いっしょに動く
      const inner = at.filter((q) => { if (!q.c.gap) return false; const a = real.filter((x) => x.f0 + x.n <= q.f0).pop(), b = real.find((x) => x.f0 >= q.f0 + q.n); return !!a && a.on && (b ? b.on : !pick); });
      const i0 = real.indexOf(sel[0]), i1 = real.indexOf(sel[sel.length - 1]);
      groups.push({ tr, at, sel, start: sel[0].f0, min, max, clips: at.filter((q) => q.on || inner.includes(q)).map((q) => q.c), prev: real[i0 - 1] || null, next: real[i1 + 1] || null, toEnd: !real[i1 + 1] });
    }
    const late = (x) => (pick ? pick.has(x.id) : tail.all && Math.round(x.t0 * fps) >= T0);
    const sounds = aclips.filter(late), txts = texts.filter(late);
    if (!groups.length && !sounds.length && !txts.length) { tail = null; return null; }
    const g0 = groups.slice().sort((a, b) => a.start - b.start)[0] || null;
    const c = c0 || (g0 ? g0.sel[0].c : null), home = home0 || (g0 ? g0.tr : null);
    return { c, home, pick, all: !!tail.all, one: !tail.all && groups.length === 1 && !sounds.length && !txts.length, T0, groups, clips: new Set(groups.flatMap((g) => g.clips)), count: groups.reduce((n, g) => n + g.sel.length, 0), sounds, texts: txts };
  }
  // 「3 本（音 1 つ）」のような、選んでいるものの数
  function tailCount(t) {
    const more = [t.sounds.length ? `音 ${t.sounds.length} つ` : '', t.texts.length ? `テキスト ${t.texts.length} つ` : ''].filter(Boolean).join('・');
    return t.count ? `${t.count} 本${more ? `（と、${more}）` : ''}` : more;
  }
  const tailBlocks = (t) => !t ? [] : [
    ...[...progTrack.querySelectorAll('.pclip')].filter((b) => t.clips.has(b._clip)),
    ...[...progTrack.querySelectorAll('.aclip')].filter((b) => t.sounds.some((a) => String(a.id) === b.dataset.id)),
    ...[...progTrack.querySelectorAll('.tclip')].filter((b) => t.texts.some((x) => String(x.id) === b.dataset.id)),
  ];
  // 選んでいる印を付け直す（タイムラインは、描き直さない）
  function markTail() {
    const t = tailInfo(), on = new Set(tailBlocks(t));
    for (const b of progTrack.querySelectorAll('.tail')) if (!on.has(b)) b.classList.remove('tail');
    for (const b of on) b.classList.add('tail');
    const btn = $('#tailBtn');
    btn.classList.toggle('on', !!t && !t.pick);
    btn.setAttribute('aria-pressed', String(!!t && !t.pick));
  }
  function clearTail() { if (!tail) return; tail = null; markTail(); }
  // c（省くと、いま選んでいるクリップ）から後ろを、全部選ぶ。同じものを選んでいたら、やめる
  function selectTail(c, all = false, anchor) {
    if (blockedWhileRec()) return false;
    if (!c) {
      buildPieces();
      const s = selectedClip(), tr = activeTrack(), i = trackPieceAt(tr, state.progT);
      c = s && !isBin(s) ? s : i >= 0 ? tr.pieces[i].clip : null;
      if (!c || c.gap) c = tr.clips.slice(c ? tr.clips.indexOf(c) : 0).find((x) => !x.gap && clipStartOut(x) != null && (c || clipStartOut(x) >= state.progT - EPS)) || null;
    }
    if (!c || c.gap) { clearTail(); toast('先に、タイムラインのクリップを選んでください（編集中のトラックの、白い線より後ろに、クリップがありません）', anchor, 3000); return false; }
    if (tail && tail.id === c.id && tail.all === all) { clearTail(); toast('まとめて選ぶのを、やめました', anchor); return false; }
    stop();
    tail = { id: c.id, all };
    state.selAudio = null; state.selOkey = null; state.selectedKeyId = null;
    if (state.mode !== 'program') setMode('program');
    refreshAll();
    const t = tailInfo(), n = [...t.clips].filter((x) => !x.gap).length;
    const more = [t.sounds.length ? `音 ${t.sounds.length} つ` : '', t.texts.length ? `テキスト ${t.texts.length} つ` : ''].filter(Boolean).join('・');
    toast(`「${c.name}」から後ろの ${n} 本${all ? `（全トラック${more ? '。' + more + 'も' : ''}）` : ''}を選びました\nどれかをドラッグすると、まとめて動きます（Esc で解除）`, anchor, 3600);
    return true;
  }
  // 動かせるフレーム数（min：左へ。0 以下 ／ max：右へ）と、それを決めているトラック
  function tailRoom(t) {
    const r = { min: -Infinity, max: Infinity, minBy: null, maxBy: null };
    for (const g of t.groups) {
      if (g.min > r.min) { r.min = g.min; r.minBy = g.tr; }
      if (g.max < r.max) { r.max = g.max; r.maxBy = g.tr; }
    }
    for (const x of [...t.sounds, ...t.texts]) { const f = Math.round(x.t0 * settings.fps); if (-f > r.min) { r.min = -f; r.minBy = null; } }
    return r;
  }
  // まとめて、d フレームずらす（＋ 右、－ 左）。動いたフレーム数を返す
  async function slideTail(d) {
    const blank = await blankFile(), t = tailInfo(), fps = settings.fps;
    if (!t) return 0;
    const room = tailRoom(t);
    d = clamp(Math.round(d), room.min, room.max);
    if (!d || !isFinite(d)) return 0;
    stop();
    commit();
    for (const g of t.groups) {
      // 選んだクリップの始まりだけを d ずらして、その間の空白を合わせ直す
      const out = [];
      let cur = 0, pend = [];
      for (const q of g.at) {
        if (q.c.gap) { pend.push(q); continue; }
        const want = q.f0 + (q.on ? d : 0);
        let diff = want - cur - pend.reduce((n, x) => n + x.n, 0);
        while (diff < 0 && pend.length) {
          const x = pend[pend.length - 1];
          if (x.n + diff > 0) { setStillDuration(x.c, (x.n + diff) / fps); diff = 0; } else { diff += x.n; x.c.video.pause(); pend.pop(); }
        }
        if (diff > 0 && pend.length) { const x = pend[pend.length - 1]; setStillDuration(x.c, (x.n + diff) / fps); }
        out.push(...pend.map((x) => x.c));
        if (diff > 0 && !pend.length) out.push(makeStillClip(blank, diff / fps, g.tr, true));
        out.push(q.c);
        cur = want + q.n;
        pend = [];
      }
      g.tr.clips.splice(0, g.tr.clips.length, ...out, ...pend.map((x) => x.c));
      for (const x of g.tr.clips) updateClipGain(x);
    }
    for (const x of [...t.sounds, ...t.texts]) x.t0 = Math.max(0, Math.round(x.t0 * fps) + d) / fps;
    if (t.sounds.length) sepStopAll();
    if (t.texts.length) textTool.ver++;
    return d;
  }
  // まとめて、ほかのトラックへ移す（同じトラックなら、並べ替え）。at：始まる時刻（フレーム。空いている所のとき） / before：このクリップの前（null は最後）
  async function tailToTrack(dst, { at = null, before = null }) {
    const blank = await blankFile(), t = tailInfo(), fps = settings.fps;
    if (!t || !t.one) return false;
    const src = t.home, g = t.groups[0], moving = new Set(g.clips), gap = (n, tr) => makeStillClip(blank, n / fps, tr, true);
    if (dst === src) {
      const rest = src.clips.filter((x) => !moving.has(x)), i = before ? rest.indexOf(before) : rest.length;
      const next = [...rest.slice(0, i < 0 ? rest.length : i), ...g.clips, ...rest.slice(i < 0 ? rest.length : i)];
      if (next.every((x, k) => x === src.clips[k])) return false; // 並びが変わらない
      stop();
      commit();
      src.clips.splice(0, src.clips.length, ...next);
      applyOutputSize();
      return true;
    }
    stop();
    commit();
    src.clips.splice(0, src.clips.length, ...src.clips.filter((x) => !moving.has(x)));
    // 後ろに何もなくなった空白は、残さない
    if (g.toEnd) while (src.clips.length && src.clips[src.clips.length - 1].gap) src.clips.pop().video.pause();
    let put = g.clips;
    if (at != null) {
      const end = dst.clips.reduce((n, x) => n + clipOutFrames(x), 0), last = dst.clips[dst.clips.length - 1], n = at - end;
      if (n > 0 && last && last.gap) setStillDuration(last, (clipOutFrames(last) + n) / fps);
      else if (n > 0) dst.clips.push(gap(n, dst));
      // 選んでいないクリップが間にあった所は、その分の空白を入れて、時刻をそろえる
      put = [];
      g.sel.forEach((q, i) => {
        const a = g.sel[i - 1];
        if (a) {
          const from = a.f0 + a.n, mid = g.at.filter((x) => x.f0 >= from && x.f0 < q.f0);
          if (mid.every((x) => moving.has(x.c))) put.push(...mid.map((x) => x.c)); else if (q.f0 > from) put.push(gap(q.f0 - from, dst));
        }
        put.push(q.c);
      });
      const tailGap = g.clips.slice(g.clips.indexOf(g.sel[g.sel.length - 1].c) + 1);
      put.push(...tailGap);
    }
    dst.clips.splice(before ? dst.clips.indexOf(before) : dst.clips.length, 0, ...put);
    for (const x of put) { x.track = dst.id; updateClipGain(x); }
    if (before && !t.pick) tail = null; // 後ろに、もとからあったクリップが続くので、選び直してもらう
    setActiveTrack(dst.id, false);
    applyOutputSize();
    return true;
  }
  // まとめて選んでいるものを、全部削除する（1 本ずつの ✕ と同じく、後ろのクリップは前へ詰まる）
  function removeTail() {
    const t = tailInfo();
    if (!t || blockedWhileRec()) return false;
    stop();
    commit();
    const label = tailCount(t);
    for (const g of t.groups) {
      for (const x of g.clips) { revRelease(x); x.video.pause(); }
      g.tr.clips.splice(0, g.tr.clips.length, ...g.tr.clips.filter((x) => !t.clips.has(x)));
    }
    if (t.sounds.length) { aclips = aclips.filter((x) => !t.sounds.includes(x)); sepStopAll(); }
    if (t.texts.length) { if (t.texts.some((x) => x.id === textTool.selId)) { voiceStop(true); textTool.selId = null; } texts = texts.filter((x) => !t.texts.includes(x)); textTool.ver++; renderTextPanel(true); }
    tail = null;
    state.selAudio = null; state.selectedKeyId = null; state.selectedSeg = 0;
    buildPieces();
    const i = trackPieceAt(activeTrack(), state.progT), sel = selectedClip();
    if (!sel || (!isBin(sel) && !trackOf(sel).clips.includes(sel))) { const c = i >= 0 ? activeTrack().pieces[i].clip : clips[0]; state.selectedId = state.autoSel = c ? c.id : null; }
    applyOutputSize();
    if (state.mode === 'program') seekProgram(Math.min(state.progT, totalDur));
    refreshAll();
    toast(`${label}を、まとめて削除しました（Ctrl+Z で戻せます）`, null, 3000);
    return true;
  }
  /*
   * タイムラインをドラッグして、囲んだものをまとめて選ぶ（1211j から。パソコン用の画面・マウス）
   *   枠に少しでもかかったクリップ・音のブロック・テキストが入る（空白は入らない）
   *   拡大しているとき・段が多いとき：端まで持っていくと、その向きに送られる（枠の始まりは、タイムラインの上の位置で覚えておく）
   */
  //   base：これまでに選んでいるもの（id の集まり）。Shift を押しながら囲んだとき、それに足す（1211k から）
  function boxSelect(x0, y0, base = null) {
    const r0 = progTl.getBoundingClientRect(), ax = x0 - r0.left, ay = y0 - r0.top;
    const box = el('div', { class: 'sel-box' });
    progTl.append(box);
    let last = null, raf = 0;
    const update = () => {
      const r = progTl.getBoundingClientRect();
      const bx = clamp(last.clientX - r.left, 0, r.width), by = clamp(last.clientY - r.top, 0, r.height);
      const L = Math.min(ax, bx), T = Math.min(ay, by), W = Math.abs(bx - ax), H = Math.abs(by - ay);
      Object.assign(box.style, { left: L + 'px', top: T + 'px', width: W + 'px', height: H + 'px' });
      const hit = (b) => { const q = b.getBoundingClientRect(); return q.right - r.left > L + 1 && q.left - r.left < L + W - 1 && q.bottom - r.top > T && q.top - r.top < T + H; };
      const pick = new Set(base || []);
      for (const b of progTrack.querySelectorAll('.pclip')) if (!b._clip.gap && hit(b)) pick.add(b._clip.id);
      for (const a of aclips) { const b = progTrack.querySelector(`.aclip[data-id="${a.id}"]`); if (b && hit(b)) pick.add(a.id); }
      for (const x of texts) { const b = progTrack.querySelector(`.tclip[data-id="${x.id}"]`); if (b && hit(b)) pick.add(x.id); }
      tail = pick.size ? { pick } : null;
      markTail();
      const t = tailInfo();
      showTip(last.clientX, last.clientY, t ? `${tailCount(t)}を選択` : '選ぶクリップを、囲んでください');
    };
    const step = () => {
      raf = 0;
      if (!last) return;
      const q = progScroll.getBoundingClientRect(), o = last.clientX < q.left + 10 ? last.clientX - q.left - 10 : last.clientX > q.right - 10 ? last.clientX - q.right + 10 : 0;
      const was = progScroll.scrollLeft;
      if (!o || tlZoom.z <= 1) return;
      progScroll.scrollLeft = was + Math.sign(o) * clamp(Math.abs(o), 2, 36);
      if (progScroll.scrollLeft === was) return;
      update();
      raf = requestAnimationFrame(step);
    };
    const scroller = laneAutoScroll(() => { if (last) update(); });
    return {
      move(ev) { last = ev; update(); scroller.at(ev.clientY); if (!raf) raf = requestAnimationFrame(step); },
      end(cancel) {
        last = null;
        scroller.stop();
        if (raf) cancelAnimationFrame(raf);
        box.remove();
        hideTip();
        if (cancel) tail = base && base.size ? { pick: new Set(base) } : null;
        showPicked();
      },
    };
  }
  // 選び終えたとき：プロパティには、いちばん前のクリップを出す（白い線は、動かさない）
  function showPicked() {
    const t = tailInfo();
    if (!t) { clearTail(); markTail(); return; }
    state.selAudio = null; state.selVkey = null; state.selOkey = null; state.selectedKeyId = null;
    if (t.c) { pickClip(t.c); setTab('clip'); } else refreshAll();
    toast(`${tailCount(t)}を選びました\nどれかをドラッグすると、まとめて動きます。Delete で削除（Esc で解除）`, null, 3600);
  }
  // いま選んでいるものの id：まとめて選んでいるもの。なければ、選んでいる 1 つ（クリップ・音・テキスト）
  function pickedIds() {
    const t = tailInfo();
    if (t) return new Set([...[...t.clips].filter((c) => !c.gap), ...t.sounds, ...t.texts].map((x) => x.id));
    const a = selAclip(), x = textTool.on ? selectedText() : null, c = selectedClip();
    if (a) return new Set([a.id]);
    if (x) return new Set([x.id]);
    return new Set(state.mode === 'program' && c && !c.gap && !isBin(c) ? [c.id] : []);
  }
  // Shift を押しながら押したとき：選んでいるものに足す。もう選んでいるものなら、外す
  function togglePick(id) {
    const had = !!tailInfo(), pick = pickedIds();
    if (had && pick.has(id)) pick.delete(id); else pick.add(id);
    stop();
    if (state.mode !== 'program') setMode('program');
    if (!pick.size) { clearTail(); toast('まとめて選ぶのを、やめました'); return; }
    tail = { pick };
    showPicked();
  }
  // 動かしている間の見た目（move）と、離したときの処理（end）。使い方は clipMover と同じ
  function tailMover(x0) {
    const t = tailInfo();
    if (!t) return null;
    const blocks = tailBlocks(t), room = tailRoom(t), fps = settings.fps, tl = progTl.getBoundingClientRect();
    const pxF = tl.width / (tlDur() * fps), moving = new Set(blocks), g0 = t.groups.find((g) => g.tr === t.home) || null, label = tailCount(t);
    if (!(pxF > 0)) return null;
    const lanes = [...progTrack.querySelectorAll('.lane')].map((lane) => {
      const r = lane.getBoundingClientRect(), tr = lane._track;
      const others = [...lane.querySelectorAll('.pclip')].filter((b) => !moving.has(b)).map((b) => { const q = b.getBoundingClientRect(); return { clip: b._clip, left: q.left, right: q.right, mid: (q.left + q.right) / 2 }; });
      return { lane, track: tr, top: r.top, bottom: r.bottom, others, endX: others.length ? Math.max(...others.map((o) => o.right)) : tl.left, endF: tr.clips.reduce((n, x) => n + clipOutFrames(x), 0) };
    });
    const homeLane = lanes.find((l) => l.track === t.home), homeTop = homeLane ? homeLane.top : 0;
    // となり（選んでいないクリップ）。1 つのトラックだけを選んでいるとき、その真ん中を越えたら、並べ替え
    const near = (q) => (t.one && t.pick && q ? homeLane.others.find((o) => o.clip === q.c) : null), nL = g0 && near(g0.prev), nR = g0 && near(g0.next);
    const mark = el('div', { class: 'drop-mark' });
    let started = false, target = null, last = null;
    const sy0 = progScroll.scrollTop, scroller = laneAutoScroll(() => { if (last) move(last); });
    const move = (ev) => {
      last = ev;
      if (t.one) scroller.at(ev.clientY);
      if (!started) { started = true; stop(); for (const b of blocks) b.classList.add('dragging'); document.body.classList.add('clip-moving'); }
      const sy = progScroll.scrollTop - sy0, d0 = Math.round((ev.clientX - x0) / pxF);
      const ln = !t.one ? null : lanes.find((l) => ev.clientY < l.bottom + 2 - sy) || lanes[lanes.length - 1];
      const away = !!ln && ln.track !== t.home, over = !!ln && !away && ((nL && ev.clientX < nL.mid) || (nR && ev.clientX > nR.mid));
      for (const l of lanes) l.lane.classList.toggle('drop-lane', away && l === ln);
      let d = clamp(d0, room.min, room.max), dy = 0, text;
      mark.remove();
      if (over) {
        d = d0;
        const before = ln.others.find((o) => ev.clientX < o.mid) || null;
        target = { dst: ln.track, before: before ? before.clip : null };
        ln.lane.append(mark);
        mark.style.left = ((before ? before.left : ln.endX) - tl.left) + 'px';
        text = `${before ? (before.clip.gap ? 'この空白の前へ' : `「${before.clip.name}」の前へ`) : '最後へ'}（${label}）`;
      } else if (!away) {
        target = { slide: d };
        const stopL = d0 < room.min, stopR = d0 > room.max, by = stopL ? room.minBy : stopR ? room.maxBy : null;
        const no = stopL || stopR ? `これより${stopL ? '左' : '右'}へは、ずらせません${by && by !== t.home ? `（トラック ${by.id} が、つかえています）` : ''}` : '';
        text = d ? `${label}を、${d > 0 ? '右' : '左'}へ ${Math.abs(d)} フレーム${g0 && isFinite(g0.min) ? `（前の空白 ${d - g0.min} フレーム）` : ''}${no ? '。' + no : ''}` : no || 'そのまま';
      } else {
        dy = ln.top - homeTop;
        const at = Math.max(0, g0.start + d0);
        if (at >= ln.endF) {
          d = at - g0.start;
          target = { dst: ln.track, at };
          text = `トラック ${ln.track.id}：${at + 1} フレーム目から（${label}）`;
        } else {
          d = d0;
          const before = ln.others.find((o) => ev.clientX < o.mid) || null;
          target = { dst: ln.track, before: before ? before.clip : null };
          ln.lane.append(mark);
          mark.style.left = ((before ? before.left : ln.endX) - tl.left) + 'px';
          text = `トラック ${ln.track.id}：${before ? `「${before.clip.name}」の前へ` : '最後へ'}（${label}）`;
        }
      }
      for (const b of blocks) b.style.transform = `translate(${d * pxF}px, ${dy}px)`;
      showTip(ev.clientX, tl.top, text);
    };
    const end = (cancel) => {
      scroller.stop();
      mark.remove();
      for (const b of blocks) { b.classList.remove('dragging'); b.style.transform = ''; }
      for (const l of lanes) l.lane.classList.remove('drop-lane');
      document.body.classList.remove('clip-moving');
      hideTip();
      if (!started || !target || cancel) return;
      if (target.slide === 0) { renderProgramTimeline(); return; }
      (target.dst ? tailToTrack(target.dst, target) : slideTail(target.slide)).then((r) => {
        if (!r) { renderProgramTimeline(); return; }
        if (!t.c) { refreshAll(); toast(`${label}を、${r > 0 ? '右' : '左'}へ ${Math.abs(r)} フレームずらしました`, null, 3000); return; }
        const home = trackOf(t.c);
        if (home.id !== activeTid) setActiveTrack(home.id, false);
        buildPieces();
        state.selAudio = null; state.autoSel = null; state.selectedId = t.c.id; state.selectedKeyId = null; state.selectedSeg = 0;
        const st = clipStartOut(t.c);
        if (st != null) { if (state.mode !== 'program') setMode('program'); seekProgram(st); }
        refreshAll();
        toast(target.dst === t.home ? `${label}を、並べ替えました` : target.dst ? `${label}を、トラック ${home.id} の ${Math.round((st || 0) * fps) + 1} フレーム目からに移しました` : `${label}を、${r > 0 ? '右' : '左'}へ ${Math.abs(r)} フレームずらしました`, null, 3000);
      });
    };
    return { move, end };
  }
  // タイムラインを押したとき（ほかの処理より先に受け取る）：選んでいるものの上なら、まとめて動かす。ほかの所なら、選ぶのをやめる
  //   目盛りは、そのまま（白い線を動かして、行き先を見られるように）。動かさずに離したら、ふつうのクリックと同じ
  //   Shift を押しながら（1211k から。マウス）：押すと、1 つずつ足す・外す。ドラッグすると、囲んだものを足す
  progTl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.target.closest || e.target.closest('#ruler')) return;
    if (e.shiftKey && e.pointerType === 'mouse' && !document.body.classList.contains('mobile') && !liveRec() && !e.target.closest('.grip, .tgrip, .pc-acts, .tfk, .opk, .avk')) {
      e.stopPropagation();
      if (blockedWhileRec()) return;
      const b = e.target.closest('.pclip, .aclip, .tclip'), x = !b ? null : b._clip ? (b._clip.gap ? null : b._clip) : [...aclips, ...texts].find((q) => String(q.id) === b.dataset.id);
      const x0 = e.clientX, y0 = e.clientY, base = pickedIds();
      let boxing = null;
      drag(e, (ev) => {
        if (!boxing) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return; boxing = boxSelect(x0, y0, base); }
        boxing.move(ev);
      }, (ev) => {
        if (boxing) boxing.end(!!ev && ev.type === 'pointercancel');
        else if (x && !(ev && ev.type === 'pointercancel')) togglePick(x.id);
      });
      return;
    }
    if (!tail) return;
    const block = e.target.closest('.tail');
    if (!block) { clearTail(); return; }
    if (e.pointerType !== 'mouse' || document.body.classList.contains('mobile')) return; // 指：長押ししてから動かす（clipMover）
    if (e.target.closest('.grip, .tgrip, .pc-acts, .tfk, .opk, .avk')) return;
    e.stopPropagation();
    const x0 = e.clientX, y0 = e.clientY, tr = !!block._clip;
    let mover = null, blocked = false;
    drag(e, (ev) => {
      if (blocked) return;
      if (!mover) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        if (blockedWhileRec() || !(mover = tailMover(x0))) { blocked = true; return; }
      }
      mover.move(ev);
    }, (ev) => {
      if (blocked) return;
      if (mover) { mover.end(!!ev && ev.type === 'pointercancel'); return; }
      clearTail();
      stop();
      if (state.mode !== 'program') setMode('program');
      if (tr) { pickClip(block._clip); setTab('clip'); } else if (block.classList.contains('aclip')) { const a = aclips.find((x) => String(x.id) === block.dataset.id); if (a) selectAclip(a.id); }
    });
  }, true);

  // クリップ名の帯を左ドラッグ：クリップの順番・トラックを変える。動かさずに離すと、選ぶだけ
  function startClipReorder(e, c) {
    if (e.button !== 0) return;
    e.stopPropagation();
    buildPieces();
    const x0 = e.clientX, y0 = e.clientY;
    let mover = null, blocked = false;
    drag(e, (ev) => {
      if (blocked) return;
      if (!mover) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        if (blockedWhileRec()) { blocked = true; return; }
        mover = clipMover(c, x0);
        if (!mover) { blocked = true; return; }
      }
      mover.move(ev);
    }, (ev) => {
      if (blocked) return;
      if (!mover) {
        // クリックだけ：選ぶ（プロパティに、このクリップの情報を出す）。白い線は、動かさない
        stop();
        if (state.mode !== 'program') setMode('program');
        if (liveRec()) progSeekAt(x0); else pickClip(c);
        setTab('clip');
        return;
      }
      mover.end(!!ev && ev.type === 'pointercancel');
    });
  }

  // コンポジションタイムラインの ◆（動きのキー）：クリックでその位置へ、ドラッグで時間をずらす（フレーム単位）
  function startTfKeyDrag(e, c, k, dur) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const pxPerSec = progTl.getBoundingClientRect().width / tlDur();
    const x0 = e.clientX, t0 = k.t;
    seekTfTime(c, Math.min(k.t, dur));
    let moved = false, blocked = false;
    drag(e, (ev) => {
      if (blocked) return;
      if (!moved) {
        if (Math.abs(ev.clientX - x0) < 3) return;
        if (blockedWhileRec()) { blocked = true; return; }
        commit();
        moved = true;
      }
      const fps = settings.fps;
      const t = clamp(Math.round((t0 + (ev.clientX - x0) / pxPerSec) * fps) / fps, 0, dur);
      k.t = t; // フレームの境目（上で fps にそろえてある）
      tfVersion++;
      seekTfTime(c, k.t);
      renderProgramTimeline();
      showTip(ev.clientX, progTl.getBoundingClientRect().top, `スライドのキー ${fmt(k.t)}`);
    }, () => { if (moved) tfChanged(); });
  }

  // プレビュー画面を左ボタン（指）で左右にドラッグ：スクラブ（進むフレーム数は、環境設定の「一般」で変えられる。はじめは 1）
  //   押した位置からの横移動 STAGE_SCRUB_PX ごとに settings.viewDrag フレーム進む（右）/ 戻る（左）
  //   ソース表示：そのクリップの実際のフレーム（フレーム送りと同じ数え方）。コンポジション表示：完成動画のフレーム（出力の fps）
  const STAGE_SCRUB_PX = 20;
  stage.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && keyPick.clip) { e.preventDefault(); pickKeyColor(e); return; }
    if (e.button === 0 && anno.on) { startStroke(e); return; }
    if (e.button === 0 && tfTool.on && !liveRec()) { startTfDrag(e); return; }
    if (e.button === 0 && textTool.on && !liveRec()) { startTextPointer(e); return; }
    if (e.button === 0 && maskTool.on && !liveRec()) { startMaskDraw(e); return; }
    if (e.button !== 0 || (state.exporting && state.exporting.offline)) return;
    let base; // 押したときのフレーム番号（0 から）
    if (state.mode === 'source') {
      const c = selectedClip();
      if (!c || !c.ready) return;
      base = srcFrameAt(c, vTime(c.video));
    } else {
      buildPieces();
      if (!totalDur) return;
      base = Math.round(state.progT * settings.fps);
    }
    stop();
    const x0 = e.clientX;
    let last = 0;
    stage.classList.add('scrubbing');
    drag(e, (ev) => {
      const steps = Math.trunc((ev.clientX - x0) / STAGE_SCRUB_PX);
      if (steps === last) return;
      last = steps;
      let f, n;
      if (state.mode === 'source') {
        const c = selectedClip();
        const b = srcBounds(c);
        n = b.length - 1;
        f = clamp(base + steps * settings.viewDrag, 0, n - 1);
        seekSource(b[f]);
      } else {
        n = Math.max(1, Math.round(totalDur * settings.fps));
        f = clamp(base + steps * settings.viewDrag, 0, n - 1);
        seekProgram(f / settings.fps);
        const p = pieces[state.pieceIdx];
        if (p && p.clip.id !== state.selectedId) { state.autoSel = state.selectedId = p.clip.id; state.selectedKeyId = null; state.selectedSeg = 0; refreshAll(); }
      }
      const d = f - base;
      showTip(ev.clientX, ev.clientY, `${f + 1} / ${n} フレーム（${d > 0 ? '+' : ''}${d} フレーム）`, true);
    }, () => stage.classList.remove('scrubbing'));
  });

  // ====================================================================
  // 再生ヘッド・タイムコード
  // ====================================================================
  function renderPlayheads() {
    const c = selectedClip();
    const sp = $('#srcPlayhead');
    let srcT = null;
    if (c && c.ready) {
      if (state.mode === 'source') srcT = vTime(c.video);
      else {
        const p = pieces[state.pieceIdx];
        if (p && p.clip === c) srcT = srcTimeInPiece(p, state.progT);
      }
    }
    sp.style.display = srcT == null ? 'none' : '';
    if (srcT != null) sp.style.left = pct(srcT, c.duration);

    const pp = $('#progPlayhead');
    pp.style.display = totalDur > 0 ? '' : 'none';
    let progT = state.progT;
    if (state.mode === 'source' && c && srcT != null) {
      // ソース位置に対応する全体の位置（範囲内のみ）
      const p = pieces.find((q) => q.clip === c && q.type === 'play' && srcT >= q.srcStart - EPS && srcT <= q.srcEnd + EPS);
      if (p) progT = outTimeInPiece(p, srcT);
      else pp.style.display = 'none';
    }
    pp.style.left = pct(progT, tlDur());
    tlFollow(progT);

    let tcFrames = '';
    if (state.mode === 'source') {
      $('#tcCur').textContent = fmt(srcT ?? 0);
      $('#tcDur').textContent = fmt(c ? c.duration : 0);
      tcFrames = c && c.ready && srcT != null ? `${srcFrameAt(c, srcT) + 1} / ${srcFrameCount(c)} フレーム${srcFps(c) && !c.still && !c.gap ? `（${srcFps(c)}fps）` : ''}` : '';
    } else {
      $('#tcCur').textContent = fmt(state.progT);
      $('#tcDur').textContent = fmt(totalDur);
      const F = Math.round(totalDur * settings.fps);
      tcFrames = F ? `${Math.min(F, Math.floor(state.progT * settings.fps + 1e-6) + 1)} / ${F} フレーム（${settings.fps}fps）` : '';
    }
    if ($('#tcFrames').textContent !== tcFrames) $('#tcFrames').textContent = tcFrames;
  }

  function renderAllTimes() {
    const c = selectedClip();
    $('#modeInfo').textContent = state.mode === 'source'
      ? (c ? `ソース: ${c.name}（トリム前の元動画）` : 'クリップを追加してください')
      : `コンポジション: 完成プレビュー（${tracks.filter((tr) => BASE_TIDS.includes(tr.id) || tr.clips.length).map((tr) => `${tr.id} ${tr.clips.length}`).join(' / ')}）`;
  }

  function refreshAll(opts = {}) {
    settleLen(); // 長さを変えたとき：となりの空白で受け止める
    buildPieces();
    if (tlZoom.view && totalDur > tlZoom.view + EPS) tlZoom.view = 0; // 引いて表示していた長さより長くなった：全体の表示にする（ドラッグ中は、縮めれば戻れるように、離すまで待つ）
    renderSourceList();
    renderSourceTimeline();
    renderProgramTimeline();
    renderMobileTlActs();
    if (!opts.skipInspector) renderInspector();
    renderAllTimes();
  }

  // ====================================================================
  // コマンド
  // ====================================================================
  function cmdSetIn() {
    const pos = currentSourcePos();
    if (pickedElsewhere(pos) || !pos) return;
    const c = pos.clip, j = srcFrameAt(c, pos.t);
    commit();
    cutRange(c, 'in', () => setIn(c, srcBounds(c)[j])); // いま映っているフレームから
    toast(`イン点：${nearestBound(c, c.in) + 1} フレーム目から（${fmt(c.in)}）`);
    if (state.mode === 'program') seekProgram(state.progT);
    refreshAll();
  }
  function cmdSetOut() {
    const pos = currentSourcePos();
    if (pickedElsewhere(pos) || !pos) return;
    const c = pos.clip, j = srcFrameAt(c, pos.t);
    commit();
    cutRange(c, 'out', () => setOut(c, srcBounds(c)[j + 1])); // いま映っているフレームまで（そのフレームを含む）
    toast(`アウト点：${nearestBound(c, c.out)} フレーム目まで（${fmt(c.out)}）`);
    if (state.mode === 'program') seekProgram(state.progT);
    refreshAll();
  }
  // 再生ボタンの並びの「◆ キー」・k キー：速度のキーを隠している間は、動き（位置・スケール・回転）のキーを打つ
  function cmdKey() { if (selAclip() && state.mode === 'program') { addVolKey(selAclip()); return; } if (SPEED_KEYS) cmdAddKey(); else cmdAddTfKey(); }
  function cmdAddTfKey() {
    const pos = currentSourcePos();
    if (pickedElsewhere(pos)) return;
    if (!pos || pos.clip.gap || isBin(pos.clip)) { toast(pos && isBin(pos.clip) ? 'スライドのキーは、タイムラインに置いたクリップに打ってください' : 'スライドのキーは、クリップの上で打ってください'); return; }
    if (pos.clip.id !== state.selectedId) selectClip(pos.clip.id, { keepTime: true });
    addTfKey(pos.clip);
  }
  function cmdAddKey() {
    const pos = currentSourcePos();
    if (!pos || isBin(pos.clip)) return;
    if (pos.clip.id !== state.selectedId) selectClip(pos.clip.id, { keepTime: true });
    const k = addKey(pos.clip, srcBounds(pos.clip)[srcFrameAt(pos.clip, pos.t)]); // いま映っているフレームの頭
    if (k) toast(`キー：${nearestBound(pos.clip, k.t) + 1} フレーム目（${fmt(k.t)}）`);
  }
  // 選択区間の伸縮率を段階的に変える（dir: +1 で伸ばす、-1 で縮める）
  function cmdNudgeStretch(dir) {
    const c = selectedClip();
    if (!c || isBin(c)) return; // 素材には、伸縮率がない（タイムラインに置いたクリップで変える）
    const seg = clipSegments(c)[state.selectedSeg];
    if (!seg) return;
    const ladder = [1 / 16, 0.125, 0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 10];
    const cur = 1 / seg.speed;
    let i = ladder.findIndex((st) => st >= cur - 0.001);
    if (i < 0) i = ladder.length - 1;
    if (dir > 0 && Math.abs(ladder[i] - cur) < 0.001) i++;
    else if (dir < 0) i--;
    commitLen(c);
    setSegSpeed(c, seg, 1 / ladder[clamp(i, 0, ladder.length - 1)]);
    toast(`区間 ${state.selectedSeg + 1}: ${fmtStretch(clipSegments(c)[state.selectedSeg].speed)}`);
    refreshAll();
  }

  // ====================================================================
  // 書き出し（MediaRecorder）
  // ====================================================================
  /*
   * 録画の形式を選ぶ。QuickTime Player（Mac・iPhone の標準）でも再生できる「MP4（映像 H.264 / 音声 AAC）」を優先する。
   *   1) H.264 + AAC の MP4
   *   2) H.264 + Opus の MP4（AAC で録画できないブラウザ。映像は H.264 なので、WebM より再生できる環境が多い）
   *   3) 形式を指定しない MP4：ブラウザ任せ。Safari では H.264 + AAC になる。
   *      Chrome 系では VP9 + Opus の MP4（拡張子は .mp4 なのに、QuickTime で開けない）になることがあるので、
   *      VP9 入りの MP4 を作れるブラウザでは選ばない（正直に WebM にする）
   *   4) WebM
   * できたファイルの中身は、録画のあとに sniffCodecs で調べて、結果に表示する（QuickTime で再生できない形式なら、注意書きを出す）
   */
  function pickMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    const can = (m) => { try { return MediaRecorder.isTypeSupported(m); } catch (_) { return false; } };
    const vp9InMp4 = can('video/mp4;codecs=vp9,opus') || can('video/mp4;codecs=vp9') || can('video/mp4;codecs=vp09.00.10.08');
    const list = [
      'video/mp4;codecs=avc1.640028,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a',
      'video/mp4;codecs=avc1.640028,opus',
      'video/mp4;codecs=avc1,opus',
      ...(vp9InMp4 ? [] : ['video/mp4']),
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    return list.find(can) || '';
  }
  /*
   * 動画ファイルの中身（入れ物・映像の形式・音声の形式）を調べる。録画したファイルは、形式がブラウザ任せなので、できたものを見て確かめる。
   *   MP4 / MOV：moov（目次）の中の、形式の名前（avc1・vp09・mp4a・Opus など）を探す
   *   WebM / MKV：先頭にある、形式の名前（V_VP9・A_OPUS など）を探す
   * 戻り値：{ container: 'mp4' | 'webm' | null, video, audio }（わからないものは null）
   */
  async function sniffCodecs(blob) {
    const out = { container: null, video: null, audio: null, color: null, fragmented: false };
    const text = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return s; };
    const pick = (s, table) => { for (const [keys, label] of table) if (keys.some((k) => s.includes(k))) return label; return null; };
    try {
      const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
      if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
        out.container = 'webm';
        const s = text(await blob.slice(0, 65536).arrayBuffer());
        out.video = pick(s, [[['V_VP9'], 'VP9'], [['V_VP8'], 'VP8'], [['V_AV1'], 'AV1'], [['V_MPEG4/ISO/AVC'], 'H.264'], [['V_MPEGH/ISO/HEVC'], 'HEVC']]);
        out.audio = pick(s, [[['A_OPUS'], 'Opus'], [['A_VORBIS'], 'Vorbis'], [['A_AAC'], 'AAC']]);
        return out;
      }
      // MP4：いちばん上の箱を順にたどって、moov を探す（mdat＝映像・音声の中身は読まない）
      let pos = 0, moov = null;
      for (let k = 0; k < 64 && pos + 8 <= blob.size; k++) {
        const h = new DataView(await blob.slice(pos, pos + 16).arrayBuffer());
        let size = h.getUint32(0);
        const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
        if (size === 1 && h.byteLength >= 16) size = h.getUint32(8) * 4294967296 + h.getUint32(12);
        else if (size === 0) size = blob.size - pos;
        if (k === 0 && type !== 'ftyp' && type !== 'moov' && type !== 'mdat' && type !== 'free' && type !== 'wide' && type !== 'styp') return out;
        if (type === 'moov') { moov = await blob.slice(pos, pos + Math.min(size, 8 * 1048576)).arrayBuffer(); break; }
        if (size < 8) break;
        pos += size;
      }
      if (!moov) return out;
      out.container = 'mp4';
      const s = text(moov);
      out.video = pick(s, [[['avc1', 'avc3'], 'H.264'], [['hvc1', 'hev1'], 'HEVC'], [['vp09'], 'VP9'], [['av01'], 'AV1'], [['vp08'], 'VP8']]);
      out.audio = pick(s, [[['mp4a'], 'AAC'], [['Opus'], 'Opus'], [['fLaC'], 'FLAC']]);
      out.fragmented = s.includes('mvex'); // 断片化 MP4（録画用の入れ物。ブラウザの録画は、この形になる）
      // 色の記録（colr 箱の nclx）：原色・ガンマ・行列の番号と、フルレンジかどうか
      const ci = s.indexOf('colrnclx');
      if (ci >= 0 && ci + 15 <= s.length) {
        const u = new Uint8Array(moov, ci + 8, 7);
        out.color = { primaries: (u[0] << 8) | u[1], transfer: (u[2] << 8) | u[3], matrix: (u[4] << 8) | u[5], fullRange: (u[6] & 0x80) !== 0 };
      }
    } catch (e) { console.warn(e); }
    return out;
  }
  // 色の記録が、QuickTime Player の開けない形（フルレンジ、または ガンマが sRGB）か
  //   color: { transfer, fullRange }（transfer は番号（13 = sRGB）か、WebCodecs の名前（'iec61966-2-1'））。わからないときは null
  function colorOdd(color) {
    return !!color && (color.fullRange === true || color.transfer === 13 || color.transfer === 'iec61966-2-1');
  }
  // QuickTime Player（Mac・iPhone の標準の再生ソフト）で再生できない形式のときの注意書き。再生できる形式なら null
  //   container: 'mp4' | 'webm'、video / audio: 'H.264'・'VP9'・'AAC'・'Opus' など（音声なしは null）
  //   color: 色の記録（上の colorOdd を参照）。rendered: 通常レンダリングの結果か（案内の文を変える）
  //   fragmented: 断片化 MP4 か（ブラウザの録画の入れ物。Windows 版の QuickTime Player は開けない）
  function qtNote(container, video, audio, color, rendered, fragmented) {
    const fix = 'QuickTime Player でも再生できる形式（MP4：映像 H.264 / 音声 AAC）にするには、パソコン（Windows・Mac）の Chrome か Edge で「▶ 通常レンダリング」をお使いください。この動画は、VLC やブラウザ（Chrome・Edge）では再生できます。';
    if (container === 'webm') return `⚠ この動画は WebM 形式のため、QuickTime Player（Mac・iPhone の標準の再生ソフト）では再生できません。${fix}`;
    if (video && video !== 'H.264' && video !== 'HEVC') return `⚠ この動画は、映像が ${video} のため、QuickTime Player（Mac・iPhone の標準の再生ソフト）では再生できないことがあります。${fix}`;
    if (audio === 'Opus' || audio === 'Vorbis' || audio === 'FLAC') return `⚠ この動画は、音声が ${audio} のため、QuickTime Player（Mac・iPhone の標準の再生ソフト）では、音が出ない・開けないことがあります。${fix}`;
    const odd = colorOdd(color);
    if (rendered) {
      return odd ? '⚠ この動画は、色の記録のしかた（フルレンジ・sRGB）のため、QuickTime Player（とくに Windows 版）では開けないことがあります。このブラウザでは、色の記録を変えられませんでした。パソコン（Windows・Mac）の Chrome か Edge の新しい版でお試しください。この動画は、VLC やブラウザ（Chrome・Edge）では再生できます。' : null;
    }
    if (odd || fragmented) {
      const why = [fragmented ? '入れ物の形（録画用の、断片化 MP4）' : '', odd ? '色の記録のしかた（フルレンジ・sRGB）' : ''].filter(Boolean).join('と、');
      return `⚠ この動画は、${why}のため、QuickTime Player（とくに Windows 版）では開けないことがあります。QuickTime Player で見る相手に渡すときは、パソコン（Windows・Mac）の Chrome か Edge の「▶ 通常レンダリング」で書き出してください。この動画は、VLC やブラウザ（Chrome・Edge）では再生できます。`;
    }
    return null;
  }
  // 書き出しの結果に出す、形式の行と注意書き
  function formatNotes(container, video, audio, color, fragmented) {
    const notes = [];
    if (container) notes.push(`形式：${container === 'webm' ? 'WebM' : 'MP4'}（映像 ${video || '不明'}${audio ? ' / 音声 ' + audio : ' / 音声なし'}）`);
    const w = qtNote(container, video, audio, color, false, fragmented);
    if (w) notes.push(w);
    return notes;
  }

  // フレーム落ちしない書き出し（webcodecs-export.js）
  // ====================================================================
  // 書き出しの保存先（ボタンを押したときに決め、終わったらそのまま保存する）
  //   環境設定の「コンポジション設定」で保存先のフォルダを選んであるとき：聞かずに、そのフォルダへ保存する（ファイル名は自動）
  //   選んでいないとき（毎回聞く）：
  //   1) 保存ダイアログ（Chrome / Edge でこのページを直接開いたとき）
  //   2) デスクトップアプリとしてインストールしたとき：保存先のパスを入れる画面（ファイルに直接書く）
  //   3) それ以外（claude.ai の公開ページなど）：保存先を先に選べないので、終わったら保存の確認を出す
  // ====================================================================
  const SAVE_DIR_KEY = 'clipjoiner.saveDir';
  function exportName(ext) { return `joined_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.${ext}`; }
  function saveMode() {
    if (desktop && desktop.fs) return 'path';
    if (window.showSaveFilePicker && window.self === window.top) return 'picker'; // 枠の中（公開ページ）では使えない
    return 'download';
  }
  /*
   * 保存先のフォルダ（録画用 'rec'・レンダリング用 'render'）
   *   Chrome / Edge：選んだフォルダ（FileSystemDirectoryHandle）を IndexedDB に覚えておく。
   *     ブラウザを開き直したあとの最初の 1 回は、書き込みの許可を聞かれる（ボタンを押したときに聞く）
   *   デスクトップアプリ：フォルダのパス（文字）を覚えておく
   *   保存先を選べない環境（Safari・Firefox・公開ページ）：ブラウザの保存先に保存する
   */
  const saveDirs = { rec: null, render: null }; // { handle } または { path }。null は「毎回聞く」
  const SAVE_DIR_PATH_KEY = 'checkEditor.saveDirPath.';
  function kvStore(mode) {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open('motioncheck', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result.transaction('kv', mode).objectStore('kv'));
      r.onerror = () => reject(r.error);
    });
  }
  const kvDone = (q) => new Promise((resolve, reject) => { q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error); });
  async function kvGet(k) { return kvDone((await kvStore('readonly')).get(k)); }
  async function kvSet(k, v) { const st = await kvStore('readwrite'); return kvDone(v == null ? st.delete(k) : st.put(v, k)); }
  const canPickDir = () => saveMode() === 'picker' && !!window.showDirectoryPicker;
  // 登録してあるフォルダのパス（このブラウザに覚えておく。「画像保存」→「フォルダのパスをコピー」で使う。下の syncSaveDirUI から読むので、ここに置く）
  const IMG_DIR_KEY = 'checkEditor.imgDirPath';
  let imgDirPath = (() => { try { return localStorage.getItem(IMG_DIR_KEY) || ''; } catch { return ''; } })();
  function syncSaveDirUI() {
    const mode = saveMode();
    syncImgDirUI(); // 「画像保存」のいちばん上（ブラウザ：フォルダのパスをコピー ／ デスクトップアプリ：保存したフォルダを開く）
    for (const key of ['rec', 'render']) {
      const box = $(`[data-save-dir="${key}"]`), note = $(`[data-save-note="${key}"]`);
      const d = saveDirs[key];
      const label = box.querySelector('.sd-label'), path = box.querySelector('.sd-path');
      label.hidden = mode === 'path';
      path.hidden = mode !== 'path';
      box.querySelector('.sd-pick').hidden = !canPickDir();
      box.querySelector('.sd-clear').hidden = !d || mode === 'download';
      if (mode === 'path') { if (document.activeElement !== path) path.value = d && d.path ? d.path : ''; }
      label.textContent = mode === 'download' ? 'ブラウザの保存先（通常は「ダウンロード」フォルダ）'
        : d && d.handle ? `フォルダ「${d.handle.name}」` : '毎回聞く';
      note.classList.remove('ng');
      note.textContent = mode === 'download'
        ? (hosted
          ? 'このページでは保存先を選べないため、終わると保存の確認が出て、ブラウザの保存先に保存されます。保存先を選んでおくには、公開サイトか index.html を Chrome / Edge で開いてお使いください。'
          : 'このブラウザでは保存先を選べないため、終わるとブラウザの保存先に保存されます。保存先を選んでおくには、パソコンの Chrome / Edge でお使いください。')
        : d
          ? 'ボタンを押すと、保存先を聞かずに、このフォルダへそのまま保存します（ファイル名は自動で付きます）。' + (d.handle ? 'ブラウザを開き直したあとの最初の 1 回は、フォルダへの保存を許可するか聞かれます。' : '')
          : mode === 'path'
            ? 'フォルダのパスを入れておくと、保存先を聞かずに、そのフォルダへ保存します。空欄のときは、ボタンを押すたびに保存先を聞きます。'
            : 'ボタンを押すたびに、保存する場所とファイル名を聞きます。フォルダを選んでおくと、聞かずにそのフォルダへ保存します。';
    }
  }
  async function loadSaveDirs() {
    for (const key of ['rec', 'render']) {
      if (desktop && desktop.fs) {
        let p = '';
        try { p = localStorage.getItem(SAVE_DIR_PATH_KEY + key) || ''; } catch { /* 覚えられない環境 */ }
        saveDirs[key] = p ? { path: p } : null;
      } else if (canPickDir()) {
        try { const h = await kvGet('saveDir.' + key); saveDirs[key] = h && h.kind === 'directory' ? { handle: h } : null; } catch { /* 覚えられない環境 */ }
      }
    }
    syncSaveDirUI();
  }
  // 選んである保存先のフォルダに保存する準備（使えないときは null → 保存先を聞く）
  async function defaultDirTarget(key, name) {
    const d = saveDirs[key];
    if (!d) return null;
    try {
      if (d.handle && canPickDir()) {
        let p = await d.handle.queryPermission({ mode: 'readwrite' });
        if (p !== 'granted') p = await d.handle.requestPermission({ mode: 'readwrite' });
        if (p !== 'granted') { toast('フォルダへの保存が許可されなかったので、保存先を聞きます'); return null; }
        return { kind: 'dir', dir: d.handle, name, label: `${d.handle.name} / ${name}` };
      }
      if (d.path && desktop && desktop.fs) {
        const folder = await expandHome(d.path);
        if (!(await desktop.fs.exists(folder))) { toast('保存先のフォルダが見つからないので、保存先を聞きます'); return null; }
        const full = joinPath(folder, name);
        return { kind: 'path', path: full, name, label: full };
      }
    } catch (e) { console.error(e); toast('保存先のフォルダを使えなかったので、保存先を聞きます'); }
    return null;
  }
  for (const key of ['rec', 'render']) {
    const box = $(`[data-save-dir="${key}"]`);
    box.querySelector('.sd-pick').addEventListener('click', async () => {
      let h;
      try { h = await window.showDirectoryPicker({ id: 'motioncheck-' + key, mode: 'readwrite', startIn: 'videos' }); }
      catch (e) { if (!(e && e.name === 'AbortError')) showMessage('フォルダを選べませんでした: ' + ((e && e.message) || e)); return; }
      saveDirs[key] = { handle: h };
      try { await kvSet('saveDir.' + key, h); } catch { toast('保存先を覚えられませんでした（このページを開いている間だけ使えます）'); }
      syncSaveDirUI();
    });
    box.querySelector('.sd-clear').addEventListener('click', async () => {
      saveDirs[key] = null;
      try { if (desktop && desktop.fs) localStorage.removeItem(SAVE_DIR_PATH_KEY + key); else await kvSet('saveDir.' + key, null); } catch { /* 覚えられない環境 */ }
      syncSaveDirUI();
    });
    box.querySelector('.sd-path').addEventListener('change', async (e) => {
      const p = e.target.value.trim(), note = $(`[data-save-note="${key}"]`);
      if (p) {
        try {
          if (!(await desktop.fs.exists(await expandHome(p)))) { note.textContent = 'このフォルダが見つかりません: ' + p; note.classList.add('ng'); return; }
        } catch (err) { showPermissionHelp(err); note.textContent = explainDesktopError(err); note.classList.add('ng'); return; }
      }
      saveDirs[key] = p ? { path: p } : null;
      try { if (p) localStorage.setItem(SAVE_DIR_PATH_KEY + key, p); else localStorage.removeItem(SAVE_DIR_PATH_KEY + key); } catch { /* 覚えられない環境 */ }
      syncSaveDirUI();
    });
  }
  const SAVE_TYPES = {
    mp4: { description: 'MP4 動画', mime: 'video/mp4', startIn: 'videos' },
    webm: { description: 'WebM 動画', mime: 'video/webm', startIn: 'videos' },
    png: { description: 'PNG 画像', mime: 'image/png', startIn: 'pictures' },
    jpg: { description: 'JPEG 画像', mime: 'image/jpeg', startIn: 'pictures' },
    zip: { description: 'ZIP ファイル', mime: 'application/zip', startIn: 'pictures' }, // 絵コンテの出力（1211l から）
    otio: { description: 'OpenTimelineIO', mime: 'application/json', startIn: 'documents' }, // 編集結果の書き出し（1210zo から）
  };
  const isImageExt = (ext) => ext === 'png' || ext === 'jpg';
  // dirKey（'rec' / 'render'）を渡すと、環境設定で選んである保存先のフォルダを先に使う
  async function chooseSaveTarget(ext, name = exportName(ext), dirKey = '') {
    if (dirKey) { const t = await defaultDirTarget(dirKey, name); if (t) return t; }
    const ty = SAVE_TYPES[ext] || SAVE_TYPES.mp4;
    if (window.showSaveFilePicker && !(desktop && desktop.fs)) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: name, id: isImageExt(ext) ? 'checkeditor-frame' : ext === 'otio' ? 'motioncheck-otio' : ext === 'zip' ? 'motioncheck-board' : 'clipjoiner-export', startIn: ty.startIn,
          types: [{ description: ty.description, accept: { [ty.mime]: ext === 'jpg' ? ['.jpg', '.jpeg'] : ['.' + ext] } }],
        });
        return { kind: 'handle', handle, name: handle.name, label: handle.name };
      } catch (e) {
        if (e && e.name === 'AbortError') return null; // キャンセル
        // 別のサイトの枠の中（公開ページ）などでは使えない：次の方法へ
      }
    }
    if (desktop && desktop.fs) return chooseDesktopPath(name, ext === 'otio' || ext === 'zip' ? ext : isImageExt(ext));
    return { kind: 'download', name, label: name };
  }
  // デスクトップアプリ：保存先のパスを入れてもらう（前回のフォルダを覚えておく）
  async function chooseDesktopPath(name, image) {
    let dir = '';
    try { dir = localStorage.getItem(SAVE_DIR_KEY) || ''; } catch { /* 覚えられない環境 */ }
    if (!dir) dir = '~/Downloads';
    const d = $('#saveDialog'), inp = $('#savePath'), msg = $('#saveMsg'), ok = $('#saveOk');
    inp.value = joinPath(dir, name);
    msg.textContent = '';
    msg.classList.remove('ng');
    const okLabel = image ? 'ここに保存' : 'ここに保存して書き出す';
    const what = image === 'project' ? 'プロジェクト' : image === 'otio' ? 'OTIO のファイル' : image === 'zip' ? '絵コンテ（ZIP）' : '画像';
    ok.textContent = okLabel;
    $('#saveDialogText').textContent = image ? `${what}を保存する場所とファイル名です。` : '書き出した動画を保存する場所とファイル名です。書き出しが終わると、ここにそのまま保存します。';
    d.showModal();
    inp.focus();
    const st = inp.value.length - name.length;
    inp.setSelectionRange(st, st + name.lastIndexOf('.')); // ファイル名（拡張子の前まで）を選んでおく
    return new Promise((resolve) => {
      let confirmOverwrite = '';
      const finish = (v) => { ok.onclick = null; $('#saveCancel').onclick = null; d.onclose = null; inp.onkeydown = null; inp.oninput = null; if (d.open) d.close(); resolve(v); };
      const bad = (t) => { msg.textContent = t; msg.classList.add('ng'); };
      inp.oninput = () => { confirmOverwrite = ''; ok.textContent = okLabel; msg.textContent = ''; };
      inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); ok.click(); } };
      $('#saveCancel').onclick = () => finish(null);
      d.onclose = () => finish(null);
      ok.onclick = async () => {
        let p = inp.value.trim();
        if (!p) { bad('保存先を入力してください'); return; }
        if (!/\.[A-Za-z0-9]+$/.test(p)) p += name.slice(name.lastIndexOf('.'));
        const full = await expandHome(p);
        const cut = Math.max(full.lastIndexOf('/'), full.lastIndexOf('\\'));
        const folder = cut > 0 ? full.slice(0, cut) : '';
        try {
          if (folder && !(await desktop.fs.exists(folder))) { bad('このフォルダが見つかりません: ' + folder); return; }
          if (await desktop.fs.exists(full) && confirmOverwrite !== full) {
            confirmOverwrite = full;
            bad('同じ名前のファイルがあります。もう一度押すと上書きします。');
            ok.textContent = image ? '上書きして保存' : '上書きして書き出す';
            return;
          }
        } catch (e) { showPermissionHelp(e); bad(explainDesktopError(e)); return; }
        const shownDir = p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));
        try { if (shownDir) localStorage.setItem(SAVE_DIR_KEY, shownDir); } catch { /* 覚えられない環境 */ }
        finish({ kind: 'path', path: full, name: full.slice(cut + 1), label: full });
      };
    });
  }
  // 書き出した動画を、選んでおいた保存先に保存する
  async function saveToTarget(target, blob) {
    if (target.kind === 'dir') { // 選んである保存先のフォルダ：保存するときにファイルを作る（中止したときに、空のファイルを残さない）
      const w = await (await target.dir.getFileHandle(target.name, { create: true })).createWritable();
      await w.write(blob);
      await w.close();
      return true;
    }
    if (target.kind === 'handle') {
      const w = await target.handle.createWritable();
      await w.write(blob);
      await w.close();
      return true;
    }
    if (target.kind === 'path') {
      await desktop.fs.writeFile(target.path, new Uint8Array(await blob.arrayBuffer()));
      return true;
    }
    return download(blob, target.name);
  }

  // ====================================================================
  // フレームの保存・参考画
  // ====================================================================
  // いまの時刻（ファイル名用）：分-秒-フレーム
  function frameStamp() {
    const c = selectedClip();
    const t = state.mode === 'source' ? (c ? vTime(c.video) : 0) : state.progT;
    const fps = settings.fps;
    const f = Math.floor(t * fps + 1e-6);
    const s = Math.floor(f / fps), m = Math.floor(s / 60);
    return `${String(m).padStart(2, '0')}-${String(s % 60).padStart(2, '0')}-${String(f % fps).padStart(2, '0')}`;
  }
  // いまのフレームを、出力の大きさのキャンバスに描く（重ねて表示・鉛筆は入れない。'screen' は画面のまま）
  function renderFrame(what) {
    const W = screen.width, H = screen.height;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const O = window.ClipJoinerOverlay;
    if (what === 'screen') { g.drawImage(screen, 0, 0); return { canvas: cv, label: '画面' }; }
    if (state.mode === 'source') {
      const c = selectedClip();
      if (!c || !c.ready) return { error: 'クリップを選んでください' };
      if (c.snd) return { error: '音声ファイルには、絵がありません' };
      const f = frameImage(c.video);
      if (!f) return { error: '読み込み中です。少し待ってからもう一度お試しください' };
      if (!c.seq) { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
      const [kimg, kw, kh] = O.keyedImage(c, f[0], f[1], f[2], f[3]);
      if (c.key.on || pmOn(c)) g.clearRect(0, 0, W, H); // 色抜き・人物マスクのクリップは、透明を残す
      O.drawLayer(g, W, H, kimg, kw, kh, 0, settings.fit, !!c.flipH, !!c.flipV, null);
      return { canvas: cv, label: c.name.replace(/\.[^.]+$/, '').replace(/#+/g, '') };
    }
    const ids = what === 'all' ? stackOrder.filter((id) => trackById(id).visible) : [what];
    if (what === 'all') { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
    const tmp = document.createElement('canvas');
    for (const id of ids) {
      const tr = trackById(id);
      if (!tr.video || tr.idx < 0) {
        if (what !== 'all') return { error: `タイムライン ${id} は、いまの位置に映像がありません（非表示のときは、表示してから保存してください）` };
        continue;
      }
      const f = frameImage(tr.video);
      if (!f) return { error: '読み込み中です。少し待ってからもう一度お試しください' };
      const c = tr.video._clip;
      const st = clipStartOut(c);
      const tf = st == null ? null : tfForDraw(c, state.progT - st);
      const [kimg, kw, kh] = O.keyedImage(c, f[0], f[1], f[2], f[3]);
      O.compositeLayer(g, tmp, W, H, (gg) => O.drawLayer(gg, W, H, kimg, kw, kh, 0, settings.fit, !!c.flipH, !!c.flipV, tf), (what === 'all' ? tr.opacity : 1) * opNow(c), O.clipMask(c, tf, W, H));
    }
    return { canvas: cv, label: what === 'all' ? 'コンポジション' : what };
  }
  let lastPngSave = null; // 絵を最後に保存した先（「保存したフォルダを開く」用。このページを開いている間だけ）
  // 絵を、環境設定で選んだ形式（PNG / JPG）で保存する。base：拡張子を除いたファイル名
  //   JPG：透明を持てないので、透明な所は黒にする（このツールの背景と同じ）。画質は 92%
  const IMG_JPG_QUALITY = 0.92;
  const imgFormatLabel = () => (settings.imgFormat === 'jpg' ? 'JPG' : 'PNG');
  async function saveImageCanvas(canvas, base) {
    const jpg = settings.imgFormat === 'jpg', ext = jpg ? 'jpg' : 'png';
    const target = await chooseSaveTarget(ext, `${base}.${ext}`); // 保存ダイアログは押した直後に開く
    if (!target) return false;
    let src = canvas;
    if (jpg) {
      src = document.createElement('canvas');
      src.width = canvas.width; src.height = canvas.height;
      const g = src.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, src.width, src.height);
      g.drawImage(canvas, 0, 0);
    }
    const blob = await new Promise((res) => (jpg ? src.toBlob(res, 'image/jpeg', IMG_JPG_QUALITY) : src.toBlob(res, 'image/png')));
    if (!blob) { showMessage('絵を作れませんでした（絵が大きすぎる可能性があります）'); return false; }
    try {
      const ok = await saveToTarget(target, blob);
      if (ok !== false) { lastPngSave = target; toast(`保存しました: ${target.label}`); }
      return ok !== false;
    } catch (e) {
      if (target.kind === 'path') showPermissionHelp(e);
      showMessage('保存できませんでした: ' + (target.kind === 'path' ? explainDesktopError(e) : ((e && e.message) || e)));
      return false;
    }
  }
  async function saveCurrentFrame() {
    stop();
    const r = renderFrame($('#frameWhat').value);
    if (r.error) { showMessage(r.error); return; }
    return saveImageCanvas(r.canvas, `frame_${r.label}_${frameStamp()}`);
  }
  // 「記憶」で覚えた絵を、そのまま保存する（動画ビューに出ていた絵。小窓・鉛筆の書き込みも入る）
  async function saveMemImage() {
    if (!mem.canvas) { toast('まだ絵を記憶していません（「記憶」ボタン、または s キー）'); return false; }
    return saveImageCanvas(mem.canvas, `memory_${mem.where}_${mem.stamp}`);
  }
  /*
   * 「画像保存」のメニューのいちばん上：絵を保存したフォルダへ行く
   *   デスクトップアプリ：エクスプローラー（Finder）で、保存したファイルを選んだ状態で開く（まだ保存していなければ、前回のフォルダ）
   *   ブラウザ：ページからは、エクスプローラーを開くことも、保存した場所のパスを知ることもできない（ブラウザが、パスをページに渡さないため）。
   *     そこで、絵を保存しているフォルダのパスを 1 回だけ登録してもらい、押したらそのパスをコピーする（1210zb。エクスプローラーのアドレス欄に貼ると開ける）
   */
  async function openSavedFolder() {
    if (!(desktop && desktop.fs)) return copyImgDirPath();
    try {
      if (!desktop.shell) throw new Error('このアプリでは、フォルダを開けません');
      if (lastPngSave && lastPngSave.kind === 'path') { await desktop.shell.showItemInFolder(lastPngSave.path); return true; }
      let dir = '';
      try { dir = localStorage.getItem(SAVE_DIR_KEY) || ''; } catch { /* 覚えられない環境 */ }
      await desktop.shell.openPath(await expandHome(dir || '~/Downloads'));
      return true;
    } catch (e) { toast(explainDesktopError(e)); return false; }
  }
  // 貼られた文字を、フォルダのパスの形にする：前後の空白・引用符（Windows の「パスのコピー」は " " で囲む）を取る。絵のファイルのパスなら、フォルダにする
  function cleanDirPath(v) {
    let p = String(v || '').replace(/[\r\n]+/g, ' ').trim().replace(/^["'「『]+|["'」』]+$/g, '').trim();
    if (/[\\/][^\\/]+\.(png|jpe?g|webp)$/i.test(p)) p = p.replace(/[\\/][^\\/]+$/, '');
    if (p.length > 3) p = p.replace(/[\\/]+$/, ''); // 終わりの区切りは取る（「C:\」「/」は、そのまま）
    return p;
  }
  function setImgDirPath(v) {
    imgDirPath = cleanDirPath(v);
    try { if (imgDirPath) localStorage.setItem(IMG_DIR_KEY, imgDirPath); else localStorage.removeItem(IMG_DIR_KEY); } catch { /* 覚えられない環境 */ }
    syncImgDirUI();
    return imgDirPath;
  }
  function syncImgDirUI() {
    const app = !!(desktop && desktop.fs);
    const phone = !app && document.body.classList.contains('mobile'); // スマホ用の画面：フォルダのパスというものがないので、出さない
    const b = $('#openSavedBtn');
    b.hidden = phone;
    b.querySelector('.cm-icon').textContent = app ? '📂' : '📋';
    b.lastElementChild.textContent = app ? '保存したフォルダを開く…' : 'フォルダのパスをコピー';
    b.title = app ? '絵（フレーム・記憶した絵）を最後に保存したフォルダを、エクスプローラー（Finder）で開きます'
      : (imgDirPath ? `登録してあるフォルダのパスをコピーします：${imgDirPath}\nエクスプローラー（Finder）のアドレス欄に貼ると、絵を保存したフォルダを開けます。パスは、環境設定の「一般」で変えられます`
        : '絵を保存しているフォルダのパスをコピーします。はじめに 1 回だけ、フォルダのパスを登録します（ブラウザからは、エクスプローラーを開くことも、保存した場所を知ることもできないため）');
    $('#imgDirRow').hidden = app || phone; // デスクトップアプリでは、登録は要らない（エクスプローラーで開ける）
    if (document.activeElement !== $('#imgDirPath')) $('#imgDirPath').value = imgDirPath;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* 使えない環境：下の方法で */ }
    try {
      const ta = el('textarea', { style: 'position:fixed;left:-9999px;top:0', readonly: '' });
      ta.value = text;
      (document.querySelector('dialog[open]') || document.body).append(ta); // 開いているダイアログの外の物は、選べない
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }
  // フォルダのパスを入れてもらう（登録）。入れたパスを返す。やめたときは ''
  function askImgDirPath() {
    const d = $('#imgDirDialog'), inp = $('#imgDirInput'), msg = $('#imgDirMsg');
    inp.value = imgDirPath;
    msg.textContent = '';
    d.showModal();
    inp.focus(); inp.select();
    return new Promise((resolve) => {
      const finish = (v) => { $('#imgDirOk').onclick = null; $('#imgDirCancel').onclick = null; d.onclose = null; inp.onkeydown = null; if (d.open) d.close(); resolve(v); };
      $('#imgDirOk').onclick = () => {
        const p = cleanDirPath(inp.value);
        if (!p) { msg.textContent = 'フォルダのパスを入れてください'; inp.focus(); return; }
        finish(setImgDirPath(p));
      };
      inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#imgDirOk').click(); } };
      $('#imgDirCancel').onclick = () => finish('');
      d.onclose = () => finish('');
    });
  }
  async function copyImgDirPath() {
    const p = imgDirPath || await askImgDirPath(); // まだ登録していないときは、先に登録してもらう
    if (!p) return false;
    if (await copyText(p)) { toast(`フォルダのパスをコピーしました：${p}`, null, 4000); return true; }
    showMessage(`コピーできませんでした。下のパスを選んで、コピーしてください。\n\n${p}`);
    return false;
  }

  // 静止画のクリップ（参考画・空白）。1フレームの連番に「静止」を付けて長さを決める（タイムラインの右端ドラッグで伸縮できる）
  const STILL_FRAME = 0.001;
  function makeStillClip(file, dur, track, gap) {
    const seq = window.ImageSequence.makeSequence([file], gap ? '（空白）' : file.name, 1 / STILL_FRAME);
    const c = createClip(file, seq);
    Object.assign(c, { track: track.id, gap: !!gap, still: !gap, duration: STILL_FRAME, in: 0, out: STILL_FRAME, ready: true });
    setStillDuration(c, dur);
    c.video.addEventListener('loadedmetadata', () => {
      c.width = c.video.videoWidth;
      c.height = c.video.videoHeight;
      if (!gap) makeThumbs(c);
      refreshAll();
    }, { once: true });
    if (audioCtx) attachAudio(c);
    return c;
  }
  function setStillDuration(c, dur) { c.holdEnd = Math.max(0, dur); } // 静止画の長さ＝「静止」のフレーム数（再生区間は持たない）
  // 静止画の素材（左の一覧に入れるもの）。dur = タイムラインに置いたときの長さ。c._done：読み込めた・読み込めなかった が決まったら終わる
  function makeStillSource(file, dur) {
    const seq = window.ImageSequence.makeSequence([file], file.name, 1 / STILL_FRAME);
    const c = createClip(file, seq);
    Object.assign(c, { bin: true, track: null, still: true, duration: STILL_FRAME, in: 0, out: STILL_FRAME, muted: true });
    setStillDuration(c, dur);
    c._done = new Promise((resolve) => {
      c.video.addEventListener('loadedmetadata', () => {
        c.width = c.video.videoWidth;
        c.height = c.video.videoHeight;
        c.ready = c.width > 0 && c.height > 0;
        if (!c.ready) { c.failed = true; toast(`${c.name}: 読み込めませんでした`); }
        else makeThumbs(c);
        if (!selectedClip() || c.id === state.selectedId) selectClip(c.id);
        applyOutputSize();
        refreshAll();
        resolve();
      }, { once: true });
      c.video.addEventListener('error', () => {
        c.failed = true;
        toast(`${c.name}: このブラウザでは開けない画像です`);
        refreshAll();
        resolve();
      }, { once: true });
    });
    return c;
  }
  // すき間をうめる透明の画像（出力の大きさ）
  let blankPng = null;
  function blankNow() {
    const [W, H] = outputSize();
    if (blankPng && blankPng.w === W && blankPng.h === H) return blankPng.file;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const bin64 = atob(cv.toDataURL('image/png').split(',')[1]), u8 = Uint8Array.from(bin64, (x) => x.charCodeAt(0));
    blankPng = { w: W, h: H, file: new File([u8], 'blank.png', { type: 'image/png' }) };
    return blankPng.file;
  }
  async function blankFile() { return blankNow(); }
  // 参考画を置く時刻（ソース表示なら、そのソース位置が全体のどこか）
  function refStartTime() {
    if (state.mode === 'program') return state.progT;
    const c = selectedClip();
    if (!c || !c.ready) return state.progT;
    const srcT = vTime(c.video);
    const p = pieces.find((q) => q.clip === c && q.type === 'play' && srcT >= q.srcStart - EPS && srcT <= q.srcEnd + EPS);
    return p ? outTimeInPiece(p, srcT) : state.progT;
  }
  // 空白を置く（1210zk から）：編集中のトラックの、現在位置（白い線）に、何も映らない区間を置く
  //   ・トラックの終わりより後ろ：トラックの終わりから現在位置までを、空白にする（次に置くクリップが、現在位置から始まる）
  //   ・クリップの境目（トラックの終わりちょうど・何もないトラックの先頭も）：そこに GAP_SEC 秒の空白を入れる（後ろのクリップは、その分だけ後ろへ）
  //   ・クリップの途中：そこで切って、間に GAP_SEC 秒の空白を入れる（切れないところでは、入れない）
  //   ・空白の上：新しくは置かない（その空白を選ぶ。長さは、右端のドラッグか、プロパティで）
  //   ・すぐ前が空白のとき：空白を 2 つ並べずに、前の空白を延ばす
  const GAP_SEC = 1;
  const GAP_HINT = '長さは、右端のドラッグか、プロパティの「空白の長さ」で変えられます';
  async function cmdAddGap(anchor) {
    if (blockedWhileRec()) return null;
    stop();
    const blank = await blankFile();
    buildPieces();
    const fps = settings.fps;
    const T = snapOut(refStartTime());
    if (state.mode !== 'program') { setMode('program'); seekProgram(T); buildPieces(); }
    const tr = activeTrack(), list = tr.clips;
    const k = Math.round(T * fps);
    const D = Math.max(1, Math.round(GAP_SEC * fps)) / fps;
    const pick = (c) => { state.selAudio = null; state.selectedId = c.id; state.selectedKeyId = null; state.selectedSeg = 0; };
    let g, msg;
    const q = tr.pieces.find((p) => k >= p.f0 && k < p.f0 + p.frames);
    if (k >= tr.frames || !q) {
      // トラックの終わり、またはそれより後ろ
      const far = k > tr.frames, len = far ? (k - tr.frames) / fps : D;
      const last = list[list.length - 1];
      commit();
      if (last && last.gap) {
        g = last;
        setStillDuration(g, clipOutDuration(g) + len);
        msg = far ? '前の空白を、現在位置まで延ばしました' : `前の空白を、${toFrames(len)} フレーム延ばしました`;
      } else {
        g = makeStillClip(blank, len, tr, true);
        list.push(g);
        msg = far ? 'トラックの終わりから現在位置までを、空白にしました' : '現在位置に、空白を入れました';
      }
    } else {
      const c = q.clip;
      if (c.gap) { pick(c); refreshAll(); toast(`ここは、すでに空白です（${GAP_HINT}）`, anchor); return c; }
      const first = tr.pieces.find((p) => p.clip === c);
      if (k <= first.f0) {
        const prev = list[list.indexOf(c) - 1];
        commit();
        if (prev && prev.gap) {
          g = prev;
          setStillDuration(g, clipOutDuration(g) + D);
          msg = `前の空白を、${toFrames(D)} フレーム延ばしました`;
        } else {
          g = makeStillClip(blank, D, tr, true);
          list.splice(list.indexOf(c), 0, g);
          msg = '現在位置に、空白を入れました';
        }
      } else {
        // クリップの途中：そこで切って、間に入れる
        if (c.still) { toast('静止画の途中には、空白を入れられません。静止画の先頭（クリップの境目）へ移動してから、押してください', anchor); return null; }
        const plan = splitPlan(tr, T);
        if (plan.err) { toast(`クリップの途中に空白を入れるには、そこで切る必要があります。\n${SPLIT_ERR[plan.err]}`, anchor); return null; }
        const r = cmdSplit(c, anchor); // 元に戻す（Ctrl+Z）は、切る前まで 1 回で戻る
        if (!r) return null;
        g = makeStillClip(blank, D, tr, true);
        list.splice(list.indexOf(r), 0, g);
        msg = 'クリップを切って、間に空白を入れました';
      }
    }
    pick(g);
    for (const c of list) updateClipGain(c);
    refreshAll();
    seekProgram(T);
    toast(`タイムライン ${tr.id}：${msg}（空白は ${clipOutFrames(g)} フレーム。${GAP_HINT}）`, anchor);
    return g;
  }
  // 長さの初期値：いまのカット（参考画を置くタイムライン以外で、いまの位置に映っているクリップ）の終わりまで
  function refDefaultDuration(T, targetId) {
    buildPieces();
    const order = [activeTid, ...stackOrder.slice().reverse()];
    for (const id of order) {
      if (id === targetId) continue;
      const tr = trackById(id);
      const i = trackPieceAt(tr, T);
      if (i < 0) continue;
      const c = tr.pieces[i].clip;
      if (c.gap || c.still) continue;
      const end = clipStartOut(c) + clipOutDuration(c);
      if (end - T > 0.5 / settings.fps) return { d: end - T, note: `（${c.name} の終わりまで）` };
    }
    return { d: 2, note: '' };
  }
  function openPlaceRef() {
    if (blockedWhileRec()) return;
    stop();
    const T = snapOut(refStartTime());
    const d = $('#refDialog');
    const fps = settings.fps;
    $('#refFile').value = '';
    $('#refMsg').textContent = '';
    $('#refStart').textContent = `コンポジションの ${Math.round(T * fps) + 1} フレーム目（${fmt(T)}。いまの位置）`;
    const sel = $('#refTrack');
    const upd = () => { const r = refDefaultDuration(T, sel.value); $('#refDur').value = Math.max(1, Math.round(r.d * fps)); $('#refDurNote').textContent = r.note; };
    sel.onchange = upd;
    upd();
    d.showModal();
    $('#refCancel').onclick = () => d.close();
    $('#refOk').onclick = async () => {
      const file = $('#refFile').files[0];
      const N = Math.round(parseFloat($('#refDur').value));
      if (!file) { $('#refMsg').textContent = '絵を選んでください'; return; }
      if (!isFinite(N) || N < 1) { $('#refMsg').textContent = '長さ（フレーム数）を正しく入れてください'; return; }
      const D = N / fps;
      d.close();
      await placeReference(file, sel.value, T, D, $('#refHalf').checked);
    };
  }
  // 参考画を、タイムラインの時刻 T に置く
  //   ・タイムラインがそこまで届いていなければ、空白でうめてから置く
  //   ・空白の途中なら、空白を2つに分けて間に置く
  //   ・ほかのクリップの途中なら、そのクリップのあとに置く
  //   ・置いた直後が空白なら、その空白を置いた長さだけ縮める（後ろのクリップの時刻を変えないため）
  //   opt.overStill（MotionCheck 3D から届いた絵）：前に置いた参考画の途中なら、そこで前の参考画を切って置く。同じ位置なら、置き換える
  //   opt.quiet：コンポジション表示への切り替えと、置いたことのお知らせを、呼んだ側にまかせる
  async function placeReference(file, trackId, T, D, half, memo, opt = {}) {
    T = snapOut(T); D = Math.max(1, toFrames(D)) / settings.fps; // 位置も長さもフレーム単位
    const tr = trackById(trackId);
    const blank = await blankFile();
    buildPieces();
    commit();
    const list = tr.clips;
    let acc = 0, at = null, note = '', keepLen = false;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const d = clipOutDuration(c);
      if (T < acc + d - EPS) {
        if (T <= acc + EPS) {
          at = i;
          if (opt.overStill && c.still) { D = d; list.splice(i, 1); keepLen = true; note = '（前の参考画と置き換えました）'; }
        } else if (opt.overStill && c.still) {
          D = acc + d - T;
          setStillDuration(c, T - acc);
          at = i + 1; keepLen = true;
        } else if (c.gap) {
          const after = acc + d - T;
          setStillDuration(c, T - acc);
          list.splice(i + 1, 0, makeStillClip(blank, after, tr, true));
          at = i + 1;
        } else {
          at = i + 1;
          note = `（${c.name} の途中だったため、そのあと ${fmt(acc + d)} に置きました）`;
        }
        break;
      }
      acc += d;
    }
    if (at === null) {
      if (T - acc > 1e-3) list.push(makeStillClip(blank, T - acc, tr, true));
      at = list.length;
    }
    const s = makeStillClip(file, D, tr, false);
    if (memo) s.memo = memo; // レイアウトカメラの指示文など
    list.splice(at, 0, s);
    const next = list[at + 1];
    if (!keepLen && next && next.gap) {
      const nd = clipOutDuration(next) - D;
      if (nd > 1e-3) setStillDuration(next, nd); else list.splice(at + 1, 1);
    }
    tr.visible = true;
    if (half) tr.opacity = 0.5;
    for (const c of tr.clips) updateClipGain(c);
    refreshAll();
    if (state.mode !== 'program') setMode('program');
    seekProgram(T);
    if (!opt.quiet) toast(`参考画をタイムライン ${trackId} に置きました${note}`);
    return { T, D, note };
  }

  // ====================================================================
  // レイアウトカメラ（layout-camera.html を画面いっぱいに重ねて開く）
  //   いまのフレームを渡し、修正案は placeReference でタイムラインに戻ってくる
  // ====================================================================
  let lcFrame = null;
  function openLayoutCamera() {
    if (blockedWhileRec()) return;
    stop();
    const what = $('#frameWhat').value === 'screen' ? 'all' : $('#frameWhat').value;
    const r = renderFrame(what);
    if (r.error) { showMessage(r.error); return; }
    const T = snapOut(refStartTime());
    const [outW, outH] = outputSize();
    const track = 'C';
    const info = {
      time: T, timeText: `${Math.round(T * settings.fps) + 1} フレーム目・${fmt(T)}`, fps: settings.fps, outW, outH, label: r.label, stamp: frameStamp(), track,
      duration: refDefaultDuration(T, track).d,
    };
    const ov = $('#lcOverlay');
    ov.hidden = false;
    const send = () => { try { lcFrame.contentWindow.LayoutCamera.open(r.canvas, info); } catch (e) { console.error(e); } };
    if (!lcFrame) {
      lcFrame = el('iframe', { src: 'layout-camera.html', title: 'レイアウトカメラ', allow: 'clipboard-write' });
      ov.append(lcFrame);
      lcFrame.addEventListener('load', () => {
        const w = lcFrame.contentWindow;
        if (w.LayoutCamera) send(); else w.addEventListener('layoutcamera-ready', send, { once: true });
      }, { once: true });
    } else send();
    lcFrame.focus();
  }
  function closeLayoutCamera() {
    $('#lcOverlay').hidden = true;
    stage.focus && document.activeElement && document.activeElement.blur && document.activeElement.blur();
  }
  // ====================================================================
  // 画像編集（image-editor.html を画面いっぱいに重ねて開く。1211x から）
  //   いまのフレームを渡し、直した絵は placeReference で、同じ位置に静止画として戻ってくる（memo は「画像編集」で始まる。
  //   もう一度開いて置くと、前に置いた静止画と入れ替わる）。元の映像は変えない
  // ====================================================================
  let ieFrame = null;
  function openImageEditor() {
    if (blockedWhileRec()) return;
    stop();
    const r = renderFrame($('#frameWhat').value === 'screen' ? 'all' : $('#frameWhat').value);
    if (r.error) { showMessage(r.error); return; }
    const T = snapOut(refStartTime());
    const info = { time: T, timeText: `${Math.round(T * settings.fps) + 1} フレーム目・${fmt(T)}`, fps: settings.fps, label: r.label, stamp: frameStamp() };
    const ov = $('#ieOverlay');
    ov.hidden = false;
    const send = () => {
      try { ieFrame.contentWindow.ImageEditor.open(r.canvas, info); } catch (e) {
        console.error(e);
        closeImageEditor();
        ieFrame.remove(); ieFrame = null; // もう一度押したときに、開き直せるように
        showMessage(location.protocol === 'file:' ? '画像編集は、index.html をファイルとして直接開いているときは使えません。公開サイトで開いてください。'
          : '画像編集を開けませんでした。もう一度押しても開けないときは、ページを読み込み直してください。');
      }
    };
    if (!ieFrame) {
      ieFrame = el('iframe', { src: 'image-editor.html', title: '画像編集' });
      ov.append(ieFrame);
      ieFrame.addEventListener('load', send, { once: true }); // 読み込みが終わった時点で、中の ImageEditor はできている
    } else send();
    if (!ieFrame) return;
    ieFrame.focus();
  }
  function closeImageEditor() {
    $('#ieOverlay').hidden = true;
    stage.focus && document.activeElement && document.activeElement.blur && document.activeElement.blur();
  }
  // 直した絵を、まだタイムラインに置いていないか（ページを閉じる前に確かめる）
  const imageEditorPending = () => { try { return !$('#ieOverlay').hidden && !!ieFrame && ieFrame.contentWindow.ImageEditor.pending(); } catch { return false; } };
  // 画面いっぱいに重ねて開いているもの（レイアウトカメラ・画像編集・字幕エディタ・人物マスク）があるか。あるときは、本体のキーの操作と貼り付けを止める
  const overlayOpen = () => ['#lcOverlay', '#ieOverlay', '#subOverlay', '#pmOverlay'].some((q) => !$(q).hidden);
  // ====================================================================
  // 字幕エディタ（subtitle.html を画面いっぱいに重ねて開く）
  //   選んでいるクリップ、または いまの編集結果（いったん書き出して）を渡す。
  //   字幕入りの動画は addSubtitledVideo でクリップとして戻ってくる
  // ====================================================================
  let subFrame = null, subCtx = null;
  const SUB_SAVE_KEY = 'checkEditor.subSaveFirst';
  async function openSubtitleEditor() {
    if (blockedWhileRec()) return;
    if (state.exporting) { toast('書き出し中です。終わってから開いてください'); return; }
    stop();
    let file = null, from = '', subs = [];
    const asSubs = $('#subTexts').checked; // テキスト（文字のレイヤー）を、字幕として渡す
    const what = $('#subWhat').value;
    // 「先に、プロジェクトを保存する」：保存できたときだけ、開く（保存するものがないときは、そのまま開く）
    if ($('#subSaveFirst').checked && (everyClip().some((c) => c.ready) || texts.length)) {
      if (!(await saveProject())) { toast('プロジェクトを保存しなかったので、字幕エディタは開いていません', null, 4000); return; } // ※ 保存先を選ぶ画面を出すことがある。この前に await を入れないこと
      // ファイルを選ぶ画面は、押した直後にしか出せない。保存に時間がかかったあとは、ボタンをもう一度押してもらう
      if (what === 'file' && !(navigator.userActivation && navigator.userActivation.isActive)) {
        if (!(await askDialog('プロジェクトを保存しました。\n続けて、字幕をつける動画ファイルを選びます。', '動画ファイルを選ぶ'))) return;
      }
    }
    let srcClip = null;
    if (what === 'file') {
      file = await pickSubtitleSource(); // ※ ファイルを選ぶ画面は、押した直後にしか出せない。この前に await を入れないこと
      if (!file) return; // 選ばなかった
      from = `ファイル「${file.name}」`;
      if (asSubs) subs = textsAsCues('file');
    } else if (what === 'all') {
      if (asSubs) subs = textsAsCues('all');
      file = await renderProgramFile(subs.length > 0); // 字幕として渡すときは、動画には文字を入れない（二重にならないように）
      if (!file) return;
      from = '編集結果（コンポジション）';
    } else {
      const c = state.mode === 'source' ? selectedClip() : ((pieces[state.pieceIdx] || {}).clip || selectedClip());
      if (!c) { toast('字幕をつけるクリップを選んでください'); return; }
      if (c.seq) { showMessage((isComp(c) ? 'プロジェクトの素材は、そのままでは、字幕エディタで開けません（プロパティの「動画に変換する」を押すと、開けます）。' : isMovSeq(c) ? 'アルファ付きの QuickTime は、字幕エディタでは開けません。' : 'PNG 連番・静止画には音声がないため、字幕エディタでは開けません。') + '「コンポジション（いまの編集結果）」を選ぶと、音声つきの編集結果ごと開けます。'); return; }
      file = c.file;
      from = `クリップ「${c.name}」`;
      srcClip = c;
      if (asSubs) subs = textsAsCues('clip', c);
    }
    subCtx = { what, clip: srcClip }; // 字幕が戻ってきたとき（receiveSubtitles）に、時刻を直すのに使う
    const ov = $('#subOverlay');
    ov.hidden = false;
    // texts：字幕として渡す文字。textsAuto：字幕がまだないとき、開いたらそのまま読み込む（選んだファイルは、いまの編集結果とは限らないので、ボタンで読み込んでもらう）
    const send = () => { try { subFrame.contentWindow.SubtitleEditor.open({ file, from, texts: subs, textsAuto: what !== 'file' }); } catch (e) { console.error(e); } };
    if (!subFrame) {
      subFrame = el('iframe', { src: 'subtitle.html', title: '字幕エディタ', allow: 'clipboard-write' });
      ov.append(subFrame);
      subFrame.addEventListener('load', () => {
        const w = subFrame.contentWindow;
        if (w.SubtitleEditor) send(); else w.addEventListener('subtitleeditor-ready', send, { once: true });
      }, { once: true });
    } else send();
    subFrame.focus();
  }
  // テキスト（文字のレイヤー）を、字幕エディタの字幕の形（{ start, end, text, pos }。秒）にする
  //   how = 'all'：完成動画の時刻のまま（終わりは、完成動画の長さまで） / 'file'：完成動画の時刻のまま
  //         'clip'：そのクリップの元の動画の時刻に直す（そのクリップを、ふつうに再生している区間に重なる分だけ。静止・逆再生の区間は除く）
  //   位置は、画面の上半分にあれば「上」、それ以外は「下」（字幕エディタの位置は、この 2 つ）。大きさ・色・帯は、字幕エディタの見た目の設定になる
  function textsAsCues(how, clip) {
    buildPieces();
    const half = 0.5 / settings.fps, out = [];
    const list = texts.filter((x) => String(x.text || '').trim()).slice().sort((a, b) => a.t0 - b.t0);
    const cue = (start, end, x) => ({ start, end, text: String(x.text).trim(), pos: x.y < 0.5 ? 'top' : '' });
    if (how !== 'clip') {
      const end = how === 'all' ? playEnd() : Infinity;
      for (const x of list) { const b = Math.min(end, x.t0 + x.dur); if (b - x.t0 > half) out.push(cue(x.t0, b, x)); }
      return out;
    }
    const ps = tracks.flatMap((tr) => tr.pieces).filter((p) => p.clip === clip && p.type === 'play' && !p.rev).sort((a, b) => a.outStart - b.outStart);
    for (const x of list) {
      const segs = [];
      for (const p of ps) {
        const a = Math.max(x.t0, p.outStart), b = Math.min(x.t0 + x.dur, p.outStart + p.outDur);
        if (b - a <= half) continue;
        const s0 = p.srcStart + (a - p.outStart) * p.speed, s1 = Math.min(p.srcEnd, p.srcStart + (b - p.outStart) * p.speed);
        const last = segs[segs.length - 1];
        if (last && Math.abs(last.end - s0) < 3 * half) last.end = s1; // つながっている区間（速さの切り替わりなど）は、1 つの字幕にする
        else if (s1 - s0 > 1e-3) segs.push(cue(s0, s1, x));
      }
      out.push(...segs);
    }
    return out.sort((a, b) => a.start - b.start || a.end - b.end);
  }
  // 字幕をつける動画ファイルを選んでもらう（ふつうは checkEditor で書き出した動画）。選ばなかったときは null
  //   Chrome / Edge：ファイルを開く画面（書き出しの保存先と同じ id なので、最後に書き出したフォルダから始まる）
  //   それ以外（枠の中・デスクトップアプリ・ほかのブラウザ）：ふつうのファイル選択
  async function pickSubtitleSource() {
    if (window.showOpenFilePicker && window.self === window.top && !(desktop && desktop.fs)) {
      try {
        const [handle] = await window.showOpenFilePicker({
          id: 'clipjoiner-export', startIn: 'videos', multiple: false,
          types: [{ description: '動画', accept: { 'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv'] } }],
        });
        return await handle.getFile();
      } catch (e) {
        if (e && e.name === 'AbortError') return null; // キャンセル
        console.warn(e); // 使えない環境：下のふつうのファイル選択で（押した直後でないと出ないことがある）
      }
    }
    const inp = $('#subFileInput');
    inp.value = '';
    return new Promise((resolve) => {
      const done = (f) => { inp.onchange = null; inp.oncancel = null; resolve(f); };
      inp.onchange = () => done(inp.files[0] || null);
      inp.oncancel = () => done(null);
      inp.click();
    });
  }
  function closeSubtitleEditor() {
    try { subFrame && subFrame.contentWindow.SubtitleEditor && subFrame.contentWindow.SubtitleEditor.stop(); } catch { /* */ }
    $('#subOverlay').hidden = true;
    document.activeElement && document.activeElement.blur && document.activeElement.blur();
  }
  // 字幕 1 つ分の文字を、画面の幅に収まるように折り返す（テキストは、自動では折り返さないため）
  function wrapForText(text, size) {
    const [W, H] = outputSize();
    const px = Math.max(4, (size / 100) * H), maxW = W * 0.9 - px * 0.9;
    const g = textMeasure;
    g.font = `700 ${px}px ${TEXT_FONT}`;
    const out = [];
    for (const para of String(text).split('\n')) {
      let cur = '';
      for (const tk of para.match(/[A-Za-z0-9'’\-]+\s*|[\s\S]/g) || []) { // 英数字の単語は、途中で切らない
        const tooWide = cur && g.measureText((cur + tk).trimEnd()).width > maxW;
        if (tooWide && !/^[、。，．,.!?！？）」』】〕ー〜…\s]/.test(tk)) { out.push(cur.trimEnd()); cur = tk.trimStart(); } // 句読点などは、行の頭に置かない
        else cur += tk;
      }
      if (cur.trim()) out.push(cur.trimEnd());
    }
    return out.join('\n');
  }
  /*
   * 字幕エディタから：字幕（と、読み上げの声）を、テキストとして受け取る
   *   d = { cues: [{ start, end, text, pos（'top' | 'middle' | 'bottom'）, voice: { sr, pcm: Float32Array（モノラル） } | null }],
   *         mode: 'replace'（字幕として渡せるテキストを、入れ替える） | 'add'（いまのテキストは残して、足す）,
   *         style: { size, color, box }（字幕エディタの見た目。新しく置く文字に使う）, gain, duck（声の大きさ・読み上げ中の元の音。1 = 100%） }
   *   時刻は、開いたときに渡したもの（subCtx）に合わせて直す：
   *     コンポジション・動画ファイル：そのまま、完成動画の時刻。選んでいるクリップ：元の動画の時刻 → そのクリップを再生している区間の時刻
   *   返り値：{ ok, msg, added, voices, skipped, removed }
   */
  function receiveSubtitles(d) {
    if (state.exporting) return { ok: false, msg: '録画・書き出しの最中は、受け取れません。終わってから、もう一度送ってください' };
    buildPieces();
    if (!totalDur) return { ok: false, msg: '先に、MotionCheck Video に動画を追加してください（テキストは、動画のある時間にだけ置けます）' };
    const ctx = subCtx || { what: 'file', clip: null };
    const fps = settings.fps, N = Math.max(1, Math.round(totalDur * fps)), half = 0.5 / fps;
    const cues = (Array.isArray(d && d.cues) ? d.cues : [])
      .map((c) => ({ start: +c.start, end: +c.end, text: String(c.text || '').trim(), pos: c.pos === 'top' || c.pos === 'middle' ? c.pos : 'bottom', voice: c.voice && c.voice.pcm && c.voice.pcm.length ? c.voice : null }))
      .filter((c) => (c.text || c.voice) && isFinite(c.start) && isFinite(c.end) && c.start >= 0 && c.end > c.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    if (!cues.length) return { ok: false, msg: '送る字幕がありません' };
    let ps = null;
    if (ctx.what === 'clip') {
      if (!ctx.clip || !allClips().includes(ctx.clip)) return { ok: false, msg: '字幕エディタに渡したクリップが、もうありません。字幕は SRT で保存して、開き直してください' };
      ps = tracks.flatMap((tr) => tr.pieces).filter((p) => p.clip === ctx.clip && p.type === 'play' && !p.rev).sort((a, b) => a.outStart - b.outStart);
    }
    // 完成動画の時刻に直す（1 つの字幕が、とびとびの区間に分かれることがある。声は、最初の区間に付ける）
    const placed = [];
    let skipped = 0;
    for (const c of cues) {
      const segs = [];
      if (ps) {
        for (const p of ps) {
          const a = Math.max(c.start, p.srcStart), b = Math.min(c.end, p.srcEnd);
          if (b - a <= half * p.speed) continue;
          const t0 = p.outStart + (a - p.srcStart) / p.speed, t1 = p.outStart + (b - p.srcStart) / p.speed;
          const last = segs[segs.length - 1];
          if (last && Math.abs(last.t1 - t0) < 3 * half) last.t1 = t1; else segs.push({ t0, t1 });
        }
      } else if (c.start < totalDur - half) segs.push({ t0: c.start, t1: Math.min(c.end, totalDur) });
      if (!segs.length) { skipped++; continue; }
      segs.forEach((sg, i) => placed.push({ ...sg, c, first: i === 0 }));
    }
    if (!placed.length) return { ok: false, msg: ctx.what === 'clip' ? '字幕が、このクリップの使っている範囲に入っていません' : '字幕が、完成動画の長さの中に入っていません' };
    // 入れ替える相手：字幕として渡せるテキスト（文字の入っているもの。クリップのときは、そのクリップに重なるもの）
    const replace = d.mode !== 'add';
    const old = !replace ? [] : texts.filter((x) => String(x.text || '').trim() && (!ps || ps.some((p) => Math.min(x.t0 + x.dur, p.outStart + p.outDur) - Math.max(x.t0, p.outStart) > half)));
    const st = d.style || {};
    const size0 = isFinite(st.size) ? clamp(+st.size, 1, 40) : textStyle.size;
    const color0 = /^#[0-9a-f]{6}$/i.test(st.color || '') ? st.color : textStyle.color;
    const withVoice = placed.some((v) => v.first && v.c.voice);
    stop();
    commit();
    texts = texts.filter((x) => !old.includes(x));
    let voices = 0;
    for (const v of placed) {
      const f0 = clamp(Math.round(v.t0 * fps), 0, N - 1), len = clamp(Math.round(v.t1 * fps) - f0, 1, N - f0);
      const top = v.c.pos === 'top';
      // 前の見た目を引きつぐ：時間がいちばん重なる、前のテキスト（上下が同じなら、位置も）
      let base = null, best = 0;
      for (const o of old) {
        const ov = Math.min(o.t0 + o.dur, v.t1) - Math.max(o.t0, v.t0);
        if (ov > best) { best = ov; base = o; }
      }
      const size = base ? base.size : size0;
      const text = wrapForText(v.c.text, size);
      const h = (text.split('\n').length * size * 1.3) / 100; // 文字のかたまりの高さ（画面の高さ = 1）
      const x = {
        id: uid(), text, t0: f0 / fps, dur: len / fps,
        x: base ? base.x : 0.5,
        y: base && (base.y < 0.5) === top && v.c.pos !== 'middle' ? base.y : clamp(top ? 0.07 + h / 2 : v.c.pos === 'middle' ? 0.5 : 0.93 - h / 2, 0.03, 0.97),
        size, color: base ? base.color : color0, bg: base ? base.bg : !!st.box,
      };
      if (v.first && v.c.voice) {
        try { const id = sayPut(v.c.voice.sr, v.c.voice.pcm); x.say = { id, dur: sayBufs.get(id).buf.duration }; voices++; } catch (e) { console.warn(e); }
      } else if (v.first && !withVoice && base && base.say && sayBufs.has(base.say.id) && String(base.text).replace(/\s+/g, '') === v.c.text.replace(/\s+/g, '')) {
        x.say = base.say; // 声を送らなかったとき：文が変わっていなければ、前の声をそのまま使う
        const k = old.indexOf(base); if (k >= 0) old.splice(k, 1); // 同じ声を、2 つの文字に付けない
      }
      if (x.text || x.say) texts.push(x);
    }
    if (voices) {
      sayOpt.on = true;
      if (isFinite(d.gain)) sayOpt.gain = clamp(+d.gain, 0, 2);
      if (isFinite(d.duck)) sayOpt.duck = clamp(+d.duck, 0, 1);
    }
    textTool.visible = true;
    textTool.selId = null;
    textTool.ver++;
    closeSubtitleEditor();
    if (state.mode !== 'program') setMode('program');
    renderTextPanel(true);
    renderProgramTimeline();
    const added = placed.length;
    toast(`字幕 ${added} 件を、テキストとして受け取りました` + (voices ? `（読み上げの声 ${voices} 件）` : '') + (old.length && replace ? '。前のテキストは、入れ替えました' : '')
      + (skipped ? `。動画の範囲の外の ${skipped} 件は、入れていません` : '') + '（Ctrl+Z で戻せます）', null, 6000);
    return { ok: true, added, voices, skipped, removed: replace ? old.length : 0 };
  }
  // 字幕エディタから：字幕入りの動画を、編集中のトラックの最後にクリップとして追加する
  function addSubtitledVideo(file) {
    closeSubtitleEditor();
    addFiles([file], true); // 素材の一覧と、編集中のトラックの最後の、両方に入れる
    toast(`字幕入りの動画「${file.name}」を、ソースと、タイムライン ${activeTid} の最後に追加しました`);
  }
  // 録画・レンダリングの間：上の 2 つのボタンを押せなくして、出力の設定を変えられないようにする
  const offlineOk = !!(window.ClipJoinerOffline && window.ClipJoinerOffline.supported());
  function setExportBusy(busy) {
    $('#recBtn').disabled = busy;
    $('#renderBtn').disabled = busy || !offlineOk;
    document.body.classList.toggle('export-busy', busy);
  }
  // レンダリング中の知らせ（動画ビューの上）：画面にフィット中は上のバーが見えないので、進み具合をここにも出す（録画では出さない）
  function renderVeil(on, ratio = 0, text = '', title = 'レンダリング中') {
    $('#renderVeil').classList.toggle('on', !!on);
    if (!on) return;
    $('#renderVeilTitle').textContent = title;
    $('#renderVeilCancel').title = title === 'レンダリング中' ? 'レンダリングをやめます（保存しません）' : title === BOARD_TITLE ? '絵コンテの出力をやめます' : title === NEST_TITLE ? 'プロジェクトの読み込みをやめます' : 'キャッシュの作成をやめます';
    const r = clamp(ratio, 0, 1);
    $('#renderVeilBar').style.width = (r * 100).toFixed(1) + '%';
    $('#renderVeilPct').textContent = Math.floor(r * 100) + '%';
    $('#renderVeilText').textContent = text;
  }
  // 結果のパネル（保存したファイル・確認用の再生）を閉じる
  function clearExportResult() {
    const box = $('#exportResult');
    const v = box.querySelector('video');
    if (v && v.src.startsWith('blob:')) { v.pause(); URL.revokeObjectURL(v.src); }
    box.innerHTML = '';
    showResultPanel(false);
    $('#exportDone').hidden = true;
  }
  // 終わったあとの知らせ（パソコン用の画面は、上のバーの下の左上。スマホ用の画面は、上のバーの中）。詳しい結果のパネルは、「結果を見る」で開く
  const resultMove = makeMovable($('#exportResultBox'), $('#exportResultBox .er-head'), () => !$('#exportResultBox').hidden);
  function showResultPanel(open) {
    if (open) { // パソコン用の画面：終わったあとの知らせのすぐ下に出す（上のバーが 2 段のときも、重ならない）
      const d = $('#exportDone').getBoundingClientRect();
      if (d.height) $('#exportResultBox').style.setProperty('--er-top', Math.round(d.bottom + 6) + 'px');
    }
    $('#exportResultBox').hidden = !open;
    if (open) resultMove.keep(); // 動かしたあとで画面の大きさが変わっていても、つかめる所に出す
    $('#exportDoneShow').setAttribute('aria-expanded', String(open));
    $('#exportDoneShow').textContent = open ? '結果を閉じる' : '結果を見る';
  }
  function setExportDone(text, ng = false) {
    const t = $('#exportDoneText');
    t.textContent = text;
    t.title = text;
    t.classList.toggle('ng', ng);
    $('#exportDone').hidden = false;
  }
  $('#exportResultClose').addEventListener('click', () => showResultPanel(false));
  $('#exportDoneShow').addEventListener('click', () => showResultPanel($('#exportResultBox').hidden));
  $('#exportDoneClose').addEventListener('click', clearExportResult);
  // いまの編集結果を、保存せずに 1 本の動画ファイルにする（進み具合は、録画・レンダリングと同じ場所に出す）
  async function renderProgramFile(noTexts = false) {
    buildPieces();
    if (!anyPieces()) { toast('クリップがありません'); return null; }
    if (!window.ClipJoinerOffline || !window.ClipJoinerOffline.supported()) { showMessage('このブラウザでは編集結果を書き出せないため、字幕エディタに渡せません。クリップを選んで開いてください。'); return null; }
    stop();
    applyOutputSize();
    const [W, H] = outputSize();
    const controller = new AbortController();
    setSrcWide(false);
    state.exporting = { offline: true, controller, running: false };
    $('#exportProgress').classList.remove('hidden');
    clearExportResult();
    setExportBusy(true);
    $('#subtitleBtn').disabled = true;
    $('#exportBar').style.width = '0%';
    $('#exportStatus').textContent = '字幕エディタに渡すため、編集結果を書き出しています…';
    renderVeil(true, 0, '字幕エディタに渡すため、編集結果を書き出しています…');
    try {
      const res = await window.ClipJoinerOffline.render(programJob(W, H, { noTexts }), ({ ratio, text }) => {
        $('#exportBar').style.width = (clamp(ratio, 0, 1) * 100).toFixed(1) + '%';
        $('#exportStatus').textContent = '字幕エディタに渡す動画を作っています… ' + text;
        renderVeil(true, ratio, '字幕エディタに渡す動画を作っています… ' + text);
      }, controller.signal);
      return new File([res.blob], `MotionCheckVideo_${frameStamp()}.mp4`, { type: 'video/mp4' });
    } catch (e) {
      if (e && e.name === 'AbortError') toast('中止しました');
      else { console.error(e); showMessage('編集結果を書き出せませんでした: ' + ((e && e.message) || e)); }
      return null;
    } finally {
      state.exporting = null;
      setExportBusy(false);
      $('#subtitleBtn').disabled = false;
      $('#exportProgress').classList.add('hidden');
      renderVeil(false);
    }
  }

  // レイアウトカメラから：画像を、保存先を聞いて保存する
  async function saveBlobAs(blob, name) {
    const target = await chooseSaveTarget('png', name);
    if (!target) return false;
    try { return (await saveToTarget(target, blob)) !== false; }
    catch (e) { if (target.kind === 'path') showPermissionHelp(e); throw new Error(target.kind === 'path' ? explainDesktopError(e) : ((e && e.message) || e)); }
  }

  // 書き出しのジョブ（いまの編集結果そのもの）。字幕エディタに「全体」を渡すときにも使う
  function programJob(W, H, opt = {}) {
    const vis = stackOrder.map(trackById).filter((tr) => tr.visible && tr.pieces.length);
    const sepIn = sepInOutput(); // 分離した音
    const sayIn = sayInOutput() && !opt.noTexts; // 読み上げの声（字幕エディタに字幕として渡すときは、入れない：向こうで作る声と二重になるため）
    return {
      // 映像：表示しているトラックを下から順に重ねる。音声：表示していて音声off でないトラックを混ぜる
      tracks: vis.map((tr) => ({ pieces: tr.pieces.slice(), total: tr.total, opacity: tr.opacity })),
      pieces: vis.filter((tr) => !tr.muted).flatMap((tr) => tr.pieces),
      leadPieces: activeTrack().pieces.slice(), // 右上の倍率・左上の元動画は、編集中のトラックのもの
      totalDur: playEnd(), width: W, height: H, fps: settings.fps, fit: settings.fit,
      bitrate: +$('#bitrate').value, withAudio: clipsHaveAudio() || sepIn || sayIn, clipAudible,
      // 分離した音・読み上げの声：元の音を並べ終えたあとに重ねる（声のある所は、分離した音も小さくするので、声は最後）
      mixAudio: sepIn || sayIn ? async (ch, sr) => { if (sepIn) await sepMixInto(ch, sr); if (sayIn) sayMixInto(ch, sr); } : undefined,
      overlay: {
        badge: settings.badge, frameNo: settings.frameNo, pip: settings.pip, pipScale: settings.pipScale,
        badgePos: settings.badgePos, frameNoPos: settings.frameNoPos, pipPos: settings.pipPos,
        pipCaption: pipTrackId() ? `タイムライン ${pipTrackId()}` : '元の速さ',
        pipPieces: pipTrackId() ? trackById(pipTrackId()).pieces.slice() : null, // 小窓にタイムラインを出すとき
      },
      badgeText: badgeTextForPiece,
      frameText: (p, t) => frameLabel(p.clip, srcTimeInPiece(p, t)),
      tfAt: tfForDraw, opAt,
      drawOver: textsInOutput() && !opt.noTexts ? (g, t, w, h) => drawTexts(g, w, h, t) : undefined, // テキスト：いちばん上に重ねる（字幕エディタに字幕として渡すときは、入れない）
    };
  }

  async function startOfflineExport(target) {
    if (state.exporting) return;
    buildPieces();
    if (!anyPieces()) { toast('クリップがありません'); return; }
    if (!target) target = await chooseSaveTarget('mp4', undefined, 'render');
    if (!target || state.exporting) return; // 保存先を選ばなかった
    stop();
    applyOutputSize();
    const [W, H] = outputSize(), range = playRange();
    const controller = new AbortController();
    setSrcWide(false);
    state.exporting = { offline: true, controller, running: false };
    $('#exportProgress').classList.remove('hidden');
    clearExportResult();
    setExportBusy(true);
    $('#exportBar').style.width = '0%';
    $('#exportStatus').textContent = '準備中…';
    renderVeil(true, 0, '準備中…');
    try {
      const res = await window.ClipJoinerOffline.render({ ...programJob(W, H), range }, ({ ratio, text: tx }) => {
        const text = rangeLabel(range) + tx;
        $('#exportBar').style.width = (clamp(ratio, 0, 1) * 100).toFixed(1) + '%';
        $('#exportStatus').textContent = text;
        renderVeil(true, ratio, text);
      }, controller.signal);
      showExportResult(res.blob, target, [
        `${res.frames} フレーム（${settings.fps} fps）を ${res.seconds.toFixed(1)} 秒で書き出しました。映像 ${res.videoCodec}${res.audioCodec ? ' / 音声 ' + res.audioCodec : ' / 音声なし'}`,
        ...(range.on ? [`ワークエリア（${rangeText(range)}）だけを書き出しました。全体を書き出すときは、タイムラインの目盛りの左にある「範囲」の ✕ で、ワークエリアを解除します`] : []),
        ...res.notes,
        ...[qtNote('mp4', res.videoCodec, res.audioCodec, res.color, true)].filter(Boolean),
      ]);
    } catch (e) {
      if (e && e.name === 'AbortError') toast('書き出しを中止しました');
      else { console.error(e); showMessage('書き出しに失敗しました: ' + ((e && e.message) || e) + '\n「チェック動画の録画」をお試しください。'); }
    } finally {
      state.exporting = null;
      setExportBusy(false);
      $('#exportProgress').classList.add('hidden');
      renderVeil(false);
    }
  }
  // 書き出しが終わったら、選んでおいた保存先にそのまま保存する
  async function showExportResult(blob, target, notes = []) {
    const url = URL.createObjectURL(blob);
    clearExportResult();
    const box = $('#exportResult');
    setExportDone('保存しています…');
    const status = el('p', { class: 'note' }, '保存しています…');
    const again = el('button', { class: 'btn block', onclick: () => download(blob, target.name) }, `⬇ ${target.name} を別に保存（${(blob.size / 1048576).toFixed(1)} MB）`);
    box.append(status, ...notes.map((n) => el('p', { class: n.startsWith('⚠') ? 'note warn' : 'note' }, n)), el('video', { src: url, controls: true }));
    let ok = false;
    try { ok = await saveToTarget(target, blob); } catch (e) {
      console.error(e);
      if (target.kind === 'path') showPermissionHelp(e);
      status.className = 'note ng';
      status.textContent = '保存できませんでした: ' + (target.kind === 'path' ? explainDesktopError(e) : ((e && e.message) || e)) + '　下のボタンで保存し直せます。';
      box.insertBefore(again, status.nextSibling);
      setExportDone('保存できませんでした（下のパネルから保存し直せます）', true);
      showResultPanel(true);
      toast('書き出しは完了しましたが、保存できませんでした');
      return;
    }
    if (ok === false) {
      status.textContent = '保存されませんでした。下のボタンで保存できます。';
      box.insertBefore(again, status.nextSibling);
      setExportDone('保存されませんでした（下のパネルから保存できます）', true);
      showResultPanel(true);
      toast('書き出しが完了しました（保存はされていません）');
      return;
    }
    status.className = 'export-saved';
    status.textContent = target.kind === 'download' ? `保存しました: ${target.name}（ブラウザの保存先）` : `保存しました: ${target.label}`;
    if (target.kind === 'path' && desktop.shell) {
      box.insertBefore(el('div', { class: 'row' },
        el('button', { class: 'btn small', onclick: () => desktop.shell.showItemInFolder(target.path).catch((e) => toast(explainDesktopError(e))) }, 'フォルダで表示'),
        el('button', { class: 'btn small', onclick: () => desktop.shell.openPath(target.path).catch((e) => toast(explainDesktopError(e))) }, '開く')), status.nextSibling);
    }
    setExportDone('✓ ' + status.textContent);
    toast('書き出して保存しました');
  }

  // ====================================================================
  // マイク（「チェック動画の録画」でナレーションを入れる）
  // ====================================================================
  const mic = { stream: null, src: null, gain: null, analyser: null, buf: null, level: 0, testing: false };
  async function openMic() {
    ensureAudio();
    if (!audioCtx) throw new Error('音声を扱えません');
    if (mic.stream) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('このブラウザ（またはこの表示）ではマイクを使えません');
    mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    mic.src = audioCtx.createMediaStreamSource(mic.stream);
    mic.gain = audioCtx.createGain();
    mic.gain.gain.value = +$('#micVol').value;
    mic.analyser = audioCtx.createAnalyser();
    mic.analyser.fftSize = 1024;
    mic.buf = new Float32Array(mic.analyser.fftSize);
    mic.src.connect(mic.gain);
    mic.gain.connect(mic.analyser);
    mic.gain.connect(recDest); // スピーカーには流さない（ハウリング防止）
  }
  function closeMic() {
    if (!mic.stream) return;
    mic.stream.getTracks().forEach((t) => t.stop());
    try { mic.src.disconnect(); mic.gain.disconnect(); } catch { /* 切断済み */ }
    mic.stream = mic.src = mic.gain = mic.analyser = null;
    mic.level = 0;
    updateMicMeters();
  }
  function micLevel() {
    if (!mic.analyser) return 0;
    mic.analyser.getFloatTimeDomainData(mic.buf);
    let peak = 0;
    for (const v of mic.buf) peak = Math.max(peak, Math.abs(v));
    mic.level = Math.max(peak, mic.level * 0.85);
    return mic.level;
  }
  function updateMicMeters() {
    const w = (Math.min(1, micLevel() * 1.4) * 100).toFixed(0) + '%';
    $('#micMeter').style.width = w;
    const rm = $('#recMicMeter');
    if (rm) rm.style.width = w;
  }
  function micErrorText(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'マイクの使用が許可されていません。ブラウザのアドレスバーなどからマイクを許可してください（公開ページでは使えない場合があります。そのときは手元の index.html を Chrome で開いてお使いください）。';
    if (n === 'NotFoundError') return 'マイクが見つかりません。';
    return 'マイクを使えませんでした: ' + ((e && e.message) || e);
  }
  // コンポジション設定：はじめの値（最後まで再生したら自動で終了＝オフ／マイクの音声を録音する＝オン／書き出し中も音を鳴らす＝オフ）。
  // 変えた値は、このブラウザに覚えておく
  $('#recAutoStop').checked = recPrefs.autoStop === true;
  $('#recMic').checked = recPrefs.mic !== false;
  $('#micOptions').hidden = !$('#recMic').checked;
  $('#exportMonitor').checked = recPrefs.monitor === true;
  if (['4000000', '8000000', '16000000', '32000000', '50000000'].includes(String(recPrefs.bitrate))) $('#bitrate').value = String(recPrefs.bitrate);
  if (recPrefs.micVol >= 0 && recPrefs.micVol <= 3) $('#micVol').value = recPrefs.micVol;
  if (recPrefs.srcVol >= 0 && recPrefs.srcVol <= 1) $('#srcVol').value = recPrefs.srcVol;
  function saveRecPrefs() {
    try {
      localStorage.setItem(REC_PREFS_KEY, JSON.stringify({
        autoStop: $('#recAutoStop').checked, mic: $('#recMic').checked, monitor: $('#exportMonitor').checked,
        bitrate: +$('#bitrate').value, micVol: +$('#micVol').value, srcVol: +$('#srcVol').value,
        res: settings.res, customW: settings.customW, customH: settings.customH, fit: settings.fit, fps: settings.fps, noAudio: !!settings.noAudio,
        srcMuted: !!settings.clipMuted,
      }));
    } catch { /* 覚えられない環境 */ }
  }
  $('[data-prefs-body="record"]').addEventListener('change', saveRecPrefs); // それぞれの項目の処理のあとで呼ばれる
  $('#recMic').addEventListener('change', (e) => {
    $('#micOptions').hidden = !e.target.checked;
    if (!e.target.checked && !liveRec()) closeMic();
  });
  $('#micVol').addEventListener('input', (e) => { if (mic.gain) mic.gain.gain.value = +e.target.value; });
  $('#srcVol').addEventListener('input', (e) => { if (recBus) recBus.gain.value = +e.target.value; });
  $('#micTest').addEventListener('click', async () => {
    if (mic.testing) { mic.testing = false; $('#micTest').textContent = 'マイクを試す'; if (!liveRec()) closeMic(); return; }
    try { await openMic(); mic.testing = true; $('#micTest').textContent = '試すのをやめる'; toast('話すとメーターが動きます'); }
    catch (e) { showMessage(micErrorText(e)); }
  });

  // チェック動画の録画（画面の上の「● チェック動画の録画」）
  async function startExport() {
    if (state.exporting) return;
    buildPieces();
    if (!anyPieces()) { toast('クリップがありません'); return; }
    if (!window.MediaRecorder || !screen.captureStream) { showMessage('このブラウザは録画に対応していません。「通常レンダリング」をお試しください。'); return; }
    // 保存先を先に決める（形式はブラウザが録画できるものに合わせる）
    const target = await chooseSaveTarget((pickMime() || 'video/webm').includes('mp4') ? 'mp4' : 'webm', undefined, 'rec');
    if (!target || state.exporting) return;
    if (viewRate !== 1) { stop(); setViewRate(1, true); toast('録画は、ふつうの速さで行います（スロー再生は、オフにしました）', null, 3500); }
    let useMic = $('#recMic').checked;
    if (useMic) {
      try { await openMic(); } catch (e) {
        // マイクが使えないとき：マイクなしで録画するかを聞く
        const go = await askDialog(micErrorText(e) + '\n\nマイクなしで録画しますか？\n（毎回これが出るときは、環境設定の「コンポジション設定」で「マイクの音声を録音する」をオフにしてください）', 'マイクなしで録画');
        if (!go || state.exporting) return;
        useMic = false;
      }
    }
    stop();
    ensureAudio();
    if (recBus) recBus.gain.value = +$('#srcVol').value;
    setMode('program');
    applyOutputSize();
    const fps = settings.fps;
    const withAudio = (outputHasAudio() || useMic) && recDest;
    const stream = new MediaStream([
      ...screen.captureStream(fps).getVideoTracks(),
      ...(withAudio ? recDest.stream.getAudioTracks() : []),
    ]);
    const mime = pickMime();
    let rec;
    try {
      rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: +$('#bitrate').value, audioBitsPerSecond: 192000 });
    } catch (e) {
      rec = new MediaRecorder(stream);
    }
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    setSrcWide(false);
    state.exporting = { rec, chunks, mime: rec.mimeType || mime, running: false, cancelled: false, target, drop0: { ...dropTotal } };
    monitorGain.gain.value = $('#exportMonitor').checked ? 1 : 0;
    $('#exportProgress').classList.remove('hidden');
    clearExportResult();
    setExportBusy(true);
    $('#exportBar').style.width = '0%';
    $('#exportStatus').textContent = '準備中…';

    // 先頭にシークしてフレームが出るのを待つ
    seekProgram(playRange().a); // ワークエリアがあるときは、その頭から
    await waitSeeked(activeVideo);
    drawComposite();
    if (!state.exporting || state.exporting.cancelled) return;
    rec.onstop = onRecorderStop;
    rec.start(500);
    state.exporting.running = true;
    state.exporting.startWall = performance.now();
    document.body.classList.add('live-recording');
    $('#exportFinish').hidden = false;
    play();
  }
  function waitSeeked(v) {
    return new Promise((res) => {
      if (!v || (!v.seeking && v.readyState >= 2)) return setTimeout(res, 50);
      const done = () => { v.removeEventListener('seeked', done); v.removeEventListener('canplay', done); setTimeout(res, 50); };
      v.addEventListener('seeked', done);
      v.addEventListener('canplay', done);
      setTimeout(done, 3000);
    });
  }
  function updateExportProgress() {
    const R = playRange(), r = R.b > R.a ? clamp((state.progT - R.a) / (R.b - R.a), 0, 1) : 0;
    $('#exportBar').style.width = (r * 100).toFixed(1) + '%';
    const rec = (performance.now() - state.exporting.startWall) / 1000;
    const st = $('#exportStatus');
    if (!st.querySelector('.rec-meter')) { st.textContent = ''; st.append(document.createTextNode(''), el('span', { class: 'rec-meter', hidden: !mic.stream, title: 'マイクの入力レベル' }, el('i', { id: 'recMicMeter' }))); }
    st.firstChild.nodeValue = `● 録画中 ${fmt(rec)} ｜ 表示位置 ${fmt(state.progT)} / ${fmt(playEnd())}${mic.stream ? ' ｜ マイク' : ''}`;
  }
  function finishExport() {
    const ex = state.exporting;
    if (!ex || !ex.running) return;
    ex.running = false;
    stop();
    $('#exportStatus').textContent = '録画を仕上げています…';
    // 最後のフレームを確実に入れる
    setTimeout(() => { if (ex.rec.state !== 'inactive') ex.rec.stop(); }, 300);
  }
  function cancelExport() {
    const ex = state.exporting;
    if (!ex) return;
    if (ex.offline) { ex.controller.abort(); return; }
    ex.cancelled = true;
    ex.running = false;
    stop();
    if (ex.rec.state !== 'inactive') ex.rec.stop(); else onRecorderStop();
  }
  function onRecorderStop() {
    const ex = state.exporting;
    state.exporting = null;
    document.body.classList.remove('live-recording');
    $('#exportFinish').hidden = true;
    if (!mic.testing) closeMic();
    if (recBus) recBus.gain.value = 1;
    if (monitorGain) monitorGain.gain.value = 1;
    setExportBusy(false);
    $('#exportProgress').classList.add('hidden');
    if (!ex || ex.cancelled) { toast('書き出しを中止しました'); return; }
    const type = (ex.mime || 'video/webm').split(';')[0];
    const blob = new Blob(ex.chunks, { type });
    // 録画の形式はブラウザ任せなので、できたファイルの中身を見て、形式を結果に出す（QuickTime で再生できない形式なら、注意書きも）
    sniffCodecs(blob).then((f) => formatNotes(f.container || (type.includes('webm') ? 'webm' : type.includes('mp4') ? 'mp4' : null), f.video, f.audio, f.color, f.fragmented), () => [])
      .then((notes) => {
        const dn = dropNote(ex.drop0); // 録画は、再生している画面をそのまま撮る：再生でコマが落ちたら、録画でも落ちている
        showExportResult(blob, ex.target, dn ? [...notes, dn] : notes);
      });
  }

  // ====================================================================
  // ffmpeg コマンド生成
  // ====================================================================
  function ffNum(v) { return (Math.round(v * 1e6) / 1e6).toString(); }
  // 時刻 t に映っているフレームを、最初の 1 枚として読み始める位置（そのフレームが始まる時刻の 0.5ms 手前。-ss は、それ以降のフレームから読む）
  const ffFrameStart = (c, t) => Math.max(0, srcBounds(c)[srcFrameAt(c, t)] - 0.0005);
  function atempoChain(s) {
    const parts = [];
    let r = s;
    while (r > 2) { parts.push(2); r /= 2; }
    while (r < 0.5) { parts.push(0.5); r /= 0.5; }
    parts.push(r);
    return parts.filter((p) => Math.abs(p - 1) > 1e-6).map((p) => `atempo=${ffNum(p)}`).join(',');
  }
  /*
   * 動き（位置・スケール・回転）を ffmpeg の perspective フィルタで入れる。
   *   画面に収めた W×H の映像を1枚の板として、その四隅を動かした先へ送る（拡大縮小・回転・移動は四隅の移動で表せる）。
   *   まわりに黒い縁を足してから変形し、元の大きさに切り抜く（板の外側を黒で埋めるため）。
   *   off: この区間がクリップの頭から何秒目に始まるか。区間の中のフレーム番号（in。1から数える）から時間を出す。
   * 式の中では ld(0) = クリップの頭からの時間、ld(1) = 補間の進み具合、ld(2) = 倍率、ld(3) = 回転（ラジアン）。
   * 変わらない値は数字のまま入れて、式を短くする。
   */
  function ffTfFilter(c, off, D, W, H, fps) {
    if (!clipHasTf(c)) return '';
    const ks = tfSorted(c);
    const prop = (p) => {
      if (!ks.length) return ffNum(c.tf[p]);
      // この区間にかかわるキーだけを使う（式を短くするため）
      let a = 0, b = ks.length - 1;
      while (a < b && ks[a + 1].t <= off) a++;
      while (b > a && ks[b - 1].t >= off + D) b--;
      const sub = ks.slice(a, b + 1);
      if (sub.every((k) => Math.abs(k[p] - sub[0][p]) < 1e-9)) return ffNum(sub[0][p]);
      let e = ffNum(sub[sub.length - 1][p]);
      for (let i = sub.length - 2; i >= 0; i--) {
        const k0 = sub[i], k1 = sub[i + 1], dt = k1.t - k0.t;
        if (dt <= 1e-9) continue;
        const u = 'ld(1)';
        // easeCurve と同じ曲線
        const f = !k0.ease && !k1.ease ? u
          : k0.ease && k1.ease ? `${u}*${u}*(3-2*${u})`
          : k0.ease ? `${u}*${u}*(2-${u})`
          : `${u}*(1+${u}-${u}*${u})`;
        e = `if(lt(ld(0),${ffNum(k1.t)}),(st(1,(ld(0)-(${ffNum(k0.t)}))/${ffNum(dt)});${ffNum(k0[p])}+(${ffNum(k1[p] - k0[p])})*${f}),${e})`;
      }
      return `if(lt(ld(0),${ffNum(sub[0].t)}),${ffNum(sub[0][p])},${e})`;
    };
    const m = 2, PW = W + 2 * m, PH = H + 2 * m;
    const isNum = (e) => /^-?[\d.]+(e-?\d+)?$/.test(e);
    const px = prop('x'), py = prop('y'), ps = prop('s'), pr = prop('r');
    let setup = `st(0,${ffNum(off)}+(in-1)/${fps})`;
    let S = ps;
    if (!isNum(ps)) { setup += `;st(2,${ps})`; S = 'ld(2)'; }
    // 回転：変わらなければ cos・sin を数字で
    let rx, ry;
    if (isNum(pr)) {
      const a = (Number(pr) * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
      rx = (dx, dy) => ffNum(dx * co - dy * si);
      ry = (dx, dy) => ffNum(dx * si + dy * co);
    } else {
      setup += `;st(3,(${pr})*PI/180)`;
      rx = (dx, dy) => `(${ffNum(dx)}*cos(ld(3))-(${ffNum(dy)})*sin(ld(3)))`;
      ry = (dx, dy) => `(${ffNum(dx)}*sin(ld(3))+(${ffNum(dy)})*cos(ld(3)))`;
    }
    const corner = (dx, dy) => [
      `'${setup};${ffNum(PW / 2)}+(${px})*${W}+${S}*(${rx(dx, dy)})'`,
      `'${setup};${ffNum(PH / 2)}+(${py})*${H}+${S}*(${ry(dx, dy)})'`,
    ];
    const [x0, y0] = corner(-PW / 2, -PH / 2), [x1, y1] = corner(PW / 2, -PH / 2);
    const [x2, y2] = corner(-PW / 2, PH / 2), [x3, y3] = corner(PW / 2, PH / 2);
    return `pad=${PW}:${PH}:${m}:${m}:color=black,perspective=x0=${x0}:y0=${y0}:x1=${x1}:y1=${y1}:x2=${x2}:y2=${y2}:x3=${x3}:y3=${y3}:sense=destination:eval=frame,crop=${W}:${H}:${m}:${m},`;
  }
  function quoteArg(s, win) {
    return win ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`;
  }
  /*
   * ffmpeg の引数（配列）を組み立てる。コマンド文字列の生成と、直接書き出しの両方で使う。
   *   resolve(clip) : 入力ファイルのパス（コマンド生成ではファイル名だけ）
   *   output        : 出力ファイルのパス
   *   progress      : true なら進み具合を標準出力に出す（-progress pipe:1）
   */
  // 重ねて表示（右上の倍率・左上の元動画）を ffmpeg で入れるための画像と位置。
  // 日本語の文字はパソコンごとにフォントの場所が違うため、ブラウザでプレビューと同じ見た目の PNG にして重ねる。
  function ffOverlayPlan() {
    const O = window.ClipJoinerOverlay;
    if (!O || (!settings.badge && !(settings.pip && settings.pipTrack === 'orig'))) return null;
    buildPieces();
    const [W, H] = outputSize();
    const files = [];
    const badges = new Map();
    if (settings.badge) {
      [...new Set(pieces.map(badgeTextForPiece).filter(Boolean))].forEach((label, i) => {
        const png = O.badgePng(W, H, label, settings.badgePos);
        const name = `clipjoiner_badge_${i + 1}.png`;
        badges.set(label, { name, x: png.x, y: png.y });
        files.push({ name, dataUrl: png.dataUrl });
      });
    }
    let pip = null;
    if (settings.pip && settings.pipTrack === 'orig') { // タイムラインの小窓は ffmpeg では未対応
      const png = O.pipChromePng(W, H, settings.pipScale, '元の速さ', settings.pipPos);
      pip = { name: 'clipjoiner_pipframe.png', x: png.x, y: png.y, bw: png.bw, bh: png.bh };
      files.push({ name: pip.name, dataUrl: png.dataUrl });
    }
    return { badges: settings.badge ? badges : null, pip, files };
  }
  /*
   * ffmpeg の引数（配列）を組み立てる。コマンド文字列の生成と、直接書き出しの両方で使う。
   *   resolve(clip)    : 入力ファイルのパス（コマンド生成ではファイル名だけ）
   *   output           : 出力ファイルのパス
   *   progress         : true なら進み具合を標準出力に出す（-progress pipe:1）
   *   overlay          : ffOverlayPlan() の結果（null なら重ね表示なし）
   *   overlayPath(name): 重ね表示の画像のパス
   */
  function ffmpegArgs({ resolve = (c) => c.name, output = 'output.mp4', progress = false, overlay = null, overlayPath = (n) => n } = {}) {
    buildPieces();
    if (!pieces.length) return null;
    const [W, H] = outputSize();
    const fps = settings.fps;
    const withAudio = clipsHaveAudio();
    const fit = settings.fit === 'cover'
      ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`
      : `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
    // fps の round=up と 0.5ms の余裕：各出力フレームに「その時刻以前で最も新しい元フレーム」を使う
    // （ブラウザの書き出しと同じ選び方。round=near だと早送り区間で1フレームずれる）
    const fpsF = `fps=${fps}:round=up`;
    const post = `${fit},setsar=1,${fpsF},format=yuv420p`;
    const aFmt = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
    const args = ['-y'];
    if (progress) args.push('-hide_banner', '-nostats', '-progress', 'pipe:1');
    const filters = [];
    const labels = [];
    let nIn = 0;
    const input = (...a) => { args.push(...a); return nIn++; };
    const firstOut = new Map();
    for (const p of pieces) if (!firstOut.has(p.clip)) firstOut.set(p.clip, p.outStart);
    const ov = overlay;
    // 区間ごとに -ss/-t で入力を開く（入力側シークなので長い動画でも速く、メモリも使わない）
    pieces.forEach((p, k) => {
      const c = p.clip;
      const file = resolve(c);
      const D = ffNum(p.outDur);
      const flip = (c.flipH ? 'hflip,' : '') + (c.flipV ? 'vflip,' : ''); // 左右反転・上下反転
      const useAudio = withAudio && clipAudible(c);
      const tf = ffTfFilter(c, p.outStart - firstOut.get(c), p.outDur, W, H, fps); // 動き（位置・スケール・回転）
      const silence = `aevalsrc=0:c=stereo:s=48000:d=${D},${aFmt}[a${k}]`;
      const vOut = ov ? `b${k}` : `v${k}`;
      if (p.type === 'play') {
        const i = input('-ss', ffNum(p.srcStart), '-t', ffNum(p.srcEnd - p.srcStart), '-i', file);
        // 逆再生：ふつうに再生したときのフレームを作ってから、並びを逆にする（reverse は、区間のフレームをすべてメモリに持つ）。動きは、逆にした後でかける
        const rv = p.rev ? `trim=duration=${D},reverse,setpts=PTS-STARTPTS,` : '';
        filters.push(`[${i}:v]${flip}setpts=(PTS-STARTPTS-0.0005/TB)/${ffNum(p.speed)},${post},${rv}${tf}trim=duration=${D}[${vOut}]`);
        if (useAudio) {
          const at = atempoChain(p.speed);
          filters.push(`[${i}:a]asetpts=PTS-STARTPTS${at ? ',' + at : ''},${aFmt},apad,atrim=duration=${D}[a${k}]`);
        } else if (withAudio) filters.push(silence);
      } else {
        // 静止：その位置に映っているフレーム（始まる時刻のすぐ手前から読み始めて、最初の 1 枚）を複製して伸ばす
        //   （以前は、手前 0.5 秒を読んで最後の 1 枚を使っていた。読む範囲の終わりの決まり方しだいで、
        //     アウト点を縮めたクリップの「終わりの静止」が、アウト点の次のフレームになることがあった）
        const i = input('-ss', ffNum(ffFrameStart(c, p.src)), '-t', '0.5', '-i', file);
        filters.push(`[${i}:v]trim=end_frame=1,${flip}setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${D},${post},${tf}trim=duration=${D}[${vOut}]`);
        if (withAudio) filters.push(silence);
      }
      if (ov) {
        let cur = vOut;
        if (ov.pip) {
          // 左上：同じクリップを元の速さ（1倍）で、クリップの頭にそろえて重ねる
          const g = ov.pip;
          const pipPost = `scale=${g.bw}:${g.bh}:force_original_aspect_ratio=decrease,pad=${g.bw}:${g.bh}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,${fpsF}`;
          const off = p.outStart - firstOut.get(c);
          const ps = clamp(c.in + off, c.in, c.out - 0.001);
          const avail = Math.min(c.out, ps + p.outDur) - ps;
          if (c.reverse) {
            // 逆再生のクリップ：元の速さのまま、後ろから。この区間に映る範囲（re − 長さ 〜 re）を読んで、並びを逆にする
            const re = clamp(c.out - off, c.in, c.out), rs = Math.max(c.in, re - p.outDur);
            if (re - rs > 1.5 / fps) {
              const i = input('-ss', ffNum(rs), '-t', ffNum(re - rs), '-i', file);
              filters.push(`[${i}:v]${flip}setpts=PTS-STARTPTS-0.0005/TB,${pipPost},reverse,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${D},trim=duration=${D},setpts=PTS-STARTPTS[p${k}]`);
            } else {
              // イン点まで戻りきっている：最初のフレームで止める
              const i = input('-ss', ffNum(ffFrameStart(c, c.in)), '-t', '0.5', '-i', file);
              filters.push(`[${i}:v]trim=end_frame=1,${flip}setpts=PTS-STARTPTS,${pipPost},tpad=stop_mode=clone:stop_duration=${D},trim=duration=${D}[p${k}]`);
            }
          } else if (avail > 1.5 / fps) {
            const i = input('-ss', ffNum(ps), '-t', ffNum(avail), '-i', file);
            filters.push(`[${i}:v]${flip}setpts=PTS-STARTPTS-0.0005/TB,${pipPost},tpad=stop_mode=clone:stop_duration=${D},trim=duration=${D},setpts=PTS-STARTPTS[p${k}]`);
          } else {
            // 元の速さだとクリップの終わりを過ぎている：最後のフレーム（アウト点より前の最後のフレーム）で止める
            const i = input('-ss', ffNum(ffFrameStart(c, c.out - 0.001)), '-t', '0.5', '-i', file);
            filters.push(`[${i}:v]trim=end_frame=1,${flip}setpts=PTS-STARTPTS,${pipPost},tpad=stop_mode=clone:stop_duration=${D},trim=duration=${D}[p${k}]`);
          }
          const fi = input('-loop', '1', '-t', D, '-i', overlayPath(g.name));
          filters.push(`[${cur}][p${k}]overlay=${g.x}:${g.y}[q${k}]`);
          filters.push(`[q${k}][${fi}:v]overlay=${g.x}:${g.y}[r${k}]`);
          cur = `r${k}`;
        }
        const label = ov.badges ? badgeTextForPiece(p) : null;
        const b = label ? ov.badges.get(label) : null;
        if (b) {
          const bi = input('-loop', '1', '-t', D, '-i', overlayPath(b.name));
          filters.push(`[${cur}][${bi}:v]overlay=${b.x}:${b.y}[s${k}]`);
          cur = `s${k}`;
        }
        filters.push(`[${cur}]format=yuv420p,trim=duration=${D}[v${k}]`);
      }
      labels.push(`[v${k}]` + (withAudio ? `[a${k}]` : ''));
    });
    filters.push(`${labels.join('')}concat=n=${pieces.length}:v=1:a=${withAudio ? 1 : 0}[outv]${withAudio ? '[outa]' : ''}`);
    args.push('-filter_complex', filters.join(';'), '-map', '[outv]');
    if (withAudio) args.push('-map', '[outa]');
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(fps));
    if (withAudio) args.push('-c:a', 'aac', '-b:a', '192k'); else args.push('-an');
    // ワークエリア：つないだあとで、その範囲だけを残す
    const R = playRange(), last = pieces[pieces.length - 1], tEnd = last.outStart + last.outDur;
    if (R.on && R.a < tEnd - EPS) args.push('-ss', ffNum(R.a), '-t', ffNum(Math.min(R.b, tEnd) - R.a));
    args.push('-movflags', '+faststart', output);
    return args;
  }
  /*
   * コマンドが長すぎるとき（動きのキーが多いなど）は、フィルタの部分をファイルにして -filter_complex_script で渡す。
   *   Windows のコマンドプロンプトは1行 8191 文字まで、プログラムの起動は 32767 文字までのため。
   * ファイルは1行が長くなりすぎないように改行を入れる。改行を入れてよいのは、フィルタの区切り（; ,）の後と、
   * 式（' ' で囲んだ部分）の中だけ（ffmpeg は式の中の空白・改行を読み飛ばす）。
   */
  const FF_SCRIPT_NAME = 'clipjoiner_filter.txt';
  function useFilterScript(args, limit) {
    const i = args.indexOf('-filter_complex');
    if (i < 0 || args.join(' ').length <= limit) return null;
    const fc = args[i + 1];
    const out = args.slice();
    out.splice(i, 2, '-filter_complex_script', FF_SCRIPT_NAME);
    return { args: out, i, text: splitFilterLines(fc, 2000).join('\n') + '\n' };
  }
  function splitFilterLines(fc, max) {
    const lines = [];
    let cur = '', inQ = false;
    for (const ch of fc) {
      cur += ch;
      if (ch === "'") inQ = !inQ;
      const canBreak = inQ ? /[,;*+(]/.test(ch) : ch === ';' || ch === ',';
      if (canBreak && (cur.length >= max || (!inQ && ch === ';'))) { lines.push(cur); cur = ''; }
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function buildFfmpeg(win, overlay = null) {
    const res = buildFfmpegFull(win, overlay);
    return res ? res.cmd : '';
  }
  function buildFfmpegFull(win, overlay = null, limit = Infinity) {
    let args = ffmpegArgs({ overlay });
    if (!args) return null;
    const script = useFilterScript(args, limit);
    if (script) args = script.args;
    const cmd = cmdFromArgs(args, win);
    return { cmd, script: script ? script.text : null };
  }
  function cmdFromArgs(args, win) {
    const parts = args.map((a, i) => {
      if (args[i - 1] === '-i') return quoteArg(a, win);
      return /^[\w.:+\-\/=]+$/.test(a) ? a : `"${a}"`;
    });
    return `ffmpeg ${parts.join(' ')}`;
  }

  // ====================================================================
  // UI 結線
  // ====================================================================
  function setTab(name) {
    $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-body').forEach((b) => b.classList.toggle('hidden', b.dataset.tabBody !== name));
  }
  $$('.tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  /*
   * プロパティパネル（右のパネルの「プロパティ」タブ）
   *   選んだものの情報とメニューを出すところ：道具（鉛筆・マスク・動き）とサムネイル表示のメニューと、選んだクリップの情報。
   *   道具のメニューは、ふだんはここに出す。パネルが見えていないとき（再生画面を広げたとき・幅の狭い画面で
   *   パネルが下に回るとき・スマホ用の画面）は、これまでどおりボタンの隣に出す
   */
  const propsMq = window.matchMedia('(min-width: 1001px)');
  const toolsInPanel = () => propsMq.matches && !document.body.classList.contains('fit-view') && !document.body.classList.contains('mobile');
  function placeToolMenus(show) {
    const inPanel = toolsInPanel();
    const put = (elm, slot, home, before) => {
      const to = inPanel ? slot : home;
      if (elm.parentElement !== to) to.insertBefore(elm, inPanel ? null : before || null);
    };
    put($('#pencilTools'), $('#propPencilSlot'), $('#pencilBar'));
    put($('#maskTools'), $('#propMaskSlot'), $('.tf-bar'), $('#tfToolBtn'));
    put($('#tfToolHint'), $('#propTfSlot'), $('.tf-bar'));
    // サムネイル表示のメニュー（表示するもの・大きさ）：パネルではオンの間だけ。ボタンの隣に出すときは、いつも出しておく
    put($('#pipTools'), $('#propPipSlot'), $('.overlay-toggles'));
    $('#propPip').hidden = !(inPanel && settings.pip);
    $('#propPencil').hidden = !(inPanel && anno.on);
    $('#propMask').hidden = !(inPanel && maskTool.on);
    $('#propTf').hidden = !(inPanel && tfTool.on);
    $('#propText').hidden = !textTool.on; // テキストのメニューは、いつもプロパティの中
    // 道具をオンにしたときは、プロパティを開いて、メニューが見えるところまで戻す
    if (show && inPanel) { setTab('clip'); const p = $('.inspector'); if (p) p.scrollTop = 0; }
  }
  propsMq.addEventListener('change', () => placeToolMenus());
  /*
   * 構図ガイド・重ねて表示のボタン（クリップ尺の倍率表示・フレーム番号・サムネイル表示）と、道具のボタン（鉛筆・マスク・スライド）の置き場
   *   パソコン用の画面：上のバーの、通常レンダリングの隣（仕切り線の右）。ソース／コンポジションの段は出さない
   *   再生画面を広げたとき：上のバーが見えないので、ソース／コンポジションの段に戻す
   *   スマホ用の画面：ソース／コンポジションの段に置いたまま（これらのボタンは出さない）
   */
  function placeTopTools() {
    const cl = document.body.classList;
    const host = cl.contains('mobile') || cl.contains('fit-view') ? $('.mode-bar') : $('#topTools');
    if ($('#ovToggles').parentElement !== host) host.append($('#ovToggles'), $('#toolSep'), $('#toolBars'));
  }
  placeTopTools();
  $$('[data-tool-end]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.toolEnd;
    if (k === 'pencil') setPencil(false); else if (k === 'mask') setMaskTool(false); else if (k === 'pip') setOverlay('pip', false); else if (k === 'text') setTextTool(false); else setTfTool(false);
  }));
  placeToolMenus();

  $('#fileInput').addEventListener('change', (e) => { addFiles(e.target.files, false, true); e.target.value = ''; e.target.blur(); });
  $('#saveFrameBtn').addEventListener('click', saveCurrentFrame);
  $('#placeRefBtn').addEventListener('click', openPlaceRef);
  $('#refAddBtn').addEventListener('click', openPlaceRef); // 再生ボタンの並び（先頭へボタンの左隣）
  $('#layoutCamBtn').addEventListener('click', openLayoutCamera);
  $('#imageEditBtn').addEventListener('click', openImageEditor);
  $('#subtitleBtn').addEventListener('click', openSubtitleEditor);
  // 「先に、プロジェクトを保存する」は、このブラウザに覚えておく
  try { $('#subSaveFirst').checked = localStorage.getItem(SUB_SAVE_KEY) === '1'; } catch { /* 覚えられない環境 */ }
  $('#subSaveFirst').addEventListener('change', (e) => { try { localStorage.setItem(SUB_SAVE_KEY, e.target.checked ? '1' : '0'); } catch { /* */ } });
  // claude.ai のページ（アーティファクト）では AI モデルのファイルを置けないので使わない
  if (hosted) { $('#layoutCamBtn').hidden = true; $('#imageEditBtn').hidden = true; $('#layoutCamNote').hidden = false; $('#subtitleBtn').hidden = true; $('#subtitleNote').hidden = false; }
  $('#seqDirInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; e.target.blur(); });

  /*
   * MotionCheck 3D で開く
   *   選んでいるクリップと同じ名前の FBX を、クリップと同じフォルダから探して、MotionCheck 3D（motion-3d/）を別のタブで開いて渡す。
   *   ・「同じ名前」：クリップの名前（拡張子と、後ろの _preview を外したもの）と同じか、その後ろに _ が続く .fbx
   *     （Maya の書き出しスクリプトの <名前>_camera.fbx・<名前>_bg.fbx・<名前>_<キャラ>_model.fbx・<名前>_<キャラ>_anim.fbx と <名前>_preview.mp4）
   *   ・ブラウザは、読み込んだ動画から「入っていたフォルダ」を教えてくれない。そのため、はじめてのフォルダでは、フォルダを選んでもらう
   *     （Chrome / Edge では、クリップのあるフォルダから選ぶ画面が始まる。選んだフォルダは IndexedDB に覚えて、次からは聞かない）
   *   ・渡し方：開いたタブから「準備できた」の知らせ（postMessage）を受けて、File をそのまま送る（コピーはしない。同じサイトの中だけ）
   *   ・いっしょに、クリップのフレームレートと、いま映っているフレーム（0 から）を渡す。MotionCheck 3D は、それに合わせて開く
   *   ・MotionCheck 3D の「現在の画像を送る」で届いた絵（mc3d-image）は、同じフレームの位置に、参考画として置く（下の mc3dPlaceImage）
   *   ・MotionCheck 3D の「範囲の動画を送る」で届いた動画（mc3d-video。イン点〜アウト点をレンダリングしたもの）は、
   *     はじめのフレームと同じ位置に、クリップとして置く（下の mc3dPlaceVideo）
   *   ・フレームの連動（mc3d-frame・mc3d-link）：止まっているとき（コマ送り・スクラブ・停止した位置）のフレームを、たがいに合わせる（下の「フレームを連動する」）
   */
  const MC3D_DIRS_KEY = 'mc3d.dirs';
  const MC3D_DIRS_MAX = 8;
  let mc3dWin = null, mc3dSend = null; // mc3dSend: { key, files, from, clipId, fps, frame }
  const mc3dStem = (n) => String(n || '').replace(/\.[^.\\/]+$/, '');
  function mc3dBaseName(c) {
    const raw = c.seq && !isMovSeq(c) && !isComp(c) ? String(c.seq.name || '').replace(/[_.\-\s]+$/, '') : mc3dStem(c.file ? c.file.name : c.name);
    return raw.replace(/_preview$/i, '') || raw;
  }
  function mc3dMatches(fileName, base) {
    if (!/\.fbx$/i.test(fileName) || !base) return false;
    const s = mc3dStem(fileName).toLowerCase(), b = base.toLowerCase();
    return s === b || s.startsWith(b + '_');
  }
  async function mc3dKnownDirs() {
    try { const a = await kvGet(MC3D_DIRS_KEY); return Array.isArray(a) ? a.filter((h) => h && h.kind === 'directory') : []; } catch { return []; }
  }
  async function mc3dRemember(dir) {
    try {
      const out = [dir];
      for (const d of await mc3dKnownDirs()) {
        if (out.length >= MC3D_DIRS_MAX) break;
        if (!(await d.isSameEntry(dir).catch(() => false))) out.push(d);
      }
      await kvSet(MC3D_DIRS_KEY, out);
    } catch { /* 覚えられない環境：このページを開いている間だけ */ }
  }
  // クリップのファイルが、このフォルダのすぐ下にあるか
  async function mc3dDirHolds(dir, file, fh) {
    try {
      if (fh) { const p = await dir.resolve(fh); return !!p && p.length === 1; }
      await dir.getFileHandle(file.name);
      return true;
    } catch { return false; }
  }
  async function mc3dReadable(dir) {
    try {
      let p = await dir.queryPermission({ mode: 'read' });
      if (p !== 'granted') p = await dir.requestPermission({ mode: 'read' });
      return p === 'granted';
    } catch { return false; }
  }
  async function mc3dListFbx(dir, base) {
    const out = [];
    for await (const h of dir.values()) {
      if (h.kind !== 'file' || !mc3dMatches(h.name, base)) continue;
      const f = await h.getFile().catch(() => null);
      if (f) out.push(f);
    }
    return out;
  }
  // フォルダを選べないブラウザ（Firefox・Safari など）：ふつうの「フォルダを選ぶ」画面で、フォルダのすぐ下のファイルを受け取る
  function mc3dClassicPick() {
    return new Promise((resolve) => {
      const inp = el('input', { type: 'file', hidden: '' });
      inp.webkitdirectory = true; inp.multiple = true;
      document.body.append(inp);
      const done = (v) => { inp.remove(); resolve(v); };
      inp.addEventListener('change', () => done(Array.from(inp.files).filter((f) => (f.webkitRelativePath || '').split('/').length <= 2)));
      inp.addEventListener('cancel', () => done(null));
      inp.click();
    });
  }
  function mc3dLaunch() {
    if (!mc3dSend) return false;
    const page = location.protocol === 'file:' ? 'motion-3d/index.html' : 'motion-3d/';
    const w = window.open(`${page}?from=video&k=${mc3dSend.key}`, 'motioncheck3d');
    if (!w) return false;
    mc3dWin = w;
    try { w.focus(); } catch { /* 前面にできない環境 */ }
    return true;
  }
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || e.origin !== location.origin) return;
    if (!mc3dSend || d.key !== mc3dSend.key || e.source !== mc3dWin) return;
    if (d.type === 'mc3d-ready') {
      // 開いたタブを読み込み直したときも、同じ知らせが来るので、もう一度渡す（そのときは、いまのフレームに合わせる）
      const { key, files, from, fps } = mc3dSend;
      const now = mc3dLinkFrame();
      const frame = now != null ? now : mc3dSend.frame;
      mc3dLink.ready = false; mc3dLink.pending = null;
      e.source.postMessage({ type: 'mc3d-open', key, files, from, fps, frame, link: mc3dLink.on }, location.origin);
    } else if (d.type === 'mc3d-synced') {
      // MotionCheck 3D が FBX を読み終えて、d.frame のフレームで待っている。ここから連動を始める（読み込みの間に動かしていたら、次の描き直しで送る）
      mc3dLink.ready = true; mc3dLink.pending = null;
      mc3dLink.last = isFinite(d.frame) ? Math.round(d.frame) : null;
    } else if (d.type === 'mc3d-frame') {
      // 届いたフレームは、次の描き直しのときに合わせる（続けて届いたら、最後の 1 つだけ）
      if (mc3dLink.on && mc3dLink.ready && isFinite(d.frame)) mc3dLink.pending = d.frame;
    } else if (d.type === 'mc3d-link') {
      setMc3dLink(!!d.on, true);
    } else if (d.type === 'mc3d-image') {
      mc3dPlaceImage(d).then(
        (text) => e.source.postMessage({ type: 'mc3d-image-done', key: d.key, id: d.id, ok: true, text }, location.origin),
        (err) => { console.error(err); e.source.postMessage({ type: 'mc3d-image-done', key: d.key, id: d.id, ok: false, text: String((err && err.message) || err) }, location.origin); },
      );
    } else if (d.type === 'mc3d-video') {
      mc3dPlaceVideo(d).then(
        (text) => e.source.postMessage({ type: 'mc3d-video-done', key: d.key, id: d.id, ok: true, text }, location.origin),
        (err) => { console.error(err); e.source.postMessage({ type: 'mc3d-video-done', key: d.key, id: d.id, ok: false, text: String((err && err.message) || err) }, location.origin); },
      );
    }
  });
  // MotionCheck 3D のフレーム（0 から）と同じ、元のクリップのフレームが映る、タイムラインの時刻。分からなければ null
  //   （クリップがタイムラインに無い・そのフレームを使っていないとき）
  function mc3dFrameTime(c, frame) {
    if (!c || !allClips().includes(c) || !isFinite(frame)) return null;
    buildPieces();
    const b = srcBounds(c);
    const f = clamp(Math.round(frame), 0, b.length - 2);
    const srcT = b[f] + 0.0006;
    const p = trackOf(c).pieces.find((q) => q.clip === c && q.type === 'play' && srcT >= q.srcStart - EPS && srcT < q.srcEnd - EPS);
    return p ? outTimeInPiece(p, b[f]) : null;
  }
  // 元のクリップがタイムラインに無いとき（左の「ソース」に素材があるだけ・消したあと）の、置く時刻。
  //   タイムラインの頭を、クリップの頭（フレーム 0）とみなす（＝ クリップを、頭から 1 倍の速さで並べたときと同じ位置）。
  //   クリップのフレームの区切りが分かればそれを使い、分からなければ、3D の fps（無ければ、編集の fps）で数える
  function mc3dHeadTime(c, frame, fps) {
    if (!isFinite(frame)) return null;
    const f = Math.max(0, Math.round(frame));
    if (c && c.ready && !c.still) {
      const b = srcBounds(c);
      if (f <= b.length - 2) return b[f];
    }
    return f / (+fps > 0 ? +fps : settings.fps);
  }
  // 3D のフレームを置く時刻を決める。{ T, how }
  //   how：'match' = 元のクリップの同じフレームの位置 / 'head' = タイムラインの頭から数えた位置（クリップがタイムラインに無い）
  //        'now' = いまの位置（クリップはあるが、そのフレームを使っていない・フレームが分からない）
  function mc3dWhere(c, d) {
    let T = mc3dFrameTime(c, d.frame);
    if (T != null) return { T: snapOut(T), how: 'match' };
    if (!(c && allClips().includes(c))) {
      T = mc3dHeadTime(c, d.frame, d.fps);
      if (T != null) return { T: snapOut(T), how: 'head' };
    }
    return { T: snapOut(refStartTime()), how: 'now' };
  }
  const mc3dWhereNote = (how) => (how === 'match' ? '' : how === 'head'
    ? '（元のクリップがタイムラインに無いので、タイムラインの頭から数えた位置）'
    : '（同じフレームの位置が分からなかったので、いまの位置）');
  // MotionCheck 3D から届いた動画（イン点〜アウト点をレンダリングしたもの）を、クリップとして置く
  //   位置：3D のはじめのフレーム（d.frame。0 から）と同じ、元のクリップのフレームが映る所
  //     （クリップがタイムラインに無いときは、タイムラインの頭から数えた位置。そのフレームを使っていないときは、いまの位置）
  //   段：元のクリップの段とは別の、上の段（C。クリップが C にあるときは B）
  //   そこに、参考画か、前に MotionCheck 3D から届いた動画があるとき：同じ位置から始まっていれば、置き換える。
  //     途中なら、そこで前のものを切って置く（前に届いた動画は、速さ・静止・逆再生を変えていないときだけ。変えてあれば、そのあとに置く）
  //   ほかのクリップの途中なら、そのクリップのあとに置く
  //   置いた直後が空白なら、その空白を、置いた長さだけ縮める（後ろのクリップの時刻を変えないため）
  async function mc3dPlaceVideo(d) {
    if (!(d.file instanceof Blob)) throw new Error('動画を受け取れませんでした');
    if (liveRec()) throw new Error('MotionCheck Video が録画中のため、置けません（録画を終えてから送ってください）');
    stop();
    const file = d.file instanceof File ? d.file : new File([d.file], 'motioncheck3d.mp4', { type: d.file.type || 'video/mp4' });
    const src = clipById.get(mc3dSend.clipId);
    const onTimeline = !!src && allClips().includes(src);
    const where = mc3dWhere(src, d);
    let T = where.T;
    const trackId = onTimeline && src.track === 'C' ? 'B' : 'C';
    const tr = trackById(trackId);
    const blank = await blankFile();
    buildPieces();
    commit();
    const list = tr.clips;
    let acc = 0, at = null, note = '';
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const len = clipOutDuration(c);
      if (T < acc + len - EPS) {
        // 前に届いた動画（速さ・静止・逆再生を変えていないもの）の途中なら、そこに当たる、元のフレームの区切り
        const plain = c.mc3d && c.ready && !c.keys.length && c.startSpeed === 1 && !c.holdStart && !c.holdEnd && !c.reverse;
        const cutAt = plain ? srcBounds(c)[nearestBound(c, c.in + (T - acc))] : null;
        if (T <= acc + EPS) {
          at = i;
          // 同じ位置から始まる参考画・前に届いた動画は、同じ長さの空白に置き換える（その空白は、下で、置いた長さだけ縮む）
          if (!c.gap && (c.still || c.mc3d)) { list.splice(i, 1, makeStillClip(blank, len, tr, true)); note = '（前に置いたものと置き換えました）'; }
        } else if (c.still || c.gap) {
          // 参考画・空白の途中：そこで切って、残りを空白にする
          setStillDuration(c, T - acc);
          list.splice(i + 1, 0, makeStillClip(blank, acc + len - T, tr, true));
          at = i + 1;
        } else if (cutAt != null && cutAt > c.in + EPS && cutAt < c.out - EPS) {
          // 前に届いた動画の途中：そこでアウト点を打って、残りを空白にする
          c.out = cutAt;
          T = snapOut(acc + clipOutDuration(c));
          if (acc + len - T > 1e-3) list.splice(i + 1, 0, makeStillClip(blank, acc + len - T, tr, true));
          at = i + 1;
          note = '（前に置いた動画は、ここまでにしました）';
        } else {
          at = i + 1;
          note = `（${c.name} の途中だったため、そのあと ${fmt(acc + len)} に置きました）`;
          T = acc + len;
        }
        break;
      }
      acc += len;
    }
    if (at === null) {
      if (T - acc > 1e-3) list.push(makeStillClip(blank, T - acc, tr, true));
      at = list.length;
    }
    const c = createClip(file, null);
    c.track = trackId;
    c.mc3d = true; // MotionCheck 3D から届いた動画（もう一度届いたときに、置き換える目印）
    c.memo = `MotionCheck 3D（${mc3dSend.from}）のフレーム ${Math.round(d.frame) || 0} から ${Math.round(d.frames) || '?'} フレーム`;
    list.splice(at, 0, c);
    tr.visible = true;
    const loaded = hookClip(c);
    refreshAll();
    await Promise.race([loaded, new Promise((r) => setTimeout(r, 30000))]);
    const i = list.indexOf(c);
    if (!c.ready) {
      // 読み込めなかった：置いたものを外す（置き換えた分などは、「元に戻す」で戻せる）
      if (i >= 0) list.splice(i, 1);
      refreshAll();
      throw new Error('届いた動画を読み込めませんでした（このブラウザで再生できない形式かもしれません）');
    }
    if (i >= 0) {
      const next = list[i + 1];
      if (next && next.gap) {
        const rest = clipOutDuration(next) - clipOutDuration(c);
        if (rest > 1e-3) setStillDuration(next, rest); else list.splice(i + 1, 1);
      }
    }
    for (const x of tr.clips) updateClipGain(x);
    refreshAll();
    if (state.mode !== 'program') setMode('program');
    seekProgram(T);
    const n = clipOutFrames(c);
    const text = `タイムライン ${trackId} の ${Math.round(T * settings.fps) + 1} フレーム目に、動画（${n} フレーム）を置きました${note}${mc3dWhereNote(where.how)}`;
    toast(`MotionCheck 3D の動画（${n} フレーム）を、タイムライン ${trackId} の ${Math.round(T * settings.fps) + 1} フレーム目に置きました${note}`, null, 4000);
    return text;
  }
  // MotionCheck 3D から届いた絵を、参考画として置く
  //   位置：3D のフレーム（0 から）と同じ、元のクリップのフレームが映る所
  //     （クリップがタイムラインに無いときは、タイムラインの頭から数えた位置。そのフレームを使っていないときは、いまの位置）
  //   段：元のクリップの段とは別の、上の段（C。クリップが C にあるときは B）
  //   長さ：元のクリップの終わりまで（その段の次のクリップにぶつかるときは、その手前まで）。前に送った絵の途中なら、そこで切り替える
  async function mc3dPlaceImage(d) {
    if (!(d.file instanceof Blob)) throw new Error('絵を受け取れませんでした');
    if (liveRec()) throw new Error('MotionCheck Video が録画中のため、置けません（録画を終えてから送ってください）');
    stop();
    const file = d.file instanceof File ? d.file : new File([d.file], 'motioncheck3d.png', { type: 'image/png' });
    const c = clipById.get(mc3dSend.clipId);
    const onTimeline = !!c && allClips().includes(c);
    buildPieces();
    const where = mc3dWhere(c, d);
    const T = where.T;
    let trackId = onTimeline && c.track === 'C' ? 'B' : 'C';
    // その位置に、MotionCheck 3D から届いた動画があるときは、空いている別の段に置く（絵を差し込んで、動画を後ろへ押し出さないため）
    const hasMc3dVideo = (id) => { const tr = trackById(id); const i = trackPieceAt(tr, T + 0.0006); return i >= 0 && !!tr.pieces[i].clip.mc3d; };
    if (hasMc3dVideo(trackId)) {
      const other = ['C', 'B'].find((id) => id !== trackId && !(onTimeline && id === c.track) && !hasMc3dVideo(id));
      if (other) trackId = other;
    }
    let D = refDefaultDuration(T, trackId).d;
    if (onTimeline) { const end = clipStartOut(c) + clipOutDuration(c); if (end - T > 0.5 / settings.fps) D = end - T; }
    // その段の、次のクリップ（空白ではないもの）の手前まで
    let acc = 0;
    for (const x of trackById(trackId).clips) {
      if (!x.gap && acc > T + EPS) { D = Math.min(D, acc - T); break; }
      acc += clipOutDuration(x);
    }
    const r = await placeReference(file, trackId, T, D, false, `MotionCheck 3D（${mc3dSend.from}）`, { overStill: true, quiet: true });
    const text = `タイムライン ${trackId} の ${Math.round(r.T * settings.fps) + 1} フレーム目に、参考画として置きました${r.note}${mc3dWhereNote(where.how)}`;
    toast('MotionCheck 3D の絵を、' + text, null, 4000);
    return text;
  }
  async function openInMotion3D() {
    if (liveRec()) { toast('録画中は、ほかのページを開けません（録画を終えてから開いてください）'); return; }
    const c = selectedClip();
    if (!c || c.gap) { toast('先に、クリップを選んでください'); return; }
    const file = c.seq ? (c.seq.files && c.seq.files[0]) : c.file;
    const base = mc3dBaseName(c);
    if (!file || !base) { toast('このクリップは、元のファイルの名前が分かりません'); return; }
    const fh = fileHandles.get(file) || null;
    const useHandles = !!window.showDirectoryPicker && window.self === window.top && !(desktop && desktop.fs);
    let fbxs = null, where = '';
    try {
      if (useHandles) {
        // 1) フォルダごと読み込んだクリップ・前に選んだフォルダ
        let dir = fileDirs.get(file) || null;
        if (!dir && fh) {
          for (const d of await mc3dKnownDirs()) { if (await mc3dDirHolds(d, file, fh)) { dir = d; break; } }
        }
        if (dir && !(await mc3dReadable(dir))) dir = null;
        // 2) はじめてのフォルダ：選んでもらう（クリップのあるフォルダから始まる）
        if (!dir) {
          toast(`「${file.name}」が入っているフォルダを選んでください\n（同じフォルダは、次から聞きません）`, null, 8000);
          try { dir = await window.showDirectoryPicker(fh ? { mode: 'read', startIn: fh } : { id: 'motioncheck-3d', mode: 'read', startIn: 'videos' }); }
          catch (e) {
            if (e && e.name === 'AbortError') { toast('やめました'); return; }
            throw e;
          }
          if (await mc3dDirHolds(dir, file, fh)) { fileDirs.set(file, dir); await mc3dRemember(dir); }
        }
        where = dir.name;
        fbxs = await mc3dListFbx(dir, base);
      } else {
        toast(`「${file.name}」が入っているフォルダを選んでください`, null, 8000);
        const all = await mc3dClassicPick();
        if (!all) return;
        where = ((all[0] && all[0].webkitRelativePath) || '').split('/')[0] || '選んだフォルダ';
        fbxs = all.filter((f) => mc3dMatches(f.name, base));
      }
    } catch (e) {
      console.error(e);
      showMessage('フォルダを読めませんでした: ' + ((e && e.message) || e));
      return;
    }
    if (!fbxs.length) {
      showMessage(`フォルダ「${where}」に、「${base}」で始まる FBX が見つかりませんでした。\n\n探す名前：${base}.fbx、${base}_camera.fbx、${base}_bg.fbx、${base}_◯◯_model.fbx、${base}_◯◯_anim.fbx など\n（クリップ「${file.name}」と同じフォルダに置いてください）`);
      return;
    }
    fbxs.sort((a, b) => a.name.localeCompare(b.name));
    // フレームレートと、いま映っているフレーム（0 から）も渡す
    const fps = !c.still && srcFps(c) ? srcFps(c) : null;
    const frame = c.ready && !c.still ? srcFrameAt(c, vTime(c.video)) : 0;
    mc3dSend = { key: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), files: fbxs, from: file.name, clipId: c.id, fps, frame };
    mc3dLink.ready = false; mc3dLink.pending = null; mc3dLink.last = null; // 連動は、MotionCheck 3D が読み終えてから
    if (mc3dLaunch()) { toast(`MotionCheck 3D で FBX ${fbxs.length} 件を開きます${fps ? `（${fps}fps・${frame + 1} フレーム目）` : ''}`); return; }
    // フォルダを選んだあとは、ブラウザが新しいタブを止めることがある。ボタンを押してもらって開く
    if (await askDialog(`FBX が ${fbxs.length} 件見つかりました。\n\n${fbxs.map((f) => '・' + f.name).join('\n')}`, 'MotionCheck 3D を開く')) {
      if (!mc3dLaunch()) showMessage('MotionCheck 3D のタブを開けませんでした。ブラウザのポップアップの設定で、このサイトを許可してください。');
    }
  }
  $('#mc3dBtn').addEventListener('click', openInMotion3D);
  /*
   * フレームを連動する（MotionCheck 3D と）
   *   「MotionCheck 3D で開く」で開いたクリップのフレーム（元の動画の、0 から数えた番号）と、MotionCheck 3D のフレームを、同じ番号に合わせる。
   *   ・合わせるのは、止まっているときだけ（コマ送り・スクラブ・再生を止めた位置）。再生中は、送らないし、届いても動かさない
   *     （再生中に 1 コマごとに合わせると、動画の位置合わせと 3D の描き直しが重なって、どちらも引っかかるため）。止めると、止めた位置を送る
   *   ・ソース表示：そのクリップを選んでいるとき。コンポジション表示：いまの位置に、そのクリップが映っているとき（トリム・速さの変更・静止・逆再生は、区間から元のフレームを求める）
   *   ・届いたフレームへ動かした結果は、送り返さない（フレームレートがちがうときなどに、たがいに引っぱり合わないように）
   *   ・録画・レンダリングの間は、休む。MotionCheck 3D が FBX を読み終える（mc3d-synced が届く）までも、送らない
   *   ・オン / オフは、どちらの画面でも切り替えられる（mc3d-link で相手にも伝える）。このブラウザに覚えておく
   */
  const MC3D_LINK_KEY = 'checkEditor.mc3dLink';
  const mc3dLink = { on: (() => { try { return localStorage.getItem(MC3D_LINK_KEY) !== '0'; } catch { return true; } })(), last: null, pending: null, ready: false }; // ready：MotionCheck 3D が読み終えて、待っている
  const mc3dAlive = () => { try { return !!(mc3dSend && mc3dWin && !mc3dWin.closed); } catch { return false; } };
  function mc3dPost(msg) {
    try { mc3dWin.postMessage({ ...msg, key: mc3dSend.key }, location.origin); return true; } catch { return false; }
  }
  function mc3dLinkClip() {
    const c = mc3dSend ? clipById.get(mc3dSend.clipId) : null;
    return c && !c.still && !c.gap && c.ready && allClips().includes(c) ? c : null;
  }
  // 連動しているクリップの、いま映っているフレーム（0 から）。そのクリップが映っていないときは null
  function mc3dLinkFrame() {
    const c = mc3dLinkClip();
    if (!c) return null;
    if (state.mode === 'source') return selectedClip() === c ? srcFrameAt(c, vTime(c.video)) : null;
    const tr = trackById(c.track);
    if (!tr || !tr.pieces) return null;
    const i = trackPieceAt(tr, state.progT);
    const p = i >= 0 ? tr.pieces[i] : null;
    return p && p.clip === c ? srcFrameAt(c, srcTimeInPiece(p, state.progT)) : null;
  }
  // 届いたフレームへ動かす（そのフレームを使っていない・クリップがタイムラインに無いときは、動かさない）
  function mc3dApplyFrame(frame) {
    const c = mc3dLinkClip();
    if (!c) return;
    const b = srcBounds(c);
    const f = clamp(Math.round(frame), 0, b.length - 2);
    if (mc3dLinkFrame() === f) return;
    if (state.mode === 'source') { if (selectedClip() === c) seekSource(b[f]); return; }
    const tr = trackById(c.track);
    if (!tr) return;
    buildPieces();
    const srcT = b[f] + 0.0006;
    const p = tr.pieces.find((q) => q.clip === c && q.type === 'play' && srcT >= q.srcStart - EPS && srcT < q.srcEnd - EPS);
    if (!p) return;
    // 完成動画のフレームの境目のうち、そのフレームが映る所（境目に丸めて 1 つ前のフレームになったら、次の境目）
    const fps = settings.fps, end = p.outStart + p.outDur - 0.5 / fps;
    let T = clamp(snapOut(outTimeInPiece(p, b[f])), p.outStart, Math.max(p.outStart, snapOut(end)));
    if (!p.rev && srcFrameAt(c, srcTimeInPiece(p, T)) < f && T + 1 / fps < end + EPS) T += 1 / fps;
    seekProgram(T);
  }
  // 画面の描き直しのたびに呼ぶ（loop）
  function mc3dLinkTick() {
    if (!mc3dSend || !mc3dLink.ready) return;
    if (!mc3dLink.on || state.exporting || isPlayingNow()) { mc3dLink.pending = null; return; }
    if (mc3dLink.pending != null) {
      const f = mc3dLink.pending;
      mc3dLink.pending = null;
      mc3dApplyFrame(f);
      mc3dLink.last = mc3dLinkFrame();
      return;
    }
    const f = mc3dLinkFrame();
    if (f == null || f === mc3dLink.last || !mc3dAlive()) return;
    mc3dLink.last = f;
    mc3dPost({ type: 'mc3d-frame', frame: f });
  }
  // remote：MotionCheck 3D の側で切り替えた（こちらからは送り返さない）
  function setMc3dLink(on, remote) {
    mc3dLink.on = !!on;
    mc3dLink.pending = null;
    // オンにした側のフレームに、相手が合わせる
    mc3dLink.last = remote ? mc3dLinkFrame() : null;
    $('#mc3dLink').checked = mc3dLink.on;
    try { localStorage.setItem(MC3D_LINK_KEY, mc3dLink.on ? '1' : '0'); } catch { /* 覚えられない環境 */ }
    if (!remote && mc3dAlive()) mc3dPost({ type: 'mc3d-link', on: mc3dLink.on });
    toast('MotionCheck 3D とのフレームの連動：' + (mc3dLink.on ? 'オン' : 'オフ') + (remote ? '（MotionCheck 3D で切り替え）' : ''));
  }
  $('#mc3dLink').checked = mc3dLink.on;
  $('#mc3dLink').addEventListener('change', (e) => { setMc3dLink(e.target.checked, false); e.target.blur(); });
  // claude.ai のページ（アーティファクト）には MotionCheck 3D が入っていないので、出さない
  if (hosted) { $('#mc3dBtn').hidden = true; $('#mc3dLinkRow').hidden = true; }
  // ====================================================================
  // プロジェクトの保存・読み込み
  // ====================================================================
  /*
   * プロジェクトファイル（.mcvproj。中身は JSON）には「編集の内容」だけを入れる。動画そのものは入れない。
   *   動画の場所：Chrome / Edge では、読み込んだときのファイルハンドル（FileSystemFileHandle。PNG 連番はフォルダ）を、
   *     このブラウザの IndexedDB に、プロジェクトの id ごとに覚えておく。開くときは、読む許可をもらって読み直す。
   *   覚えていないとき（別のパソコン・Safari・Firefox・スマホ、ファイルを動かした）は、動画を選び直してもらい、名前で合わせる。
   *   参考画（静止画）は小さいので、プロジェクトファイルの中に入れる。空白は作り直す。
   * 入れないもの：鉛筆の書き込み、構図ガイド・重ねて表示などの画面の設定、録画の設定（このブラウザの設定のまま）。
   */
  const PROJ_EXT = '.mcvproj';
  const PROJ_FORMAT = 8; // 8：クリップのマスク（1211w から。使っていないプロジェクトは、これまでどおり 1〜7 で保存する）。7：クリップの不透明度（1211f から。使っていないプロジェクトは、これまでどおり 1〜6 で保存する）。6：プロジェクトの素材（1211e から。使っていないプロジェクトは、これまでどおり 1〜5 で保存する）。5：音量のアニメーション（1211b から。使っていないプロジェクトは、これまでどおり 1〜4 で保存する）。4：音声ファイル（1211a から。使っていないプロジェクトは、これまでどおり 1〜3 で保存する）。3：足したトラック（1210zz から。足していないプロジェクトは、これまでどおり 1・2 で保存する）。2：音の分離（1210zg から）。分離を使っていないプロジェクトは、これまでどおり 1 で保存する（前の版でも開ける）
  const PROJ_TYPES = [{ description: 'MotionCheck Video プロジェクト', accept: { 'application/json': [PROJ_EXT] } }];
  const VIDEO_EXTS = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.ogv', '.avi'], AUDIO_EXTS = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac'];
  const project = { id: null, name: '', handle: null, dirty: false, dir: null }; // dir：プロジェクトファイルのあるフォルダ（貼り付けた静止画の保存先。1210zn から）
  const fileHandles = new WeakMap(); // File → FileSystemFileHandle
  const fileDirs = new WeakMap();    // File → 入っているフォルダ（FileSystemDirectoryHandle）。PNG 連番の場所として覚える
  // ファイルの場所（ハンドル）を受け取れるか：Chrome / Edge で、このページを直接開いているとき（スマホ用の画面では、端末のふつうの選択画面を使う）
  const canPickHandles = () => !!window.showOpenFilePicker && window.self === window.top && !(desktop && desktop.fs) && !document.body.classList.contains('mobile');
  const canPickProject = () => !!window.showSaveFilePicker && !!window.showOpenFilePicker && window.self === window.top && !(desktop && desktop.fs);
  const OPEN_TYPES = [{ description: 'MotionCheck Video プロジェクト・OTIO', accept: { 'application/json': [PROJ_EXT, '.otio'] } }]; // 開くとき：OTIO（.otio）も選べる（1210zp から）
  const isProjectFile = (f) => /\.(mcvproj|otio)$/i.test(f.name);
  const newProjId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const relDir = (f) => (f.webkitRelativePath || '').replace(/[^/]*$/, '');

  // プロジェクトの名前：ブラウザのタブ（ページのタイトル）に出す。上のバーには、幅に余裕があるときだけ出す。
  // 保存していない変更があるときは、名前と「保存」ボタンに ＊ を付ける
  const BASE_TITLE = document.title;
  const SAVE_TITLE = $('#saveProjectBtn').title;
  function renderProjectName() {
    const n = $('#projName'), dirty = !!project.name && project.dirty;
    n.hidden = !project.name;
    n.textContent = project.name ? project.name + (dirty ? ' ＊' : '') : '';
    const tip = project.name ? `プロジェクト「${project.name}」${dirty ? '：保存していない変更があります' : '：保存済み'}` : '';
    n.title = tip;
    $('#saveDirty').hidden = !dirty;
    $('#projNameM').textContent = n.textContent;
    $('#saveProjectBtn').title = tip ? `${tip}\n${SAVE_TITLE}` : SAVE_TITLE;
    document.title = project.name ? `${project.name}${dirty ? ' ＊' : ''} — ${BASE_TITLE}` : BASE_TITLE;
  }
  function markProjectDirty() {
    if (project.dirty) return;
    project.dirty = true;
    if (project.name) renderProjectName();
  }

  // ---- 読み込むときに、ファイルの場所も受け取る（Chrome / Edge）
  async function handlesToFiles(hs) {
    const out = [];
    for (const h of hs) {
      const f = await h.getFile().catch(() => null);
      if (f) { fileHandles.set(f, h); out.push(f); }
    }
    return out;
  }
  // フォルダの中のファイルを集める（下のフォルダも）。webkitRelativePath は、連番をフォルダごとに分けるのに使う。
  // wanted（名前の Set）を渡すと、その名前のファイルだけを集める
  async function walkDirHandle(dir, path, out = [], wanted = null, depth = 0) {
    const here = path + dir.name + '/';
    for await (const h of dir.values()) {
      if (h.kind === 'file') {
        if (wanted && !wanted.has(h.name)) continue;
        const f = await h.getFile().catch(() => null);
        if (!f) continue;
        try { Object.defineProperty(f, 'webkitRelativePath', { value: here + f.name }); } catch { /* 読み取り専用 */ }
        fileHandles.set(f, h);
        fileDirs.set(f, dir);
        out.push(f);
      } else if (depth < 8) await walkDirHandle(h, here, out, wanted, depth + 1);
    }
    return out;
  }
  let pickBypass = false; // true の間は、ふつうのファイル選択をそのまま出す
  const classicPick = (sel) => { pickBypass = true; try { $(sel).click(); } finally { pickBypass = false; } };
  async function pickFilesWithHandles() {
    let hs;
    try {
      hs = await window.showOpenFilePicker({
        id: 'motioncheck-add', multiple: true, startIn: 'videos',
        types: [{ description: '動画・PNG 連番・静止画・音声・プロジェクト', accept: { 'application/json': [PROJ_EXT], 'video/*': VIDEO_EXTS, 'audio/*': AUDIO_EXTS, 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'] } }],
      });
    } catch (e) {
      if (!(e && e.name === 'AbortError')) classicPick('#fileInput'); // 使えない環境：ふつうの選択画面へ
      return;
    }
    addFiles(await handlesToFiles(hs), false, true);
  }
  async function pickDirWithHandles() {
    let dir;
    try { dir = await window.showDirectoryPicker({ id: 'motioncheck-seq', mode: 'read', startIn: 'videos' }); }
    catch (e) {
      if (!(e && e.name === 'AbortError')) classicPick('#seqDirInput');
      return;
    }
    addFiles(await walkDirHandle(dir, ''));
  }

  // ---- 保存
  const readDataUrl = (file) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(file);
  });
  function dataUrlFile(url, name) {
    const i = typeof url === 'string' && url.startsWith('data:') ? url.indexOf(',') : -1;
    if (i < 0) return null;
    const head = url.slice(5, i);
    try {
      const bin = /;base64$/i.test(head) ? atob(url.slice(i + 1)) : decodeURIComponent(url.slice(i + 1));
      const a = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k);
      return new File([a], name, { type: head.replace(/;.*$/, '') || 'image/png' });
    } catch { return null; }
  }
  // いまの編集内容を、プロジェクトファイルの中身にする。
  //   handles: 覚えておくファイルの場所（media の id → ハンドル）／ lost: 場所を覚えられなかったものの名前
  //   res: media の id → そのファイル（compOpen などに渡す形）
  //   part（1211u から。「まとめる」）：全体ではなく、選んだものだけの中身にする。時刻は、t0 から数える
  //     { t0, size: [W, H], tracks: [{ id, visible, opacity, muted, list: [クリップ または 空白のフレーム数] }], sounds, texts }
  async function projectDoc(part = null) {
    buildPieces();
    const media = [], handles = {}, lost = [], midOf = new Map(), pmIds = new Set(), res = new Map();
    const mediaOf = async (c) => {
      if (midOf.has(c.file)) return midOf.get(c.file);
      const mid = 'm' + (media.length + 1) + Math.random().toString(36).slice(2, 7);
      midOf.set(c.file, mid);
      res.set(mid, { state: 'ok', file: c.file, ...(c.seq && !c.still && !isComp(c) ? { files: c.seq.files, seq: c.seq } : {}) });
      if (c.still) media.push(Object.assign({ id: mid, kind: 'image', name: c.name, data: await readDataUrl(c.file) }, pasted.has(c.file) ? { paste: 1 } : null)); // paste：貼り付けた静止画（1210zn から）
      else if (c.seq && !isMovSeq(c) && !isComp(c)) {
        const files = c.seq.files;
        media.push({ id: mid, kind: 'seq', name: c.seq.name, fps: c.seq.fps, files: files.map((f) => f.name), size: c.seq.size });
        const dir = fileDirs.get(files[0]);
        if (dir && files.every((f) => fileDirs.get(f) === dir)) handles[mid] = dir; else lost.push(c.seq.name);
      } else if (nests.has(c.file)) {
        const n = nests.get(c.file);
        media.push({ id: mid, kind: 'nest', name: n.name, key: n.key, modified: n.mtime || 0, doc: n.doc, ...(n.clear ? { clear: 1 } : {}), ...(n.video ? { video: 1 } : {}), ...(n.made ? { made: 1 } : {}) }); // 中のプロジェクトは、編集の内容を、そのまま入れる
        if (n.handle) handles[mid] = n.handle;
        if (n.res) for (const [k, r] of n.res) res.set(`${mid}/${k}`, r);
        for (const m of flatMedia(n.doc)) { if (n.handles[m.id]) handles[`${mid}/${m.id}`] = n.handles[m.id]; else if (needsFile(m)) lost.push(`${m.name}（${n.name} の中）`); }
      } else {
        media.push({ id: mid, kind: isSoundFile(c.file) ? 'audio' : 'video', name: c.file.name, size: c.file.size, modified: c.file.lastModified || 0, ...(isMovSeq(c) && c.seq.mov.mode !== 'auto' ? { alpha: c.seq.mov.mode } : {}) }); // alpha：QuickTime のアルファの読み方
        const h = fileHandles.get(c.file);
        if (h) handles[mid] = h; else lost.push(c.file.name);
      }
      return mid;
    };
    const clipDoc = async (c) => {
      const d = {
        dur: clipOutDuration(c), in: c.in, out: c.out, startSpeed: c.startSpeed, holdStart: c.holdStart, holdEnd: c.holdEnd,
        keys: c.keys.map(({ id, ...k }) => k), muted: !!c.muted, volume: c.volume, flipH: !!c.flipH, flipV: !!c.flipV, reverse: !!c.reverse,
        tf: { ...c.tf }, tfKeys: c.tfKeys.map(({ id, ...k }) => k), key: { ...c.key },
      };
      if (c.op !== 1) d.op = c.op;
      if (c.opKeys.length) d.opKeys = c.opKeys.map((k) => [k.t, k.v]);
      if (c.marks.length && !c.gap) d.marks = markDoc(c.marks); // マーク（1211n から）。それより前の版では、読み飛ばされる
      if (c.sep) d.sep = c.sep; // 音を分離している（組の id）
      if (c.pm && window.PersonMask.get(c.pm.id)) { d.pm = { ...c.pm }; pmIds.add(c.pm.id); } // 人物マスクの設定（中身は doc.personMasks）
      if (c.gap) d.gap = true;
      else {
        if (hasMask(c)) d.mask = copyMask(c.mask);
        d.media = await mediaOf(c);
        d.duration = c.duration;
        if (c.still) d.still = true;
        if (c.memo) d.memo = c.memo;
        if (c.mc3d) d.mc3d = true;
        if (c.ink) d.ink = true; // 鉛筆の書き込みを、静止画として置いたもの
      }
      return d;
    };
    const txts = part ? part.texts : texts, sounds = part ? part.sounds : aclips, t0 = part ? part.t0 : 0;
    const doc = {
      app: 'MotionCheck Video', format: 1, build: BUILD, saved: new Date().toISOString(), id: part ? newProjId() : project.id,
      settings: { res: settings.res, customW: settings.customW, customH: settings.customH, fit: settings.fit, fps: settings.fps, noAudio: !!settings.noAudio },
      active: activeTid, stack: stackOrder.slice(), progT: state.progT,
      tracks: [], media,
      texts: txts.map(({ id, ...x }) => (part ? { ...x, t0: x.t0 - t0 } : x)), textVisible: textTool.visible,
    };
    if (part) {
      const ids = part.tracks.map((t) => t.id);
      Object.assign(doc, { active: ids[0], stack: stackOrder.filter((id) => ids.includes(id) || BASE_TIDS.includes(id)), progT: 0 });
      Object.assign(doc.settings, { res: 'custom', customW: part.size[0], customH: part.size[1], noAudio: false });
    }
    if (tlMarks.length && !part) doc.marks = tlMarks.map((m) => m.t); // 目盛りのマーク
    if (workArea && !part) doc.work = [workArea.a, workArea.b]; // ワークエリア（1211q から。それより前の版では、読み飛ばされる）
    if (txts.some(sayOf)) doc.say = sayDoc(txts); // 読み上げの声（音の中身ごと）
    for (const tr of part ? doc.stack.map((id) => part.tracks.find((t) => t.id === id) || { ...makeTrackLook(), id, list: [] }) : tracks) {
      const cl = [];
      for (const c of tr.list || tr.clips) if (typeof c === 'number') cl.push({ gap: true, dur: c / settings.fps }); else if (c.ready) cl.push(await clipDoc(c));
      doc.tracks.push({ id: tr.id, visible: tr.visible, opacity: tr.opacity, muted: tr.muted, mask: { on: false, invert: false, feather: 0, pts: [] }, clips: cl }); // mask：1211v までの、トラックのマスク（いまは、いつも空）
    }
    // 素材の一覧（1210zf から）。置く範囲（イン点・アウト点）と、音声の on / off
    doc.sources = [];
    const tagsDoc = (c) => (c.tags && c.tags.length ? { tags: c.tags.slice() } : {}); // 自分で付けたタグ（1210zy から）。それより前の版では、読み飛ばされる
    //   静止画の素材（1210zj から）：still と、置いたときの長さ dur。それより前の版では、読み飛ばされる（画像の素材は、一覧に入れない作りだった）
    if (!part) for (const c of bin) if (c.ready) doc.sources.push(c.still
      ? { media: await mediaOf(c), still: true, dur: c.holdEnd, ...tagsDoc(c) }
      : { media: await mediaOf(c), duration: c.duration, in: c.in, out: c.out, muted: !!c.muted, volume: c.volume, ...tagsDoc(c) });
    // 分離した音（1210zg から）。音の中身は入れない（開くときに、動画ファイルから読み直す）
    if (sounds.length || doc.tracks.some((t) => t.clips.some((c) => c.sep))) {
      doc.format = 2;
      doc.audio = [];
      for (const a of sounds) {
        const m = sepMedia.get(a.key);
        if (m) doc.audio.push({ media: await mediaOf({ file: m.file }), name: a.name, group: a.group, t0: a.t0 - t0, in: a.in, out: a.out, volume: a.volume, ...(volKeys(a).length ? { vkeys: a.vkeys.map((k) => [k.t, k.v]) } : {}), ...(atracks.length > 1 ? { track: atrackOf(a).id } : {}) });
      }
      if (!sepOpt.on) doc.sepOn = false;
    }
    if (atracks.length > 1 || atrackKeep) doc.audioTracks = atracks.map((t) => ({ id: t.id, on: t.on }));
    // 足したトラックがあるとき：前の版では、その中身が抜けて開いてしまうので、開けない番号にする（「新しい版で保存された」と出る）
    if (doc.tracks.length > BASE_TIDS.length || atracks.length > 1) doc.format = 3;
    if (media.some((m) => m.kind === 'audio')) doc.format = 4; // 音声ファイル：前の版では、抜けて開いてしまう
    if (doc.audio && doc.audio.some((a) => a.vkeys)) doc.format = 5; // 音量のアニメーション：同じ
    if (media.some((m) => m.kind === 'nest')) doc.format = Math.max(6, ...media.map((m) => (m.kind === 'nest' && m.doc && m.doc.format) || 0)); // プロジェクトの素材：同じ（中のプロジェクトの番号のほうが新しければ、それに合わせる）
    if (doc.tracks.some((t) => t.clips.some((c) => c.op != null || c.opKeys))) doc.format = Math.max(7, doc.format); // クリップの不透明度：同じ
    if (doc.tracks.some((t) => t.clips.some((c) => c.mask))) doc.format = 8; // クリップのマスク：同じ
    // 人物マスクの中身（1210zt から）。同じマスクを使うクリップが複数あっても、1 つだけ入れる。それより前の版では、読み飛ばされる
    if (pmIds.size) { doc.personMasks = []; for (const id of pmIds) doc.personMasks.push(await window.PersonMask.encode(window.PersonMask.get(id))); }
    return { doc, handles, lost, res };
  }
  function projectDefaultName() {
    const c = everyClip().find((x) => !x.gap && !x.still && !x.snd) || bin.find((x) => x.snd);
    const base = c ? c.name.replace(/\.[^.]+$/, '').replace(/[#_\-. ]+$/, '').replace(/[\\/:*?"<>|]/g, '_') : '';
    return base || 'project';
  }
  /** プロジェクトを保存する。saveAs = true で、別の名前で保存（保存先を聞き直す） */
  async function saveProject(saveAs) {
    if (blockedWhileRec()) return false;
    if (!everyClip().some((c) => c.ready) && !texts.length) { toast('保存するものがありません（動画を読み込んでから保存してください）', null, 3000); return false; }
    let handle = project.handle, name = project.name || projectDefaultName(), target = null;
    const fresh = !!saveAs || !handle;
    // ※ 保存先を選ぶ画面は、押した直後にしか出せない。この前に await を入れないこと
    if (canPickProject()) {
      if (fresh) {
        try { handle = await window.showSaveFilePicker({ suggestedName: name + PROJ_EXT, id: 'motioncheck-project', startIn: 'documents', types: PROJ_TYPES }); }
        catch (e) {
          if (e && e.name === 'AbortError') return false; // キャンセル
          handle = null;
        }
      } else {
        // 開いたプロジェクトへの上書き：書き込みの許可をもらう
        try {
          if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') {
            toast('上書きが許可されませんでした（保存していません）', null, 3000);
            return false;
          }
        } catch { /* 下の書き込みで分かる */ }
      }
    } else handle = null;
    if (!handle && desktop && desktop.fs) {
      target = await chooseDesktopPath(name + PROJ_EXT, 'project');
      if (!target) return false;
    }
    if (saveAs || !project.id) project.id = newProjId();
    const { doc, handles, lost } = await projectDoc();
    const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' });
    try {
      if (handle) {
        const w = await handle.createWritable();
        await w.write(blob);
        await w.close();
        name = handle.name.replace(/\.mcvproj$/i, '') || name;
      } else if (target) {
        await saveToTarget(target, blob);
        name = String(target.name || name).replace(/\.mcvproj$/i, '');
      } else if ((await download(blob, name + PROJ_EXT)) === false) return false;
    } catch (e) {
      showMessage('プロジェクトを保存できませんでした：' + ((e && e.message) || e));
      return false;
    }
    const kept = Object.keys(handles).length;
    if (kept) { try { await kvSet('proj.' + project.id, { name, saved: Date.now(), media: handles }); } catch { /* 覚えられない環境：開くときに選び直す */ } }
    if (kept) await rememberKnown(flatMedia(doc).filter((m) => handles[m.id]).map((m) => [m, handles[m.id]]));
    Object.assign(project, { handle: handle || null, name, dirty: false });
    renderProjectName();
    // 貼り付けた静止画を、画像ファイルとして、プロジェクトファイルと同じ場所に保存する（1210zn から）
    //   保存先を選び直したとき（はじめての保存・名前を付けて保存）は全部、上書きのときは、まだ出していないものだけ
    const pics = pastedFiles(handle || target ? fresh : !!saveAs);
    const pic = pics.length ? await savePastedNear(pics, handle, target) : '';
    const needs = flatMedia(doc).filter((m) => m.kind !== 'image').length;
    if (!needs || (kept && !lost.length)) toast(`プロジェクト「${name}」を保存しました${pic ? '\n' + pic : ''}`, null, pic ? 4600 : 2600);
    else if (!kept) toast(`プロジェクト「${name}」を保存しました（開くときに、動画を選び直します）${pic ? '\n' + pic : ''}`, null, 5000);
    else showMessage((pic ? pic + '\n\n' : '') + `プロジェクト「${name}」を保存しました。\n\n次のものは、場所を覚えられませんでした（開くときに選び直します）：\n・${lost.join('\n・')}\n\n字幕エディタで作った動画などは、いちどファイルに保存してから読み込むと、場所を覚えられます。`);
    return true;
  }

  /*
   * 貼り付けた静止画を、画像ファイルとして、プロジェクトファイルと同じ場所に保存する（1210zn から）。結果を知らせる文を返す
   *   Chrome / Edge（保存先を選べるとき）：プロジェクトファイルのあるフォルダを、1 回選んでもらう
   *     （ブラウザは、保存したファイルの「となり」には書かせてくれない。フォルダを選んでもらうと書ける。このプロジェクトでは、次からは聞かない）
   *   デスクトップアプリ：プロジェクトファイルと同じフォルダに、そのまま書く
   *   そのほか（保存先を選べないブラウザ・公開ページ）：プロジェクトファイルと同じく、ブラウザの保存先（ダウンロード）に保存する
   *   同じ名前のファイルが、もうあるとき：同じ大きさなら、そのまま（書かない）。違う大きさなら、名前に _2 … を付けて書く（上書きしない）
   */
  async function savePastedNear(pics, handle, target) {
    let done = 0, where = '同じフォルダ';
    const ok = (f) => { pasted.get(f).saved = true; done++; };
    try {
      if (handle) {
        const dir = await projectDirFor(handle, pics.length);
        if (!dir) return `貼り付けた静止画 ${pics.length} 枚は、まだ画像ファイルにしていません（プロジェクトファイルの中には、入っています。次に保存するときに、もう一度聞きます）`;
        for (const f of pics) {
          let name = f.name;
          for (let n = 2; ; n++) {
            let cur = null;
            try { cur = await (await dir.getFileHandle(name)).getFile(); } catch { /* 無い */ }
            if (!cur) { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(f); await w.close(); break; }
            if (cur.size === f.size) break; // 同じものが、もうある
            name = f.name.replace(/(\.[A-Za-z0-9]+)?$/, `_${n}$1`);
          }
          ok(f);
        }
      } else if (target && target.kind === 'path') {
        const cut = Math.max(target.path.lastIndexOf('/'), target.path.lastIndexOf('\\'));
        const folder = cut > 0 ? target.path.slice(0, cut) : '';
        for (const f of pics) {
          const full = folder ? joinPath(folder, f.name) : f.name;
          if (!(await desktop.fs.exists(full))) await desktop.fs.writeFile(full, new Uint8Array(await f.arrayBuffer()));
          ok(f);
        }
      } else {
        where = '同じ保存先（ブラウザの保存先）';
        for (const f of pics) {
          if ((await download(f, f.name)) === false) break;
          ok(f);
          await new Promise((r) => setTimeout(r, 250)); // 続けて保存すると、取りこぼすブラウザがある
        }
      }
    } catch (e) { console.error(e); }
    const left = pics.length - done;
    return (done ? `貼り付けた静止画 ${done} 枚も、画像ファイルとして、${where}に保存しました` : '')
      + (left ? `${done ? '。' : ''}貼り付けた静止画 ${left} 枚は、画像ファイルにできませんでした（プロジェクトファイルの中には、入っています。次に保存するときに、もう一度保存します）` : '');
  }
  // プロジェクトファイル（handle）のあるフォルダ。覚えていなければ、選んでもらう（やめたときは null）
  async function projectDirFor(handle, n) {
    if (!window.showDirectoryPicker) return null;
    const same = async (d) => { try { const p = await d.resolve(handle); return !!p && p.length === 1; } catch { return false; } };
    const writable = async (d) => {
      try { return (await d.queryPermission({ mode: 'readwrite' })) === 'granted' || (await d.requestPermission({ mode: 'readwrite' })) === 'granted'; } catch { return false; }
    };
    let d = project.dir;
    if (!d && project.id) { try { const k = await kvGet('projdir.' + project.id); if (k && k.kind === 'directory') d = k; } catch { /* 覚えられない環境 */ } }
    if (d && (await writable(d)) && (await same(d))) { project.dir = d; return d; }
    let msg = `貼り付けた静止画が ${n} 枚あります。画像ファイルとして、プロジェクトファイルと同じフォルダに保存します。\n\n次の画面で、プロジェクトファイル（${handle.name}）を保存したフォルダを、選んでください。\n（ブラウザの決まりで、フォルダは、選んでもらわないと書き込めません。このプロジェクトでは、次からは聞きません）`;
    for (;;) {
      if (!(await askDialog(msg, 'フォルダを選ぶ', 'あとで'))) return null;
      let h;
      try { h = await window.showDirectoryPicker({ id: 'motioncheck-project', mode: 'readwrite', startIn: handle }); }
      catch (e) {
        if (!(e && e.name === 'AbortError')) showMessage('フォルダを選べませんでした: ' + ((e && e.message) || e));
        return null;
      }
      if (await same(h)) {
        project.dir = h;
        try { await kvSet('projdir.' + project.id, h); } catch { /* 覚えられない環境：次に開いたときに、もう一度選ぶ */ }
        return h;
      }
      msg = `選んだフォルダ「${h.name}」には、プロジェクトファイル（${handle.name}）がありません。\n\nプロジェクトファイルを保存したフォルダを、選んでください。`;
    }
  }

  // ====================================================================
  // OTIO（OpenTimelineIO）の書き出し（1210zo から）
  // ====================================================================
  /*
   * いまの編集結果（コンポジションタイムラインの並びと、音）を、OpenTimelineIO の .otio（JSON）にする。
   * DaVinci Resolve など、OTIO を読めるツールで、同じ並びを開くためのもの。動画そのものは入らない（素材の名前・場所だけ）。
   *
   *   映像：タイムライン A・B・C …を、重ねる順（下から上）に、映像トラックにする。何も置いていないタイムラインは、出さない。
   *     再生する区間 → Clip（source_range の start_time：元の動画のフレーム番号。duration：完成動画でのフレーム数）
   *       速さを変えた区間：LinearTimeWarp（time_scalar = 速さ。2 = 2 倍速）。逆再生：time_scalar を負にする
   *     静止（頭・終わり・キーの静止） → そのフレームの Clip に FreezeFrame
   *     静止画・参考画 → 画像を指す Clip。空白 → Gap。PNG 連番 → ImageSequenceReference
   *   音：音声が on のクリップは、同じ並びの音声トラックにする（音のない所は Gap）。分離した音のブロックは、別の音声トラック（♪ の段ごと。重なるものは、さらに分ける）。
   *   メモ → クリップの Marker。テキスト → 全体（Stack）の Marker（文字と時間だけ）。
   *   OTIO で表せないもの（反転・スライド・キーイング・マスク・不透明度・音量・テキストの見た目・鉛筆）は、入らない。
   *     クリップごとの値は、metadata.motioncheck に書いておく（読むツールは、ふつうは使わない）
   *   時刻は、0 から数える。元の動画のフレームレートが、コンポジションと違うときは、start_time だけ、元の動画のフレームレートで書く。
   *   Clip は Clip.1（media_reference が 1 つの、古い形）で書く：新しい OTIO は、そのまま読める。古い OTIO でも読める。
   *
   * opt.dir：素材のあるフォルダのパス。入れたときは「フォルダ ＋ ファイル名」、空のときはファイル名だけを、素材の場所（target_url）にする
   *   （ブラウザは、ファイルがどのフォルダにあるかを知ることができない）
   */
  const OTIO_DIR_KEY = 'checkEditor.otioDir';
  function buildOtio(opt = {}) {
    buildPieces();
    const R = settings.fps;
    const dir = String(opt.dir || '').trim();
    const sepCh = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
    const base = dir ? dir.replace(/[\\/]+$/, '') + sepCh : '';
    const RT = (value, rate = R) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value });
    const TR = (start, dur) => ({ OTIO_SCHEMA: 'TimeRange.1', duration: dur, start_time: start });
    const num = (v) => Math.round(v * 1000) / 1000;
    const st = { video: [], audio: 0, clips: 0, gaps: 0, speed: 0, freeze: 0, reverse: 0, rateMix: 0, markers: 0, seq: 0, lost: [] };
    const item = (schema, name, range, extra) => Object.assign({ OTIO_SCHEMA: schema, metadata: {}, name, source_range: range, effects: [], markers: [], enabled: true }, extra);
    const gap = (n) => item('Gap.1', '', TR(RT(0), RT(n)));
    const effect = (schema, scalar) => ({ OTIO_SCHEMA: schema + '.1', metadata: {}, name: '', effect_name: schema, enabled: true, time_scalar: scalar });
    const track = (name, kind, children, enabled, meta) => ({ OTIO_SCHEMA: 'Track.1', metadata: meta ? { motioncheck: meta } : {}, name, source_range: null, effects: [], markers: [], enabled, children, kind });
    // 元の動画のフレームレート（コンポジションと同じと見てよいときは、R）
    const rateOf = (c) => { const f = c.seq ? c.seq.fps : srcFps(c); return f && Math.abs(f - R) > 0.01 ? f : R; };
    const ext = (url, range) => ({ OTIO_SCHEMA: 'ExternalReference.1', metadata: {}, name: '', available_range: range, target_url: url });
    const mediaRef = (c, stillFrames) => {
      if (c.still) return ext(base + c.file.name, TR(RT(0), RT(stillFrames)));
      const rate = rateOf(c);
      if (c.seq && !isMovSeq(c) && !isComp(c)) {
        // PNG 連番：ファイル名の末尾の番号から、連番の書き方にする
        const files = c.seq.files, m = /^(.*?)(\d+)(\.[^.]+)$/.exec(files[0].name);
        const range = TR(RT(0, rate), RT(files.length, rate));
        if (!m) return ext(base + files[0].name, range);
        const pad = files.every((f) => { const q = /(\d+)\.[^.]+$/.exec(f.name); return q && q[1].length === m[2].length; }) ? m[2].length : 0;
        return { OTIO_SCHEMA: 'ImageSequenceReference.1', metadata: {}, name: '', available_range: range, target_url_base: base, name_prefix: m[1], name_suffix: m[3],
          start_frame: parseInt(m[2], 10), frame_step: 1, rate, frame_zero_padding: pad, missing_frame_policy: 'error' };
      }
      return ext(base + c.file.name, TR(RT(0, rate), RT(rate === R && !(c.frameTimes && c.frameTimes.length) ? Math.max(1, Math.round(c.duration * R)) : srcFrameCount(c), rate)));
    };
    const clipMeta = (c, tr, p) => {
      const m = { track: tr.id, clip: tr.clips.indexOf(c) + 1 };
      if (p.type === 'play') { if (Math.abs(p.nominal - 1) > 1e-6) m.speed = num(p.nominal); } else m.hold = p.holdKind || 'key';
      if (c.reverse && !c.still) m.reverse = true;
      if (c.flipH) m.flipH = true;
      if (c.flipV) m.flipV = true;
      if (clipHasTf(c)) m.slide = true;
      if (c.op !== 1) m.opacity = num(c.op);
      if (c.opKeys.length) m.opacity_keys = c.opKeys.map((k) => [num(k.t), num(k.v)]);
      if (c.key && c.key.on) m.keying = c.key.color;
      if (maskLive(c)) m.mask = true;
      if (pmOn(c)) m.person_mask = c.pm.mode === 'bg' ? 'background' : 'person';
      if (!c.still && !silentSeq(c) && c.volume !== 1) m.volume = num(c.volume);
      if (rateOf(c) !== R) m.source_fps = rateOf(c);
      if (c.memo) m.memo = c.memo;
      return { motioncheck: m };
    };
    // 1 つの区間を、OTIO の項目にする（audio = true：音声トラック用。音のない区間は Gap）
    const pieceItem = (p, tr, audio) => {
      const c = p.clip;
      if (c.gap) return gap(p.frames);
      const rate = rateOf(c);
      const clip = (start, fx, n = p.frames) => item('Clip.1', c.name, TR(start, RT(n)), { effects: fx, metadata: clipMeta(c, tr, p), media_reference: mediaRef(c, n) });
      if (c.still) return audio ? gap(p.frames) : clip(RT(0), []);
      if (p.type !== 'play') return audio ? gap(p.frames) : clip(RT(srcFrameAt(c, p.src), rate), [effect('FreezeFrame', 0)]);
      const fx = [];
      // 速さを変えていない区間（設定が 1 倍）には、付けない：フレームに合わせた分の、わずかな違い（1.002 倍など）を、速さの変更として書かないため
      if (p.rev || Math.abs(p.nominal - 1) > 1e-4) fx.push(effect('LinearTimeWarp', Math.round((p.rev ? -p.speed : p.speed) * 1e6) / 1e6));
      return clip(RT(nearestBound(c, p.srcStart), rate), fx);
    };
    const audible = (c, tr) => !c.gap && !c.still && !silentSeq(c) && !c.muted && !c.sep && !c.reverse && c.hasAudio !== false && !tr.muted && tr.visible && !settings.noAudio;
    const pushItem = (list, it) => { // 空白が続くときは、1 つにまとめる
      const last = list[list.length - 1];
      if (it.OTIO_SCHEMA === 'Gap.1' && last && last.OTIO_SCHEMA === 'Gap.1') last.source_range.duration.value += it.source_range.duration.value; else list.push(it);
    };
    const children = [], audioTracks = [];
    for (const id of stackOrder) {
      const tr = trackById(id);
      if (!tr.pieces.length) continue;
      const v = [], au = [];
      const marked = new Set();
      for (const p of tr.pieces) {
        const c = p.clip, it = pieceItem(p, tr, false);
        if (it.OTIO_SCHEMA === 'Gap.1') st.gaps++;
        else {
          st.clips++;
          if (p.type !== 'play' && !c.still) st.freeze++;
          else if (p.type === 'play' && p.rev) st.reverse++;
          else if (it.effects.length) st.speed++;
          if (c.memo && !marked.has(c)) { // メモ：そのクリップの、はじめの項目に付ける
            marked.add(c);
            it.markers.push({ OTIO_SCHEMA: 'Marker.2', metadata: {}, name: String(c.memo).split('\n')[0].slice(0, 80), color: 'RED', marked_range: TR(it.source_range.start_time, RT(1)), comment: String(c.memo) });
            st.markers++;
          }
        }
        pushItem(v, it);
        pushItem(au, audible(c, tr) && p.type === 'play' ? pieceItem(p, tr, true) : gap(p.frames));
      }
      children.push(track(id, 'Video', v, !!tr.visible, Object.assign({ track: id }, tr.opacity < 1 ? { opacity: num(tr.opacity) } : null)));
      st.video.push(id);
      while (au.length && au[au.length - 1].OTIO_SCHEMA === 'Gap.1') au.pop(); // 終わりの無音は、書かない
      if (au.length) audioTracks.push(track(`${id}（音声）`, 'Audio', au, true, { track: id }));
    }
    // 分離した音のブロック：好きな位置に置ける（重なることもある）ので、重ならないように、段を分ける
    if (!settings.noAudio && aclips.length) {
      const lanes = [];
      for (const at of atracks) for (const a of aclips.filter((x) => atrackOf(x) === at).sort((x, y) => x.t0 - y.t0)) {
        const f0 = Math.max(0, Math.round(a.t0 * R)), n = Math.max(1, Math.round(aclipDur(a) * R));
        const m = sepMedia.get(a.key);
        let ln = lanes.find((l) => l.at === at && l.end <= f0);
        if (!ln) { ln = { at, end: 0, items: [] }; lanes.push(ln); }
        if (f0 > ln.end) ln.items.push(gap(f0 - ln.end));
        const name = (m && m.file && m.file.name) || a.name;
        const total = m && m.buf ? Math.max(n, Math.round(m.buf.duration * R)) : Math.round(a.out * R);
        ln.items.push(item('Clip.1', a.name, TR(RT(num(a.in * R)), RT(n)), { metadata: { motioncheck: Object.assign({ separated: true }, a.volume !== 1 ? { volume: num(a.volume) } : null, volKeys(a).length ? { volume_keys: a.vkeys.map((k) => [num(k.t), num(k.v)]) } : null) }, media_reference: ext(base + name, TR(RT(0), RT(total))) }));
        ln.end = f0 + n;
        st.clips++;
      }
      lanes.forEach((l, i) => audioTracks.push(track(`♪ ${i + 1}`, 'Audio', l.items, !!l.at.on, { separated: true, track: l.at.id })));
    }
    st.audio = audioTracks.length;
    // テキスト：文字と時間だけを、全体の Marker にする
    const markers = [];
    for (const x of texts.slice().sort((p, q) => p.t0 - q.t0)) {
      const s = String(x.text || '').trim();
      if (!s) continue;
      markers.push({ OTIO_SCHEMA: 'Marker.2', metadata: { motioncheck: { text: true, x: x.x, y: x.y, size: x.size, color: x.color, bg: x.bg } }, name: s.split('\n')[0].slice(0, 80), color: 'YELLOW', marked_range: TR(RT(Math.round(x.t0 * R)), RT(Math.max(1, Math.round(x.dur * R)))), comment: s });
      st.markers++;
    }
    // 入らないもの（知らせるため）
    const placed = allClips().filter((c) => c.ready && !c.gap);
    const cnt = (f) => placed.filter(f).length;
    const lost = [['左右・上下の反転', cnt((c) => c.flipH || c.flipV)], ['スライド（位置・大きさ・回転）', cnt(clipHasTf)], ['クリップの不透明度', cnt(clipHasOp)], ['キーイング（色抜き）', cnt((c) => c.key && c.key.on)], ['人物マスク', cnt(pmOn)],
      ['音量', cnt((c) => !c.still && !silentSeq(c) && c.volume !== 1)], ['音量のアニメーション', settings.noAudio ? 0 : aclips.filter((a) => volKeys(a).length).length], ['タイムラインの不透明度', tracks.filter((t) => t.pieces.length && t.opacity < 1).length], ['マスク', cnt(maskLive)]];
    st.lost = lost.filter(([, n]) => n > 0).map(([label, n]) => `${label}（${n}）`);
    st.rateMix = cnt((c) => !c.still && rateOf(c) !== R);
    st.seq = cnt((c) => !!c.seq && !c.still && !isMovSeq(c) && !isComp(c));
    const [W, H] = outputSize();
    const name = project.name || projectDefaultName();
    const otio = {
      OTIO_SCHEMA: 'Timeline.1',
      metadata: { motioncheck: { app: APP_NAME, build: BUILD, fps: R, width: W, height: H, media_dir: dir || null } },
      name,
      global_start_time: RT(0),
      tracks: { OTIO_SCHEMA: 'Stack.1', metadata: {}, name: 'tracks', source_range: null, effects: [], markers, enabled: true, children: [...children, ...audioTracks] },
    };
    return { otio, stats: st, name };
  }
  // 書き出しの画面：入るもの・入らないものを見せて、素材のフォルダのパスを聞く
  function otioSummary() {
    const { stats: s } = buildOtio({ dir: $('#otioDir').value });
    const li = (t) => el('li', {}, t);
    const list = $('#otioSummary');
    list.innerHTML = '';
    list.append(li(`映像トラック ${s.video.length} 本（${s.video.join('・')}）、音声トラック ${s.audio} 本。${settings.fps}fps`));
    list.append(li(`クリップ ${s.clips}、空白 ${s.gaps}` + (s.markers ? `、マーカー ${s.markers}（メモ・テキスト）` : '')));
    const fx = [s.speed ? `速さを変えた区間 ${s.speed}` : '', s.freeze ? `静止 ${s.freeze}` : '', s.reverse ? `逆再生 ${s.reverse}` : ''].filter(Boolean);
    if (fx.length) list.append(li(`${fx.join('、')}（速さ・静止・逆再生は、読み込むツールによっては、再現されないことがあります）`));
    if (s.rateMix) list.append(li(`フレームレートが、コンポジション（${settings.fps}fps）と違う素材 ${s.rateMix}（元の動画のフレーム番号で、書きます）`));
    const ink = allClips().filter((c) => c.ink).length; // 鉛筆の書き込みを静止画として置いたもの：元のファイルが無い
    const nstC = allClips().filter((c) => c.ready && nestOf(c)), nst = [...new Set(nstC.filter((c) => !nestOf(c).made).map((c) => c.file.name))], grp = [...new Set(nstC.filter((c) => nestOf(c).made).map((c) => c.name))]; // プロジェクトの素材・まとめたもの：動画のファイルは無い
    if (grp.length) list.append(li(`まとめたクリップ ${grp.length}（動画ファイルは付きません。${grp.join('・')} を「ばらす」で元のクリップに戻してから、出力してください）`));
    if (nst.length) list.append(li(`プロジェクトの素材 ${nst.length}（動画ファイルは付きません。使うときは、元のプロジェクトを「通常レンダリング」で書き出して、${nst.join('・')} という名前で、素材のフォルダに置いてください）`));
    if (ink) list.append(li(`鉛筆の書き込みの静止画 ${ink}（画像ファイルは付きません。使うときは、「フレームの保存」で、そのタイムラインだけの絵を PNG で保存してください）`));
    const note = $('#otioLost');
    note.hidden = !s.lost.length && !texts.length;
    note.textContent = s.lost.length || texts.length
      ? `OTIO で表せないので、入らないもの：${[...s.lost, texts.length ? 'テキストの見た目・読み上げの声（文字と時間は、マーカーで入ります）' : ''].filter(Boolean).join('、')}。入るのは、並び・時間・速さです。`
      : '';
  }
  function openOtioDialog(anchor) {
    if (blockedWhileRec()) return;
    buildPieces();
    if (!tracks.some((tr) => tr.pieces.length)) { toast('書き出すものがありません（先に、タイムラインにクリップを置いてください）\nOTIO のファイルを読み込むときは、上のバーの「開く」から選ぶか、画面にドロップします', anchor, 4600); return; }
    stop();
    let dir = '';
    try { dir = localStorage.getItem(OTIO_DIR_KEY) || ''; } catch { /* 覚えられない環境 */ }
    $('#otioDir').value = dir;
    otioSummary();
    $('#otioDialog').showModal();
  }
  async function saveOtio() {
    const dir = $('#otioDir').value.trim();
    try { if (dir) localStorage.setItem(OTIO_DIR_KEY, dir); else localStorage.removeItem(OTIO_DIR_KEY); } catch { /* 覚えられない環境 */ }
    const r = buildOtio({ dir });
    const blob = new Blob([JSON.stringify(r.otio, null, 2)], { type: 'application/json' });
    // ※ 保存先を選ぶ画面は、押した直後にしか出せない。この前に await を入れないこと
    const target = await chooseSaveTarget('otio', r.name.replace(/[\\/:*?"<>|]/g, '_') + '.otio');
    if (!target) return false;
    try { if ((await saveToTarget(target, blob)) === false) return false; }
    catch (e) { showMessage('OTIO を保存できませんでした：' + ((e && e.message) || e)); return false; }
    $('#otioDialog').close();
    const s = r.stats;
    toast(`OTIO を書き出しました（${target.label || target.name}）\n映像トラック ${s.video.length} 本・音声トラック ${s.audio} 本・クリップ ${s.clips}` + (dir ? '' : '\n素材は、ファイル名だけで書いています（.otio を、素材と同じフォルダに置くか、読み込んだツールで、つなぎ直してください）'), null, dir ? 3600 : 6000);
    return true;
  }

  // ====================================================================
  // 絵コンテの出力（1211l から）：カットの頭の絵を、順番に画像で保存する
  // ====================================================================
  /*
   * 表示しているトラック（A・B・C …）のどれかで、クリップが始まるフレームを「カットの頭」として、その時の完成した絵（重ね合わせ＋テキスト）を 1 枚ずつ保存する。
   *   ・同じフレームで、いくつかのトラックが切り替わるときは、1 枚にまとめる。空白の始まりは、カットに数えない
   *   ・倍率・フレーム番号・サムネイル表示・鉛筆の書き込み（その場限りのもの）は入らない（AI に渡す絵なので）
   *   ・保存：フォルダを選べるブラウザは、選んだフォルダへ 1 枚ずつ。選べないとき（スマホ・別のサイトの枠の中・デスクトップアプリなど）は、1 つの ZIP
   */
  const BOARD_TITLE = '絵コンテを出力中';
  function boardCuts() {
    buildPieces();
    const vis = tracks.filter((tr) => tr.visible && tr.pieces.length), at = new Set(), by = [];
    for (const tr of vis) {
      const own = new Set();
      let last = null;
      for (const p of tr.pieces) { if (p.clip !== last && !p.clip.gap) own.add(p.f0); last = p.clip; }
      own.forEach((f) => at.add(f));
      by.push({ id: tr.id, n: own.size });
    }
    return { frames: [...at].sort((a, b) => a - b), by };
  }
  const boardDefaultName = () => `${(project.name || '').replace(/[*＊]/g, '_')}cut***`;
  // 名前の「***」を、番号にする（なければ、うしろに 3 けた）。使えない文字は _ に
  function boardFileName(pattern, i, n) {
    const ext = settings.imgFormat === 'jpg' ? 'jpg' : 'png';
    let s = String(pattern || '').trim().replace(/\.(png|jpe?g)$/i, '') || 'cut***';
    if (!/[*＊]/.test(s)) s += '***';
    const num = String(i + 1).padStart(Math.max(s.match(/[*＊]+/)[0].length, String(n).length), '0');
    return s.replace(/[*＊]+/, '\u0000').replace(/[\\/:*＊?"<>|\u0001-\u001f]/g, '_').replace('\u0000', num) + '.' + ext;
  }
  function boardSummary() {
    const { frames, by } = boardCuts(), n = frames.length, [W, H] = outputSize(), pat = $('#boardName').value, fps = settings.fps;
    const list = $('#boardSummary'), li = (t) => el('li', {}, t);
    list.innerHTML = '';
    list.append(li(`${n} 枚（${W} × ${H}・${imgFormatLabel()}）`), li(`クリップの始まり：${by.map((b) => `${b.id} ${b.n}`).join('・')}${by.reduce((s, b) => s + b.n, 0) > n ? '（同じフレームの切れ目は、1 枚にまとめます）' : ''}`));
    $('#boardPreview').textContent = n ? boardFileName(pat, 0, n) + (n > 1 ? ` 〜 ${boardFileName(pat, n - 1, n)}` : '') : '';
    const ng = [], shown = texts.filter((x) => x.text);
    if (shown.length && !textTool.visible) ng.push('テキストは、いま非表示なので、絵に入りません（入れるときは、テキストの目のボタンで表示してください）');
    else {
      const miss = shown.filter((x) => !frames.some((f) => textShownAt(x, f / fps)));
      if (miss.length) ng.push(`カットの頭に出ていないテキストが ${miss.length} つあり、絵に入りません：${miss.slice(0, 3).map((x) => `「${x.text.replace(/\s+/g, ' ').slice(0, 12)}」`).join('')}${miss.length > 3 ? ' ほか' : ''}。入れるときは、テキストの始まりを、カットの頭にそろえてください`);
    }
    const hid = tracks.filter((tr) => !tr.visible && tr.clips.some((c) => !c.gap)).map((tr) => tr.id);
    if (hid.length) ng.push(`非表示のトラック（${hid.join('・')}）は、入りません`);
    const wait = tracks.filter((tr) => tr.visible).flatMap((tr) => tr.clips).filter((c) => !c.ready).length;
    if (wait) ng.push(`読み込みが終わっていないクリップ ${wait} 本は、入りません`);
    $('#boardNote').hidden = !ng.length;
    $('#boardNote').textContent = ng.join('\n');
    $('#boardSave').disabled = !n;
    return n;
  }
  function openBoardDialog() {
    if (blockedWhileRec() || state.exporting) return;
    stop();
    applyOutputSize();
    if (!boardCuts().frames.length) { toast('絵コンテにするものがありません（先に、タイムラインにクリップを置いてください）', $('#boardBtn'), 3000); return; }
    const inp = $('#boardName');
    inp.value = boardDefaultName();
    boardSummary();
    $('#boardHow').textContent = canPickBoardDir() ? '「出力する」を押すと、保存するフォルダを選ぶ画面が出ます。' : 'この環境では、フォルダへまとめて保存できないので、1 つの ZIP ファイルにして保存します。';
    $('#boardDialog').showModal();
    inp.focus();
    inp.setSelectionRange(0, inp.value.length - 3); // 「***」の前までを選んでおく
  }
  const canPickBoardDir = () => canPickDir();
  // 1 枚の絵を、選んである形式のファイルにする
  async function boardBlob(cv) {
    const jpg = settings.imgFormat === 'jpg';
    const b = await new Promise((res) => (jpg ? cv.toBlob(res, 'image/jpeg', IMG_JPG_QUALITY) : cv.toBlob(res, 'image/png')));
    if (!b) throw new Error('絵を作れませんでした（絵が大きすぎる可能性があります）');
    return b;
  }
  // 圧縮なしの ZIP（絵は、もう圧縮されているため）。名前は UTF-8
  async function zipStore(files) {
    const table = new Uint32Array(256).map((_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
    const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const out = [], dir = [];
    let pos = 0;
    for (const f of files) {
      const u8 = new Uint8Array(await f.blob.arrayBuffer()), name = new TextEncoder().encode(f.name);
      let crc = -1;
      for (let i = 0; i < u8.length; i++) crc = table[(crc ^ u8[i]) & 255] ^ (crc >>> 8);
      const head = (central) => {
        const v = new DataView(new ArrayBuffer(central ? 46 : 30));
        let o = 0;
        const w2 = (n) => { v.setUint16(o, n, true); o += 2; }, w4 = (n) => { v.setUint32(o, n >>> 0, true); o += 4; };
        w4(central ? 0x02014b50 : 0x04034b50);
        if (central) w2(20);
        w2(20); w2(0x0800); w2(0); w2(time); w2(date); w4(crc ^ -1); w4(u8.length); w4(u8.length); w2(name.length); w2(0);
        if (central) { w2(0); w2(0); w2(0); w4(0); w4(pos); }
        return v.buffer;
      };
      dir.push(head(true), name);
      out.push(head(false), name, f.blob);
      pos += 30 + name.length + u8.length;
    }
    const size = dir.reduce((n, x) => n + x.byteLength, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, pos, true);
    return new Blob([...out, ...dir, e.buffer], { type: 'application/zip' });
  }
  async function saveBoard() {
    if (state.exporting || blockedWhileRec()) return false;
    const { frames } = boardCuts(), n = frames.length;
    if (!n) return false;
    const pat = $('#boardName').value, names = frames.map((_, i) => boardFileName(pat, i, n));
    // ※ フォルダを選ぶ画面は、押した直後にしか出せない。この前に await を入れないこと
    let dir = null, target = null;
    if (canPickBoardDir()) {
      try { dir = await window.showDirectoryPicker({ id: 'motioncheck-board', mode: 'readwrite', startIn: 'pictures' }); }
      catch (e) {
        if (e && e.name === 'AbortError') return false; // やめた（画面は出したまま）
        dir = null; // 使えない環境：ZIP へ
      }
    }
    if (dir) {
      let same = 0;
      for (const f of names) { try { await dir.getFileHandle(f); same++; } catch { /* まだない */ } }
      if (same && !(await askDialog(`「${dir.name}」に、同じ名前のファイルが ${same} 個あります。\n上書きしますか？`, '上書きする'))) return false;
    } else {
      target = await chooseSaveTarget('zip', boardFileName(pat, 0, n).replace(/\d+(?=\D*$)/, '').replace(/\.\w+$/, '') + '.zip');
      if (!target) return false;
    }
    if (state.exporting) return false;
    $('#boardDialog').close();
    stop();
    applyOutputSize();
    const [W, H] = outputSize(), controller = new AbortController(), zip = [];
    let done = 0;
    setSrcWide(false);
    state.exporting = { offline: true, controller, running: false };
    setExportBusy(true);
    const show = () => renderVeil(true, done / n, `${done} / ${n} 枚`, BOARD_TITLE);
    show();
    try {
      await window.ClipJoinerOffline.stills(programJob(W, H), frames, async (cv, i) => {
        const blob = await boardBlob(cv);
        if (dir) await saveToTarget({ kind: 'dir', dir, name: names[i] }, blob); else zip.push({ name: names[i], blob });
        done++;
        show();
      }, controller.signal);
      if (!dir && (await saveToTarget(target, await zipStore(zip))) === false) return false;
      toast(`絵コンテを ${n} 枚保存しました\n${dir ? `${dir.name} / ${names[0]}${n > 1 ? ` 〜 ${names[n - 1]}` : ''}` : target.label || target.name}`, null, 4500);
      return true;
    } catch (e) {
      const part = dir && done ? `（${done} 枚は、もう保存してあります）` : '';
      if (e && e.name === 'AbortError') toast(`絵コンテの出力を中止しました${part}`, null, 3000);
      else { console.error(e); if (target && target.kind === 'path') showPermissionHelp(e); showMessage(`絵コンテを出力できませんでした${part}: ` + (target && target.kind === 'path' ? explainDesktopError(e) : (e && e.message) || e)); }
      return false;
    } finally {
      state.exporting = null;
      setExportBusy(false);
      renderVeil(false);
    }
  }

  // ====================================================================
  // OTIO（OpenTimelineIO）の読み込み（1210zp から）
  // ====================================================================
  /*
   * .otio（JSON）を、プロジェクトファイルと同じ形（doc）に直して、プロジェクトを開くときと同じ流れで開く。
   *   動画そのものは入っていない。ブラウザは、書いてある場所（target_url）からは読めないので、ファイルの名前で探す
   *   （いま読み込んでいる素材 → このブラウザが場所を覚えているもの → 「動画を選ぶ…」「フォルダから探す…」）。
   *   映像トラック：下から順に、タイムライン A・B・C・D …に（本数の上限はない。1210zz から）。クリップ・空白（Gap）・速さ（LinearTimeWarp）・静止（FreezeFrame）・逆再生（マイナスの速さ）
   *   音声トラック：同じ位置にある、同じ動画の音 → その映像クリップの音声を on。それ以外 → 分離した音のブロック（音声トラックごとに、♪ の段を分ける）
   *   読まないもの：トランジション、入れ子のタイムライン、マーカー（クリップのものは、メモに入れる）、ほかの効果
   */
  const OTIO_IMG = /\.(png|jpe?g|webp)$/i;
  const OTIO_IMG_NG = /\.(tiff?|exr|dpx|tga|bmp|gif|psd|hdr|sgi|cin|heic|heif|avif|svg)$/i; // ブラウザで、静止画として読めない（このツールで扱わない）絵
  const OTIO_FPS = [24, 30, 60];
  function otioBaseName(url) {
    let s = String(url || '');
    const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
    if (isUrl) s = s.replace(/[?#].*$/, '');
    s = s.split(/[\\/]/).pop() || '';
    if (isUrl) { try { s = decodeURIComponent(s); } catch { /* そのまま */ } }
    return s;
  }
  function otioTimeline(o) {
    if (!o || typeof o !== 'object') return null;
    const sch = String(o.OTIO_SCHEMA || '');
    if (/^Timeline\./.test(sch)) return o;
    if (/^SerializableCollection\./.test(sch) && Array.isArray(o.children)) return o.children.map(otioTimeline).find(Boolean) || null;
    return null;
  }
  /** OTIO の中身を、プロジェクトの doc にする。返り値：{ doc, notes: [画面に出す文] }。Timeline でないときは null */
  function otioToDoc(root) {
    const tl = otioTimeline(root);
    if (!tl) return null;
    const sch = (x) => String((x && x.OTIO_SCHEMA) || '').replace(/\.\d+$/, '');
    const mc = (x) => (x && x.metadata && x.metadata.motioncheck && typeof x.metadata.motioncheck === 'object' ? x.metadata.motioncheck : {});
    const fin = (v) => typeof v === 'number' && isFinite(v);
    const rt = (t) => (t && fin(t.value) && fin(t.rate) && t.rate > 0 ? t : null);
    const sec = (t) => (rt(t) ? t.value / t.rate : 0);
    const refOf = (it) => it.media_reference || (it.media_references && (it.media_references[it.active_media_reference_key || 'DEFAULT_MEDIA'] || Object.values(it.media_references)[0])) || null;
    // 使う範囲：source_range。無いときは、素材の全体（available_range）
    const rangeOf = (it) => {
      const r = it.source_range, a = sch(it) === 'Clip' ? (refOf(it) || {}).available_range : null;
      if (r && rt(r.duration)) return { start: rt(r.start_time), dur: r.duration };
      if (a && rt(a.duration)) return { start: rt(a.start_time), dur: a.duration };
      return null;
    };
    const stack = tl.tracks && Array.isArray(tl.tracks.children) ? tl.tracks : { children: [] };
    const allTracks = stack.children.filter((t) => sch(t) === 'Track' && Array.isArray(t.children));
    // ---- フレームレート：23.976 → 24 のように、近い整数にしてから、このツールで選べるもの（24・30・60）に合わせる
    const snap = (r) => (Math.abs(r - Math.round(r)) / r < 0.002 ? Math.round(r) : r);
    let R0 = rt(tl.global_start_time) ? tl.global_start_time.rate : 0;
    if (!R0) for (const t of allTracks) { const it = t.children.find((x) => rangeOf(x)); if (it) { R0 = rangeOf(it).dur.rate; break; } }
    R0 = snap(R0 || 24);
    const fps = OTIO_FPS.includes(R0) ? R0 : OTIO_FPS.reduce((b, f) => (Math.abs(Math.log(f / R0)) < Math.abs(Math.log(b / R0)) ? f : b));
    const ff = (t) => (rt(t) ? (snap(t.rate) === fps ? t.value : t.value / t.rate * fps) : 0); // コンポジションのフレーム数（端数あり）
    const durOf = (it) => { // 項目の長さ（入れ子も）
      const r = rangeOf(it);
      if (r) return ff(r.dur);
      const s = sch(it), ch = Array.isArray(it.children) ? it.children.filter((x) => sch(x) !== 'Transition') : [];
      return s === 'Track' ? ch.reduce((a, x) => a + durOf(x), 0) : s === 'Stack' ? ch.reduce((a, x) => Math.max(a, durOf(x)), 0) : 0;
    };
    const n = { clips: 0, gaps: 0, trans: 0, nested: 0, noMedia: 0, badImg: 0, fx: 0, off: 0, audioOn: 0, audioSkip: 0, blocks: 0, markers: 0 };
    const media = [], mediaBy = new Map();
    const mediaOf = (key, make) => { let m = mediaBy.get(key); if (!m) { m = Object.assign({ id: 'm' + (media.length + 1) }, make()); mediaBy.set(key, m); media.push(m); } return m; };
    const memoOf = (it) => (Array.isArray(it.markers) ? it.markers.map((k) => String(k.comment || k.name || '').trim()).filter(Boolean).join('\n') : '');
    // ---- 1 本のトラックを、項目の並びにする：{ type: 'gap' | 'play' | 'freeze' | 'still', f0, n（フレーム）, … }
    const parseTrack = (t, audio) => {
      const out = [];
      let pos = 0;
      for (const it of t.children) {
        const s = sch(it);
        if (s === 'Transition') { if (!audio) n.trans++; continue; }
        const a = Math.round(pos);
        pos += durOf(it);
        const e = { type: 'gap', f0: a, n: Math.round(pos) - a };
        if (e.n <= 0) continue;
        if (s === 'Clip' && it.enabled !== false) {
          const ref = refOf(it), rs = sch(ref), r = rangeOf(it);
          let name = '', kind = null, seq = null;
          if (rs === 'ExternalReference') { name = otioBaseName(ref.target_url); kind = !name ? null : OTIO_IMG.test(name) ? 'image' : OTIO_IMG_NG.test(name) ? 'bad' : SND_RE.test(name) ? 'audio' : 'video'; if (kind === 'audio' && !audio) kind = null; } // 映像トラックに置いてある音声ファイル：絵がないので、空白
          else if (rs === 'ImageSequenceReference') { name = `${ref.name_prefix || ''}${'#'.repeat(Math.max(1, ref.frame_zero_padding | 0))}${ref.name_suffix || ''}`; kind = /\.png$/i.test(ref.name_suffix || '') ? 'seq' : 'bad'; seq = ref; }
          if (kind === 'bad') { if (!audio) n.badImg++; } else if (!kind) { if (!audio) n.noMedia++; }
          else {
            const av = ref.available_range && rt(ref.available_range.start_time) ? ref.available_range : null;
            const rate = r.start ? r.start.rate : r.dur.rate;
            let scalar = 1, freeze = false;
            for (const fx of Array.isArray(it.effects) ? it.effects : []) {
              const fs = sch(fx);
              if (fs === 'FreezeFrame' || (fs === 'LinearTimeWarp' && fx.time_scalar === 0)) freeze = true;
              else if (fs === 'LinearTimeWarp' && fin(fx.time_scalar)) scalar = fx.time_scalar;
              else if (!audio) n.fx++;
            }
            Object.assign(e, { type: kind === 'image' ? 'still' : freeze ? 'freeze' : 'play', name, kind, seq, av, rate, start: Math.max(0, (r.start ? sec(r.start) : 0) - (av ? sec(av.start_time) : 0)),
              durSec: sec(r.dur), scalar, mc: mc(it), memo: memoOf(it), src: it });
          }
        } else if (s === 'Clip') { if (!audio) n.off++; }
        else if (s !== 'Gap') { if (!audio) n.nested++; }
        const last = out[out.length - 1];
        if (e.type === 'gap' && last && last.type === 'gap') last.n += e.n; else out.push(e);
      }
      while (out.length && out[out.length - 1].type === 'gap') out.pop(); // 終わりの空白は、いらない
      return out;
    };
    // ---- 映像トラック
    const vAll = allTracks.filter((t) => t.kind !== 'Audio').map((t) => ({ t, items: parseTrack(t, false) })).filter((x) => x.items.some((e) => e.type !== 'gap'));
    const vUse = vAll;
    const want = vUse.map((x) => mc(x.t).track);
    const ids = want.every((id, i) => typeof id === 'string' && TID_RE.test(id) && want.indexOf(id) === i) ? want : vUse.map((x, i) => tidAt(i));
    const seqMedia = (e) => mediaOf('s|' + e.name + '|' + (e.seq.target_url_base || ''), () => ({ kind: 'seq', name: e.name, fps: fin(e.seq.rate) && e.seq.rate > 0 ? e.seq.rate : e.rate, files: [], _ref: e.seq, _need: 0 }));
    const mediaFor = (e) => (e.kind === 'seq' ? seqMedia(e) : mediaOf((e.kind === 'image' ? 'i|' : 'v|') + e.name, () => (e.kind === 'image' ? { kind: 'image', ext: true, name: e.name } : { kind: 'video', name: e.name })));
    const base = (e, m) => ({ media: m.id, startSpeed: 1, holdStart: 0, holdEnd: 0, keys: [], muted: true, volume: fin(e.mc.volume) ? Math.max(0, e.mc.volume) : 1,
      flipH: !!e.mc.flipH, flipV: !!e.mc.flipV, reverse: false, otio: 1, ...(fin(e.mc.opacity) ? { op: e.mc.opacity } : null), ...(Array.isArray(e.mc.opacity_keys) ? { opKeys: e.mc.opacity_keys } : null) });
    const plays = []; // 再生する区間（音声トラックと、つき合わせる）
    const docTracks = [];
    vUse.forEach(({ t, items }, ti) => {
      const list = [];
      for (let i = 0; i < items.length; i++) {
        const e = items[i];
        if (e.type === 'gap') { list.push({ type: 'gap', d: { gap: true, dur: e.n / fps } }); n.gaps++; continue; }
        const m = mediaFor(e);
        if (e.type === 'still') {
          list.push({ type: 'still', d: Object.assign(base(e, m), { dur: e.n / fps, still: true, holdEnd: e.n / fps }, e.memo ? { memo: e.memo } : null) });
          m._dur = m._dur || e.n / fps;
          n.clips++;
          continue;
        }
        if (m.kind === 'seq') { // 連番：使う枚数（素材の長さが書いていないときは、使っている範囲から）
          const N = m._ref.available_range && rt(m._ref.available_range.duration) ? Math.round(sec(m._ref.available_range.duration) * m.fps) : Math.ceil((e.start + e.durSec * Math.max(1, Math.abs(e.scalar))) * m.fps - 1e-6);
          m._need = Math.max(m._need, N);
        }
        if (e.type === 'freeze') {
          // 静止：前のクリップの最後のフレーム・次のクリップの最初のフレームと同じなら、そのクリップの「静止」にする
          const tol = 0.6 / e.rate, prev = list[list.length - 1], nx = items[i + 1];
          if (prev && prev.type === 'play' && prev.e.name === e.name && !prev.d.holdEnd && Math.abs(prev.last - e.start) < tol) { prev.d.holdEnd = e.n / fps; prev.d.dur += e.n / fps; if (e.memo && !prev.d.memo) prev.d.memo = e.memo; continue; }
          if (nx && nx.type === 'play' && nx.name === e.name) {
            const len = nx.durSec * Math.abs(nx.scalar), first = nx.scalar < 0 ? nx.start + len - 1 / nx.rate : nx.start;
            if (Math.abs(first - e.start) < tol) { nx._hold = (nx._hold || 0) + e.n; if (e.memo && !nx.memo) nx.memo = e.memo; continue; }
          }
          // どちらでもない：その 1 フレームだけのクリップにして、残りを「静止」にする
          const one = Math.max(1 / e.rate, 1 / fps);
          list.push({ type: 'hold', e, d: Object.assign(base(e, m), { dur: e.n / fps, in: e.start, out: e.start + one, holdEnd: (e.n - 1) / fps }, e.memo ? { memo: e.memo } : null) });
          n.clips++;
          continue;
        }
        const sp = Math.abs(e.scalar) || 1, len = e.durSec * sp;
        // 伸縮率：このツールで書き出したものは、設定した値（metadata）を使う（フレームに合わせた実際の速さではなく）
        const nominal = fin(e.mc.speed) && e.mc.speed > 0 && Math.abs(e.mc.speed / sp - 1) < 0.05 ? e.mc.speed : sp;
        const hold = e._hold || 0;
        const d = Object.assign(base(e, m), { dur: (e.n + hold) / fps, in: e.start, out: e.start + len, startSpeed: clamp(nominal, MIN_SPEED, MAX_SPEED), holdStart: hold / fps, reverse: e.scalar < 0 }, e.memo ? { memo: e.memo } : null);
        const p = { type: 'play', e, d, m, f0: e.f0, n: e.n, first: e.scalar < 0 ? e.start + len - 1 / e.rate : e.start, last: e.scalar < 0 ? e.start : e.start + len - 1 / e.rate };
        list.push(p);
        if (m.kind === 'video') plays.push(p);
        n.clips++;
      }
      docTracks.push({ id: ids[ti], visible: t.enabled !== false, opacity: fin(mc(t).opacity) ? clamp(mc(t).opacity, 0, 1) : 1, muted: false, list });
    });
    // ---- 音声トラック
    const audio = [];
    const aTracks = []; // ♪ の段 { id, on }
    for (const t of allTracks.filter((x) => x.kind === 'Audio')) {
      const ours = !!mc(t).separated; // このツールで書き出した、分離した音の段
      const items = parseTrack(t, true).filter((e) => e.type !== 'gap');
      if (!items.length) continue;
      if (t.enabled === false && !ours) { n.audioSkip += items.length; continue; }
      let made = 0;
      // 入れる段：このツールで書き出したものは、元の段（番号のない、前の版のものは、1 つの段に）。ほかは、トラックごとに分ける
      const own = ours ? (Number.isInteger(mc(t).track) && mc(t).track > 0 ? mc(t).track : 1) : 0;
      const at = (own && aTracks.find((x) => x.id === own)) || { id: own || aTracks.reduce((m, x) => Math.max(m, x.id), 0) + 1, on: t.enabled !== false };
      for (const e of items) {
        if (e.kind !== 'video' && e.kind !== 'audio') { n.audioSkip++; continue; }
        const len = e.durSec; // 音のブロックには、速さがない：置いてある長さのまま
        // 同じ動画の、同じ位置の映像クリップがあれば、その音声を on にする（映像に付いた音）
        const v = ours ? null : plays.find((p) => p.e.name === e.name && Math.min(p.f0 + p.n, e.f0 + e.n) - Math.max(p.f0, e.f0) >= 0.5 * Math.min(p.n, e.n)
          && (Math.abs(p.e.scalar) !== 1 || Math.abs((e.start - e.f0 / fps) - (p.e.start - p.f0 / fps)) < 1.5 / fps));
        if (v) { if (v.d.muted) n.audioOn++; v.d.muted = false; if (fin(e.mc.volume)) v.d.volume = Math.max(0, e.mc.volume); continue; }
        const m = mediaOf('v|' + e.name, () => ({ kind: e.kind, name: e.name }));
        let group = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        if (e.kind !== 'audio' && (ours || e.mc.separated)) { // 元のクリップ（同じ動画で、使っている範囲が重なるもの）と、組にする
          const own = plays.find((p) => p.e.name === e.name && Math.min(p.d.out, e.start + len) - Math.max(p.d.in, e.start) > 0);
          if (own) { if (own.d.sep) group = own.d.sep; else { own.d.sep = group; own.d.muted = false; } }
        }
        if (e.kind === 'audio') group = ''; // 音声ファイル：元のクリップはない
        audio.push({ media: m.id, name: String(e.src.name || e.name), group, t0: e.f0 / fps, in: e.start, out: e.start + len, volume: fin(e.mc.volume) ? clamp(e.mc.volume, 0, 2) : 1, track: at.id, ...(Array.isArray(e.mc.volume_keys) ? { vkeys: e.mc.volume_keys } : {}) });
        made++;
      }
      n.blocks += made;
      if (made && !aTracks.includes(at)) aTracks.push(at);
    }
    // ---- 連番のファイル名
    for (const m of media) {
      if (m.kind !== 'seq') continue;
      const r = m._ref, pad = Math.max(0, r.frame_zero_padding | 0), step = Math.max(1, r.frame_step | 0), s0 = fin(r.start_frame) ? Math.round(r.start_frame) : 1;
      for (let i = 0; i < Math.min(m._need, 100000); i++) m.files.push(`${r.name_prefix || ''}${String(s0 + i * step).padStart(pad, '0')}${r.name_suffix || ''}`);
    }
    // ---- テキスト（このツールで書き出したマーカーだけ）。ほかのマーカーは、読まない
    const texts = [];
    for (const k of Array.isArray(stack.markers) ? stack.markers : []) {
      const x = mc(k), r = k.marked_range, s = String(k.comment || k.name || '').trim();
      if (!x.text || !s || !r || !rt(r.start_time)) { n.markers++; continue; }
      texts.push({ text: s, t0: Math.max(0, Math.round(ff(r.start_time))) / fps, dur: Math.max(1, Math.round(ff(r.duration))) / fps,
        x: fin(x.x) ? clamp(x.x, 0.03, 0.97) : 0.5, y: fin(x.y) ? clamp(x.y, 0.03, 0.97) : 0.86, size: fin(x.size) ? x.size : textStyle.size, color: typeof x.color === 'string' ? x.color : textStyle.color, bg: x.bg === undefined ? textStyle.bg : x.bg });
    }
    for (const t of allTracks) n.markers += Array.isArray(t.markers) ? t.markers.length : 0;
    // ---- 素材の一覧：映像トラックで使っているもの（出てきた順）
    const sources = [];
    for (const m of media) {
      const uses = docTracks.flatMap((t) => t.list).filter((x) => x.d.media === m.id);
      if (m.kind === 'audio') { sources.push({ media: m.id, volume: 1 }); continue; } // 音声ファイル
      if (!uses.length) continue;
      sources.push(m.kind === 'image' ? { media: m.id, still: true, dur: m._dur } : { media: m.id, muted: uses.every((x) => x.d.muted), volume: 1 });
    }
    for (const m of media) { delete m._ref; delete m._need; delete m._dur; }
    const stackIds = [...ids, ...BASE_TIDS.filter((id) => !ids.includes(id))];
    const doc = {
      app: 'MotionCheck Video', format: ids.some((id) => !BASE_TIDS.includes(id)) || aTracks.length > 1 ? 3 : audio.length ? 2 : 1, build: BUILD, id: null, otio: true,
      settings: { fps }, active: ids[0] || 'A', stack: stackIds, progT: 0,
      tracks: docTracks.map((t) => ({ id: t.id, visible: t.visible, opacity: t.opacity, muted: false, clips: t.list.map((x) => x.d) })),
      media, sources, texts, textVisible: true,
    };
    if (audio.length) {
      doc.audio = audio;
      if (aTracks.length > 1) doc.audioTracks = aTracks.sort((x, y) => x.id - y.id); else if (!aTracks[0].on) doc.sepOn = false;
    }
    // ---- 画面に出す文
    const notes = [];
    notes.push(`映像トラック ${ids.length} 本（${ids.join('・')}）、クリップ ${n.clips}、空白 ${n.gaps}` + (n.blocks ? `、音のブロック ${n.blocks}` : '') + (texts.length ? `、テキスト ${texts.length}` : '') + `。${fps}fps`);
    if (fps !== R0) notes.push(`OTIO のフレームレート（${Math.round(R0 * 1000) / 1000}fps）は、このツールで選べないので、${fps}fps にします（長さは、秒で合わせます）。`);
    const skip = [n.trans ? `トランジション（${n.trans}）` : '', n.fx ? `速さ・静止のほかの効果（${n.fx}）` : '',
      n.markers ? `マーカー（${n.markers}）` : '', n.audioSkip ? `音声のクリップ（${n.audioSkip}。オフのトラック・連番や画像の音）` : ''].filter(Boolean);
    if (skip.length) notes.push(`読み込まないもの：${skip.join('、')}。`);
    const gapd = [n.nested ? `入れ子のタイムライン（${n.nested}）` : '', n.noMedia ? `素材の書いていないクリップ（${n.noMedia}）` : '', n.badImg ? `このツールで読めない形式の絵（${n.badImg}。TIFF・EXR など）` : '', n.off ? `オフのクリップ（${n.off}）` : ''].filter(Boolean);
    if (gapd.length) notes.push(`空白にするもの：${gapd.join('、')}。`);
    return { doc, notes, stats: n, fps };
  }
  async function openOtioDoc(root, file, opt = {}) {
    const conv = otioToDoc(root);
    if (!conv) { showMessage(`「${file.name}」は、OTIO のタイムライン（Timeline）のファイルではありません。`); return; }
    if (!conv.doc.tracks.some((t) => t.clips.some((c) => !c.gap))) { showMessage(`「${file.name}」には、読み込めるクリップがありません。\n\n${conv.notes.slice(1).join('\n')}`.trim()); return; }
    stop();
    const o = { doc: conv.doc, name: file.name.replace(/\.(otio|json)$/i, ''), handle: null, res: new Map(), otio: conv.notes, list: conv.doc.media, stored: {}, mtime: file.lastModified, file: file.name, ask: !!opt.ask, nest: !!(opt.ask || opt.replace), replace: opt.replace || null };
    for (const m of o.doc.media) o.res.set(m.id, { state: 'miss', note: '' });
    opening = o;
    // 1. いま読み込んでいる素材から、名前で合わせる（先に動画を読み込んでおけば、選び直さずに開ける）
    const have = new Set();
    for (const c of everyClip()) { if (c.gap) continue; if (c.seq && !c.still && !isMovSeq(c) && !isComp(c)) c.seq.files.forEach((f) => have.add(f)); else if (c.file) have.add(c.file); }
    for (const m of sepMedia.values()) if (m.file) have.add(m.file);
    matchPicked([...have]);
    // 2. このブラウザが場所を覚えているものから、名前で探す（同じ名前が 2 つあるときは、使わない）
    let known = null;
    try { known = (await kvGet(KNOWN_KEY)) || {}; } catch { known = {}; }
    for (const m of o.doc.media) {
      if (o.res.get(m.id).state === 'ok') continue;
      const ks = m.kind === 'seq' ? [`s|${m.name}|${m.files.length}`].filter((k) => known[k]) : Object.keys(known).filter((k) => k.startsWith(`v|${m.name}|`));
      if (ks.length !== 1 || !known[ks[0]].h) continue;
      const r = await resolveStored(m, known[ks[0]].h, false);
      if (r.state !== 'miss') o.res.set(m.id, r);
    }
    if (opening !== o) return;
    renderProjDialog();
    showProjDialog();
  }

  // ---- 動画の場所を覚える（1210zm から、次の 2 つを足した）
  //   ・このブラウザが場所を知っている動画・連番を、プロジェクトをまたいで覚える（名前と大きさで引く）
  //   ・プロジェクトを開いたときにも、そのプロジェクトの動画の場所を覚える（選び直して開いたあと、保存しなくても、次からは、そのまま開ける）
  // それまでは、プロジェクトごとに、保存のたびに変わる番号（media の id）だけで覚えていたので、
  // 同じプロジェクトの、前の保存のファイル（写し・別の版）を開くと、全部「選び直してください」になった
  const KNOWN_KEY = 'media.known', KNOWN_MAX = 400;
  const knownKey = (m) => (m.kind === 'seq' ? `s|${m.name}|${(m.files || []).length}` : `v|${m.name}|${m.size}`);
  async function rememberKnown(pairs) { // pairs：[media, ハンドル] の並び
    if (!pairs.length) return;
    try {
      const all = (await kvGet(KNOWN_KEY)) || {};
      const now = Date.now();
      for (const [m, h] of pairs) all[knownKey(m)] = { h, t: now };
      const keys = Object.keys(all);
      if (keys.length > KNOWN_MAX) for (const k of keys.sort((x, y) => all[x].t - all[y].t).slice(0, keys.length - KNOWN_MAX)) delete all[k];
      await kvSet(KNOWN_KEY, all);
    } catch { /* 覚えられない環境 */ }
  }
  async function rememberOpened(o) {
    const media = {}, pairs = [];
    for (const m of o.list || o.doc.media) {
      const r = o.res.get(m.id);
      if (!r || r.state !== 'ok' || (m.kind === 'image' && !m.ext)) continue;
      let h = null;
      if (m.kind === 'seq') { const d = r.files && r.files.length ? fileDirs.get(r.files[0]) : null; if (d && r.files.every((f) => fileDirs.get(f) === d)) h = d; }
      else h = fileHandles.get(r.file) || null;
      if (h) { media[m.id] = h; pairs.push([m.kind !== 'seq' && m.size == null ? { ...m, size: r.file.size } : m, h]); } // OTIO から来た動画は、大きさを知らない：読めたファイルの大きさで覚える
    }
    if (!pairs.length) return;
    if (o.doc.id) {
      try {
        const old = await kvGet('proj.' + o.doc.id);
        await kvSet('proj.' + o.doc.id, { name: o.name, saved: Date.now(), media: { ...((old && old.media) || {}), ...media } });
      } catch { /* 覚えられない環境 */ }
    }
    await rememberKnown(pairs);
  }

  // ---- 開く
  let opening = null; // 開こうとしているプロジェクト：{ doc, name, handle, res: Map(media の id → { state: 'ok' | 'ask' | 'miss', file, files, handle, note }) }
  async function openProjectPick() {
    if (blockedWhileRec()) return;
    if (state.exporting) { toast('書き出し中は開けません'); return; }
    if (canPickProject()) {
      try {
        const [h] = await window.showOpenFilePicker({ id: 'motioncheck-project', multiple: false, startIn: 'documents', types: OPEN_TYPES });
        openProjectFile(await h.getFile(), h);
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    nestPick = null;
    $('#projInput').click();
  }
  // 覚えている場所（ハンドル）から読む。ask = true のときは、読む許可をもらう（ボタンを押した直後だけできる）
  async function resolveStored(m, h, ask) {
    if (m.kind === 'image' && !m.ext) { // ext：プロジェクトの中に入っていない画像（OTIO の静止画。動画と同じように、名前で探す）
      const f = dataUrlFile(m.data, m.name || 'image.png');
      // 貼り付けた静止画：保存したプロジェクトを開いたものは、画像ファイルは、保存したときに出してある（「名前を付けて保存」では、新しい場所にも出す）
      if (f && m.paste) pasted.set(f, { saved: true });
      return f ? { state: 'ok', file: f, note: '' } : { state: 'miss', note: '画像を読めません' };
    }
    if (!h || typeof h.queryPermission !== 'function') return { state: 'miss', note: '' };
    let p = 'prompt', denied = false;
    // 許可を求めるのは、ボタンを押した直後にしかできない。先にほかのことを待つと、その間に「押した直後」でなくなるので、いきなり求める
    // （もう許可されているときは、確認を出さずに 'granted' が返る）
    if (ask) { try { p = await h.requestPermission({ mode: 'read' }); denied = p === 'denied'; } catch { p = 'prompt'; /* 押した直後ではない、と断られた：下で、いまの状態を確かめる */ } }
    if (p !== 'granted') { try { p = await h.queryPermission({ mode: 'read' }); } catch { p = 'prompt'; } }
    if (p !== 'granted') return { state: 'ask', handle: h, note: denied ? '許可されませんでした' : '' };
    try {
      if (m.kind !== 'seq') {
        if (h.kind !== 'file') return { state: 'miss', note: '' };
        const f = await h.getFile();
        if (f.name !== m.name) return { state: 'miss', note: '' };
        fileHandles.set(f, h);
        return { state: 'ok', file: f, note: m.size != null && f.size !== m.size ? '保存したときと、ファイルの大きさが違います' : '' };
      }
      if (h.kind !== 'directory') return { state: 'miss', note: '' };
      const files = [];
      for (const n of m.files) {
        const fh = await h.getFileHandle(n);
        const f = await fh.getFile();
        fileHandles.set(f, fh);
        fileDirs.set(f, h);
        files.push(f);
      }
      return { state: 'ok', files, note: '' };
    } catch (e) {
      return { state: 'miss', note: e && e.name === 'NotFoundError' ? '元の場所に見つかりません（移動・名前の変更・削除）' : '元の場所から読み込めません' };
    }
  }
  // 選び直したファイルの中から、名前で合わせる（連番は、同じフォルダに全部そろっているもの）。合った数を返す
  function matchPicked(files) {
    if (!opening) return 0;
    let n = 0;
    const byDir = new Map();
    for (const f of files) {
      const d = relDir(f);
      if (!byDir.has(d)) byDir.set(d, new Map());
      byDir.get(d).set(f.name, f);
    }
    for (const m of opening.list || opening.doc.media) {
      const r = opening.res.get(m.id);
      if ((m.kind === 'image' && !m.ext) || r.state === 'ok') continue;
      if (m.kind !== 'seq') {
        const c = files.filter((f) => f.name === m.name);
        const f = c.find((x) => x.size === m.size) || c[0];
        if (f) { opening.res.set(m.id, { state: 'ok', file: f, note: m.size != null && f.size !== m.size ? '保存したときと、ファイルの大きさが違います' : '' }); n++; }
      } else {
        let best = null;
        for (const mp of byDir.values()) {
          const got = m.files.filter((nm) => mp.has(nm)).length;
          if (got && (!best || got > best.got)) best = { mp, got };
        }
        if (best && best.got === m.files.length) { opening.res.set(m.id, { state: 'ok', files: m.files.map((nm) => best.mp.get(nm)), note: '' }); n++; }
        else if (best) r.note = `${m.files.length} 枚のうち ${best.got} 枚しか見つかりません`;
      }
    }
    return n;
  }
  const openNeeds = () => (opening ? (opening.list || opening.doc.media).filter((m) => needsFile(m) && (!opening.nest || nestUses(opening.doc).has(m.id.split('/')[0]))) : []); // 素材にするときは、タイムラインに置いてある動画だけでよい
  function showProjDialog() {
    const d = $('#projDialog');
    if (!d.open) d.showModal();
    if (!$('#projMode').hidden) (opening && opening.nest ? $('#projModeNest') : $('#projModeOpen')).focus(); // 選んである方に、印（枠）を付ける
  }
  const noDir0 = () => document.body.classList.contains('mobile'); // スマホ用の画面：フォルダは選べない
  function renderProjDialog() {
    if (!opening) return;
    const needs = openNeeds();
    const st = (m) => opening.res.get(m.id).state;
    const nAsk = needs.filter((m) => st(m) === 'ask').length, nMiss = needs.filter((m) => st(m) === 'miss').length;
    const nest = !!opening.nest, what = `${opening.otio ? 'OTIO' : 'プロジェクト'}「${opening.name}」`;
    $('#projDlgTitle').textContent = opening.replace ? `${what}の内容に更新する` : nest ? `${what}を、1 本の素材として読み込む` : opening.otio ? `${what}を読み込む` : `${what}を開く`;
    $('#projMode').hidden = !!opening.replace || !(opening.ask || anyMedia() || texts.length);
    $('#projModeOpen').checked = !nest; $('#projModeNest').checked = nest;
    const lead = $('#projDlgLead');
    lead.hidden = nest || !(anyMedia() || texts.length);
    const list = $('#projMedia');
    list.innerHTML = '';
    for (const m of needs) {
      const r = opening.res.get(m.id);
      const mark = r.state === 'ok' ? '✓' : r.state === 'ask' ? '…' : '✕';
      const note = r.state === 'ok' ? r.note : r.state === 'ask' ? (r.note || '読む許可が必要です') : (r.note || '選び直してください');
      list.append(el('li', { class: 'pm-' + r.state },
        el('span', { class: 'pm-mark' }, mark),
        el('span', { class: 'pm-name' }, m.name + (m.kind === 'seq' ? `（PNG 連番 ${m.files.length} 枚）` : '') + (m.nest ? `（${m.nest} の中）` : '')),
        note ? el('span', { class: 'pm-note' }, note) : null));
    }
    list.hidden = !needs.length;
    const note = $('#projDlgNote');
    const lines = [];
    if (opening.otio) lines.push(opening.otio.join('\n'), needs.length && (nAsk || nMiss) ? '動画は、OTIO のファイルに書いてある名前で探します（ブラウザは、書いてある場所からは、読めません）。' : '');
    if (nAsk && opening.tried) lines.push(`まだ ${nAsk} つ、読む許可が出ていません。ブラウザの確認は、1 回に 1 つずつしか出ないことがあります。もう一度「許可して読み込む」を押してください。` + (noDir0() ? '' : '\n何度も確認が出るときは、「フォルダから探す…」で、動画の入っているフォルダを選ぶと、まとめて読み込めます。'));
    else if (nAsk) lines.push('このブラウザが覚えている場所から読み込みます。「許可して読み込む」を押すと、ブラウザが確認を出すので、許可してください（動画が何本もあるときは、確認が続けて出ることがあります）。');
    const noDir = document.body.classList.contains('mobile');
    if (nMiss) lines.push((noDir ? '✕ のものは、「動画を選ぶ…」で選び直してください（ファイルの名前で合わせます）。'
      : '✕ のものは、このブラウザが場所を覚えていません。「フォルダから探す…」で、動画の入っているフォルダを選ぶと、名前で探して、まとめて読み込みます（下のフォルダの中も探します。PNG 連番は、フォルダごと）。「動画を選ぶ…」で、ファイルを選ぶこともできます。')
      + '\n一度開くと、このブラウザが場所を覚えるので、次からは選び直さずに開けます。');
    if (!nAsk && !nMiss) lines.push(needs.length ? 'すべての動画が見つかりました。' : '');
    note.textContent = lines.filter(Boolean).join('\n');
    note.style.whiteSpace = 'pre-line';
    $('#projGrant').hidden = !nAsk;
    $('#projGrant').textContent = opening.tried && nAsk ? `許可して読み込む（あと ${nAsk} つ）` : '許可して読み込む';
    $('#projPick').hidden = !(nAsk || nMiss);
    $('#projPickDir').hidden = !(nAsk || nMiss) || noDir;
    $('#projFind').hidden = !(nAsk || nMiss);
    const open = $('#projOpen');
    const act = opening.replace ? '更新する' : nest ? '素材として読み込む' : '開く';
    open.textContent = nAsk || nMiss ? `見つからないものは空白にして${opening.replace ? '更新する' : nest ? '読み込む' : '開く'}` : act;
    open.classList.toggle('primary', !(nAsk || nMiss));
  }
  // opt.ask：「＋ 動画」から選んだとき（開くか、1 本の素材にするかを、いつも聞く。はじめは「素材」の方）／ opt.replace：この動画（プロジェクトの素材）を、新しい内容にする
  async function openProjectFile(file, handle, opt = {}) {
    if (blockedWhileRec()) return;
    if (state.exporting) { toast('書き出し中は開けません'); return; }
    let doc = null;
    try { doc = JSON.parse(await file.text()); } catch { doc = null; }
    if (doc && typeof doc.OTIO_SCHEMA === 'string') { await openOtioDoc(doc, file, opt); return; } // OTIO（OpenTimelineIO）のファイル（1210zp から）
    if (!doc && /\.otio$/i.test(file.name)) { showMessage(`「${file.name}」は、OTIO のファイル（JSON）として読めませんでした。\n読めるのは、拡張子 .otio の、JSON の形のファイルです（.otioz・.otiod は、読めません）。`); return; }
    if (!doc || doc.app !== 'MotionCheck Video' || !Array.isArray(doc.tracks) || !Array.isArray(doc.media)) {
      showMessage(`「${file.name}」は、MotionCheck Video のプロジェクトファイルではないか、こわれています。`);
      return;
    }
    if (doc.format > PROJ_FORMAT) {
      showMessage(`「${file.name}」は、新しい版（${doc.build || '?'}）で保存されたプロジェクトです。\nこのページを読み込み直して、新しい版にしてから開いてください。`);
      return;
    }
    stop();
    let stored = null;
    try { stored = doc.id ? await kvGet('proj.' + doc.id) : null; } catch { stored = null; }
    const media = (stored && stored.media) || {};
    const o = { doc, name: file.name.replace(/\.(mcvproj|json)$/i, ''), handle: handle || null, res: new Map(), stored: media, mtime: file.lastModified, file: file.name, ask: !!opt.ask, nest: !!(opt.ask || opt.replace), replace: opt.replace || null };
    o.list = await nestList(doc, o.res);
    let known = null;
    for (const m of o.list) {
      let r = await resolveStored(m, media[m.id], false);
      if (r.state === 'miss' && m.kind !== 'image' && !media[m.id]) {
        // この保存の番号では、覚えていない（同じプロジェクトの前の保存・写し、ほかのプロジェクトで読み込んだ動画 など）
        //   1. 同じプロジェクトで覚えている場所から、名前で探す（同じ名前が 2 つあるときは、使わない）
        //   2. このブラウザが知っている場所から、名前と大きさで探す
        const mine = Object.values(media).filter((h) => h && (m.kind !== 'seq' ? h.kind === 'file' && h.name === m.name : h.kind === 'directory'));
        const uniq = []; // 同じファイルを、前の保存の番号でも覚えていることがある：同じものは 1 つに数える
        for (const h of mine) {
          let dup = false;
          for (const u of uniq) { try { if (await u.isSameEntry(h)) { dup = true; break; } } catch { /* 比べられない：別のものとして数える */ } }
          if (!dup) uniq.push(h);
        }
        const cands = uniq.length === 1 ? uniq : [];
        if (known === null) { try { known = (await kvGet(KNOWN_KEY)) || {}; } catch { known = {}; } }
        const k = known[knownKey(m)];
        if (k && k.h) cands.push(k.h);
        for (const h of cands) {
          const r2 = await resolveStored(m, h, false);
          if (r2.state !== 'miss') { r = r2; break; }
        }
      }
      o.res.set(m.id, r);
    }
    opening = o;
    // すべて読めて、いま開いているものもないとき：そのまま開く
    if (openNeeds().every((m) => o.res.get(m.id).state === 'ok') && (o.replace || (!o.ask && !anyMedia() && !texts.length))) { await finishOpen(); return; }
    renderProjDialog();
    showProjDialog();
  }
  async function finishOpen() {
    const o = opening;
    if (!o) return;
    opening = null;
    if ($('#projDialog').open) $('#projDialog').close();
    if (o.nest) { await addNest(o); return; }
    if (hasNest(o.doc) && !(await nestRun((p, s) => fillNests(o, p, s)))) return; // 中止
    await loadProject(o);
    await rememberOpened(o);
    if (o.nestErr) showMessage(`プロジェクトの素材を作れなかったので、その部分は空白にして開きました。\n${o.nestErr}\n\nこのまま上書き保存すると、空白のまま保存されます。`);
    else if (o.nestBad) showMessage(`プロジェクトの素材の中に、このブラウザで再生できない動画があります。その部分は、空白になっています。\n${o.nestBad.join('\n')}`);
  }
  /*
   * プロジェクトを、1 本の素材にする（1211e から）
   *   ・1211t から：動画にしない。中のタイムラインを組み立てて（compOpen）、プレビューでは中の動画を同時に動かして重ね（comp.js の CompVideo）、
   *     書き出しでは 1 フレームずつ重ねる（webcodecs-export.js の StackSource）。クリップは、c.seq が { comp, … } の連番と同じ形になる（isComp）。
   *     何もない所は透明（meta.clear）。それより前に保存したプロジェクトのものは、見た目が変わらないように、黒のまま（プロパティで変えられる）
   *   ・動画に変換する（meta.video = true。重いときに選べる）：プロジェクトファイル（.mcvproj・.otio）を、見えない枠（iframe。このページと同じもの）の中で開いて、
   *     通常レンダリングと同じ作り方で、1 本の動画（MP4）に描き出す（1211s までは、いつもこちら）
   *   ・倍率の表示・フレーム番号・小窓は、入れない（編集の内容ではなく、チェック用の表示なので）。テキスト・声・音は、入れる
   *   ・保存するとき：中のプロジェクトの編集の内容（doc）を、そのまま、外のプロジェクトファイルに入れる（media の kind: 'nest'）。
   *     開くときは、中の動画をそろえて、組み立て直す。動画に変換してあるものは、作った動画がこのブラウザに残っていれば（IndexedDB の 'nest.' ＋ key）それを使い、なければ、作り直す
   *   ・中のプロジェクトの、さらに中のプロジェクトも、同じように作る
   *   media の id：中のものは「外の id / 中の id」と書く（flatMedia。覚えておくファイルの場所も、この書き方）
   */
  const needsFile = (m) => m.kind !== 'image' || !!m.ext; // 動画などのファイルが要るもの（静止画は、プロジェクトファイルの中に入っている）
  const hasNest = (doc) => (doc.media || []).some((m) => m.kind === 'nest' && m.doc);
  function flatMedia(doc, pre = '', nest = '') {
    return (doc.media || []).flatMap((m) => (m.kind === 'nest' ? (m.doc ? flatMedia(m.doc, `${pre}${m.id}/`, m.name) : []) : [{ ...m, id: pre + m.id, nest }]));
  }
  // 開くときに、そろえるもの。作った動画が残っているプロジェクトの素材は、中の動画は要らない（res に、残っている動画を入れる）
  async function nestList(doc, res, pre = '', nest = '') {
    const out = [];
    for (const m of doc.media || []) {
      if (m.kind !== 'nest') { out.push({ ...m, id: pre + m.id, nest }); continue; }
      if (!m.doc) continue;
      const file = m.video ? await nestCacheGet(m.key) : null;
      if (file) res.set(pre + m.id, { state: 'ok', file, note: '' });
      else out.push(...await nestList(m.doc, res, `${pre}${m.id}/`, m.name));
    }
    return out;
  }
  // 作った動画を、このブラウザに残しておく（多すぎるときは、使っていない順に消す）
  const NEST_INDEX = 'nest.index', NEST_KEEP = 12, NEST_BYTES = 2e9;
  async function nestCacheGet(key) {
    if (!key) return null;
    try { const f = await kvGet('nest.' + key); return f instanceof Blob && f.size ? f : null; } catch { return null; }
  }
  async function nestCachePut(key, file) {
    try {
      const idx = (await kvGet(NEST_INDEX)) || {};
      idx[key] = { t: Date.now(), size: file.size };
      const keys = Object.keys(idx).sort((x, y) => idx[y].t - idx[x].t);
      let sum = 0;
      for (const [i, k] of keys.entries()) {
        sum += idx[k].size;
        if (i > 0 && (i >= NEST_KEEP || sum > NEST_BYTES)) { await kvSet('nest.' + k, null); sum -= idx[k].size; delete idx[k]; }
      }
      if (file.size <= NEST_BYTES) await kvSet('nest.' + key, file); else delete idx[key];
      await kvSet(NEST_INDEX, idx);
    } catch { /* 残せない環境・空きがない：次に開くときに、作り直す */ }
  }
  // 絵と音に関わる内容だけにする（素材の一覧・タイムラインに置いていない動画は、要らない）
  const nestUses = (doc) => new Set([...(doc.tracks || []).flatMap((t) => (t.clips || []).map((c) => c.media)), ...(doc.audio || []).map((a) => a.media)]);
  function nestPrune(doc) {
    const used = nestUses(doc);
    return { ...doc, sources: [], media: doc.media.filter((m) => used.has(m.id)) };
  }
  // 同じ内容かどうかの印：編集の内容と、中のファイルの大きさ・日時から作る（保存のたびに変わる番号・日時は、除く）
  //   頭の数字は、作り方の版（2 = 1211g から。音のある素材が 1 フレーム長くなるのを直した）
  function nestKey(doc, res) {
    const { id, saved, build, progT, active, work, ...rest } = doc;
    let s = JSON.stringify(rest);
    doc.media.forEach((m, i) => { s = s.split(JSON.stringify(m.id)).join(`"#${i}"`); });
    s += JSON.stringify(doc.media.map((m) => { const r = res.get(m.id); return needsFile(m) && r && r.state === 'ok' && !(r.file && (nests.get(r.file) || {}).seq) ? (r.files || [r.file]).map((f) => [f.name, f.size, f.lastModified]) : m.kind === 'nest' ? m.key : r ? r.state === 'ok' : null; }));
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) { const ch = s.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `2${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}${s.length.toString(36)}`;
  }
  // ---- 動画にせず、中のタイムラインを組み立てる
  const withSettings = (S, fn) => { const old = { ...settings }; Object.assign(settings, S); try { return fn(); } finally { Object.assign(settings, old); } }; // fn は、待ち（await）のないものだけ
  // 中の動画・連番の、長さ・大きさ・音声の有無（同じファイルは、1 回だけ調べる）
  const compInfo = new WeakMap();
  function compProbe(file, seq) {
    const k = seq || file;
    if (!compInfo.has(k)) compInfo.set(k, (async () => {
      const url = seq ? null : URL.createObjectURL(file), v = seq ? seqVideo(seq) : document.createElement('video');
      if (!seq) { v.preload = 'metadata'; v.muted = true; v.src = url; }
      const ok = await new Promise((res) => { v.addEventListener('loadedmetadata', () => res(true), { once: true }); v.addEventListener('error', () => res(false), { once: true }); setTimeout(() => res(false), 20000); });
      if (ok && !isFinite(v.duration)) await probeDuration(v);
      const r = { url, duration: ok && isFinite(v.duration) ? v.duration : 0, width: v.videoWidth, height: v.videoHeight, hasAudio: seq ? !!(seq.comp && seq.comp.hasAudio) : await detectAudio(file).catch(() => null) };
      if (!seq) { v.removeAttribute('src'); v.load(); }
      if (!r.duration) compInfo.delete(k);
      return r;
    })());
    return compInfo.get(k);
  }
  /*
   * プロジェクト（doc）と、そろえた動画（res：media の id → { state, file, files }）から、連番と同じ形の素材を作る。
   *   読み方は loadProject と同じ。ただし、いまのプロジェクトには触らず、中身だけを別に組み立てる。見つからなかった動画は、同じ長さの空白
   *   clear：何もない所を透明にする（false なら黒）。name：素材の名前、base：拡張子を除いた名前
   */
  async function compOpen({ doc, res, name, base, clear }) {
    const s = doc.settings || {}, O = window.ClipJoinerOffline, IS = window.ImageSequence, okRes = (id) => { const r = res.get(id); return r && r.state === 'ok' ? r : null; };
    const S = {
      res: RES_PRESETS.includes(s.res) ? s.res : settings.res, customW: s.customW >= 16 ? Math.round(s.customW) : settings.customW, customH: s.customH >= 16 ? Math.round(s.customH) : settings.customH,
      fit: s.fit === 'cover' || s.fit === 'contain' ? s.fit : settings.fit, fps: [24, 30, 60].includes(s.fps) ? s.fps : settings.fps, noAudio: s.noAudio === true,
    };
    for (const x of Array.isArray(doc.personMasks) ? doc.personMasks : []) { try { if (!window.PersonMask.get(x.id)) window.PersonMask.put(await window.PersonMask.decode(x)); } catch (e) { console.warn(e); } }
    // 1. 使っている動画・連番・静止画・プロジェクト
    const bad = []; // このブラウザで開けなかったもの
    const used = nestUses(doc), got = new Map(); // media の id → { file, seq, url, duration, width, height, hasAudio }
    await Promise.all((doc.media || []).filter((m) => used.has(m.id)).map(async (m) => {
      const r = okRes(m.id);
      let file = r && r.file, seq = null;
      if (m.kind === 'nest' && !file) {
        if (!m.doc) return;
        const sub = new Map();
        for (const [k, v] of res) if (k.startsWith(m.id + '/')) sub.set(k.slice(m.id.length + 1), v);
        try { seq = await compOpen({ doc: m.doc, res: sub, name: m.name, base: nestBase(m.name), clear: !!m.clear }); } catch (e) { console.warn(e); return; } // 中が空のプロジェクト：空白にする
        bad.push(...seq.bad);
        file = seq.files[0];
      } else if (!r) return;
      else if (m.kind === 'nest') { const n = nests.get(file); if (n && n.seq) seq = n.seq; }
      else if (m.kind === 'audio') { got.set(m.id, { file }); return; }
      else if (m.kind === 'image') seq = IS.makeSequence([file], m.name || file.name, 1 / STILL_FRAME);
      else if (m.kind === 'seq') {
        seq = r.seq || seqFromFiles(m, r.files);
        file = seq.files[0];
      } else { seq = r.seq || (await window.QuickTime.open(file, { alpha: m.alpha })) || null; if (seq) file = seq.files[0]; }
      const info = await compProbe(file, seq);
      if (info.duration > 0) got.set(m.id, { file, seq, ...info }); else bad.push(m.name);
    }));
    // 2. トラックとクリップ
    const trs = [], first = [];
    withSettings(S, () => {
      const ids = [...BASE_TIDS, ...(doc.tracks || []).map((t) => t && t.id)];
      for (const td of (doc.tracks || []).filter((t) => t && TID_RE.test(t.id)).sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id))) {
        const tr = {
          id: td.id, visible: td.visible !== false, opacity: typeof td.opacity === 'number' && isFinite(td.opacity) ? clamp(td.opacity, 0, 1) : 1, muted: !!td.muted, clips: [],
        };
        for (const cd of clipDocs(td)) {
          const m = cd.gap ? null : doc.media.find((x) => x.id === cd.media), g = m ? got.get(m.id) : null, still = !!g && m.kind === 'image';
          if (!g && !(cd.dur > 0)) continue;
          const c = {
            id: uid(), name: m ? m.name : '', file: g ? g.file : null, seq: g ? g.seq : null, url: g ? g.url : null, width: g ? g.width : 0, height: g ? g.height : 0, hasAudio: g ? g.hasAudio : false,
            duration: g && !still ? g.duration : STILL_FRAME, in: 0, out: g && !still ? g.duration : STILL_FRAME, startSpeed: 1, holdStart: 0, holdEnd: g && !still ? 0 : Math.max(0, cd.dur || 0), keys: [],
            muted: false, volume: 1, flipH: false, flipV: false, reverse: false, tf: tfDefault(), tfKeys: [], marks: [], op: 1, opKeys: [], key: keyDefault(), pm: null, mask: null, sep: null, ready: true, still, gap: !g,
          };
          if (g) applyClipDoc(c, cd);
          tr.clips.push(c);
          if (g && !cd.ink) first.push(c);
        }
        buildTrackPieces(tr);
        trs.push(tr);
      }
    });
    const [W, H] = withSettings(S, () => sizeFor(first[0] || null));
    const stack = Array.isArray(doc.stack) ? doc.stack.filter((id, i, a) => trs.some((t) => t.id === id) && a.indexOf(id) === i) : [];
    const vis = (stack.length === trs.length ? stack.map((id) => trs.find((t) => t.id === id)) : trs).filter((t) => t.visible && t.pieces.length);
    if (!vis.length) throw new Error('このプロジェクトのタイムラインには、クリップがありません。');
    const total = Math.max(...vis.map((t) => t.total)), frames = Math.max(1, Math.round(total * S.fps));
    // 3. テキスト・声・音のブロック
    const texts = (Array.isArray(doc.texts) ? doc.texts : []).filter((x) => x && typeof x.text === 'string'), say = doc.say && typeof doc.say === 'object' ? doc.say : {};
    const says = say.on === false ? [] : texts.map((x) => { const v = x.say && (say.bufs || {})[x.say.id], f = v && sayPcm(v); return { x, e: f ? { buf: sayBuf(v.sr, f) } : null }; }).filter((v) => v.e);
    const sayO = { gain: isFinite(say.gain) ? +say.gain : 1, duck: isFinite(say.duck) ? +say.duck : 1 };
    const ats = (Array.isArray(doc.audioTracks) ? doc.audioTracks : []).filter((t) => t && Number.isInteger(t.id));
    const blocks = withSettings(S, () => (Array.isArray(doc.audio) ? doc.audio : []).filter((ad) => ad && got.has(ad.media)).map((ad) => {
      const at = ats.length ? ats.find((t) => t.id === ad.track) || ats[0] : { on: doc.sepOn !== false };
      const a = { g: got.get(ad.media), on: at.on !== false, t0: Math.max(0, snapOut(+ad.t0 || 0)), in: Math.max(0, +ad.in || 0), out: Math.max(0, +ad.out || 0), volume: typeof ad.volume === 'number' && isFinite(ad.volume) ? clamp(ad.volume, 0, 2) : 1 };
      const vk = volFromDoc(ad.vkeys, aclipDur(a));
      if (vk) a.vkeys = vk;
      return a;
    })).filter((a) => a.on && a.out - a.in > 0.001);
    const clipAudible = (c) => !c.still && !c.gap && !silentSeq(c) && c.hasAudio !== false && !c.muted && !c.sep && !c.reverse;
    const pieces = vis.filter((t) => !t.muted).flatMap((t) => t.pieces);
    const hasAudio = !S.noAudio && (blocks.length > 0 || says.length > 0 || pieces.some((p) => p.type === 'play' && clipAudible(p.clip)));
    let mix = null; // 中の音を、全部混ぜた 1 本（WAV）。はじめて要るときに作る
    const audioFile = () => (mix = mix || (async () => {
      const bufs = new Map();
      const bufOf = async (a) => {
        if (!bufs.has(a.g.file)) { const ctx = new OfflineAudioContext(2, 1, SEP_SR); bufs.set(a.g.file, await ctx.decodeAudioData(await (a.g.seq && a.g.seq.audioFile ? await a.g.seq.audioFile() : a.g.file).arrayBuffer()).catch(() => null)); }
        return bufs.get(a.g.file);
      };
      return window.Comp.wav(await O.renderAudio({ pieces, totalDur: total, clipAudible, mixAudio: async (ch, sr) => { await sepMixInto(ch, sr, blocks, bufOf); sayMixInto(ch, sr, sayO, says); } }, () => {}, { aborted: false }), O.SR, `${base}.wav`);
    })().catch((e) => { mix = null; throw e; }));
    // 4. 連番と同じ形にする（files は、フレームの数だけ並べた目印。中身はない）
    const job = {
      tracks: vis.map((t) => ({ pieces: t.pieces, opacity: t.opacity })), width: W, height: H, fps: S.fps, frames, fit: S.fit, bg: clear ? null : '#000', tfAt: tfForDraw, opAt,
      drawOver: doc.textVisible !== false && texts.some((x) => x.text) ? (g, t, w, h) => { for (const x of texts) if (textShownAt(x, t)) drawTextItem(g, x, w, h); } : null,
    };
    const token = new File([], `${base}.mp4`, { type: 'video/mp4', lastModified: Date.now() });
    let src = null, idle = 0, line = Promise.resolve();
    const seq = {
      name, fps: S.fps, files: new Array(frames).fill(token), size: 0, nums: null, digits: 0, bad,
      comp: { ...job, W, H, hasAudio, pmOn, shownTime, setTime: setVideoTime, prime: primeVideo },
      audioFile, openSource: (c, notes) => O.openStack(job, !!c.reverse, notes), makeVideo: () => new window.Comp.CompVideo(seq),
      // i 枚目だけを作る（サムネイル・人物マスク）
      decode(i) {
        const p = line.then(async () => { clearTimeout(idle); src = src || O.openStack(job, false, []); return createImageBitmap(await src.frameAt((i + 0.5) / S.fps)); });
        line = p.catch(() => {}).then(() => { clearTimeout(idle); idle = setTimeout(() => { if (src) src.close(); src = null; }, 1500); });
        return p;
      },
    };
    return seq;
  }
  const nestBase = (name) => String(name || '').replace(/\.(mcvproj|otio|json)$/i, '') || 'project';
  // meta（name・doc・clear・video …）と、そろえた動画から、素材の File を作って、nests に入れる
  async function nestBuild(meta, res, progress, signal) {
    const base = nestBase(meta.name), n = { ...meta, res, seq: null, newer: false };
    let file;
    if (meta.video) ({ file, key: n.key } = await nestRender({ doc: meta.doc, res, name: base }, progress, signal));
    else {
      progress({ ratio: 0, text: `「${base}」を開いています…` });
      n.key = nestKey(meta.doc, res);
      n.seq = await compOpen({ doc: meta.doc, res, name: meta.name, base, clear: !!meta.clear });
      file = n.seq.files[0];
    }
    nests.set(file, n);
    return file;
  }
  const nestAbort = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  // 枠の中で呼ばれる：プロジェクトを開いて、1 本の動画にする
  async function nestMake(o, progress, signal) {
    if (hasNest(o.doc)) await fillNests(o, progress, signal);
    await loadProject(o);
    for (let i = 0; i < 80 && allClips().some((c) => c.ready && !c.seq && c.hasAudio == null); i++) await nap(50); // 音声の有無が分かるまで
    buildPieces();
    if (!anyPieces()) throw new Error('このプロジェクトのタイムラインには、クリップがありません。');
    Object.assign(settings, { badge: false, frameNo: false, pip: false });
    applyOutputSize();
    const [W, H] = outputSize(), fps = settings.fps;
    const bitrate = Math.round(clamp(W * H * fps * 0.35, 12e6, W * H > 2560 * 1440 ? 100e6 : 50e6)); // 素材にして、もう一度書き出すので、高めの画質
    const res = await window.ClipJoinerOffline.render({ ...cacheJob(W, H, Math.round(Math.min(bitrate, Math.max(4e6, (NEST_BYTES * 8) / Math.max(1, playEnd()))))), trimAudio: true }, progress, signal);
    return { blob: res.blob, frames: res.frames, fps, W, H };
  }
  // 枠の中に渡すファイル：中身のない目印（プロジェクトの素材）は渡さない。枠の中で、その中の動画から組み立て直す
  const sendRes = (res) => new Map([...res].filter(([, r]) => !(r.file && (nests.get(r.file) || {}).seq)).map(([k, { state, file, files, note }]) => [k, { state, file, files, note }]));
  // 見えない枠を用意して、その中で nestMake を動かす。返り値：{ file, key }
  async function nestRender(o, progress, signal) {
    const key = nestKey(o.doc, o.res), hit = await nestCacheGet(key);
    if (hit) return { file: hit, key };
    if (!offlineOk) throw new Error('このブラウザでは、プロジェクトを動画に変換できません（「通常レンダリング」が使えるブラウザ。Chrome / Edge をお使いください）。');
    const frame = el('iframe', { class: 'nest-frame', 'aria-hidden': 'true', tabindex: '-1' });
    frame.src = location.href.split(/[?#]/)[0] + '?nest';
    document.body.append(frame);
    const stopped = new Promise((_, ng) => { if (signal.aborted) ng(nestAbort()); signal.addEventListener('abort', () => ng(nestAbort()), { once: true }); });
    stopped.catch(() => {});
    try {
      progress({ ratio: 0, text: `「${o.name}」を開いています…` });
      let J = null;
      for (let i = 0; !J; i++) {
        if (i > 600) throw new Error('プロジェクトを描き出すための枠を、開けませんでした（この環境では使えません）。');
        await Promise.race([nap(50), stopped]);
        try { const w = frame.contentWindow; J = w.ClipJoinerOffline && w.ClipJoiner && w.ClipJoiner.nestMake ? w.ClipJoiner : null; } catch { throw new Error('この環境（ほかのページの中・パソコンに保存したファイル）では、プロジェクトを動画に変換できません。サイトを直接開いて、お使いください。'); }
      }
      const r = await Promise.race([J.nestMake({ doc: JSON.parse(JSON.stringify(o.doc)), res: sendRes(o.res), name: o.name, handle: null }, ({ ratio, text }) => progress({ ratio, text: `「${o.name}」：${text}` }), signal), stopped]);
      const file = new File([await r.blob.arrayBuffer()], `${o.name}.mp4`, { type: 'video/mp4', lastModified: Date.now() });
      await nestCachePut(key, file);
      return { file, key };
    } finally { frame.remove(); }
  }
  // 外のプロジェクトを開くとき：中のプロジェクトを、順に組み立てて（または、動画にして）、res に入れる
  async function fillNests(o, progress, signal) {
    for (const m of o.doc.media) {
      if (m.kind !== 'nest' || !m.doc) continue;
      const pre = m.id + '/', got = o.res.get(m.id);
      const meta = { name: m.name, doc: m.doc, key: m.key, mtime: m.modified || 0, handle: (o.stored && o.stored[m.id]) || null, handles: nestHandles(o, pre), clear: !!m.clear, video: !!m.video, made: !!m.made };
      const keep = (file) => { nests.set(file, { ...meta, video: true, seq: null, res: null }); o.res.set(m.id, { state: 'ok', file, note: '' }); }; // 残っていた動画を使う
      if (got && got.state === 'ok') { if (!nests.has(got.file)) keep(got.file); } // nests にあるもの：この画面で、もう組み立ててある
      else {
        const sub = new Map();
        for (const [k, v] of o.res) if (k.startsWith(pre)) sub.set(k.slice(pre.length), v);
        if (sub.size && ![...sub.values()].some((x) => x.state === 'ok')) { // 1 つも見つからない：前に作った動画が残っていれば、それを使う。なければ、ほかの動画と同じく、空白にする
          const old = await nestCacheGet(m.key);
          if (old) keep(old);
          continue;
        }
        try {
          const file = await nestBuild(meta, sub, progress, signal), n = nests.get(file);
          o.res.set(m.id, { state: 'ok', file, note: '' });
          if (n.seq && n.seq.bad.length) (o.nestBad = o.nestBad || []).push(`${m.name}：${n.seq.bad.join('、')}`);
        }
        catch (e) { // 作れない（この環境では使えない など）：その素材だけ空白にして、ほかは開く
          if (e && e.name === 'AbortError') throw e;
          console.warn(e);
          o.nestErr = `「${m.name}」：${(e && e.message) || e}`;
        }
      }
    }
    return true;
  }
  // 中の動画の場所（ハンドル）：いま読めたもの・前に覚えたもの
  function nestHandles(o, pre) {
    const out = {};
    for (const [k, h] of Object.entries(o.stored || {})) if (k.startsWith(pre)) out[k.slice(pre.length)] = h;
    for (const [k, r] of o.res) {
      if (!k.startsWith(pre) || r.state !== 'ok') continue;
      const h = r.files ? (r.files.length && r.files.every((f) => fileDirs.get(f) === fileDirs.get(r.files[0])) ? fileDirs.get(r.files[0]) : null) : fileHandles.get(r.file);
      if (h) out[k.slice(pre.length)] = h;
    }
    return out;
  }
  // 進み具合を出しながら動かす。中止・失敗のときは null
  async function nestRun(fn, title = NEST_TITLE, fail = 'プロジェクトを、素材にできませんでした。') {
    if (state.exporting || pcache.building) { toast('書き出し中は、使えません'); return null; }
    stop();
    const controller = new AbortController();
    state.exporting = { offline: true, controller, running: false, cache: true };
    setSrcWide(false);
    setExportBusy(true);
    const show = ({ ratio, text }) => renderVeil(true, ratio, text, title);
    show({ ratio: 0, text: '準備中…' });
    try { return await fn(show, controller.signal); }
    catch (e) {
      if (e && e.name === 'AbortError') toast('中止しました');
      else { console.error(e); showMessage(fail + '\n' + ((e && e.message) || e)); }
      return null;
    } finally {
      state.exporting = null;
      setExportBusy(false);
      renderVeil(false);
    }
  }
  // 選んだプロジェクトを、素材に加える（o.replace があるときは、その素材を、新しい内容にする）
  async function addNest(o) {
    const doc = nestPrune(o.doc), old = o.replace ? nests.get(o.replace) : null;
    const meta = { name: o.file, doc, mtime: o.mtime || 0, handle: o.handle, handles: nestHandles(o, ''), clear: old ? !!old.clear : true, video: !!(old && old.video) };
    const file = await nestRun((p, s) => nestBuild(meta, o.res, p, s));
    if (!file) return;
    const miss = doc.media.filter((m) => { const x = o.res.get(m.id); return m.kind !== 'nest' && (!x || x.state !== 'ok'); }).length;
    await rememberOpened(o);
    if (old && old.key === nests.get(file).key) {
      Object.assign(old, { mtime: meta.mtime, handle: meta.handle || old.handle, newer: false });
      refreshAll();
      toast(`「${old.name}」は、最新の内容です`);
      return;
    }
    const bad = (nests.get(file).seq || {}).bad || [];
    const tail = (miss ? `\n見つからなかった ${miss} つは、空白にしてあります` : '') + (bad.length ? `\nこのブラウザで再生できない動画は、空白にしてあります（${bad.join('、')}）` : '');
    if (!old) { addClips([[file, nests.get(file).seq]]); toast(`「${meta.name}」を、1 本の素材として読み込みました${tail}`, null, 3200); return; }
    const short = await replaceNest(o.replace, file);
    toast(`「${meta.name}」を、最新の内容に更新しました${short ? `\n短くなった ${short} か所は、後ろを空白にしてあります（ほかのクリップの位置は、そのままです）` : ''}${tail}`, null, 4200);
  }
  // 素材とクリップの動画を、入れ替える（置いた範囲・速さ・動きなどは、そのまま）。短くなったクリップの数を返す
  async function replaceNest(from, to) {
    commit();
    const waits = [], selected = state.selectedId;
    let short = 0;
    const swap = (c) => {
      const n = createClip(to, (nests.get(to) || {}).seq || null), all = c.in < EPS && c.out > c.duration - EPS;
      Object.assign(n, { track: c.track, bin: c.bin });
      if (c.tags) n.tags = c.tags.slice();
      if (c.memo) n.memo = c.memo;
      waits.push(hookClip(n, { ...JSON.parse(JSON.stringify({ in: c.in, out: c.bin && all ? 1e9 : c.out, startSpeed: c.startSpeed, holdStart: c.holdStart, holdEnd: c.holdEnd, muted: c.muted, volume: c.volume, flipH: c.flipH, flipV: c.flipV, reverse: c.reverse, keys: c.keys, tf: c.tf, tfKeys: c.tfKeys, op: c.op, opKeys: c.opKeys.map((k) => [k.t, k.v]), key: c.key, pm: c.pm, mask: c.mask || undefined, sep: c.sep || undefined, marks: markDoc(c.marks) })) }));
      c.video.pause();
      revRelease(c);
      if (selected === c.id) state.selectedId = n.id;
      return n;
    };
    bin = bin.map((c) => (c.file === from ? swap(c) : c));
    const pairs = [];
    for (const tr of tracks) for (const [i, c] of tr.clips.entries()) if (c.file === from) { const n = swap(c); tr.clips[i] = n; pairs.push([tr, c, n]); }
    const k0 = sepKeys.get(from);
    if (k0) for (const a of aclips) if (a.key === k0) a.key = sepKeyOf(to);
    refreshAll();
    await Promise.race([Promise.all(waits), nap(30000)]);
    for (const c of everyClip()) if (c.file === to) updateClipGain(c); // 引き継いだ音声の on / off・音量を、鳴らすほうにも入れる
    const blank = pairs.length ? await blankFile() : null;
    for (const [tr, c, n] of pairs) {
      const d = clipOutFrames(c) - (n.ready ? clipOutFrames(n) : 0), at = tr.clips.indexOf(n);
      if (d <= 0 || at < 0) continue;
      short++;
      tr.clips.splice(at + 1, 0, makeStillClip(blank, d / settings.fps, tr, true));
    }
    const dur = bin.concat(pairs.map((p) => p[2])).find((c) => c.file === to && c.ready);
    if (k0 && dur) aclips = aclips.map((a) => (a.key === sepKeys.get(to) && a.out > dur.duration ? { ...a, out: dur.duration } : a)).filter((a) => a.out - a.in > 0.001);
    buildPieces();
    refreshAll();
    if (state.mode === 'program') seekProgram(clamp(state.progT, 0, Math.max(0, playEnd() - 1 / settings.fps)));
    return short;
  }
  // 中の動画（media の id → { state, file, … }）。残っていた動画で開いたものは、中の動画を、覚えている場所から読む。見つからなければ null
  async function nestRes(n) {
    if (n.res) return n.res;
    const list = flatMedia(n.doc), rs = await Promise.all(list.map((m) => resolveStored(m, n.handles[m.id], true)));
    if (list.some((m, i) => needsFile(m) && rs[i].state !== 'ok')) { toast(`中の動画が、元の場所に見つかりません。\n${n.made ? 'プロジェクトを開き直して、動画を選び直してください' : '「最新の内容に更新」で、プロジェクトを選び直してください'}`, null, 5000); return null; }
    return new Map(list.map((m, i) => [m.id, rs[i]]));
  }
  // 透明にする・動画に変換する・プロジェクトのままに戻す：同じ内容で作り直して、素材と、置いたクリップを、入れ替える
  async function remakeNest(c, want, done) {
    const n = nestOf(c);
    if (!n || blockedWhileRec()) return;
    if (state.exporting) { toast('書き出し中は、変えられません'); return; }
    const res = await nestRes(n);
    if (!res) return;
    const file = await nestRun((p, s) => nestBuild({ ...n, ...want }, res, p, s));
    if (!file) { refreshAll(); return; }
    await replaceNest(c.file, file);
    toast(done, null, 3200);
  }
  // 「最新の内容に更新」：元のプロジェクトファイルを読み直す。場所を知らないときは、選んでもらう
  async function updateNest(c) {
    const n = nestOf(c);
    if (!n || blockedWhileRec()) return;
    if (state.exporting) { toast('書き出し中は、更新できません'); return; }
    let h = n.handle;
    if (h) {
      try {
        if ((await h.requestPermission({ mode: 'read' })) !== 'granted') { toast('読む許可が出ていないので、更新していません'); return; }
        await openProjectFile(await h.getFile(), h, { replace: c.file });
        return;
      } catch { h = null; toast(`「${n.name}」が、元の場所に見つかりません。選び直してください`); }
    }
    nestPick = c.file;
    if (canPickProject()) {
      try {
        const [p] = await window.showOpenFilePicker({ id: 'motioncheck-project', multiple: false, startIn: 'documents', types: OPEN_TYPES });
        nestPick = null;
        await openProjectFile(await p.getFile(), p, { replace: c.file });
        return;
      } catch (e) { if (e && e.name === 'AbortError') { nestPick = null; return; } }
    }
    $('#projInput').click();
  }
  let nestPick = null; // 更新する素材の動画（ふつうのファイル選択で、選び直してもらっている間）
  // このページに戻ってきたとき：元のプロジェクトファイルが、保存し直されているかを見る（読む許可があるものだけ。更新は、ボタンで）
  async function nestCheckNewer() {
    const list = [...new Set(everyClip().map(nestOf).filter((n) => n && n.handle && !n.newer))];
    let got = 0;
    for (const n of list) {
      try {
        if ((await n.handle.queryPermission({ mode: 'read' })) !== 'granted') continue;
        if ((await n.handle.getFile()).lastModified > n.mtime) { n.newer = true; got++; }
      } catch { /* 移動・削除された */ }
    }
    if (got) refreshAll();
  }
  /*
   * まとめる・ばらす（1211u から。After Effects のプリコンポーズにあたる）
   *   まとめる（groupClips）：選んだクリップ（トラックをまたいでもよい。音のブロック・テキストも）だけの、小さなプロジェクトを作って、
   *     プロジェクトの素材と同じ仕組み（nestBuild）で 1 本の素材にし、元のクリップと入れ替える。nests の made = true
   *     ・長さは、選んだもののうち、いちばん早い始まり〜いちばん遅い終わり。間は空白（透明）。ほかのクリップの位置は、変えない
   *     ・置くのは、選んだクリップのうち、いちばん手前のトラック。そこが空いていない・トラックに不透明度が付いているときは、すぐ手前に、新しいトラックを足す
   *     ・クリップの編集（速さ・スライド・不透明度・マスクなど）は、中に残る。トラックの不透明度・音の off も、2 本以上のトラックをまとめるときは、中に写す
   *   ばらす（ungroupClip）：1 本のクリップを、中のクリップに戻す。「まとめる」で作ったものも、読み込んだプロジェクトも
   *     ・使っている範囲（イン点〜アウト点）だけ。端のクリップは、そこで切る（cropClip）
   *     ・元と同じ名前のトラックが空いていれば、そこへ。だめなら、このクリップの場所から手前へ。空きがなければ、トラックを足す
   *     ・このクリップに付けた、時間の編集（速さ・静止・逆再生）があるときは、ばらせない。見た目の編集（スライドなど）は、なくなる（聞いてから）
   */
  // トラックの中身と、その始まり・長さ（フレーム）。読み込めていないものは、長さ 0（buildTrackPieces と同じ）
  const trackItems = (tr) => { let f = 0; return tr.clips.map((c) => { const q = { c, f0: f, n: c.ready ? clipOutFrames(c) : 0 }; f += q.n; return q; }); };
  const itemsHit = (xs, ys) => xs.some((x) => ys.some((y) => x.f0 < y.f0 + y.n && y.f0 < x.f0 + x.n)); // 時間が重なるか
  const lookOf = (tr) => ({ visible: tr.visible, opacity: tr.opacity, muted: tr.muted }); // トラックの設定
  const sameLook = (x, y) => x.visible === y.visible && Math.abs(x.opacity - y.opacity) < 1e-6 && x.muted === y.muted;
  const plainLook = (x) => sameLook(x, makeTrackLook());
  // トラックを、決めた時刻の並びにする。items：[{ c, f0, n }]（重ならないもの）。間は空白で埋める（場所と長さが同じ空白が、いまあれば、それを使う）。end：ここまでは、後ろにも空白を残す
  function layTrack(tr, items, end, blank) {
    const old = new Map(trackItems(tr).filter((q) => q.c.gap).map((q) => [`${q.f0}|${q.n}`, q.c])), out = [];
    let cur = 0;
    const gapTo = (f) => {
      if (f <= cur) return;
      const c = old.get(`${cur}|${f - cur}`) || makeStillClip(blank, (f - cur) / settings.fps, tr, true);
      out.push(c);
      cur = f;
    };
    for (const q of items.slice().sort((x, y) => x.f0 - y.f0)) { gapTo(q.f0); q.c.track = tr.id; out.push(q.c); cur = q.f0 + q.n; }
    gapTo(end);
    for (const c of tr.clips) if (!out.includes(c)) { revRelease(c); c.video.pause(); }
    tr.clips.splice(0, tr.clips.length, ...out);
    for (const c of out) updateClipGain(c);
  }
  // 使っていない名前の映像トラックを、重ね順の i 番目に足す
  function insertTrack(i, look) {
    let n = 0;
    while (trackById(tidAt(n))) n++;
    const tr = Object.assign(makeTrack(tidAt(n)), look || {});
    tracks.push(tr);
    stackOrder.splice(i, 0, tr.id);
    return tr;
  }
  const groupName = () => { const used = new Set(everyClip().map(nestOf).filter(Boolean).map((n) => n.name)); let k = 1; while (used.has(`まとめ ${k}`)) k++; return `まとめ ${k}`; };
  // まとめる。only：右クリックしたクリップ（一緒に選んでいるものがあれば、それも）。省くと、選んでいるもの
  async function groupClips(anchor, only = null) {
    if (blockedWhileRec()) return null;
    if (state.exporting || pcache.building) { toast('書き出し中は、使えません'); return null; }
    buildPieces();
    const t = tailInfo(), sel = selectedClip(), all = !!t && (!only || t.clips.has(only));
    const one = only || (state.mode === 'program' && sel && !isBin(sel) && state.autoSel !== sel.id ? sel : null);
    const set = new Set((all ? [...t.clips] : one ? [one] : []).filter((c) => !c.gap)), sounds = all ? t.sounds : [], txts = all ? t.texts : [];
    if (!set.size) {
      toast(sounds.length || txts.length ? '映像のクリップも、一緒に選んでください（音・テキストだけは、まとめられません）'
        : 'まとめるクリップを、先に選んでください\nタイムラインで、囲むようにドラッグするか、Shift を押しながらクリックすると、何本も選べます', anchor, 3800);
      return null;
    }
    if ([...set].some((c) => !c.ready)) { toast('読み込みが終わってから、まとめてください', anchor); return null; }
    const fps = settings.fps, F = (s) => Math.round(s * fps), level = (tr) => stackOrder.indexOf(tr.id);
    const rows = tracks.map((tr) => { const at = trackItems(tr); return { tr, at, own: at.filter((q) => set.has(q.c)), rest: at.filter((q) => !q.c.gap && !set.has(q.c)) }; }).sort((x, y) => level(x.tr) - level(y.tr));
    const picks = rows.filter((r) => r.own.length), top = picks[picks.length - 1], low = picks[0];
    const f0 = Math.min(...picks.map((r) => r.own[0].f0), ...sounds.map((a) => F(a.t0)), ...txts.map((x) => F(x.t0)));
    const f1 = Math.min(F(totalDur), Math.max(...picks.flatMap((r) => r.own.map((q) => q.f0 + q.n)), ...sounds.map((a) => F(a.t0) + aclipFrames(a)), ...txts.map((x) => F(x.t0 + x.dur)))); // 完成動画の終わりより後ろは、出ない・鳴らない
    // 1 本のトラックだけなら、トラックの設定は、外のトラックのものが、そのまま効く。2 本以上なら、中に写して、設定のないトラックに置く
    const solo = picks.length === 1 && !txts.length && !(sounds.length && (top.tr.muted || !top.tr.visible));
    if (!solo && !picks.some((r) => r.tr.visible)) { toast('隠しているトラックのクリップだけなので、まとめられません（👁 で、表示してください）', anchor, 3400); return null; }
    const busy = itemsHit([{ f0, n: f1 - f0 }], top.rest), fresh = busy || !(solo || plainLook(top.tr));
    const over = picks.some((r) => rows.some((y) => level(y.tr) > level(r.tr) && level(y.tr) <= level(top.tr) && y.tr.visible && itemsHit(r.own, y.rest))); // 間の、選んでいないクリップより手前に出る
    const part = {
      t0: f0 / fps, size: outputSize(), sounds, texts: txts,
      tracks: picks.map((r) => {
        const list = [];
        let cur = f0;
        for (const q of r.own) { if (q.f0 > cur) list.push(q.f0 - cur); list.push(q.c); cur = q.f0 + q.n; }
        if (f1 > cur) list.push(f1 - cur);
        return { id: r.tr.id, ...(solo ? makeTrackLook() : lookOf(r.tr)), list };
      }),
    };
    const name = groupName(), blank = await blankFile();
    const src = await nestRun(async (p, s) => {
      p({ ratio: 0, text: `「${name}」を作っています…` });
      const { doc, res, handles } = await projectDoc(part);
      const file = await nestBuild({ name, doc, mtime: 0, handle: null, handles, clear: true, video: false, made: true }, res, p, s);
      const c = createClip(file, nests.get(file).seq);
      Object.assign(c, { bin: true, track: null });
      await Promise.race([hookClip(c), nap(20000)]);
      if (!c.ready) throw new Error('中の動画を、読み込めませんでした。');
      return c;
    }, 'まとめています', 'まとめられませんでした。');
    if (!src || ![...set].every((c) => tracks.some((tr) => tr.clips.includes(c)))) return null;
    stop();
    commit();
    bin.push(src);
    const c = cloneClip(src, () => { if (state.mode === 'program' && !state.playing && !state.exporting) seekProgram(state.progT); });
    Object.assign(c, { duration: src.duration, width: src.width, height: src.height, ready: true });
    const dst = fresh ? insertTrack(level(top.tr) + 1, solo ? lookOf(top.tr) : null) : top.tr, mine = { c, f0, n: f1 - f0 };
    for (const r of picks) {
      const last = r.at[r.at.length - 1];
      layTrack(r.tr, [...r.rest, ...(r.tr === dst ? [mine] : [])], last.c.gap ? last.f0 + last.n : 0, blank);
    }
    if (fresh) layTrack(dst, [mine], 0, blank);
    dropPicked(sounds, txts);
    tail = null;
    showOnly(c, dst);
    const more = [set.size > 1 ? `${set.size} 本のクリップ` : `「${[...set][0].name}」`, sounds.length ? `音 ${sounds.length} つ` : '', txts.length ? `テキスト ${txts.length} つ` : ''].filter(Boolean).join('・');
    toast([`${more}を、「${name}」にまとめました`,
      fresh ? (busy ? `同じ時間に、選んでいないクリップがあるので、新しいトラック ${dst.id} に置きました` : `トラックに、不透明度などが付いているので、新しいトラック ${dst.id} に置きました`) : '',
      over ? '間のトラックの、選んでいないクリップよりも、手前に重なります（重なりかたが変わります）' : '',
      'Ctrl+Z で戻せます。あとから「ばらす」こともできます'].filter(Boolean).join('\n'), anchor, 4200);
    return c;
  }
  // 音のブロック・テキストを、タイムラインから外す
  function dropPicked(sounds, txts) {
    if (sounds.length) { aclips = aclips.filter((a) => !sounds.includes(a)); if (!selAclip()) state.selAudio = null; sepStopAll(); }
    if (!txts.length) return;
    if (txts.some((x) => x.id === textTool.selId)) { voiceStop(true); textTool.selId = null; }
    texts = texts.filter((x) => !txts.includes(x));
    textTool.ver++;
    renderTextPanel(true);
  }
  // クリップ c を選んで、描き直す（白い線は、動かさない）
  function showOnly(c, tr) {
    state.selAudio = null; state.selVkey = null; state.selOkey = null; state.selectedKeyId = null; state.selectedSeg = 0;
    setActiveTrack(tr.id, false);
    state.selectedId = c.id; state.autoSel = null;
    applyOutputSize();
    buildPieces();
    if (state.mode !== 'program') setMode('program');
    refreshAll();
    seekProgram(clamp(state.progT, 0, Math.max(0, playEnd() - 1 / settings.fps)));
  }
  // クリップの長さを、伸縮率をわずかに直して、frames フレームに合わせる（フレームレートの違うプロジェクトから戻したとき）
  function fitClip(c, frames) {
    if (c.still || c.gap) { setStillDuration(c, frames / settings.fps); return; }
    const d = frames - clipOutFrames(c);
    if (!d) return;
    const seg = clipSegments(c).map((s) => ({ s, n: playFrames(c, (s.b - s.a) / s.speed) })).sort((x, y) => y.n - x.n)[0];
    if (seg.n + d > 0) setSegSpeed(c, seg.s, clamp((seg.s.b - seg.s.a) / ((seg.n + d) / settings.fps), MIN_SPEED, MAX_SPEED));
  }
  /*
   * クリップの、x フレーム目から y フレーム目の手前までだけを残す（0 から数える。映る絵は変えない）。タイムラインに入れる前のクリップに使う
   *   切れない形（逆再生で、速度のキーがある）のときは、false
   */
  function cropClip(c, x, y) {
    const fps = settings.fps, n = clipOutFrames(c);
    if (x <= 0 && y >= n) return true;
    if (c.still || c.gap) setStillDuration(c, (y - x) / fps);
    else {
      if (c.reverse && clipSegments(c).length > 1) return false;
      const box = { clips: [c] };
      const frames = () => { buildTrackPieces(box); return box.pieces.flatMap((p) => Array.from({ length: p.frames }, (_, i) => srcFrameAt(c, srcTimeInPiece(p, (p.f0 + i) / fps)))); }; // 各フレームに映る、元の動画のフレーム
      const want = frames().slice(x, y), b = srcBounds(c), keys0 = c.keys.map((k) => ({ ...k }));
      const keep = box.pieces.map((p) => ({ p, a: Math.max(0, x - p.f0), b: Math.min(p.frames, y - p.f0) })).filter((q) => q.b > q.a), plays = keep.filter((q) => q.p.type === 'play');
      const one = (k) => clamp((b[k + 1] - b[k]) * fps, MIN_SPEED, MAX_SPEED); // そのフレームだけを、1 フレームで映す速さ
      if (!plays.length) { // 静止だけが残る：その絵の、静止にする
        const k = want[0];
        Object.assign(c, { in: b[k], out: b[k + 1], startSpeed: one(k), keys: [], holdStart: 0, holdEnd: (y - x - 1) / fps });
        fitClip(c, y - x);
      } else {
        const A = plays[0], Z = plays[plays.length - 1], h0 = keep[0], h1 = keep[keep.length - 1], shown = (q, m) => want[q.p.f0 + m - x];
        // キーの静止の途中まで残すとき：キーの次のフレームを 1 枚だけ映して、終わる
        const tail = h1.p.type === 'hold' && h1.p.key ? srcFrameAt(c, h1.p.key.t) : -1;
        const set = (from, to) => { // 頭がキーの静止の途中になるときは、その静止を、頭の静止にする
          const len = (q) => (q === Z && tail < 0 ? to : q.p.srcEnd) - (q === A ? from : q.p.srcStart), speed = (q, cut) => (cut ? clamp(len(q) / ((q.b - q.a) / fps), MIN_SPEED, MAX_SPEED) : q.p.nominal);
          const end = tail < 0 ? to : b[tail + 1], keys = keys0.filter((k) => k.t > from + EPS && k.t < end - EPS).map((k) => ({ ...k }));
          if (tail >= 0) Object.assign(keys.find((k) => k.id === h1.p.key.id), { hold: (h1.b - h1.a - 1) / fps, speed: one(tail) });
          const kz = A !== Z && Z.p.seg.startKey ? keys.find((k) => k.id === Z.p.seg.startKey.id) : null;
          if (kz) kz.speed = speed(Z, Z.b < Z.p.frames);
          Object.assign(c, { in: from, out: end, startSpeed: speed(A, A.a > 0 || A.b < A.p.frames), keys, holdStart: h0.p.type === 'hold' ? (h0.b - h0.a) / fps : 0, holdEnd: h1.p.type === 'hold' && tail < 0 ? (h1.b - h1.a) / fps : 0 });
          fitClip(c, y - x);
        };
        // 使う範囲の端は、フレームの区切りの上に置く。最初に映るフレームは決まっているので、反対の端を、前後 2 つまで試して、映る絵の並びがいちばん合うものにする
        const lo = c.reverse ? A.p.srcStart : A.a > 0 ? b[shown(A, A.a)] : A.p.srcStart, hi = c.reverse ? (A.a > 0 ? b[shown(A, A.a) + 1] : A.p.srcEnd) : Z.p.srcEnd;
        const cut = tail < 0 && (c.reverse ? A.b < A.p.frames : Z.b < Z.p.frames), mid = c.reverse ? shown(A, A.b - 1) : shown(Z, Z.b - 1) + 1;
        const ends = cut ? [0, 1, -1, 2, -2].map((d) => b[mid + d]).filter((t) => t != null && (c.reverse ? t >= lo - EPS && t < hi - EPS : t <= hi + EPS && t > (A === Z ? lo : Z.p.srcStart) + EPS)) : [c.reverse ? lo : hi];
        let best = null;
        for (const t of ends) {
          set(c.reverse ? t : lo, c.reverse ? hi : t);
          const got = frames(), bad = got.length === want.length ? got.reduce((m, k, i) => m + Math.abs(k - want[i]), 0) : 1e9;
          if (!best || bad < best.bad) best = { bad, t };
          if (!bad) break;
        }
        set(c.reverse ? best.t : lo, c.reverse ? hi : best.t);
      }
    }
    if (x > 0) for (const k of [...c.tfKeys, ...c.opKeys]) k.t = snapOut(k.t - x / fps); // キーは、絵に付けたまま（頭より前に出たキーは、隠れて残る）
    return clipOutFrames(c) === y - x;
  }
  // 音のブロックの、頭から x 秒と、y 秒より後ろを落とす（聞こえ方は変えない）
  function cropAclip(a, x, y) {
    if (volKeys(a).length) {
      const h = 0.5 / settings.fps, ks = a.vkeys.filter((k) => k.t > x + h && k.t < y - h), v0 = volAt(a, x), v1 = volAt(a, y);
      a.vkeys = [{ t: 0, v: v0 }, ...ks.map((k) => ({ t: k.t - x, v: k.v })), { t: Math.max(0, y - x - 1 / settings.fps), v: v1 }].map((k) => ({ id: uid(), ...k }));
    }
    a.out = Math.min(a.out, a.in + y);
    a.in += x;
  }
  // 中の動画を、いまのプロジェクトで開いている同じファイルにそろえる（素材の一覧と、同じものとして数えられるように）。res は、media の id → { state, file, … }
  function shareRes(doc, res) {
    const have = everyClip().filter((c) => !c.gap && c.file), out = new Map(res);
    const same = (a, b) => a === b || (!!a && !!b && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified);
    for (const m of doc.media || []) {
      const r = res.get(m.id);
      if (m.kind === 'nest') { const x = have.find((c) => nestOf(c) && ((r && r.file === c.file) || nestOf(c).key === m.key)); if (x) out.set(m.id, { state: 'ok', file: x.file }); continue; }
      if (!r || r.state !== 'ok') continue;
      const x = have.find((c) => (m.kind === 'image' ? c.still && c.file.name === r.file.name && c.file.size === r.file.size
        : m.kind === 'seq' ? c.seq && !c.still && !isComp(c) && !isMovSeq(c) && c.seq.files.length === r.files.length && c.seq.fps === (m.fps > 0 ? m.fps : 24) && same(c.seq.files[0], r.files[0]) && same(c.seq.files[c.seq.files.length - 1], r.files[r.files.length - 1])
        : !c.still && !!c.snd === (m.kind === 'audio') && same(c.file, r.file)));
      if (x) out.set(m.id, { ...r, file: x.file, ...(x.seq && !x.still ? { files: x.seq.files, seq: x.seq } : {}) });
    }
    return out;
  }
  // ばらす
  async function ungroupClip(c, anchor) {
    const n = nestOf(c), T = c && tracks.find((tr) => tr.clips.includes(c));
    if (blockedWhileRec()) return false;
    if (!n || !T) { toast('ばらせるのは、タイムラインに置いた「まとめ」と「プロジェクト」のクリップだけです', anchor, 3000); return false; }
    if (state.exporting || pcache.building) { toast('書き出し中は、使えません'); return false; }
    const time = [Math.abs(c.startSpeed - 1) > 1e-6 || c.keys.length ? '速さ' : '', c.holdStart > 0 || c.holdEnd > 0 || c.keys.some((k) => k.hold > 0) ? '静止' : '', c.reverse ? '逆再生' : ''].filter(Boolean);
    if (time.length) { toast(`「${c.name}」に付けた ${time.join('・')} は、中のクリップに移せないので、ばらせません。\n元に戻してから（尺 100%・静止なし・ふつうの再生）、もう一度押してください`, anchor, 4600); return false; }
    const s = n.doc.settings || {}, [W, H] = outputSize(), lost = [
      clipHasTf(c) ? 'スライド（位置・スケール・回転）' : '', clipHasOp(c) ? '不透明度' : '', c.key.on ? '色抜き' : '', c.pm && c.pm.mode !== 'off' ? '人物マスク' : '', maskLive(c) ? 'マスク' : '', c.flipH || c.flipV ? '反転' : '', c.marks.length ? 'マーク' : '',
    ].filter(Boolean), warn = [];
    if (lost.length) warn.push(`このクリップに付けた ${lost.join('・')} は、なくなります。`);
    if (c.width && Math.abs((c.width / c.height) / (W / H) - 1) > 0.01) warn.push(`中のプロジェクトは、画面の形が違います（${c.width}×${c.height}）。1 本ずつ、いまの画面（${W}×${H}）に合わせ直すので、位置と大きさが変わります。`);
    if (warn.length && !(await askDialog(`「${c.name}」を、中のクリップに戻します。\n\n${warn.join('\n')}\n\nばらしたあとも、Ctrl+Z で元に戻せます。`, 'ばらす'))) return false;
    const res0 = await nestRes(n);
    if (!res0) return false;
    const fps = settings.fps, F = (x) => Math.round(x * fps), inFps = [24, 30, 60].includes(s.fps) ? s.fps : fps, blank = await blankFile();
    const at0 = trackItems(T).find((q) => q.c === c), a = F(c.in), N = at0.n, off = at0.f0 - a; // 中の a〜a+N フレームを、外の at0.f0 から
    // 1. 中のクリップを作る（まだ、タイムラインには入れない）
    const got = await nestRun(async (p, sig) => {
      p({ ratio: 0, text: `「${c.name}」をばらしています…` });
      const o = { doc: n.doc, res: shareRes(n.doc, res0), stored: n.handles };
      if (hasNest(o.doc)) await fillNests(o, p, sig);
      const { doc, res } = o, ok = (id) => { const r = res.get(id); return r && r.state === 'ok' ? r : null; }, seqs = new Map(), waits = [];
      let miss = 0;
      for (const x of doc.personMasks || []) { try { if (!window.PersonMask.get(x.id)) window.PersonMask.put(await window.PersonMask.decode(x)); } catch (e) { console.warn(e); } }
      await Promise.all(doc.media.map(async (m) => {
        const r = ok(m.id);
        if (!r) return;
        const q = m.kind === 'nest' ? (nests.get(r.file) || {}).seq : m.kind === 'seq' ? r.seq || seqFromFiles(m, r.files) : m.kind === 'video' ? r.seq || await window.QuickTime.open(r.file, { alpha: m.alpha }) : null;
        if (q) seqs.set(m.id, q);
      }));
      const stack = Array.isArray(doc.stack) ? doc.stack : [], rank = (td) => { const i = stack.indexOf(td.id); return i < 0 ? 1e3 + doc.tracks.indexOf(td) : i; };
      const rows = doc.tracks.filter((td) => td && TID_RE.test(td.id)).sort((x, y) => rank(x) - rank(y)).map((td) => ({ id: td.id, look: lookFromDoc(td), clips: clipDocs(td).map((cd) => {
        const m = cd.gap ? null : doc.media.find((x) => x.id === cd.media), x = clipFromDoc(cd, m, m && ok(m.id), m ? seqs.get(m.id) || null : null, { id: td.id }, blank, waits);
        if (!cd.gap && (!m || !ok(m.id))) miss++;
        if (x) x._dur = cd.dur;
        const k = x && !x.gap && everyClip().find((y) => y !== x && sameMedia(x, y) && y.ready);
        if (k) Object.assign(x, { frameTimes: k.frameTimes, thumbs: k.thumbs, thumb: k.thumb, hasAudio: k.hasAudio, scrub: k.scrub }); // もう調べてあることは、使い回す
        return x;
      }).filter(Boolean) }));
      await Promise.race([Promise.all(waits), nap(30000)]);
      for (const r of rows) r.clips = r.clips.map((x) => { if (x.ready) return x; miss++; return x._dur > 0 ? makeStillClip(blank, x._dur, r, true) : null; }).filter(Boolean);
      // 場所は、中のフレームレートで数えて、外のフレームに直す。使っている範囲の外は、落とす
      for (const r of rows) {
        r.items = withSettings({ fps: inFps }, () => trackItems(r)).map((q) => ({ c: q.c, f0: F(q.f0 / inFps), f1: F((q.f0 + q.n) / inFps) })).filter((q) => !q.c.gap && Math.min(q.f1, a + N) > Math.max(q.f0, a));
        for (const q of r.items) {
          const lo = Math.max(q.f0, a), hi = Math.min(q.f1, a + N);
          if (lo > q.f0 || hi < q.f1) await loadFrameTimes(q.c);
          if (inFps !== fps) fitClip(q.c, q.f1 - q.f0);
          if (!cropClip(q.c, lo - q.f0, hi - q.f0)) throw Object.assign(new Error(`「${q.c.name}」（逆再生で、速度のキーがあるクリップ）の途中で切れています。先に「${c.name}」のイン点・アウト点を全体に戻してから、ばらしてください。`), { crop: true });
          Object.assign(q, { f0: lo + off, n: hi - lo });
        }
      }
      return { doc, rows: rows.filter((r) => r.items.length), ok, miss };
    }, 'ばらしています', 'ばらせませんでした。');
    if (!got || !T.clips.includes(c)) return false;
    const { doc, ok } = got, tl = got.rows, quiet = c.muted || !!c.sep, vol = c.volume, notes = [];
    // 2. どのトラックに入れるか。into[i] = いまのトラック、または null（足す）
    const others = (tr) => trackItems(tr).filter((q) => q.c !== c && !q.c.gap), many = tl.length > 1, base = lookOf(T);
    const want = (r) => ({ visible: base.visible && r.look.visible, opacity: base.opacity * r.look.opacity, muted: base.muted || r.look.muted }); // T のほかに置くとき：T の設定も、掛け合わせる
    const fits = (r, tr) => {
      if (itemsHit(r.items, others(tr))) return false;
      if (tr === T) return plainLook(r.look) || !others(T).length;
      return sameLook(want(r), tr) || (!others(tr).length && plainLook(tr));
    };
    const lv = (tr) => stackOrder.indexOf(tr.id), iT = lv(T);
    // 元と同じ名前のトラックへ（まとめたもの：元の場所に戻る。読み込んだプロジェクト：間のクリップと、重なりかたが変わらないときだけ）
    let into = tl.map((r) => trackById(r.id));
    const clear = (r, tr) => { const [x, y] = lv(tr) < iT ? [lv(tr), iT - 1] : [iT + 1, lv(tr)]; return stackOrder.slice(x, y + 1).every((id) => !trackById(id).visible || !itemsHit(r.items, others(trackById(id)))); };
    if (!into.every((tr, i) => tr && (!i || (into[i - 1] && lv(into[i - 1]) < lv(tr))) && fits(tl[i], tr) && (n.made || clear(tl[i], tr)))) {
      let k = iT - 1, blocked = false;
      into = tl.map((r) => {
        for (let j = k + 1; !blocked && j < stackOrder.length; j++) {
          const tr = trackById(stackOrder[j]);
          if (fits(r, tr)) { k = j; return tr; }
          if (tr !== T && tr.visible && itemsHit(r.items, others(tr))) break; // これより手前に置くと、重なりかたが変わる
        }
        blocked = true; // ここからは、足したトラックに
        return null;
      });
    }
    // 3. 入れ替える
    stop();
    commit();
    const put = new Map(), ends = new Map(tracks.map((tr) => { const at = trackItems(tr), z = at[at.length - 1]; return [tr, z && z.c.gap ? z.f0 + z.n : 0]; })), added = [], fresh = [];
    let prev = iT;
    tl.forEach((r, i) => {
      let tr = into[i];
      const look = want(r), empty = tr && !others(tr).length;
      if (!tr) { tr = insertTrack(prev + 1, look); added.push(tr); } else if (tr === T ? !plainLook(r.look) : empty && !sameLook(look, tr)) Object.assign(tr, look);
      prev = lv(tr);
      put.set(tr, r.items);
      for (const q of r.items) {
        fresh.push(q.c);
        if (q.c.still) continue;
        if (quiet) q.c.muted = true;
        q.c.volume = clamp(q.c.volume * vol, 0, 2);
      }
    });
    const reach = Math.max(0, ...tl.flatMap((r) => r.items.map((q) => q.f0 + q.n)));
    for (const tr of new Set([T, ...put.keys()])) layTrack(tr, [...others(tr), ...(put.get(tr) || [])], Math.max(ends.get(tr) || 0, tr === T && reach < at0.f0 + N ? at0.f0 + N : 0), blank);
    // 音のブロック。off にしてあった段・音を off にしたクリップのものは、off の段へ
    const mute = quiet || base.muted, ats = Array.isArray(doc.audioTracks) ? doc.audioTracks : [], newG = new Map(), picks = fresh.map((x) => x.id);
    const gOf = (g) => { if (!g) return g; if (!newG.has(g)) newG.set(g, allClips().some((x) => x.sep === g && !fresh.includes(x)) ? 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) : g); return newG.get(g); }; // 同じまとめを、2 か所でばらしたとき：組を分ける
    for (const x of fresh) if (x.sep) x.sep = gOf(x.sep);
    for (const ad of doc.audio || []) {
      const m = ad && doc.media.find((x) => x.id === ad.media), r = m && ok(m.id);
      if (!r) continue;
      const x = aclipFromDoc(ad, m, r.file), p0 = F(x.t0), lo = Math.max(a, p0), hi = Math.min(a + N, p0 + aclipFrames(x));
      if (hi <= lo) continue;
      cropAclip(x, (lo - p0) / fps, hi === p0 + aclipFrames(x) ? aclipDur(x) : (hi - p0) / fps);
      Object.assign(x, { t0: (lo + off) / fps, volume: clamp(x.volume * vol, 0, 2), group: gOf(x.group) });
      if (x.vkeys) for (const k of x.vkeys) k.v = clamp(k.v * vol, 0, 2);
      const on = !mute && doc.sepOn !== false && (ats.find((t) => t && t.id === ad.track) || { on: true }).on !== false, d = aclipDur(x);
      const free = (t) => t.on === on && !aclips.some((y) => atrackOf(y) === t && y.t0 < x.t0 + d - EPS && y.t0 + aclipDur(y) > x.t0 + EPS);
      let at = [atracks.find((t) => t.id === ad.track), ...atracks].find((t) => t && free(t));
      if (!at && !aclips.length && atracks.length === 1) { at = atracks[0]; at.on = on; }
      if (!at) { let id = 1; while (atracks.some((t) => t.id === id)) id++; at = { id, on }; atracks.push(at); }
      x.track = at.id;
      aclips.push(x);
      picks.push(x.id);
    }
    // テキストと声
    const say = doc.say && typeof doc.say === 'object' ? doc.say : {};
    let cut = 0;
    if (!texts.some(sayOf) && doc.say) Object.assign(sayOpt, { gain: isFinite(say.gain) ? clamp(+say.gain, 0, 2) : 1, duck: isFinite(say.duck) ? clamp(+say.duck, 0, 1) : 1 });
    for (const x of doc.textVisible === false ? [] : doc.texts || []) {
      if (!x || typeof x.text !== 'string') continue;
      const p0 = F(x.t0), p1 = F(x.t0 + x.dur), lo = Math.max(a, p0), hi = Math.min(a + N, p1);
      if (hi <= lo) continue;
      const y = { ...x, id: uid(), t0: (lo + off) / fps, dur: (hi - lo) / fps };
      if (y.say) {
        const id = String(y.say.id), v = (say.bufs || {})[id], f = !sayBufs.has(id) && v ? sayPcm(v) : null;
        if (f) sayPut(v.sr, f, id);
        if (mute || say.on === false || lo > p0 || !sayBufs.has(id)) { delete y.say; if (!mute && lo > p0) cut++; } else y.say = { id, dur: sayBufs.get(id).buf.duration };
      }
      texts.push(y);
      picks.push(y.id);
    }
    // 「まとめる」のときに足したトラックが、空になったら、片付ける
    if (n.made && !T.clips.length && !BASE_TIDS.includes(T.id)) { stackOrder.splice(lv(T), 1); setTrackList(trackIds().filter((id) => id !== T.id)); }
    textTool.ver++;
    renderTextPanel(true);
    sepStopAll();
    // 読み込んだプロジェクトの、中の素材：ソースの一覧にも出す（まとめたものは、もとから一覧にあるので、足さない）
    if (!n.made) for (const x of fresh) if (!bin.some((y) => sameMedia(x, y))) {
      if (!x.still) addSourceFrom(x);
      else if (!x.ink && !x.memo) bin.push(makeStillSource(x.file, STILL_SEC)); // 鉛筆の書き込み・指示文つきの画像は、素材にしない
    }
    if (got.miss) notes.push(`読み込めなかった ${got.miss} つは、空白にしてあります`);
    if (added.length) notes.push(`場所が空いていないので、トラック ${added.map((t) => t.id).join('・')} を足しました`);
    if (cut) notes.push('途中で切れた読み上げの声は、外してあります');
    tail = picks.length > 1 ? { pick: new Set(picks) } : null;
    const first = fresh.length ? fresh.slice().sort((x, y) => clipStartFrame(x) - clipStartFrame(y))[0] : null;
    if (first) showOnly(first, trackOf(first)); else { state.selectedId = state.autoSel = clips[0] ? clips[0].id : null; applyOutputSize(); refreshAll(); seekProgram(state.progT); }
    toast([`「${c.name}」を、${fresh.length} 本のクリップにばらしました（Ctrl+Z で戻せます）`, ...notes].join('\n'), anchor, notes.length ? 4600 : 3000);
    return true;
  }
  const clipStartFrame = (c) => { const q = trackItems(trackOf(c)).find((x) => x.c === c); return q ? q.f0 : 0; };
  // まとめたものの名前を変える
  function renameNest(c, name) {
    const n = nestOf(c);
    name = String(name).trim();
    if (!n || !name || name === n.name) { refreshAll(); return; }
    for (const x of everyClip()) if (x.file === c.file) x.name = name;
    for (const x of clipById.values()) if (x.file === c.file) x.name = name; // 元に戻す（Ctrl+Z）で戻ってくるものも
    for (const a of aclips) if (a.name === n.name && a.key === sepKeys.get(c.file)) a.name = name;
    n.name = name;
    if (n.seq) n.seq.name = name;
    markProjectDirty();
    refreshAll();
  }
  function nestGroup(c) {
    const n = nestOf(c), files = flatMedia(n.doc).filter(needsFile).length, d = n.mtime ? new Date(n.mtime) : null;
    const undo = isBin(c) ? null : el('button', { class: 'btn', id: 'nestSplit', title: 'この 1 本を、中のクリップに戻します (Ctrl+Shift+G)', onclick: (e) => ungroupClip(c, e.currentTarget) }, 'ばらす');
    return el('div', { class: 'group', id: 'nestGroup' },
      el('div', { class: 'group-title' }, n.made ? 'まとめたクリップ' : 'プロジェクトの素材'),
      n.made ? el('div', { class: 'row' }, el('label', { for: 'nestName' }, '名前'), el('input', { type: 'text', id: 'nestName', maxlength: 60, autocomplete: 'off', value: n.name, onchange: (e) => renameNest(c, e.target.value) }), undo)
        : el('div', { class: 'row' }, el('button', { class: 'btn' + (n.newer ? ' primary' : ''), id: 'nestUpdate', title: `「${n.name}」を読み直して、素材と、タイムラインに置いたクリップの中身を、新しくします`, onclick: () => updateNest(c) }, '最新の内容に更新'), undo),
      ...(n.video ? [
        el('div', { class: 'row' }, el('button', { class: 'btn', id: 'nestLive', title: '変換した動画をやめて、中のタイムラインを、そのまま映します', onclick: () => remakeNest(c, { video: false }, `「${n.name}」を、${n.made ? '変換せずに' : 'プロジェクトのまま'}映します`) }, n.made ? '変換をやめる' : 'プロジェクトのまま使う')),
        el('p', { class: 'note' }, '動画に変換して使っています（再生は軽く、何もない所は黒になります）。'),
      ] : [
        el('label', { class: 'chk' }, el('input', { type: 'checkbox', id: 'nestClear', checked: !!n.clear, onchange: (e) => remakeNest(c, { clear: e.target.checked }, e.target.checked ? '何もない所を、透明にしました' : '何もない所を、黒にしました') }), ' 何もない所を透明にする'),
        el('div', { class: 'row' }, el('button', { class: 'btn', id: 'nestVideo', title: '中のタイムラインを、1 本の動画に描き出して使います。再生が重いときに', onclick: () => remakeNest(c, { video: true }, `「${n.name}」を、動画に変換しました`) }, '動画に変換する')),
        el('p', { class: 'note' }, '動画にせず、中のタイムラインを、そのまま映しています。再生が重いときは、動画に変換するか、「キャッシュ再生」をお使いください。'),
      ]),
      n.made ? el('p', { class: 'note' }, `タイムラインのクリップを、1 本にまとめたものです${files ? `（中の動画などは ${files} つ）` : ''}。同じものを何か所に置いても、中身は同じです。`)
        : el('p', { class: 'note' }, `${n.newer ? '元のプロジェクトが、読み込んだあとに保存されています。' : ''}${d ? `${d.toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' })} に保存した内容です。` : ''}${files ? `中の素材は ${files} つ。` : ''}元のプロジェクトを直したら、ここで更新します。`));
  }
  // 保存されていたクリップの編集内容を、クリップに入れる（動画は、長さが分かってから呼ぶ）
  function applyClipDoc(c, d) {
    const num = (v, def) => (typeof v === 'number' && isFinite(v) ? v : def);
    Object.assign(c, {
      startSpeed: clamp(num(d.startSpeed, 1), MIN_SPEED, MAX_SPEED), holdStart: Math.max(0, num(d.holdStart, 0)), holdEnd: Math.max(0, num(d.holdEnd, 0)),
      muted: !!d.muted, volume: Math.max(0, num(d.volume, 1)), flipH: !!d.flipH, flipV: !!d.flipV, reverse: !!d.reverse,
      keys: (Array.isArray(d.keys) ? d.keys : []).map((k) => ({ ...k, id: uid() })),
      tfKeys: (Array.isArray(d.tfKeys) ? d.tfKeys : []).map((k) => ({ ...k, id: uid() })),
      tf: { ...tfDefault(), ...(d.tf || {}) }, key: { ...keyDefault(), ...(d.key || {}) },
      op: clamp(num(d.op, 1), 0, 1), opKeys: (volFromDoc(d.opKeys, Infinity, -Infinity) || []).map((k) => ({ ...k, v: Math.min(1, k.v) })),
    });
    c.marks = marksFromDoc(d.marks);
    c.mask = c.gap ? null : maskFromDoc(d.mask);
    c.pm = d.pm && window.PersonMask.get(d.pm.id) ? { id: d.pm.id, mode: ['person', 'bg'].includes(d.pm.mode) ? d.pm.mode : 'off', grow: clamp(num(d.pm.grow, 0), -10, 10), soft: clamp(num(d.pm.soft, 1.5), 0, 20), fit: d.pm.fit !== false } : null;
    if (c.still || c.gap) return;
    c.sep = !silentSeq(c) && !isBin(c) && typeof d.sep === 'string' && d.sep ? d.sep : null; // 音を分離している（組の id）
    // 動画が保存したときより短い（別のファイルに差し替わった）ときは、収まる範囲に直す
    const dur = c.duration;
    if (d.otio && num(d.in, 0) >= dur - EPS) {
      // OTIO の範囲が、動画の終わりより後ろ（元の動画のタイムコードが、OTIO のファイルに書いていない など）：頭から、同じ長さを使う
      d = { ...d, in: 0, out: Math.max(0, num(d.out, dur) - num(d.in, 0)) || dur };
      otioFixed++;
    } else if (d.otio && num(d.out, dur) > dur + 1.5 / settings.fps) otioFixed++; // 動画が、OTIO の範囲より短い：収まる範囲に直す（下）
    c.out = clamp(num(d.out, dur), 0, dur);
    c.in = clamp(num(d.in, 0), 0, c.out);
    if (num(d.out, dur) > dur + 1e-3) c.keys = c.keys.filter((k) => k.t > c.in + EPS && k.t < c.out - EPS);
  }
  // 保存してある音量のキー [[t, v], …] を読む。おかしなものは除く
  function volFromDoc(list, d, from = 0) { // from：いちばん前の時刻。クリップの不透明度は、頭より前に隠れているキーもある（headKeys）
    const num = (x) => typeof x === 'number' && isFinite(x), out = [];
    for (const k of Array.isArray(list) ? list : []) {
      if (!Array.isArray(k) || !num(k[0]) || !num(k[1]) || k[0] < from - EPS || k[0] > d + EPS || out.some((x) => Math.abs(x.t - k[0]) < 1e-4)) continue;
      const s = snapOut(Math.max(from, k[0])); // OTIO は、1000 分の 1 秒に丸めてあるので、フレームの頭に戻す
      out.push({ id: uid(), t: Math.abs(s - k[0]) < 0.002 ? s : Math.max(from, k[0]), v: clamp(k[1], 0, 2) });
    }
    return out.length ? volSort(out) : null;
  }
  // 連番のファイルから、連番を作る
  function seqFromFiles(m, files) {
    const g = window.ImageSequence.groupSequences(files).sequences, seq = g.length === 1 ? g[0] : window.ImageSequence.makeSequence(files, m.name, m.fps);
    seq.fps = m.fps > 0 ? m.fps : 24;
    if (m.name) seq.name = m.name;
    return seq;
  }
  // 保存されていたクリップ 1 つを作る。空白と、見つからなかった動画（r が null）は、同じ長さの空白にする（ほかのクリップの位置を変えないため）
  //   読み込みの終わりを待つものは、waits に入れる
  function clipFromDoc(cd, m, r, seq, tr, blank, waits) {
    if (!m || !r) return cd.dur > 0 ? makeStillClip(blank, cd.dur, tr, true) : null;
    const c = m.kind === 'image' ? makeStillClip(r.file, cd.dur, tr, false) : createClip(seq ? seq.files[0] : r.file, seq);
    if (cd.memo) c.memo = cd.memo;
    if (m.kind === 'image') { applyClipDoc(c, cd); if (cd.ink) c.ink = true; return c; }
    c.track = tr.id;
    if (cd.mc3d) c.mc3d = true;
    waits.push(hookClip(c, cd));
    return c;
  }
  // 保存されていたトラックの設定
  const lookFromDoc = (td) => ({
    visible: td.visible !== false, opacity: typeof td.opacity === 'number' && isFinite(td.opacity) ? clamp(td.opacity, 0, 1) : 1, muted: !!td.muted,
  });
  // 保存されていた音のブロック 1 つを作る（入れる段は、呼ぶ側で決める）
  function aclipFromDoc(ad, m, file) {
    const a = {
      id: uid(), key: sepKeyOf(file), name: String(ad.name || m.name || ''), group: String(ad.group || ''),
      t0: Math.max(0, snapOut(+ad.t0 || 0)), in: Math.max(0, +ad.in || 0), out: Math.max(0, +ad.out || 0), volume: clamp(typeof ad.volume === 'number' && isFinite(ad.volume) ? ad.volume : 1, 0, 2),
      track: ad.track,
    };
    if (m.kind === 'audio') a.snd = true;
    const vk = volFromDoc(ad.vkeys, aclipDur(a));
    if (vk) a.vkeys = vk;
    return a;
  }
  let otioFixed = 0; // OTIO の読み込みで、範囲を直したクリップの数
  async function loadProject(o) {
    const { doc, res } = o;
    otioFixed = 0;
    resetProject();
    const s = doc.settings || {};
    if (RES_PRESETS.includes(s.res)) settings.res = s.res;
    if (s.customW >= 16) settings.customW = Math.round(s.customW);
    if (s.customH >= 16) settings.customH = Math.round(s.customH);
    if (s.fit === 'cover' || s.fit === 'contain') settings.fit = s.fit;
    if ([24, 30, 60].includes(s.fps)) settings.fps = s.fps;
    settings.noAudio = s.noAudio === true;
    syncSettingsUI();
    setTrackList([...BASE_TIDS, ...new Set(doc.tracks.map((t) => t && t.id).filter((id) => typeof id === 'string' && TID_RE.test(id) && !BASE_TIDS.includes(id)))]);
    activeTid = trackById(doc.active) ? doc.active : 'A';
    clips = activeTrack().clips;
    const blank = await blankFile();
    const seqs = new Map();
    const seqFor = (m, files) => {
      if (!seqs.has(m.id)) seqs.set(m.id, seqFromFiles(m, files));
      return seqs.get(m.id);
    };
    // QuickTime（アルファ付きなど）：ブラウザが開けない形式は、連番と同じ形で開く
    await Promise.all((doc.media || []).map(async (m) => {
      const r = m.kind === 'video' ? res.get(m.id) : null;
      const q = r && r.state === 'ok' && r.file ? await window.QuickTime.open(r.file, { alpha: m.alpha }) : null;
      if (q) seqs.set(m.id, q);
      const n = res.get(m.id) && res.get(m.id).file ? nests.get(res.get(m.id).file) : null;
      if (n && n.seq) seqs.set(m.id, n.seq); // プロジェクトの素材
    }));
    const waits = [];
    let missing = 0, sndMiss = 0, pmBad = false;
    for (const x of Array.isArray(doc.personMasks) ? doc.personMasks : []) { // 人物マスクの中身。壊れているものは、外して開く
      try { window.PersonMask.put(await window.PersonMask.decode(x)); } catch (e) { console.warn(e); pmBad = true; }
    }
    for (const td of doc.tracks) {
      const tr = trackById(td.id);
      if (!tr) continue;
      Object.assign(tr, lookFromDoc(td));
      for (const cd of clipDocs(td)) {
        const m = cd.gap ? null : doc.media.find((x) => x.id === cd.media);
        const r = m ? res.get(m.id) : null, ok = !!r && r.state === 'ok';
        if (!ok && !cd.gap) missing++;
        const c = clipFromDoc(cd, m, ok ? r : null, ok && m.kind === 'seq' ? seqFor(m, r.files) : m ? seqs.get(m.id) || null : null, tr, blank, waits);
        if (c) tr.clips.push(c);
      }
    }
    // 素材の一覧。見つからなかった動画は、一覧に入れない
    const hasSources = Array.isArray(doc.sources);
    const tagsOf = (sd) => (Array.isArray(sd.tags) ? parseTags(sd.tags.filter((t) => typeof t === 'string').join(' ')).filter((t) => !['動画', '静止画', '連番', 'MP4', 'プロジェクト', 'まとめ'].some((a) => tagNorm(a) === tagNorm(t))) : []);
    for (const sd of hasSources ? doc.sources : []) {
      const m = sd && doc.media.find((x) => x.id === sd.media);
      const r = m ? res.get(m.id) : null;
      if (!m || !r || r.state !== 'ok') continue;
      if (m.kind === 'image') { // 静止画の素材
        if (!sd.still) continue;
        const c = makeStillSource(r.file, sd.dur > 0 ? Math.max(1, toFrames(sd.dur)) / settings.fps : STILL_SEC);
        c.tags = tagsOf(sd);
        bin.push(c);
        waits.push(c._done);
        continue;
      }
      const seq = m.kind === 'seq' ? seqFor(m, r.files) : seqs.get(m.id) || null;
      const c = m.kind === 'audio' ? makeSoundSource(r.file) : createClip(seq ? seq.files[0] : r.file, seq);
      c.bin = true; c.track = null;
      c.tags = tagsOf(sd);
      bin.push(c);
      waits.push(hookClip(c, sd));
    }
    refreshAll();
    await Promise.race([Promise.all(waits), new Promise((r) => setTimeout(r, 30000))]); // 読み込みが返ってこない動画があっても、止まらない
    // 素材の一覧がないプロジェクト（1210ze まで）：タイムラインのクリップから作る（同じ動画は 1 つ。出てきた順）
    if (!hasSources) for (const c of allClips()) if (c.ready && !c.still && !c.gap && !bin.some((x) => sameMedia(x, c))) addSourceFrom(c); // 参考画（静止画）は、素材にしない
    const stack = Array.isArray(doc.stack) ? doc.stack.filter((id, i, a) => trackById(id) && a.indexOf(id) === i) : [];
    stackOrder = stack.length === tracks.length ? stack : trackIds();
    tlMarks = (Array.isArray(doc.marks) ? doc.marks : []).filter((t) => typeof t === 'number' && isFinite(t) && t >= 0).map((t) => ({ id: uid(), t: snapOut(t) }));
    workArea = workOk(Array.isArray(doc.work) ? doc.work : []);
    texts = (Array.isArray(doc.texts) ? doc.texts : []).filter((x) => x && typeof x.text === 'string').map((x) => ({ ...x, id: uid() }));
    sayLoadDoc(doc.say, true);
    for (const x of texts) {
      if (!x.say) continue;
      const id = String(x.say.id);
      if (sayBufs.has(id)) x.say = { id, dur: sayBufs.get(id).buf.duration }; else delete x.say; // 音の中身がない声は、外す
    }
    textTool.visible = doc.textVisible !== false;
    textTool.selId = null;
    textTool.ver++;
    renderTextPanel(true);
    // 分離した音。動画が見つからなかったものは、入れない（クリップも空白になっている）
    aclips = [];
    const ats = (Array.isArray(doc.audioTracks) ? doc.audioTracks : []).filter((t, i, l) => t && Number.isInteger(t.id) && t.id > 0 && l.findIndex((x) => x && x.id === t.id) === i);
    atracks = ats.length ? ats.map((t) => ({ id: t.id, on: t.on !== false })) : [{ id: 1, on: doc.sepOn !== false }];
    atrackKeep = ats.length > 0;
    for (const ad of Array.isArray(doc.audio) ? doc.audio : []) {
      const m = ad && doc.media.find((x) => x.id === ad.media);
      const r = m ? res.get(m.id) : null;
      if (m && m.kind === 'audio' && (!r || r.state !== 'ok')) sndMiss++;
      if (!m || !r || r.state !== 'ok' || !['video', 'audio', 'nest'].includes(m.kind)) continue;
      const a = aclipFromDoc(ad, m, r.file);
      a.track = atrackOf(a).id;
      if (a.out - a.in > 0.001) aclips.push(a);
    }
    state.selAudio = null;
    for (const c of everyClip()) updateClipGain(c);
    if (!selectedClip()) state.selectedId = state.autoSel = clips[0] ? clips[0].id : bin[0] ? bin[0].id : null;
    applyOutputSize();
    buildPieces();
    refreshAll();
    if (allClips().some((c) => c.ready) || texts.length) {
      setMode('program');
      seekProgram(clamp(snapOut(+doc.progT || 0), 0, Math.max(0, playEnd() - 1 / settings.fps)));
    }
    undoStack.length = 0;
    redoStack.length = 0;
    Object.assign(project, { id: doc.id || newProjId(), name: o.name, handle: o.handle && typeof o.handle.createWritable === 'function' ? o.handle : null, dirty: false, dir: null });
    renderProjectName();
    refreshAll();
    if (o.otio) {
      const more = [missing ? `見つからなかった ${missing} つは、空白にしてあります` : '', sndMiss ? `見つからなかった音のブロック ${sndMiss} つは、入れていません` : '', otioFixed ? `${otioFixed} つのクリップは、範囲が動画の長さに合わなかったので、収まるように直しました` : ''].filter(Boolean);
      toast(`OTIO「${o.name}」を読み込みました` + (more.length ? `\n${more.join('\n')}` : ''), null, more.length ? 6000 : 2600);
    } else toast((missing ? `プロジェクト「${o.name}」を開きました（見つからなかった ${missing} つは、空白にしてあります）` : `プロジェクト「${o.name}」を開きました`) + (sndMiss ? `\n見つからなかった音のブロック ${sndMiss} つは、入れていません` : '') + (pmBad ? '\n読み取れなかった人物マスクは、外してあります' : ''), null, missing || sndMiss || pmBad ? 5000 : 2600);
  }
  (function wireProject() {
    $('#fileInput').addEventListener('click', (e) => {
      if (pickBypass || !canPickHandles()) return;
      e.preventDefault();
      pickFilesWithHandles();
    });
    $('#seqDirInput').addEventListener('click', (e) => {
      if (pickBypass || !canPickHandles() || !window.showDirectoryPicker) return;
      e.preventDefault();
      pickDirWithHandles();
    });
    onTap($('#openProjectBtn'), () => openProjectPick());
    onTap($('#saveProjectBtn'), (e) => saveProject(!!(e && e.shiftKey)));
    onTap($('#openProjectBtnM'), () => openProjectPick());
    onTap($('#saveProjectBtnM'), () => saveProject(false));
    $('#projInput').addEventListener('change', (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      e.target.blur();
      const replace = nestPick;
      nestPick = null;
      if (f) openProjectFile(f, null, { replace });
    });
    const d = $('#projDialog');
    d.addEventListener('close', () => { opening = null; });
    $('#projCancel').addEventListener('click', () => d.close());
    $('#projOpen').addEventListener('click', () => finishOpen());
    for (const id of ['#projModeOpen', '#projModeNest']) $(id).addEventListener('change', () => { if (opening) { opening.nest = $('#projModeNest').checked; renderProjDialog(); } });
    window.addEventListener('focus', () => nestCheckNewer());
    $('#projGrant').addEventListener('click', async () => {
      if (!opening) return;
      const o = opening;
      // 許可は、ボタンを押した直後にしか求められない。1 つずつ順に待つと、2 つ目からは「押した直後」でなくなって断られ、
      // 動画が 1 本のプロジェクトは開けるのに、何本もあるプロジェクトは「読む許可が必要です」のまま進まなかった（1210zk まで）。
      // そこで、全部の許可を、押した直後に、まとめて求める（ブラウザの確認は、続けて出る）
      const asks = openNeeds().filter((m) => o.res.get(m.id).state === 'ask');
      const got = await Promise.all(asks.map((m) => resolveStored(m, o.res.get(m.id).handle, true)));
      if (opening !== o) return;
      asks.forEach((m, i) => o.res.set(m.id, got[i]));
      // 断られたものも、その後の確認で、まとめて許可されていることがある（「前に許可したファイルを、全部許可する」確認）。もう一度、確かめる
      for (const m of asks) {
        const r = o.res.get(m.id);
        if (r.state === 'ask') { const r2 = await resolveStored(m, r.handle, false); if (r2.state !== 'ask') o.res.set(m.id, r2); }
      }
      if (opening !== o) return;
      o.tried = true;
      // すべて読めたら、そのまま開く
      if (openNeeds().every((m) => o.res.get(m.id).state === 'ok')) finishOpen(); else renderProjDialog();
    });
    const matched = (files) => {
      if (!opening) return;
      const n = matchPicked(files);
      renderProjDialog();
      toast(n ? `${n} つ見つかりました` : '同じ名前のファイルが見つかりませんでした', null, 2600);
    };
    $('#projPick').addEventListener('click', async () => {
      if (canPickHandles()) {
        try { matched(await handlesToFiles(await window.showOpenFilePicker({ id: 'motioncheck-add', multiple: true, startIn: 'videos' }))); return; }
        catch (e) { if (e && e.name === 'AbortError') return; }
      }
      $('#projPickInput').click();
    });
    $('#projPickDir').addEventListener('click', async () => {
      if (canPickHandles() && window.showDirectoryPicker && opening) {
        const wanted = new Set(openNeeds().flatMap((m) => (m.kind === 'seq' ? m.files : [m.name])));
        try { matched(await walkDirHandle(await window.showDirectoryPicker({ id: 'motioncheck-find', mode: 'read', startIn: 'videos' }), '', [], wanted)); return; }
        catch (e) { if (e && e.name === 'AbortError') return; }
      }
      $('#projPickDirInput').click();
    });
    for (const sel of ['#projPickInput', '#projPickDirInput']) {
      $(sel).addEventListener('change', (e) => { const fs = Array.from(e.target.files); e.target.value = ''; matched(fs); });
    }
    // Ctrl+S：保存（Shift で別名）／ Ctrl+O：開く。文字を入れている途中でも効く
    window.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const save = e.code === 'KeyS', open = e.code === 'KeyO' && !e.shiftKey;
      if (!save && !open) return;
      e.preventDefault();
      if (e.repeat || document.querySelector('dialog[open]') || overlayOpen()) return;
      if (save) saveProject(e.shiftKey); else openProjectPick();
    });
    // 保存したプロジェクトに、まだ保存していない変更があるとき：ページを閉じる前に確かめる
    window.addEventListener('beforeunload', (e) => {
      if (!imageEditorPending() && (!project.name || !project.dirty || !anyMedia())) return;
      e.preventDefault();
      e.returnValue = '';
    });
    renderProjectName();
  })();

  // 新規プロジェクト：クリップと編集内容を閉じる（設定は残す）。元に戻す（Ctrl+Z）でクリップを戻せる
  function resetProject() {
    stop();
    if (pipClip && pipClip.pipVideo) pipClip.pipVideo.pause();
    if (anyMedia() || texts.length) commit();
    Object.assign(project, { id: null, name: '', handle: null, dirty: false, dir: null });
    renderProjectName();
    if (textTool.on) setTextTool(false, true);
    tlMarks = [];
    workArea = null;
    texts = []; textTool.selId = null; textTool.visible = true; textTool.ver++;
    sayLoadDoc(null);
    sepStopAll();
    aclips = []; atracks = [{ id: 1, on: true }]; atrackKeep = false; state.selAudio = null;
    for (const m of sepMedia.values()) if (!m.wait) Object.assign(m, { buf: null, peaks: null, state: 'idle' }); // 読んだ波形は手放す（元に戻したときは、読み直す）
    for (const c of everyClip()) { c.sep = null; revRelease(c); if (isComp(c)) { c.video.release(); if (c.pipVideo) c.pipVideo.release(); } }
    for (const c of bin) c.video.pause();
    bin = [];
    clearSrcFilter(true); // 絞り込みは、前のプロジェクトのもの
    srcPick.ids.clear();
    for (const tr of tracks) Object.assign(tr, { clips: [], visible: true, opacity: 1, muted: false });
    for (const tr of tracks) releaseTrack(tr);
    setTrackList(BASE_TIDS);
    stackOrder = BASE_TIDS.slice();
    activeTid = 'A';
    clips = activeTrack().clips;
    Object.assign(state, { selectedId: null, selectedKeyId: null, selectedSeg: 0, progT: 0, pieceIdx: -1, pendingPlay: false, cachePlay: false });
    dropCache(); // キャッシュ再生の作り置きも手放す
    activeVideo = null;
    pipClip = null;
    if (anno.hasInk) clearAnnotations();
    if (state.mode !== 'source') setMode('source');
    applyOutputSize();
    refreshAll();
    drawFrame(null);
  }
  $('#newProjectBtn').addEventListener('click', () => {
    if (blockedWhileRec()) return;
    if (state.exporting) { toast('書き出し中は新規プロジェクトにできません'); return; }
    if (!anyMedia()) { resetProject(); toast('新規プロジェクトを始めました'); return; }
    const d = $('#newProjDialog');
    d.returnValue = 'cancel';
    d.showModal();
  });
  $('#newProjDialog').addEventListener('close', () => {
    if ($('#newProjDialog').returnValue !== 'discard') return;
    resetProject();
    toast('新規プロジェクトを始めました（Ctrl+Z でクリップを戻せます）');
  });
  // 環境設定（タブ：一般 / 重ねて表示）
  function setPrefsTab(name) {
    $$('[data-prefs-tab]').forEach((b) => { const on = b.dataset.prefsTab === name; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
    $$('[data-prefs-body]').forEach((x) => { x.hidden = x.dataset.prefsBody !== name; });
  }
  $$('[data-prefs-tab]').forEach((b) => b.addEventListener('click', () => setPrefsTab(b.dataset.prefsTab)));
  /*
   * パネルを動かす（環境設定・書き出しの結果）
   *   見出しの帯（「環境設定」「書き出しの結果」と書いてある所）をドラッグすると、パネルを好きな所へ動かせる。
   *   見出しの帯が画面の外へ出て、つかめなくならないように止める。ダブルクリックで元の位置に戻る。
   *   動かした位置は、ページを開いている間は覚えている（閉じて開き直しても同じ所に出る）
   */
  function makeMovable(box, head, isOpen) {
    const place = (x, y) => {
      const w = box.offsetWidth;
      x = clamp(x, 160 - w, window.innerWidth - 80); // 左へ寄せたときは「閉じる」の左に、つかむ所が残るように
      y = clamp(y, 0, Math.max(0, window.innerHeight - 48));
      Object.assign(box.style, { margin: '0', left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
    };
    const keep = () => { if (isOpen() && box.style.left) place(parseFloat(box.style.left), parseFloat(box.style.top)); };
    const reset = () => Object.assign(box.style, { margin: '', left: '', top: '', right: '', bottom: '' });
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.button || e.target.closest('button, a, input, select')) return;
      const r = box.getBoundingClientRect();
      drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
      try { head.setPointerCapture(e.pointerId); } catch { /* つかめない環境でも、動かせるだけ動かす */ }
      e.preventDefault();
    });
    head.addEventListener('pointermove', (e) => { if (drag && e.pointerId === drag.id) place(e.clientX - drag.dx, e.clientY - drag.dy); });
    const end = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
    head.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) reset(); });
    window.addEventListener('resize', keep);
    return { keep, reset };
  }
  const prefsMove = makeMovable($('#prefsDialog'), $('#prefsDialog .prefs-head'), () => $('#prefsDialog').open);
  function keepPrefsInView() { prefsMove.keep(); }
  /*
   * 「このツールについて」タブ
   *   使用許諾・免責／依存ライブラリのライセンス：ボタンで、その場に開く・閉じる。
   *   環境の情報をコピー：版・ブラウザ・画面・最近のエラーをまとめて、コピーする（問い合わせのメールに貼る用）。
   *   動画・ファイル名・開いている場所のパスは入れない。どこにも送らない
   */
  function envInfoText() {
    const yes = (v) => (v ? '○' : '×');
    return [
      `${APP_NAME} 版 ${BUILD}（作った日時 ${BUILD_DATE}）`,
      `開いた所: ${location.host || 'パソコンの中のファイル'}${window.self !== window.top ? '（ほかのページの中）' : ''}`,
      `ブラウザ: ${navigator.userAgent}`,
      `画面: ${window.innerWidth}×${window.innerHeight}（倍率 ${window.devicePixelRatio || 1}）／ ${document.body.classList.contains('mobile') ? 'スマホ用' : 'パソコン用'}の画面`,
      `機能: WebCodecs の書き出し ${yes(window.VideoEncoder)}・読み取り ${yes(window.VideoDecoder)}／保存先を選ぶ ${yes(window.showSaveFilePicker)}／デスクトップアプリ ${yes(desktop && desktop.fs)}`,
      `クリップ: ${clips.length} 本`,
      `最近のエラー: ${errLog.length ? '' : 'なし'}`,
      ...errLog.map((x) => '  ' + x),
    ].join('\n');
  }
  $('#depsCount').textContent = $$('#depsList > li').length;
  for (const [btn, panel] of [['#licenseBtn', '#licensePanel'], ['#depsBtn', '#depsPanel']]) {
    $(btn).addEventListener('click', () => {
      const open = $(panel).hidden;
      $(panel).hidden = !open;
      $(btn).setAttribute('aria-expanded', String(open));
      if (open) $(panel).scrollIntoView({ block: 'nearest' });
    });
  }
  $('#envCopyBtn').addEventListener('click', async () => {
    const ta = $('#envInfo');
    ta.value = envInfoText();
    ta.hidden = false;
    try {
      await navigator.clipboard.writeText(ta.value);
      toast('環境の情報をコピーしました。お問い合わせのメールに貼り付けてください');
    } catch {
      ta.focus(); ta.select();
      toast('下の文字を選んであります。コピーして、お問い合わせのメールに貼り付けてください');
    }
  });
  // 環境設定：ウインドウの外（暗くなっている所）を押したら、閉じる。
  // 中で押し始めて外で離したとき（文字の選択・スライダー・パネルを動かす操作）は、閉じない
  {
    const d = $('#prefsDialog');
    const outside = (e) => {
      if (e.target !== d) return false;
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let downOutside = false;
    d.addEventListener('pointerdown', (e) => { downOutside = outside(e); });
    d.addEventListener('click', (e) => { if (downOutside && outside(e)) d.close(); downOutside = false; });
  }
  function openPrefs(focusId) {
    const d = $('#prefsDialog');
    $('#autoPlacePref').checked = autoPlaceOn(); // 決めていない間は、画面の種類（スマホ用か）で変わる
    if (!d.open) d.showModal();
    keepPrefsInView(); // 動かしたあとで画面の大きさが変わっていても、つかめる所に出す
    if (focusId) {
      const t = $(focusId);
      const body = t && t.closest('[data-prefs-body]');
      if (body) setPrefsTab(body.dataset.prefsBody); // その項目のあるタブを開く
      if (t && !t.disabled) { t.focus(); t.scrollIntoView({ block: 'center' }); }
    }
  }
  /*
   * 重ねて表示の位置（環境設定の「重ねて表示」タブ）
   *   クリップ尺の倍率表示・フレーム番号・サムネイル表示を、画面の四隅のどこに出すか。
   *   同じ隅に 2 つは置かない：ほかの表示がある隅を選んだら、その表示を、いままでの場所へ移す（入れ替える）
   */
  const OV_POS = { badge: 'badgePos', frameNo: 'frameNoPos', pip: 'pipPos' };
  const OV_NAMES = { badge: 'クリップ尺の倍率表示', frameNo: 'フレーム番号', pip: 'サムネイル表示' };
  const POS_NAMES = { tl: '左上', tr: '右上', bl: '左下', br: '右下' };
  function syncOvPosUI() {
    $$('[data-ovpos]').forEach((b) => {
      const [key, pos] = b.dataset.ovpos.split(':');
      const on = settings[OV_POS[key]] === pos;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    $$('[data-ovpos-cell]').forEach((cell) => {
      const key = Object.keys(OV_POS).find((k) => settings[OV_POS[k]] === cell.dataset.ovposCell);
      cell.textContent = key ? OV_NAMES[key] : '';
      cell.dataset.ov = key || '';
    });
  }
  function setOvPos(key, pos) {
    const prop = OV_POS[key];
    const old = settings[prop];
    if (!prop || !POS_NAMES[pos] || old === pos) return;
    const other = Object.keys(OV_POS).find((k) => k !== key && settings[OV_POS[k]] === pos);
    if (other) settings[OV_POS[other]] = old;
    settings[prop] = pos;
    try { localStorage.setItem('checkEditor.ovPos', JSON.stringify({ badgePos: settings.badgePos, frameNoPos: settings.frameNoPos, pipPos: settings.pipPos })); } catch { /* 覚えられない環境 */ }
    syncOvPosUI();
    $('#ovPosNote').textContent = other ? `「${OV_NAMES[key]}」を${POS_NAMES[pos]}に、そこにあった「${OV_NAMES[other]}」を${POS_NAMES[old]}に入れ替えました。` : `「${OV_NAMES[key]}」を${POS_NAMES[pos]}にしました。`;
    if (activeVideo) drawFrame(activeVideo);
  }
  $$('[data-ovpos]').forEach((b) => b.addEventListener('click', () => { const [key, pos] = b.dataset.ovpos.split(':'); setOvPos(key, pos); }));
  $('#prefsBtn').addEventListener('click', () => openPrefs());
  // タイムラインの見出しの歯車：環境設定の「コンポジション設定」タブを開く
  $('#compPrefsBtn').addEventListener('click', () => { openPrefs(); setPrefsTab('record'); const b = $('[data-prefs-body="record"]'); (b.closest('.prefs-scroll') || $('#prefsDialog')).scrollTop = 0; });
  $('#ffOpenPrefs').addEventListener('click', () => openPrefs('#ffPath'));
  $('#openShortcuts').addEventListener('click', openShortcuts);
  // 説明書：ふつうは同じ場所の manual.html。claude.ai のページ（開発中の確認用）には説明書のファイルがないので、開発用のサイトのものを開く
  if (hosted) $$('.manual-link').forEach((a) => { a.href = 'https://' + DEV_HOST + '/manual'; });
  // 録画中は開かない（キーボードで押したときも。ほかのタブを前面にすると、録画が乱れる）
  $('#helpBtn').addEventListener('click', (e) => { if (liveRec()) { e.preventDefault(); toast('録画中は、ヘルプを開けません（録画を終えてから開いてください）'); } });
  // 会社のホームページへのリンク（左上のツール名、「このツールについて」の © 表記）も、録画中は開かない
  $$('.site-link').forEach((a) => a.addEventListener('click', (e) => { if (liveRec()) { e.preventDefault(); toast('録画中は、ほかのページを開けません（録画を終えてから開いてください）'); } }));
  // キャッシュを解放（環境設定の「一般」）
  $('#releaseCacheBtn').addEventListener('click', () => {
    const r = releaseCaches();
    // キャッシュ再生の作り置きも手放す（再生に使っている最中は、そのまま）
    const pc = !!pcache.video && !state.cachePlay;
    if (pc) dropCache();
    $('#releaseCacheNote').textContent = `解放しました（スクラブ用の画像 ${r.images} 枚、先読みした動画 ${r.videos} 本${pc ? '、キャッシュ再生の作り置き' : ''}）`;
    // 再生が止まっていたら、かけ直す
    if (state.playing && !state.cachePlay && activeVideo && (activeVideo.paused || activeVideo.readyState < 3)) playEl(activeVideo);
  });

  /*
   * ボタンを押したときの処理を登録する。
   *   マウス・キーボード：click
   *   タッチ：指を離した時点（touchend）で直接動かす。iPhone の Safari は、タップのあとに click を送らないことが
   *           あるため（画面の中身が変わったと見なしたとき）、click を待たない。touchend で preventDefault するので、
   *           そのあとの click は出ず、二重には動かない。
   */
  function onTap(elm, fn) { // 関数宣言なので、上の描画の関数からも使える
    elm.addEventListener('click', (e) => fn(e));
    let start = null;
    elm.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      start = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
    }, { passive: true });
    elm.addEventListener('touchend', (e) => {
      const s = start;
      start = null;
      if (!s || elm.disabled) return;
      const t = e.changedTouches[0];
      if (Math.hypot(t.clientX - s.x, t.clientY - s.y) > 12) return; // 指を動かした（スクロールなど）
      e.preventDefault();
      fn(e);
    });
    elm.addEventListener('touchcancel', () => { start = null; });
  }
  onTap($('#modeSource'), () => setMode('source'));
  onTap($('#modeProgram'), () => setMode('program'));
  // タイムラインの見出しのスイッチ（動画ビューの左上のスイッチと同じ働き）
  onTap($('#tlModeSource'), () => setMode('source'));
  onTap($('#tlModeProgram'), () => setMode('program'));
  syncTlFold();
  onTap($('#playBtn'), togglePlay);
  // 再生画面を画面にフィット（プレビューの欄をウインドウいっぱいに。もう一度押すか Esc で戻る）
  function setFitView(on) {
    if (on) setSrcWide(false);
    document.body.classList.toggle('fit-view', on);
    const b = $('#fitBtn');
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? '元の画面に戻す (f / Esc)' : '再生画面を画面いっぱいに表示 (f)';
    placeTopTools();
    placeToolMenus();
    layoutStage();
    if (on) toast(document.body.classList.contains('mobile') ? '再生画面を広げました（もう一度押すと戻ります）' : '再生画面を広げました（もう一度押すか、Esc で戻ります）');
  }
  const fitViewOn = () => document.body.classList.contains('fit-view');
  onTap($('#fitBtn'), () => setFitView(!fitViewOn()));
  onTap($('#loopBtn'), () => setLoop(!loopOn));
  onTap($('#cacheBtn'), () => { if (blockedWhileRec()) return; setCacheMode(!pcache.on); });
  syncCacheBtn();
  setLoop((() => { try { return localStorage.getItem('checkEditor.loop') === '1'; } catch { return false; } })(), true);
  /*
   * 押し続けると繰り返すボタン（フレーム送り）
   *   押した時に 1 回。そのまま HOLD_DELAY ミリ秒押し続けると、絵が出しだい次のコマへ進む（上の setStepHold）。離すと止まる。
   *   押した時点で動かすので、click は使わない（キーボードの Enter / Space で押したときだけ click で 1 回）
   */
  function onHoldRepeat(elm, dir) {
    let pid = null;
    const fn = () => stepFrame(dir, true);
    const end = () => {
      if (pid != null) setStepHold(0);
      pid = null;
      elm.classList.remove('holding');
    };
    elm.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || elm.disabled) return;
      e.preventDefault();
      end();
      pid = e.pointerId;
      try { elm.setPointerCapture(pid); } catch (_) { /* つかめない環境は、下の window の pointerup で止める */ }
      elm.classList.add('holding');
      fn();
      setStepHold(dir);
    });
    const release = (e) => { if (pid != null && (e.pointerId == null || e.pointerId === pid)) end(); };
    elm.addEventListener('pointerup', release);
    elm.addEventListener('pointercancel', release);
    elm.addEventListener('lostpointercapture', release);
    window.addEventListener('pointerup', release);
    window.addEventListener('blur', end);
    document.addEventListener('visibilitychange', () => { if (document.hidden) end(); });
    elm.addEventListener('contextmenu', (e) => e.preventDefault()); // 長押しのメニューを出さない
    elm.addEventListener('click', (e) => { if (e.detail === 0) fn(); }); // キーボードで押したとき
  }
  // 絵の記憶
  $('#memStoreBtn').addEventListener('click', () => memStore());
  $('#memSaveBtn').addEventListener('click', saveMemImage);
  $('#openSavedBtn').addEventListener('click', openSavedFolder);
  /*
   * 画像保存のメニュー（「記憶を表示」の右隣の「画像保存」）：ボタンの上に開く
   *   上から：フォルダのパスをコピー（デスクトップアプリでは、保存したフォルダを開く…） ／ 記憶した絵を PNG 保存 ／ 今のフレームを PNG 保存（「PNG」の所は、環境設定で選んだ形式）
   *   しまうのは：項目を押したとき・ほかの所を押したとき・Esc・ウインドウの大きさを変えたとき
   */
  const imgSaveBtn = $('#imgSaveBtn'), imgSaveMenu = $('#imgSaveMenu');
  const imgSaveOpen = () => !imgSaveMenu.hidden;
  function menuAbove(btn, menu) {
    const b = btn.getBoundingClientRect(), m = menu.getBoundingClientRect();
    const W = window.innerWidth, H = window.innerHeight;
    let top = b.top - m.height - 6; // ボタンの上。入らなければ下
    if (top < 8) top = Math.min(b.bottom + 6, H - m.height - 8);
    menu.style.left = clamp(b.right - m.width, 8, Math.max(8, W - m.width - 8)) + 'px';
    menu.style.top = Math.max(8, top) + 'px';
  }
  function closeImgSave() {
    if (!imgSaveOpen()) return;
    imgSaveMenu.hidden = true;
    imgSaveBtn.classList.remove('on');
    imgSaveBtn.setAttribute('aria-expanded', 'false');
  }
  function openImgSave() {
    closeClipMenu();
    imgSaveMenu.hidden = false;
    imgSaveBtn.classList.add('on');
    imgSaveBtn.setAttribute('aria-expanded', 'true');
    menuAbove(imgSaveBtn, imgSaveMenu);
  }
  imgSaveBtn.addEventListener('click', () => { if (imgSaveOpen()) closeImgSave(); else openImgSave(); });
  imgSaveMenu.addEventListener('click', (e) => { if (e.target.closest('button')) closeImgSave(); });
  document.addEventListener('pointerdown', (e) => { if (imgSaveOpen() && !imgSaveMenu.contains(e.target) && !imgSaveBtn.contains(e.target)) closeImgSave(); }, true);
  window.addEventListener('resize', closeImgSave);
  window.addEventListener('blur', closeImgSave);
  // スロー再生のメニュー（再生ボタンの並びの「スロー」）：開き方・しまい方は、画像保存のメニューと同じ
  const slowBtn = $('#slowBtn'), slowMenu = $('#slowMenu');
  const slowOpen = () => !slowMenu.hidden;
  function closeSlow() {
    if (!slowOpen()) return;
    slowMenu.hidden = true;
    slowBtn.setAttribute('aria-expanded', 'false');
  }
  slowBtn.addEventListener('click', () => {
    if (slowOpen()) { closeSlow(); return; }
    if (blockedWhileRec()) return;
    closeClipMenu();
    closeImgSave();
    slowMenu.hidden = false;
    slowBtn.setAttribute('aria-expanded', 'true');
    menuAbove(slowBtn, slowMenu);
  });
  slowMenu.addEventListener('click', (e) => { const x = e.target.closest('[data-rate]'); if (x) { closeSlow(); setViewRate(+x.dataset.rate); slowBtn.blur(); } });
  document.addEventListener('pointerdown', (e) => { if (slowOpen() && !slowMenu.contains(e.target) && !slowBtn.contains(e.target)) closeSlow(); }, true);
  window.addEventListener('resize', closeSlow);
  window.addEventListener('blur', closeSlow);
  syncSlowBtn();
  {
    const b = $('#memShowBtn');
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || b.disabled) return;
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch (_) { /* つかめない環境は、下の window の pointerup で離す */ }
      memPress();
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, memRelease);
    window.addEventListener('pointerup', memRelease);
    window.addEventListener('blur', () => { if (mem.pressed) { mem.pressed = false; setMemShow(false); } });
    // キーボードでボタンを押したとき（Enter / Space）：切り替え
    b.addEventListener('click', (e) => { if (e.detail === 0) { if (mem.show) setMemShow(false); else { memPress(); mem.pressed = false; } } });
    b.addEventListener('contextmenu', (e) => e.preventDefault()); // スマホの長押しでメニューを出さない
  }
  onHoldRepeat($('#stepBackBtn'), -1);
  onHoldRepeat($('#stepFwdBtn'), 1);
  onTap($('#toStartBtn'), () => { stop(); if (state.mode === 'program') seekProgram(0); else { const c = selectedClip(); if (c) seekSource(c.in); } });
  onTap($('#toEndBtn'), () => { stop(); if (state.mode === 'program') seekProgram(totalDur); else { const c = selectedClip(); if (c && c.ready) seekSource(srcBounds(c)[nearestBound(c, c.out) - 1]); } }); // ソース表示は、使う範囲の最後のフレームへ
  onTap($('#setInBtn'), cmdSetIn);
  onTap($('#setOutBtn'), cmdSetOut);
  onTap($('#addKeyBtn'), cmdKey);
  onTap($('#splitBtn'), () => cmdCut());
  onTap($('#gapBtn'), () => cmdAddGap());
  $('#unusedBtn').addEventListener('click', (e) => { e.currentTarget.blur(); removeUnusedSources(e.currentTarget); });
  $('#tailBtn').addEventListener('click', (e) => { e.currentTarget.blur(); selectTail(null, e.shiftKey); });
  $('#groupBtn').addEventListener('click', (e) => { const b = e.currentTarget; b.blur(); groupClips(b); });
  onTap($('#otioBtn'), () => openOtioDialog($('#otioBtn')));
  onTap($('#boardBtn'), () => openBoardDialog());
  $('#boardSave').addEventListener('click', () => { saveBoard(); });
  $('#boardCancel').addEventListener('click', () => $('#boardDialog').close());
  $('#boardName').addEventListener('input', boardSummary);
  $('#boardName').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#boardSave').click(); } });
  $('#otioSave').addEventListener('click', () => { saveOtio(); });
  $('#otioCancel').addEventListener('click', () => $('#otioDialog').close());
  $('#otioImport').addEventListener('click', () => { $('#otioDialog').close(); openProjectPick(); }); // 読み込み：「開く」と同じ（.otio を選ぶ）
  $('#otioDir').addEventListener('input', otioSummary);
  onTap($('#pasteBtn'), () => pasteFromButton($('#pasteBtn')));
  onTap($('#pasteBtnM'), () => pasteFromButton($('#pasteBtnM')));
  $('#addKeyBtn').title = SPEED_KEYS ? '現在位置にキーを打つ (k)' : '現在位置に、スライド（位置・スケール・回転）のキーを打つ (k)';

  // ガイド設定
  // 構図ガイドの表示／非表示（「構図ガイド」のボタン。オンの間は色が付く）
  function syncGuidesBtn() {
    const b = $('#guidesToggle');
    b.classList.toggle('on', !!guides.enabled);
    b.setAttribute('aria-pressed', String(!!guides.enabled));
  }
  function setGuidesOn(on) { guides.enabled = on; syncGuidesBtn(); drawOverlay(); }
  $('#guidesToggle').addEventListener('click', () => setGuidesOn(!guides.enabled));
  $$('[data-guide]').forEach((cb) => cb.addEventListener('change', () => { guides[cb.dataset.guide] = cb.checked; drawOverlay(); }));
  const bindGuide = (sel, key, conv = (v) => v, ev = 'input') => $(sel).addEventListener(ev, (e) => { guides[key] = conv(e.target.value); drawOverlay(); });
  bindGuide('#spiralOrient', 'spiralOrient', Number, 'change');
  bindGuide('#gridCols', 'gridCols', (v) => clamp(parseInt(v) || 4, 2, 24));
  bindGuide('#gridRows', 'gridRows', (v) => clamp(parseInt(v) || 4, 2, 24));
  bindGuide('#maskRatio', 'maskRatio', Number, 'change');
  bindGuide('#guideColor', 'color');
  bindGuide('#guideOpacity', 'opacity', Number);
  bindGuide('#guideWidth', 'width', Number);

  // 出力設定
  $('#resPreset').addEventListener('change', (e) => { settings.res = e.target.value; $('#customRes').hidden = settings.res !== 'custom'; applyOutputSize(); refreshAll(); });
  $('#customW').addEventListener('change', (e) => { settings.customW = parseInt(e.target.value) || 1920; applyOutputSize(); });
  $('#customH').addEventListener('change', (e) => { settings.customH = parseInt(e.target.value) || 1080; applyOutputSize(); });
  $('#removeAllAudio').addEventListener('change', (e) => {
    settings.noAudio = e.target.checked;
    everyClip().forEach(updateClipGain);
    toast(settings.noAudio ? '完成動画：音声off' : '完成動画：音声on');
    refreshAll();
  });
  // 「画像保存」の形式（PNG / JPG）。メニューの名前と説明も、選んだ形式に合わせる
  function syncImgFormatUI() {
    const F = imgFormatLabel();
    $('#imgFormat').value = settings.imgFormat;
    $('#memSaveBtn').lastElementChild.textContent = `記憶した絵を ${F} 保存`;
    $('#saveFrameBtn').lastElementChild.textContent = `今のフレームを ${F} 保存`;
    $('#memSaveBtn').title = `「記憶」（s キー）で覚えた絵を、${F} で保存します。まだ記憶していないときは押せません`;
    $('#saveFrameBtn').title = `いまのフレームを、出力の解像度の ${F} で保存します（ソース表示のときは、そのクリップのフレーム）。保存する絵（コンポジション・タイムラインごと・画面のまま）は、「実験機能」タブの「保存する絵」で選びます。形式（PNG / JPG）は、環境設定の「一般」で選びます`;
    $('#imgSaveBtn').title = `絵を ${F} で保存します。押すとメニューが開きます（フォルダのパスをコピー／記憶した絵を保存／今のフレームを保存）。形式（PNG / JPG）は、環境設定の「一般」で選びます`;
    $('#imgFormatNote').hidden = settings.imgFormat !== 'jpg';
  }
  // 絵を保存しているフォルダのパス（「フォルダのパスをコピー」でコピーするもの）
  $('#imgDirPath').addEventListener('change', (e) => { const p = setImgDirPath(e.target.value); e.target.value = p; toast(p ? `フォルダのパスを登録しました：${p}` : 'フォルダのパスの登録を消しました', null, 3000); });
  $('#imgFormat').addEventListener('change', (e) => {
    settings.imgFormat = e.target.value === 'jpg' ? 'jpg' : 'png';
    try { localStorage.setItem('checkEditor.imgFormat', settings.imgFormat); } catch { /* 覚えられない環境 */ }
    syncImgFormatUI();
    toast(`画像保存：${imgFormatLabel()} で保存します`);
  });
  syncImgFormatUI();
  // 読み込んだ素材を、タイムラインにも並べるか（これから読み込むものだけ）
  const syncAutoPlaceUI = () => { $('#autoPlacePref').checked = autoPlaceOn(); };
  $('#autoPlacePref').addEventListener('change', (e) => {
    settings.autoPlace = e.target.checked;
    try { localStorage.setItem('checkEditor.autoPlace', settings.autoPlace ? '1' : '0'); } catch { /* 覚えられない環境 */ }
    toast(settings.autoPlace ? 'これから読み込む素材：タイムラインにも並べます' : 'これから読み込む素材：左の一覧に入れるだけにします（タイムラインへは、ドラッグで置きます）');
  });
  syncAutoPlaceUI();
  // 動画ビューの左右ドラッグで進むフレーム数
  $('#viewDragPref').value = settings.viewDrag;
  $('#viewDragPref').addEventListener('change', (e) => {
    settings.viewDrag = viewDragOk(e.target.value);
    e.target.value = settings.viewDrag;
    try { localStorage.setItem('checkEditor.viewDrag', String(settings.viewDrag)); } catch { /* 覚えられない環境 */ }
    toast(`動画ビューのドラッグ：${settings.viewDrag} フレームずつ進みます`);
  });
  // これから読み込むクリップの音声の、はじめの状態（いま並んでいるクリップは変えない）
  $('#clipMutedPref').addEventListener('change', (e) => {
    settings.clipMuted = e.target.checked;
    toast(settings.clipMuted ? 'これから読み込むクリップ：音声off で読み込みます' : 'これから読み込むクリップ：音声on で読み込みます');
  });
  $('#fitMode').addEventListener('change', (e) => { settings.fit = e.target.value; });
  // 完成動画のフレームレート（24 / 30 / 60）。区間のフレーム数・位置を、新しい fps で数え直す
  $('#fps').addEventListener('change', (e) => {
    if (liveRec()) { e.target.value = String(settings.fps); blockedWhileRec(); return; }
    stop();
    settings.fps = +e.target.value;
    if (workArea) workArea = workOk([workArea.a, workArea.b]);
    buildPieces();
    if (state.mode === 'program') seekProgram(state.progT); else state.progT = clamp(snapOut(state.progT), 0, totalDur);
    refreshAll();
    toast(`完成動画を ${settings.fps}fps にしました（合計 ${Math.round(playEnd() * settings.fps)} フレーム）`);
  });

  function syncSettingsUI() {
    $('#resPreset').value = settings.res;
    $('#customRes').hidden = settings.res !== 'custom';
    $('#customW').value = settings.customW;
    $('#customH').value = settings.customH;
    $('#fitMode').value = settings.fit;
    $('#fps').value = String(settings.fps);
    $('#removeAllAudio').checked = !!settings.noAudio;
    $('#clipMutedPref').checked = !!settings.clipMuted;
    syncOvBtns();
    placeToolMenus();
    syncOvPosUI();
    syncPipScaleUI();
    everyClip().forEach(updateClipGain);
    syncGuidesBtn();
    $$('[data-guide]').forEach((cb) => { cb.checked = !!guides[cb.dataset.guide]; });
    $('#spiralOrient').value = String(guides.spiralOrient);
    $('#gridCols').value = guides.gridCols;
    $('#gridRows').value = guides.gridRows;
    $('#maskRatio').value = String(guides.maskRatio);
    $('#guideColor').value = guides.color;
    $('#guideOpacity').value = guides.opacity;
    $('#guideWidth').value = guides.width;
    drawOverlay();
  }

  $('#recBtn').addEventListener('click', () => startExport());
  $('#renderBtn').addEventListener('click', () => startOfflineExport());
  // 構図ガイドの説明：ガイド名を押すと、ツールとは別のウインドウで開く（同じウインドウを使い回す）。
  // ブラウザやアプリが新しいウインドウを開かせないときは、ツールの上に動かせる説明ウインドウを出す。
  // ツールとは別のウインドウを開く（同じ name なら使い回す）。開けない環境では、ツールの上に動かせるウインドウを出す
  //   place: 'beside'（ツールの右寄りに重ねる）/ 'outside'（ツールの右外、入らなければ画面の右端）
  function openSeparateWindow(url, name, W0, H0, title, place) {
    const availW = (window.screen && screen.availWidth) || W0;
    const availH = (window.screen && screen.availHeight) || H0;
    const W = Math.min(W0, availW), H = Math.min(H0, availH);
    const sx = window.screenX || 0, sy = window.screenY || 0, ow = window.outerWidth || W;
    let left;
    if (place === 'outside') left = sx + ow + 8 + W <= availW ? sx + ow + 8 : availW - W;
    else left = sx + ow - Math.round(W * 0.6);
    left = Math.max(0, Math.min(availW - W, left));
    const top = Math.max(0, Math.min(availH - H, sy + 40));
    let w = null;
    try {
      w = window.open(url, name, `popup=yes,width=${W},height=${H},left=${left},top=${top},resizable=yes,scrollbars=yes`);
    } catch { w = null; }
    if (w) {
      try { w.focus(); } catch { /* 無視 */ }
      return w;
    }
    showFloatingPanel(name, url, title, W, H);
    return null;
  }
  function openGuideHelp(url) {
    return openSeparateWindow(url, 'cjGuideHelp', 1040, 880, '構図ガイドの説明', 'beside');
  }
  function openShortcuts() {
    if ($('#prefsDialog').open) $('#prefsDialog').close(); // 一覧を見ながらすぐ操作できるように
    return openSeparateWindow(new URL('shortcuts.html', location.href).href, 'cjShortcuts', 420, 760, 'キーボードショートカット', 'outside');
  }
  // ツールの上に出す、動かせるウインドウ（ドラッグで移動、右下で大きさを変更）。表示したままツールを操作できる
  function showFloatingPanel(name, url, title, W, H) {
    const id = 'panel-' + name;
    let p = document.getElementById(id);
    if (!p) {
      p = el('div', { id, class: 'help-panel', role: 'dialog', 'aria-label': title },
        el('div', { class: 'help-panel-bar' },
          el('span', {}, title),
          el('button', { class: 'btn small', title: '閉じる', onclick: () => { p.hidden = true; } }, '✕')),
        el('iframe', { title }));
      p.style.width = Math.min(W, window.innerWidth - 32) + 'px';
      p.style.height = Math.min(H, window.innerHeight - 90) + 'px';
      document.body.append(p);
      const bar = p.querySelector('.help-panel-bar');
      bar.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        const r = p.getBoundingClientRect();
        const ox = e.clientX - r.left, oy = e.clientY - r.top;
        p.classList.add('dragging');
        const move = (ev) => {
          p.style.left = clamp(ev.clientX - ox, 0, window.innerWidth - 80) + 'px';
          p.style.top = clamp(ev.clientY - oy, 0, window.innerHeight - 40) + 'px';
          p.style.right = 'auto';
        };
        const up = () => { p.classList.remove('dragging'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
    }
    const frame = p.querySelector('iframe');
    if (frame.getAttribute('src') !== url) frame.setAttribute('src', url);
    p.hidden = false;
  }
  $$('.guide-help').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    openGuideHelp(a.href);
  }));
  // 重ねて表示のボタン（クリップ尺の倍率表示・フレーム番号・サムネイル表示）：オンの間は色が付く
  const OV_BTNS = { badge: '#ovBadge', frameNo: '#ovFrame', pip: '#ovPip' };
  const ovOn = (key) => (key === 'pip' ? !!settings.pip : settings[key] !== false);
  function syncOvBtns() {
    for (const [key, id] of Object.entries(OV_BTNS)) {
      const b = $(id);
      b.classList.toggle('on', ovOn(key));
      b.setAttribute('aria-checked', String(ovOn(key))); // オン／オフのスイッチとして読み上げる
    }
  }
  function setOverlay(key, on, show) {
    settings[key] = on;
    syncOvBtns();
    if (key === 'pip' && !on && pipClip && pipClip.pipVideo) { pipClip.pipVideo.pause(); pipClip = null; }
    if (key === 'pip') { syncPipScaleUI(); preloadPips(); if (state.mode === 'program' && !state.playing) seekProgram(state.progT); }
    if (key === 'pip') placeToolMenus(on && show); // サムネイル表示のメニューは、プロパティに出す
    if (activeVideo) drawFrame(activeVideo);
  }
  /*
   * 画面の種類：パソコン用 / スマホ・タブレット用（body.mobile）
   *   自動のときは、指で操作する端末（pointer: coarse）か、とても狭いウインドウならスマホ用。
   *   スマホ用の見た目は style.css の末尾。機能は同じで、確認に使わない部品を隠している。
   */
  const UI_KEY = 'checkEditor.uiMode';
  const coarseMq = window.matchMedia('(pointer: coarse)');
  // スマホ・タブレットかどうかは機器で決める（窓の幅では切り替えない。iPad は Mac と名乗るので、タッチの点数で見分ける）
  const touchDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function uiPref() { try { const v = localStorage.getItem(UI_KEY); return v === 'pc' || v === 'mobile' ? v : 'auto'; } catch { return 'auto'; } }
  function applyUiMode() {
    const pref = uiPref();
    const mobile = pref === 'mobile' || (pref === 'auto' && (touchDevice || coarseMq.matches));
    $('#uiMode').value = pref;
    if (document.body.classList.contains('mobile') === mobile) return;
    document.body.classList.toggle('mobile', mobile);
    if (uiModeReady) syncImgDirUI(); // （開いたときは、あとの保存先の準備のところで合わせる。ここではまだ、デスクトップアプリかどうかが決まっていない）
    syncTlFold();
    placeExportBtns();
    placeTopTools();
    placeToolMenus();
    if (mobile) {
      // 隠す道具は終了しておく
      if (anno.on) setPencil(false);
      if (tfTool.on) setTfTool(false, true);
      if (maskTool.on) setMaskTool(false, true);
    } else setDetail(false);
    layoutStage();
    renderSourceList();
    renderProgramTimeline();
  }
  function setDetail(open) {
    document.body.classList.toggle('show-detail', open);
    const b = $('#detailToggle');
    b.setAttribute('aria-expanded', String(open));
    b.textContent = open ? '詳細設定を閉じる' : '詳細設定を開く（構図ガイド・実験機能）';
    if (open) requestAnimationFrame(() => $('.inspector').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
  $('#detailToggle').addEventListener('click', () => setDetail(!document.body.classList.contains('show-detail')));
  $('#uiMode').addEventListener('change', (e) => {
    try { localStorage.setItem(UI_KEY, e.target.value); } catch { /* 覚えられない環境 */ }
    applyUiMode();
    toast(document.body.classList.contains('mobile') ? 'スマホ用の画面にしました' : 'パソコン用の画面にしました');
  });
  if (coarseMq.addEventListener) coarseMq.addEventListener('change', applyUiMode);
  let uiModeReady = false;
  applyUiMode();
  uiModeReady = true;
  /*
   * スマホ用の画面：素材（ソース）の一覧とタイムラインを、タブで切り替える
   *   出すのは、選んでいるほうだけ（style.css の body.mobile.mtab-tl）。選んだタブは、このブラウザに覚えておく。
   *   パソコン用の画面では、タブは出さず、どちらも出したまま（mtab-tl が付いていても変わらない）
   */
  const MTAB_KEY = 'checkEditor.mobileTab';
  function setMobileTab(name, save) {
    const tl = name === 'tl';
    document.body.classList.toggle('mtab-tl', tl);
    $$('#mobileTabs button').forEach((b) => { const on = (b.dataset.mtab === 'tl') === tl; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
    if (!save) return;
    try { localStorage.setItem(MTAB_KEY, tl ? 'tl' : 'clips'); } catch { /* 覚えられない環境 */ }
    if (tl) renderProgramTimeline(); // 目盛りの間隔は、タイムラインの幅で決める。隠れている間は幅がわからないので、出したときに描き直す
  }
  $$('#mobileTabs button').forEach((b) => b.addEventListener('click', () => setMobileTab(b.dataset.mtab, true)));
  setMobileTab((() => { try { return localStorage.getItem(MTAB_KEY); } catch { return null; } })(), false);

  // コンポジションタイムラインの目盛り（フレーム / 秒）
  function setRulerUnit(u) {
    settings.rulerUnit = u;
    try { localStorage.setItem('checkEditor.rulerUnit', u); } catch { /* 覚えられない環境 */ }
    $$('#rulerUnit button').forEach((b) => b.classList.toggle('on', b.dataset.unit === u));
    renderProgramTimeline();
  }
  $$('#rulerUnit button').forEach((b) => b.addEventListener('click', () => setRulerUnit(b.dataset.unit)));
  setRulerUnit(settings.rulerUnit);
  for (const [key, id] of Object.entries(OV_BTNS)) $(id).addEventListener('click', () => setOverlay(key, !ovOn(key), true));
  // サムネイル表示（小窓）の中身と大きさ
  //   プルダウンは、ふだんは右のプロパティパネルに出す（サムネイル表示がオンの間）。置き場所は placeToolMenus
  function syncPipScaleUI() {
    const v = String(settings.pipScale || 0.3333);
    $('#pipScaleBar').value = v;
    $('#pipTrackBar').value = settings.pipTrack;
  }
  // 小窓に出すもの（元の速さ / タイムライン）
  function setPipTrack(v) {
    settings.pipTrack = v;
    if (v !== 'orig' && pipClip && pipClip.pipVideo) { pipClip.pipVideo.pause(); pipClip = null; }
    syncPipScaleUI();
    if (state.mode === 'program' && !state.playing) seekProgram(state.progT); // 非表示のタイムラインも動かす
  }
  $('#pipTrackBar').addEventListener('change', (e) => setPipTrack(e.target.value));
  {
    $('#pipScaleBar').addEventListener('change', (e) => { settings.pipScale = +e.target.value; syncPipScaleUI(); if (activeVideo) drawFrame(activeVideo); });
  }
  $('#pencilBtn').addEventListener('click', () => toggleInk('pen'));
  $('#pathBtn').addEventListener('click', () => toggleInk('path'));
  $('#pathDone').addEventListener('click', (e) => { e.currentTarget.blur(); finishPath(); });
  $('#pathCorner').addEventListener('click', (e) => { e.currentTarget.blur(); draftCorner(); });
  $('#tfToolBtn').addEventListener('click', () => setTfTool(!tfTool.on));
  $('#maskToolBtn').addEventListener('click', () => setMaskTool(!maskTool.on));
  // マスクの道具のメニュー：白い線の位置のクリップ（maskTarget）が相手
  const maskEdit = (fn) => { const tg = maskTarget(); if (!tg || blockedWhileRec()) { syncMaskTools(); return; } pickMasked(tg.clip); fn(tg.clip, tg); };
  $('#maskOn').addEventListener('change', (e) => maskEdit((c) => setMask(c, { on: e.target.checked })));
  $('#maskInvert').addEventListener('change', (e) => maskEdit((c) => setMask(c, { invert: e.target.checked })));
  $('#maskFollow').addEventListener('change', (e) => maskEdit((c, tg) => followMask(tg, e.target.checked)));
  let featherOf = null; // ぼかしを動かしている間のクリップ（元に戻すは、1 回ぶんで 1 回）
  $('#maskFeather').addEventListener('input', (e) => maskEdit((c) => {
    if (!hasMask(c)) return;
    if (featherOf !== c) { commit(); featherOf = c; }
    c.mask = { ...c.mask, feather: +e.target.value };
  }));
  $('#maskFeather').addEventListener('change', () => { featherOf = null; refreshAll(); });
  $('#maskClear').addEventListener('click', (e) => maskEdit((c) => clearMask(c, e.currentTarget)));
  $('#maskAll').addEventListener('click', (e) => maskEdit((c) => maskToAll(c, e.currentTarget)));
  $('#maskOnly').addEventListener('click', (e) => maskEdit((c) => maskOnlyHere(c, e.currentTarget)));
  $('#penClear').addEventListener('click', clearAnnotations);
  $('#penPlace').addEventListener('click', (e) => placeInk(e.currentTarget));
  $('#penLen').addEventListener('change', (e) => { const n = Math.round(+e.target.value); anno.len = n >= 1 ? Math.min(n, 100000) : 0; e.target.value = anno.len || Math.max(1, toFrames(INK_SEC)); });
  $('#penUndo').addEventListener('click', undoAnno);
  $('#penRedo').addEventListener('click', redoAnno);
  $('#toolPen').addEventListener('click', () => setTool(anno.ink));
  $('#toolEraser').addEventListener('click', () => setTool('eraser'));
  $('#penWidth').addEventListener('change', (e) => { anno.width = +e.target.value; if (anno.draft) { anno.draft.width = anno.width; showDraft(); } });
  $$('#penColors .swatch').forEach((b) => b.addEventListener('click', () => {
    anno.color = b.dataset.color;
    if (anno.draft) { anno.draft.color = anno.color; showDraft(); }
    setTool(anno.ink);
    $$('#penColors .swatch').forEach((x) => x.classList.toggle('on', x === b));
  }));
  if (!offlineOk) { // 通常レンダリングが使えないブラウザ
    $('#renderBtn').disabled = true;
    $('#renderBtn').title = 'このブラウザは、通常レンダリングに対応していません（パソコンの Chrome / Edge で使えます）。「チェック動画の録画」をお使いください';
    $('#exportNoteOffline').textContent += '　※ このブラウザは未対応です。';
  }
  $('#exportCancel').addEventListener('click', cancelExport);
  $('#renderVeilCancel').addEventListener('click', cancelExport);
  $('#exportFinish').addEventListener('click', finishExport);
  let lastFf = { sh: '', bat: '', files: [] };
  $('#ffmpegBtn').addEventListener('click', () => {
    const plan = ffOverlayPlan();
    const sh = buildFfmpeg(false, plan);
    if (!sh) { toast('クリップがありません'); return; }
    // .bat は1行 8191 文字までなので、長いときはフィルタをファイルに分ける
    const bat = buildFfmpegFull(true, plan, 7600);
    lastFf = { sh, bat: bat.cmd, batScript: bat.script, files: plan ? plan.files : [] };
    const ta = $('#ffmpegOut');
    ta.value = sh;
    ta.classList.remove('hidden');
    $('#ffmpegActions').classList.remove('hidden');
    const has = lastFf.files.length > 0;
    $('#ffSavePngs').hidden = !has;
    $('#ffOverlayNote').hidden = !has;
    if (sepInOutput()) toast('分離した音（♪ の段）は、ffmpeg のコマンドには入りません。\n音を入れるときは、通常レンダリングか、チェック動画の録画をお使いください', null, 6000);
    else if (allClips().some(clipHasOp)) toast('クリップの不透明度は、ffmpeg のコマンドには入りません。\n入れるときは、通常レンダリングか、チェック動画の録画をお使いください', null, 6000);
    else if (allClips().some(pmOn)) toast('人物マスクは、ffmpeg のコマンドには入りません。\n入れるときは、通常レンダリングか、チェック動画の録画をお使いください', null, 6000);
  });
  const b64of = (dataUrl) => dataUrl.slice(dataUrl.indexOf(',') + 1);
  const b64lines = (b64) => b64.match(/.{1,76}/g) || [];
  // .sh：画像を埋め込み、実行時に取り出してから ffmpeg を動かし、終わったら消す
  function shScript() {
    const lines = ['#!/bin/sh', 'cd "$(dirname "$0")" || exit 1'];
    for (const f of lastFf.files) lines.push(`base64 --decode > '${f.name}' <<'CJEOF'`, ...b64lines(b64of(f.dataUrl)), 'CJEOF');
    lines.push(lastFf.sh);
    if (lastFf.files.length) lines.push('status=$?', `rm -f ${lastFf.files.map((f) => `'${f.name}'`).join(' ')}`, 'exit $status');
    return lines.join('\n') + '\n';
  }
  // .bat：画像を埋め込み、certutil で取り出す
  function batScript() {
    const lines = ['@echo off', 'cd /d "%~dp0"'];
    for (const f of lastFf.files) {
      const tmp = f.name.replace(/\.png$/, '.b64');
      lines.push('(', ...b64lines(b64of(f.dataUrl)).map((l) => 'echo ' + l), `) > "${tmp}"`, `certutil -f -decode "${tmp}" "${f.name}" >nul`, `del "${tmp}"`);
    }
    if (lastFf.batScript) {
      // フィルタのファイル（1行ずつ echo で書き出す。式には ^ & | < > を使っていない）
      lines.push(`type nul > "${FF_SCRIPT_NAME}"`);
      for (const l of lastFf.batScript.trimEnd().split('\n')) lines.push(`>>"${FF_SCRIPT_NAME}" echo ${l.replace(/%/g, '%%')}`);
    }
    lines.push(lastFf.bat.replace(/%/g, '%%'));
    for (const f of lastFf.files) lines.push(`del "${f.name}"`);
    if (lastFf.batScript) lines.push(`del "${FF_SCRIPT_NAME}"`);
    lines.push('pause');
    return lines.join('\r\n') + '\r\n';
  }
  function dataUrlBytes(dataUrl) {
    const bin = atob(b64of(dataUrl));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  $('#ffSavePngs').addEventListener('click', async () => {
    for (const f of lastFf.files) {
      const ok = await download(new Blob([dataUrlBytes(f.dataUrl)], { type: 'image/png' }), f.name);
      if (ok === false && hosted) break;
    }
  });
  $('#ffCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#ffmpegOut').value); toast('コピーしました'); }
    catch { $('#ffmpegOut').select(); document.execCommand('copy'); toast('コピーしました'); }
  });
  $('#ffSaveSh').addEventListener('click', () => download(new Blob([shScript()], { type: 'text/x-sh' }), hosted ? 'join.sh.txt' : 'join.sh'));
  $('#ffSaveBat').addEventListener('click', () => download(new Blob([batScript()], { type: 'application/x-bat' }), hosted ? 'join.bat.txt' : 'join.bat'));

  // ====================================================================
  // ffmpeg で直接書き出し（Claude デスクトップアプリでインストールしたときだけ）
  // ====================================================================
  let desktop = null;
  const direct = { running: null, confirmed: false, platform: '' };
  const DIRECT_KEY = 'clipjoiner.direct';
  function loadDirectPrefs() {
    try { return JSON.parse(localStorage.getItem(DIRECT_KEY) || '{}'); } catch { return {}; }
  }
  function saveDirectPrefs() {
    try {
      localStorage.setItem(DIRECT_KEY, JSON.stringify({ ffPath: $('#ffPath').value.trim(), srcDir: $('#srcDir').value.trim() }));
    } catch { /* 保存できない環境では毎回入力 */ }
  }
  function errCode(e) { return String((e && e.message) || e).split(':')[0]; }
  function explainDesktopError(e) {
    const code = errCode(e);
    if (code === 'EPERM') return 'このパソコンでプログラムを実行する許可がありません。下の「許可の設定」から許可してください。';
    if (code === 'ENOENT') return 'ファイルが見つかりません。パスを確認してください。';
    if (code === 'EAGAIN') return '同時に実行できる数の上限です。少し待ってからもう一度お試しください。';
    if (code === 'ENOSYS') return 'このパソコンではプログラムの実行が無効になっています。';
    return String((e && e.message) || e);
  }
  // 先頭の ~ をホームフォルダに展開する（ffmpeg 自身は ~ を解釈しないため）
  async function expandHome(p) {
    if (!/^~(?=$|[\\/])/.test(p)) return p;
    try { return (await desktop.os.homedir()) + p.slice(1); } catch { return p; }
  }
  function joinPath(dir, name) {
    const sep = direct.platform === 'win32' || /\\/.test(dir) ? '\\' : '/';
    return dir.replace(/[\\/]+$/, '') + sep + name;
  }
  // 子プロセスを実行し、終わるまで待って出力を返す
  function runCapture(cmd, args, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let out = '', err = '', settled = false;
      const p = desktop.childProcess.spawn(cmd, args);
      const timer = setTimeout(() => { if (!settled) { settled = true; p.kill().catch(() => {}); reject(new Error('ETIMEDOUT: 応答がありません')); } }, timeoutMs);
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } });
      p.on('close', (code) => { if (!settled) { settled = true; clearTimeout(timer); resolve({ code, out, err }); } });
    });
  }
  function setVersion(text, ok) {
    const v = $('#ffVersion');
    v.textContent = text;
    v.className = 'muted path-status' + (ok === true ? ' ok' : ok === false ? ' ng' : '');
    updateFfPathShow(ok);
  }
  // 書き出しタブに、環境設定で指定した ffmpeg の場所を表示する
  function updateFfPathShow(ok) {
    const p = $('#ffPath').value.trim();
    const el2 = $('#ffPathShow');
    el2.textContent = p || '未設定（環境設定で指定してください）';
    el2.className = 'path-status ' + (!p ? 'ng' : ok === true ? 'ok' : ok === false ? 'ng' : 'muted');
  }
  async function checkFfmpeg() {
    const path = await expandHome($('#ffPath').value.trim());
    if (!path) { setVersion('ffmpeg の場所を入力してください', false); return false; }
    setVersion('確認中…');
    try {
      const r = await runCapture(path, ['-hide_banner', '-version']);
      const line = (r.out || r.err).split(/\r?\n/)[0] || '';
      if (r.code === 0 && /ffmpeg version/i.test(line)) {
        setVersion(line.replace(/ Copyright.*$/, ''), true);
        saveDirectPrefs();
        return true;
      }
      setVersion('ffmpeg ではないようです: ' + line.slice(0, 80), false);
    } catch (e) {
      setVersion(errCode(e) === 'ENOENT' ? 'この場所に ffmpeg が見つかりません' : explainDesktopError(e), false);
      showPermissionHelp(e);
    }
    return false;
  }
  async function detectFfmpeg() {
    setVersion('探しています…');
    const win = direct.platform === 'win32';
    const found = [];
    try {
      const r = await desktop.childProcess.exec(win ? 'where ffmpeg' : 'command -v ffmpeg', { timeout: 8000 });
      const line = r.stdout.split(/\r?\n/).map((x) => x.trim()).find(Boolean);
      if (r.code === 0 && line) found.push(line);
    } catch (e) { showPermissionHelp(e); if (errCode(e) === 'EPERM') { setVersion(explainDesktopError(e), false); return; } }
    if (!found.length && !win) {
      // デスクトップアプリからは PATH に Homebrew などが入っていないことがあるので、ログインシェルでも探す
      try {
        const r = await desktop.childProcess.exec('/bin/zsh -lc "command -v ffmpeg" || /bin/bash -lc "command -v ffmpeg"', { timeout: 8000 });
        const line = r.stdout.split(/\r?\n/).map((x) => x.trim()).find(Boolean);
        if (r.code === 0 && line) found.push(line);
      } catch { /* 次の候補へ */ }
    }
    if (!found.length) {
      const cands = win
        ? ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe', '~/AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe', '~/scoop/shims/ffmpeg.exe', 'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe']
        : ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg', '/opt/local/bin/ffmpeg', '/snap/bin/ffmpeg'];
      for (const c of cands) {
        try { if (await desktop.fs.exists(c)) { found.push(await desktop.fs.realpath(c)); break; } } catch { /* 次へ */ }
      }
    }
    if (!found.length) { setVersion('見つかりませんでした。ffmpeg の場所を入力してください', false); return; }
    $('#ffPath').value = found[0];
    await checkFfmpeg();
  }
  function showPermissionHelp(e) {
    if (errCode(e) !== 'EPERM' || $('#permBtn')) return;
    const b = el('button', { class: 'btn small', id: 'permBtn', onclick: () => desktop.permissions.manage().catch(() => toast('Claude デスクトップアプリのメニューから、このアプリの許可を設定してください')) }, '許可の設定');
    $('#ffVersion').after(b);
  }
  // 元動画がフォルダにそろっているか
  async function checkSources() {
    const dir = await expandHome($('#srcDir').value.trim());
    const box = $('#srcCheck');
    buildPieces();
    const used = [...new Set(pieces.map((p) => p.clip))];
    if (!dir) { box.textContent = ''; box.className = 'note'; return null; }
    if (!used.length) { box.textContent = 'クリップがありません'; box.className = 'note ng'; return null; }
    const missing = [], differ = [];
    for (const c of used) {
      const p = joinPath(dir, c.name);
      try {
        const st = await desktop.fs.stat(p);
        if (!st.isFile) missing.push(c.name); else if (st.size !== c.size) differ.push(c.name);
      } catch (e) {
        if (errCode(e) === 'EPERM') { box.textContent = explainDesktopError(e); box.className = 'note ng'; showPermissionHelp(e); return null; }
        missing.push(c.name);
      }
    }
    if (missing.length) {
      box.textContent = `このフォルダに見つからない動画: ${missing.join('、')}`;
      box.className = 'note ng';
      return null;
    }
    box.textContent = `${used.length} 本の元動画がそろっています` + (differ.length ? `（${differ.join('、')} は追加したファイルとサイズが違います）` : '');
    box.className = 'note ' + (differ.length ? 'ng' : 'ok');
    saveDirectPrefs();
    return { dir, used };
  }
  function defaultOutName() {
    return `clipjoiner_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.mp4`;
  }
  async function runDirect() {
    if (direct.running) return;
    $('#ffResult').innerHTML = '';
    $('#ffConfirm').hidden = true;
    if (!pieces.length) buildPieces();
    if (!pieces.length) { toast('クリップがありません'); return; }
    const ffPath = await expandHome($('#ffPath').value.trim());
    if (!ffPath || !(await checkFfmpeg())) { toast('ffmpeg の場所を確認してください'); return; }
    const src = await checkSources();
    if (!src) { if (!$('#srcDir').value.trim()) toast('元動画のあるフォルダを入力してください'); return; }
    let out = (await expandHome($('#outPath').value.trim())) || joinPath(src.dir, defaultOutName());
    if (!/\.[a-z0-9]{2,4}$/i.test(out)) out += '.mp4';
    // 元動画を上書きしない
    if (src.used.some((c) => joinPath(src.dir, c.name).toLowerCase() === out.toLowerCase())) { showMessage('出力ファイルが元動画と同じです。別の名前にしてください。'); return; }
    // 既にあるファイルは、確認してから上書き
    let exists = false;
    try { exists = await desktop.fs.exists(out); } catch { /* 確認できなければ進む */ }
    if (exists && !direct.confirmed) {
      $('#ffConfirmMsg').textContent = `${out} は既にあります。上書きしますか？`;
      $('#ffConfirm').hidden = false;
      direct.pendingOut = out;
      return;
    }
    direct.confirmed = false;
    if (allClips().some(clipHasOp)) toast('クリップの不透明度は、ffmpeg での書き出しには入りません。\n入れるときは、通常レンダリングをお使いください', null, 6000);
    if (allClips().some(pmOn)) toast('人物マスクは、ffmpeg での書き出しには入りません。\n入れるときは、通常レンダリングをお使いください', null, 6000);
    await startDirect(ffPath, src.dir, out);
  }
  async function startDirect(ffPath, dir, out) {
    // 重ね表示の画像を作業用フォルダに書き出す（終わったら消す）
    const plan = ffOverlayPlan();
    let tmpDir = null;
    if (plan && plan.files.length) {
      try {
        const base = await desktop.os.tmpdir();
        tmpDir = joinPath(base, `clipjoiner_${Date.now()}`);
        await desktop.fs.mkdir(tmpDir, { recursive: true });
        for (const f of plan.files) await desktop.fs.writeFile(joinPath(tmpDir, f.name), dataUrlBytes(f.dataUrl));
      } catch (e) {
        showPermissionHelp(e);
        showMessage('重ね表示の画像を用意できませんでした: ' + explainDesktopError(e));
        return;
      }
    }
    const cleanup = () => { if (tmpDir) desktop.fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {}); };
    let args = ffmpegArgs({ resolve: (c) => joinPath(dir, c.name), output: out, progress: true, overlay: plan, overlayPath: (n) => joinPath(tmpDir, n) });
    // 長すぎるとき（Windows はプログラムの起動が 32767 文字まで）は、フィルタをファイルにして渡す
    const script = useFilterScript(args, 30000);
    if (script) {
      try {
        if (!tmpDir) {
          tmpDir = joinPath(await desktop.os.tmpdir(), `clipjoiner_${Date.now()}`);
          await desktop.fs.mkdir(tmpDir, { recursive: true });
        }
        const p = joinPath(tmpDir, FF_SCRIPT_NAME);
        await desktop.fs.writeFile(p, new TextEncoder().encode(script.text));
        args = script.args;
        args[script.i + 1] = p;
      } catch (e) {
        cleanup();
        showPermissionHelp(e);
        showMessage('ffmpeg に渡すフィルタのファイルを用意できませんでした: ' + explainDesktopError(e));
        return;
      }
    }
    const R = playRange(), total = R.on ? R.b - R.a : totalDur;
    const log = $('#ffLog');
    log.textContent = '';
    log.classList.add('hidden');
    $('#ffProgress').classList.remove('hidden');
    $('#ffBar').style.width = '0%';
    $('#ffStatus').textContent = '開始中…';
    $('#ffRun').disabled = true;
    const tail = [];
    let buf = '';
    const started = performance.now();
    const proc = desktop.childProcess.spawn(ffPath, args, { cwd: dir });
    direct.running = { proc, cancelled: false, out };
    proc.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const line of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && total > 0) {
          const t = Number(m[1]) / 1e6;
          const r = clamp(t / total, 0, 1);
          $('#ffBar').style.width = (r * 100).toFixed(1) + '%';
          const el2 = (performance.now() - started) / 1000;
          const eta = r > 0.02 ? el2 / r - el2 : NaN;
          $('#ffStatus').textContent = `書き出し中… ${fmt(t)} / ${fmt(total)}` + (isFinite(eta) ? `（残り約 ${Math.ceil(eta)} 秒）` : '');
        }
      }
    });
    proc.stderr.on('data', (d) => {
      for (const line of String(d).split(/\r?\n/)) if (line.trim()) tail.push(line);
      if (tail.length > 80) tail.splice(0, tail.length - 80);
    });
    const finish = (ok, msg) => {
      const run = direct.running;
      direct.running = null;
      cleanup();
      $('#ffRun').disabled = false;
      $('#ffProgress').classList.add('hidden');
      const box = $('#ffResult');
      box.innerHTML = '';
      if (ok) {
        box.append(
          el('p', { class: 'done' }, `書き出しました: ${out}`),
          el('div', { class: 'row' },
            el('button', { class: 'btn small', onclick: () => desktop.shell.showItemInFolder(out).catch((e) => toast(explainDesktopError(e))) }, 'フォルダで表示'),
            el('button', { class: 'btn small', onclick: () => desktop.shell.openPath(out).catch((e) => toast(explainDesktopError(e))) }, '開く')),
        );
        toast('ffmpeg での書き出しが完了しました');
      } else {
        box.append(el('p', { class: 'note ng' }, run && run.cancelled ? '書き出しを中止しました（途中までのファイルが残っている場合があります）。' : msg));
        if (tail.length) { log.textContent = tail.join('\n'); log.classList.remove('hidden'); log.scrollTop = log.scrollHeight; }
      }
    };
    proc.on('error', (e) => { showPermissionHelp(e); finish(false, 'ffmpeg を起動できませんでした: ' + explainDesktopError(e)); });
    proc.on('close', (code) => {
      if (!direct.running) return;
      if (code === 0 && !direct.running.cancelled) finish(true);
      else finish(false, `ffmpeg がエラーで終了しました（終了コード ${code}）。下のログを確認してください。`);
    });
  }
  function cancelDirect() {
    const run = direct.running;
    if (!run) return;
    run.cancelled = true;
    run.proc.kill().catch(() => {});
  }
  function drawAppIcon() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const g = cv.getContext('2d');
    g.fillStyle = '#15171c'; g.fillRect(0, 0, 256, 256);
    // 3本のクリップが1本につながる絵
    const cols = ['#4f8cff', '#ff9a3c', '#9b7bff'];
    cols.forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.roundRect(28 + i * 70, 70, 60, 70, 10); g.fill(); });
    g.fillStyle = '#e6e8ee'; g.beginPath(); g.roundRect(28, 160, 200, 30, 8); g.fill();
    g.fillStyle = '#15171c';
    for (let x = 40; x < 220; x += 22) g.fillRect(x, 168, 10, 14);
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(112, 88); g.lineTo(112, 122); g.lineTo(140, 105); g.closePath(); g.fill();
    return cv.toDataURL('image/png');
  }
  async function setupDirect() {
    if (hosted) {
      try { desktop = await window.claude.use('desktop'); } catch { desktop = null; }
    }
    await loadSaveDirs();
    const ffDesktop = !!(desktop && desktop.childProcess && desktop.fs);
    for (const id of ['#ffPath', '#ffDetect', '#ffCheck']) $(id).disabled = !ffDesktop;
    if (!ffDesktop) $('#ffPrefsNote').textContent = 'ffmpeg の場所は、Claude デスクトップアプリでこのツールをアプリとしてインストールし、そのアプリから開いたときに指定できます（ffmpeg で直接書き出すときに使います）。いまの環境では、「書き出し」タブの「ffmpeg コマンドで書き出し」をお使いください。';
    if (ffDesktop) {
      $('#directUnavailable').hidden = true;
      $('#directForm').hidden = false;
      try { direct.platform = await desktop.os.platform(); } catch { /* 不明 */ }
      const prefs = loadDirectPrefs();
      if (prefs.ffPath) $('#ffPath').value = prefs.ffPath;
      updateFfPathShow();
      if (prefs.srcDir) $('#srcDir').value = prefs.srcDir;
      if (desktop.app && desktop.app.dock) desktop.app.dock.setIcon(drawAppIcon()).catch(() => {});
      return;
    }
    // ブラウザなど：インストールできるならボタンを出す
    let st = 'unavailable';
    try { st = desktop && desktop.install ? await desktop.install.state() : 'unavailable'; } catch { /* 出さない */ }
    const btn = $('#installAppBtn');
    if (st === 'available') {
      btn.hidden = false;
      $('#directUnavailableMsg').textContent = '画面左上の「アプリとしてインストール」でこのツールをインストールし、インストールしたアプリから開くと、ffmpeg で直接書き出せます。';
      btn.onclick = () => desktop.install.request().then((r) => {
        if (r === 'installed') toast('インストールしました。アプリとして開いてください');
      }).catch(() => toast('インストールできませんでした'));
    } else if (st === 'installed') {
      $('#directUnavailableMsg').textContent = 'このツールはアプリとしてインストール済みです。インストールしたアプリから開くと、ffmpeg で直接書き出せます。';
    }
  }
  $('#ffDetect').addEventListener('click', detectFfmpeg);
  $('#ffCheck').addEventListener('click', checkFfmpeg);
  $('#ffPath').addEventListener('change', () => { setVersion(''); saveDirectPrefs(); });
  $('#ffPath').addEventListener('input', () => updateFfPathShow());
  $('#srcDir').addEventListener('change', () => { if (desktop && desktop.fs) checkSources(); });
  $('#ffRun').addEventListener('click', runDirect);
  $('#ffCancel').addEventListener('click', cancelDirect);
  $('#ffConfirmYes').addEventListener('click', () => { $('#ffConfirm').hidden = true; direct.confirmed = true; runDirect(); });
  $('#ffConfirmNo').addEventListener('click', () => { $('#ffConfirm').hidden = true; direct.confirmed = false; });
  setupDirect();

  // ドラッグ＆ドロップでファイル追加
  let dragDepth = 0;
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dragover'); } });
  window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragover'); } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragover');
    addFiles(await droppedFiles(e.dataTransfer));
  });
  // ドロップされたもの（フォルダの中も）のファイルを集める
  async function droppedFiles(dt) {
    // ※ ここ（await の前）で、ドロップされたものを全部受け取っておく。待ったあとでは、もう取り出せない
    const items = Array.from(dt.items || []), plain = Array.from(dt.files);
    const entries = items.map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null));
    // Chrome / Edge：ファイルの場所（ハンドル）も受け取る（プロジェクトの保存で、動画の場所を覚えるため）
    const hp = canPickHandles() ? items.map((it) => (it.kind === 'file' && it.getAsFileSystemHandle ? it.getAsFileSystemHandle().catch(() => null) : null)) : [];
    if (hp.length && hp.every(Boolean)) {
      const hs = await Promise.all(hp);
      if (hs.every(Boolean)) {
        const got = [];
        for (const h of hs) {
          if (h.kind === 'file') got.push(...await handlesToFiles([h]));
          else await walkDirHandle(h, '', got);
        }
        return got;
      }
    }
    if (!entries.length || entries.some((x) => !x)) return plain;
    const out = [];
    const walk = async (entry, path) => {
      if (entry.isFile) {
        const f = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
        if (f) { if (path) try { Object.defineProperty(f, 'webkitRelativePath', { value: path + f.name }); } catch { /* 読み取り専用 */ } out.push(f); }
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        for (;;) {
          const batch = await new Promise((res, rej) => reader.readEntries(res, rej)).catch(() => []);
          if (!batch.length) break;
          for (const x of batch) await walk(x, path + entry.name + '/');
        }
      }
    };
    for (const en of entries) await walk(en, '');
    return out;
  }

  // キーボード
  const CODE_KEYS = { KeyI: 'i', KeyO: 'o', KeyK: 'k', KeyM: 'm', KeyG: 'g', KeyP: 'p', KeyC: 'c', KeyE: 'e', KeyT: 't', KeyF: 'f', KeyZ: 'z', KeyY: 'y', KeyS: 's', KeyD: 'd', KeyB: 'b', KeyX: 'x', KeyL: 'l', KeyR: 'r', KeyW: 'w', KeyA: 'a', Space: ' ' };
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if ((tag === 'input' && ['text', 'number', 'search', 'email', 'url', 'password', 'tel'].includes(e.target.type)) || tag === 'textarea' || tag === 'select') return;
    if (document.querySelector('dialog[open]')) return; // ダイアログ表示中はショートカットを止める
    if (overlayOpen()) return; // レイアウトカメラ・画像編集・字幕エディタなどを開いている間も
    // 文字キーは物理キー（e.code）で判定する。日本語入力がオンでも、
    // Shift なし（小文字）でそのまま反応するように。
    let k = e.code === 'Slash' && e.shiftKey ? '?' : (CODE_KEYS[e.code] || e.key); // ? は日本語入力オンでも反応させる
    // タイムラインの拡大・縮小のキー（- + ;）も、日本語入力がオンのときは物理キーで判定する
    if (k === 'Process') k = { Minus: '-', NumpadSubtract: '-', Semicolon: ';', NumpadAdd: '+', NumpadMultiply: '*', ...(e.shiftKey ? { Quote: '*' } : {}) }[e.code] || k; // * は、日本語キーボードの Shift + : のキー
    // 鉛筆がオンのときの Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y は、書き込みの元に戻す / やり直し
    if ((e.ctrlKey || e.metaKey) && anno.on && /^[zZyY]$/.test(k)) { e.preventDefault(); (k === 'y' || k === 'Y' || e.shiftKey) ? redoAnno() : undoAnno(); return; }
    if ((e.ctrlKey || e.metaKey) && /^[zZyY]$/.test(k) && blockedWhileRec()) { e.preventDefault(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.ctrlKey || e.metaKey) && (k === 'y' || k === 'Y')) { e.preventDefault(); redo(); return; }
    // 広げたソースの一覧では、Ctrl+A で、見えている素材を全部選ぶ
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA' && srcWideOn()) {
      e.preventDefault();
      const vis = visibleSources();
      if (!vis.length) return;
      srcPick.ids = new Set(vis.map((c) => c.id));
      selectClip(srcPick.ids.has(state.selectedId) ? state.selectedId : vis[0].id);
      setTab('clip');
      return;
    }
    // Ctrl+G：まとめる ／ Ctrl+Shift+G：ばらす（ブラウザの「次を検索」は、出さない）
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyG' && !document.body.classList.contains('mobile')) {
      e.preventDefault();
      if (!e.repeat) e.shiftKey ? ungroupClip(selectedClip()) : groupClips();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // パスを引いている間：Enter・Esc で確定、Delete で、選んでいる点を消す
    if (anno.draft && anno.draft.nodes.length) {
      if (k === 'Enter' || k === 'Escape') { e.preventDefault(); finishPath(); return; }
      if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); draftDelete(); return; }
    }
    const fps = settings.fps;
    if (liveRec() && ![' ', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'g', 'p', 'c', 'e', 'f', 's', 'd', 'l', 'Escape'].includes(k)) {
      if (['i', 'o', 'k', 'b', 'x', 'm', 'y', '*', '＊', '[', ']', 'Delete', 'Backspace'].includes(k)) { e.preventDefault(); blockedWhileRec(); }
      return;
    }
    if (k !== 'ArrowLeft' && k !== 'ArrowRight') setStepHold(0);
    switch (k) {
      case ' ': e.preventDefault(); togglePlay(); break;
      case 'ArrowLeft': case 'ArrowRight': {
        e.preventDefault();
        const dir = k === 'ArrowLeft' ? -1 : 1;
        if (e.shiftKey) { setStepHold(0); step(dir); }
        // 押した時に 1 回。押し続け（OS の繰り返しが届いている間）は、絵が出しだい次へ進む（keyStepHold）
        else if (!e.repeat) { setStepHold(0); stepFrame(dir, true); }
        else keyStepHold(dir);
        break;
      }
      case 'ArrowUp': case 'ArrowDown': {
        e.preventDefault();
        // 素材を選んでいるとき（タイムラインが空のときも）は、素材の一覧の中で。そうでなければ、編集中のトラックのクリップの中で
        const list = isBin(selectedClip()) || !clips.length ? visibleSources() : clips;
        const i = list.findIndex((c) => c.id === state.selectedId);
        const ni = clamp(i + (k === 'ArrowUp' ? -1 : 1), 0, list.length - 1);
        srcPick.ids.clear();
        if (list[ni]) { srcPick.anchor = list[ni].id; selectClip(list[ni].id); }
        if (isBin(list[ni])) { const li = srcListEl.querySelector('.src-item.selected'); if (li) li.scrollIntoView({ block: 'nearest' }); }
        break;
      }
      case 'Home': e.preventDefault(); $('#toStartBtn').click(); break;
      case 'End': e.preventDefault(); $('#toEndBtn').click(); break;
      case 'i': e.preventDefault(); if (!e.shiftKey) cmdSetIn(); else if (!e.repeat) cmdWork('in'); break;
      case 'o': e.preventDefault(); if (!e.shiftKey) cmdSetOut(); else if (!e.repeat) cmdWork('out'); break;
      case 'k': e.preventDefault(); cmdKey(); break;
      case '*': case '＊': e.preventDefault(); if (!e.repeat) cmdMark(); break;
      case 'b': e.preventDefault(); if (!e.repeat) cmdCut(); break;
      case 'a': e.preventDefault(); if (!e.repeat) selectTail(null, e.shiftKey); break;
      // タイムラインの拡大・縮小（コンポジション表示のとき）。+ は、日本語キーボードの ; のキー、英語キーボードの = のキーでも
      case '-': if (state.mode === 'program' && !tlZoomOff()) { e.preventDefault(); tlZoomBy(1 / TL_ZOOM_STEP); } break;
      case '+': case ';': if (state.mode === 'program' && !tlZoomOff()) { e.preventDefault(); tlZoomBy(TL_ZOOM_STEP); } break;
      case '=': if (e.code === 'Equal' && state.mode === 'program' && !tlZoomOff()) { e.preventDefault(); tlZoomBy(TL_ZOOM_STEP); } break;
      case 'm': e.preventDefault(); setMode(state.mode === 'source' ? 'program' : 'source'); break;
      case '?': e.preventDefault(); openShortcuts(); break;
      case 'p': e.preventDefault(); if (!e.repeat) toggleInk(e.shiftKey ? 'path' : 'pen'); break;
      case 't': e.preventDefault(); setTfTool(!tfTool.on); break;
      case 'x': e.preventDefault(); if (!document.body.classList.contains('mobile')) setTextTool(!textTool.on); break;
      case 'e': if (anno.on) { e.preventDefault(); setTool(anno.tool === 'eraser' ? anno.ink : 'eraser'); } break;
      case 'c': if (anno.hasInk) { e.preventDefault(); clearAnnotations(); } break;
      case 'f': e.preventDefault(); setFitView(!fitViewOn()); break;
      case 'l': e.preventDefault(); if (!e.repeat) setLoop(!loopOn); break;
      case 'r': e.preventDefault(); if (!e.repeat && !document.body.classList.contains('mobile')) setCacheMode(!pcache.on); break;
      case 'y': e.preventDefault(); if (!e.repeat) setViewRate(viewRate === 1 ? slowPick : 1); break;
      case 'w': e.preventDefault(); if (!e.repeat) setSrcWide(!srcWideOn()); break;
      case 's': e.preventDefault(); if (!e.repeat) memStore(); break;
      case 'd': e.preventDefault(); if (!e.repeat) memPress(); break;
      case 'Escape': if (aclipMenu) { e.preventDefault(); closeAclipMenu(); } else if (clipMenu) { e.preventDefault(); closeClipMenu(); } else if (imgSaveOpen()) { e.preventDefault(); closeImgSave(); imgSaveBtn.focus(); } else if (slowOpen()) { e.preventDefault(); closeSlow(); slowBtn.focus(); } else if (tlActsId != null) { e.preventDefault(); closeTlActs(); } else if (keyPick.clip) { e.preventDefault(); endKeyPick(); } else if (tail) { e.preventDefault(); clearTail(); } else if (srcWideOn()) { e.preventDefault(); setSrcWide(false); } else if (fitViewOn()) { e.preventDefault(); setFitView(false); } else if (pickedClip()) { e.preventDefault(); unpickClip(); } break;
      case 'g': e.preventDefault(); setGuidesOn(!guides.enabled); break;
      case '[': cmdNudgeStretch(-1); break;
      case ']': cmdNudgeStretch(1); break;
      case 'Delete': case 'Backspace': {
        if (textTool.on && selectedText()) { e.preventDefault(); removeText(textTool.selId); break; }
        if (selAclip()) { e.preventDefault(); if (!deleteVolKey(selAclip(), state.selVkey)) removeAclip(selAclip()); break; } // 音量のキーを選んでいるときは、そのキーだけ
        const c = selectedClip();
        if (c && state.selOkey != null && deleteOpKey(c, state.selOkey)) { e.preventDefault(); break; } // 不透明度のキーを選んでいるときは、そのキーだけ
        if (c && state.selectedKeyId != null) { e.preventDefault(); deleteKey(c, state.selectedKeyId); break; }
        if (tail) { e.preventDefault(); removeTail(); break; } // まとめて選んでいるもの
        if (c) { e.preventDefault(); if (!e.repeat) removeSelected(c); } // 1 つだけ選んでいるクリップ・素材
        break;
      }
      default: return;
    }
  });

  window.addEventListener('keyup', (e) => {
    if ((CODE_KEYS[e.code] || e.key) === 'd') memRelease();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') setStepHold(0);
  });
  window.addEventListener('blur', () => setStepHold(0));
  document.addEventListener('visibilitychange', () => { if (document.hidden) setStepHold(0); });

  // マウスホイール：プレビュー画面とタイムラインの上で回すとフレーム送り
  //   下に回す = 次のフレーム、上に回す = 前のフレーム（Shift で1秒）
  //   マウスのホイールは1目盛り = 1フレーム。トラックパッドは移動量をためて1フレームずつ。
  //   Ctrl + ホイールは、ここでは何もしない（コンポジションのタイムラインの上では、タイムラインの拡大・縮小。ほかは、ブラウザの拡大縮小）
  const WHEEL_STEP = 50;
  let wheelAcc = 0;
  function onWheelStep(e) {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    if (document.querySelector('dialog[open]')) return;
    let d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX; // Shift+ホイールは横方向になるブラウザがある
    if (e.deltaMode === 1) d *= 40; else if (e.deltaMode === 2) d *= 800;
    if (!d) return;
    const move = (s) => (e.shiftKey ? step(s) : stepFrame(s)); // Shift は1秒、ふだんは1フレーム
    if (Math.abs(d) >= WHEEL_STEP) { wheelAcc = 0; move(Math.sign(d)); return; }
    if (Math.sign(d) !== Math.sign(wheelAcc)) wheelAcc = 0;
    wheelAcc += d;
    if (Math.abs(wheelAcc) >= WHEEL_STEP) { move(Math.sign(wheelAcc)); wheelAcc = 0; }
  }
  for (const target of [stage, srcTl, progTl]) target.addEventListener('wheel', onWheelStep, { passive: false });

  window.addEventListener('resize', () => renderProgramTimeline());

  // テスト・デバッグ用
  window.ClipJoiner = { setTail: (pick) => { tail = pick && pick.size ? { pick } : null; markTail(); }, undoStep: undo, redoStep: redo, setSourcesAudio, setViewRate, get viewRate() { return viewRate; }, get rings() { return { say: sayLive, sep: sepLive, parts: slowParts }; }, clickSource, duplicateAclip, get workArea() { return workArea; }, set workArea(v) { workArea = v; workChanged(); }, playRange, cmdWork, buildFfmpeg, cmdMark, pickedClip, unpickClip, markFrame, clipPieces, get tlMarks() { return tlMarks; }, finishPath, pathSegs, boardCuts, boardFileName, openBoardDialog, saveBoard, project, unusedSources, removeUnusedSources, removeTail, slideTail, selectTail, clearTail, tailInfo, opAt, fadeOp, addOpKey, nestMake, nestOf, updateNest, nestCheckNewer, remakeNest, groupClips, ungroupClip, renameNest, cropClip, cropAclip, buildTrackPieces, srcFrameAt, cloneClip, layTrack, trackItems, projectDoc, inGroups, isComp, compOpen, sepLoad, srcTags, addTags, removeTag, srcFilter, clearSrcFilter, visibleSources, pickedSources, setSrcWide, placeInk, placeSounds, holdAround, setMovAlpha, volAt, addVolKey, deleteVolKey, clearVolKeys, fadeVol, anno, openPersonMask, closePersonMask, usePersonMask, shownTime, setLoop, get loop() { return loopOn; }, setCacheMode, pcache, cacheSig, buildCache, dropCache, mem, memStore, setMemShow, setOvPos, releaseCaches, bg, detectAudio, scrubBitmap, get clips() { return clips; }, get bin() { return bin; }, get activeTid() { return activeTid; }, get aclips() { return aclips; }, sepClip, unsepGroup, splitAclip, removeAclip, addVideoTrack, removeVideoTrack, addAudioTrack, removeAudioTrack, get atracks() { return atracks; }, moveAclip, selectAclip, sepMedia, sepOpt, sepLive, sepMixInto, sepInOutput, cmdCut, programJob, placeSource, removeSource, addSourceFrom, addStills, STILL_SEC, STILL_MANY, cmdAddGap, GAP_SEC, slideClip, addPastedImages, pastedFiles, buildOtio, openOtioDialog, saveOtio, otioToDoc, autoPlaceOn, sourceUses, seekSource, loadProject, get pieces() { buildPieces(); return pieces; }, get totalDur() { buildPieces(); return totalDur; }, state, settings, guides, addFiles, buildFfmpeg, setMode, play, stop, seekProgram, addKey, selectClip, refreshAll, commit, clipSegments, setSegSpeed, tfAt, setTfTool, moveClip, tracks, get stackOrder() { return stackOrder; }, placeReference, renderFrame, clipOutDuration, refDefaultDuration, saveBlobAs, closeLayoutCamera, openLayoutCamera, closeImageEditor, openImageEditor, openSubtitleEditor, closeSubtitleEditor, addSubtitledVideo, chooseSaveTarget, saveToTarget, explainDesktopError, currentFrameText, tfGizmoGeom, tfGizmoHit, tfTool, cmdKey, cmdAddTfKey, SPEED_KEYS, setFitView, applyUiMode, setSingleAudio, get singleAudio() { return singleAudio; }, srcBounds, nearestBound, clipOutFrames, cmdSetIn, cmdSetOut, cmdAddKey, setActiveTrack, setMaskTool, playEnd, buildFfmpegFull, splitFilterLines, get lastFf() { return lastFf; }, batScript: () => batScript(), shScript: () => shScript(), pickMime, sniffCodecs, qtNote, splitPlan, cmdSplit, duplicateClip, toggleReverse, srcTimeInPiece, revSource, get texts() { return texts; }, textTool, addText, removeText, selectText, setTextTool, drawTexts, textLayout, textTime, voice, voiceStart, voiceFinish, voiceStop, programJob, textsAsCues, receiveSubtitles, get subCtx() { return subCtx; }, get say() { return { opt: sayOpt, bufs: sayBufs, live: sayLive, count: sayCount(), inOutput: sayInOutput(), duckK: sayDuckK }; }, sayPut, sayMixInto, sayPreview, sayRemove, sayTick, get tlActs() { return tlActsId; }, openTlActs, closeTlActs, saveMemImage, openSavedFolder, copyImgDirPath, setTlZoom, tlZoomMax, get tlZoom() { return tlZoom.z; }, setMc3dLink, mc3dLinkFrame, get mc3dLink() { return mc3dLink; }, setImgDirPath, cleanDirPath, get imgDirPath() { return imgDirPath; }, get lastPngSave() { return lastPngSave; }, project, saveProject, openProjectFile, openProjectPick, projectDoc, get opening() { return opening; }, get undoDepth() { return undoStack.length; }, dropBetween, dropFeed, dropNote, dropDetail, DROP_OK, STALL_MS, get drop() { return { frames: drop.frames, stalls: drop.stalls, maxStall: drop.maxStall, fed: drop.fed, events: drop.events, at: drop.at.map((a) => ({ ...a, who: a.who ? a.who.map((w) => ({ ...w })) : undefined })), mode: drop.mode, total: { ...dropTotal } }; } };

  // 対応していないブラウザには、使えない機能があることを最初に知らせる（閉じたら次からは出さない）
  (function checkBrowser() {
    const missing = [];
    if (!(window.ClipJoinerOffline && window.ClipJoinerOffline.supported())) missing.push('通常レンダリング');
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) missing.push('チェック動画の録画');
    if (!missing.length) return;
    try { if (localStorage.getItem('checkEditor.browserNote') === '1') return; } catch { /* 覚えられない環境 */ }
    $('#browserNoteText').textContent = `このブラウザでは ${missing.join('・')} が使えません。すべての機能を使うには、パソコンの Chrome または Edge（最新版）で開いてください。`;
    $('#browserNote').hidden = false;
    $('#browserNoteClose').addEventListener('click', () => {
      $('#browserNote').hidden = true;
      try { localStorage.setItem('checkEditor.browserNote', '1'); } catch { /* 覚えられない環境 */ }
    });
  })();

  // 起動
  syncSettingsUI();
  applyOutputSize();
  refreshAll();
  requestAnimationFrame(loop);
})();
