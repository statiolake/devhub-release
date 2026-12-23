/**
 * Which files are test support, told by the name alone. A test that reads
 * the source to hold a rule over what ships asks this which files to leave
 * out, so they all leave out the same ones.
 *
 * - `*.test`: a test.
 * - `*.testKit`: what several tests build their subject with: a fake, a
 *   harness, a scratch directory.
 * - `*.suite`: tests that several test files run, each against its own
 *   subject.
 * - `*.fixture`: what a test is given to read: a CLI's screens, a model, a
 *   transcript.
 */
const NAMES = /\.(?:test|testKit|suite|fixture)\.tsx?$/u;

/** Whether `path`, from `src` or a bare file name, is test support. */
export function isTestSupport(path: string): boolean {
  return NAMES.test(path);
}
