// Renders icon.svg to icon.png (1024) and small preview sizes with the bundled Chromium.
// Then make-icons.py turns icon.png into icon.icns (Mac) and icon.ico (Windows).
//   cd desktop/build && NODE_PATH=$(npm root -g) node make-icons.js && python3 make-icons.py
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.screenshot({ path: path.join(__dirname, 'icon.png'), omitBackground: true });
  await browser.close();
  console.log('icon.png written');
})();
