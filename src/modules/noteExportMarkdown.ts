import { withZoteroBrowserGlobals } from "./noteExportBrowserGlobals";

export async function noteHtmlToMarkdown(html: string): Promise<string> {
  try {
    return await withZoteroBrowserGlobals(async () => {
      const TurndownService = await loadTurndown();
      const service = new TurndownService({
        headingStyle: "atx",
        codeBlockStyle: "fenced",
        bulletListMarker: "-",
        strongDelimiter: "**",
      });

      try {
        const gfm = await import("turndown-plugin-gfm");
        const plugin = (gfm as any).gfm || (gfm as any).default?.gfm;
        if (plugin) service.use(plugin);
      } catch (error) {
        ztoolkit.log(
          "[AI-Butler][NoteExport] GFM Markdown 插件加载失败:",
          error,
        );
      }

      service.addRule("zoteroMath", {
        filter: (node: HTMLElement) =>
          ["SPAN", "PRE"].includes(node.nodeName) &&
          node.classList.contains("math"),
        replacement: (_content: string, node: HTMLElement) => {
          const formula = node.textContent || "";
          return node.nodeName === "PRE"
            ? `\n\n${formula.trim()}\n\n`
            : formula;
        },
      });

      const markdown = service.turndown(sanitizeHtmlForMarkdown(html));
      return `${markdown.trim()}\n`;
    });
  } catch (error) {
    ztoolkit.log(
      "[AI-Butler][NoteExport] Turndown 在 Zotero 运行时不可用，使用内置 Markdown 转换:",
      error,
    );
    return `${simpleHtmlToMarkdown(html).trim()}\n`;
  }
}

function sanitizeHtmlForMarkdown(html: string): string {
  const doc = new DOMParser().parseFromString(
    `<div id="ai-butler-export-root">${html || ""}</div>`,
    "text/html",
  );
  const root = doc.getElementById("ai-butler-export-root");
  if (!root) return "";
  for (const element of Array.from(
    root.querySelectorAll("script, style"),
  ) as Element[]) {
    element.remove();
  }
  return String(root.innerHTML);
}

async function loadTurndown(): Promise<any> {
  const mod = (await import("turndown")) as any;
  return mod.default || mod;
}

function simpleHtmlToMarkdown(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(
      `<div id="ai-butler-export-root">${sanitizeHtmlForMarkdown(html)}</div>`,
      "text/html",
    );
    const root = doc.getElementById("ai-butler-export-root");
    if (!root) return stripHtml(html);
    const lines: string[] = [];
    for (const child of Array.from(root.childNodes) as Node[]) {
      appendMarkdownNode(child, lines);
    }
    return lines.join("\n\n");
  } catch {
    return stripHtml(html);
  }
}

// Keep inline siblings together, but let each block retain its own Markdown.
function renderNestedBlocks(container: Element): string {
  const blockSelector =
    "p, div, pre, blockquote, ul, ol, table, h1, h2, h3, h4, h5, h6";
  const blocks: string[] = [];
  let inline = "";
  function flushInline() {
    const text = inline.trim();
    if (text) blocks.push(text);
    inline = "";
  }

  for (const child of Array.from(container.childNodes)) {
    if (!child) continue;
    if (child.nodeType === 3) inline += child.textContent;
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    if (element.matches(blockSelector) || element.querySelector("pre.math")) {
      flushInline();
      appendMarkdownNode(element, blocks);
    } else {
      inline += element.localName === "br" ? "\n" : element.textContent;
    }
  }
  flushInline();
  return blocks.join("\n\n");
}

function appendMarkdownNode(
  node: Node,
  lines: string[],
  listMarker = "- ",
): void {
  if (node.nodeType === 3) {
    const text = (node.textContent || "").trim();
    if (text) lines.push(text);
    return;
  }
  if (node.nodeType !== 1) return;
  const element = node as Element;
  const tag = element.tagName.toLowerCase();
  const text = (element.textContent || "").trim();
  if (!text) return;

  if (/^h[1-6]$/.test(tag)) {
    lines.push(`${"#".repeat(Number(tag.slice(1)))} ${text}`);
    return;
  }
  if (tag === "ol" && element.querySelector("pre.math")) {
    let number = (element as HTMLOListElement).start;
    for (const item of Array.from(element.children)) {
      if (item.localName === "li")
        appendMarkdownNode(item, lines, `${number++}. `);
    }
    return;
  }
  if (tag === "li" || tag === "blockquote") {
    if (!element.querySelector("pre.math")) {
      lines.push(tag === "li" ? listMarker + text : text);
      return;
    }
    const body = renderNestedBlocks(element);
    if (tag === "li") {
      const indent = " ".repeat(listMarker.length);
      lines.push(listMarker + body.replace(/\n(?=.)/g, `\n${indent}`));
    } else {
      lines.push(
        body
          .split("\n")
          .map((line) => (line ? `> ${line}` : ">"))
          .join("\n"),
      );
    }
    return;
  }
  if (tag === "pre") {
    lines.push(
      element.classList.contains("math") ? text : `\`\`\`\n${text}\n\`\`\``,
    );
    return;
  }
  if (tag === "table") {
    for (const row of Array.from(element.querySelectorAll("tr")) as Element[]) {
      const cells = (
        Array.from(row.querySelectorAll("th,td")) as Element[]
      ).map((cell) => (cell.textContent || "").trim());
      if (cells.length) lines.push(`| ${cells.join(" | ")} |`);
    }
    return;
  }
  if (tag === "p") {
    lines.push(text);
    return;
  }

  for (const child of Array.from(element.childNodes) as Node[]) {
    appendMarkdownNode(child, lines);
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
