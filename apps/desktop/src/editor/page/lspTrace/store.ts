/**
 * The page's copy of the hosts' LSP traces (`docs/editor-extensions.md`
 * "The LSP trace"), and the level it asks of them.
 *
 * - **The level** is on while a view is open or `editor.lsp_trace` is set;
 *   the hosts are told at each change and on each new end, first
 *   (`PageHosts.traceLevel`), so a server starting then is recorded.
 * - **The copy.** Turning on, and a new end while on, reads the host's
 *   record whole (`lsp/trace/read`); what is added comes every 100 ms
 *   (`lsp/trace/entries`); a line already had (by its `seq`) replaces it
 *   (an anomaly said again, counted on its first line). Each
 *   server's copy keeps its last `LSP_TRACE_ENTRIES` lines, as the host's.
 *   Off, the copy is kept as it is (the view shows it again), and nothing
 *   is added.
 * - Nothing here is written anywhere: a copy leaves only by the view's
 *   copy buttons, as the person asks.
 */

import {
  LSP_TRACE_ENTRIES,
  type LspTraceEntry,
  type LspTraceInit,
  type LspTraceLevel,
  type LspTraceStream,
} from "../../../ipc/extensionHost";

/** One server's record as the page has it: where it runs, and its lines. */
export interface TraceStream {
  readonly key: string;
  /** The host's name: `ui`, `machine+toolchain`. */
  readonly host: string;
  readonly server: string;
  readonly root: string;
  readonly entries: readonly LspTraceEntry[];
  /** Its last `initialize`, in short, as the host keeps it whatever the level. */
  readonly init?: LspTraceInit;
}

/** `had` with each line of `again` (by its `seq`) in place of the one it counts again. */
function counted(
  had: readonly LspTraceEntry[],
  again: readonly LspTraceEntry[],
): readonly LspTraceEntry[] {
  if (again.length === 0 || had.length === 0) return had;
  const first = had[0]!.seq;
  const out = [...had];
  for (const entry of again) {
    const index = entry.seq - first;
    const at =
      out[index]?.seq === entry.seq
        ? index
        : out.findIndex((one) => one.seq === entry.seq);
    if (at >= 0) out[at] = entry;
  }
  return out;
}

/** What the store needs of the page's hosts (`PageHosts`). */
export interface TraceHosts {
  traceLevel(level: LspTraceLevel): void;
  /** Each host's record; a host that cannot answer is given to `failed`. */
  traceRead(
    host: string | undefined,
    failed: (failure: unknown) => void,
  ): Promise<readonly { host: string; streams: readonly LspTraceStream[] }[]>;
  traceClear(): void;
}

export function streamKey(host: string, server: string, root: string): string {
  return `${host}\u0000${server}\u0000${root}`;
}

export class LspTraceStore {
  readonly #hosts: TraceHosts;
  readonly #report: (failure: unknown) => void;
  readonly #streams = new Map<string, TraceStream>();
  readonly #listeners = new Set<() => void>();
  #list: readonly TraceStream[] | undefined;
  #version = 0;
  /** Each host's ends so far: a stream is one end's. */
  readonly #ends = new Map<string, number>();
  #viewers = 0;
  #setting = false;
  #full: readonly string[] = [];
  #on = false;
  /** `:lsp trace {name}`: the server the view shows alone, once. */
  #asked: { readonly server: string | undefined; readonly at: number } = {
    server: undefined,
    at: 0,
  };

  constructor(hosts: TraceHosts, report: (failure: unknown) => void) {
    this.#hosts = hosts;
    this.#report = report;
  }

  /** Whether the hosts are asked to record now. */
  get on(): boolean {
    return this.#on;
  }

  /** Changes with every change, for `useSyncExternalStore`. */
  get version(): number {
    return this.#version;
  }

  get full(): readonly string[] {
    return this.#full;
  }

  /** The servers' records, in the order they were first seen: the same list until one changes. */
  streams(): readonly TraceStream[] {
    this.#list ??= [...this.#streams.values()];
    return this.#list;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A view is open until the returned function is called. */
  open(): () => void {
    this.#viewers++;
    this.#apply();
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.#viewers--;
      this.#apply();
    };
  }

  /** `editor.lsp_trace`: recorded from the start, view or none. */
  setSetting(on: boolean): void {
    if (on === this.#setting) return;
    this.#setting = on;
    this.#apply();
  }

  /** The methods whose payloads the hosts keep whole. */
  setFull(methods: readonly string[]): void {
    const full = [...new Set(methods.filter((one) => one !== ""))].sort();
    if (full.join("\n") === this.#full.join("\n")) return;
    this.#full = full;
    this.#apply(true);
  }

  /** `:lsp trace {name}`: the view shows that server alone (`undefined`: every one). */
  ask(server: string | undefined): void {
    this.#asked = { server, at: this.#asked.at + 1 };
    this.#changed();
  }

  /** The last `ask`, and a count that tells one from the next. */
  get asked(): { readonly server: string | undefined; readonly at: number } {
    return this.#asked;
  }

  /** Forget every record, the hosts' and this copy. */
  clear(): void {
    this.#hosts.traceClear();
    for (const [key, stream] of this.#streams)
      this.#streams.set(key, { ...stream, entries: [] });
    this.#changed();
  }

  /**
   * A host's new end: its record is read again while on. A host started
   * again counts its lines afresh, so what the copy had of the one before
   * is kept as its own (a crash's record stays to be read).
   */
  connected(host: string): void {
    this.#ends.set(host, (this.#ends.get(host) ?? 0) + 1);
    if (this.#on) this.#read(host);
  }

  /** What a host recorded since the last (`lsp/trace/entries`). */
  entries(host: string, streams: readonly LspTraceStream[]): void {
    for (const one of streams) this.#append(host, one, false);
    this.#changed();
  }

  #apply(force = false): void {
    const on = this.#viewers > 0 || this.#setting;
    if (on === this.#on && !force) return;
    const turnedOn = on && !this.#on;
    this.#on = on;
    this.#hosts.traceLevel({ on, full: on ? this.#full : [] });
    if (turnedOn) this.#read(undefined);
    this.#changed();
  }

  #read(host: string | undefined): void {
    this.#hosts.traceRead(host, this.#report).then((answers) => {
      for (const answer of answers)
        for (const one of answer.streams) this.#append(answer.host, one, true);
      this.#changed();
    }, this.#report);
  }

  /** `whole`: the host's whole record, which replaces the copy's lines before its last. */
  #append(host: string, one: LspTraceStream, whole: boolean): void {
    const key = `${streamKey(host, one.server, one.root)}\u0000${String(this.#ends.get(host) ?? 0)}`;
    const known = this.#streams.get(key);
    const had = known?.entries ?? [];
    const last = had.at(-1)?.seq ?? 0;
    const added = one.entries.filter((entry) => entry.seq > last);
    let entries: readonly LspTraceEntry[];
    if (whole) {
      // The host's record is the truth up to its last line; what came
      // after it here (crossed on the way) is kept.
      const end = one.entries.at(-1)?.seq ?? 0;
      entries = [...one.entries, ...had.filter((entry) => entry.seq > end)];
    } else {
      const again = one.entries.filter((entry) => entry.seq <= last);
      if (added.length === 0 && again.length === 0 && known !== undefined)
        return;
      entries = [...counted(had, again), ...added];
    }
    if (entries.length > LSP_TRACE_ENTRIES)
      entries = entries.slice(entries.length - LSP_TRACE_ENTRIES);
    this.#streams.set(key, {
      key,
      host,
      server: one.server,
      root: one.root,
      entries,
      ...((one.init ?? known?.init) === undefined
        ? {}
        : { init: one.init ?? known?.init }),
    });
  }

  #changed(): void {
    this.#list = undefined;
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
}
