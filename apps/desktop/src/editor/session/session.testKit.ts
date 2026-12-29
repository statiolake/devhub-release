/** What the tests say of a session's buffers in the page's place. */

import type { BufferId } from "../core/types";
import { updateBuffer } from "./buffers";
import type { Session } from "./model";

/** `session` with a text for `buffer` that is modified, or not. */
export function setModified(
  session: Session,
  buffer: BufferId,
  modified: boolean,
): Session {
  return updateBuffer(session, buffer, { text: { modified } });
}
