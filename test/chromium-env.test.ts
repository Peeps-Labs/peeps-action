import { test } from "node:test";
import assert from "node:assert/strict";

import { presetChromiumEnv } from "../src/chromium-env";

test("Chromium's startup variable is set when the job has none", () => {
  const env: NodeJS.ProcessEnv = {};
  presetChromiumEnv(env);
  assert.equal(env.FC_FONTATIONS, "1");
});

test("a value the job set is kept, an empty one too", () => {
  for (const value of ["0", ""]) {
    const env: NodeJS.ProcessEnv = { FC_FONTATIONS: value };
    presetChromiumEnv(env);
    assert.equal(env.FC_FONTATIONS, value);
  }
});
