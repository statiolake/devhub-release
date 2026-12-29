/**
 * What the Agent goes on with by itself, over the composer: its goal
 * (`model/goal.ts`) and its loop (`model/agentLoop.ts`), a quiet panel each.
 * A panel says how it stands, its facts and its words, and has the requests
 * it takes now as buttons, each the same request its line in the composer
 * makes (`/goal pause`, `/loop stop`); a page that may ask for none of them
 * (`useStandingRequests`) draws none. It arrives and leaves as content does.
 *
 * The goal is what its keeper last said (`Transcript.goal`): the CLI, or
 * DevHub for a CLI that has none, and then its panel says that the checks are
 * DevHub's. The loop is DevHub's for every Agent (`Transcript.loop`). Neither
 * is kept here. Spending is drawn for the goal alone: it is how far the Agent
 * has got on its own, which decides whether the person steps in.
 */

import { AskButton } from "../components/AskButton";
import {
  RESUME_LABEL,
  PAUSE_LABEL,
  STANDING_NAMES,
} from "../../model/ongoingWork";
import { useMemo } from "react";
import {
  loopActions,
  loopFacts,
  loopHeldBy,
  loopStatusWords,
  loopWhy,
  type ShownLoop,
} from "../../model/agentLoop";
import { RETRY_LABEL } from "../../model/noticeWords";
import type { Transcript } from "../../model/conversation";
import type { AgentGoal } from "../../model/goal";
import {
  goalActions,
  goalAtWork,
  goalFacts,
  goalStatusWords,
  resumeChecksAgain,
} from "../../model/goal";
import { LingeringList } from "../motion";
import {
  useConversationActions,
  useStandingRequests,
} from "./ConversationContext";

const ACTION_WORDS = {
  pause: PAUSE_LABEL,
  resume: RESUME_LABEL,
  retry: RETRY_LABEL,
  clear: "外す",
  stop: "止める",
  dismiss: "閉じる",
} as const;

/** What the row's dot says: at it, waiting for the person, or over. */
type Mark = "working" | "waiting" | "done";

function StandingRow({
  name,
  status,
  mark,
  facts,
  words,
  why,
  buttons,
}: {
  readonly name: string;
  readonly status: string;
  readonly mark: Mark;
  readonly facts: string | undefined;
  readonly words: string;
  readonly why: string | undefined;
  readonly buttons: readonly {
    readonly label: string;
    readonly press: () => Promise<void>;
  }[];
}) {
  const { reportFailure } = useConversationActions();
  const mayAsk = useStandingRequests();
  return (
    <div
      className="conversation-standing"
      role="status"
      aria-label={`${name} (${status}): ${words}`}
      data-mark={mark}
    >
      <div className="conversation-standing-head">
        <span
          className="mac-dot conversation-standing-mark"
          aria-hidden="true"
        />
        <span className="conversation-standing-status">
          {name} · {status}
        </span>
        {facts === undefined ? null : (
          <span className="conversation-standing-facts" title={facts}>
            {facts}
          </span>
        )}
        {mayAsk
          ? buttons.map(({ label, press }) => (
              <AskButton
                key={label}
                data-size="small"
                ask={press}
                failed={reportFailure}
              >
                {label}
              </AskButton>
            ))
          : null}
      </div>
      <div className="conversation-standing-words" title={words}>
        {words}
      </div>
      {why === undefined ? null : (
        <div className="conversation-standing-why" title={why}>
          {why}
        </div>
      )}
    </div>
  );
}

function goalMark(goal: AgentGoal): Mark {
  return goalAtWork(goal.status)
    ? "working"
    : goal.status === "complete"
      ? "done"
      : "waiting";
}

function LoopRow({
  loop,
  now,
  transcript,
}: {
  readonly loop: ShownLoop;
  readonly now: number;
  readonly transcript: Transcript;
}) {
  const { loop: ask } = useConversationActions();
  return (
    <StandingRow
      name={STANDING_NAMES.loop}
      status={loopStatusWords(loop)}
      mark={
        loop.ended !== undefined
          ? "done"
          : loop.paused !== undefined
            ? "waiting"
            : "working"
      }
      facts={loopFacts(loop, now)}
      words={loop.instruction}
      why={loopWhy(
        loop,
        loop.due ? loopHeldBy(transcript, loop.limit) : undefined,
        now,
      )}
      buttons={loopActions(loop).map((action) => ({
        label: ACTION_WORDS[loop.ended === undefined ? action : "dismiss"],
        press: () => ask({ action }),
      }))}
    />
  );
}

export function StandingBar({
  transcript,
}: {
  readonly transcript: Transcript;
}) {
  const { goal: ask } = useConversationActions();
  const { goal, loop, session } = transcript;
  // How a time is said (the clock alone, or with the date) is as of the last
  // change: one further off than that does not come nearer unsaid.
  const now = useMemo(() => {
    void [goal, loop];
    return Date.now();
  }, [goal, loop]);
  return (
    <LingeringList>
      {[
        ...(goal === undefined
          ? []
          : [
              <StandingRow
                key="goal"
                name={STANDING_NAMES.goal}
                status={goalStatusWords(goal.status)}
                mark={goalMark(goal)}
                facts={goalFacts(goal, session.goals, now)}
                words={goal.objective}
                why={goal.lastReason}
                buttons={(session.goals === undefined
                  ? []
                  : goalActions(goal, session.goals)
                ).map((action) => ({
                  label:
                    ACTION_WORDS[
                      action === "resume" && resumeChecksAgain(goal.status)
                        ? "retry"
                        : action
                    ],
                  press: () => ask({ action }, "pressed"),
                }))}
              />,
            ]),
        ...(loop === undefined
          ? []
          : [
              <LoopRow
                key="loop"
                loop={loop}
                now={now}
                transcript={transcript}
              />,
            ]),
      ]}
    </LingeringList>
  );
}
