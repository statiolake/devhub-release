import type { BufferId } from "../core/types";
import { updateBuffer } from "./buffers";
import type { Session } from "./model";

export function setModified(
  session: Session,
  buffer: BufferId,
  modified: boolean,
): Session {
  return updateBuffer(session, buffer, { text: { modified } });
}
