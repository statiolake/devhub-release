import { errorWireAt } from "./failure.js";
import { obstacleSaid, type ResumeRefused } from "./resumeObstacle.js";

/** The notice of a resume refused before anything was opened; `technical`: what 「詳細をコピー」 has. */
export function resumeRefusedNotice(
  { obstacle }: ResumeRefused,
  technical: string,
) {
  return {
    summary: errorWireAt("conversation_not_resumable").summary,
    detail: obstacleSaid(obstacle),
    technical,
  };
}
