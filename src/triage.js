const FLAG_RULES = [
  [
    "necrotic_tissue",
    /(?:black|dark blue|dead[\s-]?looking|gangrene|turned black|blackened|నల్ల[గా]?[\s-]?పడి|నల్లబడిన|చచ్చిన కణ|గాన్గ్రీన్|मरा[\s-]?हुआ|काला[\s-]?पड़|गला[\s-]?हुआ|गैंग्रीन|काली[\s-]?पपड़ी|सड़ा[\s-]?हुआ मांस)/i
  ],
  [
    "spreading_redness",
    /(?:spread(?:ing)?[\s-]?(?:red|redness)|redness[\s-]?(?:spread|extend)|red streak|streak(?:ing)?[\s-]?(?:up|down)?[\s-]?(\w+\s)?(?:leg|foot|ankle)|ఎరుపు[\s-]?(?:వ్యాపి|పెరిగి|పాకి)|వ్యాపించే[\s-]?ఎరుపు|పట్టెలు[\s-]?కనిపించ|लालि[मा]?[\s-]?(?:फैल|बढ़)|फैल[\s-]?(?:रही|ती)[\s-]?लालि|लाल[\s-]?(?:धारी|रेखा|रंग[\s-]?फैल)|पैर[\s-]?पर[\s-]?लालि[\s-]?फैल)/i
  ],
  [
    "foul_discharge",
    /(?:foul[\s-]?(?:smell|odou?r|discharge)|bad[\s-]?smell|pus|green[\s-]?discharge|yellow[\s-]?discharge|ooz(?:ing)?|weeping[\s-]?wound|wet[\s-]?wound|दुर्गంధ|చీము|చీముపట్టిన|चीर[\s-]?बहना|దుర్వాసన|ద్రవం[\s-]?కారుతోంది|ఈమి|कीड़ा[\s-]?पड़|बदबू|बदबूदार|मवाद|पस[\s-]?निकल|पीला[\s-]?पानी[\s-]?निकल|हरा[\s-]?पानी|गीला[\s-]?घाव|रिस[\s-]?रहा)/i
  ],
  [
    "fever",
    /(?:fever|chills|shivering|(?:very|extremely)[\s-]?unwell|high[\s-]?temperature|feeling[\s-]?hot|cold[\s-]?sweats|జ్వరం|చలి|ఒళ్లు[\s-]?వేడి|వణుకు|జ్వరoచి|बुखार|ठंड[\s-]?(?:लग|से[\s-]?काँप)|कँपकँपी|बदन[\s-]?गरम|तेज़[\s-]?बुखार|तबियत[\s-]?खराब|सर्दी[\s-]?बुखार)/i
  ],
  [
    "rapid_worsening",
    /(?:worse[\s-]?(?:within|in|over|last)?[\s-]?24|rapidly[\s-]?wors|sudden(?:ly)?[\s-]?wors|worse[\s-]?(?:today|yesterday|since[\s-]?(?:morning|evening|last[\s-]?night))|deteriorat|spread[\s-]?quick|fast[\s-]?spread|ఒక్క[\s-]?రోజు(?:లో)?[\s-]?ఎక్కువ|రెండు[\s-]?రోజుల్లో[\s-]?పెరిగి|వేగంగా[\s-]?పెరిగి|హఠాత్తుగా[\s-]?ఎక్కువ|24[\s-]?(?:घंटे|घण्टे)[\s-]?(?:में|से)?[\s-]?(?:बदतर|ज्यादा|बिगड़)|जल्दी[\s-]?बिगड़|अचानक[\s-]?बढ़|तेज़ी[\s-]?से[\s-]?(?:बिगड़|बढ़|फैल)|कल[\s-]?से[\s-]?ज्यादा|रात[\s-]?भर[\s-]?में[\s-]?बदतर)/i
  ],
  [
    "systemic_signs",
    /(?:confus(?:ed|ion)|(?:extreme|severe)[\s-]?weakness|rapid[\s-]?heart(?:[\s-]?beat|[\s-]?rate)|(?:racing|pounding)[\s-]?heart|disorient|dizzy|light[\s-]?head|can(?:'t|not)[\s-]?(?:stand|walk|get[\s-]?up)|గందరగోళం|తీవ్ర[\s-]?బలహీనత|గుండె[\s-]?(?:వేగంగా|దడ|బలంగా[\s-]?కొట్టు)|తల[\s-]?తిరుగుడు|లేవ[\s-]?లేక|नहीं[\s-]?उठ[\s-]?सक|चक्कर|भ्रम|(?:बहुत|बेहद|काफी)[\s-]?(?:कमजोरी|कमज़ोरी)|दिल[\s-]?(?:तेज़[\s-]?धड़क|जोर[\s-]?से[\s-]?धड़क)|घबराहट|बेहोशी[\s-]?जैसा|खड़े[\s-]?नहीं[\s-]?हो[\s-]?पा)/i
  ]
];

const SEVERE_PAIN_PATTERNS = [
  /sudden\s+(severe|intense|extreme)\s+pain\s+.*num[b]?/i,
  /num[b]\s+.*sudden\s+(severe|intense|extreme)\s+pain/i,
  /అకస్మాత్తుగా\s+.*తీవ్రమైన\s+నొప్పి.*తిమ్మిరి/i,
  /తిమ్మిరి.*అకస్మాత్తుగా.*తీవ్రమైన\s+నొప్పి/i,
  /तेज़\s+दर्द\s+.*सुन्न/i,
  /सुन्न\s+.*तेज़\s+दर्द/i,
  /pain\s+(level\s*)?(8|9|10|eight|nine|ten)/i,
  /(?:pain|नोప్పి|నొప్పి|దర్ద్|दर्द)[\s:]*[89][\s,.]|[\s:]*10[\s,.]/i
];

function collectValues(value) {
  if (Array.isArray(value)) return value.flatMap(collectValues);
  if (value && typeof value === "object") return Object.values(value).flatMap(collectValues);
  return [String(value ?? "")];
}

function assessRedFlags(symptoms = {}) {
  const text = collectValues(symptoms).join(" ");

  const flags = FLAG_RULES
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);

  const rawPain = Number(symptoms.pain_level ?? symptoms.painLevel ?? symptoms.pain ?? 0);
  const hasPainValue = rawPain >= 8 && Number.isFinite(rawPain);
  const hasPainText = SEVERE_PAIN_PATTERNS.some(p => p.test(text));

  if (hasPainValue || hasPainText) {
    flags.push("severe_pain");
  }

  const unique = [...new Set(flags)];
  return { urgency: unique.length ? "urgent" : "routine", flags: unique };
}

module.exports = { assessRedFlags };
