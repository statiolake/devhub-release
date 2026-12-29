/** A Projects (v2) board, as the settings and the tasks name it: `OWNER/NUMBER`. */
import { OWNER_PATTERN } from "./github.js";

/** The same Project, as `OWNER/NUMBER` ignoring case. */
export function sameProject(a: string, b: string): boolean {
  return projectKey(a) === projectKey(b);
}

/** A Project's ref as compared: one spelling of each. */
export function projectKey(ref: string): string {
  return ref.trim().toLowerCase();
}

/** `my-org/7`: a Projects (v2) board, by its owner's login and its number. */
export function projectRefProblem(ref: string): boolean {
  return parseProjectRef(ref) === undefined;
}

const PROJECT_REF = new RegExp(`^(${OWNER_PATTERN})/(\\d{1,9})$`, "u");

/** A Project, as its address names it. */
export interface ProjectReference {
  readonly owner: string;
  readonly number: number;
}

export function parseProjectRef(ref: string): ProjectReference | undefined {
  const match = PROJECT_REF.exec(ref.trim());
  if (match === null) return undefined;
  const number = Number(match[2]);
  return number > 0 ? { owner: match[1]!, number } : undefined;
}

/** A board's page on GitHub: `https://github.com/orgs/OWNER/projects/N`. */
export function projectUrl(ref: string): string | undefined {
  const parsed = parseProjectRef(ref);
  return parsed === undefined
    ? undefined
    : `https://github.com/orgs/${parsed.owner}/projects/${String(parsed.number)}`;
}
