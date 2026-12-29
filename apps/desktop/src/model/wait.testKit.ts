/** Every step and every cause there is (`wait.ts`), for the tests that hold of each. */

import { linkId } from "./github.js";
import type { Cause, NextStep } from "./wait.js";

const WITHOUT_MORE: Readonly<Record<Exclude<NextStep["kind"], "tell">, true>> =
  {
    pass: true,
    words: true,
    no_leader: true,
    draft: true,
    screening: true,
    github: true,
    rate_limit: true,
    sessions: true,
    background: true,
    closing: true,
  };

export const STEPS: readonly NextStep[] = [
  ...(Object.keys(WITHOUT_MORE) as (keyof typeof WITHOUT_MORE)[]).map(
    (kind): NextStep => ({ kind }),
  ),
  { kind: "no_leader", screening: true },
  ...(["member", "leader", "master"] as const).map(
    (rung): NextStep => ({ kind: "tell", rung, event: "no_progress" }),
  ),
];

export const CAUSES: readonly Cause[] = [
  { kind: "no_leader" },
  { kind: "no_profile" },
  { kind: "github" },
  { kind: "card", key: linkId("example/app#7") },
];
