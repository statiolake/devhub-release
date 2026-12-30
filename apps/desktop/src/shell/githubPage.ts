/**
 * Whether a URL is a page on GitHub that a tooltip may lead to.
 *
 * An `href` that is not one is neither drawn as a link nor followed: the
 * composer checks it (`rowDescription.ts`), and the tooltip page checks it
 * again before it asks main to open it.
 */
export function isGitHubPage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname === "github.com" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.port === ""
  );
}
