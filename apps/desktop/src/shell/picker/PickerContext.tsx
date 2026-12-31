/**
 * What the modal layer's sheets share: the projection they read, the calls
 * they make, and the confirmation, which this is the one place in DevHub that
 * can both show and answer.
 */

import { endsPicker } from "../../ipc/workspaceOpening";
import type { ConfirmationId } from "../../model/ids";
import type { GitHubItem } from "../../model/github";
import type { RequestedLocation } from "../../model/location";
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
  PageIntent,
  AgentProfilesWire,
  AppLoadState,
  AppOutcomeWire,
} from "../../ipc/appShell";
import type { PickerBridge } from "../../ipc/contract";
import type { WindowCalls } from "../model/windowCalls";
import type {
  AssignmentBranchWire,
  IssueFolderRequest,
  FoundClones,
  FoundFolders,
  WorkspacePickerCandidate,
  WorkspacePickerEvent,
  AgentToStart,
} from "../../ipc/workspaceOpening";
import type { AgentActionWire } from "../../ipc/agentActions";
import { shellBridge } from "../window/bridge";
import {
  documentModel,
  useModel,
  type PendingConfirmation,
} from "../model/documentModel";
import type { OriginFetch } from "../../model/worktrees";

/** The page's requests a sheet makes as they are: each throws main's reason. */
type SheetRequests = Pick<
  PickerBridge,
  | "listSelectionBranches"
  | "openBranchWorkspace"
  | "listSshHosts"
  | "createProject"
  | "cloneProject"
  | "projectDefaultDirectory"
  | "githubLogin"
  | "assignIssue"
  | "missingAgentClis"
  | "listAgentSessions"
  | "previewAgentSession"
  | "resumeSessionElsewhere"
  | "runAgentAction"
  | "confirmInjection"
  | "cancelInjection"
  | "answerWorktreeClose"
>;

export interface PickerValue
  extends SheetRequests,
    Pick<WindowCalls, "reportFailure"> {
  readonly state: AppLoadState;
  /** As the window's, but a confirmation is held here (`pendingConfirmation`). */
  readonly dispatch: WindowCalls["dispatch"];
  readonly agentProfiles: AgentProfilesWire;

  readonly workspaceSearch: WorkspaceSearch;
  /** `create`: it is not there yet, which only a date source's row ever says. */
  readonly selectWorkspacePicker: (
    path: string,
    create: boolean,
    withAgent?: AgentToStart,
  ) => Promise<AppOutcomeWire | undefined>;
  /** The system's own dialog for a folder; absent where it cannot be shown. */
  readonly chooseWorkspaceFolder:
    | (() => Promise<string | undefined>)
    | undefined;
  readonly openSshWorkspace: (
    host: string,
    path: string,
    withAgent?: AgentToStart,
  ) => Promise<AppOutcomeWire | undefined>;
  /**
   * What the Issue flow and the Clone sheet ask main for
   * (`ipc/workspaceOpening.ts`). The `signal` is the step's
   * (`WizardInput.working`): left, a lookup is stopped
   * (`cancelPickerLookup`), while a clone or a folder being made goes on
   * (`leaveSheetAct`). It comes with the call, so that nothing can start one
   * and forget how to leave it.
   */
  readonly cloneParentDirectories: (
    signal?: AbortSignal,
  ) => Promise<FoundFolders>;
  readonly findIssueRepositories: (
    item: GitHubItem,
    signal?: AbortSignal,
  ) => Promise<FoundClones>;
  readonly cloneRepository: (
    url: string,
    parentDirectory: string,
    signal?: AbortSignal,
  ) => Promise<string>;
  readonly assignmentBranch: (
    item: GitHubItem,
    place: RequestedLocation,
    signal?: AbortSignal,
  ) => Promise<AssignmentBranchWire>;
  readonly fetchForAssignment: (
    place: RequestedLocation,
    signal?: AbortSignal,
  ) => Promise<OriginFetch>;
  readonly prepareIssueFolder: (
    request: IssueFolderRequest,
    signal?: AbortSignal,
  ) => Promise<RequestedLocation>;

  readonly agentActions: () => Promise<readonly AgentActionWire[]>;

  readonly pendingConfirmation: PendingConfirmation | null;
  /**
   * Answer the pending confirmation. The question is over once it is
   * answered, whatever became of the answer.
   *
   * Main takes a confirmation once: the answer consumes it and then the act
   * runs, so an act that failed has used it up, and answering the same
   * question again could only be refused. What went wrong goes to the page's
   * root like every other failure; asking again is doing the thing again,
   * which asks afresh.
   *
   * `save`: with the unsaved files written first.
   */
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
   * One answer at a time: a second Return must not send main a confirmation it
   * has already consumed. A ref rather than state, because nothing draws it.
   */
  const confirmationBusyRef = useRef(false);

  const snapshot = useModel(["snapshot"], (one) => one.snapshot);
  const state = useMemo<AppLoadState>(
    () =>
      snapshot === undefined
        ? { status: "loading" }
        : { status: "ready", snapshot },
    [snapshot],
  );
  const dispatch = useCallback(
    (intent: PageIntent) => model.dispatch(intent, setPendingConfirmation),
    [model],
  );
  /** What an act came to, once the state it left is the page's. */
  const landed = useCallback(
    <Outcome extends { readonly snapshot: AppOutcomeWire["snapshot"] }>(
      outcome: Outcome,
    ): Outcome => {
      model.applySnapshot(outcome.snapshot);
      return outcome;
    },
    [model],
  );
  const agentProfiles = useModel(["agentProfiles"], (one) => one.agentProfiles);
  const picker = useWorkspacePickerRun(bridge, reportFailure);

  /**
   * Every way of opening a Workspace ends the same way. None reports its own
   * failure: the sheet is still on screen when it fails and is where the person
   * is going to correct the URL or the path.
   */
  const applyOpening = useCallback(
    (outcome: AppOutcomeWire) => {
      picker.settle();
      return landed(outcome);
    },
    [landed, picker],
  );

  const confirmPending = useCallback(
    async (save = false): Promise<void> => {
      if (!pendingConfirmation || confirmationBusyRef.current) return;
      confirmationBusyRef.current = true;
      const confirmationId = pendingConfirmation.confirmationId;
      try {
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

  const value = useMemo<PickerValue>(() => {
    const leaveLookup = () => void bridge.cancelPickerLookup();
    const leaveAct = () => void bridge.leaveSheetAct();
    return {
      state,
      dispatch,
      reportFailure,
      agentProfiles,

      workspaceSearch: picker,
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
        signal?.addEventListener("abort", leaveLookup);
        return bridge.cloneParentDirectories();
      },
      githubLogin: () => bridge.githubLogin(),
      findIssueRepositories: (item, signal) => {
        signal?.addEventListener("abort", leaveLookup);
        return bridge.findIssueRepositories(item);
      },
      cloneRepository: (url, parentDirectory, signal) => {
        signal?.addEventListener("abort", leaveAct);
        return bridge.cloneRepository(url, parentDirectory);
      },
      assignmentBranch: (item, place, signal) => {
        signal?.addEventListener("abort", leaveLookup);
        return bridge.assignmentBranch(item, place);
      },
      fetchForAssignment: (place, signal) => {
        signal?.addEventListener("abort", leaveLookup);
        return bridge.fetchForAssignment(place);
      },
      prepareIssueFolder: (request, signal) => {
        signal?.addEventListener("abort", leaveAct);
        return bridge.prepareIssueFolder(request);
      },
      assignIssue: async (request) =>
        applyOpening(await bridge.assignIssue(request)),
      missingAgentClis: () => bridge.missingAgentClis(),
      listAgentSessions: (place, profileId) =>
        bridge.listAgentSessions(place, profileId),
      previewAgentSession: (place, profileId, sessionId, cwd) =>
        bridge.previewAgentSession(place, profileId, sessionId, cwd),
      resumeSessionElsewhere: async (request) =>
        applyOpening(await bridge.resumeSessionElsewhere(request)),

      agentActions: () => asItStands(bridge.onAgentActions),
      runAgentAction: async (agentId, actionId) => {
        return landed(await bridge.runAgentAction(agentId, actionId));
      },
      confirmInjection: async (agentId, injectionId, text) => {
        return landed(
          await bridge.confirmInjection(agentId, injectionId, text),
        );
      },
      cancelInjection: async (agentId, injectionId) => {
        return landed(await bridge.cancelInjection(agentId, injectionId));
      },
      answerWorktreeClose: async (workspaceId, answer) => {
        return landed(await bridge.answerWorktreeClose(workspaceId, answer));
      },

      pendingConfirmation,
      confirmPending,
      dismissCloseConfirmation: () => {
        setPendingConfirmation(null);
      },
      adoptConfirmation,
    };
  }, [
    adoptConfirmation,
    agentProfiles,
    applyOpening,
    landed,
    bridge,
    confirmPending,
    dispatch,
    folderChooser,
    pendingConfirmation,
    picker,
    reportFailure,
    state,
  ]);

  return (
    <PickerContext.Provider value={value}>{children}</PickerContext.Provider>
  );
}

/** The search for folders to open, and what its last run found. */
export interface WorkspaceSearch {
  readonly candidates: readonly WorkspacePickerCandidate[];
  readonly busy: boolean;
  /**
   * How many sources the last run asked; undefined before the first. "No
   * sources are configured" and "the sources found nothing" are different
   * things to tell somebody.
   */
  readonly sourceCount: number | undefined;
  /** How many folders the last run found and had no room for. */
  readonly leftOut: number;
  /** Which sources did not answer the last run, why, and what to do. */
  readonly unanswered: string | undefined;
  readonly start: (query?: string) => Promise<void>;
  readonly cancel: () => Promise<void>;
}

interface WorkspacePickerRun extends WorkspaceSearch {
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
  const [sourceCount, setSourceCount] = useState<number>();
  const [leftOut, setLeftOut] = useState(0);
  const [unanswered, setUnanswered] = useState<string>();

  const operation = useRef<string | null>(null);
  const sequence = useRef(-1);
  const startGeneration = useRef(0);
  const buffered = useRef<WorkspacePickerEvent[]>([]);

  const process = useCallback((event: WorkspacePickerEvent) => {
    if (event.searchId !== operation.current) return;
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
    } else if (endsPicker(event)) {
      if (event.kind === "completed") {
        setLeftOut(event.leftOut);
        setUnanswered(event.unanswered?.shown);
      }
      setBusy(false);
    }
  }, []);

  const processRef = useRef(process);
  processRef.current = process;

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
      let searchId: string;
      try {
        searchId = await bridge.startWorkspacePicker(query);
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
      operation.current = searchId;
      sequence.current = -1;
      const pending = buffered.current;
      buffered.current = [];
      for (const event of pending) {
        if (event.searchId === searchId) processRef.current(event);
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

/** The answer each kind of question has, as main takes it. */
function confirmIntent(
  purpose: PendingConfirmation["purpose"]["kind"],
  confirmationId: ConfirmationId,
  save: boolean,
): PageIntent {
  switch (purpose) {
    case "agent_close":
      return { kind: "confirm_close_agent", confirmationId };
    case "agent_restart":
      return { kind: "confirm_restart_agent", confirmationId };
    case "workspace_close":
      return {
        kind: "confirm_close_workspace",
        confirmationId,
        ...(save ? { save: true } : {}),
      };
  }
}
