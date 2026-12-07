// @vitest-environment jsdom

/*
 * The main leader's pane with the leaders' reports band
 * (statiolake/project-items#130), drawn by the real `ConversationPane` and
 * `ConversationSurface` and laid out by DevHub's own Electron with the
 * page's stylesheets: the band is one line over the conversation, off and
 * on, light and dark. Captures each into `.spike/layout/fork-reports-*.png`.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { join } from "node:path";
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
import { LAYOUT_DIR, layOut, layoutCommand } from "../styles/layoutPage";
import { ConversationPane } from "./ConversationPane";

vi.mock("./AgentsContext", () => ({
  useAgents: () => ({
    reportFailure: () => undefined,
    repositoryStatus: { sequence: 0, workspaces: [] },
  }),
}));

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/shell.css",
  "shell/styles/macos.css",
  "shell/agents/agentsPage.css",
  "shell/conversation/conversation.css",
];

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
  vi.unstubAllGlobals();
  delete window.devhub;
});

/** The pane's markup with the band off and on, drawn as the page draws it. */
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
    <ConversationPane
      agentId="leader"
      workspaceId="workspace-1"
      label="Orchestrator"
      cli="Claude"
      appearance={undefined}
      hidden={false}
      leader
    />,
  );
  await act(async () => {
    attach({ transcript: LEADER, revision: 1, draft: "" });
  });
  const off = view.container.innerHTML;
  act(() => {
    fireEvent.click(screen.getByRole("switch"));
  });
  const on = view.container.innerHTML;
  return { off, on };
}

describe.skipIf(layoutCommand === undefined)(
  "the leaders' reports band, laid out",
  () => {
    it("is one line over the conversation, off and on, light and dark", async () => {
      const { off, on } = await drawnPane();
      expect(on).not.toContain("!12: 担当に渡した");
      expect(on).toContain("依存を task deps set で直しました");
      expect(off).toContain("!12: 担当に渡した");
      const pane = (html: string, shot: string, scheme: string) =>
        `<div data-shot="${shot}" style="color-scheme:${scheme};background:var(--canvas);width:560px;height:1100px;display:flex"><div class="surface-pool-entry" data-measure="" style="width:560px;height:1100px">${html}</div></div>`;
      const variants: Record<string, string> = {};
      for (const scheme of ["light", "dark"])
        for (const [state, html] of [
          ["off", off],
          ["on", on],
        ] as const)
          variants[`${state}-${scheme}`] = pane(
            html,
            `${state}-${scheme}`,
            scheme,
          );
      const { samples, log } = await layOut(
        "fork-reports",
        SHEETS,
        [{ name: "pane", variants }],
        "2",
        join(LAYOUT_DIR, "fork-reports"),
      );
      expect(samples, log).toBeDefined();
      for (const [name, measured] of Object.entries(samples![0]!.variants)) {
        const band = measured.parts[0]!;
        expect(band.height, name).toBeGreaterThan(10);
        expect(band.height, name).toBeLessThan(30);
      }
    }, 150_000);
  },
);
