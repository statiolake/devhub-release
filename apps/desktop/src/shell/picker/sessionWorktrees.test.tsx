// @vitest-environment jsdom

/**
 * Earlier sessions of the repository's other worktrees, and the names their
 * Agents were given, in the two resume lists: New Agent's earlier sessions
 * and `/resume`.
 *
 * A session of another worktree says which branch and worktree it ran in, and
 * taking it goes on with it *there* — never in the Workspace the list was
 * asked for. A session whose Agent somebody named leads with that name, and
 * still says what the CLI called it.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerValue } from "./PickerContext";
import { PickerContext } from "./PickerContext";
import { AgentPicker } from "./AgentPicker";
import { SessionPicker } from "../components/shell/SessionPicker";
import type { PastSessionWire } from "../../ipc/contract";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const WORKSPACE = "550e8400-e29b-41d4-a716-446655440000";
const ROOT = "/projects/widget";
const PLACE = { kind: "local", path: ROOT };

const SESSIONS: readonly PastSessionWire[] = [
  {
    id: "s-here",
    title: "Write the README",
    cwd: ROOT,
    branch: "main",
    resumableHere: true,
    agentName: "Docs",
  },
  {
    id: "s-topic",
    title: "Refactor the parser",
    cwd: "/projects/widget_topic",
    resumableHere: false,
    worktree: {
      root: "/projects/widget_topic",
      branch: "topic",
      present: true,
    },
  },
  {
    id: "s-gone",
    title: "Old experiment",
    cwd: "/projects/widget_gone",
    resumableHere: false,
    worktree: { root: "/projects/widget_gone", branch: "old", present: false },
  },
];

/**
 * A session whose worktree was removed and whose branch was then deleted:
 * offered all the same, since the resume cuts the branch again.
 */
const LOST: PastSessionWire = {
  id: "s-lost",
  title: "Deleted branch",
  cwd: "/projects/widget_lost",
  resumableHere: false,
  worktree: {
    root: "/projects/widget_lost",
    branch: "deleted",
    present: false,
  },
};

function mountNewAgent(
  sessions: readonly PastSessionWire[] = SESSIONS,
  resumeSessionElsewhere = vi.fn().mockResolvedValue(undefined),
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const reportFailure = vi.fn();
  const onDismiss = vi.fn();
  const value = {
    dispatch,
    reportFailure,
    resumeSessionElsewhere,
    state: {
      status: "ready",
      snapshot: {
        workspaces: [
          {
            id: WORKSPACE,
            location: { kind: "local" },
            root: ROOT,
            agents: [],
          },
        ],
      },
    },
    listAgentSessions: vi.fn((_place: unknown, profileId: string) =>
      Promise.resolve(profileId === "claude" ? sessions : []),
    ),
    previewAgentSession: vi.fn().mockResolvedValue([]),
    agentProfiles: {
      availability: "available",
      sequence: 1,
      profiles: [
        {
          id: "claude",
          displayName: "Claude",
          kind: "claude",
          presentation: "tui",
          presentations: ["tui", "gui"],
        },
      ],
    },
  } as unknown as PickerValue;
  render(
    <PickerContext.Provider value={value}>
      <AgentPicker workspaceId={WORKSPACE} onDismiss={onDismiss} />
    </PickerContext.Provider>,
  );
  return { dispatch, resumeSessionElsewhere, onDismiss, reportFailure };
}

function optionNames(): string[] {
  return screen.getAllByRole("option").map((option) => {
    const title = option.querySelector(".mac-list-title")?.textContent ?? "";
    const detail = option.querySelector(".mac-list-subtitle")?.textContent;
    return detail === undefined ? title : `${title} | ${detail}`;
  });
}

describe("New Agent's earlier sessions", () => {
  it("lists the other worktrees' sessions with their branch and worktree, and a named Agent's by its name", async () => {
    mountNewAgent();
    await screen.findByRole("option", { name: /Refactor the parser/u });
    expect(optionNames()).toEqual([
      "新規 Claude セッション | New Claude Session",
      "Claude セッション: Docs | Claude Session · Write the README · main",
      "Claude セッション: Refactor the parser | Claude Session · topic（ワークツリー widget_topic）",
      "Claude セッション: Old experiment | Claude Session · old（ワークツリー widget_gone、削除済み — 再作成）",
    ]);
  });

  it("finds a session by its Agent's name or its worktree's branch", async () => {
    mountNewAgent();
    await screen.findByRole("option", { name: /Refactor the parser/u });
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "docs" },
    });
    expect(optionNames()[0]).toBe(
      "Claude セッション: Docs | Claude Session · Write the README · main",
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "topic" },
    });
    expect(optionNames()[0]).toMatch(/Refactor the parser/u);
  });

  it("goes on with another worktree's session there, not in this Workspace", async () => {
    const { dispatch, resumeSessionElsewhere, onDismiss } = mountNewAgent();
    fireEvent.click(
      await screen.findByRole("option", { name: /Old experiment/u }),
    );
    expect(resumeSessionElsewhere).toHaveBeenCalledWith({
      place: PLACE,
      profileId: "claude",
      session: "s-gone",
      worktree: {
        root: "/projects/widget_gone",
        branch: "old",
        present: false,
      },
      cwd: "/projects/widget_gone",
      presentation: "tui",
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalled();
  });

  it("offers a session whose worktree's branch is gone too, and hands it over to be made again there", async () => {
    const { dispatch, resumeSessionElsewhere, onDismiss } = mountNewAgent([
      ...SESSIONS,
      LOST,
    ]);
    const row = await screen.findByRole("option", { name: /Deleted branch/u });
    expect(row).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(row);
    expect(resumeSessionElsewhere).toHaveBeenCalledWith(
      expect.objectContaining({ session: "s-lost", worktree: LOST.worktree }),
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalled();
  });

  it("reports a resume there that failed, never dropping it", async () => {
    const failure = new Error("the machine did not answer");
    const { reportFailure } = mountNewAgent(
      SESSIONS,
      vi.fn().mockRejectedValue(failure),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: /Old experiment/u }),
    );
    await vi.waitFor(() => expect(reportFailure).toHaveBeenCalledWith(failure));
  });

  it("resumes this Workspace's own session in it, as before", async () => {
    const { dispatch, resumeSessionElsewhere } = mountNewAgent();
    fireEvent.click(await screen.findByRole("option", { name: /Docs/u }));
    expect(resumeSessionElsewhere).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "request_create_agent",
        resume: "s-here",
      }),
    );
  });
});

describe("/resume", () => {
  function mountResume() {
    const onChoose = vi.fn();
    const onChooseElsewhere = vi.fn();
    render(
      <SessionPicker
        title="セッションを再開"
        question="Which?"
        cli="Claude"
        source={{
          list: () => Promise.resolve([...SESSIONS, LOST]),
          preview: () => Promise.resolve([]),
        }}
        onChoose={onChoose}
        onChooseElsewhere={onChooseElsewhere}
        onCancel={vi.fn()}
      />,
    );
    return { onChoose, onChooseElsewhere };
  }

  it("offers another worktree's session, and hands it over to be gone on with there", async () => {
    const { onChoose, onChooseElsewhere } = mountResume();
    const topic = await screen.findByRole("option", {
      name: /Refactor the parser/u,
    });
    expect(topic).toHaveTextContent("topic（ワークツリー widget_topic）");
    fireEvent.click(topic);
    expect(onChooseElsewhere).toHaveBeenCalledWith(SESSIONS[1]);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("offers a session whose worktree's branch is gone too, saying the worktree is made again", async () => {
    const { onChoose, onChooseElsewhere } = mountResume();
    const row = await screen.findByRole("option", { name: /Deleted branch/u });
    expect(row).not.toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveTextContent(
      "deleted（ワークツリー widget_lost、削除済み — 再作成）",
    );
    fireEvent.click(row);
    expect(onChooseElsewhere).toHaveBeenCalledWith(LOST);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("titles a named Agent's session by its name, and resumes it in place", async () => {
    const { onChoose } = mountResume();
    fireEvent.click(await screen.findByRole("option", { name: /^Docs/u }));
    expect(onChoose).toHaveBeenCalledWith("s-here");
  });
});
