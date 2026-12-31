// 画像編集の「生成塗りつぶし」のうち、「このブラウザの中（消すだけ）」の計算。絵は、どこにも送らない
//   LaMa（models/LICENSE-lama.txt）を、onnxruntime-web（vendor/ort/）で動かす。計算の間も画面が止まらないように、ワーカーで動かす
//   受け取る：{ px：RGBA, mask：RGBA（赤が 255 の所を消す）, w, h }
//   返す：途中 { step：進み具合の言葉 }、終わり { px：消した所だけを描き直した絵 }、失敗 { error }
'use strict';
importScripts('vendor/ort/ort.wasm.min.js');
const PARTS = ['models/lama-int4-int8.part0.bin', 'models/lama-int4-int8.part1.bin'], BYTES = 36931151; // 1 ファイル 25MB までの配信先に置くため、2 つに分けてある
const N = 512;          // このモデルが受け付ける大きさ
const CELL = 256;       // 細い線や点々を、小分けにして直すときの、ます目の大きさ
const RING = 3;         // 消す所を広げて作り、この幅の輪で、AI の絵と元の絵の色の差を測る
const say = (step) => postMessage({ step });
let session = null;

async function load() {
  if (session) return;
  let cache = null; try { cache = await caches.open('checkeditor-models-v1'); } catch { /* 使えない環境では、毎回読み込む */ }
  const parts = []; let got = 0;
  for (const p of PARTS) {
    const url = new URL(p, location.href).href; let r = cache && await cache.match(url);
    if (!r) {
      r = await fetch(url); if (!r.ok) throw new Error(`AI モデルを読み込めませんでした（${r.status}）`);
      if (cache) await cache.put(url, r.clone()).catch(() => {});
    }
    const rd = r.body.getReader();
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; say(`AI モデルを読み込んでいます… ${Math.round(got / BYTES * 100)}%`); }
  }
  if (got !== BYTES) { if (cache) for (const p of PARTS) await cache.delete(new URL(p, location.href).href).catch(() => {}); throw new Error('AI モデルのデータが壊れています。もう一度お試しください'); }
  const buf = new Uint8Array(got); let o = 0; for (const p of parts) { buf.set(p, o); o += p.length; }
  say('AI モデルを準備しています（10 秒ほど）');
  ort.env.wasm.wasmPaths = new URL('vendor/ort/', location.href).href; ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  // disable_quant_qdq：小さくしてある重みを、読み込むときに元の形へ戻す（モデルの配布元の指定）
  session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', extra: { session: { disable_quant_qdq: '1' } } });
}

// 消す所を、いくつの枠に分けて直すか。まとまった物は 1 枠で。細い線や点々は、ます目ごとに（縮めずに済むので、ぼけない）
function split(hole, w, h) {
  const cells = new Map(), all = { x0: w, y0: h, x1: 0, y1: 0, n: 0 };
  const add = (c, x, y) => { c.x0 = Math.min(c.x0, x); c.y0 = Math.min(c.y0, y); c.x1 = Math.max(c.x1, x + 1); c.y1 = Math.max(c.y1, y + 1); c.n++; };
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (hole[i]) add(all, x, y);
  if (!all.n) return [];
  if (Math.max(all.x1 - all.x0, all.y1 - all.y0) <= CELL) return [all];
  for (let y = all.y0; y < all.y1; y++) for (let x = all.x0; x < all.x1; x++) if (hole[y * w + x]) {
    const k = Math.floor((y - all.y0) / CELL) * 1000 + Math.floor((x - all.x0) / CELL);
    if (!cells.has(k)) cells.set(k, { x0: w, y0: h, x1: 0, y1: 0, n: 0 }); add(cells.get(k), x, y);
  }
  const list = [...cells.values()];
  return list.length <= 16 && list.every((c) => c.n <= CELL * CELL * 0.35) ? list : [all];
}

// 絵の一部（x, y から s×s）を、512×512 で取り出す。絵より広い所は、鏡のように折り返して埋める
function cut(src, x, y, s) {
  const c = new OffscreenCanvas(N, N), g = c.getContext('2d', { willReadFrequently: true }), k = N / s;
  g.imageSmoothingQuality = 'high';
  for (let j = 0; j * src.height < y + s; j++) for (let i = 0; i * src.width < x + s; i++) {
    const fx = i % 2, fy = j % 2;
    g.setTransform(fx ? -k : k, 0, 0, fy ? -k : k, ((i + fx) * src.width - x) * k, ((j + fy) * src.height - y) * k); g.drawImage(src, 0, 0);
  }
  return g.getImageData(0, 0, N, N).data;
}

// マスクを r だけ広げる（四角く）
function grow(m, r) {
  const pass = (a, step, jump) => { const o = new Uint8Array(N * N); for (let l = 0; l < N; l++) { let far = -1e9; for (let i = 0; i < N + r; i++) { if (i < N && a[l * jump + i * step]) far = i; if (i >= r && i - far <= 2 * r) o[l * jump + (i - r) * step] = 1; } } return o; };
  return pass(pass(m, 1, N), N, 1);
}

// 輪で測った色の差 d（known の所だけ正しい）を、残りへ、なめらかに広げる（粗い絵から順に）
function spread(d, known, n) {
  const unknown = () => { for (let i = 0; i < n * n; i++) if (!known[i]) return true; return false; };
  if (n <= 4) { const t = [0, 0, 0]; let c = 0; for (let i = 0; i < n * n; i++) if (known[i]) { c++; for (let k = 0; k < 3; k++) t[k] += d[i * 3 + k]; } for (let i = 0; i < n * n; i++) if (!known[i]) for (let k = 0; k < 3; k++) d[i * 3 + k] = c ? t[k] / c : 0; return d; }
  if (!unknown()) return d;
  const h = n / 2, d2 = new Float32Array(h * h * 3), k2 = new Uint8Array(h * h), cnt = new Uint8Array(h * h);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; if (known[i]) { const j = (y >> 1) * h + (x >> 1); cnt[j]++; for (let k = 0; k < 3; k++) d2[j * 3 + k] += d[i * 3 + k]; } }
  for (let j = 0; j < h * h; j++) if (cnt[j]) { k2[j] = 1; for (let k = 0; k < 3; k++) d2[j * 3 + k] /= cnt[j]; }
  spread(d2, k2, h);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; if (!known[i]) { const j = (y >> 1) * h + (x >> 1); for (let k = 0; k < 3; k++) d[i * 3 + k] = d2[j * 3 + k]; } }
  for (let t = 0; t < 12; t++) {
    const s = d.slice();
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; if (known[i]) continue; const u = (y ? i - n : i) * 3, b = (y < n - 1 ? i + n : i) * 3, l = (x ? i - 1 : i) * 3, r = (x < n - 1 ? i + 1 : i) * 3; for (let k = 0; k < 3; k++) d[i * 3 + k] = (s[u + k] + s[b + k] + s[l + k] + s[r + k]) / 4; }
  }
  return d;
}

// 512×512 の絵の、hole の所を描き直す
async function fill(px, hole) {
  const n = N * N, big = grow(hole, RING), img = new Float32Array(n * 3), mask = new Float32Array(n);
  for (let i = 0; i < n; i++) { mask[i] = big[i]; for (let k = 0; k < 3; k++) img[k * n + i] = px[i * 4 + k] / 255; }
  const res = await session.run({ image: new ort.Tensor('float32', img, [1, 3, N, N]), mask: new ort.Tensor('float32', mask, [1, 1, N, N]) }), out = res.output.data;
  // 平らな塗りの上で、AI の絵が、うっすら違う色になるのを直す。線のある所の大きな差は、色ムラではないので、12 までにする
  const d = new Float32Array(n * 3), known = new Uint8Array(n); let any = false;
  for (let i = 0; i < n; i++) if (big[i] && !hole[i]) { known[i] = 1; any = true; for (let k = 0; k < 3; k++) d[i * 3 + k] = Math.max(-12, Math.min(12, px[i * 4 + k] - out[k * n + i])); }
  if (any) spread(d, known, N);
  const o = new Uint8ClampedArray(px);
  for (let i = 0; i < n; i++) if (big[i]) for (let k = 0; k < 3; k++) o[i * 4 + k] = out[k * n + i] + d[i * 3 + k];
  return o;
}

async function run({ px, mask, w, h }) {
  await load();
  const pic = new ImageData(new Uint8ClampedArray(px), w, h), m = new Uint8ClampedArray(mask), hole = new Uint8Array(w * h);
  for (let i = 0; i < hole.length; i++) hole[i] = m[i * 4] ? 1 : 0;
  const src = new OffscreenCanvas(w, h), sg = src.getContext('2d', { willReadFrequently: true }), hc = new OffscreenCanvas(w, h), hg = hc.getContext('2d', { willReadFrequently: true });
  const jobs = split(hole, w, h), show = new ImageData(w, h);
  sg.putImageData(pic, 0, 0);
  for (let j = 0; j < jobs.length; j++) {
    say(jobs.length > 1 ? `${j + 1} / ${jobs.length} か所め。1 か所に 10〜20 秒ほど` : '描いています。10〜20 秒ほど');
    const b = jobs[j], bw = b.x1 - b.x0, bh = b.y1 - b.y0, s = Math.max(N, Math.ceil(Math.max(bw, bh) * 1.6));
    const at = (c, len) => Math.max(0, Math.min(len - s, Math.round(c - s / 2))), x = at((b.x0 + b.x1) / 2, w), y = at((b.y0 + b.y1) / 2, h);
    for (let i = 0; i < hole.length; i++) show.data[i * 4 + 3] = hole[i] ? 255 : 0; // まだ直していない所は、全部、穴として見せる
    hg.putImageData(show, 0, 0);
    const a = cut(hc, x, y, s), small = new Uint8Array(N * N); for (let i = 0; i < small.length; i++) small[i] = a[i * 4 + 3] ? 1 : 0;
    const res = await fill(cut(src, x, y, s), small);
    // 元の大きさに戻して、この枠の、消す所だけに入れる
    const f = new OffscreenCanvas(N, N); f.getContext('2d').putImageData(new ImageData(res, N, N), 0, 0);
    const u = new OffscreenCanvas(bw, bh), ug = u.getContext('2d', { willReadFrequently: true }); ug.imageSmoothingQuality = 'high'; ug.drawImage(f, (x - b.x0), (y - b.y0), s, s);
    const q = ug.getImageData(0, 0, bw, bh).data;
    for (let yy = 0; yy < bh; yy++) for (let xx = 0; xx < bw; xx++) { const i = (b.y0 + yy) * w + b.x0 + xx; if (!hole[i]) continue; hole[i] = 0; for (let k = 0; k < 3; k++) pic.data[i * 4 + k] = q[(yy * bw + xx) * 4 + k]; }
    sg.putImageData(pic, 0, 0);
  }
  postMessage({ px: pic.data.buffer }, [pic.data.buffer]);
}
onmessage = (e) => run(e.data).catch((x) => { console.error(x); postMessage({ error: /memory|alloc/i.test(String(x && x.message)) ? 'メモリが足りませんでした。ほかのタブを閉じて、もう一度お試しください' : x instanceof TypeError ? 'AI モデルを読み込めませんでした。ネットワークを確認してください' : '作れませんでした：' + String((x && x.message) || x).slice(0, 200) }); });
