import { anEscalationId, aTaskId } from "./ids.testKit.js";
import { entryId } from "./conversation.js";
import { sessionId } from "./ids.js";
import { describe, expect, it } from "vitest";
import { cameBack, draftKey, keyedDraft, type DraftFor } from "./draft.js";

describe("words that come back to a field", () => {
  it("go ahead of what was typed since, the caret where it was in that", () => {
    const back = cameBack("送れなかった文", "続き", 1);
    expect(back.text).toBe("送れなかった文\n\n続き");
    expect(back.text.slice(back.caret)).toBe("き");
  });

  it("stand alone in a field with nothing typed, the caret at their end", () => {
    expect(cameBack("文", "", 0)).toEqual({ text: "文", caret: 1 });
  });
});

describe("what the drafts' file names a draft by", () => {
  it.each<[DraftFor, string]>([
    [
      {
        kind: "closed",
        cli: "claude",
        session: sessionId("s-1"),
        part: { kind: "subagent", call: entryId("c1") },
      },
      '{"kind":"closed","cli":"claude","session":"s-1","part":"{\\"kind\\":\\"subagent\\",\\"call\\":\\"c1\\"}"}',
    ],
    [
      {
        kind: "escalation",
        escalationId: anEscalationId(3),
        taskId: aTaskId(7),
      },
      `{"kind":"escalation","escalationId":"${anEscalationId(3)}","taskId":"${aTaskId(7)}"}`,
    ],
    [{ kind: "newRequest" }, '{"kind":"newRequest"}'],
  ])("%o is one text, which reads as it", (of, key) => {
    expect(draftKey(of)).toBe(key);
    expect(keyedDraft(key)).toEqual(of);
  });

  it("is no other text", () => {
    for (const key of [
      "words",
      '{"kind":"gone"}',
      '{"kind":"closed","cli":"claude","session":"s-1","part":"{\\"kind\\":\\"newRequest\\"}"}',
    ])
      expect(keyedDraft(key), key).toBeUndefined();
  });
});
