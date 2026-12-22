/* 人物マスク（試作）：クリックした人物を、動画のフレームをまたいで追いかけるワーカー
 *
 *  AI モデル：EdgeTAM（Meta。Apache-2.0）の動画追跡版を ONNX にしたもの。ONNX Runtime Web（MIT）で、このブラウザの中だけで動かす
 *  ・モデルは Hugging Face から（初回だけ。以後はブラウザのキャッシュ）。版を固定し、中身が変わっていないことを SHA-256 で確かめてから使う
 *  ・実行：WebGPU。使えなければ WebAssembly（CPU。とても遅い）
 *  ・絵は外へ送らない
 *
 *  しくみ（元の実装：transformers の EdgeTamVideoModel と同じ手順）
 *    1. vision_encoder    フレーム → 特徴
 *    2. memory_attention  いまの特徴に、「これまでのフレームの記憶」を混ぜる（クリックしたフレーム全部 ＋ 直前の 6 フレーム ＋ 目印 16 個）
 *    3. mask_decoder      特徴（とクリック）→ マスク 4 案と、その自信・映っているかの点数・目印
 *    4. memory_encoder    できたマスクを、次のフレームのための記憶にする
 *    記憶の出し入れ（どのフレームの記憶を使うか）はモデルに入っていないので、このファイルで行う
 *
 *  メッセージ（すべて { id, type, … } を受け取り、{ id, ok, … } か { id, error } を返す。途中経過は { type: 'progress', … }）
 *    init     { cpu }                                   モデルの準備 → { device, gpu }
 *    reset    { frames }                                新しい動画（フレーム数）
 *    segment  { frame, obj, points, bitmap }            クリックからマスク。points: [{ x, y, l }]（0〜1。l: 1=追加 0=除外 2・3=囲みの左上・右下）
 *    step     { frame, objs, reverse, bitmap }          追跡で 1 フレーム進める
 *    forget   { objs }                                  追跡の結果だけを忘れる（クリックは残す）
 *    drop     { obj }                                   対象を消す
 *  マスクは 256×256（フレーム全体を正方形に引き伸ばした座標）。値は「らしさ」を 0〜255 にしたもの（128 が境目。1 目盛り = 1/8）
 */
const ORT_VER = '1.31.1';
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VER}/dist/`;
const HF = 'https://huggingface.co/clickup/edgetam-video-onnx/resolve/f469adda8846e60f50e030c6860667d38464bbc8/';
const FILES = {
  vision_encoder: ['vision_encoder.onnx', 19826101, '57fe1a2b3d500813fe4987c4209b856920f187ab0b7723d81586b607ea2cffc1'],
  mask_decoder: ['mask_decoder_tokens.onnx', 21940882, '9fb0ecbc5d2183a3b4397dfa6de26fc4902136cc260ad15fe62016de1eb259f7'],
  memory_attention: ['memory_attention.onnx', 20914958, '6477d775639905945949508c08a2c652d01e5933c0eb00a02225ae5f6aa1602c'],
  memory_encoder: ['memory_encoder.onnx', 6692568, '035b30f8fb1f7c99211ada6eb9d72f0819de819ef94310b14e8147dc97f120ec'],
  tensors: ['memory_tensors.bin', 2816, 'efe0bcea55e29be06f2bf6d357ac47aecf844c84172405ac24d7b04d6a67d838'],
};
const CACHE = 'motioncheck-roto-1';

const IN = 1024;      // モデルに入れる絵の大きさ
const LOW = 256;      // マスクの大きさ
const HW = 64 * 64;   // 特徴のマス目
const DIM = 256, MEM = 64;
const NMEM = 7;       // 記憶の段数（クリックしたフレーム ＋ 直前の 6 フレーム）
const NPTR = 16;      // 目印を使うフレーム数
const STABLE_DELTA = 0.05, STABLE_MIN = 0.98; // 1 案目のマスクが不安定なときは、ほかの案に替える（元の設定のまま）

let ort = null, S = null, device = '', gpuText = '';
let temporal = null, noMem = null; // 記憶の時間の目印（7×64）、「記憶なし」の目印（256）
let total = 0;                     // 動画のフレーム数
const objs = new Map();            // 対象の番号 → { cond, non, tracked }
let feats = new Map();             // フレーム → 特徴（クリックし直したときに使い回す。新しいものから少しだけ）
let pos2 = null, memPos = null;    // 位置の目印（どのフレームでも同じ）
const FEAT_KEEP = 3;

const now = () => performance.now();
const progress = (o) => postMessage({ type: 'progress', ...o });

// ---------------------------------------------------------------- 準備
async function sha256(buf) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}
async function fetchFile([name, size, hash], onBytes) {
  const url = HF + name;
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* キャッシュが使えない場所でも動かす */ }
  if (cache) {
    const hit = await cache.match(url).catch(() => null);
    if (hit) {
      const buf = await hit.arrayBuffer();
      if (buf.byteLength === size && await sha256(buf) === hash) { onBytes(size); return buf; }
      await cache.delete(url).catch(() => {});
    }
  }
  // Hugging Face は workers.dev からのリファラーを断るので、送らない（subtitle-worker.js と同じ）
  const res = await fetch(url, { referrerPolicy: 'no-referrer' });
  if (!res.ok) throw new Error(`AI モデルをダウンロードできません（${name}：${res.status}）`);
  const out = new Uint8Array(size);
  let n = 0;
  const rd = res.body.getReader();
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    if (n + value.length > size) throw new Error(`AI モデルの大きさが違います（${name}）`);
    out.set(value, n); n += value.length; onBytes(value.length);
  }
  if (n !== size || await sha256(out.buffer) !== hash) throw new Error(`AI モデルの中身が、確かめたものと違います（${name}）。もう一度お試しください`);
  if (cache) await cache.put(url, new Response(out)).catch(() => {}); // 空きがなくても続ける
  return out.buffer;
}

async function init({ cpu }) {
  if (S) return { device, gpu: gpuText };
  let adapter = null;
  if (!cpu && self.navigator && navigator.gpu) adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  const gpu = !!adapter;
  if (adapter && adapter.info) gpuText = [adapter.info.vendor, adapter.info.architecture, adapter.info.description].filter(Boolean).join(' ');

  const sum = Object.values(FILES).reduce((a, f) => a + f[1], 0);
  let got = 0;
  const bytes = (n) => { got += n; progress({ stage: 'download', done: got, total: sum }); };
  const names = Object.keys(FILES);
  const [bufs, mod] = await Promise.all([
    Promise.all(names.map((k) => fetchFile(FILES[k], bytes))),
    import(ORT_BASE + (gpu ? 'ort.webgpu.bundle.min.mjs' : 'ort.wasm.bundle.min.mjs')),
  ]);
  ort = mod.default && mod.default.InferenceSession ? mod.default : mod;
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.logLevel = 'error';
  if (!self.crossOriginIsolated) ort.env.wasm.numThreads = 1;

  progress({ stage: 'compile', done: 0, total: 4 });
  const buf = Object.fromEntries(names.map((k, i) => [k, bufs[i]]));
  const t = new Float32Array(buf.tensors);
  temporal = t.subarray(0, NMEM * MEM);
  noMem = t.subarray(NMEM * MEM);
  const ses = {};
  let n = 0;
  for (const k of names) {
    if (k === 'tensors') continue;
    const opt = { executionProviders: [gpu ? 'webgpu' : 'wasm'], graphOptimizationLevel: 'all' };
    // 大きい特徴は GPU に置いたまま、次のモデルへ渡す
    if (gpu && k === 'vision_encoder') opt.preferredOutputLocation = { feats0: 'gpu-buffer', feats1: 'gpu-buffer', feats2: 'cpu', pos2: 'cpu' };
    ses[k] = await ort.InferenceSession.create(buf[k], opt);
    progress({ stage: 'compile', done: ++n, total: 4 });
  }
  S = ses;
  device = gpu ? 'webgpu' : 'wasm';
  return { device, gpu: gpuText };
}

// ---------------------------------------------------------------- 1. フレーム → 特徴
let cv = null, cg = null;
function toPixels(bitmap) {
  if (!cv) { cv = new OffscreenCanvas(IN, IN); cg = cv.getContext('2d', { willReadFrequently: true }); }
  // 縮めるときはなめらかに、広げるときは単純な補間で（元の実装の前処理に近い）
  cg.imageSmoothingQuality = bitmap.width > IN || bitmap.height > IN ? 'high' : 'low';
  cg.drawImage(bitmap, 0, 0, IN, IN); // 縦横比は変えて、正方形いっぱいに（モデルの決まり）
  const d = cg.getImageData(0, 0, IN, IN).data;
  const N = IN * IN, out = new Float32Array(3 * N);
  const m = [0.485, 0.456, 0.406], s = [0.229, 0.224, 0.225];
  for (let c = 0; c < 3; c++) {
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) lut[i] = (i / 255 - m[c]) / s[c];
    for (let i = 0, j = c, o = c * N; i < N; i++, j += 4) out[o + i] = lut[d[j]];
  }
  return out;
}
function dropFeat(f) { for (const k of ['feats0', 'feats1']) { try { f[k].dispose(); } catch { /* 解放済み */ } } }
async function encode(frame, bitmap) {
  const hit = feats.get(frame);
  if (hit) { feats.delete(frame); feats.set(frame, hit); return hit; }
  if (!bitmap) throw new Error('フレームの絵がありません');
  const want = ['feats0', 'feats1', 'feats2'];
  if (!pos2) want.push('pos2');
  const r = await S.vision_encoder.run({ pixel_values: new ort.Tensor('float32', toPixels(bitmap), [1, 3, IN, IN]) }, want);
  if (!pos2) pos2 = new ort.Tensor('float32', toSeq(r.pos2.data), [HW, 1, DIM]);
  const f = { feats0: r.feats0, feats1: r.feats1, feats2: r.feats2 };
  feats.set(frame, f);
  while (feats.size > FEAT_KEEP) { const k = feats.keys().next().value; dropFeat(feats.get(k)); feats.delete(k); }
  return f;
}
// 並べ替え：[256, 64, 64] → [4096, 256] と、その逆
function toSeq(a) { const o = new Float32Array(HW * DIM); for (let c = 0; c < DIM; c++) for (let i = 0, p = c * HW; i < HW; i++) o[i * DIM + c] = a[p + i]; return o; }
function toMap(a) { const o = new Float32Array(HW * DIM); for (let i = 0; i < HW; i++) for (let c = 0, p = i * DIM; c < DIM; c++) o[c * HW + i] = a[p + c]; return o; }

// ---------------------------------------------------------------- 2. 記憶を混ぜる
function withoutMemory(f) {
  const a = f.feats2.data, o = new Float32Array(a.length);
  for (let c = 0; c < DIM; c++) for (let i = 0, p = c * HW, v = noMem[c]; i < HW; i++) o[p + i] = a[p + i] + v;
  return new ort.Tensor('float32', o, [1, DIM, 64, 64]);
}
async function withMemory(f, ob, frame, reverse) {
  const dir = reverse ? -1 : 1;
  const blocks = []; // [記憶, 時間の目印の段]
  for (const [k, e] of ob.cond) if (k !== frame) blocks.push([e, NMEM - 1]);
  for (let d = NMEM - 1; d > 0; d--) { const e = ob.non.get(frame - d * dir); if (e) blocks.push([e, d - 1]); }
  const ptrs = [];
  for (const [k, e] of ob.cond) if (k !== frame && (reverse ? k >= frame : k <= frame)) ptrs.push(e.ptr);
  for (let d = 1; d < Math.min(total, NPTR); d++) { const e = ob.non.get(frame - d * dir); if (e) ptrs.push(e.ptr); }
  if (!blocks.length || !ptrs.length) return null;

  const L = memPos.length; // 1 フレームぶん（512 × 64）
  const mem = new Float32Array(blocks.length * L), mp = new Float32Array(mem.length);
  blocks.forEach(([e, row], b) => {
    mem.set(e.mem, b * L);
    const t = temporal.subarray(row * MEM, (row + 1) * MEM);
    for (let i = 0, o = b * L; i < L; i++) mp[o + i] = memPos[i] + t[i % MEM];
  });
  const pm = new Float32Array(ptrs.length * DIM);
  ptrs.forEach((p, i) => pm.set(p, i * DIM));
  const sl = mem.length / MEM, pl = pm.length / MEM;
  const r = await S.memory_attention.run({
    current_vision_features: new ort.Tensor('float32', toSeq(f.feats2.data), [HW, 1, DIM]),
    current_vision_position_embeddings: pos2,
    spatial_memory: new ort.Tensor('float32', mem, [sl, 1, MEM]),
    spatial_memory_position_embeddings: new ort.Tensor('float32', mp, [sl, 1, MEM]),
    pointer_memory: new ort.Tensor('float32', pm, [pl, 1, MEM]),
    pointer_memory_position_embeddings: new ort.Tensor('float32', new Float32Array(pm.length), [pl, 1, MEM]),
  });
  return new ort.Tensor('float32', toMap(r.conditioned_features.data), [1, DIM, 64, 64]);
}

// ---------------------------------------------------------------- 3. マスクを出す
async function decode(f, cond, points) {
  const n = points ? points.length : 1;
  const xy = new Float32Array(n * 2), lb = new Int32Array(n).fill(-1);
  if (points) points.forEach((p, i) => { xy[i * 2] = p.x * IN; xy[i * 2 + 1] = p.y * IN; lb[i] = p.l; });
  const r = await S.mask_decoder.run({
    feats0: f.feats0, feats1: f.feats1, feats2: cond,
    input_points: new ort.Tensor('float32', xy, [1, 1, n, 2]),
    input_labels: new ort.Tensor('int32', lb, [1, 1, n]),
  });
  const M = LOW * LOW, all = r.masks.data, iou = r.iou_scores.data;
  const at = (k) => all.subarray(k * M, (k + 1) * M);
  let best = 1;
  for (let k = 2; k < 4; k++) if (iou[k] > iou[best]) best = k;
  let mask = best, ptr = best;
  // 指示が 2 点以上（囲みも 2 点）なら、1 案目を使う。それが不安定なときだけ、ほかの案に替える（目印は 1 案目のまま）
  if (points && n > 1) {
    const a = at(0);
    let hi = 0, lo = 0;
    for (let i = 0; i < M; i++) { if (a[i] > STABLE_DELTA) hi++; if (a[i] > -STABLE_DELTA) lo++; }
    ptr = 0;
    if (!lo || hi / lo >= STABLE_MIN) mask = 0;
  }
  return {
    logits: Float32Array.from(at(mask)), iou: iou[mask], score: r.object_score_logits.data[0],
    ptr: Float32Array.from(r.object_pointers.data.subarray(ptr * DIM, (ptr + 1) * DIM)),
  };
}

// ---------------------------------------------------------------- 4. 次のフレームのための記憶
// 256 → 1024 に引き伸ばす（PyTorch の bilinear・align_corners=false と同じ）
const UP = (() => {
  const i0 = new Int32Array(IN), i1 = new Int32Array(IN), w = new Float32Array(IN);
  for (let i = 0; i < IN; i++) {
    const s = Math.max(0, (i + 0.5) * (LOW / IN) - 0.5);
    i0[i] = Math.floor(s); i1[i] = Math.min(LOW - 1, i0[i] + 1); w[i] = s - i0[i];
  }
  return { i0, i1, w };
})();
function upscale(a) {
  const { i0, i1, w } = UP, rows = new Float32Array(LOW * IN), o = new Float32Array(IN * IN);
  for (let y = 0; y < LOW; y++) for (let x = 0, p = y * LOW, q = y * IN; x < IN; x++) { const v = a[p + i0[x]]; rows[q + x] = v + (a[p + i1[x]] - v) * w[x]; }
  for (let y = 0; y < IN; y++) for (let x = 0, p = i0[y] * IN, q = i1[y] * IN, t = w[y], z = y * IN; x < IN; x++) { const v = rows[p + x]; o[z + x] = v + (rows[q + x] - v) * t; }
  return o;
}
async function remember(f, logits, clicked) {
  const r = await S.memory_encoder.run({
    vision_features: f.feats2,
    pred_masks_high_res: new ort.Tensor('float32', upscale(logits), [1, 1, IN, IN]),
    is_mask_from_pts: new ort.Tensor('bool', Uint8Array.of(clicked ? 1 : 0), [1]),
  });
  if (!memPos) memPos = Float32Array.from(r.memory_pos_enc.data);
  return Float32Array.from(r.memory_tokens.data);
}

function pack(d) {
  const o = new Uint8Array(LOW * LOW);
  for (let i = 0; i < o.length; i++) { const v = Math.round(d.logits[i] * 8) + 128; o[i] = v < 0 ? 0 : v > 255 ? 255 : v; }
  // 境目（0）をまたいで丸めない：ごく小さい正の値は 129 側へ、負の値は 128 以下へ
  for (let i = 0; i < o.length; i++) if (d.logits[i] > 0 && o[i] < 129) o[i] = 129;
  return o;
}
const result = (obj, d) => ({ obj, mask: pack(d), iou: d.iou, seen: d.score > 0 });
const getObj = (k) => { let o = objs.get(k); if (!o) objs.set(k, o = { cond: new Map(), non: new Map(), tracked: new Map() }); return o; };

async function track(f, ob, frame, reverse, ms) {
  let t = now();
  const c = await withMemory(f, ob, frame, reverse);
  if (!c) return null;
  ms.attend += now() - t; t = now();
  const d = await decode(f, c, null);
  ms.decode += now() - t; t = now();
  const mem = await remember(f, d.logits, false);
  ms.remember += now() - t;
  ob.non.set(frame, { mem, ptr: d.ptr });
  ob.tracked.set(frame, reverse);
  return d;
}

const api = {
  init,
  async reset({ frames }) {
    total = frames; objs.clear();
    for (const f of feats.values()) dropFeat(f);
    feats = new Map();
    return {};
  },
  async segment({ frame, obj, points, bitmap }) {
    const f = await encode(frame, bitmap), ob = getObj(obj);
    const ms = { attend: 0, decode: 0, remember: 0 };
    if (!points.length) { // クリックを全部取り消した：追跡したことがあれば、追跡の結果に戻す
      ob.cond.delete(frame);
      const d = ob.tracked.has(frame) ? await track(f, ob, frame, ob.tracked.get(frame), ms) : null;
      if (!d) { ob.non.delete(frame); ob.tracked.delete(frame); }
      return { result: d ? result(obj, d) : null };
    }
    // 追跡したことがあるフレームは、記憶も使って直す。初めてのフレームは、クリックだけから作る
    const c = (ob.tracked.has(frame) && await withMemory(f, ob, frame, ob.tracked.get(frame))) || withoutMemory(f);
    const d = await decode(f, c, points);
    ob.cond.set(frame, { mem: await remember(f, d.logits, true), ptr: d.ptr });
    ob.non.delete(frame);
    return { result: result(obj, d) };
  },
  async step({ frame, objs: list, reverse, bitmap }) {
    const ms = { encode: 0, attend: 0, decode: 0, remember: 0 };
    const todo = list.filter((k) => objs.has(k) && !objs.get(k).cond.has(frame));
    if (!todo.length) return { results: [], ms };
    const t = now();
    const f = await encode(frame, bitmap);
    ms.encode = now() - t;
    const results = [];
    for (const k of todo) { const d = await track(f, objs.get(k), frame, reverse, ms); if (d) results.push(result(k, d)); }
    return { results, ms };
  },
  async forget({ objs: list }) { for (const k of list) { const o = objs.get(k); if (o) { o.non.clear(); o.tracked.clear(); } } return {}; },
  async drop({ obj }) { objs.delete(obj); return {}; },
};

// 1 つずつ順番に（同じモデルを同時に動かさない）
let queue = Promise.resolve();
onmessage = (e) => {
  const m = e.data;
  queue = queue.then(async () => {
    try {
      const r = await api[m.type](m);
      const tr = [];
      for (const x of r.results || (r.result ? [r.result] : [])) tr.push(x.mask.buffer);
      postMessage({ id: m.id, ok: true, ...r }, tr);
    } catch (err) {
      postMessage({ id: m.id, error: String((err && err.message) || err) });
    } finally {
      if (m.bitmap && m.bitmap.close) m.bitmap.close();
    }
  });
};
