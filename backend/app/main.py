import argparse
import logging
import os
import sys
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import config
from app.api import cases as cases_api, clips, exports, jobs as jobs_api, library as library_api, media, transcripts
from app.services import cases, diarizer, jobs, transcriber


@asynccontextmanager
async def lifespan(_: FastAPI):
    config.JOBS_DIR.mkdir(parents=True, exist_ok=True)
    jobs.restore()          # carry on with whatever was queued when the app last quit
    cases.start()           # autosave for the open case
    yield
    cases.stop()            # write any unsaved changes
    jobs.shutdown()


app = FastAPI(title="Bodycam Clipper Engine", lifespan=lifespan)

# Renderer origin: Vite dev server in development, file:// ("null") in packaged builds.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "null"],
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (media.router, library_api.router, cases_api.router, jobs_api.router, transcripts.router, clips.router, exports.router):
    app.include_router(r, prefix="/api")


@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "asr_engine": transcriber.engine_name(), "diar_engine": diarizer.engine_name()}


_server = None   # the running uvicorn server (for /api/shutdown and the parent watchdog)


@app.post("/api/shutdown")
def shutdown_engine() -> dict:
    """Electron calls this when the app quits: finish cleanly (save the case, stop the workers)."""
    if _server is not None:
        _server.should_exit = True
    return {"ok": True}


def _parent_alive(pid: int) -> bool:
    if sys.platform == "win32":
        import ctypes
        k32 = ctypes.windll.kernel32
        h = k32.OpenProcess(0x00100000, False, pid)        # SYNCHRONIZE
        if not h:
            return False
        try:
            return k32.WaitForSingleObject(h, 0) != 0        # 0 = it has exited
        finally:
            k32.CloseHandle(h)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _watch_parent(pid: int) -> None:
    """If the app is gone (crashed, killed), shut down rather than linger with models in memory."""
    import threading
    import time

    def loop():
        while _parent_alive(pid):
            time.sleep(2)
        logging.getLogger("engine").warning("the app has gone; shutting down")
        if _server is not None:
            _server.should_exit = True
        time.sleep(15)
        os._exit(0)

    threading.Thread(target=loop, daemon=True).start()


def run() -> None:
    """Entry point used by Electron: `python -m app.main --port 53817 --parent-pid 1234`."""
    global _server
    import uvicorn

    p = argparse.ArgumentParser()
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--parent-pid", type=int, default=None)
    args = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    _server = uvicorn.Server(uvicorn.Config(app, host=args.host, port=args.port))
    if args.parent_pid:
        _watch_parent(args.parent_pid)
    _server.run()


if __name__ == "__main__":
    import multiprocessing

    multiprocessing.freeze_support()  # needed for worker processes in the packaged app
    run()
