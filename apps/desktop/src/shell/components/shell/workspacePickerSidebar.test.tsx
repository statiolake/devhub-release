// @vitest-environment jsdom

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
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import {
  aPickerValue,
  aWorkspaceSearch,
} from "../../picker/pickerValue.testKit";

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

/** Scratch, a Workspace on a NAS, and a local project. */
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
    names: [path],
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
  const value = aPickerValue({
    state: { status: "ready", snapshot: SNAPSHOT },
    dispatch,
    // A folder of the same name as the NAS's, the local project that is already
    // open, and one that is not.
    workspaceSearch: aWorkspaceSearch({
      candidates: [
        candidate("/work/src/devhub", 1),
        candidate("/work/app", 2),
        candidate("/work/src/other", 3),
      ],
    }),
    selectWorkspacePicker,
    openSshWorkspace,
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return { dispatch, selectWorkspacePicker, openSshWorkspace };
}

/** Each row as `title | detail`. */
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
    kind: "select_context",
    context: { kind: "workspace", workspaceId },
    reason: "explicit",
  };
}

describe("the workspace picker: a Sidebar entry, or a new one", () => {
  it("lists the Sidebar's entries first, in its order, then the new ones as before", async () => {
    mount();
    await screen.findByText("other");
    expect(rows()).toEqual([
      `Scratch | ${TODAY}`,
      "devhub | SSH: nas · /srv/devhub",
      "app | /work/app",
      // Less /work/app, which is open already.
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
