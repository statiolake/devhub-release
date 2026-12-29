// @vitest-environment jsdom

/**
 * What a page says while the machine it is drawn from does not answer: what
 * DevHub does about it and of when the page is, that a terminal takes no
 * keys, and the press where only the person can go on.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MachineSilence } from "../../../model/machineSilence";
import { seedModel } from "../../model/model.fixture";
import { MachineSilent } from "./MachineSilent";
import { shellBridgeOf } from "../../bridge.testKit.js";
import { bareSnapshot } from "../../snapshot.fixture.js";
import { workspaceRow } from "../../../ipc/appShell.testKit.js";
import { sshHost } from "../../../model/location.js";

const runCommandLine = vi.fn(() => Promise.resolve(undefined));

beforeEach(() => {
  window.devhub = shellBridgeOf({ runCommandLine });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mount(
  doing: MachineSilence["doing"] | undefined,
  props: Partial<Parameters<typeof MachineSilent>[0]> = {},
) {
  seedModel({
    snapshot: bareSnapshot({
      workspaces: [
        workspaceRow("w-1", "api", {
          location: { kind: "ssh", host: sshHost("build.example.com") },
          ...(doing === undefined
            ? {}
            : { silence: { since: Date.now(), doing } }),
        }),
      ],
    }),
  });
  return render(<MachineSilent workspaceId={aWorkspaceId("w-1")} {...props} />);
}

describe("a page whose machine does not answer", () => {
  it("says nothing while it answers", () => {
    expect(mount(undefined).container).toBeEmptyDOMElement();
  });

  it("says what DevHub is doing, and of when what is shown is", () => {
    mount("connecting");
    const said = screen.getByRole("status");
    expect(said).toHaveTextContent("build.example.com に接続中…");
    expect(said).toHaveTextContent("時点の表示");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/入力は送っていません/u)).toBeNull();
  });

  it("says in a terminal that what is typed goes nowhere, and of what went just before in the tooltip", () => {
    mount("asking", { terminal: true });
    const said = screen.getByText("入力は送っていません");
    expect(said).toHaveAttribute(
      "title",
      expect.stringContaining("届いていないことがあります"),
    );
  });

  it("offers the press where the person has to answer", () => {
    mount("person");
    fireEvent.click(screen.getByRole("button", { name: "接続する" }));
    expect(runCommandLine).toHaveBeenCalledWith("retry_workspace");
  });

  it("says where to do it on a page that may not run the command", () => {
    mount("person", { mayRun: () => false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText("デスクトップの DevHub で接続してください"),
    ).toBeInTheDocument();
  });
});
