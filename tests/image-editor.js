#!/usr/bin/env node
/*
 * 確認：画像編集（image-editor.html）の道具と、本体とのやり取り
 *
 * 使い方：  node tests/image-editor.js [画面写真を入れるフォルダ]
 *   ・Playwright（Chromium）と ffmpeg が要る。素材は、その場で作る（終わったら消す）
 *   ・本体には、まだ呼び出すボタンがないので、本体のページに、同じ呼び出し方（iframe を重ねて open）を、このテストの中で足して確かめる
 *   ・結果は 1 行ずつ OK / NG で出す。NG が 1 つでもあれば、終了コードは 1
 */
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const ROOT = path.resolve(__dirname, '..'), SHOTS = process.argv[2];

let ng = 0;
const check = (name, ok, detail) => { if (!ok) ng++; console.log(`${ok ? 'OK' : 'NG'}  ${name}${!ok && detail !== undefined ? `  -- ${JSON.stringify(detail)}` : ''}`); };
const near = (a, b, t = 3) => a.every((v, i) => Math.abs(v - b[i]) <= t);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-editor-'));
  const png = path.join(dir, 'a.png'), mp4 = path.join(dir, 'a.mp4');
  // 灰色の地に、赤い四角（100,100 から 80×80）と、青い四角（400,200 から 60×60）
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=0x808080:s=640x360,format=rgb24,drawbox=100:100:80:80:0xff0000:fill,drawbox=400:200:60:60:0x0000ff:fill', '-frames:v', '1', png]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4]);
  const br = await chromium.launch(), errors = [];
  try {
    const page = await br.newPage({ viewport: { width: 1400, height: 860 } });
    page.setDefaultTimeout(8000); page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => d.accept());

    // ---- 単独で開く ----
    await page.goto(base + '/image-editor.html');
    const load = async () => { await page.setInputFiles('#file', png); if (await page.isVisible('#ask')) await page.click('#askYes'); await page.waitForFunction(() => window.ImageEditor.test.info().W === 640 && window.ImageEditor.test.info().undo === 0); };
    await load();
    const px = (x, y) => page.evaluate(([x, y]) => [...window.ImageEditor.test.composite().getContext('2d').getImageData(x, y, 1, 1).data], [x, y]);
    const info = () => page.evaluate(() => window.ImageEditor.test.info());
    const at = (x, y) => page.evaluate(([x, y]) => window.ImageEditor.test.toView(x, y), [x, y]);
    const hash = () => page.evaluate(() => { const d = window.ImageEditor.test.composite().getContext('2d').getImageData(0, 0, 640, 360).data; let h = 0; for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) | 0; return h; });
    const drag = async (...pts) => { await page.mouse.move(...await at(...pts[0])); await page.mouse.down(); for (const p of pts.slice(1)) await page.mouse.move(...await at(...p), { steps: 6 }); await page.mouse.up(); };
    const click = async (x, y, mod) => { if (mod) await page.keyboard.down(mod); await page.mouse.click(...await at(x, y)); if (mod) await page.keyboard.up(mod); };
    const tool = (k) => page.keyboard.press(k);
    const button = (name) => page.getByRole('button', { name, exact: true }).click();
    const GREY = [128, 128, 128, 255], RED = [255, 0, 0, 255], BLUE = [0, 0, 255, 255], CLEAR = [0, 0, 0, 0];
    const h0 = await hash();
    check('開いただけでは、絵が変わらない', near(await px(20, 20), GREY, 0) && near(await px(140, 140), RED, 0), [await px(20, 20), await px(140, 140)]);

    await drag([20, 40], [300, 40]);
    check('ブラシで描ける', near(await px(150, 40), [0, 0, 0, 255], 0), await px(150, 40));
    const h1 = await hash();
    await page.keyboard.press('Control+z'); check('元に戻すと、完全に元の絵になる', (await hash()) === h0);
    await page.keyboard.press('Control+Shift+z'); check('やり直せる', (await hash()) === h1);
    await tool('e'); await drag([150, 40], [160, 40]);
    check('描いた線を消すと、下の元の絵が出る', near(await px(155, 40), GREY, 0), await px(155, 40));
    await tool('b'); await click(430, 230, 'Alt'); await click(300, 300);
    check('Alt を押しながらで、色を拾って描ける', near(await px(300, 300), BLUE, 0), await px(300, 300));
    await page.evaluate(() => { const i = [...document.querySelectorAll('#opts input[type=range]')][2]; i.value = 50; i.dispatchEvent(new Event('input')); });
    await drag([20, 320], [200, 320], [20, 320]);
    check('濃さ 50% は、1 回の線の中で重なっても濃くならない', near(await px(100, 320), [64, 64, 192, 255], 3), await px(100, 320));

    await load(); await tool('s'); await click(20, 20, 'Alt'); await drag([90, 140], [190, 140]);
    check('コピースタンプで、赤い四角を灰色で埋められる', near(await px(140, 140), GREY, 2) && near(await px(140, 105), RED, 0), [await px(140, 140), await px(140, 105)]);

    await tool('e'); await page.evaluate(() => { const i = [...document.querySelectorAll('#opts input[type=range]')][1]; i.value = 60; i.dispatchEvent(new Event('input')); });
    await click(140, 140); check('ぼかしのある消しゴムで、埋めた所を消せる', near(await px(140, 140), RED, 3), await px(140, 140));

    await load(); await tool('w'); await click(140, 140);
    check('自動選択で、赤い四角だけを選べる', JSON.stringify((await info()).sel) === JSON.stringify({ x: 100, y: 100, w: 80, h: 80 }), (await info()).sel);
    await tool('b'); await drag([60, 140], [250, 140]);
    check('選んだ所の外には、描かれない', near(await px(140, 140), BLUE, 130) && near(await px(80, 140), GREY, 0) && near(await px(220, 140), GREY, 0), [await px(140, 140), await px(80, 140)]);
    await page.keyboard.press('Control+z'); await page.keyboard.press('Delete');
    check('選んだ所を透明にできる（元の絵のレイヤーに切り替わる）', near(await px(140, 140), CLEAR, 0) && (await info()).active === '元の絵', await px(140, 140));
    await page.keyboard.press('Control+z'); check('透明にしたのを、戻せる', near(await px(140, 140), RED, 0));

    await tool('v'); await drag([140, 140], [240, 170]);
    check('選んだ所を動かせる', near(await px(240, 170), RED, 0) && near(await px(120, 120), CLEAR, 0), [await px(240, 170), await px(120, 120)]);
    await page.keyboard.press('Enter');
    check('動かすと、選択範囲も付いてくる', JSON.stringify((await info()).sel) === JSON.stringify({ x: 200, y: 130, w: 80, h: 80 }), (await info()).sel);
    await page.keyboard.press('Control+z'); check('動かしたのを、完全に戻せる', (await hash()) === h0);
    await tool('v'); await drag([180, 180], [260, 260]); await page.keyboard.press('Enter');
    check('角の点で、2 倍に拡大できる', near(await px(250, 250), RED, 2) && near(await px(270, 270), GREY, 0) && Math.abs((await info()).sel.w - 160) <= 1, (await info()).sel);
    await page.keyboard.press('Control+z'); await tool('v'); await page.keyboard.press('Escape'); check('変形をやめると、完全に元のまま', (await hash()) === h0);

    await tool('m'); await drag([90, 90], [190, 190]); check('四角で選べる', JSON.stringify((await info()).sel) === JSON.stringify({ x: 90, y: 90, w: 100, h: 100 }), (await info()).sel);
    await drag([90, 90], [140, 190], [140, 190]); await page.keyboard.down('Alt'); await drag([90, 90], [120, 190]); await page.keyboard.up('Alt');
    check('Alt を押しながらで、範囲を引ける', JSON.stringify((await info()).sel) === JSON.stringify({ x: 120, y: 90, w: 20, h: 100 }), (await info()).sel);
    await button('切り抜いて新しいレイヤーへ');
    check('切り抜いて新しいレイヤーに分けても、見た目は同じ', (await hash()) === h0 && (await info()).layers.length === 3, await info());
    await tool('l'); await page.keyboard.press('Control+d'); await drag([390, 190], [470, 190], [470, 270], [390, 270]);
    check('なげなわで選べる', near(Object.values((await info()).sel), [390, 190, 80, 80], 2), (await info()).sel);

    await load(); await tool('c');
    const adjust = (label, v) => page.evaluate(([label, v]) => { const i = [...document.querySelectorAll('#opts .sl')].find((e) => e.textContent.startsWith(label)).querySelector('input'); i.value = v; i.dispatchEvent(new Event('input')); }, [label, v]);
    await adjust('明るさ', 50); await page.waitForTimeout(150);
    check('明るさの補正が、すぐ見える', near(await px(20, 20), [192, 192, 192, 255], 1), await px(20, 20));
    await button('やめる'); check('補正をやめると、完全に元のまま', (await hash()) === h0);
    await adjust('鮮やかさ', -100); await button('決定');
    check('鮮やかさ -100 で、白黒になる', near(await px(140, 140), [54, 54, 54, 255], 1), await px(140, 140));
    await page.keyboard.press('Control+z'); check('補正を戻せる', (await hash()) === h0);
    await adjust('青', 100); await page.keyboard.press('Control+z'); await page.keyboard.press('Control+y');
    check('決定前に「戻す」を押しても、やり直せる', near(await px(20, 20), [128, 128, 255, 255], 1), await px(20, 20));
    await page.keyboard.press('Control+z');

    await page.locator('.layer .pick').first().click(); await tool('b'); await drag([20, 20], [100, 20]);
    const h2 = await hash(); await page.click('#lMerge'); check('下と結合しても、見た目は同じ', (await hash()) === h2 && (await info()).layers.length === 1);
    await page.keyboard.press('Control+z'); check('結合を戻せる', (await hash()) === h2 && (await info()).layers.length === 2);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#saveBtn')]);
    check('PNG で保存できる', dl.suggestedFilename() === 'a_edit.png' && fs.statSync(await dl.path()).size > 100, dl.suggestedFilename());

    // ---- 本体から開く ----
    const app = await br.newPage({ viewport: { width: 1400, height: 860 } });
    app.setDefaultTimeout(8000); app.on('pageerror', (e) => errors.push('本体: ' + e.message));
    await app.goto(base + '/index.html');
    const b64 = fs.readFileSync(mp4).toString('base64');
    await app.evaluate(async (b64) => { const f = new File([await (await fetch('data:video/mp4;base64,' + b64)).blob()], 'cut01.mp4', { type: 'video/mp4' }); window.ClipJoiner.addFiles([f], true); }, b64);
    await app.waitForFunction(() => window.ClipJoiner.totalDur > 1.9, null, { timeout: 20000 });
    await app.evaluate(() => { const C = window.ClipJoiner; C.setMode('program'); C.seekProgram(24 / C.settings.fps); });
    await app.waitForTimeout(1500);
    // 本体に足してもらう予定の、呼び出しと同じもの
    await app.evaluate(() => {
      const C = window.ClipJoiner, ov = document.createElement('div'); ov.className = 'lc-overlay'; document.body.append(ov);
      let fr = null;
      C.closeImageEditor = () => { ov.hidden = true; };
      window.openIE = () => {
        const r = C.renderFrame('all'), T = C.state.progT, info = { time: T, timeText: '確認', fps: C.settings.fps, label: r.label, stamp: '00-01-00' };
        window.sent = [...r.canvas.getContext('2d').getImageData(5, 5, 1, 1).data]; ov.hidden = false;
        const send = () => fr.contentWindow.ImageEditor.open(r.canvas, info);
        if (fr) return send();
        fr = document.createElement('iframe'); fr.src = 'image-editor.html'; ov.append(fr);
        fr.addEventListener('load', () => { if (fr.contentWindow.ImageEditor) send(); else fr.contentWindow.addEventListener('imageeditor-ready', send, { once: true }); }, { once: true });
      };
      window.openIE();
    });
    const ie = async () => { const h = await app.waitForSelector('iframe[src="image-editor.html"]'); const f = await h.contentFrame(); await f.waitForFunction(() => window.ImageEditor && window.ImageEditor.test.info().W > 0); return f; };
    const f = await ie();
    check('本体のフレームを受け取れる', (await f.evaluate(() => { const i = window.ImageEditor.test.info(); return i.W === 640 && i.H === 360; })) && (await f.isVisible('#backSec')) && !(await f.isVisible('#openBtn')));
    const paint = async () => { const a = await f.evaluate(() => window.ImageEditor.test.toView(200, 180)), b = await f.evaluate(() => window.ImageEditor.test.toView(440, 180)), box = await (await app.$('iframe[src="image-editor.html"]')).boundingBox(); await app.mouse.move(a[0] + box.x, a[1] + box.y); await app.mouse.down(); await app.mouse.move(b[0] + box.x, b[1] + box.y, { steps: 8 }); await app.mouse.up(); };
    await paint();
    if (SHOTS) await app.screenshot({ path: path.join(SHOTS, 'host.png') });
    await f.click('#closeBtn'); check('置かずに閉じようとすると、確かめる', await f.isVisible('#ask')); await f.click('#askNo');
    check('最初の置き場所は、空いている手前のタイムライン・長さは 1 フレーム', (await f.inputValue('#backTrack')) === 'C' && (await f.inputValue('#backN')) === '1', await f.inputValue('#backTrack'));
    await f.selectOption('#backTrack', 'A'); check('映像のある所は、置けないと知らせる', (await f.isDisabled('#backBtn')) && (await f.innerText('#backMsg')).includes('置けません'), await f.innerText('#backMsg'));
    await f.selectOption('#backTrack', 'C'); await f.click('#backBtn');
    await app.waitForFunction(() => document.querySelector('iframe[src="image-editor.html"]').parentNode.hidden);
    const list = () => app.evaluate(() => { const C = window.ClipJoiner; return C.tracks.find((t) => t.id === 'C').clips.map((c) => ({ gap: !!c.gap, still: !!c.still, n: Math.round(C.clipOutDuration(c) * C.settings.fps), memo: c.memo || '', id: c.id })); });
    let l = await list();
    check('同じ位置に、1 フレームの静止画として置かれる', l.length === 2 && l[0].gap && l[0].n === 24 && l[1].still && l[1].n === 1, l);
    const frame = (d) => app.evaluate(async (d) => { const C = window.ClipJoiner; C.seekProgram((24 + d) / C.settings.fps); await new Promise((r) => setTimeout(r, 900)); return [...C.renderFrame('all').canvas.getContext('2d').getImageData(320, 180, 1, 1).data]; }, d);
    const there = await frame(0), next = await frame(1), prev = await frame(-1);
    check('直したフレームだけに線が出て、前後のフレームには出ない', near(there, [0, 0, 0, 255], 2) && !near(next, [0, 0, 0, 255], 20) && !near(prev, [0, 0, 0, 255], 20), { there, next, prev });
    await frame(0); await app.evaluate(() => window.openIE()); await app.waitForTimeout(300); await paint();
    check('もう一度直すときは、入れ替わると知らせる', (await f.innerText('#backMsg')).includes('入れ替わります'), await f.innerText('#backMsg'));
    await f.click('#backBtn'); await app.waitForFunction(() => document.querySelector('iframe[src="image-editor.html"]').parentNode.hidden);
    const old = l[1].id; l = await list(); check('もう一度置くと、前の静止画と入れ替わる', l.length === 2 && l[1].still && l[1].n === 1 && l[1].id !== old, l);
    await frame(0); await app.evaluate(() => window.openIE()); await app.waitForTimeout(300); await f.selectOption('#backTrack', 'B'); check('手前の絵に隠れるときは、知らせる', (await f.innerText('#backMsg')).includes('隠れる'));
    check('画面のエラーが出ていない', errors.length === 0, errors);
  } finally { await br.close(); server.close(); fs.rmSync(dir, { recursive: true }); }
  process.exit(ng ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
