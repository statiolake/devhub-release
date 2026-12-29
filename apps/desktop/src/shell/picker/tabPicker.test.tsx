// @vitest-environment jsdom

/**
 * Go to: the order it opens in, and where each row says it is.
 */

import { aTaskAgentWire } from "../../ipc/orchestratorBoard.testKit";
import { taskId } from "../../model/orchestrationIds";
import { aPageId, anAgentId } from "../../model/ids.testKit";
import type { PageId } from "../../model/pageId";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import type { WindowArrangementWire } from "../../ipc/window";
import { single } from "../../model/layoutTree";
import { taskWire } from "../agents/task.fixture";
import { PickerProvider } from "./PickerContext";
import { goToOrder, TabPicker } from "./TabPicker";
import {
  AGENT_ID,
  agentWire,
  installBridge,
  snapshotOf,
  updated,
  WORKSPACE_ID,
} from "./sheet.fixture";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const agent = (n: number, given: Parameters<typeof agentWire>[0] = {}) =>
  agentWire({
    id: anAgentId(`5d7fd0e2-2a0e-4a2b-9f3e-00000000000${String(n)}`),
    name: `agent ${String(n)}`,
    drawn: { status: "idle", unread: undefined },
    ...given,
  });
const to = (n: number) => ({ kind: "agent", agentId: agent(n).id }) as const;

const snapshot: AppSnapshotWire = {
  ...snapshotOf([
    agentWire({
      name: "here",
      drawn: { status: "waiting", unread: undefined },
    }),
    agent(1),
    agent(2, { drawn: { status: "idle", unread: "idle" } }),
    agent(3),
    agent(4, { drawn: { status: "waiting", unread: undefined } }),
    agent(5),
  ]),
  visited: [{ kind: "agent", agentId: AGENT_ID }, to(5), to(4), to(1)],
};

const tab = (id: PageId) => single({ id, of: "terminal", page: id }).tabs[0]!;
const arrangement = {
  state: {
    titleBar: "shown",
    sidebar: { width: 248, collapsed: false },
    surface: { kind: "scratch" },
    keyboard: "surface",
  },
  trees: [
    {
      editorKey: "e",
      workspaceId: WORKSPACE_ID,
      layout: { tabs: [tab(aPageId("p1")), tab(aPageId("p2"))], active: 0 },
    },
  ],
  sides: [],
  editors: [],
} as unknown as WindowArrangementWire;

describe("Go to", () => {
  it("opens on what waits, then where the person was, then the Sidebar's order, and last where they are", async () => {
    installBridge(
      {
        ...snapshot,
        workspaces: snapshot.workspaces.map((one) =>
          one.id === WORKSPACE_ID ? { ...one, displayRoot: "~/folderA" } : one,
        ),
      },
      {
        onWindowArrangement: () => () => undefined,
        onModals: () => () => undefined,
      },
    );
    render(
      <PickerProvider>
        <TabPicker onDismiss={() => undefined} />
      </PickerProvider>,
    );
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(8));
    const rows = screen.getAllByRole("option").map((row) => row.textContent);
    expect(
      rows.map((row) => /Scratch|agent \d|here|folderA/u.exec(row)?.[0]),
    ).toEqual([
      "agent 4",
      "agent 2",
      "agent 5",
      "agent 1",
      "Scratch",
      "folderA",
      "agent 3",
      "here",
    ]);
    expect(screen.getAllByRole("option")[0]).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(rows[5]).toContain("~/folderA");
  });

  it("finds tabs and tasks by name once something is typed, and goes to the one taken", async () => {
    const dispatch = vi.fn(() => Promise.resolve(updated(snapshot)));
    const paneAct = vi.fn(() => Promise.resolve());
    installBridge(
      {
        ...snapshot,
        workspaces: snapshot.workspaces.map((one) =>
          one.id === WORKSPACE_ID
            ? {
                ...one,
                terminalLabels: { p1: "npm run dev", p2: "vim · docs" },
              }
            : one,
        ),
      },
      {
        dispatch,
        paneAct,
        onOrchestratorBoard: (heard) => {
          heard({
            ...EMPTY_BOARD,
            tasks: [
              taskWire({ id: taskId(7), title: "npm の更新" }),
              taskWire({
                id: taskId(9),
                title: "担当のない調査",
                agents: [
                  aTaskAgentWire({
                    agentId: anAgentId("reviewer"),
                    name: "Codex 2",
                    live: false,
                    workspaceId: WORKSPACE_ID,
                  }),
                ],
              }),
              taskWire({
                id: taskId(8),
                title: "lint の警告",
                memberAgentId: anAgentId("gone"),
                agents: [
                  aTaskAgentWire({
                    agentId: anAgentId("gone"),
                    name: "Codex 1",
                    live: false,
                    workspaceId: WORKSPACE_ID,
                  }),
                ],
              }),
            ],
          });
          return () => undefined;
        },
        onWindowArrangement: (heard) => {
          heard(arrangement);
          return () => undefined;
        },
        onModals: () => () => undefined,
      },
    );
    const onDismiss = vi.fn();
    render(
      <PickerProvider>
        <TabPicker onDismiss={onDismiss} />
      </PickerProvider>,
    );
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(8));
    const type = (value: string) =>
      fireEvent.change(screen.getByRole("textbox"), { target: { value } });
    type("npm");
    const row = (name: RegExp) => screen.getByRole("option", { name });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(row(/npm run dev/u)).toHaveTextContent("タブ 1");
    expect(
      [...document.querySelectorAll(".mac-list-heading")].map(
        (one) => one.textContent,
      ),
    ).toEqual(expect.arrayContaining(["folderA", "Orchestrator"]));
    // A task whose member works in a Workspace stands under it.
    type("lint");
    expect(row(/lint の警告/u)).toBeInTheDocument();
    expect(document.querySelector(".mac-list-heading")).toHaveTextContent(
      "folderA",
    );
    // One with no member has nobody to stand under, whoever is bound.
    type("担当のない");
    expect(row(/担当のない調査/u)).toBeInTheDocument();
    expect(document.querySelector(".mac-list-heading")).toHaveTextContent(
      "Orchestrator",
    );
    // A Workspace's name finds the Workspace, not each of its tabs.
    type("folderA");
    expect(screen.queryByRole("option", { name: /npm run dev/u })).toBeNull();
    type("npm");
    fireEvent.click(row(/npm の更新/u));
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "show_orchestrator_view",
      view: { kind: "task", id: 7 },
      reason: "explicit",
    });
    cleanup();
    render(
      <PickerProvider>
        <TabPicker onDismiss={onDismiss} />
      </PickerProvider>,
    );
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(8));
    type("vim");
    fireEvent.click(row(/vim · docs/u));
    await waitFor(() => {
      expect(paneAct).toHaveBeenCalledWith(WORKSPACE_ID, ["focus", "p2"]);
    });
  });

  it("keeps the Sidebar's order where nothing waits and nowhere was been to", () => {
    const place = goToOrder(snapshotOf([agent(1), agent(2)]));
    expect(place(`agent:${agent(1).id}`)).toBe(place(`agent:${agent(2).id}`));
  });
});
