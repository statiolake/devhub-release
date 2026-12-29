// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { agentStatusWord, type AgentStatus } from "../../model/agentStatus";
import type { WorkState } from "../../model/conversation";
import { TASK_STATE_WORDS, type TaskStateKind } from "../../model/taskState";
import {
  STATUS_SHAPES,
  StatusMark,
  agentStatus,
  taskStatus,
  workStatus,
  type Status,
} from "./StatusMark";
import { readSheet } from "../../../test/sheet";

afterEach(cleanup);

const AGENT: Readonly<Record<AgentStatus, true>> = {
  working: true,
  background: true,
  waiting: true,
  idle: true,
  error: true,
  unknown: true,
};
const WORK: Readonly<Record<WorkState, true>> = {
  running: true,
  succeeded: true,
  failed: true,
  denied: true,
  interrupted: true,
  idle: true,
  unknown: true,
};

/** The states of one kind of thing are each a state of their own. */
function distinct(states: readonly Status[]): void {
  expect(new Set(states).size).toBe(states.length);
}

describe("the status vocabulary", () => {
  it("gives every state a shape no other state has", () => {
    const shapes = Object.values(STATUS_SHAPES);
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it("has a mark of its own for every status of an Agent, and for unread", () => {
    const statuses = Object.keys(AGENT) as AgentStatus[];
    distinct([
      ...statuses.map((status) => agentStatus({ status })),
      agentStatus({ status: "idle", unread: "idle" }),
    ]);
    // Unread says something only where the status says nothing to look at.
    expect(agentStatus({ status: "unknown", unread: "idle" })).toBe("unread");
    expect(agentStatus({ status: "idle", unread: "working" })).toBe("unread");
    expect(agentStatus({ status: "waiting", unread: "idle" })).toBe("asking");
  });

  it("has a mark of its own for every state of a task, and for a gate", () => {
    const kinds = Object.keys(TASK_STATE_WORDS) as TaskStateKind[];
    distinct([...kinds.map((kind) => taskStatus(kind)), taskStatus("gate")]);
  });

  it("says a task stopped on a trouble has failed, whatever the loop calls its waiting; a gate never", () => {
    const kinds = Object.keys(TASK_STATE_WORDS) as TaskStateKind[];
    for (const kind of kinds) expect(taskStatus(kind, true)).toBe("failed");
    expect(taskStatus("gate", true)).toBe("gate");
    expect(taskStatus("answer", false)).toBe("asking");
  });

  it("has a mark of its own for every way a call's work goes", () => {
    distinct((Object.keys(WORK) as WorkState[]).map(workStatus));
  });

  it("draws what the language says for the states it names", () => {
    expect(
      Object.fromEntries(
        (
          [
            "working",
            "asking",
            "idle",
            "done",
            "failed",
            "held",
            "unseen",
            "neglected",
            "gate",
            "unread",
          ] as const
        ).map((status) => [status, STATUS_SHAPES[status]]),
      ),
    ).toEqual({
      working: "spinner",
      asking: "disc",
      idle: "ring",
      done: "check",
      failed: "cross",
      held: "bars",
      unseen: "dashed-ring",
      neglected: "triangle",
      gate: "diamond",
      unread: "dot",
    });
  });
});

describe("a status mark", () => {
  it("has its word as its name and its tooltip, and beside it only where asked", () => {
    const { container, rerender } = render(
      <StatusMark status="asking" word={agentStatusWord("waiting")} />,
    );
    const status = container.querySelector(".mac-status")!;
    expect(status).toHaveAttribute("data-status", "asking");
    expect(status).toHaveAttribute("aria-label", "回答待ち");
    expect(status).toHaveAttribute("title", "回答待ち");
    expect(status).toHaveTextContent("");
    expect(status.querySelector("[data-shape]")).toHaveAttribute(
      "data-shape",
      "disc",
    );
    rerender(<StatusMark status="held" word="待機 (オフ)" worded />);
    expect(status).toHaveAttribute("aria-label", "待機 (オフ)");
    expect(status).toHaveTextContent("待機 (オフ)");
  });

  it("is the one spinner while working", () => {
    const { container } = render(<StatusMark status="working" word="処理中" />);
    expect(container.querySelector(".mac-status-mark")).toHaveClass(
      "mac-spinner",
    );
  });

  it("has a colour for every state but those drawn in the secondary ink", () => {
    const css = readSheet("src/shell/styles/macos.css");
    const plain: readonly Status[] = ["working", "gate", "unknown"];
    for (const status of Object.keys(STATUS_SHAPES) as Status[])
      expect(css.includes(`[data-status="${status}"]`), status).toBe(
        !plain.includes(status),
      );
  });

  it("says direct talk in the accent, its mark and its word", () => {
    const css = readSheet("src/shell/styles/macos.css");
    expect(css).toMatch(
      /\.mac-status\[data-status="direct"\] \{\s*color: var\(--accent\);/u,
    );
  });
});

describe("the spinner", () => {
  // Every sheet DevHub's pages load: the spinner is one image, turned by
  // the compositor (`scripts/motion_images.py`), and the walk of the
  // background mark the one rule that turns.
  it("is the one turning image, and stands still under reduced motion", () => {
    const css = readSheet("src/shell/styles/macos.css").replace(
      /\/\*[\s\S]*?\*\//gu,
      "",
    );
    expect(css.match(/@keyframes mac-spin\b/gu)).toHaveLength(1);
    expect(css).toMatch(
      /\.mac-spinner \{[^}]*mask: url\("\.\/motion\/spinner\.webp"\)/u,
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.mac-spinner,[^{]*\{\s*mask-image: url\("\.\/motion\/spinner-still\.webp"\);/u,
    );
    for (const image of ["spinner.webp", "spinner-still.webp", "caret.webp"])
      expect(
        readFileSync(`src/shell/styles/motion/${image}`)
          .subarray(8, 12)
          .toString(),
        image,
      ).toBe("WEBP");
  });
});
