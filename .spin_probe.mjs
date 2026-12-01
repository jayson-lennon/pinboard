import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
const css = readFileSync('build/styles.css', 'utf8');
const b = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
const p = await b.newPage({ viewport: { width: 200, height: 60 }, deviceScaleFactor: 1 });
const frames = [-0.7, -0.525, -0.35, -0.175];   // 0°, 90°, 180°, 270° into the turn
await p.setContent(`<style>${css}</style><body style="margin:0;padding:10px;background:#fff">
<div class="item capturing" style="position:static"><div class="item-capture-bar-box" style="position:static;display:flex;gap:6px;padding:4px 6px">
${frames.map((f) => `<span class="item-capture-spin" style="animation-delay:${f}s"></span>`).join('')}</div></div></body>`);
await p.waitForTimeout(100);
for (let i = 0; i < 4; i++) await p.locator('.item-capture-spin').nth(i).screenshot({ path: `/tmp/spin${i}.png` });
await p.locator('.item-capture-bar-box').screenshot({ path: '/tmp/spin_bar.png' });
await b.close();
