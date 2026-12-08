const { _electron } = require('playwright');
const fs = require('fs');
fs.mkdirSync((process.env.S || '.') + '/e2e/out', { recursive: true });
// End-to-end test of the real Electron app with the fake engines (no AI models needed).
// Env: S = a scratch folder holding venv/ (Python with the backend deps) and proc/five-min.mp4
//      (any ~5 min video with sound); outputs go to $S/e2e/out. Linux needs xvfb-run. See scripts/e2e/README.md.
const path = require('path');
const S = process.env.S, OUT = S + '/e2e/out', VIDEO = process.env.VIDEO || S + '/proc/five-min.mp4';
const desktop = path.resolve(__dirname, '../../desktop');
const log = (...a) => console.log('✔', ...a);
const shot = (p, n) => p.screenshot({ path: `${OUT}/${n}.png` });

(async () => {
  fs.rmSync(S + '/e2e/data', { recursive: true, force: true });
  for (const f of ['clip.mp4', 'clip.pdf', 'tbclip.mp4', 'tbclip.pdf']) fs.rmSync(OUT + '/' + f, { force: true });
  const app = await _electron.launch({
    executablePath: desktop + '/node_modules/electron/dist/electron',
    args: ['--no-sandbox', desktop],
    env: { ...process.env, TE_ASR_ENGINE: 'fake', TE_DIAR_ENGINE: 'fake', TE_DATA_DIR: S + '/e2e/data',
           TE_PYTHON: S + '/venv/bin/python', TE_CHUNK_S: '60', TE_CHUNK_OVERLAP_S: '10' },
  });
  const errors = [];
  const page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForSelector('.menubar');
  await shot(page, '1-empty');
  log('window opened, empty state');

  // stub dialogs in the main process
  const stubDialogs = (save) => app.evaluate(({ dialog }, [video, save]) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [video] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: save });
  }, [VIDEO, save]);
  const sendMenu = (a) => app.evaluate(({ BrowserWindow }, a) => BrowserWindow.getAllWindows()[0].webContents.send('menu', a), a);

  await stubDialogs(OUT + '/clip.mp4');
  await sendMenu('file:open');
  await page.waitForSelector('.progress-panel', { timeout: 20000 });
  log('progress panel shown');
  await page.waitForSelector('.menubar .processing .spinner', { timeout: 5000 });
  await shot(page, '2a-processing');
  log('PROCESSING indicator:', JSON.stringify(await page.locator('.menubar .processing').innerText()));
  await page.waitForSelector('.segment .word', { timeout: 30000 });
  await shot(page, '2-streaming');
  log('partial text streaming in while transcribing:', await page.locator('.segment').count(), 'paragraphs');
  await page.waitForSelector('.speaker-label[data-speaker]', { timeout: 60000 });
  await page.waitForSelector('.menubar .processing', { state: 'detached', timeout: 5000 });
  log('PROCESSING indicator gone when finished');
  await page.waitForTimeout(500);
  const nWords = await page.locator('.word').count();
  log('final transcript:', nWords, 'words,', await page.locator('.segment').count(), 'paragraphs');
  await page.waitForFunction(() => document.querySelector('.wave-box div')?.shadowRoot, null, { timeout: 10000 });
  log('waveform rendered');

  // click-to-seek
  const w = page.locator('.word[data-i="200"]');
  await w.scrollIntoViewIfNeeded();
  await w.click();
  const t = await page.evaluate(() => document.querySelector('video').currentTime);
  log('clicked word 200 -> video at', t.toFixed(2), 's');

  // play: active word follows
  await page.evaluate(() => { const v = document.querySelector('video'); v.muted = true; return v.play(); });
  await page.waitForTimeout(1500);
  const a1 = await page.evaluate(() => document.querySelector('.word.active')?.dataset.i);
  await page.waitForTimeout(1200);
  const a2 = await page.evaluate(() => document.querySelector('.word.active')?.dataset.i);
  await page.evaluate(() => document.querySelector('video').pause());
  log('active word while playing:', a1, '->', a2);
  await shot(page, '3-playing');

  // drag-select words 205..230 in the transcript
  const b1 = await page.locator('.word[data-i="205"]').boundingBox();
  const b2 = await page.locator('.word[data-i="230"]').boundingBox();
  await page.mouse.move(b1.x + 2, b1.y + b1.height / 2);
  await page.mouse.down();
  await page.mouse.move(b2.x + b2.width - 2, b2.y + b2.height / 2, { steps: 8 });
  await page.mouse.up();
  const sel = await page.locator('.word.selected').count();
  const region = await page.evaluate(() => document.querySelector('.wave-box div').shadowRoot.querySelectorAll('[part~="region"]').length);
  log('selected', sel, 'words in transcript; waveform regions:', region);

  // Ctrl+C copies the selected words with "[start-end]" in front (no camera number set yet)
  const readClip = () => app.evaluate(({ clipboard }) => clipboard.readText());
  const wordText = (i) => page.locator(`.word[data-i="${i}"]`).innerText();
  await app.evaluate(({ clipboard }) => clipboard.writeText(''));
  await page.keyboard.press('Control+C');
  await page.waitForTimeout(200);
  const c1 = await readClip();
  if (!/^\[\d\d:\d\d-\d\d:\d\d\] \S/.test(c1) || !c1.includes(await wordText(205)) || !c1.trim().endsWith((await wordText(230)).trim()))
    throw new Error('Ctrl+C copy format wrong: ' + JSON.stringify(c1));
  log('Ctrl+C copied with times, no camera yet:', JSON.stringify(c1.slice(0, 60)) + '…');

  // right-click -> context menu -> Clip video… -> dialog (Include transcript? off) -> .mp4 only
  await page.locator('.word[data-i="210"]').click({ button: 'right' });
  await page.waitForSelector('.menu');
  await shot(page, '4-context-menu');
  if (await page.locator('.menu li', { hasText: /audio/i }).count()) throw new Error('audio-only option still shown');
  await page.locator('.menu li', { hasText: 'Clip video…' }).click();
  await page.waitForSelector('.modal.clip');
  await page.locator('.modal.clip input[type=checkbox]').setChecked(false);   // remembered from last time
  await page.locator('.modal.clip button', { hasText: 'Save Clip…' }).click();
  await page.waitForSelector('.toast:has-text("Saved clip.mp4")', { timeout: 30000 });
  if (fs.existsSync(OUT + '/clip.pdf')) throw new Error('transcript saved without being asked for');
  log('clip export toast; files:', fs.existsSync(OUT + '/clip.mp4'), '(no transcript)');
  await shot(page, '5-clip-saved');

  // copy with speakers
  await page.locator('.word[data-i="210"]').click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Copy with Speakers' }).click();
  const clip = await app.evaluate(({ clipboard }) => clipboard.readText());
  log('copied:', JSON.stringify(clip.slice(0, 70)) + '…');

  // rename speaker via label menu + prompt
  await page.locator('.speaker-label[data-speaker]').first().click();
  await page.locator('.menu li', { hasText: 'Rename' }).click();
  await page.fill('.modal.prompt input', 'Officer');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.speaker-label:has-text("Officer")');
  log('renamed speaker ->', await page.locator('.speaker-label:has-text("Officer")').count(), 'labels now "Officer"');

  // reassign selection to a new speaker
  await page.locator('.word[data-i="210"]').click({ button: 'right' });
  await page.locator('.menu li', { hasText: 'Spoken by' }).hover();
  await page.locator('.submenu li', { hasText: 'New speaker' }).click();
  await page.fill('.modal.prompt input', 'Bystander');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.speaker-label:has-text("Bystander")');
  log('assigned selection to new speaker "Bystander"');

  // waveform drag-select -> transcript selection
  await page.keyboard.press('Escape');
  const wb = await page.locator('.wave-box').boundingBox();
  await page.mouse.move(wb.x + wb.width * 0.30, wb.y + wb.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(wb.x + wb.width * 0.34, wb.y + wb.height * 0.6, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  log('waveform drag selected', await page.locator('.word.selected').count(), 'words in transcript');
  await app.evaluate(({ clipboard }) => clipboard.writeText(''));
  await page.keyboard.press('Control+C');
  await page.waitForTimeout(200);
  const c2 = await readClip();
  if (!/^\[\d\d:\d\d-\d\d:\d\d\] \S/.test(c2)) throw new Error('Ctrl+C after waveform drag: ' + JSON.stringify(c2));
  log('Ctrl+C also copies a selection made on the waveform:', JSON.stringify(c2.slice(0, 40)) + '…');
  await shot(page, '6-waveform-selection');

  // zoom buttons
  const sw = () => page.evaluate(() => document.querySelector('.wave-box div').shadowRoot.querySelector('.wrapper').scrollWidth);
  const w0 = await sw();
  await page.locator('button[title="Zoom in"]').click(); await page.locator('button[title="Zoom in"]').click();
  await page.waitForTimeout(300);
  const w1 = await sw();
  await shot(page, '6b-zoomed');
  await page.locator('button[title="Zoom out"]').click(); await page.locator('button[title="Zoom out"]').click(); await page.locator('button[title="Zoom out"]').click();
  await page.waitForTimeout(300);
  const w2 = await sw();
  if (!(w1 > w0 * 2 && w2 <= w0 + 2)) throw new Error(`zoom widths ${w0} ${w1} ${w2}`);
  log('zoom buttons: width', w0, '->', w1, '->', w2);

  // sync: paused, transcript scrolled to top, click near the end of the waveform -> transcript follows
  const visibleActive = () => page.evaluate(() => {
    const c = document.querySelector('.transcript'), a = document.querySelector('.word.active');
    if (!a) return null;
    const r = a.getBoundingClientRect(), cr = c.getBoundingClientRect();
    return { word: Number(a.dataset.i), visible: r.top >= cr.top && r.bottom <= cr.bottom, t: document.querySelector('video').currentTime };
  });
  await page.evaluate(() => { document.querySelector('video').pause(); document.querySelector('.transcript').scrollTop = 0; });
  await page.waitForTimeout(300);
  const wb2 = await page.locator('.wave-box').boundingBox();
  await page.mouse.click(wb2.x + wb2.width * 0.62, wb2.y + wb2.height * 0.5);
  await page.waitForTimeout(600);
  const s1 = await visibleActive();
  if (!s1 || !s1.visible || s1.t < 170) throw new Error('waveform click did not sync: ' + JSON.stringify(s1));
  await shot(page, '6c-synced-after-waveform-click');
  // same via the video's own time bar (sets currentTime directly)
  await page.evaluate(() => { document.querySelector('.transcript').scrollTop = 0; document.querySelector('video').currentTime = 150; });
  await page.waitForTimeout(600);
  const s2 = await visibleActive();
  if (!s2 || !s2.visible) throw new Error('video seek did not sync: ' + JSON.stringify(s2));
  log('paused sync: waveform click ->', s1.t.toFixed(1), 's word', s1.word, 'in view; video seek -> word', s2.word, 'in view');

  // search
  await page.keyboard.press('Control+f');
  if (!(await page.evaluate(() => document.activeElement?.matches('.search-bar input')))) throw new Error('Ctrl+F did not focus search');
  await page.keyboard.type('LAZY dog.');
  await page.waitForTimeout(300);
  const cnt1 = await page.locator('.search-bar .count').innerText();
  const marked = await page.locator('.word.match').count();
  const cur1 = await page.locator('.word.match-current').count();
  const tBefore = await page.evaluate(() => document.querySelector('video').currentTime);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  const cnt2 = await page.locator('.search-bar .count').innerText();
  const tAfter = await page.evaluate(() => document.querySelector('video').currentTime);
  const curText = await page.evaluate(() => [...document.querySelectorAll('.word.match-current')].map((e) => e.textContent.trim()).join(' '));
  const curVisible = await page.evaluate(() => { const e = document.querySelector('.word.match-current'), c = document.querySelector('.transcript');
    const r = e.getBoundingClientRect(), cr = c.getBoundingClientRect(); return r.top >= cr.top && r.bottom <= cr.bottom; });
  await shot(page, '6d-search');
  if (!/of/.test(cnt1) || marked < 4 || cur1 !== 2 || cnt1 === cnt2 || !/lazy dog/i.test(curText) || !curVisible || Math.abs(tAfter - tBefore) < 0.5)
    throw new Error('search failed ' + JSON.stringify({ cnt1, cnt2, marked, cur1, curText, curVisible, tBefore, tAfter }));
  await page.locator('.search-bar input').fill('zzzz');
  await page.waitForTimeout(200);
  const none = await page.locator('.search-bar .count').innerText();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const left = await page.locator('.word.match').count();
  if (none !== 'No matches' || left !== 0) throw new Error('search clear failed ' + none + ' ' + left);
  log('search: "LAZY dog." ->', cnt1, '->', cnt2, '| current:', curText, '| video jumped', tBefore.toFixed(1), '->', tAfter.toFixed(1), '| no-match + Esc ok');

  // Set Camera #… next to the speakers legend above the waveform
  await page.locator('.wave-head button.set-cam', { hasText: 'Set Camera #…' }).click();
  await page.locator('.modal.prompt input').fill('BWC-9');
  await page.locator('.modal.prompt button', { hasText: 'OK' }).click();
  await page.waitForSelector('.wave-head button.set-cam.has:has-text("Camera # BWC-9")', { timeout: 5000 });
  await shot(page, '9c-camera-button');
  log('Set Camera #… above the waveform -> shows "Camera # BWC-9"');

  // right-click -> Copy: now with the camera number in front
  await page.locator('.word[data-i="205"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const d1 = await page.locator('.word[data-i="205"]').boundingBox();
  const d2 = await page.locator('.word[data-i="212"]').boundingBox();
  await page.mouse.move(d1.x + 2, d1.y + d1.height / 2); await page.mouse.down();
  await page.mouse.move(d2.x + d2.width - 2, d2.y + d2.height / 2, { steps: 6 }); await page.mouse.up();
  await app.evaluate(({ clipboard }) => clipboard.writeText(''));
  await page.locator('.word[data-i="208"]').click({ button: 'right' });
  await page.locator('.menu li', { hasText: /^Copy$/ }).click();
  await page.waitForTimeout(200);
  const c3 = await readClip();
  const want = (await Promise.all([205, 206, 207, 208, 209, 210, 211, 212].map(wordText))).map((s) => s.trim()).join(' ');
  if (!/^\[BWC-9 \d\d:\d\d-\d\d:\d\d\] /.test(c3) || !c3.endsWith('] ' + want)) throw new Error('right-click Copy: ' + JSON.stringify(c3) + ' want ' + want);
  log('right-click → Copy:', JSON.stringify(c3));

  // toolbar buttons
  if (await page.locator('button.tool', { hasText: /Export Video|Export Audio/ }).count()) throw new Error('old toolbar buttons still shown');
  await stubDialogs(OUT + '/tbclip.mp4');
  await page.locator('button.tool', { hasText: 'Clip Video' }).click();
  await page.waitForSelector('.modal.clip');
  await page.locator('.modal.clip input[type=checkbox]').setChecked(true);    // Include transcript?
  await shot(page, '9b-clip-dialog');
  await page.locator('.modal.clip button', { hasText: 'Save Clip…' }).click();
  await page.waitForSelector('.toast:has-text("Saved tbclip.mp4 and tbclip.pdf")', { timeout: 30000 });
  if (!fs.existsSync(OUT + '/tbclip.pdf')) throw new Error('clip transcript missing');
  await stubDialogs(OUT + '/tb.pdf');
  await page.locator('button.tool', { hasText: 'Export Transcript' }).click();
  await page.waitForSelector('.toast:has-text("Saved tb.pdf")', { timeout: 15000 });
  log('toolbar exports:', ['tbclip.mp4', 'tbclip.pdf', 'tb.pdf'].map((f) => fs.existsSync(OUT + '/' + f)).join(' '));

  // export TXT + PDF via native menu (the only text formats)
  await stubDialogs(OUT + '/transcript.txt');
  await sendMenu('export:txt');
  await page.waitForSelector('.toast:has-text("transcript.txt")', { timeout: 15000 });
  if (!fs.readFileSync(OUT + '/transcript.txt', 'utf8').includes('// BEGIN TRANSCRIPTION //')) throw new Error('txt markers missing');
  await stubDialogs(OUT + '/transcript.pdf');
  await sendMenu('export:pdf');
  await page.waitForSelector('.toast:has-text("transcript.pdf")', { timeout: 15000 });
  log('exports:', fs.statSync(OUT + '/transcript.txt').size, 'byte txt,', fs.statSync(OUT + '/transcript.pdf').size, 'byte pdf');

  // menu bar + options dialog
  await page.locator('.menubar > button', { hasText: /^Export$/ }).dispatchEvent('mousedown');
  await page.waitForSelector('.menu');
  await shot(page, '7-export-menu');
  await page.keyboard.press('Escape');
  await sendMenu('options:open');
  await page.waitForSelector('.modal.options');
  const det = page.locator('.modal.options label', { hasText: 'Speaker detection' }).locator('select');
  if (await det.inputValue() !== 'standard') throw new Error('speaker detection should default to Standard');
  await det.selectOption('faster');
  await page.waitForSelector('.modal.options .note');
  await shot(page, '8-options');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('options')).speakerDetection);
  if (saved !== 'faster') throw new Error('speaker detection setting not remembered: ' + saved);
  await det.selectOption('standard');
  if (await page.locator('.modal.options .note').count()) throw new Error('Faster note should hide on Standard');
  log('Options → Speaker detection: Standard by default, Faster shows its note and is remembered');
  await page.locator('.modal.options button', { hasText: 'Done' }).click();

  // re-open: cached, instant
  const t0 = Date.now();
  await sendMenu('file:open');
  await page.waitForSelector('.speaker-label:has-text("Officer")', { timeout: 10000 });
  log('re-opened from cache in', Date.now() - t0, 'ms (speaker names kept)');

  console.log(errors.length ? '✘ page errors:\n' + errors.join('\n') : '✔ no page errors');
  await app.close();
})().catch((e) => { console.error('✘', e); process.exit(1); });
