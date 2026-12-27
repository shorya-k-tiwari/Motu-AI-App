# Motu
Local: `pip install -r requirements.txt`, copy `.env.example` to `.env`, fill it, `python main.py`, open http://localhost:8000.

Deploy: push this folder's contents to GitHub (never `.env`), create a Render Blueprint from the repo, enter the two secrets. In UptimeRobot add an HTTP monitor for `https://YOUR-APP.onrender.com/health` every 5 minutes.

Install: Android Chrome > menu > Add to Home screen. iOS Safari > Share > Add to Home Screen.

Notes: chats and images stay in this phone's browser storage, unencrypted. Google may use free-tier prompts to improve its products. Use an 8-character passcode.
