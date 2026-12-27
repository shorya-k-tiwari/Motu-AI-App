import base64, binascii, hashlib, hmac, json, logging, secrets, time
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
KEY = hashlib.sha256(secrets.token_bytes(32) + config.APP_PASSCODE.encode()).digest()
FAILS: dict[str, list[float]] = {}


def sign(exp: str) -> str:
    return hmac.new(KEY, exp.encode(), hashlib.sha256).hexdigest()


def check_token(auth: str) -> None:
    exp, _, sig = auth.removeprefix("Bearer ").partition(".")
    if not (exp.isdigit() and hmac.compare_digest(sig.encode(), sign(exp).encode()) and int(exp) > time.time()):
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
    exp = str(int(now) + 12 * 3600)
    return {"token": f"{exp}.{sign(exp)}"}


class Msg(BaseModel):
    role: Literal["user", "model"]
    text: str = Field("", max_length=60000)
    images: list[str] = Field(default_factory=list, max_length=4)  # base64 JPEG


class Chat(BaseModel):
    model: str = "motu-oligo-1"
    messages: list[Msg] = Field(min_length=1, max_length=40)


def to_content(m: Msg):
    parts = []
    for data in m.images:
        if len(data) > 2_000_000:
            raise HTTPException(413, "Image too large")
        try:
            raw = base64.b64decode(data, validate=True)
        except binascii.Error:
            raise HTTPException(400, "Bad image")
        parts.append(types.Part.from_bytes(data=raw, mime_type="image/jpeg"))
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
    name, chain, keep = MODELS[body.model]
    contents = [c for m in body.messages[-(keep + 1):] if (c := to_content(m))]
    while contents and contents[0].role != "user":
        contents.pop(0)
    if not contents:
        raise HTTPException(400, "Empty message")
    cfg = types.GenerateContentConfig(system_instruction=build_prompt(name, body.model))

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
