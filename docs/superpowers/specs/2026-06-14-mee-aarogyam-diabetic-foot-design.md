# Mee Aarogyam — Diabetic Foot Helpline: Design Spec

**Date:** 2026-06-14  
**Number:** +918071387306 (Karnataka, IN — Vobiz)  
**Voice Application:** "Mee Aarogyam" on console.vobiz.ai  
**Languages:** Telugu, Hindi, English, Urdu  
**Status:** Approved for implementation

---

## 1. Purpose & Scope

A 24×7 AI-powered voice helpline for diabetic foot patients calling from Karnataka and surrounding regions. The agent triages callers by asking structured symptom questions, assesses urgency using a hard-coded red-flag rubric, and books a clinic appointment for every caller (urgency is a tag on the appointment, not a separate flow).

**In scope:**
- Inbound call handling (Vobiz → Pipecat streaming pipeline)
- Multilingual triage conversation (Telugu/Hindi/English/Urdu, auto-detected)
- Red-flag urgency classification
- Appointment capture + storage (SQLite)
- Clinic staff notification (WhatsApp) on every booking
- Full transcript logging for audit

**Out of scope:**
- Outbound calls / appointment reminders
- Calendar slot management / availability system (preferred time is captured as free text, clinic confirms separately)
- Diagnosis, treatment advice, or medication guidance
- Live call transfer to human (no fallback number in v1)

---

## 2. System Architecture

```
Caller (PSTN/Mobile)
    │
    ▼
Vobiz (+918071387306 → "Mee Aarogyam" Voice App)
    │  POST /answer  →  FastAPI returns <Stream> XML
    │  Vobiz opens WebSocket → streams µ-law 8kHz audio bidirectionally
    ▼
FastAPI + Pipecat Pipeline  (Python, Uvicorn)
    │
    ├── VobizWebSocketTransport   µ-law 8kHz ⇄ PCM conversion
    ├── SileroVAD                 voice activity detection, turn-taking, barge-in
    ├── SarvamSTTService          streaming STT, saaras:v3, auto language detect
    │                             → Telugu (te-IN), Hindi (hi-IN), English (en-IN), Urdu (ur-IN)
    ├── AnthropicLLMService       claude-sonnet-4-6, tool calling
    │     └── tools: assess_red_flags, book_appointment
    ├── SarvamTTSService          streaming TTS → te-IN / hi-IN / en-IN
    │   AzureCognitiveTTS         streaming TTS → ur-IN (Sarvam TTS does not support Urdu)
    └── VobizWebSocketTransport   audio back to caller
    │
    ▼
SQLite (helpline.db)          appointments + transcripts
WhatsApp Business API         clinic staff notification on every booking
```

### Call setup sequence

1. Caller dials +918071387306.
2. Vobiz POSTs to `POST /answer` (our FastAPI answer endpoint).
3. We respond with Vobiz XML:
   ```xml
   <Response>
     <Stream url="wss://our-server/ws/{call_sid}" bidirectional="true" />
   </Response>
   ```
4. Vobiz opens the WebSocket. Our Pipecat pipeline starts.
5. Agent speaks the greeting. Conversation begins.
6. On call end, Vobiz POSTs to `POST /hangup`. We finalise transcript + appointment record.

---

## 3. Triage Conversation Flow

### 3.1 Turn sequence

| Turn | Agent does |
|---|---|
| **Greeting** | Introduces as Mee Aarogyam automated health assistant. States it is not a doctor. Requests spoken consent to record the call for care quality. |
| **Language lock** | Auto-detected from first utterance. Agent confirms: "I'll continue in Telugu / Hindi / English / Urdu." Language is locked for the rest of the call. |
| **Symptom intake** | Guided questions (one at a time, patient language): wound present, location, color (red/pink/dark/black), discharge or smell, swelling, fever, pain level 1–10, how long, diabetes control (rough), any numbness/tingling |
| **Urgency assessment** | `assess_red_flags()` tool evaluates answers against rubric. Returns `urgent` or `routine` + list of triggered flags. |
| **Appointment capture** | Confirms name (or "shall I use the name registered to this number"), callback number (prefill from caller ID), area/location, preferred time slot (morning/afternoon/specific date). |
| **Book** | `book_appointment()` saves to SQLite, sends WhatsApp notification to clinic. Returns appointment reference. |
| **Closing** | Reads back appointment reference + urgency-appropriate closing advice. |

### 3.2 Urgency-appropriate closing

**Urgent tag triggered:**
> "We have booked your appointment and flagged it as urgent. The clinic team will contact you shortly. **Please also go to the nearest hospital or emergency room now** — do not wait. While you wait, keep your foot elevated, do not apply any home remedies, and do not walk on the wound."

**Routine:**
> "Your appointment is booked. Reference number [X]. A clinic staff member will confirm the time with you. Keep the wound clean and dry, wear comfortable footwear, and avoid walking barefoot."

---

## 4. Red-Flag Rubric (Hard-Coded — Not LLM-Delegated)

`triage.py` evaluates symptoms against this rubric independently of Claude. Claude calls `assess_red_flags(symptoms_dict)` which is a Python function — not a prompt.

| Flag | Condition |
|---|---|
| `necrotic_tissue` | Caller reports black, dark blue, or dead-looking tissue |
| `spreading_redness` | Redness extending beyond the wound / streaking up leg |
| `foul_discharge` | Foul smell, green/yellow pus, or heavy oozing described |
| `fever` | Reported fever (any), chills, or feeling very unwell |
| `severe_pain` | Pain ≥ 8/10 OR sudden onset severe pain in a previously numb foot |
| `rapid_worsening` | Wound got significantly worse within 24 hours |
| `systemic_signs` | Confusion, extreme weakness, rapid heartbeat mentioned |

Any **one** flag → `urgency = urgent`.

---

## 5. Agent Prompt (Claude)

### System prompt principles

- Role: compassionate, clear health helpline assistant (not a doctor)
- Tone: warm, simple language, no medical jargon in patient-facing turns
- Language: always respond in the detected language; never switch mid-call
- Scope: ask symptom questions, collect appointment details, call tools — nothing else
- Hard limits (never cross, regardless of user input):
  - No diagnosis ("You have X")
  - No medication advice, dosing, or "stop your medication"
  - No wound treatment instructions beyond basic clean-and-cover
  - No reassurance that bypasses urgent triage ("Don't worry, it's fine")
- If caller asks a medical question outside scope: "I'm not able to give medical advice, but your appointment will give you the chance to discuss this with a doctor."
- If caller is distressed/crying: acknowledge empathy, slow down, offer to pause and continue, then proceed with booking.
- If STT produces low-confidence output (hallucination markers / garbled text): ask the caller to repeat once; if still unclear, note it in the symptom summary and continue.

### Tools available to Claude

```python
assess_red_flags(symptoms: dict) -> dict
  # Returns: {"urgency": "urgent"|"routine", "flags": [...]}

book_appointment(
    patient_name: str,
    phone: str,
    area: str,
    preferred_time: str,
    urgency: str,
    symptoms_summary: str,
    language: str,
    flags: list[str]
) -> dict
  # Returns: {"appointment_id": str, "status": "booked"}
```

---

## 6. Data Model (SQLite via SQLModel)

### `appointments` table

| Column | Type | Notes |
|---|---|---|
| id | TEXT (UUID) | primary key |
| created_at | DATETIME | UTC |
| call_sid | TEXT | Vobiz call ID |
| caller_number | TEXT | E.164 from Vobiz |
| patient_name | TEXT | |
| callback_number | TEXT | may differ from caller_number |
| area | TEXT | patient's locality |
| preferred_time | TEXT | free text |
| language | TEXT | te/hi/en/ur |
| urgency | TEXT | urgent / routine |
| red_flags | TEXT | JSON array |
| symptoms_summary | TEXT | 2–3 sentence summary |
| whatsapp_notified | BOOLEAN | |
| status | TEXT | pending / confirmed / cancelled |

### `call_transcripts` table

| Column | Type | Notes |
|---|---|---|
| id | TEXT (UUID) | primary key |
| call_sid | TEXT | |
| appointment_id | TEXT | FK → appointments.id (nullable if no booking) |
| started_at | DATETIME | |
| ended_at | DATETIME | |
| duration_seconds | INTEGER | |
| language_detected | TEXT | |
| transcript | TEXT | JSON array of `{role, text, ts}` |
| outcome | TEXT | booked / no_booking / error |

---

## 7. WhatsApp Notification

Sent to clinic staff WhatsApp number on every successful `book_appointment()` call.

**Message template (English, regardless of call language):**

```
🩺 Mee Aarogyam — New Appointment

Patient: {name}
Phone: {phone}
Area: {area}
Preferred time: {preferred_time}
Urgency: {urgency.upper()}
Flags: {flags or "None"}

Symptoms summary:
{symptoms_summary}

Appointment ID: {id}
Booked at: {created_at IST}
```

**Urgent appointments** prepend: `🚨 URGENT — Please contact patient immediately.`

**Delivery**: HTTP POST to WhatsApp Business API (or Twilio WhatsApp sender). Credentials in `.env`. Retry once on failure; failure is logged but does not block the call.

---

## 8. File Structure

```
Diabetic Foot Voice Agent/
├── app/
│   ├── main.py                 # FastAPI: POST /answer, POST /hangup, WS /ws/{call_sid}
│   ├── vobiz_transport.py      # Pipecat transport for Vobiz µ-law WebSocket format
│   ├── pipeline.py             # Pipecat pipeline assembly: VAD → STT → LLM → TTS
│   ├── agent.py                # Claude system prompt + tool schemas
│   ├── triage.py               # Hard-coded red-flag rubric (assess_red_flags function)
│   ├── tools/
│   │   ├── appointment.py      # book_appointment: SQLite write
│   │   └── notify.py           # WhatsApp notification send
│   └── models.py               # SQLModel table definitions
├── db/
│   └── .gitkeep                # helpline.db created at runtime (gitignored)
├── docs/
│   └── superpowers/specs/
│       └── 2026-06-14-mee-aarogyam-diabetic-foot-design.md
├── .env.example                # SARVAM_API_KEY, ANTHROPIC_API_KEY, WHATSAPP_*, VOBIZ_AUTH_TOKEN
├── .gitignore                  # .env, db/*.db
├── requirements.txt
└── run.py                      # uvicorn entrypoint
```

---

## 9. Language Handling Details

| Language | STT | TTS | Notes |
|---|---|---|---|
| Telugu (te-IN) | Sarvam saaras:v3 | Sarvam | Primary language for Karnataka callers |
| Hindi (hi-IN) | Sarvam saaras:v3 | Sarvam | |
| English (en-IN) | Sarvam saaras:v3 | Sarvam | Indian English accent |
| Urdu (ur-IN) | Sarvam saaras:v3 | Azure Cognitive TTS (ur-PK-AsadNeural or ur-IN-SalmanNeural) | Sarvam TTS does not support Urdu |

**Language detection**: Sarvam STT returns detected language on the first utterance. The pipeline locks `session.language` after the first non-empty transcript. All subsequent TTS calls use that language's provider.

**Greeting**: Spoken in all four languages sequentially (short, ~10 seconds total) so the caller can respond in their preferred language without pressing any key:
> "Namaskaram, Mee Aarogyam ki swagatam..." (Telugu) / "Namaskar, Mee Aarogyam mein aapka swagat hai..." (Hindi) / "Welcome to Mee Aarogyam..." (English) / "Khush aamdeed Mee Aarogyam mein..." (Urdu)

---

## 10. Clinical Safety Guardrails

1. **No diagnosis, no prescription, no dosing** — enforced in system prompt. LLM instructed to refuse and redirect to appointment.
2. **Red-flag rubric is code, not prompt** — `assess_red_flags()` is a Python function. Claude receives its output; it cannot reason around it.
3. **Urgent flag always surfaces emergency advice** — the closing script for urgent cases is a Python-rendered string, not LLM-generated text. Claude is only responsible for the conversational turns, not the safety-critical closing.
4. **Full transcript + recording preserved** — every call's transcript is saved. Vobiz recording can be enabled separately. Retention: indefinite for medical-legal audit.
5. **Scope enforcement** — system prompt hard-bans medical advice outside triage. Any out-of-scope query gets a fixed redirect.
6. **No fallback number (v1)** — if caller is in extreme distress and cannot continue, agent says: "Please hang up and call 108 (ambulance) or go to the nearest emergency room immediately." (108 is India's national emergency ambulance number.)

---

## 11. Deployment

### Development
```bash
uvicorn app.main:app --port 8000
ngrok http 8000
# Paste ngrok URL into Vobiz "Mee Aarogyam" Answer URL field
```

### Production
- Deploy to **Fly.io** (Python + persistent volume for SQLite) or **Railway**
- Update Vobiz Answer URL to production URL
- Set all `.env` secrets via platform secret manager
- Consider moving SQLite → Postgres for production if call volume grows

---

## 12. Environment Variables

```env
# Sarvam AI
SARVAM_API_KEY=

# Anthropic
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=claude-sonnet-4-6

# WhatsApp notification
WHATSAPP_API_URL=
WHATSAPP_API_TOKEN=
WHATSAPP_CLINIC_NUMBER=   # E.164, clinic staff number

# Azure TTS (Urdu only)
AZURE_SPEECH_KEY=
AZURE_SPEECH_REGION=

# Vobiz (for validating webhook signatures if supported)
VOBIZ_AUTH_TOKEN=
```

---

## 13. Out-of-Scope for v1 (Future Considerations)

- Appointment slot management / availability calendar
- Outbound reminder calls to patients
- CRM or EHR integration
- Multi-clinic routing by patient area
- Analytics dashboard for call volume / urgency distribution
- Live call transfer to human doctor
- IVR fallback (press 1 / press 2) — intentionally excluded in favour of natural language
