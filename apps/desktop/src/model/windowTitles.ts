/**
 * The name of each of DevHub's pages. Main sets it as it creates a window, and
 * the page as it loads: Electron applies a page's title to its window and would
 * overwrite main's. The shell window's depends on what is on screen, so main
 * refuses its page's title (`page-title-updated`, `ShellWindow`) and names it
 * by `shellWindowTitle` (`main/shell/shellTitle.ts`).
 *
 * macOS shows these in Mission Control, the Window menu and the window
 * switcher. The application's own name is the bundle's (`app.setName` in
 * `main.ts`).
 */

export type ShellWindowKind =
  | "shell"
  | "settings"
  | "taskManager"
  | "tokenManager"
  | "toasts"
  | "picker"
  | "sidebar"
  | "agents"
  | "pane"
  | "side"
  | "editor"
  | "tooltip";

export const TASK_MANAGER = "Task Manager";
export const TOKEN_MANAGER = "Token Manager";

export const WINDOW_TITLES: Readonly<Record<ShellWindowKind, string>> = {
  shell: "DevHub",
  settings: "DevHub 設定",
  taskManager: `DevHub ${TASK_MANAGER}`,
  tokenManager: `DevHub ${TOKEN_MANAGER}`,
  // The rest are no windows of their own, and nothing displays theirs: they are
  // here so that a page sets its title without asking whether it is one that
  // has one.
  toasts: "DevHub",
  picker: "DevHub",
  sidebar: "DevHub",
  agents: "DevHub",
  pane: "DevHub",
  side: "DevHub",
  editor: "DevHub",
  tooltip: "DevHub",
};

/**
 * What today's daily-folder Workspace is called while it is Scratch
 * (`AppModel.labels` applies it).
 */
export const SCRATCH_NAME = "Scratch";

/**
 * What the Orchestrator row's Workspace is called, applied as `SCRATCH_NAME`
 * is.
 */
export const ORCHESTRATOR_NAME = "Orchestrator";

const TITLE_SEPARATOR = " — ";

export interface ShellTitleParts {
  /**
   * What is being looked at now: the file the Editor shows, or what the
   * selected Agent says it is doing. Absent: nothing more specific than the
   * Workspace.
   */
  readonly element: string | undefined;
  /** With the Issue it is on after its name when one is known (`workReference`). */
  readonly workspace: string;
}

/**
 * From the most specific to the least (`docs/window-and-pages.md`, "The
 * window's title"). DevHub and the Workspace are in every title: a title is the
 * only handle an activity tracker has on what a window is, and without them a
 * day's work cannot be put to its project. A missing element is left out, with
 * nothing in its place.
 */
export function shellWindowTitle(parts: ShellTitleParts): string {
  const element = parts.element?.trim();
  const workspace = parts.workspace.trim();
  // A caller with none has a bug about the model, not about the title.
  if (workspace === "") {
    throw new Error("the shell window's title has no workspace to name");
  }
  return [element === "" ? undefined : element, workspace, WINDOW_TITLES.shell]
    .filter((segment): segment is string => segment !== undefined)
    .join(TITLE_SEPARATOR);
}

/**
 * The title as it is cut when it does not fit: the element (`head`) gives way,
 * and what says which window this is, the Workspace and DevHub (`tail`), stays.
 * An element with a ` — ` of its own is still all head.
 */
export function splitTitle(title: string): {
  readonly head: string;
  readonly tail: string;
} {
  const parts = title.split(TITLE_SEPARATOR);
  if (parts.length < 3) return { head: "", tail: title };
  return {
    head: parts.slice(0, -2).join(TITLE_SEPARATOR),
    tail: `${TITLE_SEPARATOR}${parts.slice(-2).join(TITLE_SEPARATOR)}`,
  };
}
