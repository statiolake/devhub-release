/**
 * The document's one Model: main's facts as they arrive in the window's
 * document, and the document's own two (its size, and what the pointer is
 * saying while a divider is dragged). Every view of the document derives
 * what it draws from here, through a selector (`useModel`); nothing keeps a
 * copy of a fact.
 *
 * # How a fact arrives
 *
 * Each part is subscribed once for the document, the first time anything
 * reads it, and read once from main (or replayed, for the snapshot); its
 * ordering rule is decided as it arrives (`offer`), so what waits is always
 * the newest. What arrives within one frame is applied together, at the
 * frame (`flush`): one push of the snapshot, the arrangement and the title
 * for one Workspace switch is one change of the Model and one commit, not
 * three.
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

import { useCallback, useRef, useSyncExternalStore } from "react";
import type {
  AgentProfiles,
  AppAppearance,
  AppError,
  AppIntent,
  AppOutcome,
  AppSnapshot,
  ConfirmationPurposeWire,
  ContextWire,
} from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type AgentActionWire,
  type KeyboardPlacementWire,
  type OpenModal,
  type OrchestratorBoardWire,
  type RepositoryStatusWire,
  type ShellBridge,
  type UsageLimitsWire,
  type WindowArrangementWire,
} from "../../ipc/contract";
import type { LayoutSize, TreeDividing } from "../../model/windowLayout";
import { toAppError } from "../failure";
import { shellBridge } from "../window/bridge";
import { shareStructure } from "./sharedStructure";

/**
 * What the pointer says while it says it: a divider being dragged, the
 * compact Sidebar floating. Each is the document's own until the person
 * lets go, when main is told the result and the preview goes.
 */
export interface LayoutPreview {
  readonly sidebarWidth?: number;
  readonly sidebarOverlay?: boolean;
  /** A tree's seam being dragged (`PaneApp.tsx`). */
  readonly dividing?: TreeDividing;
}

export interface Model {
  /** Main's projection; undefined until the first one arrives. */
  readonly snapshot: AppSnapshot | undefined;
  readonly appearance: AppAppearance | undefined;
  /** What the window holds (`WindowArrangementWire`). */
  readonly arrangement: WindowArrangementWire | undefined;
  /** The questions on the modal layer. */
  readonly modals: readonly OpenModal[];
  /**
   * Where main placed the keyboard, newest first: applied with the
   * arrangement it is for, so a placement said and replaced within one
   * frame is never acted on (`window/keyboard.ts`).
   */
  readonly placement: PlacementArrival | undefined;
  readonly repositoryStatus: RepositoryStatusWire;
  readonly usageLimits: UsageLimitsWire;
  readonly board: OrchestratorBoardWire;
  readonly agentProfiles: AgentProfiles;
  readonly agentActions: readonly AgentActionWire[];
  /** The window's name, as main gave it to the OS. */
  readonly windowTitle: string;
  /** Whether the chord prefix is armed. */
  readonly chordArmed: boolean;
  /** The document's size. */
  readonly size: LayoutSize;
  /** What the pointer says now. */
  readonly preview: LayoutPreview;
}

export type Part = keyof Model;

/**
 * One placement as it arrived. Each one said is a change of the Model,
 * even one equal to the last: main says it again to put back a focus the
 * document lost (the window's own focus coming back).
 */
export interface PlacementArrival {
  readonly wire: KeyboardPlacementWire;
  readonly arrival: number;
}

/** What a dispatch came back asking to have confirmed. */
export interface PendingConfirmation {
  readonly confirmationId: string;
  readonly purpose: ConfirmationPurposeWire;
}

const PROFILES_UNAVAILABLE: AgentProfiles = {
  sequence: 1,
  availability: "unavailable",
  diagnostic: "projection_unavailable",
  profiles: [],
};

function windowSize(): LayoutSize {
  return { width: window.innerWidth, height: window.innerHeight };
}

/**
 * Raise a failure to main, unless main already drew it: a refused request,
 * handed back marked `reported`, did not begin here.
 */
export function raiseUnlessReported(
  bridge: Pick<ShellBridge, "raiseFailure">,
  error: AppError,
): void {
  if (error.reported === true) return;
  bridge.raiseFailure(error);
}

interface Listener {
  readonly parts: ReadonlySet<Part>;
  readonly heard: () => void;
}

export class DocumentModel {
  #model: Model;
  readonly #bridge: ShellBridge;
  readonly #connected = new Set<Part>();
  readonly #pending = new Map<Part, unknown>();
  readonly #listeners = new Set<Listener>();
  /** What was said apart from the Model, to apply with it (`atFrame`). */
  readonly #alongside: (() => void)[] = [];
  #frame: number | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Each part's newest said, by its own clock (`offer`). */
  #snapshotRevision = -1;
  #arrangementRevision = -1;
  #appearanceSequence = -1;
  #repositorySequence = -1;
  #boardRevision = -1;
  #profilesSequence = 0;
  #placementArrival = 0;

  constructor(bridge: ShellBridge) {
    this.#bridge = bridge;
    this.#model = {
      snapshot: undefined,
      appearance: undefined,
      arrangement: undefined,
      modals: [],
      placement: undefined,
      repositoryStatus: { sequence: 0, workspaces: [] },
      usageLimits: { clis: [] },
      board: EMPTY_BOARD,
      agentProfiles: PROFILES_UNAVAILABLE,
      agentActions: [],
      windowTitle: "",
      chordArmed: false,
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
  subscribe(parts: readonly Part[], heard: () => void): () => void {
    for (const part of parts) this.#connect(part);
    const listener: Listener = { parts: new Set(parts), heard };
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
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
    intent: AppIntent,
    confirm: (confirmation: PendingConfirmation) => void = this.#askMain,
  ): Promise<AppOutcome | undefined> => {
    // Asked first, then drawn: main starts on it while the document draws.
    const asked = this.#bridge.dispatch(intent);
    const foreseen = this.#foresee(intent);
    try {
      const outcome = await asked;
      this.applySnapshot(outcome.snapshot);
      if (foreseen !== undefined)
        this.#settleForeseen(foreseen, outcome.snapshot);
      if (outcome.kind === "confirmation_required")
        confirm({
          confirmationId: outcome.confirmationId,
          purpose: outcome.purpose,
        });
      return outcome;
    } catch (error) {
      if (foreseen !== undefined) {
        // Refused: what was drawn ahead is main's again.
        this.#settleForeseen(foreseen, undefined);
        void this.#bridge.getSnapshot().then((snapshot) => {
          this.#offer("snapshot", snapshot);
        }, this.raise);
      }
      this.raise(error);
      return undefined;
    }
  };

  /**
   * Draw what a move the document can see the end of will show, now,
   * before main has it: going to a Workspace whose tree the window holds
   * (every one, `WindowArrangementWire.trees`) shows that tree and selects
   * its row in this frame, from what the document already knows. Main's
   * answer is the fact, and replaces it when it comes, as any push does: its
   * revision is newer. What was foreseen, to check main's answer against
   * (`#settleForeseen`).
   */
  #foresee(intent: AppIntent): ContextWire | undefined {
    if (intent.type !== "select_context" || intent.context.kind !== "workspace")
      return undefined;
    const { snapshot, arrangement } = this.#model;
    if (snapshot === undefined || arrangement === undefined) return undefined;
    if (arrangement.state.surface.kind !== "editor") return undefined;
    const { workspaceId } = intent.context;
    const tree = arrangement.trees.find(
      (one) => one.workspaceId === workspaceId,
    );
    if (tree === undefined) return undefined;
    this.#applyNow({
      snapshot: {
        ...snapshot,
        selection: { ...snapshot.selection, context: intent.context },
      },
      arrangement: {
        ...arrangement,
        state: {
          ...arrangement.state,
          surface: { kind: "editor", editorKey: tree.editorKey },
        },
      },
    });
    return intent.context;
  }

  /**
   * Main answered a foreseen move: its snapshot is applied
   * (`applySnapshot`), and its arrangement comes as a push, in no order
   * with the answer. Main went where it was foreseen: that push says so,
   * or says what else it shows. Main did not (refused, or chose
   * elsewhere): the arrangement may never move, so the one drawn is asked
   * again.
   */
  #settleForeseen(
    foreseen: ContextWire,
    answer: AppSnapshot | undefined,
  ): void {
    if (
      answer !== undefined &&
      JSON.stringify(answer.selection.context) === JSON.stringify(foreseen)
    )
      return;
    void this.#bridge.getWindowArrangement().then((arrangement) => {
      this.#offer("arrangement", arrangement);
    }, this.raise);
  }

  readonly #askMain = (confirmation: PendingConfirmation): void => {
    void this.#bridge
      .openModal({ kind: "close-confirmation", ...confirmation })
      .catch(this.raise);
  };

  /** A snapshot a call answered with, under the pushes' ordering rule. */
  readonly applySnapshot = (snapshot: AppSnapshot): void => {
    this.#offer("snapshot", snapshot);
  };

  /** What the pointer says now changes; `null` for a part ends it. */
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
   * Parts given outright, now, and never asked of main: a test's state of
   * the document (`modelFixture.ts`).
   */
  seed(parts: Partial<Model>): void {
    for (const part of Object.keys(parts) as Part[]) this.#connected.add(part);
    this.#applyNow(parts);
  }

  /** Each part's ordering rule, as it arrives: only the newest waits. */
  #offer<P extends Part>(part: P, value: Model[P]): void {
    if (!this.#newest(part, value)) return;
    this.#pending.set(part, value);
    this.#schedule();
  }

  #newest(part: Part, value: unknown): boolean {
    switch (part) {
      case "snapshot": {
        const { revision } = value as AppSnapshot;
        if (revision < this.#snapshotRevision) return false;
        this.#snapshotRevision = revision;
        return true;
      }
      case "arrangement": {
        const { revision } = value as WindowArrangementWire;
        if (revision < this.#arrangementRevision) return false;
        this.#arrangementRevision = revision;
        return true;
      }
      case "appearance": {
        const { sequence } = value as AppAppearance;
        if (sequence < this.#appearanceSequence) return false;
        this.#appearanceSequence = sequence;
        return true;
      }
      case "repositoryStatus": {
        const { sequence } = value as RepositoryStatusWire;
        if (sequence < this.#repositorySequence) return false;
        this.#repositorySequence = sequence;
        return true;
      }
      case "board": {
        // A read answered after a push is older than the push; one the
        // document holds already keeps the board it has.
        const { revision } = value as OrchestratorBoardWire;
        if (revision <= this.#boardRevision) return false;
        this.#boardRevision = revision;
        return true;
      }
      case "agentProfiles": {
        const { sequence } = value as AgentProfiles;
        if (sequence <= this.#profilesSequence) return false;
        this.#profilesSequence = sequence;
        return true;
      }
      default:
        return true;
    }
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
    const arrived: Partial<Record<Part, unknown>> = {};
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
   * still names, #286).
   */
  atFrame(apply: () => void): void {
    this.#alongside.push(apply);
    this.#schedule();
  }

  /** Apply `changes` sharing structure, and tell the readers of what moved. */
  #applyNow(changes: Partial<Model>): void {
    const before = this.#model;
    const moved = new Set<Part>();
    const next: Record<string, unknown> = { ...before };
    for (const [part, value] of Object.entries(changes) as [Part, unknown][]) {
      const shared = shareStructure(before[part], value);
      if (shared === before[part]) continue;
      next[part] = shared;
      moved.add(part);
    }
    if (moved.size === 0) return;
    this.#model = next as unknown as Model;
    for (const listener of [...this.#listeners])
      for (const part of moved)
        if (listener.parts.has(part)) {
          listener.heard();
          break;
        }
  }

  /** Subscribe `part` and read it once, the first time it is needed. */
  #connect(part: Part): void {
    if (this.#connected.has(part)) return;
    this.#connected.add(part);
    const bridge = this.#bridge;
    const take =
      <P extends Part>(p: P) =>
      (value: Model[P]) => {
        this.#offer(p, value);
      };
    switch (part) {
      case "snapshot": {
        // Subscribed before the first query, so an update cannot be missed
        // in the gap; the replay's snapshot replaces the projection on a
        // gap, before any later push.
        bridge.onSnapshot(take("snapshot"));
        void (async () => {
          try {
            const replay = await bridge.replay(0);
            this.#offer("snapshot", replay.snapshot);
            this.#offer("snapshot", await bridge.getSnapshot());
          } catch (error) {
            // Main could not answer its own document: DevHub did not
            // start. Main shows it and exits; the document goes on saying
            // it is starting until then (`ProjectionBridge.failedToStart`).
            bridge.failedToStart(toAppError(error));
          }
        })();
        return;
      }
      case "appearance":
        bridge.onAppearance(take("appearance"));
        void bridge.getAppearance().then(take("appearance"), this.raise);
        return;
      case "arrangement":
        bridge.onWindowArrangement(take("arrangement"));
        return;
      case "modals":
        bridge.onModals(take("modals"));
        return;
      case "placement":
        bridge.onPlaceKeyboard((wire) => {
          this.#placementArrival += 1;
          this.#offer("placement", { wire, arrival: this.#placementArrival });
        });
        return;
      case "repositoryStatus":
        bridge.onRepositoryStatus(take("repositoryStatus"));
        // A failed read recovers in place: the next round brings it.
        void bridge
          .getRepositoryStatus()
          .then(take("repositoryStatus"), this.raise);
        return;
      case "usageLimits":
        bridge.onUsageLimits(take("usageLimits"));
        void bridge.getUsageLimits().then(take("usageLimits"), this.raise);
        return;
      case "board":
        bridge.onOrchestratorBoard(take("board"));
        void bridge.getOrchestratorBoard().then(take("board"), this.raise);
        return;
      case "agentProfiles":
        bridge.onAgentProfiles(take("agentProfiles"));
        void bridge.getAgentProfiles().then(take("agentProfiles"), () => {
          // Discovery failing is not a config with no profiles: said as
          // the unavailable projection. A local fallback, not main's own
          // sequence, so main's next one is still taken.
          this.#pending.set("agentProfiles", {
            ...PROFILES_UNAVAILABLE,
            sequence: Math.max(1, this.#profilesSequence + 1),
          });
          this.#schedule();
        });
        return;
      case "agentActions":
        // Subscribed before the first read, so an edit cannot land in the gap.
        bridge.onAgentActions(take("agentActions"));
        void bridge.agentActions().then(take("agentActions"), this.raise);
        return;
      case "windowTitle":
        bridge.onWindowTitle(take("windowTitle"));
        void bridge.getWindowTitle().then(take("windowTitle"), this.raise);
        return;
      case "chordArmed":
        bridge.onChordArmed(take("chordArmed"));
        return;
      case "size":
        window.addEventListener("resize", () => {
          this.#applyNow({ size: windowSize() });
        });
        return;
      case "preview":
        return;
    }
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

/**
 * A view of the Model: `select` derives what the caller draws from the
 * `parts` it reads, and the caller is drawn again only when that changes.
 * What `select` returns is plain data compared by content (`shareStructure`:
 * a part equal to the last one is the last one's object), never a function,
 * a Map or a Set.
 */
export function useModel<T>(
  parts: readonly Part[],
  select: (model: Model) => T,
): T {
  const model = documentModel();
  const held = useRef<
    { model: Model; select: (model: Model) => T; view: T } | undefined
  >(undefined);
  const key = parts.join();
  const subscribe = useCallback(
    (heard: () => void) => model.subscribe(key.split(",") as Part[], heard),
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
