/**
 * The parts with structure of their own, drawn once by DevHub's components
 * at the build (`scripts/build-frame-parts.mjs`) into the HTML a frame's
 * elements are made of (`elements.ts`): a frame has no React of DevHub's,
 * and a mark in a list of a thousand rows costs a mark.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { WORK_STATE_WORDS } from "../model/conversation";
import { DIRECT_TALK_STATE } from "../model/directTalk";
import { agentStatusWord } from "../model/agentStatus";
import {
  GATE_WORD,
  HELD_WORD,
  TASK_STATE_DISPLAY_WORDS,
  TASK_STATE_WORDS,
} from "../model/taskState";
import { StatusMark, type Status } from "../shell/components/StatusMark";
import {
  Empty,
  Failure,
  Waiting,
} from "../shell/components/shell/SurfaceState";
import { MORE, WORDS, type Templates } from "./templatesData";

/**
 * What `<dh-status>` says when the page gives no `word`. The state is the
 * page's own; the nearest of DevHub's that has the shape lends its word.
 */
const STATUS_WORDS: Readonly<Record<Status, string>> = {
  working: agentStatusWord("working"),
  background: agentStatusWord("background"),
  asking: agentStatusWord("waiting"),
  idle: agentStatusWord("idle"),
  done: WORK_STATE_WORDS.succeeded,
  failed: WORK_STATE_WORDS.failed,
  held: HELD_WORD,
  // A page's alone: DevHub draws this shape with no word.
  unseen: "未読込",
  neglected: TASK_STATE_DISPLAY_WORDS.neglected,
  gate: GATE_WORD,
  unread: TASK_STATE_WORDS.unread,
  direct: DIRECT_TALK_STATE,
  checking: TASK_STATE_DISPLAY_WORDS.checking,
  denied: WORK_STATE_WORDS.denied,
  interrupted: WORK_STATE_WORDS.interrupted,
  unknown: WORK_STATE_WORDS.unknown,
};

export function templates(): Templates {
  return {
    status: Object.fromEntries(
      (Object.entries(STATUS_WORDS) as [Status, string][]).map(
        ([status, word]) => [
          status,
          {
            word,
            html: renderToStaticMarkup(
              <StatusMark status={status} word={word} worded />,
            ),
          },
        ],
      ),
    ),
    empty: renderToStaticMarkup(<Empty title={WORDS} message={MORE} />),
    failure: renderToStaticMarkup(<Failure summary={WORDS} detail={MORE} />),
    wait: renderToStaticMarkup(<Waiting label={WORDS} />),
    waitLine: renderToStaticMarkup(<Waiting label={WORDS} line />),
  };
}
