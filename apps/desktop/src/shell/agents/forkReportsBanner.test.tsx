// @vitest-environment jsdom

/**
 * The main leader's band (statiolake/project-items#130): its switch hides
 * the delivery leaders' reports and the bare 「了解」 to each from what the
 * pane draws, says how many while it does, gives them back when turned off,
 * and is kept for the profile (`localStorage`). The person's own words and a
 * reply that says more are drawn either way.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transcript } from "../../model/conversation";
import type { ConversationAttachment } from "../../ipc/conversation";
import {
  assistant,
  put,
  transcriptOf,
  turnEnd,
  user,
} from "../conversation/transcriptFixtures";
import {
  ConversationPane,
  ForkReportsBanner,
  HIDE_FORK_REPORTS_KEY,
} from "./ConversationPane";

const drawn: Transcript[] = [];
vi.mock("../conversation/ConversationSurface", () => ({
  ConversationSurface: ({ transcript }: { transcript: Transcript }) => {
    drawn.push(transcript);
    return null;
  },
}));

const reportFailure = vi.fn();
vi.mock("./AgentsContext", () => ({
  useAgents: () => ({
    reportFailure,
    repositoryStatus: { sequence: 0, workspaces: [] },
  }),
}));

const REPORT =
  "[リーダー] DevHub が配信ごとのリーダーで処理した結果の要約です (処理済み: 憲章 4)。問題がなければ「了解」とだけ返す。\n[リーダー] !12: 担当に渡した";

const LEADER = transcriptOf([
  put(user("p1", "今日の優先度は？", "person")),
  put(assistant("a1", "%3 を先に進めます。")),
  put(turnEnd("t1")),
  put(user("r1", REPORT, "fork-summary")),
  put(assistant("a2", "了解")),
  put(turnEnd("t2")),
  put(user("r2", REPORT, "fork-summary")),
  put(assistant("a3", "了解。!12 は %4 に指示し直す。")),
  put(turnEnd("t3")),
  put(user("r3", REPORT, "fork-summary")),
  put(assistant("a4", "了解しました。")),
  put(turnEnd("t4")),
]);

let attach: (attachment: ConversationAttachment) => void = () => {};

beforeEach(() => {
  drawn.length = 0;
  window.localStorage.clear();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  window.devhub = {
    conversation: {
      attach: () =>
        new Promise<ConversationAttachment>((resolve) => {
          attach = resolve;
        }),
      detach: () => Promise.resolve(),
    },
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.devhub;
});

async function leaderPane(leader = true, transcript: Transcript = LEADER) {
  const view = render(
    <ConversationPane
      agentId="leader"
      workspaceId="workspace-1"
      label="リーダー"
      cli="Claude"
      appearance={undefined}
      hidden={false}
      leader={leader}
    />,
  );
  await act(async () => {
    attach({ transcript, revision: 1, draft: "" });
  });
  return view;
}

function shownIds(): string[] {
  return drawn.at(-1)!.entries.map((entry) => entry.id);
}

const ALL = [
  "p1",
  "a1",
  "t1",
  "r1",
  "a2",
  "t2",
  "r2",
  "a3",
  "t3",
  "r3",
  "a4",
  "t4",
];

describe("the leaders' reports band", () => {
  it("draws everything while off, the switch alone saying so", async () => {
    await leaderPane();
    expect(shownIds()).toEqual(ALL);
    const toggle = screen.getByRole("switch", {
      name: "リーダーの報告を隠す",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    // No note beside the switch (#164): the band is the switch alone.
    expect(toggle.closest(".conversation-direct")).toHaveTextContent(
      /^リーダーの報告を隠す$/u,
    );
  });

  it("hides the reports and bare 「了解」 when on, with the count, and gives them back when off", async () => {
    await leaderPane();
    const toggle = screen.getByRole("switch", {
      name: "リーダーの報告を隠す",
    });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    // The person's words and the reply that says more stay.
    expect(shownIds()).toEqual(["p1", "a1", "t1", "a3", "t3"]);
    expect(toggle).toHaveAttribute("title", "報告 3 件と「了解」 2 件を非表示");
    expect(toggle.closest(".conversation-direct")).toHaveTextContent(
      /^リーダーの報告を隠す$/u,
    );
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(shownIds()).toEqual(ALL);
  });

  // A report written while the leader's turn runs is drawn as sending
  // until the CLI takes it: hidden there too, by its origin
  // (statiolake/project-items#169). The person's own message waits shown.
  it("hides a report still sending, by its origin, and counts it", async () => {
    const working = transcriptOf([
      put(user("p1", "今日の優先度は？", "person")),
      {
        type: "sending",
        sending: [
          { id: "s1", text: REPORT, images: [], origin: "fork-summary" },
          { id: "s2", text: "あとで %3 も見て", images: [], origin: "person" },
        ],
      },
    ]);
    await leaderPane(true, working);
    const sending = () => drawn.at(-1)!.sending.map((one) => one.id);
    expect(sending()).toEqual(["s1", "s2"]);
    const toggle = screen.getByRole("switch");
    fireEvent.click(toggle);
    expect(sending()).toEqual(["s2"]);
    expect(shownIds()).toEqual(["p1"]);
    expect(toggle).toHaveAttribute("title", "報告 1 件と「了解」 0 件を非表示");
  });

  it("is kept for the profile: a pane drawn again starts as it was left", async () => {
    const first = await leaderPane();
    fireEvent.click(screen.getByRole("switch"));
    expect(window.localStorage.getItem(HIDE_FORK_REPORTS_KEY)).toBe("1");
    first.unmount();
    drawn.length = 0;
    await leaderPane();
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(shownIds()).toEqual(["p1", "a1", "t1", "a3", "t3"]);
  });

  it("is not over an agent that is not the main leader and has no reports", async () => {
    render(
      <ConversationPane
        agentId="member"
        workspaceId="workspace-1"
        label="メンバー"
        cli="Claude"
        appearance={undefined}
        hidden={false}
      />,
    );
    await act(async () => {
      attach({
        transcript: transcriptOf([put(user("p", "了解", "person"))]),
        revision: 1,
        draft: "",
      });
    });
    expect(screen.queryByRole("switch")).toBeNull();
  });

  // statiolake/project-items#192: a member receives DevHub's own messages
  // too (its notices and events as `event`, what the orchestrator writes as
  // `orchestrator`), so "holds a hidden origin" is true of it. The band is
  // the main leader's by what the agent is, never by what its transcript
  // holds; and the person's choice made on the leader's pane hides nothing
  // on a member's, where there is no band to say so or undo it.
  it("is not over a member that holds DevHub's own messages, and hides nothing there", async () => {
    window.localStorage.setItem(HIDE_FORK_REPORTS_KEY, "1");
    await leaderPane(
      false,
      transcriptOf([
        put(user("e1", "[DevHub] !12 にコメントが付きました", "event")),
        put(assistant("m1", "了解")),
        put(turnEnd("t1")),
        put(user("o1", "[DevHub] 進捗がありません", "orchestrator")),
        put(assistant("m2", "確認します。")),
        put(turnEnd("t2")),
        put(user("w1", "テストも直して", "person-words")),
        put(turnEnd("t3")),
      ]),
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("リーダーの報告を隠す")).toBeNull();
    expect(shownIds()).toEqual([
      "e1",
      "m1",
      "t1",
      "o1",
      "m2",
      "t2",
      "w1",
      "t3",
    ]);
  });

  it("is the direct-talk band's band, its switch a keyboard button", () => {
    const toggle = vi.fn();
    const { container } = render(
      <ForkReportsBanner hiding={false} reports={0} acks={0} toggle={toggle} />,
    );
    const band = container.querySelector(".conversation-direct")!;
    expect(band).toHaveAttribute("data-band", "fork-reports");
    const button = screen.getByRole("switch");
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveClass("direct-switch");
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledWith(true);
  });

  it("says one of each in the singular", () => {
    render(<ForkReportsBanner hiding reports={1} acks={1} toggle={() => {}} />);
    expect(screen.getByRole("switch")).toHaveAttribute(
      "title",
      "報告 1 件と「了解」 1 件を非表示",
    );
  });
});
