/** What is read off a conversation of its Agent. */

import { sessionId, type SessionId } from "./ids.js";
import { describe, it, expect } from "vitest";
import {
  askHeading,
  conversationStatus,
  isMaintenanceTurn,
  lastEnd,
  conversationActivity,
  modelContext,
  stoppedAt,
  limitStop,
  limitResetAt,
  declineQuestions,
  permissionAsk,
} from "./conversationReadings.js";
import {
  fold,
  READY,
  user,
  RUNNING,
  tool,
  permission,
  turnEnd,
  running,
  shell,
  assistant,
  aSendingMessage,
  aPendingMessage,
  aCommandEntry,
  aCompactionEntry,
  aNoticeEntry,
  aPendingRequest,
} from "./conversation.testKit.js";
import { applyEvent, applyEvents } from "./transcriptFold.js";
import {
  requestId,
  pendingId,
  type ConversationEvent,
  entryId,
  EMPTY_TRANSCRIPT,
  type PendingRequest,
} from "./conversation.js";
import { creditRefusal, usageLimitSaid } from "./providerWords.js";
import { usedUpReset } from "./usage.js";

describe("the turn lifecycle, read as a status", () => {
  it("is unknown while connecting, idle when ready, working in a turn", () => {
    expect(conversationStatus(fold())).toBe("unknown");
    expect(conversationStatus(fold(READY))).toBe("idle");
    expect(conversationStatus(fold(READY, user("u1", "go"), RUNNING))).toBe(
      "working",
    );
  });

  it("is waiting while a request is pending, even mid-turn", () => {
    const waiting = fold(READY, RUNNING, tool("t1"), {
      type: "request-opened",
      request: permission("p1", "t1"),
    });
    expect(conversationStatus(waiting)).toBe("waiting");
    const resumed = applyEvent(waiting, {
      type: "request-closed",
      request: requestId("p1"),
    });
    expect(conversationStatus(resumed)).toBe("working");
  });

  // Working is the turn's alone: the adapter runs a turn from the write of
  // a message until the CLI ends the turn that answers it, so what is drawn
  // as sending says nothing of it. DevHub's own hold on the person's words
  // (a message open to change, or whose write failed) waits on the person:
  // stopping the CLI — a stop, a continue — would lose it, so it is not idle.
  it("is working only while a turn runs, whatever is drawn as sending, and waiting while a message is held at the prompt", () => {
    const sending = fold(READY, {
      type: "sending",
      sending: [aSendingMessage({ id: "s1", text: "go", origin: "person" })],
    });
    expect(conversationStatus(sending)).toBe("idle");
    expect(conversationStatus(applyEvent(sending, RUNNING))).toBe("working");
    const held = fold(READY, {
      type: "pending",
      pending: [
        aPendingMessage({
          id: pendingId("held:1"),
          text: "and then this",
          state: { kind: "open", by: "window", from: { kind: "waiting" } },
        }),
      ],
    });
    expect(conversationStatus(held)).toBe("waiting");
    expect(
      conversationStatus(applyEvent(held, { type: "pending", pending: [] })),
    ).toBe("idle");
  });

  it("is working while the message that starts the next turn is on its way, and upkeep when that message only compacts", () => {
    const going = (text: string) =>
      fold(READY, {
        type: "pending",
        pending: [
          aPendingMessage({
            id: pendingId("held:1"),
            text,
            state: { kind: "going", writing: false, from: { kind: "waiting" } },
          }),
        ],
      });
    expect(conversationStatus(going("do it"))).toBe("working");
    expect(isMaintenanceTurn(going("do it"))).toBe(false);
    expect(isMaintenanceTurn(going("/compact"))).toBe(true);
  });

  // A compaction is part of the turn that runs it: shown while the turn
  // runs, and gone with the turn however the turn ends.
  it("is compacting only while a turn runs, and not after the turn ends or the CLI starts again", () => {
    const COMPACTING: ConversationEvent = {
      type: "compacting",
      compacting: true,
    };
    const compacting = fold(READY, RUNNING, COMPACTING);
    expect(compacting.compacting).toBe(true);
    expect(conversationStatus(compacting)).toBe("working");
    expect(applyEvent(compacting, READY).compacting).toBe(false);
    expect(applyEvent(compacting, { type: "restarted" }).compacting).toBe(
      false,
    );
    expect(() => fold(READY, COMPACTING)).toThrow(
      "a compaction started while no turn is running",
    );
  });

  it("says what the CLI was asked and has not done, until that CLI is gone", () => {
    const asked = fold(READY, RUNNING, {
      type: "asked",
      asked: [{ control: "stop" }],
    });
    expect(asked.asked).toEqual([{ control: "stop" }]);
    expect(applyEvent(asked, READY).asked).toEqual([{ control: "stop" }]);
    expect(applyEvent(asked, { type: "asked", asked: [] }).asked).toEqual([]);
    expect(applyEvent(asked, { type: "restarted" }).asked).toEqual([]);
    expect(
      applyEvent(asked, {
        type: "state",
        state: { phase: "broken", failure: { code: "refused", detail: "x" } },
      }).asked,
    ).toEqual([]);
  });

  it("is idle after a completed turn and an interrupted one", () => {
    expect(
      conversationStatus(
        fold(READY, RUNNING, turnEnd("e1", "completed"), READY),
      ),
    ).toBe("idle");
    expect(
      conversationStatus(
        fold(READY, RUNNING, turnEnd("e1", "interrupted"), READY),
      ),
    ).toBe("idle");
  });

  it("stays error after a failed turn until the next turn starts", () => {
    const failed = fold(READY, RUNNING, turnEnd("e1", "failed"), READY);
    expect(lastEnd(failed)?.outcome === "failed").toBe(true);
    expect(conversationStatus(failed)).toBe("error");

    const next = applyEvent(failed, RUNNING);
    expect(conversationStatus(next)).toBe("working");

    const recovered = applyEvents(next, [turnEnd("e2", "completed"), READY]);
    expect(lastEnd(recovered)?.outcome === "failed").toBe(false);
    expect(conversationStatus(recovered)).toBe("idle");
  });

  it("is not ended by a turn-end entry alone: the state says when the turn ends", () => {
    const ended = fold(READY, RUNNING, turnEnd("e1", "completed"));
    expect(ended.state).toEqual({ phase: "ready", turn: "running" });
    expect(conversationStatus(ended)).toBe("working");
  });

  it("is error once broken, and the transcript up to there stays readable", () => {
    const broken = fold(READY, user("u1", "go"), RUNNING, {
      type: "state",
      state: {
        phase: "broken",
        failure: {
          code: "protocol_mismatch",
          detail: "assistant.message.content: expected an array",
        },
      },
    });
    expect(conversationStatus(broken)).toBe("error");
    expect(broken.state).toMatchObject({
      phase: "broken",
      failure: { code: "protocol_mismatch" },
    });
    expect(broken.entries.map((each) => each.id)).toEqual(["u1"]);
  });
});

describe("an Agent whose turn is over with tasks working in the background", () => {
  it("is background, neither idle nor working, and idle again once they end", () => {
    const after = fold(
      READY,
      RUNNING,
      tool("t1"),
      turnEnd("e1", "completed"),
      READY,
      running(shell("b1", "t1")),
    );
    expect(conversationStatus(after)).toBe("background");
    expect(conversationStatus(applyEvent(after, running()))).toBe("idle");
  });

  it("is working while a turn runs, and waiting on a question or a held message, whatever runs beside it", () => {
    const beside = fold(READY, tool("t1"), running(shell("b1", "t1")));
    expect(conversationStatus(applyEvent(beside, RUNNING))).toBe("working");
    expect(
      conversationStatus(
        applyEvent(beside, {
          type: "request-opened",
          request: permission("p1", "t1"),
        }),
      ),
    ).toBe("waiting");
    expect(
      conversationStatus(
        applyEvent(beside, {
          type: "pending",
          pending: [
            aPendingMessage({
              id: pendingId("held:1"),
              text: "and then",
              state: { kind: "open", by: "window", from: { kind: "waiting" } },
            }),
          ],
        }),
      ),
    ).toBe("waiting");
  });

  it("is error after a failed turn, which is the thing to read first", () => {
    const failed = fold(
      READY,
      RUNNING,
      tool("t1"),
      turnEnd("e1", "failed"),
      READY,
      running(shell("b1", "t1")),
    );
    expect(conversationStatus(failed)).toBe("error");
  });

  it("says what works in the background as its activity: the one task, or how many", () => {
    const one = fold(READY, tool("t1"), running(shell("b1", "t1")));
    expect(conversationActivity(one)).toBe("run b1");
    // Only its end is known: never said to run.
    expect(
      conversationActivity(
        applyEvent(one, running({ ...shell("b1", "t1"), ended: true })),
      ),
    ).toBe("終わったが、エージェントは結果をまだ受け取っていない: run b1");
    const two = applyEvent(
      one,
      running(shell("b1", "t1"), shell("b2", undefined)),
    );
    expect(conversationActivity(two)).toBe("バックグラウンドタスク 2 件");
    // Mid-turn the activity is the turn's own.
    expect(
      conversationActivity(
        applyEvents(two, [
          RUNNING,
          tool("t2", { title: { verb: "Edit", target: "x" } }),
        ]),
      ),
    ).toBe("Edit: x");
  });
});

describe("the activity of a turn", () => {
  it("is the latest running tool call's title", () => {
    const busy = fold(
      READY,
      RUNNING,
      tool("t1", { title: { verb: "Bash", target: "npm test" } }),
      tool("t1", {
        title: { verb: "Bash", target: "npm test" },
        status: "succeeded",
      }),
      tool("t2", { tool: "Edit", title: { verb: "Edit", target: "src/x.ts" } }),
    );
    expect(conversationActivity(busy)).toBe("Edit: src/x.ts");
  });

  it("is the in-progress step of the latest plan when no tool is running", () => {
    const planning = fold(
      READY,
      RUNNING,
      assistant(
        "a1",
        [
          {
            kind: "plan",
            steps: [
              { text: "read the code", status: "completed" },
              { text: "fix the fold", status: "in_progress" },
              { text: "run the tests", status: "pending" },
            ],
          },
        ],
        false,
      ),
    );
    expect(conversationActivity(planning)).toBe("fix the fold");
  });

  it("is nothing outside a turn", () => {
    expect(conversationActivity(fold(READY, tool("t1")))).toBeUndefined();
    expect(conversationActivity(fold(tool("t1")))).toBeUndefined();
  });
});

describe("which context a message lands in", () => {
  const compactCommand = (id: string): ConversationEvent => ({
    type: "entry",
    entry: aCommandEntry({ id: entryId(id), line: "/compact" }),
  });
  const compaction = (
    id: string,
    parent: string | null = null,
  ): ConversationEvent => ({
    type: "entry",
    entry: aCompactionEntry({
      id: entryId(id),
      parent: parent === null ? null : entryId(parent),
      preTokens: 1000,
      postTokens: 100,
    }),
  });
  const session = (sessionId: SessionId): ConversationEvent => ({
    type: "session",
    session: { ...EMPTY_TRANSCRIPT.session, sessionId },
  });
  const worked = fold(
    session(sessionId("s1")),
    READY,
    user("u1", "first"),
    RUNNING,
    turnEnd("e1", "completed"),
    READY,
  );

  it("is the session and how many times it was compacted", () => {
    expect(modelContext(worked)).toEqual({
      session: sessionId("s1"),
      compactions: 0,
    });
    const compacted = applyEvents(worked, [
      compactCommand("c1"),
      RUNNING,
      compaction("k1"),
      turnEnd("e2", "completed"),
      READY,
    ]);
    expect(modelContext(compacted)).toEqual({
      session: sessionId("s1"),
      compactions: 1,
    });
    expect(
      modelContext(applyEvents(compacted, [session(sessionId("s2"))])),
    ).toEqual({ session: sessionId("s2"), compactions: 1 });
  });

  it("is already the compacted one while a /compact runs, and stays it once its entry is written", () => {
    const compacting = applyEvents(worked, [compactCommand("c1"), RUNNING]);
    expect(modelContext(compacting)).toEqual({
      session: sessionId("s1"),
      compactions: 1,
    });
    const written = applyEvents(compacting, [compaction("k1")]);
    expect(modelContext(written)).toEqual({
      session: sessionId("s1"),
      compactions: 1,
    });
    expect(
      modelContext(applyEvents(written, [turnEnd("e2", "completed"), READY])),
    ).toEqual({ session: sessionId("s1"), compactions: 1 });
  });

  it("counts the CLI's own compaction inside a turn of work, and not a subagent's", () => {
    const working = applyEvents(worked, [user("u2", "second"), RUNNING]);
    expect(modelContext(working)).toEqual({
      session: sessionId("s1"),
      compactions: 0,
    });
    expect(modelContext(applyEvents(working, [compaction("k1")]))).toEqual({
      session: sessionId("s1"),
      compactions: 1,
    });
    expect(
      modelContext(
        applyEvents(working, [
          tool("task1", { tool: "Task" }),
          compaction("k2", "task1"),
        ]),
      ),
    ).toEqual({ session: sessionId("s1"), compactions: 0 });
  });
});

describe("the CLI started again on its session", () => {
  it("is working for the spinner, and no work for a watcher of work", () => {
    const restarting = fold(READY, user("u1", "first"), {
      type: "state",
      state: { phase: "ready", turn: "rewinding" },
    });
    expect(conversationStatus(restarting)).toBe("working");
    expect(isMaintenanceTurn(restarting)).toBe(true);
    expect(isMaintenanceTurn(fold(READY, user("u1", "first"), RUNNING))).toBe(
      false,
    );
  });
});

describe("a request refused for want of API credit", () => {
  it("is told by the error type and the credit balance words", () => {
    expect(
      creditRefusal(
        "invalid_request",
        "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
      ),
    ).toBe(true);
    expect(
      creditRefusal(
        "invalid_request_error",
        "Credit balance too low · Add funds: …",
      ),
    ).toBe(true);
    expect(creditRefusal("rate_limit", "credit balance")).toBe(false);
    expect(creditRefusal("invalid_request", "prompt is too long")).toBe(false);
  });

  it("stands from the turn it stopped to the next one", () => {
    const refused = [
      READY,
      user("u1", "go"),
      RUNNING,
      turnEnd("t1", "failed", { kind: "credit" }),
      READY,
    ];
    expect(stoppedAt(fold(...refused))).toEqual({
      kind: "credit",
      entry: "t1",
    });
    expect(
      stoppedAt(fold(...refused, user("u2", "again"), RUNNING)),
    ).toBeUndefined();
  });
});

describe("a conversation a usage limit stopped", () => {
  const LIMITED = { kind: "limit" as const, resetsAt: 1_800_000_000_000 };
  const stopped = [
    READY,
    user("u1", "go"),
    RUNNING,
    turnEnd("t1", "failed", LIMITED),
    READY,
  ];

  it("stands stopped at the limit while the turn's end is the last thing in it", () => {
    expect(limitStop(fold(...stopped))).toEqual({
      entry: entryId("t1"),
      resetsAt: LIMITED.resetsAt,
    });
    // A turn that failed for any other reason is not a limit.
    expect(
      limitStop(
        fold(READY, user("u1", "go"), RUNNING, turnEnd("t1", "failed"), READY),
      ),
    ).toBeUndefined();
  });

  it("says when the limit resets: the CLI's reading, else the readout's used-up window, else the words", () => {
    const now = new Date(2026, 11, 6, 2, 0).getTime();
    const at518 = new Date(2026, 11, 6, 5, 18).getTime();
    const words = "You've hit your usage limit. … try again at 5:18 AM.";
    expect(usageLimitSaid(words)).toEqual({
      reset: { kind: "clock", hour: 5, minute: 18 },
    });
    expect(limitResetAt({ resetsAt: undefined, detail: words }, [], now)).toBe(
      at518,
    );
    // Past 5:18 today: tomorrow's.
    expect(
      limitResetAt(
        { resetsAt: undefined, detail: words },
        [],
        new Date(2026, 11, 6, 6, 0).getTime(),
      ),
    ).toBe(new Date(2026, 11, 7, 5, 18).getTime());
    // The readout's used-up window, when it has one, before the words.
    const window = {
      window: "5h",
      durationMinutes: 300,
      usedPercent: 100,
      resetsAt: at518 + 60_000,
    };
    expect(
      limitResetAt({ resetsAt: undefined, detail: words }, [window], now),
    ).toBe(at518 + 60_000);
    // The CLI's own reading first.
    expect(limitResetAt({ resetsAt: 42, detail: words }, [window], now)).toBe(
      42,
    );
    // Claude Code's words.
    expect(usageLimitSaid("Claude AI usage limit reached|1760000000")).toEqual({
      reset: { kind: "at", at: 1_760_000_000_000 },
    });
    expect(usageLimitSaid("5-hour limit reached ∙ resets 3pm")).toEqual({
      reset: { kind: "clock", hour: 15, minute: 0 },
    });
    expect(
      usageLimitSaid("You've hit your limit · resets 5:30am (Asia/Tokyo)"),
    ).toEqual({ reset: { kind: "clock", hour: 5, minute: 30 } });
    expect(
      limitResetAt(
        {
          resetsAt: undefined,
          detail:
            "You've hit your usage limit. Try again in 2 hours 5 minutes.",
        },
        [],
        now,
      ),
    ).toBe(now + 125 * 60_000);
    expect(usageLimitSaid("You've hit your usage limit.")).toEqual({});
    expect(usageLimitSaid("connection reset")).toBeUndefined();
  });

  it("stops standing once anything moves it on", () => {
    const moved: readonly [string, ConversationEvent][] = [
      ["the person's words", user("u2", "again")],
      ["a turn the Agent starts", RUNNING],
      [
        "a restart of its CLI",
        {
          type: "entry",
          entry: aNoticeEntry({ id: entryId("n1") }),
        },
      ],
      [
        "a message written and not taken",
        {
          type: "sending",
          sending: [aSendingMessage({ id: "s1", text: "x", origin: "person" })],
        },
      ],
      [
        "a message DevHub holds",
        {
          type: "pending",
          pending: [
            aPendingMessage({
              id: pendingId("held:1"),
              text: "x",
              state: { kind: "stands", failure: "the host is gone" },
            }),
          ],
        },
      ],
      [
        "another session",
        { type: "session-switched", session: sessionId("other") },
      ],
    ];
    for (const [what, event] of moved)
      expect(limitStop(fold(...stopped, event)), what).toBeUndefined();
  });

  it("is what DevHub will do about it, replaced whole and its own", () => {
    const shown = applyEvent(fold(...stopped), {
      type: "limit-resume",
      resume: { kind: "scheduled", at: 5 },
    });
    expect(shown.limitResume).toEqual({ kind: "scheduled", at: 5 });
    expect(limitStop(shown)).toEqual(limitStop(fold(...stopped)));
    expect(
      applyEvent(shown, { type: "limit-resume", resume: undefined })
        .limitResume,
    ).toBeUndefined();
  });

  it("resets when the used-up window does, the latest of several", () => {
    expect(
      usedUpReset(
        [
          {
            window: "5-hour",
            durationMinutes: 300,
            usedPercent: 100,
            resetsAt: 10,
          },
          {
            window: "7-day",
            durationMinutes: 10080,
            usedPercent: 100,
            resetsAt: 30,
          },
          {
            window: "other",
            durationMinutes: undefined,
            usedPercent: 40,
            resetsAt: 50,
          },
        ],
        undefined,
      ),
    ).toBe(30);
    expect(
      usedUpReset(
        [
          {
            window: "5-hour",
            durationMinutes: 300,
            usedPercent: 99,
            resetsAt: 10,
          },
        ],
        undefined,
      ),
    ).toBeUndefined();
    expect(usedUpReset(undefined, undefined)).toBeUndefined();
    // One that has started again since stops nothing.
    expect(
      usedUpReset(
        [
          {
            window: "5-hour",
            durationMinutes: 300,
            usedPercent: 100,
            resetsAt: 10,
          },
        ],
        10,
      ),
    ).toBeUndefined();
  });
});

describe("what the Agent is doing, from a plan a call set", () => {
  it("is the step under way of the latest plan when no call runs", () => {
    const transcript = applyEvents(EMPTY_TRANSCRIPT, [
      { type: "state", state: { phase: "ready", turn: "running" } },
      tool("t1", {
        status: "succeeded",
        plan: [
          { text: "Read", status: "completed" },
          { text: "Fixing the bug", status: "in_progress" },
        ],
      }),
    ]);
    expect(conversationActivity(transcript)).toBe("Fixing the bug");
  });
});

// An orchestrated member's question declined.
describe("declining a question request with words", () => {
  const question = {
    id: "方式",
    header: "方式",
    text: "どちらで?",
    options: [{ label: "一括", description: "", preview: undefined }],
    multiSelect: false,
    allowsOther: false,
  };
  const request = (choices: PendingRequest["choices"]): PendingRequest =>
    aPendingRequest({
      id: requestId("q1"),
      subject: { kind: "question", questions: [question] },
      choices,
    });

  it("is its CLI's decline carrying the words where it offers one, else the words as each answer", () => {
    expect(
      declineQuestions(
        request([{ id: "deny", label: "拒否", tone: "deny", takesText: true }]),
        "上げてください",
      ),
    ).toEqual({ kind: "choice", choiceId: "deny", text: "上げてください" });
    expect(declineQuestions(request([]), "上げてください")).toEqual({
      kind: "answers",
      values: { 方式: "上げてください" },
    });
    expect(
      declineQuestions(
        {
          ...request([]),
          subject: {
            kind: "tool",
            tool: "Bash",
            title: "ls",
            input: {},
            reason: undefined,
          },
        },
        "x",
      ),
    ).toBeUndefined();
  });
});

describe("a permission prompt brought to the board", () => {
  const asked = (subject: PendingRequest["subject"]) =>
    permissionAsk({
      requests: [aPendingRequest({ id: requestId("r1"), subject })],
    })?.what;

  it("says what it is for and exactly what it does, as the conversation's card does", () => {
    expect(
      asked({
        kind: "command",
        command: "git status --short",
        cwd: undefined,
        heading: "変更を見る",
        notes: [{ text: "サンドボックスの外", warning: true }],
        reason: "許可の一覧にない",
      }),
    ).toBe(
      "変更を見る\n\n```sh\ngit status --short\n```\n\nサンドボックスの外\n\n理由: 許可の一覧にない",
    );
    expect(
      asked({
        kind: "tool",
        tool: "plan",
        title: "計画",
        input: {},
        heading: "この計画で進めますか？",
        target: { text: "# 計画\n\n1. 直す", as: "document" },
        notes: [{ text: "計画のファイル: ", path: "/w/p.md" }],
        reason: undefined,
      }),
    ).toBe(
      "この計画で進めますか？\n\n# 計画\n\n1. 直す\n\n計画のファイル: /w/p.md",
    );
    expect(
      asked({
        kind: "file-change",
        files: [{ path: "a.ts", unifiedDiff: "@@\n-a\n+b" }],
        heading: "ファイルを編集",
        reason: undefined,
      }),
    ).toBe("ファイルを編集\n\n`a.ts`\n\n```diff\n@@\n-a\n+b\n```");
  });

  it("says where a command runs and which files change where no heading says what for", () => {
    expect(
      asked({ kind: "command", command: "ls", cwd: "/w", reason: undefined }),
    ).toBe("コマンド (`/w` で):\n\n```sh\nls\n```");
    expect(
      asked({
        kind: "file-change",
        files: [{ path: "a.ts", unifiedDiff: "@@\n+b" }],
        reason: undefined,
      }),
    ).toBe("ファイルの変更: `a.ts`\n\n```diff\n@@\n+b\n```");
  });

  it("shows the whole input of a call nothing more is known of", () => {
    expect(
      asked({
        kind: "tool",
        tool: "mcp__x__y",
        title: "x · y: call",
        input: { a: "1" },
        reason: undefined,
      }),
    ).toBe(
      'ツール: `mcp__x__y` — x · y: call\n\n```json\n{\n  "a": "1"\n}\n```',
    );
  });
});

describe("askHeading", () => {
  const asked = (header: string) => ({
    questions: [
      {
        id: "q",
        header,
        text: "?",
        options: [],
        multiSelect: false,
        allowsOther: true,
      },
    ],
  });

  it("is the first question's heading", () => {
    expect(askHeading(asked("Auth method"))).toBe("Auth method");
  });

  it("names a question whose CLI sent no heading", () => {
    expect(askHeading(asked(""))).toBe("質問");
  });
});
