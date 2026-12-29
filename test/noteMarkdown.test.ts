import { expect } from "chai";
import {
  buildFollowUpChatPairNoteHtml,
  decodeMathHtmlEntities,
  escapeHtml,
  markdownToDisplayHtml,
  markdownToZoteroNoteHtml,
  normalizeLatexForKatex,
  requiresDisplayMath,
  stripMathDelimiters,
  normalizeFollowUpChatNoteHtml,
  parseFollowUpChatPairsFromNoteHtml,
  removeFollowUpChatPairFromNoteHtml,
} from "../src/modules/noteMarkdown";
import { buildQuickChatConversation } from "../src/modules/chatContext";
import {
  LLMNoteMetadataService,
  type LLMNoteMetadata,
} from "../src/modules/llmNoteMetadata";

describe("note Markdown rendering", function () {
  const chatMetadata = (blockId: string): LLMNoteMetadata => ({
    schema: "AI_BUTLER_LLM_NOTE_BLOCK",
    version: 1,
    blockId,
    task: "chat",
    providerId: "openai-compat",
    providerName: "OpenAI-compatible",
    modelId: "test-model",
    generatedAt: "2026-07-20T00:00:00.000Z",
  });

  it("renders saved follow-up headings and formulas (#307, #264)", function () {
    const html = markdownToZoteroNoteHtml(
      "## Follow-up answer\n\nMass energy: $E=mc^2$.\n\n$$\na_b = c^2\n$$",
    );

    expect(html).to.contain("<h2>Follow-up answer</h2>");
    expect(html).to.contain('<span class="math">$E=mc^2$</span>');
    expect(html).to.contain(`<pre class="math"`);
    expect(html).to.contain(`$$a_b = c^2$$`);
    expect(html).not.to.contain("## Follow-up answer");
  });

  it("escapes formula contents before writing Zotero note HTML", function () {
    const html = markdownToZoteroNoteHtml("Compare $a < b & c$ safely.");

    expect(html).to.contain('<span class="math">$a &lt; b &amp; c$</span>');
  });

  it("keeps code unchanged in saved notes", function () {
    const code = [
      "# Compare both groups",
      "r2 = 1 - np.sum((y - p)**2) / np.sum((y - m)**2)",
      "",
      "",
      "cost = df$price * df$count",
    ].join("\n");
    const html = markdownToZoteroNoteHtml(
      `Run \`echo $HOME $PATH\` for $x_1$:\n\n\`\`\`\n${code}\n\`\`\`\n\n**Done**`,
    );

    expect(html).to.contain(`>${code}\n</code></pre>`);
    expect(html).to.contain(">echo $HOME $PATH</code>");
    expect(html).to.contain('<span class="math">$x_1$</span>');
    expect(html).to.contain("<strong>Done</strong>");
  });

  it("keeps backticks inside formulas", function () {
    for (const formula of [
      "P(\\text{`a'}) + P(\\text{`b'})",
      "P(\\mathrm{`a'}) + P(\\mathrm{`b'})",
      "\\verb|`a`|",
      "a ` b ` c",
      "P(`a') + P(`b')",
      "\\text{`sample \\textbf{A}'} + \\text{`sample \\textbf{B}'}",
    ]) {
      const html = markdownToZoteroNoteHtml(`$${formula}$\n\n$$${formula}$$`);
      expect(html).to.contain(`$${escapeHtml(formula)}$</span>`);
      expect(html).to.contain(`$$${escapeHtml(formula)}$$</pre>`);
    }
  });

  it("keeps bold spans around inline code distinct from adjacent bold text", function () {
    const html = markdownToZoteroNoteHtml(
      "**Run `a**2 + b**2` here**. **Done**",
    );
    expect(html).to.contain("<strong>Run <code");
    expect(html).to.contain(
      ">a**2 + b**2</code> here</strong>. <strong>Done</strong>",
    );
  });

  it("keeps indented math between display delimiters even with blank lines", function () {
    const math = "x_i +\n\n    y_i";
    for (const source of ["$$\n" + math + "\n$$", "\\[\n" + math + "\n\\]"]) {
      expect(markdownToZoteroNoteHtml(source)).to.contain(
        ">$$" + math + "$$</pre>",
      );
      expect(markdownToDisplayHtml(source)).to.contain('class="katex-display"');
    }
    const environment = "\\begin{align}\n\n    x &= y\n\n\\end{align}";
    expect(markdownToDisplayHtml(environment)).to.contain(
      'class="katex-display"',
    );
    expect(markdownToDisplayHtml("\\(\n" + math + "\n\\)")).to.contain(
      'class="katex-inline"',
    );
  });

  it("limits code spans to a Markdown block, allowing wrapped lines", function () {
    for (const source of [
      "- Use a single ` as the separator\n- Sample `$a$ * $b$`.",
      "## A single `\nSample `$a$ * $b$`.",
      "Sample `$a$ *\n$b$`.",
    ]) {
      for (const render of [markdownToZoteroNoteHtml, markdownToDisplayHtml]) {
        expect(render(source), source).to.contain(">$a$ * $b$</code>");
      }
    }
  });

  it("keeps separate TeX quotations next to inline code (#481)", function () {
    const a = "P(\\text{`a'})";
    const b = "P(\\text{`b'})";
    for (const [open, close] of [
      ["$", "$"],
      ["\\(", "\\)"],
      ["$$", "$$"],
      ["\\[", "\\]"],
    ]) {
      const pair = open + a + close + " and " + open + b + close;
      const html = markdownToZoteroNoteHtml(pair + " with `df$x * df$y`.");
      const delimiter = open === "$$" || open === "\\[" ? "$$" : "$";
      expect(html.match(/class="math"/g), pair).to.have.length(2);
      for (const formula of [a, b]) {
        expect(html).to.contain(
          ">" + delimiter + escapeHtml(formula) + delimiter + "<",
        );
      }
      expect(html).to.contain(">df$x * df$y</code>");
    }
  });

  it("keeps escaped backticks and literal placeholder text separate from math", function () {
    const html = markdownToZoteroNoteHtml(
      "Use \\` around $x$ or `x`. AIBUTLERCODEBLOCK0END \\`.",
    );
    expect(html).to.contain('<span class="math">$x$</span>');
    expect(html).to.contain(">x</code>. AIBUTLERCODEBLOCK0END `.");
  });

  it("keeps prices and formula placeholders from changing inline code (#481)", function () {
    for (const code of [
      "echo $HOME $PATH",
      "FORMULA_INLINE_0_END AI_BUTLER_FORMULA_INLINE_0_END AIBUTLERFORMULAI0END",
    ]) {
      const source = "Price $5 and `" + code + "` for $x$.";
      const note = markdownToZoteroNoteHtml(source);
      const display = markdownToDisplayHtml(source);
      for (const html of [note, display]) {
        expect(html).to.contain("Price $5 and <code");
        expect(html).to.contain(">" + code + "</code> for ");
      }
      expect(note).to.contain('<span class="math">$x$</span>');
      expect(display.match(/class="katex-inline"/g)).to.have.length(1);
    }
  });

  it("keeps code between two formulas after punctuation (#481)", function () {
    for (const code of ["a**2 + b**2", "\\(x+y\\)", "echo '$HOME $PATH'"]) {
      const source = "$x$，用 `" + code + "` 求 $y$。";
      const note = markdownToZoteroNoteHtml(source);
      const display = markdownToDisplayHtml(source);
      for (const html of [note, display]) {
        expect(html).to.contain(">" + escapeHtml(code) + "</code>");
      }
      expect(note.match(/class="math"/g)).to.have.length(2);
      expect(display.match(/class="katex-inline"/g)).to.have.length(2);
    }
  });

  it("recognizes code inside lists and quotes without hiding indented math", function () {
    for (const source of [
      "1. First.\n    $x$\n2. Next\n\n       a**2 + b**2 + $code$",
      "- First.\n\n    $x$\n\n  ~~~r\n  a**2 + b**2 + $code$\n  ~~~",
      "> - $x$\n>   ```r\n>   a**2 + b**2 + $code$\n>   ```",
    ]) {
      const note = markdownToZoteroNoteHtml(source);
      const display = markdownToDisplayHtml(source);
      for (const html of [note, display]) {
        expect(html, source).to.contain(">a**2 + b**2 + $code$\n</code>");
      }
      expect(note, source).to.contain('<span class="math">$x$</span>');
      expect(display.match(/class="katex-inline"/g), source).to.have.length(1);
    }
  });

  it("protects code fences of different lengths, indented code and unfinished fences", function () {
    const code = "a**2 + b**2 + df$x * df$y";
    for (const source of [
      "~~~r\n" + code + "\n~~~",
      "````md\n```r\n" + code + "\n```\n````",
      "    " + code,
      "```r\n" + code,
    ]) {
      const html = markdownToZoteroNoteHtml("For $z$:\n\n" + source);
      expect(html, source).to.contain(code);
      expect(html.match(/class="math"/g), source).to.have.length(1);
    }
  });

  it("keeps tagged equations in display math mode (#346)", function () {
    const formula = String.raw`\mathbf{z}_{NAN} = \mathbf{z}_{1} \cdot \mathbf{z}_{0}^{-1}, \tag{1}`;
    const noteHtml = markdownToZoteroNoteHtml(`$${formula}$`);
    const displayHtml = markdownToDisplayHtml(`$${formula}$`);

    expect(requiresDisplayMath(formula)).to.equal(true);
    expect(noteHtml).to.contain(`<pre class="math"`);
    expect(noteHtml).to.contain(`$$${formula}$$`);
    expect(noteHtml).not.to.contain(`<p><pre`);
    expect(noteHtml).not.to.contain(`<span class="math">$${formula}$</span>`);
    expect(noteHtml).not.to.contain("\\displaystyle");
    expect(displayHtml).to.contain('class="katex-display"');
    expect(displayHtml).not.to.contain("katex-error");
  });

  it("normalizes escaped angle brackets before KaTeX rendering", function () {
    const formula = String.raw`\text {pairflow} := &lt; C _ {I P}, S _ {I P}, t &gt;`;
    const normalized = normalizeLatexForKatex(formula);
    const html = markdownToDisplayHtml(`$${formula}$`);

    expect(normalized).to.contain("\\langle");
    expect(normalized).to.contain("\\rangle");
    expect(html).to.contain('class="katex-inline"');
    expect(html).to.contain("pairflow");
    expect(html).to.contain("C");
    expect(html).not.to.contain("math-fallback");
  });

  it("strips accidental triple-dollar delimiters in display math", function () {
    const formula = String.raw`\text{最小流量} = 2900 \ \frac{\text{包}}{\text{秒}} \approx 180 \ \text{Gbps}`;
    const noteHtml = markdownToZoteroNoteHtml(`$$$${formula}$$$`);
    const displayHtml = markdownToDisplayHtml(`$$$${formula}$$$`);

    expect(stripMathDelimiters(`$${formula}$`)).to.equal(formula);
    expect(noteHtml).to.contain(`$$${formula}$$`);
    expect(noteHtml).not.to.contain(`$$$${formula}$$$`);
    expect(displayHtml).to.contain('class="katex-display"');
    expect(displayHtml).not.to.contain("math-fallback");
  });

  it("keeps text after headings and block formulas as paragraphs", function () {
    const html = markdownToZoteroNoteHtml(
      [
        "#### 论文中的作用",
        "该公式从网络交互（I/O）角度定量评估了解析器的部分负载。",
        "",
        "公式为：",
        "$$QSentCost(n) = RR\\_Sent(n) \\cdot 2$$",
        "该公式通过对网络通信行为和处理器底层行为进行桥接。",
      ].join("\n"),
    );

    expect(html).to.contain("<h4>论文中的作用</h4>");
    expect(html).to.contain(
      "<p>该公式从网络交互（I/O）角度定量评估了解析器的部分负载。</p>",
    );
    expect(html).to.contain(
      "<p>该公式通过对网络通信行为和处理器底层行为进行桥接。</p>",
    );
    expect(html).not.to.contain("<h2>该公式从网络交互");
    expect(html).not.to.contain("<p>公式为：<br><p");
  });

  it("decodes escaped prime entities before KaTeX rendering", function () {
    expect(decodeMathHtmlEntities("X&#39;_t + Y&#x27;_t + Z&apos;_t")).to.equal(
      "X'_t + Y'_t + Z'_t",
    );

    const html = markdownToDisplayHtml("Prime formula: $X&#39;_t = A$");

    expect(html).to.contain('class="katex-inline"');
    expect(html).not.to.contain("katex-error");
    expect(html).not.to.contain("&#39;");
  });

  it("renders follow-up display Markdown formulas with KaTeX (#320)", function () {
    const html = markdownToDisplayHtml(
      [
        "Mass energy: $E=mc^2$.",
        "",
        "$$a_b = c^2$$",
        "",
        "Inline alt: \\(x_i\\)",
        "",
        "\\[\\sum_i x_i\\]",
      ].join("\n"),
    );

    expect(html).to.contain('class="katex-inline"');
    expect(html).to.contain('class="katex-display"');
    expect(html).to.contain("katex-html");
    expect(html).not.to.contain('<span class="math">');
  });

  it("wraps display KaTeX in a scroll container for narrow UI panes", function () {
    const html = markdownToDisplayHtml(
      String.raw`$$\boxed{\begin{aligned}\text{PAF}_{\rm TsuKing}&=\frac{1}{P_{\rm in}}\mathbf{N}^{\!\top}\mathbf{A}\\&\approx 6.7\times10^{9}\end{aligned}}$$`,
    );

    expect(html).to.contain('class="katex-scroll-container"');
    expect(html).to.contain('class="katex-display"');
    expect(html).not.to.contain("math-fallback");
    expect(html).not.to.contain("katex-error");
  });

  it("keeps dollars inside code fences literal while rendering real math", function () {
    const html = markdownToDisplayHtml(
      "```\n$not math$\n```\n\nReal $E=mc^2$.",
    );

    expect(html).to.contain("$not math$");
    expect(html).to.contain('class="katex-inline"');
    expect(html.match(/katex-inline/g)).to.have.length(1);
    expect(html).not.to.contain("katex-error");
  });

  it("renders multiline inline delimiters and ams environments", function () {
    const inline = markdownToDisplayHtml("Before\n\\(\na_b = c^2\n\\)\nAfter");
    const environment = markdownToDisplayHtml(
      String.raw`\begin{align}a&=b\end{align}`,
    );

    expect(inline).to.contain('class="katex-inline"');
    expect(inline).to.contain("After");
    expect(inline).not.to.contain("katex-error");
    expect(environment).to.contain('class="katex-display"');
    expect(environment).not.to.contain("katex-error");
  });

  it("normalizes double-escaped math delimiters and commands", function () {
    const delimited = markdownToDisplayHtml(String.raw`\\(a+b\\)`);
    const command = markdownToDisplayHtml(String.raw`$$\\frac{1}{2}$$`);

    expect(delimited).to.contain('class="katex-inline"');
    expect(delimited).not.to.contain("katex-error");
    expect(command).to.contain('class="katex-display"');
    expect(command).not.to.contain("katex-error");
  });

  it("strips XML-invalid clipboard controls before rendering (#347)", function () {
    const pastedText = ["·ccc", "\u000Bddd", "正常保留换行\t和制表符"].join(
      "\n",
    );

    const displayHtml = markdownToDisplayHtml(pastedText);
    const noteHtml = markdownToZoteroNoteHtml(pastedText);

    expect(displayHtml).to.contain("·ccc");
    expect(displayHtml).to.contain("ddd");
    expect(displayHtml).not.to.contain("\u000B");
    expect(noteHtml).to.contain("·ccc");
    expect(noteHtml).to.contain("ddd");
    expect(noteHtml).not.to.contain("\u000B");
  });

  it("builds quick-chat context from the current dialog only", function () {
    const dialogHistory = [
      { role: "user" as const, content: "First question" },
      { role: "assistant" as const, content: "First answer" },
    ];

    const conversation = buildQuickChatConversation(
      dialogHistory,
      "Follow up?",
    );

    expect(conversation).to.deep.equal([
      { role: "user", content: "First question" },
      { role: "assistant", content: "First answer" },
      { role: "user", content: "Follow up?" },
    ]);
  });

  it("renders saved follow-up chats without fixed light backgrounds (#193)", function () {
    const html = buildFollowUpChatPairNoteHtml({
      pairId: "pair_193",
      userMessage: "Why is **social contagion** important?",
      assistantMessage: "Because $x < y$ can spread across peers.",
      savedAt: "2026/5/8 12:10:56",
      sourceLabel: "来自快速追问",
    });

    expect(html).to.contain("AI_BUTLER_CHAT_PAIR_START id=pair_193");
    expect(html).to.contain("<strong>social contagion</strong>");
    expect(html).to.contain('<span class="math">$x &lt; y$</span>');
    expect(html).to.contain("保存时间: 2026/5/8 12:10:56");
    expect(html).to.contain("background:transparent");
    expect(html).not.to.contain("background-color:#e3f2fd");
    expect(html).not.to.contain("background-color:#f5f5f5");
  });

  it("restores saved follow-up chat metadata with JSON-like answer text", function () {
    const html = buildFollowUpChatPairNoteHtml({
      pairId: "pair_178",
      userMessage: "How does {context} affect the next question?",
      assistantMessage:
        'It should preserve {"role":"assistant"} and arrows --> safely.',
      savedAt: "2026/5/12 12:10:56",
    });

    const pairs = parseFollowUpChatPairsFromNoteHtml(html);

    expect(pairs).to.deep.equal([
      {
        id: "pair_178",
        user: "How does {context} affect the next question?",
        assistant:
          'It should preserve {"role":"assistant"} and arrows --> safely.',
      },
    ]);
  });

  it("restores saved follow-up chats when Zotero strips HTML comments (#379)", function () {
    const html = buildFollowUpChatPairNoteHtml({
      pairId: "pair_379",
      userMessage: "为什么后续追问没有保留下来？",
      assistantMessage: '需要保留 {"role":"assistant"} 和箭头 --> 内容。',
      savedAt: "2026/7/20 12:10:56",
    });
    const strippedByZotero = html.replace(/<!--[\s\S]*?-->/g, "");

    expect(strippedByZotero).to.contain("data-ai-butler-chat-json");
    expect(parseFollowUpChatPairsFromNoteHtml(strippedByZotero)).to.deep.equal([
      {
        id: "pair_379",
        user: "为什么后续追问没有保留下来？",
        assistant: '需要保留 {"role":"assistant"} 和箭头 --> 内容。',
      },
    ]);
  });

  it("restores metadata-wrapped follow-up chats when comments are stripped (#379)", function () {
    const html = buildFollowUpChatPairNoteHtml({
      pairId: "pair_379_meta",
      userMessage: "metadata question",
      assistantMessage: "metadata answer",
    });
    const wrapped = LLMNoteMetadataService.wrapHtml(
      html,
      chatMetadata("chat-block-379"),
    );
    const strippedByZotero = wrapped.replace(/<!--[\s\S]*?-->/g, "");

    expect(parseFollowUpChatPairsFromNoteHtml(strippedByZotero)).to.deep.equal([
      {
        id: "pair_379_meta",
        user: "metadata question",
        assistant: "metadata answer",
      },
    ]);

    const updated = removeFollowUpChatPairFromNoteHtml(
      strippedByZotero,
      "pair_379_meta",
    );
    expect(parseFollowUpChatPairsFromNoteHtml(updated)).to.deep.equal([]);
    expect(updated).not.to.contain("data-ai-butler-llm-source");
  });

  it("does not duplicate follow-up chats when both comments and visible data exist", function () {
    const html = buildFollowUpChatPairNoteHtml({
      pairId: "pair_no_dup",
      userMessage: "question",
      assistantMessage: "answer",
    });

    expect(parseFollowUpChatPairsFromNoteHtml(html)).to.deep.equal([
      {
        id: "pair_no_dup",
        user: "question",
        assistant: "answer",
      },
    ]);
  });

  it("parses legacy follow-up JSON comments that contain braces", function () {
    const html = `<!-- AI_BUTLER_CHAT_JSON: {"id":"legacy_178","user":"Why {this}?","assistant":"Because {that}."} -->`;

    const pairs = parseFollowUpChatPairsFromNoteHtml(html);

    expect(pairs).to.deep.equal([
      {
        id: "legacy_178",
        user: "Why {this}?",
        assistant: "Because {that}.",
      },
    ]);
  });

  it("recovers legacy visible follow-up blocks when comments were stripped", function () {
    const legacyVisibleOnly = `
<div id="ai-butler-pair-legacy_visible" style="margin-top:14px; padding-top:8px; border-top:1px dashed #ccc;">
  <div style="background-color:#e3f2fd; padding:10px; border-radius:6px; margin-bottom:8px;"><strong>👤 用户:</strong> Legacy question?</div>
  <div style="background-color:#f5f5f5; padding:10px; border-radius:6px;"><strong>🤖 AI管家:</strong><br/><p>Legacy answer.</p></div>
  <div style="font-size:11px; color:#999; margin-top:6px;">保存时间: 2026/7/20</div>
</div>`;

    expect(parseFollowUpChatPairsFromNoteHtml(legacyVisibleOnly)).to.deep.equal(
      [
        {
          id: "legacy_visible",
          user: "Legacy question?",
          assistant: "Legacy answer.",
        },
      ],
    );

    const updated = removeFollowUpChatPairFromNoteHtml(
      legacyVisibleOnly,
      "legacy_visible",
    );
    expect(parseFollowUpChatPairsFromNoteHtml(updated)).to.deep.equal([]);
  });

  it("normalizes legacy follow-up chat blocks for dark notes (#193)", function () {
    const legacy = `
<div id="ai-butler-pair-pair_193" style="margin-top:14px; padding-top:8px; border-top:1px dashed #ccc;">
  <div style="background-color:#e3f2fd; padding:10px; border-radius:6px; margin-bottom:8px;">user</div>
  <div style="background-color:#f5f5f5; padding:10px; border-radius:6px;">assistant</div>
  <div style="font-size:11px; color:#999; margin-top:6px;">saved</div>
</div>`;

    const normalized = normalizeFollowUpChatNoteHtml(legacy);

    expect(normalized).to.contain("background:transparent");
    expect(normalized).to.contain("border-left:3px solid #4f8fd9");
    expect(normalized).to.contain("border-left:3px solid #59c0bc");
    expect(normalized).to.contain("opacity:0.65");
    expect(normalized).not.to.contain("background-color:#e3f2fd");
    expect(normalized).not.to.contain("background-color:#f5f5f5");
    expect(normalized).not.to.contain("color:#999");
  });

  it("removes saved follow-up pairs even after comment metadata is stripped", function () {
    const first = buildFollowUpChatPairNoteHtml({
      pairId: "pair_keep",
      userMessage: "keep question",
      assistantMessage: "keep answer",
    });
    const second = buildFollowUpChatPairNoteHtml({
      pairId: "pair_remove",
      userMessage: "remove question",
      assistantMessage: "remove answer",
    });
    const strippedByZotero = `${first}${second}`.replace(
      /<!--[\s\S]*?-->/g,
      "",
    );

    const updated = removeFollowUpChatPairFromNoteHtml(
      strippedByZotero,
      "pair_remove",
    );

    expect(parseFollowUpChatPairsFromNoteHtml(updated)).to.deep.equal([
      {
        id: "pair_keep",
        user: "keep question",
        assistant: "keep answer",
      },
    ]);
    expect(updated).not.to.contain("remove question");
  });
});
