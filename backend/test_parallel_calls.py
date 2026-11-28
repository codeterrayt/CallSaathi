import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from .dispatch import Dispatcher
from .main import CallEventInput, ProgressInput, sarvam_connected, sarvam_progress
from .models import JobInput
from .store import Store


class ParallelCallTests(unittest.IsolatedAsyncioTestCase):
    async def test_pharmacy_job_without_a_callback_number_finishes_on_screen(self):
        store = Store(":memory:")
        self.addCleanup(store.db.close)
        job = JobInput(
            kind="pharmacy", mode="live", brief="Please check Dolo.", name="Dolo",
            quantity=10, strength="650 mg", form="tablet", locality="Mumbai", language="en-IN",
            contacts=[{"name": "Test pharmacy", "phone": "+12025550101"}],
        )
        saved = store.create_job(job)

        async def dial(phone, call_id, request, variables, *, callback, opening):
            self.assertFalse(callback)
            self.assertEqual(phone, job.contacts[0].phone)
            dispatcher.end_live_call(saved["id"], call_id, "no_answer", "No answer.")
            return call_id

        adapter = SimpleNamespace(
            client=None, settings=SimpleNamespace(allowlist=frozenset(), app=lambda *_: ("supplier", 1)),
            dial=AsyncMock(side_effect=dial),
        )
        dispatcher = Dispatcher(store, adapter, timeout=3)
        await dispatcher.run_job(saved["id"])
        state = store.get(saved["id"])
        self.assertEqual(state["status"], "completed")
        self.assertEqual(state["call_status"], "not_requested")
        adapter.dial.assert_awaited_once()

    async def test_three_vendor_attempts_start_together_using_one_opening(self):
        store = Store(":memory:")
        self.addCleanup(store.db.close)
        job = JobInput(
            kind="general", mode="live", brief="Please check repair.", name="Repair",
            quantity=1, strength="Service", form="Quote", locality="Thane",
            language="en-IN", budget="5000", timing="flexible",
            contacts=[{"name": f"Vendor {index}", "phone": f"+1202555010{index}"} for index in range(1, 4)],
        )
        saved = store.create_job(job)
        dialed = set()
        all_dialing = asyncio.Event()

        async def dial(phone, call_id, job, variables, *, callback, opening):
            self.assertFalse(callback)
            self.assertEqual(opening, "Can you give a repair quote?")
            dialed.add(call_id)
            if len(dialed) == 3:
                all_dialing.set()
            await asyncio.wait_for(all_dialing.wait(), 1)
            dispatcher.end_live_call(saved["id"], call_id, "no_answer", "No answer.")
            return call_id

        adapter = SimpleNamespace(
            client=None, settings=SimpleNamespace(allowlist=frozenset(), app=lambda *_: ("vendor", 1)), dial=dial,
        )
        dispatcher = Dispatcher(store, adapter, timeout=3)
        with patch("backend.dispatch.direct_opening", AsyncMock(return_value="Can you give a repair quote?")) as opener:
            await dispatcher.run_job(saved["id"])
            opener.assert_awaited_once()
        self.assertEqual(len(dialed), 3)
        self.assertEqual([call["status"] for call in store.get(saved["id"])["calls"]], ["no_answer"] * 3)

    async def test_connection_and_first_transcript_are_separate_updates(self):
        store = Store(":memory:")
        self.addCleanup(store.db.close)
        job = JobInput(
            mode="live", brief="Please check Dolo.", name="Dolo", quantity=10, strength="650 mg", form="tablet",
            locality="Mumbai", language="en-IN", contacts=[{"name": "Test pharmacy", "phone": "+12025550101"}],
        )
        state = store.create_job(job)
        call_id = state["calls"][0]["id"]
        state["calls"][0]["status"] = "calling"
        store.save(state)
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(store=store)))

        self.assertEqual(await sarvam_connected(CallEventInput(call_id=call_id), request), {"accepted": True})
        connected = store.get(state["id"])["calls"][0]
        self.assertEqual(connected["status"], "connected")
        self.assertFalse(connected["transcript"])
        await sarvam_progress(ProgressInput(call_id=call_id, transcript=[{"role": "user", "text": "Yes, available."}]), request)
        talking = store.get(state["id"])["calls"][0]
        self.assertEqual(talking["status"], "connected")
        self.assertEqual(talking["transcript"], [{"role": "pharmacy", "text": "Yes, available."}])
