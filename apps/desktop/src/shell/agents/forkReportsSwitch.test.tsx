// @vitest-environment jsdom

/*
 * The main leader's pane and its switch that hides the leaders' reports
 * (statiolake/project-items#130), drawn by the real `ConversationPane` and
 * `ConversationSurface`. The switch is the pane's item in the window's
 * status bar, on the right, and no band is drawn over the conversation.
 */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ConversationAttachment } from "../../ipc/conversation";
import { installResizeObserver } from "../conversation/surfaceTestKit";
import {
  assistant,
  put,
  transcriptOf,
  turnEnd,
  user,
} from "../conversation/transcriptFixtures";
import { StatusPage, resetStatus, statusItems } from "../statusBar/registry";
import { ConversationPane } from "./ConversationPane";

vi.mock("./AgentsContext", () => ({
  useAgents: () => ({
    reportFailure: () => undefined,
    repositoryStatus: { sequence: 0, workspaces: [] },
  }),
}));

const HEADER =
  "[リーダー] DevHub が配信ごとのリーダーで処理した結果の要約です (処理済み: 憲章 4)。問題がなければ「了解」とだけ返す。";

const LEADER = transcriptOf([
  put(user("p1", "今日の優先度は？ %3 と %5 のどちらを先に？", "person")),
  put(assistant("a1", "%3 を先に進めます。%5 は依存待ちです。")),
  put(turnEnd("t1")),
  put(
    user(
      "r1",
      `${HEADER}\n[リーダー] !12: 担当に渡した\n[リーダー] %7: レビュー待ちに戻した`,
      "fork-summary",
    ),
  ),
  put(assistant("a2", "了解")),
  put(turnEnd("t2")),
  put(
    user(
      "r2",
      `${HEADER}\n[リーダー] !14: %4 に指示した / リーダーへ: 依存が逆`,
      "fork-summary",
    ),
  ),
  put(assistant("a3", "了解。依存を task deps set で直しました。")),
  put(turnEnd("t3")),
  put(user("r3", `${HEADER}\n[リーダー] %9: CI を待つ`, "fork-summary")),
  put(assistant("a4", "了解しました。")),
  put(turnEnd("t4")),
  put(user("p2", "了解。では %3 を進めて", "person")),
  put(assistant("a5", "はい、%3 のメンバーに伝えました。")),
  put(turnEnd("t5")),
]);

let attach: (attachment: ConversationAttachment) => void = () => {};

beforeAll(installResizeObserver);

afterEach(() => {
  cleanup();
  resetStatus();
  vi.unstubAllGlobals();
  delete window.devhub;
});

/** The pane's markup with the switch off and on, drawn as the page draws it. */
async function drawnPane(): Promise<{ off: string; on: string }> {
  window.localStorage.clear();
  // What the surface asks of main answers nothing; no dictation.
  window.devhub = {
    conversation: {
      attach: () =>
        new Promise<ConversationAttachment>((resolve) => {
          attach = resolve;
        }),
      detach: () => Promise.resolve(),
      saveDraft: () => Promise.resolve(),
      cliDefaults: () => Promise.resolve(undefined),
      resolvePaths: (_cwd: string | undefined, paths: readonly string[]) =>
        Promise.resolve(paths.map(() => null)),
      readEmbedFile: () => Promise.resolve(null),
      embedSignature: () => Promise.resolve(null),
    },
  };
  const view = render(
    <StatusPage value="leader-pane">
      <ConversationPane
        agentId="leader"
        workspaceId="workspace-1"
        label="Orchestrator"
        cli="Claude"
        hidden={false}
        leader
      />
    </StatusPage>,
  );
  await act(async () => {
    attach({ transcript: LEADER, revision: 1, draft: "" });
  });
  const off = view.container.innerHTML;
  const item = () => {
    const found = statusItems("leader-pane").find(
      (one) => one.id === "conversation.fork-reports",
    );
    if (found === undefined) throw new Error("the pane registered no switch");
    return found;
  };
  expect(item()).toMatchObject({ side: "right", on: false });
  act(() => {
    item().press?.();
  });
  expect(item().on).toBe(true);
  const on = view.container.innerHTML;
  return { off, on };
}

describe("the switch that hides the leaders' reports", () => {
  it("is the pane's status bar item, and hides the reports and the bare 了解 while on", async () => {
    const { off, on } = await drawnPane();
    expect(on).not.toContain("!12: 担当に渡した");
    expect(on).toContain("依存を task deps set で直しました");
    expect(off).toContain("!12: 担当に渡した");
    // Nothing of it is drawn in the pane.
    expect(off).not.toContain('role="switch"');
  });
});
