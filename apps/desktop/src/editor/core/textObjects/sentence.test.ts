import { describe, it } from "vitest";
import { vim } from "../vim.testKit";

const TEXT = "Hello there.  How |are you?  Fine.";

describe("is and as", () => {
  it("take a sentence, with the blanks after it for as", () => {
    vim(TEXT).keys("das").is("Hello there.  |Fine.");
    vim(TEXT).keys("dis").is("Hello there.  |  Fine.");
  });

  it("as takes the blanks before the last sentence of a line", () => {
    vim("Hello there.  How |are you?").keys("das").is("Hello there|.");
  });

  it("act on the blanks between sentences", () => {
    vim("One.  |  Two. Three.").keys("dis").is("One.|Two. Three.");
    vim("One.  |  Two. Three.").keys("das").is("One.| Three.");
  });

  it("end a sentence after closing brackets and quotes", () => {
    vim('Say "go." |Then stop.').keys("das").is('Say "go.|"');
    vim("(One.) T|wo.").keys("dis").is("(One.)| ");
  });

  it("do not end a sentence at a dot with no blank after it", () => {
    vim("a.b c|.d e. F.").keys("dis").is("| F.");
  });

  it("take counts", () => {
    vim("|One. Two. Three. Four.").keys("d2is").is("|Two. Three. Four.");
    vim("|One. Two. Three. Four.").keys("d2as").is("|Three. Four.");
    vim("|One. Two. Three. Four.").keys("d3is").is("| Three. Four.");
  });

  it("cross lines, and take a line of its own whole", () => {
    vim("One.\n|Two\nthree. Four.").keys("das").is("One.\n|Four.");
    vim("One.\n|Two.\nThree.").keys("dis").is("One.\n|Three.");
  });

  it("stop at an empty line", () => {
    vim("One\ntwo|\n\nThree.").keys("dis").is("|\nThree.");
  });

  it("stop at a line that starts a paragraph, as ) does", () => {
    vim("One a.\n|Two b\n.PP\nThree c.")
      .keys("dis")
      .is("One a.\n|.PP\nThree c.");
  });

  it("extend a visual selection", () => {
    vim("[O]ne. Two. Three.").keys("isd").is("| Two. Three.");
    vim("[O]ne. Two. Three.").keys("isisd").is("|Two. Three.");
    vim("[O]ne. Two. Three.").keys("isisisd").is("| Three.");
    vim("[O]ne. Two. Three.").keys("asasd").is("|Three.");
  });

  it("extend a selection whose head is before its anchor backward", () => {
    vim("One. Two. [|Three.]").keys("is").is("One. Two.[| Three.]");
    vim("One. Two. [|Three.]").keys("isis").is("One. [|Two. Three.]");
    vim("One. Two. [|Three.]").keys("2is").is("One. [|Two. Three.]");
    vim("One. Two. [|Three.]").keys("as").is("One. [|Two. Three.]");
    vim("One. Two. Th[|re]e.").keys("is").is("One. Two. [|Thre]e.");
    vim("One.\nTwo. [|Three.]").keys("isis").is("One.\n[|Two. Three.]");
    vim("One. [|Tw]o. Three. [|Fo]ur.")
      .keys("is")
      .is("One.[‖ Tw]o. Three.[| Fo]ur.");
  });

  it("work at every cursor", () => {
    vim("One. T|wo. Thr|ee. Four.").keys("das").is("One. |Four.");
    vim("O|ne. Two. Th|ree.").keys("dis").is("‖ Two.| ");
    vim("[O]ne. Two. [T]hree.").keys("isd").is("‖ Two.| ");
  });
});
