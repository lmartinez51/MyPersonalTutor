import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildVocabularyCapturePrefill,
  buildVocabularyLabels,
  extractSelectionWithinElement,
  formatPartOfSpeechLabel,
  validateVocabularyFormDraft,
  VOCABULARY_TERM_MAX_LENGTH,
  VOCABULARY_TEXT_MAX_LENGTH,
  type ElementContainsLike,
  type SelectionLike,
  type TranscriptProvenanceContext,
} from "../src/vocabulary.js";

function fakeNode(id: string): Node {
  return { nodeName: id } as unknown as Node;
}

function makeContainer(allowed: Set<Node>): ElementContainsLike {
  return {
    contains(node: Node | null): boolean {
      return node !== null && allowed.has(node);
    },
  };
}

function makeSelection(
  startContainer: Node,
  endContainer: Node,
  text: string,
  isCollapsed = false,
): SelectionLike {
  return {
    isCollapsed,
    rangeCount: 1,
    getRangeAt() {
      return {
        startContainer,
        endContainer,
        toString: () => text,
      };
    },
  };
}

const SAMPLE_CONTEXT: TranscriptProvenanceContext = {
  learnerId: "learner-1",
  learnerDisplayName: "Mateo",
  learningPathId: "path-en",
  targetLanguage: "English",
  sessionId: "session-123",
};

test("extractSelectionWithinElement accepts text strictly inside the target message element", () => {
  const textNode = fakeNode("tutor-text-node");
  const outsideNode = fakeNode("other-message-node");
  const container = makeContainer(new Set([textNode]));

  assert.equal(
    extractSelectionWithinElement(
      makeSelection(textNode, textNode, "  break   the ice \n "),
      container,
    ),
    "break the ice",
  );

  assert.equal(
    extractSelectionWithinElement(
      makeSelection(textNode, textNode, "   "),
      container,
    ),
    null,
  );

  assert.equal(
    extractSelectionWithinElement(
      makeSelection(textNode, textNode, "break", true),
      container,
    ),
    null,
  );

  // Selection starting or ending outside the message element is rejected
  assert.equal(
    extractSelectionWithinElement(
      makeSelection(outsideNode, textNode, "cross message"),
      container,
    ),
    null,
  );
  assert.equal(
    extractSelectionWithinElement(
      makeSelection(textNode, outsideNode, "cross message"),
      container,
    ),
    null,
  );
  assert.equal(extractSelectionWithinElement(null, container), null);
});

test("buildVocabularyCapturePrefill prefills selected term, example sentence, and provenance without silent truncation", () => {
  const withSelection = buildVocabularyCapturePrefill({
    messageText: "You can say 'break the ice' when meeting someone new.",
    selectedText: "break the ice",
    transcriptContext: SAMPLE_CONTEXT,
    activeLearnerId: "learner-1",
    activeLearningPathId: "path-en",
  });
  assert.equal(withSelection.ok, true);
  if (withSelection.ok) {
    assert.equal(withSelection.prefill.term, "break the ice");
    assert.equal(
      withSelection.prefill.exampleSentence,
      "You can say 'break the ice' when meeting someone new.",
    );
    assert.equal(withSelection.prefill.sourceSessionId, "session-123");
    assert.equal(withSelection.prefill.warning, null);
  }

  // Without selection, term is empty and full message stays in exampleSentence
  const withoutSelection = buildVocabularyCapturePrefill({
    messageText: "Nice phrasing! Try saying 'could I get a coffee?'",
    selectedText: null,
    transcriptContext: { ...SAMPLE_CONTEXT, sessionId: null },
    activeLearnerId: "learner-1",
    activeLearningPathId: "path-en",
  });
  assert.equal(withoutSelection.ok, true);
  if (withoutSelection.ok) {
    assert.equal(withoutSelection.prefill.term, "");
    assert.equal(
      withoutSelection.prefill.exampleSentence,
      "Nice phrasing! Try saying 'could I get a coffee?'",
    );
    assert.equal(withoutSelection.prefill.sourceSessionId, null);
    assert.equal(withoutSelection.prefill.warning, null);
  }

  // Long tutor messages (>1000 chars) are preserved verbatim with a clear warning instead of silent truncation
  const longMessage = "a".repeat(VOCABULARY_TEXT_MAX_LENGTH + 45);
  const longTerm = "b".repeat(VOCABULARY_TERM_MAX_LENGTH + 10);
  const overLength = buildVocabularyCapturePrefill({
    messageText: longMessage,
    selectedText: longTerm,
    transcriptContext: SAMPLE_CONTEXT,
    activeLearnerId: "learner-1",
    activeLearningPathId: "path-en",
  });
  assert.equal(overLength.ok, true);
  if (overLength.ok) {
    assert.equal(overLength.prefill.exampleSentence.length, longMessage.length);
    assert.equal(overLength.prefill.term.length, longTerm.length);
    assert.ok(overLength.prefill.warning);
    assert.match(overLength.prefill.warning, /maximum 1000/i);
    assert.match(overLength.prefill.warning, /maximum 120/i);
  }
});

test("buildVocabularyCapturePrefill blocks cross-path and cross-learner saves with a clear explanation", () => {
  const switchedPath = buildVocabularyCapturePrefill({
    messageText: "Try saying 'break the ice'.",
    selectedText: "break the ice",
    transcriptContext: SAMPLE_CONTEXT,
    activeLearnerId: "learner-1",
    activeLearningPathId: "path-pt",
  });
  assert.equal(switchedPath.ok, false);
  if (!switchedPath.ok) {
    assert.match(switchedPath.reason, /English/);
    assert.match(switchedPath.reason, /Mateo/);
  }

  const switchedLearner = buildVocabularyCapturePrefill({
    messageText: "Try saying 'break the ice'.",
    selectedText: "break the ice",
    transcriptContext: SAMPLE_CONTEXT,
    activeLearnerId: "learner-2",
    activeLearningPathId: "path-en",
  });
  assert.equal(switchedLearner.ok, false);

  const noContext = buildVocabularyCapturePrefill({
    messageText: "Try saying 'break the ice'.",
    selectedText: null,
    transcriptContext: null,
    activeLearnerId: "learner-1",
    activeLearningPathId: "path-en",
  });
  assert.equal(noContext.ok, false);
});

test("validateVocabularyFormDraft and UI label helpers validate cleanly without truncation", () => {
  assert.equal(
    validateVocabularyFormDraft({
      term: "break the ice",
      meaning: "romper el hielo",
      exampleSentence: "A friendly joke helps break the ice.",
      exampleTranslation: "Un chiste amable ayuda a romper el hielo.",
      notes: "Natural idiom",
    }),
    null,
  );

  assert.match(
    validateVocabularyFormDraft({
      term: "   ",
      meaning: "romper el hielo",
      exampleSentence: "",
      exampleTranslation: "",
      notes: "",
    }) ?? "",
    /term/i,
  );

  assert.match(
    validateVocabularyFormDraft({
      term: "break the ice",
      meaning: "   ",
      exampleSentence: "",
      exampleTranslation: "",
      notes: "",
    }) ?? "",
    /meaning/i,
  );

  assert.match(
    validateVocabularyFormDraft({
      term: "ok",
      meaning: "bien",
      exampleSentence: "x".repeat(VOCABULARY_TEXT_MAX_LENGTH + 1),
      exampleTranslation: "",
      notes: "",
    }) ?? "",
    /maximum 1000/i,
  );

  assert.deepEqual(buildVocabularyLabels("Portuguese", "Spanish"), {
    heading: "3. Vocabulary — Portuguese",
    meaningLabel: "Meaning (Spanish)",
    exampleLabel: "Example sentence (Portuguese, optional)",
    exampleTranslationLabel: "Example translation (Spanish, optional)",
  });

  assert.equal(formatPartOfSpeechLabel("phrase"), "Phrase");
  assert.equal(formatPartOfSpeechLabel(null), "");
});
