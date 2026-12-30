/**
 * The lightboxes open on this page, so that Back and Forward close the top one
 * rather than walk the history under it: the person pressing Back over a
 * picture opened large means the picture.
 */

import type { ShellBridge } from "../../ipc/contract";
import { Listeners } from "../../model/listeners";

type Listener = (open: boolean) => void;

/** The close of each lightbox open on this page, newest last. */
const closers: (() => void)[] = [];
/** Told whenever the first opens or the last closes. */
const watchers = new Listeners<Listener>();

export function watchLightboxes(next: Listener): () => void {
  const off = watchers.add(next);
  if (closers.length > 0) next(true);
  return off;
}

/** A lightbox opened, closed by `close`; returns the way to say it closed. */
export function lightboxOpened(
  close: () => void = () => undefined,
): () => void {
  closers.push(close);
  if (closers.length === 1) watchers.tell(true);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const at = closers.indexOf(close);
    if (at >= 0) closers.splice(at, 1);
    if (closers.length === 0) watchers.tell(false);
  };
}

export function lightboxOpen(): boolean {
  return closers.length > 0;
}

export function closeTopLightbox(): boolean {
  const close = closers.at(-1);
  if (close === undefined) return false;
  close();
  return true;
}

/**
 * Tell main whether a lightbox is open on this page, and close the top one when
 * main asks. Installed once, where a page that draws lightboxes starts.
 */
export function reportLightboxes(
  bridge: Pick<ShellBridge, "lightboxOpen" | "onCloseLightbox">,
): () => void {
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
