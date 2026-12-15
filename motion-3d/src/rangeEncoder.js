/**
 * 1 コマずつ描いた絵を、順にエンコードして MP4 にする（WebCodecs + mp4-muxer）。
 *
 * 録画（MediaRecorder）は実時間で取り込むので、描画が遅いとコマが抜けたり、速さがずれたりする。
 * こちらは、渡された絵を 1 枚ずつ、決まった時刻（番号 ÷ fps）で記録するので、
 * 枚数と速さが必ず合う（MotionCheck Video に送って、元の動画とフレームを合わせるために使う）。
 *
 * mp4-muxer は、MotionCheck Video と同じもの（リポジトリ直下の vendor/mp4-muxer.js）を、使うときに読み込む。
 * WebCodecs の無いブラウザ・読み込めないときは、openFrameEncoder() が null を返す（呼ぶ側で録画に切り替える）。
 */
const MUXER_URL = new URL('../../vendor/mp4-muxer.js', import.meta.url).href;
const US = 1e6;

let muxerLoading = null;
function loadMuxer() {
  if (window.Mp4Muxer) return Promise.resolve(true);
  if (!muxerLoading) {
    muxerLoading = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = MUXER_URL;
      s.onload = () => resolve(!!window.Mp4Muxer);
      s.onerror = () => { muxerLoading = null; s.remove(); resolve(false); };
      document.head.appendChild(s);
    });
  }
  return muxerLoading;
}

/** エンコーダーの設定を選ぶ（H.264 優先。無ければ VP9）。使えるものが無ければ null */
async function pickConfig(w, h, fps, bitrate) {
  const big = w * h > 1920 * 1088;
  // H.264 のレベル：4.0 は 25 Mbps まで。大きい絵・高いビットレートでは、レベルを上げる
  const avc = big ? ['avc1.640033'] : bitrate > 25e6 ? ['avc1.64002A', 'avc1.640033'] : ['avc1.640028', 'avc1.42E028'];
  const list = [
    ...avc.map((codec) => ({ mux: 'avc', codec, extra: { avc: { format: 'avc' } }, label: 'H.264' })),
    { mux: 'vp9', codec: big || bitrate > 25e6 ? 'vp09.00.51.08' : 'vp09.00.41.08', extra: {}, label: 'VP9' },
  ];
  for (const c of list) {
    const cfg = { codec: c.codec, width: w, height: h, bitrate, framerate: fps, ...c.extra };
    const r = await VideoEncoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
    if (r.supported) return { cfg, mux: c.mux, label: c.label };
  }
  return null;
}

/**
 * エンコーダーを開く。
 * @returns {Promise<null | { label, add(canvas, index): Promise<void>, finish(): Promise<Blob>, close(): void }>}
 *   add    … index 番目（0 から）の絵として、いまの canvas を記録する
 *   finish … 残りを書き出して、MP4 の Blob を返す
 *   close  … 途中でやめるとき・終わったあとの後始末（何度呼んでもよい）
 */
export async function openFrameEncoder(w, h, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  if (!(await loadMuxer())) return null;
  const sel = await pickConfig(w, h, fps, bitrate);
  if (!sel) return null;

  const { Mp4Muxer } = window;
  const muxer = new Mp4Muxer.Muxer({
    target: new Mp4Muxer.ArrayBufferTarget(),
    video: { codec: sel.mux, width: w, height: h, frameRate: Number.isInteger(fps) ? fps : undefined },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });
  let error = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => { try { muxer.addVideoChunk(chunk, meta); } catch (e) { error = error || e; } },
    error: (e) => { error = error || e; },
  });
  enc.configure(sel.cfg);
  const keyEvery = Math.max(1, Math.round(fps));       // 1 秒ごとにキーフレーム（スクラブしやすいように）
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  return {
    label: sel.label,
    async add(canvas, index) {
      if (error) throw error;
      const frame = new VideoFrame(canvas, { timestamp: Math.round((index * US) / fps), duration: Math.round(US / fps) });
      try {
        enc.encode(frame, { keyFrame: index % keyEvery === 0 });
      } finally {
        frame.close();
      }
      while (enc.encodeQueueSize > 4 && !error) await wait(1);
      if (error) throw error;
    },
    async finish() {
      await enc.flush();
      if (error) throw error;
      muxer.finalize();
      return new Blob([muxer.target.buffer], { type: 'video/mp4' });
    },
    close() {
      try { if (enc.state !== 'closed') enc.close(); } catch { /* 閉じ済み */ }
    },
  };
}
