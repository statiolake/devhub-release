/**
 * Whether a lightbox is open on this page, told to whoever stacks the page's
 * view.
 *
 * A lightbox is drawn in its own page, over the whole of that page's view
 * (`Lightbox.tsx`). Where nothing else is laid over the view that is the
 * top of the content area already, and nobody needs telling. The one place
 * something is: the Orchestrator's board is in the Agents view, and a GUI
 * orchestrator's conversation is a view of its own laid right of the board,
 * above it — so a picture opened large from the board opened under the
 * conversation. No z-index inside the page can lift it over another view;
 * the window's stacking can (`LayoutState.agentsOverlay`). So the board
 * installs a listener here, and while a lightbox is open on its page main
 * stacks the Agents view over the conversation.
 *
 * A page without a listener (the Conversations page, a test) is told
 * nothing: its lightbox is already over everything its view is under.
 */

type Listener = (open: boolean) => void;

let listener: Listener | undefined;
/** Every lightbox open on this page, each with its close, newest last. */
const closers: (() => void)[] = [];
/** Told whenever one opens or the last closes: main, by the page's start. */
const watchers = new Set<Listener>();

function told(now: boolean): void {
  listener?.(now);
  for (const one of watchers) one(now);
}

/** Listen for lightboxes on this page; returns the way to stop. */
export function listenForLightboxes(next: Listener): () => void {
  listener = next;
  if (closers.length > 0) next(true);
  return () => {
    if (listener !== next) return;
    listener = undefined;
    if (closers.length > 0) next(false);
  };
}

/**
 * Watch whether a lightbox is open on this page, beside the board's own
 * listener: how the page tells main (`reportLightboxes`), so Back and
 * Forward close it rather than walk the history under it.
 */
export function watchLightboxes(next: Listener): () => void {
  watchers.add(next);
  if (closers.length > 0) next(true);
  return () => {
    watchers.delete(next);
  };
}

/** A lightbox opened, closed by `close`; returns the way to say it closed. */
export function lightboxOpened(
  close: () => void = () => undefined,
): () => void {
  closers.push(close);
  if (closers.length === 1) told(true);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const at = closers.indexOf(close);
    if (at >= 0) closers.splice(at, 1);
    if (closers.length === 0) told(false);
  };
}

/** Whether a lightbox is open on this page. */
export function lightboxOpen(): boolean {
  return closers.length > 0;
}

/**
 * Close the lightbox on top (the newest), as its own Esc would: what Back
 * and Forward do while one is open (the person: 「戻るとポップアップも消え
 * て分かりづらい」) — the lightbox goes, and nothing under it moves.
 * Whether there was one.
 */
export function closeTopLightbox(): boolean {
  const close = closers.at(-1);
  if (close === undefined) return false;
  close();
  return true;
}

/**
 * Tell main whether a lightbox is open on this page, and close the top one
 * when main asks (a Back or a Forward while it is open). Installed once,
 * where a page that draws lightboxes starts.
 */
export function reportLightboxes(bridge: {
  readonly lightboxOpen: (open: boolean) => Promise<void>;
  readonly onCloseLightbox: (listener: () => void) => () => void;
}): () => void {
  const stopWatching = watchLightboxes((open) => {
    void bridge.lightboxOpen(open).catch(() => undefined);
  });
  const stopListening = bridge.onCloseLightbox(() => {
    closeTopLightbox();
  });
  return () => {
    stopWatching();
    stopListening();
  };
}
