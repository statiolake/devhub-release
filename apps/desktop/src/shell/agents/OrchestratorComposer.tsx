/**
 * What the person writes on the board: the answer to an escalation, and an
 * instruction about a task — each with pictures (`docs/orchestrator.md`,
 * "The task popover's composer" and "Pictures with the person's words").
 *
 * It is the conversation's composer (`conversation/MessageBox.tsx`), the
 * one box a message is written in, without a conversation's setting
 * pickers; only where the message goes differs. A task popover ends with
 * it, held at its foot (`.orchestrator-popover-foot`, sticky on
 * `--z-sticky`) while the rest scrolls above it:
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

import { BusyGlyph } from "../components/BusyGlyph";
import { useCallback, useMemo, useRef, useState } from "react";
import type {
  EscalationWire,
  PictureUpload,
  TaskWire,
} from "../../ipc/contract";
import type { ImageRef } from "../../model/conversation";
import { escalationAnswers, YES_REPLY } from "../../model/escalations";
import type { VoiceApi } from "../../ipc/voice";
import { readImages } from "../conversation/Composer";
import { MessageBox } from "../conversation/MessageBox";
import { pressFocusesField } from "../conversation/fieldClick";
import { failureWords } from "../failure";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { memory } from "./orchestratorMemory";
import type { SpecialAction } from "./OrchestratorReport";
import { ThreadActions } from "./orchestratorRichText";
import { Answers } from "../components/shell/Answers";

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
 * The one composer of a task: the conversation's box, its send routed by
 * the task's state.
 *
 * - `question` given (the task asks the person): the answer to it — free
 *   Markdown, with the question's options as quick replies, and pictures.
 *   Written words or attached pictures, then an option pressed: both go —
 *   the option's effect, and the words and pictures as its supplement for
 *   the leader.
 * - else: the instruction about `task`, to whoever main says receives it
 *   (`TaskWire.instructTo`) — a decision of the person's with no question
 *   asked, logged as one (`docs/orchestrator.md`, "The person's words").
 *   A bug report's special actions (`bugActions`) are its quick replies,
 *   each run in main by rule (statiolake/project-items#191).
 *
 * Each keeps its own unsent words and pictures (`orchestratorMemory`), so
 * whoever draws it keys it by which it is.
 */
export function TaskComposer(
  props:
    | {
        readonly question: EscalationWire;
        /** The answer was sent (at the click, not its round trip): its task's id. */
        readonly onAnswered?: (taskId: number) => void;
      }
    | {
        readonly question?: undefined;
        readonly task: TaskWire;
        readonly actions?: readonly SpecialAction[];
      },
) {
  const question = props.question;
  const task = props.question === undefined ? props.task : undefined;
  const actions = props.question === undefined ? (props.actions ?? []) : [];
  const onAnswered =
    props.question === undefined ? undefined : props.onAnswered;
  const reportFailure = useAgentsPart("reportFailure");
  const voice = useMemo(() => shellBridge().voice as VoiceApi | undefined, []);
  // The unsent words are kept for the pane's return (`orchestratorMemory`).
  const drafts: Map<number, string> =
    question === undefined ? memory.instructions : memory.drafts;
  const id = question?.id ?? task?.id ?? 0;
  const [text, setTextState] = useState(() => drafts.get(id) ?? "");
  const [sent, setSentState] = useState(
    () => task !== undefined && memory.instructed.has(task.id),
  );
  const setSent = (value: boolean) => {
    if (task === undefined) return;
    if (value) memory.instructed.add(task.id);
    else memory.instructed.delete(task.id);
    setSentState(value);
  };
  const toldDrafts = useCallback(() => {
    // Main refuses to answer or close what the person is typing to.
    void shellBridge()
      .setEscalationDrafts([...memory.drafts.keys()])
      .catch(reportFailure);
  }, [reportFailure]);
  const asks = question !== undefined;
  const setText = useCallback(
    (value: string | ((current: string) => string)) => {
      setTextState((current) => {
        const next = typeof value === "string" ? value : value(current);
        if (next === "") drafts.delete(id);
        else drafts.set(id, next);
        if (asks) toldDrafts();
        return next;
      });
    },
    [drafts, id, asks, toldDrafts],
  );
  const pictures = usePictures(`${asks ? "answer" : "instruct"} ${String(id)}`);
  const [sending, setSending] = useState(false);
  // Why the last send did not go; the words stay, and so does the view.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  // While one special action runs none can be pressed; one that failed
  // says why, where it was pressed.
  const [acting, setActing] = useState<string>();
  const input = useRef<HTMLTextAreaElement | null>(null);
  // "Yes" takes the recommendation: its option, or a quick reply of its own.
  const recommended = question?.recommendation;
  // Its answers by role, from the one definition (`escalationAnswers`).
  const answers =
    question?.state === "open"
      ? escalationAnswers(question)
      : { default: undefined, alternatives: [] };
  const options = [
    ...(answers.default === undefined ? [] : [answers.default]),
    ...answers.alternatives,
  ];
  const canSend = asks
    ? text.trim() !== "" && !sending
    : (text.trim() !== "" || pictures.images.length > 0) && !sending;
  const send = (words: string, choice?: string) => {
    if (sending) return;
    if (asks ? words.trim() === "" : !canSend) return;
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
    const going =
      question !== undefined
        ? shellBridge()
            .answerEscalation(question.id, words, choice, uploads)
            .then(() => {
              // Kept until it went, then forgotten in `memory` directly:
              // the field is gone by now (the board shows it answered).
              memory.drafts.delete(question.id);
              setTextState("");
              toldDrafts();
            })
        : shellBridge()
            .sendOrchestratorInstruction(id, words.trim(), uploads)
            .then(() => {
              setText("");
              setSent(true);
            });
    void going
      .then(
        () => {
          pictures.sent(images);
        },
        (error: unknown) => {
          // Said where the person is now, and here: the words and
          // pictures are kept.
          setFailed(message(error));
          reportFailure(error);
        },
      )
      .finally(() => {
        setSending(false);
      });
    // An answer's click takes effect at once: main shows it answered and
    // its task 確認中 before anything slow (`OrchestratorService.answer`),
    // so the page moves on now, never waiting on the round trip.
    if (question !== undefined) onAnswered?.(question.taskId);
  };
  const name = asks ? `!${String(id)}` : `%${String(id)}`;
  const choices = options.length + actions.length;
  const optionButtons =
    question === undefined
      ? []
      : options.map((option) => {
          const isRecommended =
            option === YES_REPLY || option === recommended?.option;
          return {
            goesOn: option === answers.default,
            button: (
              <button
                key={option}
                type="button"
                className="mac-button orchestrator-option"
                data-size="small"
                // The recommended option is the default answer: the one
                // fill of the accent in the question says so, and nothing
                // else does (#244, #263: no 推奨 tag on it). Its tooltip
                // and its description say why it is recommended.
                data-kind={isRecommended ? "primary" : undefined}
                data-recommended={isRecommended || undefined}
                title={
                  isRecommended ? `推奨: ${recommended?.text ?? ""}` : undefined
                }
                aria-description={
                  isRecommended ? `推奨: ${recommended?.text ?? ""}` : undefined
                }
                disabled={sending}
                onClick={() => {
                  const refused =
                    pictures.images.length === 0
                      ? undefined
                      : optionRefusesPictures(question, option);
                  // Said here, before anything goes: the pictures stay.
                  if (refused !== undefined) {
                    setFailed(refused);
                    return;
                  }
                  send(text.trim() === "" ? option : text, option);
                }}
              >
                {/* "Yes" with no option of its own says what it does. */}
                {option === YES_REPLY
                  ? yesLabel(recommended?.text ?? "")
                  : option}
              </button>
            ),
          };
        });
  const actionButtons = actions.map((one) => (
    <button
      key={one.label}
      type="button"
      className="mac-button orchestrator-option"
      data-size="small"
      data-busy={acting === one.label ? "" : undefined}
      aria-busy={acting === one.label || undefined}
      disabled={acting !== undefined}
      onClick={() => {
        setActing(one.label);
        setFailed(undefined);
        void one.run().then(
          () => {
            setActing(undefined);
          },
          (error: unknown) => {
            setActing(undefined);
            setFailed(message(error));
          },
        );
      }}
    >
      <BusyGlyph>{one.label}</BusyGlyph>
    </button>
  ));
  return (
    <div
      className="orchestrator-composer conversation-composer"
      // The frame's padding and the gaps around the quick replies are the
      // field's: a press there writes, one on a quick reply or Send does not.
      onMouseDown={(event) => {
        pressFocusesField(event, input.current);
      }}
    >
      {/* The quick replies: the question's own options, or a bug report's
          special actions; none means no row. */}
      <Answers
        className="orchestrator-options"
        aria-label={choices > 0 ? "クイック返信" : undefined}
        data-empty={choices === 0 || undefined}
        by={{
          // The answer that goes on (the recommended one, else an approval's
          // yes) is last. The others, and a bug report's own actions, in
          // their own order.
          default: optionButtons
            .filter((one) => one.goesOn)
            .map((one) => one.button),
          alternative: [
            ...optionButtons
              .filter((one) => !one.goesOn)
              .map((one) => one.button),
            ...actionButtons,
          ],
        }}
      />
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          送信できませんでした: {failed}
        </p>
      )}
      {pictures.problem === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          {pictures.problem}
        </p>
      )}
      {sent ? (
        <p className="orchestrator-instruction-sent" role="status">
          送信しました
        </p>
      ) : null}
      <ThreadActions>
        <MessageBox
          field={input}
          text={text}
          setText={(value) => {
            setSent(false);
            setText(value);
          }}
          images={pictures.images}
          attach={pictures.attach}
          remove={(image) => {
            pictures.remove(image);
            // The Remove pressed is gone: the keys go back to the field.
            input.current?.focus();
          }}
          label={asks ? `${name} への回答` : `${name} についての指示`}
          placeholder={
            asks
              ? choices > 0
                ? "上から選ぶか、回答を入力…"
                : "回答を入力…"
              : `${choices > 0 ? "上から選ぶか、" : ""}${name} の${task?.instructTo === "leader" ? "リーダー" : "メンバー"}に指示`
          }
          sendLabel={
            asks ? `${name} に回答を送信` : `${name} についての指示を送信`
          }
          canSend={canSend}
          busy={sending}
          onSend={() => {
            send(text);
          }}
          voice={voice}
          reportFailure={reportFailure}
        />
      </ThreadActions>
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
  if (question === undefined && task.done !== undefined) return null;
  return (
    <div className="orchestrator-popover-foot">
      {question !== undefined ? (
        <TaskComposer
          key={`answer ${String(question.id)}`}
          question={question}
          onAnswered={onAnswered}
        />
      ) : (
        <TaskComposer
          key="instruct"
          task={task}
          {...(actions === undefined ? {} : { actions })}
        />
      )}
    </div>
  );
}
