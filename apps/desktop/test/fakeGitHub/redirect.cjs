// `node --require` hook: sends a process's fetch() calls to
// https://api.github.com to $FAKE_GITHUB_URL instead. DevHub's main process
// has no knob for GitHub's API base (`shell/githubRest.ts`, `shell/githubGraphQl.ts`
// name it), so an isolated DevHub is pointed at the fake with
// NODE_OPTIONS="--require <this file>".
const target = process.env.FAKE_GITHUB_URL;
const API = "https://api.github.com";
if (target !== undefined && typeof globalThis.fetch === "function") {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    return url.startsWith(API)
      ? real(target + url.slice(API.length), init)
      : real(input, init);
  };
}
