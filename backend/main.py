import asyncio
import math
import os
import re
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, StringConstraints
from starlette.background import BackgroundTask

from .discovery import PharmacyDiscovery
from .dispatch import Dispatcher
from .intake import IntakeRequest, parse_intake
from .models import ContactInput, JobInput, OfferInput, TerminalCallbackStatuses, TerminalCallStatuses, utc_now
from .sarvam import SarvamAdapter, SarvamSettings
from .store import Store, get_call, public_snapshot, request_from
from .transcripts import merge_final_transcript, normalize_transcript, update_transcript


CallId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]


class ProgressInput(BaseModel):
    call_id: CallId
    transcript: Any


class OfferToolInput(OfferInput):
    transcript: Any = None


class FinalResult(BaseModel):
    attempt_id: str = Field(min_length=1, max_length=300)
    status: Literal["connected", "no_answer", "busy", "failed"]
    app_id: str
    app_version: int
    interaction_id: str | None = Field(default=None, max_length=300)
    interaction_transcript: list[dict] | None = None
    webhook_config: dict | None = None


def call_timeout() -> float:
    try:
        value = float(os.getenv("CALLSAATHI_CALL_TIMEOUT_SECONDS", "90"))
    except ValueError:
        return 90
    return value if math.isfinite(value) and value > 0 else 90


@asynccontextmanager
async def lifespan(app: FastAPI):
    store = Store(os.getenv("CALLSAATHI_DB", "data/callsaathi.db"))
    settings = SarvamSettings.from_environment()
    try:
        async with httpx.AsyncClient(timeout=12, trust_env=False) as client:
            dispatcher = Dispatcher(store, SarvamAdapter(settings, client) if settings else None, call_timeout())
            app.state.store = store
            app.state.dispatcher = dispatcher
            app.state.sarvam = settings
            app.state.http = client
            app.state.discovery = PharmacyDiscovery(client)
            for job_id in store.running_ids():
                dispatcher.schedule(job_id)
            try:
                yield
            finally:
                await dispatcher.close()
    finally:
        store.db.close()


app = FastAPI(title="CallSaathi", lifespan=lifespan)


@app.get("/api/config")
async def config(request: Request):
    return {"live_available": request.app.state.sarvam is not None}


@app.post("/api/intake")
async def intake(payload: IntakeRequest, request: Request):
    return await parse_intake(payload.brief, request.app.state.http)


@app.get("/api/pharmacies")
async def pharmacies(request: Request, locality: Annotated[str, Query(min_length=2, max_length=120)]):
    try:
        async with asyncio.timeout(10):
            return await request.app.state.discovery.search(locality)
    except (httpx.HTTPError, ValueError, KeyError, TimeoutError):
        raise HTTPException(503, "Pharmacy listings are unavailable right now. Add a number manually to continue.") from None


@app.get("/api/contacts")
async def contacts(request: Request):
    return request.app.state.store.contacts()


@app.post("/api/contacts", status_code=201)
async def add_contact(contact: ContactInput, request: Request):
    return request.app.state.store.save_contact(contact)


@app.delete("/api/contacts/{contact_id}", status_code=204)
async def delete_contact(contact_id: str, request: Request):
    if not request.app.state.store.remove_contact(contact_id):
        raise HTTPException(404, "Contact not found.")
    return Response(status_code=204)


@app.post("/api/jobs", status_code=201)
async def create_job(job: JobInput, request: Request):
    if job.mode == "live":
        settings = request.app.state.sarvam
        if settings is None:
            raise HTTPException(503, "Live calling is not configured. Choose Demo to simulate calls.")
        requested_numbers = {job.callback_phone, *(contact.phone for contact in job.contacts)}
        if settings.allowlist and not requested_numbers <= settings.allowlist:
            raise HTTPException(403, "Every pharmacy and the callback number must be on the live allowlist.")
    state = request.app.state.store.create_job(job)
    request.app.state.dispatcher.schedule(state["id"])
    return public_snapshot(state)


@app.get("/api/jobs/{job_id}")
async def job_snapshot(job_id: str, request: Request):
    state = request.app.state.store.get(job_id)
    if state is None:
        raise HTTPException(404, "Job not found.")
    return public_snapshot(state)


@app.post("/api/jobs/{job_id}/stop")
async def stop_job(job_id: str, request: Request):
    state = request.app.state.dispatcher.stop_job(job_id)
    if state is None:
        raise HTTPException(404, "Job not found.")
    return public_snapshot(state)


@app.get("/api/jobs/{job_id}/calls/{call_id}/recording")
async def call_recording(job_id: CallId, call_id: CallId, request: Request):
    state = request.app.state.store.get(job_id)
    call, _ = get_call(state, call_id) if state and state["request"]["mode"] == "live" else (None, False)
    if not call or not call.get("app_id") or not call.get("interaction_id"):
        raise HTTPException(404, "Recording unavailable for this call.")
    adapter = request.app.state.dispatcher.sarvam
    if not adapter:
        raise HTTPException(503, "Call recording service is unavailable.")
    byte_range = request.headers.get("range", "")
    if byte_range and not re.fullmatch(r"bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})", byte_range):
        raise HTTPException(416, "The requested audio range is invalid.")
    try:
        upstream = await adapter.open_recording(call["app_id"], call["interaction_id"], byte_range)
    except httpx.HTTPError:
        raise HTTPException(502, "Could not reach the call recording service.") from None

    status = upstream.status_code
    headers = {
        key: upstream.headers[key]
        for key in ("accept-ranges", "content-range", "content-length")
        if key in upstream.headers
    }
    headers["Cache-Control"] = "private, no-store"
    if status == 416:
        await upstream.aclose()
        headers.pop("content-length", None)
        return Response(status_code=416, headers=headers)
    media_type = upstream.headers.get("content-type", "").split(";")[0].strip().lower()
    if status not in {200, 206} or media_type not in {"audio/wav", "audio/wave", "audio/x-wav", "application/octet-stream"}:
        await upstream.aclose()
        if status == 404:
            raise HTTPException(404, "Sarvam has not made this recording available yet.")
        raise HTTPException(502, "The call recording service could not return audio.")
    if byte_range and status == 200:
        # Sarvam can return the whole WAV even when the browser sends Range.
        content = bytearray()
        try:
            async for part in upstream.aiter_raw():
                content.extend(part)
                if len(content) > 64 * 1024 * 1024:
                    raise HTTPException(502, "This recording is too large for range playback.")
        except httpx.HTTPError:
            raise HTTPException(502, "The recording stream was interrupted.") from None
        finally:
            await upstream.aclose()
        total = len(content)
        start, end = byte_range.removeprefix("bytes=").split("-")
        first = int(start) if start else max(0, total - int(end))
        last = min(int(end), total - 1) if start and end else total - 1
        headers = {"Cache-Control": "private, no-store", "Accept-Ranges": "bytes"}
        if first > last:
            return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{total}"})
        headers["Content-Range"] = f"bytes {first}-{last}/{total}"
        return Response(bytes(content[first:last + 1]), status_code=206, media_type="audio/wav", headers=headers)
    return StreamingResponse(
        upstream.aiter_raw(), status_code=status, media_type="audio/wav", headers=headers,
        background=BackgroundTask(upstream.aclose),
    )


@app.websocket("/ws/jobs/{job_id}")
async def job_socket(socket: WebSocket, job_id: str):
    store = socket.app.state.store
    await socket.accept()
    state = store.get(job_id)
    if state is None:
        await socket.close(code=1008, reason="Job not found.")
        return

    updates = store.subscribe(job_id)

    async def push_updates():
        latest = state
        while True:
            await socket.send_json(public_snapshot(latest))
            await updates.wait()
            updates.clear()
            latest = store.get(job_id)

    async def await_disconnect():
        while (await socket.receive())["type"] != "websocket.disconnect":
            pass

    tasks = [asyncio.create_task(push_updates()), asyncio.create_task(await_disconnect())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        store.unsubscribe(job_id, updates)
        for result in await asyncio.gather(*tasks, return_exceptions=True):
            if isinstance(result, Exception) and not isinstance(result, (OSError, WebSocketDisconnect)):
                raise result


async def require_tool_auth(request: Request, authorization: Annotated[str, Header()] = ""):
    settings = request.app.state.sarvam
    if not settings or not settings.verify_tool(authorization):
        raise HTTPException(401, "Invalid integration credentials.")


def active_supplier_call(store: Store, call_id: str) -> tuple[dict, dict]:
    state = store.for_call(call_id)
    if not state or state["request"]["mode"] != "live":
        raise HTTPException(404, "Call not found.")
    call, callback = get_call(state, call_id)
    if callback or not call:
        raise HTTPException(404, "Supplier call not found.")
    if call["status"] not in {"calling", "connected"}:
        raise HTTPException(409, "This supplier call is no longer accepting updates.")
    return state, call


@app.post("/api/sarvam/progress", dependencies=[Depends(require_tool_auth)])
async def sarvam_progress(payload: ProgressInput, request: Request):
    store = request.app.state.store
    state, call = active_supplier_call(store, payload.call_id)
    previous = call["transcript"]
    update_transcript(call, payload.transcript)
    if call["transcript"] != previous:
        call["transcript_updated_at"] = utc_now()
    call["status"] = "connected"
    store.save(state)
    return {"accepted": True}


@app.post("/api/sarvam/offer", dependencies=[Depends(require_tool_auth)])
async def sarvam_offer(payload: OfferToolInput, request: Request):
    store = request.app.state.store
    state, call = active_supplier_call(store, payload.call_id)
    offer = payload.to_snapshot(request_from(state), call)
    call["offer"] = offer
    call["status"] = "connected"
    call["summary"] = payload.summary or (
        "Exact stock, price and pickup time reported." if offer["exact_match"]
        else "The reported stock differs from the requested medicine or quantity."
    )
    update_transcript(call, payload.transcript)
    store.save(state)
    return {"accepted": True, "exact_match": offer["exact_match"]}


@app.post("/api/sarvam/final/{call_id}/{signature}")
async def sarvam_final(call_id: CallId, signature: str, result: FinalResult, request: Request):
    settings = request.app.state.sarvam
    if not settings or not settings.verify_signature(call_id, signature):
        raise HTTPException(401, "Invalid integration credentials.")
    store = request.app.state.store
    state = store.for_call(call_id)
    if not state or state["request"]["mode"] != "live":
        raise HTTPException(404, "Call not found.")
    call, callback = get_call(state, call_id)
    metadata = (result.webhook_config or {}).get("metadata")
    if (
        (result.app_id, result.app_version) != (call.get("app_id"), call.get("app_version"))
        or result.attempt_id != call.get("attempt_id", result.attempt_id)
        or (isinstance(metadata, dict) and metadata.get("call_id", call_id) != call_id)
    ):
        raise HTTPException(409, "This result does not match the outbound call.")
    status = state["call_status"] if callback else call["status"]
    if status in (TerminalCallbackStatuses if callback else TerminalCallStatuses):
        return {"accepted": True}
    if status not in {"calling", "connected"}:
        raise HTTPException(409, "This call has not started.")
    status = {"connected": "completed", "no_answer": "no_answer", "busy": "no_answer", "failed": "failed"}[result.status]
    call["attempt_id"] = result.attempt_id
    if status == "completed" and result.interaction_id:
        call["interaction_id"] = result.interaction_id
    if callback:
        state["call_status"] = status
    else:
        call["status"] = status
        final_turns = normalize_transcript(result.interaction_transcript, prefer_english=True)
        merge_final_transcript(call, result.interaction_transcript)
        if status == "completed" and final_turns:
            call["quote_transcript"] = final_turns
        if not call["summary"] or status != "completed":
            call["summary"] = {
                "connected": "Call complete. Checking the quoted stock, price, and pickup.",
                "no_answer": "The pharmacy did not answer.",
                "busy": "The pharmacy line was busy.",
                "failed": "The call could not be completed.",
            }[result.status]
    store.save(state)
    return {"accepted": True}
