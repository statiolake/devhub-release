/**
 * What the person writes on the board: the answer to an escalation, and an
 * instruction about a task — each with pictures (`docs/orchestrator.md`,
 * "The task popover's composer" and "Pictures with the person's words").
 *
 * A task popover ends with **one composer**, held at its foot
 * (`.orchestrator-popover-foot`, sticky on `--z-sticky`) while the rest
 * scrolls above it:
 *
 * - a question pending: the answer to it;
 * - none: the instruction about the task.
 *
 * Nothing on screen says which: the field, its placeholder and Send name
 * whom it goes to (`!N`, `%M`), and nothing else needs saying.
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
  type ReactNode,
  type RefObject,
} from "react";
import type {
  EscalationWire,
  PictureUpload,
  TaskWire,
} from "../../ipc/contract";
import { SENDABLE_IMAGE_TYPES, type ImageRef } from "../../model/conversation";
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
import { shellBridge } from "../window/bridge";
import { memory } from "./orchestratorMemory";
import type { SpecialAction } from "./OrchestratorReport";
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
 * under `key` (closing the popover loses none).
 */
function usePictures(key: string) {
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
    [setImages],
  );
  const remove = useCallback(
    (image: ImageRef) => {
      setImages((current) => current.filter((one) => one !== image));
    },
    [setImages],
  );
  /**
   * Only what was sent goes: anything attached since stays. Kept in
   * `memory` directly: the field may be gone by the time it went.
   */
  const sent = useCallback(
    (gone: readonly ImageRef[]) => {
      const next = (memory.pictures.get(key) ?? []).filter(
        (one) => !gone.includes(one),
      );
      if (next.length === 0) memory.pictures.delete(key);
      else memory.pictures.set(key, next);
      setImagesState(next);
    },
    [key],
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
  const voice = useMemo(() => shellBridge().voice as VoiceApi | undefined, []);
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
            aria-label="画像を添付"
            title="画像を添付"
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

/**
 * Why `option`, pressed for `escalation`, takes no pictures (main refuses
 * them: nothing reads them there); undefined: it takes them. 「完了」 on a
 * task's `done` question only closes it.
 */
function optionRefusesPictures(
  escalation: EscalationWire,
  option: string,
): string | undefined {
  const chosen =
    option === YES_REPLY ? escalation.recommendation?.option : option;
  if (escalation.kind === "done" && chosen === "完了")
    return "「完了」はタスクを閉じるだけで、画像はだれにも読まれません: 画像を外すか、「直してほしい」か言葉で答えてください。";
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
  /** The answer was sent (at the click, not its round trip): its task's id. Absent: nothing follows on the page. */
  readonly onAnswered?: (taskId: number) => void;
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
        void shellBridge()
          .setEscalationDrafts([...memory.drafts.keys()])
          .catch(reportFailure);
        return next;
      });
    },
    [escalation.id, reportFailure],
  );
  const pictures = usePictures(`answer ${String(escalation.id)}`);
  const [sending, setSending] = useState(false);
  // Why the last send did not go; the draft stays, and so does the view.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement | null>(null);
  // "Yes" takes the recommendation: its option, or a quick reply of its own.
  const recommended = escalation.recommendation;
  const options =
    escalation.state === "open" ? escalationQuickReplies(escalation) : [];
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
    void shellBridge()
      .answerEscalation(escalation.id, words, choice, uploads)
      .then(
        () => {
          // Kept until it went, then forgotten in `memory` directly: the
          // field is gone by now (the board shows it answered).
          memory.drafts.delete(escalation.id);
          setTextState("");
          void shellBridge()
            .setEscalationDrafts([...memory.drafts.keys()])
            .catch(reportFailure);
          pictures.sent(images);
        },
        (error: unknown) => {
          // Said where the person is now, and here if the question is still
          // on screen: it is open again, the words and pictures kept.
          setFailed(message(error));
          reportFailure(error);
        },
      )
      .finally(() => {
        setSending(false);
      });
    // The click takes effect at once: main shows it answered and its task
    // 確認中 before anything slow (`OrchestratorService.answer`), so the
    // page moves on now, never waiting on the answer's round trip.
    onAnswered?.(escalation.taskId);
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
        aria-label={options.length > 0 ? "クイック返信" : undefined}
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
                [isRecommended ? `推奨: ${recommended?.text ?? ""}` : undefined]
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
            </button>
          );
        })}
      </div>
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          回答を送信できませんでした: {failed}
        </p>
      )}
      <ComposerBox
        field={input}
        text={text}
        setText={setText}
        label={`!${String(escalation.id)} への回答`}
        placeholder={
          options.length > 0 ? "上から選ぶか、回答を入力…" : "回答を入力…"
        }
        pictures={pictures}
        sendLabel={`!${String(escalation.id)} に回答を送信`}
        canSend={text.trim() !== "" && !sending}
        onSend={() => {
          send(text);
        }}
      />
    </div>
  );
}

/**
 * The person's instruction about a task, in their words and pictures: to
 * whoever main says receives it (`TaskWire.instructTo`) — the task's
 * `instruction`, sent by the loop to its member, or with no member the
 * leader at once — a decision of theirs with no question asked, logged as
 * one (`docs/orchestrator.md`, "The person's words"). Words, pictures, or
 * both. The placeholder names that recipient, as it is.
 */
export function InstructComposer({
  task,
  actions = [],
}: {
  readonly task: TaskWire;
  /**
   * A bug report's special actions (`bugActions`): its quick replies, in
   * the row an escalation's options are in, each run in main by rule; the
   * field is still the task's bar (statiolake/project-items#191).
   */
  readonly actions?: readonly SpecialAction[];
}) {
  const reportFailure = useAgentsPart("reportFailure");
  // While one special action runs none can be pressed; one that failed
  // says why, where it was pressed.
  const [acting, setActing] = useState(false);
  const [actionFailed, setActionFailed] = useState<string | undefined>();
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
  const pictures = usePictures(`instruct ${String(task.id)}`);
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
    void shellBridge()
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
      {actions.length === 0 ? null : (
        <div className="orchestrator-options" aria-label="クイック返信">
          {actions.map((one) => (
            <button
              key={one.label}
              type="button"
              className="orchestrator-option"
              disabled={acting}
              onClick={() => {
                setActing(true);
                setActionFailed(undefined);
                void one.run().then(
                  () => {
                    setActing(false);
                  },
                  (error: unknown) => {
                    setActing(false);
                    setActionFailed(message(error));
                  },
                );
              }}
            >
              {one.label}
            </button>
          ))}
        </div>
      )}
      {actionFailed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          できませんでした: {actionFailed}
        </p>
      )}
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          指示を送信できませんでした: {failed}
        </p>
      )}
      {sent ? (
        <p className="orchestrator-instruction-sent" role="status">
          送信しました
        </p>
      ) : null}
      <ComposerBox
        field={input}
        text={text}
        setText={(value) => {
          setSent(false);
          setText(value);
        }}
        label={`${id} についての指示`}
        placeholder={`${actions.length > 0 ? "上から選ぶか、" : ""}${id} の${task.instructTo === "leader" ? "リーダー" : "メンバー"}に指示`}
        pictures={pictures}
        sendLabel={`${id} についての指示を送信`}
        canSend={canSend}
        onSend={send}
      />
    </div>
  );
}

/**
 * The task popover's foot: the one composer, at the popover's bottom.
 * A question pending: its answer; none, the instruction (a done task
 * takes none: nothing goes to it).
 */
export function PopoverFoot({
  task,
  question,
  actions,
  onAnswered,
}: {
  readonly task: TaskWire;
  readonly question: EscalationWire | undefined;
  /** The bug report the popover is about: its special actions, as quick replies. */
  readonly actions?: readonly SpecialAction[];
  readonly onAnswered: (taskId: number) => void;
}) {
  if (question !== undefined)
    return (
      <Foot>
        <AnswerComposer
          key={question.id}
          escalation={question}
          onAnswered={onAnswered}
        />
      </Foot>
    );
  if (task.done !== undefined) return null;
  return (
    <Foot>
      <InstructComposer
        task={task}
        {...(actions === undefined ? {} : { actions })}
      />
    </Foot>
  );
}

function Foot({ children }: { readonly children: ReactNode }) {
  return <div className="orchestrator-popover-foot">{children}</div>;
}
