/**
 * The Orchestrator's GitHub item in the window's status bar, and its card
 * (`docs/orchestrator.md`, "The GitHub card"): what `orchestrator status` says.
 */

import { LINKED_ARE_READ } from "../../model/githubBudget";
import type { AgentId } from "../../model/ids";
import { ORCHESTRATOR_STOPPED } from "../../model/orchestratorModes";
import { Fragment } from "react";
import type { StatusItem } from "../statusBar/registry";
import {
  apiLimited,
  firstReadingScreenWords,
  type GitHubPollOutcome,
  limitedScreenWords,
  rateScreenWords,
  rateVerdict,
  type GitHubBudget,
  apiFailing,
  GITHUB_API_NAMES,
} from "../../model/githubBudget";
import {
  githubHealth,
  notGivenWords,
  pollTimes,
  type GitHubStanding,
  LAST_ERROR_ROW,
  LAST_REST_ROW,
  SEE_LAST_ERROR,
} from "../../model/githubHealth";
import { timeOfDay } from "../../model/clockTime";
import { shellBridge } from "../window/bridge";
import { countedWords } from "../../model/amounts";

/** With the seconds: polls are seconds apart. */
const at = (epochMs: number) => timeOfDay(epochMs, "seconds");

/** The population's size, or why it is not known: never a bare "not read yet". */
export function assignedWords(github: GitHubStanding): string {
  if (github.assigned !== undefined)
    return github.boards.length === 0
      ? `なし: Project が登録されていない（${LINKED_ARE_READ}）`
      : [countedWords("オープンな項目", github.assigned), notGivenWords(github)]
          .filter((one) => one !== undefined)
          .join("、");
  if (github.state === "idle") return "取得しない";
  if (github.problem !== undefined) return `不明: ${SEE_LAST_ERROR}`;
  return "まだ不明: 読み込み中";
}

const ROUND_WORDS = {
  ok: "ok",
  failed: "失敗",
  in_flight: "実行中",
} as const satisfies Readonly<Record<GitHubPollOutcome, string>>;

const HEALTH_LABEL = {
  active: "稼働中",
  idle: "待機",
  backing_off: "間隔を空けて再試行中",
} as const;

export function githubStatus(
  github: GitHubStanding,
  orchestratorAgentId: AgentId | undefined,
): StatusItem {
  const { health } = githubHealth(github, Date.now());
  return {
    id: "orchestrator.github",
    side: "right",
    order: 0,
    icon: (
      <span className="mac-dot orchestrator-github-dot" data-health={health} />
    ),
    text: "GitHub",
    tooltip: `GitHub: ${HEALTH_LABEL[health]}`,
    card: (
      <GitHubCard github={github} orchestratorAgentId={orchestratorAgentId} />
    ),
  };
}

function GitHubCard({
  github,
  orchestratorAgentId,
}: {
  readonly github: GitHubStanding;
  readonly orchestratorAgentId: AgentId | undefined;
}) {
  const { health, reason: why } = githubHealth(github, Date.now());
  const idleWhy =
    orchestratorAgentId === undefined
      ? ORCHESTRATOR_STOPPED
      : "GitHub をまだ追跡していない";
  const boards = github.boards;
  const polls = pollTimes(github);
  return (
    <div className="orchestrator-github-card">
      <div className="orchestrator-github-line">
        <span
          className="mac-dot orchestrator-github-dot"
          data-health={health}
        />
        <strong>{HEALTH_LABEL[health]}</strong>
        {health === "backing_off" && why !== undefined ? (
          <span>: {why}</span>
        ) : health === "idle" ? (
          <span>: {idleWhy}</span>
        ) : null}
      </div>
      {boards.length === 0 ? null : (
        <ul className="orchestrator-github-boards" aria-label="プロジェクト">
          {boards.map((board) => {
            const { url } = board;
            return (
              <li key={board.ref}>
                {url === undefined ? (
                  board.ref
                ) : (
                  <a
                    href={url}
                    onClick={(event) => {
                      event.preventDefault();
                      void shellBridge().openLink(url);
                    }}
                  >
                    {board.ref}
                  </a>
                )}
                {board.title === undefined ? null : (
                  <span className="orchestrator-github-title">
                    {" "}
                    {board.title}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <dl className="orchestrator-github-facts">
        <dt>自分に割り当て</dt>
        <dd>{assignedWords(github)}</dd>
        {github.reading === undefined ? null : (
          <>
            <dt>読み込み中</dt>
            <dd>{firstReadingScreenWords(github.reading)}</dd>
          </>
        )}
        {github.problem === undefined ? null : (
          <>
            <dt>{LAST_ERROR_ROW}</dt>
            <dd className="orchestrator-github-problem">
              {github.problemAt === undefined
                ? null
                : `${at(github.problemAt)} から: `}
              {github.problem}
            </dd>
          </>
        )}
        {polls.last === undefined ? null : (
          <>
            <dt>最後の取得（GraphQL）</dt>
            <dd>
              {at(polls.last.at)}
              {polls.last.outcome === "failed"
                ? `: 失敗、${SEE_LAST_ERROR}`
                : `: ${ROUND_WORDS[polls.last.outcome]}`}
            </dd>
          </>
        )}
        {github.restPoll === undefined ? null : (
          <>
            <dt>{LAST_REST_ROW}</dt>
            <dd>
              {at(github.restPoll.at)}
              {`: ${ROUND_WORDS[github.restPoll.outcome]}`}
              {github.restPoll.problem === undefined
                ? null
                : `: ${github.restPoll.problem}`}
            </dd>
          </>
        )}
        {polls.next === undefined ? null : (
          <>
            <dt>次回の取得</dt>
            <dd>
              {typeof polls.next === "number" ? at(polls.next) : "この直後"}
            </dd>
          </>
        )}
        {github.apis === undefined ? null : (
          <>
            <ApiFacts name={GITHUB_API_NAMES.rest} api={github.apis.rest} />
            <ApiFacts
              name={GITHUB_API_NAMES.graphql}
              api={github.apis.graphql}
            />
          </>
        )}
      </dl>
    </div>
  );
}

function ApiFacts({
  name,
  api,
}: {
  readonly name: string;
  readonly api: GitHubBudget;
}) {
  const now = Date.now();
  const limited = apiLimited(api, now);
  const failure = api.lastFailure;
  return (
    <>
      {failure === undefined ? null : (
        <>
          <dt>最後の失敗（{name}）</dt>
          <dd className="orchestrator-github-problem">
            {at(failure.at)}: {failure.reason.shown}
            {api.lastOkAt !== undefined && !apiFailing(api)
              ? `（${at(api.lastOkAt)} 以降は再取得済み）`
              : null}
          </dd>
        </>
      )}
      {api.rates.map((rate) => (
        <Fragment key={rate.resource}>
          <dt>
            レート制限（{name} {rate.resource}）
          </dt>
          <dd>{rateScreenWords(rate, rateVerdict(api, rate, now), at)}</dd>
        </Fragment>
      ))}
      {api.rates.length > 0 || limited === undefined ? null : (
        <>
          <dt>レート制限（{name}）</dt>
          <dd>要求できる枠なし: {limitedScreenWords(limited, at)}</dd>
        </>
      )}
    </>
  );
}
