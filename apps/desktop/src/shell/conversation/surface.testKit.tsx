import { anAgentId } from "../../model/ids.testKit";
import type { Unread } from "../useReading";
import { Markdown } from "./Markdown";
import { ConversationActionsProvider } from "./ConversationContext";

import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { vi } from "vitest";
import type { Transcript } from "../../model/conversation";
import { draftIn, type DraftPart } from "../../model/draft";
import { TYPING_QUIET_MS } from "../../model/quiet";
import { topLevelElements } from "./chunkElements";
import type { ConversationActions } from "./ConversationContext";
import { quietBridge } from "../bridge.testKit";
import { installFindKeys } from "../find/finds";
import { NO_ISSUE_PLACE, type IssuePlace } from "./issueLinks";
import { ConversationSurface, type NotStarted } from "./ConversationSurface";
import { fakeOf } from "../../model/fake.testKit";

// The find commands' keys, as a page main does not see has them.
installFindKeys(document);
// The window's bridge, which the find bar reads the bound keys through.
window.devhub ??= quietBridge();

/** What the places of the conversation's drafts ask, as one test watches them. */
interface DraftCalls {
  readonly saveDraft: (words: string, part?: DraftPart) => Promise<unknown>;
  readonly beginDraft: (
    field: string,
    words: string,
    part?: DraftPart,
  ) => Promise<string>;
  readonly keptDraft: (part: DraftPart) => Promise<string>;
  readonly onDraftElsewhere: (
    listener: (words: string) => void,
    part?: DraftPart,
  ) => () => void;
}

export type FakeActions = ConversationActions & DraftCalls;

export function fakeActions(overrides: Partial<FakeActions> = {}): FakeActions {
  const calls: DraftCalls = {
    saveDraft: vi.fn(() => Promise.resolve()),
    beginDraft: vi.fn(() => Promise.resolve("")),
    keptDraft: vi.fn(() => Promise.resolve("")),
    onDraftElsewhere: vi.fn(() => () => undefined),
    ...overrides,
  };
  return {
    writeClipboard: vi.fn(() => Promise.resolve()),
    // As a page's own: written once it is made, refused when it is not.
    writeClipboardImage: vi.fn(async (png) => void (await png)),
    writeClipboardRich: vi.fn(async (content) => void (await content)),
    saveSlidesPdf: vi.fn(() => Promise.resolve(undefined)),
    saveSlideImages: vi.fn(() => Promise.resolve([])),
    readWebPicture: vi.fn(() => Promise.reject(new Error("no web here"))),
    // Dismissed.
    showContextMenu: vi.fn(() => Promise.resolve(undefined)),
    openLink: vi.fn(() => Promise.resolve()),
    glanceLink: vi.fn(() => Promise.resolve()),
    copyText: vi.fn(async (text) => void (await text)),
    send: vi.fn(() => Promise.resolve()),
    startEditingPending: vi.fn(() => Promise.resolve()),
    editPending: vi.fn(() => Promise.resolve()),
    stopEditingPending: vi.fn(() => Promise.resolve()),
    removePending: vi.fn(() => Promise.resolve()),
    sendPendingNow: vi.fn(() => Promise.resolve()),
    instruct: vi.fn(() => Promise.resolve()),
    rewind: vi.fn(() => Promise.resolve("rewound" as const)),
    saySide: vi.fn(() => Promise.resolve()),
    closeSide: vi.fn(() => Promise.resolve()),
    clearAsides: vi.fn(() => Promise.resolve()),
    interrupt: vi.fn(() => Promise.resolve()),
    cancelLimitResume: vi.fn(() => Promise.resolve()),
    stopTask: vi.fn(() => Promise.resolve()),
    goal: vi.fn(() => Promise.resolve()),
    loop: vi.fn(() => Promise.resolve()),
    runInBackground: vi.fn(() => Promise.resolve()),
    answer: vi.fn(() => Promise.resolve()),
    setSetting: vi.fn(() => Promise.resolve()),
    // No defaults for new sessions are offered.
    cliDefaults: vi.fn(() => Promise.resolve(undefined)),
    setCliDefault: vi.fn(() => Promise.resolve()),
    profileChoices: vi.fn(() => Promise.resolve([])),
    switchProfile: vi.fn(() => Promise.resolve()),
    openResume: vi.fn(),
    openMcp: vi.fn(),
    restart: vi.fn(() => Promise.resolve()),
    ...calls,
    // Each with the part it is of last, and none for the composer's.
    draft: (part?: DraftPart) => {
      const of = part === undefined ? [] : ([part] as const);
      return {
        of: draftIn(anAgentId("A1"), part),
        get: () => calls.keptDraft(part!),
        begin: (field, words) => calls.beginDraft(field, words, ...of),
        save: (words) => calls.saveDraft(words, ...of),
        heard: (listener) => calls.onDraftElsewhere(listener, ...of),
      };
    },
    draftPictures: {
      get: vi.fn(() => Promise.resolve([])),
      add: vi.fn(() => Promise.resolve(null)),
      drop: vi.fn(() => Promise.resolve()),
      heard: vi.fn(() => () => undefined),
    },
    // No path names a file.
    resolvePaths: vi.fn((_cwd: string | undefined, paths: readonly string[]) =>
      Promise.resolve(paths.map(() => null)),
    ),
    // No file can be embedded.
    readEmbedFile: vi.fn(() => Promise.resolve(null)),
    embedSignature: vi.fn(() => Promise.resolve(null)),
    openFile: vi.fn(() => Promise.resolve()),
    reportFailure: vi.fn(),
    ...overrides,
  };
}

/** `draw`'s saved draft before main has said what it is. */
export const NOT_YET = Symbol("not yet");

export function draw(
  transcript: Transcript,
  actions = fakeActions(),
  hidden = false,
  /** What main kept, or `NOT_YET` while the attachment has not answered. */
  savedDraft: string | typeof NOT_YET = "",
  issues: IssuePlace = NO_ISSUE_PLACE,
  notStarted?: NotStarted,
  unread?: Unread,
  around: Pick<
    ComponentProps<typeof ConversationSurface>,
    "shownHere" | "instead" | "inside" | "stopped"
  > = {},
) {
  let given = around;
  let does = actions;
  const surface = (
    next: Transcript,
    nextHidden: boolean,
    nextDraft: string | undefined,
  ) => (
    <ConversationSurface
      transcript={next}
      actions={does}
      hidden={nextHidden}
      label="Agent 1"
      savedDraft={nextDraft}
      issues={issues}
      notStarted={notStarted}
      unread={unread}
      {...given}
    />
  );
  let draft = savedDraft === NOT_YET ? undefined : savedDraft;
  const view = render(surface(transcript, hidden, draft));
  let current = transcript;
  let currentHidden = hidden;
  return {
    ...view,
    actions,
    redraw(next: Transcript, nextHidden = false) {
      current = next;
      currentHidden = nextHidden;
      view.rerender(surface(next, nextHidden, draft));
    },
    redrawAround(next: typeof around) {
      given = next;
      view.rerender(surface(current, currentHidden, draft));
    },
    settingsMoved(settingsRevision: string) {
      does = { ...does, settingsRevision };
      view.rerender(surface(current, currentHidden, draft));
    },
    answerDraft(next: string) {
      draft = next;
      view.rerender(surface(current, currentHidden, draft));
    },
  };
}

let later = 0;

/**
 * The person has been at what is drawn for a moment, and has read it: a key
 * now is meant for it (`requestKeys.ts`). A test that drives the clock
 * itself (`vi.useFakeTimers`) moves that one.
 */
export function aMomentLater(): void {
  if (later === 0) {
    const real = performance.now.bind(performance);
    performance.now = () => real() + later;
  }
  later += TYPING_QUIET_MS;
}

/** What has the focus, or what the composer has it for (`cardHold.ts`). */
export function keysOn(): Element | null {
  const active = document.activeElement;
  return active?.hasAttribute("data-lent") === true
    ? document.querySelector("[data-held]")
    : active;
}

export function entry(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-entry-id="${id}"]`,
  );
  if (!element) throw new Error(`no entry ${id} was drawn`);
  return element;
}

export function scroller(): HTMLElement {
  return document.querySelector<HTMLElement>(".conversation-scroll")!;
}
export function transcriptBox(): HTMLElement {
  return document.querySelector<HTMLElement>(".conversation-transcript")!;
}

/** Chunks looked into. */
export function topLevel(): HTMLElement[] {
  const transcript = document.querySelector(".conversation-transcript");
  if (!transcript) throw new Error("no transcript is drawn");
  // The activity line's room, kept while no turn runs, is not a line.
  return [...topLevelElements(transcript)].filter(
    (element) => !element.classList.contains("conversation-activity-slot"),
  );
}

/** By the word it is named with. */
export function settingPicker(name: string): HTMLElement {
  return screen.getByRole("combobox", { name });
}

/** Closed. */
export function settingValue(name: string): string | undefined {
  return (
    settingPicker(name).querySelector(".conversation-setting-value")
      ?.textContent ?? undefined
  );
}

/** With the pointer: its rows. */
export function openSetting(name: string): readonly HTMLElement[] {
  fireEvent.click(settingPicker(name));
  return within(screen.getByRole("listbox", { name })).getAllByRole("option");
}

/**
 * A pane of a given width: every ResizeObserver reports it as soon as it
 * observes, as the browser does for a box it has laid out.
 */
export function paneWidth(width: number) {
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback(
        [
          fakeOf<ResizeObserverEntry>("ResizeObserverEntry", {
            target,
            contentRect: new DOMRect(0, 0, width, 0),
          }),
        ],
        this,
      );
    }
    unobserve() {}
    disconnect() {}
  };
}

export function drawMarkdown(
  source: string,
  actions: FakeActions = fakeActions(),
  streaming = false,
) {
  const view = render(
    <ConversationActionsProvider value={actions}>
      <Markdown source={source} streaming={streaming} />
    </ConversationActionsProvider>,
  );
  return { ...view, actions };
}

/** Its pane shown or not. */
export const composerField = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "エージェントへのメッセージ",
    hidden: true,
  });
