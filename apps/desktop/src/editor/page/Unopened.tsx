/**
 * What stands in the place of a file's text that did not open, in a window
 * and in a picker's preview: why, and what opens it after all, after which
 * the keys go where `then` puts them.
 */

import { Failure } from "../../shell/components/shell/SurfaceState";
import type { UnopenedFile } from "./files";

export function Unopened({
  file: { summary, detail, again },
  then,
}: {
  readonly file: UnopenedFile;
  readonly then: () => void;
}) {
  return (
    <Failure
      summary={summary}
      detail={detail}
      actions={
        again && {
          quiet: {
            label: again.label,
            run: () => {
              again.run();
              then();
            },
          },
        }
      }
    />
  );
}
