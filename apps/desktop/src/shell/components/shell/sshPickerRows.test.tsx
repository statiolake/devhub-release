// @vitest-environment jsdom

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
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import { aPickerValue } from "../../picker/pickerValue.testKit";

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
  const value = aPickerValue({
    selectWorkspacePicker,
    listSshHosts: vi.fn().mockResolvedValue(hosts),
    openSshWorkspace,
    reportFailure,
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
    // The alias is what is sent (`model/sshConfig.ts` says why).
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
    mount([]);
    expect(await screen.findByText("SSH: 接続…")).toBeInTheDocument();
    expect(screen.queryByText("SSH: build")).not.toBeInTheDocument();
  });
});
