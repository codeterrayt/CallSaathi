import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from .business_discovery import PageText, number_context, web_businesses


class BusinessDiscoveryTests(unittest.IsolatedAsyncioTestCase):
    def test_a_mall_footer_does_not_supply_the_store_phone(self):
        page = PageText()
        page.feed("<main>PlayStation store</main><footer>Shopping centre reception 022 00000001</footer>")
        self.assertEqual(number_context(page.parts, "+912200000001"), "")

    async def test_nationwide_lookup_returns_only_sourced_and_relevant_contacts(self):
        fixtures = [
            {"name": "Sample Bank", "phone": "022 00000002", "address": "Mumbai",
             "source_url": "https://bank.example/contact"},
            {"name": "Console Retailer", "phone": "9876543210", "address": "Ships across India",
             "source_url": "https://consoles.example/ps5"},
            {"name": "Unverified Retailer", "phone": "9876543220", "address": "India",
             "source_url": "https://other.example/contact"},
        ]

        def upstream(request):
            data = json.loads(request.content)
            if request.url.path == "/v1/responses":
                self.assertEqual(json.loads(data["input"])["location"], "India")
                return httpx.Response(200, json={"output": [
                    {"type": "web_search_call", "action": {"sources": [{"url": item["source_url"]} for item in fixtures[:2]]}},
                    {"type": "message", "content": [{"type": "output_text", "text": json.dumps({"contacts": fixtures})}]},
                ]})
            review = json.loads(data["messages"][-1]["content"])
            self.assertEqual([item["name"] for item in review["candidates"]], ["Sample Bank", "Console Retailer"])
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"accepted_ids":[1,2]}'}}]})

        async def public_page(_, url):
            page = PageText()
            page.feed("<p>Sample Bank. Contact 022 00000002.</p>" if "bank.example" in url
                      else "<p>Console Retailer sells PlayStation 5 in India. Contact 9876543210.</p>")
            return page

        with patch.dict("os.environ", {"OPENAI_API_KEY": "test-only"}):
            with patch("backend.business_discovery.read_public_page", new=AsyncMock(side_effect=public_page)):
                async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
                    phases = []
                    results = await web_businesses(client, "India", "PlayStation 5", "business", on_progress=phases.append)
        self.assertEqual(phases, ["verifying"])
        self.assertEqual([(item["name"], item["phone"]) for item in results], [("Console Retailer", "+919876543210")])
