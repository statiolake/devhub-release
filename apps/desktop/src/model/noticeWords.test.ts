/**
 * The content rule of a transcript notice, guarded: every sentence an
 * adapter can say is this table's, in Japanese, with no program word, code
 * or JSON of DevHub's own in it; and the adapters say nothing else.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOTICE_WORDS, noticeDetail, type NoticeWords } from "./noticeWords.js";

/** Stands for an argument: content, which is not the sentence's own text. */
const ARGUMENT = "【内容】";

/** The names a sentence may say in Latin letters: products and DevHub's own features. */
const NAMES = ["DevHub", "API", "Compact"];

/** What the provider said, as a kind that carries it is given it. */
const PROVIDER =
  "You've hit your usage limit. Try again at 3:00 PM.\n(code 429)";

describe("the sentences of a transcript notice", () => {
  it.each(Object.entries(NOTICE_WORDS))(
    "%s is a Japanese sentence with no program text; the provider's words, where it carries them, are quoted unaltered and apart",
    (_, make) => {
      const said = (make as (...content: string[]) => NoticeWords)(
        ...Array.from({ length: make.length }, () => ARGUMENT),
      );
      let own = said.text.replaceAll(ARGUMENT, "");
      for (const name of NAMES) own = own.replaceAll(name, "");
      expect(own).not.toMatch(/[A-Za-z0-9_`"'{}[\]<>$\\/=]/u);
      expect(said.text).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/u);
      // A kind either carries the provider's words or it does not: one that
      // does takes them last, and quotes exactly them, outside its sentence.
      if (said.quoted === undefined) return;
      const carried = (make as (...content: string[]) => NoticeWords)(
        ...Array.from({ length: make.length - 1 }, () => ARGUMENT),
        PROVIDER,
      );
      expect(carried.quoted).toBe(PROVIDER);
      expect(carried.text).not.toContain("usage limit");
    },
  );

  it("the kinds that carry the provider's words are the ones the person acts on, and no other", () => {
    const carrying = Object.entries(NOTICE_WORDS)
      .filter(
        ([, make]) =>
          (make as (...content: string[]) => NoticeWords)(
            ...Array.from({ length: make.length }, () => ARGUMENT),
          ).quoted !== undefined,
      )
      .map(([name]) => name)
      .sort();
    expect(carrying).toEqual(
      [
        "accountUnread",
        "agentError",
        "agentRetrying",
        "agentSaidWhy",
        "agentWarning",
        "apiRefused",
        "approvalAborted",
        "approvalApproved",
        "approvalDenied",
        "approvalTimedOut",
        "approvalTurnStopped",
        "compactFailed",
        "denied",
        "goalRefused",
        "hookFailed",
        "interruptRefused",
        "messageRefused",
        "modelsUnlisted",
        "operationRefused",
        "pluginInstallFailed",
        "signedOut",
        "skillsUnlisted",
        "subagentStopRefused",
        "threadNotContinued",
        "toolDenied",
        "turnNotStarted",
        "undoRefused",
      ].sort(),
    );
    // With nothing said, nothing is quoted.
    expect(NOTICE_WORDS.apiRefused("  ").quoted).toBeUndefined();
  });

  it("an adapter says only the table's sentences (its notice takes no other text)", () => {
    for (const adapter of ["claude", "codex", "acp"]) {
      const source = readFileSync(
        join(
          import.meta.dirname,
          "../main/agent/conversation",
          adapter,
          "adapter.ts",
        ),
        "utf8",
      );
      // The one place an entry is made takes the table's type.
      expect(source, adapter).toMatch(/words: NoticeWords/u);
      expect(source, adapter).not.toMatch(
        /kind: "notice",[^}]*\btext: (?!words\b)/u,
      );
      expect(source, adapter).not.toMatch(/as NoticeWords/u);
    }
  });
});

describe("a notice's detail", () => {
  it("is what the program said and the event, as text to copy; nothing when there is neither", () => {
    expect(noticeDetail(undefined)).toBeUndefined();
    expect(noticeDetail("it failed", { code: 7 })).toBe(
      'it failed\n\n{\n  "code": 7\n}',
    );
    expect(noticeDetail(undefined, "a line")).toBe("a line");
  });
});
