import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  LearnerLevel,
  LearnerProfile,
  SupportedCorrectionMode,
} from "@mypersonaltutor/shared";
import {
  buildTutorInstructions,
  TUTOR_INSTRUCTIONS_VERSION,
  type ConfiguredLearningPath,
} from "../src/modules/realtime/tutor-instructions.js";

function makeLearner(overrides: Partial<LearnerProfile> = {}): LearnerProfile {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    displayName: "Mateo",
    supportLanguage: "Spanish",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    ...overrides,
  };
}

function makePath(
  overrides: Partial<ConfiguredLearningPath> = {},
): ConfiguredLearningPath {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    learnerId: "11111111-1111-4111-8111-111111111111",
    targetLanguage: "Portuguese",
    cefrLevel: "A2",
    correctionMode: "important-mistakes-only",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    ...overrides,
  };
}

test("TUTOR_INSTRUCTIONS_VERSION is exposed, stable, and included in generated instructions", () => {
  assert.match(TUTOR_INSTRUCTIONS_VERSION, /^\d+\.\d+\.\d+$/);
  const instructions = buildTutorInstructions({
    learner: makeLearner(),
    learningPath: makePath(),
  });
  assert.ok(instructions.includes(`v${TUTOR_INSTRUCTIONS_VERSION}`));
});

test("buildTutorInstructions embeds identity, teaching priorities, hints, and pronunciation limits", () => {
  const instructions = buildTutorInstructions({
    learner: makeLearner({ supportLanguage: "Spanish" }),
    learningPath: makePath({ targetLanguage: "English", cefrLevel: "B1" }),
    scenario: "Ordering coffee and pastries at a cafe",
  });

  assert.match(instructions, /MyPersonalTutor/i);
  assert.match(instructions, /meaningful communication/i);
  assert.match(instructions, /comprehensibility/i);
  assert.match(instructions, /self-correction/i);
  assert.match(instructions, /contextual clue/i);
  assert.match(instructions, /sentence starter/i);
  assert.match(instructions, /model answer/i);
  assert.match(instructions, /phoneme-level/i);
  assert.match(instructions, /clarification|repetition/i);
  assert.match(instructions, /Ordering coffee and pastries at a cafe/);
});

test("buildTutorInstructions incorporates dynamic target/support languages without hardcoding English or regional varieties", () => {
  const ptInstructions = buildTutorInstructions({
    learner: makeLearner({ supportLanguage: "Spanish" }),
    learningPath: makePath({ targetLanguage: "Portuguese" }),
  });

  assert.ok(ptInstructions.includes("Portuguese"));
  assert.ok(ptInstructions.includes("Spanish"));
  assert.equal(ptInstructions.includes("English"), false);
  assert.equal(/\bBrazilian\b|\bEuropean\b/i.test(ptInstructions), false);

  const jaInstructions = buildTutorInstructions({
    learner: makeLearner({ supportLanguage: "French" }),
    learningPath: makePath({ targetLanguage: "Japanese" }),
  });

  assert.ok(jaInstructions.includes("Japanese"));
  assert.ok(jaInstructions.includes("French"));
  assert.equal(jaInstructions.includes("English"), false);
  assert.equal(jaInstructions.includes("Spanish"), false);
});

test("buildTutorInstructions adapts distinctly across all five CEFR levels without silently changing saved level", () => {
  const levels: LearnerLevel[] = ["A1", "A2", "B1", "B2", "C1"];
  const outputs = levels.map((cefrLevel) =>
    buildTutorInstructions({
      learner: makeLearner(),
      learningPath: makePath({ cefrLevel }),
    }),
  );

  assert.equal(new Set(outputs).size, levels.length);
  levels.forEach((level, index) => {
    assert.ok(outputs[index]!.includes(`CEFR ${level}`));
    assert.match(outputs[index]!, /never silently change/i);
  });

  assert.match(outputs[0]!, /short phrases/i);
  assert.match(outputs[1]!, /simple connected sentences/i);
  assert.match(outputs[2]!, /common idioms|opinions/i);
  assert.match(outputs[3]!, /collocations|register/i);
  assert.match(outputs[4]!, /idiomaticity|rhetorical|abstract/i);
});

test("buildTutorInstructions produces distinct policies for all three correction modes", () => {
  const modes: SupportedCorrectionMode[] = [
    "after-every-reply",
    "important-mistakes-only",
    "end-of-session",
  ];
  const outputs = modes.map((correctionMode) =>
    buildTutorInstructions({
      learner: makeLearner(),
      learningPath: makePath({ correctionMode }),
    }),
  );

  assert.equal(new Set(outputs).size, modes.length);

  assert.match(outputs[0]!, /after-every-reply/i);
  assert.match(outputs[0]!, /one or two issues/i);

  assert.match(outputs[1]!, /important-mistakes-only/i);
  assert.match(outputs[1]!, /change meaning/i);

  assert.match(outputs[2]!, /end-of-session/i);
  assert.match(outputs[2]!, /Do not claim.*report/i);
});
