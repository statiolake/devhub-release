/*
 * Stands in for the `electron` module under vitest: the real package's entry
 * point exports the binary's path, and downloads the binary on first require.
 * Every named import is `undefined`, as from the real one.
 *
 * A test that needs a real Electron runs under one (`test/under-electron.sh`).
 */
module.exports = {};
