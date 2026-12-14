/**
 * The difference between putting a terminal down and ending it.
 *
 * DevHub has two ways to stop showing a terminal and they must not be
 * confused, because only one of them destroys work. Detaching lets go of the
 * client: the page went away, the surface was swapped, or DevHub is quitting.
 * Closing ends the Workspace's terminal PTYs: the person closed that
 * particular workspace (`main/pane/treeLayout.ts`, `endWorkspaceTerminals`,
 * held in `treeLayout.test.ts`).
 *
 * The whole of that distinction is whether the runtime is reached at all. A
 * detach touches clients and nothing else; there is no route from it to a
 * kill. That is what makes "quitting DevHub leaves your work
 * running" a property of the code's shape rather than a promise in a comment,
 * and it is what these tests hold in place.
 */

import { describe, expect, it, vi } from "vitest";
import { TerminalSurfaces } from "../../src/main/terminal/surfaces";
import type { TmuxTerminalRuntime } from "../../src/main/terminal/tmux";
import type { AttachmentManager } from "../../src/main/terminal/attachments";

/** Every destructive thing the runtime can be asked to do. */
function spyRuntime() {
  return {
    closeWorkspace: vi.fn((_target: unknown) => Promise.resolve()),
    closeOwnedSession: vi.fn((_target: unknown) => Promise.resolve()),
    closeAgent: vi.fn((_target: unknown) => Promise.resolve()),
  };
}

/** Only the part of the attachment table `TerminalSurfaces` touches here. */
function spyAttachments() {
  return {
    detachAll: vi.fn(),
    detachTarget: vi.fn(),
    detach: vi.fn(),
    detachView: vi.fn(),
    count: 0,
  };
}

function surfacesWith(
  runtime: ReturnType<typeof spyRuntime>,
  attachments: ReturnType<typeof spyAttachments>,
): TerminalSurfaces {
  return new TerminalSurfaces({
    runtimeFor: (machine) => {
      // One adapter per machine, and these targets are all on this one. A
      // second machine asked for here would be a test whose target and whose
      // adapter had drifted apart, which is the mistake the lookup exists to
      // make impossible.
      expect(machine).toBe("local");
      return Promise.resolve(runtime as unknown as TmuxTerminalRuntime);
    },
    attachments: attachments as unknown as AttachmentManager,
  });
}

describe("letting go of a terminal", () => {
  it("detaches every client and asks the runtime for nothing", () => {
    // This is the quit path. The shutdown's "detach the terminals" step
    // (`shell/lifecycle.ts`, the terminal service's `dispose`) calls exactly this, and
    // if it could reach the runtime, quitting DevHub would end the sessions
    // that are the entire reason the runtime exists.
    const runtime = spyRuntime();
    const attachments = spyAttachments();

    surfacesWith(runtime, attachments).detachAll();

    expect(attachments.detachAll).toHaveBeenCalledOnce();
    expect(runtime.closeWorkspace).not.toHaveBeenCalled();
    expect(runtime.closeOwnedSession).not.toHaveBeenCalled();
    expect(runtime.closeAgent).not.toHaveBeenCalled();
  });

  it("lets go of one page's surfaces without ending anything", () => {
    const runtime = spyRuntime();
    const attachments = spyAttachments();

    surfacesWith(runtime, attachments).detachView("overlay");

    expect(attachments.detachView).toHaveBeenCalledWith("overlay");
    expect(runtime.closeWorkspace).not.toHaveBeenCalled();
  });
});
