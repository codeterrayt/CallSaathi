"""Synthetic call fixtures for the public demo."""

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class PharmacyReplay:
    name: str
    locality: str
    product: str
    strength: str
    form: str
    quantity: int
    total_rupees: int
    pickup_minutes: int
    turns: tuple[tuple[str, str], ...]


REPLAYS = {
    "sai-medical": PharmacyReplay(
        name="Sample Pharmacy",
        locality="Mumbai",
        product="Dolo",
        strength="650 mg",
        form="Tablet",
        quantity=5,
        total_rupees=50,
        pickup_minutes=10,
        turns=(
            ("agent", "Could you check if you have five Dolo 650 mg tablets?"),
            ("pharmacy", "Yes, we have them in stock."),
            ("agent", "What’s the total price, and when can they be picked up?"),
            ("pharmacy", "Fifty rupees. You can collect them in ten minutes."),
            ("agent", "Thanks for checking."),
        ),
    ),
}


def replay_audio(replay_id: str | None) -> Path | None:
    if replay_id not in REPLAYS:
        return None
    path = Path(os.getenv("CALLSAATHI_REPLAY_AUDIO_DIR", "data/replay-audio")) / f"{replay_id}.wav"
    return path if path.is_file() else None
