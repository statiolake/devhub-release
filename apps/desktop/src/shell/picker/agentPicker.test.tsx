// @vitest-environment jsdom

/**
 * New Agent, and how the Agent it starts is shown.
 *
 * A row launches its profile; it does not choose between a terminal and a GUI,
 * which DevHub decides from the profile's kind.
 * No modifier turns it, and no row names it.
 *
 * Under the New rows, the earlier sessions that ran in the Workspace's folder:
 * filled in once the sheet is up, previewed, and launched the same way.
 */

import { sessionId, agentProfileId } from "../../model/ids";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostPlatform } from "../../model/keyNotation";

/** The platform's chord for the alternate choice: Command on the Mac, Control off it. */
const CHORD = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };
import type { PickerValue } from "./PickerContext";
import { PickerContext } from "./PickerContext";
import { agentCliMissing } from "../../model/runtimeMissing";
import { AgentPicker } from "./AgentPicker";
import { Refusal } from "../../model/refusal";
import { fakeOf } from "../../model/fake.testKit";

Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const WORKSPACE = "550e8400-e29b-41d4-a716-446655440000";

const ROOT = "/projects/widget";
const PLACE = { kind: "local", path: ROOT };

const PROFILES: PickerValue["agentProfiles"]["profiles"] = [
  {
    id: agentProfileId("claude"),
    displayName: "Claude",
    kind: "claude",
    presentation: "gui",
  },
  {
    id: agentProfileId("codex"),
    displayName: "Codex",
    kind: "codex",
    presentation: "gui",
  },
  {
    id: agentProfileId("cursor"),
    displayName: "Cursor",
    kind: "cursor",
    presentation: "gui",
  },
];

const HOUR = 60 * 60 * 1000;

function mount(
  listAgentSessions: PickerValue["listAgentSessions"] = vi
    .fn()
    .mockResolvedValue([]),
  previewAgentSession: PickerValue["previewAgentSession"] = vi
    .fn()
    .mockResolvedValue([]),
  missing: Readonly<Record<string, string>> = {},
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const value = fakeOf<PickerValue>("PickerValue", {
    dispatch,
    state: {
      status: "ready",
      snapshot: {
        workspaces: [
          {
            id: WORKSPACE,
            location: { kind: "local" },
            root: ROOT,
            agents: [],
          },
        ],
      },
    },
    listAgentSessions,
    previewAgentSession,
    missingAgentClis: vi.fn().mockResolvedValue(missing),
    agentProfiles: {
      availability: "available",
      profiles: PROFILES,
    },
    pickerCandidates: undefined,
    pickerBusy: undefined,
    pickerSourceCount: undefined,
    pickerLeftOut: undefined,
    pickerUnanswered: undefined,
    pendingConfirmation: undefined,
  });
  render(
    <PickerContext.Provider value={value}>
      <AgentPicker workspaceId={WORKSPACE} onDismiss={vi.fn()} />
    </PickerContext.Provider>,
  );
  return { dispatch, listAgentSessions, previewAgentSession };
}

/** A listing that answers only when the test says so. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Each row as its name and, after a bar, its second line. */
function optionNames(): string[] {
  return screen.getAllByRole("option").map((option) => {
    const title = option.querySelector(".mac-list-title")?.textContent ?? "";
    const detail = option.querySelector(".mac-list-subtitle")?.textContent;
    return detail === undefined ? title : `${title} | ${detail}`;
  });
}

function row(name: RegExp) {
  return screen.getByRole("option", { name });
}

function narrowTo(query: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: query } });
}

describe("launching from New Agent", () => {
  it("launches the profile on Return, saying nothing of a terminal or a GUI", () => {
    const { dispatch } = mount();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "create_agent",
      workspaceId: WORKSPACE,
      profileId: "claude",
    });
  });

  it("lists a profile whose command is not here with how to get it, and does not launch it", async () => {
    const reason = agentCliMissing("codex");
    const { dispatch } = mount(undefined, undefined, { codex: reason });
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(reason).toContain("npm install -g @openai/codex");
    narrowTo("codex");
    expect(row(/Codex/u)).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("launches the same with Command held: there is no other presentation to turn to", () => {
    const { dispatch } = mount();
    narrowTo("codex");
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      ...CHORD,
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "create_agent",
      workspaceId: WORKSPACE,
      profileId: "codex",
    });
  });

  it("opens in the Workspace's tree whatever modifier is held: there is no beside", () => {
    const { dispatch } = mount();
    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      ...CHORD,
      shiftKey: true,
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "claude" }),
    );
    expect(dispatch.mock.calls.at(-1)?.[0]).not.toHaveProperty("split");
  });
});

describe("what the sheet says will happen", () => {
  it("names no presentation on a row, even with Command held", () => {
    mount();
    const dialog = screen.getByRole("dialog");
    for (const name of [
      /^新しいエージェント: Claude/u,
      /^新しいエージェント: Codex/u,
    ])
      expect(row(name)).not.toHaveTextContent(/TUI|GUI/u);
    fireEvent.keyDown(dialog, { key: "Meta", metaKey: true });
    for (const name of [
      /^新しいエージェント: Claude/u,
      /^新しいエージェント: Codex/u,
    ])
      expect(row(name)).not.toHaveTextContent(/TUI|GUI/u);
  });

  it("says only where the agent starts", () => {
    mount();
    const note = document.querySelector(".picker-note");
    expect(note).toHaveTextContent("エージェントはこのフォルダで起動します。");
    expect(note).not.toHaveTextContent(/TUI|GUI/u);
  });
});

describe("earlier sessions in the Workspace's folder", () => {
  it("draws the New rows at once and fills the sessions in when they are read", async () => {
    const claude =
      deferred<Awaited<ReturnType<PickerValue["listAgentSessions"]>>>();
    const codex =
      deferred<Awaited<ReturnType<PickerValue["listAgentSessions"]>>>();
    const list = vi.fn<PickerValue["listAgentSessions"]>((_place, profileId) =>
      profileId === "claude" ? claude.promise : codex.promise,
    );
    mount(list);
    // Asked of the Workspace's own folder, on its machine, for each profile
    // whose CLI keeps sessions — and not for Cursor's.
    expect(list.mock.calls).toEqual([
      [PLACE, "claude"],
      [PLACE, "codex"],
    ]);
    expect(row(/^新しいエージェント: Claude/u)).toBeInTheDocument();
    // What more is coming is the picker's one wait, not a row to stand on.
    const waits = () =>
      document.querySelector(".picker-search > .mac-wait")?.textContent;
    expect(waits()).toBe("以前のセッションを読み込み中…");
    // The preview's room is there before any session is: the sheet does
    // not widen when the listings answer.
    const aside = () =>
      document.querySelector(
        ".picker.has-preview > .picker-body > .picker-aside",
      );
    expect(aside()).not.toBeNull();

    const now = Date.now();
    await act(async () => {
      claude.resolve([
        {
          id: sessionId("c-old"),
          title: "Write the README",
          updatedAt: now - 3 * 24 * HOUR,
          cwd: ROOT,
          resumableHere: true,
        },
      ]);
      await claude.promise;
    });
    // One listing still out: the wait stays.
    expect(waits()).toBe("以前のセッションを読み込み中…");
    await act(async () => {
      codex.resolve([
        {
          id: sessionId("x-new"),
          title: "Fix the login flow",
          updatedAt: now - 2 * HOUR,
          cwd: ROOT,
          branch: "feature/128-wip",
          resumableHere: true,
        },
      ]);
      await codex.promise;
    });
    expect(waits()).toBeUndefined();
    expect(aside()).not.toBeNull();
    // New rows first, then the sessions newest first across profiles.
    expect(optionNames()).toEqual([
      "新しいエージェント: Claude",
      "新しいエージェント: Codex",
      "新しいエージェント: Cursor",
      "Codex セッション: Fix the login flow | 2 時間前 · feature/128-wip",
      "Claude セッション: Write the README | 3 日前",
    ]);
  });

  it("narrows to the sessions whose title matches what is typed", async () => {
    mount(
      vi.fn((_place: unknown, profileId: string) =>
        Promise.resolve(
          profileId === "claude"
            ? [
                {
                  id: "a",
                  title: "Fix the login flow",
                  cwd: ROOT,
                  resumableHere: true,
                },
                {
                  id: "b",
                  title: "Write the README",
                  cwd: ROOT,
                  resumableHere: true,
                },
              ]
            : [],
        ),
      ) as unknown as PickerValue["listAgentSessions"],
    );
    await screen.findByRole("option", { name: /README/u });
    narrowTo("readme");
    expect(optionNames()).toEqual([
      expect.stringMatching(/^Claude セッション: Write the README/u),
    ]);
  });

  it("resumes the session taken, as a New row launches", async () => {
    const { dispatch } = mount(
      vi.fn((_place: unknown, profileId: string) =>
        Promise.resolve(
          profileId === "codex"
            ? [
                {
                  id: "thread-1",
                  title: "Fix the login flow",
                  cwd: ROOT,
                  resumableHere: true,
                },
              ]
            : [],
        ),
      ) as unknown as PickerValue["listAgentSessions"],
    );
    const session = await screen.findByRole("option", {
      name: /^Codex セッション: Fix the login flow/u,
    });
    fireEvent.click(session, { metaKey: true });
    expect(dispatch).toHaveBeenCalledWith({
      type: "create_agent",
      workspaceId: WORKSPACE,
      profileId: "codex",
      resume: "thread-1",
    });
  });

  it("previews how the session the person is on ended", async () => {
    const preview = vi.fn().mockResolvedValue([
      { role: "person", text: "Please fix the login flow" },
      { role: "agent", text: "Fixed; the tests pass." },
    ]);
    mount(
      vi.fn((_place: unknown, profileId: string) =>
        Promise.resolve(
          profileId === "claude"
            ? [
                {
                  id: "s-1",
                  title: "Fix the login flow",
                  cwd: ROOT,
                  resumableHere: true,
                },
              ]
            : [],
        ),
      ) as unknown as PickerValue["listAgentSessions"],
      preview as unknown as PickerValue["previewAgentSession"],
    );
    await screen.findByRole("option", { name: /Fix the login flow/u });
    narrowTo("login");
    const ended = await screen.findByRole("list", {
      name: "セッションの終わり方",
    });
    expect(preview).toHaveBeenCalledWith(PLACE, "claude", "s-1", ROOT);
    expect(
      within(ended).getByText("Fixed; the tests pass."),
    ).toBeInTheDocument();
  });

  it("says why when a profile's sessions cannot be read, and keeps the rest", async () => {
    mount(
      vi.fn((_place: unknown, profileId: string) =>
        profileId === "codex"
          ? Promise.reject(new Refusal("codex app-server ended: boom"))
          : Promise.resolve([
              {
                id: "s-1",
                title: "Write the README",
                cwd: ROOT,
                resumableHere: true,
              },
            ]),
      ) as unknown as PickerValue["listAgentSessions"],
    );
    expect(
      await screen.findByText(/codex app-server ended: boom/u),
    ).toBeInTheDocument();
    expect(row(/^新しいエージェント: Codex/u)).toBeInTheDocument();
    expect(row(/^Claude セッション: Write the README/u)).toBeInTheDocument();
  });
});
