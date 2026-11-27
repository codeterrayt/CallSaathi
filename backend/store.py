import asyncio
import json
import sqlite3
from pathlib import Path
from uuid import uuid4

from .models import ContactInput, JobInput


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

    def create_job(self, job: JobInput) -> dict:
        state = {
            "id": uuid4().hex,
            "request": job.model_dump(exclude={"contacts"}),
            "status": "running",
            "call_status": "pending",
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
        with self.db:
            self.db.execute(
                "INSERT INTO jobs (id, state, status) VALUES (?, ?, ?)",
                (state["id"], json.dumps(state, ensure_ascii=False), state["status"]),
            )
            self.db.executemany(
                "INSERT INTO call_routes (id, job_id) VALUES (?, ?)",
                ((call["id"], state["id"]) for call in [*state["calls"], state["callback"]]),
            )
        return state

    def get(self, job_id: str) -> dict | None:
        row = self.db.execute("SELECT state, revision FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            return None
        return {**json.loads(row["state"]), "revision": row["revision"]}

    def running_ids(self) -> list[str]:
        return [row["id"] for row in self.db.execute("SELECT id FROM jobs WHERE status = 'running' ORDER BY rowid")]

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
    return {
        "id": state["id"],
        "mode": state["request"]["mode"],
        "brief": state["request"]["brief"],
        "ranking": state["request"].get("ranking", "pickup"),
        "language": state["request"]["language"],
        "status": state["status"],
        "stop_requested": state.get("stop_requested", False),
        "call_status": state["call_status"],
        "callback_recording_id": state["callback"]["id"] if state["callback"].get("interaction_id") else None,
        "calls": [
            {
                **{key: call[key] for key in ("id", "name", "phone", "status", "transcript", "summary", "offer")},
                "has_recording": call["status"] == "completed" and bool(call.get("interaction_id")),
                "stock_result": call.get("stock_result"),
                "transcript_updated_at": call.get("transcript_updated_at"),
            }
            for call in state["calls"]
        ],
        "winner": state["winner"],
    }


def request_from(state: dict) -> JobInput:
    return JobInput.model_validate({
        **state["request"], "contacts": [{"name": call["name"], "phone": call["phone"]} for call in state["calls"]],
    })


def get_call(state: dict, call_id: str) -> tuple[dict | None, bool]:
    if state["callback"]["id"] == call_id:
        return state["callback"], True
    return next((call for call in state["calls"] if call["id"] == call_id), None), False
