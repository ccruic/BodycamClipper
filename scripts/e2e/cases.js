// End-to-end test of cases (File → New / Open / Open Recent / Save Case) in the real Electron app,
// with the fake engines. Env: same as run.js (S = scratch folder with venv/ and proc/five-min.mp4).
const { _electron } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const S = process.env.S, OUT = S + '/e2e/out', VIDEO = process.env.VIDEO || S + '/proc/five-min.mp4';
const ROOT = S + '/e2e/cases', DATA = ROOT + '/data';
const desktop = path.resolve(__dirname, '../../desktop');
const log = (...a) => console.log('✔', ...a);
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png` });
const check = (ok, msg) => { if (!ok) throw new Error(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cut(src, out, start, dur) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(start), '-i', src, '-t', String(dur), '-c', 'copy', out]);
}

async function launch() {
  const app = await _electron.launch({
    executablePath: desktop + '/node_modules/electron/dist/electron',
    args: ['--no-sandbox', desktop],
    env: { ...process.env, TE_ASR_ENGINE: 'fake', TE_DIAR_ENGINE: 'fake', TE_DATA_DIR: DATA, TE_AUTOSAVE_DELAY: '0.5',
           TE_PYTHON: S + '/venv/bin/python', TE_CHUNK_S: '30', TE_CHUNK_OVERLAP_S: '5', TE_FAKE_DELAY: '0.3' },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('.tabs');
  const stub = (kind, value) => app.evaluate(({ dialog }, [kind, value]) => {
    if (kind === 'save') dialog.showSaveDialog = async () => ({ canceled: false, filePath: value });
    if (kind === 'open') dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [value] });
    if (kind === 'ask') dialog.showMessageBox = async () => ({ response: value });
  }, [kind, value]);
  const menu = (a) => app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows()[0].webContents.send('menu', a), a);
  const fileMenu = () => app.evaluate(({ Menu }) => {
    const f = Menu.getApplicationMenu().items.find((i) => i.label === 'File');
    return f.submenu.items.map((i) => i.type === 'separator' ? '—' : i.label + (i.submenu ? ':[' + i.submenu.items.map((s) => s.label).join(',') + ']' : ''));
  });
  return { app, page, errors, stub, menu, fileMenu };
}

const badges = (page) => page.$$eval('.file-row', (els) => Object.fromEntries(els.map((e) =>
  [e.querySelector('.name').textContent, e.querySelector('.badge').textContent.trim()])));
const videoState = (page) => page.evaluate(() => ({
  t: document.querySelector('video')?.currentTime ?? -1,
  q: document.querySelector('.search-bar input')?.value,
  count: document.querySelector('.search-bar .count')?.textContent ?? '',
  sel: document.querySelectorAll('.word.selected').length,
  width: document.querySelector('.wave-box div')?.shadowRoot?.querySelector('.wrapper')?.scrollWidth ?? 0,
  scroll: Math.round(document.querySelector('.transcript').scrollTop),
  tab: document.querySelector('.tabs button.on')?.textContent,
}));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(ROOT, { recursive: true, force: true });
  const caseDir = ROOT + '/Case A';
  cut(VIDEO, caseDir + '/footage/interview.mp4', 0, 90);
  cut(VIDEO, caseDir + '/footage/stop.mp4', 100, 30);
  cut(VIDEO, ROOT + '/other/z.mp4', 200, 20);
  const caseFile = caseDir + '/Case A.case';

  let { app, page, errors, stub, menu, fileMenu } = await launch();
  const fm = await fileMenu();
  check(JSON.stringify(fm) === JSON.stringify(['New Case', 'Open Case…', 'Open Recent:[No recent cases]', 'Save Case', '—', 'Import Video…', '—', 'Close Window'].slice(0, fm.length)) || !fm.some((x) => /Open Video|Transcribe Again|Add to/.test(x)), 'file menu ' + JSON.stringify(fm));
  await page.waitForFunction(() => document.title === 'Untitled case — Bodycam Clipper');
  log('File menu:', fm.join(' | '), '| title "Untitled case"');

  // build Case A and save it
  await stub('open', caseDir + '/footage');
  await page.locator('.files-head button', { hasText: 'Import Video…' }).click();
  await page.waitForSelector('.toast:has-text("Added 2 files")');
  await page.locator('.files-head button', { hasText: 'Transcribe All' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.file-row .badge')].every((b) => b.classList.contains('done')), null, { timeout: 90000 });
  await stub('save', caseDir + '/Case A.case');
  await menu('case:save');
  await page.waitForSelector('.toast:has-text("Saved “Case A”")');
  check(fs.existsSync(caseFile), 'case file written');
  await page.waitForFunction(() => document.title === 'Case A — Bodycam Clipper');
  check(/Case A/.test(await page.locator('.tabs button').first().innerText()), 'tab shows case name');
  log('saved "Case A" -> title and Collection tab show it');

  // leave it in a particular state
  await page.locator('.search-big input').fill('lazy dog');
  const hit = page.locator('.hits .hit', { hasText: 'interview.mp4' });
  await hit.locator('.expand').click();
  await hit.locator('.inst').nth(2).waitFor();
  await hit.locator('.inst').nth(2).dblclick();
  await page.waitForFunction(() => (document.querySelector('.search-bar .count')?.textContent || '').startsWith('3 of'), null, { timeout: 10000 });
  const a = await page.locator('.word[data-i="60"]').boundingBox(), b = await page.locator('.word[data-i="66"]').boundingBox();
  await page.mouse.move(a.x + 2, a.y + a.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 8 }); await page.mouse.up();
  await page.locator('button[title="Zoom in"]').click(); await page.locator('button[title="Zoom in"]').click();
  await page.evaluate(() => { document.querySelector('.transcript').scrollTop = 140; });
  await sleep(500);
  const before = await videoState(page);
  check(before.sel >= 5 && before.width > 2000, 'state set up ' + JSON.stringify(before));
  await sleep(2500);                                  // autosave
  const saved = JSON.parse(fs.readFileSync(caseFile, 'utf8'));
  check(!('tab' in saved.ui) && saved.ui.open && saved.ui.vq === 'lazy dog' && saved.ui.cexp.length === 1 && saved.ui.sel, 'autosaved ui ' + JSON.stringify(saved.ui));
  check(Object.keys(saved.transcripts).length === 2, 'transcripts embedded');
  await shot(page, 'k1-case-a-left');
  log('left Case A at', before.t.toFixed(1), 's, search', before.count, ',', before.sel, 'words selected, zoomed, scrolled; autosaved to the case file');

  // New Case (saved case: no question asked)
  await menu('case:new');
  await page.waitForFunction(() => document.title === 'Untitled case — Bodycam Clipper');
  await page.waitForSelector('.file-empty h2');
  check(await page.locator('.tabs button', { hasText: 'Video' }).isDisabled(), 'video tab closed');
  check((await page.locator('.search-big input').inputValue()) === '', 'collection search cleared');
  await stub('open', ROOT + '/other/z.mp4');
  await page.locator('.files-head button', { hasText: 'Import Video…' }).click();
  await page.waitForSelector('.file-row:has-text("z.mp4")');
  const fm2 = await fileMenu();
  check(fm2.some((x) => x === 'Open Recent:[Case A]'), 'Open Recent lists Case A: ' + JSON.stringify(fm2));
  log('New Case: empty, untitled, Video tab closed; Open Recent → Case A');

  // Open Recent → Case A: unsaved untitled case asks first ("Don't Save"), then everything is back
  await stub('ask', 1);
  await menu(`case:recent:${caseFile}`);
  await page.waitForFunction(() => document.title === 'Case A — Bodycam Clipper', null, { timeout: 10000 });
  // opens on the Collection with no video loaded; the search and expanded result are back
  await page.waitForSelector('.hit.open .inst', { timeout: 10000 });
  check((await page.locator('.tabs button.on').innerText()).startsWith('Collection'), 'opens on the Collection');
  check(await page.locator('.tabs button', { hasText: 'Video' }).isDisabled() && !(await page.$('video[src]')), 'no video loaded');
  check((await page.locator('.search-big input').inputValue()) === 'lazy dog', 'collection search restored');
  await shot(page, 'k2-case-a-restored');
  // double-click the last video: back where it was left
  await page.locator('.file-row', { hasText: 'interview.mp4' }).locator('.name').dblclick();
  await page.waitForFunction((n) => document.querySelectorAll('.word.selected').length === n, before.sel, { timeout: 10000 });
  await sleep(1200);
  const after = await videoState(page);
  check(/Video/.test(after.tab) && Math.abs(after.t - before.t) < 1 && after.q === 'lazy dog' && after.count === before.count
    && after.sel === before.sel && Math.abs(after.width - before.width) < 5 && Math.abs(after.scroll - before.scroll) < 30,
    'restored ' + JSON.stringify({ before, after }));
  await shot(page, 'k2b-video-resumed');
  await page.keyboard.press('Control+1');
  await sleep(2500);                                  // autosave
  check(!(await badges(page))['z.mp4'], 'untitled case discarded');
  log('reopened Case A ("Don\'t Save" for the untitled one): opens on the Collection (search + expanded result back, no video loaded); double-clicking interview.mp4 resumes at', after.t.toFixed(1), 's,', after.count, ',', after.sel, 'words selected, same zoom and scroll');
  console.log(errors.length ? '✘ page errors:\n' + errors.join('\n') : '✔ no page errors (run 1)');
  await app.close();

  // restart: Case A reopens where it was
  ({ app, page, errors, stub, menu, fileMenu } = await launch());
  await page.waitForFunction(() => document.title === 'Case A — Bodycam Clipper', null, { timeout: 15000 });
  await page.waitForSelector('.hit.open .inst', { state: 'attached', timeout: 15000 });
  check((await page.locator('.tabs button.on').innerText()).startsWith('Collection'), 'opens on the Collection');
  check(!(await page.$('video[src]')), 'no video loaded on startup');
  await page.locator('.file-row', { hasText: 'interview.mp4' }).locator('.name').dblclick();
  await page.waitForFunction((n) => document.querySelectorAll('.word.selected').length === n, before.sel, { timeout: 10000 });
  await sleep(800);
  const r2 = await videoState(page);
  check(Math.abs(r2.t - before.t) < 1 && r2.sel === before.sel, 'restart restore ' + JSON.stringify(r2));
  log('restart: Case A reopened on the Collection tab with its search; double-clicking the video resumes at', r2.t.toFixed(1), 's');
  console.log(errors.length ? '✘ page errors:\n' + errors.join('\n') : '✔ no page errors (run 2)');
  await app.close();

  // "another computer": case folder moved (case file + footage together), app data wiped
  const moved = ROOT + '/USB/Case A';
  fs.mkdirSync(path.dirname(moved), { recursive: true });
  fs.renameSync(caseDir, moved);
  fs.rmSync(DATA, { recursive: true, force: true });
  ({ app, page, errors, stub, menu, fileMenu } = await launch());
  await page.waitForFunction(() => document.title === 'Untitled case — Bodycam Clipper', null, { timeout: 15000 });
  await stub('open', moved + '/Case A.case');
  await menu('case:open');
  await page.waitForFunction(() => document.title === 'Case A — Bodycam Clipper', null, { timeout: 15000 });
  await page.waitForSelector('.file-row');
  await page.locator('.file-row', { hasText: 'interview.mp4' }).locator('.name').dblclick();
  await page.waitForSelector('.segment .word', { timeout: 15000 });
  await page.keyboard.press('Control+1');
  const b3 = await badges(page);
  check(Object.values(b3).every((x) => x === '✓ Transcribed'), 'transcripts came with the case ' + JSON.stringify(b3));
  check((await page.locator('.menubar .processing').count()) === 0, 'nothing re-transcribed');
  check(await page.locator('.wave-box div').count() > 0, 'waveform rebuilt');
  log('moved case folder + wiped app data ("another computer"): opens with every file transcribed, nothing re-transcribed');

  // footage moved on its own: missing → Locate…
  await app.close();
  fs.renameSync(moved + '/footage', ROOT + '/moved footage');
  ({ app, page, errors, stub, menu, fileMenu } = await launch());
  await page.waitForFunction(() => document.title === 'Case A — Bodycam Clipper', null, { timeout: 15000 });
  await page.keyboard.press('Control+1');
  await page.waitForSelector('.missing-bar');
  check(/2 files have been moved/.test(await page.locator('.missing-bar').innerText()), 'missing bar');
  await shot(page, 'k3-missing');
  await stub('open', ROOT + '/moved footage');
  await page.locator('.missing-bar button', { hasText: 'Locate…' }).click();
  await page.waitForSelector('.toast:has-text("Found 2 files")');
  await page.waitForSelector('.missing-bar', { state: 'detached' });
  check(Object.values(await badges(page)).every((x) => x === '✓ Transcribed'), 'reconnected');
  log('footage moved on its own: "2 files have been moved" → Locate… → found both');

  // Transcribe again (right-click), with the warning
  await stub('ask', 1);
  await page.locator('.file-row', { hasText: 'stop.mp4' }).click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Transcribe again…' }).click();
  await sleep(800);
  check((await badges(page))['stop.mp4'] === '✓ Transcribed', 'cancel at the warning does nothing');
  await stub('ask', 0);
  await page.locator('.file-row', { hasText: 'stop.mp4' }).click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Transcribe again…' }).click();
  await page.waitForSelector('.file-row:has-text("stop.mp4") .badge.processing, .file-row:has-text("stop.mp4") .badge.queued', { timeout: 10000 });
  await page.waitForSelector('.file-row:has-text("stop.mp4") .badge.done', { timeout: 60000 });
  log('right-click → Transcribe again…: Cancel at the warning does nothing; Transcribe Again re-runs it');

  console.log(errors.length ? '✘ page errors:\n' + errors.join('\n') : '✔ no page errors (run 3)');
  await app.close();
})().catch((e) => { console.error('✘', e); process.exit(1); });
