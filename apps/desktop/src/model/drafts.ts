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
 * Whether draft `one` of the open task of `moment` may be shown now: its task
 * is at rest, its member's run apart from it (`judge`), and nothing else stands
 * on it.
 *
 * Words due to the member (`wordsDue`) would start a run, which would withdraw
 * what was shown. A held one that stands for a condition (`standsForCondition`:
 * a `browser_handover`, whose turn is the wait) does not wait for the run: the
 * condition rules it.
 *
 * A CLI's prompt waiting to be raised (`promptWaits`) takes the slot first.
 *
 * Its raiser has stopped (`agentStopped`): a CLI's prompt waiting on the person
 * is not stopping. A held one was shown before: its raiser's turn has ended
 * since.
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
