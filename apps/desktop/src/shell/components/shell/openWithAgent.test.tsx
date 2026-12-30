// @vitest-environment jsdom

import { COMMAND_HELD } from "../../../model/keyPress.testKit";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import {
  aPickerValue,
  aWorkspaceSearch,
} from "../../picker/pickerValue.testKit";

afterEach(cleanup);

const CANDIDATE = {
  searchId: "op",
  sequence: 1,
  label: "devhub",
  names: ["/projects/devhub"],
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
  const value = aPickerValue({
    workspaceSearch: aWorkspaceSearch({ candidates: [CANDIDATE] }),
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
    selectWorkspacePicker,
    createProject,
    projectDefaultDirectory,
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return { selectWorkspacePicker, createProject };
}

function workspaceRow() {
  return screen.getByRole("option", { name: /devhub/u });
}

describe("opening a workspace with an agent", () => {
  it("asks which agent, as the next step, on Command-Return", async () => {
    mount();
    expect(screen.queryByText(/^ステップ/u)).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      ...COMMAND_HELD,
    });
    expect(await screen.findByText("新しいエージェント")).toBeInTheDocument();
    expect(screen.getByText("ステップ 2")).toBeInTheDocument();
  });

  it("declares no preview column: a Workspace not opened yet has no session", async () => {
    mount();
    fireEvent.click(workspaceRow(), COMMAND_HELD);
    expect(await screen.findByText("新しいエージェント")).toBeInTheDocument();
    expect(document.querySelector(".picker.has-preview")).toBeNull();
    expect(document.querySelector(".picker-aside")).toBeNull();
  });

  it("asks the same question on Command-click", async () => {
    mount();
    fireEvent.click(workspaceRow(), COMMAND_HELD);
    expect(await screen.findByText("新しいエージェント")).toBeInTheDocument();
  });

  it("opens the workspace on a plain choice, with no profile", async () => {
    const { selectWorkspacePicker } = mount();
    // Clicked rather than Returned: with nothing typed the pinned rows lead the
    // list, so Return is on "New Project…".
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
    fireEvent.click(workspaceRow(), COMMAND_HELD);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    expect(await screen.findByText("ワークスペースを開く")).toBeInTheDocument();
    expect(screen.queryByText(/^ステップ/u)).toBeNull();
    expect(selectWorkspacePicker).not.toHaveBeenCalled();
  });

  it("carries the chosen profile into the opening", async () => {
    const { selectWorkspacePicker } = mount();
    fireEvent.click(workspaceRow(), COMMAND_HELD);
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
        ...COMMAND_HELD,
      },
    );
    fireEvent.click(await screen.findByRole("option", { name: /Claude/u }));
    // The folder is asked about *after* the agent.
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
    fireEvent.click(workspaceRow(), COMMAND_HELD);
    fireEvent.click(await screen.findByRole("option", { name: /Codex/u }), {
      ...COMMAND_HELD,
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
