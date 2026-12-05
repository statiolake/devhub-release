/**
 * What the person writes on the board: the answer to an escalation, and an
 * instruction about a task — each with pictures (`docs/orchestrator.md`,
 * "The task popover's composer" and "Pictures with the person's words").
 *
 * A task popover ends with **one composer**, held at its foot
 * (`.orchestrator-popover-foot`, sticky on `--z-sticky`) while the rest
 * scrolls above it:
 *
 * - no question pending: the instruction's field;
 * - a question pending: **one field with two modes**, 回答 (the default)
 *   and 指示, chosen by a radio group in front of it (one Tab stop, the
 *   arrows switch). Each mode keeps its own draft — words and pictures — so
 *   switching loses nothing, and the answer's draft is still reported to
 *   main while 指示 shows (the question stays held for the person). The
 *   field, its placeholder and Send name whom it goes to (`!N`, `%M`).
 *
 * Pictures are pasted or dropped on the box, or picked with the picture
 * button (the phone's page: a phone pastes and drops none), as in the
 * conversation's composer (`readImages`, `Attachments`): thumbnails over the
 * field, each with its own Remove, and a picture opens large from its
 * thumbnail. They go as their bytes (`PictureUpload`), kept once in main.
 */

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  EscalationWire,
  PictureUpload,
  TaskWire,
} from "../../ipc/contract";
import { SENDABLE_IMAGE_TYPES, type ImageRef } from "../../model/conversation";
import { RETRY_OPTION } from "../../model/devhubEscalation";
import { escalationQuickReplies, YES_REPLY } from "../../model/escalations";
import type { VoiceApi } from "../../ipc/voice";
import { Attachments, readImages } from "../conversation/Composer";
import { DictationWaveform } from "../conversation/DictationWaveform";
import {
  DictationControls,
  DictationTentative,
  useFieldDictation,
} from "../conversation/FieldDictation";
import { pressFocusesField } from "../conversation/fieldClick";
import { failureWords } from "../failure";
import { PictureIcon, SendIcon } from "../conversation/icons";
import { SEND_KEY, useMessageKeys } from "../conversation/messageKeys";
import { useAgentsPart } from "./AgentsContext";
import { devhub } from "./client";
import { memory } from "./orchestratorMemory";
import { ThreadActions } from "./orchestratorRichText";

/** A failure in the words main gave it, never the wire it crossed IPC in. */
function message(error: unknown): string {
  return failureWords(error);
}

/** A picture's bytes, for the wire (`PictureUpload`). */
function uploadOf(image: ImageRef): PictureUpload {
  if (image.source.kind !== "data")
    throw new Error(`${image.label} has no bytes of its own to send`);
  const binary = atob(image.source.base64);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1)
    bytes[at] = binary.charCodeAt(at);
  return { name: image.label, bytes };
}

/**
 * The pictures attached to one unsent message, kept in `memory.pictures`
 * under `key` (closing the popover loses none). `refused`: why this message
 * takes none — a picture offered says so instead of being attached.
 */
function usePictures(key: string, refused: string | undefined) {
  const [images, setImagesState] = useState<readonly ImageRef[]>(
    () => memory.pictures.get(key) ?? [],
  );
  // Why the last pictures offered were not attached: shown, never dropped.
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const setImages = useCallback(
    (update: (current: readonly ImageRef[]) => readonly ImageRef[]) => {
      setImagesState((current) => {
        const next = update(current);
        if (next.length === 0) memory.pictures.delete(key);
        else memory.pictures.set(key, next);
        return next;
      });
    },
    [key],
  );
  const attach = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      if (refused !== undefined) {
        setProblem(refused);
        return;
      }
      setProblem(undefined);
      void readImages(files).then(
        (read) => {
          setImages((current) => [...current, ...read]);
        },
        (error: unknown) => {
          setProblem(message(error));
        },
      );
    },
    [refused, setImages],
  );
  const remove = useCallback(
    (image: ImageRef) => {
      setImages((current) => current.filter((one) => one !== image));
    },
    [setImages],
  );
  /** Only what was sent goes: anything attached since stays. */
  const sent = useCallback(
    (gone: readonly ImageRef[]) => {
      setImages((current) => current.filter((one) => !gone.includes(one)));
    },
    [setImages],
  );
  return { images, attach, remove, sent, problem };
}

type Pictures = ReturnType<typeof usePictures>;

/**
 * The field's box: the thumbnails over the field, the microphone, the
 * picture button and Send beside it. A paste or a drop of pictures attaches
 * them; text pastes as text. A press on the box's padding writes.
 */
function ComposerBox({
  field,
  text,
  setText,
  label,
  placeholder,
  pictures,
  sendLabel,
  canSend,
  onSend,
}: {
  readonly field: RefObject<HTMLTextAreaElement | null>;
  readonly text: string;
  readonly setText: (value: string | ((current: string) => string)) => void;
  readonly label: string;
  readonly placeholder: string;
  readonly pictures: Pictures;
  readonly sendLabel: string;
  readonly canSend: boolean;
  readonly onSend: () => void;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const voice = useMemo(() => devhub().voice as VoiceApi | undefined, []);
  const { dictation, language, cycleLanguage, onKey, onFieldFocus } =
    useFieldDictation({ voice, reportFailure, field, text, setText });
  const keys = useMessageKeys(onSend, (event) => {
    // Esc that throws a recording away does not leave the view as well.
    onKey(event);
  });
  const picker = useRef<HTMLInputElement>(null);
  const onDragOver = (event: DragEvent) => {
    if ([...event.dataTransfer.types].includes("Files")) event.preventDefault();
  };
  const onDrop = (event: DragEvent) => {
    if (event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    pictures.attach([...event.dataTransfer.files]);
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    // Files pasted (a screenshot) are attached; text pastes as text.
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    pictures.attach(files);
  };
  // Grow with what is written, up to a third of the pane.
  const grow = (element: HTMLTextAreaElement | null) => {
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = `${String(Math.min(element.scrollHeight, 220))}px`;
  };
  return (
    <>
      {pictures.problem === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          {pictures.problem}
        </p>
      )}
      <div
        className="conversation-composer-box"
        data-dictating={dictation.analyser !== undefined || undefined}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        {dictation.analyser !== undefined ? (
          <DictationWaveform analyser={dictation.analyser} />
        ) : null}
        <ThreadActions>
          <Attachments
            images={pictures.images}
            remove={(image) => {
              pictures.remove(image);
              // The Remove pressed is gone: the keys go back to the field.
              field.current?.focus();
            }}
          />
        </ThreadActions>
        <div className="conversation-composer-field">
          <textarea
            ref={(element) => {
              field.current = element;
              grow(element);
            }}
            className="conversation-composer-input"
            aria-label={label}
            rows={2}
            value={text}
            placeholder={placeholder}
            onChange={(event) => {
              setText(event.target.value);
              grow(event.target);
            }}
            onFocus={onFieldFocus}
            onPaste={onPaste}
            {...keys}
          />
          <DictationTentative dictation={dictation} />
        </div>
        <div className="conversation-composer-actions">
          {voice !== undefined ? (
            <DictationControls
              dictation={dictation}
              language={language}
              disabled={false}
              cycleLanguage={cycleLanguage}
            />
          ) : null}
          {/* Pictures from the device's library or camera: the phone's page
              shows this (`web.css`); the window attaches by paste and drop. */}
          <button
            type="button"
            className="conversation-attach-picture"
            aria-label="Attach pictures"
            title="Attach pictures"
            onClick={() => picker.current?.click()}
          >
            <PictureIcon />
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            accept={SENDABLE_IMAGE_TYPES.join(",")}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = "";
              pictures.attach(files);
            }}
          />
          <button
            type="button"
            className="conversation-send"
            aria-label={sendLabel}
            title={`${sendLabel} (${SEND_KEY})`}
            disabled={!canSend}
            onClick={onSend}
          >
            <SendIcon />
          </button>
        </div>
      </div>
    </>
  );
}

/** "Yes" as a quick reply: the recommendation, short. */
function yesLabel(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return [...flat].length > 40 ? `${[...flat].slice(0, 39).join("")}…` : flat;
}

/** Why an answer to `escalation` takes no pictures; undefined: it takes them. */
function picturesRefused(escalation: EscalationWire): string | undefined {
  return escalation.source === "prompt"
    ? `!${String(escalation.id)} の答えはエージェントの CLI に直接届き、届くのは言葉だけです: 画像は付けられません。`
    : undefined;
}

/**
 * Why `option`, pressed for `escalation`, takes no pictures (main refuses
 * them: nothing reads them there); undefined: it takes them. 「完了」 on a
 * task's `done` question only closes it; a DevHub rule's 「リトライ」 is
 * carried out by DevHub alone.
 */
function optionRefusesPictures(
  escalation: EscalationWire,
  option: string,
): string | undefined {
  const chosen =
    option === YES_REPLY ? escalation.recommendation?.option : option;
  if (escalation.kind === "done" && chosen === "完了")
    return "「完了」はタスクを閉じるだけで、画像はだれにも読まれません: 画像を外すか、「直してほしい」か言葉で答えてください。";
  if (escalation.origin === "devhub" && chosen === RETRY_OPTION)
    return "「リトライ」は DevHub が規則どおりに実行するだけで、画像は読まれません: 画像を外すか、言葉で答えてください。";
  return undefined;
}

/**
 * The person's answer: free Markdown, with the question's options as quick
 * replies, and pictures. ⌘Return sends, as in the conversation's composer.
 * Written words or attached pictures, then an option pressed: both go — the
 * option's effect, and the words and pictures as its supplement for the
 * leader. The conversation's microphone sits beside Send
 * (`FieldDictation.tsx`).
 */
export function AnswerComposer({
  escalation,
  onAnswered,
}: {
  readonly escalation: EscalationWire;
  /**
   * The answer went out: its task's id. Absent: nothing follows on the
   * page (DevHub's alarm about no task: it leaves the board by itself).
   */
  readonly onAnswered?: (taskId: number | undefined) => void;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  // The unsent answer is kept for the pane's return (`orchestratorMemory`).
  const [text, setTextState] = useState(
    () => memory.drafts.get(escalation.id) ?? "",
  );
  const setText = useCallback(
    (value: string | ((current: string) => string)) => {
      setTextState((current) => {
        const next = typeof value === "string" ? value : value(current);
        if (next === "") memory.drafts.delete(escalation.id);
        else memory.drafts.set(escalation.id, next);
        // Main refuses to answer or close what the person is typing to.
        void devhub()
          .setEscalationDrafts([...memory.drafts.keys()])
          .catch(reportFailure);
        return next;
      });
    },
    [escalation.id, reportFailure],
  );
  const pictures = usePictures(
    `answer ${String(escalation.id)}`,
    picturesRefused(escalation),
  );
  const [sending, setSending] = useState(false);
  // Why the last send did not go; the draft stays, and so does the view.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement | null>(null);
  // "Yes" takes the recommendation: its option, or a quick reply of its own.
  const recommended = escalation.recommendation;
  const options =
    escalation.state === "open" ? escalationQuickReplies(escalation) : [];
  const supplement = text.trim() !== "" || pictures.images.length > 0;
  // An option that takes no pictures promises none while some are attached.
  const takesSupplement = (option: string) =>
    supplement &&
    (pictures.images.length === 0 ||
      optionRefusesPictures(escalation, option) === undefined);
  const send = (words: string, choice?: string) => {
    if (words.trim() === "" || sending) return;
    setSending(true);
    setFailed(undefined);
    const images = pictures.images;
    let uploads: readonly PictureUpload[];
    try {
      uploads = images.map(uploadOf);
    } catch (error: unknown) {
      setSending(false);
      setFailed(message(error));
      return;
    }
    void devhub()
      .answerEscalation(escalation.id, words, choice, uploads)
      .then(
        () => {
          setText("");
          pictures.sent(images);
          onAnswered?.(escalation.taskId);
        },
        (error: unknown) => {
          setFailed(message(error));
          reportFailure(error);
        },
      )
      .finally(() => {
        setSending(false);
      });
  };
  return (
    <div
      className="orchestrator-composer conversation-composer"
      // The frame's padding and the gaps around the quick replies are the
      // field's: a press there writes, one on a quick reply or Send does not.
      onMouseDown={(event) => {
        pressFocusesField(event, input.current);
      }}
    >
      {/* The quick replies: the escalation's own, so none means no row. */}
      <div
        className="orchestrator-options"
        aria-label={options.length > 0 ? "Quick replies" : undefined}
        data-empty={options.length === 0 || undefined}
      >
        {options.map((option) => {
          const isRecommended =
            option === YES_REPLY || option === recommended?.option;
          return (
            <button
              key={option}
              type="button"
              className="orchestrator-option"
              data-recommended={isRecommended || undefined}
              title={
                [
                  isRecommended
                    ? `推奨: ${recommended?.text ?? ""}`
                    : undefined,
                  takesSupplement(option)
                    ? "書いた言葉と画像を補足として添えて送る"
                    : undefined,
                ]
                  .filter((one) => one !== undefined)
                  .join("\n") || undefined
              }
              disabled={sending}
              onClick={() => {
                const refused =
                  pictures.images.length === 0
                    ? undefined
                    : optionRefusesPictures(escalation, option);
                // Said here, before anything goes: the pictures stay.
                if (refused !== undefined) {
                  setFailed(refused);
                  return;
                }
                send(text.trim() === "" ? option : text, option);
              }}
            >
              {/* "Yes" with no option of its own says what it does; the
                  recommended option is itself, marked 推奨. */}
              {option === YES_REPLY ? (
                <>
                  <span className="orchestrator-option-tag">推奨</span>
                  {yesLabel(recommended?.text ?? "")}
                </>
              ) : (
                <>
                  {option}
                  {isRecommended ? (
                    <span className="orchestrator-option-tag">推奨</span>
                  ) : null}
                </>
              )}
              {takesSupplement(option) ? (
                <span className="orchestrator-option-tag">+ 補足</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {options.some(takesSupplement) ? (
        <p className="orchestrator-option-hint">
          選択肢を押すと、その答えに書いた言葉と画像を補足として添えて送ります。
        </p>
      ) : null}
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          The answer did not go out: {failed}
        </p>
      )}
      <ComposerBox
        field={input}
        text={text}
        setText={setText}
        label={`Your answer to !${String(escalation.id)}`}
        placeholder={
          options.length > 0
            ? "Choose above, or write your answer…"
            : "Write your answer…"
        }
        pictures={pictures}
        sendLabel={`Send answer to !${String(escalation.id)}`}
        canSend={text.trim() !== "" && !sending}
        onSend={() => {
          send(text);
        }}
      />
    </div>
  );
}

/**
 * The person's instruction about a task, in their words and pictures: the
 * task's `instruction`, sent by the loop to its member — a decision of
 * theirs with no question asked, logged as one (`docs/orchestrator.md`,
 * "The person's words"). Words, pictures, or both.
 */
export function InstructComposer({
  task,
  question,
}: {
  readonly task: TaskWire;
  /** The question pending on it, when one is: what instructing does to it is said. */
  readonly question?: EscalationWire;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const [text, setTextState] = useState(
    () => memory.instructions.get(task.id) ?? "",
  );
  const setText = useCallback(
    (value: string | ((current: string) => string)) => {
      setTextState((current) => {
        const next = typeof value === "string" ? value : value(current);
        if (next === "") memory.instructions.delete(task.id);
        else memory.instructions.set(task.id, next);
        return next;
      });
    },
    [task.id],
  );
  const pictures = usePictures(`instruct ${String(task.id)}`, undefined);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [sent, setSentState] = useState(() => memory.instructed.has(task.id));
  const setSent = (value: boolean) => {
    if (value) memory.instructed.add(task.id);
    else memory.instructed.delete(task.id);
    setSentState(value);
  };
  const input = useRef<HTMLTextAreaElement | null>(null);
  const canSend =
    (text.trim() !== "" || pictures.images.length > 0) && !sending;
  const send = () => {
    if (!canSend) return;
    setSending(true);
    setFailed(undefined);
    setSent(false);
    const images = pictures.images;
    let uploads: readonly PictureUpload[];
    try {
      uploads = images.map(uploadOf);
    } catch (error: unknown) {
      setSending(false);
      setFailed(message(error));
      return;
    }
    void devhub()
      .sendOrchestratorInstruction(task.id, text.trim(), uploads)
      .then(
        () => {
          setText("");
          pictures.sent(images);
          setSent(true);
        },
        (error: unknown) => {
          setFailed(message(error));
          reportFailure(error);
        },
      )
      .finally(() => {
        setSending(false);
      });
  };
  const id = `%${String(task.id)}`;
  return (
    <div
      className="orchestrator-composer conversation-composer"
      onMouseDown={(event) => {
        pressFocusesField(event, input.current);
      }}
    >
      {question === undefined ? null : (
        <p className="orchestrator-option-hint">
          {instructNote(question, memory.drafts.has(question.id))}
        </p>
      )}
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          The instruction did not go out: {failed}
        </p>
      )}
      {sent ? (
        <p className="orchestrator-instruction-sent" role="status">
          Sent: the loop gives it to {id}&apos;s member
        </p>
      ) : null}
      <ComposerBox
        field={input}
        text={text}
        setText={(value) => {
          setSent(false);
          setText(value);
        }}
        label={`Instruction about ${id}`}
        placeholder={`Instruct ${id}'s member — e.g. This task is no longer needed`}
        pictures={pictures}
        sendLabel={`Send instruction about ${id}`}
        canSend={canSend}
        onSend={send}
      />
    </div>
  );
}

/** What an instruction does to the question pending on its task. */
function instructNote(question: EscalationWire, drafted: boolean): string {
  const id = `!${String(question.id)}`;
  // A prompt's or an alarm's life is its condition's: an instruction
  // leaves it. A report moves with its task.
  if (question.source !== "escalation")
    return `指示はメンバーに届きます。${id} はそのまま残ります。`;
  return drafted
    ? `指示でタスクが動きます。${id} は回答の下書きがあるので残ります。`
    : `指示でタスクが動き、${id} は取り下げられます (メンバーに伝わります)。`;
}

/** The popover foot's two modes, with a question pending. */
type FootMode = "answer" | "instruct";

/**
 * The task popover's foot: the one composer, at the popover's bottom.
 * A question pending makes it two modes of one field (回答 first);
 * none, the instruction alone. A done task has none: nothing goes to it.
 * Keyed by the question by its caller, so a new question starts on 回答.
 */
export function PopoverFoot({
  task,
  question,
  onAnswered,
}: {
  readonly task: TaskWire;
  readonly question: EscalationWire | undefined;
  readonly onAnswered: (taskId: number | undefined) => void;
}) {
  const [mode, setMode] = useState<FootMode>("answer");
  if (task.done !== undefined) {
    return question === undefined ? null : (
      <Foot>
        <AnswerComposer
          key={question.id}
          escalation={question}
          onAnswered={onAnswered}
        />
      </Foot>
    );
  }
  if (question === undefined)
    return (
      <Foot>
        <InstructComposer task={task} />
      </Foot>
    );
  return (
    <Foot>
      <FootModes
        mode={mode}
        setMode={setMode}
        question={question}
        task={task}
      />
      {mode === "answer" ? (
        <AnswerComposer
          key={question.id}
          escalation={question}
          onAnswered={onAnswered}
        />
      ) : (
        <InstructComposer task={task} question={question} />
      )}
    </Foot>
  );
}

function Foot({ children }: { readonly children: ReactNode }) {
  return <div className="orchestrator-popover-foot">{children}</div>;
}

/**
 * 回答 or 指示: a radio group, one Tab stop; the arrows (and Home, End)
 * choose, and the choice moves the keys with it as a radio does.
 */
function FootModes({
  mode,
  setMode,
  question,
  task,
}: {
  readonly mode: FootMode;
  readonly setMode: (mode: FootMode) => void;
  readonly question: EscalationWire;
  readonly task: TaskWire;
}) {
  const buttons = useRef(new Map<FootMode, HTMLButtonElement>());
  const modes: readonly { mode: FootMode; label: string }[] = [
    { mode: "answer", label: `回答 !${String(question.id)}` },
    { mode: "instruct", label: `指示 %${String(task.id)}` },
  ];
  const choose = (next: FootMode) => {
    setMode(next);
    buttons.current.get(next)?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = modes.findIndex((one) => one.mode === mode);
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : undefined;
    if (step !== undefined) {
      event.preventDefault();
      choose(modes[(at + step + modes.length) % modes.length]!.mode);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      choose(modes[event.key === "Home" ? 0 : modes.length - 1]!.mode);
    }
  };
  return (
    <div
      className="orchestrator-foot-modes"
      role="radiogroup"
      aria-label="What you write"
      onKeyDown={onKeyDown}
    >
      {modes.map((one) => (
        <button
          key={one.mode}
          ref={(element) => {
            if (element === null) buttons.current.delete(one.mode);
            else buttons.current.set(one.mode, element);
          }}
          type="button"
          role="radio"
          aria-checked={mode === one.mode}
          tabIndex={mode === one.mode ? 0 : -1}
          className="orchestrator-foot-mode"
          onClick={() => {
            choose(one.mode);
          }}
        >
          {one.label}
        </button>
      ))}
    </div>
  );
}
