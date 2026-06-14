const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const initSqlJs = require("sql.js");

async function openDatabase(filename) {
  const SQL = await initSqlJs({
    locateFile: file => require.resolve(`sql.js/dist/${file}`)
  });
  const memoryOnly = filename === ":memory:";
  if (!memoryOnly) fs.mkdirSync(path.dirname(filename), { recursive: true });
  const existing = !memoryOnly && fs.existsSync(filename) ? fs.readFileSync(filename) : undefined;
  const db = existing ? new SQL.Database(existing) : new SQL.Database();

  db.run(`
    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      call_sid TEXT,
      caller_number TEXT,
      patient_name TEXT NOT NULL,
      callback_number TEXT NOT NULL,
      area TEXT NOT NULL,
      preferred_time TEXT NOT NULL,
      language TEXT NOT NULL,
      urgency TEXT NOT NULL,
      red_flags TEXT NOT NULL,
      symptoms_summary TEXT NOT NULL,
      whatsapp_notified INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending'
    );
    CREATE TABLE IF NOT EXISTS call_transcripts (
      id TEXT PRIMARY KEY,
      call_sid TEXT NOT NULL UNIQUE,
      appointment_id TEXT,
      caller_number TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      duration_seconds INTEGER,
      language_detected TEXT,
      transcript TEXT NOT NULL DEFAULT '[]',
      outcome TEXT NOT NULL DEFAULT 'in_progress'
    );
  `);

  const persist = () => {
    if (memoryOnly) return;
    const temp = `${filename}.tmp`;
    fs.writeFileSync(temp, Buffer.from(db.export()));
    fs.renameSync(temp, filename);
  };
  persist();
  return { db, persist, close: () => db.close() };
}

function createStore(database) {
  const { db, persist } = database;
  const run = (sql, params = []) => {
    db.run(sql, params);
    persist();
  };

  return {
    startCall(callSid, callerNumber) {
      run(`INSERT OR IGNORE INTO call_transcripts
        (id, call_sid, caller_number, started_at) VALUES (?, ?, ?, ?)`,
        [crypto.randomUUID(), callSid, callerNumber || "", new Date().toISOString()]);
    },
    saveTranscript(callSid, transcript, language) {
      run(`UPDATE call_transcripts SET transcript = ?, language_detected = COALESCE(?, language_detected) WHERE call_sid = ?`,
        [JSON.stringify(transcript), language || null, callSid]);
    },
    finishCall(callSid, startedAt, appointmentId, outcome = "no_booking") {
      const endedAt = new Date();
      run(`UPDATE call_transcripts SET ended_at = ?, duration_seconds = ?, appointment_id = COALESCE(?, appointment_id), outcome = ? WHERE call_sid = ?`,
        [endedAt.toISOString(), Math.max(0, Math.round((endedAt - startedAt) / 1000)), appointmentId || null, outcome, callSid]);
    },
    createAppointment(input) {
      const appointment = {
        id: `MA-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
        created_at: new Date().toISOString(),
        call_sid: input.call_sid || "",
        caller_number: input.caller_number || "",
        patient_name: input.patient_name,
        callback_number: input.callback_number || input.caller_number || "",
        area: input.area,
        preferred_time: input.preferred_time,
        language: input.language || "en-IN",
        urgency: input.urgency,
        red_flags: JSON.stringify(input.flags || []),
        symptoms_summary: input.symptoms_summary
      };
      run(`INSERT INTO appointments
        (id, created_at, call_sid, caller_number, patient_name, callback_number, area, preferred_time, language, urgency, red_flags, symptoms_summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, Object.values(appointment));
      return appointment;
    }
  };
}

module.exports = { openDatabase, createStore };
