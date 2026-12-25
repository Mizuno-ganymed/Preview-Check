/* アルファチャンネルの付いた QuickTime（.mov）を読む
 *
 *  ブラウザの video 要素は、ProRes 4444・Animation（アニメーション圧縮）・PNG 圧縮の MOV を開けない。
 *  ここで MOV の中身を 1 フレームずつ取り出して絵にし、PNG 連番と同じ形（image-sequence.js の seq）で渡す。
 *
 *   読めるもの：ProRes 4444 / 4444 XQ（ap4h・ap4x）、ProRes 422（apch・apcn・apcs・apco。アルファなし）、
 *               Animation（rle 。32・24・16 ビット）、PNG（png ）、圧縮なし（raw 。32・24 ビット）
 *   ・デコードは、別のスレッド（Worker）を何本か使って、並べて進める。Worker を作れない環境では、この画面のスレッドで行う
 *   ・アルファの持ち方：ストレート（色はそのまま）と、合成済み（プリマルチプライ。黒と混ぜてある）の 2 通りがあり、ファイルには書いていない。
 *     何枚かを見て決める（guessAlpha）。違っていたときは、setAlpha で変えられる
 *   ・音声は読まない（seq.mov.audio：音声が入っているか）
 *
 * window.QuickTime = { open, setAlpha, codecOf, isMov }
 *   open(file, { alpha }) → seq（読めない・ここで読む必要がないときは null）
 */
(function () {
  'use strict';

  // ==================================================================
  // デコードの本体（Worker の中でも動くように、この関数の外の物は使わない）
  // ==================================================================
  function core() {
    // ---------------------------------------------------------------- ProRes（SMPTE RDD 36）
    const SCAN_P = [0, 1, 8, 9, 2, 3, 10, 11, 16, 17, 24, 25, 18, 19, 26, 27, 4, 5, 12, 20, 13, 6, 7, 14, 21, 28, 29, 22, 15, 23, 30, 31,
      32, 33, 40, 48, 41, 34, 35, 42, 49, 56, 57, 50, 43, 36, 37, 44, 51, 58, 59, 52, 45, 38, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
    const SCAN_I = [0, 8, 1, 9, 16, 24, 17, 25, 2, 10, 3, 11, 18, 26, 19, 27, 32, 40, 33, 34, 41, 48, 56, 49, 42, 35, 43, 50, 57, 58, 51, 59,
      4, 12, 5, 6, 13, 20, 28, 21, 14, 7, 15, 22, 29, 36, 44, 37, 30, 23, 31, 38, 45, 52, 60, 53, 46, 39, 47, 54, 61, 62, 55, 63];
    // 符号の種類：上位 3 ビット = Rice の次数、次の 3 ビット = 指数ゴロムの次数、下位 2 ビット = 切り替わる所
    const DC_CB = [0x04, 0x28, 0x28, 0x4d, 0x4d, 0x70, 0x70];
    const RUN_CB = [0x06, 0x06, 0x05, 0x05, 0x04, 0x29, 0x29, 0x29, 0x29, 0x28, 0x28, 0x28, 0x28, 0x28, 0x28, 0x4c];
    const LEV_CB = [0x04, 0x0a, 0x05, 0x06, 0x04, 0x28, 0x28, 0x28, 0x28, 0x4c];
    const AAN = Array.from({ length: 8 }, (_, k) => (k ? Math.cos((k * Math.PI) / 16) * Math.SQRT2 : 1));

    let B = null, P = 0, E = 0; // ビット読み：バイト列・いまの位置（ビット）・終わり（ビット）
    const peek = () => { // 次の 32 ビット
      const i = P >> 3, s = P & 7, v = (B[i] << 24) | (B[i + 1] << 16) | (B[i + 2] << 8) | B[i + 3];
      return s ? ((v << s) | (B[i + 4] >> (8 - s))) >>> 0 : v >>> 0;
    };
    const bits = (n) => { const v = peek() >>> (32 - n); P += n; return v; };
    const code = (cb) => {
      const v = peek(), q = Math.clz32(v), rice = cb >> 5, exp = (cb >> 2) & 7, sw = cb & 3;
      if (q > sw) {
        const n = exp - sw + (q << 1);
        if (n > 32) throw new Error('prores');
        P += n;
        return (v >>> (32 - n)) - (1 << exp) + ((sw + 1) << rice);
      }
      P += q + 1 + rice;
      return rice ? (q << rice) + (((v << (q + 1)) >>> 0) >>> (32 - rice)) : q;
    };

    const coef = new Float32Array(64 * 32);
    // 1 つの成分（blocks 個のブロック）の係数を読む。tab：逆量子化の表（IDCT の係数込み）
    function readPlane(from, size, blocks, tab, scan) {
      coef.fill(0, 0, blocks * 64);
      P = from * 8; E = P + size * 8;
      if (!size) return;
      let c = code(0xb8), dc = (c >> 1) ^ -(c & 1), sign = 0;
      coef[0] = dc * tab[0];
      c = 5;
      for (let i = 1; i < blocks; i++) {
        c = code(DC_CB[c < 6 ? c : 6]);
        if (c) sign ^= -(c & 1); else sign = 0;
        dc += (((c + 1) >> 1) ^ sign) - sign;
        coef[i * 64] = dc * tab[0];
      }
      const log2 = 31 - Math.clz32(blocks), mask = blocks - 1, max = blocks * 64;
      let run = 4, level = 2;
      for (let pos = mask; ;) {
        const left = E - P;
        if (left <= 0 || (left < 32 && !(peek() >>> (32 - left)))) break;
        run = code(RUN_CB[run < 15 ? run : 15]);
        pos += run + 1;
        if (pos >= max) throw new Error('prores');
        level = code(LEV_CB[level < 9 ? level : 9]) + 1;
        const at = scan[pos >> log2];
        const neg = (B[P >> 3] >> (7 - (P & 7))) & 1; P++;
        coef[(pos & mask) * 64 + at] = (neg ? -level : level) * tab[at];
      }
    }
    // 8×8 の逆 DCT（AAN）。coef の o から → out の p から（横幅 st）
    const W8 = new Float32Array(64);
    function idct(o, out, p, st) {
      const c = coef, w = W8;
      for (let x = 0; x < 8; x++) {
        const a = o + x, i0 = c[a], i1 = c[a + 8], i2 = c[a + 16], i3 = c[a + 24], i4 = c[a + 32], i5 = c[a + 40], i6 = c[a + 48], i7 = c[a + 56];
        if (i1 === 0 && i2 === 0 && i3 === 0 && i4 === 0 && i5 === 0 && i6 === 0 && i7 === 0) {
          w[x] = w[x + 8] = w[x + 16] = w[x + 24] = w[x + 32] = w[x + 40] = w[x + 48] = w[x + 56] = i0; continue;
        }
        const e10 = i0 + i4, e11 = i0 - i4, e13 = i2 + i6, e12 = (i2 - i6) * 1.414213562 - e13;
        const t0 = e10 + e13, t3 = e10 - e13, t1 = e11 + e12, t2 = e11 - e12;
        const z13 = i5 + i3, z10 = i5 - i3, z11 = i1 + i7, z12 = i1 - i7, z5 = (z10 + z12) * 1.847759065;
        const t7 = z11 + z13, t6 = z5 - z10 * 2.61312593 - t7, t5 = (z11 - z13) * 1.414213562 - t6, t4 = z5 - z12 * 1.0823922 - t5;
        w[x] = t0 + t7; w[x + 56] = t0 - t7; w[x + 8] = t1 + t6; w[x + 48] = t1 - t6; w[x + 16] = t2 + t5; w[x + 40] = t2 - t5; w[x + 24] = t3 + t4; w[x + 32] = t3 - t4;
      }
      for (let y = 0; y < 64; y += 8, p += st) {
        const i0 = w[y], i1 = w[y + 1], i2 = w[y + 2], i3 = w[y + 3], i4 = w[y + 4], i5 = w[y + 5], i6 = w[y + 6], i7 = w[y + 7];
        const e10 = i0 + i4, e11 = i0 - i4, e13 = i2 + i6, e12 = (i2 - i6) * 1.414213562 - e13;
        const t0 = e10 + e13, t3 = e10 - e13, t1 = e11 + e12, t2 = e11 - e12;
        const z13 = i5 + i3, z10 = i5 - i3, z11 = i1 + i7, z12 = i1 - i7, z5 = (z10 + z12) * 1.847759065;
        const t7 = z11 + z13, t6 = z5 - z10 * 2.61312593 - t7, t5 = (z11 - z13) * 1.414213562 - t6, t4 = z5 - z12 * 1.0823922 - t5;
        out[p] = t0 + t7; out[p + 7] = t0 - t7; out[p + 1] = t1 + t6; out[p + 6] = t1 - t6; out[p + 2] = t2 + t5; out[p + 5] = t2 - t5; out[p + 3] = t3 + t4; out[p + 4] = t3 - t4;
      }
    }
    const SW = 128, Y = new Float32Array(SW * 16), U = new Float32Array(SW * 16), V = new Float32Array(SW * 16), A = new Uint8Array(SW * 16 + 2048);
    function readAlpha(from, size, count, deep) {
      P = from * 8; E = P + size * 8;
      const n = deep ? 16 : 8, mask = (1 << n) - 1, short = deep ? 7 : 4;
      let idx = 0, a = mask;
      while (idx < count) {
        do {
          let v;
          if (bits(1)) v = bits(n);
          else { v = bits(short); const neg = v & 1; v = (v + 2) >> 1; if (neg) v = -v; }
          a = (a + v) & mask;
          A[idx++] = deep ? (a * 255 + 32767) / 65535 : a;
        } while (idx < count && P < E && bits(1));
        if (idx >= count) break;
        let run = bits(4);
        if (!run) run = bits(11);
        if (P > E + 32) throw new Error('prores');
        run = Math.min(run, count - idx);
        A.fill(A[idx - 1], idx, idx + run);
        idx += run;
      }
    }
    const YUV = { 1: [0.2126, 0.0722], 5: [0.299, 0.114], 6: [0.299, 0.114], 7: [0.212, 0.087], 9: [0.2627, 0.0593] };
    function prores(buf, m) {
      B = buf;
      const u16 = (o) => (B[o] << 8) | B[o + 1], u32 = (o) => ((B[o] << 24) | (B[o + 1] << 16) | (B[o + 2] << 8) | B[o + 3]) >>> 0;
      if (u32(4) !== 0x69637066) throw new Error('prores'); // 'icpf'
      const H = 8, hs = u16(H), w = u16(H + 8), h = u16(H + 10), full = (B[H + 12] >> 6) === 3, lace = (B[H + 12] >> 2) & 3;
      const mat = B[H + 16], alpha = B[H + 17] & 15, flags = B[H + 19];
      if (w !== m.w || h !== m.h) throw new Error('prores');
      let q = H + 20;
      const ql = flags & 2 ? B.subarray(q, (q += 64)) : new Uint8Array(64).fill(4), qc = flags & 1 ? B.subarray(q, q + 64) : ql;
      const out = new Uint8ClampedArray(w * h * 4);
      const [kr, kb] = YUV[mat] || YUV[m.mat] || (w >= 1280 || h >= 720 ? YUV[1] : YUV[5]), kg = 1 - kr - kb;
      // 入っている値（IDCT のあと、−256〜256）→ 8 ビットの RGB
      const ys = 255 / 219 / 2, y0 = (128 - 16) * (255 / 219), cs = 255 / 224 / 2;
      const rv = 2 * (1 - kr) * cs, bu = 2 * (1 - kb) * cs, gu = (-2 * kb * (1 - kb) * cs) / kg, gv = (-2 * kr * (1 - kr) * cs) / kg;
      const mw = (w + 15) >> 4, fields = lace ? 2 : 1, mh = lace ? (h + 31) >> 5 : (h + 15) >> 4, scan = lace ? SCAN_I : SCAN_P;
      const tl = new Float32Array(64), tc = new Float32Array(64);
      let lastQ = -1, pic = H + hs;
      for (let f = 0; f < fields; f++) {
        const top = lace ? (lace === 1 ? f : 1 - f) : 0; // この組の最初の行（インターレースのとき、0 か 1）
        const phs = B[pic] >> 3, ps = u32(pic + 1), l2 = (B[pic + 7] >> 4) & 3;
        let ix = pic + phs, cnt = 0;
        for (let r = mw, s = 1 << l2; r > 0;) { while (s > r) s >>= 1; r -= s; cnt++; }
        let at = ix + cnt * mh * 2;
        for (let my = 0; my < mh; my++) {
          for (let mx = 0, s = 1 << l2; mx < mw;) {
            while (s > mw - mx) s >>= 1;
            const size = u16(ix); ix += 2;
            const x0 = mx * 16, o = at;
            at += size; mx += s;
            if (at > B.length) throw new Error('prores');
            const sh = B[o] >> 3;
            let qs = Math.min(224, Math.max(1, B[o + 1]));
            if (qs > 128) qs = (qs - 96) << 2;
            if (qs !== lastQ) {
              lastQ = qs;
              for (let i = 0; i < 64; i++) { const k = (qs / 64) * AAN[i & 7] * AAN[i >> 3]; tl[i] = ql[i] * k; tc[i] = qc[i] * k; }
            }
            const ny = u16(o + 2), nu = u16(o + 4), nv = sh > 7 ? u16(o + 6) : size - sh - ny - nu, na = size - sh - ny - nu - nv;
            readPlane(o + sh, ny, s * 4, tl, scan);
            for (let i = 0; i < s; i++) for (let b = 0; b < 4; b++) idct((i * 4 + b) * 64, Y, i * 16 + (b & 1) * 8 + (b >> 1) * 8 * SW, SW);
            for (let k = 0; k < 2; k++) {
              const C = k ? V : U;
              readPlane(o + sh + ny + (k ? nu : 0), k ? nv : nu, s * (full ? 4 : 2), tc, scan);
              if (full) for (let i = 0; i < s; i++) for (let b = 0; b < 4; b++) idct((i * 4 + b) * 64, C, i * 16 + (b >> 1) * 8 + (b & 1) * 8 * SW, SW); // 色は、縦が先
              else for (let i = 0; i < s; i++) for (let b = 0; b < 2; b++) idct((i * 2 + b) * 64, C, i * 8 + b * 8 * SW, SW);
            }
            const has = alpha && na > 0;
            if (has) readAlpha(o + sh + ny + nu + nv, na, s * 256, alpha === 2);
            // 色の変換をして、書く
            const xe = Math.min(s * 16, w - x0), cw = s * 8;
            for (let y = 0; y < 16; y++) {
              const row = lace ? (my * 16 + y) * 2 + top : my * 16 + y;
              if (row >= h) break;
              let d = (row * w + x0) * 4, i = y * SW, j = y * s * 16;
              for (let x = 0; x < xe; x++, d += 4, i++, j++) {
                let u, v;
                if (full) { u = U[i]; v = V[i]; } else {
                  const c = y * SW + (x >> 1);
                  if (x & 1 && (x >> 1) + 1 < cw) { u = (U[c] + U[c + 1]) / 2; v = (V[c] + V[c + 1]) / 2; } else { u = U[c]; v = V[c]; }
                }
                const l = Y[i] * ys + y0;
                out[d] = l + rv * v; out[d + 1] = l + gu * u + gv * v; out[d + 2] = l + bu * u; out[d + 3] = has ? A[j] : 255;
              }
            }
          }
        }
        pic += ps;
      }
      return out;
    }

    // ---------------------------------------------------------------- Animation（QuickTime RLE）：前のフレームとの違いだけが入っていることがある
    function rle(d, m, px) {
      if (d.length < 8) return; // 前のフレームと同じ
      const { w, h } = m, bp = m.depth === 32 ? 4 : m.depth === 24 ? 3 : 2;
      let p = 6, y = 0, n = h;
      if (((d[4] << 8) | d[5]) & 8) { y = (d[6] << 8) | d[7]; n = (d[10] << 8) | d[11]; p = 14; }
      const put = (o, q) => {
        if (bp === 4) { px[o] = d[q + 1]; px[o + 1] = d[q + 2]; px[o + 2] = d[q + 3]; px[o + 3] = d[q]; return; }
        if (bp === 3) { px[o] = d[q]; px[o + 1] = d[q + 1]; px[o + 2] = d[q + 2]; } else { const v = (d[q] << 8) | d[q + 1]; px[o] = ((v >> 10) & 31) * 255 / 31; px[o + 1] = ((v >> 5) & 31) * 255 / 31; px[o + 2] = (v & 31) * 255 / 31; }
        px[o + 3] = 255;
      };
      for (; n > 0 && y < h && p < d.length; n--, y++) {
        const end = (y + 1) * w * 4;
        let o = (y * w + d[p++] - 1) * 4;
        while (p < d.length) {
          let c = d[p++]; if (c > 127) c -= 256;
          if (c === -1) break;
          if (c === 0) { o += (d[p++] - 1) * 4; continue; }
          if (o < 0 || o + Math.abs(c) * 4 > end) throw new Error('rle');
          if (c < 0) { for (let k = -c; k > 0; k--, o += 4) put(o, p); p += bp; } else for (; c > 0; c--, o += 4, p += bp) put(o, p);
        }
      }
    }
    function raw(d, m) {
      const { w, h } = m, bp = m.depth === 32 ? 4 : 3, st = Math.floor(d.length / h), px = new Uint8ClampedArray(w * h * 4);
      if (st < w * bp) throw new Error('raw');
      for (let y = 0, o = 0; y < h; y++) for (let x = 0, q = y * st; x < w; x++, o += 4, q += bp) {
        const k = bp - 3;
        px[o] = d[q + k]; px[o + 1] = d[q + k + 1]; px[o + 2] = d[q + k + 2]; px[o + 3] = bp === 4 ? d[q] : 255;
      }
      return px;
    }

    // ---------------------------------------------------------------- 1 フレームを取り出す
    const canvas = (w, h) => { if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h); const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    const movies = new Map(); // 番号 → { file, off, len, codec, w, h, depth, mat, key }
    const read = async (m, i) => { // デコードが終わりの少し先まで読むことがあるので、余白を付ける
      const b = await m.file.slice(m.off[i], m.off[i] + m.len[i]).arrayBuffer(), a = new Uint8Array(b.byteLength + 16);
      if (b.byteLength !== m.len[i]) throw new Error('read');
      a.set(new Uint8Array(b));
      return a;
    };
    // Animation：キーフレームから順に進める。いまの絵と、途中の絵（32 フレームごと、8 枚まで）を控えて、戻ったときも速く
    async function rleAt(m, i) {
      const st = m.st || (m.st = { i: -1, px: null, keep: new Map() });
      let k = i;
      while (k > 0 && !m.key[k]) k--;
      let from = -1;
      if (st.i >= k && st.i <= i) from = st.i;
      for (const j of st.keep.keys()) if (j >= k && j <= i && j > from) from = j;
      if (from < 0) { st.px = new Uint8ClampedArray(m.w * m.h * 4); from = k - 1; } else if (from !== st.i) st.px = st.keep.get(from).slice();
      st.i = -1; // 途中で失敗したら、控えは使わない
      for (let j = from + 1; j <= i; j++) {
        const d = await read(m, j);
        rle(d.subarray(0, m.len[j]), m, st.px);
        if (j % 32 === 31 && !st.keep.has(j)) { st.keep.set(j, st.px.slice()); if (st.keep.size > 8) st.keep.delete(st.keep.keys().next().value); }
      }
      st.i = i;
      return st.px;
    }
    const pngPixels = (b) => { const c = canvas(b.width, b.height), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(b, 0, 0); return g.getImageData(0, 0, b.width, b.height).data; };
    async function pixels(m, i) {
      if (m.codec === 'rle ') return rleAt(m, i);
      const d = await read(m, i);
      if (m.codec === 'raw ') return raw(d.subarray(0, m.len[i]), m);
      if (m.codec === 'png ') return pngPixels(await createImageBitmap(new Blob([d.subarray(0, m.len[i])], { type: 'image/png' })));
      return prores(d, m);
    }
    // 合成済み（黒と混ぜてある）の色を、元の色に戻す
    function unmatte(px) {
      for (let o = 0; o < px.length; o += 4) {
        const a = px[o + 3];
        if (a === 255) continue;
        if (!a) { px[o] = px[o + 1] = px[o + 2] = 0; continue; }
        const k = 255 / a;
        px[o] *= k; px[o + 1] *= k; px[o + 2] *= k;
      }
    }
    const chain = new Map(); // Animation は、前の絵に重ねていくので、同じ動画の仕事は順番に
    async function work(job) {
      if (job.movie) { movies.set(job.id, job.movie); return null; }
      if (job.drop) { movies.delete(job.id); return null; }
      const m = movies.get(job.id);
      if (job.look) { // アルファの持ち方を決めるための、数え上げ
        const px = await pixels(m, job.i), r = { semi: 0, over: 0, holes: 0 };
        for (let o = 0; o < px.length; o += 4) {
          const a = px[o + 3];
          if (a >= 247) continue;
          const over = Math.max(px[o], px[o + 1], px[o + 2]) > a + 14;
          r.holes++;
          if (over) r.over++;
          if (over || a > 8) r.semi++;
        }
        return r;
      }
      if (m.codec === 'png ' && !job.premul) return createImageBitmap(new Blob([(await read(m, job.i)).subarray(0, m.len[job.i])], { type: 'image/png' }));
      let px = await pixels(m, job.i);
      if (job.premul) { if (m.codec === 'rle ') px = px.slice(); unmatte(px); }
      return createImageBitmap(new ImageData(px, m.w, m.h));
    }
    return (job) => {
      const run = () => work(job), p = (chain.get(job.id) || Promise.resolve()).then(run, run);
      chain.set(job.id, p.catch(() => {}));
      return p;
    };
  }

  // ==================================================================
  // Worker の組
  // ==================================================================
  const POOL = Math.min(6, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
  let pool = null, jobId = 1, direct = null;
  const local = () => direct || (direct = core());
  function makePool() {
    if (pool) return pool;
    pool = [];
    try {
      const src = `const run = (${core})(); onmessage = (e) => { const { n, job } = e.data; run(job).then((r) => postMessage({ n, r }, r && r.close ? [r] : []), (x) => postMessage({ n, x: String((x && x.message) || x) })); }; postMessage({ hi: 1 });`;
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      for (let i = 0; i < POOL; i++) {
        const w = new Worker(url), slot = { w, jobs: new Map(), alive: false };
        w.onmessage = (e) => {
          if (e.data.hi) { slot.alive = true; return; }
          const j = slot.jobs.get(e.data.n);
          if (!j) return;
          slot.jobs.delete(e.data.n);
          if (e.data.x) j.bad(new Error(e.data.x)); else j.ok(e.data.r);
        };
        w.onerror = (e) => { // Worker が動かない環境：この画面のスレッドで行う
          if (e.preventDefault) e.preventDefault();
          const left = [...slot.jobs.values()];
          slot.jobs.clear(); slot.dead = true;
          for (const j of left) local()(j.job).then(j.ok, j.bad);
        };
        pool.push(slot);
      }
    } catch { pool = []; }
    return pool;
  }
  const post = (slot, job) => (!slot || slot.dead ? local()(job) : new Promise((ok, bad) => { const n = jobId++; slot.jobs.set(n, { ok, bad, job }); slot.w.postMessage({ n, job }); }));
  // 動画の情報は、どの Worker にも先に渡しておく
  function sendAll(job) { const p = makePool(); local()(job); for (const s of p) if (!s.dead) post(s, job).catch(() => {}); }
  // どの Worker に頼むか：Animation は、キーフレームの組ごとに決まった所（続きを速く読める）。ほかは、すいている所
  function slotFor(m, i) {
    const p = makePool().filter((s) => !s.dead);
    if (!p.length) return null;
    if (m.codec === 'rle ') return p[m.group[i] % p.length];
    return p.reduce((a, b) => (b.jobs.size < a.jobs.size ? b : a));
  }

  // ==================================================================
  // MOV の目次を読む
  // ==================================================================
  const NAMES = { ap4h: 'ProRes 4444', ap4x: 'ProRes 4444 XQ', apch: 'ProRes 422 HQ', apcn: 'ProRes 422', apcs: 'ProRes 422 LT', apco: 'ProRes 422 Proxy', 'rle ': 'Animation', 'png ': 'PNG', 'raw ': '圧縮なし',
    avc1: 'H.264', hvc1: 'HEVC', hev1: 'HEVC', av01: 'AV1', mp4v: 'MPEG-4', jpeg: 'Photo JPEG', mjpa: 'Motion JPEG', mjpb: 'Motion JPEG', AVdn: 'DNxHD', AVdh: 'DNxHR', CFHD: 'CineForm', cvid: 'Cinepak', SVQ3: 'Sorenson Video 3', '8BPS': 'Planar RGB',
    Hap1: 'Hap', Hap5: 'Hap Alpha', HapY: 'Hap Q', HapM: 'Hap Q Alpha', v210: '10 ビット 4:2:2', '2vuy': '8 ビット 4:2:2', r210: '10 ビット RGB', b64a: '16 ビット ARGB' };
  const isMov = (f) => !!f && (/\.(mov|qt)$/i.test(f.name) || f.type === 'video/quicktime');
  const str = (d, o) => String.fromCharCode(d.getUint8(o), d.getUint8(o + 1), d.getUint8(o + 2), d.getUint8(o + 3));
  async function findMoov(file) {
    for (let at = 0, n = 0; at + 8 <= file.size && n < 1000; n++) {
      const d = new DataView(await file.slice(at, at + 16).arrayBuffer());
      let size = d.getUint32(0), head = 8;
      const type = str(d, 4);
      if (size === 1 && d.byteLength >= 16) { size = Number(d.getBigUint64(8)); head = 16; } else if (size === 0) size = file.size - at;
      if (size < head) return null;
      if (type === 'moov') return size > 256e6 ? null : new DataView(await file.slice(at + head, at + size).arrayBuffer());
      at += size;
    }
    return null;
  }
  // d の a〜b にある箱を、順に見る
  function* boxes(d, a, b) {
    while (a + 8 <= b) {
      const size = d.getUint32(a);
      if (size < 8 || a + size > b) return;
      yield [str(d, a + 4), a + 8, a + size];
      a += size;
    }
  }
  const box = (d, a, b, ...path) => { for (const want of path) { let hit = null; for (const [t, x, y] of boxes(d, a, b)) if (t === want) { hit = [x, y]; break; } if (!hit) return null; [a, b] = hit; } return [a, b]; };
  function tracks(d) {
    const out = [];
    for (const [t, a, b] of boxes(d, 0, d.byteLength)) {
      if (t !== 'trak') continue;
      const mdia = box(d, a, b, 'mdia'), hd = mdia && box(d, ...mdia, 'hdlr'), mh = mdia && box(d, ...mdia, 'mdhd'), stbl = mdia && box(d, ...mdia, 'minf', 'stbl');
      if (!hd || !mh || !stbl) continue;
      const kind = str(d, hd[0] + 8), sd = box(d, ...stbl, 'stsd');
      const x = { kind, stbl, scale: d.getUint32(mh[0] + (d.getUint8(mh[0]) ? 20 : 12)), codec: sd && sd[1] - sd[0] >= 16 ? str(d, sd[0] + 12) : '' };
      if (kind === 'vide' && sd && sd[1] - sd[0] >= 8 + 86) {
        const e = sd[0] + 8;
        x.w = d.getUint16(e + 32); x.h = d.getUint16(e + 34); x.depth = d.getUint16(e + 82) & 0xff;
        const col = box(d, e + 86, Math.min(sd[1], e + d.getUint32(e)), 'colr');
        x.mat = col && /^ncl/.test(str(d, col[0])) ? d.getUint16(col[0] + 8) : 0;
      }
      out.push(x);
    }
    return out;
  }
  // 1 フレームごとの、場所と長さ
  function samples(d, t) {
    const get = (n) => box(d, ...t.stbl, n), sz = get('stsz'), sc = get('stsc'), co = get('stco') || get('co64'), tt = get('stts'), ss = get('stss');
    if (!sz || !sc || !co || !tt) return null;
    const wide = !get('stco'), one = d.getUint32(sz[0] + 4), n = d.getUint32(sz[0] + 8), chunks = d.getUint32(co[0] + 4), runs = d.getUint32(sc[0] + 4);
    if (!n || n > 1e6) return null;
    const off = new Float64Array(n), len = new Float64Array(n), key = new Uint8Array(n);
    for (let i = 0; i < n; i++) len[i] = one || d.getUint32(sz[0] + 12 + i * 4);
    let i = 0;
    for (let c = 1, r = 0; c <= chunks && i < n; c++) {
      while (r + 1 < runs && d.getUint32(sc[0] + 8 + (r + 1) * 12) <= c) r++;
      let at = wide ? Number(d.getBigUint64(co[0] + 8 + (c - 1) * 8)) : d.getUint32(co[0] + 8 + (c - 1) * 4);
      for (let k = d.getUint32(sc[0] + 8 + r * 12 + 4); k > 0 && i < n; k--, i++) { off[i] = at; at += len[i]; }
    }
    if (i < n) return null;
    if (ss) for (let k = 0, m = d.getUint32(ss[0] + 4); k < m; k++) { const j = d.getUint32(ss[0] + 8 + k * 4) - 1; if (j < n) key[j] = 1; } else key.fill(1);
    key[0] = 1;
    let sum = 0, cnt = 0;
    for (let k = 0, m = d.getUint32(tt[0] + 4); k < m; k++) { const c = d.getUint32(tt[0] + 8 + k * 8); cnt += c; sum += c * d.getUint32(tt[0] + 12 + k * 8); }
    return { n, off, len, key, fps: sum > 0 ? Math.round(((cnt * t.scale) / sum) * 1e5) / 1e5 : 24 };
  }
  const OURS = { ap4h: 1, ap4x: 1, 'rle ': 1, 'png ': 1, 'raw ': 1 }, MAYBE = { apch: 1, apcn: 1, apcs: 1, apco: 1 };
  // このブラウザが、そのまま再生できるか（ProRes 422：Safari は、音声つきで再生できる）
  const plays = (cc) => { try { return !!document.createElement('video').canPlayType(`video/quicktime; codecs="${cc}"`); } catch { return false; } };
  const codecs = new WeakMap();
  const codecOf = (f) => codecs.get(f) || ''; // 開いたことのある MOV の、映像の形式の名前（読めなかったときの説明に使う）

  let movieId = 1;
  async function open(file, opt = {}) {
    if (!isMov(file)) return null;
    let d, list, t, s;
    try {
      d = await findMoov(file);
      if (!d) return null;
      list = tracks(d);
      const vids = list.filter((x) => x.kind === 'vide');
      if (vids[0]) codecs.set(file, NAMES[vids[0].codec] || vids[0].codec.trim());
      t = vids.find((x) => (OURS[x.codec] || (MAYBE[x.codec] && !plays(x.codec))) && x.w && x.h && (!/^(rle|raw) $/.test(x.codec) || x.depth === 32 || x.depth === 24 || (x.depth === 16 && x.codec === 'rle ')));
      s = t && samples(d, t);
    } catch (e) { console.warn(e); return null; }
    if (!s) return null;
    const group = new Uint32Array(s.n);
    for (let i = 1; i < s.n; i++) group[i] = group[i - 1] + s.key[i];
    const m = { id: movieId++, codec: t.codec, w: t.w, h: t.h, group };
    sendAll({ id: m.id, movie: { file, off: s.off, len: s.len, key: s.key, codec: t.codec, w: t.w, h: t.h, depth: t.depth, mat: t.mat } });
    const seq = window.ImageSequence.makeSequence([file], file.name, s.fps);
    seq.files = new Array(s.n).fill(file); // 何枚目も、同じファイルの中
    seq.last = s.n - 1; seq.size = file.size;
    seq.mov = Object.assign(m, { name: NAMES[t.codec], audio: list.some((x) => x.kind === 'soun'), mode: 'auto', premul: false, guess: null, has: false });
    seq.ahead = POOL; // 同時に頼む枚数
    seq.decode = (i) => post(slotFor(m, i), { id: m.id, i, premul: m.premul });
    // アルファの持ち方を決める：始め・1/4・まん中・3/4 の 4 枚を見る
    const at = [...new Set([0, s.n >> 2, s.n >> 1, (s.n * 3) >> 2])];
    const got = await Promise.all(at.map((i) => post(slotFor(m, i), { id: m.id, i, look: 1 }).catch(() => null)));
    if (got.every((r) => !r)) { sendAll({ id: m.id, drop: 1 }); return null; } // 中身が読めない
    const sum = got.reduce((a, r) => (r ? { semi: a.semi + r.semi, over: a.over + r.over, holes: a.holes + r.holes } : a), { semi: 0, over: 0, holes: 0 });
    m.has = sum.holes > 0; // 透けている所がある
    m.guess = sum.semi > 0 && sum.over <= sum.semi * 0.02 ? 'premul' : 'straight';
    setAlpha(seq, opt.alpha);
    return seq;
  }
  // mode：'auto'（見て決めたもの）・'straight'・'premul'。返り値：絵が変わるか
  function setAlpha(seq, mode) {
    const m = seq.mov, was = m.premul;
    m.mode = mode === 'straight' || mode === 'premul' ? mode : 'auto';
    m.premul = (m.mode === 'auto' ? m.guess : m.mode) === 'premul';
    if (m.premul === was) return false;
    window.ImageSequence.forget(seq);
    return true;
  }

  window.QuickTime = { open, setAlpha, codecOf, isMov };
})();
