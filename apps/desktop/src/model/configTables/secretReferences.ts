/**
 * What the settings that name secrets share: each takes references
 * (`model/secretRef.ts`), or sources of them, and each refusal is the
 * parser's sentence at the one that is wrong.
 */

import {
  MIGRATE_SECRETS,
  DEFAULT_NAMESPACE,
  holdsReference,
  namedRefProblem,
  secretSourceProblem,
  DEFAULT_REF_FORM,
  DEVHUB_SOURCE_FORM,
  OP_SOURCE_FORM,
} from "../secretRef.js";
import type { ValueRefusal } from "./declare.js";
import { spelled, type TomlPath } from "../tomlPath.js";

/** What a list of sources is a list of, after its type. */
export const SOURCES = `of sources (${DEVHUB_SOURCE_FORM} か ${OP_SOURCE_FORM})`;

/**
 * Why `value` is not a secret reference in a field that takes one, `path`
 * the field: the parser's sentence, and, for one that begins as no reference
 * (a value of the store before references was a bare name), how `secrets
 * migrate` rewrites it.
 */
function referenceRefusal(
  path: TomlPath,
  value: string,
): ValueRefusal | undefined {
  const problem = namedRefProblem(value);
  if (problem === undefined) return undefined;
  const before = holdsReference(value)
    ? ""
    : `以前の形（保存先の名前だけ）で書いたものなら、コマンドラインの「${MIGRATE_SECRETS}」が保存先の項目を ${DEFAULT_NAMESPACE} の名前空間（${DEFAULT_REF_FORM}）に移し、この設定を参照に書き換えます。`;
  return {
    code: "invalid_secret_reference",
    hint: `${spelled(path)} はシークレットの参照を取ります: ${problem}${before}`,
  };
}

/** The first refusal of `value`, a reference or a list of them, at `path`. */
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

/** The rule of a list of sources. */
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
