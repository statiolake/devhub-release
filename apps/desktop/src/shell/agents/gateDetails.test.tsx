// @vitest-environment jsdom

/**
 * A gate's popover, and a gate's words on its node.
 */

import { knownItem } from "../../model/github.testKit";
import { regrouped, tasksIn } from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { mount, openLink, toGraph } from "./orchestratorBoard.testKit";
import { PLAN } from "./orchestratorPlan.testKit";

describe("the グラフ tab", () => {
  it("shows, on a gate DevHub cannot check, when it was last checked and when the next check is due", () => {
    const now = Date.now();
    const at = (ms: number) => {
      const date = new Date(ms);
      const two = (n: number) => String(n).padStart(2, "0");
      return `${two(date.getHours())}:${two(date.getMinutes())}`;
    };
    const last = now - 10 * 60_000;
    const next = now + 20 * 60_000;
    const { stalled: _stalled, ...gateBase } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gateBase,
            conditions: [
              {
                words: "external 'Bob の承認'",
                short: "「Bob の承認」",
                full: "「Bob の承認」",
              },
            ],
            by: "human: Bob",
            check: {
              everyMs: 30 * 60_000,
              last: { at: last, note: "Slack: まだ返事なし" },
              nextAt: next,
            },
          },
        ],
      },
    });
    toGraph();
    const gate = screen.getByRole("button", {
      name: /ゲート 1 「Bob の承認」/u,
    });
    expect(gate.querySelector("[data-check]")).toHaveTextContent(
      `確認 ${at(last)} → 次回 ${at(next)}`,
    );
    expect(gate).toHaveAccessibleName(
      new RegExp(`確認 ${at(last)} → 次回 ${at(next)}`, "u"),
    );
    // The rest on hover: who, and what the last check found.
    expect(gate.getAttribute("title")).toContain("担当: human: Bob");
    expect(gate.getAttribute("title")).toContain("「Slack: まだ返事なし」");
  });

  it("shows a gate in full in its popover: a long note, a long word, an unbroken URL", () => {
    const what = `Bob が ${"ステージングで確認して ".repeat(8)}OK と言うこと`;
    const url = `https://example.com/${"a".repeat(180)}`;
    const { stalled: _stalled, ...gate } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gate,
            conditions: [
              {
                words: `external '${what.slice(0, 59)}…'`,
                short: `「${what.slice(0, 24)}」`,
                full: `「${what}」`,
              },
            ],
            note: `確認の手順: ${url} を開いて ${"手順を読む ".repeat(10)}`,
            by: "human: Bob",
          },
        ],
      },
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    // Uncut: the whole condition, the whole note with its URL.
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      what,
    );
    expect(
      popover.querySelector(".orchestrator-popover-note"),
    ).toHaveTextContent(url);
    expect(popover).toHaveTextContent("手順を読む ".repeat(10).trim());
  });

  it("says a gate's condition once: no Waiting for row repeating its heading", () => {
    const { stalled: _stalled, ...gate } = PLAN.plan.gates[0]!;
    const full = "「Bob がステージングで OK と言う」";
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gate,
            conditions: [{ words: "external 'Bob'", short: full, full }],
          },
        ],
      },
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    const said = (popover.textContent ?? "").split(full).length - 1;
    expect(said).toBe(1);
    expect(popover).not.toHaveTextContent("待っているもの");
  });

  it("links a URL an external gate waits on, in its popover's heading, and opens it", () => {
    const url = "https://example.com/deploys/42";
    const { stalled: _stalled, ...gate } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gate,
            conditions: [
              {
                words: `external '${url} が緑'`,
                short: `「${url.slice(0, 24)}」`,
                full: `「${url} が緑」`,
              },
            ],
          },
        ],
      },
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    // Said once, in the heading, its URL linked there.
    expect(popover).not.toHaveTextContent("待っているもの");
    const heading = popover.querySelector(".orchestrator-task-title")!;
    const link = within(heading as HTMLElement).getByRole("link", {
      name: /example\.com/u,
    });
    link.focus();
    expect(link).toHaveFocus();
    fireEvent.click(link);
    expect(openLink).toHaveBeenCalledWith(url, undefined);
  });

  /** PLAN with its gate's pull request read, or not. */
  function titledGate(title: string | undefined): OrchestratorBoardWire {
    const gate = PLAN.plan.gates[0]!;
    const condition = gate.conditions[0]!;
    const waiting = tasksIn(PLAN, "waiting")[0]!;
    return {
      ...PLAN,
      tasks: regrouped(PLAN, {
        waiting: [
          {
            ...waiting,
            plan: {
              ...waiting.plan,
              after: waiting.plan.after.map((one) =>
                one.ref === "g1"
                  ? { ...one, urls: ["https://github.com/acme/app/pull/9"] }
                  : one,
              ),
            },
          },
        ],
      }),
      plan: {
        gates: [
          {
            ...gate,
            conditions: [
              {
                ...condition,
                ...(title === undefined
                  ? {}
                  : {
                      item: knownItem("https://github.com/acme/app/pull/9", {
                        title,
                      }),
                    }),
              },
            ],
          },
        ],
      },
    };
  }

  it("names a gate's pull request by its title: the heading, its row, the chips elsewhere", () => {
    mount(titledGate("Fix the login race"));
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      "#9 が変わったら「Fix the login race」",
    );
    // Its number at the head's left, as on its node.
    expect(
      popover.querySelector(".orchestrator-task-head > :first-child"),
    ).toHaveTextContent("ゲート 1");
    // Its item on the shared row, with its title.
    expect(popover.querySelector(".orchestrator-pull")).not.toBeNull();
    expect(popover).toHaveTextContent("Fix the login race");
    // The task waiting on it says nothing of it: the diagram's line does.
    fireEvent.keyDown(popover, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const task = screen.getByRole("dialog", { name: /%3 リリース/u });
    expect(task).not.toHaveTextContent("この後");
  });

  it("falls back to the condition and the link's id when the title is unknown", () => {
    mount(titledGate(undefined));
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      "#9 が変わったら (changed acme/app#9)",
    );
    expect(popover).toHaveTextContent("acme/app#9");
  });

  it("says on a gate's details why its command's last run did not meet it", () => {
    const ran = Date.now() - 5 * 60_000;
    const { stalled: _stalled, ...gateBase } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gateBase,
            conditions: [
              {
                words: "cmd 'gh pr checks 9'",
                short: "「gh pr checks 9」が成功したら",
                full: "「gh pr checks 9」が成功したら",
                unmet: {
                  at: ran,
                  words:
                    "コマンドが見つからない（終了コード 127）「sh: 1: gh: not found」",
                },
              },
            ],
          },
        ],
      },
    });
    toGraph();
    const gate = screen.getByRole("button", { name: /^ゲート 1 /u });
    gate.focus();
    fireEvent.keyDown(gate, { key: "Enter" });
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector("[data-unmet]")).toHaveTextContent(
      "の実行では満たされていない: コマンドが見つからない（終了コード 127）「sh: 1: gh: not found」",
    );
  });

  it("opens a gate's details over it from the keyboard: every condition, who, when, what waits", () => {
    mount(PLAN);
    toGraph();
    const gate = screen.getByRole("button", { name: /^ゲート 1 /u });
    gate.focus();
    fireEvent.keyDown(gate, { key: "Enter" });
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover).toHaveTextContent("changed acme/app#9");
    expect(popover).toHaveTextContent("upstream maintainer");
    expect(popover).toHaveTextContent("待機対象リリース（%3）");
    // Its target is a link to the pull request.
    expect(
      within(popover).getByRole("link", { name: /app#9|acme\/app/u }),
    ).toHaveAttribute("title", "https://github.com/acme/app/pull/9");
    // One at a time: another node's replaces it.
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(/%1/u);
  });
});
