const test = require("node:test");
const assert = require("node:assert/strict");
const { assessRedFlags } = require("../src/triage");

test("routine symptoms stay routine", () => {
  assert.deepEqual(assessRedFlags({ color: "pink", pain_level: 3, fever: "no" }), { urgency: "routine", flags: [] });
});

test("one clinical flag makes the call urgent", () => {
  const result = assessRedFlags({ discharge: "yellow pus with a bad smell", pain_level: 2 });
  assert.equal(result.urgency, "urgent");
  assert.ok(result.flags.includes("foul_discharge"));
});

test("pain eight or above is urgent", () => {
  assert.deepEqual(assessRedFlags({ pain_level: 8 }), { urgency: "urgent", flags: ["severe_pain"] });
});
