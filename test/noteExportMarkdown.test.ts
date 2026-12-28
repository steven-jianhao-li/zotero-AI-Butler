import { expect } from "chai";
import { noteHtmlToMarkdown } from "../src/modules/noteExportMarkdown";
import { markdownToZoteroNoteHtml } from "../src/modules/noteMarkdown";

const source = [
  "The loss is:",
  "",
  String.raw`$$\mathcal{L}_{total} = \frac{1}{N} \sum_{i=1}^{N} w_i * L_i$$`,
  "",
  "where $w_i$ is a weight.",
].join("\n");

describe("note Markdown export", function () {
  const globals = globalThis as any;
  let previousToolkit: unknown;
  let previousDOMParser: unknown;

  beforeEach(function () {
    previousToolkit = globals.ztoolkit;
    previousDOMParser = globals.DOMParser;
    globals.ztoolkit = { log() {} };
  });

  afterEach(function () {
    globals.ztoolkit = previousToolkit;
    globals.DOMParser = previousDOMParser;
  });

  it("keeps block formulas unescaped", async function () {
    const markdown = await noteHtmlToMarkdown(markdownToZoteroNoteHtml(source));

    expect(markdown).to.equal(`${source}\n`);
  });

  it("keeps multiline block formulas inside list items", async function () {
    const markdown = await noteHtmlToMarkdown(
      '<ol><li><p>Step</p><pre class="math">$$a_1 &lt; b\n+ c_1$$</pre></li></ol>',
    );

    expect(markdown).to.contain("$$a_1 < b\n    + c_1$$");
  });

  it("still exports code blocks as fenced code", async function () {
    const code = "```\nprice_$1 = a_b\n```";
    const markdown = await noteHtmlToMarkdown(markdownToZoteroNoteHtml(code));

    expect(markdown).to.equal(`${code}\n`);
  });

  it("does not fence block formulas in the built-in fallback", async function () {
    const NativeDOMParser = globals.DOMParser;
    let calls = 0;
    // Failing once makes the Turndown path give up.
    globals.DOMParser = class {
      constructor() {
        calls += 1;
        if (calls === 1) throw new Error("DOMParser unavailable");
        return new NativeDOMParser();
      }
    };

    const markdown = await noteHtmlToMarkdown(markdownToZoteroNoteHtml(source));

    expect(calls).to.be.greaterThan(1);
    expect(markdown).to.equal(`${source}\n`);
  });
});
