// @vitest-environment jsdom

/**
 * The SSH rows in the workspace picker, and where taking one goes.
 *
 * They are in the *same* list as the folders the local sources found, because
 * to the person opening one it is the same question — "which workspace should
 * this window open" — and two lists would be two places to look for one
 * answer.
 *
 * Nothing here connects to anything, and that is the property most worth
 * holding on to: the picker asks two questions and hands the answers to main,
 * so a machine that is asleep costs a person nothing until they choose it.
 */

import { nextMoment } from "../../../model/waiting.testKit";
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
import { fakeOf } from "../../../model/fake.testKit";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const HOSTS = [
  { alias: "build", hostName: "build.example.com", user: "deploy" },
  { alias: "staging", hostName: "staging.example.com" },
];

function mount(
  hosts: readonly (typeof HOSTS)[number][] = HOSTS,
  openSshWorkspace = vi.fn().mockResolvedValue(undefined),
) {
  const reportFailure = vi.fn();
  const onDismiss = vi.fn();
  const selectWorkspacePicker = vi.fn().mockResolvedValue(undefined);
  const value = fakeOf<PickerValue>("PickerValue", {
    pickerCandidates: [],
    pickerBusy: false,
    pickerSourceCount: 1,
    startWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    listSelectionBranches: vi.fn().mockResolvedValue(undefined),
    cancelWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    selectWorkspacePicker,
    chooseWorkspaceFolder: vi.fn(),
    listSshHosts: vi.fn().mockResolvedValue(hosts),
    openSshWorkspace,
    reportFailure,
    state: undefined,
    agentProfiles: undefined,
    pickerLeftOut: undefined,
    pickerUnanswered: undefined,
    pendingConfirmation: undefined,
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={onDismiss} />
    </PickerContext.Provider>,
  );
  return { openSshWorkspace, selectWorkspacePicker, reportFailure, onDismiss };
}

describe("the SSH rows in the workspace picker", () => {
  it("offers every machine the SSH config names, and one way to type one", async () => {
    mount();
    expect(await screen.findByText("SSH: build")).toBeInTheDocument();
    expect(screen.getByText("SSH: staging")).toBeInTheDocument();
    expect(screen.getByText("SSH: 接続…")).toBeInTheDocument();
  });

  it("shows what is behind an alias, which is why an alias is readable at all", async () => {
    mount();
    // Six aliases in a list are six words that mean nothing without this. It
    // is shown and never sent: `ssh` resolves the alias, and DevHub resolving
    // it too would be a second answer that can disagree.
    expect(
      await screen.findByText("deploy@build.example.com"),
    ).toBeInTheDocument();
  });

  it("asks for the folder next, on the machine that was chosen", async () => {
    mount();
    fireEvent.click(await screen.findByText("SSH: build"));
    expect(
      await screen.findByText("絶対パス（build 上のパス）"),
    ).toBeInTheDocument();
    // Typed rather than browsed: listing the machine's directories needs the
    // connection this is on the way to making.
    expect(
      screen.getByText("このフォルダをワークスペースとして開く"),
    ).toBeInTheDocument();
  });

  it("opens the folder on that machine, by the alias and not the hostname", async () => {
    const { openSshWorkspace } = mount();
    fireEvent.click(await screen.findByText("SSH: build"));
    const field = (await screen.findByText("build で開く"))
      .closest("[role=dialog]")!
      .querySelector("input")!;
    fireEvent.change(field, { target: { value: "/srv/api" } });
    fireEvent.click(screen.getByText("このフォルダをワークスペースとして開く"));
    await waitFor(() => {
      expect(openSshWorkspace).toHaveBeenCalledWith(
        "build",
        "/srv/api",
        undefined,
      );
    });
  });

  it("hands an open that failed to the failure surface, and still closes", async () => {
    // Main refuses an open it has already drawn (`reported`), and
    // `reportFailure` is what tells the two apart; left unhandled, the
    // refusal was an "Uncaught (in promise)" and nothing else.
    const refusal = new Error("build did not answer");
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { reportFailure, onDismiss } = mount(
        HOSTS,
        vi.fn().mockRejectedValue(refusal),
      );
      fireEvent.click(await screen.findByText("SSH: build"));
      const field = (await screen.findByText("build で開く"))
        .closest("[role=dialog]")!
        .querySelector("input")!;
      fireEvent.change(field, { target: { value: "/srv/api" } });
      fireEvent.click(
        screen.getByText("このフォルダをワークスペースとして開く"),
      );
      await waitFor(() => {
        expect(reportFailure).toHaveBeenCalledWith(refusal);
      });
      await waitFor(() => {
        expect(onDismiss).toHaveBeenCalled();
      });
      await nextMoment();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("does not connect to anything while the questions are being asked", async () => {
    const { openSshWorkspace, selectWorkspacePicker } = mount();
    fireEvent.click(await screen.findByText("SSH: staging"));
    expect(openSshWorkspace).not.toHaveBeenCalled();
    expect(selectWorkspacePicker).not.toHaveBeenCalled();
  });

  it("says the config named nothing, rather than hiding the door", async () => {
    // A machine with no SSH config still gets `SSH: Connect…`: not having
    // written a config down is not the same as not having a machine.
    mount([]);
    expect(await screen.findByText("SSH: 接続…")).toBeInTheDocument();
    expect(screen.queryByText("SSH: build")).not.toBeInTheDocument();
  });
});
