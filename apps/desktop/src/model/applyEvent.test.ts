/** The fold: each event, and what of it the fold refuses. */

import { sessionId } from "./ids.js";
import { describe, it, expect } from "vitest";
import {
  fold,
  user,
  assistant,
  tool,
  entry,
  refused,
  delta,
  running,
  RUNNING,
  READY,
  permission,
  shell,
  turnEnd,
  aPendingRequest,
  aQuestion,
  aSlashCommand,
  aSubagentInfo,
  aSendingMessage,
  aNoticeEntry,
  aPendingMessage,
  aUserEntry,
} from "./conversation.testKit.js";
import {
  applyEvent,
  applyEvents,
  TranscriptInvariantError,
} from "./transcriptFold.js";
import {
  type AssistantEntry,
  type ToolEntry,
  entryId,
  requestId,
  type PendingRequest,
  type SessionFacts,
  type ConversationEvent,
  EMPTY_TRANSCRIPT,
  pendingId,
  type UserEntry,
  type TurnEndEntry,
} from "./conversation.js";
import {
  childrenOf,
  conversationStatus,
  rewindTargets,
} from "./conversationReadings.js";
import type { Usage } from "./usage.js";
import { wrong } from "./fake.testKit.js";

describe("entries", () => {
  it("are appended in the order they arrive", () => {
    const transcript = fold(
      user("u1", "fix the tests"),
      assistant("a1", [{ kind: "text", markdown: "On it." }], false),
      tool("t1"),
    );
    expect(transcript.entries.map((each) => each.id)).toEqual([
      "u1",
      "a1",
      "t1",
    ]);
  });

  it("are replaced whole, in place, by an entry with the same id", () => {
    const transcript = fold(
      user("u1", "hello"),
      tool("t1"),
      assistant("a1", [], false),
      tool("t1", {
        status: "succeeded",
        output: [{ kind: "text", text: "/" }],
      }),
    );
    expect(transcript.entries.map((each) => each.id)).toEqual([
      "u1",
      "t1",
      "a1",
    ]);
    expect(entry(transcript, "t1")).toMatchObject({
      status: "succeeded",
      output: [{ kind: "text", text: "/" }],
    });
  });

  it("apply the same entry twice and it is the same transcript as once", () => {
    const once = fold(user("u1", "hello"), tool("t1"));
    const twice = applyEvent(once, tool("t1"));
    expect(twice).toEqual(once);
  });

  it("cannot change their kind", () => {
    const transcript = fold(user("x", "hello"));
    refused(
      transcript,
      assistant("x", [], false),
      /was a user and cannot become a assistant/,
    );
  });

  it("cannot move to another parent", () => {
    const transcript = fold(
      tool("task1", { tool: "Task" }),
      tool("task2", { tool: "Task" }),
      assistant("child", [], false, "task1"),
    );
    refused(
      transcript,
      assistant("child", [], false, "task2"),
      /cannot move from parent task1/,
    );
    refused(
      transcript,
      assistant("child", [], false, null),
      /cannot move from parent task1/,
    );
  });

  it("leave the transcript they were applied to untouched", () => {
    const before = fold(
      user("u1", "hello"),
      assistant("a1", [{ kind: "text", markdown: "" }], true),
    );
    const snapshot = structuredClone(before);
    applyEvent(before, delta("a1", 0, "Hi"));
    applyEvent(before, tool("t1"));
    applyEvent(before, user("u1", "changed"));
    expect(before).toEqual(snapshot);
  });
});

describe("a streaming assistant message", () => {
  const opened = fold(
    user("u1", "explain"),
    assistant(
      "a1",
      [
        { kind: "thinking", text: "" },
        { kind: "text", markdown: "" },
      ],
      true,
    ),
  );

  it("grows by its deltas, block by block", () => {
    const grown = applyEvents(opened, [
      delta("a1", 0, "Let me "),
      delta("a1", 0, "think."),
      delta("a1", 1, "The answer "),
      delta("a1", 1, "is **42**."),
    ]);
    expect(entry(grown, "a1")).toEqual({
      kind: "assistant",
      id: "a1",
      parent: null,
      blocks: [
        { kind: "thinking", text: "Let me think." },
        { kind: "text", markdown: "The answer is **42**." },
      ],
      streaming: true,
    });
  });

  it("is finalized by the complete message replacing it", () => {
    const final = applyEvents(opened, [
      delta("a1", 1, "The ans"),
      assistant(
        "a1",
        [
          { kind: "thinking", text: "Let me think." },
          { kind: "text", markdown: "The answer is 42." },
        ],
        false,
      ),
    ]);
    const finalized = entry(final, "a1") as AssistantEntry;
    expect(finalized.streaming).toBe(false);
    expect(finalized.blocks[1]).toEqual({
      kind: "text",
      markdown: "The answer is 42.",
    });
  });

  it("opens another block by being replaced with one more block", () => {
    const more = applyEvents(opened, [
      delta("a1", 1, "First."),
      assistant(
        "a1",
        [
          { kind: "thinking", text: "" },
          { kind: "text", markdown: "First." },
          { kind: "text", markdown: "" },
        ],
        true,
      ),
      delta("a1", 2, "Second."),
    ]);
    expect((entry(more, "a1") as AssistantEntry).blocks.slice(1)).toEqual([
      { kind: "text", markdown: "First." },
      { kind: "text", markdown: "Second." },
    ]);
  });

  it("takes no delta once finalized", () => {
    const final = applyEvent(
      opened,
      assistant("a1", [{ kind: "text", markdown: "done" }], false),
    );
    refused(final, delta("a1", 0, "late"), /a1, which is no longer streaming/);
  });

  it("refuses a delta for an entry that does not exist", () => {
    refused(
      opened,
      delta("nope", 0, "x"),
      /text delta for nope, which is not an entry/,
    );
  });

  it("refuses a delta for an entry that is not an assistant message", () => {
    const withTool = applyEvent(opened, tool("t1"));
    refused(
      withTool,
      delta("t1", 0, "x"),
      /text delta for t1, which is a tool entry/,
    );
    refused(
      withTool,
      delta("u1", 0, "x"),
      /text delta for u1, which is a user entry/,
    );
  });

  it("refuses a delta for a block the message does not have", () => {
    refused(opened, delta("a1", 2, "x"), /block 2 of a1, which has 2/);
    refused(opened, delta("a1", -1, "x"), /block -1 of a1/);
  });

  it("refuses a text delta into a plan", () => {
    const planned = applyEvent(
      opened,
      assistant(
        "a1",
        [{ kind: "plan", steps: [{ text: "read", status: "pending" }] }],
        true,
      ),
    );
    refused(planned, delta("a1", 0, "x"), /block 0 of a1, which is a plan/);
  });
});

describe("a tool call", () => {
  it("runs, then ends with its output", () => {
    const running = fold(RUNNING, tool("t1"));
    expect(entry(running, "t1")).toMatchObject({
      status: "running",
      output: undefined,
    });

    const done = applyEvent(
      running,
      tool("t1", {
        status: "succeeded",
        output: [
          {
            kind: "command",
            exitCode: 0,
            output: "/w\n",
            stderr: undefined,
            interrupted: false,
          },
        ],
      }),
    );
    expect(entry(done, "t1")).toMatchObject({
      status: "succeeded",
      output: [
        {
          kind: "command",
          exitCode: 0,
          output: "/w\n",
          stderr: undefined,
          interrupted: false,
        },
      ],
    });
  });

  it("can end failed, denied or interrupted", () => {
    for (const status of ["failed", "denied", "interrupted"] as const) {
      const ended = fold(
        tool("t1"),
        tool("t1", {
          status,
          output: [{ kind: "text", text: "no" }],
        }),
      );
      expect((entry(ended, "t1") as ToolEntry).status).toBe(status);
    }
  });

  it("carries the change it makes to files", () => {
    const edited = fold(
      tool("t1", {
        tool: "Edit",
        title: { verb: "Edit", target: "src/x.ts" },
        status: "succeeded",
        change: [{ path: "src/x.ts", unifiedDiff: "@@ -1 +1 @@\n-a\n+b\n" }],
      }),
    );
    expect((entry(edited, "t1") as ToolEntry).change).toEqual([
      { path: "src/x.ts", unifiedDiff: "@@ -1 +1 @@\n-a\n+b\n" },
    ]);
  });
});

describe("subagents", () => {
  const spawns = {
    label: "Explore",
    prompt: "find the reducer",
    model: "haiku",
    state: "running" as const,
    takesMessages: false,
  };

  const nested = fold(
    user("u1", "look around"),
    tool("task1", {
      tool: "Task",
      title: { verb: "Task", target: "Explore" },
      spawns,
    }),
    assistant("c1", [{ kind: "text", markdown: "Searching." }], false, "task1"),
    tool("c1-tool", { title: { verb: "Bash", target: "ls" } }, "task1"),
    tool(
      "task2",
      {
        tool: "Task",
        title: { verb: "Task", target: "deeper" },
        spawns: { ...spawns, label: "deeper" },
      },
      "task1",
    ),
    assistant("g1", [{ kind: "text", markdown: "Deep." }], false, "task2"),
    assistant("a1", [{ kind: "text", markdown: "Found it." }], false),
  );

  it("hang off the call that started them, to any depth", () => {
    expect(childrenOf(nested, null).map((each) => each.id)).toEqual([
      "u1",
      "task1",
      "a1",
    ]);
    expect(childrenOf(nested, entryId("task1")).map((each) => each.id)).toEqual(
      ["c1", "c1-tool", "task2"],
    );
    expect(childrenOf(nested, entryId("task2")).map((each) => each.id)).toEqual(
      ["g1"],
    );
  });

  it("stay in display order in the flat list", () => {
    expect(nested.entries.map((each) => each.id)).toEqual([
      "u1",
      "task1",
      "c1",
      "c1-tool",
      "task2",
      "g1",
      "a1",
    ]);
  });

  it("stream under their parent like any other message", () => {
    const streaming = applyEvents(nested, [
      assistant("g2", [{ kind: "text", markdown: "" }], true, "task2"),
      delta("g2", 0, "more"),
    ]);
    expect(entry(streaming, "g2")).toMatchObject({
      parent: "task2",
      blocks: [{ kind: "text", markdown: "more" }],
    });
  });

  it("report their state on the call that started them", () => {
    const finished = applyEvent(
      nested,
      tool("task1", {
        tool: "Task",
        title: { verb: "Task", target: "Explore" },
        status: "succeeded",
        spawns: { ...spawns, state: "succeeded" },
      }),
    );
    expect((entry(finished, "task1") as ToolEntry).spawns?.state).toBe(
      "succeeded",
    );
    expect(childrenOf(finished, entryId("task1"))).toHaveLength(3);
  });

  it("cannot name a parent that has not arrived", () => {
    refused(
      nested,
      assistant("orphan", [], false, "task9"),
      /parent of orphan task9 is not an entry/,
    );
  });

  it("cannot name a parent that is not a tool call", () => {
    refused(
      nested,
      assistant("odd", [], false, "u1"),
      /parent of odd u1 is a user entry/,
    );
  });

  it("cannot be their own parent", () => {
    refused(
      nested,
      tool("self", {}, "self"),
      /parent of self self is not an entry/,
    );
  });
});

describe("requests", () => {
  const asked = fold(READY, RUNNING, tool("t1"), {
    type: "request-opened",
    request: permission("p1", "t1"),
  });

  it("are pending once opened, about the tool call they name", () => {
    expect(asked.requests).toEqual([permission("p1", "t1")]);
  });

  it("are gone once closed", () => {
    const answered = applyEvent(asked, {
      type: "request-closed",
      request: requestId("p1"),
    });
    expect(answered.requests).toEqual([]);
  });

  it("stay in the order they were opened, and close independently", () => {
    const two = applyEvents(asked, [
      tool("t2"),
      { type: "request-opened", request: permission("p2", "t2") },
      { type: "request-closed", request: requestId("p1") },
    ]);
    expect(two.requests.map((each) => each.id)).toEqual(["p2"]);
  });

  it("need not be about a tool call", () => {
    const question: PendingRequest = aPendingRequest({
      id: requestId("q1"),
      subject: {
        kind: "question",
        questions: [
          aQuestion({
            id: "which",
            header: "Pick",
            text: "Which one?",
            options: [
              { label: "A", description: "the first", preview: undefined },
              { label: "B", description: "the second", preview: undefined },
            ],
            allowsOther: true,
          }),
        ],
      },
    });
    const opened = applyEvent(asked, {
      type: "request-opened",
      request: question,
    });
    expect(opened.requests.map((each) => each.id)).toEqual(["p1", "q1"]);
  });

  it("cannot be about a tool call that does not exist", () => {
    refused(
      asked,
      { type: "request-opened", request: permission("p2", "t9") },
      /subject of request p2 t9 is not an entry/,
    );
  });

  it("cannot be about an entry that is not a tool call", () => {
    const withUser = applyEvent(asked, user("u1", "hi"));
    refused(
      withUser,
      { type: "request-opened", request: permission("p2", "u1") },
      /subject of request p2 u1 is a user entry, not a tool call/,
    );
  });

  it("cannot be opened twice while pending", () => {
    refused(
      asked,
      { type: "request-opened", request: permission("p1", "t1") },
      /p1 is already open/,
    );
  });

  it("can open again under the same id once closed", () => {
    const again = applyEvents(asked, [
      { type: "request-closed", request: requestId("p1") },
      { type: "request-opened", request: permission("p1", "t1") },
    ]);
    expect(again.requests.map((each) => each.id)).toEqual(["p1"]);
  });

  it("cannot be closed if they are not open", () => {
    refused(
      asked,
      { type: "request-closed", request: requestId("p9") },
      /request p9 is not open/,
    );
    const closed = applyEvent(asked, {
      type: "request-closed",
      request: requestId("p1"),
    });
    refused(
      closed,
      { type: "request-closed", request: requestId("p1") },
      /request p1 is not open/,
    );
  });
});

describe("session facts and usage", () => {
  const session: SessionFacts = {
    agentVersion: "2.1.0",
    sessionId: sessionId("00000000-0000-4000-8000-000000000001"),
    cwd: "/home/testuser/project",
    model: { current: "opus", choices: [{ id: "opus", label: "Opus" }] },
    effort: { current: undefined, choices: [] },
    mode: {
      current: "default",
      choices: [{ id: "default", label: "Default" }],
    },
    commands: [
      {
        trigger: "/",
        name: "review",
        description: "Review a PR",
        argumentHint: "<pr>",
        route: "message",
      },
      aSlashCommand({
        trigger: "/",
        name: "model",
        description: "Switch model",
        route: "model",
      }),
    ],
    canRewind: false,
    goals: undefined,
    aside: undefined,
  };

  it("are replaced whole by each session event", () => {
    const first = fold({ type: "session", session });
    expect(first.session).toEqual(session);
    const next: SessionFacts = {
      ...session,
      model: { ...session.model, current: "sonnet" },
    };
    expect(
      applyEvent(first, { type: "session", session: next }).session,
    ).toEqual(next);
  });

  it("apply the same session twice and it is the same as once", () => {
    const once = fold({ type: "session", session });
    expect(applyEvent(once, { type: "session", session })).toEqual(once);
  });

  it("carry usage and cost, replaced whole", () => {
    const usage: Usage = {
      inputTokens: 1000,
      outputTokens: 200,
      cachedInputTokens: 800,
      contextTokens: 1200,
      contextWindow: 200_000,
      costUsd: 0.01,
      rateLimits: [
        {
          window: "5-hour",
          durationMinutes: 300,
          usedPercent: 12,
          resetsAt: 1_800_000_000_000,
        },
      ],
    };
    const counted = fold({ type: "usage", usage });
    expect(counted.usage).toEqual(usage);
    const later: Usage = { ...usage, costUsd: 0.02, rateLimits: undefined };
    expect(applyEvent(counted, { type: "usage", usage: later }).usage).toEqual(
      later,
    );
  });
});

describe("tasks working in the background", () => {
  it("are replaced whole by each report, oldest first", () => {
    const two = fold(
      READY,
      tool("t1"),
      running(shell("b1", "t1"), shell("b2", undefined)),
    );
    expect(two.backgroundTasks.map((task) => task.id)).toEqual(["b1", "b2"]);
    const one = applyEvent(two, running(shell("b2", undefined)));
    expect(one.backgroundTasks.map((task) => task.id)).toEqual(["b2"]);
  });

  it("refuses a task named twice, or started by a call that is not a tool call", () => {
    const transcript = fold(READY, tool("t1"), user("u1", "go"));
    refused(
      transcript,
      running(shell("b1", "t1"), shell("b1", "t1")),
      /listed twice/,
    );
    refused(transcript, running(shell("b1", "t9")), /not an entry/);
    refused(transcript, running(shell("b1", "u1")), /not a tool call/);
  });

  it("refuses a rewind that takes back the call of a task still running, and a session switch while any runs", () => {
    const transcript = fold(
      READY,
      user("u1", "go"),
      tool("t1"),
      running(shell("b1", "t1")),
    );
    refused(
      transcript,
      { type: "rewound", from: entryId("u1") },
      /still running/,
    );
    refused(
      transcript,
      { type: "session-switched", session: sessionId("s2") },
      /background task b1 is running/,
    );
    const ended = applyEvent(transcript, running());
    expect(
      applyEvent(ended, { type: "rewound", from: entryId("u1") }).entries,
    ).toEqual([]);
  });
});

describe("work the turn waits on that can go to the background", () => {
  const waiting = (
    ...calls: [id: string, call: string][]
  ): ConversationEvent => ({
    type: "foreground-tasks",
    tasks: calls.map(([id, call]) => ({ id, call: entryId(call) })),
  });

  it("is replaced whole by each report", () => {
    const one = fold(READY, RUNNING, tool("t1"), waiting(["b1", "t1"]));
    expect(one.foregroundTasks).toEqual([{ id: "b1", call: entryId("t1") }]);
    expect(applyEvent(one, waiting()).foregroundTasks).toEqual([]);
  });

  it("refuses a task named twice, or whose call is not a tool call", () => {
    const transcript = fold(READY, tool("t1"), user("u1", "go"));
    refused(transcript, waiting(["b1", "t1"], ["b1", "t1"]), /listed twice/);
    refused(transcript, waiting(["b1", "t9"]), /not an entry/);
    refused(transcript, waiting(["b1", "u1"]), /not a tool call/);
  });

  it("ends with the CLI that ran it, and with the turns taken back", () => {
    const transcript = fold(
      READY,
      user("u1", "go"),
      RUNNING,
      tool("t1"),
      waiting(["b1", "t1"]),
    );
    expect(
      applyEvent(transcript, { type: "restarted" }).foregroundTasks,
    ).toEqual([]);
    expect(
      applyEvent(transcript, { type: "rewound", from: entryId("u1") })
        .foregroundTasks,
    ).toEqual([]);
  });
});

describe("a CLI restarted on its session", () => {
  it("keeps every entry, and nothing the stopped CLI had going goes on", () => {
    const before = fold(
      READY,
      user("u1", "go"),
      RUNNING,
      assistant("a1", [{ kind: "text", markdown: "Look" }], true),
      tool("t1"),
      tool("t2", {
        status: "succeeded",
        spawns: aSubagentInfo({
          label: "Explore",
          prompt: "look around",
          state: "running",
        }),
      }),
      tool("t3", {
        status: "succeeded",
        background: { state: "running", summary: undefined },
      }),
      tool("t4", { status: "succeeded" }),
      { type: "request-opened", request: permission("p1", "t1") },
      running(shell("b1", "t3")),
      {
        type: "sending",
        sending: [
          aSendingMessage({ id: "sent:2", text: "and", origin: "person" }),
        ],
      },
    );
    // The adapter names what the stopped CLI never took before it says so.
    expect(() => applyEvent(before, { type: "restarted" })).toThrow(
      TranscriptInvariantError,
    );
    const after = applyEvent(
      applyEvent(before, {
        type: "dropped",
        sends: ["sent:2"],
        reason: "cli_gone",
      }),
      { type: "restarted" },
    );
    expect(after.dropped).toEqual([{ send: "sent:2", reason: "cli_gone" }]);
    expect(after.entries.map((entry) => entry.id)).toEqual(
      before.entries.map((entry) => entry.id),
    );
    expect(after.requests).toEqual([]);
    expect(after.backgroundTasks).toEqual([]);
    expect(after.sending).toEqual([]);
    const byId = (id: string) =>
      after.entries.find((entry) => entry.id === entryId(id))!;
    expect(byId("a1")).toMatchObject({ streaming: false });
    expect(byId("t1")).toMatchObject({ status: "interrupted" });
    expect(byId("t2")).toMatchObject({
      status: "succeeded",
      spawns: { state: "unknown" },
    });
    expect(byId("t3")).toMatchObject({
      background: { state: "unknown", summary: undefined },
    });
    expect(byId("t4")).toBe(
      before.entries.find((entry) => entry.id === entryId("t4")),
    );
    // What state the conversation is in is the adapter's to say.
    expect(after.state).toEqual(before.state);
  });
});

describe("what the CLI says that DevHub does not know", () => {
  it("is a warning notice in the transcript, and the conversation carries on", () => {
    const raw = { type: "future_event", payload: { x: 1 } };
    const noticed = fold(READY, RUNNING, user("u1", "go"), {
      type: "entry",
      entry: aNoticeEntry({
        id: entryId("n1"),
        level: "warning",
        text: "DevHub does not know the event future_event",
        detail: JSON.stringify(raw),
      }),
    });
    expect(entry(noticed, "n1")).toMatchObject({
      kind: "notice",
      level: "warning",
      detail: JSON.stringify(raw),
    });
    expect(conversationStatus(noticed)).toBe("working");
    const continued = applyEvent(
      noticed,
      assistant("a1", [{ kind: "text", markdown: "ok" }], false),
    );
    expect(continued.entries.map((each) => each.id)).toEqual([
      "u1",
      "n1",
      "a1",
    ]);
  });

  it("can come from inside a subagent", () => {
    const noticed = fold(tool("task1", { tool: "Task" }), {
      type: "entry",
      entry: aNoticeEntry({
        id: entryId("n1"),
        parent: entryId("task1"),
        level: "warning",
        text: "unknown",
      }),
    });
    expect(
      childrenOf(noticed, entryId("task1")).map((each) => each.id),
    ).toEqual(["n1"]);
  });
});

describe("a rewind", () => {
  const REWINDABLE: ConversationEvent = {
    type: "session",
    session: { ...EMPTY_TRANSCRIPT.session, canRewind: true },
  };
  const REWINDING: ConversationEvent = {
    type: "state",
    state: { phase: "ready", turn: "rewinding" },
  };
  const twoTurns = fold(
    REWINDABLE,
    READY,
    user("u1", "first"),
    RUNNING,
    assistant("a1", [{ kind: "text", markdown: "one" }], false),
    turnEnd("e1", "completed"),
    READY,
    user("u2", "second"),
    RUNNING,
    tool("t1", { status: "succeeded" }),
    assistant("a2", [{ kind: "text", markdown: "two" }], false),
    turnEnd("e2", "completed"),
    READY,
  );

  it("drops the message it names and everything after it, and keeps what came before", () => {
    const rewound = applyEvents(twoTurns, [
      REWINDING,
      { type: "rewound", from: entryId("u2") },
      READY,
    ]);
    expect(rewound.entries.map((each) => each.id)).toEqual(["u1", "a1", "e1"]);
  });

  it("is refused for an entry that is not a top-level user message", () => {
    refused(
      twoTurns,
      { type: "rewound", from: entryId("a2") },
      /a2 is a assistant entry, not a message the person sent/,
    );
    refused(
      twoTurns,
      { type: "rewound", from: entryId("nope") },
      /nope, which is not an entry/,
    );
  });

  it("is refused while a request is open: nothing may answer about what it drops", () => {
    const asking = fold(READY, user("u1", "go"), RUNNING, tool("t1"), {
      type: "request-opened",
      request: permission("p1", "t1"),
    });
    refused(
      asking,
      { type: "rewound", from: entryId("u1") },
      /while request p1 is open/,
    );
  });

  it("reads as working while it is under way", () => {
    expect(conversationStatus(applyEvent(twoTurns, REWINDING))).toBe("working");
  });

  it("can go back to before any of the person's messages, only when the session can rewind and nothing runs, waits or is held", () => {
    expect([...rewindTargets(twoTurns)]).toEqual(["u1", "u2"]);
    expect(
      rewindTargets(
        applyEvent(twoTurns, {
          type: "session",
          session: { ...twoTurns.session, canRewind: false },
        }),
      ).size,
    ).toBe(0);
    expect(rewindTargets(applyEvent(twoTurns, RUNNING)).size).toBe(0);
    expect(rewindTargets(applyEvent(twoTurns, REWINDING)).size).toBe(0);
    expect(
      rewindTargets(
        applyEvent(twoTurns, {
          type: "pending",
          pending: [
            aPendingMessage({
              id: pendingId("held:1"),
              text: "later",
              state: { kind: "waiting" as const },
            }),
          ],
        }),
      ).size,
    ).toBe(0);
  });

  it("does not go back to before an injection, nor a message the CLI cannot cut before", () => {
    const more = applyEvents(twoTurns, [
      {
        type: "entry",
        entry: aUserEntry({
          id: entryId("u3"),
          text: "from a template",
          origin: "injection",
          rewindable: true,
        }),
      },
      {
        type: "entry",
        entry: aUserEntry({
          id: entryId("u4"),
          text: "steered into a turn",
          origin: "person",
          rewindable: false,
        }),
      },
    ]);
    expect([...rewindTargets(more)]).toEqual(["u1", "u2"]);
  });
});

describe("the messages DevHub holds", () => {
  it("are replaced whole by each pending event, and start empty", () => {
    expect(EMPTY_TRANSCRIPT.pending).toEqual([]);
    const held = [
      {
        id: pendingId("held:1"),
        text: "one",
        images: [],
        state: { kind: "waiting" as const },
      },
      {
        id: pendingId("held:2"),
        text: "two",
        images: [],
        state: { kind: "stands" as const, failure: "the host is gone" },
      },
    ];
    const folded = applyEvent(EMPTY_TRANSCRIPT, {
      type: "pending",
      pending: held,
    });
    expect(folded.pending).toEqual(held);
    expect(
      applyEvent(folded, { type: "pending", pending: held.slice(1) }).pending,
    ).toEqual(held.slice(1));
  });
});

describe("an event the fold does not know", () => {
  it("is refused rather than ignored", () => {
    const bogus = wrong<ConversationEvent>({
      type: "entry-deleted",
      entry: "u1",
    });
    refused(fold(), bogus, /unknown conversation event "entry-deleted"/);
  });
});

describe("a replayed journal", () => {
  it("folds to the same transcript as the live events did", () => {
    const events: ConversationEvent[] = [
      {
        type: "session",
        session: { ...EMPTY_TRANSCRIPT.session, sessionId: sessionId("s1") },
      },
      READY,
      user("u1", "run pwd"),
      RUNNING,
      assistant("a1", [{ kind: "text", markdown: "" }], true),
      delta("a1", 0, "Running "),
      delta("a1", 0, "it."),
      assistant("a1", [{ kind: "text", markdown: "Running it." }], false),
      tool("t1"),
      { type: "request-opened", request: permission("p1", "t1") },
      { type: "request-closed", request: requestId("p1") },
      tool("t1", {
        status: "succeeded",
        output: [{ kind: "text", text: "/w" }],
      }),
      turnEnd("e1", "completed"),
      READY,
    ];
    let live = EMPTY_TRANSCRIPT;
    for (const event of events) live = applyEvent(live, event);
    expect(applyEvents(EMPTY_TRANSCRIPT, events)).toEqual(live);
    expect(conversationStatus(live)).toBe("idle");
    expect(live.requests).toEqual([]);
  });
});

describe("entries the CLI took back", () => {
  it("leave the conversation with everything under them and any request about them", () => {
    const transcript = fold(
      READY,
      RUNNING,
      user("u1", "go"),
      assistant("a1", [{ kind: "text", markdown: "refused" }], false),
      tool("t1", { spawns: undefined }),
      assistant("a2", [{ kind: "text", markdown: "inside" }], false, "t1"),
      { type: "request-opened", request: permission("r1", "t1") },
      { type: "retracted", entries: [entryId("a1"), entryId("t1")] },
      assistant("a3", [{ kind: "text", markdown: "answer" }], false),
    );
    expect(transcript.entries.map((each) => each.id)).toEqual(["u1", "a3"]);
    expect(transcript.requests).toEqual([]);
  });
});

describe("the messages written, as the fold keeps them", () => {
  const sending = (...ids: string[]): ConversationEvent => ({
    type: "sending",
    sending: ids.map((id) => ({
      id,
      text: id,
      images: [],
      origin: "person" as const,
    })),
  });
  const taken = (id: string, send: string): ConversationEvent => ({
    type: "entry",
    entry: { ...(user(id, send) as { entry: UserEntry }).entry, send },
  });
  const ended = (id: string, answers: string[]): ConversationEvent => {
    const end = turnEnd(id, "completed") as {
      type: "entry";
      entry: TurnEndEntry;
    };
    return { type: "entry", entry: { ...end.entry, answers } };
  };

  it("refuses a message that leaves sending for nowhere", () => {
    refused(fold(sending("s1")), sending(), /s1 left sending/);
  });

  it("lets one leave sending as an entry, or dropped", () => {
    const entered = fold(sending("s1", "s2"), taken("u1", "s1"), sending("s2"));
    expect(entered.sending.map((each) => each.id)).toEqual(["s2"]);
    const dropped = applyEvent(entered, {
      type: "dropped",
      sends: ["s2"],
      reason: "cli_gone",
    });
    expect(dropped.sending).toEqual([]);
    expect(dropped.dropped).toEqual([{ send: "s2", reason: "cli_gone" }]);
    refused(
      dropped,
      { type: "dropped", sends: ["s2"], reason: "cli_gone" },
      /dropped twice/,
    );
  });

  it("refuses a turn that answers what is no entry, was dropped, or another turn answered", () => {
    const base = fold(sending("s1"), taken("u1", "s1"), sending());
    refused(base, ended("t1", ["s9"]), /s9, which is no entry/);
    const answered = applyEvent(base, ended("t1", ["s1"]));
    refused(answered, ended("t2", ["s1"]), /which turn t1 answered/);
    refused(
      answered,
      { type: "dropped", sends: ["s1"], reason: "cli_gone" },
      /turn t1 answered it/,
    );
    const dropped = applyEvent(base, {
      type: "dropped",
      sends: ["s1"],
      reason: "cli_gone",
    });
    refused(dropped, ended("t1", ["s1"]), /which was dropped/);
  });

  it("refuses an entry that changes which message it is", () => {
    const base = fold(sending("s1"), taken("u1", "s1"), sending());
    refused(
      base,
      {
        type: "entry",
        entry: { ...entry(base, "u1"), send: "s2" } as UserEntry,
      },
      /was message s1/,
    );
  });

  it("drops the messages of the entries a rewind takes away, answered or not", () => {
    const base = fold(
      sending("s1", "s2"),
      taken("u1", "s1"),
      ended("t1", ["s1"]),
      taken("u2", "s2"),
      sending(),
    );
    const rewound = applyEvent(base, { type: "rewound", from: entryId("u1") });
    expect(rewound.dropped).toEqual([
      { send: "s1", reason: "left" },
      { send: "s2", reason: "left" },
    ]);
  });

  it("drops a message that stays when the end that answered it is taken back", () => {
    const base = fold(
      sending("s1", "s2"),
      taken("u1", "s1"),
      taken("u2", "s2"),
      sending(),
      ended("t1", ["s1", "s2"]),
    );
    // Rewound to the message taken mid-turn: "s1" stays, its answer goes.
    const rewound = applyEvent(base, { type: "rewound", from: entryId("u2") });
    expect(rewound.dropped).toEqual([
      { send: "s2", reason: "left" },
      { send: "s1", reason: "left" },
    ]);
  });
});
