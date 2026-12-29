/**
 * What a control drawn as a picture is called: what a screen reader says and
 * what its tooltip shows. The two are one thing, unless the tooltip says more
 * (its keys, why it is off). Every icon-only button has its name from here
 * (`named.guard.test.ts`), so none is without a tooltip.
 */
export const named = (name: string, tooltip: string = name) => ({
  "aria-label": name,
  title: tooltip,
});
