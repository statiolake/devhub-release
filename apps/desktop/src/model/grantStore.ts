/**
 * What each holder of grants holds (`model/grants.ts`): the one
 * store of the grant mechanism, for an Agent's grants (`BrowserAgents`,
 * keyed by Agent) and a terminal's (`AppController`, keyed by pane).
 *
 * A holder holds the settings' grants as they are now, with what the person
 * gave or took on that holder itself over them. Only that difference is
 * kept, grant by grant, so a change of the settings reaches every holder at
 * once, one the person has set included, and never a grant they set there.
 * A grant set to what the settings say is no difference: it is the
 * settings' again. One already kept stays when the settings come to say the
 * same: the person said it of this holder, whatever the settings do after.
 *
 * It is for this run: kept nowhere, and a holder that ends takes it with it
 * (`forget`, `keepOnly`).
 */

import { grantsOf, withGrant, type Grant, type HeldGrants } from "./grants.js";

/** `H`: what holds them: an Agent, by its id, or a terminal pane. */
export class GrantStore<G extends Grant, H extends string> {
  /** What the person gave (true) or took (false) on each holder. */
  readonly #here = new Map<H, Map<G, boolean>>();

  constructor(
    private readonly ports: {
      /** The settings' grants (`<table> agent_access`), as they are now. */
      defaults(): readonly G[];
      /**
       * What `holder` holds changed, or whose word one of its grants is
       * (`here`): `before` and `after` are what it held and holds.
       */
      changed?(holder: H, before: readonly G[], after: readonly G[]): void;
    },
  ) {}

  defaults(): readonly G[] {
    return this.ports.defaults();
  }

  /** `defaults`: another time's settings, for what it held then. */
  grants(holder: H, defaults = this.ports.defaults()): readonly G[] {
    let grants = defaults;
    for (const [grant, on] of this.#here.get(holder) ?? [])
      grants = withGrant(grants, grant, on);
    return grants;
  }

  here(holder: H): readonly G[] {
    return grantsOf(this.#here.get(holder)?.keys() ?? []);
  }

  held(holder: H): HeldGrants<G> {
    return { on: this.grants(holder), here: this.here(holder) };
  }

  set(holder: H, grant: G, on: boolean): void {
    this.#change(holder, (here) => {
      if (this.ports.defaults().includes(grant) === on) here.delete(grant);
      else here.set(grant, on);
    });
  }

  reset(holder: H): void {
    this.#change(holder, (here) => {
      here.clear();
    });
  }

  #change(holder: H, change: (here: Map<G, boolean>) => void): void {
    const before = this.grants(holder);
    const hereBefore = this.here(holder);
    const here = this.#here.get(holder) ?? new Map<G, boolean>();
    change(here);
    if (here.size === 0) this.#here.delete(holder);
    else this.#here.set(holder, here);
    const after = this.grants(holder);
    if (
      before.join() !== after.join() ||
      hereBefore.join() !== this.here(holder).join()
    )
      this.ports.changed?.(holder, before, after);
  }

  forget(holder: H): void {
    this.#here.delete(holder);
  }

  /**
   * `holders` are the holders there are now. For holders whose ending has more
   * than one way (a terminal's pane): read off what is there, at every change,
   * rather than told at each way.
   */
  keepOnly(holders: ReadonlySet<string>): void {
    for (const holder of [...this.#here.keys()])
      if (!holders.has(holder)) this.#here.delete(holder);
  }
}
