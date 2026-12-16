// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentStatus } from "../../ipc/appShell";
import type { WorkState } from "../../model/conversation";
import { TASK_STATE_WORDS, type TaskStateKind } from "../../model/taskState";
import {
  STATUSES,
  StatusMark,
  agentStatus,
  taskStatus,
  workStatus,
  type Status,
} from "./StatusMark";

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
  it("gives every state a shape no other state has, and a word", () => {
    const shapes = Object.values(STATUSES).map((one) => one.shape);
    expect(new Set(shapes).size).toBe(shapes.length);
    for (const one of Object.values(STATUSES)) expect(one.word).not.toBe("");
  });

  it("has a mark of its own for every status of an Agent, and for unread", () => {
    const statuses = Object.keys(AGENT) as AgentStatus[];
    distinct([
      ...statuses.map((status) => agentStatus(status)),
      agentStatus("idle", "idle"),
    ]);
    // Unread says something only of an Agent at rest.
    expect(agentStatus("idle", "working")).toBe("unread");
    expect(agentStatus("waiting", "idle")).toBe("asking");
  });

  it("has a mark of its own for every state of a task, and for a gate", () => {
    const kinds = Object.keys(TASK_STATE_WORDS) as TaskStateKind[];
    distinct([...kinds.map((kind) => taskStatus(kind)), taskStatus("gate")]);
  });

  it("says a task stopped on a bug report has failed, whatever the loop calls its waiting; a done one and a gate never", () => {
    const kinds = Object.keys(TASK_STATE_WORDS) as TaskStateKind[];
    for (const kind of kinds)
      expect(taskStatus(kind, true)).toBe(kind === "done" ? "done" : "failed");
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
        ).map((status) => [status, STATUSES[status].shape]),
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
    const { container, rerender } = render(<StatusMark status="asking" />);
    const status = container.querySelector(".mac-status")!;
    expect(status).toHaveAttribute("data-status", "asking");
    expect(status).toHaveAttribute("aria-label", "応答待ち");
    expect(status).toHaveAttribute("title", "応答待ち");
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
    const { container } = render(<StatusMark status="working" />);
    expect(container.querySelector(".mac-status-mark")).toHaveClass(
      "mac-spinner",
    );
  });

  it("has a colour for every state but those drawn in the secondary ink", () => {
    const css = readFileSync("src/shell/styles/macos.css", "utf8");
    const plain: readonly Status[] = ["working", "gate", "unknown"];
    for (const status of Object.keys(STATUSES) as Status[])
      expect(css.includes(`[data-status="${status}"]`), status).toBe(
        !plain.includes(status),
      );
  });

  it("says direct talk in the accent, its mark and its word (#323)", () => {
    const css = readFileSync("src/shell/styles/macos.css", "utf8");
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
    const css = readFileSync("src/shell/styles/macos.css", "utf8").replace(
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
