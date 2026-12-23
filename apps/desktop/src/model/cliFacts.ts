/**
 * What a profile's CLI says of its own work, by its kind: for whoever has to
 * know it of an Agent whose conversation has no session yet, or of a member
 * known by its kind alone. What a session itself says of its CLI is in
 * `SessionFacts`. A kind that is added says all of it here.
 */

import type { AgentProfileKind } from "./agentProfile.js";

export interface CliFacts {
  /**
   * It says when everything it has working in the background has ended
   * (`Transcript.backgroundTasks`), so an Agent of it that reads `idle` has
   * nothing outstanding.
   */
  readonly saysBackgroundWork: boolean;
  /**
   * It says what its responses did with the prompt cache (`PromptCache`):
   * without it no cache fact ever comes from the Agent.
   */
  readonly saysPromptCache: boolean;
}

const SAYS_NEITHER: CliFacts = {
  saysBackgroundWork: false,
  saysPromptCache: false,
};

const CLI_FACTS: Readonly<Record<AgentProfileKind, CliFacts>> = {
  claude: { saysBackgroundWork: true, saysPromptCache: true },
  // It says it of its subagents, never of a command it left running.
  codex: SAYS_NEITHER,
  cursor: SAYS_NEITHER,
  opencode: SAYS_NEITHER,
  acp: SAYS_NEITHER,
  custom: SAYS_NEITHER,
};

/** Of `kind`, a profile's; one no profile has any more, or none, says nothing. */
export function cliFacts(kind: string | undefined): CliFacts {
  return kind !== undefined && Object.hasOwn(CLI_FACTS, kind)
    ? CLI_FACTS[kind as AgentProfileKind]
    : SAYS_NEITHER;
}
