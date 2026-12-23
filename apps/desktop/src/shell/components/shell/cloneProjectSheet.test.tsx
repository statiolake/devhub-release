// @vitest-environment jsdom

/**
 * Cloning, from what somebody typed.
 *
 * The field takes the three forms `gh repo clone` takes, and the sheet's whole
 * job before it clones anything is to say which one it understood. So what
 * these check is the pair: the row that does the cloning says which repository
 * it read, and that is the repository handed to git. A preview that agreed with
 * the person and a call that did something else would be worse than none.
 *
 * It is a picker, like every other question DevHub asks — the field, the
 * heading and the pinned row that means "the thing typed above" — so these
 * drive it with the keyboard and the rows rather than with a form's buttons.
 */

import type { GitHubLogin } from "../../../model/github";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerValue } from "../../picker/PickerContext";
import { PickerContext } from "../../picker/PickerContext";
import { SheetLeave } from "../../picker/sheetLeave";
import { CloneProjectSheet } from "./ProjectSheets";
import { fakeOf } from "../../../model/fake.testKit";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const SIGNED_IN: GitHubLogin = { kind: "login", login: "octocat" };

function mount(
  login: GitHubLogin = SIGNED_IN,
  initialQuery?: string,
  left?: () => void,
  unanswered?: string,
) {
  const cloneProject = vi.fn().mockResolvedValue(undefined);
  const value = fakeOf<PickerValue>("PickerValue", {
    cloneProject,
    cloneParentDirectories: vi.fn().mockResolvedValue({
      folders: ["/projects"],
      unanswered:
        unanswered === undefined
          ? undefined
          : { message: "for an Agent", shown: unanswered },
    }),
    githubLogin: vi.fn().mockResolvedValue(login),
    reportFailure: vi.fn(),
    state: undefined,
    agentProfiles: undefined,
    pickerCandidates: undefined,
    pickerBusy: undefined,
    pickerSourceCount: undefined,
    pickerLeftOut: undefined,
    pickerUnanswered: undefined,
    pendingConfirmation: undefined,
  });
  render(
    <PickerContext.Provider value={value}>
      <SheetLeave.Provider value={left}>
        <CloneProjectSheet initialQuery={initialQuery} onDismiss={vi.fn()} />
      </SheetLeave.Provider>
    </PickerContext.Provider>,
  );
  return { cloneProject };
}

function repositoryField() {
  return screen.getByRole("textbox", { name: "プロジェクトをクローン" });
}

async function type(what: string) {
  fireEvent.change(repositoryField(), { target: { value: what } });
}

/** The pinned row that clones, once what was typed can be read as a repository. */
function cloneRow() {
  return screen.queryByRole("option", { name: /^Clone it/u });
}

async function takeCloneRow(preview: RegExp) {
  const row = await screen.findByRole("option", { name: preview });
  fireEvent.click(row);
}

/** The row names the folder and then says what would land in it. */
async function cloneInto() {
  fireEvent.click(await screen.findByRole("option", { name: /^\/projects/u }));
}

describe("the clone sheet's folders", () => {
  it("has the source that did not answer said under them", async () => {
    const unanswered =
      "答えなかったソースがあるため、足りないものがあるかもしれません。「repos」: ghq を実行できません（コマンドが見つかりません）。設定の「ワークスペースのソース」を確かめてください。";
    mount(SIGNED_IN, "devhub", undefined, unanswered);
    await takeCloneRow(/https:\/\/github\.com\/octocat\/devhub\.git を/u);
    expect(await screen.findByText(unanswered)).toBeInTheDocument();
  });
});

describe("the clone sheet reading what was typed", () => {
  it("takes a bare name as this person's own repository", async () => {
    const { cloneProject } = mount();
    // The login is asked for when the sheet opens, so the row is only right
    // once it has arrived — which is why the sheet says it is waiting rather
    // than guessing an owner in the meantime.
    await type("devhub");
    await takeCloneRow(
      /https:\/\/github\.com\/octocat\/devhub\.git を devhub としてクローン/u,
    );

    await cloneInto();
    expect(cloneProject).toHaveBeenCalledWith(
      "https://github.com/octocat/devhub.git",
      "/projects",
      // No agent: this sheet was reached without the picker's Command gesture.
      undefined,
    );
  });

  it("takes one slash as an owner and a repository on GitHub", async () => {
    const { cloneProject } = mount();
    await type("example/widget");
    await takeCloneRow(
      /https:\/\/github\.com\/example\/widget\.git を widget としてクローン/u,
    );

    await cloneInto();
    expect(cloneProject).toHaveBeenCalledWith(
      "https://github.com/example/widget.git",
      "/projects",
      // No agent: this sheet was reached without the picker's Command gesture.
      undefined,
    );
  });

  it("hands a URL to git exactly as it was written", async () => {
    const { cloneProject } = mount();
    await type("git@gitlab.example:group/thing.git");
    await takeCloneRow(
      /git@gitlab\.example:group\/thing\.git を thing としてクローン/u,
    );

    await cloneInto();
    expect(cloneProject).toHaveBeenCalledWith(
      "git@gitlab.example:group/thing.git",
      "/projects",
      // No agent: this sheet was reached without the picker's Command gesture.
      undefined,
    );
  });

  it("keeps what was typed in the picker that asked for this sheet", async () => {
    // Somebody typed a name, found no workspace by it, and took "Clone
    // Project…". They have already said what they want.
    const { cloneProject } = mount(SIGNED_IN, "devhub");

    // Verbatim: the field holds what was typed, not what it resolves to. The
    // `gh` rule is a preview on the row that clones, and it does not reach back
    // into the field and rewrite the person's typing.
    expect(repositoryField()).toHaveValue("devhub");
    await takeCloneRow(/https:\/\/github\.com\/octocat\/devhub\.git を/u);
    await cloneInto();
    expect(cloneProject).toHaveBeenCalledWith(
      "https://github.com/octocat/devhub.git",
      "/projects",
      // No agent: this sheet was reached without the picker's Command gesture.
      undefined,
    );
  });

  it("carries a URL through untouched too", async () => {
    mount(SIGNED_IN, "https://gitlab.example/group/thing.git");
    expect(repositoryField()).toHaveValue(
      "https://gitlab.example/group/thing.git",
    );
  });

  it("takes Escape back to the repository, with what was typed still there", async () => {
    // Escape is one step back wherever DevHub asks more than one question.
    mount();
    await type("example/widget");
    await takeCloneRow(/https:.* としてクローン/u);

    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });

    expect(
      await screen.findByRole("textbox", { name: "プロジェクトをクローン" }),
    ).toHaveValue("example/widget");
  });

  it("is left by Escape while it clones, and does not go back to the repository", async () => {
    const left = vi.fn();
    const { cloneProject } = mount(SIGNED_IN, undefined, left);
    cloneProject.mockReturnValue(new Promise(() => undefined));
    await type("example/widget");
    await takeCloneRow(/https:.* としてクローン/u);
    await cloneInto();
    expect(cloneProject).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(left).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("textbox", { name: "プロジェクトをクローン" }),
    ).toBeNull();
  });

  it("offers no way to clone what it cannot read, and says why", async () => {
    // Nobody signed in. The one form that needs an owner DevHub has to go and
    // ask for is the one that can fail here, and it fails in words with
    // something to do about it — not with a row that exists only to refuse.
    mount({ kind: "unknown", reason: "DevHub の PATH に `gh` がありません" });
    await type("devhub");

    await vi.waitFor(() => {
      expect(
        screen.getByText(/DevHub の PATH に `gh` がありません/u),
      ).toBeVisible();
    });
    expect(screen.getByText(/owner\/devhub/u)).toBeVisible();
    expect(cloneRow()).toBeNull();
  });
});
