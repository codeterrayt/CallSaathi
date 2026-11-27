import json
import re
import unicodedata


ROLES = {
    "agent": "agent",
    "assistant": "agent",
    "bot": "agent",
    "एजेंट": "agent",
    "असिस्टेंट": "agent",
    "user": "pharmacy",
    "pharmacy": "pharmacy",
    "यूजर": "pharmacy",
    "यूज़र": "pharmacy",
    "फार्मेसी": "pharmacy",
}
SPEAKER = re.compile(
    r"(?<!\S)(" + "|".join(map(re.escape, ROLES)) + r")\s*[:：]\s*",
    re.IGNORECASE,
)


def normalize_transcript(payload, *, prefer_english: bool = False) -> list[dict]:
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except ValueError:
            parts = SPEAKER.split(payload)
            if len(parts) < 3:
                return []
            payload = [
                {"role": role, "text": content}
                for role, content in zip(["agent", *parts[1::2]], parts[::2])
            ]
    if isinstance(payload, dict):
        payload = payload.get("transcript", payload.get("messages", payload.get("turns")))
    if not isinstance(payload, list):
        return []

    fields = ("en_text", "original_text", "indic_text", "text", "content") if prefer_english else (
        "original_text", "indic_text", "text", "content", "en_text"
    )
    turns = []
    for turn in payload[-100:]:
        if not isinstance(turn, dict) or not isinstance(turn.get("role"), str):
            continue
        role = ROLES.get(turn["role"].casefold())
        for field in fields:
            content = turn.get(field)
            if role and isinstance(content, str) and content.strip():
                turns.append({"role": role, "text": content.strip()[:2000]})
                break
    return turns


def update_transcript(call: dict, payload) -> None:
    turns = normalize_transcript(payload)
    if turns and len(turns) >= len(call["transcript"]):
        call["transcript"] = turns


def merge_final_transcript(call: dict, payload) -> None:
    turns = normalize_transcript(payload)
    progress = call["transcript"]
    if not progress:
        call["transcript"] = turns
        return
    # The final webhook often contains translations. Only attach its ending when
    # the prefix matches actual turn text as well as the sequence of speakers.
    if len(turns) > len(progress) and all(
        transcript_identity(current) == transcript_identity(final)
        for current, final in zip(progress, turns)
    ):
        call["transcript"] = progress + turns[len(progress):]


def transcript_identity(turn: dict) -> tuple[str, str]:
    text = unicodedata.normalize("NFKC", turn["text"]).casefold()
    return turn["role"], " ".join(text.split()).rstrip(".!?।")
