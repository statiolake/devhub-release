import type { TerminalAppearance } from "./theme";
import type { TerminalClient } from "./client";

/**
 * One terminal surface: a view of one PTY, drawn by DevHub
 * (`control/ControlTerminalSurface.tsx`, `docs/terminal-mode.md`).
 * The identity of the mount is the surface key, so an unrelated re-render
 * never reconnects it; a pooled `hidden` surface keeps its client while
 * another surface is on screen.
 */
export interface TerminalSurfaceProps {
  readonly surfaceKey: string;
  readonly surfaceLabel: string;
  readonly appearance?: TerminalAppearance;
  readonly client?: TerminalClient;
  readonly hideTitle?: boolean;
  /**
   * The surface is mounted but not on screen. A pooled surface keeps its view
   * attached while it waits its turn; it must not report
   * geometry, because a `display: none` host measures as nothing and the
   * fallback size would resize the PTY behind the user's back.
   *
   * A surface that has *never* been on screen has neither yet: its view
   * is attached the first time it is shown. One that has been on screen
   * and is hidden again tells its view, which stops sending rows until it
   * is shown.
   */
  readonly hidden?: boolean;
  /**
   * Whether it may take the keyboard by itself (coming on screen, attached):
   * of a layout's panes, only the one with the keyboard. When it turns true
   * the surface takes it, if its region has the keyboard. Default true.
   */
  readonly takesFocus?: boolean;
}

export { ControlTerminalSurface as TerminalSurface } from "./control/ControlTerminalSurface";
