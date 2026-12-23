// @vitest-environment jsdom

/**
 * Opening a workspace *with an agent* in it.
 *
 * Return opens the workspace, which is what it has always done. Command —
 * Command-Return, or Command-click, which is the same gesture — puts one
 * question in front of that: which agent profile should start in the workspace
 * being opened. The tests here are the four things that make it a question
 * rather than a hidden mode.
 *
 * 1. **It is a step.** The list says Step 1 and the agent question says Step 2,
 *    so a person can see that something was added and that Escape has somewhere
 *    to go.
 * 2. **Plain Return adds nothing.** The old gesture opens the workspace with no
 *    profile at all, not with a default one.
 * 3. **Escape goes back one question**, to the list, rather than out of the
 *    sheet.
 * 4. **The profile travels with the opening**, on every kind of row — an
 *    existing folder and a project being created alike — because the agent
 *    needs a workspace and for some of these rows there is not one yet.
 */

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerValue } from "../../picker/PickerContext";
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import { hostPlatform } from "../../../model/keyNotation";
import { fakeOf } from "../../../model/fake.testKit";

/** The platform's chord for the alternate choice (`picker:alternate`): Command on the Mac, Control off it. */
const CHORD = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const CANDIDATE = {
  operationId: "op",
  sequence: 1,
  label: "devhub",
  searchText: "/projects/devhub",
  written: "/projects/devhub",
  path: "/projects/devhub",
  score: 1,
  sourceId: "projects",
  sourceRank: 0,
  missing: false,
  worktree: false,
};

function mount() {
  const selectWorkspacePicker = vi.fn().mockResolvedValue(undefined);
  const createProject = vi.fn().mockResolvedValue(undefined);
  const projectDefaultDirectory = vi.fn().mockResolvedValue("/projects");
  const value = fakeOf<PickerValue>("PickerValue", {
    pickerCandidates: [CANDIDATE],
    pickerBusy: false,
    pickerSourceCount: 1,
    missingAgentClis: vi.fn().mockResolvedValue({}),
    agentProfiles: {
      availability: "available",
      profiles: [
        {
          id: "claude",
          displayName: "Claude",
          kind: "claude",
          presentation: "gui",
        },
        {
          id: "codex",
          displayName: "Codex",
          kind: "codex",
          presentation: "tui",
        },
      ],
    },
    startWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    listSelectionBranches: vi.fn().mockResolvedValue(undefined),
    cancelWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    selectWorkspacePicker,
    createProject,
    projectDefaultDirectory,
    chooseWorkspaceFolder: vi.fn(),
    listSshHosts: vi.fn().mockResolvedValue([]),
    openSshWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    state: undefined,
    pickerLeftOut: undefined,
    pickerUnanswered: undefined,
    pendingConfirmation: undefined,
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return { selectWorkspacePicker, createProject };
}

/** The row for the workspace the fake source found. */
function workspaceRow() {
  return screen.getByRole("option", { name: /devhub/u });
}

describe("opening a workspace with an agent", () => {
  it("asks which agent, as the next step, on Command-Return", async () => {
    mount();
    expect(screen.queryByText(/^ステップ/u)).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      ...CHORD,
    });
    expect(await screen.findByText("新しいエージェント")).toBeInTheDocument();
    expect(screen.getByText("ステップ 2")).toBeInTheDocument();
  });

  it("declares no preview column: a Workspace not opened yet has no session", async () => {
    mount();
    fireEvent.click(workspaceRow(), CHORD);
    expect(await screen.findByText("新しいエージェント")).toBeInTheDocument();
    expect(document.querySelector(".picker.has-preview")).toBeNull();
    expect(document.querySelector(".picker-aside")).toBeNull();
  });

  it("asks the same question on Command-click", async () => {
    mount();
    fireEvent.click(workspaceRow(), CHORD);
    expect(await screen.findByText("新しいエージェント")).toBeInTheDocument();
  });

  it("opens the workspace on a plain choice, with no profile", async () => {
    const { selectWorkspacePicker } = mount();
    // Clicked rather than Returned: with nothing typed the pinned rows lead the
    // list, so Return is on "New Project…" — which is the picker's own rule and
    // not what this is about.
    fireEvent.click(workspaceRow());
    await waitFor(() => {
      expect(selectWorkspacePicker).toHaveBeenCalledWith(
        "/projects/devhub",
        false,
        undefined,
      );
    });
    expect(screen.queryByText("新しいエージェント")).not.toBeInTheDocument();
  });

  it("goes back to the list when the agent question is escaped", async () => {
    const { selectWorkspacePicker } = mount();
    fireEvent.click(workspaceRow(), CHORD);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    expect(await screen.findByText("ワークスペースを開く")).toBeInTheDocument();
    expect(screen.queryByText(/^ステップ/u)).toBeNull();
    // Escaping a question answers nothing: the workspace is not opened behind
    // the sheet the person just backed out of.
    expect(selectWorkspacePicker).not.toHaveBeenCalled();
  });

  it("carries the chosen profile into the opening", async () => {
    const { selectWorkspacePicker } = mount();
    fireEvent.click(workspaceRow(), CHORD);
    fireEvent.click(await screen.findByRole("option", { name: /Codex/u }));
    await waitFor(() => {
      expect(selectWorkspacePicker).toHaveBeenCalledWith(
        "/projects/devhub",
        false,
        { profileId: "codex" },
      );
    });
  });

  it("carries it into a project that does not exist yet", async () => {
    const { createProject } = mount();
    fireEvent.click(
      screen.getByRole("option", { name: /新しいプロジェクト/u }),
      {
        ...CHORD,
      },
    );
    fireEvent.click(await screen.findByRole("option", { name: /Claude/u }));
    // The folder is asked about *after* the agent, so the sheet that makes it
    // is the third question and knows the profile before it runs.
    const create = await screen.findByRole("option", {
      name: /このフォルダを作成して開く/u,
    });
    expect(screen.getByText("ステップ 3")).toBeInTheDocument();
    fireEvent.click(create);
    await waitFor(() => {
      expect(createProject).toHaveBeenCalledWith("/projects/", {
        profileId: "claude",
      });
    });
  });

  it("carries the same profile into the opening on Command: there is no other presentation", async () => {
    const { selectWorkspacePicker } = mount();
    fireEvent.click(workspaceRow(), CHORD);
    fireEvent.click(await screen.findByRole("option", { name: /Codex/u }), {
      ...CHORD,
    });
    await waitFor(() => {
      expect(selectWorkspacePicker).toHaveBeenCalledWith(
        "/projects/devhub",
        false,
        { profileId: "codex" },
      );
    });
  });
});
