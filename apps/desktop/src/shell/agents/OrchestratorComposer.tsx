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
 * thumbnail. Each is also placed in the words by its file name
 * (`![name](name)`, a name no other picture of the message has), where the
 * person moves it and says what it shows; Remove takes the reference out
 * too. They go as their bytes (`PictureUpload`), kept once in main, which
 * points each reference at the copy and refuses a picture the words no
 * longer place. Files dropped on the Orchestrator's page are asked about as
 * on an Agent's (`pageDrops/agentDrop.ts`): their paths as they are, copied
 * into the task's Workspace, or attached as pictures.
 */

import { BusyGlyph } from "../components/BusyGlyph";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import type {
  EscalationWire,
  PictureUpload,
  TaskWire,
} from "../../ipc/contract";
import type { ImageRef } from "../../model/conversation";
import { escalationAnswers, YES_REPLY } from "../../model/escalations";
import {
  uniquePictureName,
  withoutPictureReference,
  withPictureReferences,
} from "../../model/escalationVisuals";
import type { VoiceApi } from "../../ipc/voice";
import { readImages } from "../conversation/Composer";
import { MessageBox } from "../conversation/MessageBox";
import { pressFocusesField } from "../conversation/fieldClick";
import { failureWords } from "../failure";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { memory, type AnswerGone } from "./orchestratorMemory";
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
  /**
   * Pictures read and attached, each under a name no other of this
   * message's has (pasted ones are all `image.png`), and `placed` told the
   * names: the words place each by it (`withPictureReferences`).
   */
  const attach = useCallback(
    (files: readonly File[], placed: (names: readonly string[]) => void) => {
      if (files.length === 0) return;
      setProblem(undefined);
      void readImages(files).then(
        (read) => {
          const taken = new Set(
            (memory.pictures.get(key) ?? []).map((one) => one.label),
          );
          const named = read.map((image) => {
            const label = uniquePictureName(image.label, taken);
            taken.add(label);
            return label === image.label ? image : { ...image, label };
          });
          setImages((current) => [...current, ...named]);
          placed(named.map((image) => image.label));
        },
        (error: unknown) => {
          setProblem(message(error));
        },
      );
    },
    [key, setImages],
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

/**
 * What became of the question an unsent answer is written to, said in its
 * composer: the words stay, to copy or keep (statiolake/project-items#110).
 */
function goneWords(question: EscalationWire, gone: AnswerGone): string {
  const name = `!${String(question.id)}`;
  switch (gone) {
    case "held":
      return `${name} はいま保留中です (このタスクでより優先するものが上がりました)。書きかけの回答は残してあり、${name} がまた表示されたら送れます。`;
    case "answered":
      return `${name} はほかで回答されました。この回答は送られていません。`;
    case "withdrawn":
      return `${name} は取り下げられました。この回答は送られていません。`;
  }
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
 *   A trouble's special actions (`troubleActions`) are its quick replies,
 *   each run in main by rule (statiolake/project-items#191).
 *
 * Each keeps its own unsent words and pictures (`orchestratorMemory`), so
 * whoever draws it keys it by which it is.
 */
export function TaskComposer(
  props: {
    /**
     * The task's Workspace on this Mac (`taskLinkTarget`): where files
     * dropped on the box are copied when the person chooses so. None:
     * that choice says why it cannot be made.
     */
    readonly workspaceId?: string;
  } & (
    | {
        readonly question: EscalationWire;
        /** The task's extensions' entries (`taskEntryButtons`), in the row of its quick replies. */
        readonly entries?: readonly ReactElement[];
        /**
         * Why the question cannot take the answer now (`answerSubject`):
         * the words stay, and the composer says so; undefined, it can.
         */
        readonly gone?: AnswerGone;
        /** The answer was sent (at the click, not its round trip): its task's id. */
        readonly onAnswered?: (taskId: number) => void;
        /**
         * The person sent, discarded or put aside the answer: what the
         * task's composer answers may move (`answerSubject`).
         */
        readonly onSettled?: () => void;
      }
    | {
        readonly question?: undefined;
        readonly task: TaskWire;
        readonly actions?: readonly SpecialAction[];
        /** The task's extensions' entries (`taskEntryButtons`), in the row of its quick replies. */
        readonly entries?: readonly ReactElement[];
      }
  ),
) {
  const question = props.question;
  const task = props.question === undefined ? props.task : undefined;
  const actions = props.question === undefined ? (props.actions ?? []) : [];
  const entries = props.entries ?? [];
  const onAnswered =
    props.question === undefined ? undefined : props.onAnswered;
  const gone = props.question === undefined ? undefined : props.gone;
  const onSettled = props.question === undefined ? undefined : props.onSettled;
  const reportFailure = useAgentsPart("reportFailure");
  const voice = useMemo(() => shellBridge().voice as VoiceApi | undefined, []);
  // The unsent words are kept for the pane's return (`orchestratorMemory`).
  const id = question?.id ?? task?.id ?? 0;
  const [text, setTextState] = useState(
    () =>
      (question === undefined
        ? memory.instructions.get(id)
        : memory.drafts.get(id)?.text) ?? "",
  );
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
        if (!asks) {
          if (next === "") memory.instructions.delete(id);
          else memory.instructions.set(id, next);
        }
        return next;
      });
    },
    [id, asks],
  );
  const pictures = usePictures(`${asks ? "answer" : "instruct"} ${String(id)}`);
  const [sending, setSending] = useState(false);
  // An answer is kept in `memory.drafts` while it has words or pictures,
  // with the question it is written to: it is what the task's composer is
  // about until the person sends it or lets it go (`answerSubject`). Not
  // while it is being sent: it went at the click, and comes back if the
  // send fails.
  const written = text !== "" || pictures.images.length > 0;
  useEffect(() => {
    if (question === undefined || sending) return;
    const had = memory.drafts.has(question.id);
    if (written)
      memory.drafts.set(question.id, {
        question,
        text,
        parked: false,
      });
    else memory.drafts.delete(question.id);
    if (had !== written) toldDrafts();
  }, [question, sending, written, text, toldDrafts]);
  /** The answer let go by the person: the composer answers what stands. */
  const discard = () => {
    if (question === undefined) return;
    memory.drafts.delete(question.id);
    for (const image of pictures.images) pictures.remove(image);
    setTextState("");
    toldDrafts();
    onSettled?.();
  };
  /** Put aside while its question is held: kept for when it stands again. */
  const park = () => {
    if (question === undefined) return;
    const draft = memory.drafts.get(question.id);
    if (draft !== undefined)
      memory.drafts.set(question.id, { ...draft, parked: true });
    onSettled?.();
  };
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
    ? text.trim() !== "" && !sending && gone === undefined
    : (text.trim() !== "" || pictures.images.length > 0) && !sending;
  const send = (words: string, choice?: string) => {
    if (sending || gone !== undefined) return;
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
    // An answer goes at the click: it is no longer what the composer is
    // about (the board shows its question answered, and that is not news).
    // A send that fails puts it back, in `memory` directly: the field may
    // be gone by then.
    const draft =
      question === undefined ? undefined : memory.drafts.get(question.id);
    if (question !== undefined) memory.drafts.delete(question.id);
    const going =
      question !== undefined
        ? shellBridge()
            .answerEscalation(question.id, words, choice, uploads)
            .then(
              () => {
                setTextState("");
                toldDrafts();
              },
              (error: unknown) => {
                if (draft !== undefined) memory.drafts.set(question.id, draft);
                throw error;
              },
            )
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
                disabled={sending || gone !== undefined}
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
      {/* The quick replies: the question's own options, or a trouble's
          special actions, and the task's extensions' entries at the leading edge, apart from
          them, in one row; none means no row. */}
      <Answers
        className="orchestrator-options"
        aria-label={choices > 0 ? "クイック返信" : undefined}
        data-empty={choices + entries.length === 0 || undefined}
        by={{
          // The answer that goes on (the recommended one, else an approval's
          // yes) is last. The others, and a trouble's own actions, in
          // their own order.
          default: optionButtons
            .filter((one) => one.goesOn)
            .map((one) => one.button),
          contribution: entries,
          alternative: [
            ...optionButtons
              .filter((one) => !one.goesOn)
              .map((one) => one.button),
            ...actionButtons,
          ],
        }}
      />
      {question === undefined || gone === undefined ? null : (
        <div className="orchestrator-composer-gone" role="status">
          <p>{goneWords(question, gone)}</p>
          <div className="orchestrator-composer-gone-actions">
            {gone === "held" ? (
              <button
                type="button"
                className="mac-button"
                data-size="small"
                onClick={park}
              >
                あとで続ける
              </button>
            ) : null}
            <button
              type="button"
              className="mac-button"
              data-size="small"
              onClick={discard}
            >
              書きかけの回答を破棄
            </button>
          </div>
        </div>
      )}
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
          attach={(files) => {
            // Each picture placed in the words, where the person can move
            // it and say what it shows: main sends none the words do not
            // place (`checkPlacedPictures`).
            pictures.attach(files, (names) => {
              setSent(false);
              setText((current) => withPictureReferences(current, names));
            });
          }}
          remove={(image) => {
            pictures.remove(image);
            setText((current) => withoutPictureReference(current, image.label));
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
          {...(props.workspaceId === undefined
            ? {}
            : { workspaceId: props.workspaceId })}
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
  gone,
  actions,
  entries,
  onAnswered,
  onSettled,
  workspaceId,
}: {
  readonly task: TaskWire;
  /** The task's Workspace on this Mac: where dropped files are copied (`TaskComposer`). */
  readonly workspaceId?: string;
  readonly question: EscalationWire | undefined;
  /** Why `question` cannot take the answer now (`answerSubject`). */
  readonly gone?: AnswerGone;
  /** The person sent, discarded or put aside the answer. */
  readonly onSettled?: () => void;
  /** The trouble the popover is about: its special actions, as quick replies. */
  readonly actions?: readonly SpecialAction[];
  /** The task's extensions' entries (`taskEntryButtons`), beside its quick replies. */
  readonly entries?: readonly ReactElement[];
  readonly onAnswered: (taskId: number) => void;
}) {
  // A done task takes no words: its entries are the row alone.
  if (question === undefined && task.done !== undefined)
    return entries === undefined || entries.length === 0 ? null : (
      <div className="orchestrator-popover-foot">
        <Answers
          className="orchestrator-options"
          by={{ contribution: entries }}
        />
      </div>
    );
  return (
    <div className="orchestrator-popover-foot">
      {question !== undefined ? (
        <TaskComposer
          key={`answer ${String(question.id)}`}
          question={question}
          {...(workspaceId === undefined ? {} : { workspaceId })}
          {...(entries === undefined ? {} : { entries })}
          {...(gone === undefined ? {} : { gone })}
          onAnswered={onAnswered}
          {...(onSettled === undefined ? {} : { onSettled })}
        />
      ) : (
        <TaskComposer
          key="instruct"
          task={task}
          {...(workspaceId === undefined ? {} : { workspaceId })}
          {...(actions === undefined ? {} : { actions })}
          {...(entries === undefined ? {} : { entries })}
        />
      )}
    </div>
  );
}
