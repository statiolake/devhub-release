/**
 * What a program the settings name comes to on this machine: its path, or
 * that it is not there. Under the field that names it, whichever that is.
 */

import type { SettingsResolvedRuntimeWire } from "../ipc/settings";
import { runtimeUnavailable } from "../model/runtimeMissing";
import { Fold } from "../shell/components/Fold";
import { PathLabel } from "../shell/components/shell/PathLabel";

export function ResolvedValue({
  value,
}: {
  readonly value: SettingsResolvedRuntimeWire;
}) {
  if (value.kind === "unavailable") {
    // "Not found" alone left a person with nothing to act on: it named neither
    // the program nor the search. The sentence is composed in one place for
    // every surface that reports a missing runtime.
    // The places searched are a whole PATH: folded under the sentence.
    const missing = runtimeUnavailable(value);
    return (
      <span
        className="picker-note-failure sf-resolved-missing"
        data-level="warning"
      >
        <span className="sf-resolved-words">
          {missing.shown}
          {missing.searched === undefined ? null : (
            <details className="sf-extension-asks sf-resolved-searched">
              <Fold>探した場所</Fold>
              <ul>
                {missing.searched.map((place, at) => (
                  // A PATH may name a directory twice.
                  <li key={at}>{place}</li>
                ))}
              </ul>
            </details>
          )}
        </span>
      </span>
    );
  }
  return (
    <code className="mac-mono sf-resolved">
      <PathLabel path={value.value} />
    </code>
  );
}
