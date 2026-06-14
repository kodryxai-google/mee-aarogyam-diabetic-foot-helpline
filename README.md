# Mee Aarogyam Diabetic Foot Helpline

24x7 Vobiz voice helpline for `+918071387306`, with Telugu, Hindi, and Indian English conversations, a slow Indian female voice, fixed red-flag triage, appointment booking, and transcript storage.

## Stack

- **Runtime:** Node.js 20+
- **HTTP Server:** Express 5
- **WebSocket Transport:** `ws` (bidirectional streaming to/from Vobiz)
- **AI Engine:** Google Gemini Live API (native audio mode with function calling)
- **Voice:** Aoede female voice via Gemini speech config
- **Database:** SQLite via sql.js (WASM, portable)

## Quick Start

```powershell
Copy-Item .env.example .env
# Edit .env: set GOOGLE_API_KEY and PUBLIC_BASE_URL
npm install
npm start
```

For local development without a real Vobiz account:
```bash
# Terminal 1: Start the server
npm start

# Terminal 2: Expose port 4000 publicly
ngrok http 4000
# Set PUBLIC_BASE_URL in .env to the ngrok HTTPS URL
```

## Vobiz Application Settings

Configure these on the Vobiz console for your number:

- **Answer URL:** `POST https://your-domain/voice`
- **Hangup URL:** `POST https://your-domain/hangup`

## How It Works

1. **Call arrives** → Vobiz POSTs to `/voice` with `CallUUID` and `From`.
2. **Server responds** with XML directing Vobiz to open a bidirectional WebSocket at `wss://<host>/stream`.
3. **Gemini Live bridge** opens — server connects to Gemini Live, configures with the Indian female voice persona and triage/booking tools.
4. **Agent greets** in Telugu, Hindi, and English → asks for language preference.
5. **Symptom intake** — one question at a time, in the caller's language.
6. **Triage** — `assess_red_flags` tool evaluates symptoms against the hard-coded rubric.
7. **Booking** — `book_appointment` saves to SQLite and optionally notifies clinic webhook.
8. **Call ends** → transcript finalized, appointment record saved.

## Languages

| Language | Code | Notes |
|---|---|---|
| Telugu | te-IN | Full support — STT, TTS, triage keywords |
| Hindi | hi-IN | Full support — STT, TTS, triage keywords |
| Indian English | en-IN | Full support — STT, TTS, triage keywords |

## Voice Behaviour

- **Voice:** Indian female persona ("Mee Aarogyam"), warm and maternal tone
- **Pace:** Slow and clear (~65-70% of normal), with pauses between sentences
- **Pronunciation:** Natural Indian pronunciation for names, places, and medical terms
- **Code-switching:** Natural Telugu-English and Hindi-English mixing where appropriate

## Environment Variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PORT` | No | `4000` | Server port |
| `PUBLIC_BASE_URL` | Yes | — | Public HTTPS URL for Vobiz webhooks |
| `GOOGLE_API_KEY` | Yes | — | Google Gemini API key |
| `GEMINI_LIVE_MODEL` | No | `models/gemini-2.5-flash-native-audio-latest` | Gemini model ID |
| `DATABASE_PATH` | No | `./data/helpline.db` | SQLite file path (use `:memory:` for transient) |
| `CLINIC_WEBHOOK_URL` | No | — | Optional URL to POST appointment JSON to |
| `CLINIC_WEBHOOK_TOKEN` | No | — | Optional bearer token for clinic webhook |

## Testing

```powershell
npm test
```

## Database

Two tables in `data/helpline.db`:

- **appointments** — id, patient details, urgency, red flags, symptoms summary, status
- **call_transcripts** — call metadata, full transcript JSON, detected language, outcome

## Red-Flag Triage Rubric

Hard-coded in `src/triage.js`. Any single flag triggers `urgent`:

| Flag | Triggers on |
|---|---|
| `necrotic_tissue` | Black/dark blue/dead-looking tissue, gangrene |
| `spreading_redness` | Redness extending beyond wound, streaking up leg |
| `foul_discharge` | Foul smell, pus, green/yellow discharge, oozing |
| `fever` | Fever, chills, shivering, feeling very unwell |
| `severe_pain` | Pain ≥ 8/10 or sudden severe pain with numbness |
| `rapid_worsening` | Wound significantly worse within 24 hours |
| `systemic_signs` | Confusion, extreme weakness, rapid heartbeat |
