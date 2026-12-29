// @vitest-environment jsdom

/**
 * Talking to a GUI Agent: the composer, the header and the keys.
 *
 * ⌘Return sends and Return (with Shift or without) is a new line, in every
 * field where something is written to send; nothing is sent while an input
 * method is composing; a send empties the field in the frame of the key, however
 * long DevHub takes to answer, and its words come back only if DevHub could not
 * hold the message; `/` offers the Agent's own commands; ↑ and ↓ walk what the person said to this Agent; Esc
 * and Ctrl+C stop a running turn and nothing else; the pickers offer the
 * session's own choices and show only what the session says is current; and
 * every call that fails is handed to the page's root.
 */

import { kindPage } from "../../model/pageKinds.js";
import { COMMAND_HELD } from "../../model/keyPress.testKit";
import type { PageId } from "../../model/pageId";
import { aUsage } from "../../model/usage.testKit";
import { anAgentGoal } from "../../model/goal.testKit";
import {
  aSlashCommand,
  aPendingMessage,
  aSubagentInfo,
  aTurnEndEntry,
  aPendingRequest,
  aPicture,
} from "../../model/conversation.testKit";
import { sessionId } from "../../model/ids";
import { aWorkspaceId, aPageId } from "../../model/ids.testKit";
import type { ShownLoop } from "../../model/agentLoop";
import { displayKeys, hostPlatform } from "../../model/keyNotation";
import { submitKeys } from "../../editor/page/personKeymap";
import "@testing-library/jest-dom/vitest";
import { inputOf } from "../pageDrops/registry";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import {
  EMPTY_SESSION,
  entryId,
  pendingId,
  type PendingMessage,
  type ConversationEvent,
  type ConversationState,
  type SessionFacts,
  type SlashCommand,
  type Transcript,
  type InjectedOrigin,
} from "../../model/conversation";
import { OWN_COMMANDS } from "../../model/composerLine";
import type { DraftPart } from "../../model/draft";
import * as diagramCopy from "./diagramCopy";
import { REWIND_NOTE } from "./UserView";
import { COMPOSER_PLACEHOLDER, composerPlaceholder } from "./composerWords";
import { DRAFT_REPORT_MS } from "../draftReport";
import { PENDING_TOOLTIP } from "./QueuedMessages";
import {
  ConversationActionsProvider,
  StandingRequestsProvider,
} from "./ConversationContext";
import { StandingBar } from "./StandingBar";
import { SectionText } from "./findInTranscript";
import type { ChildIdentity } from "../../model/windowLayout";
import {
  place,
  registerRegion,
  resetKeyboardForTests,
} from "../window/keyboard";
import {
  aMomentLater,
  draw,
  entry,
  fakeActions,
  NOT_YET,
  openSetting,
  settingPicker,
  settingValue,
  keysOn,
  composerField,
} from "./surface.testKit";
import {
  opened,
  entryEvent,
  tool,
  toolRequest,
  foldedTranscript,
  user,
} from "./transcripts.fixture";
import { readSheet } from "../../../test/sheet";
import { RUNNING } from "../../model/conversation.testKit.js";
import { requestId } from "../../model/conversation.js";

/** The bytes every PNG begins with: what a picture is told by. */
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PNG_SIGNATURE_BASE64 = "iVBORw0KGgo=";

beforeAll(() => {
  // Nor any layout to scroll.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

const COMMANDS: readonly SlashCommand[] = [
  {
    trigger: "/",
    name: "review",
    description: "Review the current diff",
    argumentHint: "[path]",
    route: "message",
  },
  aSlashCommand({
    trigger: "/",
    name: "compact",
    description: "Summarize the conversation so far",
    route: "message",
  }),
  aSlashCommand({
    trigger: "/",
    name: "model",
    description: "Choose the model",
    route: "model",
  }),
];

const SESSION: SessionFacts = {
  ...EMPTY_SESSION,
  model: {
    current: "large",
    choices: [
      { id: "large", label: "Large" },
      { id: "small", label: "Small" },
    ],
  },
  effort: { current: undefined, choices: [] },
  mode: { current: "ask", choices: [] },
  commands: COMMANDS,
  canRewind: false,
  goals: undefined,
  aside: undefined,
};

/** A message that waits for the Agent. */
const waitingFor = (id: string, text: string): ConversationEvent => ({
  type: "pending",
  pending: [
    aPendingMessage({ id: pendingId(id), text, state: { kind: "waiting" } }),
  ],
});

function withSession(
  events: readonly ConversationEvent[] = [],
  session: SessionFacts = SESSION,
) {
  return foldedTranscript([{ type: "session", session }, ...events]);
}

function type(text: string) {
  fireEvent.change(composerField(), { target: { value: text } });
}

function press(key: string, init: KeyboardEventInit = {}) {
  fireEvent.keyDown(composerField(), { key, ...init });
}

/** The other platform's chord, which sends nothing here. */
const OTHER = hostPlatform() === "mac" ? { ctrlKey: true } : { metaKey: true };

describe("skill names", () => {
  const backdrop = () =>
    document.querySelector(".conversation-composer-backdrop");

  it("tints a known command under the field without touching its value", () => {
    draw(withSession());
    type("/review src");
    expect(composerField()).toHaveValue("/review src");
    expect(backdrop()?.textContent).toBe("/review src​");
    expect(
      [
        ...document.querySelectorAll(".conversation-composer-backdrop mark"),
      ].map((mark) => mark.textContent),
    ).toEqual(["/review"]);
    expect(backdrop()).toHaveAttribute("aria-hidden", "true");
  });

  it("draws no backdrop for an unknown name", () => {
    draw(withSession());
    type("/foo bar");
    expect(backdrop()).toBeNull();
  });

  it("tints the person's sent message the same way", () => {
    draw(withSession([entryEvent(user("u1", "/review the diff, /foo"))]));
    const text = document.querySelector(".conversation-user-text");
    expect(
      [...(text?.querySelectorAll(".conversation-skill") ?? [])].map(
        (span) => span.textContent,
      ),
    ).toEqual(["/review"]);
    expect(text?.textContent).toBe("/review the diff, /foo");
  });
});

describe("sending", () => {
  /** A DevHub that never answers what it is sent. */
  const silent = () =>
    fakeActions({ send: vi.fn(() => new Promise<void>(() => undefined)) });

  it("sends on ⌘Return and empties the field in the same frame, answered or not", () => {
    const { actions } = draw(withSession(), silent());
    type("fix the build");
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith("fix the build", [], {
      words: "",
    });
    expect(composerField()).toHaveValue("");
    expect(composerField()).toBeEnabled();
  });

  it("sends each message typed while DevHub has not answered, in order, and none twice", () => {
    const { actions } = draw(withSession(), silent());
    type("first");
    press("Enter", COMMAND_HELD);
    // Pressed again on the field the send has emptied: still that send.
    press("Enter", COMMAND_HELD);
    type("second");
    press("Enter", COMMAND_HELD);
    // The same words again are a new message.
    type("second");
    press("Enter", COMMAND_HELD);
    expect(vi.mocked(actions.send).mock.calls).toEqual([
      ["first", [], { words: "" }],
      ["second", [], { words: "" }],
      ["second", [], { words: "" }],
    ]);
    expect(composerField()).toHaveValue("");
  });

  it("sends once for a key held down", () => {
    const { actions } = draw(
      withSession([RUNNING, waitingFor("held:1", "look at the tests")]),
      silent(),
    );
    type("only once");
    press("Enter", COMMAND_HELD);
    press("Enter", { ...COMMAND_HELD, repeat: true });
    press("Enter", { ...COMMAND_HELD, repeat: true });
    expect(actions.send).toHaveBeenCalledOnce();
    expect(actions.sendPendingNow).not.toHaveBeenCalled();
  });

  it("leaves Return and Shift+Return to the field, as a new line, and sends nothing", () => {
    const { actions } = draw(withSession());
    type("first line");
    for (const init of [{}, { shiftKey: true }]) {
      // Not taken: the textarea's own Return puts the new line in.
      expect(
        fireEvent.keyDown(composerField(), { key: "Enter", ...init }),
      ).toBe(true);
    }
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("sends on no other modifier with Return", () => {
    const { actions } = draw(withSession());
    type("not yet");
    press("Enter", OTHER);
    press("Enter", { altKey: true });
    press("Enter", { ...COMMAND_HELD, shiftKey: true });
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("sends nothing while an input method is composing", () => {
    const { actions } = draw(withSession());
    type("にほんご");
    press("Enter", { ...COMMAND_HELD, isComposing: true });
    press("Enter", { ...COMMAND_HELD, keyCode: 229 });
    fireEvent.compositionStart(composerField());
    press("Enter", COMMAND_HELD);
    expect(actions.send).not.toHaveBeenCalled();
    fireEvent.compositionEnd(composerField());
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledOnce();
  });

  it("says the send key where it says what the keys do, and not in the empty field", () => {
    draw(withSession());
    expect(COMPOSER_PLACEHOLDER).toBe("エージェントにメッセージ…");
    expect(
      document.querySelector(".conversation-empty .mac-empty-message"),
    ).toHaveTextContent(`${submitKeys()} で送信、${displayKeys("↩")} で改行`);
    expect(screen.getByRole("button", { name: "送信" })).toHaveAttribute(
      "title",
      `送信（${submitKeys()}）`,
    );
  });

  it("sends nothing that is only whitespace", () => {
    const { actions } = draw(withSession());
    type("   \n ");
    press("Enter", COMMAND_HELD);
    expect(actions.send).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "送信" })).toBeDisabled();
  });

  it("gives the words back ahead of what was typed since, the caret where it was in that, when DevHub could not hold them", async () => {
    const lost = new Error("disk full");
    let refuse: (error: Error) => void = () => undefined;
    const actions = fakeActions({
      send: vi.fn(
        () =>
          new Promise<void>((_, reject) => {
            refuse = reject;
          }),
      ),
    });
    draw(withSession(), actions);
    type("do not lose this");
    press("Enter", COMMAND_HELD);
    composerField().focus();
    type("typed since");
    composerField().setSelectionRange(5, 5);
    await act(async () => {
      refuse(lost);
    });
    expect(actions.reportFailure).toHaveBeenCalledWith(lost);
    expect(composerField()).toHaveValue("do not lose this\n\ntyped since");
    const caret = "do not lose this\n\ntyped".length;
    expect(composerField().selectionStart).toBe(caret);
    expect(composerField().selectionEnd).toBe(caret);
  });

  it("touches nothing typed or attached after the send went out, whenever it is answered", async () => {
    let deliver: () => void = () => {};
    const actions = fakeActions({
      send: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            deliver = resolve;
          }),
      ),
    });
    draw(withSession(), actions);
    type("first");
    press("Enter", COMMAND_HELD);
    // The very words sent, typed again: they are not the ones sent.
    type("first");
    await act(async () => {
      deliver();
    });
    expect(composerField()).toHaveValue("first");
  });

  it("sends mid-turn too: the CLI decides what a message during a turn means", () => {
    const { actions } = draw(withSession([RUNNING]));
    type("also check the tests");
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith("also check the tests", [], {
      words: "",
    });
  });
});

describe("a goal", () => {
  const withGoal = () => {
    const base = withSession();
    return {
      ...base,
      session: {
        ...base.session,
        goals: { by: "cli", pause: true, budget: true },
        commands: [
          ...base.session.commands,
          aSlashCommand({
            trigger: "/" as const,
            name: "goal",
            route: "goal" as const,
          }),
        ],
      },
    } as Transcript;
  };

  it("leaves the field as a message does, is the draft until the CLI is asked, and comes back if it could not be", async () => {
    let refuse: (error: Error) => void = () => undefined;
    const actions = fakeActions({
      goal: vi.fn(
        () =>
          new Promise<void>((_, reject) => {
            refuse = reject;
          }),
      ),
    });
    draw(withGoal(), actions);
    type("/goal ship it");
    press("Enter", COMMAND_HELD);
    expect(actions.goal).toHaveBeenCalledWith(
      { action: "set", objective: "ship it", tokenBudget: undefined },
      "typed",
    );
    expect(composerField()).toHaveValue("");
    fireEvent(window, new Event("pagehide"));
    expect(actions.saveDraft).toHaveBeenLastCalledWith("/goal ship it");
    await act(async () => {
      refuse(new Error("the host is gone"));
    });
    expect(composerField()).toHaveValue("/goal ship it");
    expect(actions.reportFailure).toHaveBeenCalledOnce();
  });

  it("the CLI's goal does not take stays in the field, with why", async () => {
    const { actions } = draw(withGoal());
    type("/goal");
    press("Enter", COMMAND_HELD);
    await waitFor(() => expect(actions.reportFailure).toHaveBeenCalledOnce());
    expect(actions.goal).not.toHaveBeenCalled();
    expect(composerField()).toHaveValue("/goal");
  });
});

describe("a goal over the composer", () => {
  it("says whose the checks are, and offers a failed one again", () => {
    const base = withSession();
    const { actions } = draw({
      ...base,
      session: {
        ...base.session,
        goals: { by: "devhub", pause: true, budget: false },
      },
      goal: anAgentGoal({
        objective: "ship it",
        status: "check-failed",
        checks: 2,
        lastReason: "no answer came",
      }),
    });
    const row = screen.getByRole("status", { name: /^目標 \(確認に失敗\)/ });
    expect(row).toHaveTextContent("DevHub が 2 回確認して未達");
    expect(row).toHaveTextContent("no answer came");
    expect(row).toHaveAttribute("data-mark", "waiting");
    fireEvent.click(within(row).getByRole("button", { name: "再試行" }));
    expect(actions.goal).toHaveBeenCalledWith({ action: "resume" }, "pressed");
  });

  it("says nothing of the checks that found it unmet once it is met", () => {
    const base = withSession();
    draw({
      ...base,
      session: {
        ...base.session,
        goals: { by: "devhub", pause: true, budget: false },
      },
      goal: anAgentGoal({
        objective: "ship it",
        status: "complete",
        checks: 2,
        lastReason: "every test passes",
      }),
    });
    const row = screen.getByRole("status", { name: /^目標 \(達成\)/ });
    expect(row).toHaveTextContent("DevHub が確認");
    expect(row).not.toHaveTextContent("未達");
  });

  it("says when a failed check is tried again by itself", () => {
    const base = withSession();
    draw({
      ...base,
      session: {
        ...base.session,
        goals: { by: "devhub", pause: true, budget: false },
      },
      goal: anAgentGoal({
        objective: "ship it",
        status: "check-waiting",
        checks: 0,
        lastReason: "no answer came",
        retryAt: Date.now() + 60_000,
      }),
    });
    const row = screen.getByRole("status", { name: /再試行待ち/ });
    expect(row).toHaveTextContent(/次回 .*DevHub が確認/);
    expect(within(row).getByRole("button", { name: "再試行" })).toBeVisible();
  });
});

describe("a loop", () => {
  const next = Date.now() + 600_000;
  const loop: ShownLoop = {
    instruction: "look at the build",
    by: { kind: "person" },
    paced: "fixed",
    every: 600_000,
    next,
    runs: 2,
    maxRuns: 100,
    until: next + 86_400_000,
    session: sessionId("s1"),
    paused: undefined,
    ended: undefined,
    failure: undefined,
    due: false,
    limit: undefined,
  };

  it("is asked for by its line, whatever the Agent's own commands are", () => {
    const { actions } = draw(withSession());
    type("/loop 10m look at the build");
    press("Enter", COMMAND_HELD);
    expect(actions.loop).toHaveBeenCalledWith({
      action: "set",
      instruction: "look at the build",
      every: 600_000,
      times: undefined,
    });
    expect(actions.send).not.toHaveBeenCalled();
    expect(composerField()).toHaveValue("");
  });

  it("says over the composer when it comes next, and stops at a press", () => {
    const { actions } = draw({ ...withSession(), loop });
    const row = screen.getByRole("status", { name: /^繰り返し \(動作中\)/ });
    expect(row).toHaveTextContent(/次回 .*10 分ごと · 2\/100 回/);
    fireEvent.click(within(row).getByRole("button", { name: "一時停止" }));
    fireEvent.click(within(row).getByRole("button", { name: "止める" }));
    expect(vi.mocked(actions.loop).mock.calls).toEqual([
      [{ action: "pause" }],
      [{ action: "stop" }],
    ]);
  });

  it("has no button on a page that may not ask, and still says how it stands", () => {
    render(
      <StandingRequestsProvider value={false}>
        <ConversationActionsProvider value={fakeActions()}>
          <StandingBar transcript={{ ...withSession(), loop }} />
        </ConversationActionsProvider>
      </StandingRequestsProvider>,
    );
    const row = screen.getByRole("status", { name: /^繰り返し \(動作中\)/ });
    expect(row).toHaveTextContent(/次回 /);
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("leaves what is being typed as it is when it comes", () => {
    const { redraw } = draw({ ...withSession(), loop });
    type("half a sen");
    redraw({ ...withSession(), loop: { ...loop, due: true } });
    redraw({ ...withSession(), loop: { ...loop, runs: 3 } });
    expect(composerField()).toHaveValue("half a sen");
  });

  it("says why it stands paused, and how to go on", () => {
    draw({ ...withSession(), loop: { ...loop, paused: "program" } });
    const row = screen.getByRole("status", { name: /一時停止中/ });
    expect(row).toHaveTextContent("プログラムが止まったため");
    expect(within(row).getByRole("button", { name: "再開" })).toBeVisible();
  });
});

describe("when the conversation takes no input", () => {
  const cases: readonly [ConversationState, string][] = [
    [
      {
        phase: "broken",
        failure: { code: "not_signed_in", detail: "" },
      },
      "エージェントの CLI に再サインインして再起動するまで、この会話は入力を受け付けません。",
    ],
    [
      {
        phase: "broken",
        failure: { code: "protocol_mismatch", detail: "assistant.content" },
      },
      "この会話はこれ以上入力を受け付けません: エージェントの出力を読み込めませんでした。",
    ],
  ];
  for (const [state, reason] of cases) {
    it(`says why: ${state.phase}${state.phase === "broken" ? ` (${state.failure.code})` : ""}`, () => {
      draw(withSession([{ type: "state", state }]));
      expect(composerField()).toBeDisabled();
      expect(composerField()).toHaveAttribute("placeholder", reason);
      expect(screen.getByRole("combobox", { name: "モデル" })).toBeDisabled();
    });
  }

  it("takes input once it is ready, with the usual hint", () => {
    draw(withSession());
    expect(composerField()).toBeEnabled();
    expect(composerField()).toHaveAttribute(
      "placeholder",
      COMPOSER_PLACEHOLDER,
    );
  });

  it("says of an Agent whose launch failed that it goes once the Agent is started again", () => {
    expect(composerPlaceholder({ phase: "connecting" }, true)).toMatch(
      /再試行/u,
    );
  });

  it("says of a CLI started again no more than that it is being made ready: a restart rewinds nothing", () => {
    expect(composerPlaceholder({ phase: "ready", turn: "rewinding" })).toBe(
      "エージェントの準備中… 完了したら送信",
    );
  });

  it("says that it connects only once that has lasted", () => {
    vi.useFakeTimers();
    document.documentElement.style.setProperty("--wait-after", "320ms");
    try {
      const state = { phase: "connecting" } as const;
      draw(withSession([{ type: "state", state }]));
      const said = () => composerField().getAttribute("placeholder");
      expect(said()).toBe(COMPOSER_PLACEHOLDER);
      act(() => {
        vi.advanceTimersByTime(319);
      });
      expect(said()).toBe(COMPOSER_PLACEHOLDER);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(said()).toBe(composerPlaceholder(state));
    } finally {
      document.documentElement.style.removeProperty("--wait-after");
      vi.useRealTimers();
    }
  });

  it("takes input while the Agent cannot take it yet, saying it waits", async () => {
    for (const state of [
      { phase: "connecting" },
      { phase: "ready", turn: "rewinding" },
    ] as const) {
      cleanup();
      const { actions } = draw(withSession([{ type: "state", state }]));
      expect(composerField()).toBeEnabled();
      await waitFor(() =>
        expect(composerField()).toHaveAttribute(
          "placeholder",
          composerPlaceholder(state),
        ),
      );
      expect(composerPlaceholder(state)).toMatch(/… .*たら送信$/);
      // The settings are the CLI's: they wait for it.
      expect(screen.getByRole("combobox", { name: "モデル" })).toBeDisabled();
      type("later");
      press("Enter", COMMAND_HELD);
      expect(actions.send).toHaveBeenCalledWith("later", [], { words: "" });
    }
  });
});

describe("slash commands", () => {
  it("offers the Agent's own commands after a /, with what each does", () => {
    draw(withSession());
    type("/");
    const list = screen.getByRole("listbox", { name: "コマンド" });
    const options = within(list).getAllByRole("option");
    // DevHub's own first, on every Agent.
    expect(options.map((option) => option.textContent)).toEqual([
      ...OWN_COMMANDS.map(
        ({ name, argumentHint, description }) =>
          `/${name}${argumentHint ?? ""}${description}`,
      ),
      "/review[path]Review the current diff",
      "/compactSummarize the conversation so far",
      "/modelChoose the model",
    ]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    // The keys stay in the field, which says the highlighted row, and still
    // does when the focus comes back to it with no card to lend itself to.
    const field = composerField();
    act(() => {
      field.blur();
      field.focus();
    });
    expect(field).toHaveAttribute("aria-activedescendant", options[0]!.id);
  });

  it("says the highlighted command's whole description under the list, and keeps it in view as the arrows move", () => {
    draw(withSession());
    type("/");
    const scrolled = vi.mocked(Element.prototype.scrollIntoView);
    scrolled.mockClear();
    press("ArrowDown");
    const options = within(
      screen.getByRole("listbox", { name: "コマンド" }),
    ).getAllByRole("option");
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(options[1]).toHaveAccessibleDescription(
      OWN_COMMANDS[1]!.description,
    );
    expect(options[0]).not.toHaveAccessibleDescription();
    expect(scrolled.mock.contexts.at(-1)).toBe(options[1]);
    expect(scrolled).toHaveBeenLastCalledWith({ block: "nearest" });
  });

  it("draws every command on one line, cutting only the description (and a long hint) with an ellipsis", () => {
    draw(withSession());
    type("/");
    const option = within(screen.getByRole("listbox")).getAllByRole(
      "option",
    )[0]!;
    // Drawn as DevHub's other lists are.
    expect(option).toHaveClass("mac-list-row");
    // jsdom applies no stylesheet, so the rules are read where they are written.
    // The bodies of every rule that names the part.
    const css = readSheet("src/shell/styles/macos.css");
    const rule = (part: string) =>
      [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
        .filter(([, selector]) =>
          selector!.split(",").some((one) => one.trim().endsWith(part)),
        )
        .map(([, , body]) => body)
        .join("");
    const name = rule(".mac-option-name");
    expect(name).toMatch(/flex:\s*none/);
    expect(name).toMatch(/white-space:\s*nowrap/);
    for (const cut of [".mac-option-hint", ".mac-option-description"]) {
      const each = rule(cut);
      expect(each, cut).toMatch(/white-space:\s*nowrap/);
      expect(each, cut).toMatch(/overflow:\s*hidden/);
      expect(each, cut).toMatch(/text-overflow:\s*ellipsis/);
      expect(each, cut).toMatch(/min-width:\s*0/);
    }
  });

  it("narrows the list as the name is typed, and closes once the name is done", () => {
    draw(withSession());
    type("/com");
    expect(
      within(screen.getByRole("listbox")).getAllByRole("option"),
    ).toHaveLength(1);
    type("/compact now");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("completes a message command into the text with Enter or Tab, and sends nothing", () => {
    const { actions } = draw(withSession());
    type("/");
    for (let at = 0; at <= OWN_COMMANDS.length; at += 1) press("ArrowDown");
    press("Enter");
    expect(composerField()).toHaveValue("/compact ");
    expect(actions.send).not.toHaveBeenCalled();
    type("/rev");
    press("Tab");
    expect(composerField()).toHaveValue("/review ");
  });

  it("picks with Return while the list is open, not while an input method is composing, and ⌘Return sends what is typed", () => {
    const { actions } = draw(withSession());
    type("/rev");
    press("Enter", { isComposing: true });
    expect(composerField()).toHaveValue("/rev");
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith("/rev", [], { words: "" });
  });

  it("opens the header's picker for a command DevHub handles itself", () => {
    const { actions } = draw(withSession());
    type("/mod");
    press("Enter");
    const picker = settingPicker("モデル");
    expect(picker).toHaveFocus();
    expect(picker).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listbox", { name: "モデル" })).toBeVisible();
    expect(composerField()).toHaveValue("");
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("closes the list on Esc without stopping the turn", () => {
    const { actions } = draw(withSession([RUNNING]));
    type("/");
    press("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(actions.interrupt).not.toHaveBeenCalled();
    // A further Esc is the turn's.
    press("Escape");
    expect(actions.interrupt).toHaveBeenCalledOnce();
  });

  it("sends a line that matches no command as it is", () => {
    const { actions } = draw(withSession());
    type("/zzz");
    expect(screen.queryByRole("listbox")).toBeNull();
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith("/zzz", [], { words: "" });
  });
});

describe("skills", () => {
  const SKILLS: readonly SlashCommand[] = [
    ...COMMANDS,
    aSlashCommand({
      trigger: "$",
      name: "release-notes",
      description: "Write release notes",
      route: "message",
    }),
    aSlashCommand({
      trigger: "$",
      name: "skill-creator",
      description: "Create a skill",
      route: "message",
    }),
  ];
  const withSkills = () => withSession([], { ...SESSION, commands: SKILLS });

  it("offers the Agent's skills after a $, anywhere in the message, and only its commands after a /", () => {
    draw(withSkills());
    type("$");
    expect(
      within(screen.getByRole("listbox", { name: "スキル" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "$release-notesWrite release notes",
      "$skill-creatorCreate a skill",
    ]);
    type("please use $sk");
    expect(
      within(screen.getByRole("listbox", { name: "スキル" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["$skill-creatorCreate a skill"]);
    type("/");
    expect(
      within(screen.getByRole("listbox", { name: "コマンド" }))
        .getAllByRole("option")
        .map((option) => option.textContent?.slice(0, 1)),
    ).toEqual(["/", "/", "/", ...OWN_COMMANDS.map(() => "/")]);
    // Not in the middle of a word, and not once the name is done.
    type("a$re");
    expect(screen.queryByRole("listbox")).toBeNull();
    type("use $release-notes now");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("completes the skill in place of what was typed after the $, keeping the words before it, and sends nothing", () => {
    const { actions } = draw(withSkills());
    type("please use $rel");
    press("Enter");
    expect(composerField()).toHaveValue("please use $release-notes ");
    expect(actions.send).not.toHaveBeenCalled();
  });
});

describe("history", () => {
  const said = withSession([
    entryEvent(user("u1", "first thing")),
    entryEvent(user("u2", "from a template", "injection")),
    entryEvent(user("u3", "second thing")),
    entryEvent(user("u4", "second thing")),
    entryEvent(
      tool("task", "タスク", {
        spawns: aSubagentInfo({
          label: "Explore",
          prompt: "",
          state: "succeeded",
        }),
      }),
    ),
    entryEvent(user("sub", "a subagent's prompt", "person", "task")),
  ]);

  it("walks what the person said to this Agent, newest first, on an empty composer", () => {
    draw(said);
    press("ArrowUp");
    expect(composerField()).toHaveValue("second thing");
    press("ArrowUp");
    expect(composerField()).toHaveValue("first thing");
    press("ArrowUp");
    expect(composerField()).toHaveValue("first thing");
    press("ArrowDown");
    expect(composerField()).toHaveValue("second thing");
    press("ArrowDown");
    expect(composerField()).toHaveValue("");
  });

  it("leaves ↑ to the text once the person has typed something of their own", () => {
    draw(said);
    type("a draft");
    press("ArrowUp");
    expect(composerField()).toHaveValue("a draft");
    press("ArrowUp");
    type("second thing, edited");
    press("ArrowUp");
    expect(composerField()).toHaveValue("second thing, edited");
  });
});

describe("stopping a turn", () => {
  it("stops a running turn on Esc or Ctrl+C, from the composer, the transcript, or with the keyboard nowhere", () => {
    const { actions } = draw(
      withSession([RUNNING, entryEvent(user("u1", "go"))]),
    );
    press("Escape");
    fireEvent.keyDown(composerField(), { key: "c", ctrlKey: true });
    fireEvent.keyDown(document.querySelector(".conversation-scroll")!, {
      key: "Escape",
    });
    // A click on the transcript's words leaves the keyboard on the body.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(actions.interrupt).toHaveBeenCalledTimes(4);
  });

  it("leaves those keys alone while the pane is not the one shown, or when they are typed outside it", () => {
    const { actions, redraw } = draw(
      withSession([RUNNING, entryEvent(user("u1", "go"))]),
    );
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    fireEvent.keyDown(elsewhere, { key: "Escape" });
    redraw(withSession([RUNNING, entryEvent(user("u1", "go"))]), true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    elsewhere.remove();
    expect(actions.interrupt).not.toHaveBeenCalled();
  });

  it("does nothing on those keys when no turn is running, or while composing", () => {
    const { actions, redraw } = draw(withSession());
    press("Escape");
    fireEvent.keyDown(composerField(), { key: "c", ctrlKey: true });
    redraw(withSession([RUNNING]));
    press("Escape", { isComposing: true });
    fireEvent.keyDown(composerField(), { key: "c", metaKey: true });
    expect(actions.interrupt).not.toHaveBeenCalled();
  });

  it("centres the glyph of Stop and of Send by its box, as a button that is never busy does", () => {
    draw(withSession([RUNNING]));
    for (const name of ["停止", "送信"])
      expect(
        screen
          .getByRole("button", { name })
          .querySelector(".mac-button-glyph > :first-child > svg"),
      ).not.toBeNull();
    // jsdom applies no stylesheet: on a line of text the glyph sat 3px high.
    expect(readSheet("src/shell/styles/macos.css")).toMatch(
      /\.mac-button-glyph > :not\(\.mac-spinner\) \{\s*display: flex;\s*align-items: center;\s*\}/u,
    );
  });

  it("keeps Stop's place among the buttons while no turn runs, so none of them moves", () => {
    const { redraw } = draw(withSession());
    const buttons = () => [
      ...document.querySelectorAll(".conversation-composer-actions > button"),
    ];
    const idle = buttons();
    expect(idle[0]).toHaveClass("conversation-stop");
    expect(idle[0]).toBeDisabled();
    expect(idle[0]).toHaveAttribute("data-idle");
    redraw(withSession([RUNNING]));
    expect(buttons()).toEqual(idle);
    expect(screen.getByRole("button", { name: "停止" })).toBe(idle[0]);
    expect(idle[0]).not.toHaveAttribute("data-idle");
    // jsdom applies no stylesheet: unseen, and laid out.
    expect(readSheet("src/shell/conversation/composer.css")).toMatch(
      /\.conversation-composer-actions > \[data-idle\] \{\s*visibility: hidden;\s*\}/u,
    );
  });

  it("offers Stop in the header only while a turn runs, and reports a stop that failed", async () => {
    const refused = new Error("no turn to stop");
    const actions = fakeActions({
      interrupt: vi.fn(() => Promise.reject(refused)),
    });
    const { redraw } = draw(withSession(), actions);
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
    redraw(withSession([RUNNING]));
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(refused),
    );
  });
});

describe("focus", () => {
  it("puts the keyboard in the composer of a shown pane while it connects, since what is typed is held", () => {
    draw(withSession([{ type: "state", state: { phase: "connecting" } }]));
    expect(composerField()).toHaveFocus();
  });

  describe("beside another pane of the window", () => {
    const pane = (page: PageId): ChildIdentity => ({
      kind: "page",
      workspaceId: aWorkspaceId("w"),
      ...kindPage(page === "1" ? "terminal" : "agent", page),
      pane: page,
    });
    const BROKEN: ConversationEvent = {
      type: "state",
      state: {
        phase: "broken",
        failure: { code: "not_signed_in", detail: "" },
      },
    };
    /** The conversation in the window's Agent pane, a terminal beside it. */
    const beside = (event: ConversationEvent) => {
      const drawn = draw(withSession([event]));
      const terminal = document.createElement("textarea");
      terminal.dataset["focusHome"] = "";
      const other = document.createElement("div");
      other.append(terminal);
      document.body.append(other);
      registerRegion(pane(aPageId("1")), other);
      registerRegion(pane(aPageId("2")), drawn.container);
      return { ...drawn, terminal };
    };
    afterEach(() => {
      resetKeyboardForTests();
      document.body.replaceChildren();
    });

    it("leaves the keyboard with someone typing there when the conversation becomes able to take input", () => {
      const { redraw, terminal } = beside(BROKEN);
      expect(composerField()).toBeDisabled();
      place({ identity: pane(aPageId("1")), sequence: 1 });
      expect(terminal).toHaveFocus();
      redraw(withSession());
      expect(composerField()).toBeEnabled();
      expect(terminal).toHaveFocus();
    });

    it("takes the keyboard once it can when the person opened it before then", () => {
      const { redraw, container } = beside(BROKEN);
      place({ identity: pane(aPageId("2")), sequence: 1 });
      expect(container).toHaveFocus();
      redraw(withSession());
      expect(composerField()).toHaveFocus();
    });
  });

  it("puts the keyboard in the composer when the pane is shown", () => {
    const { redraw } = draw(withSession(), fakeActions(), true);
    expect(composerField()).not.toHaveFocus();
    redraw(withSession(), false);
    expect(composerField()).toHaveFocus();
    screen.getByRole("combobox", { name: "モデル" }).focus();
    redraw(withSession(), true);
    redraw(withSession(), false);
    expect(composerField()).toHaveFocus();
  });

  it("a press on the toolbar's empty stretch lands in the field, at the end; one on a picker does not", () => {
    draw(withSession());
    fireEvent.change(composerField(), { target: { value: "hello" } });
    const model = screen.getByRole("combobox", { name: "モデル" });
    model.focus();
    const toolbar = document.querySelector<HTMLElement>(
      ".conversation-composer-toolbar",
    )!;
    expect(fireEvent.mouseDown(toolbar)).toBe(false);
    expect(composerField()).toHaveFocus();
    expect(composerField().selectionStart).toBe(5);
    model.focus();
    expect(fireEvent.mouseDown(model)).toBe(true);
    expect(composerField()).not.toHaveFocus();
  });
});

describe("the header", () => {
  it("offers the session's own choices and shows the current one", () => {
    draw(withSession());
    expect(settingValue("モデル")).toBe("Large");
    expect(openSetting("モデル").map((row) => row.textContent)).toEqual([
      "Large",
      "Small",
    ]);
    // No choices: a fact to read, not a picker.
    expect(screen.queryByRole("combobox", { name: "権限" })).toBeNull();
    expect(screen.getByText("権限").parentElement).toHaveTextContent("権限ask");
    // Nothing current and nothing to choose: not drawn at all.
    expect(screen.queryByText("Effort")).toBeNull();
  });

  it("asks for a change and moves only when the session says it has", async () => {
    const actions = fakeActions();
    const { redraw } = draw(withSession(), actions);
    fireEvent.click(openSetting("モデル")[1]!);
    expect(actions.setSetting).toHaveBeenCalledWith("model", "small");
    expect(screen.queryByRole("listbox")).toBeNull();
    // Until the session reports the change, the picker says what is true.
    expect(settingValue("モデル")).toBe("Large");
    redraw(
      withSession([], {
        ...SESSION,
        model: { ...SESSION.model, current: "small" },
      }),
    );
    expect(settingValue("モデル")).toBe("Small");
  });

  it("reports a change that failed and stays on the current value", async () => {
    const refused = new Error("unknown model");
    const actions = fakeActions({
      setSetting: vi.fn(() => Promise.reject(refused)),
    });
    draw(withSession(), actions);
    fireEvent.click(openSetting("モデル")[1]!);
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(refused),
    );
    expect(settingValue("モデル")).toBe("Large");
  });

  it("keeps a current value the choices do not list as a row, checked", () => {
    draw(
      withSession([], {
        ...SESSION,
        model: { ...SESSION.model, current: "experimental" },
      }),
    );
    expect(settingValue("モデル")).toBe("experimental");
    expect(
      openSetting("モデル").map((row) => [
        row.textContent,
        row.getAttribute("aria-checked"),
      ]),
    ).toEqual([
      ["experimental", "true"],
      ["Large", "false"],
      ["Small", "false"],
    ]);
  });

  it("says under the composer how full the context is, and nothing else the session used", () => {
    draw(
      withSession([
        {
          type: "usage",
          usage: aUsage({
            inputTokens: 10,
            outputTokens: 930,
            contextTokens: 170_000,
            contextWindow: 200_000,
            costUsd: 1.234,
            rateLimits: [
              {
                window: "5-hour",
                durationMinutes: 300,
                usedPercent: 20,
                resetsAt: undefined,
              },
            ],
          }),
        },
      ]),
    );
    const context = screen.getByRole("status", {
      name: "Context 85% · 170k / 200k",
    });
    expect(context).toHaveTextContent("Context 85% · 170k / 200k");
    // Near the end of the window: coloured, by the rule every meter uses.
    expect(context).toHaveAttribute("data-level", "near");
    expect(context.closest(".conversation-composer")?.contains(context)).toBe(
      true,
    );
    // Money and the rate limits are not the conversation's to draw.
    expect(document.body).not.toHaveTextContent("$1.23");
    expect(document.body).not.toHaveTextContent("5-hour");
    expect(document.querySelector(".conversation-header")).toBeNull();
  });

  it("draws no context readout until the CLI has said how full it is", () => {
    draw(withSession());
    expect(document.querySelector(".conversation-context")).toBeNull();
  });
});

describe("/resume", () => {
  const resumable = withSession([], {
    ...SESSION,
    commands: [
      ...COMMANDS,
      aSlashCommand({
        trigger: "/",
        name: "resume",
        description: "Go on with an earlier session in this Workspace",
        route: "resume",
      }),
    ],
  });

  it("typed out whole opens DevHub's session picker and sends nothing", () => {
    const actions = fakeActions();
    draw(resumable, actions);
    fireEvent.change(composerField(), { target: { value: "/resume" } });
    fireEvent.keyDown(composerField(), { key: "Escape" });
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.openResume).toHaveBeenCalledOnce();
    expect(actions.send).not.toHaveBeenCalled();
    expect(composerField()).toHaveValue("");
  });

  it("chosen from the completions opens the picker too", () => {
    const actions = fakeActions();
    draw(resumable, actions);
    fireEvent.change(composerField(), { target: { value: "/resu" } });
    fireEvent.keyDown(composerField(), { key: "Enter" });
    expect(actions.openResume).toHaveBeenCalledOnce();
    expect(actions.send).not.toHaveBeenCalled();
  });
});

describe("/mcp", () => {
  it("typed out whole opens DevHub's MCP panel and sends nothing", () => {
    const actions = fakeActions();
    draw(
      withSession([], {
        ...SESSION,
        commands: [
          ...COMMANDS,
          aSlashCommand({
            trigger: "/",
            name: "mcp",
            description: "MCP サーバー",
            route: "mcp",
          }),
        ],
      }),
      actions,
    );
    fireEvent.change(composerField(), { target: { value: "/mcp" } });
    fireEvent.keyDown(composerField(), { key: "Escape" });
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.openMcp).toHaveBeenCalledOnce();
    expect(actions.send).not.toHaveBeenCalled();
  });
});

describe("/restart", () => {
  const restartable = withSession([], {
    ...SESSION,
    commands: [
      ...COMMANDS,
      aSlashCommand({
        trigger: "/",
        name: "restart",
        description:
          "Restart the session: start the CLI again, reconnecting its MCP servers",
        route: "restart",
      }),
    ],
  });

  it("typed out whole restarts the session through DevHub and sends nothing", () => {
    const actions = fakeActions();
    draw(restartable, actions);
    fireEvent.change(composerField(), { target: { value: "/restart" } });
    fireEvent.keyDown(composerField(), { key: "Escape" });
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.restart).toHaveBeenCalledOnce();
    expect(actions.send).not.toHaveBeenCalled();
    expect(composerField()).toHaveValue("");
  });

  it("says why when the restart is refused", async () => {
    const refused = new Error("not now");
    const actions = fakeActions({
      restart: vi.fn(() => Promise.reject(refused)),
    });
    draw(restartable, actions);
    fireEvent.change(composerField(), { target: { value: "/restart" } });
    fireEvent.keyDown(composerField(), { key: "Escape" });
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(refused),
    );
  });
});

describe("requests from the keyboard", () => {
  const waiting = withSession([
    entryEvent(tool("t1", "Bash: npm test", { status: "running" })),
    opened(toolRequest("r1", "t1")),
  ]);

  it("names the waiting requests over the composer, and goes to the first one", () => {
    draw(waiting);
    const line = screen.getByRole("button", {
      name: /回答待ちのリクエスト 1 件/,
    });
    fireEvent.click(line);
    expect(keysOn()).toBe(
      screen.getByRole("group", { name: "エージェントが回答を待っている" }),
    );
  });

  it("presses a choice with its number", async () => {
    const { actions } = draw(waiting);
    aMomentLater();
    const card = screen.getByRole("group", {
      name: "エージェントが回答を待っている",
    });
    fireEvent.keyDown(card, { key: "2" });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("r1", {
        kind: "choice",
        choiceId: "always",
        text: undefined,
      }),
    );
  });

  it("opens the text field for a numbered choice that takes text, and types digits there", () => {
    const { actions } = draw(waiting);
    aMomentLater();
    const card = screen.getByRole("group", {
      name: "エージェントが回答を待っている",
    });
    fireEvent.keyDown(card, { key: "3" });
    const field = screen.getByRole("textbox", { name: "Deny" });
    fireEvent.keyDown(field, { key: "1" });
    expect(actions.answer).not.toHaveBeenCalled();
  });

  it("goes back to the composer on Esc, and does not stop the turn", () => {
    const { actions } = draw(
      withSession([
        RUNNING,
        entryEvent(tool("t1", "Bash: npm test", { status: "running" })),
        opened(toolRequest("r1", "t1")),
      ]),
    );
    const card = screen.getByRole("group", {
      name: "エージェントが回答を待っている",
    });
    card.focus();
    fireEvent.keyDown(card, { key: "Escape" });
    expect(composerField()).toHaveFocus();
    expect(actions.interrupt).not.toHaveBeenCalled();
  });

  it("says how many are waiting when there are several", () => {
    draw(
      withSession([
        entryEvent(tool("t1", "Bash: a", { status: "running" })),
        opened(toolRequest("r1", "t1")),
        opened(toolRequest("r2", undefined)),
      ]),
    );
    expect(
      screen.getByRole("button", {
        name: /回答待ちのリクエスト 2 件/,
      }),
    ).toBeInTheDocument();
  });
});

describe("rewinding", () => {
  const REWINDS: SessionFacts = { ...SESSION, canRewind: true };
  const TWO = [
    entryEvent(user("u1", "first")),
    entryEvent(user("u2", "second")),
  ];

  function rewindButton(id: string) {
    return within(entry(id)).queryByRole("button", {
      name: "ここまで巻き戻す",
    });
  }

  it("is offered on each of the person's messages, while the session can take turns back and nothing runs", () => {
    const { redraw } = draw(withSession(TWO, REWINDS));
    expect(rewindButton("u1")).toBeInTheDocument();
    expect(rewindButton("u2")).toBeInTheDocument();

    redraw(withSession(TWO, SESSION));
    expect(rewindButton("u2")).toBeNull();

    redraw(withSession([...TWO, RUNNING], REWINDS));
    expect(rewindButton("u1")).toBeNull();
  });

  it("asks first, saying files are not changed back, and gives up on Cancel", () => {
    const { actions } = draw(withSession(TWO, REWINDS));
    fireEvent.click(rewindButton("u1")!);
    const ask = within(entry("u1")).getByRole("group", {
      name: "ここまで巻き戻す",
    });
    expect(ask).toHaveTextContent(REWIND_NOTE);
    expect(REWIND_NOTE).toContain(
      "このメッセージの前まで巻き戻しますか？ このメッセージ以降は会話から消え、その文面は入力欄に戻ります。エージェントが変更したファイルは元に戻りません。",
    );
    fireEvent.click(within(ask).getByRole("button", { name: "キャンセル" }));
    expect(
      within(entry("u1")).queryByRole("group", { name: "ここまで巻き戻す" }),
    ).toBeNull();
    expect(actions.rewind).not.toHaveBeenCalled();
  });

  it("puts the message's words back in the composer, ahead of the draft, once it is rewound", async () => {
    const { actions } = draw(withSession(TWO, REWINDS));
    type("a draft");
    fireEvent.click(rewindButton("u1")!);
    fireEvent.click(
      within(entry("u1")).getByRole("button", { name: "巻き戻す" }),
    );
    expect(actions.rewind).toHaveBeenCalledWith(entryId("u1"));
    await waitFor(() =>
      expect(composerField()).toHaveValue("first\n\na draft"),
    );
    expect(composerField()).toHaveFocus();
  });

  it("leaves the composer alone when the CLI would not rewind", async () => {
    const actions = fakeActions({
      rewind: vi.fn(() => Promise.resolve("refused" as const)),
    });
    draw(withSession(TWO, REWINDS), actions);
    fireEvent.click(rewindButton("u2")!);
    fireEvent.click(
      within(entry("u2")).getByRole("button", { name: "巻き戻す" }),
    );
    await waitFor(() => expect(actions.rewind).toHaveBeenCalled());
    await Promise.resolve();
    expect(composerField()).toHaveValue("");
    expect(actions.reportFailure).not.toHaveBeenCalled();
  });

  it("hands a refused rewind to the page's root", async () => {
    const refused = new Error(
      "エージェントはターンの途中です。止めてから巻き戻してください。",
    );
    const actions = fakeActions({
      rewind: vi.fn(() => Promise.reject(refused)),
    });
    draw(withSession(TWO, REWINDS), actions);
    fireEvent.click(rewindButton("u2")!);
    fireEvent.click(
      within(entry("u2")).getByRole("button", { name: "巻き戻す" }),
    );
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(refused),
    );
  });
});

describe("messages waiting to be sent", () => {
  const HELD: ConversationEvent = {
    type: "pending",
    pending: [
      aPendingMessage({
        id: pendingId("held:1"),
        text: "look at the tests",
        state: { kind: "waiting" },
      }),
      aPendingMessage({
        id: pendingId("held:2"),
        text: "and the docs",
        state: { kind: "stands", failure: "the host is gone" },
      }),
    ],
  };
  function waiting() {
    return screen.getByRole("list", { name: "送信待ち" });
  }
  function item(text: string) {
    return within(waiting())
      .getAllByRole("listitem")
      .find((each) => each.textContent?.includes(text))!;
  }

  it("lists each one with what it waits for, or why it was not sent", () => {
    draw(withSession([RUNNING, HELD]));
    // What "queued" means is said once, under the pointer.
    expect(
      item("look at the tests").querySelector(".conversation-pending-label"),
    ).toHaveAttribute("title", PENDING_TOOLTIP);
    expect(item("and the docs")).toHaveTextContent("未送信: the host is gone");
  });

  it("sends the oldest now on ⌘Return in an empty composer, and leaves a typed message to be queued", async () => {
    const { actions } = draw(withSession([RUNNING, HELD]));
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.sendPendingNow).toHaveBeenCalledTimes(1);
    expect(actions.sendPendingNow).toHaveBeenCalledWith(pendingId("held:1"));
    expect(actions.send).not.toHaveBeenCalled();
    await act(async () => {});
    type("one more");
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.sendPendingNow).toHaveBeenCalledTimes(1);
    expect(actions.send).toHaveBeenCalledWith("one more", [], { words: "" });
  });

  it("are the transcript's last lines, after the activity line, in its scroll and not over the composer", () => {
    draw(withSession([RUNNING, HELD]));
    const list = waiting();
    const transcript = list.closest(".conversation-transcript");
    expect(transcript?.closest(".conversation-scroll")).not.toBeNull();
    expect(transcript?.lastElementChild).toBe(list);
    expect(list.previousElementSibling).toHaveClass("conversation-activity");
    expect(list.closest(".conversation-composer")).toBeNull();
    expect(list.closest(".conversation-dock")).toBeNull();
  });

  it("cuts a long one to a few lines, the cut kept for the find bar to open", () => {
    const long = Array.from({ length: 80 }, (_, n) => `line ${n}`).join("\n");
    draw(
      withSession([
        RUNNING,
        {
          type: "pending",
          pending: [
            aPendingMessage({
              id: pendingId("held:1"),
              text: long,
              state: { kind: "waiting" },
            }),
          ],
        },
      ]),
    );
    const cut = waiting().querySelector(
      ".conversation-user-text .conversation-clip-box",
    );
    expect(cut).toHaveAttribute("data-find-fold");
    expect(cut).toHaveTextContent("line 79");
    const css = readSheet("src/shell/conversation/conversation.css");
    expect(css).toMatch(
      /\.conversation-pending-item \.conversation-clip-box:not\(\[data-open\]\) \{\s*max-height: 6lh;/,
    );
  });

  it("is found by its words, not by what the page says about it", () => {
    draw(withSession([RUNNING, HELD]));
    const text = new SectionText(waiting());
    text.readOn(() => true);
    expect(text.text).toContain("look at the tests");
    expect(text.text).not.toContain("待機中");
    expect(text.text).not.toContain("未送信");
  });

  it("sends typed words at once while a waiting message sent now is not answered yet", () => {
    const { actions } = draw(withSession([RUNNING, HELD]));
    vi.mocked(actions.sendPendingNow).mockImplementation(
      () => new Promise<void>(() => undefined),
    );
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.sendPendingNow).toHaveBeenCalledWith(pendingId("held:1"));
    type("one more");
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.send).toHaveBeenCalledWith("one more", [], { words: "" });
  });

  it("does nothing on ⌘Return in an empty composer with nothing waiting", () => {
    const { actions } = draw(withSession([RUNNING]));
    fireEvent.keyDown(composerField(), { key: "Enter", ...COMMAND_HELD });
    expect(actions.sendPendingNow).not.toHaveBeenCalled();
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("draws each as a user bubble with a queued label and its place", () => {
    draw(withSession([RUNNING, HELD]));
    const first = item("look at the tests");
    expect(
      first.querySelector(".conversation-pending-label"),
    ).toHaveTextContent(/^待機中 · 1\/2$/);
    expect(first.querySelector(".conversation-user")).not.toBeNull();
    expect(first.querySelector(".conversation-user-text")).toHaveTextContent(
      "look at the tests",
    );
    expect(item("and the docs")).toHaveTextContent("未送信");
    expect(item("and the docs")).toHaveAttribute("data-failed");
  });

  it("says on a message behind one that was not sent that it waits for that one, and lets each be sent or removed", () => {
    const held = (id: string, text: string, failure?: string) => ({
      id: pendingId(id),
      text,
      images: [],
      state:
        failure === undefined
          ? { kind: "waiting" as const }
          : { kind: "stands" as const, failure },
    });
    const { actions } = draw(
      withSession([
        {
          type: "pending",
          pending: [
            held("held:1", "first", "ホストは終わっています"),
            held("held:2", "second"),
          ],
        },
      ]),
    );
    expect(item("first")).toHaveTextContent("未送信: ホストは終わっています");
    expect(
      item("second").querySelector(".conversation-pending-label"),
    ).toHaveTextContent(
      "待機中 · 2/2 · 前にある未送信のメッセージを送るか削除すると送信",
    );
    fireEvent.click(
      within(item("second")).getByRole("button", { name: "今すぐ送信" }),
    );
    expect(actions.sendPendingNow).toHaveBeenCalledWith(pendingId("held:2"));
    fireEvent.click(
      within(item("second")).getByRole("button", { name: "削除" }),
    );
    expect(actions.removePending).toHaveBeenCalledWith(pendingId("held:2"));
  });

  it("says on what waits why it may not be sent, and what to do", () => {
    const why = "上限に達しました。すぐに送るには、タスクを止めてください";
    draw(
      withSession([
        { type: "withheld", withheld: why },
        {
          type: "pending",
          pending: [
            aPendingMessage({
              id: pendingId("held:1"),
              text: "first",
              state: { kind: "waiting" },
            }),
          ],
        },
      ]),
    );
    expect(
      item("first").querySelector(".conversation-pending-label"),
    ).toHaveTextContent(`待機中 · ${why}`);
  });

  it("lists DevHub's own beside the person's: whose, what it waits for, sent now or removed and never changed", () => {
    const devhubs = (
      id: string,
      text: string,
      origin: InjectedOrigin,
      state: PendingMessage["state"] = { kind: "waiting" },
    ): PendingMessage =>
      aPendingMessage({ id: pendingId(id), text, state, devhub: { origin } });
    const events = (last: readonly ConversationEvent[]) =>
      withSession([
        ...last,
        {
          type: "pending",
          pending: [
            devhubs("held:1", "a report came", "orchestrator"),
            devhubs("held:2", "take this Issue", "injection", {
              kind: "review",
            }),
          ],
        },
      ]);
    const { actions } = draw(events([RUNNING]));
    const label = (text: string) =>
      item(text).querySelector(".conversation-pending-label");
    expect(item("a report came")).toHaveTextContent("Orchestrator から送信");
    expect(label("a report came")).toHaveTextContent(/^待機中 · 1\/2$/);
    const inReport = within(item("a report came"));
    expect(inReport.queryByRole("button", { name: "編集" })).toBeNull();
    fireEvent.click(inReport.getByRole("button", { name: "今すぐ送信" }));
    expect(actions.sendPendingNow).toHaveBeenCalledWith(pendingId("held:1"));
    fireEvent.click(inReport.getByRole("button", { name: "削除" }));
    expect(actions.removePending).toHaveBeenCalledWith(pendingId("held:1"));

    expect(label("take this Issue")).toHaveTextContent("文面の確認待ち");
    expect(
      within(item("take this Issue")).getByRole("button", {
        name: "今すぐ送信",
      }),
    ).toBeDisabled();
    cleanup();

    draw(
      events([
        {
          type: "entry",
          entry: aTurnEndEntry({
            id: entryId("turn:failed"),
            outcome: "failed",
            detail: "overloaded",
          }),
        },
      ]),
    );
    expect(label("a report came")).toHaveTextContent(
      "ターンが失敗しているため、次のターンが正常に終わると送信",
    );
  });

  it("sends one now, or removes it", () => {
    const { actions } = draw(withSession([RUNNING, HELD]));
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", {
        name: "今すぐ送信",
      }),
    );
    expect(actions.sendPendingNow).toHaveBeenCalledWith(pendingId("held:1"));
    fireEvent.click(
      within(item("and the docs")).getByRole("button", { name: "削除" }),
    );
    expect(actions.removePending).toHaveBeenCalledWith(pendingId("held:2"));
  });

  it("is held in main while it is changed in place: ⌘Return saves, Esc gives up and stops no turn", async () => {
    const { actions } = draw(withSession([RUNNING, HELD]));
    const edit = () =>
      fireEvent.click(
        within(item("look at the tests")).getByRole("button", {
          name: "編集",
        }),
      );
    edit();
    expect(actions.startEditingPending).toHaveBeenCalledWith(
      pendingId("held:1"),
    );
    const field = await screen.findByLabelText("送信待ちのメッセージ");
    expect(field).toHaveValue("look at the tests");
    expect(field).toHaveFocus();
    const end = "look at the tests".length;
    expect((field as HTMLTextAreaElement).selectionStart).toBe(end);
    expect((field as HTMLTextAreaElement).selectionEnd).toBe(end);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByLabelText("送信待ちのメッセージ")).toBeNull();
    expect(actions.stopEditingPending).toHaveBeenCalledWith(
      pendingId("held:1"),
    );
    expect(actions.interrupt).not.toHaveBeenCalled();
    // The keyboard is the composer's again, and the same Esc still held down
    // stops no turn there.
    const composer = screen.getByLabelText("エージェントへのメッセージ");
    expect(composer).toHaveFocus();
    fireEvent.keyDown(composer, { key: "Escape", repeat: true });
    expect(actions.interrupt).not.toHaveBeenCalled();

    edit();
    fireEvent.change(await screen.findByLabelText("送信待ちのメッセージ"), {
      target: { value: "look at the unit tests" },
    });
    fireEvent.keyDown(screen.getByLabelText("送信待ちのメッセージ"), {
      key: "Enter",
      ...COMMAND_HELD,
    });
    expect(actions.editPending).toHaveBeenCalledWith(
      pendingId("held:1"),
      "look at the unit tests",
    );
    await waitFor(() =>
      expect(screen.queryByLabelText("送信待ちのメッセージ")).toBeNull(),
    );
    expect(actions.stopEditingPending).toHaveBeenCalledTimes(1);
    expect(composer).toHaveFocus();
  });

  it("takes no more words while those saved are on their way to main, nor saves them twice", async () => {
    const { actions } = draw(withSession([RUNNING, HELD]));
    vi.mocked(actions.editPending).mockRejectedValueOnce(new Error("no"));
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", { name: "編集" }),
    );
    const field = await screen.findByLabelText("送信待ちのメッセージ");
    fireEvent.change(field, { target: { value: "look at both" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.editPending).toHaveBeenCalledTimes(1);
    expect(field).toHaveAttribute("readonly");
    // Refused, it is open as it was.
    await waitFor(() => expect(field).not.toHaveAttribute("readonly"));
    expect(field).toHaveValue("look at both");
  });

  it("gives the keyboard it had to the composer as it goes, and leaves it where the person has put it", async () => {
    const { redraw } = draw(withSession([RUNNING, HELD]));
    const composer = screen.getByLabelText("エージェントへのメッセージ");
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", { name: "編集" }),
    );
    expect(await screen.findByLabelText("送信待ちのメッセージ")).toHaveFocus();
    redraw(withSession([RUNNING]));
    expect(composer).toHaveFocus();
  });

  it("has its buttons on the line over its bubble, so the bubble's width moves none of them", () => {
    draw(withSession([RUNNING, HELD]));
    const one = item("look at the tests");
    const label = one.querySelector(".conversation-pending-label");
    for (const name of ["今すぐ送信", "編集", "削除"])
      expect(label).toContainElement(within(one).getByRole("button", { name }));
    expect(label?.lastElementChild).toHaveClass("conversation-pending-actions");
  });

  it("is changed under the composer's keys: Return is a new line, and nothing is saved while an input method is composing", async () => {
    const { actions } = draw(withSession([RUNNING, HELD]));
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", { name: "編集" }),
    );
    const field = await screen.findByLabelText("送信待ちのメッセージ");
    for (const init of [{}, { shiftKey: true }]) {
      expect(fireEvent.keyDown(field, { key: "Enter", ...init })).toBe(true);
    }
    fireEvent.keyDown(field, {
      key: "Enter",
      ...COMMAND_HELD,
      isComposing: true,
    });
    fireEvent.compositionStart(field);
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.editPending).not.toHaveBeenCalled();
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.editPending).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "保存" })).toHaveAttribute(
      "title",
      `保存（${submitKeys()}）`,
    );
  });

  it("is changed in a field that grows with its text from three lines, as the composer's does", async () => {
    draw(withSession([RUNNING, HELD]));
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", { name: "編集" }),
    );
    const field = await screen.findByLabelText("送信待ちのメッセージ");
    expect(field).toHaveAttribute("rows", "3");
    // jsdom applies no stylesheet, so the rule is read where it is written.
    const css = readSheet("src/shell/conversation/conversation.css");
    const rule = (selector: string) =>
      new RegExp(`\\n${selector.replaceAll(".", "\\.")} \\{([^}]*)\\}`).exec(
        css,
      )?.[1] ?? "";
    const pending = rule(".conversation-pending-input");
    expect(pending).toMatch(/min-height:\s*calc\(3lh/);
    // It grows as the composer's field does, to the same limit.
    expect(field).toHaveClass("mac-field-grows");
    expect(screen.getByLabelText("エージェントへのメッセージ")).toHaveClass(
      "mac-field-grows",
    );
  });

  it("lets main go of an edit left open when the composer goes away", async () => {
    const { actions, unmount } = draw(withSession([RUNNING, HELD]));
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", { name: "編集" }),
    );
    await screen.findByLabelText("送信待ちのメッセージ");
    unmount();
    expect(actions.stopEditingPending).toHaveBeenCalledWith(
      pendingId("held:1"),
    );
  });

  it("is let go when the list went away before main had it held", async () => {
    let held: (() => void) | undefined;
    const actions = fakeActions({
      startEditingPending: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            held = resolve;
          }),
      ),
    });
    const { unmount } = draw(withSession([RUNNING, HELD]), actions);
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", { name: "編集" }),
    );
    unmount();
    expect(actions.stopEditingPending).not.toHaveBeenCalled();
    held?.();
    await waitFor(() =>
      expect(actions.stopEditingPending).toHaveBeenCalledWith(
        pendingId("held:1"),
      ),
    );
  });

  it("opens no editor when main would not hold the message, and says why", async () => {
    const gone = new Error("That message is no longer waiting.");
    const actions = fakeActions({
      startEditingPending: vi.fn(() => Promise.reject(gone)),
    });
    draw(withSession([RUNNING, HELD]), actions);
    fireEvent.click(
      within(item("look at the tests")).getByRole("button", { name: "編集" }),
    );
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(gone),
    );
    expect(screen.queryByLabelText("送信待ちのメッセージ")).toBeNull();
  });

  it("cannot be sent now while the Agent cannot take a message", () => {
    draw(
      withSession([{ type: "state", state: { phase: "connecting" } }, HELD]),
    );
    expect(
      within(item("look at the tests")).getByRole("button", {
        name: "今すぐ送信",
      }),
    ).toBeDisabled();
  });

  it("hands a failed action to the page's root", async () => {
    const failure = new Error("That message is no longer waiting.");
    const actions = fakeActions({
      removePending: vi.fn(() => Promise.reject(failure)),
    });
    draw(withSession([RUNNING, HELD]), actions);
    fireEvent.click(
      within(item("and the docs")).getByRole("button", { name: "削除" }),
    );
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(failure),
    );
  });
});

describe("a message to a subagent", () => {
  const spawned = (takesMessages: boolean) =>
    withSession([
      RUNNING,
      entryEvent(
        tool("task", "spawnAgent: list src/", {
          status: "running",
          spawns: aSubagentInfo({
            label: "Explorer",
            prompt: "list src/",
            state: "running",
            takesMessages,
          }),
        }),
      ),
    ]);

  it("is offered in the card of a subagent that takes the person's messages, and goes to it", async () => {
    const { actions } = draw(spawned(true));
    const field = screen.getByLabelText("Explorer へのメッセージ");
    fireEvent.change(field, { target: { value: "look in lib/ too" } });
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.instruct).toHaveBeenCalledWith(
      entryId("task"),
      "look in lib/ too",
    );
    expect(actions.send).not.toHaveBeenCalled();
    await waitFor(() => expect(field).toHaveValue(""));
  });

  it("is written under the composer's keys: Return is a new line, ⌘Return sends", () => {
    const { actions } = draw(spawned(true));
    const field = screen.getByLabelText("Explorer へのメッセージ");
    fireEvent.change(field, { target: { value: "look in lib/ too" } });
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
    fireEvent.compositionStart(field);
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.instruct).not.toHaveBeenCalled();
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.instruct).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("button", { name: "Explorer に送信" }),
    ).toHaveAttribute("title", `このサブエージェントに送信（${submitKeys()}）`);
  });

  it("is not offered on one that does not", () => {
    draw(spawned(false));
    expect(screen.queryByLabelText("Explorer へのメッセージ")).toBeNull();
  });

  it("hands a failed send to the page's root and keeps the words", async () => {
    const failure = new Error("app-server did not take the message");
    const actions = fakeActions({
      instruct: vi.fn(() => Promise.reject(failure)),
    });
    draw(spawned(true), actions);
    const field = screen.getByLabelText("Explorer へのメッセージ");
    fireEvent.change(field, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Explorer に送信" }));
    await waitFor(() =>
      expect(actions.reportFailure).toHaveBeenCalledWith(failure),
    );
    expect(field).toHaveValue("hello");
  });
});

describe("an answer typed into a request", () => {
  const DENYING = withSession([
    entryEvent(tool("t1", "Bash: rm -rf build", { status: "running" })),
    opened(toolRequest("r1", "t1")),
  ]);
  const ASKING = withSession([
    opened(
      aPendingRequest({
        id: requestId("q1"),
        subject: {
          kind: "question",
          questions: [
            {
              id: "targets",
              header: "Targets",
              text: "Where should it run?",
              options: [
                { label: "macOS", description: "", preview: undefined },
              ],
              multiSelect: true,
              allowsOther: true,
            },
          ],
        },
      }),
    ),
  ]);

  it("is written under the composer's keys in a choice that takes text: Return is a new line, ⌘Return answers", async () => {
    const { actions } = draw(DENYING);
    fireEvent.click(screen.getByRole("button", { name: "Deny…" }));
    const field = screen.getByRole("textbox", { name: "Deny" });
    fireEvent.change(field, { target: { value: "use the clean script" } });
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
    fireEvent.compositionStart(field);
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    expect(actions.answer).not.toHaveBeenCalled();
    fireEvent.compositionEnd(field);
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("r1", {
        kind: "choice",
        choiceId: "deny",
        text: "use the clean script",
      }),
    );
  });

  it("is written under the composer's keys in a question's Other: Return is a new line, ⌘Return answers", async () => {
    const { actions } = draw(ASKING);
    const field = screen.getByRole("textbox", { name: "Targets: その他" });
    expect(field.tagName).toBe("TEXTAREA");
    fireEvent.change(field, { target: { value: "FreeBSD" } });
    expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
    fireEvent.keyDown(field, {
      key: "Enter",
      ...COMMAND_HELD,
      isComposing: true,
    });
    expect(actions.answer).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter", ...COMMAND_HELD });
    await waitFor(() =>
      expect(actions.answer).toHaveBeenCalledWith("q1", {
        kind: "answers",
        values: { targets: ["FreeBSD"] },
      }),
    );
  });

  it("is there again when the card is drawn anew, told to main as it goes away", async () => {
    const part = {
      kind: "answer",
      request: "q1",
      question: "targets",
    } as const;
    const actions = fakeActions({
      keptDraft: vi.fn((asked: DraftPart) =>
        Promise.resolve(
          asked.kind === "answer" && asked.question === "targets" ? "Free" : "",
        ),
      ),
    });
    const { unmount } = draw(ASKING, actions);
    const field = screen.getByRole("textbox", { name: "Targets: その他" });
    await waitFor(() => expect(field).toHaveValue("Free"));
    expect(actions.keptDraft).toHaveBeenCalledWith(part);
    fireEvent.change(field, { target: { value: "FreeBSD" } });
    unmount();
    expect(actions.saveDraft).toHaveBeenLastCalledWith("FreeBSD", part);
  });

  it("is drawn as what main has, also when that is two pieces joined", async () => {
    const actions = fakeActions({
      keptDraft: vi.fn(() => Promise.resolve("Free\n\nBSD")),
    });
    draw(ASKING, actions);
    const field = screen.getByRole("textbox", { name: "Targets: その他" });
    await waitFor(() => expect(field).toHaveValue("Free\n\nBSD"));
  });

  it("comes back in the choice it was typed into, without the keys", async () => {
    const actions = fakeActions({
      keptDraft: vi.fn((asked: DraftPart) =>
        Promise.resolve(asked.kind === "reason" ? "use the" : ""),
      ),
    });
    draw(DENYING, actions);
    const field = await screen.findByRole("textbox", { name: "Deny" });
    expect(field).toHaveValue("use the");
    expect(field).not.toHaveFocus();
  });
});

describe("images", () => {
  const png = (name: string) =>
    new File([new Uint8Array(PNG_SIGNATURE)], name, {
      type: "image/png",
    });
  const box = () =>
    document.querySelector<HTMLElement>(".conversation-composer-box")!;

  it("pasted are attached as thumbnails, each removable, and go with the words", async () => {
    const { actions } = draw(withSession());
    fireEvent.paste(composerField(), {
      clipboardData: { files: [png("one.png"), png("two.png")] },
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("list", { name: "添付した画像" })
          .querySelectorAll("img").length,
      ).toBeGreaterThan(0),
    );
    fireEvent.click(screen.getByRole("button", { name: "one.png を削除" }));
    expect(screen.queryByRole("button", { name: "one.png を削除" })).toBeNull();
    type("what is this?");
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith(
      "what is this?",
      [
        {
          mediaType: "image/png",
          source: { kind: "data", base64: PNG_SIGNATURE_BASE64 },
          label: "two.png",
        },
      ],
      { words: "" },
    );
    expect(screen.queryByRole("list", { name: "添付した画像" })).toBeNull();
  });

  it("the box is its page's input for a drop: pictures attached (sent without words), paths typed at the caret", async () => {
    const { actions } = draw(withSession());
    const drag = {
      page: "page:w1:agent:a1",
      element: document.body,
      target: box(),
      source: "os" as const,
      copy: false,
    };
    const found = inputOf(drag);
    expect(found?.element).toBe(box());
    expect(found?.input.quoting).toBe("plain");
    act(() => {
      found?.input.attach?.([png("drop.png")]);
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "drop.png を削除" }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "送信" })).toBeEnabled();
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith(
      "",
      [expect.objectContaining({ label: "drop.png" })],
      { words: "" },
    );
    act(() => {
      found?.input.insert("/Users/me/a b.png");
    });
    expect(composerField()).toHaveValue("/Users/me/a b.png");
  });

  it("picked from the device with the picture button (the phone's) are attached, and go", async () => {
    const { actions } = draw(withSession());
    const input = document.querySelector<HTMLInputElement>(
      ".conversation-composer-actions input[type=file]",
    )!;
    expect(input.accept).toBe(
      "image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp,image/svg+xml",
    );
    const click = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "画像を添付" }));
    expect(click).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { files: [png("IMG_0001.png")] } });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "IMG_0001.png を削除" }),
      ).toBeInTheDocument(),
    );
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith(
      "",
      [
        {
          mediaType: "image/png",
          source: { kind: "data", base64: PNG_SIGNATURE_BASE64 },
          label: "IMG_0001.png",
        },
      ],
      { words: "" },
    );
  });

  it("refuses a file that is not an image a model takes, at the page's root, naming it", async () => {
    const { actions } = draw(withSession());
    fireEvent.paste(composerField(), {
      clipboardData: {
        files: [new File(["x"], "notes.pdf", { type: "application/pdf" })],
      },
    });
    await waitFor(() => expect(actions.reportFailure).toHaveBeenCalledOnce());
    expect(
      (vi.mocked(actions.reportFailure).mock.calls[0]![0] as Error).message,
    ).toBe(
      "notes.pdf は画像として扱えません。扱えるのは、中身が PNG、JPEG、GIF、WebP、AVIF、BMP、SVG の画像です。",
    );
    expect(screen.queryByRole("list", { name: "添付した画像" })).toBeNull();
  });

  it("sends one a CLI may not read as a PNG made of it, by its bytes and not its name, and says one that cannot be made", async () => {
    const { actions } = draw(withSession());
    const made = vi
      .spyOn(diagramCopy, "pngOf")
      .mockResolvedValue(new Uint8Array(PNG_SIGNATURE));
    onTestFinished(() => made.mockRestore());
    const svg = () => new File(["<svg/>"], "logo.jpg", { type: "image/jpeg" });
    fireEvent.paste(composerField(), { clipboardData: { files: [svg()] } });
    await screen.findByRole("button", { name: "logo.png を削除" });
    expect(made).toHaveBeenCalledWith(
      `data:image/svg+xml;base64,${btoa("<svg/>")}`,
    );
    press("Enter", COMMAND_HELD);
    expect(actions.send).toHaveBeenCalledWith(
      "",
      [
        {
          mediaType: "image/png",
          source: { kind: "data", base64: PNG_SIGNATURE_BASE64 },
          label: "logo.png",
        },
      ],
      { words: "" },
    );
    made.mockRejectedValue(new Error("no pixels"));
    fireEvent.paste(composerField(), { clipboardData: { files: [svg()] } });
    await waitFor(() => expect(actions.reportFailure).toHaveBeenCalledOnce());
    expect(
      (vi.mocked(actions.reportFailure).mock.calls[0]![0] as Error).message,
    ).toBe(
      "logo.jpg は添付できません: エージェントに送るための PNG にできませんでした（SVG の画像です）。",
    );
  });

  it("leaves text pasted as text", () => {
    draw(withSession());
    const event = fireEvent.paste(composerField(), {
      clipboardData: { files: [], getData: () => "hello" },
    });
    expect(event).toBe(true);
  });
});

describe("the unsent draft", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Let a resolved call's `then` run. */
  async function settle() {
    await act(async () => {});
  }

  it("is reported as typing begins, then as it is at each interval for as long as it goes on, and its end", () => {
    const { actions } = draw(withSession());
    const said = () =>
      vi.mocked(actions.saveDraft).mock.calls.map(([words]) => words);
    const all = "fix the build";
    // Four keys an interval, with no pause.
    for (let typed = 1; typed <= all.length; typed += 1) {
      type(all.slice(0, typed));
      act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS / 4));
      expect(typed - said().at(-1)!.length).toBeLessThan(4);
    }
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    expect(said()).toEqual(["f", "fix ", "fix the ", "fix the buil", all]);
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS * 3));
    expect(said()).toHaveLength(5);
    type("fix the build now");
    expect(said().at(-1)).toBe("fix the build now");
  });

  it("that main could not keep is told again as it changes, not over and over", async () => {
    const actions = fakeActions({
      beginDraft: vi.fn(() => Promise.reject(new Error("disk full"))),
    });
    draw(withSession(), actions, false, NOT_YET);
    type("fix");
    await settle();
    for (let each = 0; each < 5; each += 1) {
      act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
      await settle();
    }
    expect(actions.beginDraft).toHaveBeenCalledTimes(1);
    type("fix the");
    await settle();
    expect(actions.beginDraft).toHaveBeenCalledTimes(2);
  });

  it("gone on with on a phone is in the field, ahead of what the phone did not know was typed here", async () => {
    const elsewhere = new Set<(words: string) => void>();
    const { actions } = draw(
      withSession(),
      fakeActions({
        onDraftElsewhere: (listener) => {
          elsewhere.add(listener);
          return () => elsewhere.delete(listener);
        },
      }),
    );
    const goesOn = (words: string) => {
      act(() => {
        for (const listener of elsewhere) listener(words);
      });
    };
    type("fix");
    await settle();
    goesOn("fix the build");
    expect(composerField()).toHaveValue("fix the build");
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    expect(actions.saveDraft).toHaveBeenCalledTimes(1);
    // Written there before main heard what is typed here.
    type("fix the build now");
    goesOn("fix the tests");
    const both = "fix the tests\n\nfix the build now";
    expect(composerField()).toHaveValue(both);
    // Main's was one side's alone: told at once.
    expect(actions.saveDraft).toHaveBeenLastCalledWith(both);
    // An IME's composition is not broken off, nor what is written there lost.
    await settle();
    fireEvent.compositionStart(composerField());
    goesOn("and the docs");
    expect(composerField()).toHaveValue(`and the docs\n\n${both}`);
  });

  it("has its pictures again, and says by name which attached one is not kept and why", async () => {
    const image = aPicture("kept.png");
    const add = vi.fn(() => Promise.resolve("上限です。"));
    const drop = vi.fn(() => Promise.resolve());
    const { actions } = draw(
      withSession(),
      fakeActions({
        draftPictures: {
          get: () => Promise.resolve([{ id: "p-1", image }]),
          add,
          drop,
          heard: () => () => undefined,
        },
      }),
    );
    await settle();
    // Main has it already, and is not told of it again.
    expect(add).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "送信" }));
    expect(actions.send).toHaveBeenCalledWith("", [image], { words: "" });
    expect(drop).not.toHaveBeenCalled();
    vi.useRealTimers();
    fireEvent.paste(composerField(), {
      clipboardData: {
        files: [
          new File([new Uint8Array(PNG_SIGNATURE)], "new.png", {
            type: "image/png",
          }),
        ],
      },
    });
    const said = await screen.findByText(
      /「new\.png」は下書きと一緒に残せません/u,
    );
    expect(said).toHaveTextContent("上限です。");
    fireEvent.click(screen.getByRole("button", { name: "new.png を削除" }));
    expect(said).not.toBeInTheDocument();
    expect(drop).toHaveBeenCalledOnce();
  });

  it("is reported at once when the page is unloaded, the composer loses the keyboard, or it goes away", () => {
    const { actions, unmount } = draw(withSession());
    type("one");
    fireEvent(window, new Event("pagehide"));
    expect(actions.saveDraft).toHaveBeenLastCalledWith("one");
    type("two");
    fireEvent(window, new Event("beforeunload"));
    expect(actions.saveDraft).toHaveBeenLastCalledWith("two");
    type("three");
    fireEvent.blur(composerField());
    expect(actions.saveDraft).toHaveBeenLastCalledWith("three");
    type("four");
    unmount();
    expect(actions.saveDraft).toHaveBeenLastCalledWith("four");
    expect(actions.saveDraft).toHaveBeenCalledTimes(4);
    // Nothing is said twice: the pause that was pending has nothing new.
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS * 2));
    expect(actions.saveDraft).toHaveBeenCalledTimes(4);
  });

  it("comes back into the composer when main says what it kept, ahead of anything typed since", async () => {
    const answers: ((kept: string) => void)[] = [];
    const actions = fakeActions({
      beginDraft: vi.fn(
        () => new Promise<string>((resolve) => answers.push(resolve)),
      ),
    });
    const { answerDraft } = draw(withSession(), actions, false, NOT_YET);
    // Until main has said, an empty or new composer must not replace its copy.
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS * 2));
    fireEvent(window, new Event("pagehide"));
    expect(actions.beginDraft).not.toHaveBeenCalled();
    type("and the docs");
    expect(actions.saveDraft).not.toHaveBeenCalled();
    answers[0]?.("look at the tests");
    await settle();
    answerDraft("look at the tests");
    expect(composerField()).toHaveValue("look at the tests\n\nand the docs");
    // Which is what main has: nothing more is said of it.
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    expect(actions.saveDraft).not.toHaveBeenCalled();
  });

  it("is main's to keep before main has said what it has, typed on, left or unloaded", async () => {
    const answers: ((kept: string) => void)[] = [];
    const actions = fakeActions({
      beginDraft: vi.fn(
        () => new Promise<string>((resolve) => answers.push(resolve)),
      ),
    });
    const { answerDraft } = draw(withSession(), actions, false, NOT_YET);
    type("and the");
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    type("and the docs");
    fireEvent(window, new Event("pagehide"));
    const [first, second] = vi.mocked(actions.beginDraft).mock.calls;
    expect(first?.[1]).toBe("and the");
    expect(second).toEqual([first?.[0], "and the docs"]);
    // The attachment, read before or after that: main's answer to it counts.
    answerDraft("look at the tests\n\nand the");
    expect(composerField()).toHaveValue("and the docs");
    answers[0]?.("look at the tests");
    await settle();
    expect(composerField()).toHaveValue("look at the tests\n\nand the docs");
    answers[1]?.("look at the tests");
    await settle();
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS * 2));
    expect(composerField()).toHaveValue("look at the tests\n\nand the docs");
    expect(actions.saveDraft).not.toHaveBeenCalled();
    type("look at the tests");
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    expect(actions.saveDraft).toHaveBeenCalledWith("look at the tests");
  });

  it("restored as it was is not reported again", () => {
    const { actions } = draw(withSession(), fakeActions(), false, "kept");
    expect(composerField()).toHaveValue("kept");
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS * 2));
    fireEvent(window, new Event("pagehide"));
    expect(actions.saveDraft).not.toHaveBeenCalled();
  });

  it("is cleared at once by sending it, and by emptying the field", () => {
    const { actions } = draw(withSession(), fakeActions(), false, "kept");
    // Main has the words before it is told the field holds none (`Drafts`).
    vi.mocked(actions.saveDraft).mockImplementation(() => {
      if (vi.mocked(actions.saveDraft).mock.calls.length === 1)
        expect(actions.send).toHaveBeenCalledWith("kept", [], { words: "" });
      return Promise.resolve();
    });
    press("Enter", COMMAND_HELD);
    expect(composerField()).toHaveValue("");
    expect(actions.saveDraft).toHaveBeenCalledTimes(1);
    expect(actions.saveDraft).toHaveBeenLastCalledWith("");

    type("second thoughts");
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    type("");
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    expect(actions.saveDraft).toHaveBeenLastCalledWith("");
  });

  it("carries the words of a waiting message being changed, ahead of the field's", async () => {
    const HELD: ConversationEvent = {
      type: "pending",
      pending: [
        aPendingMessage({
          id: pendingId("held:1"),
          text: "look at the tests",
          state: { kind: "waiting" },
        }),
      ],
    };
    const { actions } = draw(withSession([RUNNING, HELD]));
    type("and the docs");
    fireEvent.click(screen.getByRole("button", { name: "編集" }));
    await settle();
    fireEvent.change(screen.getByLabelText("送信待ちのメッセージ"), {
      target: { value: "look at the unit tests" },
    });
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    expect(actions.saveDraft).toHaveBeenLastCalledWith(
      "look at the unit tests\n\nand the docs",
    );
    // Given up, the change is no longer part of it.
    fireEvent.keyDown(screen.getByLabelText("送信待ちのメッセージ"), {
      key: "Escape",
    });
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    expect(actions.saveDraft).toHaveBeenLastCalledWith("and the docs");
  });

  it("is reported at once when the keyboard leaves a waiting message being changed", async () => {
    const HELD: ConversationEvent = {
      type: "pending",
      pending: [
        aPendingMessage({
          id: pendingId("held:1"),
          text: "look at the tests",
          state: { kind: "waiting" },
        }),
      ],
    };
    const { actions } = draw(withSession([RUNNING, HELD]));
    fireEvent.click(screen.getByRole("button", { name: "編集" }));
    await settle();
    const field = screen.getByLabelText("送信待ちのメッセージ");
    fireEvent.change(field, { target: { value: "look at the unit tests" } });
    expect(actions.saveDraft).not.toHaveBeenCalledWith(
      "look at the unit tests",
    );
    fireEvent.blur(field);
    expect(actions.saveDraft).toHaveBeenLastCalledWith(
      "look at the unit tests",
    );
  });

  it("hands a report that failed to the page's root", async () => {
    const refused = new Error("unsent.json: disk full");
    const actions = fakeActions({
      saveDraft: vi.fn(() => Promise.reject(refused)),
    });
    draw(withSession(), actions);
    type("words");
    act(() => vi.advanceTimersByTime(DRAFT_REPORT_MS));
    await settle();
    expect(actions.reportFailure).toHaveBeenCalledWith(refused);
  });
});
