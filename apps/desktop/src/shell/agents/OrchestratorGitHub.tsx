/**
 * The board header's GitHub pill: `GitHub` and a dot for how polling stands
 * — green active, hollow idle, amber backing
 * off (a failed poll, or a low rate limit) — and, on hover or focus, a small
 * card with what `orchestrator status` says of it: how many open items
 * (Issues, pull requests) of the registered Projects are assigned to me
 * — none, with no Project registered (the cards the tasks link are read
 * all the same), or why that is not known — what is being read until it is, the last
 * error and where it came from, the Projects (links to them), the state and
 * why, the last poll of each API — GraphQL's pass and REST's round — (when
 * it was sent, and how it went) and the next (when it is to be sent, never
 * before the last: `pollTimes`), and for REST and GraphQL apart each one's
 * last failure and rate limits, judged when shown (`model/githubBudget.ts`):
 * a reading past its reset or older than the last failure is stale, and none
 * is claimed while the last requests failed for a rate limit.
 *
 * The card is in this page, under the pill, and the pointer may move into
 * it to click a board: it closes a moment after the pointer leaves both.
 */

import { Fragment } from "react";
import type { StatusItem } from "../statusBar/registry";
import type { GitHubApiWire, OrchestratorBoardWire } from "../../ipc/contract";
import {
  apiLimited,
  limitedScreenWords,
  rateScreenWords,
  rateVerdict,
} from "../../model/githubBudget";
import {
  githubHealth,
  pollTimes,
  projectUrl,
} from "../../model/orchestratorSettings";
import { shellBridge } from "../window/bridge";

/** `14:05:09`, in the person's locale. */
export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

/**
 * The population's size, or why it is not known: never a bare "not read
 * yet" — not polled, failing (the Last error says what) or still
 * being read (Reading says what).
 */
export function assignedWords(github: OrchestratorBoardWire["github"]): string {
  if (github.assigned !== undefined)
    return github.boards.length === 0
      ? "なし: Project が登録されていない（タスクがリンクするカードはそれでも読み込む）"
      : `オープンな項目 ${String(github.assigned)} 件`;
  if (github.state === "idle") return "取得しない";
  if (github.problem !== undefined) return "不明: 「最後のエラー」を参照";
  return "まだ不明: 読み込み中";
}

const HEALTH_LABEL = {
  active: "稼働中",
  idle: "待機",
  backing_off: "間隔を空けて再試行中",
} as const;

/**
 * GitHub in the window's status bar: one word and its health's disc; its
 * card, hung over the item, says the rest.
 */
export function githubStatus(
  github: OrchestratorBoardWire["github"],
  orchestratorAgentId: string | undefined,
): StatusItem {
  const { health } = githubHealth(github);
  return {
    id: "orchestrator.github",
    side: "right",
    order: 0,
    icon: <span className="orchestrator-github-dot" data-health={health} />,
    text: "GitHub",
    tooltip: `GitHub: ${HEALTH_LABEL[health].toLowerCase()}`,
    card: (
      <GitHubCard github={github} orchestratorAgentId={orchestratorAgentId} />
    ),
  };
}

function GitHubCard({
  github,
  orchestratorAgentId,
}: {
  readonly github: OrchestratorBoardWire["github"];
  readonly orchestratorAgentId: string | undefined;
}) {
  const { health, why } = githubHealth(github);
  const idleWhy =
    orchestratorAgentId === undefined
      ? "Orchestrator は停止中"
      : "GitHub をまだ追跡していない";
  const boards = github.boards;
  const polls = pollTimes(github);
  return (
    <div className="orchestrator-github-card">
      <div className="orchestrator-github-line">
        <span className="orchestrator-github-dot" data-health={health} />
        <strong>{HEALTH_LABEL[health]}</strong>
        {health === "backing_off" && why !== undefined ? (
          <span>
            : {why === github.problem ? "「最後のエラー」を参照" : why}
          </span>
        ) : health === "idle" ? (
          <span>: {idleWhy}</span>
        ) : null}
      </div>
      {boards.length === 0 ? null : (
        <ul className="orchestrator-github-boards" aria-label="プロジェクト">
          {boards.map((board) => {
            const url = projectUrl(board.ref);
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
        <dt>自分にアサイン</dt>
        <dd>{assignedWords(github)}</dd>
        {github.reading === undefined ? null : (
          <>
            <dt>読み込み中</dt>
            <dd>{github.reading}</dd>
          </>
        )}
        {github.problem === undefined ? null : (
          <>
            <dt>最後のエラー</dt>
            <dd className="orchestrator-github-problem">
              {github.problemAt === undefined
                ? null
                : `${clockTime(github.problemAt)} から: `}
              {github.problem}
            </dd>
          </>
        )}
        {polls.last === undefined ? null : (
          <>
            <dt>最後の取得（GraphQL）</dt>
            <dd>
              {clockTime(polls.last.at)}
              {polls.last.outcome === "failed"
                ? ": 失敗、「最後のエラー」を参照"
                : `: ${polls.last.outcome === "in flight" ? "実行中" : "ok"}`}
            </dd>
          </>
        )}
        {github.restPoll === undefined ? null : (
          <>
            <dt>最後のポーリング（REST）</dt>
            <dd>
              {clockTime(github.restPoll.at)}
              {github.restPoll.outcome === "failed"
                ? `: 失敗${github.restPoll.problem === undefined ? "" : `: ${github.restPoll.problem}`}`
                : `: ${github.restPoll.outcome === "in_flight" ? "実行中" : "ok"}`}
            </dd>
          </>
        )}
        {polls.next === undefined ? null : (
          <>
            <dt>次回の取得</dt>
            <dd>
              {typeof polls.next === "number"
                ? clockTime(polls.next)
                : "この直後"}
            </dd>
          </>
        )}
        {github.apis === undefined ? null : (
          <>
            <ApiFacts name="REST" api={github.apis.rest} />
            <ApiFacts name="GraphQL" api={github.apis.graphql} />
          </>
        )}
      </dl>
    </div>
  );
}

/**
 * One API's facts: its last failure (when, why; and whether it has read
 * since), each rate limit its answers carried, judged now — or why there is
 * none to claim when it carried none.
 */
function ApiFacts({
  name,
  api,
}: {
  readonly name: string;
  readonly api: GitHubApiWire;
}) {
  const now = Date.now();
  const time = (at: number) => clockTime(at);
  const limited = apiLimited(api, now);
  const failure = api.lastFailure;
  return (
    <>
      {failure === undefined ? null : (
        <>
          <dt>最後の失敗（{name}）</dt>
          <dd className="orchestrator-github-problem">
            {clockTime(failure.at)}: {failure.reason}
            {api.lastOkAt !== undefined && api.lastOkAt > failure.at
              ? `（${clockTime(api.lastOkAt)} 以降は再取得済み）`
              : null}
          </dd>
        </>
      )}
      {api.rates.map((rate) => (
        <Fragment key={rate.resource}>
          <dt>
            レート制限（{name} {rate.resource}）
          </dt>
          <dd>{rateScreenWords(rate, rateVerdict(api, rate, now), time)}</dd>
        </Fragment>
      ))}
      {api.rates.length > 0 || limited === undefined ? null : (
        <>
          <dt>レート制限（{name}）</dt>
          <dd>要求できる枠なし: {limitedScreenWords(limited, time)}</dd>
        </>
      )}
    </>
  );
}
