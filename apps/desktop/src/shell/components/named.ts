/**
 * A control drawn as a picture is called one thing: what a screen reader
 * says and what its tooltip shows. One whose tooltip says more (its keys, why
 * it is off) writes the two apart.
 */
export const named = (name: string) => ({ "aria-label": name, title: name });
