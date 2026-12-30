import type { TerminalSurfaceOf } from "./control/terminalController";
import type { RowMenuItem } from "../components/sidebar/rowMenu";
import type { TerminalAppearance } from "./theme";

/**
 * One terminal surface: a view of one PTY, drawn by DevHub
 * (`control/ControlTerminalSurface.tsx`, `docs/terminal-mode.md`).
 * The identity of the mount is the surface key, so an unrelated re-render
 * never reconnects it; a pooled `hidden` surface keeps its client while
 * another surface is on screen.
 */
export interface TerminalSurfaceProps
  extends Omit<TerminalSurfaceOf, "client">,
    Partial<Pick<TerminalSurfaceOf, "client">> {
  readonly appearance?: TerminalAppearance;
  readonly hideTitle?: boolean;
  /**
   * The surface is mounted but not on screen. It reports no geometry then: a
   * `display: none` host measures as nothing, and the fallback size would
   * resize the PTY behind the person's back.
   */
  readonly hidden?: boolean;
  /** The machine it runs on does not answer (`WorkspaceWire.silence`). */
  readonly silent?: boolean;
  /**
   * What a right-click on its text offers under copy and paste (its pane's
   * acts), asked as it is pressed. Absent: no menu.
   */
  readonly menu?: () => readonly RowMenuItem[];
}

export { ControlTerminalSurface as TerminalSurface } from "./control/ControlTerminalSurface";
