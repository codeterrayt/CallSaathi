import unittest
from unittest.mock import AsyncMock, patch

import httpx

from .business_discovery import RelevantBusinesses
from .discovery import MapQuery, PharmacyDiscovery


class SerpApiDiscoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_shopping_uses_store_type_and_keeps_only_reviewed_listings(self):
        def lookup(request):
            self.assertEqual(request.url.params["q"], "electronics stores in Thane, India")
            return httpx.Response(200, json={"local_results": [
                {"title": "TV Store", "type": "Electronics store", "address": "Thane, Maharashtra",
                 "phone": "022 2456 7890", "place_id": "fixture"},
                {"title": "Unrelated Bank", "type": "Bank", "address": "Thane, Maharashtra", "phone": "022 2345 6781"},
            ]})

        reviewed = AsyncMock(side_effect=[MapQuery(business_type="electronics stores"), RelevantBusinesses(accepted_ids=[0])])
        with patch("backend.discovery.structured", reviewed):
            async with httpx.AsyncClient(transport=httpx.MockTransport(lookup)) as client:
                contacts = await PharmacyDiscovery(client).serpapi("Thane", "4K TV", "business", "fixture", [], None)

        self.assertEqual([item["name"] for item in contacts], ["TV Store"])
        self.assertEqual(contacts[0]["phone"], "+912224567890")
        self.assertIn("query_place_id=fixture", contacts[0]["source_url"])
