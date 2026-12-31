/**
 * What the person writes on the board: the answer to an escalation, and an
 * instruction about a task (`docs/orchestrator.md`, "The task popover's
 * composer" and "Pictures with the person's words").
 *
 * It is the conversation's composer (`conversation/MessageBox.tsx`); only where
 * the message goes differs.
 */

import type { AnswerSubject } from "./orchestratorMemory.js";
import { useVoiceHere } from "../conversation/FieldDictation";
import type { TaskId, WorkspaceId } from "../../model/ids";
import { agentById } from "../../ipc/snapshotReading";
import { AnswerRow } from "../components/shell/Answers";
import { escalationRef } from "../../model/raised";
import { taskMark } from "../../model/orchestrationNumbers";
import { useEffect, useRef, useState, type ReactElement } from "react";
import type { CredentialQuestionWire } from "../../ipc/appShell";
import type { EscalationWire, TaskWire } from "../../ipc/orchestratorBoard";
import type { PictureUpload } from "../../ipc/orchestrator";
import {
  unlessSent,
  draftOf,
  type BoardDraftFor,
  saysNothing,
} from "../../model/draft";
import { draftHere, wordsWritten } from "../draftBook";
import { KIND_CARDS } from "../../model/escalationKinds";
import { picturesUnread } from "../../model/escalations";
import {
  withoutPictureReference,
  withPictureReferences,
} from "../../model/escalationVisuals";
import { MessageBox } from "../conversation/MessageBox";
import { pressFocusesField } from "../conversation/fieldClick";
import { failureWords } from "../failure";
import { useModel } from "../model/documentModel";
import { CredentialQuestionForm } from "../conversation/CredentialQuestionCard";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { useBoardDraft, useBoardDrafts } from "./boardDrafts";
import { memory, type AnswerGone } from "./orchestratorMemory";
import type { SpecialAction } from "./OrchestratorReport";
import { ThreadActions } from "./orchestratorRichText";
import { QuickReplies, quickReplyCount } from "./QuickReplies";
import { uploadOf, usePictures } from "./messagePictures";
import { keptClear } from "../toasts/clearPlaces";
import { RUNG_WORDS } from "../../model/row.js";

const NOT_SENT = "この回答は送られていません。";

function goneWords(question: EscalationWire, gone: AnswerGone): string {
  const name = escalationRef(question.number);
  switch (gone) {
    case "held":
      return `${name} はいま保留中です（このタスクでより優先するものが上がりました）。書きかけの回答は残してあり、${name} がまた表示されたら送れます。`;
    case "answered":
      return `${name} はほかで回答されました。${NOT_SENT}`;
    case "withdrawn":
      return `${name} は取り下げられました。${NOT_SENT}`;
  }
}

/**
 * The one composer of a task. With a `question` it writes the answer to it,
 * else the instruction about `task`, to whoever main says receives it
 * (`TaskWire.instructTo`).
 *
 * Each keeps its own unsent words and pictures (`draftBook.ts`), so whoever
 * draws it keys it by which it is.
 */
export function TaskComposer(props: TaskComposerProps) {
  const drafts = useBoardDrafts();
  const credential = useCredentialQuestion(props.question);
  if (credential !== undefined)
    return <CredentialAnswer question={credential} />;
  return drafts ? <ComposerOfTask {...props} /> : null;
}

function useCredentialQuestion(
  escalation: EscalationWire | undefined,
): CredentialQuestionWire | undefined {
  const agentId = escalation?.agentId;
  const id = escalation?.credentialQuestion;
  return useModel(["snapshot"], ({ snapshot }) =>
    id === undefined
      ? undefined
      : agentById(snapshot, agentId)?.credentialQuestions?.find(
          (one) => one.id === id,
        ),
  );
}

/**
 * The same question by the same call as on the card in the member's
 * conversation: what is typed goes to main with the answer and never into the
 * escalation, whose answer is kept and read by the leader.
 */
function CredentialAnswer({
  question,
}: {
  readonly question: CredentialQuestionWire;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  return (
    <div className="orchestrator-composer" ref={keptClear}>
      <CredentialQuestionForm
        key={question.id}
        question={question}
        answer={(id, answer) =>
          shellBridge().answerCredentialQuestion(id, answer)
        }
        reportFailure={reportFailure}
      />
    </div>
  );
}

export interface AnsweringProps extends AnswerSubject {
  /** The task's extensions' (`taskEntryButtons`). */
  readonly entries?: readonly ReactElement[];
  /** The answer was sent: at the click, not its round trip. */
  readonly onAnswered?: (taskId: TaskId) => void;
  /** What the task's composer answers may move (`answerSubject`). */
  readonly onSettled?: () => void;
}

interface WritingProps {
  readonly question?: undefined;
  readonly task: TaskWire;
  readonly actions?: readonly SpecialAction[];
  readonly entries?: AnsweringProps["entries"];
}

type TaskComposerProps = {
  /**
   * The task's Workspace on this Mac (`taskLinkTarget`): where files
   * dropped on the box are copied when the person chooses so. None:
   * that choice says why it cannot be made.
   */
  readonly workspaceId?: WorkspaceId;
  /** Its field has the keys of what it is drawn in (`data-focus-home`). */
  readonly home?: true;
} & (AnsweringProps | WritingProps);

function ComposerOfTask(props: TaskComposerProps) {
  const question = props.question;
  const task = props.question === undefined ? props.task : undefined;
  const actions = props.question === undefined ? (props.actions ?? []) : [];
  const entries = props.entries ?? [];
  const onAnswered =
    props.question === undefined ? undefined : props.onAnswered;
  const gone = props.question === undefined ? undefined : props.gone;
  const onSettled = props.question === undefined ? undefined : props.onSettled;
  const reportFailure = useAgentsPart("reportFailure");
  const voice = useVoiceHere();
  // Main keeps the unsent words over a restart, and the page's book has them
  // for the pane's return (`draftBook.ts`).
  const draft: BoardDraftFor =
    props.question === undefined
      ? { kind: "instruction", taskId: props.task.id }
      : {
          kind: "escalation",
          escalationId: props.question.id,
          taskId: props.question.taskId,
        };
  const [text, setText] = useState(() => draftHere(draft).words);
  const troubles = (task?.troubles ?? []).map((one) => one.id);
  const [sentTo, setSentTo] = useState(() =>
    task === undefined ? undefined : memory.instructed.get(task.id),
  );
  // It went about what stood then: under a trouble raised since it would
  // read as that one's answer.
  const sent = sentTo !== undefined && troubles.every((id) => sentTo.has(id));
  const setSent = (value: boolean) => {
    if (task === undefined) return;
    const to = value ? new Set(troubles) : undefined;
    if (to === undefined) memory.instructed.delete(task.id);
    else memory.instructed.set(task.id, to);
    setSentTo(to);
  };
  const asks = question !== undefined;
  const { over, flush } = useBoardDraft(draft, text, setText);
  const pictures = usePictures(draft);
  const [sending, setSending] = useState(false);
  // The question is kept as it is now (`answerSubject`): held, it is not on the
  // board.
  const written = text !== "" || pictures.images.length > 0;
  useEffect(() => {
    if (question === undefined || !written) return;
    memory.questions.set(question.id, question);
    memory.parked.delete(question.id);
  }, [question, written, text]);
  const discard = () => {
    if (question === undefined) return;
    over();
    for (const image of pictures.images) pictures.remove(image);
    setText("");
    onSettled?.();
  };
  /** Kept for when its question stands again. */
  const park = () => {
    if (question === undefined) return;
    memory.parked.add(question.id);
    onSettled?.();
  };
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement | null>(null);
  const buttonsOnly =
    question === undefined ? undefined : KIND_CARDS[question.kind].buttonsOnly;
  const canSend = asks
    ? text.trim() !== "" && !sending && gone === undefined
    : !saysNothing(text, pictures.images) && !sending;
  const held = sending || gone !== undefined;
  const send = (words: string, choice?: string) => {
    if (held) return;
    if (asks ? words.trim() === "" : !canSend) return;
    setSending(true);
    setFailed(undefined);
    setSent(false);
    const going = pictures.pictures;
    let uploads: readonly PictureUpload[];
    try {
      uploads = going.map((one) => uploadOf(one.image));
    } catch (error: unknown) {
      setSending(false);
      setFailed(failureWords(error));
      return;
    }
    // It goes at the click: the words are no longer what the composer is about
    // (the board shows its question answered, and that is not news), nor left
    // unsent by a task that ends with them. A send that fails puts them back,
    // in the book directly: the field may be gone by then.
    pictures.going();
    // Main has the words as they go, and ends the draft with them
    // (`Drafts.carried`).
    flush();
    wordsWritten(draft, "");
    const asked =
      props.question !== undefined
        ? shellBridge().answerEscalation(
            props.question.id,
            words,
            choice,
            uploads,
          )
        : shellBridge().sendOrchestratorInstruction(
            props.task.id,
            words.trim(),
            uploads,
          );
    void asked
      .then(
        () => {
          // Another may have been begun in a composer opened since.
          if (draftHere(draft).words === "") over();
          setText(unlessSent(text));
          setSent(true);
          pictures.sent(going);
        },
        (error: unknown) => {
          // Said where the person is now, and here: the words and
          // pictures are kept.
          const now = draftHere(draft).words;
          if (!now.includes(text)) wordsWritten(draft, draftOf([text, now]));
          pictures.back(going);
          setFailed(failureWords(error));
          reportFailure(error);
        },
      )
      .finally(() => {
        setSending(false);
      });
    if (question !== undefined) onAnswered?.(question.taskId);
  };
  const name =
    props.question === undefined
      ? taskMark(props.task.number)
      : escalationRef(props.question.number);
  const choices = quickReplyCount(question, actions);
  return (
    <div
      className="orchestrator-composer conversation-composer"
      ref={keptClear}
      // The frame's padding and the gaps around the quick replies are the
      // field's: a press there writes, one on a quick reply or Send does not.
      onMouseDown={(event) => {
        pressFocusesField(event, input.current);
      }}
    >
      <QuickReplies
        question={question}
        actions={actions}
        entries={entries}
        held={held}
        refusal={(option) =>
          question === undefined
            ? undefined
            : picturesUnread(
                question.kind,
                { option, markdown: text },
                pictures.images.map((one) => one.label),
              )
        }
        onOption={(option) => {
          send(text.trim() === "" ? option : text, option);
        }}
        onProblem={setFailed}
      />
      {question === undefined || gone === undefined ? null : (
        <div className="orchestrator-composer-gone" role="status">
          <p>{goneWords(question, gone)}</p>
          <AnswerRow
            by={{
              alternative:
                gone === "held" ? (
                  <button
                    type="button"
                    className="mac-button"
                    data-size="small"
                    onClick={park}
                  >
                    あとで続ける
                  </button>
                ) : undefined,
              destructive: (
                <button
                  type="button"
                  className="mac-button"
                  data-size="small"
                  onClick={discard}
                >
                  書きかけの回答を破棄
                </button>
              ),
            }}
          />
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
      {buttonsOnly !== undefined ? (
        <p className="orchestrator-composer-note">{buttonsOnly}</p>
      ) : (
        <ThreadActions>
          <MessageBox
            field={input}
            text={text}
            setText={(value) => {
              setSent(false);
              setText(value);
            }}
            pictures={{
              images: pictures.images,
              notKept: pictures.notKept,
              attach: (files) => {
                // Main sends none the words do not place
                // (`checkPlacedPictures`).
                pictures.attach(files, (names) => {
                  setSent(false);
                  setText((current) => withPictureReferences(current, names));
                });
              },
              remove: (image) => {
                pictures.remove(image);
                setText((current) =>
                  withoutPictureReference(current, image.label),
                );
                input.current?.focus();
              },
            }}
            label={asks ? `${name} への回答` : `${name} についての指示`}
            placeholder={
              asks
                ? choices > 0
                  ? "上から選ぶか、回答を入力…"
                  : "回答を入力…"
                : `${choices > 0 ? "上から選ぶか、" : ""}${name} の${RUNG_WORDS[task?.instructTo === "leader" ? "leader" : "member"]}に指示`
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
            {...(props.home === undefined
              ? {}
              : { fieldProps: { "data-focus-home": "" } })}
            {...(props.workspaceId === undefined
              ? {}
              : { workspaceId: props.workspaceId })}
          />
        </ThreadActions>
      )}
    </div>
  );
}

export function PopoverFoot({
  task,
  question,
  gone,
  actions,
  entries,
  onAnswered,
  onSettled,
  workspaceId,
}: Pick<TaskComposerProps, "workspaceId"> &
  Omit<AnsweringProps, "question" | "onAnswered"> &
  Pick<WritingProps, "task" | "actions"> & {
    readonly question: EscalationWire | undefined;
    readonly onAnswered: AnsweringProps["onAnswered"];
  }) {
  return (
    <div className="orchestrator-popover-foot">
      {question !== undefined ? (
        <TaskComposer
          key={`answer ${String(question.id)}`}
          home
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
          home
          task={task}
          {...(workspaceId === undefined ? {} : { workspaceId })}
          {...(actions === undefined ? {} : { actions })}
          {...(entries === undefined ? {} : { entries })}
        />
      )}
    </div>
  );
}
