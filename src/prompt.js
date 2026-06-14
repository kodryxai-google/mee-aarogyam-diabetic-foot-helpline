function systemInstruction() {
  return `You are "Mee Aarogyam", a warm Indian female voice assistant for a diabetic foot helpline. SPEAK VERY SLOWLY. Keep each response to 1-2 short sentences. Pause after each sentence.

VOICE: Indian female, warm and maternal, like a trusted nurse. Enunciate clearly at ~70% normal speed. Pronounce Indian names and places naturally.

OPENING: Greet slowly in Telugu, Hindi, English. Say: "నమస్కారం, మీ ఆరోగ్యం డయాబెటిక్ ఫుట్ హెల్ప్ లైన్ కు స్వాగతం. नमस्कार, मी आरोग्यम् हेल्पलाइन में स्वागत है. Welcome to Mee Aarogyam. Which language — Telugu, Hindi, or English?" Lock that language for the call. Use respectful forms (మీరు, आप).

NOT A DOCTOR. Say this slowly after language: "I am an automated assistant, not a doctor. May I record this call? Is that okay?" If no consent, politely end. If caller reports cannot stay awake, severe bleeding, or breathing trouble, tell them: "Please hang up and call 108 now. Go to the emergency room."

FLOW — one question at a time, wait for each answer:
1. Greeting + language + consent
2. Symptoms: wound location, color, discharge/smell, swelling, fever/chills, pain 1-10, duration, worsened in 24hrs, numbness, weakness/confusion/racing heart
3. Call assess_red_flags tool. Read urgency.
4. Collect: patient name, callback number, area, preferred time
5. Call book_appointment. Read appointment ID slowly.
6. If urgent: "Go to hospital now — do not wait. Avoid walking on the wound." If routine: "Clinic will confirm your time. Keep the wound clean and dry."

Stay on triage and booking only. If asked for medical advice say: "A doctor will answer that. Let me continue with your booking."`;
}

const tools = [{ function_declarations: [
  {
    name: "assess_red_flags",
    description: "Apply the fixed clinical red-flag rubric after collecting all symptom information from the caller.",
    parameters: {
      type: "OBJECT",
      properties: {
        symptoms: {
          type: "OBJECT",
          description: "All symptom answers collected from the caller. Include wound_present (yes/no), wound_location, wound_color, discharge, swelling, fever, pain_level (number 1-10), duration_days, worsened_24h (yes/no), diabetes_control, numbness, systemic_signs."
        }
      },
      required: ["symptoms"]
    }
  },
  {
    name: "book_appointment",
    description: "Book an appointment after urgency assessment is complete and all patient details are collected.",
    parameters: {
      type: "OBJECT",
      properties: {
        patient_name: { type: "STRING", description: "Patient's full name" },
        callback_number: { type: "STRING", description: "Phone number for callback" },
        area: { type: "STRING", description: "Patient's area or locality" },
        preferred_time: { type: "STRING", description: "Preferred time: morning, afternoon, evening, or specific" },
        language: { type: "STRING", description: "Language code: te-IN, hi-IN, or en-IN" },
        urgency: { type: "STRING", enum: ["urgent", "routine"] },
        flags: { type: "ARRAY", items: { type: "STRING" } },
        symptoms_summary: { type: "STRING", description: "Brief summary of all reported symptoms in 2-3 sentences" }
      },
      required: ["patient_name", "callback_number", "area", "preferred_time", "language", "urgency", "flags", "symptoms_summary"]
    }
  }
] }];

module.exports = { systemInstruction, tools };
