/**
 * Where the person talks to a GUI Agent.
 *
 * Return is a new line and ⌘Return sends, as in every field of a GUI Agent
 * where something is written to send (`messageKeys.ts`, which also keeps a
 * key an input method is still composing away from all of them). Esc and
 * Ctrl+C stop a running turn; they are handled by the surface, so they work
 * from anywhere in the pane, and the composer only keeps Esc for itself while
 * it has a completion list open.
 *
 * A line that starts with `/` offers the Agent's own commands. While the list
 * is open Return (or Tab) takes the highlighted one, as it does in any list;
 * ⌘Return still sends what is typed. One the Agent takes as a message is
 * completed into the text; one DevHub handles itself opens the toolbar's
 * picker for the setting it changes.
 *
 * The box holds the field and, under it, a toolbar: the session's settings on
 * the left, Stop (while a turn runs) and Send on the right. Under the box, what
 * the Agent has working in the background (`BackgroundTasks.tsx`) and how
 * full the context is (`ContextUsage.tsx`).
 *
 * On an empty composer ↑ and ↓ walk what the person has already said to this
 * Agent, which is read off its transcript — so the history is per Agent and
 * is never stored anywhere but the conversation itself.
 *
 * What was typed is not cleared until main has it. A send that fails is
 * handed to the page's root, and the text stays where it was, to be sent
 * again.
 *
 * A message sent while the Agent is busy — a turn running, still connecting,
 * the conversation being taken back — is held by DevHub and drawn at the end
 * of the transcript (`QueuedMessages`), where it can be changed, removed or
 * sent now; the rest are sent one per turn, as each turn ends.
 *
 * Rewinding to before a message puts its words back here, ahead of whatever
 * was being typed, and its images back among the attached.
 *
 * What is typed and not sent is the Agent's draft, which main keeps across a
 * restart of DevHub (`main/agent/conversation/drafts.ts`): the words in the
 * field, with the words of any waiting message being changed ahead of them.
 * It is reported a moment after typing pauses, at once when the composer
 * loses the keyboard, a send clears it, the pane goes away or the page is
 * unloaded, and it comes back here, ahead of anything already typed, when the
 * pane attaches. Only words: attached images are not kept, so they do not
 * come back.
 *
 * Images are attached by pasting them or dropping them on the box: each is a
 * thumbnail over the field with its own Remove, and goes with the next
 * message (which may be images alone). A file that is not an image a model
 * takes is refused at the page's root, naming it; nothing is dropped quietly.
 *
 * The microphone beside Send (or ⌘⇧M in the field) dictates: what is said is
 * transcribed on this Mac and put in at the caret, to be read and sent like
 * anything typed. See `dictation.ts`.
 */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  SENDABLE_IMAGE_TYPES,
  type ConversationState,
  type EntryId,
  type ImageRef,
  type PendingId,
  type PendingMessage,
  type SlashCommand,
  type Transcript,
  type UserEntry,
} from "../../model/conversation";
import { completed, completionQuery, completions } from "./commandCompletion";
import { goalArgsOf, goalRequestOf } from "../../model/goal";
import { ComposerFooter } from "./BackgroundTasks";
import { ContextUsage } from "./ContextUsage";
import {
  useConversationActions,
  type SettingName,
} from "./ConversationContext";
import { ImageView } from "./EntryParts";
import { SkillBackdrop } from "./skillTokens";
import { StopIcon } from "./icons";
import { MessageBox } from "./MessageBox";
import {
  type SendInFlight,
  canSendNow as takesHeldMessage,
} from "./QueuedMessages";
import { SettingPickers, type SettingPickerHandle } from "./SettingPickers";
import { mayTakeFocus } from "../window/keyboard";

/**
 * Why the composer takes no input right now, or `undefined` when it does:
 * only a conversation that takes no more input refuses it. While the Agent
 * cannot take a message yet, what is sent is held. The sentence is shown
 * where the placeholder would be.
 */
export function inputRefusal(state: ConversationState): string | undefined {
  return state.phase === "broken"
    ? BROKEN_REFUSALS[state.failure.code]
    : undefined;
}

/** What the empty composer says: why the Agent would hold a message now, if it would. */
export function composerPlaceholder(state: ConversationState): string {
  switch (state.phase) {
    case "connecting":
      return "接続中… 準備ができたら送信";
    case "ready":
      return state.turn === "rewinding"
        ? "巻き戻し中… 完了したら送信"
        : COMPOSER_PLACEHOLDER;
    case "broken":
      return BROKEN_REFUSALS[state.failure.code];
  }
}

const BROKEN_REFUSALS = {
  protocol_mismatch:
    "この会話はこれ以上入力を受け付けません: エージェントの出力を読み取れませんでした。",
  not_signed_in:
    "エージェントの CLI に再サインインして再起動するまで、この会話は入力を受け付けません。",
  refused:
    "この会話はこれ以上入力を受け付けません: エージェントの CLI が起動を拒否しました。",
} as const;

/** What Rewind says before it drops anything. */
export const REWIND_NOTE =
  "このメッセージの前まで巻き戻しますか？ このメッセージ以降は会話から消え、その文面は入力欄に戻ります。エージェントが変更したファイルは元に戻りません。";

/**
 * The images among `files`, read into their own bytes. A file of another
 * kind refuses the whole lot, naming it, so the person knows what was not
 * attached.
 */
export async function readImages(
  files: readonly File[],
): Promise<readonly ImageRef[]> {
  const refused = files.find(
    (file) => !(SENDABLE_IMAGE_TYPES as readonly string[]).includes(file.type),
  );
  if (refused !== undefined) {
    throw new Error(
      `${refused.name || "貼り付けたファイル"} は添付できません: エージェントが受け付ける画像は PNG、JPEG、GIF、WebP です。`,
    );
  }
  return Promise.all(
    files.map(
      (file) =>
        new Promise<ImageRef>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const url = reader.result as string;
            resolve({
              mediaType: file.type,
              source: { kind: "data", base64: url.slice(url.indexOf(",") + 1) },
              label: file.name || "image",
            });
          };
          reader.onerror = () =>
            reject(
              reader.error ??
                new Error(`${file.name || "画像"} を読み取れませんでした。`),
            );
          reader.readAsDataURL(file);
        }),
    ),
  );
}

/**
 * Thumbnails of attached images, each with its own Remove (the
 * Orchestrator's composers draw theirs with it too).
 */
export function Attachments({
  images,
  remove,
}: {
  readonly images: readonly ImageRef[];
  readonly remove: (image: ImageRef) => void;
}) {
  if (images.length === 0) return null;
  return (
    <ul className="conversation-attachments" aria-label="添付した画像">
      {images.map((image, index) => (
        <li key={index} className="conversation-attachment">
          <ImageView image={image} />
          <button
            type="button"
            className="mac-icon-button conversation-attachment-remove"
            data-size="small"
            aria-label={`${image.label} を削除`}
            title="削除"
            onClick={() => remove(image)}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Send what the composer holds, as Send does; undefined when there is
 * nothing to send (empty, a command typed out whole, input refused).
 */
export type ComposerSend = () => Promise<void> | undefined;

/** How long typing pauses before the draft is reported to main. */
export const DRAFT_PAUSE_MS = 400;

/**
 * Tell main the draft (`ConversationActions.saveDraft`): `DRAFT_PAUSE_MS`
 * after it last changed, or at once when `flush` is called, the composer goes
 * away or the page is unloaded. Nothing is reported until main's own copy is
 * `known`, so an empty composer drawn before the attachment answers cannot
 * wipe the draft it is about to be given; and nothing that main already has
 * is reported again. `flushNext` makes the next change go at once.
 */
function useDraftReport(
  words: string,
  known: string | undefined,
): { readonly flush: () => void; readonly flushNext: () => void } {
  const { saveDraft, reportFailure } = useConversationActions();
  const latest = useRef(words);
  latest.current = words;
  /** What main was last told, or `undefined` before its copy is known. */
  const told = useRef<string | undefined>(undefined);
  if (told.current === undefined && known !== undefined) told.current = known;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const soon = useRef(false);
  const flush = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    soon.current = false;
    const text = latest.current;
    if (told.current === undefined || text === told.current) return;
    told.current = text;
    void saveDraft(text).catch(reportFailure);
  }, [saveDraft, reportFailure]);
  useEffect(() => {
    if (soon.current) {
      flush();
      return;
    }
    if (told.current === undefined || words === told.current) return;
    timer.current = setTimeout(flush, DRAFT_PAUSE_MS);
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [words, flush]);
  useEffect(() => {
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [flush]);
  const flushNext = useCallback(() => {
    soon.current = true;
  }, []);
  return { flush, flushNext };
}

/** The draft: the words of the waiting messages being changed, oldest first, then the field's. */
function draftWords(
  pending: readonly PendingMessage[],
  edits: ReadonlyMap<PendingId, string>,
  text: string,
): string {
  return [...pending.map((message) => edits.get(message.id)), text]
    .filter((words): words is string => words !== undefined)
    .filter((words) => words.trim() !== "")
    .join("\n\n");
}

/**
 * The empty field's one word. What the keys do is said where it is asked
 * for — Send's tooltip, the empty transcript, the `/` list itself — and not
 * in every empty field.
 */
export const COMPOSER_PLACEHOLDER = "エージェントにメッセージ…";

/**
 * The commands a `/` offers, drawn as DevHub's other lists are (`mac-list`,
 * the Open Quickly rows): one line a row, the highlighted one in the accent.
 *
 * A row is always one line — the name whole, the argument hint, then as much
 * of the description as fits, cut with an ellipsis — so the list is a column
 * of equal rows the arrows walk evenly. What a cut description goes on to
 * say is under the list, for the highlighted row only, as the Open Quickly
 * sheet says more about the row one is on beside its list (`aside`) rather
 * than in the row.
 */
function CompletionList({
  commands,
  selected,
  choose,
}: {
  readonly commands: readonly SlashCommand[];
  readonly selected: number;
  readonly choose: (command: SlashCommand) => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selected, commands]);
  const current = commands[selected];
  return (
    <div className="conversation-completions mac mac-float">
      <ul
        ref={listRef}
        className="mac-list conversation-completion-list"
        role="listbox"
        aria-label={commands[0]?.trigger === "$" ? "スキル" : "コマンド"}
        id="conversation-completions"
      >
        {commands.map((command, index) => (
          <li
            key={`${command.trigger}${command.name}`}
            role="option"
            aria-selected={index === selected}
            data-current={index === selected ? "" : undefined}
            aria-describedby={
              index === selected ? "conversation-completion-detail" : undefined
            }
            className="mac-list-row conversation-completion"
            // Pressed before the textarea loses focus to the click.
            onMouseDown={(event) => {
              event.preventDefault();
              choose(command);
            }}
          >
            <span className="conversation-completion-name">
              {command.trigger}
              {command.name}
            </span>
            {command.argumentHint ? (
              <span className="conversation-completion-hint mac-caption">
                {command.argumentHint}
              </span>
            ) : null}
            <span className="conversation-completion-description mac-caption">
              {command.description}
            </span>
          </li>
        ))}
      </ul>
      {current?.description ? (
        <p
          className="conversation-completion-detail mac-caption"
          id="conversation-completion-detail"
        >
          {current.description}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The composer under the transcript. What it is given of the transcript is
 * only what it draws (`state`, `session`, `pending`, `backgroundTasks`,
 * `usage`), each the same object while it says the same, and the history
 * it recalls is read when it is recalled: handed the whole transcript, the
 * composer, its pickers and its footer were drawn again for every delta of
 * an answer, and each time read the history out of every entry.
 */
export const Composer = memo(function Composer({
  state,
  session,
  pending,
  backgroundTasks,
  usage,
  history: readHistory,
  inputRef,
  pickers,
  openSetting,
  restored,
  savedDraft,
  openTask,
  edits,
  draftFlush,
  composerSend,
  sending,
  onSend,
}: {
  readonly state: Transcript["state"];
  readonly session: Transcript["session"];
  readonly pending: Transcript["pending"];
  readonly backgroundTasks: Transcript["backgroundTasks"];
  readonly usage: Transcript["usage"];
  /** What the person said before, newest first (`inputHistory`), read now. */
  readonly history: () => readonly string[];
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly pickers: Readonly<
    Record<SettingName, RefObject<SettingPickerHandle | null>>
  >;
  /** Open the toolbar's picker for a setting a command changes. */
  readonly openSetting: (setting: SettingName) => void;
  /** The message a rewind took out of the conversation, whose words come back here. */
  readonly restored: UserEntry | undefined;
  /** The draft main kept for this Agent, once it has said (`ConversationSurface`). */
  readonly savedDraft: string | undefined;
  /** Open the call a background task was started by (`ComposerFooter`). */
  readonly openTask: (call: EntryId) => void;
  /**
   * The words of each waiting message open to be changed, at the end of the
   * transcript (`QueuedMessages`): part of the draft.
   */
  readonly edits: ReadonlyMap<PendingId, string>;
  /** Filled with what tells main the draft now, for the queued messages' editors. */
  readonly draftFlush: RefObject<() => void>;
  /**
   * Filled with what sends the composed words now (`ComposerSend`): the
   * end of direct talk sends them before the held instructions go.
   */
  readonly composerSend?: RefObject<ComposerSend>;
  /**
   * The send from here main has not answered (`SendInFlight`), shared with
   * the held messages' Send now: ⌘Return meanwhile is the same send.
   */
  readonly sending: SendInFlight;
  /**
   * A message is being sent from here: the transcript goes back to its end
   * to follow the reply (`followScroll.ts`), wherever it was scrolled to.
   */
  readonly onSend?: () => void;
}) {
  const {
    send,
    sendPendingNow,
    interrupt,
    reportFailure,
    openResume,
    openMcp,
    restart,
    goal,
    voice,
  } = useConversationActions();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<readonly ImageRef[]>([]);
  /** Which of the history the composer is showing, while it is showing one. */
  const [recalled, setRecalled] = useState<number | undefined>(undefined);
  const [selected, setSelected] = useState(0);
  /** The text whose completion list Esc closed; typing again reopens it. */
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const draft = useDraftReport(draftWords(pending, edits, text), savedDraft);
  /**
   * The words and images of the last send main took, until the field is
   * drawn changed: a second press in between (a slow frame under load) read
   * the field as it was and sent them twice, two held messages for one.
   */
  const sent = useRef<
    { readonly text: string; readonly images: readonly ImageRef[] } | undefined
  >(undefined);
  useLayoutEffect(() => {
    sent.current = undefined;
  }, [text, attachments]);
  useLayoutEffect(() => {
    draftFlush.current = draft.flush;
  }, [draftFlush, draft.flush]);

  const refusal = inputRefusal(state);
  const running = state.phase === "ready" && state.turn === "running";
  // The CLI can take a message now (a running turn takes it in), and a
  // setting: it is up, and not being started again.
  const canSendNow = takesHeldMessage(state);
  const [place, setPlace] = useState({ text, caret: text.length });
  const [composing, setComposing] = useState(false);
  // The caret as the field last reported it, for this very text; text set from
  // outside (history, a restored draft) has its caret at the end.
  const caret =
    place.text === text ? Math.min(place.caret, text.length) : text.length;
  const query = completionQuery(text, caret);
  const offered =
    query === undefined || dismissed === text || composing
      ? []
      : completions(session.commands, query);
  const highlighted = Math.min(selected, offered.length - 1);

  const edit = (next: string) => {
    setText(next);
    setRecalled(undefined);
    setSelected(0);
  };

  // Words that come back — a rewound message's, or the draft main kept —
  // come back ahead of what was being typed, with the caret at their end.
  const bringBack = (words: string, images: readonly ImageRef[]) => {
    setText((current) => (current === "" ? words : `${words}\n\n${current}`));
    setAttachments((current) => [...images, ...current]);
    setRecalled(undefined);
    const input = inputRef.current;
    if (input) {
      // Words coming back are no reason to take the keys from another
      // region (`mayTakeFocus`).
      if (mayTakeFocus(input)) input.focus();
      input.setSelectionRange(words.length, words.length);
    }
  };
  const restoredId = restored?.id;
  useLayoutEffect(() => {
    if (restored === undefined) return;
    bringBack(
      restored.text,
      restored.images.filter((image) => image.source.kind === "data"),
    );
    // Only a new rewind fills the composer, not a new render of the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoredId]);
  // The kept draft, once, when main says what it is.
  useLayoutEffect(() => {
    if (savedDraft === undefined || savedDraft === "") return;
    bringBack(savedDraft, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedDraft]);
  // A command DevHub answers itself, typed out whole, is that command
  // chosen, not words for the Agent (`/resume`, `/model`).
  const answered = session.commands.find(
    (command) =>
      command.route !== "message" &&
      command.route !== "goal" &&
      text.trim() === `${command.trigger}${command.name}`,
  );
  /**
   * The words after `/goal` when the composed line is the Agent's goal
   * command: asked of the CLI as a goal request, at once, not sent as words.
   */
  const goalArgs =
    session.goals !== undefined &&
    session.commands.some((command) => command.route === "goal")
      ? goalArgsOf(text)
      : undefined;
  /**
   * Send what is composed, as Send does: undefined when there is nothing to
   * send (empty, a command typed out whole, or input refused); the send
   * already on its way while one is.
   */
  const sendComposed = (): Promise<void> | undefined => {
    const already = sending.current();
    if (already !== undefined) return already;
    const line = text;
    const images = attachments;
    if (
      answered !== undefined ||
      (line.trim() === "" && images.length === 0) ||
      refusal !== undefined ||
      (sent.current?.text === line && sent.current.images === images)
    )
      return undefined;
    if (goalArgs !== undefined) {
      const read =
        images.length > 0
          ? { refused: "目標には画像を付けられません。" }
          : goalRequestOf(goalArgs, session.goals!);
      if (read.refused !== undefined)
        return Promise.reject(new Error(read.refused));
      return sending.track(
        goal(read.request).then(() => {
          sent.current = { text: line, images };
          draft.flushNext();
          setText((current) => (current === line ? "" : current));
          setRecalled(undefined);
        }),
      );
    }
    onSend?.();
    return sending.track(
      send(line, images).then(() => {
        // Main has these words now. Until the cleared field is drawn, a key
        // handled meanwhile still reads them in it: they are not sent again.
        // Marked before the send stops being in flight, which `track`
        // does only once this has run.
        sent.current = { text: line, images };
        // Only what was sent is cleared: anything typed or attached since stays.
        // Main is told at once, so a restart right after cannot bring it back.
        draft.flushNext();
        setText((current) => (current === line ? "" : current));
        setAttachments((current) =>
          current.filter((image) => !images.includes(image)),
        );
        setRecalled(undefined);
      }),
    );
  };
  useLayoutEffect(() => {
    if (composerSend !== undefined) composerSend.current = sendComposed;
  });
  const submit = () => {
    if (sending.current() !== undefined) return;
    if (answered !== undefined) {
      choose(answered);
      return;
    }
    const sent = sendComposed();
    if (sent !== undefined) {
      void sent.catch(reportFailure);
      return;
    }
    // ⌘Return on an empty field, with messages waiting, is Send now for the
    // oldest of them that is not open for change.
    const held =
      text.trim() === "" && attachments.length === 0 && canSendNow
        ? pending.find((message) => !edits.has(message.id))
        : undefined;
    if (held !== undefined) {
      onSend?.();
      void sending.track(sendPendingNow(held.id)).catch(reportFailure);
    }
  };

  const attach = (files: readonly File[]) => {
    if (files.length === 0 || refusal !== undefined) return;
    void readImages(files).then(
      (images) => setAttachments((current) => [...current, ...images]),
      reportFailure,
    );
  };

  const choose = (command: SlashCommand) => {
    // A command that takes words (`/goal …`) is completed into the field.
    if (command.route === "message" || command.route === "goal") {
      // Only an offered completion is chosen, and one is offered only while a
      // name is being typed.
      if (query === undefined)
        throw new Error(`${command.name} was chosen with no name being typed`);
      const next = completed(text, query, command);
      edit(next.text);
      setPlace({ text: next.text, caret: next.caret });
      const input = inputRef.current;
      if (input)
        requestAnimationFrame(() => {
          input.focus();
          input.setSelectionRange(next.caret, next.caret);
        });
      return;
    }
    edit("");
    if (command.route === "resume") openResume();
    else if (command.route === "mcp") openMcp();
    else if (command.route === "restart") void restart().catch(reportFailure);
    else openSetting(command.route);
  };

  const recall = (step: 1 | -1): boolean => {
    const history = readHistory();
    const browsing =
      text === "" || (recalled !== undefined && text === history[recalled]);
    if (!browsing) return false;
    const next = (recalled ?? -1) + step;
    if (next < 0) {
      setText("");
      setRecalled(undefined);
      return recalled !== undefined;
    }
    if (next >= history.length) return false;
    setText(history[next]!);
    setRecalled(next);
    return true;
  };

  const ownKeys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const plain =
      !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
    if (offered.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setSelected((highlighted + step + offered.length) % offered.length);
        return;
      }
      if ((event.key === "Tab" || event.key === "Enter") && plain) {
        event.preventDefault();
        choose(offered[highlighted]!);
        return;
      }
      if (event.key === "Escape") {
        // The list closes; the turn is not interrupted by the same key.
        event.preventDefault();
        event.stopPropagation();
        setDismissed(text);
        return;
      }
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain) {
      if (recall(event.key === "ArrowUp" ? 1 : -1)) event.preventDefault();
    }
  };

  return (
    <div className="conversation-composer" onBlur={draft.flush}>
      {offered.length > 0 ? (
        <CompletionList
          commands={offered}
          selected={highlighted}
          choose={choose}
        />
      ) : null}
      <MessageBox
        field={inputRef}
        text={text}
        setText={(value) => {
          if (typeof value === "string") edit(value);
          else setText(value);
        }}
        onWords={() => {
          setRecalled(undefined);
        }}
        images={attachments}
        attach={attach}
        remove={(image) => {
          setAttachments((current) => current.filter((each) => each !== image));
        }}
        label="エージェントへのメッセージ"
        placeholder={composerPlaceholder(state)}
        refused={refusal !== undefined}
        sendLabel="送信"
        canSend={text.trim() !== "" || attachments.length > 0}
        onSend={submit}
        onKey={ownKeys}
        voice={voice}
        reportFailure={reportFailure}
        backdrop={<SkillBackdrop text={text} input={inputRef} />}
        fieldProps={{
          "data-focus-home": "",
          "aria-controls":
            offered.length > 0 ? "conversation-completions" : undefined,
          "aria-expanded": offered.length > 0,
          onChange: (field) => {
            setPlace({ text: field.value, caret: field.selectionStart });
          },
          onSelect: (event) => {
            const field = event.currentTarget;
            setPlace({ text: field.value, caret: field.selectionStart });
          },
        }}
        onComposing={setComposing}
        lead={
          <SettingPickers
            session={session}
            disabled={!canSendNow}
            pickers={pickers}
          />
        }
        beforeSend={
          running ? (
            <button
              type="button"
              className="mac-icon-button conversation-stop"
              aria-label="停止"
              title="ターンを停止 (⎋ または ⌃C)"
              onClick={() => {
                void interrupt().catch(reportFailure);
              }}
            >
              <StopIcon />
            </button>
          ) : null
        }
      />
      <ComposerFooter
        tasks={backgroundTasks}
        openTask={openTask}
        readout={<ContextUsage usage={usage} />}
      />
    </div>
  );
});
