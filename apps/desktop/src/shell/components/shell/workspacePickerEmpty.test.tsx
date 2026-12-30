// @vitest-environment jsdom

/**
 * Sources that searched and found nothing are a fact about the machine; *no
 * sources at all* is one about the configuration, and the state a fresh install
 * is in.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PickerContext } from "../../picker/PickerContext";
import { WorkspacePicker } from "./WorkspacePicker";
import {
  aPickerValue,
  aWorkspaceSearch,
} from "../../picker/pickerValue.testKit";

afterEach(cleanup);

function mount(
  sourceCount: number | undefined,
  leftOut = 0,
  unanswered?: string,
) {
  const value = aPickerValue({
    workspaceSearch: aWorkspaceSearch({ sourceCount, leftOut, unanswered }),
  });
  render(
    <PickerContext.Provider value={value}>
      <WorkspacePicker onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
}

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
