import { bareSnapshot } from "../../snapshot.fixture";
import { scratchWorkspace, workspaceRow } from "../../../ipc/appShell.testKit";
import type { AppSnapshotWire, WorkspaceWire } from "../../../ipc/appShell";
import { render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { vi } from "vitest";
import type { ShellBridge } from "../../../ipc/contract";
import type { OrchestratorBoardWire } from "../../../ipc/orchestratorBoard";
import { type Answers, fakeOf } from "../../../model/fake.testKit";
import { shellBridgeOf } from "../../bridge.testKit";
import {
  SidebarContext,
  type SidebarValue,
} from "../../sidebar/SidebarContext";
import { Sidebar } from "./Sidebar";

/**
 * The main window's bridge as the Sidebar uses it, main telling it nothing, but
 * for `own`'s members.
 */
export const sidebarBridge = (own: Answers<ShellBridge> = {}): ShellBridge =>
  shellBridgeOf({
    openModal: vi.fn(() => Promise.resolve("")),
    focusSurface: vi.fn(() => Promise.resolve()),
    lookedAtWorkspace: () => Promise.resolve(),
    onFocusSidebar: () => () => undefined,
    onPromptCaches: () => () => undefined,
    onChordKeys: () => () => undefined,
    ...own,
  });

/** What the Sidebar's rows read, with nothing known yet, but for `own`'s members. */
export const sidebarValue = (own: Answers<SidebarValue> = {}): SidebarValue =>
  fakeOf<SidebarValue>("SidebarValue", {
    dispatch: vi.fn().mockResolvedValue(undefined),
    openLink: vi.fn(),
    closeWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    agentProfiles: { availability: "available", profiles: [] },
    usageLimits: { clis: [] },
    repositoryStatus: { workspaces: [] },
    appearance: undefined,
    board: undefined,
    ...own,
  });

export const SidebarOf = ({
  value,
  ...sidebar
}: ComponentProps<typeof Sidebar> & { readonly value: SidebarValue }) => (
  <SidebarContext.Provider value={value}>
    <Sidebar {...sidebar} />
  </SidebarContext.Provider>
);

/** What can be pressed in `part`, top to bottom, by the first words of its name. */
export const controlsIn = (part: ParentNode | null): readonly string[] =>
  [...(part?.querySelectorAll("button, a, [role=button]") ?? [])].map(
    (one) =>
      (one.getAttribute("aria-label") ?? one.textContent).split(
        /\n|、|, /u,
      )[0]!,
  );

/** Draws the Sidebar; what comes back hears what it dispatches. */
export function mount(
  snapshot: AppSnapshotWire,
  board?: OrchestratorBoardWire,
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  render(
    <SidebarOf snapshot={snapshot} value={sidebarValue({ dispatch, board })} />,
  );
  return dispatch;
}

/** The window with one project open and chosen, beside Scratch. */
export const oneProject = (
  collapsed: boolean,
  project: WorkspaceWire = workspaceRow("w-1", "widget"),
): AppSnapshotWire =>
  bareSnapshot({
    selection: { context: { kind: "workspace", workspaceId: project.id } },
    sidebar: { width: 248, collapsed },
    workspaces: [scratchWorkspace(), project],
  });
