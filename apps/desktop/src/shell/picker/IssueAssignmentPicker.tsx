/**
 * "Assign Issue", as a wizard (`wizardFlow.ts`): which Issue and what to do
 * with it, which clone, which branch, which agent.
 *
 * The branch answer is acted on before the agent is asked about: the folder is
 * made or found, and the agent question is then New Agent's about that folder
 * by its path, earlier sessions and all. A worktree that is made has its row in
 * the Sidebar from then on, but nothing is selected until an agent is chosen:
 * that act goes there and starts the agent, so no editor starts behind the
 * question and the keyboard stays in it.
 */

import { openingWait } from "../../model/workspaceOpeningWords";
import {
  type IssueAssignment,
  type AssignmentBranchWire,
  type FoundClones,
  type FoundFolders,
  canBeHad,
} from "../../ipc/workspaceOpening";
import { ASSIGN_AN_ISSUE } from "../../model/noticeWords";
import { placeKeys } from "../../editor/page/personKeymap";
import {
  abbreviateHome,
  locationLabel,
  type RequestedLocation,
} from "../../model/location";
import { useMemo } from "react";
import type { AgentChoice } from "../components/shell/AgentProfilePicker";
import {
  wipBranchForIssue,
  parseGitHubItemUrl,
  type GitHubItem,
  issueName,
  repositoryName,
  NOT_AN_ITEM_URL,
} from "../../model/github";
import { NOTHING_LISTED, type PickerItem } from "../components/shell/Picker";
import { Wizard } from "../components/shell/Wizard";
import type { WizardInput, WizardStep } from "../components/shell/wizardFlow";
import {
  cloneParentList,
  cloneParentOf,
  TYPE_THE_PARENT,
  cloneTitle,
  CHOOSE_THE_PARENT,
} from "../components/shell/cloneDestination";
import { githubCloneTarget } from "../../model/projects";
import { baseName, parentPath } from "../../model/pathNames";
import {
  branchNowhere,
  worktreeDirectory,
  type WorkItem,
  type OriginFetch,
} from "../../model/worktrees";
import { failureWords, spokenFailure, toAppError } from "../failure";
import { Refusal } from "../../model/refusal";
import { usePicker, type PickerValue } from "./PickerContext";
import { FolderAgentPicker } from "./AgentPicker";
import { searchNames } from "../../model/fuzzy";

const CLONE = "クローン…";

export interface IssueAssignmentPickerProps {
  readonly onDismiss: () => void;
}

const LOOK_AGAIN = "devhub:look-again";
const CLONE_ELSEWHERE = "devhub:clone-elsewhere";
const ACCEPT_TYPED = "devhub:accept-typed";
const USE_STALE_BASE = "devhub:use-stale-base";

export function IssueAssignmentPicker({
  onDismiss,
}: IssueAssignmentPickerProps) {
  const {
    findIssueRepositories,
    cloneRepository,
    prepareIssueFolder,
    assignIssue,
    cloneParentDirectories,
    assignmentBranch,
    fetchForAssignment,
    agentActions,
  } = usePicker();

  const start = useMemo<WizardStep>(
    () =>
      issueUrlStep({
        findIssueRepositories,
        cloneRepository,
        prepareIssueFolder,
        assignIssue,
        cloneParentDirectories,
        assignmentBranch,
        fetchForAssignment,
        agentActions,
      }),
    [
      agentActions,
      assignIssue,
      prepareIssueFolder,
      cloneParentDirectories,
      cloneRepository,
      findIssueRepositories,
      assignmentBranch,
      fetchForAssignment,
    ],
  );

  return <Wizard start={start} onFinished={onDismiss} />;
}

type FlowServices = Pick<
  PickerValue,
  | "findIssueRepositories"
  | "cloneRepository"
  | "prepareIssueFolder"
  | "assignIssue"
  | "cloneParentDirectories"
  | "assignmentBranch"
  | "fetchForAssignment"
  | "agentActions"
>;

/**
 * Which Issue. The step keeps asking until the answer parses, with what was
 * typed still in the field: a mistyped URL is a question not yet answered, not
 * a failure.
 */
function issueUrlStep(services: FlowServices): WizardStep {
  const ask = async (
    input: WizardInput,
    typed: string,
    wrong: boolean,
  ): Promise<WizardStep | undefined> => {
    // The actions are the rows here rather than a step of their own, because
    // "which Issue" and "to do what with it" are one thought: a person pastes a
    // URL because they have already decided whether they are implementing it or
    // reviewing it. Only the Issue flow's own actions: the workspace buttons
    // are in the same list, and "Commit the changes" is about a working tree
    // nobody has touched yet.
    const actions = (
      await input.working("設定を読み込み中…", () => services.agentActions())
    ).filter((action) => action.trigger === "issue");
    const answer = await input.ask({
      title: ASSIGN_AN_ISSUE,
      question:
        "取り組む GitHub の Issue またはプルリクエストを貼り付け、エージェントに何をさせるかを選んでください。",
      // The one field here worth an example: it shows where the number goes,
      // which the heading cannot. There are deliberately no empty-list
      // messages — the Issue is typed rather than chosen, so the list is empty
      // every time and a caption about it would only repeat the heading.
      placeholder: "https://github.com/owner/repo/issues/128 または /pull/128",
      initialQuery: typed,
      items: [] as ActionRow[],
      pinned:
        actions.length > 0
          ? // No second line: it would be the heading again, once per row.
            actions.map((action) => ({
              id: `devhub:action:${action.id}`,
              actionId: action.id,
              label: action.displayName,
            }))
          : [
              {
                id: ACCEPT_TYPED,
                actionId: undefined,
                label: "この URL を使う",
                detail:
                  "アクションが設定されていないため、エージェントは何も伝えられずに起動する",
              },
            ],
      problem: wrong ? NOT_AN_ITEM_URL : undefined,
    });
    const item = parseGitHubItemUrl(answer.query);
    if (!item) return ask(input, answer.query, true);
    return repositoryStep(services, { item, actionId: answer.row.actionId });
  };
  return (input) => ask(input, "", false);
}

/** The Issue, and what the agent is to do with it. */
type Work = Pick<
  Extract<IssueAssignment, { kind: "agent" }>,
  "item" | "actionId"
>;

/**
 * Which clone of the repository, asked only when there is more than one: one
 * is taken, and with none the question is where to clone it.
 */
function repositoryStep(services: FlowServices, work: Work): WizardStep {
  const { item } = work;
  return async (input) => {
    let found: FoundClones;
    try {
      found = await input.working(
        `${repositoryName(item)} を探しています…`,
        (signal) => services.findIssueRepositories(item, signal),
      );
    } catch (error: unknown) {
      // A lookup that failed becomes a question, here and in the steps after.
      // The runner re-runs a step that failed, and this step *begins* with the
      // lookup: handed the failure, it would look again at once, and again, and
      // the person would watch a spinner that reports nothing. Looking again is
      // the person's to choose.
      const answer = await input.ask({
        ...NOTHING_LISTED,
        title: `${repositoryName(item)} を探しています`,
        question: refusalWords(error),
        items: [],
        pinned: [
          {
            id: LOOK_AGAIN,
            label: "もう一度探す",
            detail: `このマシンで ${repositoryName(item)} をもう一度探す`,
          },
          {
            id: CLONE_ELSEWHERE,
            label: CLONE,
            detail: `探す代わりに ${repositoryName(item)} をクローン`,
          },
        ],
      });
      return answer.row.id === LOOK_AGAIN
        ? repositoryStep(services, work)
        : cloneDestinationStep(
            services,
            work,
            `探索が終わらなかったため、${repositoryName(item)} をクローンします。`,
          );
    }
    const { repositories, unanswered } = found;
    if (repositories.length === 0) {
      return cloneDestinationStep(
        services,
        work,
        nothingCloned(item, unanswered !== undefined),
        unanswered?.shown,
      );
    }
    const only = repositories.length === 1 ? repositories[0] : undefined;
    if (only) return originStep(services, work, only.place);
    const answer = await input.ask({
      ...NOTHING_LISTED,
      title: `どの ${repositoryName(item)}`,
      question: `このマシンには ${repositoryName(item)} のクローンが複数あります。作業するものを選ぶか、別の場所にもう一度クローンしてください。`,
      items: repositories.map(
        (repository): CloneChoice => ({
          id: locationLabel(repository.place),
          clone: repository.place,
          label: locationLabel(repository.place),
          names: [locationLabel(repository.place)],
          detail: worktreeCount(repository.worktrees.length),
        }),
      ),
      pinned: [
        {
          id: CLONE_ELSEWHERE,
          clone: undefined,
          label: CLONE,
          detail: `${repositoryName(item)} を別の場所にもう一度クローン`,
        },
      ],
      emptyNoMatch: "一致するリポジトリはありません。",
      note: unanswered?.shown,
    });
    if (answer.row.clone === undefined) {
      return cloneDestinationStep(
        services,
        work,
        `既存の場所で作業せず、${repositoryName(item)} をもう一度クローンします。`,
      );
    }
    return originStep(services, work, answer.row.clone);
  };
}

/**
 * Why a clone is being asked about when nobody asked for one. With sources
 * that did not answer (`partial`; which and why is under the list), that there
 * is none is not known.
 */
function nothingCloned(item: GitHubItem, partial: boolean): string {
  const name = repositoryName(item);
  return partial
    ? `このマシンに ${name} のクローンは見つかりませんでしたが、答えなかったソースがあります。クローンがなければ、ここでクローンできます。`
    : `このマシンに ${name} のクローンが見つからないため、エージェントを始める前にクローンが必要です。`;
}

/** What a repository row says about itself: its worktrees, the root checkout not among them. */
function worktreeCount(places: number): string {
  const others = places - 1;
  return others <= 0 ? "ワークツリーなし" : `ワークツリー ${String(others)} 件`;
}

/**
 * Fetch the clone's `origin` before the branch question (`fetchOriginFirst`
 * says why).
 *
 * A step of its own, and one that asks nothing, so a branch question re-asked
 * after a folder that could not be made does not fetch a second time, and
 * Escape from it goes to the question before this.
 *
 * A fetch that fails is a question rather than the end: here is git's reason,
 * and the copy on this machine is the other answer.
 */
function originStep(
  services: FlowServices,
  work: Work,
  place: RequestedLocation,
): WizardStep {
  return async (input) => {
    let origin: OriginFetch;
    try {
      origin = await input.working(
        `${baseName(place.path)} を取得中…`,
        (signal) => services.fetchForAssignment(place, signal),
      );
    } catch (error: unknown) {
      if (toAppError(error).code !== "git_fetch_failed") throw error;
      return staleOriginStep(services, work, place, error);
    }
    return branchStep(services, work, place, origin);
  };
}

/**
 * Which branch the agent works on, which is the same question as where, and,
 * once answered, that folder made or found. An agent runs in the repository's
 * root checkout or in one worktree of it, so the answers are:
 *
 * 1. **the branch this work already has** — a pull request's head, an Issue's
 *    linked branch, a branch named for the Issue — in its worktree: the one
 *    it is already checked out in, or a new one;
 * 2. **a new branch**, `feature/128-wip`, in a new worktree, which is what an
 *    Issue nobody has started gets;
 * 3. **the branch this work already has, in the root checkout** — opened if it
 *    is checked out there, switched to otherwise;
 * 4. **a new branch in the root checkout**, made from the same base as 2 and
 *    switched to — refused while the root has uncommitted changes;
 * 5. **the root checkout as it stands**, where nothing is checked out and
 *    which branch to read is the agent's business.
 *
 * Each row says what choosing it does and where, in the folder names DevHub
 * will use (`worktreeDirectory`), because "a worktree of its own, beside the
 * repository" would leave a person to guess whether an existing folder was
 * meant. git gives one branch one worktree, so a branch that is already checked
 * out is offered in the folder git says holds it, whatever that folder is
 * called.
 *
 * The first is the default when there is one, because a person assigning a pull
 * request has already decided what to work on and it is not a new branch. The
 * rows that make a branch (2 and 4) trail the rest (`PickerItem.creates`).
 */
function branchStep(
  services: FlowServices,
  work: Work,
  place: RequestedLocation,
  origin: OriginFetch,
): WizardStep {
  const { item } = work;
  const root = place.path;
  return async (input) => {
    // A refusal here loses the *plan* and not the question: a new branch and
    // the root checkout need nothing GitHub knows, and only the rows that
    // depended on the plan are absent.
    let plan: AssignmentBranchWire = { reachable: false };
    let refusal: string | undefined;
    try {
      plan = await input.working(`${issueName(item)} を読み込み中…`, (signal) =>
        services.assignmentBranch(item, place, signal),
      );
    } catch (error: unknown) {
      refusal = refusalWords(error);
    }
    // An Issue's branch that cannot be had (a link to one that was deleted or
    // lives in another copy, a name nobody pushed) is no branch at all: it is
    // nobody's work to protect, so the answer is to create one, not to report
    // that it is missing.
    if (!canBeHad(plan)) {
      // A pull request is work on its head branch and nothing else: no
      // `feature/<n>-wip` is offered for one. A head that cannot be had stops
      // the flow here, before the branch question, with the reason under the
      // question before it.
      if (item.kind === "pull" && plan.branch !== undefined) {
        throw new Refusal(unreachableHead(item, plan));
      }
      plan = { reachable: false, home: plan.home };
    }
    const wip = wipBranchForIssue(item.number);
    const answer = await input.ask({
      emptyNoMatch: NOTHING_LISTED.emptyNoMatch,
      title: `${issueName(item)} の作業場所`,
      question: `${baseName(root)} のどこでエージェントが作業するかを選んでください。エージェントは次に選びます。`,
      // Every row is an answer to the question rather than a name to search
      // among, so they are all pinned and typing narrows nothing: the list is
      // never empty.
      items: [],
      pinned: folderRows(plan, place, item, wip),
      note: refusal,
    });
    return prepareFolder(services, input, work, answer.row.folder, origin);
  };
}

/** What the Issue is to be done with; undefined: nothing of the person's is set up. */
interface ActionRow extends PickerItem {
  readonly actionId: string | undefined;
}

/** A clone of the repository, or the row that makes another. */
interface CloneChoice extends PickerItem {
  readonly clone: RequestedLocation | undefined;
}

interface FolderRow extends PickerItem {
  readonly folder: FolderChoice;
}

const FROM_THE_DEFAULT = "デフォルトブランチからの新しいブランチ";

/**
 * The rows of the branch question, each saying what it does and where.
 *
 * `feature/128-wip` is the new branch only while it is not already the branch
 * this work has: once it is, the first row is that branch, and a second row
 * that would open the same folder under a claim that it "creates" one is not
 * an answer of its own. Likewise the root checkout is offered once, by the row
 * that says which branch it is on when that is the branch this work has.
 */
function folderRows(
  plan: AssignmentBranchWire,
  place: RequestedLocation,
  work: WorkItem,
  wip: string,
): readonly FolderRow[] {
  const root = place.path;
  const branch = plan.branch;
  const checkedOutAt = plan.checkedOutAt;
  const existing = canBeHad(plan) ? branch : undefined;
  const offerNew = work.kind !== "pull" && branch !== wip;
  const shown = abbreviateHome(root, plan.home);
  const beside = (path: string) => besideRoot(root, path, plan.home);
  const rows: FolderRow[] = [];
  /** `at`, opened as it is: the same repository, so the same machine's. */
  const asItIs = (at: string): FolderChoice => ({
    place: { ...place, path: at },
    branch: undefined,
    inRoot: false,
  });
  const on = (of: string, inRoot: boolean): FolderChoice => ({
    place,
    branch: of,
    inRoot,
  });
  const worktreeNames = (...more: readonly string[]) =>
    searchNames(["existing branch worktree", ...more]);
  const checkedOut = (where: string) => `${where} にチェックアウト済み`;
  if (existing !== undefined && checkedOutAt !== root) {
    rows.push(
      checkedOutAt !== undefined
        ? {
            id: "devhub:open-checkout",
            folder: asItIs(checkedOutAt),
            label: `${existing} をそのワークツリーで開く`,
            detail: checkedOut(beside(checkedOutAt)),
            names: worktreeNames(existing, checkedOutAt),
          }
        : {
            id: "devhub:existing-branch",
            folder: on(existing, false),
            label: `${existing} を新しいワークツリーで開く`,
            detail: `既存のブランチを ${beside(worktreeDirectory(root, work, existing))} にチェックアウト`,
            names: worktreeNames(existing),
          },
    );
  }
  if (offerNew) {
    rows.push({
      id: "devhub:new-worktree",
      folder: on(wip, false),
      label: `${wip} を新しいワークツリーに作成`,
      detail: `${FROM_THE_DEFAULT}、${beside(worktreeDirectory(root, work, wip))} に作成`,
      names: searchNames(["new branch worktree", wip]),
      creates: true,
    });
  }
  const openAtRoot = existing !== undefined && checkedOutAt === root;
  const atRoot = `${existing ?? ""} をルートのチェックアウトで開く`;
  if (openAtRoot) {
    rows.push({
      id: "devhub:open-checkout",
      folder: asItIs(root),
      label: atRoot,
      detail: checkedOut(shown),
      names: searchNames(["existing branch root", existing, root]),
    });
  } else if (existing !== undefined && checkedOutAt === undefined) {
    rows.push({
      id: "devhub:root-existing-branch",
      folder: on(existing, true),
      label: atRoot,
      detail: `${shown} を既存のブランチに切り替える`,
      names: searchNames(["existing branch root switch", existing, root]),
    });
  }
  if (offerNew) {
    rows.push({
      id: "devhub:root-new-branch",
      folder: on(wip, true),
      label: `${wip} をルートのチェックアウトに作成`,
      detail: `${FROM_THE_DEFAULT}、${shown} で切り替え`,
      names: searchNames(["new branch root switch", wip, root]),
      creates: true,
    });
  }
  if (!openAtRoot) {
    rows.push({
      id: "devhub:root-checkout",
      folder: asItIs(root),
      label: "ルートのチェックアウトをそのまま開く",
      detail: `${shown} のブランチは変更しない`,
      names: searchNames(["repository root as is", root]),
    });
  }
  return rows;
}

/**
 * A folder as the branch question names it: `../widget_128` when
 * it sits beside the repository, which is where DevHub puts worktrees, and
 * the whole path (home as `~`) when it is anywhere else.
 */
function besideRoot(
  root: string,
  path: string,
  home: string | undefined,
): string {
  return parentPath(path) === parentPath(root)
    ? `../${baseName(path)}`
    : abbreviateHome(path, home);
}

/**
 * Why a pull request's head cannot be worked on here, in the words that are
 * true of it: merged or closed with the branch deleted, out of a fork with no
 * remote, or simply not on any remote this clone has.
 */
function unreachableHead(item: GitHubItem, plan: AssignmentBranchWire): string {
  const label = issueName(item);
  const branch = plan.branch ?? "";
  const closed = (how: string): string =>
    `${label} は${how}プルリクエストで、そのブランチ ${branch} はもう存在しません。`;
  if (plan.fork !== undefined) {
    return `${branch} は ${plan.fork} にあり、このクローンにはそのリモートがないため、${label} をここにチェックアウトできません。`;
  }
  if (plan.pullRequestState === "merged") {
    return closed("マージ済みの");
  }
  if (plan.pullRequestState === "closed") {
    return closed("クローズした");
  }
  return `${label} のブランチ ${branchNowhere(branch)}`;
}

/**
 * Where a clone goes, and then the clone itself.
 *
 * `reason` is the sentence that says how the person got here, and it is a
 * parameter because there are two ways and they are not the same news. One is
 * a step they took — "Clone…" from the list of clones. The other is a question
 * they never asked for: the repository is nowhere on this machine, so a flow
 * about assigning an Issue has put up a list of folders, and has to say why.
 */
function cloneDestinationStep(
  services: FlowServices,
  work: Work,
  reason: string,
  /** The sources that did not answer the search for the clone, if that led here. */
  unanswered?: string,
): WizardStep {
  const { item } = work;
  return async (input) => {
    // A walk that did not finish loses the *rows* and not the question: the
    // folder can still be typed. So the refusal joins the question rather than
    // starting the walk again (`repositoryStep` says why).
    let parents: FoundFolders = { folders: [], unanswered: undefined };
    let refusal: string | undefined;
    try {
      parents = await input.working("フォルダを読み込み中…", (signal) =>
        services.cloneParentDirectories(signal),
      );
    } catch (error: unknown) {
      refusal = refusalWords(error);
    }
    const answer = await input.ask({
      ...NOTHING_LISTED,
      title: cloneTitle(repositoryName(item)),
      question:
        refusal === undefined
          ? `${reason}${CHOOSE_THE_PARENT}`
          : `${refusal} ${TYPE_THE_PARENT}`,
      // No starting value, as in the Clone sheet's own question
      // (`ProjectSheets.tsx` says why).
      ...cloneParentList(parents.folders, item.repository),
      note: parents.unanswered?.shown ?? unanswered,
    });
    const destination = cloneParentOf(answer);
    const target = githubCloneTarget(item);
    // The owner and name came out of an Issue URL that parsed, so a name GitHub
    // could not have is DevHub having got its own parsing wrong. It goes to the
    // root handler rather than being turned into something to retype.
    if (target.kind !== "clone") {
      throw new Error(
        `the Issue's repository is not a name GitHub could have: ${target.reason}`,
      );
    }
    const directory = await input.working(
      `${repositoryName(item)} をクローン中…`,
      (left) => services.cloneRepository(target.url, destination, left),
    );
    return originStep(services, work, {
      kind: "local",
      path: directory,
    });
  };
}

/** The folder the branch question settled on, before it is made or found. */
interface FolderChoice {
  /** The clone, or — for a branch already checked out — the folder it is in. */
  readonly place: RequestedLocation;
  /** The branch whose worktree to open, made if need be; absent is `place` as it is. */
  readonly branch: string | undefined;
  /** Check `branch` out in `place` itself rather than in a worktree. */
  readonly inRoot: boolean;
}

/**
 * Make or find the folder, then ask which agent. Run from inside the step that
 * asked for it, so a failure re-asks that step with the reason under it.
 */
async function prepareFolder(
  services: FlowServices,
  input: WizardInput,
  work: Work,
  choice: FolderChoice,
  origin: OriginFetch,
): Promise<WizardStep> {
  const folder = await input.working(
    choice.branch === undefined
      ? `${baseName(choice.place.path)} を読み込み中…`
      : choice.inRoot
        ? `${baseName(choice.place.path)} を ${choice.branch} に切り替え中…`
        : `${choice.branch} のワークツリーを準備中…`,
    (left) =>
      services.prepareIssueFolder(
        {
          item: work.item,
          place: choice.place,
          ...(choice.branch === undefined
            ? {}
            : choice.inRoot
              ? { branch: choice.branch, inRoot: true }
              : { branch: choice.branch }),
          origin,
        },
        left,
      ),
  );
  return agentStep(services, work, folder);
}

type StepAnswer =
  | { readonly kind: "editor" }
  | { readonly kind: "agent"; readonly choice: AgentChoice };

/**
 * Which agent works on it, in the folder the branch question settled on. A
 * session taken is resumed and then told about the Issue. Escape goes back to
 * the branch question; a worktree it made stays, and that question then offers
 * the branch in it.
 */
function agentStep(
  services: FlowServices,
  work: Work,
  folder: RequestedLocation,
): WizardStep {
  const { item } = work;
  return async (input) => {
    const answer = await input.sheet<StepAnswer>((controls) => (
      <FolderAgentPicker
        title={`${issueName(item)} のエージェント`}
        place={folder}
        step={controls.step}
        failure={controls.failure}
        onOpenEditor={() => controls.answer({ kind: "editor" })}
        onChoose={(choice) => controls.answer({ kind: "agent", choice })}
        onCancel={controls.back}
      />
    ));
    if (answer.kind === "editor") {
      await input.working(openingWait(issueName(item)), () =>
        services.assignIssue({
          kind: "editor",
          item,
          place: folder,
        }),
      );
      return undefined;
    }
    const { choice } = answer;
    await input.working(`${issueName(item)} のエージェントを起動中…`, () =>
      services.assignIssue({
        kind: "agent",
        item,
        place: folder,
        profileId: choice.profileId,
        actionId: work.actionId,
        ...(choice.resume === undefined ? {} : { resume: choice.resume }),
      }),
    );
    return undefined;
  };
}

/** The fetch failed: go on with the copy on disk, or not at all. */
function staleOriginStep(
  services: FlowServices,
  work: Work,
  place: RequestedLocation,
  failure: unknown,
): WizardStep {
  return async (input) => {
    const answer = await input.ask({
      ...NOTHING_LISTED,
      title: "リモートに接続できませんでした",
      question: `origin を取得できなかったため、${baseName(place.path)} のブランチの情報が古い可能性があります。このマシンのコピーで続けるか、${placeKeys("picker", "cancel") ?? "外側のクリック"} で戻ってください。`,
      items: [
        {
          id: USE_STALE_BASE,
          label: "このマシンのコピーから始める",
          detail:
            "最後に取得に成功した時点の origin からブランチを探し、新しいブランチを始める",
          names: ["yes anyway offline stale local"],
        },
      ],
      problem: failureWords(failure),
    });
    return answer.row.id === USE_STALE_BASE
      ? branchStep(services, work, place, "on-disk")
      : undefined;
  };
}

/** What a failure says to the person, for a question to carry; one with no words of its own is thrown on. */
function refusalWords(error: unknown): string {
  const spoken = spokenFailure(error);
  if (!spoken) throw error;
  return failureWords(spoken);
}
