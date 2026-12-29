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
  const globals = globalThis as unknown as {
    ztoolkit: unknown;
    DOMParser: typeof DOMParser;
  };
  let previousToolkit: unknown;
  let previousDOMParser: typeof DOMParser;

  beforeEach(function () {
    previousToolkit = globals.ztoolkit;
    previousDOMParser = globals.DOMParser;
    globals.ztoolkit = { log() {} };
  });

  afterEach(function () {
    globals.ztoolkit = previousToolkit;
    globals.DOMParser = previousDOMParser;
  });

  async function exportWithFallback(html: string): Promise<string> {
    const failure = new Error("DOMParser unavailable");
    let logged: unknown;
    globals.ztoolkit = {
      log(_message: string, error: unknown) {
        logged = error;
      },
    };
    globals.DOMParser = class extends previousDOMParser {
      parseFromString(...args: Parameters<DOMParser["parseFromString"]>) {
        // Let Turndown probe the parser with an empty string first.
        if (args[0] && logged !== failure) throw failure;
        return super.parseFromString(...args);
      }
    };
    const markdown = await noteHtmlToMarkdown(html);
    expect(logged).to.equal(failure);
    return markdown;
  }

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
    const markdown = await exportWithFallback(markdownToZoteroNoteHtml(source));

    expect(markdown).to.equal(`${source}\n`);
  });

  it("keeps fallback formulas and following paragraphs inside ordered items", async function () {
    const markdown = await exportWithFallback(
      '<ol start="9"><li>First</li><li>Let <span class="math">$x_i$</span> be given.' +
        '<pre class="math">$$a_1 &lt; b\n+ \\frac{x_i}{2}$$</pre>' +
        "<p>Then continue.</p></li></ol>",
    );

    expect(markdown).to.equal(
      "9. First\n\n10. Let $x_i$ be given.\n\n    $$a_1 < b\n    + \\frac{x_i}{2}$$\n\n    Then continue.\n",
    );
  });

  it("separates consecutive formulas from quoted text in the fallback", async function () {
    const markdown = await exportWithFallback(
      '<blockquote><p>Proof</p><pre class="math">$$a_1$$</pre>' +
        '<pre class="math">$$b_2$$</pre><p>Done.</p></blockquote>',
    );

    expect(markdown).to.equal(
      "> Proof\n>\n> $$a_1$$\n>\n> $$b_2$$\n>\n> Done.\n",
    );
  });

  it("keeps quoted math and fenced code distinct in a fallback list", async function () {
    const markdown = await exportWithFallback(
      "<ul><li><p>Step</p><blockquote>" +
        '<pre class="math">$$x_1\n+ x_2$$</pre><pre><code>a_b</code></pre>' +
        "</blockquote></li><li>Next</li></ul>",
    );

    expect(markdown).to.equal(
      "- Step\n\n  > $$x_1\n  > + x_2$$\n  >\n  > ```\n  > a_b\n  > ```\n\n- Next\n",
    );
  });
});
