// @vitest-environment jsdom

/**
 * How an Agent's row is laid out: what leads it, what follows on the same line,
 * and where its one mark is.
 *
 * The word that leads is the Agent's own — the title its program set — at the
 * size a row's name is set in, because the Agents under one Workspace are told
 * apart by what each is doing and not by being called "Claude" and "Codex".
 * What follows it, dimmed, is what tells two of them apart when the doing does
 * not: the ordinal, or a name somebody gave it. The bare kind word is dropped,
 * because it is the one fact on the row that nobody needs — it is what you
 * chose when you started the Agent, and there is a status mark in front of it.
 *
 * An Agent somebody named is the other way round: the name they gave it is
 * the word they will scan the column for, so it leads, and what the Agent is
 * doing follows it, dimmed. DevHub's own labels never count as a name somebody
 * gave — see `named` on the wire.
 *
 * An Agent that has said nothing leads with its name instead, because the line
 * is never empty.
 *
 * One mark, and it is the status. Unread is drawn *by* that mark and only when
 * the Agent is idle — see `unreadShows` — because an Agent that is working,
 * waiting or in error is already asking to be looked at.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloseWire, AppSnapshotWire } from "../../../ipc/appShell";
import type { AgentStatus } from "../../../model/agentStatus";
import type { SidebarValue } from "../../sidebar/SidebarContext";
import { SidebarContext } from "../../sidebar/SidebarContext";
import {
  ASLEEP_SENTENCE,
  CUT_SENTENCE,
  CUT_WORD,
} from "../../../model/stoppedAgent";
import { Sidebar } from "./Sidebar";
import { closeDiagnosticLabel } from "../../../model/closeFailureWords";
import { ON_SCRATCH, SCRATCH_ID, scratchWorkspace } from "./scratch.fixture";
import { fakeOf } from "../../../model/fake.testKit";

window.devhub = {
  openModal: () => Promise.resolve(""),
  onFocusSidebar: () => () => undefined,
  // The Sidebar asks main for its tooltips now rather than drawing them
  // (`RowTooltip.tsx`), so every render of it reaches these three.
  onSidebarArea: () => () => undefined,
  onPromptCaches: () => () => undefined,
  onChordKeys: () => () => undefined,
  showTooltip: () => undefined,
  hideTooltip: () => undefined,
  releaseTooltip: () => undefined,
} as unknown as typeof window.devhub;

afterEach(cleanup);

function snapshotWithAgent(
  activity: string | undefined,
  unread: AgentStatus | undefined = undefined,
  close: CloseWire = { kind: "idle" },
): AppSnapshotWire {
  return {
    schemaVersion: 1,
    revision: 1,
    readiness: "ready",
    selection: { context: ON_SCRATCH },
    sidebar: { width: 248 },
    smartButtons: {},
    scratchWorkspaceId: SCRATCH_ID,
    workspaces: [
      scratchWorkspace(),
      {
        id: "w-1",
        label: "widget",
        location: { kind: "local" },
        root: "/projects/widget",
        displayRoot: "/projects/widget",
        key: "/projects/widget",
        state: { kind: "available" },
        pinned: true,
        close: { kind: "idle" },
        canCreateAgent: true,
        agents: [
          {
            id: "a-1",
            workspaceId: "w-1",
            profile: { id: "claude", kind: "claude", chosenModel: undefined },
            name: "Claude 1",
            ordinal: 1,
            drawn: { status: "working", unread: unread },
            close,
            activity,
          },
        ],
      },
    ],
  } as unknown as AppSnapshotWire;
}

function mount(
  activity: string | undefined,
  unread: AgentStatus | undefined = undefined,
  close: CloseWire = { kind: "idle" },
): void {
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch: vi.fn().mockResolvedValue(undefined),
    openLink: vi.fn(),
    agentProfiles: {
      availability: "available",
      // The kind word the row drops, as the row learns it: from the profile
      // the Agent was started from.
      profiles: [{ id: "claude", displayName: "Claude" }],
    },
    usageLimits: { clis: [] },
    repositoryStatus: { workspaces: [] },
    appearance: undefined,
    board: undefined,
  });
  render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={snapshotWithAgent(activity, unread, close)} />
    </SidebarContext.Provider>,
  );
}

/** The same row, with a name and a status of the test's choosing. */
function mountNamed(
  displayName: string,
  activity: string | undefined,
  status: AgentStatus = "working",
  unread: AgentStatus | undefined = undefined,
  /** Whether a person gave it `displayName`, rather than DevHub. */
  named = false,
): void {
  const value = fakeOf<SidebarValue>("SidebarValue", {
    dispatch: vi.fn().mockResolvedValue(undefined),
    openLink: vi.fn(),
    agentProfiles: {
      availability: "available",
      profiles: [{ id: "claude", displayName: "Claude" }],
    },
    usageLimits: { clis: [] },
    repositoryStatus: { workspaces: [] },
    appearance: undefined,
    board: undefined,
  });
  const snapshot = snapshotWithAgent(activity, unread);
  const withAgent = {
    ...snapshot,
    workspaces: snapshot.workspaces.map((workspace) => ({
      ...workspace,
      agents: workspace.agents.map((agent) => ({
        ...agent,
        name: displayName,
        drawn: { status, unread },
        ...(named ? { named: true } : {}),
      })),
    })),
  } as unknown as AppSnapshotWire;
  render(
    <SidebarContext.Provider value={value}>
      <Sidebar snapshot={withAgent} />
    </SidebarContext.Provider>,
  );
}

/** The same row, for an Agent a person gave `displayName` to. */
function mountGivenName(
  displayName: string,
  activity: string | undefined,
  status: AgentStatus = "working",
): void {
  mountNamed(displayName, activity, status, undefined, true);
}

/** An Agent that is idle, which is the one state unread is drawn in. */
function mountIdle(unread: AgentStatus | undefined): void {
  mountNamed("Claude 1", undefined, "idle", unread);
}

/** What an Agent row leads with, and what follows it on the same line. */
function agentLines(): {
  readonly leading: string | undefined;
  readonly after: string | undefined;
} {
  const row = document.querySelector(".agent-row");
  const after = [
    row?.querySelector(".row-name")?.textContent,
    row?.querySelector(".row-note")?.textContent,
  ].filter((part) => part !== null && part !== undefined);
  return {
    leading: row?.querySelector(".row-label")?.textContent ?? undefined,
    after: after.length > 0 ? after.join(" ") : undefined,
  };
}

/** Which state the row's one status mark says (`StatusMark`). */
function statusGlyph(): string | null | undefined {
  return document
    .querySelector(".agent-row .mac-status")
    ?.getAttribute("data-status");
}

describe("what an Agent's row leads with", () => {
  it("leads with its name, and says what it is doing after it", () => {
    mount("Reading the reconciler");
    expect(agentLines()).toEqual({
      leading: "Claude 1",
      after: "Reading the reconciler",
    });
  });

  it("says all of it in the row's accessible name, kind word included", () => {
    mountNamed("Claude", "Reading the reconciler");
    expect(
      screen.getByRole("button", {
        name: /Claude[\s\S]*Reading the reconciler/u,
      }),
    ).toBeInTheDocument();
  });

  it("leads with its name when the Agent has said nothing", () => {
    mount(undefined);
    // Nothing after it: the name is the leading word, and repeating it would
    // be the row saying one thing twice.
    expect(agentLines()).toEqual({ leading: "Claude 1", after: undefined });
  });
});

/**
 * A name somebody gave an Agent leads its row.
 *
 * It was given to tell this Agent from the rest, so it is the word a person
 * scans the column for; what the Agent is doing is still on the row, after it
 * and dimmed, where the name used to be.
 */
describe("what a row leads with when somebody named the Agent", () => {
  it("leads with the name, and puts what it is doing after it", () => {
    mountGivenName("Investigator", "Reading the reconciler");
    expect(agentLines()).toEqual({
      leading: "Investigator",
      after: "Reading the reconciler",
    });
  });

  it("leads with the name alone while the Agent has said nothing", () => {
    mountGivenName("Investigator", undefined);
    expect(agentLines()).toEqual({ leading: "Investigator", after: undefined });
  });

  /**
   * Named is a fact about who chose the words, not about the words. A person
   * who renamed an Agent "Claude" chose that, so it leads like any other
   * name — and is not dropped as the kind word, which is DevHub's rule for
   * DevHub's own label.
   */
  it("keeps a given name that happens to be the kind word", () => {
    mountGivenName("Claude", "Reading the reconciler");
    expect(agentLines()).toEqual({
      leading: "Claude",
      after: "Reading the reconciler",
    });
  });

  /** Whoever gave the name: a row is found by it. */
  it("leads with the name DevHub gave, too", () => {
    mountNamed("Claude 2", "Reading the reconciler");
    expect(agentLines()).toEqual({
      leading: "Claude 2",
      after: "Reading the reconciler",
    });
  });

  it("says the name first in the row's accessible name, and the doing too", () => {
    mountGivenName("Investigator", "Reading the reconciler");
    const name =
      document
        .querySelector(".agent-row .sidebar-context-button")
        ?.getAttribute("aria-label") ?? "";
    expect(name.split("\n")[0]).toBe("Investigator");
    expect(name).toContain("Reading the reconciler");
  });

  /**
   * The tooltip leads the way the row does, and carries the second thing too:
   * on the rail it is the only place left to read what a named Agent is doing.
   */
  it("leads the tooltip with the name, and what it is doing after it", () => {
    mountGivenName("Investigator", "Reading the reconciler");
    expect(agentTooltip()).toEqual([
      { icon: "statusWorking", text: "Investigator", tone: "working" },
      { text: "Reading the reconciler", style: "muted" },
    ]);
  });

  it("is the name alone in the tooltip while the Agent has said nothing", () => {
    mountGivenName("Investigator", undefined, "idle");
    expect(agentTooltip()).toEqual([
      { icon: "statusIdle", text: "Investigator", tone: "idle" },
    ]);
  });
});

/** The lines the Agent row hands the tooltip page.
 *
 * Off the row, which is what the tooltip is about and what the pointer is on
 * in both states — and in the rail it is the only element that has a box to be
 * beside, because there an Agent's select button holds nothing at all.
 */
function agentTooltip(): unknown {
  return JSON.parse(
    document.querySelector(".agent-row")?.getAttribute("data-tooltip-lines") ??
      "[]",
  );
}

/**
 * An Agent's tooltip is short, where a Workspace's is a list: what the rail
 * cuts off, its name and what it is doing, and what its row has no room to say.
 */
describe("what an Agent's tooltip says", () => {
  it("is the row's mark and name, and what it is doing", () => {
    mount("Reading the reconciler");
    expect(agentTooltip()).toEqual([
      { icon: "statusWorking", text: "Claude 1", tone: "working" },
      { text: "Reading the reconciler", style: "muted" },
    ]);
  });

  it("falls back to the Agent's name the way the row does", () => {
    mountNamed("Claude 1", undefined, "idle");
    expect(agentTooltip()).toEqual([
      { icon: "statusIdle", text: "Claude 1", tone: "idle" },
    ]);
  });

  /** The unread mark is the row's mark, so it is the tooltip's mark too. */
  it("wears the unread mark and its colour when the row does", () => {
    mountIdle("waiting");
    expect(agentTooltip()).toEqual([
      { icon: "statusUnread", text: "Claude 1", tone: "waiting" },
    ]);
  });

  /**
   * And the reader keeps everything. The box is cut down because the person
   * reading it can see the mark and the row; a screen reader can see neither,
   * so the accessible name is still the whole list of facts in words.
   */
  it("leaves the row's accessible name whole", () => {
    mountNamed("Claude 1", "Reading the reconciler", "waiting");
    const name =
      document
        .querySelector(".agent-row .sidebar-context-button")
        ?.getAttribute("aria-label") ?? "";
    expect(name).toContain("Claude 1");
    expect(name).toContain("回答待ち エージェント");
    expect(name).toContain("Reading the reconciler");
  });
});

/**
 * Where an Agent's mark is: the one leading column every row has, before any
 * depth, so that every Agent's status is at the same x as its Workspace's
 * folder and as every other status in the list. The marks used to sit after
 * the indent, which stepped them right as the tree went deeper and left no
 * column to run an eye down; then they sat in a gutter of their own in front
 * of the glyph column, which was two leading columns to say one thing.
 */
describe("the column an Agent's status is in", () => {
  it("is the row's one icon column, outside the row's own button", () => {
    mount("Reading the reconciler");
    const row = document.querySelector(".agent-row");
    expect(row?.querySelector(".row-glyph > .mac-status")).toBeInTheDocument();
    expect(
      row?.querySelector(".sidebar-context-button .mac-status"),
    ).toBeNull();
  });

  /** The same column on a Workspace row, with that row's own mark in it. One
      column and one mark per row is what makes the collapse to the rail a
      subtraction: the connector and the words come off, the icon does not
      move. */
  it("is the column a Workspace draws its folder in", () => {
    mount("Reading the reconciler");
    const glyph = document.querySelector(
      ".workspace-row:not(.is-scratch) .row-glyph",
    );
    expect(glyph).toBeInTheDocument();
    expect(glyph?.querySelector("svg")).toBeInTheDocument();
    expect(document.querySelector(".row-rail")).toBeNull();
  });
});

describe("how an Agent says it has not been read", () => {
  /**
   * One mark, not two. The dot used to sit in the row's leading rail beside
   * the status glyph, which is two marks about one Agent in a column sixteen
   * pixels wide — and the second one only ever added anything in one case.
   */
  it("is the status mark itself when the Agent finished while nobody looked", () => {
    mountIdle("idle");
    expect(statusGlyph()).toBe("unread");
    expect(document.querySelectorAll(".agent-row .mac-status")).toHaveLength(1);
  });

  /**
   * The case the second mark was for, and the reason it is gone: an Agent that
   * is waiting is already asking to be looked at, in its own colour, and a dot
   * beside it only said "and also look at it".
   */
  it("leaves a busy Agent's own mark alone, unread or not", () => {
    mount("Reading the reconciler", "waiting");
    expect(statusGlyph()).toBe("working");
  });

  /**
   * Unread says nothing will move until you act, and an Agent with background
   * tasks still working is still moving: one already unread wears its own
   * background mark until it comes to rest.
   */
  it("leaves an Agent working in the background its own mark, unread or not", () => {
    mountNamed("Claude 1", undefined, "background", "idle");
    expect(statusGlyph()).toBe("background");
    expect(document.querySelector(".agent-row .mac-status")).toHaveAttribute(
      "aria-label",
      "バックグラウンド",
    );
  });

  it("draws the ordinary idle mark when there is nothing owed", () => {
    mountIdle(undefined);
    expect(statusGlyph()).toBe("idle");
  });

  /** And says so, for the reader who cannot see which mark it is. */
  it("says unread in the mark's own label, and only then", () => {
    mountIdle("waiting");
    expect(document.querySelector(".agent-row .mac-status")).toHaveAttribute(
      "aria-label",
      "待機、未読",
    );
    cleanup();
    mount("Reading the reconciler", "waiting");
    expect(document.querySelector(".agent-row .mac-status")).toHaveAttribute(
      "aria-label",
      "処理中",
    );
  });
});

/**
 * A stop that failed says why.
 *
 * DevHub computes a diagnostic when a stop fails and used to keep it: the tag
 * alone crossed the wire, so the row could say the Agent would not stop and
 * never why. The reason now crosses with the state that carries it, and the
 * row states it in the same vocabulary every other reason is stated in.
 */
describe("an Agent that would not stop", () => {
  it("says why on the row, not merely that the stop failed", () => {
    mount(undefined, undefined, {
      kind: "failed",
      step: "agents",
      diagnostic: "close_agents_unknown",
    });
    expect(agentLines().after).toContain(
      closeDiagnosticLabel("close_agents_unknown"),
    );
    expect(agentLines().after).not.toBe("Stop failed");
  });

  it("says in the row's tooltip that the stop is a retry, and nothing on a first stop", () => {
    const tip = () =>
      JSON.parse(
        document
          .querySelector(".agent-row")
          ?.getAttribute("data-tooltip-lines") ?? "[]",
      ) as { icon?: string; text: string; style?: string }[];
    mount(undefined, undefined, {
      kind: "failed",
      step: "agents",
      diagnostic: "close_agents_unknown",
    });
    // The stop button has no hover of its own; the row's tooltip says it.
    expect(
      screen.getByRole("button", { name: /^「.*」を閉じる$/ }),
    ).not.toHaveAttribute("data-tooltip");
    expect(tip()).toContainEqual({
      icon: "statusError",
      text: `閉じる処理を再試行: エージェントを閉じる途中で閉じる処理が止まりました。${closeDiagnosticLabel("close_agents_unknown")}`,
      style: "danger",
    });
    cleanup();
    mount(undefined);
    expect(
      screen.getByRole("button", { name: /^「.*」を閉じる$/ }),
    ).not.toHaveAttribute("data-tooltip");
    expect(JSON.stringify(tip())).not.toContain("再試行");
  });

  it("says it in the row's accessible name too", () => {
    mount(undefined, undefined, {
      kind: "failed",
      step: "agents",
      diagnostic: "close_agents_unknown",
    });
    expect(
      screen.getByRole("button", {
        name: new RegExp(closeDiagnosticLabel("close_agents_unknown")),
      }),
    ).toBeInTheDocument();
  });
});

/**
 * An Agent under the orchestrator's management that stands among the person's
 * own rows, in direct talk with them, is told apart by its whole
 * row — a pale wash of the accent (`.agent-row.is-managed`) — not by a mark
 * after its words; the tooltip still says it in words.
 */
describe("an Agent the orchestrator manages", () => {
  function mountManaged(managed: boolean): void {
    const value = fakeOf<SidebarValue>("SidebarValue", {
      dispatch: vi.fn().mockResolvedValue(undefined),
      openLink: vi.fn(),
      agentProfiles: {
        availability: "available",
        profiles: [{ id: "claude", displayName: "Claude" }],
      },
      usageLimits: { clis: [] },
      repositoryStatus: { workspaces: [] },
      appearance: undefined,
      board: undefined,
    });
    const snapshot = snapshotWithAgent(undefined);
    const withAgent = {
      ...snapshot,
      workspaces: snapshot.workspaces.map((workspace) => ({
        ...workspace,
        agents: workspace.agents.map((agent) => ({
          ...agent,
          ...(managed ? { managed: true, direct: true } : {}),
        })),
      })),
    } as unknown as AppSnapshotWire;
    render(
      <SidebarContext.Provider value={value}>
        <Sidebar snapshot={withAgent} />
      </SidebarContext.Provider>,
    );
  }

  it("tints the row and draws no mark for it", () => {
    mountManaged(true);
    const row = document.querySelector(".agent-row");
    expect(row).toHaveClass("is-managed");
    expect(row?.querySelector(".row-agent-marks")).toBeNull();
    expect(row?.getAttribute("data-tooltip-lines")).toContain(
      "Orchestrator が管理",
    );
  });

  it("leaves an Agent the person started plain", () => {
    mountManaged(false);
    const row = document.querySelector(".agent-row");
    expect(row).not.toHaveClass("is-managed");
    expect(row?.getAttribute("data-tooltip-lines")).not.toContain(
      "Orchestrator が管理",
    );
  });
});

/**
 * An Agent whose idle CLI DevHub stopped is still the Agent it was: its name and
 * its words stay; its mark is quieter.
 */
describe("an Agent that is asleep", () => {
  function mountAsleep(asleep: boolean, turnCut = false, loops = false): void {
    const value = fakeOf<SidebarValue>("SidebarValue", {
      dispatch: vi.fn().mockResolvedValue(undefined),
      openLink: vi.fn(),
      agentProfiles: {
        availability: "available",
        profiles: [{ id: "claude", displayName: "Claude" }],
      },
      usageLimits: { clis: [] },
      repositoryStatus: { workspaces: [] },
      appearance: undefined,
      board: undefined,
    });
    const snapshot = snapshotWithAgent("Reading the reconciler");
    const withAgent = {
      ...snapshot,
      workspaces: snapshot.workspaces.map((workspace) => ({
        ...workspace,
        agents: workspace.agents.map((agent) => ({
          ...agent,
          drawn: { status: "idle", unread: undefined },
          ...(asleep ? { asleep: true } : {}),
          ...(turnCut ? { turnCut: true } : {}),
          ...(loops ? { loop: "CI を見る" } : {}),
        })),
      })),
    } as unknown as AppSnapshotWire;
    render(
      <SidebarContext.Provider value={value}>
        <Sidebar snapshot={withAgent} />
      </SidebarContext.Provider>,
    );
  }

  it("keeps its words and name, its mark quieter, and the tooltip says it", () => {
    mountAsleep(true);
    expect(agentLines()).toEqual({
      leading: "Claude 1",
      after: "Reading the reconciler",
    });
    expect(document.querySelector(".agent-row .row-model")).toBeNull();
    expect(
      document.querySelector(".agent-row .row-glyph[data-asleep]"),
    ).not.toBeNull();
    expect(
      document.querySelector(".agent-row")?.getAttribute("data-tooltip-lines"),
    ).toContain(ASLEEP_SENTENCE);
  });

  it("says it in the row's accessible name too", () => {
    mountAsleep(true);
    expect(
      screen.getByRole("button", {
        name: /Reading the reconciler[\s\S]*スリープ中/u,
      }),
    ).toBeInTheDocument();
  });

  it("says instead that it was stopped in the middle of a turn, on the row and in its name", () => {
    mountAsleep(true, true);
    const badges = document.querySelectorAll(".agent-row .cut-tag");
    expect(document.querySelector("[data-asleep]")).toBeNull();
    expect([...badges].map((badge) => badge.textContent)).toEqual([CUT_WORD]);
    expect(badges[0]).toHaveAttribute("title", CUT_SENTENCE);
    expect(
      screen.getByRole("button", {
        name: new RegExp(`Reading the reconciler[\\s\\S]*${CUT_WORD}`, "u"),
      }),
    ).toBeInTheDocument();
  });

  it("has the mark of a loop it is on, and says it", () => {
    mountAsleep(true, false, true);
    expect(document.querySelectorAll(".row-agent-mark")).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: /繰り返し中/u }),
    ).toBeInTheDocument();
  });

  it("has its mark as ever while it runs", () => {
    mountAsleep(false);
    expect(document.querySelector("[data-asleep]")).toBeNull();
  });
});
