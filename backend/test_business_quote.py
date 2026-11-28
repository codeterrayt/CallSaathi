import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from .general import BusinessQuote, business_quote


class BusinessQuoteTests(unittest.IsolatedAsyncioTestCase):
    async def test_agent_budget_cannot_be_a_vendor_quote(self):
        job = SimpleNamespace(name="AC repair", locality="Thane", budget="₹10,000", timing="flexible",
                              requirements="", language="en-IN")
        turns = [{"role": "agent", "text": "Our budget is ₹10,000."}, {"role": "pharmacy", "text": "Yes."}]
        invalid = BusinessQuote(availability="confirmed", fits_request=True, total_rupees=10000,
                                price_turn=0, price_words="₹10,000", price_scope="full_request",
                                summary="The quote is ₹10,000.")
        with patch("backend.general.structured", AsyncMock(return_value=invalid)):
            quote = await business_quote(job, turns, None)
        self.assertFalse(quote.fits_request)
        self.assertIsNone(quote.total_rupees)
        self.assertNotIn("10,000", quote.summary)

    async def test_vendor_diagnostic_fee_does_not_rank_as_full_repair(self):
        job = SimpleNamespace(name="AC repair", locality="Thane", budget="₹10,000", timing="flexible",
                              requirements="", language="en-IN")
        turns = [{"role": "pharmacy", "text": "The visit costs ₹100."}]
        partial = BusinessQuote(availability="confirmed", fits_request=True, total_rupees=100,
                                price_turn=0, price_words="₹100", price_scope="partial",
                                summary="The visit costs ₹100.")
        with patch("backend.general.structured", AsyncMock(return_value=partial)):
            quote = await business_quote(job, turns, None)
        self.assertFalse(quote.fits_request)
        self.assertEqual(quote.total_rupees, 100)
