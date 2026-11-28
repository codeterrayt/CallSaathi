import json
import unittest
from unittest.mock import patch

import httpx

from .assistant_turn import TurnRequest, TurnResult, stream_turn


class AssistantStreamTests(unittest.IsolatedAsyncioTestCase):
    async def from_model(self, payload, **overrides):
        model_output = dict.fromkeys(TurnResult.model_fields)
        model_output.update(
            call_permission="none", listing_feedback="none", intent="chat", mode="general", reply_language="en-IN", reply="",
            pharmacy_phones=[], business_numbers=[],
        )
        model_output.update(overrides)
        raw = json.dumps(model_output)
        escaped = raw.find(r"\u2019")
        parts = [raw] if escaped == -1 else [raw[:escaped], raw[escaped:escaped + 3], raw[escaped + 3:]]

        def upstream(request):
            body = json.loads(request.content)
            self.assertEqual(body["model"], "gpt-5-nano")
            self.assertTrue(body["stream"])
            context = json.loads(body["messages"][-1]["content"])
            self.assertEqual(context["utterance"], payload.utterance)
            self.assertEqual(context["awaiting_confirmation"], payload.awaiting_confirmation)
            chunks = [json.dumps({"choices": [{"delta": {"content": part}}]}) for part in parts]
            return httpx.Response(200, text="\n\n".join(f"data: {chunk}" for chunk in chunks) + "\n\ndata: [DONE]\n\n")

        with patch.dict("os.environ", {"OPENAI_API_KEY": "test-only"}):
            async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
                return [event async for event in stream_turn(payload, client)]

    async def test_general_question_streams_with_split_json_escape(self):
        events = await self.from_model(TurnRequest(
            utterance="Birthday decor, January 10, budget 8000.", mode_hint="pharmacy", language="en-IN",
        ), intent="search", reply="Where’s the party?", question_field="locality", target="birthday decoration",
            budget="8000", timing="10 January 2027")

        self.assertGreater(len([event for event in events if "reply" in event]), 1)
        self.assertEqual(events[-2], {"intent": "search", "reply": "Where’s the party?", "mode": "general", "question_field": "locality"})
        self.assertEqual(events[-1]["result"]["service"], "birthday decoration")

    async def test_confirmation_and_language_come_from_model(self):
        events = await self.from_model(TurnRequest(
            utterance="Theek hai, dekh le, baat kar le.", mode_hint="general",
            language="en-IN", awaiting_confirmation=True,
        ), intent="confirm_calls", call_permission="unconditional", reply_language="hinglish")

        result = events[-1]["result"]
        self.assertEqual(result["intent"], "confirm_calls")
        self.assertEqual(result["reply_language"], "hinglish")

    async def test_confirmation_cannot_start_without_permission_and_offer(self):
        for awaiting, permission in ((True, "conditional"), (False, "unconditional")):
            events = await self.from_model(TurnRequest(
                utterance="Only if it's under budget.", mode_hint="general",
                language="en-IN", awaiting_confirmation=awaiting,
            ), intent="confirm_calls", call_permission=permission)

            self.assertEqual(events[-1]["result"]["intent"], "chat")

    async def test_model_phone_cannot_introduce_a_new_destination(self):
        events = await self.from_model(TurnRequest(
            utterance="Use +91 98765 43210 for the business.", mode_hint="general", language="en-IN",
        ), intent="search", business_numbers=["+919876543210", "+919876543211"])

        self.assertEqual(events[-1]["result"]["business_numbers"], ["+919876543210"])

    async def test_declining_callback_continues_the_pharmacy_search(self):
        events = await self.from_model(TurnRequest(
            utterance="I'll see the result on screen.", mode_hint="pharmacy", language="en-IN",
            answering="callback_phone", known={"name": "Dolo"},
        ), mode="pharmacy", intent="decline_calls", callback_requested=False,
            question_field="callback_phone", target="Dolo 650 mg tablet", reply="What’s your callback number?")

        self.assertEqual(len(events), 1)
        result = events[0]["result"]
        self.assertEqual(result["intent"], "search")
        self.assertFalse(result["callback_requested"])
        self.assertIsNone(result["question_field"])
        self.assertIsNone(result["callback_phone"])
        self.assertIsNone(result["name"])

    async def test_explicit_callback_still_allows_a_number_question(self):
        events = await self.from_model(TurnRequest(
            utterance="Call me back with the result.", mode_hint="pharmacy", language="en-IN",
        ), mode="pharmacy", intent="search", callback_requested=True,
            question_field="callback_phone", reply="Which number should I call?")

        self.assertTrue(events[-1]["result"]["callback_requested"])
        self.assertEqual(events[-1]["result"]["question_field"], "callback_phone")

    async def test_screen_only_pharmacy_offer_can_be_confirmed(self):
        events = await self.from_model(TurnRequest(
            utterance="Yes, call the pharmacies.", mode_hint="pharmacy", language="en-IN",
            awaiting_confirmation=True, known={"has_callback": False, "callback_requested": False},
        ), mode="pharmacy", intent="confirm_calls", call_permission="unconditional", callback_requested=False)

        self.assertEqual(events[-1]["result"]["intent"], "confirm_calls")

    async def test_rejected_listings_cannot_be_confirmed(self):
        events = await self.from_model(TurnRequest(
            utterance="These are banks.", mode_hint="general", language="en-IN",
            awaiting_confirmation=True, offered_businesses=["Bank"],
        ), intent="confirm_calls", call_permission="unconditional", listing_feedback="wrong")

        self.assertEqual(events[-1]["result"]["intent"], "reject_listings")

    async def test_past_hotel_date_pauses_intake(self):
        events = await self.from_model(TurnRequest(
            utterance="Find a hotel in Thane for 1 December 2000.", mode_hint="general", language="en-IN",
        ), intent="search", target="hotel room", locality="Thane", timing="1 December 2000",
            calendar_date="2000-12-01", question_field="budget", reply="What is your budget?")

        self.assertEqual(len(events), 1)
        self.assertTrue(events[0]["result"]["past_date"])
        self.assertEqual(events[0]["result"]["calendar_date"], "2000-12-01")
