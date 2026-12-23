// @vitest-environment jsdom

/**
 * What the workspace picker says when it has nothing to show.
 *
 * There are two ways to have no rows and they are not the same thing to tell
 * somebody. Sources that searched and found nothing is a fact about the
 * machine. *No sources at all* is a fact about the configuration — and it is
 * the state a fresh install is in, because the defaults deliberately guess
 * nothing about where a person keeps their projects. A sheet that said "no
 * workspaces found in the configured sources" to somebody who has configured
 * none would be describing a search that never happened.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerValue } from "../../picker/PickerContext";
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import { fakeOf } from "../../../model/fake.testKit";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

function mount(
  pickerSourceCount: number | undefined,
  pickerLeftOut = 0,
  pickerUnanswered?: string,
) {
  const value = fakeOf<PickerValue>("PickerValue", {
    pickerCandidates: [],
    pickerBusy: false,
    pickerSourceCount,
    pickerLeftOut,
    pickerUnanswered,
    startWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    listSelectionBranches: vi.fn().mockResolvedValue(undefined),
    cancelWorkspacePicker: vi.fn().mockResolvedValue(undefined),
    selectWorkspacePicker: vi.fn(),
    chooseWorkspaceFolder: vi.fn(),
    listSshHosts: vi.fn().mockResolvedValue([]),
    openSshWorkspace: vi.fn(),
    reportFailure: vi.fn(),
    state: undefined,
    agentProfiles: undefined,
    pendingConfirmation: undefined,
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
}

/**
 * What the sheet says where its rows would be.
 *
 * Found by its words rather than by the live region it sits in: the footer's
 * hint about the Command key is one too, and "the only thing being announced"
 * stopped being a way to name this message the moment there were two.
 */
function emptyMessage(words: RegExp) {
  return screen.getByText(words);
}

describe("a workspace picker with nothing to show", () => {
  it("asks for a source when none is configured", () => {
    mount(0);
    expect(
      emptyMessage(/ワークスペースのソースがありません。設定で追加/u),
    ).toBeInTheDocument();
  });

  it("says the search came back empty when there were sources to search", () => {
    mount(2);
    expect(
      emptyMessage(/設定したソースにワークスペースが見つかりません。/u),
    ).toBeInTheDocument();
  });

  it("still offers the two things that need no configuration", () => {
    // The reason the empty sheet is not a dead end: making a project and
    // cloning one do not depend on a source existing, so they are on screen
    // exactly as they always are.
    mount(0);
    expect(
      screen.getByRole("option", { name: /新しいプロジェクト/u }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /プロジェクトをクローン/u }),
    ).toBeInTheDocument();
  });
});

describe("a workspace picker with a source that did not answer", () => {
  it("says so under the list, with how many more there are", () => {
    mount(2, 240, "「repos」: ghq を実行できません。");
    expect(
      screen.getByText(
        "「repos」: ghq を実行できません。 ほかに 240 件あります。名前を入力して絞り込むと表示されます。",
      ),
    ).toBeInTheDocument();
  });
});

describe("a workspace picker with more than it was given", () => {
  it("says how many more there are, and how to reach them", () => {
    mount(1, 240);
    expect(
      screen.getByText(
        "ほかに 240 件あります。名前を入力して絞り込むと表示されます。",
      ),
    ).toBeInTheDocument();
  });
});
