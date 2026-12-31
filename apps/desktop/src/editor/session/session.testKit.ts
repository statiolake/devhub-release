import type { BufferId } from "../core/types";
import { updateBuffer } from "./buffers";
import type { Session } from "./model";

export function setModified(
  session: Session,
  bufferId: BufferId,
  modified: boolean,
): Session {
  return updateBuffer(session, bufferId, { text: { modified } });
}
