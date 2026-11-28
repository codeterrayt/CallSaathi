import asyncio
import json
import sqlite3
from pathlib import Path
from uuid import uuid4

from .demo_replays import replay_audio
from .models import ContactInput, JobInput, TerminalCallStatuses, india_today, scheduled_date, utc_now


class Store:
    """One SQLite connection, accessed by the application's single event loop."""

    def __init__(self, path: str):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path)
        self.listeners: dict[str, set[asyncio.Event]] = {}
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS contacts (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                phone TEXT UNIQUE NOT NULL
            );
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                state TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('running', 'completed')),
                revision INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS call_routes (
                id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL REFERENCES jobs(id)
            );
            CREATE TABLE IF NOT EXISTS english_transcripts (
                call_id TEXT PRIMARY KEY REFERENCES call_routes(id),
                source_hash TEXT NOT NULL,
                turns TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS job_conversations (
                job_id TEXT PRIMARY KEY REFERENCES jobs(id),
                turns TEXT NOT NULL
            );
        """)

    def contacts(self) -> list[dict]:
        return [dict(row) for row in self.db.execute("SELECT id, name, phone FROM contacts ORDER BY rowid")]

    def save_contact(self, contact: ContactInput) -> dict:
        with self.db:
            row = self.db.execute(
                """
                INSERT INTO contacts (id, name, phone) VALUES (?, ?, ?)
                ON CONFLICT(phone) DO UPDATE SET name = excluded.name
                RETURNING id, name, phone
                """,
                (uuid4().hex, contact.name, contact.phone),
            ).fetchone()
        return dict(row)

    def remove_contact(self, contact_id: str) -> bool:
        with self.db:
            return self.db.execute("DELETE FROM contacts WHERE id = ?", (contact_id,)).rowcount > 0

    def create_job(self, job: JobInput, *, replay_id: str | None = None) -> dict:
        state = {
            "id": uuid4().hex,
            "created_at": utc_now(),
            "request": job.model_dump(mode="json", exclude={"contacts", "conversation"}),
            "status": "running",
            "call_status": "pending" if job.kind == "pharmacy" and job.callback_phone else "not_requested",
            "calls": [
                {
                    **contact.model_dump(),
                    "id": uuid4().hex,
                    "status": "queued",
                    "transcript": [],
                    "summary": None,
                    "offer": None,
                }
                for contact in job.contacts
            ],
            "callback": {"id": uuid4().hex},
            "winner": None,
        }
        if replay_id:
            state["replay_id"] = replay_id
        with self.db:
            self.db.execute(
                "INSERT INTO jobs (id, state, status) VALUES (?, ?, ?)",
                (state["id"], json.dumps(state, ensure_ascii=False), state["status"]),
            )
            self.db.executemany(
                "INSERT INTO call_routes (id, job_id) VALUES (?, ?)",
                ((call["id"], state["id"]) for call in [*state["calls"], state["callback"]]),
            )
            if job.conversation:
                self.write_conversation(state["id"], [turn.model_dump(exclude_defaults=True) for turn in job.conversation])
        return state

    def get(self, job_id: str) -> dict | None:
        row = self.db.execute("SELECT state, revision FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            return None
        return {**json.loads(row["state"]), "revision": row["revision"]}

    def running_ids(self) -> list[str]:
        return [row["id"] for row in self.db.execute("SELECT id FROM jobs WHERE status = 'running' ORDER BY rowid")]

    def conversation(self, job_id: str) -> list[dict]:
        row = self.db.execute("SELECT turns FROM job_conversations WHERE job_id = ?", (job_id,)).fetchone()
        return json.loads(row["turns"]) if row else []

    def write_conversation(self, job_id: str, turns: list[dict]) -> None:
        current = self.conversation(job_id)
        if len(turns) <= len(current) or turns[:len(current)] != current:
            return
        self.db.execute(
            "INSERT INTO job_conversations (job_id, turns) VALUES (?, ?) "
            "ON CONFLICT(job_id) DO UPDATE SET turns = excluded.turns",
            (job_id, json.dumps(turns, ensure_ascii=False)),
        )

    def english_transcript(self, call_id: str, source_hash: str) -> list[dict] | None:
        row = self.db.execute(
            "SELECT turns FROM english_transcripts WHERE call_id = ? AND source_hash = ?",
            (call_id, source_hash),
        ).fetchone()
        return json.loads(row["turns"]) if row else None

    def save_english_transcript(self, call_id: str, source_hash: str, turns: list[dict]) -> None:
        with self.db:
            self.db.execute(
                "INSERT OR REPLACE INTO english_transcripts (call_id, source_hash, turns) VALUES (?, ?, ?)",
                (call_id, source_hash, json.dumps(turns, ensure_ascii=False)),
            )

    def for_call(self, call_id: str) -> dict | None:
        row = self.db.execute("SELECT job_id FROM call_routes WHERE id = ?", (call_id,)).fetchone()
        return self.get(row["job_id"]) if row else None

    def subscribe(self, job_id: str) -> asyncio.Event:
        event = asyncio.Event()
        self.listeners.setdefault(job_id, set()).add(event)
        return event

    def unsubscribe(self, job_id: str, event: asyncio.Event) -> None:
        listeners = self.listeners[job_id]
        listeners.remove(event)
        if not listeners:
            del self.listeners[job_id]

    def save(self, state: dict) -> None:
        data = {key: value for key, value in state.items() if key != "revision"}
        with self.db:
            self.db.execute(
                "UPDATE jobs SET state = ?, status = ?, revision = revision + 1 WHERE id = ?",
                (json.dumps(data, ensure_ascii=False), state["status"], state["id"]),
            )
        for event in self.listeners.get(state["id"], ()):
            event.set()


def public_snapshot(state: dict) -> dict:
    request = state["request"]
    event_date = scheduled_date(request.get("calendar_date") or request.get("timing") or "")
    return {
        "id": state["id"],
        "created_at": state.get("created_at") or min(
            (call["transcript_updated_at"] for call in state["calls"] if call.get("transcript_updated_at")),
            default=None,
        ),
        "mode": state["request"]["mode"],
        "kind": state["request"].get("kind", "pharmacy"),
        "replay": bool(state.get("replay_id")),
        "brief": state["request"]["brief"],
        "ranking": state["request"].get("ranking", "pickup"),
        "language": state["request"]["language"],
        "status": state["status"],
        "stop_requested": state.get("stop_requested", False),
        "call_status": state["call_status"],
        "request_details": {key: request.get(key) for key in ("name", "locality", "budget", "timing", "calendar_date", "requirements")},
        "requested_date_in_past": bool(event_date and event_date < india_today()),
        "callback_recording_id": state["callback"]["id"] if state["callback"].get("interaction_id") else None,
        "calls": [
            {
                **{key: call[key] for key in ("id", "name", "phone", "status", "transcript", "summary", "offer")},
                "has_recording": call["status"] in TerminalCallStatuses and bool(call.get("interaction_id")
                    or (call["status"] == "completed" and replay_audio(state.get("replay_id")))),
                "stock_result": call.get("stock_result"),
                "vendor_quote": call.get("vendor_quote"),
                "transcript_updated_at": call.get("transcript_updated_at"),
            }
            for call in state["calls"]
        ],
        "winner": state["winner"],
    }


def conversation_job(state: dict) -> dict:
    request = state["request"]
    general = request.get("kind") == "general"
    calls = []
    for call in state["calls"]:
        outcome = {"name": call["name"], "status": call["status"], "summary": (call["summary"] or "")[:350]}
        if general:
            outcome["availability"] = call.get("stock_result")
            if quote := call.get("vendor_quote"):
                outcome["quoted_total_rupees"] = quote["total_rupees"]
                outcome["fits_request"] = quote["fits_request"]
        else:
            outcome["stock"] = call.get("stock_result")
        calls.append(outcome)
    winner = state["winner"]
    return {
        "status": state["status"],
        "subject": request["name"],
        "area": request["locality"],
        "timing": request.get("timing"),
        "budget": request.get("budget"),
        "callback_status": state["call_status"],
        "calls": calls,
        "selected_quote": {key: winner[key] for key in ("name", "price", "quantity", "pickup_minutes")} if winner else None,
    }


def request_from(state: dict) -> JobInput:
    return JobInput.model_validate({
        **state["request"], "contacts": [{"name": call["name"], "phone": call["phone"]} for call in state["calls"]],
    })


def get_call(state: dict, call_id: str) -> tuple[dict | None, bool]:
    if state["callback"]["id"] == call_id:
        return state["callback"], True
    return next((call for call in state["calls"] if call["id"] == call_id), None), False
