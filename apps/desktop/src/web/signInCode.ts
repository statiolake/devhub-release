import { SIGN_IN_FRAGMENT } from "../ipc/webWire";

/**
 * The one-time code a QR code carried (`#signin=…`, `docs/web-ui.md`):
 * taken out of the address, and out of the history entry, before anything
 * else reads either — the fragment is never sent in a request, and once
 * read it is nowhere the browser keeps.
 */
export function takeSignInCode(window: Window): string | undefined {
  const { hash } = window.location;
  const code = hash.slice(SIGN_IN_FRAGMENT.length);
  if (!hash.startsWith(SIGN_IN_FRAGMENT) || !/^[^&]+$/u.test(code))
    return undefined;
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  try {
    return decodeURIComponent(code);
  } catch {
    return undefined;
  }
}
