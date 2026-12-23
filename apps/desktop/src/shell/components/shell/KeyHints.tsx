/**
 * The two or three keys that matter where nothing is yet: an empty
 * Workspace, an empty Editor buffer (`docs/design-language.md`, "Where a key
 * is told"). Each is a thing one does and the keys in effect for it; one the
 * person has bound to nothing is not listed.
 */

import { displayKeys } from "../../../model/keyNotation";

export interface KeyHint {
  readonly name: string;
  /** The first of its keys, as the bindings write it; absent: none. */
  readonly keys: string | undefined;
}

export function KeyHints({ hints }: { readonly hints: readonly KeyHint[] }) {
  const bound = hints.filter((one) => one.keys !== undefined);
  if (bound.length === 0) return null;
  return (
    <dl className="mac mac-key-hints">
      {bound.map((one) => (
        <div key={one.name}>
          <dt>{one.name}</dt>
          <dd>{displayKeys(one.keys!)}</dd>
        </div>
      ))}
    </dl>
  );
}
