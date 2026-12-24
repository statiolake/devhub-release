/**
 * Settings, shaped like a macOS preferences window.
 *
 * A toolbar of sections across the title bar, and one screen under it. There is
 * no draft banner and no Save button: a preferences window on a Mac does not
 * have a document to save, so a change is applied when you make it, and the
 * only thing that can go wrong — the file changed underneath you — is said once,
 * at the top, where it happened.
 *
 * What is a screen and what is a sheet:
 *
 * - Every value is edited on a screen, in place. Values do not deserve a modal.
 * - The one thing in this window that is a decision rather than a value — moving
 *   DevHub's terminal sessions to another tmux socket — is a sheet, because it
 *   is a question with consequences and an answer, and the person has to be
 *   able to say no. It is the only one, and it is a picker, because every
 *   question in DevHub is (see `Picker`'s docstring): two answers, two rows,
 *   the one that changes nothing first.
 *
 * Keyboard: the section toolbar is a tab list, so the arrows move between
 * sections; a collection's list is a list box, so the arrows move between
 * entries; everything else is reached with Tab. The find key is the search
 * field's, as in every window. **No other shortcut is claimed here.**
 * Accelerators live in the menu bar and nowhere else (`main/shell/menu.ts`), so
 * Close Settings is File ▸ Close Settings and nothing on this page competes for
 * a key with whatever is focused.
 *
 * Escape is not a shortcut: it is what
 * Escape means in every window on a Mac — *back out of what I am in*. So there
 * is one rule and it is a ladder, outermost thing last:
 *
 * 1. A sheet is up: the sheet answers it and closes. It is a `Picker`, drawn in
 *    a portal, so it never reaches this handler at all.
 * 2. A field has the keyboard: the field gives it up. What was typed stays —
 *    this window applies changes as they are made and has nothing to roll back
 *    — so this is leaving the field, not losing the edit.
 * 3. Nothing else is holding it: the window closes.
 *
 * A ladder rather than "Escape closes unless something is focused", because
 * that phrasing has to be re-decided by every control added later; this one is
 * a single question — what has the keyboard? — asked in one place.
 */

import type { SocketPreflight } from "../model/socketPreflight";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  type SettingsAnswer,
  type SettingsRead,
  type SettingsSnapshot,
} from "../ipc/settings";
import type { SettingsChange } from "../model/settingsChange";
import { COPIED_LABEL, RETRY_LABEL } from "../model/noticeWords";
import { hostKeyPlatform } from "../model/keyNotation";
import { isImeComposing } from "../model/ime";
import { applyMonoFont } from "../shell/appearance";
import { useAlertLifetime } from "../shell/alertLifetime";
import {
  failureNotice,
  subscribeToUnhandled,
  toAppError,
} from "../shell/failure";
import type { AppErrorWire } from "../ipc/failure";
import { Dialog } from "../shell/components/shell/Dialog";
import { Facts } from "../shell/components/shell/Facts";
import { createSettingsClient, type SettingsClient } from "./client";
import { diagnosticTechnical, fileDiagnosticMessage } from "./fileDiagnostic";
import { SECRET_LISTS, SecretsSection } from "./SecretsSection";
import { TRUST_LISTS, TrustSection } from "./TrustSection";
import {
  pendingFits,
  pendingWords,
  RELOAD_LABEL,
  SHOW_ALL_LABEL,
} from "../model/pendingChange";
import { StatusPage } from "../shell/statusBar/registry";
import { PageNoticesHere } from "../shell/pageNotices/PageNoticesHere";
import { copyDetail } from "../shell/pageNotices/copyDetail";
import { usePageNotices } from "../shell/pageNotices/registry";
import {
  Empty,
  Failure,
  Waiting,
} from "../shell/components/shell/SurfaceState";
import { ActionsSection } from "./ActionsSection";
import { AdvancedSection } from "./AdvancedSection";
import { AgentsSection } from "./AgentsSection";
import { addServerRow, EditorSection } from "./EditorSection";
import { ExtensionsSection } from "./ExtensionsGroup";
import { GeneralSection } from "./GeneralSection";
import { KeyboardSection } from "./KeyboardSection";
import { TerminalSection } from "./TerminalSection";
import { WorkspacesSection } from "./WorkspacesSection";
import {
  Found,
  FoundPlace,
  hasWords,
  PageShown,
  RowChanges,
  SettingsSearch,
  type ShownSettingsPage,
} from "./controls";
import { resetTakes, type ResetRows } from "../model/settingsReset";
import { type Made, drawn } from "./changes";
import type { ApplyEdits } from "./SettingRow";
import "../shell/styles/tokens.css";
import "../shell/styles/windowBackground.css";
import "../shell/styles/macos.css";
import "./settings.css";
import { TRIGGER_NAMES } from "../model/agentActions";
import { atItsRow, drawnFailure, NamedFailure } from "../model/failure";
import { drawnLine } from "../model/notice";
import { spelled } from "../model/tomlPath";
import {
  SETTINGS_SECTION_NAMES,
  SETTINGS_SECTIONS,
  type SettingsSection,
  readSettingsPlace,
} from "../model/settingsSections";

/**
 * The screens the search draws: the forms, whose rows are the settings. The
 * rest are collections, each a list of what the person made with its own
 * filter where it is long: the search finds one by its name, and its lists
 * by their titles (`SECTION_LISTS`).
 */
const SEARCHED: readonly SettingsSection[] = [
  "General",
  "Keyboard",
  "Terminal",
  "Editor",
  "Advanced",
];

/** The titled lists of a screen that is a collection, which the search finds by title. */
const SECTION_LISTS: Partial<
  Readonly<Record<SettingsSection, readonly string[]>>
> = {
  Actions: Object.values(TRIGGER_NAMES),
  Secrets: SECRET_LISTS,
  Trust: TRUST_LISTS,
};

/** The screens whose own lists hold what is on them, as the search says them. */
const COLLECTIONS = SETTINGS_SECTIONS.filter((one) => !SEARCHED.includes(one))
  .map((one) => SETTINGS_SECTION_NAMES[one])
  .join("、");

/** The screens in the order a search shows them: one the words name leads. */
const foundOrder = (needle: string): readonly SettingsSection[] => {
  const named = (one: SettingsSection) =>
    hasWords(needle, SETTINGS_SECTION_NAMES[one]);
  return [
    ...SETTINGS_SECTIONS.filter(named),
    ...SETTINGS_SECTIONS.filter((one) => !named(one)),
  ];
};

/** A control that is being typed into, and so answers Escape before the window does. */
const A_FIELD =
  "input:not([type=checkbox]), textarea, select, [contenteditable]";

/** What did not come about here: the failure, and what it was where that is said before why. */
interface Refused {
  readonly failure: AppErrorWire;
  readonly what?: string;
  /** It was about the file, which reading it again may help. */
  readonly ofFile?: boolean;
}

/**
 * What makes two refusals the same refusal: a save that keeps being refused
 * for the same reason about the same setting is one refusal being re-raised,
 * and one about a different setting is news.
 */
function refusalIdentity({ failure, what }: Refused): string {
  const { summary, detail } = failureNotice(failure, what);
  return `${summary}\u0000${detail ?? ""}`;
}

/** A refusal at the row whose change it was. */
function rowWords({ failure, what }: Refused): string {
  return drawnLine(failureNotice(atItsRow(failure), what));
}

/** A change made here, and the refusal on screen as it was: gone when this one is answered. */
interface MadeHere extends Made {
  readonly over: Refused | null;
}

/** What is said of a change that was not saved, before why (`failureNotice`). */
const NOT_SAVED = "その変更は保存されませんでした。";

/**
 * Whether the file cannot be written as it is now, whatever the change: one
 * made outside DevHub waits for the person's answer, or it does not read.
 */
const unwritable = ({ pending, diagnostic }: SettingsSnapshot): boolean =>
  pending !== undefined || diagnostic !== undefined;

/** Why a change waits, and what saves it. */
const HELD_BY_CHANGE = `${SETTINGS_FILE_NAME} が DevHub の外で変更されたため、まだ保存していません。「${RELOAD_LABEL}」を押すと、この変更も保存します。`;
const HELD_BY_BROKEN = `${SETTINGS_FILE_NAME} を読み取れないため、まだ保存していません。ファイルを直すと、この変更も保存します。`;
const heldBy = (snapshot: SettingsSnapshot | undefined): string =>
  snapshot?.pending === undefined ? HELD_BY_BROKEN : HELD_BY_CHANGE;
/** Why text typed in a field is not saved as its field goes; the field says what is wrong with it. */
const NO_VALUE_TYPED =
  "入力欄に、まだ保存していない値があります。残って、直すか登録すると保存します。";
/** The question before what is typed goes with its field, by what takes it. */
const DROPS = {
  close: {
    title: "保存していない変更を捨てて閉じますか？",
    drop: "捨てて閉じる",
    stay: "閉じない",
  },
  leave: {
    title: "保存していない入力を捨てて移動しますか？",
    drop: "捨てて移動",
    stay: "移動しない",
  },
} as const;
const TAKE_BACK_LABEL = "変更を取り消す";

/** And of the window's first reading that did not come. */
const NOT_READ = "設定を読み込めませんでした";

// ------------------------------------------------------------------ toolbar

const SECTION_GLYPHS: Readonly<Record<SettingsSection, ReactNode>> = {
  General: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <circle cx="10" cy="10" r="2.6" />
      <path d="M10 2.4v2.2M10 15.4v2.2M2.4 10h2.2M15.4 10h2.2M4.6 4.6l1.6 1.6M13.8 13.8l1.6 1.6M15.4 4.6l-1.6 1.6M6.2 13.8l-1.6 1.6" />
    </svg>
  ),
  Workspaces: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M2.4 5.6a1.4 1.4 0 0 1 1.4-1.4h3.7l1.8 2h6.7a1.4 1.4 0 0 1 1.4 1.4v7a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4z" />
    </svg>
  ),
  Agents: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <rect x="3.4" y="5.6" width="13.2" height="10" rx="2.4" />
      <circle cx="7.6" cy="10.6" r="1" />
      <circle cx="12.4" cy="10.6" r="1" />
      <path d="M10 2.6v3" />
    </svg>
  ),
  Actions: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M10.8 2.4 4.2 11.4h4.2l-1.2 6.2 6.6-9h-4.2z" />
    </svg>
  ),
  Keyboard: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <rect x="2.2" y="5.4" width="15.6" height="9.2" rx="1.8" />
      <path d="M5.4 8.4h.01M8 8.4h.01M10.6 8.4h.01M13.2 8.4h.01M6.6 11.6h6.8" />
    </svg>
  ),
  Terminal: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <rect x="2.6" y="4" width="14.8" height="12" rx="2" />
      <path d="M5.8 8.4 8.2 10.6l-2.4 2.2M10.4 13h4" />
    </svg>
  ),
  Editor: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M4 3.4h8l3.6 3.6v9.6H4z" />
      <path d="M11.6 3.6v3.6h3.6M6.8 10.4h6.4M6.8 13.2h4" />
    </svg>
  ),
  Extensions: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M4 7.2h3.2a1.8 1.8 0 1 1 3.6 0H14v3.2a1.8 1.8 0 1 1 0 3.6v3.2H4z" />
    </svg>
  ),
  Secrets: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <circle cx="6.6" cy="10" r="3.2" />
      <path d="M9.8 10h7.2M14.2 10v2.8M17 10v2" />
    </svg>
  ),
  Trust: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M10 2.6 4 5v4.6c0 3.6 2.6 6.4 6 7.8 3.4-1.4 6-4.2 6-7.8V5z" />
      <path d="m7.4 10 1.8 1.8 3.6-3.8" />
    </svg>
  ),
  Advanced: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <path d="M3 6.2h14M3 13.8h14" />
      <circle cx="7.6" cy="6.2" r="2" />
      <circle cx="12.8" cy="13.8" r="2" />
    </svg>
  ),
};

function Toolbar({
  section,
  onSelect,
}: {
  /** The one on screen; none while what a search found is. */
  readonly section: SettingsSection | undefined;
  readonly onSelect: (next: SettingsSection) => void;
}) {
  return (
    <header className="settings-toolbar">
      <div
        className="settings-tabs"
        role="tablist"
        aria-label="設定のセクション"
      >
        {SETTINGS_SECTIONS.map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            id={`settings-tab-${item}`}
            aria-controls="settings-panel"
            aria-selected={section === item}
            className="mac-hit settings-tab"
            onClick={() => {
              onSelect(item);
            }}
          >
            <span className="settings-tab-glyph">{SECTION_GLYPHS[item]}</span>
            <span>{SETTINGS_SECTION_NAMES[item]}</span>
          </button>
        ))}
      </div>
    </header>
  );
}

/**
 * The question a socket change has to ask, in the words of the situation.
 *
 * Four situations, four answers, and the title always says what will happen to
 * the sessions — that is the consequence, and it is the only thing the person
 * is actually deciding about.
 */
function socketQuestion(preflight: SocketPreflight): {
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
  /** What the socket change costs, on the row that costs it. */
  readonly consequence: string;
} {
  const name = preflight.requestedSocketName;
  const restarted =
    "現在のセッションは閉じてそこに作り直すので、実行中のものは止まります。";
  switch (preflight.state) {
    case "target_absent":
      return {
        title: `DevHub のターミナルを「${name}」に移しますか？`,
        message: "そこではまだ tmux サーバーが動いていません。",
        confirm: "ターミナルを移す",
        consequence: restarted,
      };
    case "target_devhub_empty":
      return {
        title: `DevHub のターミナルを「${name}」に移しますか？`,
        message:
          "そこにはセッションのない DevHub の tmux サーバーがすでにあります。",
        confirm: "ターミナルを移す",
        consequence: restarted,
      };
    case "marked_sessions":
      return {
        title: `「${name}」にある DevHub のセッションを引き継ぎますか？`,
        message: `そのソケットには、別の実行で作られた DevHub のセッションがすでに ${String(preflight.ownedSessionCount)} 個あります。`,
        confirm: "引き継ぐ",
        consequence:
          "DevHub がそれらを引き継ぎ、現在のソケットのセッションは閉じます。",
      };
    case "wrong_marker":
      return {
        title: `「${name}」は別の tmux サーバーのものです。`,
        message: `そこには DevHub が作っていないセッションが ${String(preflight.unknownSessionCount)} 個あります。専用のソケット名を選んでください。`,
        confirm: "それでも移す",
        consequence:
          "DevHub が作っていないセッションには触れません。現在のセッションは閉じてそこに作り直します。",
      };
    case "not_checked":
      return {
        title: `DevHub のターミナルを「${name}」に移しますか？`,
        message: "そのソケットの状態を確認できませんでした。",
        confirm: "ターミナルを移す",
        consequence: "現在のセッションは閉じ、そこに作り直しを試みます。",
      };
  }
}

// -------------------------------------------------------------------- app

/** What is on screen: a section, at the row the person came for, if one. */
interface Place {
  readonly section: SettingsSection;
  readonly row?: string | undefined;
}

/** The place a URL's hash or main names (`settingsPlace`); none is named: General. */
function placeOf(named: string): Place {
  if (named === "") return { section: "General" };
  const { section, language } = readSettingsPlace(named);
  return {
    section,
    row: language === undefined ? undefined : addServerRow(language),
  };
}

interface SettingsAppProps {
  readonly client?: SettingsClient;
}

/**
 * The Settings window: one page, keyed as the page `settings`, whose
 * notices it says itself, in a row at its foot (`PageNoticesHere`): the person
 * is looking at this window, not at the notices of the one behind.
 */
export function SettingsApp(props: SettingsAppProps) {
  return (
    <StatusPage.Provider value="settings">
      <PageNoticesHere>
        <SettingsWindow {...props} />
      </PageNoticesHere>
    </StatusPage.Provider>
  );
}

function SettingsWindow({ client }: SettingsAppProps) {
  const transportRef = useRef<SettingsClient>(null);
  transportRef.current ??= client ?? createSettingsClient();
  const transport = transportRef.current;

  const [snapshot, setSnapshot] = useState<SettingsSnapshot>();
  /** The changes main has not taken yet, in order (`changes.ts`). */
  const [made, setMade] = useState<readonly MadeHere[]>([]);
  // Opened at a section (`settings.html#Extensions`: a `show_page` of an
  // extension not installed, the menu's hint), or asked for one while open.
  const [{ section, row: goneTo }, setPlace] = useState<Place>(() =>
    placeOf(decodeURIComponent(window.location.hash.replace(/^#/u, ""))),
  );
  /** What the search field has. */
  const [query, setQuery] = useState("");
  const needle = query.trim();
  const searchField = useRef<HTMLInputElement>(null);
  /** The fields with text typed that is not committed (`RowChanges`). */
  const typed = useRef(new Set<() => boolean>()).current;
  /**
   * Commit what is typed, as leaving each field does; whether all of it is a
   * value. The last typed first: a row being added is whole or not by what
   * its field gives it.
   */
  const commitTyped = useCallback(
    () =>
      [...typed]
        .reverse()
        .map((commit) => commit())
        .every(Boolean),
    [typed],
  );
  /** What is not saved is asked about before it is dropped: why it is not, and where to `go` then; absent: the window closes. */
  const [leaving, setLeaving] = useState<{
    readonly why: string;
    readonly go?: () => void;
  }>();
  const asksToDrop = DROPS[leaving?.go === undefined ? "close" : "leave"];
  const leave = useCallback(
    (go: () => void) => {
      if (commitTyped()) go();
      else setLeaving({ why: NO_VALUE_TYPED, go });
    },
    [commitTyped],
  );
  /** Put a place on screen, out of what a search found. */
  const show = useCallback(
    (next: Place) => {
      // What is on screen goes, and its fields with it.
      leave(() => {
        setQuery("");
        setPlace(next);
      });
    },
    [leave],
  );
  useEffect(
    () =>
      transport.subscribeSection?.((next) => {
        show(placeOf(next));
      }),
    [transport, show],
  );
  const [busy, setBusy] = useState(false);
  /** The revision of the waiting change whose diff the person asked to see whole. */
  const [pendingShown, setPendingShown] = useState<string>();
  const [status, setStatus] = useState<string>();
  // The socket is asked for, not typed into effect: `socketDraft` is the
  // request, the snapshot is what DevHub is actually on, and the sheet is the
  // only thing that closes the gap between them.
  const [socketDraft, setSocketDraft] = useState<string>();
  const [socketSheet, setSocketSheet] = useState<SocketPreflight>();

  /**
   * The refusal on screen, under the rule every DevHub window uses.
   *
   * It used to be a plain `useState` that any arriving snapshot could wipe, so
   * a push caused by something else entirely erased the refusal the person was
   * reading. Now the only three things that retire it are the ones in
   * `useAlertLifetime`: dismissed, superseded by a *different* refusal, or the
   * person started another action.
   */
  const {
    alert: error,
    raise: raiseError,
    clear: clearAlert,
    dismiss: dismissAlert,
  } = useAlertLifetime<Refused>(refusalIdentity);
  /** The rows whose last change was refused, each with why. */
  const [refusedRows, setRefusedRows] = useState<ReadonlyMap<string, Refused>>(
    new Map(),
  );
  const clearError = useCallback(() => {
    clearAlert();
    setRefusedRows(new Map());
  }, [clearAlert]);

  const dismissError = () => {
    dismissAlert();
    setRefusedRows(
      (rows) => new Map([...rows].filter(([, refused]) => refused !== error)),
    );
  };

  /** Why the window's first reading did not come. */
  const [unread, setUnread] = useState<Refused>();

  /**
   * A request this window made that was refused, and that nothing here
   * answered in place: a rejected call nobody awaited, a listener that threw.
   * The window draws it itself, because it is the window the person is
   * looking at — the shell window's notices may be behind it, or hidden.
   * Main is not asked to say it back.
   *
   * Its own slot, beside the refusal rather than sharing it. A refused save is
   * about a field in this window and this is about something DevHub was doing
   * here; they are not alternatives, and either can stand while the other
   * does.
   */
  const {
    alert: appFailure,
    raise: drawAppFailure,
    dismiss: dismissAppFailure,
  } = useAlertLifetime<AppErrorWire>(
    useCallback((failure: AppErrorWire) => failure.code, []),
  );
  useEffect(() => subscribeToUnhandled(drawAppFailure), [drawAppFailure]);

  const generation = useRef(0);
  /** The newest settings heard, and which reading of main's they are (`SettingsRead`). */
  const held = useRef<SettingsSnapshot>(undefined);
  const reading = useRef(0);
  /** `made`, for what is decided between two drawings. */
  const waiting = useRef(made);
  const setWaiting = useCallback((next: readonly MadeHere[]) => {
    waiting.current = next;
    setMade(next);
  }, []);
  /** Sends what waits in it, where the file can be written. */
  const sendMade = useRef<() => void>(() => undefined);
  /** `made` is being sent, one after another. */
  const sending = useRef(false);
  /** What this window asked that is not answered: whether each was done. The window stays for it. */
  const asks = useRef(new Set<Promise<boolean>>()).current;
  /** The person closes the window over what is not saved: they are asked, and why it is not. */
  /** The row the person acts in (`RowChanges`); none: outside every row. */
  const actingRow = useRef<string>(undefined);

  /**
   * Take an answer only if it is still the one being waited for.
   *
   * The single staleness rule this window has. It used to be nineteen
   * hand-written `generation.current === current` guards in three spellings,
   * which is the shape `focusHome.ts` warns about: a rule enforced call site by
   * call site is a rule the next call site forgets.
   *
   * It owns both of them: the window generation and the wait. A refused
   * request becomes the alert here and nowhere else, but the first reading,
   * whose window has nothing else to show (`refused`). Resolves `undefined`
   * when there is no answer to take, either because the window moved on or
   * because the request was refused; an answer is wrapped so that a request
   * answering with nothing (`Promise<void>`) is still distinguishable from no
   * answer at all.
   */
  const latest = useCallback(
    async <T,>(
      work: Promise<T>,
      {
        what,
        ofFile = false,
        refused = raiseError,
      }: {
        /** What did not happen, where it is said before why. */
        readonly what?: string;
        readonly ofFile?: boolean;
        readonly refused?: (refused: Refused) => void;
      } = {},
    ): Promise<{ readonly value: T } | undefined> => {
      const mine = generation.current;
      setBusy(true);
      try {
        const value = await work;
        return generation.current === mine ? { value } : undefined;
      } catch (value: unknown) {
        if (generation.current === mine) {
          refused({
            failure: toAppError(value),
            ofFile,
            ...(what === undefined ? {} : { what }),
          });
        }
        return undefined;
      } finally {
        if (generation.current === mine) setBusy(false);
      }
    },
    [raiseError],
  );

  /**
   * The one rule for what an arriving snapshot changes: it is what DevHub is
   * on, and what is shown, but for what the person changed and main has not
   * taken yet (`made`), and what they are part-way through (a field's text,
   * `socketDraft`), which is theirs until it is given up. A state is DevHub
   * saying what it has; it is never DevHub taking the keyboard away.
   */
  const hear = useCallback(
    (read: SettingsRead) => {
      if (read.revision < reading.current) return;
      reading.current = read.revision;
      if ("unread" in read) {
        const refused = { failure: read.unread, what: NOT_READ, ofFile: true };
        if (held.current === undefined) setUnread(refused);
        else raiseError(refused);
        return;
      }
      held.current = read.value;
      setSnapshot(read.value);
      setUnread(undefined);
      sendMade.current();
    },
    [raiseError],
  );

  /** Something asked of main about the file: heard, and refused where it was not done. */
  const ask = useCallback(
    (work: Promise<SettingsAnswer>, whenDone?: () => void) => {
      const mine = latest(
        work.then((answer) => {
          hear(answer);
          if (answer.refused !== undefined)
            throw new NamedFailure(answer.refused);
          whenDone?.();
        }),
        { ofFile: true },
      ).then((answer) => answer !== undefined);
      asks.add(mine);
      void mine.finally(() => asks.delete(mine));
    },
    [asks, hear, latest],
  );

  // This window's monospace text is set in the terminal's family, like every
  // DevHub page's: the one DevHub is on, not a family half-typed in the field.
  const monoFamily = snapshot?.config.appearance.terminal_font_family;
  useEffect(() => {
    if (monoFamily !== undefined) {
      applyMonoFont(document.documentElement, monoFamily);
    }
  }, [monoFamily]);

  /** The refusal on screen, for what is decided between two drawings. */
  const standing = useRef(error);
  standing.current = error;

  useEffect(() => {
    generation.current += 1;
    const stop = transport.onSnapshot(hear);
    return () => {
      generation.current += 1;
      stop();
    };
  }, [hear, transport]);

  /**
   * A change is applied, not staged: it is sent as it is made, and is drawn
   * over what was heard until it is answered.
   *
   * A preferences window has no document, so it has no Save, and nothing it
   * is told is half-typed: a field gives its value when it is committed
   * (`TextField`), and a switch, a choice or a list is whole at the click.
   * What is sent is what was changed and no more, so nothing else in the file
   * is in its way, and it is in the way of nothing else.
   *
   * A change that is refused is drawn no more, so what a control shows is what
   * is in force, and says why, in its row and in the page's notice.
   *
   * While the file cannot be written (`unwritable`) no change is wrong: it
   * waits, as it was made, and is sent once the file can be, unless the
   * person takes it back.
   */
  const make = (change: SettingsChange) => {
    setWaiting([
      ...waiting.current,
      {
        change,
        over: standing.current,
        ...(actingRow.current === undefined ? {} : { row: actingRow.current }),
      },
    ]);
    sendMade.current();
  };
  const change: ApplyEdits = (edits) => {
    make({ kind: "edit", edits });
  };

  /** Send what waits, in order, each once the one before it is answered. */
  sendMade.current = () => {
    if (sending.current || waiting.current.length === 0) return;
    sending.current = true;
    const mine = (async () => {
      let done = true;
      for (;;) {
        const [next] = waiting.current;
        if (
          next === undefined ||
          held.current === undefined ||
          unwritable(held.current)
        ) {
          sending.current = false;
          return done;
        }
        done = (await sent(next)) && done;
      }
    })();
    asks.add(mine);
    void mine.finally(() => asks.delete(mine));
  };

  /** Whether `one`, sent, was done; one the file could not take waits on. */
  const sent = async (one: MadeHere): Promise<boolean> => {
    let refused: AppErrorWire | undefined;
    try {
      const answer = await transport.change(one.change);
      hear(answer);
      ({ refused } = answer);
    } catch (error) {
      refused = toAppError(error);
    }
    if (refused !== undefined && unwritable(held.current!)) return true;
    setWaiting(waiting.current.filter((other) => other !== one));
    // What it was made over goes now, and not as it was made: that may be a
    // field left by pressing a button, which must not move from under the
    // pointer. A refusal come meanwhile, of another change, stays.
    if (standing.current === one.over) clearAlert();
    const why =
      refused === undefined
        ? undefined
        : { failure: refused, what: NOT_SAVED, ofFile: true };
    const { row } = one;
    if (row !== undefined)
      setRefusedRows((rows) => {
        const others = new Map(rows);
        others.delete(row);
        return why === undefined ? others : others.set(row, why);
      });
    if (why !== undefined) raiseError(why);
    return why === undefined;
  };

  /** Every change that waits, given up: the screen is as DevHub is on. */
  const takeBack = () => {
    setWaiting([]);
  };

  /** The settings the page showing has rows for (`useSettingShown`). */
  const settingsShown = useRef(new Map<string, number>()).current;

  /**
   * Put the settings of the screen that is showing back to DevHub's defaults.
   * The defaults are the model's: the page says which keys.
   */
  const resetPage = (rows: ResetRows) => {
    outsideRows();
    setSocketDraft(undefined);
    make({ kind: "reset", rows });
  };

  const notSaved = made.length > 0 && snapshot && unwritable(snapshot);
  const heldWhy = heldBy(snapshot);
  const outsideRows = () => {
    actingRow.current = undefined;
  };
  const rowChanges = useMemo(
    () => ({
      acting: (row: string | undefined) => {
        actingRow.current = row;
      },
      typed,
      leave,
      unsaved: new Map([
        ...[...refusedRows].map(([row, why]) => [row, rowWords(why)] as const),
        ...(notSaved ? made : []).flatMap(({ row }) =>
          row === undefined ? [] : [[row, heldWhy] as const],
        ),
      ]),
    }),
    [typed, leave, refusedRows, notSaved, made, heldWhy],
  );

  const reload = () => {
    clearError();
    ask(transport.reload());
  };

  // The person's answer to the change that waits: the file as its diff
  // showed it. One changed since comes back asked about again.
  const acceptPending = (revision: string) => {
    clearError();
    ask(transport.acceptPending(revision));
  };

  const recheck = () => {
    clearError();
    ask(transport.recheck());
  };

  const askToChangeSocket = () => {
    const requested = socketDraft?.trim();
    if (!requested) return;
    clearError();
    void (async () => {
      const answer = await latest(transport.socketPreflight(requested));
      if (answer) setSocketSheet(answer.value);
    })();
  };

  /** Told to main at once, beside whatever else is under way: nothing here waits for it. */
  const recordKeys = useCallback(
    (recording: boolean) => {
      transport.recordKeys(recording).catch((error: unknown) => {
        raiseError({ failure: toAppError(error) });
      });
    },
    [transport, raiseError],
  );

  const applySocketChange = (requested: string) => {
    setSocketSheet(undefined);
    clearError();
    ask(transport.socketApply(requested), () => {
      setSocketDraft(undefined);
    });
  };

  /**
   * Escape, once for the whole window.
   *
   * On the document rather than on the page's root element, because the window
   * opens with nothing focused: a handler hung on a `<main>` only ever sees
   * keys that started inside it, so the very first Escape — the one somebody
   * presses on a window they have just opened and do not want — would be the
   * one it missed.
   */
  useEffect(() => {
    const backOut = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest(A_FIELD)) {
        active.blur();
        return;
      }
      void transport.close();
    };
    document.addEventListener("keydown", backOut);
    return () => {
      document.removeEventListener("keydown", backOut);
    };
  }, [transport]);

  // However the window is closed, it goes once what was changed in it is
  // saved, text still being typed too; a change refused meanwhile keeps it, to
  // say so, and what cannot be saved is asked about. Main is told that it
  // stays, which a quit does not let it (`SETTINGS_CALLS.stays`).
  useEffect(() => {
    const stay = (event: BeforeUnloadEvent) => {
      const whole = commitTyped();
      if (whole && asks.size === 0 && waiting.current.length === 0) return;
      event.preventDefault();
      void Promise.all(asks).then((done) => {
        const why = !whole
          ? NO_VALUE_TYPED
          : waiting.current.length > 0
            ? heldBy(held.current)
            : undefined;
        setLeaving(why === undefined ? undefined : { why });
        return why === undefined && done.every(Boolean)
          ? transport.close()
          : transport.stays();
      });
    };
    window.addEventListener("beforeunload", stay);
    return () => {
      window.removeEventListener("beforeunload", stay);
    };
  }, [transport, asks, commitTyped]);

  // The find key puts the keyboard in the search field, from anywhere here.
  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      const { metaKey, ctrlKey, altKey, shiftKey } = event;
      const held = hostKeyPlatform() === "mac" ? metaKey : ctrlKey;
      if (event.defaultPrevented || event.code !== "KeyF") return;
      if (!held || altKey || shiftKey || metaKey === ctrlKey) return;
      event.preventDefault();
      searchField.current?.select();
    };
    document.addEventListener("keydown", find);
    return () => {
      document.removeEventListener("keydown", find);
    };
  }, []);

  // What is wrong here, this window's page notices. First what stands: a
  // problem with the file itself — a fact about the file, gone when the file
  // is read again and not before — and a change of it that waits. Over
  // them what comes and goes, so that none of it moves their buttons: a
  // refused save — the person's to put away, the third of the three gestures
  // that retire one, and the only one that works when the same refusal keeps
  // being raised; and a request of this window's that did not happen — which
  // carries no Reload, there being nothing about the file to read again.
  const diagnostic = snapshot?.diagnostic;
  const leftOut = snapshot?.leftOut ?? [];
  const pending = snapshot?.pending;
  // A long diff is shown whole once asked for: that question's alone.
  const pendingWhole =
    pending !== undefined && pendingShown === pending.revision;
  usePageNotices(
    "settings",
    snapshot === undefined
      ? []
      : [
          ...(diagnostic
            ? [
                {
                  key: "file",
                  level: "error" as const,
                  summary: fileDiagnosticMessage(diagnostic),
                  technical: diagnosticTechnical(diagnostic),
                  actions: [{ label: RELOAD_LABEL, run: reload }],
                },
              ]
            : []),
          ...(pending
            ? [
                {
                  key: "pending",
                  level: "info" as const,
                  ...pendingWords(
                    SETTINGS_FILE_NAME,
                    pending.lines,
                    pendingWhole,
                  ),
                  // The answer only beside the whole diff.
                  actions: [
                    pendingWhole || pendingFits(pending.lines)
                      ? {
                          label: RELOAD_LABEL,
                          run: () => acceptPending(pending.revision),
                        }
                      : {
                          label: SHOW_ALL_LABEL,
                          run: () => setPendingShown(pending.revision),
                        },
                  ],
                },
              ]
            : []),
          ...(notSaved
            ? [
                {
                  key: "held",
                  level: "info" as const,
                  summary: "まだ保存していない変更があります。",
                  detail: heldWhy,
                  actions: [{ label: TAKE_BACK_LABEL, run: takeBack }],
                },
              ]
            : []),
          ...(error
            ? [
                {
                  key: "refused",
                  ...failureNotice(error.failure, error.what),
                  // Beside a change that waits, or a file that does not
                  // read, that notice has the one Reload.
                  actions:
                    error.ofFile === true && !pending && !diagnostic
                      ? [{ label: RELOAD_LABEL, run: reload }]
                      : [],
                  close: dismissError,
                },
              ]
            : []),
          ...(appFailure
            ? [
                {
                  key: "failed",
                  ...drawnFailure(appFailure),
                  close: dismissAppFailure,
                },
              ]
            : []),
        ],
  );

  if (snapshot === undefined) {
    const notRead = unread && failureNotice(unread.failure, unread.what);
    return (
      <main className="mac settings-loading" aria-live="polite">
        {notRead ? (
          <Failure
            {...notRead}
            actions={{
              primary: {
                label: RETRY_LABEL,
                run: () => {
                  setUnread(undefined);
                  void latest(transport.recheck().then(hear), {
                    what: NOT_READ,
                    refused: setUnread,
                  });
                },
              },
              quiet: copyDetail(notRead),
            }}
          />
        ) : (
          <Waiting label="設定を読み込み中…" atOnce />
        )}
      </main>
    );
  }

  const draft = drawn(snapshot.config, made);
  const page: ShownSettingsPage = {
    name: SETTINGS_SECTION_NAMES[section],
    settings: settingsShown,
    takes: (rows) => {
      const taken = leftOut.filter(
        ({ path }) => path !== undefined && resetTakes(rows, path),
      );
      return {
        deletes: taken.flatMap(({ entry, path, deletes }) =>
          (entry === undefined ? (deletes ?? [path!]) : [entry]).map(spelled),
        ),
        goes: [
          ...snapshot.made
            .filter(({ path }) => resetTakes(rows, path))
            .map(({ line }) => line),
          ...taken.flatMap(({ goes }) => goes ?? []),
        ],
        loosens: snapshot.loosens
          .filter(({ path }) => resetTakes(rows, path))
          .map(({ line }) => line),
      };
    },
    reset: resetPage,
  };
  const screen = (item: SettingsSection) => (
    <>
      {item === "General" ? (
        <GeneralSection
          config={draft}
          change={change}
          runtime={snapshot.runtime}
          themes={transport.themes}
          {...(transport.voice === undefined ? {} : { voice: transport.voice })}
          {...(transport.web === undefined ? {} : { web: transport.web })}
          onRegister={(ref) => {
            clearError();
            void latest(transport.secrets?.register(ref) ?? Promise.resolve());
          }}
          onReadKeyAgain={() => {
            clearError();
            void latest(
              transport.secrets?.readApiKeyAgain() ?? Promise.resolve(),
            );
          }}
        />
      ) : null}
      {item === "Workspaces" ? (
        <WorkspacesSection config={draft} change={change} />
      ) : null}
      {item === "Agents" ? (
        <AgentsSection
          programs={snapshot.runtime.agentPrograms}
          config={draft}
          change={change}
        />
      ) : null}
      {item === "Actions" ? (
        <ActionsSection config={draft} change={change} />
      ) : null}
      {item === "Keyboard" ? (
        <KeyboardSection
          config={draft}
          change={change}
          onRecording={recordKeys}
        />
      ) : null}
      {item === "Terminal" ? (
        <TerminalSection
          config={draft}
          change={change}
          socketDraft={socketDraft ?? draft.runtimes.tmux_socket_name}
          onSocketDraft={setSocketDraft}
          onSocketChange={askToChangeSocket}
          effectiveSocket={snapshot.config.runtimes.tmux_socket_name}
          shell={snapshot.runtime.resolved.shell}
          busy={busy}
        />
      ) : null}
      {item === "Editor" ? (
        <EditorSection config={draft} change={change} />
      ) : null}
      {item === "Extensions" ? (
        <ExtensionsSection
          config={draft}
          change={change}
          extensions={transport.extensions}
        />
      ) : null}
      {item === "Secrets" ? (
        transport.secrets === undefined ? (
          <Empty glyph={null} title="ここではシークレットの設定を使えません" />
        ) : (
          <SecretsSection secrets={transport.secrets} />
        )
      ) : null}
      {item === "Trust" ? (
        transport.trust === undefined ? (
          <Empty glyph={null} title="ここでは信頼の設定を使えません" />
        ) : (
          <TrustSection trust={transport.trust} />
        )
      ) : null}
      {item === "Advanced" ? (
        <AdvancedSection
          config={draft}
          change={change}
          runtime={snapshot.runtime}
          diagnostics={snapshot.diagnostics}
          leftOut={leftOut}
          unreadFiles={snapshot.unreadFiles}
          onDeleteLeftOut={(path) => {
            make({ kind: "deleteLeftOut", path });
          }}
          onReplaceLeftOut={(path) => {
            make({ kind: "writeInForce", path });
          }}
          onRecheck={recheck}
          onOpenLogs={() => {
            clearError();
            setStatus("開いています…");
            void latest(transport.openLogFolder(), {
              what: "ログのフォルダを開けませんでした。",
            }).finally(() => {
              setStatus(undefined);
            });
          }}
          onCopyDiagnostics={() => {
            clearError();
            void latest(transport.copyDiagnostics()).then((answer) => {
              setStatus(answer ? COPIED_LABEL : undefined);
            });
          }}
          status={status}
          busy={busy}
        />
      ) : null}
    </>
  );
  return (
    <main className="mac settings-window">
      <Toolbar
        section={needle === "" ? section : undefined}
        onSelect={(next) => {
          show({ section: next });
        }}
      />
      <div className="settings-search">
        <input
          ref={searchField}
          type="search"
          className="mac-field"
          aria-label="設定を検索"
          placeholder="設定を検索"
          value={query}
          onChange={(event) => {
            const next = event.target.value;
            leave(() => {
              setQuery(next);
              setPlace({ section });
            });
          }}
          onKeyDown={(event) => {
            if (isImeComposing(event.nativeEvent)) return;
            if (event.key === "Escape" && query !== "") {
              // Out of the search first; the next one leaves the field.
              event.preventDefault();
              setQuery("");
            } else if (event.key === "Enter") {
              document
                .querySelector<HTMLElement>(".settings-found .sf-found-label")
                ?.click();
            }
          }}
        />
      </div>

      <PageShown.Provider value={needle === "" ? page : undefined}>
        <div
          className="settings-body"
          role="tabpanel"
          id="settings-panel"
          {...(needle === ""
            ? { "aria-labelledby": `settings-tab-${section}` }
            : { "aria-label": "見つかった設定" })}
          // Before the row acted in says it is that one.
          onChangeCapture={outsideRows}
          onClickCapture={outsideRows}
        >
          <RowChanges.Provider value={rowChanges}>
            <SettingsSearch.Provider value={{ needle: "", goneTo }}>
              {needle === "" ? (
                screen(section)
              ) : (
                <div className="sf-form settings-found">
                  <Found
                    className="sf-column"
                    none={
                      <Empty
                        title={`「${needle}」を含む設定はありません`}
                        message={`${COLLECTIONS}に登録したものは、それぞれの画面の一覧にあります。`}
                      />
                    }
                  >
                    {foundOrder(needle).map((item) => (
                      <SettingsSearch.Provider
                        key={item}
                        value={{
                          needle,
                          go: (row) => {
                            show({
                              section: item,
                              ...(row === undefined ? {} : { row }),
                            });
                          },
                        }}
                      >
                        <Found className="settings-found-screen">
                          <FoundPlace
                            name={SETTINGS_SECTION_NAMES[item]}
                            heading
                          />
                          {SECTION_LISTS[item]?.map((title) => (
                            <FoundPlace key={title} name={title} />
                          ))}
                          {SEARCHED.includes(item) ? screen(item) : null}
                        </Found>
                      </SettingsSearch.Provider>
                    ))}
                  </Found>
                </div>
              )}
            </SettingsSearch.Provider>
          </RowChanges.Provider>
        </div>
      </PageShown.Provider>

      {leaving !== undefined ? (
        <Dialog
          title={asksToDrop.title}
          question={leaving.why}
          cancel={{ label: asksToDrop.stay }}
          answers={{
            destructive: { id: DROP_TYPED, label: asksToDrop.drop },
          }}
          onChoose={() => {
            setLeaving(undefined);
            typed.clear();
            if (leaving.go !== undefined) {
              leaving.go();
              return;
            }
            takeBack();
            void transport.close();
          }}
          onCancel={() => {
            setLeaving(undefined);
          }}
        />
      ) : null}
      {socketSheet ? (
        <SocketChangeSheet
          preflight={socketSheet}
          onCancel={() => {
            setSocketSheet(undefined);
          }}
          onConfirm={() => {
            applySocketChange(socketSheet.requestedSocketName);
          }}
        />
      ) : null}
    </main>
  );
}

const DROP_TYPED = "devhub:drop-typed";
const CHANGE_SOCKET = "devhub:change-socket";

/**
 * The one question this window asks, asked the way DevHub asks questions.
 *
 * It was an alert with two buttons and the destructive one under Return. A
 * confirmation is a list with as many rows as there are answers and the safe
 * one first, so "Keep the current socket" leads and is what Return takes, and
 * the consequence is written on the row that causes it rather than in a
 * paragraph above both of them.
 */
function SocketChangeSheet({
  preflight,
  onCancel,
  onConfirm,
}: {
  readonly preflight: SocketPreflight;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const question = socketQuestion(preflight);
  return (
    <Dialog
      title={question.title}
      question={`${question.message}${question.consequence}`}
      cancel={{ label: "現在のソケットのままにする" }}
      answers={{
        destructive: { id: CHANGE_SOCKET, label: question.confirm },
      }}
      note={
        <Facts
          facts={[
            {
              label: "そこにある DevHub のセッション",
              values: [String(preflight.ownedSessionCount)],
            },
            {
              label: "そこにあるほかのセッション",
              values: [String(preflight.unknownSessionCount)],
            },
          ]}
        />
      }
      onChoose={onConfirm}
      onCancel={onCancel}
    />
  );
}
