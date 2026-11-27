"""Expose only Sarvam's webhook routes on a separate port."""

from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, HTTPException, Request, Response


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with httpx.AsyncClient(base_url="http://127.0.0.1:8000", timeout=10, trust_env=False) as client:
        app.state.backend = client
        yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.post("/api/sarvam/{path:path}")
async def forward(request: Request, path: str) -> Response:
    if any(segment in {"", ".", ".."} for segment in path.split("/")):
        raise HTTPException(404)

    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 512 * 1024:
            raise HTTPException(413, "Webhook body is too large.")

    headers = {
        name: value
        for name, value in request.headers.items()
        if name in {"content-type", "authorization", "sarvam-signature", "sarvam-timestamp"}
    }
    target = httpx.URL(path=f"/api/sarvam/{path}", params=request.query_params)
    try:
        upstream = await request.app.state.backend.post(target, content=bytes(body), headers=headers)
    except httpx.RequestError:
        raise HTTPException(502, "CallSaathi backend is unavailable.") from None
    return Response(
        upstream.content,
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type"),
    )
