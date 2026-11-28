import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator


ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Brief = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
TerminalCallStatuses = frozenset({"completed", "no_answer", "failed", "timed_out", "cancelled"})
TerminalCallbackStatuses = frozenset({"completed", "failed", "no_answer", "simulated", "cancelled", "skipped", "not_requested"})


def normalize_phone(value: str) -> str:
    compact = "".join(char for char in value if not char.isspace() and char not in "().-")
    digits = compact.removeprefix("+")
    if not digits.isascii() or not digits.isdecimal() or digits.startswith("0"):
        raise ValueError("Use an international phone number such as +919876543210.")
    if compact.startswith("+") and 8 <= len(digits) <= 15:
        return compact
    if not compact.startswith("+") and len(digits) == 10 and digits[0] in "6789":
        return "+91" + digits
    raise ValueError("Use an international phone number such as +919876543210.")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def india_today() -> date:
    return datetime.now(timezone(timedelta(hours=5, minutes=30))).date()


def scheduled_date(timing: str) -> date | None:
    words = timing.split()
    if not words:
        return None
    try:
        return date.fromisoformat(words[0])
    except ValueError:
        pass
    value = " ".join(words[:3]).replace(",", "")
    for pattern in ("%d %B %Y", "%d %b %Y", "%B %d %Y", "%b %d %Y"):
        try:
            return datetime.strptime(value, pattern).date()
        except ValueError:
            continue
    return None


def normalized_text(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


class ContactInput(BaseModel):
    name: ShortText
    phone: str

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value: str) -> str:
        return normalize_phone(value)


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: Brief
    reconstructed: bool = False
    phase: Literal["calls", "results"] | None = None


ChatTurns = Annotated[list[ChatTurn], Field(max_length=200)]


class JobInput(BaseModel):
    kind: Literal["pharmacy", "general"] = "pharmacy"
    brief: Brief
    name: ShortText
    strength: ShortText
    form: ShortText
    quantity: int = Field(gt=0, le=100000)
    locality: ShortText
    region: str = Field(default="", max_length=120)
    callback_phone: str | None = None
    budget: str = Field(default="", max_length=120)
    timing: str = Field(default="", max_length=120)
    calendar_date: date | None = None
    requirements: str = Field(default="", max_length=450)
    language: Literal["en-IN", "hi-IN"]
    ranking: Literal["pickup", "price"] = "pickup"
    mode: Literal["demo", "live"]
    contacts: list[ContactInput] = Field(min_length=1, max_length=3)
    conversation: ChatTurns = Field(default_factory=list)

    @field_validator("callback_phone")
    @classmethod
    def validate_callback_phone(cls, value: str | None) -> str | None:
        return normalize_phone(value) if value else None

    @model_validator(mode="after")
    def validate_distinct_contacts(self):
        if self.kind == "general" and not (self.budget.strip() and self.timing.strip()):
            raise ValueError("Provide the business quote budget and timing.")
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
