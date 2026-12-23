/**
 * Links cut out of text that is logged, thrown or read in a diagnostic: a
 * sign-in link is a one-time credential (`docs/remote-ssh.md`). Pure, so
 * every layer cuts them by this one rule.
 */

/** A link with its scheme, to the next space: more than the link, never less. */
export const LINK = /https?:\/\/\S+/giu;

/** A Tailscale link written without its scheme: `login.tailscale.com/a/…`. */
const BARE_TAILSCALE_LINK =
  /(?<![\w/.:-])((?:[a-z0-9-]+\.)*tailscale\.com)\/\S+/giu;

/**
 * `text` with every link cut to its host: what a log line or a failure may
 * say, because a sign-in link is a one-time credential.
 */
export function withoutLinks(
  text: string,
  options: { readonly bare?: boolean } = {},
): string {
  const cut = text.replace(LINK, (match) => {
    // Not the sentence's own full stop or closing bracket.
    const link = match.replace(/[.,;:!?)\]]+$/u, "");
    const rest = match.slice(link.length);
    try {
      return `${new URL(link).origin}/…${rest}`;
    } catch {
      return `<link>${rest}`;
    }
  });
  return options.bare === false
    ? cut
    : cut.replace(
        BARE_TAILSCALE_LINK,
        (match, host: string) =>
          `${host}/…${match.slice(match.replace(/[.,;:!?)\]]+$/u, "").length)}`,
      );
}
