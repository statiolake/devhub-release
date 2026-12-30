import { errorWireAt } from "./failure.js";
import { obstacleSaid, type ResumeRefused } from "./resumeObstacle.js";

/** `technical`: what 「詳細をコピー」 has. */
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
