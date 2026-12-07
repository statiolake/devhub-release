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

async function leaderPane(leader = true) {
  const view = render(
    <ConversationPane
      agentId="leader"
      workspaceId="workspace-1"
      label="Leader"
      cli="Claude"
      appearance={undefined}
      hidden={false}
      leader={leader}
    />,
  );
  await act(async () => {
    attach({ transcript: LEADER, revision: 1, draft: "" });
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
  it("draws everything while off, and says so", async () => {
    await leaderPane();
    expect(shownIds()).toEqual(ALL);
    const toggle = screen.getByRole("switch", {
      name: "Hide the leaders’ reports",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText("The delivery leaders’ reports are shown."),
    ).toBeInTheDocument();
  });

  it("hides the reports and bare 「了解」 when on, with the count, and gives them back when off", async () => {
    await leaderPane();
    const toggle = screen.getByRole("switch", {
      name: "Hide the leaders’ reports",
    });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    // The person's words and the reply that says more stay.
    expect(shownIds()).toEqual(["p1", "a1", "t1", "a3", "t3"]);
    expect(
      screen.getByText("Hiding 3 leader reports and 2 bare 「了解」 replies."),
    ).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(shownIds()).toEqual(ALL);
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
        label="Member"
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
    expect(
      screen.getByText("Hiding 1 leader report and 1 bare 「了解」 reply."),
    ).toBeInTheDocument();
  });
});
