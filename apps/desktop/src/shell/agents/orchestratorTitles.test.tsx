// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { OrchestratorBoardWire } from "../../ipc/contract";
import { boardTitles, refWords } from "./orchestratorTitles";
import { taskWire, questionWire } from "./taskFixture";

const board = {
  answer: [
    taskWire({
      id: 7,
      title: "ログイン修正",
      escalations: [{ ...questionWire(), id: 12, title: "本番に出してよい?" }],
      pulls: [
        {
          url: "https://github.com/acme/app/pull/9",
          repo: "acme/app",
          number: 9,
          title: "Fix the login race",
        },
      ],
    }),
  ],
  inProgress: [],
  waiting: [],
  done: [],
  plan: {
    gates: [
      {
        id: 1,
        ref: "g1",
        state: "waiting",
        conditions: [
          {
            words: "issue-closed acme/app#5",
            short: "#5",
            full: "#5",
            item: {
              url: "https://github.com/acme/app/issues/5",
              kind: "issue",
              title: "Crash on start",
              state: "open",
            },
          },
        ],
        by: "devhub",
        after: [],
        before: [],
      },
    ],
  },
} as unknown as OrchestratorBoardWire;

describe("the board's titles", () => {
  it("finds tasks, questions, pull requests and gate items by id or URL", () => {
    const titles = boardTitles(board);
    expect(titles.task(7)).toBe("ログイン修正");
    expect(titles.escalation(12)).toBe("本番に出してよい?");
    const pull = titles.item("https://github.com/acme/app/pull/9/files");
    expect(pull?.kind === "pull" ? pull.pull.title : undefined).toBe(
      "Fix the login race",
    );
    const issue = titles.item("https://github.com/acme/app/issues/5");
    expect(issue?.kind === "issue" ? issue.issue.title : undefined).toBe(
      "Crash on start",
    );
    expect(boardTitles(board)).toBe(titles);
  });

  it("finds DevHub's alarm about no task by its number", () => {
    const { taskId: _taskId, ...alarm } = questionWire({
      id: 40,
      source: "alarm",
      origin: "devhub",
      kind: "devhub_bug",
      title: "カードを読めていない",
    });
    void _taskId;
    expect(boardTitles({ ...board, devhub: [alarm] }).escalation(40)).toBe(
      "カードを読めていない",
    );
  });

  it("titles !N and %N in words, and leaves an unknown one as it is", () => {
    render(
      <p data-testid="words">
        {refWords("!12 の対応 / %7 / !99", boardTitles(board))}
      </p>,
    );
    expect(screen.getByTestId("words")).toHaveTextContent(
      "本番に出してよい? (!12) の対応 / ログイン修正 (%7) / !99",
    );
  });
});
