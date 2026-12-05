/* 字幕エディタ：音声認識（Whisper）をブラウザ内で動かすワーカー
 *
 *  transformers.js（Apache-2.0）で Whisper を実行する。版を固定して jsDelivr から読み込む
 *  （同梱しない：圧縮したファイルの中のクラス名が GitHub の秘密情報の検出に誤って引っかかるため。
 *   音声認識はモデルのダウンロードでどのみち接続が要るので、使い勝手は変わらない）
 *  ・モデル：Hugging Face の onnx-community/whisper-*（初回だけダウンロードし、ブラウザのキャッシュに残る）
 *  ・実行：WebGPU が使えれば WebGPU、なければ WebAssembly（CPU）
 *  ・音声はこのワーカーの中だけで処理し、外には送らない
 *
 *  受け取るメッセージ
 *    { type: 'run', id, audio: Float32Array（16kHz モノラル）, model, language, offset }
 *    { type: 'cancel', id }
 *  返すメッセージ
 *    { type: 'status', id, text }                         … 準備の様子
 *    { type: 'download', id, loaded, total }               … モデルのダウンロード
 *    { type: 'segments', id, segments: [{ start, end, text }], done（秒）, total（秒） } … 認識できた分から順に
 *    { type: 'done', id, device } / { type: 'error', id, message }
 */
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

env.allowLocalModels = false; // モデルは Hugging Face から（初回のみ。以後はブラウザのキャッシュ）
env.useBrowserCache = true;
// Hugging Face は、Referer が workers.dev（公開サイト）のリクエストにエラー（404・CORS の許可なし）を返すため、
// モデルの取得ではリファラーを送らない（ブラウザには "Failed to fetch" とだけ出る）
const baseFetch = env.fetch || ((u, o) => fetch(u, o));
env.fetch = (url, opts = {}) => baseFetch(url, { ...opts, referrerPolicy: 'no-referrer' });

const SR = 16000;
const WIN = 30; // Whisper が一度に聞ける長さ（秒）

// モデルごとの読み込み方（ファイルの精度）
//   WebGPU：エンコーダは fp16（使えなければ fp32）、デコーダは 4bit
//   WebAssembly：8bit（large-v3-turbo は大きいので 4bit）
function dtypeFor(model, device, f16) {
  if (/large/.test(model)) return { encoder_model: 'q4', decoder_model_merged: 'q4' };
  if (device === 'webgpu') return { encoder_model: f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' };
  return { encoder_model: 'q8', decoder_model_merged: 'q8' };
}

async function gpuInfo() {
  try {
    if (!self.navigator || !navigator.gpu) return null;
    const a = await navigator.gpu.requestAdapter();
    if (!a) return null;
    return { f16: a.features.has('shader-f16') };
  } catch { return null; }
}

let cur = null; // { key, asr, device }
let noGpu = false; // GPU で一度失敗したら、以後は CPU で
const cancelled = new Set();

async function load(id, model) {
  const repo = 'onnx-community/' + model;
  if (cur && cur.key === repo) return cur;
  if (cur && cur.asr && cur.asr.dispose) { try { await cur.asr.dispose(); } catch { /* 解放できなくてもよい */ } }
  cur = null;
  // ダウンロードの進み具合（ファイルごとの合計）
  const files = new Map();
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.file) {
      files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
      let loaded = 0, total = 0;
      for (const f of files.values()) { loaded += f.loaded; total += f.total; }
      postMessage({ type: 'download', id, loaded, total });
    } else if (p.status === 'initiate' && p.file) {
      postMessage({ type: 'status', id, text: `モデルを準備中…（${p.file}）` });
    }
  };
  const gpu = noGpu ? null : await gpuInfo();
  const tries = gpu ? ['webgpu', 'wasm'] : ['wasm'];
  let lastErr = null;
  for (const device of tries) {
    try {
      postMessage({ type: 'status', id, text: device === 'webgpu' ? 'モデルを準備中…（GPU で実行）' : 'モデルを準備中…（CPU で実行）' });
      const asr = await pipeline('automatic-speech-recognition', repo, {
        device, dtype: dtypeFor(model, device, gpu && gpu.f16), progress_callback,
      });
      cur = { key: repo, asr, device };
      return cur;
    } catch (e) {
      console.warn(`[subtitle-worker] ${device} で読み込めませんでした`, e);
      lastErr = e;
    }
  }
  throw lastErr || new Error('モデルを読み込めませんでした');
}

// 声のありそうな所（無音の区間で Whisper が文を作ってしまうのを防ぐ）
//   0.1 秒ごとの音の大きさ（RMS）を出し、静かな所の大きさをもとに「声あり」の境目を決める
function voiceMap(a) {
  const hop = SR / 10;
  const n = Math.ceil(a.length / hop);
  const rms = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const s0 = i * hop, s1 = Math.min(a.length, s0 + hop);
    for (let j = s0; j < s1; j++) s += a[j] * a[j];
    rms[i] = Math.sqrt(s / Math.max(1, s1 - s0));
  }
  const sorted = Float32Array.from(rms).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)] || 0;
  const th = Math.max(0.006, floor * 3);
  const on = new Uint8Array(n);
  for (let i = 0; i < n; i++) on[i] = rms[i] > th ? 1 : 0;
  return { on, hop: 0.1 };
}
const voicedRatio = (vm, t0, t1) => {
  const i0 = Math.max(0, Math.floor(t0 / vm.hop)), i1 = Math.min(vm.on.length, Math.ceil(t1 / vm.hop));
  if (i1 <= i0) return 0;
  let c = 0;
  for (let i = i0; i < i1; i++) c += vm.on[i];
  return c / (i1 - i0);
};
// t 以降で、最初に声のある時刻（なければ -1）
const nextVoice = (vm, t) => {
  for (let i = Math.max(0, Math.floor(t / vm.hop)); i < vm.on.length; i++) if (vm.on[i]) return i * vm.hop;
  return -1;
};

// 同じ言葉の繰り返し（Whisper の暴走）を短くする
function tidyText(s) {
  s = s.replace(/\s+/g, ' ').trim();
  // 同じ文字列が 4 回以上続いたら 1 回に
  s = s.replace(/(.{1,12}?)\1{3,}/gu, '$1');
  return s;
}

async function run(m) {
  const { id, audio, language } = m;
  const offset = m.offset || 0;
  let { asr, device } = await load(id, m.model);
  if (cancelled.has(id)) throw Object.assign(new Error('中止しました'), { name: 'AbortError' });
  const total = audio.length / SR;
  const vm = voiceMap(audio);
  const opts = { return_timestamps: true, task: 'transcribe' };
  if (language && language !== 'auto') opts.language = language;
  postMessage({ type: 'status', id, text: '音声を聞き取っています…' });
  let t = 0;
  let lastText = '';
  while (t < total - 0.2) {
    if (cancelled.has(id)) throw Object.assign(new Error('中止しました'), { name: 'AbortError' });
    // 声のない所は飛ばす
    const v = nextVoice(vm, t);
    if (v < 0) break;
    if (v > t + 1) t = Math.max(t, v - 0.3);
    const t1 = Math.min(total, t + WIN);
    const chunk = audio.subarray(Math.round(t * SR), Math.round(t1 * SR));
    let out;
    try { out = await asr(chunk, opts); }
    catch (e) {
      // GPU で読み込めても、聞き取りの途中で失敗することがある → CPU で読み込み直して続ける
      if (device !== 'webgpu') throw e;
      console.warn('[subtitle-worker] GPU で失敗したので CPU で続けます', e);
      noGpu = true;
      cur = null;
      ({ asr, device } = await load(id, m.model));
      out = await asr(chunk, opts);
    }
    const raw = (out && out.chunks) || [];
    const segs = [];
    for (const c of raw) {
      const [a, b] = c.timestamp || [];
      if (a == null) continue;
      segs.push({ start: t + a, end: b == null ? null : t + b, text: c.text || '' });
    }
    // 最後の区間が窓の端で切れていそうなら、そこから次の窓を始める（OpenAI の逐次処理と同じ考え方）
    let next = t1;
    if (t1 < total - 0.2 && segs.length >= 2) {
      const last = segs[segs.length - 1];
      if (last.end == null || last.end > t1 - 1.0) {
        segs.pop();
        next = Math.max(t + 1, last.start);
      } else next = Math.max(t + 1, last.end);
    } else if (t1 < total - 0.2 && segs.length === 1 && segs[0].end != null && segs[0].end < t1 - 1.0) {
      next = Math.max(t + 1, segs[0].end);
    }
    const keep = [];
    for (const s of segs) {
      if (s.end == null) s.end = Math.min(t1, s.start + 5);
      if (s.end <= s.start) s.end = s.start + 0.5;
      const text = tidyText(s.text);
      if (!text) continue;
      if (voicedRatio(vm, s.start, s.end) < 0.08) continue; // ほぼ無音（作り話の可能性が高い）
      if (text === lastText && s.end - s.start < 3) continue; // 同じ文のくり返し
      lastText = text;
      keep.push({ start: s.start + offset, end: s.end + offset, text });
    }
    t = next;
    postMessage({ type: 'segments', id, segments: keep, done: Math.min(t, total), total });
  }
  postMessage({ type: 'done', id, device });
}

self.onmessage = async (e) => {
  const m = e.data || {};
  if (m.type === 'cancel') { cancelled.add(m.id); return; }
  if (m.type === 'run') {
    try { await run(m); }
    catch (err) {
      console.error(err);
      let message = (err && err.message) || String(err);
      if (/Failed to fetch|NetworkError|Load failed|network error/i.test(message)) {
        message = 'AI のモデルをダウンロードできませんでした。インターネットにつながっているか、会社などのネットワークで huggingface.co が止められていないかを確かめてください。（' + message + '）';
      }
      postMessage({ type: 'error', id: m.id, name: err && err.name, message });
    } finally { cancelled.delete(m.id); }
  }
};
postMessage({ type: 'ready' });
