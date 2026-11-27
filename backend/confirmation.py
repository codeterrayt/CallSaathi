import re
from dataclasses import dataclass
from decimal import Decimal

from pydantic import ValidationError

from .models import JobInput, ReportedOffer, normalized_text


SMALL_NUMBERS = (
    "zero one two three four five six seven eight nine ten eleven twelve "
    "thirteen fourteen fifteen sixteen seventeen eighteen nineteen"
).split()
TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
WORD_VALUES = dict(zip(SMALL_NUMBERS, range(20))) | dict(zip(TENS, range(20, 100, 10)))
NUMBER_WORD = "|".join([*WORD_VALUES, "hundred", "thousand", "and"])
AMOUNT = rf"(?<![\w.])(?:\d+(?:,\d{{2,3}})*(?:\.\d+)?|(?:{NUMBER_WORD})(?:[ -](?:{NUMBER_WORD}))*)\b"
RECAP_QUESTION = re.compile(
    r"\b(?:is that (?:correct|right)|did i get that right|does that sound (?:right|correct))\b|\bplease confirm\b"
)
AFFIRMATION = re.compile(r"(?:yes|yeah|yep|correct|right|confirmed|that(?:'s| is) (?:right|correct))(?:[\s,!.]+(?:yes|yeah|yep|correct|right|confirmed|that(?:'s| is) (?:right|correct)))*[.! ]*")
UNCERTAINTY = re.compile(
    r"\b(?:no|not|unavailable|instead|maybe|if|or|but|either|around|approximately|out of stock)\b"
)
RECAP_START = re.compile(r"\b(?:let me (?:confirm|recap|repeat)|to (?:confirm|recap|summarize))\s*:\s*")
DOSE = re.compile(
    r"(?<![\w.])(?P<amount>\d+(?:\.\d+)?)\s*"
    r"(?P<unit>mcg|µg|μg|milligrams?|micrograms?|mg|grams?|g|ml|iu|%)"
    r"(?:\s*/\s*(?P<per>ml|l|g|kg))?"
    r"(?!\w)"
)
DOSE_UNITS = {
    "milligram": "mg", "milligrams": "mg", "microgram": "mcg", "micrograms": "mcg",
    "µg": "mcg", "μg": "mcg", "gram": "g", "grams": "g",
}
EXPLICIT_REFUSAL = re.compile(
    r"^(?:no\b(?! (?:problem|worries)\b)|wrong\b|(?:that(?:'s| is) )?(?:incorrect|not (?:correct|right))\b)"
    r"|\b(?:out of stock|unavailable|(?:don't|do not) have|"
    r"per (?:unit|tablet|piece|capsule)|(?:rupees?|inr) each)\b"
)


@dataclass(frozen=True)
class QuoteReview:
    offer: ReportedOffer | None = None
    disputed: bool = False


def parse_amount(value: str) -> Decimal:
    if value[0].isdigit():
        return Decimal(value.replace(",", ""))
    total = current = 0
    for word in value.replace("-", " ").split():
        if word == "hundred":
            current = max(current, 1) * 100
        elif word == "thousand":
            total += max(current, 1) * 1000
            current = 0
        elif word != "and":
            current += WORD_VALUES[word]
    return Decimal(total + current)


def doses_in(text: str) -> set[tuple[Decimal, str, str]]:
    return {
        (Decimal(amount), DOSE_UNITS.get(unit, unit), per) for amount, unit, per in DOSE.findall(text)
    }


def recover_confirmed_offer(job: JobInput, transcript: list[dict]) -> ReportedOffer | None:
    """Recover a complete quote from the last read-back approved by the pharmacy."""
    return review_quote(job, transcript).offer


def review_quote(job: JobInput, transcript: list[dict]) -> QuoteReview:
    product = re.escape(normalized_text(job.name))
    requested_strength = normalized_text(job.strength)
    strength = r"\s*".join(map(re.escape, re.findall(r"\d+|[^\W\d_]+|[^\w\s]", requested_strength)))
    form = re.escape(normalized_text(job.form))
    forms = rf"(?:quantity|units?|{form}s?)"
    quantities = re.compile(
        rf"\b(?:quantity\s+(?:of\s+)?(?P<prefix>{AMOUNT})|(?P<suffix>{AMOUNT})\s+{forms}"
        rf"|(?P<available>{AMOUNT})\s+(?:available|in stock))\b"
    )
    stock_limit = re.compile(
        rf"\bonly\s+(?:(?:have|stock)\s+)?(?P<amount>{AMOUNT})"
        rf"(?:\s+(?:{forms}|available|in stock)\b|(?=[.! ]*$))"
    )
    prices = re.compile(rf"(?:₹\s*(?P<symbol>{AMOUNT})|\b(?P<rupees>{AMOUNT})\s*(?:rupees?|inr)\b)")
    unit = rf"(?:unit|piece|{form})s?"
    per_unit = re.compile(
        rf"(?:\b(?:per\s+{unit}|unit price|each|for\s+one(?:\s+{unit})?)\b"
        rf"|\(\s*one(?:\s+{unit})?\s*\)|/\s*{unit}\b)"
    )
    unit_answer = re.compile(
        rf"(?:no[,.! ]+)?(?:(?:it(?:'s| is)|that(?:'s| is))\s+)?"
        rf"(?:(?:for\s+)?one(?:\s+{unit})?\s+for\s+(?P<one>{AMOUNT})\s*(?:rupees?|inr)"
        rf"|(?:₹\s*(?P<symbol>{AMOUNT})|(?P<rupees>{AMOUNT})\s*(?:rupees?|inr))"
        rf"\s+(?:each|per\s+{unit}))[.! ]*"
    )
    requested_doses = doses_in(requested_strength)
    pickup_phrase = (
        r"(?:ready|available)(?:\s+for\s+(?:pickup|collection|pick(?:ed)? up))?"
        r"|(?:picked up|collected)|(?:pick (?:it|them) up|collect (?:it|them))"
    )

    def conflicts(text: str) -> bool:
        limit = stock_limit.search(text)
        doses = doses_in(text)
        return (
            bool(EXPLICIT_REFUSAL.search(text))
            or (limit is not None and parse_amount(limit.group("amount")) < job.quantity)
            or bool(doses and requested_doses and doses != requested_doses)
        )

    for index in range(len(transcript) - 2, -1, -1):
        turn = transcript[index]
        if turn["role"] != "agent":
            continue
        recap = normalized_text(turn["text"]).replace("’", "'")
        question = RECAP_QUESTION.search(recap)
        if not question:
            continue
        details = RECAP_START.split(recap[:question.start()])[-1]
        if not re.search(rf"\b{product}\b", details) or not re.search(rf"\b{form}s?\b", details):
            continue
        reply = transcript[index + 1]
        confirmation = normalized_text(reply["text"]).replace("’", "'")
        if reply["role"] != "pharmacy":
            return QuoteReview()
        correction = unit_answer.fullmatch(confirmation)
        later_replies = [
            normalized_text(later["text"]).replace("’", "'").strip(" .!")
            for later in transcript[index + 2:] if later["role"] == "pharmacy"
        ]
        late_dispute = any(conflicts(later) for later in later_replies)
        if not (AFFIRMATION.fullmatch(confirmation) or correction):
            return QuoteReview(disputed=conflicts(confirmation) or late_dispute)
        if late_dispute:
            return QuoteReview(disputed=True)
        if any(
            later not in {"thank you", "thanks", "bye", "goodbye", "do not repeat, yes"}
            and not AFFIRMATION.fullmatch(later) for later in later_replies
        ):
            return QuoteReview(disputed=correction is not None)
        stated_doses = doses_in(details)
        stated_strength = bool(
            (strength and re.search(rf"(?<!\w){strength}(?!\w)", details))
            or (stated_doses == requested_doses and DOSE.fullmatch(requested_strength))
        )
        counts = {
            parse_amount(match.group("prefix") or match.group("suffix") or match.group("available"))
            for match in quantities.finditer(details)
        }
        if (
            (stated_doses and requested_doses and stated_doses != requested_doses)
            or len(counts) > 1
            or any(count < job.quantity for count in counts)
            or UNCERTAINTY.search(details)
        ):
            return QuoteReview(disputed=True)
        if not stated_strength:
            return QuoteReview(disputed=correction is not None)

        price_matches = list(prices.finditer(details))
        pickup = re.search(
            rf"\b(?:{pickup_phrase})\s+in\s+(?P<amount>{AMOUNT}|an?)\s+(?P<unit>minutes?|hours?)\b",
            details,
        )
        immediate = re.search(rf"\b(?:{pickup_phrase})\s+(?:right now|now|immediately)\b|\bimmediate (?:pickup|collection)\b", details)
        if not counts or len(price_matches) != 1 or bool(pickup) == bool(immediate):
            return QuoteReview(disputed=correction is not None)
        price = price_matches[0]
        if per_unit.search(details) or re.match(r"\s*(?:/|\bper\b)", details[price.end():]):
            return QuoteReview(disputed=True)
        if not correction and not re.search(
            r"\b(?:total(?:\s+(?:price|cost)(?:\s+(?:is|of))?)?|for)\s*$", details[:price.start()],
        ) and not re.match(r"\s*(?:total|in total|altogether|combined)\b", details[price.end():]):
            return QuoteReview()

        count = counts.pop()
        wait = pickup.group("amount") if pickup else None
        minutes = Decimal(1) if wait in {"a", "an"} else parse_amount(wait) if wait else Decimal(0)
        if pickup and pickup.group("unit").startswith("hour"):
            minutes *= 60
        if count != count.to_integral_value() or minutes != minutes.to_integral_value():
            return QuoteReview(disputed=correction is not None)
        total = parse_amount(price.group("symbol") or price.group("rupees"))
        summary = "The pharmacy confirmed the product, total price, and pickup time in the call recap."
        if correction:
            unit_price = parse_amount(correction.group("one") or correction.group("symbol") or correction.group("rupees"))
            total = unit_price * count
            if any(
                parse_amount(match.group("symbol") or match.group("rupees")) != total
                for later in transcript[index + 2:] if later["role"] == "agent"
                for match in prices.finditer(normalized_text(later["text"]))
            ):
                return QuoteReview(disputed=True)
            summary = f"The pharmacy quoted ₹{unit_price:g} per unit. The total is calculated for {int(count)} units."
        try:
            return QuoteReview(ReportedOffer(
                product_name=job.name,
                strength=job.strength,
                form=job.form,
                quantity=int(count),
                price=float(total),
                pickup_minutes=int(minutes),
                summary=summary,
            ))
        except ValidationError:
            return QuoteReview(disputed=correction is not None)
    return QuoteReview()
