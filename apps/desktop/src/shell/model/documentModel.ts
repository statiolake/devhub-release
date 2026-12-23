/**
 * The document's one Model: main's facts as they arrive in the window's
 * document, and the document's own two (its size, and what it draws over
 * them until main has it: `LayoutPreview`). Every view of the document derives
 * what it draws from here, through a selector (`useModel`); nothing keeps a
 * copy of a fact.
 *
 * # How a fact arrives
 *
 * Each part is subscribed once for the document, the first time anything
 * reads it: main tells it as it stands, then each time it changes, in order.
 * An act answers with the snapshot too, which says which is newer (`#offer`).
 * What waits is always the newest. What arrives within
 * one frame is applied together, at the frame (`flush`): one push of the
 * snapshot, the arrangement and the title for one Workspace switch is one
 * change of the Model and one commit, not three.
 *
 * Applied, a value keeps every part equal to the last one's as the last
 * one's object (`shareStructure`): a Workspace, an Agent, a region that did
 * not move is `===` what was drawn, so a view whose selection did not change
 * is not drawn again. The Model is a new object only when something in it
 * changed, and only the readers of the parts that changed are told.
 *
 * The size and the preview are the document's: applied at once, in the
 * event that moved them, so a drag moves every region it touches in that
 * frame.
 */

import { Listeners } from "../../model/listeners";
import { useCallback, useRef, useSyncExternalStore } from "react";
import type {
  AppIntentWire,
  AppOutcomeWire,
  AppSnapshotWire,
  ConfirmationPurposeWire,
  ContextWire,
  OrchestratorPlaceWire,
  OrchestratorViewStateWire,
} from "../../ipc/appShell";
import type { AppErrorWire } from "../../ipc/failure";
import { type ShellBridge } from "../../ipc/contract";
import { EMPTY_BOARD, GITHUB_IDLE } from "../../ipc/orchestratorBoard";
import type { KeyboardPlacedWire } from "../../ipc/window";
import type { Size } from "../../model/geometry";
import { taskId } from "../../model/orchestrationIds";
import { GRAPH_VIEW } from "../../model/orchestratorView";
import type { TreeDividing } from "../../model/windowLayout";
import { toAppError } from "../failure";
import { shellBridge } from "../window/bridge";
import { shareStructure } from "./sharedStructure";

/**
 * Where the page is, when that is not what main's snapshot says: a Workspace
 * the person has just chosen, until main is there too, and on the phone its
 * own address (`web/here.ts`), which main's selection never is. It is
 * drawn over the snapshot (`contextOf`, `usePaneView`), never written into it.
 */
export interface Here {
  readonly context?: ContextWire;
  /** The tree that goes with it (`previewed`). */
  readonly editorKey?: string;
  /** What the Orchestrator's pane shows. */
  readonly view?: OrchestratorViewStateWire;
}

/**
 * What the document says while it says it, drawn over what main said: a
 * divider being dragged, the compact Sidebar floating, where the page is
 * (`Here`). Each is the document's own until main is told the result; it
 * stays drawn until main's own is (`previewUntil`).
 */
export interface LayoutPreview {
  readonly here?: Here;
  /** What the Orchestrator's pane was just told to show, until main says it (`#foreseeView`). */
  readonly orchestratorView?: OrchestratorViewStateWire;
  readonly sidebarWidth?: number;
  readonly sidebarOverlay?: boolean;
  /** A tree's seam being dragged (`PaneApp.tsx`). */
  readonly dividing?: TreeDividing;
}

/**
 * The parts main tells the document as they stand, each by the bridge's way
 * to hear it, which says what it is. A new one is a line here, and its value
 * until main has said it in `UNTIL_SAID` where that is not "nothing".
 */
const PUSHED = {
  /** Main's projection. */
  snapshot: "onSnapshot",
  promptCaches: "onPromptCaches",
  appearance: "onAppearance",
  /** What the window holds. */
  arrangement: "onWindowArrangement",
  /** The questions on the modal layer. */
  modals: "onModals",
  repositoryStatus: "onRepositoryStatus",
  usageLimits: "onUsageLimits",
  board: "onOrchestratorBoard",
  githubStatus: "onGitHubStatus",
  agentProfiles: "onAgentProfiles",
  agentActions: "onAgentActions",
  /** The window's name, as main gave it to the OS. */
  windowTitle: "onWindowTitle",
  /** Whether the chord prefix is armed. */
  chordKeys: "onChordKeys",
} as const satisfies Readonly<Record<string, keyof ShellBridge>>;

type PushedPart = keyof typeof PUSHED;

/** What main says of a part. */
type Said<P extends PushedPart> = Parameters<
  Parameters<ShellBridge[(typeof PUSHED)[P]]>[0]
>[0];

/** What stands before main has said a part; one not here is undefined until then. */
const UNTIL_SAID = {
  promptCaches: {},
  modals: [],
  repositoryStatus: { workspaces: [] },
  usageLimits: { clis: [] },
  board: EMPTY_BOARD,
  githubStatus: GITHUB_IDLE,
  agentProfiles: {
    availability: "unavailable",
    diagnostic: "projection_unavailable",
    profiles: [],
  },
  agentActions: [],
  windowTitle: "",
} as const satisfies { readonly [P in PushedPart]?: Said<P> };

type PushedParts = {
  readonly [P in PushedPart]:
    | Said<P>
    | (P extends keyof typeof UNTIL_SAID ? never : undefined);
};

export interface Model extends PushedParts {
  /**
   * Where main placed the keyboard, newest first: applied with the
   * arrangement it is for, so a placement said and replaced within one
   * frame is never acted on (`window/keyboard.ts`).
   */
  readonly placement: KeyboardPlacedWire | undefined;
  /** The document's size. */
  readonly size: Size;
  /** What the document says over main's now. */
  readonly preview: LayoutPreview;
}

export type DocumentPart = keyof Model;

/** What a dispatch came back asking to have confirmed. */
export interface PendingConfirmation {
  readonly confirmationId: string;
  readonly purpose: ConfirmationPurposeWire;
}

function windowSize(): Size {
  return { width: window.innerWidth, height: window.innerHeight };
}

/**
 * Raise a failure to main, unless main already drew it: a refused request,
 * handed back marked `reported`, did not begin here.
 */
export function raiseUnlessReported(
  bridge: Pick<ShellBridge, "raiseFailure">,
  error: AppErrorWire,
): void {
  if (error.reported === true) return;
  bridge.raiseFailure(error);
}

interface Listener {
  readonly parts: ReadonlySet<DocumentPart>;
  readonly heard: () => void;
}

export class DocumentModel {
  #model: Model;
  readonly #bridge: ShellBridge;
  readonly #connected = new Set<DocumentPart>();
  readonly #pending = new Map<DocumentPart, unknown>();
  readonly #listeners = new Listeners<Listener>();
  /** What was said apart from the Model, to apply with it (`atFrame`). */
  readonly #alongside: (() => void)[] = [];
  #frame: number | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** The newest of what an act answers with too (`#offer`). */
  #snapshotRevision = -1;

  constructor(bridge: ShellBridge) {
    this.#bridge = bridge;
    this.#model = {
      snapshot: undefined,
      appearance: undefined,
      arrangement: undefined,
      chordKeys: undefined,
      ...UNTIL_SAID,
      placement: undefined,
      size: windowSize(),
      preview: {},
    };
  }

  /** The Model as it stands. */
  readonly get = (): Model => this.#model;

  /**
   * Hear every change of `parts`, connecting each the first time it is
   * read. Returns the unsubscribing.
   */
  subscribe(parts: readonly DocumentPart[], heard: () => void): () => void {
    for (const part of parts) this.#connect(part);
    const listener: Listener = { parts: new Set(parts), heard };
    return this.#listeners.add(listener);
  }

  /** Hand a failure to main. What arrived is never raised again. */
  readonly raise = (error: unknown): void => {
    raiseUnlessReported(this.#bridge, toAppError(error));
  };

  /**
   * Ask main for a change. The snapshot it answers with is applied as a
   * pushed one is; a confirmation it asks for goes to `confirm`, or, by
   * default, to main's modal layer, the one place a question is both seen
   * and answered. A refusal is raised.
   */
  readonly dispatch = async (
    intent: AppIntentWire,
    confirm: (confirmation: PendingConfirmation) => void = this.#askMain,
  ): Promise<AppOutcomeWire | undefined> => {
    // Asked first, then drawn: main starts on it while the document draws.
    const asked = this.#bridge.dispatch(intent);
    this.foresee(intent, asked);
    try {
      const outcome = await asked;
      this.applySnapshot(outcome.snapshot);
      if (outcome.kind === "confirmation_required")
        confirm({
          confirmationId: outcome.confirmationId,
          purpose: outcome.purpose,
        });
      return outcome;
    } catch (error) {
      this.raise(error);
      return undefined;
    }
  };

  /**
   * Draw what a move the document can see the end of will show, now,
   * before main has it: going to a Workspace whose tree the window holds
   * (every one, `WindowArrangementWire.trees`) shows that tree and selects
   * its row in this frame, from what the document already knows. It is drawn
   * until main has answered: what main shows then was told before the answer
   * (`main/shell/documentOutbox.ts`), wherever it went. So is what the
   * Orchestrator's pane is told to show.
   */
  foresee(intent: AppIntentWire, asked: Promise<unknown>): void {
    this.#foreseeView(intent, asked);
    if (intent.type !== "select_context" || intent.context.kind !== "workspace")
      return;
    const { arrangement } = this.#model;
    if (arrangement?.state.surface.kind !== "editor") return;
    const { context } = intent;
    const tree = arrangement.trees.find(
      (one) => one.workspaceId === context.workspaceId,
    );
    if (tree === undefined) return;
    this.preview({
      here: {
        context: { kind: "workspace", workspaceId: tree.workspaceId },
        editorKey: tree.editorKey,
      },
    });
    this.previewUntil("here", asked);
  }

  /** The Orchestrator's diagram as it was last said, its popover with it: what leaving a task's page comes back to. */
  #under: OrchestratorPlaceWire = GRAPH_VIEW;

  #foreseeView(intent: AppIntentWire, asked: Promise<unknown>): void {
    const { preview, snapshot } = this.#model;
    // The page's own address says it (the phone), and has moved already.
    if (preview.here?.view !== undefined) return;
    const now = preview.orchestratorView ?? snapshot?.orchestratorView;
    let view: OrchestratorPlaceWire;
    if (intent.type === "show_orchestrator_view") {
      view =
        intent.view.kind === "task"
          ? { kind: "task", id: taskId(intent.view.id) }
          : intent.view;
      if (view.kind === "graph") this.#under = view;
    } else if (intent.type === "leave_orchestrator_view") {
      view = now?.view.kind === "task" ? this.#under : GRAPH_VIEW;
      this.#under = view;
    } else return;
    this.preview({
      orchestratorView: { arrived: "open", view },
    });
    this.previewUntil("orchestratorView", asked);
  }

  readonly #askMain = (confirmation: PendingConfirmation): void => {
    void this.#bridge
      .openModal({ kind: "close-confirmation", ...confirmation })
      .catch(this.raise);
  };

  /** A snapshot a call answered with, under the pushes' ordering rule. */
  readonly applySnapshot = (snapshot: AppSnapshotWire): void => {
    this.#offer("snapshot", snapshot);
  };

  /** What the document says now changes; `null` for a part ends it. */
  preview(change: {
    readonly [K in keyof LayoutPreview]?: LayoutPreview[K] | null;
  }): void {
    const next: Record<string, unknown> = { ...this.#model.preview };
    for (const [key, value] of Object.entries(change))
      if (value === null || value === undefined || value === false)
        delete next[key];
      else next[key] = value;
    this.#applyNow({ preview: next as LayoutPreview });
  }

  /**
   * The preview's `part` is what main was just told, and `answered` is its
   * answer: it is drawn until then, and goes in the frame the arrangement
   * main said before it answered is drawn in (`atFrame`), never before. So
   * nothing is drawn, for a frame, as it was before the drag. What the
   * pointer has said since (another drag) stays.
   */
  previewUntil(part: keyof LayoutPreview, answered: Promise<unknown>): void {
    const told = this.#model.preview[part];
    const over = () => {
      this.atFrame(() => {
        if (this.#model.preview[part] === told) this.preview({ [part]: null });
      });
    };
    void answered.then(over, over);
  }

  /**
   * Parts given outright, now, and never asked of main: a test's state of
   * the document (`model.fixture.ts`).
   */
  seed(parts: Partial<Model>): void {
    for (const part of Object.keys(parts) as DocumentPart[])
      this.#connected.add(part);
    this.#applyNow(parts);
  }

  /** As it arrives: only the newest waits. */
  #offer<P extends DocumentPart>(part: P, value: Model[P]): void {
    if (!this.#newest(part, value)) return;
    this.#pending.set(part, value);
    this.#schedule();
  }

  #newest(part: DocumentPart, value: unknown): boolean {
    if (part !== "snapshot") return true;
    const { revision } = value as AppSnapshotWire;
    if (revision < this.#snapshotRevision) return false;
    this.#snapshotRevision = revision;
    return true;
  }

  #schedule(): void {
    if (this.#frame !== undefined) return;
    this.#frame = requestAnimationFrame(this.#flush);
    // A document not on screen draws no frames; what arrives is applied
    // all the same.
    this.#timer = setTimeout(this.#flush, 100);
  }

  readonly #flush = (): void => {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#frame = undefined;
    this.#timer = undefined;
    const arrived: Partial<Record<DocumentPart, unknown>> = {};
    for (const [part, value] of this.#pending) arrived[part] = value;
    this.#pending.clear();
    this.#applyNow(arrived as Partial<Model>);
    for (const apply of this.#alongside.splice(0)) apply();
  };

  /**
   * Apply a push main makes apart from the Model (a page host's, say) at
   * the frame the Model's own arrivals are applied, after them: what main
   * said in order is drawn in that order, never a later fact before the
   * arrangement it follows (a browser's tabs without the one its pane
   * still names).
   */
  atFrame(apply: () => void): void {
    this.#alongside.push(apply);
    this.#schedule();
  }

  /** Apply `changes` sharing structure, and tell the readers of what moved. */
  #applyNow(changes: Partial<Model>): void {
    const before = this.#model;
    const moved = new Set<DocumentPart>();
    const next: Record<string, unknown> = { ...before };
    for (const [part, value] of Object.entries(changes) as [
      DocumentPart,
      unknown,
    ][]) {
      const shared = shareStructure(before[part], value);
      if (shared === before[part]) continue;
      next[part] = shared;
      moved.add(part);
    }
    if (moved.size === 0) return;
    this.#model = next as unknown as Model;
    const said = this.#model.snapshot?.orchestratorView?.view;
    if (moved.has("snapshot") && said?.kind === "graph") this.#under = said;
    this.#listeners.each((listener) => {
      if ([...moved].some((part) => listener.parts.has(part))) listener.heard();
    });
  }

  /** Subscribe to `part`, the first time it is needed. */
  #connect(part: DocumentPart): void {
    if (this.#connected.has(part)) return;
    this.#connected.add(part);
    switch (part) {
      case "placement":
        this.#bridge.onPlaceKeyboard((wire) => {
          this.#offer("placement", wire);
        });
        return;
      case "size":
        window.addEventListener("resize", () => {
          this.#applyNow({ size: windowSize() });
        });
        return;
      case "preview":
        return;
      default:
        this.#hear(part);
    }
  }

  #hear<P extends PushedPart>(part: P): void {
    const listen = this.#bridge[PUSHED[part]] as (
      heard: (value: Model[P]) => void,
    ) => unknown;
    listen((value) => {
      this.#offer(part, value);
    });
  }
}

/** One Model per document, which is one per bridge. */
const models = new WeakMap<object, DocumentModel>();

export function documentModel(
  bridge: ShellBridge = shellBridge(),
): DocumentModel {
  let model = models.get(bridge);
  if (model === undefined) {
    model = new DocumentModel(bridge);
    models.set(bridge, model);
  }
  return model;
}

/** Some parts of the Model, as they stand. */
export function partsOf<P extends DocumentPart>(
  model: Model,
  parts: readonly P[],
): Pick<Model, P> {
  return Object.fromEntries(
    parts.map((part) => [part, model[part]]),
  ) as unknown as Pick<Model, P>;
}

/**
 * A view of the Model: `select` derives what the caller draws from the
 * `parts` it reads, and the caller is drawn again only when that changes.
 * What `select` returns is plain data compared by content (`shareStructure`:
 * a part equal to the last one is the last one's object), never a function,
 * a Map or a Set.
 */
export function useModel<T>(
  parts: readonly DocumentPart[],
  select: (model: Model) => T,
): T {
  const model = documentModel();
  const held = useRef<
    { model: Model; select: (model: Model) => T; view: T } | undefined
  >(undefined);
  const key = parts.join();
  const subscribe = useCallback(
    (heard: () => void) =>
      model.subscribe(key.split(",") as DocumentPart[], heard),
    // `key` stands for `parts`, whose identity is the caller's.
    [model, key],
  );
  const view = () => {
    const now = model.get();
    const last = held.current;
    if (last !== undefined && last.model === now && last.select === select)
      return last.view;
    const next = shareStructure(last?.view, select(now));
    held.current = { model: now, select, view: next };
    return next;
  };
  return useSyncExternalStore(subscribe, view);
}

/** Where the page is: where it says itself, else main's selection. */
export function contextOf(
  { selection }: Pick<AppSnapshotWire, "selection">,
  { here }: LayoutPreview,
): ContextWire {
  return here?.context ?? selection.context;
}

/** `contextOf` of the snapshot a view is given. */
export function useContextOf(
  snapshot: Pick<AppSnapshotWire, "selection">,
): ContextWire {
  return useModel(["preview"], ({ preview }) => contextOf(snapshot, preview));
}
