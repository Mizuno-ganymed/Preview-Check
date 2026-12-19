#!/usr/bin/env node
/*
 * 確認：動画の下準備（primeVideo。iPhone・iPad、または ?prime）の最中に再生を押しても、最初の 1 回で再生が始まる
 *
 *   画面を押すと、まず primeAll が、下準備の済んでいない動画を一瞬だけ動かす。以前は、その動画を「再生中」と数えて、
 *   再生ボタン（Space キーも）の最初の 1 回が「停止」として働き、再生が始まらなかった。
 *
 * 使い方：  node tests/prime-play.js [動画のあるフォルダ]
 *   ・Playwright（Chromium）が要る。動画のフォルダを渡さないときは、ffmpeg で短い MP4 を 3 本作る（終わったら消す）
 *   ・フォルダを渡すときは、音声付きで 3 秒以上の動画を 3 本以上入れておく（名前の順に、先頭の 3 本を使う）
 *   ・結果は 1 行ずつ OK / NG で出す。NG が 1 つでもあれば、終了コードは 1
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

let ng = 0;
function check(name, ok, detail) {
  if (!ok) ng++;
  console.log(`${ok ? 'OK' : 'NG'}  ${name}${!ok && detail !== undefined ? `  -- ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
}

function makeClips() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prime-play-'));
  for (let i = 1; i <= 3; i++) {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=3',
      '-f', 'lavfi', '-i', `sine=frequency=${300 * i}:duration=3`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-shortest', path.join(dir, `clip${i}.mp4`)]);
  }
  return dir;
}

// いまの様子（再生の状態と、各動画が動いているか・消音か・下準備中か）
const snap = (page) => page.evaluate(() => {
  const s = window.ClipJoiner.state;
  const one = (v) => (v ? { run: !v.paused && !v.ended, muted: v.muted, priming: !!v._priming, t: v.currentTime } : null);
  return {
    playing: s.playing, pending: !!s.pendingPlay, mode: s.mode, selectedId: s.selectedId, progT: s.progT,
    btn: document.querySelector('#playBtn').classList.contains('playing'),
    clips: window.ClipJoiner.clips.map((c) => ({ id: c.id, v: one(c.video), pip: one(c.pipVideo) })),
  };
});
const running = (s) => s.clips.filter((c) => c.v.run).map((c) => c.id);
const pipRunning = (s) => s.clips.filter((c) => c.pip && c.pip.run).map((c) => c.id);
const priming = (s) => s.clips.filter((c) => c.v.priming || (c.pip && c.pip.priming)).map((c) => c.id);

// 読み込み直後の下準備が片づいて、全部止まるまで待つ
const waitIdle = (page) => page.waitForFunction(() => window.ClipJoiner.clips.every((c) =>
  c.video.paused && !c.video._priming && (!c.pipVideo || (c.pipVideo.paused && !c.pipVideo._priming))), null, { timeout: 15000 });
// 全部の動画を「下準備がまだ」に戻す。次に画面を押したとき、primeAll が全部の動画の下準備を始める（＝必ず下準備の最中に再生が押される）
const unprime = (page) => page.evaluate(() => {
  for (const c of window.ClipJoiner.clips) for (const v of [c.video, c.pipVideo]) if (v) { v._primed = false; v._primeTries = 0; }
});
const PRESS = {
  click: (page) => page.click('#playBtn'),
  tap: (page) => page.tap('#playBtn'),
  space: (page) => page.keyboard.press('Space'),
};

async function openApp(browser, { iphone = false, query = '' } = {}, clipDir, count = 3) {
  const ctx = await browser.newContext(iphone
    ? { userAgent: IPHONE_UA, isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(`ページのエラーなし（${e.message}）`, false));
  await page.goto('file://' + path.join(ROOT, 'index.html') + query);
  const files = fs.readdirSync(clipDir).filter((f) => /\.(mp4|mov|webm)$/i.test(f)).sort().slice(0, count).map((f) => path.join(clipDir, f));
  // 読み込んだクリップの音声は、はじめは off。ここでは「音の出る動画」の再生を確かめるので、音声on で読み込む設定にしておく
  //   読み込んだ動画は、左の「ソース」に入るだけになった（1210zf）。ここでは、タイムラインのクリップの再生を確かめるので、「タイムラインにも並べる」で読み込む
  await page.evaluate(() => { window.ClipJoiner.settings.clipMuted = false; window.ClipJoiner.settings.autoPlace = true; });
  await page.setInputFiles('#fileInput', files);
  await page.waitForFunction((n) => window.ClipJoiner.clips.length === n && window.ClipJoiner.clips.every((c) => c.ready && c.frameTimes), files.length, { timeout: 30000 });
  await waitIdle(page);
  return { ctx, page };
}

/*
 * 下準備の最中に再生を押す → 再生が始まる → もう一度押す → 止まる
 *   used(s)：再生が使うクリップの id。それ以外の動画が、裏で動いていないことを見る
 */
async function pressPlayWhilePriming(page, label, press, { force = true, pip = false } = {}) {
  if (force) await unprime(page);
  await PRESS[press](page);
  const s0 = await snap(page);
  check(`${label}：最初の 1 回で再生が始まる`, s0.playing && s0.btn, { playing: s0.playing, btn: s0.btn, running: running(s0), priming: priming(s0) });
  const usedId = s0.mode === 'source' ? s0.selectedId : s0.clips[0].id; // コンポジション表示は先頭から（1 本目のクリップ）
  let stray = null, strayPip = null, stopped = null, last = s0;
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(100);
    last = await snap(page);
    if (!last.playing) stopped = stopped || last;
    const r = running(last).filter((id) => id !== usedId);
    if (r.length) stray = stray || { at: i, running: r };
    const pr = pipRunning(last).filter((id) => id !== usedId);
    if (pr.length) strayPip = strayPip || { at: i, running: pr };
  }
  const used = last.clips.find((c) => c.id === usedId);
  check(`${label}：再生が続いている`, !stopped && used.v.run && used.v.t > 0.2, { playing: last.playing, run: used.v.run, t: used.v.t });
  check(`${label}：再生中の動画は、消音が解けている`, used.v.muted === false, { muted: used.v.muted });
  check(`${label}：使っていない動画は、裏で動いていない`, !stray, stray);
  check(`${label}：下準備は残っていない`, priming(last).length === 0, priming(last));
  if (pip) {
    check(`${label}：小窓の元動画は、いまのクリップのものだけが動いている`, !strayPip && used.pip && used.pip.run, { strayPip, pip: used.pip });
    check(`${label}：小窓の元動画は、どれも消音`, last.clips.every((c) => !c.pip || c.pip.muted), last.clips.map((c) => c.pip && c.pip.muted));
  }
  await PRESS[press](page);
  await page.waitForTimeout(300);
  const s1 = await snap(page);
  check(`${label}：もう一度押すと止まり、動いている動画はない`, !s1.playing && !s1.btn && running(s1).length === 0 && pipRunning(s1).length === 0,
    { playing: s1.playing, btn: s1.btn, running: running(s1), pip: pipRunning(s1) });
  await waitIdle(page);
}

(async () => {
  const given = process.argv[2];
  const clipDir = given ? path.resolve(given) : makeClips();
  const browser = await chromium.launch();
  try {
    // ---- 0. 下準備なし（ふつうのパソコンのブラウザ）：これまでどおり、押すと再生、もう一度押すと停止
    {
      const { ctx, page } = await openApp(browser, {}, clipDir);
      await pressPlayWhilePriming(page, '下準備なし ソース表示 クリック', 'click', { force: false });
      await page.evaluate(() => { window.ClipJoiner.setMode('program'); window.ClipJoiner.seekProgram(0); });
      await pressPlayWhilePriming(page, '下準備なし コンポジション表示 Space', 'space', { force: false });
      await ctx.close();
    }

    // ---- 1. パソコンのブラウザ + ?prime：クリックと Space（ソース表示・コンポジション表示・サムネイル表示）
    {
      const { ctx, page } = await openApp(browser, { query: '?prime' }, clipDir);
      await pressPlayWhilePriming(page, '?prime ソース表示 クリック', 'click');
      await pressPlayWhilePriming(page, '?prime ソース表示 Space', 'space');

      // 状態とずれて、動画だけが動いているとき：再生ボタンは「停止」として働く（下準備の最中でも）
      await unprime(page);
      const rogue = await page.evaluate(async () => {
        const v = window.ClipJoiner.clips[1].video;
        v.muted = true; // 画面を押さずに始めるので、消音で
        await v.play();
        return !v.paused && !window.ClipJoiner.state.playing;
      });
      await page.click('#playBtn');
      await page.waitForTimeout(300);
      const s = await snap(page);
      check('状態とずれて動いている動画があるとき：再生ボタンは「停止」として働く', rogue && !s.playing && !s.btn && running(s).length === 0, { rogue, playing: s.playing, running: running(s) });
      await waitIdle(page);
      await page.evaluate(() => window.ClipJoiner.refreshAll()); // 上で変えた消音を、設定どおりに戻す
      await pressPlayWhilePriming(page, '?prime 止めた後の ソース表示 クリック', 'click');

      await page.evaluate(() => { window.ClipJoiner.setMode('program'); window.ClipJoiner.seekProgram(0); });
      await waitIdle(page);
      await pressPlayWhilePriming(page, '?prime コンポジション表示 クリック', 'click');
      await page.evaluate(() => window.ClipJoiner.seekProgram(0));
      await pressPlayWhilePriming(page, '?prime コンポジション表示 Space', 'space');

      // サムネイル表示（元の速さ）：クリップごとの小窓用の動画も、下準備の対象
      await page.click('#ovPip');
      await page.evaluate(() => window.ClipJoiner.seekProgram(0));
      await page.waitForFunction(() => window.ClipJoiner.clips.every((c) => c.pipVideo && c.pipVideo.readyState >= 1), null, { timeout: 15000 });
      await waitIdle(page);
      await pressPlayWhilePriming(page, '?prime コンポジション表示＋サムネイル表示 クリック', 'click', { pip: true });
      await ctx.close();
    }

    // ---- 2. iPhone のふり（ユーザーエージェントとタッチ）：タップとクリック
    {
      const { ctx, page } = await openApp(browser, { iphone: true }, clipDir);
      await pressPlayWhilePriming(page, 'iPhone ソース表示 タップ', 'tap');
      await pressPlayWhilePriming(page, 'iPhone ソース表示 クリック', 'click');
      await page.evaluate(() => { window.ClipJoiner.setMode('program'); window.ClipJoiner.seekProgram(0); });
      await waitIdle(page);
      await pressPlayWhilePriming(page, 'iPhone コンポジション表示 タップ', 'tap');
      await ctx.close();
    }

    // ---- 3. 見つかったときの手順そのまま（下準備を無理に戻さない）：2 本読み込み、0.8 秒待って、再生を押す。3 回
    for (let i = 1; i <= 3; i++) {
      const { ctx, page } = await openApp(browser, { iphone: true }, clipDir, 2);
      await page.waitForTimeout(800);
      await pressPlayWhilePriming(page, `iPhone 読み込み直後（${i} 回目） クリック`, 'click', { force: false });
      await ctx.close();
    }

    /*
     * ---- 4. 下準備の片づけ（primeVideo の settle）：その間に再生が始まっていたとき
     *   ふつうは、再生を始める前に下準備をやめる（cancelPrimes）ので、ここは通らない。念のための守りを、状態を直接書き換えて確かめる。
     *   再生が使っている動画（選んでいるクリップ）は、そのまま。使っていない動画（別のクリップ）は、止める
     */
    {
      const { ctx, page } = await openApp(browser, { query: '?prime' }, clipDir);
      await unprime(page);
      const started = await page.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true })); // primeAll：全部の下準備が始まる
        const n = window.ClipJoiner.clips.filter((c) => c.video._priming).length;
        window.ClipJoiner.state.playing = true; // cancelPrimes を通さずに「再生中」にする
        return n;
      });
      await page.waitForFunction(() => window.ClipJoiner.clips.every((c) => !c.video._priming), null, { timeout: 15000 });
      await page.waitForTimeout(200);
      const s = await snap(page);
      const other = s.clips.filter((c) => c.id !== s.selectedId);
      check('片づけ：全部の動画の下準備が始まっていた', started === s.clips.length, started);
      check('片づけ：再生が使っていない動画は、止まっている', other.every((c) => !c.v.run), running(s));
      check('片づけ：再生が使っている動画は、止めていない', s.clips.find((c) => c.id === s.selectedId).v.run, running(s));
      await page.evaluate(() => window.ClipJoiner.stop());
      await ctx.close();
    }
  } finally {
    await browser.close();
    if (!given) fs.rmSync(clipDir, { recursive: true, force: true });
  }
  console.log(ng ? `\nNG が ${ng} 件あります` : '\nすべて OK');
  process.exit(ng ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
