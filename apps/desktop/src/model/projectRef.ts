import { OWNER_PATTERN } from "./github.js";

export function sameProject(a: string, b: string): boolean {
  return projectKey(a) === projectKey(b);
}

export function projectKey(ref: string): string {
  return ref.trim().toLowerCase();
}

export function projectRefProblem(ref: string): boolean {
  return parseProjectRef(ref) === undefined;
}

const PROJECT_REF = new RegExp(`^(${OWNER_PATTERN})/(\\d{1,9})$`, "u");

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
