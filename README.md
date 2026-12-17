# Podcast Studio

A self-hosted virtual podcast studio. Host a call with video/audio, and record it two ways at the same time:

1. **Individual tracks** – every participant's own camera/mic is recorded locally in their browser (full quality, unaffected by call glitches) and uploaded to the server when you stop. Choose video+audio or audio-only.
2. **Grid recording** – everyone on one screen in a grid layout, with all voices mixed. Recorded in the host's browser and downloaded automatically when you stop.

## Run locally

```bash
npm install
npm start
```

Open http://localhost:3000, enter your name, and click **Create studio**. Copy the guest invite link from the host panel and send it to your guests.

## Going live (so guests can join over the internet)

Browsers only allow camera/mic on **HTTPS** (or localhost), so deploy somewhere that gives you HTTPS:

- **Render / Railway / Fly.io**: create a Node web service from this folder, start command `npm start`. Attach a persistent disk and set `REC_DIR` to its mount path so recordings survive restarts.
- **Your own VPS**: run with `pm2` behind Caddy or nginx for HTTPS (make sure WebSocket proxying to `/ws` is enabled).

### TURN server (recommended)
The app uses free Google STUN servers. Guests behind strict firewalls/mobile networks need a TURN relay. Set these env vars (e.g. from Metered, Twilio, or self-hosted coturn):

```
TURN_URL=turn:your.turn.server:3478,turns:your.turn.server:5349
TURN_USER=username
TURN_PASS=password
```

## Where recordings go

`recordings/<room>/<session>/<name>.webm` on the server. The host also sees download links in the studio after stopping. The grid video downloads directly to the host's computer.

## Tips and limits

- Works best with up to ~6 people (peer-to-peer mesh). Max 8 enforced.
- Everyone should keep their tab open and visible while recording, and until their upload finishes after you stop.
- Use headphones to avoid echo. Chrome/Edge give the best results; Safari records MP4 instead of WebM.
- The host link contains a secret key (`&host=...`). Don't share it. Share only the guest link.
- Recordings are `.webm`; convert to MP4/WAV/MP3 with ffmpeg or import into Audacity/Descript/DaVinci for editing.
