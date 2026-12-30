/**
 * Settings, shaped like a macOS preferences window: a toolbar of sections
 * across the title bar, and one screen under it (`docs/window-and-pages.md`).
 *
 * Every value is edited on a screen, in place. The one thing in this window
 * that is a decision rather than a value — moving DevHub's terminal sessions to
 * another tmux socket — is a sheet, because it is a question with consequences.
 *
 * The find key is the search field's, as in every window. **No other shortcut
 * is claimed here**: accelerators live in the menu bar and nowhere else
 * (`main/shell/menu.ts`), so nothing on this page competes for a key with
 * whatever is focused.
 *
 * Escape backs out of what the person is in, outermost thing last:
 *
 * 1. A sheet is up: the sheet answers it and closes. It is drawn in a portal,
 *   so it never reaches this handler at all.
 *
 * 2. A field has the keyboard: the field gives it up. What was typed stays.
 *
 * 3. Nothing else is holding it: the window closes.
 *
 * A ladder rather than "Escape closes unless something is focused", because
 * that phrasing has to be re-decided by every control added later.
 */

import { UNSAVED } from "../model/editorSession";
import { type TomlPath, spelled } from "../model/tomlPath";
import { hasTypedWords } from "../model/listFilter";
import { SearchField } from "./SearchField";
import { useCopied } from "../shell/components/shell/copying";
import { typesText } from "../shell/typesText";
import { isLeaving } from "../shell/components/shell/leavesBy";
import { FolderGlyph, KeyGlyph } from "./glyphs";
import type {
  SettingsSnapshotWire,
  SettingsApi,
  SettingsAnswer,
  SettingsRead,
} from "../ipc/settings";
import {
  type SocketPreflight,
  SOCKET_MOVES_SESSIONS,
} from "../model/socketPreflight";
import { SETTINGS_FILE_NAME } from "../model/workspaceSettings";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { SettingsChange } from "../model/settingsChange";
import { COPIED_LABEL } from "../model/noticeWords";
import { platformChord } from "../model/keyPress";
import { applyMonoFont } from "../shell/appearance";
import { useAlertLifetime } from "../shell/alertLifetime";
import {
  failureNotice,
  subscribeToUnhandled,
  toAppError,
} from "../shell/failure";
import type { AppError } from "../model/appError";
import { Dialog } from "../shell/components/shell/Dialog";
import { Facts } from "../shell/components/shell/Facts";
import { settingsApi } from "./client";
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
import { retryActions } from "../shell/pageNotices/copyDetail";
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
import { drawnLine, drawnText } from "../model/notice";
import {
  SETTINGS_SECTION_NAMES,
  SETTINGS_SECTIONS,
  type SettingsSection,
  readSettingsPlace,
} from "../model/settingsSections";

/**
 * The screens the search draws: the forms, whose rows are the settings. The
 * rest are collections, each a list of what the person made: the search finds
 * one by its name, and its lists by their titles (`SECTION_LISTS`).
 */
const SEARCHED: readonly SettingsSection[] = [
  "General",
  "Keyboard",
  "Terminal",
  "Editor",
  "Advanced",
];

const SECTION_LISTS: Partial<
  Readonly<Record<SettingsSection, readonly string[]>>
> = {
  Actions: Object.values(TRIGGER_NAMES),
  Secrets: SECRET_LISTS,
  Trust: TRUST_LISTS,
};

const COLLECTIONS = SETTINGS_SECTIONS.filter((one) => !SEARCHED.includes(one))
  .map((one) => SETTINGS_SECTION_NAMES[one])
  .join("、");

const foundOrder = (needle: string): readonly SettingsSection[] => {
  const named = (one: SettingsSection) =>
    hasTypedWords(needle, SETTINGS_SECTION_NAMES[one]);
  return [
    ...SETTINGS_SECTIONS.filter(named),
    ...SETTINGS_SECTIONS.filter((one) => !named(one)),
  ];
};

interface Refused {
  readonly failure: AppError;
  /** What did not happen, where it is said before why. */
  readonly what?: string;
  /** It was about the file, which reading it again may help. */
  readonly ofFile?: boolean;
}

/**
 * A save that keeps being refused for the same reason about the same setting is
 * one refusal being re-raised, and one about a different setting is news.
 */
function refusalIdentity({ failure, what }: Refused): string {
  return drawnText(failureNotice(failure, what));
}

function rowWords({ failure, what }: Refused): string {
  return drawnLine(failureNotice(atItsRow(failure), what));
}

/** `over`: the refusal on screen as it was made, gone when this one is answered. */
interface MadeHere extends Made {
  readonly over: Refused | null;
}

const NOT_SAVED = "その変更は保存されませんでした。";

/**
 * Whether the file cannot be written as it is now, whatever the change: one
 * made outside DevHub waits for the person's answer, or it does not read.
 */
const unwritable = ({ pending, diagnostic }: SettingsSnapshotWire): boolean =>
  pending !== undefined || diagnostic !== undefined;

const held = (why: string, mend: string): string =>
  `${SETTINGS_FILE_NAME} ${why}ため、まだ保存していません。${mend}と、この変更も保存します。`;
const HELD_BY_CHANGE = held(
  "が DevHub の外で変更された",
  `「${RELOAD_LABEL}」を押す`,
);
const HELD_BY_BROKEN = held("を読み取れない", "ファイルを直す");
const heldBy = (snapshot: SettingsSnapshotWire | undefined): string =>
  snapshot?.pending === undefined ? HELD_BY_BROKEN : HELD_BY_CHANGE;
/** The field says what is wrong with the text. */
const NO_VALUE_TYPED =
  "入力欄に、まだ保存していない値があります。残って、直すか登録すると保存します。";
const DROPS = {
  close: {
    title: `${UNSAVED}を捨てて閉じますか？`,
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

const NOT_READ = "設定を読み込めませんでした";

const SECTION_GLYPHS: Readonly<Record<SettingsSection, ReactNode>> = {
  General: (
    <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <circle cx="10" cy="10" r="2.6" />
      <path d="M10 2.4v2.2M10 15.4v2.2M2.4 10h2.2M15.4 10h2.2M4.6 4.6l1.6 1.6M13.8 13.8l1.6 1.6M15.4 4.6l-1.6 1.6M6.2 13.8l-1.6 1.6" />
    </svg>
  ),
  Workspaces: <FolderGlyph />,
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
  Secrets: <KeyGlyph />,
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
  /** None while what a search found is on screen. */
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
 * The title always says what will happen to the sessions: it is the only thing
 * the person is actually deciding about.
 */
function socketQuestion(preflight: SocketPreflight): {
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
  readonly consequence: string;
} {
  const name = preflight.requestedSocketName;
  const moves = {
    title: `DevHub のターミナルを「${name}」に移しますか？`,
    confirm: "ターミナルを移す",
  };
  const restarted = `${SOCKET_MOVES_SESSIONS}ので、実行中のものは止まります。`;
  switch (preflight.state) {
    case "target_absent":
      return {
        ...moves,
        message: "そこではまだ tmux サーバーが動いていません。",
        consequence: restarted,
      };
    case "target_devhub_empty":
      return {
        ...moves,
        message:
          "そこにはセッションのない DevHub の tmux サーバーがすでにあります。",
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
        consequence: `DevHub が作っていないセッションには触れません。${restarted}`,
      };
    case "not_checked":
      return {
        ...moves,
        message: "そのソケットの状態を確認できませんでした。",
        consequence: "現在のセッションは閉じ、そこに作り直しを試みます。",
      };
  }
}

/** What is on screen: a section, at the row the person came for, if one. */
interface Place {
  readonly section: SettingsSection;
  readonly row?: string | undefined;
}

function placeOf(named: string): Place {
  if (named === "") return { section: "General" };
  const { section, language } = readSettingsPlace(named);
  return {
    section,
    row: language === undefined ? undefined : addServerRow(language),
  };
}

interface SettingsAppProps {
  readonly client?: SettingsApi;
}

/**
 * One page, keyed as the page `settings`, whose notices it says itself, in a
 * row at its foot (`docs/page-notices.md`).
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
  const transportRef = useRef<SettingsApi>(null);
  transportRef.current ??= client ?? settingsApi();
  const transport = transportRef.current;

  const [snapshot, setSnapshot] = useState<SettingsSnapshotWire>();
  const [made, setMade] = useState<readonly MadeHere[]>([]);
  // Opened at a section (`settings.html#Extensions`: a `show_page` of an
  // extension not installed, the menu's hint), or asked for one while open.
  const [{ section, row: goneTo }, setPlace] = useState<Place>(() =>
    placeOf(decodeURIComponent(window.location.hash.replace(/^#/u, ""))),
  );
  const [query, setQuery] = useState("");
  const needle = query.trim();
  const searchField = useRef<HTMLInputElement>(null);
  const typed = useRef(new Set<() => boolean>()).current;
  /**
   * Commit what is typed, as leaving each field does; whether all of it is a
   * value. The last typed first: a row being added is whole or not by what its
   * field gives it.
   */
  const commitTyped = useCallback(
    () =>
      [...typed]
        .reverse()
        .map((commit) => commit())
        .every(Boolean),
    [typed],
  );
  /**
   * What is not saved is asked about before it is dropped: why it is not, and
   * where to `go` then; absent: the window closes.
   */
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
      transport.onShowSection((next) => {
        show(placeOf(next));
      }),
    [transport, show],
  );
  /**
   * The revision of the waiting change whose diff the person asked to see
   * whole.
   */
  const [pendingShown, setPendingShown] = useState<string>();
  const [opening, setOpening] = useState(false);
  const [copied, sayCopied] = useCopied<object>();
  // The socket is asked for, not typed into effect: `socketDraft` is the
  // request, the snapshot is what DevHub is actually on, and the sheet is the
  // only thing that closes the gap between them.
  const [socketDraft, setSocketDraft] = useState<string>();
  const [socketSheet, setSocketSheet] = useState<SocketPreflight>();

  const {
    alert: error,
    raise: raiseError,
    clear: clearAlert,
    dismiss: dismissAlert,
  } = useAlertLifetime<Refused>(refusalIdentity);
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

  const [unread, setUnread] = useState<Refused>();

  /**
   * A request this window made that was refused, and that nothing here answered
   * in place: a rejected call nobody awaited, a listener that threw. Its own
   * slot, beside the refusal: they are not alternatives, and either can stand
   * while the other does.
   */
  const {
    alert: appFailure,
    raise: drawAppFailure,
    dismiss: dismissAppFailure,
  } = useAlertLifetime<AppError>(
    useCallback((failure: AppError) => failure.code, []),
  );
  useEffect(() => subscribeToUnhandled(drawAppFailure), [drawAppFailure]);

  const generation = useRef(0);
  /**
   * The newest settings heard, and which reading of main's they are
   * (`SettingsRead`).
   */
  const held = useRef<SettingsSnapshotWire>(undefined);
  const reading = useRef(0);
  /** `made`, for what is decided between two drawings. */
  const waiting = useRef(made);
  const setWaiting = useCallback((next: readonly MadeHere[]) => {
    waiting.current = next;
    setMade(next);
  }, []);
  /** Sends what waits in `made`, where the file can be written. */
  const sendMade = useRef<() => void>(() => undefined);
  const sending = useRef(false);
  /**
   * What this window asked that is not answered: whether each was done. The
   * window stays for it.
   */
  const asks = useRef(new Set<Promise<boolean>>()).current;
  /** The row the person acts in (`RowChanges`); none: outside every row. */
  const actingRow = useRef<string>(undefined);

  /**
   * Take an answer only if it is still the one being waited for: the single
   * staleness rule this window has, since one enforced call site by call site
   * is one the next call site forgets.
   *
   * Resolves `undefined` when there is no answer to take, either because the
   * window moved on or because the request was refused; an answer is wrapped so
   * that a request answering with nothing (`Promise<void>`) is still
   * distinguishable from no answer at all.
   */
  const latest = useCallback(
    async <T,>(
      work: Promise<T>,
      {
        what,
        ofFile = false,
        refused = raiseError,
      }: Partial<Pick<Refused, "what" | "ofFile">> & {
        readonly refused?: (refused: Refused) => void;
      } = {},
    ): Promise<{ readonly value: T } | undefined> => {
      const mine = generation.current;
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
      }
    },
    [raiseError],
  );

  /**
   * The one rule for what an arriving snapshot changes: it is what DevHub is
   * on, and what is shown, but for what the person changed and main has not
   * taken yet (`made`), and what they are part-way through (a field's text,
   * `socketDraft`), which is theirs until it is given up.
   */
  const hear = useCallback(
    (read: SettingsRead) => {
      if (read.revision < reading.current) return;
      reading.current = read.revision;
      if (read.kind === "refused") {
        const refused = { failure: read.refusal, what: NOT_READ, ofFile: true };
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

  /** `one` among what the window waits for before it goes, until it is done. */
  const underWay = useCallback(
    (one: Promise<boolean>) => {
      asks.add(one);
      return one.finally(() => asks.delete(one));
    },
    [asks],
  );

  /** Something asked of main about the file, but for a change. */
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
      return underWay(mine);
    },
    [underWay, hear, latest],
  );

  // The family DevHub is on, not one half-typed in the field.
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
    void underWay(mine);
  };

  /** Whether `one`, sent, was done; one the file could not take waits on. */
  const sent = async (one: MadeHere): Promise<boolean> => {
    let refused: AppError | undefined;
    try {
      const answer = await transport.change(one.change);
      hear(answer);
      ({ refused } = answer);
    } catch (error) {
      refused = toAppError(error);
    }
    if (refused !== undefined && unwritable(held.current!)) return true;
    setWaiting(waiting.current.filter((other) => other !== one));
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

  const takeBack = () => {
    setWaiting([]);
  };

  const settingsShown = useRef(new Map<string, number>()).current;

  /** The defaults are the model's: the page says which keys. */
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

  const acceptPending = (revision: string) => {
    clearError();
    ask(transport.acceptPending(revision));
  };

  const recheck = () => {
    clearError();
    return ask(transport.recheck());
  };

  const askToChangeSocket = async () => {
    const requested = socketDraft?.trim();
    if (!requested) return;
    clearError();
    const answer = await latest(transport.socketPreflight(requested));
    if (answer) setSocketSheet(answer.value);
  };

  /**
   * Told to main at once, beside whatever else is under way: nothing here waits
   * for it.
   */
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
   * On the document rather than on the page's root element, because the window
   * opens with nothing focused: a handler hung on a `<main>` only ever sees
   * keys that started inside it, so it would miss the very first Escape.
   */
  useEffect(() => {
    const backOut = (event: KeyboardEvent) => {
      if (!isLeaving(event) || event.defaultPrevented) return;
      event.preventDefault();
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (typesText(active) || active instanceof HTMLSelectElement)
      ) {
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

  // However the window is closed, it goes once what was changed in it is saved,
  // text still being typed too; a change refused meanwhile keeps it, to say so,
  // and what cannot be saved is asked about. Main is told that it stays, which
  // a quit does not let it (`SETTINGS_CALLS.stays`).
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

  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !platformChord(event, "f")) return;
      event.preventDefault();
      searchField.current?.select();
    };
    document.addEventListener("keydown", find);
    return () => {
      document.removeEventListener("keydown", find);
    };
  }, []);

  // What stands first, and over it what comes and goes, so that none of that
  // moves the buttons of what stands.
  const diagnostic = snapshot?.diagnostic;
  const leftOut = snapshot?.leftOut ?? [];
  const pending = snapshot?.pending;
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
                  summary: `まだ${UNSAVED}があります。`,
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
                  // Beside a change that waits, or a file that does not read,
                  // that notice has the one Reload.
                  actions:
                    error.ofFile === true && !(snapshot && unwritable(snapshot))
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
            actions={retryActions(notRead, () => {
              setUnread(undefined);
              void latest(transport.recheck().then(hear), {
                what: NOT_READ,
                refused: setUnread,
              });
            })}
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
          client={transport}
          onRegister={(ref) => {
            clearError();
            void latest(transport.secrets.register(ref));
          }}
          onReadKeyAgain={() => {
            clearError();
            void latest(transport.secrets.readApiKeyAgain());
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
        <SecretsSection secrets={transport.secrets} />
      ) : null}
      {item === "Trust" ? <TrustSection trust={transport.trust} /> : null}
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
            setOpening(true);
            return latest(transport.openLogFolder(), {
              what: "ログのフォルダを開けませんでした。",
            }).finally(() => {
              setOpening(false);
            });
          }}
          onCopyDiagnostics={() => {
            clearError();
            return latest(transport.copyDiagnostics()).then((answer) => {
              if (answer) sayCopied({});
            });
          }}
          status={opening ? "開いています…" : copied ? COPIED_LABEL : undefined}
          underWay={made.flatMap(({ change: { kind }, change }) =>
            kind === "deleteLeftOut" || kind === "writeInForce"
              ? [(change as { readonly path: TomlPath }).path]
              : [],
          )}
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
        <SearchField
          ref={searchField}
          label="設定を検索"
          value={query}
          onChange={(next) => {
            leave(() => {
              setQuery(next);
              setPlace({ section });
            });
          }}
          onEnter={() => {
            document
              .querySelector<HTMLElement>(".settings-found .sf-found-label")
              ?.click();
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
