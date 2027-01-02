/**
 * Where the person talks to a GUI Agent (`docs/agent-gui.md`, "Messages that
 * wait, and sending one into a turn" and "Keys"; the draft: `docs/drafts.md`).
 *
 * Esc and Ctrl+C are the surface's, but for the Esc that closes an open
 * completion list.
 *
 * On an empty composer ↑ and ↓ walk what the person has already said to this
 * Agent, which is read off its transcript: the history is stored nowhere else.
 *
 * A goal is no message (`model/goal.ts`): its line leaves the field as one
 * does, stays in the draft until the CLI has it, and comes back if the CLI
 * could not be asked.
 *
 * A file attached that is not an image a model takes is refused at the page's
 * root, naming it.
 */

import { IconButton } from "../components/IconButton";
import { goOnAt } from "../fieldCaret";
import { whileAsked } from "../useReading";
import { busyMarks } from "../components/busyMarks";
import { arrowBy, isAlone } from "../../model/keyPress";
import { displayKeys } from "../../model/keyNotation";
import {
  recallLine,
  type RecalledLine,
  stillRecalled,
} from "../../model/lineHistory";
import {
  turnOf,
  isUp,
  isGoing,
  goesNow,
  routeTakesWords,
  commandWord,
  isSentImage,
  type EntryId,
  type ImageRef,
  type PendingId,
  type PendingMessage,
  type SettingName,
  type SlashCommand,
  type Transcript,
} from "../../model/conversation";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { completed, completionQuery, completions } from "./commandCompletion";
import {
  cameBack,
  draftOf,
  type DraftPicture,
  saysNothing,
} from "../../model/draft";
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
import { OptionList, useOffers } from "../components/OptionList";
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

/**
 * the waiting messages being changed, oldest first, the goals being asked for,
 * then the field.
 */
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

const COMPLETIONS = "conversation-completions";

export interface ComposerProps {
  readonly state: Transcript["state"];
  readonly launchFailed?: boolean;
  readonly session: Transcript["session"];
  readonly pending: Transcript["pending"];
  readonly asked: Transcript["asked"];
  readonly askSession: (asking: Promise<void>) => void;
  /** Why the session was not asked what was asked last, in DevHub's words. */
  readonly notDone: string | undefined;
  readonly background: readonly BackgroundRow[];
  readonly usage: Transcript["usage"];
  readonly history: () => readonly string[];
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  readonly pickers: Readonly<
    Record<SettingName, RefObject<SettingPickerHandle | null>>
  >;
  readonly openSetting: (setting: SettingName) => void;
  readonly restored: CameBack | undefined;
  readonly savedDraft: string | undefined;
  readonly openTask: (callId: EntryId) => void;
  readonly edits: ReadonlyMap<PendingId, string>;
  /** Filled with what tells main the draft now, for the queued messages' editors. */
  readonly draftFlush: RefObject<() => void>;
  /** Filled with whether anything is being written here now, pictures and waiting messages open to be changed included. */
  readonly writing: RefObject<() => boolean>;
  readonly composerSend?: RefObject<ComposerSend>;
  /** Filled with what sends a line of its own; what is in the field stays. */
  readonly composerSay: RefObject<(line: string) => void>;
  /** Filled with what puts words in the field where the caret is, unsent. */
  readonly composerInsert: RefObject<(words: string) => void>;
  /** Say it in the side conversation and show its pane; with none, only show it. */
  readonly aside: (question: string | undefined) => Promise<void>;
  readonly onSend?: () => void;
}

/**
 * What it is given of the transcript is only what it draws (`state`, `session`,
 * `pending`, `asked`, `background`, `usage`), each the same object while it
 * says the same, and the history it recalls is read when it is recalled: handed
 * the whole transcript, the composer, its pickers and its footer were drawn
 * again for every delta of an answer, and each time read the history out of
 * every entry.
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
}: ComposerProps) {
  const {
    send,
    draft: draftPlace,
    draftPictures,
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
  const [recalled, setRecalled] = useState<RecalledLine | undefined>(undefined);
  /** The lines of DevHub's own (`composerLineOf`) asked for and not taken yet. */
  const [linesGoing, setLinesGoing] = useState<readonly { line: string }[]>([]);
  const keptAt = useMemo(() => draftPlace(), [draftPlace]);
  const draft = useDraftReport(
    keptAt.of,
    draftWords(pending, edits, linesGoing, text),
    savedDraft,
    keptAt.save,
    reportFailure,
    {
      heard: keptAt.heard,
      // What waits to be sent and is being changed is in the draft too, and
      // which words are whose cannot be told from it.
      take: (words) => {
        if (composing || draftWords(pending, edits, linesGoing, "") !== "")
          return false;
        edit(words);
        return true;
      },
    },
    { begin: keptAt.begin, bring: (kept) => bringBack(kept, []) },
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
  const connecting = state.kind === "connecting";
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
  const {
    offered,
    highlighted,
    onKey: offersKey,
  } = useOffers({
    text,
    offers:
      query === undefined
        ? []
        : completions(composerCommands(session.commands), query),
    composing,
    take: (command) => choose(command),
  });

  const edit = (next: string) => {
    setText(next);
    setRecalled(undefined);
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
  // The caret stays where it was in what was being typed; with nothing typed it
  // is at the words' end.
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
    if (input && mayTakeFocus(input)) input.focus();
  };
  useLayoutEffect(() => {
    composerInsert.current = (words) => {
      const input = inputRef.current;
      const from = input?.selectionStart ?? text.length;
      const before = text.slice(0, from).trimEnd();
      const after = text.slice(input?.selectionEnd ?? from).trimStart();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new rewind fills the composer, not a new render of the same one
  }, [restoredId]);
  useEffect(
    () =>
      whileAsked(
        draftPictures.get(),
        (pictures) => {
          attached.bring(pictures);
        },
        { say: reportFailure },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  /** What the line asks of DevHub; undefined: words for the Agent. */
  const own = composerLineOf(text, session, attachments.length > 0);
  /**
   * The field is the person's again at once, and only what could not be sent
   * comes back.
   */
  const sendComposed = (): Promise<void> | undefined => {
    const line = text;
    const pictures = attached.pictures;
    const images = attachments;
    if (
      own?.kind === "command" ||
      saysNothing(line, images) ||
      refusal !== undefined
    )
      return undefined;
    let asked: Promise<void>;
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
    // At once: this page may go away.
    draft.flushNext();
    setText("");
    // A message takes them along: main is told of none.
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
    if (own?.kind === "command") {
      choose(own.command);
      return;
    }
    const sent = sendComposed();
    if (sent !== undefined) {
      void sent.catch(reportFailure);
      return;
    }
    // Pressed again on the field a send has just emptied: still that send.
    if (asking.current !== undefined) return;
    // `docs/agent-gui.md`, "Messages that wait, and sending one into a turn":
    // Send now for the oldest.
    const held = saysNothing(text, attachments)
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
      const next = completed(text, query, commandWord(command));
      edit(next.text);
      setPlace({ text: next.text, caret: next.caret });
      goOnAt(inputRef.current, next.caret);
      return;
    }
    edit("");
    if (command.route === "resume") openResume();
    else if (command.route === "mcp") openMcp();
    else if (command.route === "restart") void restart().catch(reportFailure);
    else openSetting(command.route);
  };

  // Words of the person's own have several lines for the arrows to go through:
  // the history is gone through from an empty field alone.
  const recall = (by: 1 | -1): boolean => {
    const history = readHistory();
    if (text !== "" && !stillRecalled(history, recalled, text)) return false;
    const next = recallLine(history, recalled, text, by);
    if (next === undefined) return false;
    setText(next.text);
    setRecalled(next.recalled);
    return true;
  };

  const ownKeys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (offersKey(event)) return;
    const by = isAlone(event) ? arrowBy(event.key, "vertical") : undefined;
    if (by !== undefined && recall(by)) event.preventDefault();
  };

  return (
    <div className="conversation-composer" onBlur={draft.flush}>
      <Lingers>
        {offered.length > 0 ? (
          <div
            className="conversation-completions mac mac-float"
            data-over="control"
          >
            <OptionList
              id={COMPLETIONS}
              label={offered[0]!.trigger === "$" ? "スキル" : "コマンド"}
              options={offered.map((command) => ({
                id: commandWord(command),
                name: commandWord(command),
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
        canSend={!saysNothing(text, attachments)}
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
          <IconButton
            className="conversation-stop"
            label="停止"
            tip={`ターンを停止（${displayKeys("⎋")} または ${displayKeys("⌃C")}）`}
            data-idle={running ? undefined : ""}
            aria-hidden={running ? undefined : true}
            disabled={!running}
            {...busyMarks(stopping)}
            onPress={() => askSession(interrupt())}
          >
            <BusyGlyph>
              <StopIcon />
            </BusyGlyph>
          </IconButton>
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
