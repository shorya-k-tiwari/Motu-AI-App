import base64, binascii, hashlib, hmac, json, logging, time
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

import config
from persona import build_prompt

STATIC = Path(__file__).parent / "static"
LITE, FLASH, H4 = "gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"
# tag: (display name, fallback chain, prior messages kept)
MODELS = {
    "motu-mono-1": ("Motu Mono", [LITE, FLASH], 12),
    "motu-oligo-1": ("Motu Oligo", [FLASH, LITE], 12),
    "motu-poly-1": ("Motu Poly", [H4, FLASH, LITE], 12),
    "motu-starch-1": ("Motu Starch", [H4, FLASH, LITE], 30),
}
client = genai.Client(api_key=config.GEMINI_API_KEY)
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
# Stable token: survives restarts; changing the passcode or API key revokes it.
KEY = hashlib.sha256(f"{config.GEMINI_API_KEY}\0{config.APP_PASSCODE}".encode()).digest()
TOKEN = hmac.new(KEY, b"motu-unlock", hashlib.sha256).hexdigest()
FAILS: dict[str, list[float]] = {}


def check_token(auth: str) -> None:
    if not hmac.compare_digest(auth.removeprefix("Bearer ").encode(), TOKEN.encode()):
        raise HTTPException(401, "Locked")


class Login(BaseModel):
    passcode: str = Field(max_length=8)


@app.post("/api/auth")
async def auth(body: Login, request: Request):
    now = time.time()
    ip = request.headers.get("x-forwarded-for", "").split(",")[-1].strip() or request.client.host
    for k in (ip, "*"):
        FAILS[k] = [t for t in FAILS.get(k, []) if now - t < 900]
    if len(FAILS[ip]) >= 5 or len(FAILS["*"]) >= 30:
        raise HTTPException(429, "Too many attempts. Try again in 15 minutes.")
    if not hmac.compare_digest(body.passcode.encode(), config.APP_PASSCODE.encode()):
        FAILS[ip].append(now)
        FAILS["*"].append(now)
        raise HTTPException(401, "Wrong passcode")
    return {"token": TOKEN}


class Attachment(BaseModel):
    name: str = Field("file", max_length=200)
    mime: Literal["image/jpeg", "application/pdf", "text/plain"]
    data: str = Field(max_length=config.MAX_FILE_MB * 1_400_000)  # base64


class Msg(BaseModel):
    role: Literal["user", "model"]
    text: str = Field("", max_length=60000)
    files: list[Attachment] = Field(default_factory=list, max_length=4)


class Chat(BaseModel):
    model: str = "motu-oligo-1"
    guided: bool = False
    messages: list[Msg] = Field(min_length=1, max_length=40)


def to_content(m: Msg):
    parts = []
    for f in m.files:
        try:
            raw = base64.b64decode(f.data, validate=True)
        except binascii.Error:
            raise HTTPException(400, "Bad file")
        if f.mime == "text/plain":
            parts.append(types.Part.from_text(text=f"Attached file {f.name}:\n{raw.decode('utf-8', 'replace')}"))
        else:
            parts.append(types.Part.from_bytes(data=raw, mime_type=f.mime))
    if m.text:
        parts.append(types.Part.from_text(text=m.text))
    return types.Content(role=m.role, parts=parts) if parts else None


def sse(obj: dict) -> str:
    return f"data: {json.dumps(obj)}\n\n"


@app.post("/api/chat")
async def chat(body: Chat, authorization: str = Header("")):
    check_token(authorization)
    if body.model not in MODELS:
        raise HTTPException(400, "Unknown model")
    if sum(len(f.data) for m in body.messages for f in m.files) > 20_000_000:
        raise HTTPException(413, "Attachments too large")
    name, chain, keep = MODELS[body.model]
    contents = [c for m in body.messages[-(keep + 1):] if (c := to_content(m))]
    while contents and contents[0].role != "user":
        contents.pop(0)
    if not contents:
        raise HTTPException(400, "Empty message")
    cfg = types.GenerateContentConfig(system_instruction=build_prompt(name, body.model, body.guided))

    async def stream():
        for gm in chain:
            sent = False
            try:
                chunks = await client.aio.models.generate_content_stream(model=gm, contents=contents, config=cfg)
                async for chunk in chunks:
                    if chunk.text:
                        sent = True
                        yield sse({"t": chunk.text})
                if not sent:
                    yield sse({"error": "No answer came back. Try rephrasing."})
                yield sse({"done": True})
                return
            except Exception as e:
                code = getattr(e, "code", None)
                logging.warning("%s failed (%s): %s", gm, code, e)
                if sent or code not in (404, 429, 500, 503, 504):
                    break
        yield sse({"error": "Motu couldn't finish this reply. Wait a minute, then retry."})

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.api_route("/health", methods=["GET", "HEAD"])
async def health():
    return {"ok": True}


@app.get("/")
async def index():
    return FileResponse(STATIC / "index.html")


@app.get("/sw.js")
async def sw():
    return FileResponse(STATIC / "sw.js", media_type="text/javascript", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=STATIC), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=config.PORT)
