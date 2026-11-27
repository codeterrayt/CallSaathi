import asyncio
import math
import os
import time

import httpx

from .models import normalize_phone


class PharmacyDiscovery:
    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.cache = {}
        self.lock = asyncio.Lock()

    async def search(self, locality: str) -> dict:
        key = " ".join(locality.casefold().split())
        async with self.lock:
            cached = self.cache.get(key)
            if cached and time.monotonic() - cached[0] < 600:
                return cached[1]
            google_key = os.getenv("GOOGLE_PLACES_API_KEY")
            if google_key:
                results = await self.google(locality, google_key)
                source = "Google Places"
                area = locality
            else:
                results, area = await self.openstreetmap(locality)
                source = "OpenStreetMap"
            data = {"contacts": results, "source": source, "area": area}
            if len(self.cache) >= 64:
                self.cache.pop(next(iter(self.cache)))
            self.cache[key] = (time.monotonic(), data)
            return data

    async def google(self, locality: str, key: str) -> list[dict]:
        response = await self.client.post(
            "https://places.googleapis.com/v1/places:searchText",
            headers={
                "X-Goog-Api-Key": key,
                "X-Goog-FieldMask": "places.displayName,places.internationalPhoneNumber,places.formattedAddress",
            },
            json={"textQuery": f"pharmacies near {locality}, India", "pageSize": 12, "regionCode": "IN"},
            timeout=7,
        )
        places = response.raise_for_status().json().get("places", [])
        return unique_contacts(
            (place.get("displayName", {}).get("text"), place.get("internationalPhoneNumber"), place.get("formattedAddress"))
            for place in places
        )

    async def locate(self, locality: str) -> tuple[float, float, str] | None:
        try:
            response = await self.client.get(
                "https://photon.komoot.io/api/",
                params={"q": locality, "countrycode": "IN", "limit": 4},
                headers={"User-Agent": "CallSaathi/0.1"},
                timeout=2,
            )
            features = response.raise_for_status().json().get("features", [])
            area = next((item for item in features if item["properties"].get("countrycode") == "IN"), None)
            if area:
                lon, lat = area["geometry"]["coordinates"]
                return lat, lon, area["properties"].get("name") or locality
        except httpx.HTTPError:
            pass
        # GeoNames is a city-level fallback when the neighborhood geocoder is down.
        city = locality.rsplit(",", 1)[-1].strip()
        if city.casefold() == "india":
            city = locality.rsplit(",", 1)[0].rsplit(",", 1)[-1].strip()
        response = await self.client.get(
            "https://geocoding-api.open-meteo.com/v1/search",
            params={"name": city, "countryCode": "IN", "count": 1},
            timeout=2,
        )
        matches = response.raise_for_status().json().get("results", [])
        if matches:
            match = matches[0]
            return match["latitude"], match["longitude"], match["name"]
        return None

    async def openstreetmap(self, locality: str) -> tuple[list[dict], str]:
        location = await self.locate(locality)
        if location is None:
            return [], locality
        lat, lon, area_name = location
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return [], locality
        radius = 0.055
        box = f"{lat-radius:.5f},{lon-radius:.5f},{lat+radius:.5f},{lon+radius:.5f}"
        query = (
            f'[out:json][timeout:5];nwr({box})["amenity"="pharmacy"][~"^(contact:)?phone$"~"."];out center 70;'
        )
        response = await self.client.get(
            "https://ovp.dresel.systems/api-as/interpreter",
            params={"data": query},
            headers={"User-Agent": "CallSaathi/0.1"},
            timeout=6,
        )
        places = response.raise_for_status().json().get("elements", [])

        def distance(place):
            center = place.get("center", place)
            return math.hypot(center.get("lat", 0) - lat, (center.get("lon", 0) - lon) * math.cos(math.radians(lat)))

        contacts = unique_contacts(
            (tags.get("name:en") or tags.get("name"), tags.get("contact:phone") or tags.get("phone"),
             tags.get("addr:street") or tags.get("addr:suburb") or area_name)
            for place in sorted(places, key=distance)
            if (tags := place.get("tags"))
        )
        return contacts, area_name


def unique_contacts(rows) -> list[dict]:
    contacts = {}
    for name, phone, address in rows:
        if not isinstance(name, str) or not isinstance(phone, str):
            continue
        for raw_number in phone.replace("/", ";").split(";"):
            try:
                number = normalize_phone(raw_number)
            except ValueError:
                continue
            contacts.setdefault(number, {"name": name[:120], "phone": number, "address": (address or "")[:160]})
            break
        if len(contacts) == 8:
            break
    return list(contacts.values())
