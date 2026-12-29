// @vitest-environment jsdom

import { knownItem } from "../../model/github.testKit";
import { taskId, escalationId, gateId } from "../../model/orchestrationIds";
import {
  withQuestions,
  tasksIn,
  aGateWire,
} from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { boardTitles, refText, linkedRefs } from "./orchestratorTitles";
import { taskWire, questionWire } from "./task.fixture";
import { gateRef, nodeText } from "../../model/plan";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";

const board: OrchestratorBoardWire = {
  ...EMPTY_BOARD,
  tasks: [
    taskWire({
      id: taskId(7),
      title: "ログイン修正",
      escalations: [
        { ...questionWire(), id: escalationId(12), title: "本番に出してよい?" },
      ],
      pulls: [
        knownItem("https://github.com/acme/app/pull/9", {
          title: "Fix the login race",
        }),
      ],
    }),
  ],
  plan: {
    ...EMPTY_BOARD.plan,
    gates: [
      aGateWire({
        id: gateId(1),
        ref: nodeText(gateRef(gateId(1))),
        conditions: [
          {
            words: "issue-closed acme/app#5",
            short: "#5",
            full: "#5",
            item: knownItem("https://github.com/acme/app/issues/5", {
              title: "Crash on start",
            }),
          },
        ],
        by: "devhub",
      }),
    ],
  },
};

describe("the board's titles", () => {
  it("finds tasks, questions, pull requests and gate items by id or URL", () => {
    const titles = boardTitles(board);
    expect(titles.task(taskId(7))).toBe("ログイン修正");
    expect(titles.escalation(escalationId(12))).toBe("本番に出してよい?");
    const pull = titles.item("https://github.com/acme/app/pull/9/files");
    expect(pull?.title).toBe("Fix the login race");
    const issue = titles.item("https://github.com/acme/app/issues/5");
    expect(issue?.title).toBe("Crash on start");
    expect(boardTitles(board)).toBe(titles);
  });

  it("finds DevHub's escalation on its tracking task by its number", () => {
    const tracking = taskWire({
      id: taskId(30),
      title: "困りごと: カードを読めていない を追跡",
      state: "answer",
      escalations: [
        questionWire({
          id: escalationId(40),
          taskId: taskId(30),
          origin: "devhub",
          kind: "question",
          title: "カードを読めていない",
        }),
      ],
    });
    const titles = boardTitles(
      withQuestions(board, [...tasksIn(board, "answer"), tracking]),
    );
    expect(titles.escalation(escalationId(40))).toBe("カードを読めていない");
    expect(titles.task(taskId(30))).toBe(
      "困りごと: カードを読めていない を追跡",
    );
  });

  it("titles !N and %N in words, and leaves an unknown one as it is", () => {
    render(
      <p data-testid="words">
        {linkedRefs(
          "!12 の対応 / %7 / %7 [task.notice] / !99",
          boardTitles(board),
        )}
      </p>,
    );
    expect(screen.getByTestId("words")).toHaveTextContent(
      "本番に出してよい?（!12）の対応 / ログイン修正（%7） / ログイン修正（%7）[task.notice] / !99",
    );
    expect(refText("%7 [task.notice] の対応", boardTitles(board))).toBe(
      "ログイン修正（%7）[task.notice] の対応",
    );
  });
});
