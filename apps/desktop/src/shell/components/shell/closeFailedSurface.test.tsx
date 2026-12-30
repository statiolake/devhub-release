// @vitest-environment jsdom

import { workspaceRow } from "../../../ipc/appShell.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceWire } from "../../../ipc/appShell";
import type { CloseStep, DiagnosticCode } from "../../../model/close";
import { Unavailable } from "./SurfaceViewport";

function closeFailed(
  diagnostic: DiagnosticCode,
  step: CloseStep = "editor",
): WorkspaceWire {
  // There is no third state: a Workspace is either in the list or gone.
  return workspaceRow("workspace-1", "example", {
    close: { kind: "failed", step, diagnostic },
  });
}

describe("a workspace whose close failed", () => {
  afterEach(cleanup);

  it("offers the close itself rather than naming a control elsewhere", async () => {
    const close = vi.fn();
    render(
      <Unavailable
        workspace={closeFailed("close_editor_unresponsive")}
        actions={undefined}
        onClose={close}
      />,
    );
    screen.getByRole("button", { name: "ワークスペースを閉じる" }).click();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not claim a workbench that did not answer is not running", () => {
    render(
      <Unavailable
        workspace={closeFailed("close_editor_unresponsive")}
        actions={undefined}
        onClose={() => undefined}
      />,
    );
    // The whole of what it says.
    expect(document.body.textContent).toBe(
      "このワークスペースを閉じられませんでした。未保存のファイルを保存する途中で閉じる処理が止まりました。エディタが応答しませんでした。ワークスペースを閉じる",
    );
  });

  it("names the step that stopped, not only the reason", () => {
    render(
      <Unavailable
        workspace={closeFailed("cleanup_failed", "worktree")}
        actions={undefined}
        onClose={() => undefined}
      />,
    );
    expect(
      screen.getByText(/ワークツリーのフォルダを削除する途中/),
    ).toBeInTheDocument();
  });
});
