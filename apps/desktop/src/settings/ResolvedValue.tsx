import type { ConfiguredProgram } from "../model/configuredProgram";
import { runtimeUnavailable } from "../model/runtimeMissing";
import { Fold } from "../shell/components/Fold";
import { PathLabel } from "../shell/components/shell/PathLabel";

export function ResolvedValue({
  value,
}: {
  readonly value: ConfiguredProgram;
}) {
  if (value.kind === "unavailable") {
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
