#!/usr/bin/env node
/*
 * 確認：画像編集の「生成塗りつぶし」のうち、「このブラウザの中（消すだけ）」（image-editor-worker.js と models/lama-int4-int8）
 *
 * 使い方：  node tests/image-editor-erase.js [できた絵を入れるフォルダ]
 *   ・Playwright（Chromium）が要る。本物の AI モデルを動かすので、1 分ほどかかる。素材は、ページの中で描く
 *   ・答えのわかっている絵に、消したい物を描き足して、消したあとが答えに近いかを見る
 */
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.resolve(__dirname, '..'), SHOTS = process.argv[2];
let ng = 0;
const check = (name, ok, detail) => { if (!ok) ng++; console.log(`${ok ? 'OK' : 'NG'}  ${name}${detail !== undefined ? `  -- ${JSON.stringify(detail)}` : ''}`); };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
const server = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
// 空のグラデーション・地面・柱。extra があれば、消したい物を足す
const draw = (w, h, extra) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), s = g.createLinearGradient(0, 0, 0, h * 0.7);
  s.addColorStop(0, '#6ea8ea'); s.addColorStop(1, '#b8d2f0'); g.fillStyle = s; g.fillRect(0, 0, w, h); g.fillStyle = '#82828a'; g.fillRect(0, h * 0.7, w, h * 0.3); g.fillStyle = '#3c323c'; g.fillRect(0, h * 0.7 - 2, w, 3);
  for (let x = 40; x < w; x += 110) { g.fillStyle = '#d6be9e'; g.fillRect(x, h * 0.45, 26, h * 0.25); g.strokeStyle = '#3c323c'; g.lineWidth = 2; g.strokeRect(x, h * 0.45, 26, h * 0.25); }
  if (extra) { g.fillStyle = extra.color; g.fillRect(...extra.rect); }
  return c;
};

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`, br = await chromium.launch(), errors = [];
  const erase = async (name, w, h, extra, sel, after) => {
    const page = await (await br.newContext({ viewport: { width: 1400, height: 860 } })).newPage(), out = [];
    page.setDefaultTimeout(8000); page.on('pageerror', (e) => errors.push(name + '：' + e.message)); page.on('request', (q) => { if (!q.url().startsWith(base) && !/^(blob|data):/.test(q.url())) out.push(q.url()); }); page.on('request', (q) => { if (q.method() !== 'GET') out.push(q.method() + ' ' + q.url()); });
    await page.goto(base + '/image-editor.html');
    await page.evaluate(`window.draw = ${draw}`);
    await page.evaluate(async ([w, h, extra]) => { const b = await new Promise((r) => draw(w, h, extra).toBlob(r)); await ImageEditor.openFile(new File([b], 'x.png', { type: 'image/png' })); }, [w, h, extra]);
    await page.waitForFunction((w) => ImageEditor.test.info().W === w, w);
    const at = (x, y) => page.evaluate(([x, y]) => ImageEditor.test.toView(x, y), [x, y]);
    await page.keyboard.press('m'); await page.mouse.move(...await at(sel[0], sel[1])); await page.mouse.down(); await page.mouse.move(...await at(sel[0] + sel[2], sel[1] + sel[3]), { steps: 4 }); await page.mouse.up();
    await page.keyboard.press('f'); await page.selectOption('#genWho', 'local');
    check(`${name}：指示の欄や、設定は出ない`, !(await page.isVisible('#genText')) && !(await page.isVisible('text=設定…')));
    const go = async () => { await page.click('#genMake'); }, t0 = Date.now();
    await go(); const steps = new Set(); await page.waitForFunction(() => /描いて|か所め/.test(document.getElementById('genMsg').textContent), null, { timeout: 60000 }); steps.add(await page.innerText('#genMsg'));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `erase_${name}_busy.png`) });
    await page.waitForFunction(() => !document.getElementById('genDlg').open || document.getElementById('genMsg').classList.contains('warn'), null, { timeout: 100000 });
    check(`${name}：最後まで動く`, !(await page.isVisible('#genDlg')), { sec: Math.round((Date.now() - t0) / 1000), msg: [...steps] });
    const d = await page.evaluate(([w, h, extra, sel]) => {
      const A = ImageEditor.test.composite().getContext('2d').getImageData(0, 0, w, h).data, C = draw(w, h).getContext('2d').getImageData(0, 0, w, h).data, I = draw(w, h, extra).getContext('2d').getImageData(0, 0, w, h).data; let was = 0, now = 0, n = 0, out = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, inside = x >= sel[0] - 1 && y >= sel[1] - 1 && x <= sel[0] + sel[2] && y <= sel[1] + sel[3]; for (let k = 0; k < 3; k++) { if (inside) { was += Math.abs(I[i + k] - C[i + k]); now += Math.abs(A[i + k] - C[i + k]); n++; } else if (A[i + k] !== I[i + k]) out++; } }
      return { was: +(was / n).toFixed(2), now: +(now / n).toFixed(2), out };
    }, [w, h, extra, sel]);
    check(`${name}：消した所が、物を描く前の絵に近い（答えとのずれ）`, d.now < 4 && d.now < d.was / 8, d);
    check(`${name}：選んだ所の外は、元のまま`, d.out === 0, d.out);
    check(`${name}：外には、何も送らない`, !out.length, out);
    const i = await page.evaluate(() => ImageEditor.test.info()); check(`${name}：新しいレイヤーに入る`, i.layers.length === 3 && i.active.startsWith('生成') && i.active.endsWith('消去'), i.active);
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, `erase_${name}.png`), Buffer.from((await page.evaluate(() => ImageEditor.test.composite().toDataURL())).split(',')[1], 'base64'));
    if (after) await after(page, go);
    await page.close();
  };
  try {
    await Promise.all([
      erase('まとまった物', 640, 360, { color: '#dc3c50', rect: [212, 60, 40, 60] }, [204, 52, 56, 76], async (page, go) => {
        await page.keyboard.press('Control+z'); await go(); await page.waitForFunction(() => /描いて/.test(document.getElementById('genMsg').textContent)); await page.click('#genNo'); await page.waitForTimeout(500);
        check('計算の途中で中止できて、絵は変わらない', (await page.evaluate(() => ImageEditor.test.info())).layers.length === 2 && !(await page.isVisible('#genDlg')));
      }),
      erase('細長い線', 900, 300, { color: '#282832', rect: [200, 60, 440, 3] }, [196, 54, 448, 15]), // 512 より広い絵で、2 か所に分けて直す
    ]);
    check('ページのエラーがない', !errors.length, errors);
  } finally { await br.close(); server.close(); }
  console.log(ng ? `\nNG が ${ng} 件` : '\nすべて OK'); process.exit(ng ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
