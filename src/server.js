require("dotenv").config();

const path = require("path");
const http = require("http");
const express = require("express");
const WebSocket = require("ws");
const { assessRedFlags } = require("./triage");
const { openDatabase, createStore } = require("./database");
const { systemInstruction, tools } = require("./prompt");

const PORT = Number(process.env.PORT || 4000);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY;
const MODEL = process.env.GEMINI_LIVE_MODEL || "models/gemini-2.5-flash-native-audio-latest";
const configuredDbPath = process.env.DATABASE_PATH || "./data/helpline.db";
const DB_PATH = configuredDbPath === ":memory:" ? configuredDbPath : path.resolve(configuredDbPath);

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.path}`);
  next();
});

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
let database;
let store;

const activeCalls = new Map();

function shortId(callSid) {
  return callSid.slice(0, 8);
}

function pad(num, size = 4) {
  return String(num).padStart(size, ' ');
}

function websocketBaseUrl(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL.replace(/^http/, "ws");
  const forwarded = req.get("x-forwarded-host");
  const host = forwarded || req.get("host");
  const protocol = req.get("x-forwarded-proto") === "https" ? "wss" : "ws";
  return `${protocol}://${host}`;
}

function resample24to16(buffer) {
  const samples = new Int16Array(buffer.buffer, buffer.byteOffset, Math.floor(buffer.length / 2));
  const output = new Int16Array(Math.floor(samples.length * 2 / 3));
  for (let i = 0; i < output.length; i++) {
    const pos = i * 1.5;
    const left = Math.floor(pos);
    const right = Math.min(left + 1, samples.length - 1);
    const frac = pos - left;
    output[i] = Math.round(samples[left] * (1 - frac) + samples[right] * frac);
  }
  return Buffer.from(output.buffer);
}

function sendMedia(ws, streamId, audio) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({
    event: "playAudio",
    media: {
      contentType: "audio/x-l16",
      sampleRate: 16000,
      payload: audio.toString("base64")
    },
    streamId
  }));
}

async function notifyClinic(appointment) {
  if (!process.env.CLINIC_WEBHOOK_URL) return false;
  try {
    const response = await fetch(process.env.CLINIC_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.CLINIC_WEBHOOK_TOKEN ? { authorization: `Bearer ${process.env.CLINIC_WEBHOOK_TOKEN}` } : {})
      },
      body: JSON.stringify(appointment)
    });
    return response.ok;
  } catch (error) {
    console.error("Clinic notification failed:", error.message);
    return false;
  }
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "mee-aarogyam" }));

app.get("/calls", (_req, res) => {
  const calls = [...activeCalls.entries()].map(([sid, c]) => ({
    sid: shortId(sid),
    caller: c.caller,
    language: c.language || "detecting",
    turns: c.turnIndex,
    started: new Date(c.startedAt).toISOString(),
    duration: ((Date.now() - c.startedAt) / 1000).toFixed(0) + "s",
    stage: c.stage,
    appointment: c.appointmentId || null
  }));
  res.json({ active: activeCalls.size, calls });
});

app.post(["/voice", "/answer"], (req, res) => {
  const callSid = req.body.CallUUID || req.body.CallSid || req.body.call_uuid || `call-${Date.now()}`;
  const caller = req.body.From || req.body.from || "";
  const sid = shortId(callSid);
  console.log(`\n\x1b[1;37m┌─────────────────────────────────┐\x1b[0m`);
  console.log(`\x1b[1;37m│ \x1b[1;33mCALL ${sid}\x1b[0m \x1b[1;37mfrom ${caller}\x1b[0m`);
  console.log(`\x1b[1;37m└─────────────────────────────────┘\x1b[0m`);

  activeCalls.set(callSid, {
    caller,
    startedAt: Date.now(),
    language: null,
    turnIndex: 0,
    stage: "connecting",
    appointmentId: null
  });

  store.startCall(callSid, caller);

  const wsUrl = `${websocketBaseUrl(req)}/stream?callSid=${encodeURIComponent(callSid)}&from=${encodeURIComponent(caller)}`;
  const escapedUrl = wsUrl.replace(/&/g, "&amp;");

  res.type("application/xml").send(
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Response>` +
    `<Stream streamTimeout="86400" keepCallAlive="true" bidirectional="true" contentType="audio/x-l16;rate=16000">${escapedUrl}</Stream>` +
    `</Response>`
  );
});

app.post("/hangup", async (req, res) => {
  const callSid = req.body.CallUUID || req.body.CallSid || req.body.call_uuid || "unknown";
  const duration = req.body.Duration || req.body.CallDuration || 0;
  console.log(`Hangup: sid=${callSid} duration=${duration}s`);
  res.sendStatus(204);
});

wss.on("connection", (vobizWs, req) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/stream") return vobizWs.close(1008, "Unknown websocket path");

  if (!GOOGLE_API_KEY) {
    console.error("GOOGLE_API_KEY not configured");
    return vobizWs.close(1011, "Server configuration error");
  }

  const callSid = url.searchParams.get("callSid") || `call-${Date.now()}`;
  const callerNumber = url.searchParams.get("from") || "";
  const sid = shortId(callSid);
  const startedAt = new Date();
  const transcript = [];
  let language = null;
  let streamId = null;
  let appointmentId = null;
  let assessed = null;
  let geminiReady = false;
  let consentGiven = false;
  let turnIndex = 0;
  let stage = "connecting";
  const audioQueue = [];

  const updateStage = (s) => {
    stage = s;
    const entry = activeCalls.get(callSid);
    if (entry) {
      entry.stage = s;
      entry.language = language;
      entry.turnIndex = turnIndex;
      entry.appointmentId = appointmentId;
    }
  };

  updateStage("ws-open");

  const clock = () => ((Date.now() - startedAt.getTime()) / 1000).toFixed(1);
  const tag = () => `\x1b[90m[${sid}]\x1b[0m`;

  console.log(`${tag()} WS connected caller=${callerNumber}`);
  store.startCall(callSid, callerNumber);

  const MAX_CALL_DURATION = 300;
  const WARNING_BEFORE = 30;
  let warningSent = false;

  const callTimer = setTimeout(() => {
    if (vobizWs.readyState === WebSocket.OPEN && geminiWs.readyState === WebSocket.OPEN) {
      const warnText = encodeURIComponent(
        "I'm sorry, this call will end in a few seconds due to time limit. Please call back if you need more help. Take care."
      );
      geminiWs.send(JSON.stringify({
        client_content: {
          turns: [{
            role: "user",
            parts: [{ text: "Tell the caller the call time is almost up. Ask them to call back if needed. Say goodbye warmly." }]
          }],
          turn_complete: true
        }
      }));
      warningSent = true;
      console.log(`${tag()} [${clock()}s] \x1b[31mTime warning sent\x1b[0m`);
    }

    setTimeout(() => {
      if (vobizWs.readyState === WebSocket.OPEN) {
        console.log(`${tag()} [${clock()}s] \x1b[31mMax duration reached — ending call\x1b[0m`);
        geminiWs.close(1000, "Max call duration");
        vobizWs.close(1000, "Max call duration");
      }
    }, WARNING_BEFORE * 1000);
  }, (MAX_CALL_DURATION - WARNING_BEFORE) * 1000);

  const timings = {
    vobizConnected: Date.now(),
    geminiConnected: null,
    geminiSetup: null,
    firstAudioFromCaller: null,
    firstAudioToCaller: null,
    lastCallerAudio: null,
    turns: []
  };

  const currentTurn = () => {
    if (!timings.turns[turnIndex]) {
      timings.turns[turnIndex] = { callerHeard: null, sttDone: null, audioStart: null, audioEnd: null };
    }
    return timings.turns[turnIndex];
  };

  const elapsed = ms => ms ? `${((Date.now() - ms) / 1000).toFixed(1)}s` : "?";

  const geminiUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${GOOGLE_API_KEY}`;
  const geminiWs = new WebSocket(geminiUrl);

  function saveLine(role, text) {
    const clean = String(text || "").trim();
    if (!clean) return;
    transcript.push({ role, text: clean, ts: new Date().toISOString() });
    if (!language) {
      if (/[\u0C00-\u0C7F]/.test(clean)) language = "te-IN";
      else if (/[\u0900-\u097F]/.test(clean)) language = "hi-IN";
      else if (role === "caller") language = "en-IN";
      if (language) console.log(`${tag()} [${clock()}s] LANG ${language}`);
    }
    store.saveTranscript(callSid, transcript, language);
  }

  geminiWs.on("open", () => {
    timings.geminiConnected = Date.now();
    console.log(`${tag()} [${clock()}s] Gemini connected (${elapsed(timings.vobizConnected)})`);
    geminiWs.send(JSON.stringify({
      setup: {
        model: MODEL,
        generation_config: {
          response_modalities: ["AUDIO"],
          speech_config: {
            voice_config: {
              prebuilt_voice_config: { voice_name: "Aoede" }
            }
          },
          temperature: 0.4
        },
        system_instruction: { parts: [{ text: systemInstruction() }] },
        tools,
        input_audio_transcription: {}
      }
    }));
  });

  geminiWs.on("message", async raw => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }

    if (message.setupComplete) {
      timings.geminiSetup = Date.now();
      geminiReady = true;
      updateStage("greeting");
      console.log(`${tag()} [${clock()}s] Gemini ready (setup ${elapsed(timings.geminiConnected)})`);
      audioQueue.splice(0).forEach(item => geminiWs.send(item));
      const initialTurn = {
        client_content: {
          turns: [{
            role: "user",
            parts: [{
              text: "Start the call now. Greet the caller in Telugu, Hindi, and English, then ask which language they prefer. Speak slowly and warmly."
            }]
          }],
          turn_complete: true
        }
      };
      geminiWs.send(JSON.stringify(initialTurn));
    }

    const content = message.serverContent;
    const turn = currentTurn();

    if (content?.inputTranscription?.text) {
      const text = content.inputTranscription.text;

      if (!turn.callerHeard) {
        if (turnIndex > 0) {
          const prev = timings.turns[turnIndex - 1];
          prev.audioEnd = Date.now();
          const totalTurnTime = prev.callerHeard ? ((Date.now() - prev.callerHeard) / 1000).toFixed(1) : "?";
          const ttsTime = prev.audioStart ? ((Date.now() - prev.audioStart) / 1000).toFixed(1) : "?";
          console.log(`${tag()} [${clock()}s] \x1b[33mTURN#${turnIndex} DONE\x1b[0m (total ${totalTurnTime}s, agent ${ttsTime}s)`);
        }
        turn.callerHeard = Date.now();
        const sttLag = timings.lastCallerAudio ? ((Date.now() - timings.lastCallerAudio) / 1000).toFixed(1) : "?";
        console.log(`${tag()} [${clock()}s] \x1b[36mCALLER:\x1b[0m "${text.slice(0,80)}${text.length>80?'...':''}" (STT ${sttLag}s)`);
        turnIndex++;
        updateStage("triage");
      }
      turn.sttDone = Date.now();
      saveLine("caller", text);

      if (!consentGiven && /\b(yes|haan|haa|ledu|kaadu|ledh|nahi|naa|okay|sure|agree|fine|alright|\bఅవును\b|\bలేదు\b|\bहाँ\b|\bहां\b|\bनहीं\b|\bना\b)/i.test(text)) {
        consentGiven = true;
      }
    }
    if (content?.outputTranscription?.text) saveLine("assistant", content.outputTranscription.text);

    for (const part of content?.modelTurn?.parts || []) {
      if (part.inlineData?.data) {
        if (!turn.audioStart) {
          turn.audioStart = Date.now();
          const thinkTime = turn.sttDone ? ((Date.now() - turn.sttDone) / 1000).toFixed(1) : "?";
          console.log(`${tag()} [${clock()}s] \x1b[35mAGENT speaking\x1b[0m (think ${thinkTime}s)`);
        }
        sendMedia(vobizWs, streamId, resample24to16(Buffer.from(part.inlineData.data, "base64")));
      }
    }

    const calls = message.toolCall?.functionCalls || message.tool_call?.function_calls || [];
    if (calls.length) {
      const responses = [];
      for (const call of calls) {
        const args = call.args || {};
        let result;
        if (call.name === "assess_red_flags") {
          assessed = assessRedFlags(args.symptoms || {});
          console.log(`${tag()} [${clock()}s] \x1b[32mTOOL: triage\x1b[0m urgency=${assessed.urgency} flags=${JSON.stringify(assessed.flags)}`);
          result = assessed;
        } else if (call.name === "book_appointment") {
          const forced = assessed || assessRedFlags({ summary: args.symptoms_summary, pain_level: args.pain_level });
          const appointment = store.createAppointment({
            ...args,
            call_sid: callSid,
            caller_number: callerNumber,
            urgency: forced.urgency,
            flags: forced.flags
          });
          appointmentId = appointment.id;
          notifyClinic(appointment);
          console.log(`${tag()} [${clock()}s] \x1b[32mTOOL: booking\x1b[0m id=${appointment.id} urgency=${appointment.urgency}`);
          result = {
            appointment_id: appointment.id,
            status: "booked",
            urgency: appointment.urgency,
            flags: forced.flags
          };
        } else {
          result = { error: "Unknown tool" };
        }
        responses.push({ id: call.id, name: call.name, response: result });
      }
      geminiWs.send(JSON.stringify({ tool_response: { function_responses: responses } }));
    }
  });

  geminiWs.on("close", (code, reason) => {
    console.log(`${tag()} [${clock()}s] Gemini closed code=${code}`);
  });

  geminiWs.on("error", error => {
    console.error(`${tag()} [${clock()}s] Gemini ERROR:`, error.message);
  });

  vobizWs.on("message", raw => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    if (message.event === "start") {
      streamId = message.start?.streamId || message.streamId || streamId;
      console.log(`${tag()} [${clock()}s] Media stream started streamId=${streamId}`);
    }
    if (message.event === "media" && message.media?.payload) {
      timings.lastCallerAudio = Date.now();
      if (!timings.firstAudioFromCaller) timings.firstAudioFromCaller = Date.now();
      const packet = JSON.stringify({
        realtime_input: {
          media_chunks: [{
            mime_type: "audio/pcm;rate=16000",
            data: message.media.payload
          }]
        }
      });
      if (geminiReady && geminiWs.readyState === WebSocket.OPEN) {
        geminiWs.send(packet);
      } else {
        audioQueue.push(packet);
      }
    }
    if (message.event === "stop") {
      console.log(`${tag()} [${clock()}s] Media stream stopped`);
      geminiWs.close(1000, "Call ended");
    }
  });

  vobizWs.on("close", () => {
    clearTimeout(callTimer);
    const duration = ((Date.now() - startedAt.getTime()) / 1000).toFixed(1);
    try { geminiWs.close(); } catch {}
    store.saveTranscript(callSid, transcript, language);
    const outcome = appointmentId ? "booked" : "no_booking";
    store.finishCall(callSid, startedAt, appointmentId, outcome);
    activeCalls.delete(callSid);

    const avgTurnTime = timings.turns.length
      ? (timings.turns.reduce((sum, t) => sum + (t.audioEnd && t.callerHeard ? t.audioEnd - t.callerHeard : 0), 0) / timings.turns.filter(t => t.audioEnd && t.callerHeard).length / 1000).toFixed(1)
      : "0";

    const completedTurns = timings.turns.filter(t => t.audioEnd).length;
    console.log(`\n${tag()}`);
    console.log(`╔══════════════════════════════════════╗`);
    console.log(`║  ${sid} SUMMARY                     ║`);
    console.log(`╠══════════════════════════════════════╣`);
    console.log(`║  Duration:      ${pad(duration)}s           ║`);
    console.log(`║  Turns:         ${pad(turnIndex)}             ║`);
    console.log(`║  Completed:     ${pad(completedTurns)}             ║`);
    console.log(`║  Avg turn:      ${pad(avgTurnTime)}s           ║`);
    console.log(`║  Language:      ${pad(language || '?')}     ║`);
    console.log(`║  Outcome:       ${pad(outcome)}     ║`);
    console.log(`╚══════════════════════════════════════╝\n`);
  });

  vobizWs.on("error", error => {
    console.error(`${tag()} [${clock()}s] Vobiz WS ERROR:`, error.message);
  });
});

openDatabase(DB_PATH)
  .then(opened => {
    database = opened;
    store = createStore(opened);
    server.listen(PORT, () => {
      console.log(`Mee Aarogyam helpline listening on port ${PORT}`);
      console.log(`Voice: POST ${PUBLIC_BASE_URL || `http://localhost:${PORT}`}/voice`);
      console.log(`Hangup: POST ${PUBLIC_BASE_URL || `http://localhost:${PORT}`}/hangup`);
    });
  })
  .catch(error => {
    console.error("Database startup failed:", error);
    process.exitCode = 1;
  });

module.exports = { app, server, resample24to16 };
