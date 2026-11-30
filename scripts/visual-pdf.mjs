// PDF driver: page controls (buttons, click-to-type input, wheel), text layer in INTERACT,
// and the shield invariant in BOARD mode. Screenshots + DOM facts to .visual/.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
let ctx_boardZoomBefore = null, ctx_interactCanvasBefore = null, ctx_selection = null, ctx_selection2 = null, ctx_selection3 = null, ctx_shieldTop = null, ctx_spanTexts = null;
let ctx_noTextHint = null, ctx_textLayer = null, ctx_interactCanvasAfter = null, ctx_aspect = null, ctx_alt = null;
let ctx_hlBoxes0 = null, ctx_hl = null, ctx_hl2 = null, ctx_hlBefore = null, ctx_hlAfter = null, ctx_hlAlign = null, ctx_hlOnPage3 = null, ctx_hlAfterDelete = null, ctx_hlAfterUndo = null, ctx_hlHide = null, ctx_hlAfterReload = null, ctx_hlReloadAlign = null, ctx_hlSaved = null;

const proj = join(out, 'project');
mkdirSync(join(proj, 'build'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css', 'pdf.worker.min.mjs']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));
mkdirSync(join(proj, 'media'), { recursive: true });
mkdirSync(join(proj, 'fixtures'), { recursive: true });
for (const f of ['three-pages-text.pdf']) copyFileSync(join(root, 'test/fixtures', f), join(proj, 'fixtures', f));

const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stderr.on('data', (d) => { serverLog += d; });
await waitFor(`http://127.0.0.1:${port}/`, 8000);

const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

async function shot(name) {
  const file = join(out, `${name.replace(/^(\d+)-/, (_, n) => n.padStart(2, '0') + '-')}.png`);
  await page.screenshot({ path: file });
  return file;
}
const facts = () => page.evaluate(() => {
  const { store, board } = document.getElementById('app').__pinboard;
  const it = store.tab.items.find((i) => i.type === 'pdf');
  const w = it && document.querySelector(`.item[data-id="${it.id}"]`);
  const view = it && board.views.get(it.id);
  const tl = w && w.querySelector('.textLayer');
  const spans = tl ? [...tl.querySelectorAll('span')] : [];
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const canvas = w && w.querySelector('canvas');
  return {
    mode: document.querySelector('.status-mode')?.textContent,
    interacted: board.interacted,
    page: it?.page,
    numPages: view?.numPages,
    label: w?.querySelector('.pdf-label')?.textContent,
    prevDisabled: w?.querySelector('.pdf-prev')?.disabled,
    nextDisabled: w?.querySelector('.pdf-next')?.disabled,
    editing: w?.querySelector('.item-pdf-controls')?.classList.contains('editing'),
    inputValue: w?.querySelector('.pdf-input')?.value,
    textLayer: tl ? { spans: spans.length, box: box(tl) } : null,
    canvasBox: box(canvas),
    firstSpan: spans[0] ? { text: spans[0].textContent, box: box(spans[0]) } : null,
    hint: w?.querySelector('.item-pdf-nohint')?.textContent || null,
    history: store.history.stack.map((c) => c.label),
    toast: document.querySelector('.toast')?.textContent || null,
    item: it ? { x: Math.round(it.x), y: Math.round(it.y), w: Math.round(it.w), h: Math.round(it.h) } : null,
  };
});
async function checkpoint(name, question, expected, actions) {
  const ctx = { name, question, expected };
  try { await actions(ctx); await sleep(350); ctx.file = await shot(name); ctx.facts = await facts(); ctx.pass = true; }
  catch (e) { ctx.pass = false; ctx.error = String(e); }
  report.push(ctx);
  console.log(`${ctx.pass ? '✓' : '✗'} ${name}${ctx.error ? ' — ' + ctx.error : ''}`);
}
async function dropFiles(paths, x, y) {
  await page.evaluate(async ({ paths, x, y }) => {
    const dt = new DataTransfer();
    for (const p of paths) { const buf = await (await fetch(p)).arrayBuffer(); dt.items.add(new File([buf], p.split('/').pop())); }
    const t = document.getElementById('app');
    t.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    t.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  }, { paths, x, y });
}
// Screen rect of the rendered canvas — mouse input needs screen coords, and the item's
// x/y are BOARD coords which no longer match the screen once the camera has zoomed/panned.
const pageCentre = async () => (await facts()).canvasBox;

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');

await checkpoint('1-pdf-dropped', 'Is a white PDF page on the board with a small dark page indicator in its TOP-RIGHT reading "1 / 3" with ‹ and › arrows?', 'page 1, label "1 / 3", prev disabled', async () => {
  await dropFiles(['/fixtures/three-pages-text.pdf'], 200, 200);
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.trim().length > 0, null, { timeout: 10000 });
});

await checkpoint('2-next-button', 'Does the page indicator now read "2 / 3"? Is the page content different from before?', 'page 2, label "2 / 3"', async () => {
  // Controls sit top-right; click the › button.
  await page.evaluate(() => document.querySelector('.pdf-next').click());
});

await checkpoint('3-label-to-input', 'After clicking the "2 / 3" text: has it turned into a small text input showing "2"?', 'editing, inputValue 2', async () => {
  await page.evaluate(() => document.querySelector('.pdf-label').click());
  await sleep(100);
});

await checkpoint('4-input-jump', 'After typing 1 and pressing Enter: does the indicator read "1 / 3"?', 'page 1, not editing', async () => {
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
});

await checkpoint('5-input-clamp', 'After clicking the label, typing 99 and Enter: is the page clamped to 3 / 3 (not blank or broken)?', 'page 3 (clamped)', async () => {
  await page.evaluate(() => document.querySelector('.pdf-label').click());
  await sleep(100);
  await page.keyboard.type('99');
  await page.keyboard.press('Enter');
});

await checkpoint('6-input-escape-cancels', 'After clicking the label, typing 1 then Escape: does the indicator still read "3 / 3" and is the input gone?', 'page 3, not editing', async () => {
  await page.evaluate(() => document.querySelector('.pdf-label').click());
  await sleep(100);
  await page.keyboard.type('1');
  await page.keyboard.press('Escape');
});

await checkpoint('7-wheel-board-zooms', 'In BOARD mode, scrolling the wheel over the PDF: did the board zoom (the page got bigger) and the page number stay at 3?', 'page still 3, canvas bigger', async () => {
  ctx_boardZoomBefore = (await facts()).canvasBox;
  const it = await pageCentre();
  await page.mouse.move(it.x + it.w / 2, it.y + it.h / 2);
  await page.mouse.wheel(0, -200);
  await sleep(250);
});

await checkpoint('8-interact-no-text-hint', 'Page 3 is a scanned page with no text. After double-clicking it: does the badge read INTERACT, and is the one-line hint "No selectable text on this page." shown near the TOP of the page (just under the page controls), fully visible?', 'INTERACT, hint shown at top, 0 spans', async () => {
  const c = await pageCentre();
  await page.mouse.dblclick(c.x + c.w / 2, c.y + c.h * 0.4);
  await page.waitForFunction(() => document.documentElement.dataset.interact === '1', null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelector('.item-pdf-nohint'), null, { timeout: 8000 });
  ctx_noTextHint = await page.evaluate(() => {
    const h = document.querySelector('.item-pdf-nohint'); const r = h.getBoundingClientRect();
    const canvas = document.querySelector('.item-pdf-canvas').getBoundingClientRect();
    return { text: h.textContent.trim(), atTop: (r.top - canvas.top) / canvas.height, spans: document.querySelectorAll('.item-pdf .textLayer span').length };
  });
});

await checkpoint('8b-interact-textlayer', 'Wheel up once over the page to go back to page 2 (a text page): is the hint GONE, does the page look like a normal text page in INTERACT (amber outline, crisp text, page controls reading 2 / 3), with real text spans present?', 'page 2, hint gone, spans > 0', async () => {
  const c = await pageCentre();
  await page.mouse.move(c.x + c.w / 2, c.y + c.h * 0.4);
  await page.mouse.wheel(0, -120); // wheel up = previous page (deltaY < 0), as in checkpoint 9
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('2'), null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 8000 });
  ctx_textLayer = await page.evaluate(() => ({
    hint: !!document.querySelector('.item-pdf-nohint'),
    spans: document.querySelectorAll('.item-pdf .textLayer span').length,
    label: document.querySelector('.pdf-label').textContent.trim(),
  }));
});

await checkpoint('9-wheel-interact-flips', 'With the badge still INTERACT, scrolling the wheel DOWN over the PDF: does the page indicator change to 3 / 3 and does the board NOT zoom (canvas same size)?', 'page 3, canvas same size', async () => {
  ctx_interactCanvasBefore = (await facts()).canvasBox;
  const c = await pageCentre();
  await page.mouse.move(c.x + c.w / 2, c.y + c.h * 0.4);
  await page.mouse.wheel(0, 120); // wheel down = next page (deltaY > 0)
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('3'), null, { timeout: 6000 });
  // Page 3 is the scanned page: no spans by design. Wait for its hint instead, and
  // record the canvas size so "the board did NOT zoom" is a fact, not an assumption.
  await page.waitForFunction(() => document.querySelector('.item-pdf-nohint'), null, { timeout: 6000 });
  // Fact, not assumption: the board must NOT have zoomed (wheel was consumed by the PDF).
  ctx_interactCanvasAfter = (await facts()).canvasBox;
  if (Math.abs(ctx_interactCanvasAfter.w - ctx_interactCanvasBefore.w) > 1) throw new Error(`board zoomed on INTERACT wheel: ${ctx_interactCanvasBefore.w} -> ${ctx_interactCanvasAfter.w}`);
});

await checkpoint('9b-wheel-interact-back', 'Scrolling the wheel UP over the PDF: does the indicator change back to 2 / 3, with real text spans again?', 'page 2, spans > 0', async () => {
  const c = await pageCentre();
  await page.mouse.move(c.x + c.w / 2, c.y + c.h * 0.4);
  await page.mouse.wheel(0, -120); // wheel up = previous page (deltaY < 0)
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('2'), null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 6000 });
});

// 9b already left us on page 2 with a live text layer — the selection test starts here.
// (An extra .pdf-prev click here would go to page 1 and race its re-render.)

await checkpoint('10-text-select', 'Is a full sentence of text on the page visibly SELECTED (highlighted in blue)? What does the selected text say?', 'selection == first span text', async () => {
  // Drag across the FIRST span only: press INSIDE the span (a press on the canvas under
  // it anchors a selection that is not text), sweep to its end. Screen coordinates.
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, text: el.textContent }; }));
  if (!boxes.length) throw new Error('no text spans to select');
  const first = boxes[0];
  ctx_spanTexts = boxes.map((b) => b.text);
  const y = first.y + first.h / 2;
  await page.mouse.move(first.x + 4, y);
  await page.mouse.down();
  await page.mouse.move(first.x + first.w - 4, y, { steps: 10 });
  await page.mouse.up();
  ctx_selection = await page.evaluate(() => window.getSelection().toString());
});

await checkpoint('10b-select-two-lines', 'Drag from the first sentence to the second. NOTE: two separate lines may or may not both select — report which. (DOM records the exact selection.)', 'records selection (single- or multi-line)', async () => {
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, text: el.textContent }; }));
  const a = boxes[0], b = boxes[boxes.length - 1];
  await page.mouse.move(a.x + 4, a.y + a.h / 2);
  await page.mouse.down();
  // Sweep to the end of line 1, back to the start of the column, then along line 2 —
  // a path a real pointer takes; a straight diagonal leaves the text between lines.
  await page.mouse.move(a.x + a.w - 4, a.y + a.h / 2, { steps: 6 });
  await page.mouse.move(a.x + 4, a.y + a.h + 2, { steps: 4 });
  await page.mouse.move(b.x + b.w - 4, b.y + b.h / 2, { steps: 8 });
  await page.mouse.up();
  ctx_selection2 = await page.evaluate(() => window.getSelection().toString());
});

await checkpoint('10c-board-mode-not-selectable', 'After a click on empty board the badge reads BOARD. Drag across where the text was: is NOTHING selected and no text layer present?', 'textLayer gone, selection ""', async () => {
  await page.mouse.click(60, 740);
  await sleep(150);
  const c = await pageCentre();
  await page.mouse.move(c.x + 80, c.y + 120);
  await page.mouse.down();
  await page.mouse.move(c.x + c.w - 80, c.y + 180, { steps: 10 });
  await page.mouse.up();
  ctx_selection3 = await page.evaluate(() => ({ sel: window.getSelection().toString(), textLayer: !!document.querySelector('.item-pdf .textLayer'), interact: document.documentElement.dataset.interact }));
});

await checkpoint('11-exit-interact-removes-textlayer', 'Is the badge BOARD? (DOM: is the text layer gone and does elementFromPoint over the page return the shield?)', 'BOARD, textLayer null, shield on top', async () => {
  ctx_shieldTop = await page.evaluate(() => {
    const c = document.querySelector('.item-pdf-canvas').getBoundingClientRect();
    // Left third / upper third of the page: over the canvas, clear of the rail (right).
    const x = c.left + c.width * 0.25, y = c.top + c.height * 0.25;
    const el = document.elementFromPoint(x, y);
    return { textLayerGone: !document.querySelector('.item-pdf .textLayer'), top: el?.className, probed: [Math.round(x), Math.round(y)] };
  });
});

await checkpoint('12-ctrl-pagedown-key', 'Select the PDF (single click) and press Ctrl+PageDown: does the indicator read 3 / 3?', 'page 3', async () => {
  const it = await pageCentre();
  await page.mouse.click(it.x + it.w / 2, it.y + it.h * 0.4);
  await sleep(100);
  await page.keyboard.press('Control+PageDown');
});


// ======================= HIGHLIGHTS (Phase 5) =======================
// Start from a clean, known state: reload (camera back to 1, nothing interacted), then
// go to page 2 (has text) and enter INTERACT. Earlier checkpoints leave the board zoomed.
await sleep(1300);
await page.reload();
await page.waitForSelector('.status-mode');
await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.trim().length > 0, null, { timeout: 10000 });
// Navigate to page 2 by typing the number: works from any page (the saved page may
// already be the last one, where › is disabled).
await page.evaluate(() => document.querySelector('.pdf-label').click());
await page.keyboard.type('2');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('2'), null, { timeout: 6000 });
// Leave a neutral state: close any open input, then click empty board well clear of
// the (zoomed) page — bottom-left corner — so nothing is selected or interacted.
await page.keyboard.press('Escape');
await page.evaluate(() => document.activeElement?.blur?.());
await sleep(100);
await page.mouse.click(20, 780);
await sleep(200);

const hlFacts = () => page.evaluate(() => {
  const { store, board, draw } = document.getElementById('app').__pinboard;
  const it = store.tab.items.find((i) => i.type === 'pdf');
  const boxes = [...document.querySelectorAll('.item-pdf-highlights .item-pdf-highlight')].map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), bg: el.style.background, id: el.dataset.id }; });
  return { page: it.page, highlights: JSON.parse(JSON.stringify(it.highlights || [])), boxes, color: draw.color, history: store.history.stack.map((c) => c.label), hidden: document.getElementById('app').dataset.hidden, mode: document.querySelector('.status-mode').textContent, interacted: board.interacted === it.id };
});
async function dragSelectSpan(idx = 0) {
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }));
  const a = boxes[idx];
  const y = a.y + a.h / 2;
  await page.mouse.move(a.x + 4, y); await page.mouse.down();
  await page.mouse.move(a.x + a.w - 4, y, { steps: 10 }); await page.mouse.up();
  return boxes;
}

// ---- Alt-hold: the modifier must do what INTERACT does for a PDF (build the text
// layer AND unlock the ancestor user-select chain), without touching persistent state.
await page.evaluate(() => document.getElementById('app').__pinboard.board.setInteracted(null));
await page.evaluate(() => window.getSelection().removeAllRanges());
await checkpoint('15-alt-hold-selects', 'Hold Alt over the PDF and drag from inside line 1 to inside line 2: is that text selected (blue), exactly as it would be in INTERACT?', 'selection spans 2 lines, mode still BOARD', async () => {
  // Park the camera so the whole page is inside the viewport and clear of the tab rail:
  // the pointer must stay ON the item for the whole drag (leaving it ends hover-interact
  // and tears the text layer down mid-drag, which is correct Alt behaviour).
  await page.evaluate(() => { const { board } = document.getElementById('app').__pinboard; board.camera.scale = 0.5; board.camera.x = 40; board.camera.y = 40; board.applyCamera(); });
  await sleep(150);
  await page.keyboard.down('Alt');
  const c = await pageCentre();
  await page.mouse.move(c.x + c.w * 0.5, c.y + c.h * 0.5); await sleep(350);
  const S = await page.evaluate(() => [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }));
  ctx_alt = { spans: S.length, dataInteract: await page.evaluate(() => document.documentElement.dataset.interact), bodyUS: await page.evaluate(() => getComputedStyle(document.body).userSelect) };
  if (S.length < 2) throw new Error('Alt-hold did not build the text layer: spans=' + S.length);
  // This fixture has two lines per page: drag from inside line 1 to the end of line 2.
  // Stay well inside the page on both ends (the right end of a line can be near the item edge).
  await page.mouse.move(S[0].x + 30, S[0].y + S[0].h / 2); await page.mouse.down(); await page.mouse.move(S[1].x + S[1].w * 0.6, S[1].y + S[1].h / 2, { steps: 20 }); await page.mouse.up(); await sleep(80);
  ctx_alt.selected = await page.evaluate(() => window.getSelection().toString());
  ctx_alt.lines = ctx_alt.selected.split('\n').filter(Boolean).length;
  ctx_alt.mode = await page.evaluate(() => document.querySelector('.status-mode').textContent);
  if (ctx_alt.lines < 2) throw new Error('Alt-hold drag selected ' + ctx_alt.lines + ' lines: ' + JSON.stringify(ctx_alt.selected));
});
await checkpoint('15b-alt-release-restores', 'Release Alt: is the text layer gone and the shield back (the item is "behind glass" again)?', 'spans 0, shield auto, data-interact 0', async () => {
  await page.keyboard.up('Alt'); await sleep(300);
  ctx_alt.after = await page.evaluate(() => { const w = document.querySelector('.item'); return { spans: document.querySelectorAll('.item-pdf .textLayer span').length, shieldPE: getComputedStyle(w.querySelector('.item-shield')).pointerEvents, wrapInteract: w.classList.contains('interact'), dataInteract: document.documentElement.dataset.interact, mode: document.querySelector('.status-mode').textContent }; });
  const a = ctx_alt.after;
  if (a.spans !== 0 || a.shieldPE !== 'auto' || a.wrapInteract || a.dataInteract !== '0') throw new Error('Alt release did not restore BOARD: ' + JSON.stringify(a));
  await page.evaluate(() => window.getSelection().removeAllRanges());
});

await checkpoint('20-hl-enter-interact', 'Double-click the PDF (page 2): does the badge read INTERACT with the amber outline?', 'INTERACT', async () => {
  // Reset the camera so the page fits and geometry is predictable for the resize test.
  await page.evaluate(() => { const { board } = document.getElementById('app').__pinboard; board.camera.x = 0; board.camera.y = 0; board.camera.scale = 1; board.applyCamera(); });
  await sleep(200);
  const c = await pageCentre();
  await page.mouse.dblclick(c.x + c.w * 0.5, c.y + c.h * 0.3);
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 8000 });
});

await checkpoint('21-hl-select-and-H', 'Select the FIRST sentence and press H: is a translucent RED/yellow box drawn exactly over that sentence?', '1 highlight, page 2, box on span 0', async () => {
  ctx_hlBoxes0 = await dragSelectSpan(0);
  await page.keyboard.press('h');
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf-highlights .item-pdf-highlight').length > 0, null, { timeout: 4000 });
  ctx_hl = await hlFacts();
});

await checkpoint('22-hl-second-line', 'Select the SECOND sentence and press H: are there now TWO highlighted sentences?', '2 highlights', async () => {
  await dragSelectSpan(1);
  await page.keyboard.press('h');
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf-highlights .item-pdf-highlight').length >= 2, null, { timeout: 4000 });
  ctx_hl2 = await hlFacts();
});

await checkpoint('23-hl-survives-resize', 'The PDF was resized by dragging a corner grip (NO Shift): is it still the same shape (not squashed), and do the highlights STRETCH with the page and still sit exactly on their sentences?', 'aspect preserved; boxes scale up, same count, dx <= 1 from spans', async () => {
  ctx_hlBefore = await hlFacts();
  // REAL grip drag, no Shift — the gesture that used to squash the item and slide the
  // highlights off. (Resizing via the model hid that bug; this must not.)
  await page.evaluate(() => { const { board } = document.getElementById('app').__pinboard; board.setInteracted(null); board.camera.scale = 0.55; board.camera.x = 10; board.camera.y = 10; board.applyCamera(); });
  await sleep(150);
  const c0 = await pageCentre();
  await page.mouse.click(c0.x + c0.w * 0.5, c0.y + c0.h * 0.5);   // select → grips
  await sleep(120);
  const aspectBefore = await page.evaluate(() => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf'); return it.w / it.h; });
  const grip = await page.evaluate(() => { const g = document.querySelector('.handle.grip-se'); const r = g.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  // Drag mostly DOWNWARD: before the fix this changed the aspect (w tracked dx, h tracked dy).
  await page.mouse.move(grip.x, grip.y); await page.mouse.down();
  await page.mouse.move(grip.x + 30, grip.y + 170, { steps: 24 }); await page.mouse.up();
  await sleep(500);
  const aspectAfter = await page.evaluate(() => { const it = document.getElementById('app').__pinboard.store.tab.items.find((i) => i.type === 'pdf'); return it.w / it.h; });
  ctx_aspect = { before: +aspectBefore.toFixed(4), after: +aspectAfter.toFixed(4) };
  if (Math.abs(aspectAfter - aspectBefore) / aspectBefore > 0.005) throw new Error(`aspect changed on plain grip drag: ${aspectBefore.toFixed(4)} -> ${aspectAfter.toFixed(4)}`);
  // Back to INTERACT so the text layer exists, and compare each box with its span.
  const c1 = await pageCentre();
  await page.mouse.dblclick(c1.x + c1.w * 0.5, c1.y + c1.h * 0.3);
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 8000 });
  await sleep(300);
  ctx_hlAfter = await hlFacts();
  ctx_hlAlign = await page.evaluate(() => {
    const spans = [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const boxes = [...document.querySelectorAll('.item-pdf-highlight')].map((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    return boxes.map((b) => { const m = spans.find((sp) => Math.abs(sp.y - b.y) <= 3); return { box: { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.w.toFixed(1) }, dx: m ? +(b.x - m.x).toFixed(1) : null, dw: m ? +(b.w - m.w).toFixed(1) : null }; });
  });
  if (ctx_hlAlign.some((a) => a.dx === null || Math.abs(a.dx) > 1)) throw new Error('highlight off its span after grip resize: ' + JSON.stringify(ctx_hlAlign));
});

await checkpoint('24-hl-survives-page-flip', 'Click › to go to page 3 then ‹ back to page 2: are both highlights still drawn on page 2 (and none on page 3)?', '2 on page 2, 0 on page 3', async () => {
  await page.evaluate(() => document.querySelector('.pdf-next').click());
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('3'), null, { timeout: 6000 });
  await sleep(300);
  ctx_hlOnPage3 = (await hlFacts()).boxes.length;
  await page.evaluate(() => document.querySelector('.pdf-prev').click());
  await page.waitForFunction(() => document.querySelector('.pdf-label')?.textContent?.startsWith('2'), null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf-highlights .item-pdf-highlight').length >= 2, null, { timeout: 6000 });
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 8000 });
});

await checkpoint('25-hl-click-deletes', 'Click ON the first highlighted sentence: does that highlight disappear while the second remains?', '1 highlight left', async () => {
  const b = (await hlFacts()).boxes[0];
  await page.mouse.click(b.x + b.w / 2, b.y + b.h / 2);
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf-highlights .item-pdf-highlight').length === 1, null, { timeout: 4000 });
  ctx_hlAfterDelete = await hlFacts();
});

await checkpoint('26-hl-undo-restores', 'Press Ctrl+Z: is the deleted highlight BACK?', '2 highlights again', async () => {
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf-highlights .item-pdf-highlight').length >= 2, null, { timeout: 4000 });
  ctx_hlAfterUndo = await hlFacts();
});

await checkpoint('27-hl-redo-removes', 'Press Ctrl+Shift+Z (redo): is it removed again?', '1 highlight', async () => {
  await page.keyboard.press('Control+Shift+z');
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf-highlights .item-pdf-highlight').length === 1, null, { timeout: 4000 });
});

await checkpoint('28-hl-H-without-selection-hides', 'Press H with NO text selected: does the chrome (rail, status, toolbar) slide away (hidden mode) and NO new highlight appear?', 'hidden=1, still 1 highlight', async () => {
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.keyboard.press('h');
  await sleep(400);
  ctx_hlHide = await hlFacts();
  await page.keyboard.press('h'); // un-hide for subsequent checkpoints
  await sleep(400);
});

await checkpoint('29-hl-persist-reload', 'Reload the page: is the remaining highlight still drawn, full size, on its sentence on page 2?', '1 highlight after reload, box > 100px wide, on its span', async () => {
  await sleep(1300);
  await page.reload();
  await page.waitForSelector('.status-mode');
  // Wait for a box that has REAL size (a 0×0 box after a fresh mount was a real bug).
  await page.waitForFunction(() => [...document.querySelectorAll('.item-pdf-highlight')].some((el) => el.getBoundingClientRect().width > 100), null, { timeout: 10000 });
  ctx_hlAfterReload = await hlFacts();
  // Enter INTERACT so the text layer exists and the box can be compared with its span.
  // Click inside the highlight box itself (guaranteed over the item). The canvas centre
  // is NOT safe here: the camera is restored from board.json after reload, and after the
  // earlier move/resize checkpoints the centre can land under the tab-rail overlay.
  const b = ctx_hlAfterReload.boxes[0];
  await page.mouse.dblclick(b.x + 24, b.y + b.h / 2);
  await page.waitForFunction(() => document.querySelectorAll('.item-pdf .textLayer span').length > 0, null, { timeout: 8000 });
  ctx_hlReloadAlign = await page.evaluate(() => {
    const b = document.querySelector('.item-pdf-highlight').getBoundingClientRect();
    const spans = [...document.querySelectorAll('.item-pdf .textLayer span')].map((el) => el.getBoundingClientRect());
    const m = spans.find((sp) => Math.abs(sp.top - b.top) <= 3 && Math.abs(sp.left - b.left) <= 3);
    return { box: { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) }, onSpan: !!m, span: m ? { x: Math.round(m.left), y: Math.round(m.top), w: Math.round(m.width), h: Math.round(m.height) } : null };
  });
  ctx_hlSaved = JSON.parse(readFileSync(join(proj, 'board.json'), 'utf8')).tabs[0].items.find((i) => i.type === 'pdf').highlights;
});

writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, serverLog, ctx_boardZoomBefore, ctx_interactCanvasBefore, ctx_selection, ctx_selection2, ctx_selection3, ctx_shieldTop, ctx_spanTexts, ctx_hlBoxes0, ctx_hl, ctx_hl2, ctx_hlBefore, ctx_hlAfter, ctx_hlAlign, ctx_hlOnPage3, ctx_hlAfterDelete, ctx_hlAfterUndo, ctx_hlHide, ctx_hlAfterReload, ctx_hlReloadAlign, ctx_hlSaved }, null, 2));
await browser.close();
server.kill();
console.log(`\n${report.filter((r) => !r.error).length}/${report.length} captured; console errors: ${consoleErrors.length}`);
for (const r of report) {
  const f = r.facts; if (!f) continue;
  console.log(`  ${r.name}: page=${f.page} label="${f.label}" editing=${f.editing} spans=${f.textLayer?.spans ?? '-'} tl=${JSON.stringify(f.textLayer?.box)} canvas=${JSON.stringify(f.canvasBox)} hist=${f.history.slice(-2)}`);
}
console.log(`  boardZoom canvas before=${JSON.stringify(ctx_boardZoomBefore)} | interact canvas before=${JSON.stringify(ctx_interactCanvasBefore)}`);
console.log(`  HL: color=${ctx_hl?.color} added=${ctx_hl?.highlights.length} then=${ctx_hl2?.highlights.length} onPage3=${ctx_hlOnPage3} afterDelete=${ctx_hlAfterDelete?.highlights.length} afterUndo=${ctx_hlAfterUndo?.highlights.length} hide: hidden=${ctx_hlHide?.hidden} n=${ctx_hlHide?.highlights.length} afterReload=${ctx_hlAfterReload?.highlights.length} saved=${JSON.stringify(ctx_hlSaved)}`);
console.log(`  ALT: ${JSON.stringify(ctx_alt)}`);
console.log(`  TEXT noTextHint=${JSON.stringify(ctx_noTextHint)} textLayer=${JSON.stringify(ctx_textLayer)}`);
console.log(`  HL after reload: boxes=${JSON.stringify(ctx_hlAfterReload?.boxes)} align=${JSON.stringify(ctx_hlReloadAlign)}`);
console.log(`  HL box0 vs span0: box=${JSON.stringify(ctx_hl?.boxes[0])} span=${JSON.stringify(ctx_hlBoxes0?.[0])}`);
console.log(`  HL aspect before/after grip drag: ${JSON.stringify(ctx_aspect)}`);
console.log(`  HL align after resize: ${JSON.stringify(ctx_hlAlign)}`);
console.log(`  HL resize before=${JSON.stringify(ctx_hlBefore?.boxes)} after=${JSON.stringify(ctx_hlAfter?.boxes)}`);
console.log(`  selection1="${ctx_selection}"\n  selection2="${ctx_selection2}"\n  selection3(board)=${JSON.stringify(ctx_selection3)}\n  spanTexts=${JSON.stringify(ctx_spanTexts)}\n  shield=${JSON.stringify(ctx_shieldTop)}`);
if (consoleErrors.length) console.log(consoleErrors.join('\n'));
process.exit(report.some((r) => !r.pass) ? 1 : 0);
