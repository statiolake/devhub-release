// @vitest-environment jsdom

/**
 * A task's troubles, in the popover and on its page: an escalation's own
 * format, with the master's buttons as its quick replies.
 */

import { lessMotion } from "../motion.testKit";
import {
  taskId,
  troubleId,
  escalationId,
  type TaskId,
  type TroubleId,
} from "../../model/orchestrationIds";
import { regrouped } from "../../ipc/orchestratorBoard.testKit";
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
  toGraph,
} from "./orchestratorBoard.testKit";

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
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            troubles: [
              {
                ...report,
                id: troubleId(1),
                title: "誰も解消できなかった: ci_failing",
              },
            ],
          }),
          taskWire({
            id: taskId(7),
            state: "answer",
            troubles: [
              {
                ...report,
                id: troubleId(2),
                title: "誰も解消できなかった: no_progress",
              },
            ],
          }),
        ],
      }),
    });
    // The bar counts the tasks stopped on a report, apart from the states.
    expect(barItem("orchestrator.trouble-stopped")).toMatchObject({
      count: 2,
      tone: "error",
      side: "left",
    });
    toGraph();
    for (const [task, id, title] of [
      [1, 1, "ci_failing"],
      [7, 2, "no_progress"],
    ] as const) {
      fireEvent.click(
        document.querySelector<HTMLElement>(
          `[data-task-id="${String(task)}"]`,
        )!,
      );
      const popover = document.querySelector<HTMLElement>(
        ".orchestrator-graph-popover",
      )!;
      const trouble = popover.querySelector<HTMLElement>(
        `.orchestrator-trouble[data-trouble-id="${String(id)}"]`,
      );
      expect(trouble).toHaveTextContent(title);
      // Its buttons are its composer's quick replies, at the popover's foot.
      expect(
        within(
          popover.querySelector<HTMLElement>(".orchestrator-popover-foot")!,
        ).getByRole("button", { name: "再試行" }),
      ).toBeVisible();
      // Task 1's wire carries an escalation too (never sent so): the
      // report stands alone.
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
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          taskWire({
            id: taskId(7),
            title: "止まる",
            state: "answer",
            troubles: [
              {
                ...base,
                id: troubleId(2),
                origin: "devhub",
                ranOut: true,
                title: "誰も解消できなかった: no_progress",
                record: "リーダーに伝えたこと",
              },
              {
                ...base,
                id: troubleId(3),
                origin: "member",
                title: "devhub が読めない",
                revised: [{ at: NOW - 30_000, by: "leader" }],
              },
            ],
          }),
        ],
      }),
    });
    toGraph();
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
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="7"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    // The popover is about its first report, as it is about a task's first
    // question: its actions are the foot's quick replies, its field the
    // task's bar, the one place for the master's words.
    expect(
      popover.querySelector(".orchestrator-task-head .orchestrator-node-id"),
    ).toHaveTextContent(/^%7$/u);
    expect(
      popover.querySelector(".orchestrator-report .orchestrator-report-kind"),
    ).toHaveTextContent(/^困りごと 2$/u);
    // What it rests on is folded: what the person can do comes first.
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
    expect(handleTrouble).toHaveBeenCalledWith(2, "retry");
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(popover, { key: "Escape" });
    // The task page: each report with its composer under it, as each
    // question is, its quick replies its own actions.
    act(() => {
      moveTo(taskId(7));
    });
    const card = (id: number) =>
      document.querySelector<HTMLElement>(
        `.orchestrator-reading .orchestrator-trouble[data-trouble-id="${String(id)}"]`,
      )!;
    expect({ rule: options(card(2)), agent: options(card(3)) }).toEqual({
      rule: ["再試行", "閉じる"],
      agent: ["再試行", "閉じる"],
    });
    // A revised report says who revised it, and when.
    expect(card(3)).toHaveTextContent("改訂 リーダー");
    expect(card(2)).not.toHaveTextContent("改訂");
    expect([...bars(card(2)), ...bars(card(3))]).toEqual([
      "%7 についての指示",
      "%7 についての指示",
    ]);
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(page).not.toHaveTextContent("リーダーへの言葉");
    // Not said to be in progress while a report holds it.
    expect(page).not.toHaveTextContent("このタスクは進行中です");
  });

  it("still draws a trouble the person knows of (「知らせを止める」) on the task it stops, with 「再試行」 alone; an escalation of the task comes before it", () => {
    lessMotion();
    const seen = {
      id: troubleId(2),
      blocking: true,
      origin: "devhub" as const,
      title: "GitHub を読めないので、タスクが止まっている",
      markdown: "本文",
      tasks: [taskId(7), taskId(8)],
      seen: { at: NOW - 30_000 },
      at: NOW - 60_000,
    };
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        waiting: [],
        answer: [
          askingTask(taskId(8), { troubles: [seen] }),
          taskWire({
            id: taskId(7),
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
    // Stopped on nothing the person has to see to.
    expect(statusItems(BAR_PAGE).map((one) => one.id)).not.toContain(
      "orchestrator.trouble-stopped",
    );
    toGraph();
    const open = (id: number) => {
      fireEvent.click(
        document.querySelector<HTMLElement>(`[data-task-id="${String(id)}"]`)!,
      );
      return document.querySelector<HTMLElement>(
        ".orchestrator-graph-popover",
      )!;
    };
    const popover = open(7);
    expect(
      popover.querySelector('.orchestrator-trouble[data-trouble-id="2"]'),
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
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(1), {
            // Raised by DevHub: its line of where it came from, as a report's.
            escalations: [
              questionWire({
                id: escalationId(1),
                taskId: taskId(1),
                origin: "devhub",
                subject: "",
              }),
            ],
          }),
          askingTask(taskId(41), {
            // A wire carrying both (never sent so): what stands is the
            // report alone (`whatStands`).
            escalations: [
              questionWire({ id: escalationId(2), taskId: taskId(41) }),
            ],
            troubles: [
              {
                id: troubleId(4),
                blocking: true,
                origin: "member",
                title: "devhub が読めない",
                markdown: "読めない: **太字**",
                at: NOW - 60_000,
              },
            ],
          }),
        ],
      }),
    });
    toGraph();
    // The shape of a raised thing, as both kinds draw it: what sits where
    // (its number aside: an escalation's !N chip, a trouble's in its label).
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
    // The escalation's shape, on task 1's popover.
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="1"]')!);
    const asked = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    expect(reports(asked)).toEqual([{ kind: "escalation", tag: "SECTION" }]);
    const escalationShape = shape(
      asked.querySelector('.orchestrator-report[data-kind="escalation"]')!,
    );
    // Another node's click moves the popover there.
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-task-id="41"]')!,
    );
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    expect(reports(popover)).toEqual([{ kind: "trouble", tag: "SECTION" }]);
    const trouble = popover.querySelector(
      '.orchestrator-report[data-kind="trouble"]',
    )!;
    expect(shape(trouble)).toEqual(escalationShape);
    // Its body is Markdown, drawn as an escalation's is.
    expect(
      trouble.querySelector(".orchestrator-entry-body strong"),
    ).toHaveTextContent("太字");
    // What marks it: its label with its own number, in the danger's colour.
    expect(
      trouble.querySelector(".orchestrator-report-kind"),
    ).toHaveTextContent(/^困りごと 4$/u);
    expect(trouble.querySelector(".orchestrator-card-id")).toBeNull();
    // 「閉じる」: one click, the report's special action, nothing typed.
    fireEvent.click(
      within(
        popover.querySelector<HTMLElement>(".orchestrator-popover-foot")!,
      ).getByRole("button", { name: "閉じる" }),
    );
    expect(handleTrouble).toHaveBeenCalledWith(4, "close");
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(popover, { key: "Escape" });
    act(() => {
      moveTo(taskId(41));
    });
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(reports(page)).toEqual([{ kind: "trouble", tag: "ARTICLE" }]);
    const troublePage = shape(
      page.querySelector('.orchestrator-report[data-kind="trouble"]')!,
    );
    act(() => {
      moveTo(taskId(1));
    });
    const other = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(reports(other)).toEqual([{ kind: "escalation", tag: "ARTICLE" }]);
    expect(
      shape(
        other.querySelector('.orchestrator-report[data-kind="escalation"]')!,
      ),
    ).toEqual(troublePage);
  });

  // 「完了、直してほしいとかと同じスタイルで
  // 来てくれる想定」. A trouble is laid out as an escalation is, wherever
  // either is drawn: the popover's head names it beside the task, its facts
  // say what it is, who raised it and when; its card holds no buttons; its
  // buttons are the quick replies over the composer at the popover's foot,
  // and on the task page the composer under its card — differing only in
  // the words (kind label, number, which buttons).
  it("lays a trouble out exactly as a 完了 or 直してほしい escalation: head, facts, card, quick replies over the composer — the popover and the task page alike", () => {
    lessMotion();
    (window.devhub as { handleTrouble?: unknown }).handleTrouble = vi.fn(() =>
      Promise.resolve(),
    );
    const trouble = (
      id: TroubleId,
      over: Partial<NonNullable<TaskWire["troubles"]>[number]>,
    ) => ({
      id,
      blocking: true,
      origin: "member" as const,
      title: `不具合 ${String(id)}`,
      markdown: "本文",
      at: NOW - 60_000,
      ...over,
    });
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          askingTask(taskId(11), {
            escalations: [
              questionWire({
                id: escalationId(11),
                taskId: taskId(11),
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
          askingTask(taskId(12), {
            escalations: [
              questionWire({
                id: escalationId(12),
                taskId: taskId(12),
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
            id: taskId(13),
            state: "answer",
            troubles: [trouble(troubleId(3), {})],
          }),
          taskWire({
            id: taskId(14),
            state: "answer",
            troubles: [
              trouble(troubleId(4), { origin: "devhub", ranOut: true }),
            ],
          }),
          taskWire({
            id: taskId(15),
            state: "answer",
            troubles: [
              trouble(troubleId(5), { blocking: false, about: taskId(3) }),
            ],
          }),
        ],
      }),
    });
    toGraph();
    // What sits where, with the words left out: each region in order, the
    // head's number as its pattern, the facts' first term as what it is.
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
        // No button of its own but its composer's: its actions are its
        // quick replies.
        cardButtons: [...card.querySelectorAll("button")].filter(
          (one) =>
            one.closest(".orchestrator-composer") === null &&
            one.closest(".orchestrator-entry-body") === null,
        ).length,
        composerPlace: composer.parentElement!.className,
        // Each quick reply's look (as a set: which buttons, and how many,
        // are the words that differ).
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
    const popover = (task: TaskId) => {
      fireEvent.click(
        document.querySelector<HTMLElement>(
          `[data-task-id="${String(task)}"]`,
        )!,
      );
      const shown = document.querySelector<HTMLElement>(
        ".orchestrator-graph-popover",
      )!;
      const drawn = skeleton(shown);
      fireEvent.keyDown(shown, { key: "Escape" });
      return drawn;
    };
    const done = popover(taskId(11));
    expect(done.replies).toEqual(["mac-button orchestrator-option"]);
    expect(done.head).toBe("%N");
    for (const task of [12, 13, 14, 15]) {
      const drawn = popover(taskId(task));
      expect(drawn).toEqual(done);
    }
    // The task page: the card, and the composer under it, alike.
    const page = (task: TaskId) => {
      act(() => {
        moveTo(task);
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
    const donePage = page(taskId(11));
    expect(donePage).toEqual({
      card: "ARTICLE",
      composer: false,
      replies: ["mac-button orchestrator-option"],
      cardButtons: 0,
    });
    for (const task of [12, 13, 14, 15])
      expect(page(taskId(task))).toEqual(donePage);
  });
});

describe("a task stopped on a trouble", () => {
  it("says so on its node, by the failed mark and its own words; a question, or a report apart from it, does not", () => {
    const trouble = (
      id: TroubleId,
      over: Partial<NonNullable<TaskWire["troubles"]>[number]>,
    ) => ({
      id,
      blocking: true,
      origin: "member" as const,
      title: `不具合 ${String(id)}`,
      markdown: "本文",
      at: NOW - 60_000,
      ...over,
    });
    mount(
      {
        ...BOARD,
        tasks: regrouped(BOARD, {
          answer: [
            taskWire({
              id: taskId(13),
              state: "answer",
              troubles: [trouble(troubleId(3), {})],
            }),
            taskWire({
              id: taskId(15),
              state: "answer",
              troubles: [
                trouble(troubleId(5), { blocking: false, about: taskId(3) }),
              ],
            }),
            askingTask(taskId(9), {}),
          ],
        }),
      },
      [],
    );
    const stateOf = (id: number) =>
      document.querySelector<HTMLElement>(
        `[data-task-id="${String(id)}"] .orchestrator-node-head .mac-status`,
      )!;
    expect(stateOf(13)).toHaveAttribute("data-status", "failed");
    expect(stateOf(13)).toHaveTextContent("困りごとで停止中");
    for (const id of [15, 9]) {
      expect(stateOf(id)).toHaveAttribute("data-status", "asking");
      expect(stateOf(id)).not.toHaveTextContent("困りごと");
    }
    expect(troubleStopped(taskWire({ id: taskId(1), state: "answer" }))).toBe(
      false,
    );
  });
});
