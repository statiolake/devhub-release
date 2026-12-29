/**
 * The box what an Agent's page and the Orchestrator's board draw stands in,
 * wherever they are: a pane, the row's region, a phone's page.
 */

import type { HTMLAttributes } from "react";
import "./agentsPage.css";

export function AgentsFrame({
  board = false,
  className,
  ...frame
}: HTMLAttributes<HTMLDivElement> & {
  /** It is the Orchestrator's board, or stands beside it. */
  readonly board?: boolean;
}) {
  return (
    <div
      {...frame}
      className={`app-shell agents-page${className === undefined ? "" : ` ${className}`}`}
      data-orchestrator={board ? "true" : undefined}
    />
  );
}
