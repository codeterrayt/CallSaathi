import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from .confirmation import recover_confirmed_offer, review_quote
from .dispatch import Dispatcher
from .main import FinalResult, sarvam_final
from .models import JobInput, ReportedOffer, select_winner
from .quote_extraction import QuoteEvidence
from .store import Store


class ConfirmedOfferRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.job = JobInput(
            brief="Find 10 Example 650 mg tablets",
            name="Example",
            strength="650 mg",
            form="tablet",
            quantity=10,
            locality="Pune",
            callback_phone="+12025550101",
            language="hi-IN",
            mode="live",
            contacts=[{"name": "Test pharmacy", "phone": "+12025550102"}],
        )
        self.recap = (
            "That means it is available now. So let me confirm: Example, 650 mg, Tablet, "
            "ten quantity, for fifty rupees, is ready for pickup now. Is that correct?"
        )

    def recover(self, recap, reply="Yes, yes, correct."):
        return recover_confirmed_offer(self.job, [
            {"role": "agent", "text": recap},
            {"role": "pharmacy", "text": reply},
            {"role": "agent", "text": "Thank you for confirming."},
        ])

    def test_confirmed_readback_recovers_exact_offer(self):
        offer = self.recover(self.recap)
        self.assertEqual((offer.quantity, offer.price, offer.pickup_minutes), (10, 50.0, 0))

    def test_numeric_quote_and_pickup(self):
        offer = self.recover("Example 650mg, 10 tablets, total ₹72, will be ready in 15 minutes. Is that right?")
        self.assertEqual((offer.quantity, offer.price, offer.pickup_minutes), (10, 72.0, 15))

    def test_confirmed_quote_with_passive_pickup(self):
        quote = "So, you have Example, 650 mg, Tablet, 10 units for 150 rupees, and it can be picked up in one minute. Is that correct?"
        offer = self.recover(quote, "Yes.")
        self.assertEqual((offer.quantity, offer.price, offer.pickup_minutes), (10, 150.0, 1))
        self.assertIsNone(self.recover(quote, "No, we only have five."))
        self.assertEqual(self.recover(quote.replace("one minute", "a minute"), "Yes.").pickup_minutes, 1)

    def test_translated_dose_units_match_only_the_same_strength(self):
        self.assertIsNotNone(self.recover(self.recap.replace("650 mg", "650 milligrams")))
        self.assertIsNone(self.recover(self.recap.replace("650 mg", "650 grams")))
        self.assertIsNone(self.recover(self.recap.replace("650 mg", "650 mg/mL")))

    def test_pharmacy_corrects_total_to_a_unit_price(self):
        recap = "So, that is Example, 650 mg, Tablet, quantity 10, for 150 rupees, available for pickup right now. Is that correct?"
        transcript = [
            {"role": "agent", "text": recap},
            {"role": "pharmacy", "text": "For one for 50 rupees."},
            {"role": "agent", "text": "For ten, that would be 500 rupees."},
            {"role": "pharmacy", "text": "Do not repeat, yes."},
        ]
        offer = recover_confirmed_offer(self.job, transcript)
        self.assertEqual((offer.quantity, offer.price, offer.pickup_minutes), (10, 500.0, 0))

        transcript[-1] = {"role": "pharmacy", "text": "No, we only have five."}
        self.assertIsNone(recover_confirmed_offer(self.job, transcript))

    def test_unconfirmed_wrong_strength_and_unit_price_are_rejected(self):
        cases = [
            (self.recap, "Yes, but those are 500 mg."),
            (self.recap.replace("650 mg", "500 mg"), "Yes."),
            (self.recap.replace("fifty rupees", "fifty rupees each"), "Yes."),
            (self.recap.replace("fifty rupees", "around fifty rupees"), "Yes."),
            (self.recap.replace("650 mg", "650 mg or 500 mg"), "Yes."),
        ]
        for recap, reply in cases:
            with self.subTest(recap=recap, reply=reply):
                self.assertIsNone(self.recover(recap, reply))

    def test_conflicting_recap_details_dispute_exact_offer(self):
        cases = [
            self.recap.replace("650 mg", "650 mg requested. Actual stock is 500 mg"),
            self.recap.replace("650 mg", "650 mg and 500 mg"),
            self.recap.replace("ten quantity", "quantity ten, only five in stock"),
            self.recap.replace("fifty rupees", "fifty rupees (one tablet)"),
        ]
        for recap in cases:
            with self.subTest(recap=recap):
                result = review_quote(self.job, [
                    {"role": "agent", "text": recap},
                    {"role": "pharmacy", "text": "Yes."},
                ])
                self.assertTrue(result.disputed)
                self.assertIsNone(result.offer)

    def test_final_webhook_reconciles_provisional_offer_before_ranking(self):
        cases = [
            ("No, 50 rupees per tablet.", QuoteEvidence(stock="confirmed", quantity=10, total_rupees=500, pickup_minutes=0), 500.0),
            ("No, we only have five.", QuoteEvidence(stock="unavailable", quantity=5, total_rupees=None, pickup_minutes=None), None),
            ("Could you hold on a moment?", None, 150.0),
        ]
        for reply, extraction, price in cases:
            with self.subTest(reply=reply):
                state = self.finalize_provisional_quote(reply, extraction)
                winner = select_winner(state["calls"])
                self.assertEqual(winner["price"] if winner else None, price)

    def finalize_provisional_quote(self, reply, extraction):
        store = Store(":memory:")
        self.addCleanup(store.db.close)
        state = store.create_job(self.job)
        call = state["calls"][0]
        call["status"] = "connected"
        call["app_id"] = "supplier"
        call["app_version"] = 1
        call["attempt_id"] = "attempt"
        provisional = ReportedOffer(
            product_name="Example", strength="650 mg", form="tablet", quantity=10,
            price=150, pickup_minutes=0,
        )
        call["offer"] = provisional.to_snapshot(self.job, call)
        store.save(state)
        settings = SimpleNamespace(verify_signature=lambda *_: True)
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(sarvam=settings, store=store)))
        result = FinalResult(
            attempt_id="attempt", app_id="supplier", app_version=1, status="connected",
            interaction_transcript=[
                {"role": "agent", "en_text": self.recap.replace("fifty", "150")},
                {"role": "user", "en_text": reply},
            ],
        )
        asyncio.run(sarvam_final(call["id"], "signature", result, request))
        dispatcher = Dispatcher(store, SimpleNamespace(client=None), 10)
        with patch("backend.dispatch.extract_quote", return_value=extraction) as extractor:
            asyncio.run(dispatcher.extract_call_quote(state["id"], call["id"], self.job))
            self.assertEqual(extractor.call_args.args[1][-1]["text"], reply)
        return store.get(state["id"])
