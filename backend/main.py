import asyncio
import hashlib
import json
import logging
import math
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any, Literal

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from .assistant_turn import NoticeRequest, TurnRequest, stream_turn, write_notice
from .demo_replays import REPLAYS, replay_audio
from .discovery import PharmacyDiscovery
from .dispatch import Dispatcher
from .general import Category, GeneralTurn, SpokenReply, business_details, speak_reply, translate_transcript
from .intake import IntakeRequest, parse_intake
from .models import ChatTurns, ContactInput, JobInput, OfferInput, TerminalCallbackStatuses, TerminalCallStatuses, india_today, scheduled_date, utc_now
from .recordings import RecordingCache, RecordingPending, download_wav, wav_duration, wav_response
from .sarvam import SarvamAdapter, SarvamSettings
from .store import Store, conversation_job, get_call, public_snapshot, request_from
from .transcripts import merge_final_transcript, normalize_transcript, update_transcript
from .voice_intake import VoiceRequest, extract_voice_details


CallId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
logger = logging.getLogger("uvicorn.error")


class CallEventInput(BaseModel):
    call_id: CallId


class ProgressInput(CallEventInput):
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
            app.state.recordings = RecordingCache()
            for job_id in store.running_ids():
                dispatcher.schedule(job_id)
            try:
                yield
            finally:
                await dispatcher.close()
                await app.state.recordings.close()
    finally:
        store.db.close()


app = FastAPI(title="CallSaathi", lifespan=lifespan)


@app.get("/api/config")
async def config(request: Request):
    settings = request.app.state.sarvam
    return {
        "live_available": settings is not None,
        "general_live_available": bool(settings and settings.general_available),
        "intake_available": bool(os.getenv("OPENAI_API_KEY")),
        "speech_available": bool(os.getenv("SARVAM_API_KEY")),
    }


@app.post("/api/intake")
async def intake(payload: IntakeRequest, request: Request):
    return await parse_intake(payload.brief, request.app.state.http)


@app.post("/api/voice-intake")
async def voice_intake(payload: VoiceRequest, request: Request):
    try:
        return await extract_voice_details(payload, request.app.state.http)
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(503, "I couldn’t understand that turn. Please say it again.") from None


@app.post("/api/assistant/turn")
async def assistant_turn(payload: TurnRequest, request: Request):
    if not os.getenv("OPENAI_API_KEY"):
        raise HTTPException(503, "The live intake key isn't set.")

    settings = request.app.state.sarvam
    calling_status = "unavailable"
    if settings:
        calling_status = "pharmacy_and_general" if settings.general_available else "pharmacy_only"
    state = request.app.state.store.get(payload.job_id) if payload.job_id else None
    saved_search = None
    if payload.saved_search_id:
        featured_ids = {item.strip() for item in os.getenv("CALLSAATHI_FEATURED_JOBS", "").split(",")}
        saved = request.app.state.store.get(payload.saved_search_id) if payload.saved_search_id in featured_ids else None
        if not saved or saved["status"] != "completed":
            raise HTTPException(404, "The saved calls are unavailable.")
        snapshot = public_snapshot(saved)
        if snapshot["kind"] != payload.mode_hint:
            raise HTTPException(400, "The saved calls are for a different mode.")
        details = saved["request"]
        saved_search = {
            "kind": snapshot["kind"], "subject": snapshot["request_details"]["name"],
            "locality": snapshot["request_details"]["locality"], "count": len(snapshot["calls"]),
        }
        if snapshot["kind"] == "pharmacy":
            saved_search.update(strength=details["strength"], quantity=details["quantity"], form=details["form"])

    async def events():
        try:
            async for event in stream_turn(payload, request.app.state.http, calling_status=calling_status,
                                           active_job=conversation_job(state) if state else None, saved_search=saved_search):
                yield json.dumps(event) + "\n"
        except (httpx.HTTPError, KeyError, ValueError, TypeError, IndexError) as error:
            upstream_status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
            logger.warning("Assistant turn failed: %s, upstream status %s", type(error).__name__, upstream_status)
            yield json.dumps({"error": "I couldn’t complete that reply. Could you say it again?"}) + "\n"

    return StreamingResponse(events(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


@app.post("/api/assistant/notice")
async def assistant_notice(payload: NoticeRequest, request: Request):
    if not os.getenv("OPENAI_API_KEY"):
        raise HTTPException(503, "The live intake key isn't set.")
    state = request.app.state.store.get(payload.job_id) if payload.job_id else None
    if payload.job_id and not state:
        raise HTTPException(404, "Job not found.")
    if state:
        payload.mode = state["request"].get("kind", "pharmacy")
    try:
        return await write_notice(payload, request.app.state.http, active_job=conversation_job(state) if state else None)
    except (httpx.HTTPError, ValueError, KeyError, TypeError, IndexError):
        raise HTTPException(503, "The voice reply is temporarily unavailable.") from None


@app.get("/api/pharmacies")
async def pharmacies(request: Request, locality: Annotated[str, Query(min_length=2, max_length=120)]):
    try:
        async with asyncio.timeout(10):
            return await request.app.state.discovery.search(locality)
    except (httpx.HTTPError, ValueError, KeyError, TimeoutError):
        raise HTTPException(503, "Pharmacy listings are unavailable right now. Add a number manually to continue.") from None


@app.post("/api/general/intake")
async def general_intake(payload: GeneralTurn, request: Request):
    try:
        return await business_details(payload, request.app.state.http)
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(503, "Could you say that again?") from None


@app.get("/api/businesses")
async def businesses(request: Request, locality: Annotated[str, Query(min_length=2, max_length=120)],
                     service: Annotated[str, Query(min_length=2, max_length=120)], category: Category = "business",
                     exclude_job: CallId | None = None, progress: bool = False):
    if not os.getenv("OPENAI_API_KEY"):
        raise HTTPException(503, "Business search needs an OpenAI key.")
    previous = request.app.state.store.get(exclude_job) if exclude_job else None
    if exclude_job and not previous:
        raise HTTPException(404, "Previous job not found.")
    excluded = [{key: call[key] for key in ("name", "phone")} for call in previous["calls"]] if previous else []
    async def lookup(on_progress=None):
        try:
            async with asyncio.timeout(28):
                return await request.app.state.discovery.search(locality, service, category, excluded=excluded, on_progress=on_progress)
        except (httpx.HTTPError, ValueError, KeyError, IndexError, TimeoutError):
            raise HTTPException(503, "The business listings are unavailable.") from None

    if not progress:
        return await lookup()

    async def events():
        updates = asyncio.Queue()

        async def produce():
            try:
                data = await lookup(lambda phase: updates.put_nowait({"phase": phase}))
                updates.put_nowait({"result": data})
            except HTTPException as error:
                updates.put_nowait({"error": error.detail})
            finally:
                updates.put_nowait(None)

        task = asyncio.create_task(produce())
        try:
            while True:
                event = await updates.get()
                if event is None:
                    await task
                    break
                yield json.dumps(event) + "\n"
                if "result" in event or "error" in event:
                    break
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    return StreamingResponse(events(), media_type="application/x-ndjson", headers={
        "Cache-Control": "no-store", "X-Accel-Buffering": "no",
    })


@app.post("/api/speech")
async def speech(payload: SpokenReply, request: Request):
    try:
        audio = await speak_reply(payload, request.app.state.http)
        return {"audio": audio, "media_type": "audio/mpeg"}
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(503, "Speech service unavailable.") from None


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
        event_date = scheduled_date(job.timing) or job.calendar_date
        if job.kind == "general" and event_date and event_date < india_today():
            raise HTTPException(422, "The requested date has passed.")
        settings = request.app.state.sarvam
        if settings is None:
            raise HTTPException(503, "Live calling is not configured. Choose Demo to simulate calls.")
        if job.kind == "general" and not settings.general_available:
            raise HTTPException(503, "Live vendor calling needs a committed General voice agent.")
        requested_numbers = {contact.phone for contact in job.contacts}
        if job.kind == "pharmacy" and job.callback_phone:
            requested_numbers.add(job.callback_phone)
        if settings.allowlist and not requested_numbers <= settings.allowlist:
            raise HTTPException(403, "Every pharmacy and the callback number must be on the live allowlist.")
    state = request.app.state.store.create_job(job)
    request.app.state.dispatcher.schedule(state["id"])
    return public_snapshot(state)


@app.get("/api/history/featured")
async def featured_history(request: Request):
    store = request.app.state.store
    entries = []
    for job_id in dict.fromkeys(os.getenv("CALLSAATHI_FEATURED_JOBS", "").split(",")):
        state = store.get(job_id.strip())
        if not state or state["status"] != "completed":
            continue
        job = public_snapshot(state)
        winner = job["winner"]
        entries.append({
            "id": job["id"],
            "kind": job["kind"],
            "subject": f'{winner["name"]} · {job["request_details"]["name"]}' if winner else job["request_details"]["name"],
            "locality": job["request_details"]["locality"],
            "createdAt": job["created_at"],
            "count": len(job["calls"]),
        })
    return entries


@app.get("/api/jobs/{job_id}")
async def job_snapshot(job_id: str, request: Request):
    store = request.app.state.store
    state = store.get(job_id)
    if state is None:
        raise HTTPException(404, "Job not found.")
    return {
        **public_snapshot(state),
        "conversation": store.conversation(job_id),
        "reconstructed_conversation": state.get("reconstructed_conversation", []),
    }


@app.put("/api/jobs/{job_id}/conversation", status_code=204)
async def save_job_conversation(job_id: CallId, conversation: ChatTurns, request: Request):
    store = request.app.state.store
    if not store.get(job_id):
        raise HTTPException(404, "Job not found.")
    with store.db:
        store.write_conversation(job_id, [turn.model_dump(exclude_defaults=True) for turn in conversation])
    return Response(status_code=204)


@app.post("/api/demo/replays/{replay_id}", status_code=201)
async def start_replay(replay_id: str, request: Request, language: Literal["en-IN", "hi-IN"] = "en-IN"):
    replay = REPLAYS.get(replay_id)
    if replay is None:
        raise HTTPException(404, "Sample call not found.")
    job = JobInput(
        brief=f"Replay the {replay.name} stock check.",
        name=replay.product, strength=replay.strength, form=replay.form, quantity=replay.quantity,
        locality=replay.locality, callback_phone="+12025550104", language=language, ranking="price", mode="demo",
        contacts=[
            ContactInput(name=name, phone=f"+1202555010{index}")
            for index, name in enumerate((replay.name, "Sample Chemist", "Sample Medical Store"), start=1)
        ],
    )
    state = request.app.state.store.create_job(job, replay_id=replay_id)
    request.app.state.dispatcher.schedule(state["id"])
    return public_snapshot(state)


@app.post("/api/jobs/{job_id}/stop")
async def stop_job(job_id: str, request: Request):
    state = request.app.state.dispatcher.stop_job(job_id)
    if state is None:
        raise HTTPException(404, "Job not found.")
    return public_snapshot(state)


@app.get("/api/jobs/{job_id}/calls/{call_id}/recording")
async def call_recording(job_id: CallId, call_id: CallId, request: Request):
    byte_range = request.headers.get("range", "")
    if byte_range and not re.fullmatch(r"bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})", byte_range):
        raise HTTPException(416, "The requested audio range is invalid.")
    audio = await load_call_recording(job_id, call_id, request)
    if isinstance(audio, Path):
        return FileResponse(audio, media_type="audio/wav", headers={"Cache-Control": "private, no-store"})
    return wav_response(audio, byte_range)


@app.get("/api/jobs/{job_id}/calls/{call_id}/recording/status")
async def recording_status(job_id: CallId, call_id: CallId, request: Request):
    try:
        audio = await load_call_recording(job_id, call_id, request)
    except RecordingPending:
        return {"status": "processing"}
    except HTTPException as error:
        if error.status_code == 404:
            return {"status": "unavailable"}
        raise
    return {"status": "ready", "duration_seconds": wav_duration(audio)}


async def load_call_recording(job_id: str, call_id: str, request: Request) -> Path | bytes:
    state = request.app.state.store.get(job_id)
    if state and state.get("replay_id"):
        call, callback = get_call(state, call_id)
        path = replay_audio(state["replay_id"])
        if call and not callback and call["status"] == "completed" and path:
            return path
        raise HTTPException(404, "Recording unavailable for this replay.")
    call, _ = get_call(state, call_id) if state and state["request"]["mode"] == "live" else (None, False)
    if not call or not call.get("app_id") or not call.get("interaction_id"):
        raise HTTPException(404, "Recording unavailable for this call.")
    adapter = request.app.state.dispatcher.sarvam
    if not adapter:
        raise HTTPException(503, "Call recording service is unavailable.")
    return await request.app.state.recordings.get(
        call_id, lambda: download_wav(lambda: adapter.open_recording(call["app_id"], call["interaction_id"])),
    )


@app.get("/api/jobs/{job_id}/calls/{call_id}/transcript/english")
async def english_transcript(job_id: CallId, call_id: CallId, request: Request):
    store = request.app.state.store
    state = store.get(job_id)
    call, _ = get_call(state, call_id) if state else (None, False)
    if not call:
        raise HTTPException(404, "Call not found.")
    turns = call.get("transcript") or []
    if not turns:
        return {"turns": []}
    source_hash = hashlib.sha256(json.dumps(turns, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    saved = store.english_transcript(call_id, source_hash)
    if saved is not None:
        return {"turns": saved}
    if not os.getenv("OPENAI_API_KEY"):
        raise HTTPException(503, "English translation needs an OpenAI API key.")
    try:
        batches = await asyncio.gather(*(
            translate_transcript(turns[start:start + 12], request.app.state.http)
            for start in range(0, len(turns), 12)
        ))
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(502, "The English transcript couldn’t be translated. Try again.") from None
    translated = [turn for batch in batches for turn in batch]
    latest = store.get(job_id)
    latest_call, _ = get_call(latest, call_id)
    if latest_call.get("transcript") == turns:
        store.save_english_transcript(call_id, source_hash, translated)
    return {"turns": translated}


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


@app.post("/api/sarvam/connected", dependencies=[Depends(require_tool_auth)])
async def sarvam_connected(payload: CallEventInput, request: Request):
    store = request.app.state.store
    state, call = active_supplier_call(store, payload.call_id)
    if call["status"] == "calling":
        call["status"] = "connected"
        store.save(state)
    return {"accepted": True}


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


static_dir = os.getenv("CALLSAATHI_STATIC_DIR")
if static_dir:
    app.mount("/", StaticFiles(directory=Path(static_dir), html=True), name="frontend")
