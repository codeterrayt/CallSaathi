import asyncio
import unittest
import wave
from io import BytesIO
from unittest.mock import AsyncMock

import httpx

from .recordings import RecordingCache, RecordingPending, download_wav, wav_duration, wav_response


class RecordingTests(unittest.IsolatedAsyncioTestCase):
    def test_recording_duration_uses_frames_and_sample_rate(self):
        buffer = BytesIO()
        with wave.open(buffer, "wb") as audio:
            audio.setparams((2, 2, 8000, 0, "NONE", "Uncompressed"))
            audio.writeframes(b"\0" * 48000)
        self.assertEqual(wav_duration(buffer.getvalue()), 1.5)
        self.assertIsNone(wav_duration(b"RIFF0000WAVE"))

    async def test_concurrent_ranges_share_one_download(self):
        audio = b"RIFF0000WAVE0123456789"
        opened = AsyncMock(return_value=httpx.Response(200, content=audio))
        cache = RecordingCache()
        try:
            requests = await asyncio.gather(
                cache.get("one", lambda: download_wav(opened)),
                cache.get("one", lambda: download_wav(opened)),
            )
            self.assertEqual(requests, [audio, audio])
            self.assertEqual(await cache.get("one", lambda: download_wav(opened)), audio)
            opened.assert_awaited_once()
        finally:
            await cache.close()

        full = wav_response(audio, "")
        partial = wav_response(audio, "bytes=0-1")
        self.assertEqual(full.headers["content-length"], str(len(audio)))
        self.assertEqual(full.headers["accept-ranges"], "bytes")
        self.assertEqual(partial.status_code, 206)
        self.assertEqual(partial.headers["content-range"], f"bytes 0-1/{len(audio)}")
        self.assertEqual(partial.body, audio[:2])
        self.assertEqual(wav_response(audio, "bytes=999-").status_code, 416)

    async def test_unpublished_recording_can_be_retried(self):
        audio = b"RIFF0000WAVE0123456789"
        opened = AsyncMock(side_effect=[httpx.Response(404), httpx.Response(200, content=audio)])
        cache = RecordingCache()
        try:
            with self.assertRaises(RecordingPending):
                await cache.get("one", lambda: download_wav(opened))
            self.assertEqual(await cache.get("one", lambda: download_wav(opened)), audio)
            self.assertEqual(opened.await_count, 2)
        finally:
            await cache.close()
