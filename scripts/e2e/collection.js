// End-to-end test of the Collection tab in the real Electron app, with the fake engines.
// Env: same as run.js (S = scratch folder with venv/ and proc/five-min.mp4). Linux needs xvfb-run.
const { _electron } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const S = process.env.S, OUT = S + '/e2e/out', VIDEO = process.env.VIDEO || S + '/proc/five-min.mp4';
const DATA = S + '/e2e/data-collection', FILES = S + '/e2e/collection-files';
const desktop = path.resolve(__dirname, '../../desktop');
const log = (...a) => console.log('✔', ...a);
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png` });
const check = (ok, msg) => { if (!ok) throw new Error(msg); };

function cut(src, out, start, dur) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(start), '-i', src, '-t', String(dur), '-c', 'copy', out]);
}

async function launch(env = {}) {
  const app = await _electron.launch({
    executablePath: desktop + '/node_modules/electron/dist/electron',
    args: ['--no-sandbox', desktop],
    env: { ...process.env, TE_ASR_ENGINE: 'fake', TE_DIAR_ENGINE: 'fake', TE_DATA_DIR: DATA,
           TE_PYTHON: S + '/venv/bin/python', TE_CHUNK_S: '30', TE_CHUNK_OVERLAP_S: '5', ...env },
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('.tabs');
  return { app, page, errors };
}

const rows = (page) => page.$$eval('.file-row', (els) => els.map((e) => ({
  name: e.querySelector('.name').textContent, badge: e.querySelector('.badge').textContent.trim() })));
const waitBadges = (page, fn, timeout = 90000) => page.waitForFunction(fn, null, { timeout, polling: 200 });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.rmSync(FILES, { recursive: true, force: true });
  cut(VIDEO, FILES + '/case 12/interview.mp4', 0, 60);
  cut(VIDEO, FILES + '/case 12/stop.mp4', 60, 20);
  cut(VIDEO, FILES + '/case 12/more/arrest.mp4', 90, 40);
  fs.writeFileSync(FILES + '/case 12/notes.txt', 'not media');
  cut(VIDEO, FILES + '/long.mp4', 0, 150);

  let { app, page, errors } = await launch({ TE_FAKE_DELAY: '0.6' });
  check((await page.locator('.tabs button.on').innerText()).startsWith('Collection'), 'starts on the Collection tab');
  check(await page.locator('.tabs button', { hasText: 'Video' }).isDisabled(), 'Video tab disabled before opening');
  await page.waitForSelector('.file-empty h2');
  await shot(page, 'c1-empty');
  log('starts on Collection tab, empty, Video tab disabled');

  // Add… a folder (with a subfolder and a non-media file)
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, FILES + '/case 12');
  await page.locator('.files-head button', { hasText: 'Import Video…' }).click();
  await page.waitForSelector('.toast:has-text("Added 3 files")');
  let r = await rows(page);
  check(JSON.stringify(r.map((x) => x.name)) === JSON.stringify(['stop.mp4', 'arrest.mp4', 'interview.mp4']), 'shortest first: ' + JSON.stringify(r));
  check(r.every((x) => x.badge === 'Not transcribed'), 'all new');
  log('added folder ->', r.map((x) => x.name).join(', '), '(shortest first, notes.txt skipped)');

  // select one (the middle) and Transcribe Selected
  await page.locator('.file-row', { hasText: 'arrest.mp4' }).locator('.name').click();
  check(/Transcribe Selected \(1\)/.test(await page.locator('.files-head button', { hasText: 'Transcribe Selected' }).innerText()), 'selected count');
  await page.locator('.files-head button', { hasText: 'Transcribe Selected' }).click();
  await page.waitForSelector('.file-row:has-text("arrest.mp4") .badge.processing, .file-row:has-text("arrest.mp4") .badge.done');
  await page.waitForSelector('.menubar .processing');
  // then Transcribe All: the other two queue up, shortest first
  await page.locator('.files-head button', { hasText: 'Transcribe All' }).click();
  await page.waitForSelector('.file-row .badge.queued', { timeout: 5000 });
  await page.waitForFunction(() => /of 3/.test(document.querySelector('.menubar .processing')?.textContent || ''), null, { timeout: 10000 });
  const pill = await page.locator('.menubar .processing').innerText();
  await shot(page, 'c2-processing');
  log('transcribing: pill', JSON.stringify(pill.replace(/\n/g, ' ')), '| badges', (await rows(page)).map((x) => x.badge).join(' / '));
  // shortest-first: stop.mp4 (20 s) must finish before interview.mp4 (60 s) starts
  await waitBadges(page, () => {
    const b = Object.fromEntries([...document.querySelectorAll('.file-row')].map((e) => [e.querySelector('.name').textContent, e.querySelector('.badge').className]));
    if (b['interview.mp4'].includes('processing') && !b['stop.mp4'].includes('done')) throw new Error('order wrong');
    return Object.values(b).every((c) => c.includes('done'));
  });
  await page.waitForSelector('.menubar .processing', { state: 'detached', timeout: 10000 });
  log('all transcribed, shortest first; PROCESSING pill gone');

  // cancel: add a longer file, start it, cancel it from the right-click menu
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, FILES + '/long.mp4');
  await page.locator('.files-head button', { hasText: 'Import Video…' }).click();
  await page.waitForSelector('.file-row:has-text("long.mp4")');
  await page.locator('.file-row', { hasText: 'long.mp4' }).locator('.name').click();
  await page.locator('.files-head button', { hasText: 'Transcribe Selected' }).click();
  await page.waitForSelector('.file-row:has-text("long.mp4") .badge.processing');
  await page.locator('.file-row', { hasText: 'long.mp4' }).click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Cancel transcription' }).click();
  await page.waitForSelector('.file-row:has-text("long.mp4") .badge.new', { timeout: 10000 });
  await page.waitForSelector('.menubar .processing', { state: 'detached', timeout: 10000 });
  log('cancelled a running transcription from the right-click menu -> back to "Not transcribed"');

  // search across everything
  const input = page.locator('.search-big input');
  await input.fill('lazy dog');
  await page.waitForSelector('.hit');
  const hits1 = await page.$$eval('.hits:not(.partial) .hit', (els) => els.map((e) => ({
    name: e.querySelector('.name').textContent, counts: e.querySelector('.counts').textContent, ctx: e.querySelector('.context mark').textContent })));
  const note = await page.locator('.search-note').last().innerText();
  check(hits1.length === 3 && hits1.every((h) => /lazy dog/i.test(h.ctx)), 'phrase hits ' + JSON.stringify(hits1));
  check(/1 file isn't transcribed yet/.test(note), 'not-searched note: ' + note);
  log('search "lazy dog":', hits1.map((h) => `${h.name} ${h.counts}`).join(' | '), '|', note);
  await input.fill('lazy dog, camera');
  await page.waitForFunction(() => document.querySelectorAll('.hits:not(.partial) .hit .counts span').length === 6);
  const sum2 = await page.locator('.search-summary').first().innerText();
  check(/3 files contain all 2 terms/.test(sum2), sum2);
  await shot(page, 'c3-search');
  await input.fill('lazy dog, zebra');
  await page.waitForSelector('.search-summary.partial');
  const sum3 = await page.locator('.search-summary').first().innerText();
  check(/No files contain all of those terms/.test(sum3) && (await page.locator('.hits.partial .hit').count()) === 3, sum3);
  log('"lazy dog, camera" ->', sum2.replace(/\n/g, ' '), '| "lazy dog, zebra" ->', sum3, '+ 3 partial');

  // double-click a result: opens in the Video tab with the search filled in, same count
  await input.fill('lazy dog');
  await page.waitForFunction(() => document.querySelectorAll('.hits:not(.partial) .hit').length === 3);
  const target = page.locator('.hits .hit', { hasText: 'interview.mp4' });
  const want = Number((await target.locator('.counts b').innerText()).replace('×', ''));
  await target.click();
  check(await page.locator('.file-row.sel .name').innerText() === 'interview.mp4', 'click selects in list');
  await target.dblclick();
  await page.waitForSelector('.tabs button.on:has-text("Video")');
  await page.waitForSelector('.segment .word');
  check(await page.locator('.search-bar input').inputValue() === 'lazy dog', 'search prefilled');
  await page.waitForFunction((n) => (document.querySelector('.search-bar .count')?.textContent || '').endsWith(`of ${n}`), want, { timeout: 5000 });
  await shot(page, 'c4-opened-from-search');
  log('double-clicked result -> Video tab "interview", search prefilled, count', await page.locator('.search-bar .count').innerText(), '(Collection said', want + ')');

  // expand a result (+) to list every instance; double-click one to jump there
  await page.keyboard.press('Control+1');
  await page.waitForSelector('.collection:not([hidden])');
  const hitI = page.locator('.hits .hit', { hasText: 'interview.mp4' });
  check(await page.locator('.hits .hit .expand').count() === 3, 'a + on every result with more than one instance');
  await hitI.locator('.expand').click();
  await hitI.locator('.inst').first().waitFor();
  const inst = await hitI.locator('.inst').evaluateAll((els) => els.map((e) => ({
    t: e.querySelector('.t').textContent, who: e.querySelector('.who').textContent, m: e.querySelector('mark').textContent })));
  check(inst.length === want && inst.every((x) => /lazy dog/i.test(x.m)), 'instances ' + JSON.stringify(inst));
  check(await hitI.locator('.expand').innerText() === '−', 'button turns into minus');
  await shot(page, 'c3b-instances');
  log('+ expands', inst.length, 'instances:', inst.slice(0, 3).map((x) => `${x.t} ${x.who}`).join(', '), '…');
  // jump to the 4th instance; the video was left at 33 s on the same file, so this tests the "already open" path
  const toSec = (s) => s.split(':').reduce((a, x) => a * 60 + Number(x), 0);
  await hitI.locator('.inst').nth(3).dblclick();
  await page.waitForSelector('.tabs button.on:has-text("Video")');
  await page.waitForFunction(() => (document.querySelector('.search-bar .count')?.textContent || '').startsWith('4 of'), null, { timeout: 5000 });
  const tJump = await page.evaluate(() => document.querySelector('video').currentTime);
  const curVis = await page.evaluate(() => { const e = document.querySelector('.word.match-current'), c = document.querySelector('.transcript');
    const r = e.getBoundingClientRect(), cr = c.getBoundingClientRect(); return r.top >= cr.top && r.bottom <= cr.bottom; });
  check(Math.abs(tJump - toSec(inst[3].t)) < 1.1 && curVis, `jump to ${inst[3].t}: video at ${tJump}, visible ${curVis}`);
  await shot(page, 'c3c-jumped-to-instance');
  log('double-clicked instance 4 at', inst[3].t, '-> Video tab at', tJump.toFixed(1), 's, search shows "4 of', want + '", match in view');
  // and on a file that isn't open yet (switches the Video tab to it)
  await page.keyboard.press('Control+1');
  const hitA = page.locator('.hits .hit', { hasText: 'arrest.mp4' });
  await hitA.locator('.expand').click();
  await hitA.locator('.inst').nth(1).waitFor();
  const tA = toSec(await hitA.locator('.inst').nth(1).locator('.t').innerText());
  await hitA.locator('.inst').nth(1).dblclick();
  await page.waitForSelector('.tabs button.on:has-text("arrest")');
  await page.waitForFunction(() => (document.querySelector('.search-bar .count')?.textContent || '').startsWith('2 of'), null, { timeout: 10000 });
  await page.waitForFunction((t) => Math.abs(document.querySelector('video').currentTime - t) < 1.1, tA, { timeout: 10000 });
  log('double-clicked instance 2 of arrest.mp4 -> opened it at', tA, 's, "2 of …"');
  // back to interview for the tab checks below
  await page.keyboard.press('Control+1');
  await page.locator('.hits .hit', { hasText: 'interview.mp4' }).locator('.hit-top').dblclick();
  await page.waitForSelector('.tabs button.on:has-text("interview")');
  await page.waitForSelector('.segment .word');

  // tabs keep their state
  await page.evaluate(() => { document.querySelector('video').currentTime = 33; });
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+1');
  await page.waitForSelector('.collection:not([hidden])');
  check(await input.inputValue() === 'lazy dog', 'collection search kept');
  await page.keyboard.press('Control+2');
  await page.waitForSelector('.collection[hidden]', { state: 'attached' });
  const t = await page.evaluate(() => document.querySelector('video').currentTime);
  check(Math.abs(t - 33) < 0.5, 'video position kept: ' + t);
  check(await page.locator('.toolbar button', { hasText: 'Export Transcript' }).isVisible(), 'export buttons on Video tab');
  await page.keyboard.press('Control+1');
  check((await page.locator('.toolbar').count()) === 0, 'no export buttons on Collection tab');
  log('⌘1/⌘2 switch tabs; video position, search kept; export buttons only on Video tab');

  // Bodyworn Camera #: columns, click-to-edit, Set Camera #… button, right-click, search
  const cols = await page.$$eval('.file-cols span', (els) => els.map((e) => e.textContent).filter(Boolean));
  check(JSON.stringify(cols) === JSON.stringify(['Filename', 'Bodyworn Camera #', 'Length', 'Status']), 'columns ' + JSON.stringify(cols));
  const camOf = (name) => page.locator('.file-row', { hasText: name }).locator('.cam').innerText();
  check((await camOf('interview.mp4')) === '+ Add', 'empty camera shows + Add');
  await page.locator('.file-row', { hasText: 'interview.mp4' }).locator('.cam').click();
  await page.locator('.cam-input').fill('BWC-1142');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.file-row')].some((r) => r.textContent.includes('interview.mp4') && r.querySelector('.cam')?.textContent === 'BWC-1142'));
  await page.locator('.file-row', { hasText: 'interview.mp4' }).locator('.cam').click();
  await page.locator('.cam-input').fill('zzz');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
  check((await camOf('interview.mp4')) === 'BWC-1142', 'Esc cancels the edit');
  log('camera cell: click, type, Enter saves; Esc cancels');

  await page.locator('.file-row', { hasText: 'stop.mp4' }).locator('.name').click();
  await page.locator('.file-row', { hasText: 'long.mp4' }).locator('.name').click({ modifiers: ['Control'] });
  check(await page.locator('.files-head button', { hasText: 'Set Camera' }).count() === 0, 'no Set Camera # button in the Collection');
  await page.locator('.file-row', { hasText: 'long.mp4' }).locator('.name').click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Set Bodyworn Camera # for 2 videos…' }).click();
  await page.waitForSelector('.modal.prompt h2:has-text("for 2 videos")');
  await page.locator('.modal.prompt input').fill('BWC-77');
  await page.locator('.modal.prompt button', { hasText: 'OK' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.file-row .cam')].filter((c) => c.textContent === 'BWC-77').length === 2);
  await page.locator('.file-row', { hasText: 'arrest.mp4' }).click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Set Bodyworn Camera #…' }).click();
  await page.locator('.modal.prompt input').fill('BWC-77');
  await page.locator('.modal.prompt button', { hasText: 'OK' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.file-row .cam')].filter((c) => c.textContent === 'BWC-77').length === 3);
  log('right-click → Set Bodyworn Camera #… for 2 selected videos, then for another');

  await input.fill('bwc-77');
  await page.waitForFunction(() => document.querySelectorAll('.hits .hit .cam-term').length === 3, null, { timeout: 5000 });
  check(/^3 files contain/.test(await page.locator('.search-summary').first().innerText()), 'camera search: 3 files');
  await input.fill('BWC-77, lazy dog');
  await page.waitForFunction(() => document.querySelectorAll('.hits:not(.partial) .hit').length >= 1 && document.querySelectorAll('.hits.partial .hit').length >= 1, null, { timeout: 5000 });
  const camHits = await page.$$eval('.hits:not(.partial) .hit', (els) => els.map((e) => e.querySelector('.hit-cam')?.textContent));
  check(camHits.every((c) => c === 'Camera # BWC-77'), 'results show the camera # ' + JSON.stringify(camHits));
  check(await page.locator('.hits.partial .hit', { hasText: 'long.mp4' }).count() === 1, 'untranscribed long.mp4 is a partial match (camera only)');
  await shot(page, 'c6-camera');
  log('search "bwc-77" lists that camera\'s 3 videos (one untranscribed); "BWC-77, lazy dog" combines camera and words');
  await input.fill('lazy dog');

  // remove from collection; missing file
  await page.locator('.file-row', { hasText: 'stop.mp4' }).click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Remove from collection' }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll('.file-row .name')].some((e) => e.textContent === 'stop.mp4'));
  check(fs.existsSync(FILES + '/case 12/stop.mp4'), 'file untouched');
  fs.unlinkSync(FILES + '/case 12/more/arrest.mp4');
  await page.waitForSelector('.file-row:has-text("arrest.mp4") .badge.missing', { timeout: 10000 });
  await page.locator('.file-row', { hasText: 'arrest.mp4' }).locator('.name').dblclick();
  await page.waitForSelector('.toast.error:has-text("moved or deleted")');
  await shot(page, 'c5-missing');
  log('removed stop.mp4 (file kept on disk); deleted arrest.mp4 shows "File missing" and won\'t open');

  console.log(errors.length ? '✘ page errors:\n' + errors.join('\n') : '✔ no page errors (run 1)');
  await app.close();

  // restart: the Collection is still there
  ({ app, page, errors } = await launch());
  await page.waitForSelector('.file-row', { state: 'attached' });
  r = await rows(page);
  check(JSON.stringify(r.map((x) => x.name)) === JSON.stringify(['arrest.mp4', 'interview.mp4', 'long.mp4']), 'after restart ' + JSON.stringify(r));
  check(r[1].badge === '✓ Transcribed' && r[2].badge === 'Not transcribed', 'statuses kept');
  check((await page.locator('.file-row', { hasText: 'interview.mp4' }).locator('.cam').innerText()) === 'BWC-1142', 'camera # kept after restart');
  log('after restart:', r.map((x) => `${x.name} (${x.badge})`).join(', '));
  console.log(errors.length ? '✘ page errors:\n' + errors.join('\n') : '✔ no page errors (run 2)');
  await app.close();
})().catch((e) => { console.error('✘', e); process.exit(1); });
