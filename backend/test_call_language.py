import unittest

from .models import JobInput
from .sarvam import direct_opening, opening_language


class OpeningLanguageTests(unittest.IsolatedAsyncioTestCase):
    def request(self, locality, *, region="", language="en-IN"):
        return JobInput(
            brief="Check for Dolo", name="Dolo", strength="650 mg", form="tablet", quantity=5,
            locality=locality, region=region, callback_phone="+12025550101", language=language,
            mode="demo", contacts=[{"name": "Pharmacy", "phone": "+12025550102"}],
        )

    def test_vendor_opening_uses_destination(self):
        for city in ("Bengaluru", "Chennai", "हैदराबाद", "Kochi"):
            with self.subTest(city=city):
                self.assertEqual(opening_language(self.request(city), callback=False), "English")
        self.assertEqual(opening_language(self.request("Mumbai"), callback=False), "Hindi")

    def test_geocoder_state_applies_to_small_towns(self):
        self.assertEqual(opening_language(self.request("Channapatna", region="Karnataka"), callback=False), "English")

    def test_callback_uses_the_requesters_choice(self):
        job = self.request("Chennai", language="hi-IN")
        self.assertEqual(opening_language(job, callback=False), "English")
        self.assertEqual(opening_language(job, callback=True), "Hindi")

    async def test_pharmacy_opens_with_the_stock_question(self):
        job = self.request("Mumbai")
        self.assertEqual(await direct_opening(None, job, "Hindi", callback=False),
                         "क्या आपके पास Dolo 650 mg की 5 टैबलेट उपलब्ध हैं?")
        self.assertEqual(await direct_opening(None, job, "English", callback=False),
                         "Do you have 5 Dolo 650 mg tablets in stock?")
