// @vitest-environment jsdom

import {
  anEscalationId,
  aTaskId,
  aTaskNumber,
  aTroubleId,
  aTroubleNumber,
  numberOf,
} from "../../model/ids.testKit";
import { lessMotion } from "../motion.testKit";
import type { TaskId, TroubleId } from "../../model/ids";
import { withQuestions, regrouped } from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import { statusItems } from "../statusBar/registry";
import { askingTask, questionWire, taskWire } from "./task.fixture";
import { troubleStopped } from "../components/StatusMark";
import {
  BAR_PAGE,
  BOARD,
  NOW,
  barItem,
  mount,
  moveTo,
  openPopover,
} from "./orchestratorBoard.testKit";

const trouble = (
  id: TroubleId,
  over: Partial<NonNullable<TaskWire["troubles"]>[number]>,
) => ({
  id,
  blocking: true,
  origin: "member" as const,
  number: numberOf(id),
  title: `不具合 ${String(numberOf(id))}`,
  markdown: "本文",
  at: NOW - 60_000,
  ...over,
});

describe("the Orchestrator board", () => {
  it("shows a task's open troubles in its graph popover, with the master's buttons — alone, never beside an escalation on its task", () => {
    lessMotion();
    const report = {
      blocking: true,
      origin: "devhub" as const,
      ranOut: true as const,
      markdown: "誰も解消できなかった",
      at: NOW - 60_000,
    };
    mount(
      withQuestions(BOARD, [
        askingTask(aTaskId(1), {
          troubles: [
            {
              ...report,
              id: aTroubleId(1),
              number: aTroubleNumber(1),
              title: "誰も解消できなかった: ci_failing",
            },
          ],
        }),
        taskWire({
          id: aTaskId(7),
          state: "answer",
          troubles: [
            {
              ...report,
              id: aTroubleId(2),
              number: aTroubleNumber(2),
              title: "誰も解消できなかった: no_progress",
            },
          ],
        }),
      ]),
    );
    expect(barItem("orchestrator.trouble-stopped")).toMatchObject({
      count: 2,
      tone: "error",
      side: "left",
    });
    for (const [task, id, title] of [
      [1, 1, "ci_failing"],
      [7, 2, "no_progress"],
    ] as const) {
      fireEvent.click(
        document.querySelector<HTMLElement>(
          `[data-task-id="${aTaskId(task)}"]`,
        )!,
      );
      const popover = openPopover()!;
      const trouble = popover.querySelector<HTMLElement>(
        `.orchestrator-trouble[data-trouble-id="${aTroubleId(id)}"]`,
      );
      expect(trouble).toHaveTextContent(title);
      expect(
        within(
          popover.querySelector<HTMLElement>(".orchestrator-popover-foot")!,
        ).getByRole("button", { name: "再試行" }),
      ).toBeVisible();
      expect(
        popover.querySelector('.orchestrator-report[data-kind="escalation"]'),
      ).toBeNull();
      fireEvent.keyDown(popover, { key: "Escape" });
    }
  });

  it("gives a trouble no words of its own: the master's words go by the task's bar, which carries its two buttons as quick replies — 「再試行」 and 「閉じる」, every report alike — the popover and the task page alike", async () => {
    lessMotion();
    const handleTrouble = vi.fn(() => Promise.resolve());
    (window.devhub as { handleTrouble?: unknown }).handleTrouble =
      handleTrouble;
    const base = {
      blocking: true,
      markdown: "本文",
      at: NOW - 60_000,
    };
    mount(
      withQuestions(BOARD, [
        taskWire({
          id: aTaskId(7),
          title: "止まる",
          state: "answer",
          troubles: [
            {
              ...base,
              id: aTroubleId(2),
              number: aTroubleNumber(2),
              origin: "devhub",
              ranOut: true,
              title: "誰も解消できなかった: no_progress",
              record: "リーダーに伝えたこと",
            },
            {
              ...base,
              id: aTroubleId(3),
              number: aTroubleNumber(3),
              origin: "member",
              title: "devhub が読めない",
              revised: [{ at: NOW - 30_000, by: { kind: "leader" } }],
            },
          ],
        }),
      ]),
    );
    const options = (root: Element) =>
      [
        ...root.querySelectorAll<HTMLElement>(
          ".orchestrator-composer > .orchestrator-options > .orchestrator-option",
        ),
      ].map((one) => one.textContent);
    const bars = (root: Element) =>
      [...root.querySelectorAll<HTMLElement>("textarea")].map((one) =>
        one.getAttribute("aria-label"),
      );
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(7)}"]`)!,
    );
    const popover = openPopover()!;
    expect(
      popover.querySelector(".orchestrator-task-head .orchestrator-node-id"),
    ).toHaveTextContent(/^%7$/u);
    expect(
      popover.querySelector(".orchestrator-report .orchestrator-report-kind"),
    ).toHaveTextContent(/^困りごと 2$/u);
    const record = popover.querySelector(".orchestrator-report details")!;
    expect(record).not.toHaveAttribute("open");
    expect(record).toHaveTextContent("リーダーに伝えたこと");
    const foot = popover.querySelector(".orchestrator-popover-foot")!;
    expect(options(foot)).toEqual(["再試行", "閉じる"]);
    expect(bars(popover)).toEqual(["%7 についての指示"]);
    expect(popover).not.toHaveTextContent("リーダーへの言葉");
    fireEvent.click(
      within(foot as HTMLElement).getByRole("button", { name: "再試行" }),
    );
    expect(handleTrouble).toHaveBeenCalledWith(aTroubleId(2), "retry");
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(popover, { key: "Escape" });
    act(() => {
      moveTo(aTaskId(7));
    });
    const card = (id: number) =>
      document.querySelector<HTMLElement>(
        `.orchestrator-reading .orchestrator-trouble[data-trouble-id="${aTroubleId(id)}"]`,
      )!;
    expect({ rule: options(card(2)), agent: options(card(3)) }).toEqual({
      rule: ["再試行", "閉じる"],
      agent: ["再試行", "閉じる"],
    });
    expect(card(3)).toHaveTextContent("改訂 リーダー");
    expect(card(2)).not.toHaveTextContent("改訂");
    expect([...bars(card(2)), ...bars(card(3))]).toEqual([
      "%7 についての指示",
      "%7 についての指示",
    ]);
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(page).not.toHaveTextContent("リーダーへの言葉");
    expect(page).not.toHaveTextContent("このタスクは進行中です");
  });

  it("still draws a trouble the person knows of (「知らせを止める」) on the task it stops, with 「再試行」 alone; an escalation of the task comes before it", () => {
    lessMotion();
    const seen = {
      id: aTroubleId(2),
      number: aTroubleNumber(2),
      blocking: true,
      origin: "devhub" as const,
      title: "GitHub を読めないので、タスクが止まっている",
      markdown: "本文",
      together: [aTaskNumber(7), aTaskNumber(8)],
      taskIds: [aTaskId(7), aTaskId(8)],
      seen: { at: NOW - 30_000 },
      at: NOW - 60_000,
    };
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        waiting: [],
        answer: [
          askingTask(aTaskId(8), { troubles: [seen] }),
          taskWire({
            id: aTaskId(7),
            number: aTaskNumber(7),
            state: {
              kind: "waiting",
              on: { kind: "github" },
              known: true,
            },
            troubles: [seen],
          }),
        ],
      }),
    });
    expect(statusItems(BAR_PAGE).map((one) => one.id)).not.toContain(
      "orchestrator.trouble-stopped",
    );
    const open = (id: number) => {
      fireEvent.click(
        document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(id)}"]`)!,
      );
      return openPopover()!;
    };
    const popover = open(7);
    expect(
      popover.querySelector(
        `.orchestrator-trouble[data-trouble-id="${aTroubleId(2)}"]`,
      ),
    ).toHaveTextContent("知らせは止めてあります");
    const foot = within(
      popover.querySelector<HTMLElement>(".orchestrator-popover-foot")!,
    );
    expect(foot.getByRole("button", { name: "再試行" })).toBeVisible();
    for (const name of ["閉じる", "知らせを止める"])
      expect(foot.queryByRole("button", { name })).toBeNull();
    fireEvent.keyDown(popover, { key: "Escape" });
    expect(
      open(8).querySelector('.orchestrator-report[data-kind="escalation"]'),
    ).not.toBeNull();
  });

  it("draws a trouble in an escalation's own format (one component, its kind an attribute), in the popover and on the task page, and closes it quietly by its special action; never beside an escalation on its task", async () => {
    lessMotion();
    const handleTrouble = vi.fn(() => Promise.resolve());
    (window.devhub as { handleTrouble?: unknown }).handleTrouble =
      handleTrouble;
    mount(
      withQuestions(BOARD, [
        askingTask(aTaskId(1), {
          escalations: [
            questionWire({
              id: anEscalationId(1),
              taskId: aTaskId(1),
              origin: "devhub",
              subject: "",
            }),
          ],
        }),
        askingTask(aTaskId(41), {
          // Never sent so.
          escalations: [
            questionWire({ id: anEscalationId(2), taskId: aTaskId(41) }),
          ],
          troubles: [
            {
              id: aTroubleId(4),
              number: aTroubleNumber(4),
              blocking: true,
              origin: "member",
              title: "devhub が読めない",
              markdown: "読めない: **太字**",
              at: NOW - 60_000,
            },
          ],
        }),
      ]),
    );
    // What sits where, but the number: an escalation's is a chip, a trouble's
    // in its label.
    const shape = (one: Element) =>
      [...one.querySelectorAll("*")]
        .filter(
          (each) =>
            each.classList.contains("orchestrator-popover-title") ||
            each.classList.contains("orchestrator-popover-heading") ||
            each.classList.contains("orchestrator-popover-ask") ||
            each.classList.contains("orchestrator-popover-text") ||
            each.classList.contains("orchestrator-entry-byline") ||
            each.classList.contains("orchestrator-entry-time") ||
            each.classList.contains("orchestrator-cause") ||
            each.classList.contains("orchestrator-entry-body"),
        )
        .map((each) => each.className);
    const reports = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLElement>(".orchestrator-report")].map(
        (one) => ({ kind: one.dataset["kind"], tag: one.tagName }),
      );
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(1)}"]`)!,
    );
    const asked = openPopover()!;
    expect(reports(asked)).toEqual([{ kind: "escalation", tag: "SECTION" }]);
    const escalationShape = shape(
      asked.querySelector('.orchestrator-report[data-kind="escalation"]')!,
    );
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(41)}"]`)!,
    );
    const popover = openPopover()!;
    expect(reports(popover)).toEqual([{ kind: "trouble", tag: "SECTION" }]);
    const trouble = popover.querySelector(
      '.orchestrator-report[data-kind="trouble"]',
    )!;
    expect(shape(trouble)).toEqual(escalationShape);
    expect(
      trouble.querySelector(".orchestrator-entry-body strong"),
    ).toHaveTextContent("太字");
    expect(
      trouble.querySelector(".orchestrator-report-kind"),
    ).toHaveTextContent(/^困りごと 4$/u);
    expect(trouble.querySelector(".orchestrator-card-id")).toBeNull();
    fireEvent.click(
      within(
        popover.querySelector<HTMLElement>(".orchestrator-popover-foot")!,
      ).getByRole("button", { name: "閉じる" }),
    );
    expect(handleTrouble).toHaveBeenCalledWith(aTroubleId(4), "close");
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(popover, { key: "Escape" });
    act(() => {
      moveTo(aTaskId(41));
    });
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(reports(page)).toEqual([{ kind: "trouble", tag: "ARTICLE" }]);
    const troublePage = shape(
      page.querySelector('.orchestrator-report[data-kind="trouble"]')!,
    );
    act(() => {
      moveTo(aTaskId(1));
    });
    const other = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(reports(other)).toEqual([{ kind: "escalation", tag: "ARTICLE" }]);
    expect(
      shape(
        other.querySelector('.orchestrator-report[data-kind="escalation"]')!,
      ),
    ).toEqual(troublePage);
  });

  it("lays a trouble out exactly as a 完了 or 直してほしい escalation: head, facts, card, quick replies over the composer — the popover and the task page alike", () => {
    lessMotion();
    (window.devhub as { handleTrouble?: unknown }).handleTrouble = vi.fn(() =>
      Promise.resolve(),
    );
    mount(
      withQuestions(BOARD, [
        askingTask(aTaskId(11), {
          escalations: [
            questionWire({
              id: anEscalationId(11),
              taskId: aTaskId(11),
              kind: "done",
              origin: "leader",
              title: "完了の報告",
              recommendation: undefined,
              question: {
                markdown: "終わりました",
                at: NOW - 60_000,
                options: ["完了", "直してほしい"],
              },
            }),
          ],
        }),
        askingTask(aTaskId(12), {
          escalations: [
            questionWire({
              id: anEscalationId(12),
              taskId: aTaskId(12),
              kind: "question",
              origin: "leader",
              title: "マージしてよいか",
              recommendation: undefined,
              question: {
                markdown: "マージします",
                at: NOW - 60_000,
                options: ["すすめてよい", "直してほしい"],
              },
            }),
          ],
        }),
        taskWire({
          id: aTaskId(13),
          state: "answer",
          troubles: [trouble(aTroubleId(3), {})],
        }),
        taskWire({
          id: aTaskId(14),
          state: "answer",
          troubles: [
            trouble(aTroubleId(4), { origin: "devhub", ranOut: true }),
          ],
        }),
        taskWire({
          id: aTaskId(15),
          state: "answer",
          troubles: [
            trouble(aTroubleId(5), { blocking: false, about: aTaskNumber(3) }),
          ],
        }),
      ]),
    );
    // What sits where, with the words left out.
    const skeleton = (root: Element) => {
      const head = root.querySelector(
        ".orchestrator-task-head .orchestrator-node-id",
      );
      const card = root.querySelector(".orchestrator-report")!;
      const composer = root.querySelector(".orchestrator-composer")!;
      return {
        head: head?.textContent
          ?.replace(/!\d+/u, "<ref>")
          .replace(/困りごと \d+/u, "<ref>")
          .replace(/\d+/gu, "N"),
        facts: [...root.querySelectorAll(".orchestrator-popover-facts dt")]
          .slice(0, 2)
          .map((one, index) =>
            index === 0
              ? ["エスカレーション", "困りごと"].includes(one.textContent ?? "")
              : one.textContent,
          ),
        card: card.tagName,
        cardButtons: [...card.querySelectorAll("button")].filter(
          (one) =>
            one.closest(".orchestrator-composer") === null &&
            one.closest(".orchestrator-entry-body") === null,
        ).length,
        composerPlace: composer.parentElement!.className,
        // As a set: which buttons, and how many, are the words that differ.
        replies: [
          ...new Set(
            [
              ...composer.querySelectorAll(
                ":scope > .orchestrator-options > button",
              ),
            ].map((one) => one.className),
          ),
        ],
        placeholder: /^上から選ぶか、/u.test(
          composer.querySelector("textarea")!.getAttribute("placeholder") ?? "",
        ),
      };
    };
    const popover = (taskId: TaskId) => {
      fireEvent.click(
        document.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`)!,
      );
      const shown = openPopover()!;
      const drawn = skeleton(shown);
      fireEvent.keyDown(shown, { key: "Escape" });
      return drawn;
    };
    const done = popover(aTaskId(11));
    expect(done.replies).toEqual(["mac-button orchestrator-option"]);
    expect(done.head).toBe("%N");
    for (const task of [12, 13, 14, 15]) {
      const drawn = popover(aTaskId(task));
      expect(drawn).toEqual(done);
    }
    const page = (taskId: TaskId) => {
      act(() => {
        moveTo(taskId);
      });
      const reading = document.querySelector(".orchestrator-reading")!;
      const card = reading.querySelector(".orchestrator-report")!;
      const composer = card.querySelector(":scope > .orchestrator-composer");
      return {
        card: card.tagName,
        composer: composer === null,
        replies: [
          ...new Set(
            [
              ...(composer?.querySelectorAll(
                ":scope > .orchestrator-options > button",
              ) ?? []),
            ].map((one) => one.className),
          ),
        ],
        cardButtons: [...card.querySelectorAll("button")].filter(
          (one) =>
            one.closest(".orchestrator-composer") === null &&
            one.closest(".orchestrator-entry-body") === null,
        ).length,
      };
    };
    const donePage = page(aTaskId(11));
    expect(donePage).toEqual({
      card: "ARTICLE",
      composer: false,
      replies: ["mac-button orchestrator-option"],
      cardButtons: 0,
    });
    for (const task of [12, 13, 14, 15])
      expect(page(aTaskId(task))).toEqual(donePage);
  });
});

describe("a task stopped on a trouble", () => {
  it("says so on its node, by the failed mark and its own words; a question, or a report apart from it, does not", () => {
    mount(
      withQuestions(BOARD, [
        taskWire({
          id: aTaskId(13),
          state: "answer",
          troubles: [trouble(aTroubleId(3), {})],
        }),
        taskWire({
          id: aTaskId(15),
          state: "answer",
          troubles: [
            trouble(aTroubleId(5), { blocking: false, about: aTaskNumber(3) }),
          ],
        }),
        askingTask(aTaskId(9), {}),
      ]),
      [],
    );
    const stateOf = (id: number) =>
      document.querySelector<HTMLElement>(
        `[data-task-id="${aTaskId(id)}"] .orchestrator-node-head .mac-status`,
      )!;
    expect(stateOf(13)).toHaveAttribute("data-status", "failed");
    expect(stateOf(13)).toHaveTextContent("困りごとで停止中");
    for (const id of [15, 9]) {
      expect(stateOf(id)).toHaveAttribute("data-status", "asking");
      expect(stateOf(id)).not.toHaveTextContent("困りごと");
    }
    expect(troubleStopped(taskWire({ id: aTaskId(1), state: "answer" }))).toBe(
      false,
    );
  });
});
