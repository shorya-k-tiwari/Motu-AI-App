import os
from dotenv import load_dotenv

load_dotenv()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
APP_PASSCODE = os.getenv("APP_PASSCODE", "")
MAX_FILE_MB = int(os.getenv("MAX_FILE_MB", "10"))
PORT = int(os.getenv("PORT", "8000"))

if not GEMINI_API_KEY or not 4 <= len(APP_PASSCODE) <= 8:
    raise RuntimeError("Set GEMINI_API_KEY and a 4-8 character APP_PASSCODE")
