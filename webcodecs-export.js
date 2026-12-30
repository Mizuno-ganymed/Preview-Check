/* フレーム落ちしない書き出し（WebCodecs）
 *
 * 再生しながら録画するのではなく、元動画のフレームを1枚ずつデコードし、
 * 出力の各フレームを組み立ててエンコードする。実時間に縛られないので、
 * パソコンが遅くてもフレーム落ちや尺のずれが起きない。
 *
 *  映像: MP4 / MOV は mp4box.js でサンプル表を読み、WebM / MKV は自前の簡易パーサで読む。
 *        VideoDecoder → OffscreenCanvas で合成 → VideoEncoder（H.264 優先、なければ VP9 / AV1）
 *        デコードできない形式は、video 要素で各フレームの位置へ正確にシークして取り込む（遅いが正確）。
 *  音声: decodeAudioData で元音声を読み、区間ごとに速度変更（ピッチを保つ WSOLA）して並べ、
 *        AudioEncoder（AAC 優先、なければ Opus）でエンコード。
 *  格納: mp4-muxer で MP4 にまとめる。
 *
 * window.ClipJoinerOffline = { supported(), render(job, onProgress, signal), stills(job, frames, onStill, signal), frameTimes, openFrameSource, openReverseSource, drawSourceFrame, keyframeImages, features }
 *
 * ■ 字幕エディタ（subtitle.html）が使っている入口（名前・引数・戻り値を変えると、字幕エディタが壊れる。変えるときは両方を直す）
 *   - ClipJoinerOffline.supported()
 *   - ClipJoinerOffline.render(job, onProgress, signal)
 *       job.range = { a, b }（秒。なくてもよい）：その範囲だけを書き出す。できた動画の 0 秒が、a になる
 *       job の tracks / pieces / leadPieces / totalDur / width / height / fps / fit / bitrate / withAudio / clipAudible / overlay / drawOver / mixAudio
 *       戻り値の blob / frames / seconds / videoCodec / audioCodec / color / notes
 *       （映像の色は BT.709・リミテッドレンジで記録する。color は、エンコーダーが実際に記録した色）
 *   - ClipJoinerOffline.openFrameSource(file, t)（frameAt(t) / close()）と drawSourceFrame(g, img, src, W, H)（スクラブ用の画像を作る）
 *   - ClipJoinerOffline.frameTimes(file)（フレームの時刻）
 *   - ClipJoinerOffline.features（入口があるかの目印：{ drawOver, mixAudio, color709 }。字幕エディタは、X.features && X.features.mixAudio で確かめてから使う）
 */
(function () {
  'use strict';

  const US = 1e6;
  const SR = 48000;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function supported() {
    return typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined' &&
      typeof VideoFrame !== 'undefined' && typeof OffscreenCanvas !== 'undefined' &&
      typeof window.Mp4Muxer !== 'undefined';
  }

  function abortError() {
    const e = new Error('中止しました');
    e.name = 'AbortError';
    return e;
  }

  // ==================================================================
  // MP4 / MOV：moov だけ読み、サンプルのデータは必要な分だけファイルから読む
  // ==================================================================
  /*
   * 色の情報がない、小さい動画（高さ 720 未満）
   *   Chrome の動画の再生（video 要素）は、色の情報が入っていない動画を、高さ 720 未満なら BT.601、それ以上なら BT.709 として映す。
   *   WebCodecs のデコーダーは、色の情報がないと、大きさに関係なく BT.709 として絵を返す。そのため、小さい動画だけ、
   *   書き出し・キャッシュ再生・逆再生のプレビュー・スクラブ用の画像の色が、画面で見ている色と少し違っていた（赤が朱色寄りになる、など）。
   *   動画に色の情報が入っているかを調べて（H.264：SPS の VUI と MP4 の colr。VP9：キーフレームの頭。WebM：Colour 要素）、
   *   入っていない小さい動画は、デコーダーに「BT.601」と伝える。調べられない形式（H.265・AV1 など）は、これまでどおり。
   *   colorTagged：true = 入っている、false = 入っていない、null = 分からない
   */
  const COLOR_601 = { primaries: 'smpte170m', transfer: 'smpte170m', matrix: 'smpte170m', fullRange: false };
  // ビットを先頭から読む道具（足りなくなったら例外）
  function bitReader(bytes) {
    let bp = 0;
    const u = (n) => {
      let v = 0;
      for (let i = 0; i < n; i++, bp++) {
        if ((bp >> 3) >= bytes.length) throw new Error('short');
        v = v * 2 + ((bytes[bp >> 3] >> (7 - (bp & 7))) & 1);
      }
      return v;
    };
    const ue = () => { let z = 0; while (!u(1)) { if (++z > 31) throw new Error('bad'); } return 2 ** z - 1 + (z ? u(z) : 0); };
    const se = () => { const k = ue(); return k & 1 ? (k + 1) / 2 : -(k / 2); };
    return { u, ue, se };
  }
  // H.264：avcC（デコーダーに渡す設定）の中の SPS に、色の情報（colour_description）が入っているか
  function avcColorTagged(desc) {
    try {
      if (!desc || desc.length < 9 || desc[0] !== 1 || !(desc[5] & 31)) return null;
      const len = (desc[6] << 8) | desc[7];
      const nal = desc.subarray(8, 8 + len);
      if (nal.length < 4 || (nal[0] & 31) !== 7) return null;
      const raw = []; // エミュレーション防止バイト（00 00 03 の 03）を除く
      for (let i = 1; i < nal.length; i++) { if (i >= 3 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) continue; raw.push(nal[i]); }
      const { u, ue, se } = bitReader(raw);
      const profile = u(8);
      u(16); ue();
      if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
        const chroma = ue();
        if (chroma === 3) u(1);
        ue(); ue(); u(1);
        if (u(1)) {
          for (let i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
            if (!u(1)) continue;
            let last = 8, next = 8;
            for (let j = 0, n = i < 6 ? 16 : 64; j < n; j++) { if (next !== 0) next = (last + se() + 256) % 256; last = next === 0 ? last : next; }
          }
        }
      }
      ue();
      const poc = ue();
      if (poc === 0) ue();
      else if (poc === 1) { u(1); se(); se(); for (let i = 0, n = ue(); i < n; i++) se(); }
      ue(); u(1); ue(); ue();
      if (!u(1)) u(1);
      u(1);
      if (u(1)) { ue(); ue(); ue(); ue(); }
      if (!u(1)) return false;                              // VUI がない
      if (u(1) && u(8) === 255) { u(16); u(16); }           // 画素の縦横比
      if (u(1)) u(1);
      if (!u(1)) return false;                              // video_signal_type がない
      u(3); u(1);
      if (!u(1)) return false;                              // colour_description がない
      u(8); u(8);
      return u(8) !== 2;                                    // matrix_coefficients：2 = 指定なし
    } catch { return null; }
  }
  // VP9：キーフレームの頭（uncompressed header）に、色の情報が入っているか
  function vp9ColorTagged(data) {
    try {
      const { u } = bitReader(data);
      if (u(2) !== 2) return null;
      const lo = u(1), profile = u(1) * 2 + lo;
      if (profile === 3) u(1);
      if (u(1)) return null;                                // show_existing_frame
      if (u(1) !== 0) return null;                          // キーフレームではない
      u(2);
      if (u(8) !== 0x49 || u(8) !== 0x83 || u(8) !== 0x42) return null;
      if (profile >= 2) u(1);
      return u(3) !== 0;                                    // color_space：0 = 指定なし
    } catch { return null; }
  }
  // デコーダーの設定
  function decoderConfig(d) {
    const cfg = { codec: d.codec, codedWidth: d.width, codedHeight: d.height };
    if (d.description) cfg.description = d.description;
    if (d.colorTagged === false && (d.naturalHeight || d.height) < 720) cfg.colorSpace = COLOR_601;
    return cfg;
  }

  async function demuxMp4(file) {
    if (typeof MP4Box === 'undefined') throw new Error('mp4box.js がありません');
    const mp4 = MP4Box.createFile();
    let info = null, failed = null;
    mp4.onReady = (i) => { info = i; };
    mp4.onError = (e) => { failed = e; };
    const CH = 4 * 1024 * 1024;
    let pos = 0;
    while (!info && !failed && pos < file.size) {
      const buf = await file.slice(pos, Math.min(file.size, pos + CH)).arrayBuffer();
      buf.fileStart = pos;
      const next = mp4.appendBuffer(buf);
      // mp4box は次に必要な位置を返す（巨大な mdat は読み飛ばせる）
      pos = typeof next === 'number' && next > pos ? next : pos + buf.byteLength;
    }
    if (!info) mp4.flush();
    if (failed || !info) throw new Error('MP4 の構造を読めませんでした');
    // フラグメント形式（画面録画・配信・一部のカメラのアプリなど）：moov には最初の分しか入っておらず、
    // 残りのフレームはファイル全体に散らばった moof に入っている。最後まで読んで、すべての moof を拾う
    // （フレームのデータ（mdat）は読み捨てる。データは書き出しのときにファイルから直接読む）
    if (info.isFragmented && !failed) {
      mp4.discardMdatData = true;
      while (!failed && pos < file.size) {
        const buf = await file.slice(pos, Math.min(file.size, pos + CH)).arrayBuffer();
        buf.fileStart = pos;
        const next = mp4.appendBuffer(buf);
        pos = typeof next === 'number' && next > pos ? next : pos + buf.byteLength;
      }
      mp4.flush();
      if (failed) throw new Error('MP4 の構造を読めませんでした');
    }
    const track = info.videoTracks && info.videoTracks[0];
    if (!track) throw new Error('映像トラックがありません');
    const trak = mp4.getTrackById(track.id);
    let description, colorTagged = null, tall = 1;
    for (const entry of trak.mdia.minf.stbl.stsd.entries) {
      const box = entry.avcC || entry.hvcC || entry.vpcC || entry.av1C;
      if (box) {
        const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
        box.write(stream);
        description = new Uint8Array(stream.buffer, 8); // ボックスのヘッダ（8バイト）を除く
        // 色の情報が入っているか（colr ボックス、または H.264 の SPS・VP9 の vpcC）
        const pasp = entry.pasp || (entry.boxes || []).find((x) => x && x.type === 'pasp');
        if (pasp && pasp.hSpacing > 0 && pasp.vSpacing > pasp.hSpacing) tall = pasp.vSpacing / pasp.hSpacing; // 画素が縦長：表示の高さは、そのぶん大きい
        const colr = entry.colr || (entry.boxes || []).find((x) => x && x.type === 'colr');
        if (colr) colorTagged = colr.matrix_coefficients == null || colr.matrix_coefficients !== 2;
        else if (entry.avcC) colorTagged = avcColorTagged(description);
        else if (entry.vpcC) colorTagged = description.length > 9 ? description[9] !== 2 : null;
        break;
      }
    }
    const raw = trak.samples || [];
    if (!raw.length) throw new Error('映像のサンプルがありません');
    let t0 = Infinity;
    const samples = raw.map((s) => {
      const ts = s.cts / s.timescale;
      if (ts < t0) t0 = ts;
      return { offset: s.offset, size: s.size, ts, dur: s.duration / s.timescale, key: !!s.is_sync };
    });
    for (const s of samples) s.ts -= t0; // 最初に表示されるフレームを 0 秒にそろえる
    // 回転（スマホの縦動画など）
    let rotation = 0;
    const m = track.matrix;
    if (m && m.length >= 5) {
      const a = m[0], b = m[1];
      rotation = ((Math.round(Math.atan2(b, a) * 180 / Math.PI / 90) * 90) % 360 + 360) % 360;
    }
    return {
      codec: track.codec,
      description,
      width: track.video ? track.video.width : track.track_width,
      height: track.video ? track.video.height : track.track_height,
      rotation,
      samples,
      colorTagged,
      naturalHeight: Math.round((track.video ? track.video.height : track.track_height) * tall),
      reader: makeRangeReader(file),
    };
  }

  // 連続したサンプルをまとめて読む（ファイル全体をメモリに載せない）
  function makeRangeReader(file) {
    const CH = 8 * 1024 * 1024;
    let cacheStart = -1, cacheBuf = null;
    return async (s) => {
      if (!cacheBuf || s.offset < cacheStart || s.offset + s.size > cacheStart + cacheBuf.byteLength) {
        const len = Math.max(CH, s.size);
        cacheStart = s.offset;
        cacheBuf = new Uint8Array(await file.slice(s.offset, Math.min(file.size, s.offset + len)).arrayBuffer());
      }
      return cacheBuf.subarray(s.offset - cacheStart, s.offset - cacheStart + s.size);
    };
  }

  // ==================================================================
  // WebM / MKV：簡易 EBML パーサ（映像トラックのブロックだけ取り出す）
  // ==================================================================
  const ID = {
    Segment: 0x18538067, Info: 0x1549a966, TimecodeScale: 0x2ad7b1, Tracks: 0x1654ae6b, TrackEntry: 0xae,
    TrackNumber: 0xd7, TrackType: 0x83, CodecID: 0x86, CodecPrivate: 0x63a2, Video: 0xe0, PixelWidth: 0xb0,
    PixelHeight: 0xba, Cluster: 0x1f43b675, Timecode: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1,
    ReferenceBlock: 0xfb, EBML: 0x1a45dfa3,
  };
  const FLATTEN = new Set([ID.Segment, ID.Info, ID.Tracks, ID.TrackEntry, ID.Video, ID.Cluster, 0x55b0]); // 0x55b0 = Colour（色の情報）

  async function demuxWebm(file) {
    if (file.size > 1.5 * 1024 * 1024 * 1024) throw new Error('WebM が大きすぎます');
    const b = new Uint8Array(await file.arrayBuffer());
    const n = b.length;
    let p = 0;
    const readId = () => {
      const first = b[p];
      let len = 1;
      while (len <= 4 && !(first & (0x80 >> (len - 1)))) len++;
      if (len > 4) throw new Error('EBML ID が不正です');
      let v = 0;
      for (let i = 0; i < len; i++) v = v * 256 + b[p + i];
      p += len;
      return v;
    };
    const readSize = () => {
      const first = b[p];
      let len = 1;
      while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
      if (len > 8) throw new Error('EBML サイズが不正です');
      let v = first & (0xff >> len);
      let allOnes = v === (0xff >> len);
      for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xff) allOnes = false; }
      p += len;
      return allOnes ? -1 : v; // -1 = サイズ不明（MediaRecorder の録画など）
    };
    const readUint = (start, len) => { let v = 0; for (let i = 0; i < len; i++) v = v * 256 + b[start + i]; return v; };
    const readStr = (start, len) => String.fromCharCode(...b.subarray(start, start + len)).replace(/\0+$/, '');

    let scale = 1000000; // ns
    const tracks = [];
    let cur = null;
    let clusterTime = 0;
    const blocks = [];
    const pushBlock = (start, end, keyHint) => {
      let q = start;
      // トラック番号（vint）
      const first = b[q];
      let len = 1;
      while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
      let track = first & (0xff >> len);
      for (let i = 1; i < len; i++) track = track * 256 + b[q + i];
      q += len;
      let rel = (b[q] << 8) | b[q + 1];
      if (rel & 0x8000) rel -= 0x10000;
      const flags = b[q + 2];
      q += 3;
      if (flags & 0x06) return; // レーシング（映像ではまず使われない）は未対応
      const key = keyHint === undefined ? !!(flags & 0x80) : keyHint;
      blocks.push({ track, tc: clusterTime + rel, start: q, end, key });
    };

    if (readUintAt(b, 0, 4) !== ID.EBML) throw new Error('WebM ではありません');
    while (p < n) {
      const idStart = p;
      let id, size;
      try { id = readId(); size = readSize(); } catch { break; }
      const dataStart = p;
      if (FLATTEN.has(id)) {
        if (id === ID.TrackEntry) { cur = { number: 0, type: 0, codec: '', priv: null, width: 0, height: 0 }; tracks.push(cur); }
        continue; // 子要素をそのまま続けて読む
      }
      if (size < 0) break; // サイズ不明の葉要素は扱えない
      const end = dataStart + size;
      if (end > n) break;
      switch (id) {
        case ID.TimecodeScale: scale = readUint(dataStart, size); break;
        case ID.TrackNumber: if (cur) cur.number = readUint(dataStart, size); break;
        case ID.TrackType: if (cur) cur.type = readUint(dataStart, size); break;
        case ID.CodecID: if (cur) cur.codec = readStr(dataStart, size); break;
        case ID.CodecPrivate: if (cur) cur.priv = b.slice(dataStart, end); break;
        case ID.PixelWidth: if (cur) cur.width = readUint(dataStart, size); break;
        case ID.PixelHeight: if (cur) cur.height = readUint(dataStart, size); break;
        case 0x55b1: if (cur) cur.matrix = readUint(dataStart, size); break; // Colour > MatrixCoefficients（2 = 指定なし）
        case ID.Timecode: clusterTime = readUint(dataStart, size); break;
        case ID.SimpleBlock: pushBlock(dataStart, end); break;
        case ID.BlockGroup: {
          let q = dataStart, blockStart = -1, blockEnd = -1, hasRef = false;
          const save = p;
          while (q < end) {
            p = q;
            const cid = readId();
            const csz = readSize();
            if (cid === ID.Block) { blockStart = p; blockEnd = p + csz; }
            if (cid === ID.ReferenceBlock) hasRef = true;
            q = p + csz;
          }
          p = save;
          if (blockStart >= 0) pushBlock(blockStart, blockEnd, !hasRef);
          break;
        }
        default: break;
      }
      p = end;
      if (p <= idStart) break;
    }
    const vt = tracks.find((t) => t.type === 1);
    if (!vt) throw new Error('映像トラックがありません');
    let codec, description;
    if (vt.codec === 'V_VP8') codec = 'vp8';
    else if (vt.codec === 'V_VP9') codec = 'vp09.00.10.08';
    else if (vt.codec === 'V_AV1') { codec = 'av01.0.08M.08'; description = vt.priv || undefined; }
    else if (vt.codec === 'V_MPEG4/ISO/AVC' && vt.priv && vt.priv.length > 4) {
      codec = 'avc1.' + [1, 2, 3].map((i) => vt.priv[i].toString(16).padStart(2, '0')).join('');
      description = vt.priv;
    } else throw new Error(`未対応の映像形式です（${vt.codec}）`);
    const vb = blocks.filter((x) => x.track === vt.number);
    if (!vb.length) throw new Error('映像のブロックがありません');
    let t0 = Infinity;
    const samples = vb.map((x) => {
      const ts = (x.tc * scale) / 1e9;
      if (ts < t0) t0 = ts;
      return { ts, data: b.subarray(x.start, x.end), key: x.key, size: x.end - x.start };
    });
    samples.sort((a, c) => a.ts - c.ts);
    for (const s of samples) s.ts -= t0;
    for (let i = 0; i < samples.length; i++) samples[i].dur = i + 1 < samples.length ? samples[i + 1].ts - samples[i].ts : 1 / 30;
    if (!samples[0].key) samples[0].key = true;
    // 色の情報が入っているか（Colour 要素の MatrixCoefficients。なければ、VP8 は入れる場所がない。VP9・H.264 は、フレームの頭・SPS を見る）
    const colorTagged = vt.matrix != null && vt.matrix !== 2 ? true : vt.codec === 'V_VP8' ? false : vt.codec === 'V_VP9' ? vp9ColorTagged(samples[0].data) : vt.codec === 'V_MPEG4/ISO/AVC' ? avcColorTagged(description) : null;
    return { codec, description, width: vt.width, height: vt.height, rotation: 0, samples, colorTagged, reader: async (s) => s.data };
  }
  function readUintAt(b, start, len) { let v = 0; for (let i = 0; i < len; i++) v = v * 256 + b[start + i]; return v; }

  async function demux(file) {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) return demuxMp4(file); // 'ftyp'
    if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return demuxWebm(file);
    // ftyp のない古い MOV など
    return demuxMp4(file);
  }

  // ==================================================================
  // フレームの取り出し口
  // ==================================================================
  // 1) WebCodecs で順番にデコード（速い）
  class DecodedSource {
    constructor(d) {
      this.d = d;
      this.frames = [];
      this.next = 0;
      this.ended = false;
      this.flushing = null;
      this.error = null;
      this.wake = null;
      this.rotation = d.rotation || 0;
      this.slow = false;
    }
    async init(startTime) {
      const d = this.d;
      const cfg = decoderConfig(d);
      const sup = await VideoDecoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
      if (!sup.supported) throw new Error(`このブラウザでは ${d.codec} をデコードできません`);
      this.decoder = new VideoDecoder({
        output: (f) => { this.frames.push(f); this.frames.sort((a, c) => a.timestamp - c.timestamp); this.poke(); },
        error: (e) => { this.error = e; this.poke(); },
      });
      this.decoder.configure(cfg);
      // 開始位置より前の、最も近いキーフレームから
      let k = 0;
      for (let i = 0; i < d.samples.length; i++) {
        if (d.samples[i].ts > startTime + 1e-6) break;
        if (d.samples[i].key) k = i;
      }
      this.next = k;
    }
    poke() { const w = this.wake; this.wake = null; if (w) w(); }
    async pump() {
      if (this.error) throw this.error;
      const d = this.d;
      if (this.next < d.samples.length && this.decoder.decodeQueueSize < 12) {
        const s = d.samples[this.next++];
        const data = await d.reader(s);
        this.decoder.decode(new EncodedVideoChunk({
          type: s.key ? 'key' : 'delta',
          timestamp: Math.round(s.ts * US),
          duration: Math.max(1, Math.round((s.dur || 0) * US)),
          data,
        }));
        return;
      }
      if (this.next >= d.samples.length) {
        if (!this.flushing) this.flushing = this.decoder.flush().then(() => { this.ended = true; this.poke(); }, (e) => { this.error = e; this.poke(); });
        if (this.ended) return;
      }
      await new Promise((r) => { this.wake = r; setTimeout(r, 30); });
    }
    // 時刻 t（秒）に表示されるフレーム（t 以前で最も新しいもの）
    async frameAt(t) {
      const tus = Math.round(t * US) + 500;
      for (;;) {
        if (this.error) throw this.error;
        while (this.frames.length >= 2 && this.frames[1].timestamp <= tus) this.frames.shift().close();
        const f0 = this.frames[0];
        if ((f0 && f0.timestamp > tus) || this.frames.length >= 2 || this.ended) break;
        await this.pump();
      }
      return this.frames[0] || null;
    }
    size(img) { return [img.displayWidth, img.displayHeight]; }
    close() {
      for (const f of this.frames) f.close();
      this.frames = [];
      try { if (this.decoder && this.decoder.state !== 'closed') this.decoder.close(); } catch { /* 既に閉じている */ }
    }
  }

  // 2) video 要素で各フレームの位置へ正確にシーク（遅いが、ブラウザが再生できる形式なら必ず使える）
  class SeekSource {
    constructor(clip) { this.clip = clip; this.rotation = 0; this.slow = true; this.last = -1; }
    async init() {
      const v = this.v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.src = this.clip.url;
      await new Promise((res, rej) => { v.addEventListener('loadeddata', res, { once: true }); v.addEventListener('error', () => rej(new Error('動画を読み込めません')), { once: true }); });
    }
    async frameAt(t) {
      const v = this.v;
      t = clamp(t, 0, Math.max(0, (v.duration || 0) - 0.001));
      if (Math.abs(t - this.last) > 1e-6) {
        this.last = t;
        await new Promise((res) => {
          const done = () => { clearTimeout(to); res(); };
          const to = setTimeout(done, 5000);
          v.addEventListener('seeked', done, { once: true });
          v.currentTime = t + 0.0005; // フレームの境目ちょうどだと1つ前のフレームが出ることがあるため
        });
      }
      return v;
    }
    size(img) { return [img.videoWidth, img.videoHeight]; }
    close() { if (this.v) { this.v.removeAttribute('src'); this.v.load(); } }
  }

  // PNG 連番：フレームの画像をそのまま読む（アルファ付き）。QuickTime（seq.decode。quicktime.js）は、進む向きの少し先まで、並べて読んでおく
  class SeqFrameSource {
    constructor(seq) { this.seq = seq; this.rotation = 0; this.slow = false; this.cur = null; this.curIdx = -1; this.got = new Map(); }
    read(i) {
      if (!this.seq.decode) return createImageBitmap(this.seq.files[i]);
      const n = this.seq.files.length, dir = i < this.curIdx ? -1 : 1, want = [];
      for (let k = 0; k <= (this.seq.ahead || 2); k++) if (i + k * dir >= 0 && i + k * dir < n) want.push(i + k * dir);
      for (const [k, p] of [...this.got]) if (!want.includes(k)) { this.got.delete(k); p.then((b) => b.close(), () => {}); }
      for (const k of want) if (!this.got.has(k)) { const p = this.seq.decode(k); p.catch(() => {}); this.got.set(k, p); }
      const p = this.got.get(i);
      this.got.delete(i);
      return p;
    }
    async frameAt(t) {
      const i = clamp(Math.floor(t * this.seq.fps + 1e-6), 0, this.seq.files.length - 1);
      if (i !== this.curIdx) {
        const b = await this.read(i);
        if (this.cur) this.cur.close();
        this.cur = b;
        this.curIdx = i;
      }
      return this.cur;
    }
    size(img) { return [img.width, img.height]; }
    close() { if (this.cur) this.cur.close(); this.cur = null; this.curIdx = -1; for (const p of this.got.values()) p.then((b) => b.close(), () => {}); this.got.clear(); }
  }
  /*
   * 3) 逆再生用：後ろから前へ読む
   *    動画は、前から順にしかデコードできない。キーフレームからデコードして、目的のフレームまでの手前 W 枚を、画像として控える。
   *    後ろから前へ順に読むと、控えを使い切るたびに、その手前の W 枚を作る（キーフレームの間が長い動画ほど、時間がかかる）。
   *    frameAt(t)：書き出し用（出来るまで待つ）。want(t) / peek(t)：プレビュー用（先に作らせておいて、出来ているものだけ受け取る）
   */
  class ReverseSource {
    constructor(d, opts = {}) {
      this.d = d;
      this.rotation = d.rotation || 0;
      this.slow = false;
      this.maxW = opts.maxW || 0;
      this.maxH = opts.maxH || 0;
      this.pts = Float64Array.from(d.samples.map((s) => s.ts)).sort();
      // 控える枚数：1 回ぶんで 96MB ほど（フル HD で 12 枚、小さい動画は 48 枚まで）。メモリの多い端末（8GB 以上）は、その倍
      //   多く控えるほど、作り直しが減って速い（キーフレームの間が G フレームの動画で、G フレームぶん戻るのに、およそ G×G÷(2×枚数) 枚のデコード）
      const k = this.scale(d.width, d.height);
      const budget = (typeof navigator !== 'undefined' && navigator.deviceMemory >= 8 ? 192e6 : 96e6);
      this.W = opts.window || clamp(Math.round(budget / Math.max(1, d.width * k * d.height * k * 4)), 8, 48);
      const n = this.pts.length;
      this.srcFps = n > 1 ? (n - 1) / Math.max(1e-6, this.pts[n - 1] - this.pts[0]) : 30;
      this.fillMs = 0;        // 直前の窓を作るのにかかった時間
      this.win = null;        // いま作っている窓 { i0, i1 }
      this.cache = new Map(); // フレームの番号 → ImageBitmap
      this.busy = null;
      this.gen = 0;
      this.shownBmp = null;
      this.wantI = null;
      this.closed = false;
      this.error = null;
      this.decoded = 0;       // デコードした枚数（調べる用）
    }
    scale(w, h) { return this.maxW && (w > this.maxW || h > this.maxH) ? Math.min(this.maxW / w, this.maxH / h) : 1; }
    async init() {
      const d = this.d;
      const cfg = decoderConfig(d);
      const sup = await VideoDecoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
      if (!sup.supported) throw new Error(`このブラウザでは ${d.codec} をデコードできません`);
      if (!this.pts.length) throw new Error('フレームがありません');
    }
    // 時刻 t に映るフレームの番号（t 以前で最も新しいもの。DecodedSource.frameAt と同じ選び方）
    index(t) {
      const p = this.pts, x = t + 0.0005;
      let lo = 0, hi = p.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (p[m] <= x) lo = m; else hi = m - 1; }
      return lo;
    }
    // その時刻より前の、最も近いキーフレームの番号
    keyIndex(t) {
      let kt = this.pts[0];
      for (const s of this.d.samples) { if (s.ts > t + 1e-6) break; if (s.key) kt = s.ts; }
      return this.index(kt);
    }
    toBitmap(f) {
      const w = f.displayWidth, h = f.displayHeight, k = this.scale(w, h);
      return k < 1 ? createImageBitmap(f, { resizeWidth: Math.max(2, Math.round(w * k)), resizeHeight: Math.max(2, Math.round(h * k)), resizeQuality: 'medium' }) : createImageBitmap(f);
    }
    // i1 で終わる窓を作る（i1 から手前へ W 枚。キーフレームがすぐ手前なら、そこから）
    fill(i1) {
      if (this.busy) return this.busy.then(() => (this.closed || this.cache.has(i1) ? null : this.fill(i1)));
      const gen = this.gen;
      const run = async () => {
        let i0 = Math.max(0, i1 - this.W + 1);
        const ki = this.keyIndex(this.pts[i0]);
        if (i0 - ki <= this.W >> 1) i0 = ki; // どうせデコードするぶんは、控えておく
        this.win = { i0, i1 };
        const started = performance.now();
        const s = new DecodedSource(this.d);
        try {
          await s.init(this.pts[i0]);
          const n0 = s.next;
          for (let i = i0; i <= i1; i++) {
            if (this.closed || gen !== this.gen) break;
            const f = await s.frameAt(this.pts[i]);
            if (!f) break;
            if (this.cache.has(i)) continue;
            const bmp = await this.toBitmap(f);
            if (this.closed) { bmp.close(); break; }
            bmp._t = this.pts[i]; // 何秒の絵か（人物マスクが、絵と同じフレームのものを選ぶ）
            this.cache.set(i, bmp);
          }
          this.decoded += s.next - n0;
          if (gen === this.gen) this.fillMs = performance.now() - started;
        } catch (e) { this.error = e; } finally { s.close(); this.win = null; }
      };
      const job = this.busy = run().then(() => { if (this.busy === job) this.busy = null; });
      return job;
    }
    // 要らなくなった絵を捨てる（i より後ろ：もう映した。ずっと手前：まだ先）
    trim(i) {
      for (const [j, b] of this.cache) {
        if ((j > i + 1 || j < i - this.W * 3) && b !== this.shownBmp) { b.close(); this.cache.delete(j); }
      }
    }
    async frameAt(t) {
      const i = this.index(t);
      if (!this.cache.has(i)) {
        this.trim(i);
        await this.fill(i);
        if (this.error) throw this.error;
      }
      return this.cache.get(i) || null;
    }
    // プレビュー用：出来ている絵（near を渡すと、まだのときは、その枚数まで後ろ＝直前に映した側の絵で代える）
    peek(t, near = 0) {
      const i = this.index(t);
      for (let j = i; j <= i + near; j++) { const b = this.cache.get(j); if (b) return b; }
      return null;
    }
    show(bmp) { this.shownBmp = bmp; }
    shown() { return this.shownBmp; }
    // プレビュー用：t のフレームと、その手前（これから映す側）を作らせておく。speed = 再生中の進む速さ（元の動画の秒 ÷ 秒。止まっているときは 0）
    want(t, speed = 0) {
      if (this.closed || this.error) return;
      const i = this.index(t);
      if (this.wantI != null && Math.abs(i - this.wantI) > this.W * 3) this.gen++; // 位置が大きく動いた：作りかけは、そこでやめる
      this.wantI = i;
      this.trim(i);
      if (this.busy) {
        // 作っている窓を、もう通り過ぎた（間に合わなかった）：そこでやめて、次は先回りして作る
        if (this.win && i < this.win.i0 - 1 && !this.cache.has(i)) this.gen++;
        return;
      }
      if (!this.cache.has(i)) {
        // 再生に間に合っていない：作っている間に進むぶん、先回りした所から作る（そこまでの絵は飛ばす）
        const lead = speed > 0 && this.fillMs ? Math.ceil((this.fillMs / 1000) * speed * this.srcFps * 1.25) : 0;
        this.fill(Math.max(0, i - Math.min(lead, this.W * 20)));
        return;
      }
      let lo = i;
      while (lo > 0 && this.cache.has(lo - 1)) lo--;
      if (lo > 0 && i - lo < this.W) this.fill(lo - 1);
    }
    size(img) { return [img.width, img.height]; }
    clear() {
      this.gen++;
      for (const b of this.cache.values()) b.close();
      this.cache.clear();
      this.shownBmp = null;
      this.wantI = null;
    }
    close() { this.closed = true; this.clear(); }
  }
  async function openReverseSource(file, opts) {
    const s = new ReverseSource(await demux(file), opts);
    await s.init();
    return s;
  }
  async function openSource(clip, startTime, notes) {
    if (clip.seq) return clip.seq.openSource ? clip.seq.openSource(clip, notes) : new SeqFrameSource(clip.seq); // openSource：プロジェクトの素材（下の StackSource）
    try {
      const d = await demux(clip.file);
      if (clip.reverse) { const r = new ReverseSource(d); await r.init(); return r; } // 逆再生：後ろから前へ読める入口
      const s = new DecodedSource(d);
      await s.init(startTime);
      return s;
    } catch (e) {
      notes.push(`${clip.name}: ${e.message}。1フレームずつシークして取り込みます（時間がかかります）`);
      const s = new SeekSource(clip);
      await s.init();
      return s;
    }
  }

  // ==================================================================
  // 音声：ピッチを保ったまま速度を変える（WSOLA）
  // ==================================================================
  const WSOLA_W = 1024, WSOLA_H = 512, WSOLA_TOL = 256;
  const HANN = (() => { const w = new Float32Array(WSOLA_W); for (let i = 0; i < WSOLA_W; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WSOLA_W); return w; })();
  function timeStretch(chs, speed, outLen) {
    const n = chs[0].length;
    if (Math.abs(speed - 1) < 1e-3 || n < WSOLA_W) {
      return chs.map((c) => { const o = new Float32Array(outLen); o.set(c.subarray(0, Math.min(n, outLen))); return o; });
    }
    const mono = new Float32Array(n);
    for (const c of chs) for (let i = 0; i < n; i++) mono[i] += c[i];
    const outs = chs.map(() => new Float32Array(outLen + WSOLA_W));
    const norm = new Float32Array(outLen + WSOLA_W);
    let prev = -1;
    for (let k = 0; k * WSOLA_H < outLen; k++) {
      const nominal = Math.round(k * WSOLA_H * speed);
      let pos = Math.min(nominal, n - WSOLA_W);
      if (prev >= 0 && pos > 0) {
        // 前の窓の自然な続き（prev + H）と最もよく重なる位置を、nominal の前後から探す
        const nat = prev + WSOLA_H;
        let best = -Infinity;
        const lo = Math.max(0, nominal - WSOLA_TOL), hi = Math.min(n - WSOLA_W, nominal + WSOLA_TOL);
        for (let q = lo; q <= hi; q += 2) {
          let s = 0;
          for (let i = 0; i < WSOLA_H; i += 4) s += (nat + i < n ? mono[nat + i] : 0) * mono[q + i];
          if (s > best) { best = s; pos = q; }
        }
      }
      if (pos < 0) pos = 0;
      const o = k * WSOLA_H;
      for (let i = 0; i < WSOLA_W; i++) {
        const si = pos + i;
        if (si >= n) break;
        const w = HANN[i];
        for (let c = 0; c < chs.length; c++) outs[c][o + i] += chs[c][si] * w;
        norm[o + i] += w;
      }
      prev = pos;
    }
    return outs.map((o) => {
      const r = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) r[i] = norm[i] > 1e-3 ? o[i] / Math.max(norm[i], 0.5) : 0;
      return r;
    });
  }

  async function decodeAudio(file) {
    const ctx = new OfflineAudioContext(2, 1, SR);
    try {
      const buf = await file.arrayBuffer();
      return await ctx.decodeAudioData(buf);
    } catch { return null; } // 音声トラックなし・読めない形式
  }

  // range：この範囲（秒）だけを使う。並べる長さは全体のまま（mixAudio に渡す長さを変えない）で、最後に切り出す
  async function renderAudio(job, onProgress, signal, range) {
    const total = Math.max(1, Math.round(job.totalDur * SR));
    const L = new Float32Array(total), R = new Float32Array(total);
    const cache = new Map();
    const FADE = 144; // 3ms：区間のつなぎ目のプチノイズを防ぐ
    const plays = job.pieces.filter((p) => p.type === 'play' && job.clipAudible(p.clip) && (!range || (p.outStart < range.b && p.outStart + p.outDur > range.a)));
    let done = 0;
    for (const p of plays) {
      if (signal.aborted) throw abortError();
      const c = p.clip;
      if (!cache.has(c.file)) cache.set(c.file, await decodeAudio(c.seq && c.seq.audioFile ? await c.seq.audioFile() : c.file)); // audioFile：プロジェクトの素材（中の音を混ぜたもの）
      const ab = cache.get(c.file);
      done++;
      onProgress(done / plays.length);
      if (!ab) continue;
      const s0 = clamp(Math.round(p.srcStart * SR), 0, ab.length), s1 = clamp(Math.round(p.srcEnd * SR), s0, ab.length);
      const outLen = Math.max(0, Math.round(p.outDur * SR));
      if (s1 <= s0 || !outLen) continue;
      const src = [];
      for (let ch = 0; ch < 2; ch++) src.push(ab.getChannelData(Math.min(ch, ab.numberOfChannels - 1)).subarray(s0, s1));
      const st = timeStretch(src, p.speed, outLen);
      const o = Math.round(p.outStart * SR);
      const g = c.volume;
      for (let i = 0; i < outLen && o + i < total; i++) {
        const f = Math.min(1, i / FADE, (outLen - 1 - i) / FADE);
        L[o + i] += st[0][i] * g * f;
        R[o + i] += st[1][i] * g * f;
      }
      await new Promise((r) => setTimeout(r, 0)); // 画面を固めない
    }
    // 外から音を重ねる入口（映像の drawOver の音声版。字幕エディタの読み上げ、ナレーション・BGM・効果音など）。
    //   元の音声をすべて並べ終えたあと、[-1, 1] に収める前に 1 回だけ呼ぶ。channels = [L, R] を、その場で書き換えてもらう
    //   元の動画に音声がなくても（L・R が 0 のままでも）呼ぶ。Promise を返したら、終わるまで待つ
    if (typeof job.mixAudio === 'function') {
      if (signal.aborted) throw abortError();
      await job.mixAudio([L, R], SR, signal);
      if (signal.aborted) throw abortError();
    }
    // [-1, 1] に収める（重ねた音に、数でない値が混ざっていたら、無音にする）
    for (let i = 0; i < total; i++) { L[i] = clamp(L[i] || 0, -1, 1); R[i] = clamp(R[i] || 0, -1, 1); }
    if (range) {
      const i0 = Math.min(total - 1, Math.round(range.a * SR)), i1 = clamp(Math.round(range.b * SR), i0 + 1, total), n = i1 - i0;
      return [L, R].map((ch) => {
        const o = ch.slice(i0, i1);
        for (let i = 0; i < Math.min(FADE, n >> 1); i++) { if (i0 > 0) o[i] *= i / FADE; if (i1 < total) o[n - 1 - i] *= i / FADE; } // 途中で切った所のプチノイズを防ぐ
        return o;
      });
    }
    return [L, R];
  }

  // ==================================================================
  // エンコーダの選択
  // ==================================================================
  async function pickVideoConfig(W, H, fps, bitrate) {
    const big = W * H > 1920 * 1088;
    // H.264 のレベル：4.0 は 25 Mbps まで、4.2 は 62.5 Mbps まで（High プロファイル）。ビットレートが高いときは、レベルを上げる
    const avc = big ? ['avc1.640033'] : bitrate > 25e6 ? ['avc1.64002A', 'avc1.640033'] : ['avc1.640028'];
    const list = [
      ...avc.map((codec) => ({ mux: 'avc', codec, extra: { avc: { format: 'avc' } }, label: 'H.264' })),
      { mux: 'vp9', codec: big || bitrate > 25e6 ? 'vp09.00.51.08' : 'vp09.00.41.08', extra: {}, label: 'VP9' },
      { mux: 'av1', codec: big || bitrate > 25e6 ? 'av01.0.12M.08' : 'av01.0.08M.08', extra: {}, label: 'AV1' },
    ];
    for (const c of list) {
      const cfg = { codec: c.codec, width: W, height: H, bitrate, framerate: fps, ...c.extra };
      const r = await VideoEncoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
      if (r.supported) return { cfg, mux: c.mux, label: c.label };
    }
    throw new Error('このブラウザでは動画をエンコードできません');
  }
  async function pickAudioConfig() {
    if (typeof AudioEncoder === 'undefined') return null;
    const list = [
      { mux: 'aac', codec: 'mp4a.40.2', label: 'AAC' },
      { mux: 'opus', codec: 'opus', label: 'Opus' },
    ];
    for (const c of list) {
      const cfg = { codec: c.codec, sampleRate: SR, numberOfChannels: 2, bitrate: 192000 };
      const r = await AudioEncoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
      if (r.supported) return { cfg, mux: c.mux, label: c.label };
    }
    return null;
  }

  // ==================================================================
  // 色の記録：BT.709・リミテッドレンジ（動画でいちばん一般的な形）
  // ==================================================================
  /*
   * キャンバス（RGB）をそのままエンコーダーに渡すと、Chrome は「フルレンジ・sRGB」として記録する。
   * この記録の動画は、QuickTime Player（Mac・iPhone の標準の再生ソフト）が開けない。
   * そこで、自分で YUV（I420）に直してから渡す。色の見た目は変わらない（再生側が同じ式で RGB に戻す）
   */
  const COLOR_709 = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
  const i420Size = (W, H) => W * H + 2 * ((W + 1) >> 1) * ((H + 1) >> 1);
  // src：RGBA（W×H×4。bgr が true なら BGRA）→ out：Y（W×H）、Cb、Cr（それぞれ 縦横半分。2×2 画素の平均）
  function rgbaToI420(src, W, H, out, bgr) {
    const px = new Uint32Array(src.buffer, src.byteOffset, W * H); // 1 画素を 1 回で読む（速い）
    const rs = bgr ? 16 : 0, bs = bgr ? 0 : 16;
    const cw = (W + 1) >> 1, ch = (H + 1) >> 1;
    const uOff = W * H, vOff = uOff + cw * ch;
    for (let cy = 0; cy < ch; cy++) {
      const r0 = cy * 2 * W, r1 = cy * 2 + 1 < H ? r0 + W : r0; // 奇数の高さ：最後の行をくり返す
      let c = cy * cw;
      for (let x0 = 0; x0 < W; x0 += 2, c++) {
        const x1 = x0 + 1 < W ? x0 + 1 : x0; // 奇数の幅：最後の列をくり返す
        let v = px[r0 + x0], r = (v >> rs) & 255, gg = (v >> 8) & 255, bl = (v >> bs) & 255;
        out[r0 + x0] = (11966 * r + 40254 * gg + 4064 * bl + 1081344) >> 16;
        let sr = r, sg = gg, sb = bl;
        v = px[r0 + x1]; r = (v >> rs) & 255; gg = (v >> 8) & 255; bl = (v >> bs) & 255;
        out[r0 + x1] = (11966 * r + 40254 * gg + 4064 * bl + 1081344) >> 16;
        sr += r; sg += gg; sb += bl;
        v = px[r1 + x0]; r = (v >> rs) & 255; gg = (v >> 8) & 255; bl = (v >> bs) & 255;
        out[r1 + x0] = (11966 * r + 40254 * gg + 4064 * bl + 1081344) >> 16;
        sr += r; sg += gg; sb += bl;
        v = px[r1 + x1]; r = (v >> rs) & 255; gg = (v >> 8) & 255; bl = (v >> bs) & 255;
        out[r1 + x1] = (11966 * r + 40254 * gg + 4064 * bl + 1081344) >> 16;
        sr += r; sg += gg; sb += bl;
        out[uOff + c] = (-6596 * sr - 22188 * sg + 28784 * sb + 33685504) >> 18;
        out[vOff + c] = (28784 * sr - 26145 * sg - 2639 * sb + 33685504) >> 18;
      }
    }
    return out;
  }
  /*
   * キャンバスの画素を読む道具。VideoFrame.copyTo が速い（getImageData の数分の一）ので、使えるならそちら。
   * はじめに、目印の絵を両方の読み方で読んで、同じ画素になるか確かめる（上下の向き・色の並びの違いに備える）。
   * 戻り値：async read() → { data（RGBA か BGRA）, bgr }
   */
  async function canvasReader(canvas, g, W, H) {
    const slow = () => ({ data: g.getImageData(0, 0, W, H).data, bgr: false });
    const buf = new Uint8Array(W * H * 4);
    const fast = async () => {
      const vf = new VideoFrame(canvas, { timestamp: 0 });
      try {
        const fmt = vf.format;
        if (!(fmt === 'RGBA' || fmt === 'RGBX' || fmt === 'BGRA' || fmt === 'BGRX') || vf.codedWidth !== W || vf.codedHeight !== H) throw new Error('format ' + fmt);
        await vf.copyTo(buf, { layout: [{ offset: 0, stride: W * 4 }] });
        return { data: buf, bgr: fmt[0] === 'B' };
      } finally { vf.close(); }
    };
    try {
      const hw = Math.max(1, W >> 1), hh = Math.max(1, H >> 1);
      g.save();
      g.fillStyle = '#c81e32'; g.fillRect(0, 0, hw, hh);
      g.fillStyle = '#1ec832'; g.fillRect(hw, 0, W - hw, hh);
      g.fillStyle = '#321ec8'; g.fillRect(0, hh, hw, H - hh);
      g.fillStyle = '#e6d214'; g.fillRect(hw, hh, W - hw, H - hh);
      g.restore();
      const a = await fast(), b = slow();
      const at = (o, x, y) => { const i = (y * W + x) * 4; return o.bgr ? [o.data[i + 2], o.data[i + 1], o.data[i]] : [o.data[i], o.data[i + 1], o.data[i + 2]]; };
      for (const [x, y] of [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1], [hw >> 1, hh >> 1], [hw + ((W - hw) >> 1), hh + ((H - hh) >> 1)]]) {
        const p = at(a, x, y), q = at(b, x, y);
        if (Math.abs(p[0] - q[0]) > 2 || Math.abs(p[1] - q[1]) > 2 || Math.abs(p[2] - q[2]) > 2) throw new Error('pixels differ');
      }
      return fast;
    } catch (e) {
      return async () => slow();
    }
  }

  // ==================================================================
  // 書き出し本体
  // ==================================================================
  /*
   * job: { pieces, totalDur, width, height, fps, fit, bitrate, withAudio, clipAudible(clip), drawOver?(g, t, W, H), mixAudio?(channels, sampleRate, signal) }
   *   drawOver?(g, t, W, H)：各フレームの最後に、絵を重ねる入口（字幕など）
   *   trimAudio?：true なら、音声の最後の余白を、映像の長さで切る（プロジェクトを素材にするとき）
   *   mixAudio?(channels, sampleRate, signal)：音声の最後に、音を重ねる入口（読み上げ・ナレーション・BGM・効果音など）
   *     channels = [L, R]（Float32Array、長さ = round(totalDur * sampleRate)）。その場で書き換える。sampleRate は 48000。signal は中止の AbortSignal
   *     元の音声を並べ終えたあと、[-1, 1] に収める前に 1 回呼ぶ（Promise を返してもよい）。元の動画に音声がなくても呼ぶ
   *     withAudio が false のとき、音声をエンコードできないブラウザ（音声なしで書き出すとき）は呼ばない
   * onProgress({ phase, ratio, text })
   */
  /*
   * 指定したフレームだけを、書き出しと同じ描き方で、1 枚ずつの絵にする（絵コンテの出力。1211l から）
   *   job    : render と同じもの（使うのは tracks・width・height・fps・fit・tfAt・opAt・drawOver）。重ねて表示（倍率・フレーム番号・小窓）は入れない
   *   frames : 完成動画のフレーム番号（0 から。小さい順）
   *   onStill(canvas, i)：i 枚目が描けたとき（終わるまで待つ。canvas は使い回すので、その間に保存する）
   * 動画のエンコードはしないので、VideoEncoder のないブラウザでも使える（デコードできない動画は、シークして取り込む）。返り値は、お知らせの文
   */
  async function stills(job, frames, onStill, signal) {
    const W = job.width, H = job.height, fps = job.fps, notes = [];
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d'), layer = document.createElement('canvas');
    g.imageSmoothingQuality = 'high';
    const trs = job.tracks.map((tr) => {
      const firstOut = new Map();
      for (const p of tr.pieces) if (!firstOut.has(p.clip)) firstOut.set(p.clip, p.outStart);
      return { ...tr, firstOut, source: null, clip: null, at: 0 };
    });
    const drop = (tr) => { if (tr.source) tr.source.close(); tr.source = null; tr.clip = null; };
    try {
      for (let i = 0; i < frames.length; i++) {
        const t = frames[i] / fps + 1e-7;
        g.fillStyle = '#000';
        g.fillRect(0, 0, W, H);
        for (const tr of trs) {
          if (signal.aborted) throw abortError();
          const p = tr.pieces.find((q) => t >= q.outStart && t < q.outStart + q.outDur);
          if (!p) { drop(tr); continue; }
          const clip = p.clip, src = pieceSrc(p, t, fps);
          // 前から順にデコードする動画は、離れた所へ進むなら、開き直す（間のフレームを全部デコードしないように）
          if (tr.clip !== clip || (tr.source instanceof DecodedSource && (src < tr.at || src - tr.at > 2))) {
            drop(tr);
            tr.source = await openSource(clip, src, notes);
            tr.clip = clip;
          }
          tr.at = src;
          const s = tr.source, img = await s.frameAt(src);
          if (!img) continue;
          const [iw, ih] = s.size(img), ct = t - tr.firstOut.get(clip);
          const tf = job.tfAt ? job.tfAt(clip, ct) : null;
          const [kimg, kw, kh] = keyedImage(clip, img, iw, ih, src, s.rotation);
          compositeLayer(g, layer, W, H, (gg) => drawLayer(gg, W, H, kimg, kw, kh, s.rotation, job.fit, clip.flipH, clip.flipV, tf), tr.opacity * (job.opAt ? job.opAt(clip, ct) : 1), clipMask(clip, tf, W, H));
        }
        if (job.drawOver) job.drawOver(g, t, W, H);
        if (signal.aborted) throw abortError();
        await onStill(canvas, i);
      }
    } finally { trs.forEach(drop); }
    return notes;
  }
  /*
   * プロジェクトの素材（1211t から）：中のタイムラインを、1 枚ずつ重ねて作る。ほかの入口（DecodedSource など）と同じ使い方
   *   job：{ tracks（下から順。pieces・opacity）, width, height, fps, frames, fit, bg（何もない所の色。なければ透明）, tfAt, opAt, drawOver }
   *   reverse：外のクリップが逆再生（後ろから前へ読む）
   */
  class StackSource {
    constructor(job, reverse, notes) {
      this.job = job; this.reverse = !!reverse; this.notes = notes || [];
      this.rotation = 0; this.slow = false; this.n = -1; this.closed = false;
      this.canvas = document.createElement('canvas');
      this.canvas.width = job.width; this.canvas.height = job.height;
      this.g = this.canvas.getContext('2d');
      this.g.imageSmoothingQuality = 'high';
      this.layer = document.createElement('canvas');
      this.trs = job.tracks.map((tr) => {
        const firstOut = new Map();
        for (const p of tr.pieces) if (!firstOut.has(p.clip)) firstOut.set(p.clip, p.outStart);
        return { ...tr, firstOut, source: null, clip: null, at: 0 };
      });
    }
    drop(tr) { if (tr.source) tr.source.close(); tr.source = null; tr.clip = null; }
    async frameAt(time) {
      const { width: W, height: H, fps, frames, fit, tfAt, opAt, drawOver, bg } = this.job, g = this.g;
      const n = clamp(Math.floor(time * fps + 1e-3), 0, frames - 1);
      if (n === this.n) return this.canvas;
      this.n = -1;
      const t = n / fps + 1e-7;
      if (bg) { g.fillStyle = bg; g.fillRect(0, 0, W, H); } else g.clearRect(0, 0, W, H);
      for (const tr of this.trs) {
        const p = tr.pieces.find((q) => t >= q.outStart && t < q.outStart + q.outDur);
        if (!p || p.clip.gap) { this.drop(tr); continue; }
        const clip = p.clip, src = pieceSrc(p, t, fps);
        // 前から順にデコードする動画は、戻る・離れた所へ進むなら、開き直す
        if (tr.clip !== clip || (tr.source instanceof DecodedSource && (src < tr.at - 1e-6 || src - tr.at > 2))) {
          this.drop(tr);
          tr.source = await openSource({ ...clip, reverse: !!clip.reverse !== this.reverse }, src, this.notes);
          tr.clip = clip;
          if (this.closed) { this.drop(tr); return null; }
          if (tr.source.slow) this.slow = true;
        }
        tr.at = src;
        const s = tr.source, img = await s.frameAt(src);
        if (this.closed) return null;
        if (!img) continue;
        const [iw, ih] = s.size(img), ct = t - tr.firstOut.get(clip);
        const [kimg, kw, kh] = keyedImage(clip, img, iw, ih, src, s.rotation);
        const tf = tfAt(clip, ct);
        compositeLayer(g, this.layer, W, H, (gg) => drawLayer(gg, W, H, kimg, kw, kh, s.rotation, fit, clip.flipH, clip.flipV, tf), tr.opacity * opAt(clip, ct), clipMask(clip, tf, W, H));
      }
      if (drawOver) drawOver(g, t, W, H);
      this.n = n;
      return this.canvas;
    }
    size() { return [this.job.width, this.job.height]; }
    close() { this.closed = true; for (const tr of this.trs) this.drop(tr); }
  }
  const openStack = (job, reverse, notes) => new StackSource(job, reverse, notes);
  // 区間 p の、時刻 t に映す、元の動画の時刻（app.js の srcTimeInPiece と同じ）
  //   逆再生の区間（p.rev）：n フレーム目は、ふつうに再生したときの、後ろから n フレーム目と同じ絵
  function pieceSrc(p, t, fps) {
    if (p.type === 'hold') return p.src;
    if (p.rev) {
      const n = clamp(Math.floor((t - p.outStart) * fps + 1e-4), 0, p.frames - 1);
      return clamp(p.srcStart + ((p.frames - 1 - n) / fps + 1e-7) * p.speed, p.srcStart, p.srcEnd);
    }
    return clamp(p.srcStart + (t - p.outStart) * p.speed, p.srcStart, p.srcEnd);
  }
  async function render(job, onProgress, signal) {
    const W = job.width, H = job.height, fps = job.fps;
    // 書き出すのは、全体の F0 フレームから F 枚（job.range がなければ、全部）
    const all = Math.max(1, Math.round(job.totalDur * fps)), rg = job.range;
    const F0 = rg ? clamp(Math.round(rg.a * fps), 0, all - 1) : 0, F = rg ? clamp(Math.round(rg.b * fps) - F0, 1, all - F0) : all;
    const cut = F < all ? { a: F0 / fps, b: (F0 + F) / fps } : null;
    const notes = [];
    const started = performance.now();

    const vsel = await pickVideoConfig(W, H, fps, job.bitrate);
    let asel = job.withAudio ? await pickAudioConfig() : null;
    if (job.withAudio && !asel) notes.push('このブラウザでは音声をエンコードできないため、音声なしで書き出しました');

    // --- 音声（先に作る：速い） ---
    let pcm = null;
    if (asel) {
      onProgress({ phase: 'audio', ratio: 0, text: '音声を準備中…' });
      pcm = await renderAudio(job, (r) => onProgress({ phase: 'audio', ratio: r * 0.08, text: '音声を準備中…' }), signal, cut);
    }

    const muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(),
      video: { codec: vsel.mux, width: W, height: H, frameRate: Number.isInteger(fps) ? fps : undefined }, // 23.976 などは時間の単位を細かく（57600）
      audio: asel ? { codec: asel.mux, numberOfChannels: 2, sampleRate: SR } : undefined,
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    });

    let encError = null;
    if (asel) {
      // 音声は、決まった長さのかたまりで符号化するので、最後に余白が付く。job.trimAudio：映像の長さで切る
      //   （そのままだと、できた動画の長さが、映像より 0.02 秒ほど長くなる。素材として並べると、1 フレーム長くなる）
      const END = Math.round((F / fps) * US);
      const addAudio = (chunk, meta) => {
        if (!job.trimAudio || chunk.timestamp + (chunk.duration || 0) <= END) { muxer.addAudioChunk(chunk, meta); return; }
        if (chunk.timestamp >= END) return;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        muxer.addAudioChunkRaw(data, chunk.type, chunk.timestamp, END - chunk.timestamp, meta);
      };
      const aenc = new AudioEncoder({ output: addAudio, error: (e) => { encError = e; } });
      aenc.configure(asel.cfg);
      const total = pcm[0].length;
      const STEP = 4800;
      for (let i = 0; i < total; i += STEP) {
        if (signal.aborted) { aenc.close(); throw abortError(); }
        const len = Math.min(STEP, total - i);
        const data = new Float32Array(len * 2);
        data.set(pcm[0].subarray(i, i + len), 0);
        data.set(pcm[1].subarray(i, i + len), len);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: len, numberOfChannels: 2, timestamp: Math.round((i / SR) * US), data });
        aenc.encode(ad);
        ad.close();
        while (aenc.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 1));
      }
      await aenc.flush();
      aenc.close();
      pcm = null;
      if (encError) throw encError;
    }

    // --- 映像 ---
    let outColor = null; // エンコーダーが実際に記録した色（結果の注意書きに使う）
    const venc = new VideoEncoder({
      output: (chunk, meta) => {
        if (meta && meta.decoderConfig && meta.decoderConfig.colorSpace) outColor = meta.decoderConfig.colorSpace;
        muxer.addVideoChunk(chunk, meta);
      },
      error: (e) => { encError = e; },
    });
    venc.configure(vsel.cfg);
    const canvas = new OffscreenCanvas(W, H);
    const g = canvas.getContext('2d');
    let yuv = new Uint8Array(i420Size(W, H)); // null：自分で YUV に直せないブラウザ（キャンバスをそのまま渡す）
    const readCanvas = await canvasReader(canvas, g, W, H);
    g.imageSmoothingQuality = 'high';
    // トラック（下から順に重ねる）。古い形の job（pieces だけ）は1本のトラックとして扱う
    const trs = (job.tracks || [{ pieces: job.pieces, total: job.totalDur, opacity: 1 }]).map((tr) => {
      const lastIndexOf = new Map(), firstOut = new Map(); // firstOut：クリップがトラックの中で始まる時刻
      tr.pieces.forEach((p, i) => { lastIndexOf.set(p.clip, i); if (!firstOut.has(p.clip)) firstOut.set(p.clip, p.outStart); });
      return { ...tr, lastIndexOf, firstOut, pi: 0, source: null, sourceClip: null };
    });
    const lead = job.leadPieces || job.pieces; // 右上の倍率・左上の元動画に使うトラック
    const leadFirst = new Map();
    lead.forEach((p) => { if (!leadFirst.has(p.clip)) leadFirst.set(p.clip, p.outStart); });
    const leadTotal = lead.length ? lead[lead.length - 1].outStart + lead[lead.length - 1].outDur : 0;
    let li = 0;
    const layerCanvas = new OffscreenCanvas(W, H);
    const ov = job.overlay || {};
    let pipSource = null;
    // 小窓にタイムラインを出すとき（ov.pipPieces）：そのトラックを別に読む
    const pipT = ov.pip && ov.pipPieces ? (() => {
      const firstOut = new Map();
      ov.pipPieces.forEach((p) => { if (!firstOut.has(p.clip)) firstOut.set(p.clip, p.outStart); });
      const ps = ov.pipPieces;
      return { pieces: ps, total: ps.length ? ps[ps.length - 1].outStart + ps[ps.length - 1].outDur : 0, firstOut, pi: 0, source: null, sourceClip: null };
    })() : null;
    const slowClips = new Set();
    const closeAll = () => { for (const tr of trs) if (tr.source) { tr.source.close(); tr.source = null; tr.sourceClip = null; } };
    try {
      for (let f = 0; f < F; f++) {
        if (signal.aborted) throw abortError();
        if (encError) throw encError;
        const t = (F0 + f) / fps + 1e-7;
        g.fillStyle = '#000';
        g.fillRect(0, 0, W, H);
        for (const tr of trs) {
          const ps = tr.pieces;
          if (!ps.length || t >= tr.total) continue; // このトラックは終わっている
          while (tr.pi < ps.length - 1 && t >= ps[tr.pi].outStart + ps[tr.pi].outDur) tr.pi++;
          const p = ps[tr.pi];
          const clip = p.clip;
          const src = pieceSrc(p, t, fps);
          if (tr.sourceClip !== clip) {
            if (tr.source) tr.source.close();
            tr.sourceClip = clip;
            tr.source = await openSource(clip, src, notes);
            if (tr.source.slow) slowClips.add(clip.name);
          }
          const source = tr.source;
          const img = await source.frameAt(src);
          if (img) {
            const [iw, ih] = source.size(img);
            const tf = job.tfAt ? job.tfAt(clip, t - tr.firstOut.get(clip)) : null; // 動き（位置・スケール・回転）
            const [kimg, kw, kh] = keyedImage(clip, img, iw, ih, src, source.rotation); // 人物マスク・色抜き
            compositeLayer(g, layerCanvas, W, H, (gg) => drawLayer(gg, W, H, kimg, kw, kh, source.rotation, job.fit, clip.flipH, clip.flipV, tf), tr.opacity * (job.opAt ? job.opAt(clip, t - tr.firstOut.get(clip)) : 1), clipMask(clip, tf, W, H)); // 不透明度：トラック × クリップ
          }
          // このクリップを使い終わったら解放
          if (tr.lastIndexOf.get(clip) === tr.pi && (F0 + f + 1) / fps >= p.outStart + p.outDur) { source.close(); tr.source = null; tr.sourceClip = null; }
        }
        // 重ねて表示（編集中のトラックの、いまの区間）
        while (li < lead.length - 1 && t >= lead[li].outStart + lead[li].outDur) li++;
        const p = t < leadTotal ? lead[li] : null;
        const clip = p ? p.clip : null;
        if (pipT) {
          const ps = pipT.pieces;
          let draw = null;
          if (ps.length && t < pipT.total) {
            while (pipT.pi < ps.length - 1 && t >= ps[pipT.pi].outStart + ps[pipT.pi].outDur) pipT.pi++;
            const q = ps[pipT.pi], qc = q.clip;
            const src = pieceSrc(q, t, fps);
            if (pipT.sourceClip !== qc) {
              if (pipT.source) pipT.source.close();
              pipT.sourceClip = qc;
              pipT.source = await openSource(qc, src, notes);
              if (pipT.source.slow) slowClips.add(qc.name);
            }
            const s2 = pipT.source;
            const img = await s2.frameAt(src);
            if (img) {
              const [iw, ih] = s2.size(img);
              const tf = job.tfAt ? job.tfAt(qc, t - pipT.firstOut.get(qc)) : null;
              const op = job.opAt ? job.opAt(qc, t - pipT.firstOut.get(qc)) : 1;
              draw = (gg, bw, bh) => { gg.save(); gg.globalAlpha = op; drawLayer(gg, bw, bh, img, iw, ih, s2.rotation, job.fit, qc.flipH, qc.flipV, tf); gg.restore(); };
            }
          } else if (pipT.source) { pipT.source.close(); pipT.source = null; pipT.sourceClip = null; }
          drawPipTimeline(g, W, H, ov.pipScale || 0.5, ov.pipCaption, draw, ov.pipPos);
        } else if (ov.pip && clip) {
          // 元の速さ（1倍）のまま、クリップの頭でそろえた位置
          // 逆再生のクリップは、元の速さのまま、後ろから
          const pd = t - leadFirst.get(clip);
          const pt = clamp(clip.reverse ? clip.out - 0.001 - pd : clip.in + pd, clip.in, clip.out - 0.001); // アウト点の手前で止める
          if (!pipSource || pipSource.clip !== clip) {
            if (pipSource) pipSource.src.close();
            pipSource = { clip, src: await openSource(clip, clip.reverse ? clip.in : pt, notes) }; // 範囲の途中から始まるときは、その位置から読む
          }
          const pimg = await pipSource.src.frameAt(pt);
          const [pw, ph] = pimg ? pipSource.src.size(pimg) : [0, 0];
          drawPip(g, W, H, pimg, pw, ph, pipSource.src.rotation, ov.pipScale || 0.5, ov.pipCaption, clip.flipH, clip.flipV, ov.pipPos);
        }
        if (ov.badge && job.badgeText && p) drawBadge(g, W, H, job.badgeText(p), ov.badgePos);
        if (ov.frameNo && job.frameText && p) { const ft = job.frameText(p, t); if (ft) drawFrameNo(g, W, H, ft, ov.frameNoPos); }
        if (job.drawOver) job.drawOver(g, t, W, H); // 最後に重ねる絵（字幕エディタの字幕など）
        const stamp = { timestamp: Math.round((f * US) / fps), duration: Math.round(US / fps) };
        let vf = null;
        if (yuv) {
          try {
            const px = await readCanvas();
            rgbaToI420(px.data, W, H, yuv, px.bgr);
            vf = new VideoFrame(yuv, { format: 'I420', codedWidth: W, codedHeight: H, colorSpace: COLOR_709, ...stamp });
          } catch (e) {
            if (f > 0) throw e; // 途中から色が変わるのは避ける
            console.warn('YUV に直せないため、キャンバスをそのまま渡します', e);
            yuv = null;
          }
        }
        if (!vf) vf = new VideoFrame(canvas, stamp);
        venc.encode(vf, { keyFrame: f % Math.max(1, Math.round(fps * 2)) === 0 }); // 23.976fps などでも 2 秒ごとにキーフレーム
        vf.close();
        while (venc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 1));
        if (pipSource && (!clip || pipSource.clip !== clip)) { pipSource.src.close(); pipSource = null; }
        if (f % 3 === 0 || f === F - 1) {
          const r = (f + 1) / F;
          const el = (performance.now() - started) / 1000;
          const eta = r > 0.03 ? el / r - el : NaN;
          onProgress({
            phase: 'video',
            ratio: (asel ? 0.08 : 0) + r * (asel ? 0.9 : 0.98),
            text: `書き出し中… ${f + 1} / ${F} フレーム` + (isFinite(eta) ? `（残り約 ${Math.ceil(eta)} 秒）` : ''),
          });
        }
      }
      onProgress({ phase: 'finish', ratio: 0.99, text: '仕上げ中…' });
      await venc.flush();
      if (encError) throw encError;
    } finally {
      closeAll();
      if (pipSource) pipSource.src.close();
      if (pipT && pipT.source) pipT.source.close();
      try { if (venc.state !== 'closed') venc.close(); } catch { /* 閉じ済み */ }
    }
    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
    if (slowClips.size) notes.push(`次の動画は直接デコードできなかったため、1フレームずつシークして取り込みました: ${[...slowClips].join('、')}`);
    return {
      blob,
      frames: F,
      videoCodec: vsel.label,
      audioCodec: asel ? asel.label : null,
      color: outColor ? { primaries: outColor.primaries || null, transfer: outColor.transfer || null, matrix: outColor.matrix || null, fullRange: outColor.fullRange === true } : null,
      seconds: (performance.now() - started) / 1000,
      notes: [...new Set(notes)],
    };
  }

  // ==================================================================
  // 画面に重ねる表示（プレビューと書き出しで共通）
  // ==================================================================
  const FONT = 'system-ui, -apple-system, "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif';
  function pathRoundRect(g, x, y, w, h, r) {
    g.beginPath();
    if (g.roundRect) { g.roundRect(x, y, w, h, r); return; }
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  /*
   * 重ねて表示を置く隅：'tl' 左上 / 'tr' 右上 / 'bl' 左下 / 'br' 右下（環境設定の「重ねて表示」で選ぶ）
   *   幅 bw・高さ bh の箱を、その隅に余白 m を空けて置いたときの左上の座標を返す
   */
  const cornerMargin = (W, H) => Math.round(Math.min(W, H) * 0.03);
  const isRight = (pos) => pos === 'tr' || pos === 'br';
  const isBottom = (pos) => pos === 'bl' || pos === 'br';
  function cornerXY(W, H, bw, bh, pos) {
    const m = cornerMargin(W, H);
    return { x: isRight(pos) ? W - m - bw : m, y: isBottom(pos) ? H - m - bh : m };
  }
  // クリップ尺の倍率表示（"尺0.5倍" など）。最初は右上
  function badgeGeom(g, W, H, text, pos = 'tr') {
    const fs = Math.max(12, Math.round(H * 0.055));
    g.save();
    g.font = `700 ${fs}px ${FONT}`;
    const pad = fs * 0.45;
    const bw = Math.ceil(g.measureText(text).width + pad * 2), bh = Math.ceil(fs + pad * 1.2);
    g.restore();
    return { ...cornerXY(W, H, bw, bh, pos), bw, bh, fs };
  }
  function drawBadgeAt(g, x, y, gm, text) {
    g.save();
    g.font = `700 ${gm.fs}px ${FONT}`;
    g.fillStyle = 'rgba(0,0,0,0.62)';
    pathRoundRect(g, x, y, gm.bw, gm.bh, gm.fs * 0.3);
    g.fill();
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, x + gm.bw / 2, y + gm.bh / 2 + gm.fs * 0.04);
    g.restore();
  }
  // クリップのフレーム番号（倍率表示と同じ見た目で、少し小さく）。最初は左下
  //   text は改行で区切った段（上から「フレーム番号」「ファイル名」）。段の順番はどの隅でも同じで、隅の側の端にそろえる
  //   （左の隅は左詰め、右の隅は右詰め。下の隅は下端から、上の隅は上端から積む）。
  //   2 段目以降（ファイル名）は少し小さく、長くて画面に収まらないときは、収まるまで文字を小さくする（省略しない）
  function drawFrameNo(g, W, H, text, pos = 'bl') {
    const lines = String(text).split('\n');
    const m = cornerMargin(W, H);
    const base = Math.max(11, Math.round(H * 0.04));
    const gap = Math.max(2, Math.round(base * 0.12));
    const gms = lines.map((line, i) => {
      let fs = i === 0 ? base : Math.max(10, Math.round(base * 0.8));
      const measure = () => {
        g.save();
        g.font = `700 ${fs}px ${FONT}`;
        const pad = fs * 0.45;
        const r = { bw: Math.ceil(g.measureText(line).width + pad * 2), bh: Math.ceil(fs + pad * 1.2), fs };
        g.restore();
        return r;
      };
      let gm = measure();
      const maxW = W - m * 2;
      if (gm.bw > maxW) { fs = Math.max(6, Math.floor(fs * maxW / gm.bw)); gm = measure(); }
      return gm;
    });
    const total = gms.reduce((s, gm) => s + gm.bh, 0) + gap * (gms.length - 1);
    let y = isBottom(pos) ? H - m - total : m;
    gms.forEach((gm, i) => {
      drawBadgeAt(g, isRight(pos) ? W - m - gm.bw : m, y, gm, lines[i]);
      y += gm.bh + gap;
    });
  }
  function drawBadge(g, W, H, text, pos) {
    const gm = badgeGeom(g, W, H, text, pos);
    drawBadgeAt(g, gm.x, gm.y, gm, text);
  }
  // サムネイル表示（小窓：元の速さの元動画、またはタイムライン）。scale は縦横の倍率（0.5 で画面の1/4）。最初は左上
  //   画面の隅に、余白なしでぴったり置く（小窓の角と、画面の角が重なる。1/9・1/4 のとき、三分割・二分割の線ともそろう）
  function pipGeom(W, H, scale, pos = 'tl') {
    // ffmpeg の scale / pad に合わせて偶数にそろえる
    const bw = Math.round((W * scale) / 2) * 2, bh = Math.round((H * scale) / 2) * 2;
    return { x: isRight(pos) ? W - bw : 0, y: isBottom(pos) ? H - bh : 0, bw, bh };
  }
  // 枠と「元の速さ」の文字（中は透明）
  function drawPipChrome(g, x, y, bw, bh, H, caption) {
    g.save();
    const lw = Math.max(1, Math.round(H * 0.003));
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.lineWidth = lw;
    g.strokeRect(x + lw / 2, y + lw / 2, bw - lw, bh - lw);
    if (caption) {
      const fs = Math.max(10, Math.round(H * 0.028));
      g.font = `700 ${fs}px ${FONT}`;
      const pad = fs * 0.35;
      const tw = g.measureText(caption).width;
      g.fillStyle = 'rgba(0,0,0,0.62)';
      g.fillRect(x + lw, y + bh - fs - pad * 2 - lw, tw + pad * 2, fs + pad * 2);
      g.fillStyle = '#fff';
      g.textBaseline = 'middle';
      g.fillText(caption, x + lw + pad, y + bh - lw - pad - fs / 2);
    }
    g.restore();
  }
  function drawPip(g, W, H, img, iw, ih, rot, scale, caption, flipH, flipV, pos) {
    const { x, y, bw, bh } = pipGeom(W, H, scale, pos);
    g.save();
    g.fillStyle = '#000';
    g.fillRect(x, y, bw, bh);
    if (img && iw && ih) {
      g.beginPath(); g.rect(x, y, bw, bh); g.clip();
      const rw = rot % 180 ? ih : iw, rh = rot % 180 ? iw : ih;
      const sc = Math.min(bw / rw, bh / rh);
      g.translate(x + bw / 2, y + bh / 2);
      if (flipH || flipV) g.scale(flipH ? -1 : 1, flipV ? -1 : 1); // 表示の向きで反転（回転より後）
      if (rot) g.rotate((rot * Math.PI) / 180);
      g.drawImage(img, (-iw * sc) / 2, (-ih * sc) / 2, iw * sc, ih * sc);
    }
    g.restore();
    drawPipChrome(g, x, y, bw, bh, H, caption);
  }
  // 小窓に、タイムライン1本をそのまま描く。draw(g, bw, bh) で小窓の大きさの画面に描いてもらう
  function drawPipTimeline(g, W, H, scale, caption, draw, pos) {
    const { x, y, bw, bh } = pipGeom(W, H, scale, pos);
    g.save();
    g.fillStyle = '#000';
    g.fillRect(x, y, bw, bh);
    if (draw) {
      g.beginPath(); g.rect(x, y, bw, bh); g.clip();
      g.translate(x, y);
      draw(g, bw, bh);
    }
    g.restore();
    drawPipChrome(g, x, y, bw, bh, H, caption);
  }
  // ffmpeg 用の画像（PNG の data URL と、重ねる位置）
  function badgePng(W, H, text, pos) {
    const probe = document.createElement('canvas').getContext('2d');
    const gm = badgeGeom(probe, W, H, text, pos);
    const cv = document.createElement('canvas');
    cv.width = gm.bw; cv.height = gm.bh;
    drawBadgeAt(cv.getContext('2d'), 0, 0, gm, text);
    return { dataUrl: cv.toDataURL('image/png'), x: Math.round(gm.x), y: Math.round(gm.y) };
  }
  function pipChromePng(W, H, scale, caption, pos) {
    const gm = pipGeom(W, H, scale, pos);
    const cv = document.createElement('canvas');
    cv.width = gm.bw; cv.height = gm.bh;
    drawPipChrome(cv.getContext('2d'), 0, 0, gm.bw, gm.bh, H, caption);
    return { dataUrl: cv.toDataURL('image/png'), ...gm };
  }
  /*
   * クリップの映像を W×H の画面に描く（プレビューと書き出しで共通）。
   *   fit  : 'contain'（全体を収める）/ 'cover'（画面を埋める）
   *   flip : 左右反転・上下反転（映像の中での向き）
   *   tf   : 動き { x, y（画面の幅・高さに対する中心からのずれ）, s（倍率）, r（度、時計回り） } または null
   * 動きは「画面に収めた映像」を1枚の板として、画面の中心を基準に 拡大縮小 → 回転 → 移動 する。
   * 「画面を埋める」のときは、はみ出した部分を切り取った板を動かす（ffmpeg の書き出しと同じ）。
   */
  function drawLayer(g, W, H, img, iw, ih, rot, fit, flipH, flipV, tf) {
    rot = rot || 0;
    const rw = rot % 180 ? ih : iw, rh = rot % 180 ? iw : ih;
    const sc = fit === 'cover' ? Math.max(W / rw, H / rh) : Math.min(W / rw, H / rh);
    g.save();
    if (tf) {
      g.translate(W / 2 + tf.x * W, H / 2 + tf.y * H);
      if (tf.r) g.rotate((tf.r * Math.PI) / 180);
      g.scale(tf.s, tf.s);
      if (fit === 'cover') { g.beginPath(); g.rect(-W / 2, -H / 2, W, H); g.clip(); }
    } else g.translate(W / 2, H / 2);
    if (flipH || flipV) g.scale(flipH ? -1 : 1, flipV ? -1 : 1);
    if (rot) g.rotate((rot * Math.PI) / 180);
    g.drawImage(img, (-iw * sc) / 2, (-ih * sc) / 2, iw * sc, ih * sc);
    g.restore();
  }

  /*
   * クリップのマスク（手描きの範囲）。クリップが 1 つずつ持つ（1211w から。それまでは、トラックが 1 つ持って、トラック全体にかけていた）
   *   clip.mask：null か { on, invert, feather（1080p 換算の px）, pts: [[x, y], ...], stay }
   *     pts  : 画面の上の位置（0〜1）。スライド・反転をする前の絵の上に描いたもの＝スライド・反転に、付いて動く
   *     stay : true なら、画面に固定（スライド・反転をしても動かない。pts は、見えている画面の上の位置）
   */
  // pts を、スライド（tf。なければ null）・反転をしたあとの画面の位置に直す。back：その逆
  function maskPlace(pts, clip, tf, W, H, back) {
    const fx = clip.flipH ? -1 : 1, fy = clip.flipV ? -1 : 1;
    if (!tf && fx > 0 && fy > 0) return pts;
    const { x: tx, y: ty, s, r } = tf || { x: 0, y: 0, s: 1, r: 0 }, a = (r * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    return pts.map(([x, y]) => {
      if (back) {
        const u = (x - 0.5 - tx) * W, v = (y - 0.5 - ty) * H;
        return [((u * cos + v * sin) / s) * fx / W + 0.5, ((v * cos - u * sin) / s) * fy / H + 0.5];
      }
      const u = (x - 0.5) * W * fx * s, v = (y - 0.5) * H * fy * s;
      return [(u * cos - v * sin) / W + 0.5 + tx, (u * sin + v * cos) / H + 0.5 + ty];
    });
  }
  // compositeLayer に渡す形にする。tf：その時刻のスライド（なければ null）。マスクを使っていなければ null
  function clipMask(clip, tf, W, H) {
    const m = clip && clip.mask;
    if (!m || !m.on || !m.pts || m.pts.length < 3) return null;
    if (m.stay || !(tf || clip.flipH || clip.flipV)) return m;
    return { on: true, invert: m.invert, feather: m.feather * (tf ? tf.s : 1), pts: maskPlace(m.pts, clip, tf, W, H) };
  }

  /*
   * 1本のトラックを重ねる（プレビューと書き出しで共通）。
   *   draw(g)  : そのトラックの映像を g に描く（drawLayer）
   *   opacity  : 不透明度（0〜1）
   *   mask     : { on, invert, feather（1080p 換算の px）, pts: [[x, y], ...]（0〜1 の相対座標） } 手描きの範囲（clipMask で作る）
   *              invert でなければ範囲の中だけ、invert なら範囲の外だけを表示する
   *   tmp      : マスクを使うときの作業用キャンバス（W×H）
   */
  function compositeLayer(g, tmp, W, H, draw, opacity, mask) {
    const masked = mask && mask.on && mask.pts && mask.pts.length >= 3;
    if (opacity <= 0.001) return;
    if (!masked) {
      g.save();
      g.globalAlpha = opacity;
      draw(g);
      g.restore();
      return;
    }
    if (tmp.width !== W || tmp.height !== H) { tmp.width = W; tmp.height = H; }
    const t = tmp.getContext('2d');
    t.save();
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalCompositeOperation = 'source-over';
    t.globalAlpha = 1;
    t.clearRect(0, 0, W, H);
    draw(t);
    t.globalCompositeOperation = mask.invert ? 'destination-out' : 'destination-in';
    if (mask.feather > 0) t.filter = `blur(${(mask.feather * H) / 1080}px)`;
    t.beginPath();
    mask.pts.forEach(([x, y], i) => (i ? t.lineTo(x * W, y * H) : t.moveTo(x * W, y * H)));
    t.closePath();
    t.fillStyle = '#000';
    t.fill();
    t.restore();
    g.save();
    g.globalAlpha = opacity;
    g.drawImage(tmp, 0, 0);
    g.restore();
  }

  /*
   * 色抜き（簡易キーイング）：指定した色に近い部分を透明にする。プレビューと書き出しで共通。
   *   key = { on, color: '#rrggbb', tol（範囲 0〜100）, soft（境目のやわらかさ 0〜100） }
   *   返り値：[描ける絵, 幅, 高さ]（色抜きした絵は、この関数が持つキャンバス。次に呼ぶまで有効）
   * 色の近さは、明るさ（Y）と色み（Cb・Cr）で測る。抜く色に色みがあるとき（緑・青など）は色みを重く見て、
   * 明るさの違い（影やムラ）は大目に見る。白・黒・グレーを抜くときは、明るさで測る。
   * WebGL で処理する（1フレームごとに全画素を見るため）。使えない環境では、小さくして計算する。
   */
  const KEY_VS = 'attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }';
  const KEY_FS = `precision mediump float;
    uniform sampler2D tex; uniform vec3 key; uniform float tol; uniform float soft; uniform float wy;
    varying vec2 uv;
    vec3 ycc(vec3 c){ float y = dot(c, vec3(0.299, 0.587, 0.114)); return vec3(y, (c.b - y) * 0.564, (c.r - y) * 0.713); }
    void main(){
      vec4 c = texture2D(tex, uv);
      vec3 rgb = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
      vec3 d = ycc(rgb) - ycc(key);
      float dist = sqrt(d.y * d.y + d.z * d.z + wy * wy * d.x * d.x);
      gl_FragColor = c * smoothstep(tol, tol + soft + 0.0001, dist);
    }`;
  let keyer = null; // null：まだ作っていない / false：WebGL が使えない
  function getKeyer() {
    if (keyer !== null) return keyer;
    try {
      const cv = document.createElement('canvas');
      const gl = cv.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
      if (!gl) throw new Error('no webgl');
      const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
      const pr = gl.createProgram();
      gl.attachShader(pr, sh(gl.VERTEX_SHADER, KEY_VS));
      gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, KEY_FS));
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
      gl.useProgram(pr);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(pr, 'p');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      const u = (n) => gl.getUniformLocation(pr, n);
      keyer = { cv, gl, key: u('key'), tol: u('tol'), soft: u('soft'), wy: u('wy') };
      cv.addEventListener('webglcontextlost', () => { keyer = null; }); // 次に使うときに作り直す
    } catch (e) { keyer = false; }
    return keyer;
  }
  function keyParams(key) {
    const h = /^#?([0-9a-f]{6})$/i.exec(key.color || '') ? key.color.replace('#', '') : '00ff00';
    const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    const y = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    const sat = Math.hypot((rgb[2] - y) * 0.564, (rgb[0] - y) * 0.713); // 抜く色の色みの強さ
    const t = clamp((sat - 0.04) / 0.11, 0, 1);
    return { rgb, tol: (clamp(key.tol, 0, 100) / 100) * 0.6, soft: (clamp(key.soft, 0, 100) / 100) * 0.3, wy: 1 - 0.7 * t * t * (3 - 2 * t) };
  }
  let keyCpuCanvas = null;
  function keyImage(img, iw, ih, key) {
    if (!img || !iw || !ih) return [img, iw, ih];
    const P = keyParams(key);
    const k = getKeyer();
    if (k) {
      try {
        const { gl, cv } = k;
        const sc = Math.min(1, 4096 / Math.max(iw, ih));
        const w = Math.max(1, Math.round(iw * sc)), h = Math.max(1, Math.round(ih * sc));
        if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
        gl.viewport(0, 0, w, h);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.uniform3f(k.key, P.rgb[0], P.rgb[1], P.rgb[2]);
        gl.uniform1f(k.tol, P.tol); gl.uniform1f(k.soft, P.soft); gl.uniform1f(k.wy, P.wy);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return [cv, w, h];
      } catch (e) { /* 下の方法で */ }
    }
    // WebGL が使えないとき：小さくして計算する（遅いので 640px まで）
    try {
      const sc = Math.min(1, 640 / Math.max(iw, ih));
      const w = Math.max(1, Math.round(iw * sc)), h = Math.max(1, Math.round(ih * sc));
      const cv = keyCpuCanvas || (keyCpuCanvas = document.createElement('canvas'));
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      const g = cv.getContext('2d', { willReadFrequently: true });
      g.clearRect(0, 0, w, h);
      g.drawImage(img, 0, 0, w, h);
      const im = g.getImageData(0, 0, w, h), d = im.data;
      const ky = 0.299 * P.rgb[0] + 0.587 * P.rgb[1] + 0.114 * P.rgb[2], kb = (P.rgb[2] - ky) * 0.564, kr = (P.rgb[0] - ky) * 0.713;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255;
        const y = 0.299 * r + 0.587 * gg + 0.114 * b;
        const dy = (y - ky) * P.wy, db = (b - y) * 0.564 - kb, dr = (r - y) * 0.713 - kr;
        const x = clamp((Math.sqrt(dy * dy + db * db + dr * dr) - P.tol) / (P.soft + 0.0001), 0, 1);
        d[i + 3] = Math.round(d[i + 3] * x * x * (3 - 2 * x));
      }
      g.putImageData(im, 0, 0);
      return [cv, w, h];
    } catch (e) { return [img, iw, ih]; }
  }
  // クリップに人物マスク・色抜きの設定があれば、その分を透明にした絵にする（人物マスクが先）
  //   s   = その絵の、元の動画の中の時刻（人物マスクは、フレームごとに形が違うため）。渡さなければ、人物マスクは入らない
  //   rot = 絵のデータの向き（回転の情報がある動画を、書き出しで読むとき）
  const keyedImage = (clip, img, iw, ih, s, rot) => {
    if (clip && clip.pm && s != null && window.PersonMask) [img, iw, ih] = window.PersonMask.apply(clip.pm, img, iw, ih, s, rot);
    return clip && clip.key && clip.key.on ? keyImage(img, iw, ih, clip.key) : [img, iw, ih];
  };

  window.ClipJoinerOverlay = { keyImage, keyedImage, drawBadge, drawFrameNo, drawPip, drawPipTimeline, pipGeom, badgePng, pipChromePng, drawLayer, clipMask, maskPlace, compositeLayer };

  // スクラブ用の作り置き画像を、再生に頼らずファイルから直接デコードして作るための入口
  async function openFrameSource(file, startTime) {
    const d = await demux(file);
    const s = new DecodedSource(d);
    await s.init(startTime);
    return s;
  }
  // 取り出したフレームを W×H に収めて描く（回転情報も反映）
  function drawSourceFrame(g, img, src, W, H) {
    const [iw, ih] = src.size(img);
    const rot = src.rotation || 0;
    const rw = rot % 180 ? ih : iw, rh = rot % 180 ? iw : ih;
    const sc = Math.min(W / rw, H / rh);
    g.save();
    g.translate(W / 2, H / 2);
    if (rot) g.rotate((rot * Math.PI) / 180);
    g.drawImage(img, (-iw * sc) / 2, (-ih * sc) / 2, iw * sc, ih * sc);
    g.restore();
  }

  /*
   * サムネイルを素早く出すため、指定した各時刻の直前のキーフレームだけをデコードする（時刻はずれてよい仮の画像）。
   * キーフレームは単独でデコードできるので、長い動画でも数枚のデコードで済む。
   *   onImage(j, frame, src): times[j] 用の画像（frame は呼び出しのあと閉じる）
   * WebCodecs が使えない・読めない形式なら false を返す。
   */
  async function keyframeImages(file, times, onImage) {
    if (typeof VideoDecoder === 'undefined') return false;
    const d = await demux(file);
    const cfg = decoderConfig(d);
    const sup = await VideoDecoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
    if (!sup.supported) return false;
    const keyOf = (t) => {
      let k = -1;
      for (let i = 0; i < d.samples.length; i++) {
        if (d.samples[i].key && (k < 0 || d.samples[i].ts <= t + 1e-6)) k = i;
        if (d.samples[i].ts > t + 1e-6 && k >= 0) break;
      }
      return k;
    };
    const groups = new Map(); // キーフレームの番号 → それを使う times の番号
    times.forEach((t, j) => {
      const k = keyOf(t);
      if (k < 0) return;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(j);
    });
    let out = [], error = null;
    const decoder = new VideoDecoder({ output: (f) => out.push(f), error: (e) => { error = e; } });
    decoder.configure(cfg);
    const src = { rotation: d.rotation || 0, size: (img) => [img.displayWidth, img.displayHeight] };
    try {
      for (const [k, js] of groups) {
        const smp = d.samples[k];
        decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: Math.round(smp.ts * US), duration: Math.max(1, Math.round((smp.dur || 0) * US)), data: await d.reader(smp) }));
        await decoder.flush();
        if (error) throw error;
        const f = out.shift();
        for (const x of out) x.close();
        out = [];
        if (!f) continue;
        try { for (const j of js) onImage(j, f, src); } finally { f.close(); }
      }
    } finally {
      try { if (decoder.state !== 'closed') decoder.close(); } catch { /* 既に閉じている */ }
    }
    return true;
  }

  // 動画ファイルの各フレームの表示時刻（秒、小さい順）。フレーム番号の表示に使う
  async function frameTimes(file) {
    const d = await demux(file);
    const ts = Float64Array.from(d.samples.map((s) => s.ts)).sort();
    return ts;
  }
  // features：外から使う入口があるかの目印（古い版には、この表がない。使う側は X.features && X.features.mixAudio のように確かめる）
  window.ClipJoinerOffline = { supported, render, stills, openStack, renderAudio, pieceSrc, SR, frameTimes, openFrameSource, openReverseSource, drawSourceFrame, keyframeImages, features: { drawOver: true, mixAudio: true, color709: true, reverse: true }, _internal: { demux, timeStretch, rgbaToI420, i420Size, canvasReader } };
})();
