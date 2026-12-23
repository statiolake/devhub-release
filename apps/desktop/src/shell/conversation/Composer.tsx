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
 * Sending empties the field in the frame of the key, and the message is in the
 * conversation in that same frame (`ConversationActions.send`): nothing typed
 * or attached after it is touched by it, and what becomes of it is said there.
 * No words are lost on the way: until DevHub holds the message on disk, they
 * are part of the draft main keeps. Only when it could not be held do they
 * come back here, ahead of what has been typed since, with the reason at the
 * page's root. A goal is no message (`model/goal.ts`): its line leaves the
 * field the same way, stays in the draft until the CLI has it, and comes back
 * if the CLI could not be asked.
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
 * restart of DevHub (`main/drafts/drafts.ts`): the words in the
 * field, with the words of any waiting message being changed ahead of them.
 * It is reported a moment after typing pauses, at once when the composer
 * loses the keyboard, a send empties it, the pane goes away or the page is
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

import { displayKeys } from "../../model/keyNotation";
import {
  turnOf,
  isUp,
  isGoing,
  goesNow,
  routeTakesWords,
} from "../../model/conversation";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  isSentImage,
  type EntryId,
  type ImageRef,
  type PendingId,
  type PendingMessage,
  type SettingName,
  type SlashCommand,
  type Transcript,
} from "../../model/conversation";
import { completed, completionQuery, completions } from "./commandCompletion";
import { cameBack, draftOf, type DraftPicture } from "../../model/draft";
import { composerCommands, composerLineOf } from "../../model/composerLine";
import { ComposerFooter, type BackgroundRow } from "./BackgroundTasks";
import { ContextUsage } from "./ContextUsage";
import {
  useConversationActions,
  useRequestHandover,
} from "./ConversationContext";
import { SkillBackdrop } from "./skillTokens";
import { StopIcon } from "./icons";
import { MessageBox } from "./MessageBox";
import { BusyGlyph } from "../components/BusyGlyph";
import { OptionList, optionKey } from "../components/OptionList";
import { walks } from "../components/ListRow";
import { SettingPickers } from "./SettingPickers";
import { type SettingPickerHandle } from "./SettingPicker";
import { homeShown, mayTakeFocus } from "../window/keyboard";
import { Lingers, useWaitSaid } from "../motion";
import { picturesOver, useDraftPictures } from "../draftPictures";
import { useDraftReport } from "../draftReport";
import { Refusal } from "../../model/refusal";
import {
  COMPOSER_PLACEHOLDER,
  composerPlaceholder,
  composerRefusal,
} from "./composerWords";
import { readImages } from "./attachedImages";

/** Words that come back to the composer, once each by its `id`. */
export interface CameBack {
  readonly id: string;
  readonly text: string;
  readonly images: readonly ImageRef[];
  /** Those main has with the draft already. */
  readonly pictures?: readonly DraftPicture[];
}

/**
 * Send what the composer holds, as Send does, settled as the send is; with
 * nothing to send (empty, a command typed out whole, input refused), what was
 * sent from it last while that is not settled, else undefined.
 */
export type ComposerSend = () => Promise<void> | undefined;

/** What the page's fields hold: the waiting messages being changed, oldest first, the goals being asked for, then the field. */
function draftWords(
  pending: readonly PendingMessage[],
  edits: ReadonlyMap<PendingId, string>,
  goals: readonly { readonly line: string }[],
  text: string,
): string {
  return draftOf([
    ...pending.map((message) => edits.get(message.id) ?? ""),
    ...goals.map((goal) => goal.line),
    text,
  ]);
}

/** The composer's list of commands or skills (`OptionList`). */
const COMPLETIONS = "conversation-completions";

/**
 * The composer under the transcript. What it is given of the transcript is
 * only what it draws (`state`, `session`, `pending`, `asked`,
 * `background`, `usage`), each the same object while it says the same,
 * and the history it recalls is read when it is recalled: handed the whole
 * transcript, the composer, its pickers and its footer were drawn again for
 * every delta of an answer, and each time read the history out of every
 * entry.
 */
export const Composer = memo(function Composer({
  state,
  session,
  pending,
  asked,
  askSession,
  notDone,
  background,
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
  writing,
  composerSend,
  composerSay,
  composerInsert,
  aside,
  launchFailed = false,
  onSend,
}: {
  readonly state: Transcript["state"];
  /** Its Agent's launch failed (`NotStarted`). */
  readonly launchFailed?: boolean;
  readonly session: Transcript["session"];
  readonly pending: Transcript["pending"];
  readonly asked: Transcript["asked"];
  /** What was asked of the session with a control here: one that could not be asked comes back as `notDone`. */
  readonly askSession: (asking: Promise<void>) => void;
  /** Why the session was not asked what was asked last (`ConversationSurface`), in DevHub's words. */
  readonly notDone: string | undefined;
  /** What works in the background, for the footer (`ComposerFooter`). */
  readonly background: readonly BackgroundRow[];
  readonly usage: Transcript["usage"];
  /** What the person said before, newest first (`inputHistory`), read now. */
  readonly history: () => readonly string[];
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly pickers: Readonly<
    Record<SettingName, RefObject<SettingPickerHandle | null>>
  >;
  /** Open the toolbar's picker for a setting a command changes. */
  readonly openSetting: (setting: SettingName) => void;
  /**
   * What comes back here once: the message a rewind took out of the
   * conversation, or the words left unsent in the one gone on with.
   */
  readonly restored: CameBack | undefined;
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
  /** Filled with whether anything is being written here now, pictures and waiting messages open to be changed included. */
  readonly writing: RefObject<() => boolean>;
  /**
   * Filled with what sends the composed words now (`ComposerSend`): the
   * end of direct talk sends them before the held instructions go.
   */
  readonly composerSend?: RefObject<ComposerSend>;
  /** Filled with what sends a line of its own; what is in the field stays. */
  readonly composerSay: RefObject<(line: string) => void>;
  /** Filled with what puts words in the field where the caret is, unsent. */
  readonly composerInsert: RefObject<(words: string) => void>;
  /** Ask a question on the side and show its pane; with none, only show it. */
  readonly aside: (question: string | undefined) => Promise<void>;
  /**
   * A message is being sent from here: the transcript goes back to its end
   * to follow the reply (`followScroll.ts`), wherever it was scrolled to.
   */
  readonly onSend?: () => void;
}) {
  const {
    send,
    draftKey,
    saveDraft,
    beginDraft,
    draftPictures,
    onDraftElsewhere,
    sendPendingNow,
    interrupt,
    reportFailure,
    openResume,
    openMcp,
    restart,
    goal,
    loop,
    voice,
  } = useConversationActions();
  const [text, setText] = useState("");
  const [composing, setComposing] = useState(false);
  const attached = useDraftPictures(draftPictures, () => [], reportFailure);
  const attachments = attached.images;
  /** Which of the history the composer is showing, while it is showing one. */
  const [recalled, setRecalled] = useState<number | undefined>(undefined);
  const [selected, setSelected] = useState(0);
  /** The text whose completion list Esc closed; typing again reopens it. */
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  /** The lines of DevHub's own (`composerLineOf`) asked for and not taken yet. */
  const [linesGoing, setLinesGoing] = useState<readonly { line: string }[]>([]);
  const draft = useDraftReport(
    draftKey(),
    draftWords(pending, edits, linesGoing, text),
    savedDraft,
    saveDraft,
    reportFailure,
    {
      heard: onDraftElsewhere,
      // What waits to be sent and is being changed is in the draft too, and
      // which words are whose cannot be told from it.
      take: (words) => {
        if (composing || draftWords(pending, edits, linesGoing, "") !== "")
          return false;
        edit(words);
        return true;
      },
    },
    { begin: beginDraft, bring: (kept) => bringBack(kept, []) },
  );
  /** What was sent from here last, until it is answered. */
  const asking = useRef<Promise<void> | undefined>(undefined);
  useLayoutEffect(() => {
    draftFlush.current = draft.flush;
  }, [draftFlush, draft.flush]);
  useLayoutEffect(() => {
    writing.current = () =>
      attachments.length > 0 ||
      draftWords(pending, edits, linesGoing, text) !== "";
  });

  // What is written here ends a card's having its keys (`cardHold.ts`), who
  // or whatever wrote it, from the first key an input method takes.
  const handover = useRequestHandover();
  const pictured = attachments.length > 0;
  const written = useRef(false);
  useLayoutEffect(() => {
    if (written.current) handover.release();
    written.current = true;
  }, [handover, text, composing, pictured]);

  const refusal = composerRefusal(state);
  // A field that takes input again is its pane's home again, the keys on the
  // bare pane until then; one that takes none any more leaves them to it
  // (`window/keyboard.ts`).
  const takesInput = refusal === undefined;
  useEffect(() => {
    if (inputRef.current !== null) homeShown(inputRef.current);
  }, [takesInput, inputRef]);
  // The CLI is on its way: a wait, which no press began.
  const connecting = state.phase === "connecting";
  const connectingSaid = useWaitSaid(connecting);
  const running = turnOf(state) === "running";
  const stopping = asked.some((each) => each.control === "stop");
  // The CLI can take a message now (a running turn takes it in), and a
  // setting: it is up, and not being started again.
  const up = isUp(state);
  const [place, setPlace] = useState({ text, caret: text.length });
  // The caret as the field last reported it, for this very text; text set from
  // outside (history, a restored draft) has its caret at the end.
  const caret =
    place.text === text ? Math.min(place.caret, text.length) : text.length;
  const query = completionQuery(text, caret);
  const offered =
    query === undefined || dismissed === text || composing
      ? []
      : completions(composerCommands(session.commands), query);
  const highlighted = Math.min(selected, offered.length - 1);

  const edit = (next: string) => {
    setText(next);
    setRecalled(undefined);
    setSelected(0);
  };

  /** The selection to have once words that came back are drawn. */
  const selectionAfter = useRef<readonly [number, number] | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    if (selectionAfter.current === undefined) return;
    inputRef.current?.setSelectionRange(...selectionAfter.current);
    selectionAfter.current = undefined;
  }, [inputRef, text]);
  // Words that come back — a rewound message's, the draft main kept, a
  // message that could not be held — come back ahead of what was being typed.
  // The caret stays where it was in that; with nothing typed it is at their end.
  const bringBack = (words: string, pictures: readonly DraftPicture[]) => {
    attached.bring(pictures);
    setRecalled(undefined);
    const input = inputRef.current;
    if (words !== "") {
      setText((current) => cameBack(words, current, 0).text);
      const typed = input?.value ?? "";
      const at = (caret: number) => cameBack(words, typed, caret).caret;
      selectionAfter.current =
        input && typed.trim() !== "" && document.activeElement === input
          ? [at(input.selectionStart), at(input.selectionEnd)]
          : [words.length, words.length];
    }
    // Words coming back are no reason to take the keys from another
    // region (`mayTakeFocus`).
    if (input && mayTakeFocus(input)) input.focus();
  };
  useLayoutEffect(() => {
    composerInsert.current = (words) => {
      const input = inputRef.current;
      const from = input?.selectionStart ?? text.length;
      const before = text.slice(0, from).replace(/\s+$/u, "");
      const after = text
        .slice(input?.selectionEnd ?? from)
        .replace(/^\s+/u, "");
      const head = `${before === "" ? "" : `${before}\n\n`}${words}\n\n`;
      edit(`${head}${after}`);
      selectionAfter.current = [head.length, head.length];
      input?.focus();
    };
  });
  const restoredId = restored?.id;
  useLayoutEffect(() => {
    if (restored === undefined) return;
    bringBack(restored.text, restored.pictures ?? []);
    attached.add(restored.images.filter(isSentImage), true);
    // Only a new rewind fills the composer, not a new render of the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoredId]);
  // Its pictures, once: asked for as the field is drawn.
  useEffect(() => {
    let live = true;
    draftPictures.get().then((pictures) => {
      if (live) attached.bring(pictures);
    }, reportFailure);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A command DevHub answers itself, typed out whole, is that command
  // chosen, not words for the Agent (`/resume`, `/model`).
  const answered = session.commands.find(
    (command) =>
      // A side question is nothing without its words.
      (!routeTakesWords(command.route) || command.route === "aside") &&
      text.trim() === `${command.trigger}${command.name}`,
  );
  /**
   * Send what is composed, as Send does: undefined when there is nothing to
   * send (empty, a command typed out whole, or input refused). The field is
   * the person's again at once, and only what could not be sent comes back.
   */
  const sendComposed = (): Promise<void> | undefined => {
    const line = text;
    const pictures = attached.pictures;
    const images = attachments;
    if (
      answered !== undefined ||
      (line.trim() === "" && images.length === 0) ||
      refusal !== undefined
    )
      return undefined;
    let asked: Promise<void>;
    const own = composerLineOf(line, session, images.length > 0);
    // Not asked for: the line stays, to be put right.
    if (own?.kind === "refused") return Promise.reject(new Refusal(own.reason));
    if (own !== undefined) {
      const going = { line };
      setLinesGoing((current) => [...current, going]);
      asked = (
        own.kind === "goal"
          ? goal(own.request, "typed")
          : own.kind === "loop"
            ? loop(own.request)
            : aside(own.question)
      ).finally(() =>
        setLinesGoing((current) => current.filter((each) => each !== going)),
      );
    } else {
      onSend?.();
      asked = send(
        line,
        images,
        draft.left(draftWords(pending, edits, linesGoing, "")),
      );
    }
    // Main is told what the field holds now, at once: it keeps the words of
    // the message itself (`Drafts`), and this page may go away.
    draft.flushNext();
    setText("");
    // A message takes them along (`Drafts.sending`): main is told of none.
    attached.change(() => []);
    setRecalled(undefined);
    const sent = asked
      .then(() => picturesOver(pictures))
      .catch((error: unknown) => {
        bringBack(line, pictures);
        throw error;
      })
      .finally(() => {
        if (asking.current === sent) asking.current = undefined;
      });
    asking.current = sent;
    return sent;
  };
  useLayoutEffect(() => {
    if (composerSend !== undefined)
      composerSend.current = () => sendComposed() ?? asking.current;
    composerSay.current = (line) => {
      onSend?.();
      void send(
        line,
        [],
        draft.left(draftWords(pending, edits, linesGoing, text)),
      ).catch(reportFailure);
    };
  });
  const submit = () => {
    if (answered !== undefined) {
      choose(answered);
      return;
    }
    const sent = sendComposed();
    if (sent !== undefined) {
      void sent.catch(reportFailure);
      return;
    }
    // Pressed again on the field a send has just emptied: still that send.
    if (asking.current !== undefined) return;
    // ⌘Return on an empty field, with messages of the person's waiting, is
    // Send now for the oldest of them that is not on its way and not open for
    // change.
    const held =
      text.trim() === "" && attachments.length === 0
        ? pending.find(
            (message) =>
              message.devhub === undefined &&
              !isGoing(message) &&
              goesNow(message, state) &&
              !edits.has(message.id),
          )
        : undefined;
    if (held !== undefined) {
      onSend?.();
      void sendPendingNow(held.id).catch(reportFailure);
    }
  };

  const attach = (files: readonly File[]) => {
    if (files.length === 0 || refusal !== undefined) return;
    void readImages(files).then(
      (images) => attached.add(images),
      reportFailure,
    );
  };

  const choose = (command: SlashCommand) => {
    // A command that takes words (`/goal …`) is completed into the field.
    if (routeTakesWords(command.route)) {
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
    const key = optionKey(event, highlighted, offered.length);
    if (key !== undefined) {
      event.preventDefault();
      if (key.kind === "move") setSelected(key.to);
      else choose(offered[highlighted]!);
      return;
    }
    if (offered.length > 0 && event.key === "Escape") {
      // The list closes; the turn is not interrupted by the same key.
      event.preventDefault();
      event.stopPropagation();
      setDismissed(text);
      return;
    }
    const plain =
      !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain) {
      if (recall(event.key === "ArrowUp" ? 1 : -1)) event.preventDefault();
    }
  };

  return (
    <div className="conversation-composer" onBlur={draft.flush}>
      <Lingers>
        {offered.length > 0 ? (
          <div className="conversation-completions mac mac-float">
            <OptionList
              id={COMPLETIONS}
              label={offered[0]!.trigger === "$" ? "スキル" : "コマンド"}
              options={offered.map((command) => ({
                id: `${command.trigger}${command.name}`,
                name: `${command.trigger}${command.name}`,
                hint: command.argumentHint,
                description: command.description,
              }))}
              highlighted={highlighted}
              onChoose={(index) => {
                choose(offered[index]!);
              }}
            />
          </div>
        ) : null}
      </Lingers>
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
        pictures={{
          images: attachments,
          notKept: attached.notKept,
          attach,
          remove: attached.remove,
        }}
        label="エージェントへのメッセージ"
        placeholder={
          connecting && !connectingSaid && !launchFailed
            ? COMPOSER_PLACEHOLDER
            : composerPlaceholder(state, launchFailed)
        }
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
          ...walks(offered.length > 0 ? COMPLETIONS : undefined, highlighted),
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
            disabled={!up}
            pickers={pickers}
            asked={asked}
            askSession={askSession}
          />
        }
        firstAction={
          <button
            type="button"
            className="mac-icon-button conversation-stop"
            aria-label="停止"
            data-idle={running ? undefined : ""}
            aria-hidden={running ? undefined : true}
            disabled={!running}
            title={`ターンを停止（${displayKeys("⎋")} または ${displayKeys("⌃C")}）`}
            aria-busy={stopping || undefined}
            data-busy={stopping ? "" : undefined}
            onClick={() => askSession(interrupt())}
          >
            <BusyGlyph>
              <StopIcon />
            </BusyGlyph>
          </button>
        }
      />
      {notDone === undefined ? null : (
        <p
          className="mac-caption picker-note-failure conversation-not-done"
          role="alert"
        >
          {notDone}
        </p>
      )}
      <ComposerFooter
        rows={background}
        openTask={openTask}
        readout={<ContextUsage usage={usage} />}
      />
    </div>
  );
});
