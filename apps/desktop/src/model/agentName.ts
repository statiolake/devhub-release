import type { AgentProfile } from "./agentProfile.js";
import { textLength } from "./textLimits.js";
import { DomainErrorCode, invalid } from "./domainError.js";

/** How many characters a name may have: an Agent's, or its profile's. */
export const AGENT_NAME_MAX = 256;

export type AgentNameProblem = "blank" | "long" | "nul";

export function agentNameProblem(name: string): AgentNameProblem | undefined {
  if (name.trim() === "") return "blank";
  if (name.includes("\0")) return "nul";
  return textLength(name) > AGENT_NAME_MAX ? "long" : undefined;
}

export const AGENT_NAME_PROBLEMS: Readonly<Record<AgentNameProblem, string>> = {
  blank: "空白だけの名前は使えません。",
  long: `${String(AGENT_NAME_MAX)} 文字以内の名前にしてください。`,
  nul: "名前に使えない文字が含まれています。",
};

export const AGENT_NAME_RULE = `a name: at most ${String(AGENT_NAME_MAX)} characters, not all of them spaces, and no NUL`;

export function isAgentName(name: string): boolean {
  return agentNameProblem(name) === undefined;
}

export function devhubLabel(
  profile: Pick<AgentProfile, "displayName">,
  ordinal: number,
): string {
  return ordinal === 1
    ? profile.displayName
    : `${profile.displayName} ${String(ordinal)}`;
}

export function checkedAgentName(name: string): string {
  if (!isAgentName(name)) throw invalid(DomainErrorCode.InvalidDisplayName);
  return name;
}
