/**
 * The main leader's conversation without the delivery leaders' reports
 * (statiolake/project-items#130, `model/forkReports.ts`): a report is told by
 * the origin DevHub wrote it with, a bare 「了解」 to it goes with it, and
 * anything more — a reply that says more, the person's own words — stays.
 */

import { describe, expect, it } from "vitest";
import {
  applyEvents,
  EMPTY_TRANSCRIPT,
  entryId,
  type AssistantBlock,
  type ConversationEvent,
  type Transcript,
  type TranscriptEntry,
  type UserOrigin,
  SENT_ORIGINS,
} from "./conversation.js";
import {
  INJECTED_TEXTS,
  injected,
  type InjectedTextName,
} from "./injectedTexts.js";
import { relatedMessage } from "../main/orchestrator/events.js";
import {
  BARE_ACKS,
  HIDDEN_BY_BAND,
  isReportOrigin,
  foldForkReports,
  isBareAck,
  isForkReport,
  withoutForkReports,
} from "./forkReports.js";

function user(id: string, text: string, origin: UserOrigin): TranscriptEntry {
  return {
    kind: "user",
    id: entryId(id),
    parent: null,
    text,
    images: [],
    origin,
    rewindable: true,
  };
}

function assistant(
  id: string,
  blocks: readonly AssistantBlock[] | string,
  { streaming = false }: { streaming?: boolean } = {},
): TranscriptEntry {
  return {
    kind: "assistant",
    id: entryId(id),
    parent: null,
    blocks:
      typeof blocks === "string"
        ? [{ kind: "text", markdown: blocks }]
        : blocks,
    streaming,
  };
}

function tool(id: string, title: string): TranscriptEntry {
  return {
    kind: "tool",
    id: entryId(id),
    parent: null,
    tool: title.split(":", 1)[0]!,
    title,
    input: {},
    status: "succeeded",
    output: undefined,
    spawns: undefined,
    background: undefined,
    outsideSandbox: false,
    plan: undefined,
    change: undefined,
    asked: undefined,
    denial: undefined,
  };
}

function turnEnd(
  id: string,
  outcome: "completed" | "interrupted" | "failed" = "completed",
): TranscriptEntry {
  return {
    kind: "turn-end",
    id: entryId(id),
    outcome,
    detail: undefined,
    usage: undefined,
    durationMs: undefined,
    limit: undefined,
    answers: [],
  };
}

function put(entry: TranscriptEntry): ConversationEvent {
  return { type: "entry", entry };
}

/** Folded as main and the page fold, so no fixture is one the fold refuses. */
function transcriptOf(events: readonly ConversationEvent[]): Transcript {
  return applyEvents(EMPTY_TRANSCRIPT, [
    { type: "state", state: { phase: "ready", turn: "none" } },
    ...events,
  ]);
}

const REPORT =
  "[リーダー] DevHub が配信ごとのリーダーで処理した結果の要約です (処理済み: 憲章 4)。問題がなければ「了解」とだけ返す。\n[リーダー] !12: 担当に渡した";

function ids(entries: readonly TranscriptEntry[]): string[] {
  return entries.map((entry) => entry.id);
}

describe("a bare acknowledgement", () => {
  it.each([
    "了解",
    "了解。",
    "了解です",
    "了解です。",
    "了解しました",
    "了解しました！",
    "承知しました。",
    "OK",
    "ok.",
    "  了解\n",
  ])("is %j", (text) => {
    expect(isBareAck(text)).toBe(true);
  });

  it.each([
    "了解。!12 は %3 に回す",
    "了解。リーダーへ: の件は task deps set で直した",
    "了解、ただし !4 は誤り",
    "了解?",
    "",
    "わかった",
    "OK だが !3 を見直す",
  ])("is not %j", (text) => {
    expect(isBareAck(text)).toBe(false);
  });

  it("is a small closed set, in one place", () => {
    expect(BARE_ACKS).toContain("了解");
    expect(BARE_ACKS.length).toBeLessThan(10);
  });
});

describe("a report", () => {
  it("is the message DevHub wrote as the leaders' summaries, by its origin", () => {
    expect(isForkReport(user("r", REPORT, "fork-summary"))).toBe(true);
  });

  it("is not the same words written by anyone else", () => {
    // Its words alone tell nothing: the person pasting them, or the
    // person's words DevHub carries, are shown.
    expect(isForkReport(user("p", REPORT, "person"))).toBe(false);
    expect(isForkReport(user("w", REPORT, "person-words"))).toBe(false);
    expect(isForkReport(user("c", REPORT, "command"))).toBe(false);
  });
});

describe("what DevHub writes on its own account (#187)", () => {
  // The words of every message DevHub's loop writes: each injected text
  // (the group chat's included) and the hand-built ones, such as the
  // follow-up to an answer that escaped the band.
  const texts: readonly (readonly [string, string])[] = [
    ...Object.keys(INJECTED_TEXTS).map(
      (name) => [name, injected(name as InjectedTextName)] as const,
    ),
    [
      "relatedMessage",
      relatedMessage(3, [{ id: 7, taskId: 2, title: "リリース日" }]),
    ],
  ];

  it("classifies every origin there is, in one table", () => {
    for (const origin of [...SENT_ORIGINS, "other" as const])
      expect(typeof HIDDEN_BY_BAND[origin], origin).toBe("boolean");
  });

  it("hides every DevHub origin: its events, reports, requests, resumes and compacts", () => {
    for (const origin of [
      "event",
      "fork-summary",
      "orchestrator",
      "after-limit",
      "auto-compact",
    ] as const)
      expect(isReportOrigin(origin), origin).toBe(true);
  });

  it("keeps the person's words and what someone asked for", () => {
    for (const origin of [
      "person",
      "person-words",
      "injection",
      "command",
      "review",
      "extension",
      "browser-comments",
      "group",
      "other",
    ] as const)
      expect(isReportOrigin(origin), origin).toBe(false);
  });

  for (const [name, text] of texts)
    it(`hides ${name} as DevHub's loop writes it, and never by its words`, () => {
      // DevHub's loop writes its texts as `event` unless it says otherwise.
      const entries = transcriptOf([
        put(user("p1", "今日は？", "person")),
        put(assistant("a1", "進めます。")),
        put(turnEnd("t1")),
        put(user("d1", text, "event")),
        put(assistant("a2", "了解")),
        put(turnEnd("t2")),
        put(user("p2", text, "person")),
      ]).entries;
      expect([...foldForkReports(entries).hidden].sort()).toEqual(
        ["d1", "a2", "t2"].sort(),
      );
    });

  it("hides the follow-up 「!x への回答の続き」 written while the turn runs, as sending", () => {
    const folding = foldForkReports(
      [],
      [
        {
          id: "s1",
          text: relatedMessage(3, [{ id: 7, taskId: 2, title: "t" }]),
          images: [],
          origin: "event",
        },
      ],
    );
    expect([...folding.hiddenSends]).toEqual(["s1"]);
  });
});

describe("what is left out", () => {
  const entries = transcriptOf([
    // The person talks with the main leader.
    put(user("p1", "今日の優先度は？", "person")),
    put(assistant("a1", "%3 を先に進めます。")),
    put(turnEnd("t1")),
    // A report, answered 「了解」 alone.
    put(user("r1", REPORT, "fork-summary")),
    put(
      assistant("a2", [
        { kind: "thinking", text: "処理済みの記録。" },
        { kind: "text", markdown: "了解" },
      ]),
    ),
    put(turnEnd("t2")),
    // A report answered with more: the reply stays.
    put(user("r2", REPORT, "fork-summary")),
    put(assistant("a3", "了解。!12 は誤りなので %4 に指示し直す。")),
    put(turnEnd("t3")),
    // A report answered 「了解」 after a call: the reply stays.
    put(user("r3", REPORT, "fork-summary")),
    put(tool("c1", "Bash: devhub --tell status")),
    put(assistant("a4", "了解")),
    put(turnEnd("t4")),
    // The person's own 「了解」 is theirs: never hidden.
    put(user("p2", "了解", "person")),
    put(assistant("a5", "了解です")),
    put(turnEnd("t5")),
    // A report whose turn did not complete: its reply stays.
    put(user("r4", REPORT, "fork-summary")),
    put(assistant("a6", "了解")),
    put(turnEnd("t6", "interrupted")),
  ]).entries;

  it("hides reports and bare 「了解」 to them, and the ends of turns of nothing else", () => {
    const folding = foldForkReports(entries);
    expect([...folding.hidden].sort()).toEqual(
      ["r1", "a2", "t2", "r2", "r3", "r4"].sort(),
    );
    expect(folding.reports).toBe(4);
    expect(folding.acks).toBe(1);
  });

  it("never hides the person's words, nor a reply that says more", () => {
    const { hidden } = foldForkReports(entries);
    for (const kept of ["p1", "a1", "p2", "a5", "a3", "a4", "c1", "a6"])
      expect(hidden.has(kept as never), kept).toBe(false);
  });

  it("is display only: the transcript drawn without them, the transcript itself whole", () => {
    const transcript = transcriptOf(
      entries.map((entry: TranscriptEntry) => put(entry)),
    );
    const folding = foldForkReports(transcript.entries);
    const shown = withoutForkReports(transcript, folding);
    expect(ids(shown.entries)).toEqual([
      "p1",
      "a1",
      "t1",
      "a3",
      "t3",
      "c1",
      "a4",
      "t4",
      "p2",
      "a5",
      "t5",
      "a6",
      "t6",
    ]);
    expect(transcript.entries).toHaveLength(entries.length);
  });

  it("leaves a reply still streaming, and nothing to hide is the transcript itself", () => {
    const streaming = transcriptOf([
      put(user("r1", REPORT, "fork-summary")),
      put(assistant("a1", "了解", { streaming: true })),
    ]);
    const folding = foldForkReports(streaming.entries);
    expect([...folding.hidden]).toEqual(["r1"]);
    const plain = transcriptOf([put(user("p", "hi", "person"))]);
    expect(withoutForkReports(plain, foldForkReports(plain.entries))).toBe(
      plain,
    );
  });
});
