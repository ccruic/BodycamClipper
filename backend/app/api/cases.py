from fastapi import APIRouter, HTTPException

from app.models import CaseInfo, CaseOpenRequest, CaseSaveRequest, CaseStateRequest
from app.services import cases

router = APIRouter(tags=["cases"])


@router.get("/case", response_model=CaseInfo)
def get_case() -> CaseInfo:
    """The open case (reopened on startup), with the app state to restore and the recent cases."""
    return CaseInfo(**cases.info())


@router.post("/case/new", response_model=CaseInfo)
def new_case() -> CaseInfo:
    return CaseInfo(**cases.new())


@router.post("/case/open", response_model=CaseInfo)
def open_case(req: CaseOpenRequest) -> CaseInfo:
    try:
        return CaseInfo(**cases.open_case(req.path))
    except cases.CaseError as e:
        raise HTTPException(400, str(e)) from e


@router.post("/case/save", response_model=CaseInfo)
def save_case(req: CaseSaveRequest) -> CaseInfo:
    """Save Case (path the first time). After that the case autosaves."""
    try:
        return CaseInfo(**cases.save(req.path, req.ui))
    except cases.CaseError as e:
        raise HTTPException(400, str(e)) from e


@router.post("/case/state")
def case_state(req: CaseStateRequest) -> dict:
    """The app's 'where you left it' state, sent whenever it changes (autosaved)."""
    cases.set_ui(req.ui)
    return {"ok": True}
