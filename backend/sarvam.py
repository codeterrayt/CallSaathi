import hashlib
import hmac
import os
from dataclasses import dataclass, field
from urllib.parse import quote, urlsplit

import httpx

from .models import JobInput, normalize_phone


@dataclass(frozen=True)
class SarvamSettings:
    key: str = field(repr=False)
    org_id: str
    workspace_id: str
    supplier_app_id: str
    supplier_version: int
    callback_app_id: str
    callback_version: int
    connection_id: str
    agent_phone: str
    public_url: str
    tool_secret: str = field(repr=False)
    webhook_secret: str = field(repr=False)
    allowlist: frozenset[str]

    @classmethod
    def from_environment(cls):
        if os.getenv("CALLSAATHI_LIVE_ENABLED", "").strip().lower() not in {"1", "true", "yes"}:
            return None
        try:
            config = cls(
                key=(os.getenv("SARVAM_VOICE_API_KEY", "").strip() or os.getenv("SARVAM_API_KEY", "").strip()),
                org_id=os.environ["SARVAM_ORG_ID"].strip(),
                workspace_id=os.environ["SARVAM_WORKSPACE_ID"].strip(),
                supplier_app_id=os.environ["SARVAM_SUPPLIER_APP_ID"].strip(),
                supplier_version=int(os.environ["SARVAM_SUPPLIER_APP_VERSION"]),
                callback_app_id=os.environ["SARVAM_CALLBACK_APP_ID"].strip(),
                callback_version=int(os.environ["SARVAM_CALLBACK_APP_VERSION"]),
                connection_id=os.environ["SARVAM_CONNECTION_ID"].strip(),
                agent_phone=normalize_phone(os.environ["SARVAM_AGENT_PHONE_NUMBER"]),
                public_url=os.environ["CALLSAATHI_PUBLIC_URL"].strip().rstrip("/"),
                tool_secret=os.environ["SARVAM_TOOL_SECRET"].strip(),
                webhook_secret=os.environ["SARVAM_WEBHOOK_SECRET"].strip(),
                allowlist=frozenset(
                    normalize_phone(phone) for phone in os.getenv("CALLSAATHI_LIVE_ALLOWLIST", "").split(",")
                    if phone.strip()
                ),
            )
            url = urlsplit(config.public_url)
            if (
                not all(value for name, value in vars(config).items() if name != "allowlist")
                or min(config.supplier_version, config.callback_version) < 1
                or url.scheme != "https" or not url.hostname or url.username is not None
                or url.query or url.fragment
            ):
                return None
        except (KeyError, ValueError):
            return None
        return config

    def app(self, callback: bool) -> tuple[str, int]:
        if callback:
            return self.callback_app_id, self.callback_version
        return self.supplier_app_id, self.supplier_version

    def sign(self, call_id: str) -> str:
        return hmac.new(self.webhook_secret.encode(), call_id.encode(), hashlib.sha256).hexdigest()

    def verify_signature(self, call_id: str, signature: str) -> bool:
        return hmac.compare_digest(self.sign(call_id).encode(), signature.encode())

    def verify_tool(self, authorization: str) -> bool:
        expected = f"Bearer {self.tool_secret}"
        return hmac.compare_digest(expected.encode(), authorization.encode())


class SarvamAdapter:
    def __init__(self, settings: SarvamSettings, client: httpx.AsyncClient):
        self.settings = settings
        self.client = client

    async def get_transcript(self, app_id: str, interaction_id: str) -> dict:
        settings = self.settings
        path = "/".join(quote(value, safe="") for value in (settings.org_id, settings.workspace_id, app_id))
        response = await self.client.get(
            f"https://apps.sarvam.ai/api/analytics/v1/{path}/transcripts/{quote(interaction_id, safe='')}",
            headers={"X-API-Key": settings.key},
            timeout=2,
        )
        response.raise_for_status()
        return response.json()

    async def open_recording(self, app_id: str, interaction_id: str, byte_range: str) -> httpx.Response:
        settings = self.settings
        path = "/".join(quote(value, safe="") for value in (settings.org_id, settings.workspace_id, app_id))
        headers = {"X-API-Key": settings.key, "Accept-Encoding": "identity"}
        if byte_range:
            headers["Range"] = byte_range
        request = self.client.build_request(
            "GET", f"https://apps.sarvam.ai/api/analytics/v1/{path}/recordings/{quote(interaction_id, safe='')}",
            headers=headers,
        )
        return await self.client.send(request, stream=True)

    async def dial(self, phone: str, call_id: str, job: JobInput, variables: dict, *, callback: bool) -> str:
        settings = self.settings
        if settings.allowlist and phone not in settings.allowlist:
            raise ValueError("This phone number is outside the live allowlist.")
        app_id, version = settings.app(callback)
        org_id = quote(settings.org_id, safe="")
        workspace_id = quote(settings.workspace_id, safe="")
        response = await self.client.post(
            f"https://apps.sarvam.ai/api/outbounds/v1/orgs/{org_id}/workspaces/{workspace_id}/outbounds",
            headers={"X-API-Key": settings.key},
            json={
                "app_config": {
                    "app_id": app_id,
                    "app_version": version,
                    "connection_config": {
                        "connection_id": settings.connection_id,
                        "agent_phone_number": settings.agent_phone,
                    },
                    "agent_variables": variables,
                    "app_overrides": {
                        "initial_language_name": "Hindi" if job.language == "hi-IN" else "English",
                    },
                },
                "user_config": {"user_phone_number": phone},
                "webhook_config": {
                    "url": f"{settings.public_url}/api/sarvam/final/{call_id}/{settings.sign(call_id)}",
                    "metadata": {"call_id": call_id},
                },
            },
        )
        response.raise_for_status()
        attempt_id = response.json()["attempt_id"]
        if not isinstance(attempt_id, str) or not attempt_id:
            raise ValueError("Sarvam response did not contain an attempt ID.")
        return attempt_id
