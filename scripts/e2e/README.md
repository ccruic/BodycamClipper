# End-to-end tests

They drive the real Electron app with Playwright, using the stand-in ("fake") engines, so no AI
models are needed. About a minute each.

Needs:

- a scratch folder `S` holding `venv/` (a Python with the engine's packages: fastapi, uvicorn,
  numpy, reportlab, httpx) and `proc/five-min.mp4` (any video of about 5 minutes with sound; or
  set `VIDEO`)
- Electron installed in `desktop/node_modules` (`bash fix-electron.sh` if it isn't), the
  frontend built (`cd frontend && npm run build`), and Playwright (`npm i -g playwright`)
- on Linux, `xvfb-run`

```bash
cd scripts/e2e && S=/path/to/scratch NODE_PATH=$(npm root -g) xvfb-run -a -s "-screen 0 1600x1000x24" node run.js
```

`collection.js` (the Collection tab) and `cases.js` (cases) run the same way. Screenshots and
exported files land in `$S/e2e/out`.
