// @vitest-environment jsdom

/**
 * `Cmd+Q F` is "a Sidebar entry, or a new one", Sidebar first.
 *
 * It used to offer folders only: what the sources found on this Mac, plus the
 * local folders already open. A folder open on an SSH host was not in the
 * list at all, so typing its name found the local folder of that name, and
 * choosing it opened that folder again on this Mac beside the one already on
 * the Sidebar. Now every Sidebar entry is a row, wherever it is; choosing one
 * selects it and opens nothing; and the entries lead the list.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import type { WorkspaceId } from "../../../model/ids";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspacePickerCandidate } from "../../../ipc/workspaceOpening";
import type { PickerValue } from "../../picker/PickerContext";
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import { fakeOf } from "../../../model/fake.testKit";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const TODAY = "/work/junk/20261213";

function workspace(
  id: string,
  label: string,
  root: string,
  location: { kind: "local" } | { kind: "ssh"; host: string },
) {
  return {
    id,
    label,
    root,
    displayRoot: root,
    location,
    pinned: true,
    agents: [],
  };
}

/** Scratch, a Workspace on a NAS, and a local project, as the Sidebar has them. */
const SNAPSHOT = {
  scratchWorkspaceId: "ws-scratch",
  workspaces: [
    workspace("ws-scratch", "Scratch", TODAY, { kind: "local" }),
    workspace("ws-nas", "devhub", "/srv/devhub", { kind: "ssh", host: "nas" }),
    workspace("ws-app", "app", "/work/app", { kind: "local" }),
  ],
};

function candidate(path: string, sequence: number): WorkspacePickerCandidate {
  return {
    searchId: "op-1",
    sequence,
    label: path.slice(path.lastIndexOf("/") + 1),
    searchText: path,
    written: path,
    path,
    score: 1,
    sourceId: "projects",
    sourceRank: 0,
    missing: false,
    worktree: false,
  };
}

function mount() {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const selectWorkspacePicker = vi.fn().mockResolvedValue(undefined);
  const openSshWorkspace = vi.fn().mockResolvedValue(undefined);
  const value = fakeOf<PickerValue>("PickerValue", {
    state: { status: "ready", snapshot: SNAPSHOT },
    dispatch,
    // What the sources found on this Mac: a folder of the same name as the
    // NAS's, the local project that is already open, and one that is not.
    pickerCandidates: [
      candidate("/work/src/devhub", 1),
      candidate("/work/app", 2),
      candidate("/work/src/other", 3),
    ],
    pickerBusy: false,
    pickerSourceCount: 1,
    startWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    cancelWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    selectWorkspacePicker,
    chooseWorkspaceFolder: vi.fn(),
    listSshHosts: vi.fn().mockResolvedValue([]),
    openSshWorkspace,
    listSelectionBranches: vi.fn().mockResolvedValue(undefined),
    reportFailure: vi.fn(),
    agentProfiles: undefined,
    pickerLeftOut: undefined,
    pickerUnanswered: undefined,
    pendingConfirmation: undefined,
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return { dispatch, selectWorkspacePicker, openSshWorkspace };
}

/** Each row as `title | detail`, in the order the arrows and Return walk them. */
function rows(): string[] {
  return screen.getAllByRole("option").map((row) => {
    const title = row.querySelector(".mac-list-title")?.textContent ?? "";
    const detail = row.querySelector(".mac-list-subtitle")?.textContent ?? "";
    return `${title} | ${detail}`;
  });
}

function type(query: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: query } });
}

function selected(workspaceId: WorkspaceId) {
  return {
    type: "select_context",
    context: { kind: "workspace", workspaceId },
    reason: "explicit",
  };
}

describe("the workspace picker: a Sidebar entry, or a new one", () => {
  it("lists the Sidebar's entries first, in its order, then the new ones as before", async () => {
    mount();
    await screen.findByText("other");
    expect(rows()).toEqual([
      // The Sidebar, each by its name there and where it is.
      `Scratch | ${TODAY}`,
      "devhub | SSH: nas · /srv/devhub",
      "app | /work/app",
      // What can be done, then what the sources found — less /work/app,
      // which is the Sidebar entry above and is not listed twice.
      "新しいプロジェクト… | フォルダを作成して開く",
      "プロジェクトをクローン… | Git リポジトリをクローンして開く",
      "SSH: 接続… | 別のマシンのフォルダを開く",
      "その他… | DevHub が把握していないフォルダを選択",
      "devhub | /work/src/devhub",
      "other | /work/src/other",
    ]);
  });

  it("selects a Workspace on another machine, and opens nothing", async () => {
    const { dispatch, selectWorkspacePicker, openSshWorkspace } = mount();
    await screen.findByText("other");
    type("devhub");
    // The NAS's entry leads the local folder of the same name.
    await waitFor(() => {
      expect(rows()).toEqual([
        "devhub | SSH: nas · /srv/devhub",
        "devhub | /work/src/devhub",
        expect.stringContaining("新しいプロジェクト"),
        expect.stringContaining("プロジェクトをクローン"),
        expect.stringContaining("SSH: 接続"),
        expect.stringContaining("その他"),
      ]);
    });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(selected(aWorkspaceId("ws-nas")));
    });
    expect(selectWorkspacePicker).not.toHaveBeenCalled();
    expect(openSshWorkspace).not.toHaveBeenCalled();
  });

  it("offers a folder a source names that is open already once, and selects it", async () => {
    const { dispatch, selectWorkspacePicker } = mount();
    await screen.findByText("other");
    type("app");
    await waitFor(() => {
      expect(rows().filter((row) => row.includes("/work/app"))).toEqual([
        "app | /work/app",
      ]);
    });
    expect(rows()[0]).toBe("app | /work/app");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(selected(aWorkspaceId("ws-app")));
    });
    expect(selectWorkspacePicker).not.toHaveBeenCalled();
  });

  it("finds today's Scratch by its name and its folder's, under the Sidebar's name, and selects it", async () => {
    const { dispatch, selectWorkspacePicker } = mount();
    await screen.findByText("other");
    for (const query of ["20261213", "scratch"]) {
      type(query);
      await waitFor(() => {
        expect(rows()[0]).toBe(`Scratch | ${TODAY}`);
      });
    }
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(
        selected(aWorkspaceId("ws-scratch")),
      );
    });
    expect(selectWorkspacePicker).not.toHaveBeenCalled();
  });

  it("says a Sidebar entry is open, and a new folder does not", async () => {
    mount();
    await screen.findByText("other");
    const accessory = (title: string) =>
      screen
        .getAllByRole("option")
        .filter(
          (row) =>
            row.querySelector(".mac-list-subtitle")?.textContent === title,
        )
        .map((row) => row.querySelector(".mac-list-accessory")?.textContent);
    expect(accessory("SSH: nas · /srv/devhub")).toEqual(["開いている"]);
    expect(accessory("/work/src/devhub")).toEqual([undefined]);
  });
});
