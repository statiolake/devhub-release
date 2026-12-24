/**
 * What the questions page holds, and the whole of it.
 *
 * The projection the sheets read, the agent profiles and actions they offer,
 * every way of starting a Workspace, the two ends of a reviewed message, and
 * the confirmation this page is the one place in DevHub that can both show and
 * answer. Nothing else — no repository status, no window title, no notices: a
 * sheet draws none of them, and no appearance: the monospace family a
 * reviewed message is set in is the document's (`installMonoFont` in
 * `main.tsx`), not this context's. See
 * `PickerBridge` in `ipc/contract.ts` and `preload/picker.ts`.
 *
 * The modal *set* is not here. It is subscribed to as `PickerApp`'s module is
 * evaluated, because main publishes it from the page's `did-finish-load` —
 * before any React effect has run, which is why the first modal of a session
 * used to be pushed to nobody at all.
 */

import type { GitHubLogin } from "../../model/github";
import type { SshConfigHost } from "../../model/sshConfig";
import type { RequestedLocation } from "../../model/location";
import type { SessionId } from "../../model/ids";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  AgentProfilesWire,
  AppIntentWire,
  AppLoadState,
  AppOutcomeWire,
} from "../../ipc/appShell";
import type {
  PastSessionWire,
  SessionPreviewLineWire,
} from "../../ipc/sessions";
import type { ResumeElsewhere } from "../../ipc/picker";
import type {
  AssignmentBranchWire,
  BranchListWire,
  IssueAssignment,
  IssueFolderRequest,
  FoundClones,
  FoundFolders,
  OriginFetchWire,
  WorkspacePickerCandidate,
  WorkspacePickerEvent,
  AgentLaunch,
} from "../../ipc/workspaceOpening";
import type { AgentActionWire } from "../../ipc/agentActions";
import { shellBridge } from "../window/bridge";
import {
  documentModel,
  useModel,
  type PendingConfirmation,
} from "../model/documentModel";

export interface PickerValue {
  readonly state: AppLoadState;
  readonly dispatch: (
    intent: AppIntentWire,
  ) => Promise<AppOutcomeWire | undefined>;
  readonly reportFailure: (error: unknown) => void;
  readonly agentProfiles: AgentProfilesWire;

  readonly pickerCandidates: readonly WorkspacePickerCandidate[];
  readonly pickerBusy: boolean;
  /** How many sources the last picker run asked; undefined before the first. */
  readonly pickerSourceCount: number | undefined;
  /** How many folders the last run found and had no room for. */
  readonly pickerLeftOut: number;
  /** Which sources did not answer the last run, why, and what to do. */
  readonly pickerUnanswered: string | undefined;
  readonly startWorkspacePicker: (query?: string) => Promise<void>;
  readonly cancelWorkspacePicker: () => Promise<void>;
  /**
   * Open the folder a picker row named — making it first when the row said it
   * is not there yet, which only a date source's row ever does.
   */
  readonly selectWorkspacePicker: (
    path: string,
    create: boolean,
    withAgent?: AgentLaunch,
  ) => Promise<AppOutcomeWire | undefined>;
  /** The system's own dialog for a folder; absent where it cannot be shown. */
  readonly chooseWorkspaceFolder:
    | (() => Promise<string | undefined>)
    | undefined;
  /** The selection's repository's branches, for the workspace picker's branch rows. */
  readonly listSelectionBranches: () => Promise<BranchListWire | undefined>;
  /**
   * A branch row taken: its worktree opened, or made for it and opened.
   * `create`: the New Branch row, a branch started when it is nowhere yet;
   * `listed`: the folder the row had it checked out in.
   */
  readonly openBranchWorkspace: (
    place: RequestedLocation,
    branch: string,
    create: boolean,
    withAgent?: AgentLaunch,
    listed?: string,
  ) => Promise<AppOutcomeWire>;
  /** The machines `~/.ssh/config` names, read fresh when the picker opens. */
  readonly listSshHosts: () => Promise<readonly SshConfigHost[]>;
  /** Open a folder on another machine as a Workspace. */
  readonly openSshWorkspace: (
    host: string,
    path: string,
    withAgent?: AgentLaunch,
  ) => Promise<AppOutcomeWire | undefined>;
  /** Make a folder and open it. Throws what to do about it when it cannot. */
  readonly createProject: (
    path: string,
    withAgent?: AgentLaunch,
  ) => Promise<AppOutcomeWire>;
  /** Clone into `parentDirectory` and open what git made. Throws git's reason. */
  readonly cloneProject: (
    url: string,
    parentDirectory: string,
    withAgent?: AgentLaunch,
  ) => Promise<AppOutcomeWire>;
  readonly projectDefaultDirectory: () => Promise<string>;
  /** Where a clone could go: the parents of everything the sources find. */
  readonly cloneParentDirectories: (
    signal?: AbortSignal,
  ) => Promise<FoundFolders>;
  /**
   * Which GitHub account this machine is signed in as, so a bare repository
   * name means what `gh repo clone` would mean by it. Answers with the reason
   * rather than throwing when it cannot say.
   */
  readonly githubLogin: () => Promise<GitHubLogin>;
  /**
   * The four steps of assigning an Issue. Each throws what to do about it when
   * it fails, because each is answered by re-asking the question that led to
   * it — which is the wizard's rule, not a special case for these.
   */
  readonly findIssueRepositories: (
    issueUrl: string,
    /**
     * Stops the lookup in main, and the `gh` or `git` it started with it.
     *
     * Here rather than on a separate `cancel…()` the caller has to remember to
     * pair with this one: the signal arrives with the call it belongs to, so
     * there is no way to start a lookup and forget how to stop it.
     */
    signal?: AbortSignal,
  ) => Promise<FoundClones>;
  readonly cloneRepository: (
    url: string,
    parentDirectory: string,
    /** The step was left. The clone goes on, and main says how it ended. */
    signal?: AbortSignal,
  ) => Promise<string>;
  readonly assignmentBranch: (
    url: string,
    place: RequestedLocation,
    signal?: AbortSignal,
  ) => Promise<AssignmentBranchWire>;
  /**
   * Fetch the clone's `origin` once, before the branch is asked about; see
   * `fetchForAssignment`. Escape stops it.
   */
  readonly fetchForAssignment: (
    place: RequestedLocation,
    signal?: AbortSignal,
  ) => Promise<OriginFetchWire>;
  /** The folder first, made or found and not opened; see `IssueFolderRequest`. */
  readonly prepareIssueFolder: (
    request: IssueFolderRequest,
    /** The step was left. It goes on, and main says how it ended. */
    signal?: AbortSignal,
  ) => Promise<RequestedLocation>;
  readonly assignIssue: (request: IssueAssignment) => Promise<AppOutcomeWire>;
  /** The profiles whose command is not on this machine, by id: why, and how to get it. */
  readonly missingAgentClis: () => Promise<Readonly<Record<string, string>>>;
  /**
   * The earlier sessions of a profile's CLI that ran in `place`, newest
   * first. Throws the reason they cannot be listed.
   */
  readonly listAgentSessions: (
    place: RequestedLocation,
    profileId: string,
  ) => Promise<readonly PastSessionWire[]>;
  /** The last exchanges of one of them. Throws the reason it cannot read them. */
  readonly previewAgentSession: (
    place: RequestedLocation,
    profileId: string,
    session: SessionId,
    cwd: string,
  ) => Promise<readonly SessionPreviewLineWire[]>;
  /** An earlier session of another worktree, gone on with in that worktree. */
  readonly resumeSessionElsewhere: (
    request: ResumeElsewhere,
  ) => Promise<AppOutcomeWire>;

  /** The ways of starting an agent on an Issue, as Settings lists them. */
  readonly agentActions: () => Promise<readonly AgentActionWire[]>;
  /** Say one of them to a running agent. Queued, not sent. */
  readonly runAgentAction: (
    agentId: string,
    actionId: string,
  ) => Promise<AppOutcomeWire>;
  /**
   * The wording, as the person settled on it. Confirming does not send it.
   *
   * What it removes is the queue's reason for refusing; when the text actually
   * goes is still the idle gate's decision, and may already have been reached.
   */
  readonly confirmInjection: (
    agentId: string,
    injectionId: string,
    text: string,
  ) => Promise<AppOutcomeWire>;
  /** Drop a queued message without sending it. The agent keeps running. */
  readonly cancelInjection: (
    agentId: string,
    injectionId: string,
  ) => Promise<AppOutcomeWire>;
  /**
   * Answer the three-way question about a worktree main is closing.
   *
   * The page answers a question main asked. It does not decide `--force`, and
   * it does not carry out either answer itself. Throws git's reason.
   */
  readonly answerWorktreeClose: (
    workspaceId: string,
    answer: "close" | "delete",
  ) => Promise<AppOutcomeWire>;

  readonly pendingConfirmation: PendingConfirmation | null;
  /**
   * Answer the pending confirmation. The question is over once it is
   * answered, whatever became of the answer.
   *
   * Main takes a confirmation once: the answer consumes it and then the act
   * runs, so an act that failed has used it up, and answering the same
   * question again could only be refused ("The requested action is not
   * available" — what a failed Restart Session answered a second time). What
   * went wrong goes to the page's root like every other failure; asking
   * again is doing the thing again, which asks afresh.
   */
  /** The answer that goes on; `save`: with the unsaved files written first. */
  readonly confirmPending: (save?: boolean) => Promise<void>;
  readonly dismissCloseConfirmation: () => void;
  /** Take on a confirmation main raised, as if it had been raised here. */
  readonly adoptConfirmation: (confirmation: PendingConfirmation) => void;
}

export const PickerContext = createContext<PickerValue | null>(null);

export function usePicker(): PickerValue {
  const value = useContext(PickerContext);
  if (!value) {
    throw new Error("usePicker must be used inside PickerProvider");
  }
  return value;
}

/** A state (`ipc/calls.ts`) as it stands, for a question that asks for it once. */
function asItStands<T>(
  listen: (listener: (value: T) => void) => () => void,
): Promise<T> {
  return new Promise((resolve) => {
    const stop = listen((value) => {
      stop();
      resolve(value);
    });
  });
}

export function PickerProvider({
  children,
  folderChooser = true,
}: {
  children: ReactNode;
  folderChooser?: boolean;
}) {
  const bridge = useMemo(() => shellBridge(), []);
  const model = documentModel(bridge);
  const reportFailure = model.raise;

  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingConfirmation | null>(null);
  /**
   * One answer at a time, and the whole of what that costs.
   *
   * A ref rather than state, because nothing draws it: the picker that asks
   * the question shows the wait on the row that was taken. This only stops a
   * second Return from sending main a confirmation it has already consumed.
   */
  const confirmationBusyRef = useRef(false);

  // The sheet is drawn *here*, so a confirmation is held right here: this is
  // the one page in DevHub where a question can be both seen and answered.
  const snapshot = useModel(["snapshot"], (one) => one.snapshot);
  const state = useMemo<AppLoadState>(
    () =>
      snapshot === undefined
        ? { status: "loading" }
        : { status: "ready", snapshot },
    [snapshot],
  );
  const dispatch = useCallback(
    (intent: AppIntentWire) => model.dispatch(intent, setPendingConfirmation),
    [model],
  );
  const applySnapshot = model.applySnapshot;
  const agentProfiles = useModel(["agentProfiles"], (one) => one.agentProfiles);
  const picker = useWorkspacePickerRun(bridge, reportFailure);

  /**
   * Every way of opening a Workspace ends the same way.
   *
   * The snapshot that came back is applied the way the picker's own selection
   * is, and the search that was running is over because what it was searching
   * for has been found. Neither of the project sheets reports its own failure:
   * the sheet is still on screen when it fails and is where the person is
   * going to correct the URL or the path.
   */
  const applyOpening = useCallback(
    (outcome: AppOutcomeWire) => {
      applySnapshot(outcome.snapshot);
      picker.settle();
      return outcome;
    },
    [applySnapshot, picker],
  );

  const confirmPending = useCallback(
    async (save = false): Promise<void> => {
      if (!pendingConfirmation || confirmationBusyRef.current) return;
      confirmationBusyRef.current = true;
      const confirmationId = pendingConfirmation.confirmationId;
      try {
        // One answer per purpose, and every purpose has one. There used to be a
        // guard above this that cleared the confirmation and reported *success*
        // when an `agent_close` had no Agent id — so main's one-shot confirmation
        // was stranded, the Agent was not closed, and the sheet closed as
        // though it had been. The purpose carries its subject now, and there is
        // no such state left to guard.
        await dispatch(
          confirmIntent(pendingConfirmation.purpose.kind, confirmationId, save),
        );
      } finally {
        confirmationBusyRef.current = false;
        setPendingConfirmation((current) =>
          current?.confirmationId === confirmationId ? null : current,
        );
      }
    },
    [dispatch, pendingConfirmation],
  );

  const adoptConfirmation = useCallback((confirmation: PendingConfirmation) => {
    setPendingConfirmation((current) =>
      current?.confirmationId === confirmation.confirmationId
        ? current
        : confirmation,
    );
  }, []);

  const value = useMemo<PickerValue>(
    () => ({
      state,
      dispatch,
      reportFailure,
      agentProfiles,

      pickerCandidates: picker.candidates,
      pickerBusy: picker.busy,
      pickerSourceCount: picker.sourceCount,
      pickerLeftOut: picker.leftOut,
      pickerUnanswered: picker.unanswered,
      startWorkspacePicker: picker.start,
      cancelWorkspacePicker: picker.cancel,
      selectWorkspacePicker: async (path, create, withAgent) =>
        applyOpening(
          await bridge.selectWorkspacePicker(path, create, withAgent),
        ),
      chooseWorkspaceFolder: folderChooser
        ? () => bridge.chooseWorkspaceFolder()
        : undefined,
      listSelectionBranches: () => bridge.listSelectionBranches(),
      openBranchWorkspace: async (place, branch, create, withAgent, listed) =>
        applyOpening(
          await bridge.openBranchWorkspace(
            place,
            branch,
            create,
            withAgent,
            listed,
          ),
        ),
      listSshHosts: () => bridge.listSshHosts(),
      openSshWorkspace: async (host, path, withAgent) =>
        applyOpening(await bridge.openSshWorkspace(host, path, withAgent)),
      createProject: async (path, withAgent) =>
        applyOpening(await bridge.createProject(path, withAgent)),
      cloneProject: async (url, parentDirectory, withAgent) =>
        applyOpening(
          await bridge.cloneProject(url, parentDirectory, withAgent),
        ),
      projectDefaultDirectory: () => bridge.projectDefaultDirectory(),
      cloneParentDirectories: (signal) => {
        signal?.addEventListener("abort", () => {
          void bridge.cancelPickerLookup();
        });
        return bridge.cloneParentDirectories();
      },
      githubLogin: () => bridge.githubLogin(),
      findIssueRepositories: (issueUrl, signal) => {
        // Main keeps one lookup and cancels it by name of being the one that is
        // running, so there is nothing to pass and nothing to match up.
        signal?.addEventListener("abort", () => {
          void bridge.cancelPickerLookup();
        });
        return bridge.findIssueRepositories(issueUrl);
      },
      cloneRepository: (url, parentDirectory, signal) => {
        signal?.addEventListener("abort", () => {
          void bridge.leaveSheetAct();
        });
        return bridge.cloneRepository(url, parentDirectory);
      },
      assignmentBranch: (url, place, signal) => {
        signal?.addEventListener("abort", () => {
          void bridge.cancelPickerLookup();
        });
        return bridge.assignmentBranch(url, place);
      },
      fetchForAssignment: (place, signal) => {
        signal?.addEventListener("abort", () => {
          void bridge.cancelPickerLookup();
        });
        return bridge.fetchForAssignment(place);
      },
      prepareIssueFolder: (request, signal) => {
        signal?.addEventListener("abort", () => {
          void bridge.leaveSheetAct();
        });
        return bridge.prepareIssueFolder(request);
      },
      assignIssue: async (request) =>
        applyOpening(await bridge.assignIssue(request)),
      missingAgentClis: () => bridge.missingAgentClis(),
      listAgentSessions: (place, profileId) =>
        bridge.listAgentSessions(place, profileId),
      previewAgentSession: (place, profileId, session, cwd) =>
        bridge.previewAgentSession(place, profileId, session, cwd),
      resumeSessionElsewhere: async (request) =>
        applyOpening(await bridge.resumeSessionElsewhere(request)),

      agentActions: () => asItStands(bridge.onAgentActions),
      runAgentAction: async (agentId, actionId) => {
        const outcome = await bridge.runAgentAction(agentId, actionId);
        applySnapshot(outcome.snapshot);
        return outcome;
      },
      // Confirming and cancelling both change what the agent's row says about
      // its queue — waiting for a prompt, or cancelled — so the page is handed
      // the state that says so rather than finding out on the next poll.
      confirmInjection: async (agentId, injectionId, text) => {
        const outcome = await bridge.confirmInjection(
          agentId,
          injectionId,
          text,
        );
        applySnapshot(outcome.snapshot);
        return outcome;
      },
      cancelInjection: async (agentId, injectionId) => {
        const outcome = await bridge.cancelInjection(agentId, injectionId);
        applySnapshot(outcome.snapshot);
        return outcome;
      },
      answerWorktreeClose: async (workspaceId, answer) => {
        const outcome = await bridge.answerWorktreeClose(workspaceId, answer);
        applySnapshot(outcome.snapshot);
        return outcome;
      },

      pendingConfirmation,
      confirmPending,
      dismissCloseConfirmation: () => {
        setPendingConfirmation(null);
      },
      adoptConfirmation,
    }),
    [
      adoptConfirmation,
      agentProfiles,
      applyOpening,
      applySnapshot,
      bridge,
      confirmPending,
      dispatch,
      folderChooser,
      pendingConfirmation,
      picker,
      reportFailure,
      state,
    ],
  );

  return (
    <PickerContext.Provider value={value}>{children}</PickerContext.Provider>
  );
}

interface WorkspacePickerRun {
  readonly candidates: readonly WorkspacePickerCandidate[];
  readonly busy: boolean;
  readonly sourceCount: number | undefined;
  readonly leftOut: number;
  readonly unanswered: string | undefined;
  readonly start: (query?: string) => Promise<void>;
  readonly cancel: () => Promise<void>;
  /** A Workspace was opened, so whatever was being searched for is found. */
  readonly settle: () => void;
}

/**
 * One run of the workspace search, and what makes it one run.
 *
 * Main streams candidates as it finds them, on a channel that is open before
 * anything has asked for a search — so an event can arrive for an operation
 * this page has not been told the id of yet. Those are buffered, all of them,
 * rather than dropped: that is the difference between a picker that lists what
 * the first source found and one that lists nothing until the second source
 * answers.
 *
 * Everything else here is ordering. A run has an id and a sequence; an event
 * belonging to an earlier run, or arriving out of order within this one, is
 * discarded rather than appended, because a candidate list assembled out of
 * order is a list whose rows move under the pointer.
 */
function useWorkspacePickerRun(
  bridge: ReturnType<typeof shellBridge>,
  reportFailure: (error: unknown) => void,
): WorkspacePickerRun {
  const [candidates, setCandidates] = useState<WorkspacePickerCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  /**
   * How many sources the last run had to ask.
   *
   * Kept because "no sources are configured" and "the sources found nothing"
   * are different things to tell somebody, and the sheet cannot tell them
   * apart from an empty list. `undefined` until a run has started and said.
   */
  const [sourceCount, setSourceCount] = useState<number>();
  /** Main gives a list its first thousand rows and counts the rest. */
  const [leftOut, setLeftOut] = useState(0);
  /** The sources whose folders the list does not have, in the person's words. */
  const [unanswered, setUnanswered] = useState<string>();

  const operation = useRef<string | null>(null);
  const sequence = useRef(-1);
  const startGeneration = useRef(0);
  const buffered = useRef<WorkspacePickerEvent[]>([]);

  const process = useCallback((event: WorkspacePickerEvent) => {
    if (event.operationId !== operation.current) return;
    if (event.kind === "started") {
      sequence.current = event.sequence;
      setCandidates([]);
      setSourceCount(event.sourceCount);
      setLeftOut(0);
      setUnanswered(undefined);
      setBusy(true);
      return;
    }
    if (event.sequence <= sequence.current) return;
    sequence.current = event.sequence;
    if (event.kind === "candidate") {
      setCandidates((current) =>
        current.some((item) => item.path === event.path)
          ? current
          : [...current, event],
      );
    } else if (event.kind === "completed" || event.kind === "cancelled") {
      if (event.kind === "completed") {
        setLeftOut(event.leftOut);
        setUnanswered(event.unanswered?.shown);
      }
      setBusy(false);
    }
  }, []);

  const processRef = useRef(process);
  processRef.current = process;

  // Subscribed once, outside any run: a run's events can begin arriving before
  // the call that started it has answered with its id, and an event with no
  // run to belong to yet is buffered rather than dropped.
  useEffect(
    () =>
      bridge.onWorkspacePicker((event) => {
        if (!operation.current) {
          buffered.current.push(event);
          return;
        }
        processRef.current(event);
      }),
    [bridge],
  );

  const start = useCallback(
    async (query = "") => {
      const generation = ++startGeneration.current;
      setBusy(true);
      setCandidates([]);
      operation.current = null;
      sequence.current = -1;
      buffered.current = [];
      let operationId: string;
      try {
        operationId = await bridge.startWorkspacePicker(query);
      } catch (error: unknown) {
        // Recovers in place: the picker stops claiming to be searching. The
        // failure itself is reported, not explained here.
        if (generation === startGeneration.current) {
          setBusy(false);
          reportFailure(error);
        }
        return;
      }
      if (generation !== startGeneration.current) return;
      operation.current = operationId;
      sequence.current = -1;
      const pending = buffered.current;
      buffered.current = [];
      for (const event of pending) {
        if (event.operationId === operationId) processRef.current(event);
      }
    },
    [bridge, reportFailure],
  );

  const cancel = useCallback(async () => {
    ++startGeneration.current;
    operation.current = null;
    sequence.current = -1;
    buffered.current = [];
    setBusy(false);
    setCandidates([]);
    await bridge.cancelWorkspacePicker();
  }, [bridge]);

  const settle = useCallback(() => {
    setBusy(false);
  }, []);

  return useMemo(
    () => ({
      candidates,
      busy,
      sourceCount,
      leftOut,
      unanswered,
      start,
      cancel,
      settle,
    }),
    [busy, cancel, candidates, leftOut, settle, sourceCount, start, unanswered],
  );
}

/**
 * The answer each kind of question has: Confirm, as main takes it. A
 * Workspace's close has two: with its unsaved files written first (`save`),
 * or as they are.
 */
function confirmIntent(
  purpose: PendingConfirmation["purpose"]["kind"],
  confirmationId: string,
  save: boolean,
): AppIntentWire {
  switch (purpose) {
    case "agent_close":
      return { type: "confirm_close_agent", confirmationId };
    case "agent_restart":
      return { type: "confirm_restart_agent", confirmationId };
    case "workspace_close":
      return {
        type: "confirm_close_workspace",
        confirmationId,
        ...(save ? { save: true } : {}),
      };
  }
}
