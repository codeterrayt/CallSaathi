import re
import unicodedata
from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator


ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Brief = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
TerminalCallStatuses = frozenset({"completed", "no_answer", "failed", "timed_out", "cancelled"})
TerminalCallbackStatuses = frozenset({"completed", "failed", "no_answer", "simulated", "cancelled", "skipped"})


def normalize_phone(value: str) -> str:
    value = re.sub(r"[\s().-]", "", value.strip())
    if re.fullmatch(r"[6-9][0-9]{9}", value):
        value = "+91" + value
    if not re.fullmatch(r"\+[1-9][0-9]{7,14}", value):
        raise ValueError("Use an international phone number such as +919876543210.")
    return value


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def normalized_text(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


class ContactInput(BaseModel):
    name: ShortText
    phone: str

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value: str) -> str:
        return normalize_phone(value)


class JobInput(BaseModel):
    brief: Brief
    name: ShortText
    strength: ShortText
    form: ShortText
    quantity: int = Field(gt=0, le=100000)
    locality: ShortText
    callback_phone: str
    language: Literal["en-IN", "hi-IN"]
    ranking: Literal["pickup", "price"] = "pickup"
    mode: Literal["demo", "live"]
    contacts: list[ContactInput] = Field(min_length=1, max_length=3)

    @field_validator("callback_phone")
    @classmethod
    def validate_callback_phone(cls, value: str) -> str:
        return normalize_phone(value)

    @model_validator(mode="after")
    def validate_distinct_contacts(self):
        if len({contact.phone for contact in self.contacts}) != len(self.contacts):
            raise ValueError("Choose pharmacies with distinct phone numbers.")
        return self


class ReportedOffer(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    product_name: ShortText
    strength: ShortText
    form: ShortText
    quantity: int = Field(gt=0, le=100000)
    price: float = Field(gt=0, le=100000000)
    pickup_minutes: int = Field(ge=0, le=10080)
    summary: Brief | None = None

    def to_snapshot(self, job: JobInput, call: dict) -> dict:
        fields_match = (
            normalized_text(self.product_name) == normalized_text(job.name)
            and normalized_text(self.strength).replace(" ", "") == normalized_text(job.strength).replace(" ", "")
            and normalized_text(self.form) == normalized_text(job.form)
        )
        return {
            **self.model_dump(exclude={"summary"}),
            "call_id": call["id"],
            "name": call["name"],
            "phone": call["phone"],
            "confirmed_at": utc_now(),
            "exact_match": fields_match and self.quantity >= job.quantity,
        }


class OfferInput(ReportedOffer):
    call_id: Annotated[str, StringConstraints(min_length=32, max_length=32, pattern=r"^[0-9a-f]+$")]


def select_winner(calls: list[dict], ranking: str = "pickup") -> dict | None:
    eligible = [
        call["offer"] for call in calls
        if call["status"] == "completed" and call["offer"] and call["offer"]["exact_match"]
    ]
    # min preserves the user's dispatch order when pickup time and price are tied.
    order = ("price", "pickup_minutes") if ranking == "price" else ("pickup_minutes", "price")
    return min(eligible, key=lambda offer: (offer[order[0]], offer[order[1]]), default=None)
