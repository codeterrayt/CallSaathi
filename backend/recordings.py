import asyncio
import time
import wave
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from io import BytesIO
from pathlib import Path

import httpx
from fastapi import HTTPException, Response


MAX_RECORDING_BYTES = 64 * 1024 * 1024
CACHE_BYTES = 24 * 1024 * 1024
CACHE_SECONDS = 300


class RecordingPending(HTTPException):
    def __init__(self):
        super().__init__(404, "Sarvam has not made this recording available yet.")


class RecordingCache:
    def __init__(self):
        self.records = OrderedDict()
        self.pending = {}
        self.size = 0

    async def get(self, key: str, download: Callable[[], Awaitable[bytes]]) -> bytes:
        if key in self.records:
            expires, audio = self.records.pop(key)
            if expires > time.monotonic():
                self.records[key] = (expires, audio)
                return audio
            self.size -= len(audio)
        pending = self.pending.get(key)
        if pending is None:
            pending = asyncio.create_task(self.load(key, download))
            pending.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
            self.pending[key] = pending
        return await asyncio.shield(pending)

    async def load(self, key, download):
        try:
            audio = await download()
            if len(audio) <= CACHE_BYTES:
                while self.size + len(audio) > CACHE_BYTES:
                    _, (_, previous) = self.records.popitem(last=False)
                    self.size -= len(previous)
                self.records[key] = (time.monotonic() + CACHE_SECONDS, audio)
                self.size += len(audio)
            return audio
        finally:
            self.pending.pop(key, None)

    async def close(self):
        tasks = tuple(self.pending.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.records.clear()
        self.size = 0


async def download_wav(open_recording: Callable[[], Awaitable[httpx.Response]]) -> bytes:
    try:
        async with asyncio.timeout(16):
            upstream = await open_recording()
            try:
                if upstream.status_code == 404:
                    raise RecordingPending()
                if upstream.status_code != 200:
                    raise HTTPException(502, "The call recording service could not return audio.")
                audio = bytearray()
                async for chunk in upstream.aiter_bytes():
                    audio.extend(chunk)
                    if len(audio) > MAX_RECORDING_BYTES:
                        raise HTTPException(502, "This recording is too large for the audio player.")
            finally:
                await upstream.aclose()
    except (httpx.HTTPError, TimeoutError):
        raise HTTPException(502, "Could not load the call recording from Sarvam.") from None
    if not audio.startswith(b"RIFF") or audio[8:12] != b"WAVE":
        raise HTTPException(502, "The call recording service did not send a valid WAV file.")
    return bytes(audio)


def wav_response(audio: bytes, byte_range: str) -> Response:
    headers = {"Cache-Control": "private, no-store", "Accept-Ranges": "bytes", "Content-Disposition": "inline"}
    if not byte_range:
        return Response(audio, media_type="audio/wav", headers=headers)

    start, end = byte_range.removeprefix("bytes=").split("-")
    total = len(audio)
    first = int(start) if start else max(0, total - int(end))
    last = min(int(end), total - 1) if start and end else total - 1
    if first > last:
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{total}"})
    headers["Content-Range"] = f"bytes {first}-{last}/{total}"
    return Response(audio[first:last + 1], status_code=206, media_type="audio/wav", headers=headers)


def wav_duration(audio: bytes | Path) -> float | None:
    source = str(audio) if isinstance(audio, Path) else BytesIO(audio)
    try:
        with wave.open(source, "rb") as recording:
            duration = recording.getnframes() / recording.getframerate()
            return duration if duration > 0 else None
    except (OSError, EOFError, wave.Error):
        return None
