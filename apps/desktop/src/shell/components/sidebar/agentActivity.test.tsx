// @vitest-environment jsdom

import { tooltipLinesOf } from "../../tooltip/lines.testKit";
import { aWorkspaceId } from "../../../model/ids.testKit";
import { bareSnapshot } from "../../snapshot.fixture";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CloseWire, AppSnapshotWire } from "../../../ipc/appShell";
import type { AgentStatus } from "../../../model/agentStatus";
import {
  ASLEEP_SENTENCE,
  CUT_SENTENCE,
  CUT_WORD,
} from "../../../model/stoppedAgent";
import { closeDiagnosticLabel } from "../../../model/closeFailureWords";
import {
  agentRow,
  workspaceRow,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { sidebarBridge, sidebarValue, SidebarOf } from "./mount.testKit.js";

/** The kind word a row drops is its profile's name. */
const withClaude = () =>
  sidebarValue({
    agentProfiles: {
      availability: "available",
      profiles: [{ id: "claude", displayName: "Claude" }],
    },
  });

window.devhub = sidebarBridge();

afterEach(cleanup);

function snapshotWithAgent(
  activity: string | undefined,
  unread: AgentStatus | undefined = undefined,
  close: CloseWire = { kind: "idle" },
): AppSnapshotWire {
  return bareSnapshot({
    workspaces: [
      scratchWorkspace(),
      workspaceRow("w-1", "widget", {
        agents: [
          agentRow("a-1", aWorkspaceId("w-1"), {
            name: "Claude 1",
            ordinal: 1,
            drawn: { status: "working", unread: unread },
            close,
            activity,
          }),
        ],
      }),
    ],
  });
}

function mount(
  activity: string | undefined,
  unread: AgentStatus | undefined = undefined,
  close: CloseWire = { kind: "idle" },
): void {
  const value = withClaude();
  render(
    <SidebarOf
      value={value}
      snapshot={snapshotWithAgent(activity, unread, close)}
    />,
  );
}

function mountNamed(
  displayName: string,
  activity: string | undefined,
  status: AgentStatus = "working",
  unread: AgentStatus | undefined = undefined,
  named = false,
): void {
  const value = withClaude();
  const snapshot = snapshotWithAgent(activity, unread);
  const withAgent = bareSnapshot({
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
  });
  render(<SidebarOf value={value} snapshot={withAgent} />);
}

function mountGivenName(
  displayName: string,
  activity: string | undefined,
  status: AgentStatus = "working",
): void {
  mountNamed(displayName, activity, status, undefined, true);
}

/** Idle is the one state unread is drawn in. */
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
    expect(agentLines()).toEqual({ leading: "Claude 1", after: undefined });
  });
});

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

  /** A person who renamed an Agent "Claude" chose that. */
  it("keeps a given name that happens to be the kind word", () => {
    mountGivenName("Claude", "Reading the reconciler");
    expect(agentLines()).toEqual({
      leading: "Claude",
      after: "Reading the reconciler",
    });
  });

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

  it("leads the tooltip with the name, and what it is doing after it", () => {
    mountGivenName("Investigator", "Reading the reconciler");
    expect(agentTooltip()).toEqual([
      { status: "working", text: "Investigator" },
      { text: "Reading the reconciler", style: "muted" },
    ]);
  });

  it("is the name alone in the tooltip while the Agent has said nothing", () => {
    mountGivenName("Investigator", undefined, "idle");
    expect(agentTooltip()).toEqual([{ status: "idle", text: "Investigator" }]);
  });
});

function agentTooltip(): unknown {
  return tooltipLinesOf(document.querySelector(".agent-row"));
}

describe("what an Agent's tooltip says", () => {
  it("is the row's mark and name, and what it is doing", () => {
    mount("Reading the reconciler");
    expect(agentTooltip()).toEqual([
      { status: "working", text: "Claude 1" },
      { text: "Reading the reconciler", style: "muted" },
    ]);
  });

  it("falls back to the Agent's name the way the row does", () => {
    mountNamed("Claude 1", undefined, "idle");
    expect(agentTooltip()).toEqual([{ status: "idle", text: "Claude 1" }]);
  });

  it("wears the unread mark and its colour when the row does", () => {
    mountIdle("waiting");
    expect(agentTooltip()).toEqual([{ status: "unread", text: "Claude 1" }]);
  });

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

describe("the column an Agent's status is in", () => {
  it("is the row's one icon column, outside the row's own button", () => {
    mount("Reading the reconciler");
    const row = document.querySelector(".agent-row");
    expect(row?.querySelector(".row-glyph > .mac-status")).toBeInTheDocument();
    expect(
      row?.querySelector(".sidebar-context-button .mac-status"),
    ).toBeNull();
  });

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
  it("is the status mark itself when the Agent finished while nobody looked", () => {
    mountIdle("idle");
    expect(statusGlyph()).toBe("unread");
    expect(document.querySelectorAll(".agent-row .mac-status")).toHaveLength(1);
  });

  it("leaves a busy Agent's own mark alone, unread or not", () => {
    mount("Reading the reconciler", "waiting");
    expect(statusGlyph()).toBe("working");
  });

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
  });

  it("says in the row's tooltip that the stop is a retry, and nothing on a first stop", () => {
    const tip = () =>
      tooltipLinesOf(document.querySelector(".agent-row")) as {
        icon?: string;
        text: string;
        style?: string;
      }[];
    mount(undefined, undefined, {
      kind: "failed",
      step: "agents",
      diagnostic: "close_agents_unknown",
    });
    expect(
      screen.getByRole("button", { name: /^「.*」を閉じる$/ }),
    ).not.toHaveAttribute("data-tooltip");
    expect(tip()).toContainEqual({
      icon: "warning",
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

describe("an Agent the orchestrator manages", () => {
  function mountManaged(managed: boolean): void {
    const value = withClaude();
    const snapshot = snapshotWithAgent(undefined);
    const withAgent = bareSnapshot({
      ...snapshot,
      workspaces: snapshot.workspaces.map((workspace) => ({
        ...workspace,
        agents: workspace.agents.map((agent) => ({
          ...agent,
          ...(managed ? { managed: true, direct: true } : {}),
        })),
      })),
    });
    render(<SidebarOf value={value} snapshot={withAgent} />);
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

describe("an Agent that is asleep", () => {
  function mountAsleep(asleep: boolean, turnCut = false, loops = false): void {
    const value = withClaude();
    const snapshot = snapshotWithAgent("Reading the reconciler");
    const withAgent = bareSnapshot({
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
    });
    render(<SidebarOf value={value} snapshot={withAgent} />);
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
    expect(badges[0]!.closest("[data-tooltip-lines]")).toHaveAttribute(
      "data-tooltip-lines",
      expect.stringContaining(CUT_SENTENCE),
    );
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
