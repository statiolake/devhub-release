/** What the settings that name secrets share. */

import {
  BEFORE_REFERENCES,
  holdsReference,
  namedRefProblem,
  secretSourceProblem,
  DEVHUB_SOURCE_FORM,
  OP_SOURCE_FORM,
} from "../secretRef.js";
import type { ValueRefusal } from "./declare.js";
import { spelled, type TomlPath } from "../tomlPath.js";

export const SOURCES = `of sources (${DEVHUB_SOURCE_FORM} か ${OP_SOURCE_FORM})`;

/**
 * For one that begins as no reference (a value of the store before references
 * was a bare name), the parser's sentence goes with how `secrets migrate`
 * rewrites it.
 */
function referenceRefusal(
  path: TomlPath,
  value: string,
): ValueRefusal | undefined {
  const problem = namedRefProblem(value);
  if (problem === undefined) return undefined;
  const before = holdsReference(value) ? "" : BEFORE_REFERENCES;
  return {
    code: "invalid_secret_reference",
    hint: `${spelled(path)} はシークレットの参照を取ります: ${problem}${before}`,
  };
}

export function referencesIn(
  value: unknown,
  path: TomlPath,
): ValueRefusal | undefined {
  if (!Array.isArray(value)) return referenceRefusal(path, String(value));
  for (const [index, one] of value.entries()) {
    const refusal = referenceRefusal([...path, index], String(one));
    if (refusal !== undefined) return { ...refusal, at: [index] };
  }
  return undefined;
}

export function sourcesRule(
  values: readonly string[],
): ValueRefusal | undefined {
  for (const [index, value] of values.entries()) {
    const hint = secretSourceProblem(value);
    if (hint !== undefined)
      return {
        code: "invalid_secret_reference",
        at: [index],
        hint,
      };
  }
  return undefined;
}
