// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationEvent } from "../../model/conversation";
import { ActivityLine } from "./ActivityLine";
import {
  activityLabel,
  deriveActivity,
  estimateTokens,
  isRestoring,
} from "./activity";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
  user,
} from "./transcripts.fixture";

afterEach(cleanup);

const RUNNING: ConversationEvent = {
  type: "state",
  state: { phase: "ready", turn: "running" },
};

describe("deriveActivity", () => {
  it("is nothing when idle", () => {
    expect(
      deriveActivity(foldedTranscript([entryEvent(user("u", "hi"))]), false),
    ).toBeUndefined();
  });
  it("is thinking while awaiting the first token", () => {
    const t = foldedTranscript([entryEvent(user("u", "hi")), RUNNING]);
    expect(deriveActivity(t, false)).toEqual({ phase: "thinking" });
  });
  it("tells thinking from responding by the streaming block", () => {
    const thinking = foldedTranscript([
      entryEvent(user("u", "hi")),
      RUNNING,
      entryEvent(
        assistant("a", [{ kind: "thinking", text: "hmm" }], {
          streaming: true,
        }),
      ),
    ]);
    expect(deriveActivity(thinking, false)).toEqual({ phase: "thinking" });
    const text = foldedTranscript([
      entryEvent(user("u", "hi")),
      RUNNING,
      entryEvent(
        assistant(
          "a",
          [
            { kind: "thinking", text: "hmm" },
            { kind: "text", markdown: "ok" },
          ],
          { streaming: true },
        ),
      ),
    ]);
    expect(deriveActivity(text, false)).toEqual({ phase: "responding" });
  });
  it("names a running tool", () => {
    const t = foldedTranscript([
      entryEvent(user("u", "hi")),
      RUNNING,
      entryEvent(tool("t", "Bash: ls", { status: "running" })),
    ]);
    expect(activityLabel(deriveActivity(t, false)!)).toBe("Bash を実行中…");
  });
  it("is nothing while the past is being read, whatever turn it shows, until a broken conversation stops reading it", () => {
    const restoring: ConversationEvent = { type: "restoring", restoring: true };
    const t = foldedTranscript([
      restoring,
      entryEvent(user("u", "hi")),
      RUNNING,
    ]);
    expect(isRestoring(t, false)).toBe(true);
    expect(deriveActivity(t, false)).toBeUndefined();
    const broken = foldedTranscript([
      restoring,
      {
        type: "state",
        state: {
          phase: "broken",
          failure: { code: "protocol_mismatch", detail: "" },
        },
      },
    ]);
    expect(isRestoring(broken, false)).toBe(false);
    expect(deriveActivity(broken, false)).toBeUndefined();
  });
});

describe("tokens", () => {
  it("estimates from streamed text since the last message", () => {
    const t = foldedTranscript([
      entryEvent(assistant("old", "x".repeat(4000))),
      entryEvent(user("u", "hi")),
      RUNNING,
      entryEvent(
        assistant("a", [{ kind: "thinking", text: "y".repeat(400) }], {
          streaming: true,
        }),
      ),
    ]);
    expect(estimateTokens(t)).toBe(100);
  });
});

describe("ActivityLine", () => {
  it("draws nothing when idle, the phase and elapsed time when running", () => {
    const { container, rerender } = render(
      <ActivityLine
        partial={false}
        transcript={foldedTranscript([])}
        awaited={undefined}
      />,
    );
    // Idle, only the line's room is kept: empty, and not announced.
    expect(container.querySelector(".conversation-activity")).toBeNull();
    const slot = container.querySelector(".conversation-activity-slot");
    expect(slot).toBeEmptyDOMElement();
    expect(slot).toHaveAttribute("aria-hidden", "true");
    // A turn whose start nothing recorded: what it does, and no time.
    rerender(
      <ActivityLine
        partial={false}
        transcript={foldedTranscript([entryEvent(user("u", "hi")), RUNNING])}
        awaited={undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/^思考中…$/);
  });

  it("counts the time from the turn's recorded start, not from when it is drawn", () => {
    const started: ConversationEvent = {
      ...RUNNING,
      at: Date.now() - 125_000,
    };
    render(
      <ActivityLine
        partial={false}
        transcript={foldedTranscript([
          entryEvent(user("u", "hi")),
          started,
          entryEvent(tool("t", "Bash: sleep 300", { status: "running" })),
        ])}
        awaited={undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Bash を実行中…2 分 05 秒",
    );
  });
});
