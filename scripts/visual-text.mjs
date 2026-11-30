// Visual test driver for the document items (text / markdown) and the theme system.
// Launches server.py in a temp project, drops the fixtures, drives the toolbar's mode toggle
// and the OS colour scheme, writes screenshots to .visual/ and facts to report.json.
//
// Usage: node scripts/visual-text.mjs [checkpoint-filter]
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitFor } from './net.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.visual');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
const filter = process.argv[2] ? new RegExp(process.argv[2]) : null;

// ---- temp project: build/ (+ themes/), fixtures served from /fixtures ----
const proj = join(out, 'project');
mkdirSync(join(proj, 'build'), { recursive: true });
cpSync(join(root, 'build/pdfjs'), join(proj, 'build', 'pdfjs'), { recursive: true });
cpSync(join(root, 'build/themes'), join(proj, 'build', 'themes'), { recursive: true });
// TextMate palettes are lazy esbuild chunks (src/tm-registry.generated.js): the bundle imports
// them from build/chunks/ on demand, so a project without this folder 404s on the first code item.
cpSync(join(root, 'build/chunks'), join(proj, 'build', 'chunks'), { recursive: true });
for (const f of ['index.html', 'bundle.js', 'styles.css']) copyFileSync(join(root, 'build', f), join(proj, 'build', f));
mkdirSync(join(proj, 'media'), { recursive: true });
mkdirSync(join(proj, 'fixtures'), { recursive: true });
for (const f of ['notes.md', 'script.md', 'latin1.txt', 'hello.py', 'config.json', 'plain.txt', 'widget.html', 'checker.png']) {
  copyFileSync(join(root, 'test/fixtures', f), join(proj, 'fixtures', f));
}

// ---- server ----
const port = await freePort();
const server = spawn('python3', [join(root, 'server.py'), String(port)], { cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
await waitFor(`http://127.0.0.1:${port}/`, 8000);

const CHROME = process.env.CHROME_PATH || '/usr/bin/chromium';
const browser = await chromium.launch(existsSync(CHROME) ? { executablePath: CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));
const requests = [];
page.on('request', (r) => requests.push(r.url()));

// Invariant 4: no runtime network fetches. Everything is served from this machine; anything
// else is aborted AND recorded, and a non-empty list fails the run.
const offLocalhost = [];
await page.route('**/*', (route) => {
  const u = route.request().url();
  if (u.startsWith(`http://127.0.0.1:${port}/`) || /^(data|blob|about):/.test(u)) return route.continue();
  offLocalhost.push(u);
  return route.abort();
});

async function shot(name) {
  const file = join(out, `${String(report.length + 1).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

// Facts read from the HOST page and from inside each doc frame (same-origin srcdoc, so
// contentDocument is reachable). Per item: type, the frame's sandbox, and what's rendered.
const facts = () => page.evaluate(() => {
  const app = document.getElementById('app');
  const { store, board, themes } = app.__pinboard;
  const html = document.documentElement;
  const items = store.tab.items.map((it) => {
    const w = board.views.get(it.id);
    const frame = w?.el instanceof HTMLIFrameElement ? w.el : null;
    const doc = frame?.contentDocument;
    const win = frame?.contentWindow;
    const tokens = doc ? [...doc.querySelectorAll('.shiki span[style]')] : [];
    const colors = new Set(tokens.map((s) => s.style.color).filter(Boolean));
    const pre = doc?.querySelector('pre.shiki, .shiki');
    const body = doc?.body;
    return {
      type: it.type, src: it.src, x: Math.round(it.x), y: Math.round(it.y), w: Math.round(it.w), h: Math.round(it.h),
      sandbox: frame?.getAttribute('sandbox') ?? null,
      frameMode: doc?.documentElement?.dataset.mode ?? null,
      pwned: win ? win.__pwned ?? null : null,
      hasScriptEl: !!doc?.querySelector('script'),
      placeholders: [...(w?.el?.classList?.contains('item-placeholder') ? [w.el] : w?.el?.querySelectorAll?.('.item-placeholder') || [])].map((p) => [...p.querySelectorAll('strong, .ph-hint')].map((n) => n.textContent).join(' / ')),
      tokens: tokens.length,
      textLen: (body?.textContent || '').length,
      colors: colors.size,
      sampleColors: [...colors].slice(0, 4),
      bodyBg: body ? getComputedStyle(body).backgroundColor : null,
      // The <pre class="shiki"> is what Shiki paints with the palette background (--shiki-dark-bg
      // in dark mode); the body itself is transparent. This is the fact that proves tm= is honoured.
      preBg: pre ? getComputedStyle(pre).backgroundColor : null,
      preDarkVar: pre ? pre.style.getPropertyValue('--shiki-dark-bg').trim() : null,
      bodyColor: body ? getComputedStyle(body).color : null,
      preBg: pre ? getComputedStyle(pre).backgroundColor : null,
      font: pre ? getComputedStyle(pre).fontFamily : null,
      headings: doc?.querySelectorAll('h1,h2,h3').length ?? 0,
      tables: doc?.querySelectorAll('table').length ?? 0,
      links: [...(doc?.querySelectorAll('a') || [])].map((a) => `${a.target}|${a.rel}`).slice(0, 3),
      shieldHits: frame ? (document.elementFromPoint(it.x + it.w / 2, it.y + it.h / 2)?.className || '') : null,
      inlineStyleVars: body?.getAttribute('style')?.match(/--doc-[a-z-]+/g)?.length ?? 0,
    };
  });
  const link = document.getElementById('theme-css');
  return {
    dataTheme: html.dataset.theme ?? null,
    modeBtn: document.querySelector('.mode-btn')?.textContent ?? null,
    themeOptions: [...document.querySelectorAll('.theme-select option')].map((o) => `${o.value}:${o.textContent}`),
    themeSelValue: document.querySelector('.theme-select')?.value ?? null,
    themeLink: link?.getAttribute('href') ?? null,
    boardTheme: store.board.theme, boardMode: store.board.mode,
    themesMode: themes?.mode ?? null, themesCurrent: themes?.current ?? null,
    cssVars: Object.fromEntries(['--bg', '--bg-grid', '--fg', '--accent', '--border'].map((v) => [v, getComputedStyle(html).getPropertyValue(v).trim()])),
    statusBadge: document.querySelector('.status-mode')?.textContent ?? null,
    history: store.history.stack.length,
    items,
  };
});
// A pixel from the board's grid canvas (line colour) and the board background, as hex.
const pixels = () => page.evaluate(() => {
  const c = document.querySelector('.grid-canvas');
  const g = c.getContext('2d');
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const hex = (i) => '#' + [d[i], d[i + 1], d[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('');
  // Count the distinct colours on the canvas: the lattice has exactly two (transparent + line).
  const seen = new Map();
  for (let i = 0; i < d.length; i += 4 * 97) { const k = hex(i); seen.set(k, (seen.get(k) || 0) + 1); }
  return { boardBg: getComputedStyle(document.getElementById('board')).backgroundColor, gridCanvasColors: [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3) };
});

async function checkpoint(name, question, expected, actions) {
  if (filter && !filter.test(name)) return;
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
// Wait until every item has a view whose frame has a parsed document (or a placeholder).
async function waitMounted(min) {
  await page.waitForFunction((n) => {
    const { store, board } = document.getElementById('app').__pinboard;
    const items = store.tab.items;
    return items.length >= n && items.every((it) => { const v = board.views.get(it.id); return v && (v.el instanceof HTMLIFrameElement ? !!v.el.contentDocument?.body : true); });
  }, min, { timeout: 15000 });
}
const byType = (f, t) => f.items.find((i) => i.type === t);
const saveDelay = 1500;
// Items land at the drop point at their import size (markdown 640x800, text 720x540), which
// neither fits a 1400x900 view beside the rail nor shows more than one at a time. Re-size every
// item to one grid cell and lay them out in a fixed order, in view, clear of the rail.
const GRID = ['notes.md', 'hello.py', 'config.json', 'plain.txt', 'latin1.txt', 'script.md'];
const layout = () => page.evaluate((order) => {
  const { store, board } = document.getElementById('app').__pinboard;
  const CW = 376, CH = 330, GX = 16, GY = 70, GAP = 12; // 3 cols → right edge 1180, clear of the rail at ~1203
  store.tab.items.forEach((it) => {
    const n = order.findIndex((f) => it.src.endsWith(f));
    const k = n < 0 ? order.length : n;
    it.x = GX + (k % 3) * (CW + GAP); it.y = GY + Math.floor(k / 3) * (CH + GAP);
    it.w = CW; it.h = CH; it.rotation = 0;
  });
  board.camera.x = 0; board.camera.y = 0; board.camera.scale = 1; board.render(); board.grid.redraw();
}, GRID);
let ctx_lightUnderSystem = null;
let ctx_scrollTop = 0;
let boardAfter7 = null;

await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForSelector('.status-mode');
await page.emulateMedia({ colorScheme: 'dark' }); // the OS preference for 'system'

await checkpoint('1-empty-dark-system', 'Is the board dark (near-black) with a faint lattice, a dark rail on the right, and a toolbar at top centre whose right end has a "◐ system" button and a theme picker showing "Dark"?', 'dark theme, mode system', async () => {});

await checkpoint('2-markdown', 'Is there a document item showing "Release notes" as a heading, a bullet list, a 2-column table, a blue link, and a code block with coloured Python? Does its background match the dark board or is it a dark code panel (NOT white)?', 'markdown item rendered, dark', async () => {
  await dropFiles(['/fixtures/notes.md'], 200, 200);
  await waitMounted(1);
  await layout();
});

await checkpoint('3-text-code-plain', 'Are there THREE new items to the right: a Python file with syntax colours (keywords/strings in different colours), a JSON file with coloured keys/strings, and a plain text file in monospace with NO colours (all one colour)?', 'py + json highlighted, txt plain', async () => {
  await dropFiles(['/fixtures/hello.py', '/fixtures/config.json', '/fixtures/plain.txt'], 200, 200);
  await waitMounted(4);
  await layout();
});

await checkpoint('4-latin1-placeholder', 'Is there an item reading "Text" / "Not a text file" with the file name under it (a dashed-border placeholder), instead of garbled text?', 'placeholder "Not a text file"', async () => {
  await dropFiles(['/fixtures/latin1.txt'], 200, 200);
  await page.waitForFunction(() => document.querySelector('.item-placeholder'));
  await layout();
});

await checkpoint('5-script-sandboxed', 'Is there a markdown item titled "Not trusted" that shows the <script> line as LITERAL text (angle brackets visible) rather than running it? Does the page look otherwise unaffected (no alert box)?', 'script shown as text, never run', async () => {
  await dropFiles(['/fixtures/script.md'], 200, 200);
  await waitMounted(6);
  await layout();
});

await checkpoint('6-toggle-light', 'After ONE click on the mode button: is the WHOLE app now light — white rail, light board with a slightly darker lattice, toolbar light — and have the code/markdown items flipped to a light panel with dark text, keeping their syntax colours? Does the button now read "☀ light"?', 'everything light, items flipped', async () => {
  await page.click('.mode-btn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light');
  await sleep(300);
});
const lightPixels = await pixels();

await checkpoint('7-persist-light', 'After a reload: is the app STILL light (not dark), with all six items present, and does the mode button read "☀ light"?', 'light survives reload', async () => {
  await sleep(saveDelay);
  await page.reload();
  await page.waitForSelector('.status-mode');
  await waitMounted(6);
  boardAfter7 = JSON.parse(readFileSync(join(proj, 'board.json'), 'utf8'));
});

await checkpoint('8-system-follows-os', 'After clicking the mode button once more (to "◐ system") and then switching the OS preference to LIGHT: is the app light? Then — the driver does it again — after switching the OS to DARK: is the app dark? (Last screenshot = dark.)', 'system tracks the OS live', async () => {
  await page.click('.mode-btn'); // light → dark
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sonokai');
  await page.click('.mode-btn'); // dark → system
  await page.waitForFunction(() => document.querySelector('.mode-btn').textContent.includes('system'));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'one-light', null, { timeout: 4000 });
  ctx_lightUnderSystem = await facts();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sonokai', null, { timeout: 4000 });
});

await checkpoint('9-picker', 'Does the theme picker list the themes of the active mode (just "Dark" while dark) and is it present (not missing) next to the mode button? If there were a second dark theme it would appear here.', 'picker present', async () => {})

// ---- 11: DROP A THEME INTO THE BUILT PROJECT, NO REBUILD ------------------------------------------
// This is the end-user path: they have build/ and server.py, nothing else. The server is already
// running. We write a new theme file (and a broken one) straight into build/themes/ of the live
// project, reload the page, and the new theme must be in the picker. No npm, no build, no restart.
const sepiaCss = '/* theme name=Sepia mode=dark tm=monokai */\n[data-theme="sepia"]{\n  --bg:#2b2416;--bg-grid:#3a3122;--bg-panel:#1f1a10;--bg-panel-2:#3a3122;--fg:#e8dcc0;--fg-dim:#9c8f74;--accent:#d9a05b;--amber:#e0b45a;--border:#4a3f2a;--shadow:rgba(0,0,0,.5);--on-accent:#1b1408;--on-amber:#1b1408;--item-bg:#241e13;\n}\n';
const brokenCss = '/* this file has no theme header so it must be ignored */\n[data-theme="broken"]{ --bg:#f0f; }\n';
writeFileSync(join(proj, 'build', 'themes', 'sepia.css'), sepiaCss);
writeFileSync(join(proj, 'build', 'themes', 'broken.css'), brokenCss);
let ctx_sepiaApplied = null;
await checkpoint('11-drop-in-theme-no-rebuild', 'After writing a new theme file (sepia.css) directly into the running project\'s build/themes/ folder and reloading: does the theme picker now offer THREE valid choices for dark mode — Dark and Sepia (NOT "Broken")? Then with Sepia selected: is the whole app a warm brown/sepia tone, AND are the code panels (the Python and JSON files) a DIFFERENT dark background from before — near-black olive (Monokai) rather than slate blue-grey (Sonokai)?', 'sepia listed, broken absent, sepia applies, code panels follow tm=monokai', async () => {
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.theme-select')?.options.length > 0);
  // Sepia is a DARK theme, so it is only offered while the app is dark. The board was left in
  // system mode, which follows whatever the (emulated) OS says after a reload — so make the
  // mode an explicit choice instead of depending on emulation surviving the reload.
  // Click the real toggle until it reads dark (it cycles light → dark → system).
  for (let i = 0; i < 3 && !(await page.evaluate(() => /dark/.test(document.querySelector('.mode-btn')?.textContent || '') && !/system/.test(document.querySelector('.mode-btn')?.textContent || ''))); i++) await page.click('.mode-btn');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sonokai');
  // The picker is disabled while fewer than two themes are known (nothing to choose), so
  // "enabled" IS the signal that the dropped-in file has been discovered — wait for that.
  await page.waitForFunction(() => { const s = document.querySelector('.theme-select'); return s && !s.disabled && s.options.length >= 2; }, null, { timeout: 5000 });
  const listed = await page.evaluate(() => [...document.querySelectorAll('.theme-select option')].map((o) => o.textContent.trim()));
  // Select Sepia through the real picker event, then wait for the stylesheet to take effect.
  await page.selectOption('.theme-select', 'sepia');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'sepia', null, { timeout: 4000 });
  ctx_sepiaApplied = { listed, dataTheme: await page.evaluate(() => document.documentElement.dataset.theme), bg: await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()) };
  await sleep(saveDelay + 300); // let board.json record the choice
});
const boardAfter11 = JSON.parse(readFileSync(join(proj, 'board.json'), 'utf8'));

// ---- 12: SWITCHING BETWEEN THE SHIPPED THEMES ----------------------------------------------
// Four extra themes ship so a user can try switching: two light, two dark, each naming a
// different TextMate palette. Walk every one of them through the real picker and the real mode
// toggle and record, per theme, the --bg the chrome applied and the palette the code panel
// painted. Each theme must apply AND paint its OWN tm= — including two themes of the SAME mode
// (the case that was once hard-wired).
const SHIPPED = [
  // slotPaint = what the <pre> shows in that theme's own mode: Shiki's inline light `color:`
  // (the palette FOREGROUND) for a light theme, its --shiki-dark-bg for a dark one.
  { id: 'github-light', mode: 'light', bg: '#f6f8fa', slotPaint: '#24292e' },    // tm=github-light
  { id: 'catppuccin-latte', mode: 'light', bg: '#eff1f5', slotPaint: '#4c4f69' }, // tm=catppuccin-latte
  { id: 'github-dark', mode: 'dark', bg: '#0d1117', slotPaint: '#24292e' },      // tm=github-dark
  { id: 'catppuccin-mocha', mode: 'dark', bg: '#1e1e2e', slotPaint: '#1e1e2e' }, // tm=catppuccin-mocha
];
const setMode = async (want) => {
  for (let i = 0; i < 3; i++) {
    const cur = await page.evaluate(() => ({ t: document.documentElement.dataset.theme, btn: document.querySelector('.mode-btn')?.textContent || '' }));
    const isDark = /dark/.test(cur.btn) && !/system/.test(cur.btn);
    const isLight = /light/.test(cur.btn) && !/system/.test(cur.btn);
    if ((want === 'dark' && isDark) || (want === 'light' && isLight)) return;
    await page.click('.mode-btn');
    await sleep(300);
  }
  throw new Error(`could not reach explicit ${want} mode`);
};
const readDoc = () => page.evaluate(() => {
  const { store, board } = document.getElementById('app').__pinboard;
  const py = store.tab.items.find((i) => i.type === 'text');
  const f = board.views.get(py.id)?.el;
  const pre = f?.contentDocument?.querySelector('pre.shiki, .shiki');
  return {
    dataTheme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    link: document.getElementById('theme-css')?.getAttribute('href') ?? null,
    preDarkVar: pre?.style.getPropertyValue('--shiki-dark-bg').trim() ?? null,
    preLightColor: pre?.style.color ?? null,
  };
});
const ctx_sweep = [];
await checkpoint('12-switch-shipped-themes', 'The four extra shipped themes (GitHub Light, Catppuccin Latte, GitHub Dark, Catppuccin Mocha) were each selected in turn through the picker. For the LAST one (Catppuccin Mocha): is the whole app a dark blue-purple with lavender text and a blue accent, and are the code panels the same dark blue-purple?', 'each theme applies and paints its own tm=', async () => {
  for (const th of SHIPPED) {
    await setMode(th.mode);
    await page.selectOption('.theme-select', th.id);
    await page.waitForFunction((id) => document.documentElement.dataset.theme === id, th.id, { timeout: 4000 });
    await sleep(450); // let the palette chunk load and the frames re-render
    ctx_sweep.push({ id: th.id, ...(await readDoc()) });
  }
  await sleep(saveDelay + 300);
});

await checkpoint('10-interact-scroll', 'After double-clicking the markdown item: does the badge read INTERACT (amber), does the item get an amber outline, and can the wheel scroll its content (the heading has moved up / out of view)?', 'INTERACT, scrollable', async () => {
  const f = await facts(); const m = byType(f, 'markdown');
  await page.mouse.dblclick(m.x + m.w / 2, m.y + m.h / 2);
  await page.waitForFunction(() => document.querySelector('.status-mode')?.textContent === 'INTERACT');
  await page.mouse.move(m.x + m.w / 2, m.y + m.h / 2);
  await page.mouse.wheel(0, 400);
  await sleep(300);
  ctx_scrollTop = await page.evaluate(() => { const { store, board } = document.getElementById('app').__pinboard; const m = store.tab.items.find((i) => i.type === 'markdown'); return board.views.get(m.id).el.contentWindow.scrollY; });
});

const finalBoard = JSON.parse(readFileSync(join(proj, 'board.json'), 'utf8'));
writeFileSync(join(out, 'report.json'), JSON.stringify({ report, consoleErrors, offLocalhost, requests: requests.map((u) => new URL(u).pathname), serverLog, board: finalBoard, lightPixels, ctx_lightUnderSystem: ctx_lightUnderSystem?.dataTheme ?? null, ctx_scrollTop, sweep: ctx_sweep }, null, 2));
await browser.close();
server.kill();

// ---- hard assertions on the recorded facts (beyond what the image model judges) ----
const F = Object.fromEntries(report.map((r) => [r.name, r.facts]));
const fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };
const f1 = F['1-empty-dark-system'], f2 = F['2-markdown'], f3 = F['3-text-code-plain'], f4 = F['4-latin1-placeholder'], f5 = F['5-script-sandboxed'], f6 = F['6-toggle-light'], f7 = F['7-persist-light'], f8 = F['8-system-follows-os'], f9 = F['9-picker'], f10 = F['10-interact-scroll'], f11 = F['11-drop-in-theme-no-rebuild'];
if (f1) {
  check(f1.dataTheme === 'sonokai' && f1.boardMode === 'system', '1: boots Sonokai (the dark default) + system');
  check(/system/.test(f1.modeBtn), '1: mode button reads system');
  check(f1.themeLink === 'themes/sonokai.css', '1: theme stylesheet is Sonokai (the dark default)');
}
if (f2) {
  const m = byType(f2, 'markdown');
  check(m?.type === 'markdown', '2: .md became a markdown item');
  check(m.sandbox === 'allow-same-origin', `2: markdown sandbox is exactly allow-same-origin (got "${m.sandbox}")`);
  check(m.headings >= 3 && m.tables === 1 && m.links[0] === '_blank|noopener', '2: headings, a table, links open in a new tab');
  check(m.colors >= 3, `2: the python fence is highlighted (${m.colors} colours)`);
  check(m.frameMode === 'dark', '2: markdown frame starts in dark');
  check(m.shieldHits.includes('item-shield'), `2: the shield covers the markdown item in BOARD mode (got "${m.shieldHits}")`);
}
if (f3) {
  const py = f3.items.find((i) => i.src.endsWith('hello.py')), js = f3.items.find((i) => i.src.endsWith('config.json')), tx = f3.items.find((i) => i.src.endsWith('plain.txt'));
  check(py?.colors >= 3, `3: python has ≥3 token colours (${py?.colors})`);
  check(js?.colors >= 2, `3: json has ≥2 token colours (${js?.colors})`);
  check(tx?.tokens === 0 && tx?.textLen > 20, `3: plain .txt has no token spans but shows its text (${tx?.tokens} spans, ${tx?.textLen} chars)`);
  check(/mono/i.test(tx?.font || ''), `3: .txt is monospace (${tx?.font})`);
  check(/mono/i.test(py?.font || ''), '3: code is monospace');
  check([py, js, tx].every((i) => i.sandbox === 'allow-same-origin'), '3: every text frame is sandboxed without scripts');
}
if (f4) check(byType(f4, 'text') && f4.items.some((i) => i.placeholders.some((p) => /Not a text file/.test(p))), '4: the Latin-1 file renders the "Not a text file" placeholder');
if (f5) {
  const s = f5.items.find((i) => i.src.endsWith('script.md'));
  check(s?.pwned === null, `5: __pwned is undefined inside the frame (got ${s?.pwned})`);
  check(s?.hasScriptEl === false, '5: no <script> element exists in the frame');
  check(s?.sandbox === 'allow-same-origin', '5: sandboxed');
}
if (f6) {
  check(f6.dataTheme === 'one-light' && f6.boardMode === 'light', '6: one click → One Light');
  check(/light/.test(f6.modeBtn), '6: button reads light');
  check(f6.items.filter((i) => i.frameMode).every((i) => i.frameMode === 'light'), '6: every doc frame flipped to light without re-render');
  check(f6.cssVars['--bg'].toLowerCase() === '#f4f5f7', `6: --bg is the light value (${f6.cssVars['--bg']})`);
  check(f6.history === f5.history, `6: a theme change pushes NO undo entry (${f5.history} → ${f6.history})`);
}
if (f7) {
  check(f7.dataTheme === 'one-light' && f7.boardMode === 'light', '7: One Light survives reload');
  check(f7.items.length === 6, `7: all six items persisted (${f7.items.length})`);
  check(boardAfter7?.mode === 'light' && boardAfter7?.theme === 'one-light', `7: board.json records mode=light, theme=one-light (got ${JSON.stringify([boardAfter7?.mode, boardAfter7?.theme])})`);
}
if (f8) {
  check(ctx_lightUnderSystem?.dataTheme === 'one-light', '8: under system, an OS switch to light flipped the app to One Light live');
  check(f8.dataTheme === 'sonokai' && f8.boardMode === 'system', '8: and back to Sonokai; mode is system');
  check(f8.items.filter((i) => i.frameMode).every((i) => i.frameMode === 'dark'), '8: doc frames followed the OS flip');
}
if (f9) {
  // Every option must be a DARK theme (the app is in dark mode here) and none may be light.
  const DARK_IDS = ['sonokai', 'github-dark', 'catppuccin-mocha'];
  const LIGHT_IDS = ['one-light', 'github-light', 'catppuccin-latte'];
  const ids = f9.themeOptions.map((o) => o.split(':')[0]);
  check(ids.length >= 1 && ids.every((i) => DARK_IDS.includes(i)), `9: picker lists only dark-mode themes (${f9.themeOptions})`);
  check(!ids.some((i) => LIGHT_IDS.includes(i)), `9: no light theme leaks into the dark picker (${f9.themeOptions})`);
}
if (f10) check(ctx_scrollTop > 0, `10: the markdown frame scrolled in INTERACT (scrollY=${ctx_scrollTop})`);
if (f11) {
  // The end-user path: a theme file dropped into build/themes/ of the RUNNING project, no rebuild.
  const opts = f11.themeOptions;
  check(opts.some((o) => o.startsWith('sepia:')), `11: the dropped-in sepia.css is in the picker (${opts})`);
  check(!opts.some((o) => o.startsWith('broken:')), `11: a file without a theme header is NOT offered (${opts})`);
  check(f11.dataTheme === 'sepia', `11: Sepia is applied (data-theme=${f11.dataTheme})`);
  check(f11.themeLink === 'themes/sepia.css', `11: the sepia stylesheet is the one linked (${f11.themeLink})`);
  check(/^#?2b2416$/i.test(ctx_sepiaApplied?.bg), `11: --bg is Sepia's own value (${ctx_sepiaApplied?.bg})`);
  check(boardAfter11?.theme === 'sepia', `11: the choice persists to board.json (theme=${boardAfter11?.theme})`);
  // Nothing else about the board was disturbed by the drop-in.
  check(f11.items?.length === f9?.items?.length, `11: the items are unchanged after the theme drop-in (${f11.items?.length} vs ${f9?.items?.length})`);
  // THE D-25 CHECK: sepia.css declares tm=monokai. The code panels must therefore be Monokai,
  // not Sonokai (what the stock Dark theme names). This is the behaviour that was hard-wired.
  const py11 = byType(f11, 'text');
  const py3 = byType(f3, 'text');
  check(/^rgb\(39, 40, 34\)$/.test(py11?.preBg), `11: the code panel is Monokai's background #272822 because sepia.css says tm=monokai (preBg=${py11?.preBg})`);
  check(py3?.preDarkVar !== py11?.preDarkVar, `11: the palette Shiki painted CHANGED from the stock dark theme (--shiki-dark-bg ${py3?.preDarkVar} under Dark, ${py11?.preDarkVar} under Sepia)`);
  check(py11?.colors >= 3, `11: syntax is still highlighted under the new palette (${py11?.colors} colours)`);
  // The markdown panel is prose: its colours come from the same Monokai palette now.
  const md11 = byType(f11, 'markdown');
  check(md11?.preDarkVar === '#272822', `11: the markdown panel's fence follows tm=monokai too (--shiki-dark-bg=${md11?.preDarkVar})`);
}
if (ctx_sweep.length) {
  const hex = (h) => h?.toLowerCase().replace(/^#/, '');
  const rgbHex = (c) => { const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(c || ''); return m ? [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, '0')).join('') : null; };
  // The palette a theme names shows in ITS OWN slot: the light colour for a light theme, the
  // dark variable for a dark theme. (Each frame carries both halves so the toggle can flip.)
  const painted = (x, mode) => mode === 'light' ? rgbHex(x.preLightColor) : hex(x.preDarkVar);
  for (const th of SHIPPED) {
    const got = ctx_sweep.find((x) => x.id === th.id);
    check(!!got, `12: ${th.id} was reached`);
    if (!got) continue;
    check(hex(got.bg) === th.bg.replace('#', ''), `12: ${th.id} applies its own --bg (${got.bg})`);
    check(painted(got, th.mode) === th.slotPaint.replace('#', ''), `12: ${th.id}'s code panel paints its own tm= palette in its slot (${th.mode}: ${painted(got, th.mode)})`);
    check(got.link === `themes/${th.id}.css`, `12: ${th.id} links its own stylesheet (${got.link})`);
  }
// The SAME-MODE switch is the case that was once hard-wired: two dark themes, two light
  // themes, each pair naming a different palette — the panel background must differ within each.
  const at = (id) => ctx_sweep.find((x) => x.id === id);
  const gl = rgbHex(at('github-light')?.preLightColor), cl = rgbHex(at('catppuccin-latte')?.preLightColor);
  const gd = hex(at('github-dark')?.preDarkVar), cm = hex(at('catppuccin-mocha')?.preDarkVar);
  check(gl !== cl, `12: the two LIGHT themes paint different palettes (${gl} vs ${cl})`);
  check(gd !== cm, `12: the two DARK themes paint different palettes (${gd} vs ${cm})`);
}
check(offLocalhost.length === 0, `network: no off-localhost requests (${offLocalhost.slice(0, 3).join(', ')})`);
check(consoleErrors.length === 0, `console: no errors (${consoleErrors.slice(0, 3).join(' | ')})`);

console.log(`\n${report.filter((r) => r.pass).length}/${report.length} captured; assertions: ${fails.length ? `${fails.length} FAILED` : 'all pass'}; console errors: ${consoleErrors.length}; off-localhost: ${offLocalhost.length}`);
for (const m of fails) console.log('  ✗ ' + m);
process.exit(fails.length || report.some((r) => !r.pass) ? 1 : 0);
