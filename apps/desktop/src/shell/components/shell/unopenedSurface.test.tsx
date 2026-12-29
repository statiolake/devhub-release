// @vitest-environment jsdom

/** What a Workspace that is not open shows the person looking at it. */

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceWire } from "../../../ipc/appShell";
import { Unavailable } from "./SurfaceViewport";
import { workspaceRow, rootedAt } from "../../../ipc/appShell.testKit";
import { sshHost } from "../../../model/location";

const WORKSPACE = workspaceRow("workspace-1", "api", {
  ...rootedAt("/srv/api"),
  location: { kind: "ssh", host: sshHost("build.example.com") },
});

function mount(
  state: WorkspaceWire["state"],
  silence?: WorkspaceWire["silence"],
) {
  const retry = vi.fn();
  const close = vi.fn();
  render(
    <Unavailable
      workspace={{ ...WORKSPACE, state, silence }}
      actions={{ primary: { label: "再試行", run: retry } }}
      onClose={close}
    />,
  );
  act(() => void vi.advanceTimersByTime(1000));
  return { retry, close };
}

describe("a Workspace that is not open", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("says that it is being opened, and offers nothing to try again", () => {
    mount({ kind: "under_way" });
    expect(screen.getByText("api を開いています…")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says that its worktree is being made, or waits for a git in the same clone", () => {
    mount({ kind: "under_way", step: "worktree" });
    expect(
      screen.getByText("api のワークツリーを作っています…"),
    ).toBeInTheDocument();
    cleanup();
    mount({ kind: "under_way", step: "waiting_for_git" });
    expect(
      screen.getByText(
        "同じリポジトリで動いている git が終わるのを待っています…",
      ),
    ).toBeInTheDocument();
  });

  it("offers to connect where its machine waits for the person", () => {
    const { retry } = mount(
      { kind: "under_way" },
      { since: undefined, doing: "person" },
    );
    expect(screen.queryByText("api を開いています…")).toBeNull();
    screen.getByRole("button", { name: "接続する" }).click();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("says why it could not be opened, and offers to try again or close it", () => {
    const { retry, close } = mount({
      kind: "failed",
      detail: "no such folder",
    });
    expect(screen.getByText(/api を開けませんでした。/)).toBeInTheDocument();
    expect(screen.getByText(/no such folder/)).toBeInTheDocument();
    screen.getByRole("button", { name: "再試行" }).click();
    expect(retry).toHaveBeenCalledTimes(1);
    screen.getByRole("button", { name: "ワークスペースを閉じる" }).click();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
