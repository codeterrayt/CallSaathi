import asyncio
import logging
import re
import time
from decimal import Decimal

import httpx
from pydantic import ValidationError

from .demo_replays import REPLAYS
from .general import business_quote
from .models import ReportedOffer, TerminalCallbackStatuses, TerminalCallStatuses, select_winner
from .quote_extraction import extract_quote
from .sarvam import SarvamAdapter, direct_opening, opening_language
from .store import Store, get_call, request_from
from .transcripts import update_transcript


logger = logging.getLogger(__name__)


class Dispatcher:
    def __init__(self, store: Store, sarvam: SarvamAdapter | None, timeout: float):
        self.store = store
        self.sarvam = sarvam
        self.timeout = timeout
        self.slots = asyncio.Semaphore(3)
        self.tasks: set[asyncio.Task] = set()

    def schedule(self, job_id: str) -> None:
        task = asyncio.create_task(self.run(job_id))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def close(self) -> None:
        tasks = list(self.tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    def stop_job(self, job_id: str) -> dict | None:
        state = self.store.get(job_id)
        if state is None or state["status"] == "completed" or state.get("stop_requested"):
            return state
        state["stop_requested"] = True
        demo = state["request"]["mode"] == "demo"
        for call in state["calls"]:
            if call["status"] == "queued" or (demo and call["status"] not in TerminalCallStatuses):
                call["status"] = "cancelled"
                call["summary"] = "Stopped by the requester."
        if state["call_status"] == "pending" or (demo and state["call_status"] == "calling"):
            state["call_status"] = "cancelled"
        if all(call["status"] in TerminalCallStatuses for call in state["calls"]) and state["call_status"] in TerminalCallbackStatuses:
            state["winner"] = select_winner(state["calls"], request_from(state).ranking)
            state["status"] = "completed"
        self.store.save(state)
        return state

    async def run(self, job_id: str) -> None:
        try:
            await self.run_job(job_id)
        except Exception:
            logger.exception("Dispatch failed for job %s", job_id)
            state = self.store.get(job_id)
            for call in state["calls"]:
                if call["status"] not in TerminalCallStatuses:
                    call["status"] = "failed"
                    call["summary"] = "Dispatch could not finish this call."
            state["winner"] = select_winner(state["calls"], request_from(state).ranking)
            if state["call_status"] not in TerminalCallbackStatuses:
                state["call_status"] = "failed"
            state["status"] = "completed"
            self.store.save(state)

    async def run_job(self, job_id: str) -> None:
        state = self.store.get(job_id)
        request = request_from(state)
        async with asyncio.TaskGroup() as group:
            queued = [(index, call) for index, call in enumerate(state["calls"]) if call["status"] not in TerminalCallStatuses]
            opening = None
            if request.mode == "live" and self.sarvam and sum("deadline" not in call for _, call in queued) > 1:
                opening = group.create_task(direct_opening(
                    self.sarvam.client, request, opening_language(request, callback=False), callback=False,
                ))
            for index, call in queued:
                task = (
                    self.demo_call(job_id, call["id"], index) if request.mode == "demo" else
                    self.live_call(job_id, call["id"], callback=False, opening=opening)
                )
                group.create_task(task)

        state = self.store.get(job_id)
        if request.mode == "live" and self.sarvam:
            await asyncio.gather(*(
                self.extract_call_quote(job_id, call["id"], request)
                for call in state["calls"] if call["status"] == "completed" and not call.get("quote_reviewed")
            ))
            state = self.store.get(job_id)
        state["winner"] = select_winner(state["calls"], request.ranking)
        incomplete = any(call.get("stock_result") in {"confirmed", "unverified"} for call in state["calls"])
        if not state["winner"] and incomplete and state["call_status"] == "pending":
            state["call_status"] = "skipped"
        self.store.save(state)
        if state["call_status"] not in TerminalCallbackStatuses:
            if request.mode == "demo":
                async with self.slots:
                    state = self.store.get(job_id)
                    if state["call_status"] not in TerminalCallbackStatuses:
                        state["call_status"] = "calling"
                        self.store.save(state)
                        await asyncio.sleep(1.25)
                        state = self.store.get(job_id)
                        if state["call_status"] == "calling":
                            state["call_status"] = "simulated"
                            self.store.save(state)
            else:
                await self.live_call(job_id, state["callback"]["id"], callback=True)
        state = self.store.get(job_id)
        state["status"] = "completed"
        self.store.save(state)

    async def extract_call_quote(self, job_id, call_id, job) -> None:
        state = self.store.get(job_id)
        call, _ = get_call(state, call_id)
        if job.kind == "general":
            quote = await business_quote(job, call.get("quote_transcript") or call["transcript"], self.sarvam.client)
            state = self.store.get(job_id)
            call, _ = get_call(state, call_id)
            call.pop("quote_transcript", None)
            call["quote_reviewed"] = True
            call["offer"] = None
            call.pop("vendor_quote", None)
            if quote is None:
                call["stock_result"] = "unverified"
                call["summary"] = "The vendor conversation could not be reviewed."
            else:
                call["stock_result"] = quote.availability
                call["summary"] = quote.summary
                call["vendor_quote"] = quote.model_dump(include={"total_rupees", "fits_request", "price_scope"})
                if quote.availability == "confirmed" and quote.fits_request and quote.total_rupees:
                    try:
                        offer = ReportedOffer(product_name=job.name, strength=job.strength, form=job.form,
                                              quantity=1, price=quote.total_rupees, pickup_minutes=0)
                    except ValidationError:
                        pass
                    else:
                        call["offer"] = offer.to_snapshot(job, call)
            self.store.save(state)
            return
        review = await extract_quote(job, call.get("quote_transcript") or call["transcript"], self.sarvam.client)
        state = self.store.get(job_id)
        call, _ = get_call(state, call_id)
        call.pop("quote_transcript", None)
        call["quote_reviewed"] = True
        if review is None:
            if not call.get("offer", {}) or not call["offer"]["exact_match"]:
                call["stock_result"] = "unverified"
                call["summary"] = "The transcript could not be checked. Open it to see what the pharmacy said."
        elif review.stock == "unavailable":
            call["offer"] = None
            call["stock_result"] = "unavailable"
            call["summary"] = "The pharmacy could not supply the exact request."
        elif review.stock == "confirmed":
            call["stock_result"] = "confirmed"
            if (
                review.quantity is not None and review.quantity >= job.quantity
                and review.total_rupees is not None and review.pickup_minutes is not None
            ):
                try:
                    offer = ReportedOffer(
                        product_name=job.name, strength=job.strength, form=job.form,
                        quantity=job.quantity, price=review.total_rupees, pickup_minutes=review.pickup_minutes,
                    )
                except ValidationError:
                    pass
                else:
                    call["offer"] = offer.to_snapshot(job, call)
                    call["summary"] = "The pharmacy confirmed the requested stock, total price, and pickup time."
            if not call["offer"] or not call["offer"]["exact_match"]:
                call["summary"] = "The pharmacy confirmed stock. Some quote details are still missing."
        elif not call["offer"] or not call["offer"]["exact_match"]:
            call["summary"] = "The conversation did not clearly confirm the requested stock."
        self.store.save(state)

    async def demo_call(self, job_id: str, call_id: str, index: int) -> None:
        async with self.slots:
            state = self.store.get(job_id)
            request = request_from(state)
            call, _ = get_call(state, call_id)
            if call["status"] in TerminalCallStatuses:
                return
            if call["status"] == "queued":
                call["status"] = "calling"
                self.store.save(state)
                await asyncio.sleep(0.65 + index * 0.7)
                state = self.store.get(job_id)
                call, _ = get_call(state, call_id)
                if call["status"] in TerminalCallStatuses:
                    return
            minutes, price = ((25, 125), (12, 158), (5, 60))[index]
            strength = request.strength if index < 2 else demo_other_strength(request.strength)
            exact = index < 2
            replay = REPLAYS.get(state.get("replay_id"))
            if replay and index > 0:
                call["status"] = "no_answer"
                call["summary"] = "No answer."
                self.store.save(state)
                return
            if replay:
                price, minutes = replay.total_rupees, replay.pickup_minutes
                turns = replay.turns
            elif request.kind == "general":
                price = (8500, 6500, 11000)[index]
                exact = index < 2
                strength = request.strength if exact else "Different service"
                turns = general_demo_turns(request, price, exact)
            else:
                turns = demo_turns(request, call["name"], strength, minutes, price, exact)
            for role, line in turns[len(call["transcript"]):]:
                state = self.store.get(job_id)
                call, _ = get_call(state, call_id)
                if call["status"] in TerminalCallStatuses:
                    return
                call["status"] = "connected"
                call["transcript"].append({"role": role, "text": line})
                self.store.save(state)
                await asyncio.sleep(0.46 if replay else 0.65 + index * 0.18)
            state = self.store.get(job_id)
            call, _ = get_call(state, call_id)
            if call["status"] in TerminalCallStatuses:
                return
            call["status"] = "completed"
            offer = ReportedOffer(
                product_name=request.name, strength=strength, form=request.form,
                quantity=request.quantity, price=price, pickup_minutes=0 if request.kind == "general" else minutes,
            )
            call["offer"] = offer.to_snapshot(request, call)
            if replay:
                call["summary"] = f"Recorded quote. {replay.quantity} {replay.product} {replay.strength} tablets, ₹{price} total, pickup in {minutes} minutes."
            elif request.kind == "general":
                call["summary"] = f"Sample vendor quote: ₹{price:,} total for the requested service." if exact else "This sample vendor is unavailable."
            elif exact:
                call["summary"] = f"Exact stock confirmed. ₹{price} total, ready in {minutes} minutes."
            else:
                call["summary"] = f"Only {strength} was offered. Requested strength is {request.strength}."
            self.store.save(state)

    async def live_call(self, job_id: str, call_id: str, *, callback: bool, opening: asyncio.Task[str] | None = None) -> None:
        async with self.slots:
            state = self.store.get(job_id)
            job = request_from(state)
            call, _ = get_call(state, call_id)
            status = state["call_status"] if callback else call["status"]
            if status in (TerminalCallbackStatuses if callback else TerminalCallStatuses):
                return
            phone = job.callback_phone if callback else call["phone"]
            if not self.sarvam:
                self.end_live_call(job_id, call_id, "failed", "Live calling is disabled for this number.")
                return
            allowlist = self.sarvam.settings.allowlist
            if allowlist and phone not in allowlist:
                self.end_live_call(job_id, call_id, "failed", "This phone number is outside the live allowlist.")
                return

            # A persisted deadline also marks an interrupted or submitted request. Never dial it again.
            if "deadline" not in call:
                opener = await asyncio.shield(opening) if opening else await direct_opening(
                    self.sarvam.client, job, opening_language(job, callback=callback), callback=callback,
                )
                state = self.store.get(job_id)
                call, _ = get_call(state, call_id)
                status = state["call_status"] if callback else call["status"]
                if state.get("stop_requested") or status in (TerminalCallbackStatuses if callback else TerminalCallStatuses):
                    return
                call["deadline"] = time.time() + self.timeout
                call["app_id"], call["app_version"] = self.sarvam.settings.app(callback, job.kind)
                if callback:
                    state["call_status"] = "calling"
                else:
                    call["status"] = "calling"
                self.store.save(state)
                try:
                    async with asyncio.timeout(self.timeout):
                        attempt_id = await self.sarvam.dial(
                            phone, call_id, job, agent_variables(state, call, job, callback), callback=callback,
                            opening=opener,
                        )
                except httpx.HTTPStatusError as exc:
                    if 400 <= exc.response.status_code < 500 and exc.response.status_code not in {408, 429}:
                        self.end_live_call(job_id, call_id, "failed", "Sarvam declined to place this call.")
                        return
                except (httpx.HTTPError, KeyError, ValueError, TimeoutError):
                    # Sarvam may already have accepted it. Wait for its webhook through the deadline.
                    pass
                else:
                    state = self.store.get(job_id)
                    call, _ = get_call(state, call_id)
                    if "attempt_id" not in call:
                        call["attempt_id"] = attempt_id
                        self.store.save(state)
                    elif call["attempt_id"] != attempt_id:
                        logger.warning("Sarvam returned inconsistent attempt IDs for call %s", call_id)

            while True:
                state = self.store.get(job_id)
                call, _ = get_call(state, call_id)
                status = state["call_status"] if callback else call["status"]
                if status in (TerminalCallbackStatuses if callback else TerminalCallStatuses):
                    if not callback and status == "completed" and call.get("interaction_id"):
                        try:
                            async with asyncio.timeout(2):
                                original = await self.sarvam.get_transcript(call["app_id"], call["interaction_id"])
                        except (httpx.HTTPError, ValueError, TimeoutError):
                            return
                        # Another supplier can finish while the transcript request is in flight.
                        state = self.store.get(job_id)
                        call, _ = get_call(state, call_id)
                        update_transcript(call, original)
                        self.store.save(state)
                    return
                remaining = call["deadline"] - time.time()
                if remaining <= 0:
                    self.end_live_call(
                        job_id, call_id, "failed" if callback else "timed_out",
                        "Call outcome was not received before the deadline.",
                    )
                    return
                await asyncio.sleep(min(0.2, remaining))

    def end_live_call(self, job_id: str, call_id: str, status: str, summary: str) -> None:
        state = self.store.get(job_id)
        call, callback = get_call(state, call_id)
        if callback and state["call_status"] not in TerminalCallbackStatuses:
            state["call_status"] = status
        elif not callback and call["status"] not in TerminalCallStatuses:
            call["status"] = status
            call["summary"] = summary
        else:
            return
        self.store.save(state)


def agent_variables(state, call, job, callback: bool) -> dict:
    locality = job.locality
    if job.region and job.region.casefold() not in locality.casefold():
        locality = f"{locality}, {job.region}"
    if job.kind == "general":
        return {"call_id": call["id"], "business_name": call["name"], "service": job.name, "locality": locality,
                "budget": "", "timing": "" if job.timing == "flexible" else job.timing, "requirements": job.requirements}
    variables = {
        "product_name": job.name,
        "strength": job.strength,
        "form": job.form,
        "quantity": job.quantity,
        "locality": locality,
    }
    if not callback:
        return {**variables, "call_id": call["id"], "pharmacy_name": call["name"]}
    winner = state["winner"]
    return {
        **variables,
        "quantity": winner["quantity"] if winner else job.quantity,
        "result_found": winner is not None,
        "pharmacy_name": winner["name"] if winner else "",
        "pharmacy_phone": winner["phone"] if winner else "",
        "price": winner["price"] if winner else 0,
        "pickup_minutes": winner["pickup_minutes"] if winner else 0,
    }


def demo_other_strength(strength: str) -> str:
    number = re.search(r"[0-9]{1,7}(?:\.[0-9]{1,4})?", strength)
    if not number:
        return "Different strength" if strength.casefold() != "different strength" else "Other strength"
    amount = Decimal(number.group())
    alternate = amount * 2 if amount < 100 else amount / 2
    return (strength[:number.start()] + format(alternate or 1, "f") + strength[number.end():])[:120]


def general_demo_turns(job, price, exact):
    if job.language == "hi-IN":
        return [
            ("agent", f"क्या आप {job.locality} में {job.timing} के लिए {job.name} कर सकते हैं? कुल कितने लगेंगे?"),
            ("pharmacy", f"हाँ, कर सकते हैं। कुल ₹{price:,}।" if exact else "माफ़ कीजिए, उस समय हमारी बुकिंग है।"),
            ("agent", "ठीक है, धन्यवाद।"),
        ]
    return [
        ("agent", f"Are you available for {job.name} in {job.locality} {job.timing}? What would it cost all in?"),
        ("pharmacy", f"Yes. We can do that for ₹{price:,} total." if exact else "Sorry, we're booked then."),
        ("agent", "Got it. Thanks."),
    ]


def demo_turns(job, pharmacy: str, strength: str, minutes: int, price: int, exact: bool) -> list[tuple[str, str]]:
    if job.language == "hi-IN":
        opening = f"क्या {pharmacy} में {job.name} {job.strength} ({job.form}) की {job.quantity} इकाइयाँ उपलब्ध हैं?"
        if not exact:
            return [
                ("agent", opening),
                ("pharmacy", f"हमारे पास सिर्फ़ {strength} है। कुल ₹{price} लगेंगे और {minutes} मिनट में तैयार होगा।"),
                ("agent", "धन्यवाद। हमें बताई गई स्ट्रेंथ ही चाहिए।"),
            ]
        return [
            ("agent", opening),
            ("pharmacy", f"हाँ, {job.quantity} इकाइयाँ उपलब्ध हैं।"),
            ("agent", "कुल कीमत और पिकअप का समय बता दीजिए।"),
            ("pharmacy", f"कुल ₹{price} लगेंगे। {minutes} मिनट में तैयार होगा।"),
            ("agent", "समय और कीमत बताने के लिए धन्यवाद।"),
        ]
    opening = (
        f"Does {pharmacy} have {job.quantity} units "
        f"of {job.name} {job.strength} ({job.form}) in stock?"
    )
    if not exact:
        return [
            ("agent", opening),
            ("pharmacy", f"We only have {strength}. It's ₹{price} total and can be ready in {minutes} minutes."),
            ("agent", f"Thanks for checking. We need the exact strength, {job.strength}."),
        ]
    return [
        ("agent", opening),
        ("pharmacy", f"Yes, we have {job.quantity} units in stock."),
        ("agent", "What's the total price, and when would it be ready for collection?"),
        ("pharmacy", f"It will be ₹{price} in total. We can have it ready in {minutes} minutes."),
        ("agent", "Thanks for confirming the price and pickup time."),
    ]
