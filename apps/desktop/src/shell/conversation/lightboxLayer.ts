/**
 * The lightboxes open on this page, so that Back and Forward close the top
 * one rather than walk the history under it (「戻るとポップアップも消えて
 * 分かりづらい」).
 *
 * A lightbox is a popup like any other, and is lifted over the views it
 * covers by the same rule (`usePopup` in `../popups.ts`); this is only the
 * part that is a lightbox's own.
 */

type Listener = (open: boolean) => void;

/** Every lightbox open on this page, each with its close, newest last. */
const closers: (() => void)[] = [];
/** Told whenever one opens or the last closes: main, by the page's start. */
const watchers = new Set<Listener>();

function told(now: boolean): void {
  for (const one of watchers) one(now);
}

/**
 * Watch whether a lightbox is open on this page: how the page tells main
 * (`reportLightboxes`), so Back and Forward close it rather than walk the
 * history under it.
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
    // Not caught: main not hearing it is Back walking the history under
    // a picture, which nothing here can put right (the page's root
    // failure handler says it).
    void bridge.lightboxOpen(open);
  });
  const stopListening = bridge.onCloseLightbox(() => {
    closeTopLightbox();
  });
  return () => {
    stopWatching();
    stopListening();
  };
}
