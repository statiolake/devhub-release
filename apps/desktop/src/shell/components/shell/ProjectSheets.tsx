/**
 * The two sheets behind the picker's fixed entries: make a project, or clone
 * one. Main makes the directory and opens it, in one call.
 *
 * **Both are pickers**, including the questions with nothing to pick from: a
 * pinned row means "the thing typed above".
 *
 * **A failure keeps the sheet.** "That folder already exists", "Repository not
 * found": these are answered by editing the field that is still on screen, so
 * the reason is under it. In the window's failure area it would be somewhere
 * the person cannot act on it, and on this page (the modal layer) nothing would
 * draw it at all.
 */

import type { PickerProps } from "./Picker";
import { useAskedAgain } from "./useAskedAgain";
import { CLONE_A_PROJECT, NEW_PROJECT } from "./workspacePickerRows";
import { useEffect, useState } from "react";
import { cloneTarget, typedIn, type CloneLogin } from "../../../model/projects";
import { failureWords } from "../../failure";
import { usePicker } from "../../picker/PickerContext";
import {
  cloneParentList,
  cloneParentOf,
  cloneTitle,
  CHOOSE_THE_PARENT,
} from "./cloneDestination";
import { Picker } from "./Picker";
import type { FoundFolders, AgentToStart } from "../../../ipc/workspaceOpening";
import { useReading, type PageReading } from "../../useReading";

function useDefaultDirectory(): Pick<PageReading, "failure"> & {
  readonly directory: string | undefined;
} {
  const { projectDefaultDirectory } = usePicker();
  const [directory, setDirectory] = useState<string>();
  const { failure } = useReading(projectDefaultDirectory, setDirectory);
  return { directory, failure };
}

/**
 * Asked once when the sheet opens. Until the answer arrives the login is
 * `pending`: a default of "not signed in" would put a sentence about `gh auth
 * login` in front of somebody who is signed in perfectly well.
 */
function useGitHubLogin(): CloneLogin {
  const { githubLogin } = usePicker();
  const [login, setLogin] = useState<CloneLogin>({ kind: "pending" });
  // `gh` not answering at all is the same kind of fact as `gh` saying it is
  // signed out, and the preview line says either.
  const { failure } = useReading(githubLogin, setLogin);
  return failure === undefined ? login : { kind: "unknown", reason: failure };
}

export interface ProjectSheetProps extends Pick<PickerProps, "step"> {
  /**
   * What was already typed when this sheet was asked for: a person who typed
   * `devhub` into the workspace picker and then took "Clone Project…" has
   * already answered the first question. The Clone sheet reads it as a
   * repository, the New Project sheet as the name of a folder.
   */
  readonly initialQuery?: string;
  /**
   * The agent profile to start once the folder exists, when the person opened
   * it with Command. "Clone it and start an agent in it" is one act of main's:
   * a sheet that started the agent itself would have to find the workspace the
   * opening produced.
   */
  readonly withAgent?: AgentToStart;
  readonly onDismiss: () => void;
}

const CREATE_TYPED = "devhub:create-typed";
const CLONE_TYPED_SPEC = "devhub:clone-typed-spec";

export function NewProjectSheet({
  initialQuery = "",
  step,
  withAgent,
  onDismiss,
}: ProjectSheetProps) {
  const { createProject } = usePicker();
  const { directory: defaultDirectory, failure: unread } =
    useDefaultDirectory();
  const { attempt, problem, typed, askAgain } = useAskedAgain();

  // Whatever was already typed is the name of this one.
  const start =
    defaultDirectory === undefined
      ? undefined
      : initialQuery.length > 0
        ? typedIn(defaultDirectory, initialQuery)
        : `${defaultDirectory}/`;

  return (
    <Picker
      preview={{ kind: "none" }}
      key={`${start ?? ""}:${String(attempt)}`}
      title={NEW_PROJECT}
      question={undefined}
      step={step}
      initialQuery={typed ?? start ?? ""}
      items={[]}
      waiting={
        defaultDirectory === undefined && unread === undefined
          ? "プロジェクトを置くフォルダを読み込み中…"
          : undefined
      }
      pinned={[
        {
          id: CREATE_TYPED,
          label: "このフォルダを作成して開く",
          english: "Create This Folder and Open It",
          needsQuery: true,
        },
      ]}
      problem={problem ?? unread}
      onChoose={(choice) => {
        void createProject(choice.query, withAgent).then(
          onDismiss,
          (error: unknown) => {
            askAgain(failureWords(error), choice.query);
          },
        );
      }}
      onCancel={onDismiss}
    />
  );
}

/**
 * Clone: which repository, then where it goes.
 *
 * The second question is the Issue assignment wizard's step, with the same rows
 * (`cloneDestination.ts`): the folders this person keeps projects in.
 *
 * **The preview is why this is not on the wizard runner.** A step there hands
 * the runner one prompt and waits, so what it asks cannot change while it is
 * being answered; this row's second line changes on every keystroke. The rules
 * the runner keeps are kept here: the two questions are one Escape apart, and a
 * refusal asks again the question that caused it.
 */
export function CloneProjectSheet({
  initialQuery = "",
  step,
  withAgent,
  onDismiss,
}: ProjectSheetProps) {
  const { cloneProject, cloneParentDirectories } = usePicker();
  const login = useGitHubLogin();
  const [asking, setAsking] = useState<"repository" | "where">("repository");
  const [typed, setTyped] = useState(initialQuery);
  const [draft, setDraft] = useState(initialQuery);
  const [parents, setParents] = useState<FoundFolders>();
  const { attempt, problem, askAgain, say } = useAskedAgain();

  // Asked for when the sheet opens, not when the second question is reached:
  // the person is naming a repository for those seconds.
  //
  // A walk that did not finish is no rows: the folder is typed and the pinned
  // row takes it. The refusal is drawn here, because on this page nothing draws
  // the window's failure area.
  useEffect(() => {
    const abandon = new AbortController();
    void cloneParentDirectories(abandon.signal).then(
      (found) => {
        if (!abandon.signal.aborted) setParents(found);
      },
      (error: unknown) => {
        if (abandon.signal.aborted) return;
        setParents({ folders: [], unanswered: undefined });
        say(failureWords(error));
      },
    );
    // The signal tells main to stop the walk, rather than merely stopping the
    // listening.
    return () => {
      abandon.abort();
    };
  }, [cloneParentDirectories, say]);

  const previewed = cloneTarget(draft, login);
  const committed = cloneTarget(typed, login);
  const name = committed.kind === "clone" ? committed.name : undefined;

  if (asking === "repository") {
    return (
      <Picker
        preview={{ kind: "none" }}
        key={`repository:${String(attempt)}`}
        title={CLONE_A_PROJECT}
        question={undefined}
        step={step}
        // The form a person is least likely to guess: a name on its own is
        // their own repository.
        placeholder="owner/repo"
        initialQuery={typed}
        items={[]}
        // Live, so the second line answers "which repository did you read that
        // as?" while there is still time to disagree with it.
        onQueryChange={setDraft}
        queryDelayMs={0}
        pinned={
          previewed.kind === "clone"
            ? [
                {
                  id: CLONE_TYPED_SPEC,
                  label: "クローンする",
                  english: "Clone",
                  detail: `${previewed.url} を ${previewed.name} としてクローン`,
                  needsQuery: true,
                },
              ]
            : []
        }
        // No row to take while it cannot be read, rather than a row that exists
        // only to refuse.
        note={previewed.kind === "unreadable" ? previewed.reason : undefined}
        problem={problem}
        onChoose={(choice) => {
          setTyped(choice.query);
          say(undefined);
          setAsking("where");
        }}
        onCancel={onDismiss}
      />
    );
  }

  return (
    <Picker
      preview={{ kind: "none" }}
      key={`where:${String(attempt)}`}
      title={cloneTitle(name)}
      question={CHOOSE_THE_PARENT}
      step={step === undefined ? undefined : step + 1}
      // No starting value: the field filters the rows, so a path put there
      // first would hide the list it is meant to search. Where projects go
      // is a row — main adds it when the sources imply no folders.
      {...cloneParentList(parents?.folders ?? [], name)}
      waiting={
        parents === undefined ? "クローン先の候補を読み込み中…" : undefined
      }
      note={parents?.unanswered?.shown}
      problem={problem}
      onChoose={(choice) => {
        if (committed.kind !== "clone") return;
        const parent = cloneParentOf(choice);
        void cloneProject(committed.url, parent, withAgent).then(
          onDismiss,
          (error: unknown) => {
            askAgain(failureWords(error));
          },
        );
      }}
      onCancel={() => {
        // Back to the repository, not out of the sheet: Escape undoes a step
        // wherever DevHub asks more than one.
        say(undefined);
        setAsking("repository");
      }}
    />
  );
}
