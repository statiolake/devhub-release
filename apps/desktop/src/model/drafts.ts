/**
 * When a draft goes before the person: what keeps an escalation held back
 * (`isDraft`: an agent's own, or one something stronger outranked) from
 * being shown.
 */

import type { Agent } from "./agent.js";
import { isHeld, standsForCondition, type Escalation } from "./escalations.js";
import { forMaster, standsAny } from "./forMaster.js";
import { judge } from "./loop.js";
import { agentStopped } from "./memberState.js";
import { wordsDue, type TaskMoment } from "./taskMoment.js";

/**
 * Whether draft `one` of the open task of `moment` may be shown now:
 *
 * - nothing else stands on the task: no other escalation, no trouble;
 * - its member is neither busy (`memberBusy`) nor about to be (`wordsDue`: a
 *   pass would send it words, and the run would withdraw what was shown). A
 *   held one that stands for a condition (`standsForCondition`: a
 *   `browser_handover`, whose turn is the wait) does not wait for the run:
 *   the condition rules it;
 * - the task is not otherwise active (`judge` with its member set aside: the
 *   person's answer on its way, a leader turn about it);
 * - no CLI's prompt of its member waits to be raised (`promptWaits`), which
 *   takes the slot first;
 * - its raiser stopped (`agentStopped`: idle or gone; a CLI's prompt waiting
 *   on the person is not stopping). A held one was shown before: its
 *   raiser's turn has ended since.
 */
export function draftMayShow(
  one: Escalation,
  moment: TaskMoment,
  {
    memberBusy,
    promptWaits,
  }: { readonly memberBusy: boolean; readonly promptWaits: boolean },
): boolean {
  const { task, now, escalations, troubles } = moment;
  if (standsAny(forMaster(task.id, escalations, troubles))) return false;
  if (memberBusy && !(isHeld(one) && standsForCondition(one))) return false;
  if (judge(moment, "member") === "active" || wordsDue(moment).length > 0)
    return false;
  if (promptWaits) return false;
  if (isHeld(one) || one.raisedBy === undefined) return true;
  const raiser: Agent | undefined = now.live.get(one.raisedBy);
  return raiser === undefined || agentStopped(raiser);
}
