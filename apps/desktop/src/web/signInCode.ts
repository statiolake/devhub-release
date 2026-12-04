/**
 * The one-time code a QR code carried (`#signin=…`, `docs/web-ui.md`):
 * taken out of the address, and out of the history entry, before anything
 * else reads either — the fragment is never sent in a request, and once
 * read it is nowhere the browser keeps.
 */
export function takeSignInCode(window: Window): string | undefined {
  const match = /^#signin=([^&]+)$/.exec(window.location.hash);
  if (match === null) return undefined;
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  try {
    return decodeURIComponent(match[1] ?? "");
  } catch {
    return undefined;
  }
}
