/**
 * ================================================================
 * 条目面板侧边栏区块模块
 * ================================================================
 *
 * 在 Zotero 右侧条目面板中添加"AI 管家"区块
 * 提供 AI 笔记预览、一图总结展示和快速对话功能
 *
 * @module ItemPaneSection
 * @author AI-Butler Team
 */

import { config } from "../../package.json";
import { getString, getLocaleID } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import { StreamingMarkdownRenderer } from "../utils/streamingMarkdownRenderer";
import { registerLegacySidebar } from "../compatibility/legacyUi";
import { isLegacyHost } from "../compatibility/host";
import {
  isTableFeatureEnabled,
  isSidebarModuleEnabled,
  getSidebarModuleOrder,
  getSidebarModuleVisibility,
  type SidebarModuleId,
  type SidebarModuleVisibility,
} from "./uiCustomization";
import {
  LLMNoteMetadataService,
  type LLMNoteMetadata,
} from "./llmNoteMetadata";
import {
  buildQuickChatConversation,
  createChatAbortController,
  isChatAbortError,
  type ChatAbortControllerLike,
} from "./chatContext";
import {
  throwIfAborted,
  waitWithAbort,
} from "./llmproviders/shared/requestAbort";
import {
  chatPersist,
  cloneChatContext,
  normalizeChatMessages,
  type ChatPersistMessage,
  type ChatPersistThread,
} from "./chatPersist";
import {
  buildQuickChatQuestionWithRelatedContext,
  createQuickChatRelatedContextSignature,
  getQuickChatRelatedLimit,
  resolveQuickChatRelatedContext,
  validateQuickChatRelatedSelection,
  type QuickChatRelatedItemRef,
  type QuickChatRelatedMode,
} from "./quickChatRelatedContext";
import { openQuickChatRelatedSelectorDialog } from "./quickChatRelatedSelector";
import {
  addZoteroNoteOverflowGuards,
  decodeMathHtmlEntities,
  normalizeLatexForKatex,
  requiresDisplayMath,
  stripMathDelimiters,
  replaceInlineMath,
} from "./noteMarkdown";
import { AiNoteService, type AiNoteKind } from "./aiNoteService";
import { SummaryView } from "./views/SummaryView";
import katex from "katex";
// 注意: 不在主进程中直接 import 思维导图库（如 markmap-view、simple-mind-map）
// 这些库在加载时会访问 document/window，而 Zotero Background 进程没有 DOM 环境
// 改用 iframe 架构：在独立 HTML 页面中加载这些库

// 侧边栏聊天状态类型
interface ChatState {
  readonly itemId: number;
  threadId: string | null;
  pdfContent: string;
  pdfMode?: import("./llmEndpointManager").LLMPdfProcessMode;
  isBase64: boolean;
  relatedItems: QuickChatRelatedItemRef[];
  relatedMode: QuickChatRelatedMode;
  relatedContextSignature: string;
  relatedContextIncludedCount: number;
  conversationHistory: ChatPersistMessage[];
  // ChatPersist replaces the array on write, including writes by other panels.
  sourceMessages?: ChatPersistMessage[];
  isChatting: boolean;
  abortController: ChatAbortControllerLike | null;
  savedPairIds: Set<string>; // 已保存的对话对 ID，防止重复保存
}

// 递增的对话对 ID 计数器
let quickChatPairIdCounter = 0;

function getSidebarNoteKindLabel(noteKind: AiNoteKind): string {
  return noteKind === "summary"
    ? getString("itempane-note-kind-summary")
    : getString("itempane-note-kind-deep-read");
}

const SIDEBAR_NOTE_OVERFLOW_GUARD_CSS = `
.ai-butler-note-section,
.ai-butler-note-section *,
.ai-butler-note-content-wrapper,
.ai-butler-note-content-wrapper * {
  box-sizing: border-box;
}
.ai-butler-note-section,
.ai-butler-note-page,
.ai-butler-note-content-wrapper,
.ai-butler-note-content {
  inline-size: 100%;
  min-inline-size: 0;
  max-inline-size: 100%;
  min-width: 0;
  max-width: 100%;
  contain: inline-size;
}
.ai-butler-note-content {
  overflow-x: hidden !important;
}
.ai-butler-note-content p,
.ai-butler-note-content li,
.ai-butler-note-content blockquote,
.ai-butler-note-content h1,
.ai-butler-note-content h2,
.ai-butler-note-content h3,
.ai-butler-note-content h4,
.ai-butler-note-content h5,
.ai-butler-note-content h6,
.ai-butler-note-content td,
.ai-butler-note-content th {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.ai-butler-note-content pre,
.ai-butler-note-content code,
.ai-butler-note-content .math-fallback {
  max-width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.ai-butler-note-content pre {
  overflow-x: auto;
  overflow-y: hidden;
}
.ai-butler-note-content table {
  display: table;
  inline-size: 100%;
  width: 100%;
  max-inline-size: 100%;
  max-width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  overflow-wrap: anywhere;
}
.ai-butler-note-content th,
.ai-butler-note-content td {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
  vertical-align: top;
}
.ai-butler-note-content .katex-scroll-container,
.ai-butler-note-content .katex-display {
  display: block !important;
  inline-size: 100% !important;
  width: 100% !important;
  min-inline-size: 0 !important;
  min-width: 0 !important;
  max-inline-size: 100% !important;
  max-width: 100% !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  overscroll-behavior-inline: contain;
  contain: inline-size;
}
.ai-butler-note-content .katex-display {
  margin: 0.65em 0;
  padding-bottom: 0.15em;
  text-align: left;
}
.ai-butler-note-content .katex-scroll-container > .katex-display {
  margin: 0;
}
.ai-butler-note-content .katex-display > .katex,
.ai-butler-note-content .katex-scroll-container .katex {
  display: inline-block !important;
  max-width: none !important;
  white-space: nowrap !important;
}
.ai-butler-note-content .katex-inline {
  display: inline-block;
  min-inline-size: 0;
  min-width: 0;
  max-inline-size: 100%;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  vertical-align: middle;
}
.ai-butler-note-content img,
.ai-butler-note-content svg,
.ai-butler-note-content canvas,
.ai-butler-note-content video {
  max-width: 100%;
  height: auto;
}
`;

// Cached readers can stay mounted together, even for the same paper.
const sidebarChats = new WeakMap<
  HTMLElement,
  {
    state: ChatState;
    sync: () => Promise<void>;
    dispose: () => void;
  }
>();
// A reader and the library can display the same persisted thread.
const activeChatTurns = new WeakMap<
  ChatPersistThread,
  ChatAbortControllerLike
>();

type SidebarAutoRefreshTarget =
  "summary" | "deepRead" | "imageSummary" | "mindmap" | "table";

type SidebarRenderContext = {
  body: HTMLElement;
  item: Zotero.Item;
  itemId: number;
  handleOpenAIChat: (itemId: number) => Promise<void>;
  visibilityKey: string;
  hiddenChat?: { draft: string; threadId?: string | null };
  syncTableControls?: () => void;
  pendingTargets?: Set<SidebarAutoRefreshTarget>;
  refreshTimer?: ReturnType<typeof setTimeout>;
};
const sidebarContexts = new Map<Element, SidebarRenderContext>();

type SidebarSummaryNote = {
  note: Zotero.Item;
  rawHtml: string;
};

// Positions can change when another pane removes an earlier summary.
type SidebarNoteSelection = { noteId: number; blockId: string | null };
const sidebarNoteViews = new WeakMap<
  HTMLElement,
  {
    selection?: SidebarNoteSelection;
    displayedContent?: string;
    loading: boolean;
  }
>();

type SidebarNoteEditState = {
  itemId: number;
  noteId: number;
  noteKind: AiNoteKind;
  blockId: string | null;
  originalRawHtml: string;
  originalDateModified: string;
  isSaving: boolean;
  rebuildAfterEdit?: boolean;
};

let sidebarAutoRefreshBound = false;
// The library and multiple readers (even for the same item) share a document.
const sidebarNoteEdits = new Map<HTMLElement, SidebarNoteEditState>();
const sidebarNoteEditEventCleanups = new WeakMap<HTMLElement, () => void>();
const sidebarWorkspaceLayoutCleanups = new WeakMap<HTMLElement, () => void>();
const sidebarWorkspaceMenuCleanups = new WeakMap<HTMLElement, () => void>();
const SIDEBAR_SUMMARY_SELECTION_PREF = "sidebarSelectedSummaryBlockIds" as any;

type SidebarTabId = "summary" | "chat" | "deepRead" | "mindmap" | "quickRead";

type SidebarTabDefinition = {
  id: SidebarTabId;
  labelKey: string;
  icon: string;
  /** Settings modules shown in this tab; the tab follows the earliest enabled one. */
  modules: SidebarModuleId[];
};

type RenderedSidebarTabs = {
  orderKey: string;
  reorder: (tabs: SidebarTabDefinition[]) => void;
  rebuild: () => void;
};

// Live tab bars (item pane and every open reader), so order-only changes can
// be applied in place without rebuilding panels or dropping chat drafts.
const renderedSidebarTabs = new Map<Element, RenderedSidebarTabs>();
// Zotero's per-section refresh hooks from onInit, one per open item pane.
const sidebarSectionRefreshers = new Map<HTMLElement, () => Promise<unknown>>();
let sidebarTabObserver: string | undefined;

const SIDEBAR_TAB_DEFINITIONS: SidebarTabDefinition[] = [
  {
    id: "chat",
    labelKey: "itempane-tab-chat",
    icon: "◌",
    modules: ["actionButtons", "quickChat"],
  },
  {
    id: "deepRead",
    labelKey: "itempane-tab-deep-read",
    icon: "◇",
    modules: ["deepRead"],
  },
  {
    id: "summary",
    labelKey: "itempane-tab-summary",
    icon: "✦",
    modules: ["note"],
  },
  {
    id: "mindmap",
    labelKey: "itempane-tab-mindmap",
    icon: "🧠",
    modules: ["mindmap"],
  },
  {
    id: "quickRead",
    labelKey: "itempane-tab-quick-read",
    icon: "⌁",
    modules: ["table", "imageSummary"],
  },
];

// Switching back to a cached tab doesn't necessarily call onRender. Match the
// owning item-details to Zotero's selection instead of using render order.
function getSelectedSidebarContext(): SidebarRenderContext | undefined {
  let fallback: SidebarRenderContext | undefined;
  for (const context of sidebarContexts.values()) {
    const { body } = context;
    if (!body.isConnected) continue;
    const details = body.closest?.("item-details") as
      (Element & { tabID?: string }) | null;
    const win = body.ownerDocument
      ?.defaultView as _ZoteroTypes.MainWindow | null;
    const selectedID = win?.Zotero_Tabs?.selectedID;
    if (details?.tabID && selectedID) {
      if (details.tabID === selectedID) return context;
    } else {
      // Legacy hosts use a single sidebar in an iframe.
      fallback = context;
    }
  }
  return fallback;
}

function getSidebarEditors(body: Element) {
  return Array.from(sidebarNoteEdits).filter(([editor]) =>
    body.contains(editor),
  );
}

function getNoteControl<T extends HTMLElement>(
  noteContent: HTMLElement,
  baseId: string,
  kind: AiNoteKind,
): T | null {
  return (
    noteContent
      .closest(".ai-butler-note-section")
      ?.querySelector<T>(`#${getSidebarNoteElementId(baseId, kind)}`) ?? null
  );
}

function setSidebarNoteEditStatus(
  noteContent: HTMLElement,
  message: string,
  color = "rgba(128, 128, 128, 0.85)",
  kind: AiNoteKind = "summary",
): void {
  const status = getNoteControl<HTMLElement>(
    noteContent,
    "ai-butler-note-edit-status",
    kind,
  );
  if (!status) return;
  status.textContent = message;
  status.style.color = color;
}

function setButtonDisabled(btn: HTMLButtonElement | null, disabled: boolean) {
  if (!btn) return;
  btn.disabled = disabled;
  btn.style.opacity = disabled ? "0.45" : "0.75";
  btn.style.cursor = disabled ? "not-allowed" : "pointer";
}

function updateSidebarNoteEditControls(
  noteContent: HTMLElement,
  mode: "missing" | "preview" | "editing" | "saving",
  message = "",
  messageColor?: string,
  kind: AiNoteKind = "summary",
): void {
  const editBtn = getNoteControl<HTMLButtonElement>(
    noteContent,
    "ai-butler-edit-note-btn",
    kind,
  );
  const saveBtn = getNoteControl<HTMLButtonElement>(
    noteContent,
    "ai-butler-save-note-btn",
    kind,
  );
  const cancelBtn = getNoteControl<HTMLButtonElement>(
    noteContent,
    "ai-butler-cancel-note-btn",
    kind,
  );
  const copyBtn = getNoteControl<HTMLButtonElement>(
    noteContent,
    "ai-butler-copy-note-btn",
    kind,
  );
  const deleteBtn = getNoteControl<HTMLButtonElement>(
    noteContent,
    "ai-butler-delete-note-block-btn",
    kind,
  );
  const metadataSelector = getNoteControl<HTMLSelectElement>(
    noteContent,
    "ai-butler-note-metadata-selector",
    kind,
  );
  const metadataButton = getNoteControl<HTMLButtonElement>(
    noteContent,
    "ai-butler-note-metadata-button",
    kind,
  );

  const isEditing = mode === "editing" || mode === "saving";
  if (editBtn) {
    editBtn.style.display = isEditing ? "none" : "flex";
    setButtonDisabled(editBtn, mode !== "preview");
  }
  if (saveBtn) {
    saveBtn.style.display = isEditing ? "inline-flex" : "none";
    setButtonDisabled(saveBtn, mode === "saving");
  }
  if (cancelBtn) {
    cancelBtn.style.display = isEditing ? "inline-flex" : "none";
    setButtonDisabled(cancelBtn, mode === "saving");
  }
  setButtonDisabled(copyBtn, mode !== "preview");
  setButtonDisabled(deleteBtn, mode !== "preview");

  if (metadataSelector) {
    metadataSelector.disabled = isEditing;
  }
  if (metadataButton) {
    metadataButton.disabled = isEditing;
    metadataButton.style.opacity = isEditing ? "0.45" : "1";
    metadataButton.style.cursor = isEditing ? "not-allowed" : "pointer";
  }
  if (isEditing) {
    hideSidebarMetadataMenu(noteContent, kind);
  }

  setSidebarNoteEditStatus(noteContent, message, messageColor, kind);
}

function resetSidebarNoteContentEditMode(noteContent: HTMLElement): void {
  const cleanup = sidebarNoteEditEventCleanups.get(noteContent);
  if (cleanup) {
    cleanup();
    sidebarNoteEditEventCleanups.delete(noteContent);
  }
  noteContent.contentEditable = "false";
  delete noteContent.dataset.aiButlerEditMode;
  noteContent.style.outline = "";
  noteContent.style.background = "";
  noteContent.style.borderRadius = "";
  noteContent.style.minHeight = "";
}

// A blocked settings save has already written the prefs. Apply it when the
// editor closes. Return true when the old preview no longer needs updating.
function finishSidebarNoteEdit(
  noteContent: HTMLElement,
  editState: SidebarNoteEditState,
): boolean {
  if (sidebarNoteEdits.get(noteContent) !== editState) return true;
  sidebarNoteEdits.delete(noteContent);
  resetSidebarNoteContentEditMode(noteContent);
  if (!noteContent.isConnected) return true;
  if (!editState.rebuildAfterEdit) return false;

  const body = noteContent.closest(".ai-butler-sidebar-shell")?.parentElement;
  const rendered = body && renderedSidebarTabs.get(body);
  if (!rendered || !body) return false;
  const remaining = getSidebarEditors(body);
  if (remaining.length) {
    for (const [, edit] of remaining) edit.rebuildAfterEdit = true;
    return false;
  }
  try {
    rendered.rebuild();
  } catch (error) {
    // The note was already saved or cancelled. Report layout errors separately.
    ztoolkit.log("[AI-Butler] 应用延迟的侧栏设置失败:", error);
    return !noteContent.isConnected;
  }
  return true;
}

function stopSidebarEditEvent(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  (event as any).stopImmediatePropagation?.();
}

function isNodeInSidebarEditor(
  noteContent: HTMLElement,
  node: Node | null,
): boolean {
  return !!node && (node === noteContent || noteContent.contains(node));
}

function getSidebarEditorSelection(noteContent: HTMLElement): Selection | null {
  const doc = noteContent.ownerDocument;
  if (!doc) return null;
  const selection = doc.defaultView?.getSelection?.();
  if (!selection || selection.rangeCount === 0) return null;
  if (
    !isNodeInSidebarEditor(noteContent, selection.anchorNode) ||
    !isNodeInSidebarEditor(noteContent, selection.focusNode)
  ) {
    return null;
  }
  return selection;
}

function isSidebarEditorEventTarget(
  noteContent: HTMLElement,
  event: Event,
): boolean {
  const target = event.target as Node | null;
  return (
    isNodeInSidebarEditor(noteContent, target) ||
    !!getSidebarEditorSelection(noteContent)
  );
}

function deleteSidebarEditorSelection(
  noteContent: HTMLElement,
  direction: "backward" | "forward",
  granularity: "character" | "word" = "character",
): boolean {
  const selection = getSidebarEditorSelection(noteContent);
  if (!selection || selection.rangeCount === 0) return false;

  const originalRange = selection.getRangeAt(0).cloneRange();

  if (selection.isCollapsed) {
    const selectionWithModify = selection as Selection & {
      modify?: (
        alter: "move" | "extend",
        direction: "backward" | "forward",
        granularity: "character" | "word",
      ) => void;
    };

    if (typeof selectionWithModify.modify !== "function") {
      return true;
    }

    selectionWithModify.modify("extend", direction, granularity);
    if (
      selection.isCollapsed ||
      !isNodeInSidebarEditor(noteContent, selection.anchorNode) ||
      !isNodeInSidebarEditor(noteContent, selection.focusNode)
    ) {
      selection.removeAllRanges();
      selection.addRange(originalRange);
      return true;
    }
  }

  const range = selection.getRangeAt(0);
  range.deleteContents();
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  noteContent.normalize();
  return true;
}

function getSidebarEditorSelectionData(
  noteContent: HTMLElement,
): { html: string; text: string } | null {
  const selection = getSidebarEditorSelection(noteContent);
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const doc = noteContent.ownerDocument;
  if (!doc) return null;
  const wrapper = doc.createElement("div");
  wrapper.appendChild(range.cloneContents());
  return {
    html: String(wrapper.innerHTML),
    text: selection.toString(),
  };
}

function cutSidebarEditorSelection(
  noteContent: HTMLElement,
  event?: ClipboardEvent,
): boolean {
  const selectionData = getSidebarEditorSelectionData(noteContent);
  if (!selectionData) return true;

  if (event?.clipboardData) {
    event.clipboardData.setData("text/plain", selectionData.text);
    event.clipboardData.setData("text/html", selectionData.html);
  } else {
    const doc = noteContent.ownerDocument;
    if (doc) {
      void copyToClipboard(doc, selectionData.text).catch((err) => {
        ztoolkit.log("[AI-Butler] 剪切时复制到剪贴板失败:", err);
      });
    }
  }

  return deleteSidebarEditorSelection(noteContent, "forward");
}

function handleSidebarEditorCommandEvent(
  noteContent: HTMLElement,
  event: Event,
): boolean {
  if (noteContent.dataset.aiButlerEditMode !== "true") return false;
  if (!isSidebarEditorEventTarget(noteContent, event)) return false;

  if (event.type === "cut") {
    cutSidebarEditorSelection(noteContent, event as ClipboardEvent);
    stopSidebarEditEvent(event);
    return true;
  }

  if (event.type === "beforeinput") {
    const inputType = (event as InputEvent).inputType;
    if (inputType === "deleteContentBackward") {
      deleteSidebarEditorSelection(noteContent, "backward");
      stopSidebarEditEvent(event);
      return true;
    }
    if (inputType === "deleteContentForward") {
      deleteSidebarEditorSelection(noteContent, "forward");
      stopSidebarEditEvent(event);
      return true;
    }
    if (inputType === "deleteByCut") {
      cutSidebarEditorSelection(noteContent);
      stopSidebarEditEvent(event);
      return true;
    }
  }

  if (event.type === "keydown") {
    const keyboardEvent = event as KeyboardEvent;
    if (keyboardEvent.key === "Backspace" || keyboardEvent.key === "Delete") {
      const direction =
        keyboardEvent.key === "Backspace" ? "backward" : "forward";
      const granularity =
        keyboardEvent.ctrlKey || keyboardEvent.altKey ? "word" : "character";
      deleteSidebarEditorSelection(noteContent, direction, granularity);
      stopSidebarEditEvent(event);
      return true;
    }

    if (
      (keyboardEvent.ctrlKey || keyboardEvent.metaKey) &&
      keyboardEvent.key.toLowerCase() === "x"
    ) {
      cutSidebarEditorSelection(noteContent);
      stopSidebarEditEvent(event);
      return true;
    }
  }

  return false;
}

function bindSidebarNoteEditEventGuards(noteContent: HTMLElement): void {
  const existingCleanup = sidebarNoteEditEventCleanups.get(noteContent);
  if (existingCleanup) {
    existingCleanup();
  }
  const doc = noteContent.ownerDocument;
  if (!doc) return;
  const win = doc.defaultView;

  const stopEditingEvent = (event: Event): void => {
    if (noteContent.dataset.aiButlerEditMode !== "true") return;
    handleSidebarEditorCommandEvent(noteContent, event);
    if (event.defaultPrevented) return;
    event.stopPropagation();
    (event as any).stopImmediatePropagation?.();
  };
  const interceptCommandEvent = (event: Event): void => {
    handleSidebarEditorCommandEvent(noteContent, event);
  };

  const events = [
    "keydown",
    "keypress",
    "keyup",
    "beforeinput",
    "input",
    "cut",
    "copy",
    "paste",
    "compositionstart",
    "compositionupdate",
    "compositionend",
  ];
  const commandEvents = ["keydown", "beforeinput", "cut"];

  for (const eventName of events) {
    noteContent.addEventListener(eventName, stopEditingEvent, true);
  }
  for (const eventName of commandEvents) {
    doc.addEventListener(eventName, interceptCommandEvent, true);
    win?.addEventListener(eventName, interceptCommandEvent, true);
  }

  sidebarNoteEditEventCleanups.set(noteContent, () => {
    for (const eventName of events) {
      noteContent.removeEventListener(eventName, stopEditingEvent, true);
    }
    for (const eventName of commandEvents) {
      doc.removeEventListener(eventName, interceptCommandEvent, true);
      win?.removeEventListener(eventName, interceptCommandEvent, true);
    }
  });
}

function parseTaskTarget(taskId: string): {
  itemId: number;
  target: SidebarAutoRefreshTarget;
} | null {
  const match =
    /^(task|summary-task|deepread-task|img-task|mindmap-task|table-task)-(\d+)$/.exec(
      taskId,
    );
  if (!match) return null;
  const itemId = Number(match[2]);
  if (!Number.isFinite(itemId)) return null;

  const target: SidebarAutoRefreshTarget =
    match[1] === "img-task"
      ? "imageSummary"
      : match[1] === "deepread-task"
        ? "deepRead"
        : match[1] === "mindmap-task"
          ? "mindmap"
          : match[1] === "table-task"
            ? "table"
            : "summary";

  return { itemId, target };
}

function scheduleSidebarRefresh(
  target: SidebarAutoRefreshTarget,
  itemId: number,
  source?: HTMLElement,
): void {
  // The library and reader may show the same item. Each needs its own update.
  for (const context of sidebarContexts.values()) {
    if (context.itemId !== itemId || !context.body.isConnected) continue;
    if (source && context.body.contains(source)) continue;
    (context.pendingTargets ??= new Set()).add(target);
    if (context.refreshTimer !== undefined) clearTimeout(context.refreshTimer);
    context.refreshTimer = setTimeout(() => {
      context.refreshTimer = undefined;
      flushSidebarRefresh(context);
    }, 500);
  }
}

function flushSidebarRefresh(context: SidebarRenderContext): void {
  if (!context.pendingTargets || context.refreshTimer !== undefined) return;
  if (context !== getSelectedSidebarContext()) return;
  void runSidebarRefresh(context).catch((error) => {
    ztoolkit.log("[AI-Butler] Sidebar auto-refresh failed:", error);
  });
}

async function runSidebarRefresh(
  sidebarContext: SidebarRenderContext,
): Promise<void> {
  const { body, itemId } = sidebarContext;

  let item: Zotero.Item = sidebarContext.item;
  try {
    const refreshedItem = await Zotero.Items.getAsync(itemId);
    if (refreshedItem) {
      item = refreshedItem;
    }
  } catch {
    // ignore and use cached item instance
  }

  // Keep the work pending if the user switched tabs during the lookup.
  const { pendingTargets } = sidebarContext;
  if (
    !pendingTargets ||
    sidebarContext.refreshTimer !== undefined ||
    sidebarContext !== getSelectedSidebarContext()
  )
    return;
  sidebarContext.pendingTargets = undefined;
  for (const target of pendingTargets) {
    if (sidebarContexts.get(body) !== sidebarContext) return;
    await refreshSidebarTarget(body, item, target);
  }
}

async function refreshSidebarTarget(
  body: HTMLElement,
  item: Zotero.Item,
  target: SidebarAutoRefreshTarget,
): Promise<void> {
  const doc = body.ownerDocument;
  if (!doc) return;
  if (target === "summary" || target === "deepRead") {
    const noteContent = body.querySelector<HTMLElement>(
      `#${getSidebarNoteElementId("ai-butler-note-content", target)}`,
    );
    if (noteContent) {
      if (sidebarNoteEdits.has(noteContent)) {
        setSidebarNoteEditStatus(
          noteContent,
          getString("itempane-note-editing-skip-auto-refresh"),
          undefined,
          target,
        );
      } else {
        noteContent.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-refreshing")}</div>`;
        await loadNoteContent(doc, item, noteContent, target);
      }
    }
  }

  if (target === "imageSummary") {
    const imageContainer = body.querySelector<HTMLElement>(
      "#ai-butler-image-container",
    );
    const imageBtnContainer = body.querySelector<HTMLElement>(
      "#ai-butler-image-btn-container",
    );
    if (imageContainer && imageBtnContainer) {
      imageContainer.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-refreshing")}</div>`;
      await loadImageSummary(doc, item, imageContainer, imageBtnContainer);
    }
  }

  if (target === "mindmap") {
    const mindmapContainer = body.querySelector<HTMLElement>(
      "#ai-butler-mindmap-container",
    );
    if (mindmapContainer) {
      mindmapContainer.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-refreshing")}</div>`;
      await loadMindmapContent(doc, item, mindmapContainer);
    }
  }

  if (target === "table") {
    const tableContent = body.querySelector<HTMLElement>(
      "#ai-butler-table-content",
    );
    if (tableContent) {
      tableContent.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-refreshing")}</div>`;
      await loadTableContent(item, tableContent);
    }
  }
}

async function ensureSidebarAutoRefresh(): Promise<void> {
  if (sidebarAutoRefreshBound) return;
  sidebarAutoRefreshBound = true;

  try {
    const { TaskQueueManager } = await import("./taskQueue");
    const manager = TaskQueueManager.getInstance();

    manager.onComplete((taskId, success) => {
      if (!success) return;
      const parsed = parseTaskTarget(taskId);
      if (!parsed) return;
      scheduleSidebarRefresh(parsed.target, parsed.itemId);
    });
  } catch (error) {
    ztoolkit.log("[AI-Butler] Sidebar auto-refresh bind failed:", error);
  }
}

/**
 * 注册条目面板侧边栏区块
 *
 * @param handleOpenAIChat 打开 AI 追问的回调函数
 */
export function registerItemPaneSection(
  handleOpenAIChat: (itemId: number) => Promise<void>,
): void {
  if (isLegacyHost()) {
    registerLegacySidebar(
      (body, item) => renderItemPaneSection(body, item, handleOpenAIChat),
      cleanupSidebarWorkspace,
    );
    return;
  }
  const pluginID = config.addonID;
  const rootURI = `chrome://${config.addonRef}/content/`;

  try {
    (Zotero as any).ItemPaneManager.registerSection({
      paneID: "ai-butler-chat-section",
      pluginID: pluginID,
      header: {
        l10nID: getLocaleID("itempane-ai-section-header"),
        label: getString("aibutler-itempane-ai-section-header"),
        icon: rootURI + "icons/icon24.png",
      },
      sidenav: {
        l10nID: getLocaleID("itempane-ai-section-sidenav"),
        tooltiptext: getString("aibutler-itempane-ai-section-sidenav"),
        icon: rootURI + "icons/icon24.png",
      },
      onInit: ({
        body,
        refresh,
      }: _ZoteroTypes.ItemPaneManagerSection.SectionInitHookArgs) => {
        if (typeof refresh === "function") {
          sidebarSectionRefreshers.set(body, refresh);
          observeSidebarTabSelection();
        }
      },
      onRender: ({
        body,
        item,
      }: _ZoteroTypes.ItemPaneManagerSection.SectionHookArgs) => {
        renderItemPaneSection(body, item, handleOpenAIChat);
      },
      onDestroy: ({ body }: { body: HTMLElement }) => {
        sidebarSectionRefreshers.delete(body);
        if (
          !sidebarSectionRefreshers.size &&
          sidebarTabObserver !== undefined
        ) {
          Zotero.Notifier.unregisterObserver(sidebarTabObserver);
          sidebarTabObserver = undefined;
        }
        cleanupSidebarWorkspace(body);
      },
    });

    ztoolkit.log("[AI-Butler] 条目面板区块已注册");
  } catch (error) {
    ztoolkit.log("[AI-Butler] 注册条目面板区块失败:", error);
  }
}

/**
 * 设置页保存后调用，把新设置应用到已打开的侧边栏。
 *
 * 模块顺序和填表控件原地更新。只有影响面板构建的设置才触发重建。
 * 其他打开的侧栏由 Zotero 在显示时刷新过期的模块。
 */
export async function applySidebarSettingsChange(options: {
  rebuild: boolean;
}): Promise<void> {
  reorderRenderedSidebarTabs();
  for (const { body, syncTableControls } of sidebarContexts.values()) {
    if (body.isConnected) syncTableControls?.();
  }
  refreshStaleSidebarSections(getSelectedSidebarContext()?.body);
  if (options.rebuild) {
    for (const edit of sidebarNoteEdits.values()) edit.rebuildAfterEdit = true;
    await refreshCurrentItemPaneSection({ force: true });
  }
}

/**
 * 立即重绘当前条目侧边栏区块。
 *
 * 用于侧栏的刷新按钮，以及设置页保存了需要重建的设置之后。
 */
export async function refreshCurrentItemPaneSection(options?: {
  force?: boolean;
}): Promise<void> {
  const sidebarRenderContext = getSelectedSidebarContext();
  if (!sidebarRenderContext) return;
  for (const [editor, edit] of getSidebarEditors(sidebarRenderContext.body)) {
    setSidebarNoteEditStatus(
      editor,
      getString("itempane-note-editing-save-or-cancel"),
      undefined,
      edit.noteKind,
    );
    return;
  }

  const { body, itemId, handleOpenAIChat } = sidebarRenderContext;
  let item = sidebarRenderContext.item;
  try {
    const refreshedItem = await Zotero.Items.getAsync(itemId);
    if (refreshedItem) {
      item = refreshedItem;
    }
  } catch {
    // 使用缓存的 item 继续刷新
  }

  if (!item || getSelectedSidebarContext() !== sidebarRenderContext) return;
  // An editor may have opened while the item lookup was pending.
  const editors = getSidebarEditors(body);
  if (editors.length) {
    for (const [, edit] of editors) edit.rebuildAfterEdit = true;
    return;
  }
  renderItemPaneSection(body, item, handleOpenAIChat, options?.force ?? true);
}

function disposeSidebarChat(body: HTMLElement): void {
  const chat = sidebarChats.get(body);
  if (!chat) return;
  sidebarChats.delete(body);
  chat.dispose();
}

function createQuickChatState(
  itemId: number,
  threadId: string | null,
): ChatState {
  return {
    itemId,
    threadId,
    pdfContent: "",
    isBase64: false,
    relatedItems: [],
    relatedMode: "summary",
    relatedContextSignature: "",
    relatedContextIncludedCount: 0,
    conversationHistory: [],
    isChatting: false,
    abortController: null,
    savedPairIds: new Set(),
  };
}

function readSidebarInputs(body: HTMLElement, itemId?: number) {
  const context = sidebarContexts.get(body);
  if (!itemId || context?.itemId !== itemId) return {};
  return {
    draft:
      body.querySelector<HTMLTextAreaElement>("#ai-butler-inline-chat textarea")
        ?.value ?? context.hiddenChat?.draft,
    previousTab: body.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    )?.dataset.tabId,
  };
}

function restoreSidebarDraft(shell: HTMLElement, draft?: string): void {
  if (!draft) return;
  const input = shell.querySelector<HTMLTextAreaElement>(
    "#ai-butler-inline-chat textarea",
  );
  if (!input) return;
  input.value = draft;
  const win = input.ownerDocument?.defaultView;
  if (win) input.dispatchEvent(new win.Event("input"));
}

function renderItemPaneSection(
  body: HTMLElement,
  item: Zotero.Item | undefined,
  handleOpenAIChat: (itemId: number) => Promise<void>,
  force = false,
): void {
  // Only an actual item change may replace an editor in this body.
  if (
    item &&
    getSidebarEditors(body).some(([, edit]) => edit.itemId === item.id)
  ) {
    return;
  }
  const previous = sidebarContexts.get(body);
  const chat = sidebarChats.get(body)?.state;
  const sameItem = previous && previous.itemId === item?.id;
  const visibility = getSidebarModuleVisibility();
  const visibilityKey = getSidebarTabVisibilityKey(visibility);
  const visibilityChanged =
    sameItem && previous.visibilityKey !== visibilityKey;
  // A stale sidebar needs new panels even if Zotero calls onRender without
  // force. Keep the existing panel for ordinary notifications.
  if (
    !force &&
    !visibilityChanged &&
    item?.isRegularItem() &&
    sameItem &&
    body.childNodes.length > 0 &&
    (chat?.isChatting ||
      body.querySelector("#ai-butler-inline-chat") ||
      !!body.querySelector<HTMLTextAreaElement>(
        "#ai-butler-inline-chat textarea",
      )?.value)
  ) {
    previous.item = item;
    return;
  }

  // Inspect this body before removing the old panels. Another reader may
  // have rendered more recently while an editor was deferring the rebuild.
  const { draft, previousTab } = readSidebarInputs(body, item?.id);
  const threadId = sameItem
    ? (chat?.threadId ?? previous.hiddenChat?.threadId)
    : null;
  cleanupSidebarWorkspace(body);
  body.innerHTML = "";
  const doc = body.ownerDocument;

  // 安全检查 doc
  if (!doc) {
    ztoolkit.log("[AI-Butler] 无法获取 ownerDocument");
    return;
  }

  ensureSidebarWorkspaceStyles(doc);

  body.style.cssText = `
    margin: 0;
    padding: 0;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    box-sizing: border-box;
  `;

  // 检查是否有有效的文献条目
  if (!item || !item.isRegularItem()) {
    const hint = doc.createElement("div");
    hint.className = "ai-butler-sidebar-empty";
    hint.textContent = getString("itempane-ai-no-item");
    body.appendChild(hint);
    return;
  }

  void ensureSidebarAutoRefresh();
  sidebarContexts.set(body, {
    body,
    item,
    itemId: item.id,
    handleOpenAIChat,
    visibilityKey,
    hiddenChat:
      draft && !visibility.quickChat ? { draft, threadId } : undefined,
  });

  const tabs = getAvailableSidebarTabs(visibility);
  if (tabs.length === 0) {
    const hint = doc.createElement("div");
    hint.className = "ai-butler-sidebar-empty";
    hint.textContent = getString("itempane-no-enabled-tabs");
    body.appendChild(hint);
    return;
  }

  const shell = doc.createElement("div");
  shell.className = "ai-butler-sidebar-shell";

  const header = doc.createElement("div");
  header.className = "ai-butler-sidebar-topbar";

  const titleWrap = doc.createElement("div");
  titleWrap.className = "ai-butler-sidebar-title-wrap";

  const eyebrow = doc.createElement("div");
  eyebrow.className = "ai-butler-sidebar-eyebrow";
  eyebrow.textContent = getString("aibutler-itempane-ai-section-header");

  const itemTitle = doc.createElement("div");
  itemTitle.className = "ai-butler-sidebar-item-title";
  itemTitle.textContent = getSidebarItemTitle(item);
  itemTitle.title = getSidebarItemTitle(item);

  titleWrap.appendChild(eyebrow);
  titleWrap.appendChild(itemTitle);

  const refreshBtn = doc.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className =
    "ai-butler-sidebar-icon-button ai-butler-sidebar-refresh";
  refreshBtn.title = getString("itempane-refresh-tooltip");
  refreshBtn.textContent = "↻";
  refreshBtn.addEventListener("click", async () => {
    refreshBtn.textContent = "…";
    refreshBtn.disabled = true;
    try {
      await refreshCurrentItemPaneSection({ force: true });
    } catch (err: any) {
      ztoolkit.log("[AI-Butler] 重新渲染侧边栏失败:", err);
    } finally {
      refreshBtn.textContent = "↻";
      refreshBtn.disabled = false;
    }
  });

  header.appendChild(titleWrap);
  header.appendChild(refreshBtn);

  const nav = doc.createElement("div");
  nav.className = "ai-butler-sidebar-tabs";
  nav.setAttribute("role", "tablist");

  const tabButtons = new Map<SidebarTabId, HTMLButtonElement>();
  const panels = new Map<SidebarTabId, HTMLElement>();
  const overflowMenuItems = new Map<SidebarTabId, HTMLButtonElement>();

  const moreWrap = doc.createElement("div");
  moreWrap.className = "ai-butler-sidebar-more-wrap";

  const moreBtn = doc.createElement("button");
  moreBtn.type = "button";
  moreBtn.className = "ai-butler-sidebar-tab ai-butler-sidebar-more";
  moreBtn.setAttribute("aria-haspopup", "menu");
  moreBtn.setAttribute("aria-expanded", "false");
  moreBtn.textContent = "…";

  const moreMenu = doc.createElement("div");
  moreMenu.className = "ai-butler-sidebar-more-menu";
  moreMenu.setAttribute("role", "menu");
  moreMenu.style.display = "none";

  moreWrap.appendChild(moreBtn);
  moreWrap.appendChild(moreMenu);

  const content = doc.createElement("div");
  content.className = "ai-butler-sidebar-content";

  const preferredActiveTab = String(
    previousTab || getPref("sidebarActiveTab") || "chat",
  ) as SidebarTabId;
  let activeTab = tabs.some((tab) => tab.id === preferredActiveTab)
    ? preferredActiveTab
    : tabs[0].id;

  const activateTab = (tabId: SidebarTabId): void => {
    if (!panels.has(tabId)) return;
    activeTab = tabId;
    setPref("sidebarActiveTab", activeTab);

    for (const tab of tabs) {
      const isActive = tab.id === activeTab;
      const button = tabButtons.get(tab.id);
      const menuItem = overflowMenuItems.get(tab.id);
      const panel = panels.get(tab.id);

      if (button) {
        button.classList.toggle("is-active", isActive);
        button.setAttribute("aria-selected", isActive ? "true" : "false");
      }
      if (menuItem) {
        menuItem.classList.toggle("is-active", isActive);
      }
      if (panel) {
        panel.style.display = isActive ? "flex" : "none";
        panel.setAttribute("aria-hidden", isActive ? "false" : "true");
      }
    }
    applySidebarTabOverflow(nav, tabs, tabButtons, overflowMenuItems, moreWrap);
  };

  for (const tab of tabs) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "ai-butler-sidebar-tab";
    button.dataset.tabId = tab.id;
    button.setAttribute("role", "tab");
    button.setAttribute(
      "aria-selected",
      tab.id === activeTab ? "true" : "false",
    );
    button.title = getSidebarTabLabel(tab);
    button.innerHTML = `<span class="ai-butler-sidebar-tab-label">${escapeHtmlForChat(getSidebarTabLabel(tab))}</span>`;
    button.addEventListener("click", () => activateTab(tab.id));
    tabButtons.set(tab.id, button);
    nav.appendChild(button);

    const menuItem = doc.createElement("button");
    menuItem.type = "button";
    menuItem.className = "ai-butler-sidebar-more-item";
    menuItem.setAttribute("role", "menuitem");
    menuItem.textContent = `${tab.icon} ${getSidebarTabLabel(tab)}`;
    menuItem.addEventListener("click", () => {
      moreMenu.style.display = "none";
      moreBtn.setAttribute("aria-expanded", "false");
      activateTab(tab.id);
    });
    overflowMenuItems.set(tab.id, menuItem);
    moreMenu.appendChild(menuItem);
  }

  nav.appendChild(moreWrap);

  moreBtn.addEventListener("click", (event: Event) => {
    event.stopPropagation();
    const willOpen = moreMenu.style.display === "none";
    moreMenu.style.display = willOpen ? "block" : "none";
    moreBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
  });

  const closeMenu = (event: Event): void => {
    if (moreWrap.contains(event.target as Node)) return;
    moreMenu.style.display = "none";
    moreBtn.setAttribute("aria-expanded", "false");
  };
  doc.addEventListener("click", closeMenu);

  sidebarWorkspaceMenuCleanups.set(body, () => {
    doc.removeEventListener("click", closeMenu);
  });

  for (const tab of tabs) {
    const panel = doc.createElement("div");
    panel.className = "ai-butler-sidebar-tab-panel";
    panel.dataset.tabId = tab.id;
    panel.setAttribute("role", "tabpanel");
    panel.style.display = tab.id === activeTab ? "flex" : "none";
    panel.setAttribute("aria-hidden", tab.id === activeTab ? "false" : "true");
    panels.set(tab.id, panel);
    content.appendChild(panel);
    renderSidebarTabPanel(
      tab.id,
      panel,
      doc,
      item,
      handleOpenAIChat,
      body,
      threadId,
    );
  }

  nav.appendChild(refreshBtn);
  shell.appendChild(nav);
  shell.appendChild(content);
  body.appendChild(shell);
  restoreSidebarDraft(shell, draft);
  bindSidebarWheelTrap(shell);

  activateTab(activeTab);

  renderedSidebarTabs.set(body, {
    orderKey: getSidebarTabOrderKey(tabs),
    rebuild: () => renderItemPaneSection(body, item, handleOpenAIChat, true),
    reorder: (nextTabs) =>
      reorderSidebarTabBar(
        nextTabs,
        tabs,
        nav,
        tabButtons,
        overflowMenuItems,
        moreWrap,
        moreMenu,
      ),
  });

  sidebarWorkspaceLayoutCleanups.set(
    body,
    bindSidebarWorkspaceLayout(body, nav, () => {
      fitSidebarShellToViewport(body, shell);
      applySidebarTabOverflow(
        nav,
        tabs,
        tabButtons,
        overflowMenuItems,
        moreWrap,
      );
    }),
  );
}

function bindSidebarWorkspaceLayout(
  body: HTMLElement,
  nav: HTMLElement,
  relayoutSidebar: () => void,
): () => void {
  const doc = body.ownerDocument;
  const view = doc?.defaultView;
  if (!doc || !view) return () => undefined;

  const topView = view.top !== view ? view.top : null;
  let layoutTimer: number | null = null;
  let disposed = false;
  const scheduleLayout = (): void => {
    if (disposed || layoutTimer !== null) return;
    // Gecko can suspend animation frames while the host window is occluded.
    layoutTimer = view.setTimeout(() => {
      layoutTimer = null;
      if (!disposed && body.isConnected) relayoutSidebar();
    }, 16);
  };
  const onScroll = (event: Event): void => {
    const target = event.target as Node | null;
    // Only outer scrolling moves the section; scrolling its content does not.
    if (target === doc || (target !== body && target?.contains?.(body))) {
      scheduleLayout();
    }
  };

  view.addEventListener("resize", scheduleLayout);
  topView?.addEventListener("resize", scheduleLayout);
  // Scroll events do not bubble. Capture scrolls from Zotero's item-pane ancestors.
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  const resizeObserver = view.ResizeObserver
    ? new view.ResizeObserver(scheduleLayout)
    : null;
  resizeObserver?.observe(nav);
  resizeObserver?.observe(body);
  if (body.parentElement) resizeObserver?.observe(body.parentElement);

  // A zero-height body can move into view without changing size or scrolling.
  const intersectionObserver = view.IntersectionObserver
    ? new view.IntersectionObserver((entries: IntersectionObserverEntry[]) => {
        if (entries.some((entry) => entry.isIntersecting)) scheduleLayout();
      })
    : null;
  intersectionObserver?.observe(body);
  scheduleLayout();

  return () => {
    disposed = true;
    view.removeEventListener("resize", scheduleLayout);
    topView?.removeEventListener("resize", scheduleLayout);
    doc.removeEventListener("scroll", onScroll, true);
    resizeObserver?.disconnect();
    intersectionObserver?.disconnect();
    if (layoutTimer !== null) view.clearTimeout(layoutTimer);
  };
}

function fitSidebarShellToViewport(
  body: HTMLElement,
  shell: HTMLElement,
): void {
  const doc = body.ownerDocument;
  if (!doc) return;
  const view = doc.defaultView;
  if (!view) return;

  const rect = body.getBoundingClientRect();
  const bottomInset = 8;
  // The iframe owns the visible viewport; the host height includes Zotero's toolbars.
  const available = Math.floor(
    view.innerHeight - Math.max(0, rect.top) - bottomInset,
  );
  const targetHeight = Math.max(0, available);

  body.style.height = `${targetHeight}px`;
  body.style.minHeight = `${targetHeight}px`;
  shell.style.height = `${targetHeight}px`;
  shell.style.minHeight = `${targetHeight}px`;
  shell.style.maxHeight = `${targetHeight}px`;
}

function bindSidebarWheelTrap(shell: HTMLElement): void {
  shell.addEventListener(
    "wheel",
    (event: WheelEvent) => {
      const target = event.target as HTMLElement | null;
      const scrollTarget = findSidebarWheelTarget(shell, target, event.deltaY);
      if (scrollTarget) {
        // Let the browser perform native scrolling to avoid scrollbar jitter,
        // while preventing the event from reaching Zotero's outer item pane.
        event.stopPropagation();
        return;
      }

      event.preventDefault();
      event.stopPropagation();
    },
    { passive: false },
  );
}

function findSidebarWheelTarget(
  shell: HTMLElement,
  target: HTMLElement | null,
  deltaY: number,
): HTMLElement | null {
  let node: HTMLElement | null = target;
  while (node && node !== shell) {
    if (canElementScrollVertically(node, deltaY)) {
      return node;
    }
    node = node.parentElement as HTMLElement | null;
  }

  const activePanel = shell.querySelector(
    '.ai-butler-sidebar-tab-panel[aria-hidden="false"]',
  ) as HTMLElement | null;
  const candidates = [
    activePanel?.querySelector(".ai-butler-note-content-wrapper"),
    activePanel?.querySelector(".ai-butler-quick-chat-messages"),
    activePanel,
    shell.querySelector(".ai-butler-sidebar-content"),
  ];

  for (const candidate of candidates) {
    const element = candidate as HTMLElement | null;
    if (element && canElementScrollVertically(element, deltaY)) {
      return element;
    }
  }
  return null;
}

function canElementScrollVertically(
  element: HTMLElement,
  deltaY: number,
): boolean {
  if (element.scrollHeight <= element.clientHeight + 1) return false;
  const overflowY =
    element.ownerDocument?.defaultView?.getComputedStyle(element)?.overflowY;
  if (overflowY !== "auto" && overflowY !== "scroll") return false;
  if (deltaY < 0) return element.scrollTop > 0;
  if (deltaY > 0) {
    return element.scrollTop + element.clientHeight < element.scrollHeight - 1;
  }
  return true;
}

function cleanupSidebarWorkspace(body: HTMLElement): void {
  for (const [editor] of getSidebarEditors(body)) {
    sidebarNoteEdits.delete(editor);
    resetSidebarNoteContentEditMode(editor);
  }
  renderedSidebarTabs.delete(body);
  const context = sidebarContexts.get(body);
  if (context?.refreshTimer !== undefined) clearTimeout(context.refreshTimer);
  sidebarContexts.delete(body);
  disposeSidebarChat(body);
  const previousLayoutCleanup = sidebarWorkspaceLayoutCleanups.get(body);
  if (previousLayoutCleanup) {
    previousLayoutCleanup();
    sidebarWorkspaceLayoutCleanups.delete(body);
  }

  const previousMenuCleanup = sidebarWorkspaceMenuCleanups.get(body);
  if (previousMenuCleanup) {
    previousMenuCleanup();
    sidebarWorkspaceMenuCleanups.delete(body);
  }
}

function ensureSidebarWorkspaceStyles(doc: Document): void {
  if (doc.getElementById("ai-butler-sidebar-workspace-styles")) return;

  const style = doc.createElement("style");
  style.id = "ai-butler-sidebar-workspace-styles";
  style.textContent = `
    .ai-butler-sidebar-shell,
    .ai-butler-sidebar-shell * {
      box-sizing: border-box;
    }

    .ai-butler-sidebar-shell {
      --ai-butler-accent: #59c0bc;
      --ai-butler-border: rgba(88, 166, 205, 0.16);
      --ai-butler-soft-border: rgba(88, 166, 205, 0.1);
      --ai-butler-muted: rgba(96, 108, 122, 0.72);
      --ai-butler-surface: rgba(255, 255, 255, 0.78);
      --ai-butler-surface-strong: rgba(242, 249, 253, 0.86);
      --ai-butler-blue-bg: #f8fcff;
      display: flex;
      flex-direction: column;
      width: 100%;
      max-width: 100%;
      min-width: 0;
      height: 100%;
      min-height: 0;
      overflow: hidden;
      overscroll-behavior: contain;
      border: 1px solid rgba(91, 174, 216, 0.16);
      border-bottom-color: rgba(128, 128, 128, 0.12);
      border-radius: 14px 14px 0 0;
      background:
        linear-gradient(180deg, rgba(240, 249, 255, 0.82), rgba(250, 253, 255, 0.78) 82px, rgba(255, 255, 255, 0.62)),
        var(--ai-butler-blue-bg);
      color: inherit;
    }

    .ai-butler-sidebar-topbar {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      padding: 10px 10px 8px;
      border-bottom: 1px solid var(--ai-butler-soft-border);
      flex: 0 0 auto;
    }

    .ai-butler-sidebar-title-wrap {
      min-width: 0;
      flex: 1 1 auto;
    }

    .ai-butler-sidebar-eyebrow {
      font-size: 12px;
      font-weight: 750;
      line-height: 1.2;
      letter-spacing: 0.01em;
    }

    .ai-butler-sidebar-item-title {
      margin-top: 2px;
      color: var(--ai-butler-muted);
      font-size: 11px;
      line-height: 1.25;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .ai-butler-sidebar-icon-button {
      width: 28px;
      height: 28px;
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--ai-butler-border);
      border-radius: 9px;
      background: rgba(128, 128, 128, 0.045);
      color: inherit;
      cursor: pointer;
      font-size: 15px;
      line-height: 1;
      transition: background 0.14s ease, border-color 0.14s ease, transform 0.14s ease;
    }

    .ai-butler-sidebar-icon-button:hover {
      background: rgba(89, 192, 188, 0.12);
      border-color: rgba(89, 192, 188, 0.42);
    }

    .ai-butler-sidebar-icon-button:disabled {
      cursor: wait;
      opacity: 0.6;
    }

    .ai-butler-sidebar-refresh {
      margin-left: auto;
      width: 30px;
      height: 30px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.72);
    }

    .ai-butler-sidebar-tabs {
      position: relative;
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      width: 100%;
      padding: 8px 10px;
      border-bottom: 1px solid rgba(91, 174, 216, 0.12);
      border-radius: 14px 14px 0 0;
      background: rgba(247, 252, 255, 0.82);
      overflow: visible;
      flex: 0 0 auto;
    }

    .ai-butler-sidebar-tab {
      min-width: max-content;
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 30px;
      padding: 0 10px;
      border: 1px solid transparent;
      border-radius: 999px;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font: inherit;
      font-size: 12px;
      font-weight: 700;
      line-height: 1;
      white-space: nowrap;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }

    .ai-butler-sidebar-tab:hover,
    .ai-butler-sidebar-tab.is-active {
      background: rgba(89, 192, 188, 0.13);
      border-color: rgba(89, 192, 188, 0.38);
    }

    .ai-butler-sidebar-tab.is-active {
      color: var(--ai-butler-accent);
      box-shadow: inset 0 0 0 1px rgba(89, 192, 188, 0.1);
    }

    .ai-butler-sidebar-tab-icon {
      flex: 0 0 auto;
      font-size: 11px;
      opacity: 0.9;
    }

    .ai-butler-sidebar-tab-label {
      min-width: max-content;
      overflow: visible;
      text-overflow: clip;
    }

    .ai-butler-sidebar-more-wrap {
      position: relative;
      display: none;
      flex: 0 0 auto;
      margin-left: 0;
    }

    .ai-butler-sidebar-more-menu {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      z-index: 20;
      min-width: 116px;
      padding: 5px;
      border: 1px solid var(--ai-butler-border);
      border-radius: 10px;
      background: rgba(250, 250, 250, 0.98);
      color: #1f2933;
      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.16);
    }

    .ai-butler-sidebar-more-item {
      width: 100%;
      display: none;
      align-items: center;
      min-height: 28px;
      padding: 0 9px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: inherit;
      cursor: pointer;
      text-align: left;
      font: inherit;
      font-size: 12px;
      white-space: nowrap;
    }

    .ai-butler-sidebar-more-item:hover,
    .ai-butler-sidebar-more-item.is-active {
      background: rgba(89, 192, 188, 0.13);
    }

    .ai-butler-sidebar-content {
      flex: 1 1 auto;
      min-height: 0;
      width: 100%;
      max-width: 100%;
      overflow: hidden;
      overscroll-behavior: contain;
      padding: 0;
      scrollbar-width: thin;
    }

    .ai-butler-sidebar-tab-panel {
      width: 100%;
      max-width: 100%;
      min-width: 0;
      min-height: 0;
      height: 100%;
      flex-direction: column;
      overflow: hidden;
      overscroll-behavior: contain;
      padding: 10px;
    }

    .ai-butler-sidebar-tab-panel > :first-child {
      margin-top: 0 !important;
    }

    .ai-butler-sidebar-tab-panel > :last-child {
      margin-bottom: 0 !important;
    }

    .ai-butler-sidebar-tab-panel[data-tab-id="chat"],
    .ai-butler-sidebar-tab-panel[data-tab-id="mindmap"] {
      overflow: hidden;
      overscroll-behavior: contain;
    }

    .ai-butler-sidebar-tab-panel[data-tab-id="quickRead"] {
      overflow-y: auto;
      overflow-x: hidden;
      overscroll-behavior: contain;
    }

    .ai-butler-sidebar-tab-panel[data-tab-id="quickRead"] > * {
      flex-shrink: 0;
    }

    .ai-butler-sidebar-tab-panel[data-tab-id="summary"],
    .ai-butler-sidebar-tab-panel[data-tab-id="deepRead"] {
      padding: 0;
    }

    .ai-butler-sidebar-chat-entry {
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: 100%;
      margin-bottom: 10px;
      padding: 10px;
      border: 1px solid var(--ai-butler-border);
      border-radius: 10px;
      background: var(--ai-butler-surface);
    }

    .ai-butler-sidebar-chat-entry-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      color: var(--ai-butler-muted);
      font-size: 11px;
      line-height: 1.35;
    }

    .ai-butler-sidebar-empty {
      min-height: 180px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 18px;
      color: rgba(128, 128, 128, 0.85);
      font-size: 12px;
      text-align: center;
    }

    @media (max-width: 260px) {
      .ai-butler-sidebar-tab {
        padding: 0 10px;
      }
      .ai-butler-sidebar-item-title {
        display: none;
      }
    }

    @media (prefers-color-scheme: dark) {
      .ai-butler-sidebar-shell {
        --ai-butler-accent: #71d7d2;
        --ai-butler-border: rgba(112, 184, 214, 0.2);
        --ai-butler-soft-border: rgba(112, 184, 214, 0.14);
        --ai-butler-muted: rgba(203, 213, 225, 0.64);
        --ai-butler-surface: rgba(15, 23, 42, 0.42);
        --ai-butler-surface-strong: rgba(20, 34, 48, 0.62);
        --ai-butler-blue-bg: #111820;
        border-color: rgba(112, 184, 214, 0.18);
        border-bottom-color: rgba(148, 163, 184, 0.12);
        background:
          linear-gradient(180deg, rgba(17, 33, 45, 0.72), rgba(15, 23, 42, 0.58) 86px, rgba(15, 23, 42, 0.38)),
          var(--ai-butler-blue-bg);
      }

      .ai-butler-sidebar-tabs {
        border-bottom-color: rgba(112, 184, 214, 0.14);
        background: rgba(17, 31, 42, 0.78);
      }

      .ai-butler-sidebar-icon-button,
      .ai-butler-sidebar-refresh {
        background: rgba(15, 23, 42, 0.55);
        border-color: rgba(148, 163, 184, 0.22);
      }

      .ai-butler-sidebar-more-menu {
        background: rgba(24, 31, 39, 0.98);
        color: #f3f4f6;
      }
    }
  `;
  const styleHost = doc.head || doc.documentElement;
  if (styleHost) styleHost.appendChild(style);
}

/**
 * Enabled tabs, ordered like the sidebar modules in settings. A tab that
 * groups several modules takes the position of its earliest enabled module.
 */
function getAvailableSidebarTabs(
  visibility: SidebarModuleVisibility = getSidebarModuleVisibility(),
  order: SidebarModuleId[] = getSidebarModuleOrder(),
): SidebarTabDefinition[] {
  const rank = (tab: SidebarTabDefinition): number =>
    Math.min(
      ...tab.modules
        .filter((id) => visibility[id])
        .map((id) => {
          const index = order.indexOf(id);
          return index < 0 ? order.length : index;
        }),
    );
  return SIDEBAR_TAB_DEFINITIONS.filter((tab) =>
    tab.modules.some((id) => visibility[id]),
  )
    .map((tab, index) => ({ tab, index, rank: rank(tab) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ tab }) => tab);
}

function getSidebarTabVisibilityKey(
  visibility: SidebarModuleVisibility,
): string {
  return JSON.stringify(visibility);
}

function getSidebarTabOrderKey(tabs: SidebarTabDefinition[]): string {
  return tabs.map((tab) => tab.id).join(",");
}

/**
 * Applies a changed module order to every rendered tab bar whose module
 * visibility is unchanged. Tab bars already in this order are left alone.
 */
function reorderRenderedSidebarTabs(): void {
  if (renderedSidebarTabs.size === 0) return;
  const visibility = getSidebarModuleVisibility();
  const visibilityKey = getSidebarTabVisibilityKey(visibility);
  const tabs = getAvailableSidebarTabs(visibility);
  const orderKey = getSidebarTabOrderKey(tabs);
  for (const [body, rendered] of renderedSidebarTabs) {
    if (!body.isConnected) {
      renderedSidebarTabs.delete(body);
      continue;
    }
    if (sidebarContexts.get(body)?.visibilityKey !== visibilityKey) continue;
    if (rendered.orderKey === orderKey) continue;
    rendered.reorder(tabs);
    rendered.orderKey = orderKey;
  }
}

/**
 * Asks Zotero to rebuild the other open sidebars (library pane and background
 * reader tabs) that were built with an older module visibility. Zotero defers
 * the render of a non-selected tab until it is shown again.
 */
function refreshStaleSidebarSections(current?: HTMLElement): void {
  if (sidebarSectionRefreshers.size === 0) return;
  const visibilityKey = getSidebarTabVisibilityKey(
    getSidebarModuleVisibility(),
  );
  for (const [body, refresh] of sidebarSectionRefreshers) {
    if (body === current || !body.isConnected) continue;
    const renderedKey = sidebarContexts.get(body)?.visibilityKey;
    if (renderedKey === undefined || renderedKey === visibilityKey) continue;
    refresh().catch((error: unknown) => {
      ztoolkit.log("[AI-Butler] 刷新其他侧边栏失败:", error);
    });
  }
}

// The library doesn't always call itemDetails.render() on tab selection.
// Retry a still-stale section after Zotero has cleared its skipRender flag.
function observeSidebarTabSelection(): void {
  if (sidebarTabObserver !== undefined) return;
  sidebarTabObserver = Zotero.Notifier.registerObserver(
    {
      notify(event, type) {
        if (event !== "select" || type !== "tab") return;
        setTimeout(() => {
          const current = getSelectedSidebarContext();
          if (!current) return;
          if (
            current.visibilityKey ===
            getSidebarTabVisibilityKey(getSidebarModuleVisibility())
          ) {
            void sidebarChats.get(current.body)?.sync();
            flushSidebarRefresh(current);
            return;
          }
          const refresh = sidebarSectionRefreshers.get(current.body);
          if (!refresh || getSidebarEditors(current.body).length) return;
          refresh().catch((error: unknown) => {
            ztoolkit.log("[AI-Butler] 切换标签后刷新侧边栏失败:", error);
          });
        }, 0);
      },
    },
    ["tab"],
    "ai-butler-sidebar",
  );
}

/**
 * Moves existing tab buttons and overflow menu items into the new order.
 * Panels stay where they are, so the active tab and any drafts survive.
 */
function reorderSidebarTabBar(
  nextTabs: SidebarTabDefinition[],
  tabs: SidebarTabDefinition[],
  nav: HTMLElement,
  tabButtons: Map<SidebarTabId, HTMLButtonElement>,
  overflowMenuItems: Map<SidebarTabId, HTMLButtonElement>,
  moreWrap: HTMLElement,
  moreMenu: HTMLElement,
): void {
  const current = new Set(tabs.map((tab) => tab.id));
  const ordered = nextTabs.filter((tab) => current.has(tab.id));
  if (ordered.length !== tabs.length) return;
  tabs.splice(0, tabs.length, ...ordered);
  for (const tab of tabs) {
    const button = tabButtons.get(tab.id);
    const menuItem = overflowMenuItems.get(tab.id);
    if (button) nav.insertBefore(button, moreWrap);
    if (menuItem) moreMenu.appendChild(menuItem);
  }
  applySidebarTabOverflow(nav, tabs, tabButtons, overflowMenuItems, moreWrap);
}

function getSidebarTabLabel(tab: SidebarTabDefinition): string {
  return getString(tab.labelKey);
}

function getSidebarItemTitle(item: Zotero.Item): string {
  const title = String((item as any).getField?.("title") || "").trim();
  return title || getString("summary-untitled-paper");
}

function applySidebarTabOverflow(
  nav: HTMLElement,
  tabs: SidebarTabDefinition[],
  tabButtons: Map<SidebarTabId, HTMLButtonElement>,
  overflowMenuItems: Map<SidebarTabId, HTMLButtonElement>,
  moreWrap: HTMLElement,
): void {
  const visibleTabs = new Set<SidebarTabId>(tabs.map((tab) => tab.id));
  const activeTab = tabs.find((tab) =>
    tabButtons.get(tab.id)?.classList.contains("is-active"),
  )?.id;

  for (const tab of tabs) {
    const button = tabButtons.get(tab.id);
    const menuItem = overflowMenuItems.get(tab.id);
    if (button) button.style.display = "inline-flex";
    if (menuItem) menuItem.style.display = "none";
  }
  moreWrap.style.display = "none";

  const fits = (): boolean => nav.scrollWidth <= nav.clientWidth + 1;
  if (fits()) return;

  moreWrap.style.display = "block";
  // Collapse from the end so the leading tabs in the user's order stay visible.
  const orderedTabs = [...tabs].reverse();

  for (const tab of orderedTabs) {
    if (fits()) break;
    if (tab.id === activeTab && visibleTabs.size > 1) continue;
    const button = tabButtons.get(tab.id);
    const menuItem = overflowMenuItems.get(tab.id);
    if (!button || !menuItem) continue;
    button.style.display = "none";
    menuItem.style.display = "flex";
    visibleTabs.delete(tab.id);
  }

  if (!fits() && activeTab) {
    for (const tab of orderedTabs) {
      if (tab.id === activeTab) continue;
      const button = tabButtons.get(tab.id);
      const menuItem = overflowMenuItems.get(tab.id);
      if (!button || button.style.display === "none") continue;
      button.style.display = "none";
      menuItem?.style.setProperty("display", "flex");
      visibleTabs.delete(tab.id);
      if (fits()) break;
    }
  }

  const hasHiddenTabs = visibleTabs.size < tabs.length;
  moreWrap.style.display = hasHiddenTabs ? "block" : "none";
}

function renderSidebarTabPanel(
  tabId: SidebarTabId,
  panel: HTMLElement,
  doc: Document,
  item: Zotero.Item,
  handleOpenAIChat: (itemId: number) => Promise<void>,
  owner: HTMLElement,
  threadId?: string | null,
): void {
  switch (tabId) {
    case "summary":
      renderNoteSection(panel, doc, item, "summary", { mode: "page" });
      break;
    case "chat":
      if (isSidebarModuleEnabled("actionButtons")) {
        renderFullChatEntry(panel, doc, item, handleOpenAIChat);
      }
      if (isSidebarModuleEnabled("quickChat")) {
        renderChatArea(panel, doc, item, true, {
          mode: "page",
          owner,
          threadId,
        });
      }
      break;
    case "deepRead":
      renderNoteSection(panel, doc, item, "deepRead", { mode: "page" });
      break;
    case "mindmap":
      renderMindmapSection(panel, doc, item, { mode: "page" });
      break;
    case "quickRead":
      if (isSidebarModuleEnabled("table")) {
        const syncTableControls = renderTableSection(panel, doc, item);
        const context = sidebarContexts.get(owner);
        if (context) context.syncTableControls = syncTableControls;
      }
      if (isSidebarModuleEnabled("imageSummary")) {
        renderImageSummarySection(panel, doc, item);
      }
      if (!panel.childElementCount) {
        const hint = doc.createElement("div");
        hint.className = "ai-butler-sidebar-empty";
        hint.textContent = getString("itempane-no-enabled-tabs");
        panel.appendChild(hint);
      }
      break;
  }
}

function renderFullChatEntry(
  body: HTMLElement,
  doc: Document,
  item: Zotero.Item,
  handleOpenAIChat: (itemId: number) => Promise<void>,
): void {
  const entry = doc.createElement("div");
  entry.className = "ai-butler-sidebar-chat-entry";

  const meta = doc.createElement("div");
  meta.className = "ai-butler-sidebar-chat-entry-title";
  const metaText = doc.createElement("span");
  metaText.textContent = getString("itempane-ai-open-chat-tooltip");
  meta.appendChild(metaText);

  const fullChatBtn = createButton(
    doc,
    getString("itempane-ai-open-chat"),
    true,
  );
  fullChatBtn.style.flex = "0 0 auto";
  fullChatBtn.addEventListener("click", async () => {
    try {
      await handleOpenAIChat(item.id);
    } catch (error: any) {
      ztoolkit.log("[AI-Butler] 完整追问按钮点击失败:", error);
    }
  });

  entry.appendChild(meta);
  entry.appendChild(fullChatBtn);
  body.appendChild(entry);
}

/**
 * 创建通用按钮
 */
function createButton(
  doc: Document,
  text: string,
  isPrimary: boolean,
): HTMLButtonElement {
  const btn = doc.createElement("button");
  const label = doc.createElement("span");
  label.textContent = text;
  label.style.cssText = `
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
    line-height: 1.2;
    text-align: center;
    overflow-wrap: anywhere;
  `;
  btn.appendChild(label);
  btn.style.cssText = `
    flex: 1 1 0;
    min-width: 0;
    max-width: 100%;
    padding: 8px 12px;
    border: ${isPrimary ? "none" : "1px solid #59c0bc"};
    border-radius: 4px;
    background: ${isPrimary ? "#59c0bc" : "transparent"};
    color: ${isPrimary ? "white" : "#59c0bc"};
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    transition: all 0.15s ease;
    display: flex;
    align-items: center;
    align-content: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    line-height: 1.2;
    text-align: center;
    white-space: normal;
    overflow-wrap: anywhere;
  `;
  btn.addEventListener("mouseenter", () => {
    if (isPrimary) {
      btn.style.background = "#4db6ac";
    } else {
      btn.style.background = "rgba(89, 192, 188, 0.1)";
    }
  });
  btn.addEventListener("mouseleave", () => {
    btn.style.background = isPrimary ? "#59c0bc" : "transparent";
  });
  return btn;
}

function createContextInfoIcon(doc: Document, tooltip: string): HTMLElement {
  const icon = doc.createElement("span");
  icon.textContent = "i";
  icon.title = tooltip;
  icon.setAttribute("aria-label", tooltip);
  icon.style.cssText = `
    width: 17px;
    height: 17px;
    border: 1px solid currentColor;
    border-radius: 50%;
    color: inherit;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
    cursor: help;
    flex: 0 0 auto;
    align-self: center;
    opacity: 0.85;
  `;
  return icon;
}

function appendContextInfoIconToButton(
  doc: Document,
  button: HTMLButtonElement,
  tooltip: string,
): void {
  button.style.minWidth = "0";
  button.appendChild(createContextInfoIcon(doc, tooltip));
}

/**
 * 渲染操作按钮区域
 */
function renderActionButtons(
  body: HTMLElement,
  doc: Document,
  item: Zotero.Item,
  handleOpenAIChat: (itemId: number) => Promise<void>,
): void {
  const btnContainer = doc.createElement("div");
  btnContainer.style.cssText = `
    display: flex;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    gap: 8px;
    margin-bottom: 10px;
    box-sizing: border-box;
  `;

  // 完整追问按钮
  const fullChatBtn = createButton(
    doc,
    getString("itempane-ai-open-chat"),
    true,
  );
  appendContextInfoIconToButton(
    doc,
    fullChatBtn,
    getString("itempane-ai-open-chat-tooltip"),
  );
  fullChatBtn.addEventListener("click", async () => {
    try {
      await handleOpenAIChat(item.id);
    } catch (error: any) {
      ztoolkit.log("[AI-Butler] 完整追问按钮点击失败:", error);
    }
  });

  // 快速追问按钮
  const quickChatBtn = createButton(
    doc,
    getString("itempane-ai-temp-chat"),
    false,
  );
  appendContextInfoIconToButton(
    doc,
    quickChatBtn,
    getString("itempane-ai-temp-chat-tooltip"),
  );
  quickChatBtn.id = "ai-butler-quick-chat-btn";
  quickChatBtn.addEventListener("click", () => {
    const ToggleEvent = doc.defaultView?.CustomEvent || CustomEvent;
    body.dispatchEvent(
      new ToggleEvent("ai-butler-toggle-inline-chat", {
        detail: { button: quickChatBtn },
      }),
    );
  });

  // 刷新按钮
  const refreshBtn = doc.createElement("button");
  refreshBtn.id = "ai-butler-refresh-btn";
  refreshBtn.title = getString("itempane-refresh-tooltip");
  refreshBtn.textContent = "🔄";
  refreshBtn.style.cssText = `
    padding: 8px 12px;
    border: 1px solid #59c0bc;
    border-radius: 4px;
    background: transparent;
    color: #59c0bc;
    cursor: pointer;
    font-size: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all 0.15s ease;
    flex-shrink: 0;
    min-width: 0;
  `;
  refreshBtn.addEventListener("mouseenter", () => {
    refreshBtn.style.background = "rgba(89, 192, 188, 0.1)";
  });
  refreshBtn.addEventListener("mouseleave", () => {
    refreshBtn.style.background = "transparent";
  });
  refreshBtn.addEventListener("click", async () => {
    refreshBtn.textContent = "⏳";
    refreshBtn.style.pointerEvents = "none";
    try {
      await refreshCurrentItemPaneSection({ force: true });
    } catch (err: any) {
      ztoolkit.log("[AI-Butler] 重新渲染侧边栏失败:", err);
    } finally {
      refreshBtn.textContent = "🔄";
      refreshBtn.style.pointerEvents = "auto";
    }
  });

  btnContainer.appendChild(fullChatBtn);
  if (isSidebarModuleEnabled("quickChat")) {
    btnContainer.appendChild(quickChatBtn);
  }
  btnContainer.appendChild(refreshBtn);
  body.appendChild(btnContainer);
}

type SidebarNoteRenderOptions = {
  mode?: "card" | "page";
};

/**
 * 渲染 AI 笔记区域
 */
function renderNoteSection(
  body: HTMLElement,
  doc: Document,
  item: Zotero.Item,
  noteKind: AiNoteKind = "summary",
  options: SidebarNoteRenderOptions = {},
): void {
  const isPageMode = options.mode === "page";
  const noteSection = doc.createElement("div");
  noteSection.className = isPageMode
    ? "ai-butler-note-section ai-butler-note-page"
    : "ai-butler-note-section";
  noteSection.style.cssText = isPageMode
    ? `
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `
    : `
    margin-bottom: 12px;
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    overflow: visible;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `;

  // 笔记标题栏（可折叠）- 使用继承颜色以支持暗色模式
  const noteHeader = doc.createElement("div");
  noteHeader.className = "ai-butler-note-header";
  noteHeader.style.cssText = isPageMode
    ? `
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    padding: 8px 10px;
    background: rgba(128, 128, 128, 0.035);
    cursor: default;
    user-select: none;
    border-bottom: 1px solid rgba(128, 128, 128, 0.14);
    width: 100%;
    max-width: 100%;
    flex: 0 0 auto;
    box-sizing: border-box;
    overflow: visible;
  `
    : `
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
    padding: 8px 10px;
    background: rgba(128, 128, 128, 0.1);
    cursor: pointer;
    user-select: none;
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    overflow: visible;
  `;

  const noteTitle = doc.createElement("span");
  noteTitle.style.cssText = `
    flex: 1 1 auto;
    font-weight: 500;
    font-size: 12px;
    color: inherit;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow-wrap: anywhere;
  `;
  const noteLabel = getSidebarNoteKindLabel(noteKind);
  noteTitle.innerHTML = isPageMode
    ? `<span>${noteLabel}</span>`
    : `📄 <span>${noteLabel}</span>`;

  const headerTopRow = doc.createElement("div");
  headerTopRow.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    width: 100%;
    min-width: 0;
  `;

  const metadataPicker = doc.createElement("span");
  metadataPicker.id = getSidebarNoteElementId(
    "ai-butler-note-metadata-picker",
    noteKind,
  );
  metadataPicker.style.cssText = `
    display: none;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  `;
  metadataPicker.addEventListener("click", (e: Event) => e.stopPropagation());

  const metadataSelector = doc.createElement("select");
  metadataSelector.id = getSidebarNoteElementId(
    "ai-butler-note-metadata-selector",
    noteKind,
  );
  metadataSelector.style.display = "none";

  const metadataButton = doc.createElement("button");
  metadataButton.id = getSidebarNoteElementId(
    "ai-butler-note-metadata-button",
    noteKind,
  );
  metadataButton.type = "button";
  metadataButton.style.cssText = `
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 22px;
    max-width: 92px;
    padding: 0 8px;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 999px;
    background: rgba(128, 128, 128, 0.08);
    color: inherit;
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    overflow: hidden;
    white-space: nowrap;
  `;

  const metadataMenu = doc.createElement("div");
  metadataMenu.id = getSidebarNoteElementId(
    "ai-butler-note-metadata-menu",
    noteKind,
  );
  metadataMenu.style.cssText = `
    display: none;
    margin: 6px 8px 8px;
    min-height: 52px;
    max-height: min(280px, 42vh);
    overflow-y: auto;
    overflow-x: hidden;
    padding: 8px;
    border: 1px solid rgba(89, 192, 188, 0.22);
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.96);
    color: inherit;
    box-shadow: 0 8px 22px rgba(15, 23, 42, 0.1);
    flex: 0 0 auto;
    z-index: 4;
  `;

  metadataButton.addEventListener("click", (e: Event) => {
    e.stopPropagation();
    if (metadataButton.disabled) return;
    metadataMenu.style.display =
      metadataMenu.style.display === "none" ? "block" : "none";
  });

  metadataPicker.appendChild(metadataSelector);
  metadataPicker.appendChild(metadataButton);
  noteTitle.appendChild(metadataPicker);

  const mainControls = doc.createElement("div");
  mainControls.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex: 0 1 auto;
    gap: 4px;
    margin-left: auto;
    margin-right: 8px;
    min-width: 0;
  `;
  mainControls.addEventListener("click", (e: Event) => e.stopPropagation());

  const personalizationRow = doc.createElement("div");
  personalizationRow.style.cssText = `
    display: none;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    width: 100%;
    min-width: 0;
    padding-top: 2px;
  `;
  personalizationRow.addEventListener("click", (e: Event) =>
    e.stopPropagation(),
  );

  // 从设置加载字体大小，默认12px
  let currentFontSize = parseInt(
    (getPref("sidebarNoteFontSize" as any) as string) || "12",
    10,
  );
  if (isNaN(currentFontSize) || currentFontSize < 10 || currentFontSize > 20) {
    currentFontSize = 12;
  }

  const fontSizeLabel = doc.createElement("span");
  fontSizeLabel.textContent = `${currentFontSize}px`;
  fontSizeLabel.style.cssText = `
    font-size: 10px;
    color: inherit;
    opacity: 0.7;
    min-width: 28px;
    text-align: center;
  `;

  // 高度控制
  const DEFAULT_NOTE_HEIGHT = 200;
  const noteHeightPrefKey = getSidebarNoteHeightPrefKey(noteKind);
  const noteCollapsedPrefKey = getSidebarNoteCollapsedPrefKey(noteKind);
  let savedNoteHeight = parseInt(
    (getPref(noteHeightPrefKey as any) as string) ||
      (noteKind === "summary"
        ? ""
        : (getPref("sidebarNoteHeight" as any) as string) || "") ||
      String(DEFAULT_NOTE_HEIGHT),
    10,
  );
  if (isNaN(savedNoteHeight) || savedNoteHeight < 50) {
    savedNoteHeight = DEFAULT_NOTE_HEIGHT;
  }

  // 笔记内容区域
  const noteContentWrapper = doc.createElement("div");
  noteContentWrapper.className = "ai-butler-note-content-wrapper";
  noteContentWrapper.style.cssText = isPageMode
    ? `
    position: relative;
    flex: 1 1 auto;
    height: auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `
    : `
    position: relative;
    height: ${savedNoteHeight}px;
    min-height: 50px;
    overflow-y: auto;
    overflow-x: hidden;
    transition: height 0.2s ease;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `;

  const noteContent = doc.createElement("div");
  noteContent.className = "ai-butler-note-content markdown-body";
  noteContent.id = getSidebarNoteElementId("ai-butler-note-content", noteKind);
  noteContent.dataset.aiNoteKind = noteKind;
  noteContent.style.cssText = `
    padding: ${isPageMode ? "14px 12px 28px" : "10px"};
    padding-bottom: ${isPageMode ? "28px" : "20px"};
    font-size: ${currentFontSize}px;
    line-height: 1.6;
    overflow-wrap: anywhere;
    word-wrap: break-word;
    word-break: break-word;
    overflow-x: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    user-select: text;
    cursor: text;
  `;

  const createFontBtn = (text: string, delta: number) => {
    const btn = doc.createElement("button");
    btn.textContent = text;
    btn.style.cssText = `
      width: 20px;
      height: 20px;
      border: 1px solid currentColor;
      border-radius: 3px;
      background: transparent;
      cursor: pointer;
      font-size: 12px;
      line-height: 1;
      color: inherit;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0.7;
    `;
    btn.addEventListener("mouseenter", () => {
      btn.style.opacity = "1";
      btn.style.background = "rgba(128, 128, 128, 0.2)";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.opacity = "0.7";
      btn.style.background = "transparent";
    });
    btn.addEventListener("click", () => {
      currentFontSize = Math.max(10, Math.min(20, currentFontSize + delta));
      fontSizeLabel.textContent = `${currentFontSize}px`;
      noteContent.style.fontSize = `${currentFontSize}px`;
      setPref("sidebarNoteFontSize" as any, String(currentFontSize) as any);
    });
    return btn;
  };

  personalizationRow.appendChild(createFontBtn("?", -1));
  personalizationRow.appendChild(fontSizeLabel);
  personalizationRow.appendChild(createFontBtn("+", 1));

  // 主题选择器
  const themeSelect = doc.createElement("select");
  themeSelect.style.cssText = `
    margin-left: 8px;
    padding: 2px 4px;
    font-size: 10px;
    border: 1px solid currentColor;
    border-radius: 3px;
    background: inherit;
    cursor: pointer;
    color: inherit;
    opacity: 0.8;
  `;
  themeSelect.addEventListener("click", (e: Event) => e.stopPropagation());

  // 添加内置主题选项
  const themes = [
    { id: "github", name: "GitHub" },
    { id: "redstriking", name: getString("theme-redstriking-name") },
  ];
  const currentTheme = (
    (getPref("markdownTheme" as any) as string) || "github"
  ).toString();
  themes.forEach((t) => {
    const opt = doc.createElement("option");
    opt.value = t.id;
    opt.textContent = t.name;
    if (t.id === currentTheme) opt.selected = true;
    themeSelect.appendChild(opt);
  });

  themeSelect.addEventListener("change", async () => {
    const newTheme = themeSelect.value;
    setPref("markdownTheme" as any, newTheme as any);
    const { themeManager } = await import("./themeManager");
    themeManager.setCurrentTheme(newTheme);
    themeManager.clearCache();
    const themeCss = await themeManager.loadThemeCss();
    const katexCss = await themeManager.loadKatexCss();
    const adaptedCss = themeManager.adaptCssForSidebar(themeCss);
    const styleEl = doc.getElementById(
      "ai-butler-note-theme",
    ) as HTMLStyleElement;
    if (styleEl) {
      styleEl.textContent =
        katexCss + "\n" + adaptedCss + "\n" + SIDEBAR_NOTE_OVERFLOW_GUARD_CSS;
    }
  });
  personalizationRow.appendChild(themeSelect);

  // 恢复默认高度按钮
  const resetHeightBtn = doc.createElement("button");
  resetHeightBtn.textContent = "?";
  resetHeightBtn.title = getString("itempane-note-reset-height");
  resetHeightBtn.style.cssText = `
    width: 20px;
    height: 20px;
    border: 1px solid #ddd;
    border-radius: 3px;
    background: white;
    cursor: pointer;
    font-size: 12px;
    color: #666;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-left: 8px;
  `;
  resetHeightBtn.addEventListener("click", (e: Event) => {
    e.stopPropagation();
    savedNoteHeight = DEFAULT_NOTE_HEIGHT;
    noteContentWrapper.style.height = `${DEFAULT_NOTE_HEIGHT}px`;
    setPref(noteHeightPrefKey as any, String(DEFAULT_NOTE_HEIGHT) as any);
  });
  resetHeightBtn.addEventListener("mouseenter", () => {
    resetHeightBtn.style.background = "#f0f0f0";
  });
  resetHeightBtn.addEventListener("mouseleave", () => {
    resetHeightBtn.style.background = "white";
  });
  personalizationRow.appendChild(resetHeightBtn);

  const createNoteActionBtn = (text: string, title: string, minWidth = 20) => {
    const btn = doc.createElement("button");
    btn.textContent = text;
    btn.title = title;
    btn.style.cssText = `
      min-width: ${minWidth}px;
      height: 20px;
      padding: 0 6px;
      border: 1px solid currentColor;
      border-radius: 3px;
      background: transparent;
      cursor: pointer;
      font-size: 12px;
      line-height: 1;
      color: inherit;
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      opacity: 0.75;
    `;
    btn.addEventListener("click", (e: Event) => e.stopPropagation());
    btn.addEventListener("mouseenter", () => {
      if (btn.disabled) return;
      btn.style.opacity = "1";
      btn.style.background = "rgba(128, 128, 128, 0.2)";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.opacity = btn.disabled ? "0.45" : "0.75";
      btn.style.background = "transparent";
    });
    return btn;
  };

  const editBtn = createNoteActionBtn(
    "✏️",
    noteKind === "summary"
      ? getString("itempane-note-edit-summary")
      : getString("itempane-note-edit-deep-read"),
  );
  editBtn.id = getSidebarNoteElementId("ai-butler-edit-note-btn", noteKind);
  editBtn.addEventListener("click", async (e: Event) => {
    e.stopPropagation();
    await startSidebarNoteEdit(doc, item, noteContent);
  });
  mainControls.appendChild(editBtn);

  const deleteBlockBtn = createNoteActionBtn(
    "🗑️",
    getString("itempane-note-delete-current-model-summary"),
  );
  deleteBlockBtn.id = getSidebarNoteElementId(
    "ai-butler-delete-note-block-btn",
    noteKind,
  );
  deleteBlockBtn.addEventListener("click", async (e: Event) => {
    e.stopPropagation();
    await deleteSidebarSummaryBlock(doc, item, noteContent);
  });
  metadataPicker.appendChild(deleteBlockBtn);

  const saveBtn = createNoteActionBtn(
    getString("itempane-note-save-button"),
    noteKind === "summary"
      ? getString("itempane-note-save-summary-tooltip")
      : getString("itempane-note-save-deep-read-tooltip"),
    42,
  );
  saveBtn.id = getSidebarNoteElementId("ai-butler-save-note-btn", noteKind);
  saveBtn.style.display = "none";
  saveBtn.addEventListener("click", async (e: Event) => {
    e.stopPropagation();
    await saveSidebarNoteEdit(doc, item, noteContent);
  });
  mainControls.appendChild(saveBtn);

  const cancelBtn = createNoteActionBtn(
    getString("itempane-note-cancel-button"),
    getString("itempane-note-cancel-tooltip"),
    42,
  );
  cancelBtn.id = getSidebarNoteElementId("ai-butler-cancel-note-btn", noteKind);
  cancelBtn.style.display = "none";
  cancelBtn.addEventListener("click", (e: Event) => {
    e.stopPropagation();
    cancelSidebarNoteEdit(doc, item, noteContent);
  });
  mainControls.appendChild(cancelBtn);

  const editStatus = doc.createElement("span");
  editStatus.id = getSidebarNoteElementId(
    "ai-butler-note-edit-status",
    noteKind,
  );
  editStatus.style.cssText = `
    flex: 1 1 72px;
    font-size: 10px;
    min-width: 0;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    opacity: 0.85;
  `;
  mainControls.appendChild(editStatus);

  const personalizeBtn = doc.createElement("button");
  personalizeBtn.textContent = "🎛️";
  personalizeBtn.title = getString("itempane-note-personalize");
  personalizeBtn.type = "button";
  personalizeBtn.setAttribute(
    "aria-label",
    getString("itempane-note-personalize"),
  );
  personalizeBtn.style.cssText = `
    width: 20px;
    height: 20px;
    border: 1px solid currentColor;
    border-radius: 3px;
    background: transparent;
    cursor: pointer;
    font-size: 12px;
    color: inherit;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-left: 4px;
    opacity: 0.7;
  `;
  let isPersonalizationOpen = false;
  personalizeBtn.addEventListener("click", (e: Event) => {
    e.stopPropagation();
    isPersonalizationOpen = !isPersonalizationOpen;
    personalizationRow.style.display = isPersonalizationOpen ? "flex" : "none";
    personalizeBtn.style.background = isPersonalizationOpen
      ? "rgba(128, 128, 128, 0.2)"
      : "transparent";
    personalizeBtn.style.opacity = isPersonalizationOpen ? "1" : "0.7";
  });
  personalizeBtn.addEventListener("mouseenter", () => {
    personalizeBtn.style.opacity = "1";
    personalizeBtn.style.background = "rgba(128, 128, 128, 0.2)";
  });
  personalizeBtn.addEventListener("mouseleave", () => {
    personalizeBtn.style.opacity = isPersonalizationOpen ? "1" : "0.7";
    personalizeBtn.style.background = isPersonalizationOpen
      ? "rgba(128, 128, 128, 0.2)"
      : "transparent";
  });
  mainControls.appendChild(personalizeBtn);

  // 复制 Markdown 按钮
  const copyBtn = doc.createElement("button");
  copyBtn.textContent = "📋";
  copyBtn.title = getString("itempane-copy-markdown");
  copyBtn.id = getSidebarNoteElementId("ai-butler-copy-note-btn", noteKind);
  copyBtn.style.cssText = `
    width: 20px;
    height: 20px;
    border: 1px solid currentColor;
    border-radius: 3px;
    background: transparent;
    cursor: pointer;
    font-size: 12px;
    color: inherit;
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0.7;
  `;
  copyBtn.addEventListener("click", async (e: Event) => {
    e.stopPropagation();
    try {
      // 获取当前笔记的 Markdown 内容
      const markdownContent = await getNoteMarkdownContent(
        item,
        noteContent,
        noteKind,
      );
      if (!markdownContent) {
        copyBtn.textContent = "❌";
        setTimeout(() => {
          copyBtn.textContent = "📋";
        }, 1500);
        return;
      }
      // 复制到剪贴板
      await copyToClipboard(doc, markdownContent);
      // 显示成功反馈
      copyBtn.textContent = "✅";
      copyBtn.style.color = "#4caf50";
      setTimeout(() => {
        copyBtn.textContent = "📋";
        copyBtn.style.color = "inherit";
      }, 1500);
    } catch (err) {
      ztoolkit.log("[AI-Butler] 复制笔记失败:", err);
      copyBtn.textContent = "❌";
      setTimeout(() => {
        copyBtn.textContent = "📋";
      }, 1500);
    }
  });
  copyBtn.addEventListener("mouseenter", () => {
    copyBtn.style.opacity = "1";
    copyBtn.style.background = "rgba(128, 128, 128, 0.2)";
  });
  copyBtn.addEventListener("mouseleave", () => {
    copyBtn.style.opacity = "0.7";
    copyBtn.style.background = "transparent";
  });
  personalizationRow.appendChild(copyBtn);

  const toggleIcon = doc.createElement("span");
  toggleIcon.textContent = "▼";
  toggleIcon.style.cssText = `
    font-size: 10px;
    color: inherit;
    opacity: 0.6;
    transition: transform 0.2s ease;
  `;

  headerTopRow.appendChild(noteTitle);
  headerTopRow.appendChild(mainControls);
  if (!isPageMode) {
    headerTopRow.appendChild(toggleIcon);
  }
  noteHeader.appendChild(headerTopRow);
  noteHeader.appendChild(personalizationRow);

  noteContentWrapper.appendChild(noteContent);

  // 拖拽调整高度的手柄
  const resizeHandle = createResizeHandle(
    doc,
    noteContentWrapper,
    noteHeightPrefKey,
  );

  if (isPageMode) {
    resizeHandle.style.display = "none";
  } else {
    // 折叠/展开功能 - 从首选项读取初始状态
    let isCollapsed = getPref(noteCollapsedPrefKey as any) === true;

    // 根据初始状态设置UI
    if (isCollapsed) {
      noteContentWrapper.style.height = "0px";
      noteContentWrapper.style.overflow = "hidden";
      resizeHandle.style.display = "none";
      toggleIcon.style.transform = "rotate(-90deg)";
    }

    noteHeader.addEventListener("click", () => {
      if (sidebarNoteEdits.has(noteContent)) {
        setSidebarNoteEditStatus(
          noteContent,
          getString("itempane-note-editing-save-or-cancel"),
          undefined,
          noteKind,
        );
        return;
      }
      isCollapsed = !isCollapsed;
      // 保存折叠状态到首选项
      setPref(noteCollapsedPrefKey as any, isCollapsed as any);
      if (isCollapsed) {
        noteContentWrapper.style.height = "0px";
        noteContentWrapper.style.overflow = "hidden";
        resizeHandle.style.display = "none";
        toggleIcon.style.transform = "rotate(-90deg)";
      } else {
        const restoreHeight = parseInt(
          (getPref(noteHeightPrefKey as any) as string) ||
            String(DEFAULT_NOTE_HEIGHT),
          10,
        );
        noteContentWrapper.style.height = `${restoreHeight}px`;
        noteContentWrapper.style.overflowY = "auto";
        resizeHandle.style.display = "flex";
        toggleIcon.style.transform = "rotate(0deg)";
      }
    });
  }

  noteSection.appendChild(noteHeader);
  noteSection.appendChild(metadataMenu);
  noteSection.appendChild(noteContentWrapper);
  if (!isPageMode) {
    noteSection.appendChild(resizeHandle);
  }
  body.appendChild(noteSection);

  updateSidebarNoteEditControls(
    noteContent,
    "missing",
    "",
    undefined,
    noteKind,
  );

  // 异步加载笔记内容
  loadNoteContent(doc, item, noteContent, noteKind);
}

/**
 * 加载文献表格内容
 */
async function loadTableContent(
  item: Zotero.Item,
  container: HTMLElement,
): Promise<void> {
  try {
    const { LiteratureReviewService } =
      await import("./literatureReviewService");
    const tableContent = await LiteratureReviewService.findTableNote(item);

    if (tableContent) {
      // 将 Markdown 表格简单渲染为 HTML
      const { marked } = await import("marked");
      marked.setOptions({ gfm: true, breaks: true });
      const html = marked.parse(tableContent) as string;
      container.innerHTML = html;
      // 适配表格样式
      const tables = container.querySelectorAll("table");
      tables.forEach((table: Element) => {
        (table as HTMLElement).style.cssText = `
          width: 100%;
          border-collapse: collapse;
          font-size: 12px;
          margin: 4px 0;
        `;
        table.querySelectorAll("th, td").forEach((cell: Element) => {
          (cell as HTMLElement).style.cssText = `
            border: 1px solid rgba(128, 128, 128, 0.3);
            padding: 4px 8px;
            text-align: left;
          `;
        });
        table.querySelectorAll("th").forEach((th: Element) => {
          (th as HTMLElement).style.fontWeight = "600";
          (th as HTMLElement).style.background = "rgba(128, 128, 128, 0.1)";
        });
      });
    } else {
      container.innerHTML = `<div style="color: #9e9e9e; font-size: 12px; text-align: center; padding: 12px;">${getString("itempane-table-empty")}</div>`;
    }
  } catch (error) {
    ztoolkit.log("[AI-Butler] 加载表格内容失败:", error);
    container.innerHTML = `<div style="color: #9e9e9e; font-size: 12px; text-align: center; padding: 12px;">${getString("itempane-load-failed", { args: { error: escapeHtmlForChat(error instanceof Error ? error.message : String(error)) } })}</div>`;
  }
}

/**
 * 渲染文献表格区域
 */
function renderTableSection(
  body: HTMLElement,
  doc: Document,
  item: Zotero.Item,
): () => void {
  const tableSection = doc.createElement("div");
  tableSection.className = "ai-butler-table-section";
  tableSection.style.cssText = `
    margin-bottom: 12px;
    margin-top: 12px;
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    overflow: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `;

  // 标题栏（可折叠）
  const tableHeader = doc.createElement("div");
  tableHeader.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    background: rgba(76, 175, 80, 0.1);
    cursor: pointer;
    user-select: none;
    border-bottom: 1px solid rgba(76, 175, 80, 0.2);
  `;

  const tableTitle = doc.createElement("span");
  tableTitle.style.cssText = `
    font-weight: 500;
    font-size: 12px;
    color: inherit;
    display: flex;
    align-items: center;
    gap: 6px;
  `;
  tableTitle.innerHTML = `📊 <span>${getString("itempane-table-title")}</span>`;

  // 异步加载综述状态徽章
  void (async () => {
    const itemTags: Array<{ tag: string }> = (item as any).getTags?.() || [];
    const isReviewed = itemTags.some(
      (t: { tag: string }) => t.tag === "AI-Reviewed",
    );

    let hasTable = false;
    const subNoteIDs: number[] = (item as any).getNotes?.() || [];
    for (const nid of subNoteIDs) {
      try {
        const n = await Zotero.Items.getAsync(nid);
        if (!n) continue;
        const nTags: Array<{ tag: string }> = (n as any).getTags?.() || [];
        if (nTags.some((t: { tag: string }) => t.tag === "AI-Table")) {
          hasTable = true;
          break;
        }
      } catch {
        // skip
      }
    }

    let badges = "";
    if (hasTable) {
      badges += `<span style="margin-left:6px;padding:1px 5px;border-radius:3px;font-size:9px;background:rgba(76,175,80,0.15);color:#4caf50;">${getString("itempane-table-badge-filled")}</span>`;
    }
    if (isReviewed) {
      badges += `<span style="margin-left:4px;padding:1px 5px;border-radius:3px;font-size:9px;background:rgba(99,102,241,0.15);color:#6366f1;">${getString("itempane-table-badge-reviewed")}</span>`;
    }
    if (badges) {
      const titleSpan = tableTitle.querySelector("span");
      if (titleSpan) {
        titleSpan.innerHTML = `${getString("itempane-table-title")}${badges}`;
      }
    }
  })();

  // 操作按钮容器
  const tableBtnContainer = doc.createElement("div");
  tableBtnContainer.style.cssText = `
    display: flex;
    align-items: center;
    gap: 6px;
  `;
  tableBtnContainer.addEventListener("click", (e: Event) =>
    e.stopPropagation(),
  );

  // 重新填表按钮
  const refillBtn = doc.createElement("button");
  refillBtn.textContent = getString("itempane-regenerate");
  refillBtn.style.cssText = `
    padding: 2px 8px;
    border: 1px solid currentColor;
    border-radius: 3px;
    background: transparent;
    font-size: 11px;
    color: inherit;
    display: flex;
    align-items: center;
    justify-content: center;
    white-space: nowrap;
  `;
  refillBtn.addEventListener("mouseenter", () => {
    if (refillBtn.disabled) return;
    refillBtn.style.opacity = "1";
    refillBtn.style.background = "rgba(128, 128, 128, 0.2)";
  });
  refillBtn.addEventListener("mouseleave", () => {
    if (refillBtn.disabled) return;
    refillBtn.style.opacity = "0.7";
    refillBtn.style.background = "transparent";
  });
  refillBtn.addEventListener("click", async () => {
    if (!isTableFeatureEnabled()) return;
    refillBtn.textContent = getString("itempane-generating");
    refillBtn.style.pointerEvents = "none";
    try {
      const { LiteratureReviewService } =
        await import("./literatureReviewService");
      const { getConfiguredTableTemplate, getConfiguredTableFillPrompt } =
        await import("../utils/prompts");

      const tableTemplate = getConfiguredTableTemplate(
        getPref("tableTemplate" as any) as string,
      );
      const fillPrompt = getConfiguredTableFillPrompt(
        getPref("tableFillPrompt" as any) as string,
      );

      // 生成期间保留旧表，并在事务内校验是否已被其他窗口修改。
      const originalTable = await LiteratureReviewService.findTableNote(item);
      let saved = false;
      const attachmentIDs = (item as any).getAttachments?.() || [];
      for (const attId of attachmentIDs) {
        const att = await Zotero.Items.getAsync(attId);
        if (att && (att as any).isPDFAttachment?.()) {
          const table = await LiteratureReviewService.fillTableForSinglePDF(
            item,
            att,
            tableTemplate,
            fillPrompt,
          );
          await LiteratureReviewService.saveTableNote(
            item,
            table,
            true,
            undefined,
            originalTable ?? "",
          );
          saved = true;
          break;
        }
      }

      if (!saved) throw new Error(getString("task-error-no-pdf-short"));

      // 同一文档的资料库和阅读器都有表格，不能按全局 ID 定位。
      scheduleSidebarRefresh("table", item.id, tableContentEl);
      if (tableContentEl.isConnected) {
        await loadTableContent(item, tableContentEl);
      }
    } catch (err) {
      ztoolkit.log("[AI-Butler] 重新填表失败:", err);
      new ztoolkit.ProgressWindow(getString("itempane-regenerate"))
        .createLine({
          text: getString("table-fill-failed", {
            args: { error: err instanceof Error ? err.message : String(err) },
          }),
          type: "fail",
        })
        .show();
    } finally {
      refillBtn.textContent = getString("itempane-regenerate");
      refillBtn.style.pointerEvents = "auto";
    }
  });
  tableBtnContainer.appendChild(refillBtn);

  const tableToggleIcon = doc.createElement("span");
  tableToggleIcon.textContent = "▼";
  tableToggleIcon.style.cssText = `
    font-size: 10px;
    color: inherit;
    opacity: 0.6;
    transition: transform 0.2s ease;
  `;

  tableHeader.appendChild(tableTitle);
  tableHeader.appendChild(tableBtnContainer);
  tableHeader.appendChild(tableToggleIcon);

  // 内容区域
  const DEFAULT_TABLE_HEIGHT = 150;
  let savedTableHeight = parseInt(
    (getPref("sidebarTableHeight" as any) as string) ||
      String(DEFAULT_TABLE_HEIGHT),
    10,
  );
  if (isNaN(savedTableHeight) || savedTableHeight < 50) {
    savedTableHeight = DEFAULT_TABLE_HEIGHT;
  }

  const tableContentWrapper = doc.createElement("div");
  tableContentWrapper.style.cssText = `
    position: relative;
    height: ${savedTableHeight}px;
    min-height: 50px;
    overflow-y: auto;
    overflow-x: hidden;
    transition: height 0.2s ease;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `;

  const tableContentEl = doc.createElement("div");
  tableContentEl.id = "ai-butler-table-content";
  tableContentEl.style.cssText = `
    padding: 10px;
    font-size: 12px;
    line-height: 1.5;
    overflow-wrap: break-word;
    overflow-x: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    user-select: text;
    cursor: text;
  `;

  tableContentWrapper.appendChild(tableContentEl);

  // 拖拽调整高度的手柄
  const tableResizeHandle = createResizeHandle(
    doc,
    tableContentWrapper,
    "sidebarTableHeight",
  );

  // 折叠/展开
  let isCollapsed = getPref("sidebarTableCollapsed" as any) === true;
  if (isCollapsed) {
    tableContentWrapper.style.height = "0px";
    tableContentWrapper.style.overflow = "hidden";
    tableResizeHandle.style.display = "none";
    tableToggleIcon.style.transform = "rotate(-90deg)";
  }

  tableHeader.addEventListener("click", () => {
    isCollapsed = !isCollapsed;
    setPref("sidebarTableCollapsed" as any, isCollapsed as any);
    if (isCollapsed) {
      tableContentWrapper.style.height = "0px";
      tableContentWrapper.style.overflow = "hidden";
      tableResizeHandle.style.display = "none";
      tableToggleIcon.style.transform = "rotate(-90deg)";
    } else {
      const restoreHeight = parseInt(
        (getPref("sidebarTableHeight" as any) as string) ||
          String(DEFAULT_TABLE_HEIGHT),
        10,
      );
      tableContentWrapper.style.height = `${restoreHeight}px`;
      tableContentWrapper.style.overflowY = "auto";
      tableResizeHandle.style.display = "flex";
      tableToggleIcon.style.transform = "rotate(0deg)";
    }
  });

  const hint = doc.createElement("div");
  hint.style.cssText = "padding: 8px 10px; font-size: 12px; opacity: 0.7;";
  const syncTableControls = () => {
    const enabled = isTableFeatureEnabled();
    if (refillBtn.disabled === !enabled && hint.hidden === enabled) return;
    refillBtn.disabled = !enabled;
    refillBtn.title = getString(
      enabled
        ? "itempane-regenerate-table"
        : "itempane-table-generation-disabled",
    );
    refillBtn.style.cursor = enabled ? "pointer" : "not-allowed";
    refillBtn.style.opacity = enabled ? "0.7" : "0.4";
    refillBtn.style.background = "transparent";
    hint.hidden = enabled;
    hint.textContent = enabled ? "" : refillBtn.title;
  };
  syncTableControls();
  tableSection.appendChild(tableHeader);
  tableSection.appendChild(hint);
  tableSection.appendChild(tableContentWrapper);
  tableSection.appendChild(tableResizeHandle);
  body.appendChild(tableSection);

  // 异步加载表格内容
  loadTableContent(item, tableContentEl);
  return syncTableControls;
}

/**
 * 渲染一图总结区域
 */
function renderImageSummarySection(
  body: HTMLElement,
  doc: Document,
  item: Zotero.Item,
): void {
  const imageSummarySection = doc.createElement("div");
  imageSummarySection.className = "ai-butler-image-summary-section";
  imageSummarySection.style.cssText = `
    margin-bottom: 12px;
    margin-top: 12px;
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    overflow: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `;

  // 标题栏
  const imageSummaryHeader = doc.createElement("div");
  imageSummaryHeader.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    background: rgba(156, 39, 176, 0.1);
    cursor: pointer;
    user-select: none;
    border-bottom: 1px solid rgba(156, 39, 176, 0.2);
  `;

  const imageSummaryTitle = doc.createElement("span");
  imageSummaryTitle.style.cssText = `
    font-weight: 500;
    font-size: 12px;
    color: inherit;
    display: flex;
    align-items: center;
    gap: 6px;
  `;
  imageSummaryTitle.innerHTML = `🖼️ <span>${getString("itempane-image-title")}</span>`;

  // 按钮容器
  const imageBtnContainer = doc.createElement("div");
  imageBtnContainer.id = "ai-butler-image-btn-container";
  imageBtnContainer.style.cssText = `
    display: flex;
    align-items: center;
    gap: 6px;
  `;
  imageBtnContainer.addEventListener("click", (e: Event) =>
    e.stopPropagation(),
  );

  const imageToggleIcon = doc.createElement("span");
  imageToggleIcon.textContent = "▼";
  imageToggleIcon.style.cssText = `
    font-size: 10px;
    color: inherit;
    opacity: 0.6;
    transition: transform 0.2s ease;
  `;

  imageSummaryHeader.appendChild(imageSummaryTitle);
  imageSummaryHeader.appendChild(imageBtnContainer);
  imageSummaryHeader.appendChild(imageToggleIcon);

  // 图片容器
  const imageContainer = doc.createElement("div");
  imageContainer.id = "ai-butler-image-container";
  imageContainer.style.cssText = `
    padding: 10px;
    text-align: center;
    background: transparent;
    min-height: 80px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    overflow: hidden;
  `;

  // 折叠功能 - 从首选项读取初始状态
  let isImageCollapsed = getPref("sidebarImageCollapsed" as any) === true;

  // 根据初始状态设置UI
  if (isImageCollapsed) {
    imageContainer.style.display = "none";
    imageToggleIcon.style.transform = "rotate(-90deg)";
  }

  imageSummaryHeader.addEventListener("click", () => {
    isImageCollapsed = !isImageCollapsed;
    // 保存折叠状态到首选项
    setPref("sidebarImageCollapsed" as any, isImageCollapsed as any);
    if (isImageCollapsed) {
      imageContainer.style.display = "none";
      imageToggleIcon.style.transform = "rotate(-90deg)";
    } else {
      imageContainer.style.display = "flex";
      imageToggleIcon.style.transform = "rotate(0deg)";
    }
  });

  imageSummarySection.appendChild(imageSummaryHeader);
  imageSummarySection.appendChild(imageContainer);
  body.appendChild(imageSummarySection);

  // 异步加载一图总结
  loadImageSummary(doc, item, imageContainer, imageBtnContainer);
}

/**
 * 渲染思维导图区域
 */
function renderMindmapSection(
  body: HTMLElement,
  doc: Document,
  item: Zotero.Item,
  options: { mode?: "card" | "page" } = {},
): void {
  const isPageMode = options.mode === "page";
  const mindmapSection = doc.createElement("div");
  mindmapSection.className = "ai-butler-mindmap-section";
  mindmapSection.style.cssText = isPageMode
    ? `
    flex: 1 1 auto;
    min-height: 0;
    height: 100%;
    margin: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    overflow: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `
    : `
    margin-bottom: 12px;
    margin-top: 12px;
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    overflow: hidden;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  `;

  // 标题栏
  const mindmapHeader = doc.createElement("div");
  mindmapHeader.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    background: rgba(76, 175, 80, 0.1);
    cursor: pointer;
    user-select: none;
    border-bottom: 1px solid rgba(76, 175, 80, 0.2);
  `;

  const mindmapTitle = doc.createElement("span");
  mindmapTitle.style.cssText = `
    font-weight: 500;
    font-size: 12px;
    color: inherit;
    display: flex;
    align-items: center;
    gap: 6px;
  `;
  mindmapTitle.innerHTML = `🧠 <span>${getString("itempane-mindmap-title")}</span>`;

  const mindmapToggleIcon = doc.createElement("span");
  mindmapToggleIcon.textContent = "▼";
  mindmapToggleIcon.style.cssText = `
    font-size: 10px;
    color: inherit;
    opacity: 0.6;
    transition: transform 0.2s ease;
  `;

  mindmapHeader.appendChild(mindmapTitle);
  mindmapHeader.appendChild(mindmapToggleIcon);

  // 思维导图容器
  const mindmapContainer = doc.createElement("div");
  mindmapContainer.id = "ai-butler-mindmap-container";
  mindmapContainer.style.cssText = isPageMode
    ? `
    padding: 10px;
    text-align: center;
    background: transparent;
    flex: 1 1 auto;
    min-height: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    justify-content: center;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    overflow: hidden;
  `
    : `
    padding: 10px;
    text-align: center;
    background: transparent;
    min-height: 300px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    overflow: hidden;
  `;

  // 折叠功能 - 从首选项读取初始状态
  let isMindmapCollapsed = getPref("sidebarMindmapCollapsed" as any) === true;

  // 根据初始状态设置UI
  if (isMindmapCollapsed) {
    mindmapContainer.style.display = "none";
    mindmapToggleIcon.style.transform = "rotate(-90deg)";
  }

  mindmapHeader.addEventListener("click", () => {
    isMindmapCollapsed = !isMindmapCollapsed;
    // 保存折叠状态到首选项
    setPref("sidebarMindmapCollapsed" as any, isMindmapCollapsed as any);
    if (isMindmapCollapsed) {
      mindmapContainer.style.display = "none";
      mindmapToggleIcon.style.transform = "rotate(-90deg)";
    } else {
      mindmapContainer.style.display = "flex";
      mindmapToggleIcon.style.transform = "rotate(0deg)";
    }
  });

  mindmapSection.appendChild(mindmapHeader);
  mindmapSection.appendChild(mindmapContainer);
  body.appendChild(mindmapSection);

  // 异步加载思维导图
  void loadMindmapContent(doc, item, mindmapContainer, options);
}

/**
 * 异步加载思维导图内容
 */
async function loadMindmapContent(
  doc: Document,
  item: Zotero.Item,
  container: HTMLElement,
  options: { mode?: "card" | "page" } = {},
): Promise<void> {
  const isPageMode = options.mode === "page";
  try {
    // Avoid accumulating message listeners across re-renders/refreshes
    const mindmapWin: any = doc.defaultView;
    if (mindmapWin?.__aiButlerMindmapMessageHandler) {
      try {
        mindmapWin.removeEventListener(
          "message",
          mindmapWin.__aiButlerMindmapMessageHandler,
        );
      } catch {
        // ignore
      }
      mindmapWin.__aiButlerMindmapMessageHandler = null;
    }

    // 获取正确的父条目
    let targetItem: any = item;
    if (item.isAttachment && item.isAttachment()) {
      const parentId = item.parentItemID;
      if (parentId) {
        targetItem = await Zotero.Items.getAsync(parentId);
      }
    }

    // 查找思维导图笔记
    const noteIDs = (targetItem as any).getNotes?.() || [];
    let mindmapNote: any = null;

    for (const nid of noteIDs) {
      try {
        const n = await Zotero.Items.getAsync(nid);
        if (!n) continue;
        const tags: Array<{ tag: string }> = (n as any).getTags?.() || [];
        const noteHtml: string = (n as any).getNote?.() || "";

        // 检查是否是思维导图笔记
        // 优先检查标签，其次检查标题（支持新旧格式）
        const isMindmapNote =
          tags.some((t) => t.tag === "AI-Mindmap") ||
          /AI\s*管家思维导图\s*-/.test(noteHtml);

        if (isMindmapNote) {
          if (!mindmapNote) {
            mindmapNote = n;
          } else {
            const a = (mindmapNote as any).dateModified || 0;
            const b = (n as any).dateModified || 0;
            if (b > a) mindmapNote = n;
          }
        }
      } catch (e) {
        continue;
      }
    }

    if (!mindmapNote) {
      const generateMindmapBtn = doc.createElement("button");
      generateMindmapBtn.textContent = getString("itempane-generate-mindmap");
      generateMindmapBtn.style.cssText = `
        padding: 8px 16px;
        border: 1px solid #4caf50;
        border-radius: 4px;
        background: transparent;
        color: #4caf50;
        cursor: pointer;
        font-size: 12px;
        font-weight: 500;
        transition: all 0.2s ease;
      `;
      generateMindmapBtn.addEventListener("mouseenter", () => {
        generateMindmapBtn.style.background = "rgba(76, 175, 80, 0.1)";
      });
      generateMindmapBtn.addEventListener("mouseleave", () => {
        generateMindmapBtn.style.background = "transparent";
      });
      generateMindmapBtn.addEventListener("click", async () => {
        try {
          generateMindmapBtn.disabled = true;
          generateMindmapBtn.textContent = getString(
            "itempane-adding-to-queue",
          );
          const { TaskQueueManager } = await import("./taskQueue");
          const queueManager = TaskQueueManager.getInstance();
          await queueManager.addMindmapTask(targetItem);
          generateMindmapBtn.textContent = getString("itempane-added-to-queue");
        } catch (err: any) {
          generateMindmapBtn.textContent = getString("itempane-failed");
          setTimeout(() => {
            generateMindmapBtn.textContent = getString(
              "itempane-generate-mindmap",
            );
            generateMindmapBtn.disabled = false;
          }, 2000);
        }
      });

      container.innerHTML = `
        <div style="text-align: center; color: #9e9e9e; padding: 16px;">
          <div style="font-size: 24px; margin-bottom: 8px;">🧠</div>
          <div style="font-size: 12px; margin-bottom: 8px;">${getString("itempane-no-mindmap")}</div>
        </div>
      `;
      container.appendChild(generateMindmapBtn);
      return;
    }

    const noteHtml: string = (mindmapNote as any).getNote?.() || "";

    // 提取 markmap 代码块
    // 笔记 HTML 格式: <pre>```markmap\n[content]\n```</pre>
    // 注意: 换行符可能是 \n 或实际的换行
    const markmapRegex = /```markmap\s*\n([\s\S]*?)\n```/;
    const match = noteHtml.match(markmapRegex);

    ztoolkit.log("[AI-Butler] 思维导图笔记 HTML 长度:", noteHtml.length);
    ztoolkit.log(
      "[AI-Butler] 思维导图正则匹配结果:",
      match ? "匹配成功" : "匹配失败",
    );
    if (match) {
      ztoolkit.log("[AI-Butler] 匹配的内容长度:", match[1]?.length);
    } else {
      // 尝试调试：检查是否包含 markmap 关键字
      ztoolkit.log(
        "[AI-Butler] 笔记是否包含 markmap:",
        noteHtml.includes("markmap"),
      );
      ztoolkit.log("[AI-Butler] 笔记是否包含 ```:", noteHtml.includes("```"));
      // 尝试查找 markmap 位置
      const markmapIdx = noteHtml.indexOf("markmap");
      if (markmapIdx >= 0) {
        ztoolkit.log(
          "[AI-Butler] markmap 周围内容:",
          noteHtml.substring(Math.max(0, markmapIdx - 20), markmapIdx + 50),
        );
      }
    }

    if (!match) {
      container.innerHTML = `
        <div style="text-align: center; color: #9e9e9e; padding: 16px;">
          <div style="font-size: 24px; margin-bottom: 8px;">⚠️</div>
          <div>${getString("itempane-mindmap-format-error")}</div>
        </div>
      `;
      return;
    }

    // 解码 HTML 实体
    const encodedMarkdown = match[1];
    const markdownContent = normalizeMindmapMarkdown(
      decodeHtmlFragmentToText(doc, encodedMarkdown),
    );

    if (!markdownContent.trim()) {
      container.innerHTML = `
        <div style="text-align: center; color: #9e9e9e; padding: 16px;">
          <div style="font-size: 24px; margin-bottom: 8px;">📄</div>
          <div>${getString("itempane-mindmap-empty")}</div>
        </div>
      `;
      return;
    }

    // 清空容器
    container.innerHTML = "";

    // 使用 iframe 架构渲染思维导图
    // mindmap.html 在完整的 DOM 环境中运行，可以使用 markmap 等 UI 库
    try {
      // 高度控制
      const DEFAULT_MINDMAP_HEIGHT = 400;
      let savedMindmapHeight = parseInt(
        (getPref("sidebarMindmapHeight" as any) as string) ||
          String(DEFAULT_MINDMAP_HEIGHT),
        10,
      );
      if (isNaN(savedMindmapHeight) || savedMindmapHeight < 100) {
        savedMindmapHeight = DEFAULT_MINDMAP_HEIGHT;
      }

      // 创建 iframe 容器
      const iframeWrapper = doc.createElement("div");
      iframeWrapper.id = "ai-butler-mindmap-wrapper";
      iframeWrapper.style.cssText = isPageMode
        ? `
        width: 100%;
        height: 100%;
        flex: 1 1 auto;
        min-height: 0;
        border: 1px solid #e0e0e0;
        border-radius: 8px;
        overflow: hidden;
        background: #fafafa;
      `
        : `
        width: 100%;
        height: ${savedMindmapHeight}px;
        min-height: 100px;
        border: 1px solid #e0e0e0;
        border-radius: 8px;
        overflow: hidden;
        background: #fafafa;
      `;

      // 创建 iframe
      const iframe = doc.createElement("iframe");
      iframe.id = "ai-butler-mindmap-iframe";
      iframe.style.cssText = `
        width: 100%;
        height: 100%;
        border: none;
      `;

      // 获取插件路径并构建 mindmap.html 的 URL
      // Zotero 7 使用 chrome:// 协议访问插件资源
      const rootURI = `chrome://${config.addonRef}/content/`;
      iframe.src = rootURI + "mindmap.html";

      // 保存 markdown 内容用于后续发送
      const mdContent = markdownContent;

      // 监听 iframe 的消息（ready 和 export）
      const messageHandler = async (event: MessageEvent) => {
        if (event.data && event.data.type === "mindmap-ready") {
          ztoolkit.log(
            "[AI-Butler] 收到 iframe ready 消息，发送 markdown 数据",
          );
          try {
            iframe.contentWindow?.postMessage(
              {
                type: "render-mindmap",
                markdown: mdContent,
              },
              "*",
            );
            ztoolkit.log("[AI-Butler] 已发送 markdown 数据到 iframe");
          } catch (e) {
            ztoolkit.log("[AI-Butler] 发送数据到 iframe 失败:", e);
          }
        }

        if (event.data && event.data.type === "open-mindmap-viewer") {
          ztoolkit.log("[AI-Butler] 收到打开思维导图预览窗口请求");
          try {
            await openMindmapViewerWindow(mdContent, targetItem);
          } catch (e) {
            ztoolkit.log("[AI-Butler] 打开思维导图预览窗口失败:", e);
            new ztoolkit.ProgressWindow("AI Butler", {
              closeOnClick: true,
              closeTime: 3000,
            })
              .createLine({
                text: getString("itempane-mindmap-open-viewer-failed"),
                type: "error",
              })
              .show();
          }
        }

        // 处理导出请求
        if (event.data && event.data.type === "export-mindmap") {
          ztoolkit.log("[AI-Butler] 收到导出请求, 格式:", event.data.format);
          try {
            const format = event.data.format || "png";
            const filename = event.data.filename || `mindmap.${format}`;

            // 获取导出目录（优先使用用户配置，否则使用桌面）
            let downloadDir: string = "";
            const customPath =
              (getPref("mindmapExportPath" as any) as string) || "";

            if (customPath && customPath.trim()) {
              // 使用用户自定义路径
              downloadDir = customPath.trim();
              // 确保目录存在
              try {
                await IOUtils.makeDirectory(downloadDir, {
                  ignoreExisting: true,
                });
              } catch (e) {
                ztoolkit.log("[AI-Butler] 自定义目录创建失败，回退到桌面:", e);
                downloadDir = "";
              }
            }

            if (!downloadDir) {
              try {
                // 使用 Services.dirsvc 获取桌面目录
                const desktopDir = Services.dirsvc.get("Desk", Ci.nsIFile);
                downloadDir = desktopDir.path;
              } catch (e) {
                ztoolkit.log(
                  "[AI-Butler] 无法获取桌面目录，使用 Zotero 数据目录:",
                  e,
                );
                // 回退到 Zotero 数据目录
                const dataDir = Zotero.DataDirectory.dir;
                downloadDir = PathUtils.join(dataDir, "mindmaps");
                try {
                  await IOUtils.makeDirectory(downloadDir, {
                    ignoreExisting: true,
                  });
                } catch (e2) {
                  downloadDir = dataDir;
                }
              }
            }

            const filePath = PathUtils.join(downloadDir, filename);

            if (format === "png") {
              // PNG 导出
              const dataUrl = event.data.dataUrl;
              const base64Data = dataUrl.replace(
                /^data:image\/png;base64,/,
                "",
              );
              const binaryString = atob(base64Data);
              const bytes = new Uint8Array(binaryString.length);
              for (let i = 0; i < binaryString.length; i++) {
                bytes[i] = binaryString.charCodeAt(i);
              }
              await IOUtils.write(filePath, bytes);
            } else if (format === "opml") {
              // OPML 导出
              const content = event.data.content;
              const encoder = new TextEncoder();
              const bytes = encoder.encode(content);
              await IOUtils.write(filePath, bytes);
            }

            ztoolkit.log("[AI-Butler] 思维导图已保存到:", filePath);

            // 显示通知
            new ztoolkit.ProgressWindow(
              getString("itempane-mindmap-exported-title"),
            )
              .createLine({
                text: getString("itempane-mindmap-exported-to-desktop", {
                  args: { filename },
                }),
                type: "success",
              })
              .show();

            // 打开文件
            try {
              Zotero.launchFile(filePath);
            } catch (e) {
              // 忽略打开文件失败
            }
          } catch (e) {
            ztoolkit.log("[AI-Butler] 保存思维导图失败:", e);
            new ztoolkit.ProgressWindow(
              getString("itempane-mindmap-export-failed"),
            )
              .createLine({
                text: getString("itempane-mindmap-export-error", {
                  args: { message: String(e) },
                }),
                type: "error",
              })
              .show();
          }
        }
      };

      if (mindmapWin) {
        mindmapWin.__aiButlerMindmapMessageHandler = messageHandler;
        mindmapWin.addEventListener("message", messageHandler);
      }

      // 监听 iframe 加载完成（备用方案）
      iframe.addEventListener("load", () => {
        ztoolkit.log("[AI-Butler] mindmap.html 加载完成");

        // 备用：如果 500ms 内没收到 ready 消息，直接发送
        setTimeout(() => {
          try {
            ztoolkit.log("[AI-Butler] 备用方案：直接发送数据");
            iframe.contentWindow?.postMessage(
              {
                type: "render-mindmap",
                markdown: mdContent,
              },
              "*",
            );
          } catch (e) {
            ztoolkit.log("[AI-Butler] 发送数据到 iframe 失败:", e);
          }
        }, 500);
      });

      iframeWrapper.appendChild(iframe);
      container.appendChild(iframeWrapper);

      // Page mode fills the tab. The card keeps a draggable height.
      if (!isPageMode) {
        const resizeHandle = createResizeHandle(
          doc,
          iframeWrapper,
          "sidebarMindmapHeight",
        );
        container.appendChild(resizeHandle);
      }

      ztoolkit.log("[AI-Butler] 思维导图 iframe 创建成功");
    } catch (renderError: any) {
      ztoolkit.log("[AI-Butler] 思维导图渲染失败:", renderError);

      // 回退显示格式化的 Markdown
      container.innerHTML = `
        <div style="text-align: left; padding: 15px; font-size: 12px; background: #fff; border-radius: 8px; overflow: auto; max-height: 400px; white-space: pre-wrap; font-family: monospace; line-height: 1.6;">${markdownContent.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</div>
      `;
    }
  } catch (err: any) {
    ztoolkit.log("[AI-Butler] 加载思维导图失败:", err);
    container.innerHTML = `<div style="color: #d32f2f; padding: 10px;">${getString("itempane-mindmap-load-failed", { args: { message: escapeHtmlForChat(err.message) } })}</div>`;
  }
}

/**
 * 渲染聊天区域

 */
async function ensureQuickChatKatexCss(doc: Document): Promise<void> {
  if (doc.getElementById("ai-butler-quick-chat-katex-style")) return;
  try {
    const { themeManager } = await import("./themeManager");
    const katexCss = await themeManager.loadKatexCss();
    const styleEl = doc.createElement("style");
    styleEl.id = "ai-butler-quick-chat-katex-style";
    styleEl.textContent = `${katexCss}
#ai-butler-inline-chat,
#ai-butler-inline-chat * {
  box-sizing: border-box;
}
#ai-butler-inline-chat {
  width: 100%;
  inline-size: 100%;
  max-width: 100%;
  max-inline-size: 100%;
  min-width: 0;
  min-inline-size: 0;
  overflow-x: hidden;
  contain: inline-size;
}
#ai-butler-inline-chat .ai-butler-quick-chat-pair,
#ai-butler-inline-chat .ai-butler-quick-chat-user,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant {
  width: 100%;
  inline-size: 100%;
  max-width: 100%;
  max-inline-size: 100%;
  min-width: 0;
  min-inline-size: 0;
  overflow-x: hidden;
  contain: inline-size;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant * {
  min-width: 0;
  max-width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
  word-break: break-word;
  white-space: normal;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex-display,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex * {
  max-width: none !important;
  overflow-wrap: normal !important;
  word-break: normal !important;
  white-space: nowrap !important;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant p {
  margin: 0.35em 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h1,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h2,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h3,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h4,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h5,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h6 {
  position: relative;
  margin: 0.9em 0 0.55em;
  line-height: 1.35;
  font-weight: 700;
  color: inherit;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h1 {
  font-size: 1.2em;
  text-align: center;
  padding-bottom: 0.25em;
  color: var(--main-10, inherit);
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h1::after {
  content: "";
  display: block;
  margin: 0.2em auto 0;
  width: 72px;
  border-bottom: 2px solid #f22f27;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h2 {
  font-size: 1.12em;
  padding-bottom: 0.18em;
  border-bottom: 1px solid #f22f27;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h2::before {
  content: "# ";
  color: #f22f27;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h3 {
  font-size: 1.05em;
  padding-left: 9px;
  border-left: 5px solid #f22f27;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant h4 {
  display: block;
  font-size: 1em;
  padding: 0.1em 0.45em;
  border: 1px solid #f22f27;
  border-top: 4px solid #f22f27;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant ul,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant ol {
  margin: 0.35em 0 0.5em 1.35em;
  padding: 0;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant li {
  margin: 0.2em 0;
  padding-left: 0.15em;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant li > p {
  margin: 0.15em 0;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant blockquote {
  margin: 0.5em 0;
  padding-left: 0.75em;
  border-left: 3px solid rgba(89, 192, 188, 0.45);
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant pre,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant code,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .math-fallback {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant table {
  display: block;
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant th,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant td {
  max-width: 220px;
  overflow-wrap: anywhere;
  word-break: break-word;
  white-space: normal;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex-scroll-container,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant pre,
#ai-butler-inline-chat .ai-butler-quick-chat-assistant table {
  overflow-x: auto;
  overflow-y: hidden;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex-scroll-container {
  display: block;
  width: 100%;
  inline-size: 100%;
  max-width: 100%;
  max-inline-size: 100%;
  min-width: 0;
  min-inline-size: 0;
  margin: 0.5em 0;
  overflow-x: auto;
  overflow-y: visible;
  padding-bottom: 0.2em;
  white-space: nowrap !important;
  contain: inline-size;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex-scroll-container .katex-display {
  display: inline-block !important;
  width: auto;
  min-width: 0;
  max-width: none !important;
  margin: 0;
  overflow: visible !important;
  text-align: left;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex-scroll-container .katex {
  display: inline-block !important;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex-inline {
  display: inline-block;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: visible;
  vertical-align: middle;
  white-space: nowrap !important;
  overflow-wrap: normal !important;
  word-break: normal !important;
}
#ai-butler-inline-chat .ai-butler-quick-chat-assistant .katex-inline > .katex {
  display: inline-block !important;
  max-width: none !important;
}
#ai-butler-inline-chat .katex-display {
  max-width: none !important;
  overflow-x: visible;
  overflow-y: visible;
}
#ai-butler-inline-chat .katex-inline {
  overflow-wrap: normal;
  word-break: normal;
}`;
    const target = doc.head || doc.documentElement;
    if (target) {
      target.appendChild(styleEl);
    }
  } catch (err) {
    ztoolkit.log("[AI-Butler] 快速追问 KaTeX 样式加载失败:", err);
  }
}

function createQuickChatPairActions(
  doc: Document,
  item: Zotero.Item,
  pairId: string,
  question: string,
  answer: ChatPersistMessage,
  onSaved: () => void,
): HTMLElement {
  const actions = doc.createElement("div");
  actions.className = "ai-butler-quick-chat-actions";
  actions.style.cssText =
    "display: flex; justify-content: flex-end; margin-top: 4px; gap: 6px;";
  const copyBtn = doc.createElement("button");
  copyBtn.textContent = getString("itempane-copy-answer");
  copyBtn.style.cssText =
    "padding: 4px 10px; background: #59c0bc; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 11px;";
  copyBtn.addEventListener("click", async () => {
    const copied = await copyQuickChatText(doc, answer.content);
    copyBtn.textContent = getString(
      copied ? "itempane-copied" : "itempane-copy-failed",
    );
    copyBtn.style.background = copied ? "#4caf50" : "#f44336";
    setTimeout(() => {
      copyBtn.textContent = getString("itempane-copy-answer");
      copyBtn.style.background = "#59c0bc";
    }, 1500);
  });

  const saveBtn = doc.createElement("button");
  saveBtn.textContent = getString(
    answer.savedToNote ? "itempane-saved" : "itempane-save-note",
  );
  saveBtn.disabled = answer.savedToNote === true;
  saveBtn.style.cssText =
    "padding: 4px 10px; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 11px;";
  saveBtn.style.background = answer.savedToNote ? "#4caf50" : "#667eea";
  saveBtn.addEventListener("click", async () => {
    if (saveBtn.disabled || answer.savedToNote) return;
    saveBtn.disabled = true;
    saveBtn.textContent = getString("itempane-saving");
    saveBtn.style.background = "#9e9e9e";
    try {
      await saveChatPairToNote(
        item,
        pairId,
        question,
        answer.content,
        answer.noteMetadata,
        answer.sourceLabel,
      );
      answer.savedToNote = true;
      onSaved();
      saveBtn.textContent = getString("itempane-saved");
      saveBtn.style.background = "#4caf50";
    } catch (error) {
      ztoolkit.log("[AI-Butler] 保存快速追问对话失败:", error);
      saveBtn.textContent = getString("itempane-save-failed");
      saveBtn.style.background = "#f44336";
      saveBtn.disabled = false;
    }
  });
  actions.appendChild(copyBtn);
  actions.appendChild(saveBtn);
  return actions;
}

function renderChatArea(
  body: HTMLElement,
  doc: Document,
  item: Zotero.Item,
  initiallyVisible = false,
  options: {
    mode?: "card" | "page";
    owner?: HTMLElement;
    threadId?: string | null;
  } = {},
): void {
  const isPageMode = options.mode === "page";
  const owner = options.owner ?? body;
  disposeSidebarChat(owner);
  const currentChatState = createQuickChatState(
    item.id,
    options.threadId ?? null,
  );
  let quickChatPdfLoad: {
    controller: ChatAbortControllerLike;
    ready: Promise<void>;
  } | null = null;

  function persistActiveQuickChatThread(): void {
    const { threadId, conversationHistory } = currentChatState;
    const saved = chatPersist.saveMessages(
      item.id,
      threadId,
      conversationHistory,
      currentChatState,
    );
    currentChatState.sourceMessages = saved?.messages;
  }

  void ensureQuickChatKatexCss(doc);

  const chatArea = doc.createElement("div");
  chatArea.id = "ai-butler-inline-chat";
  chatArea.style.cssText = `
    display: ${initiallyVisible ? "flex" : "none"};
    flex-direction: column;
    width: 100%;
    inline-size: 100%;
    max-width: 100%;
    max-inline-size: 100%;
    min-width: 0;
    min-inline-size: 0;
    ${isPageMode ? "min-height: 0; flex: 1 1 auto;" : ""}
    contain: inline-size;
    border: 1px solid rgba(89, 192, 188, 0.22);
    border-radius: 10px;
    overflow: hidden;
    background: rgba(255, 255, 255, 0.72);
    margin-bottom: ${isPageMode ? "0" : "12px"};
  `;

  const chatHeader = doc.createElement("div");
  chatHeader.style.cssText = `
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    background: rgba(89, 192, 188, 0.1);
    border-bottom: 1px solid rgba(89, 192, 188, 0.2);
    font-size: 12px;
    font-weight: 500;
  `;
  const chatTitle = doc.createElement("span");
  chatTitle.textContent = getString("itempane-quick-chat-title");
  chatHeader.appendChild(chatTitle);
  chatHeader.appendChild(
    createContextInfoIcon(doc, getString("itempane-ai-temp-chat-tooltip")),
  );

  let currentQuickChatFontSize = parseInt(
    (getPref("sidebarQuickChatFontSize" as any) as string) || "12",
    10,
  );
  if (
    isNaN(currentQuickChatFontSize) ||
    currentQuickChatFontSize < 10 ||
    currentQuickChatFontSize > 20
  ) {
    currentQuickChatFontSize = 12;
  }

  const DEFAULT_QUICK_CHAT_HEIGHT = 200;
  let currentQuickChatHeight = parseInt(
    (getPref("sidebarQuickChatHeight" as any) as string) ||
      String(DEFAULT_QUICK_CHAT_HEIGHT),
    10,
  );
  if (isNaN(currentQuickChatHeight) || currentQuickChatHeight < 100) {
    currentQuickChatHeight = DEFAULT_QUICK_CHAT_HEIGHT;
  }

  const chatControls = doc.createElement("div");
  chatControls.style.cssText = `
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  `;
  chatControls.addEventListener("click", (event: Event) => {
    event.stopPropagation();
  });

  const quickFontLabel = doc.createElement("span");
  quickFontLabel.textContent = `${currentQuickChatFontSize}px`;
  quickFontLabel.style.cssText = `
    min-width: 28px;
    color: inherit;
    opacity: 0.75;
    font-size: 10px;
    text-align: center;
  `;

  const createQuickControlButton = (text: string, title: string) => {
    const button = doc.createElement("button");
    button.textContent = text;
    button.title = title;
    button.style.cssText = `
      width: 20px;
      height: 20px;
      border: 1px solid currentColor;
      border-radius: 3px;
      background: transparent;
      cursor: pointer;
      font-size: 12px;
      line-height: 1;
      color: inherit;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0.75;
    `;
    button.addEventListener("mouseenter", () => {
      if (button.disabled) return;
      button.style.opacity = "1";
      button.style.background = "rgba(128, 128, 128, 0.2)";
    });
    button.addEventListener("mouseleave", () => {
      button.style.opacity = button.disabled ? "0.45" : "0.75";
      button.style.background = "transparent";
    });
    return button;
  };

  const threadSelect = doc.createElement("select");
  threadSelect.id = "ai-butler-chat-thread-select";
  threadSelect.title = getString("itempane-quick-chat-thread-switch");
  threadSelect.style.cssText = `
    max-width: 120px;
    height: 20px;
    font-size: 10px;
    border: 1px solid currentColor;
    border-radius: 3px;
    background: transparent;
    color: inherit;
    opacity: 0.85;
  `;
  const newThreadBtn = createQuickControlButton(
    getString("itempane-quick-chat-thread-new"),
    getString("itempane-quick-chat-thread-new-title"),
  );
  newThreadBtn.style.width = "auto";
  newThreadBtn.style.padding = "0 4px";
  newThreadBtn.style.fontSize = "10px";
  const deleteThreadBtn = createQuickControlButton(
    getString("itempane-quick-chat-thread-delete"),
    getString("itempane-quick-chat-thread-delete-title"),
  );
  deleteThreadBtn.id = "ai-butler-chat-thread-delete";
  deleteThreadBtn.style.width = "auto";
  deleteThreadBtn.style.padding = "0 4px";
  deleteThreadBtn.style.fontSize = "10px";
  const newConversationBtn = createQuickControlButton(
    "🧹",
    getString("itempane-quick-chat-new-conversation"),
  );
  const decreaseFontBtn = createQuickControlButton(
    "A−",
    getString("itempane-quick-chat-decrease-font"),
  );
  const increaseFontBtn = createQuickControlButton(
    "A+",
    getString("itempane-quick-chat-increase-font"),
  );
  chatControls.appendChild(threadSelect);
  chatControls.appendChild(newThreadBtn);
  chatControls.appendChild(deleteThreadBtn);
  chatControls.appendChild(newConversationBtn);
  chatControls.appendChild(decreaseFontBtn);
  chatControls.appendChild(quickFontLabel);
  chatControls.appendChild(increaseFontBtn);
  chatHeader.appendChild(chatControls);

  // 消息显示区
  const messagesArea = doc.createElement("div");
  messagesArea.className = "ai-butler-quick-chat-messages";
  messagesArea.style.cssText = `
    height: ${isPageMode ? "auto" : `${currentQuickChatHeight}px`};
    ${isPageMode ? "flex: 1 1 auto;" : ""}
    width: 100%;
    inline-size: 100%;
    max-width: 100%;
    max-inline-size: 100%;
    min-width: 0;
    min-inline-size: 0;
    contain: inline-size;
    min-height: ${isPageMode ? "0" : "100px"};
    max-height: ${isPageMode ? "none" : "520px"};
    overflow-y: auto;
    overflow-x: hidden;
    padding: 8px;
    font-size: ${currentQuickChatFontSize}px;
    line-height: 1.5;
    user-select: text;
    cursor: text;
  `;

  let quickChatBindGeneration = 0;
  const ownsChat = () => sidebarChats.get(owner)?.state === currentChatState;
  const isBoundGeneration = (generation: number) =>
    generation === quickChatBindGeneration &&
    messagesArea.isConnected &&
    ownsChat();

  const syncQuickChatThreadControls = (): void => {
    const busy = currentChatState.isChatting;
    deleteThreadBtn.disabled = busy;
    newThreadBtn.disabled = busy;
    threadSelect.disabled = busy;
    deleteThreadBtn.style.opacity = busy ? "0.45" : "0.75";
    newThreadBtn.style.opacity = busy ? "0.45" : "0.75";
  };

  const appendPairActions = (
    pairWrapper: HTMLElement,
    pairId: string,
    question: string,
    answer: ChatPersistMessage,
  ): void => {
    const threadId = currentChatState.threadId;
    pairWrapper.appendChild(
      createQuickChatPairActions(doc, item, pairId, question, answer, () => {
        if (threadId) chatPersist.markPairSaved(item.id, threadId, pairId);
        if (
          currentChatState.itemId === item.id &&
          currentChatState.threadId === threadId
        ) {
          currentChatState.savedPairIds.add(pairId);
          const message = currentChatState.conversationHistory.find(
            (message) =>
              message.role === "assistant" && message.pairId === pairId,
          );
          if (message) message.savedToNote = true;
        }
      }),
    );
  };

  const renderPersistedMessages = (
    messages: ChatPersistMessage[],
    generating = false,
  ): void => {
    if (!messagesArea.isConnected || currentChatState.itemId !== item.id) {
      return;
    }
    messagesArea.innerHTML = "";
    const list = Array.isArray(messages) ? messages : [];
    if (list.length === 0) {
      messagesArea.innerHTML = `<div style="color: #777; text-align: center; padding: 10px;">${escapeHtmlForChat(getString("itempane-quick-chat-thread-empty"))}</div>`;
      return;
    }
    let index = 0;
    while (index < list.length) {
      const message = list[index];
      if (message.role !== "user") {
        index += 1;
        continue;
      }
      const question = message.displayContent ?? message.content ?? "";
      let pending = false;
      let answer: ChatPersistMessage | undefined;
      if (index + 1 < list.length && list[index + 1].role === "assistant") {
        answer = list[index + 1];
        answer.pairId ||= `${currentChatState.threadId}_legacy_${index + 1}`;
        index += 2;
      } else {
        // A tagged question may be in flight in another sidebar. Older
        // histories also use it for a stop before the first token (#457).
        if (message.pairId) {
          pending = generating && index === list.length - 1;
          answer = {
            role: "assistant",
            pairId: message.pairId,
            content: "",
            stopped: !pending,
          };
        }
        index += 1;
      }
      const pairWrapper = doc.createElement("div");
      pairWrapper.className = "ai-butler-quick-chat-pair";
      const pairId = answer?.pairId || `restored_${index}`;
      pairWrapper.setAttribute("data-pair-id", pairId);
      pairWrapper.style.cssText = `
        width: 100%;
        max-width: 100%;
        min-width: 0;
        margin-bottom: 12px;
        padding: 8px;
        border: 1px solid rgba(128, 128, 128, 0.2);
        border-radius: 8px;
        background: transparent;
        user-select: text;
        cursor: text;
      `;
      const userMsgDiv = doc.createElement("div");
      userMsgDiv.className = "ai-butler-quick-chat-user";
      userMsgDiv.style.cssText = `
        margin-bottom: 8px;
        padding: 8px;
        background: rgba(89, 192, 188, 0.1);
        border-radius: 6px;
        border-left: 3px solid #59c0bc;
        user-select: text;
        overflow-wrap: anywhere;
        word-break: break-word;
      `;
      userMsgDiv.innerHTML = `<strong>${getString("itempane-user-label")}</strong> ${escapeHtmlForChat(question)}`;
      pairWrapper.appendChild(userMsgDiv);
      if (answer) {
        const aiMsgDiv = doc.createElement("div");
        aiMsgDiv.className = "ai-butler-quick-chat-assistant";
        aiMsgDiv.style.cssText = `
          margin-bottom: 8px;
          padding: 8px;
          background: rgba(128, 128, 128, 0.05);
          border-radius: 6px;
          border-left: 3px solid #667eea;
          width: 100%;
          max-width: 100%;
          min-width: 0;
          overflow-x: hidden;
          user-select: text;
        `;
        if (pending) {
          aiMsgDiv.textContent = getString("itempane-generating-status");
        } else {
          renderQuickChatAnswer(aiMsgDiv, answer);
        }
        pairWrapper.appendChild(aiMsgDiv);
        if (answer.content)
          appendPairActions(pairWrapper, pairId, question, answer);
      }
      messagesArea.appendChild(pairWrapper);
    }
    messagesArea.scrollTop = messagesArea.scrollHeight;
  };

  const refreshThreadSelect = (): void => {
    const threads = chatPersist.listThreads(item.id);
    const selectedId = currentChatState.threadId;
    threadSelect.innerHTML = "";
    if (threads.length === 0) {
      const option = doc.createElement("option");
      option.value = "";
      option.textContent = getString("itempane-quick-chat-thread-untitled");
      threadSelect.appendChild(option);
      return;
    }
    for (const thread of threads) {
      const option = doc.createElement("option");
      option.value = thread.id;
      option.textContent =
        thread.title || getString("itempane-quick-chat-thread-untitled");
      if (thread.id === selectedId) option.selected = true;
      threadSelect.appendChild(option);
    }
  };

  const bindThreadToState = (thread: ChatPersistThread): void => {
    if (!messagesArea.isConnected || currentChatState.itemId !== item.id) {
      return;
    }
    currentChatState.threadId = thread.id;
    currentChatState.sourceMessages = thread.messages;
    currentChatState.conversationHistory = normalizeChatMessages(
      thread.messages,
    );
    Object.assign(currentChatState, cloneChatContext(thread.context));
    currentChatState.savedPairIds = new Set(
      currentChatState.conversationHistory
        .filter((message) => message.savedToNote && message.pairId)
        .map((message) => message.pairId!),
    );
    renderRelatedControls();
    const active = activeChatTurns.get(thread);
    renderPersistedMessages(
      currentChatState.conversationHistory,
      !!active && !active.signal.aborted,
    );
    refreshThreadSelect();
    syncQuickChatThreadControls();
  };

  const ensureActiveThreadLoaded = async (): Promise<void> => {
    const generation = quickChatBindGeneration;
    await chatPersist.ensureLoaded();
    if (!isBoundGeneration(generation) || currentChatState.isChatting) {
      return;
    }
    if (currentChatState.threadId) {
      const existing = chatPersist.getThread(
        item.id,
        currentChatState.threadId,
      );
      if (existing) {
        // markPairSaved updates a message in place, even in another view.
        if (
          currentChatState.sourceMessages !== existing.messages ||
          existing.messages.some(
            (message) =>
              message.savedToNote &&
              message.pairId &&
              !currentChatState.savedPairIds.has(message.pairId),
          )
        ) {
          bindThreadToState(existing);
        } else {
          refreshThreadSelect();
        }
        return;
      }
      // A sibling sidebar deleted the thread. Keep a pending question in
      // the composer instead of submitting it to the replacement thread.
      quickChatBindGeneration++;
    }
    bindThreadToState(chatPersist.getOrCreateActiveThread(item.id));
  };

  // Validate even without a confirmation dialog. A cached panel may still
  // show messages from before another view wrote or deleted this thread.
  const writableThread = (): ChatPersistThread | null => {
    if (!messagesArea.isConnected || !ownsChat()) return null;
    const thread = chatPersist.getThread(item.id, currentChatState.threadId);
    if (!thread || thread.messages !== currentChatState.sourceMessages) {
      void ensureActiveThreadLoaded();
      return null;
    }
    const active = activeChatTurns.get(thread);
    if (
      active &&
      !active.signal.aborted &&
      active !== currentChatState.abortController
    ) {
      setRelatedStatus(getString("itempane-generating-status"));
      return null;
    }
    return thread;
  };

  newThreadBtn.addEventListener("click", async () => {
    if (currentChatState.isChatting) return;
    const generation = ++quickChatBindGeneration;
    await chatPersist.ensureLoaded();
    if (!isBoundGeneration(generation) || currentChatState.isChatting) {
      return;
    }
    bindThreadToState(chatPersist.createThread(item.id));
    if (!currentChatState.pdfContent) {
      void loadPdfContentIfNeeded();
    }
  });

  deleteThreadBtn.addEventListener("click", async () => {
    if (currentChatState.isChatting) return;
    const targetId = threadSelect.value || currentChatState.threadId;
    if (!targetId || writableThread()?.id !== targetId) return;
    let confirmed = true;
    try {
      const win = doc.defaultView;
      if (win && typeof win.confirm === "function") {
        confirmed = win.confirm(
          getString("itempane-quick-chat-thread-delete-confirm"),
        );
      }
    } catch {
      confirmed = true;
    }
    if (!confirmed) return;
    const generation = ++quickChatBindGeneration;
    await chatPersist.ensureLoaded();
    if (!isBoundGeneration(generation) || currentChatState.isChatting) {
      return;
    }
    if (writableThread()?.id !== targetId) return;
    const next = chatPersist.deleteThread(item.id, targetId);
    if (next) {
      bindThreadToState(next);
    } else {
      currentChatState.threadId = null;
      currentChatState.conversationHistory = [];
      currentChatState.savedPairIds = new Set();
      renderPersistedMessages([]);
      refreshThreadSelect();
    }
  });

  threadSelect.addEventListener("change", async () => {
    if (currentChatState.isChatting) {
      refreshThreadSelect();
      return;
    }
    const generation = ++quickChatBindGeneration;
    const nextId = threadSelect.value;
    if (!nextId || nextId === currentChatState.threadId) return;
    await chatPersist.ensureLoaded();
    if (!isBoundGeneration(generation) || currentChatState.isChatting) {
      return;
    }
    const thread = chatPersist.setActiveThread(item.id, nextId);
    if (thread) bindThreadToState(thread);
  });

  const getRelatedModeLabel = (mode = currentChatState.relatedMode): string =>
    mode === "summary"
      ? getString("itempane-related-mode-summary")
      : getString("itempane-related-mode-fulltext");

  const relatedPanel = doc.createElement("div");
  relatedPanel.style.cssText = `
    display: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    padding: 0 2px 4px;
    border-bottom: 1px solid rgba(128, 128, 128, 0.14);
  `;

  const relatedChipList = doc.createElement("div");
  relatedChipList.style.cssText = `
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
    min-width: 0;
  `;
  relatedPanel.appendChild(relatedChipList);

  const relatedStatus = doc.createElement("span");
  relatedStatus.style.cssText = `
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11px;
    color: rgba(128, 128, 128, 0.9);
  `;

  const createRelatedButton = (text: string, title?: string) => {
    const button = doc.createElement("button");
    button.textContent = text;
    if (title) button.title = title;
    button.style.cssText = `
      height: 28px;
      min-width: 28px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0 8px;
      border: 1px solid transparent;
      border-radius: 999px;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font-size: 13px;
      line-height: 1;
      transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
    `;
    button.addEventListener("mouseenter", () => {
      if (button.disabled) return;
      button.style.background = "rgba(89, 192, 188, 0.12)";
      button.style.borderColor = "rgba(89, 192, 188, 0.45)";
    });
    button.addEventListener("mouseleave", () => {
      const outlined = button.dataset.outlined === "true";
      button.style.background =
        button.dataset.active === "true"
          ? "rgba(89, 192, 188, 0.16)"
          : "transparent";
      button.style.borderColor =
        button.dataset.active === "true"
          ? "rgba(89, 192, 188, 0.55)"
          : outlined
            ? "rgba(89, 192, 188, 0.45)"
            : "transparent";
    });
    return button;
  };

  const openPickerBtn = createRelatedButton(
    "📎",
    getString("itempane-related-open-picker"),
  );
  openPickerBtn.setAttribute(
    "aria-label",
    getString("itempane-related-open-picker"),
  );
  openPickerBtn.dataset.outlined = "true";
  openPickerBtn.style.color = "#00b894";
  openPickerBtn.style.fontSize = "15px";
  openPickerBtn.style.borderColor = "rgba(89, 192, 188, 0.45)";

  const clearRelatedBtn = createRelatedButton(
    getString("itempane-related-clear"),
    getString("itempane-related-clear-title"),
  );
  clearRelatedBtn.style.fontSize = "11px";
  clearRelatedBtn.style.padding = "0 9px";

  let quickChatPinnedToBottom = true;

  const setRelatedStatus = (
    message: string,
    color = "rgba(128, 128, 128, 0.9)",
  ): void => {
    relatedStatus.textContent = message;
    relatedStatus.style.color = color;
  };

  const renderRelatedControls = (): void => {
    relatedChipList.innerHTML = "";
    for (const ref of currentChatState.relatedItems) {
      const chip = doc.createElement("span");
      chip.style.cssText = `
        display: inline-flex;
        align-items: center;
        max-width: 100%;
        gap: 5px;
        padding: 3px 7px;
        border-radius: 999px;
        background: rgba(89, 192, 188, 0.18);
        border: 1px solid rgba(89, 192, 188, 0.42);
        color: inherit;
        font-size: 11px;
        line-height: 1.35;
      `;

      const chipIcon = doc.createElement("span");
      chipIcon.textContent = "📄";
      chipIcon.style.cssText = `
        flex-shrink: 0;
        font-size: 10px;
        opacity: 0.82;
      `;
      chip.appendChild(chipIcon);

      const chipText = doc.createElement("span");
      chipText.textContent = ref.title;
      chipText.style.cssText = `
        display: inline-block;
        max-width: 180px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      `;
      chip.appendChild(chipText);

      const removeBtn = doc.createElement("button");
      removeBtn.textContent = "×";
      removeBtn.title = getString("itempane-related-remove");
      removeBtn.style.cssText = `
        border: none;
        background: transparent;
        color: inherit;
        cursor: pointer;
        padding: 0 2px;
        font-size: 13px;
        line-height: 1;
        opacity: 0.75;
      `;
      removeBtn.addEventListener("click", () => {
        if (!writableThread()) return;
        currentChatState.relatedItems = currentChatState.relatedItems.filter(
          (candidate) => candidate.itemId !== ref.itemId,
        );
        resetQuickChatConversationForRelatedChange(
          getString("itempane-related-context-updated"),
        );
        renderRelatedControls();
      });
      chip.appendChild(removeBtn);
      relatedChipList.appendChild(chip);
    }

    const hasRelatedItems = currentChatState.relatedItems.length > 0;
    relatedPanel.style.display = hasRelatedItems ? "flex" : "none";
    openPickerBtn.dataset.active = hasRelatedItems ? "true" : "false";
    openPickerBtn.style.background = hasRelatedItems
      ? "rgba(89, 192, 188, 0.16)"
      : "transparent";
    openPickerBtn.style.borderColor = hasRelatedItems
      ? "rgba(89, 192, 188, 0.55)"
      : "rgba(89, 192, 188, 0.45)";
    clearRelatedBtn.disabled = currentChatState.relatedItems.length === 0;
    clearRelatedBtn.style.opacity =
      currentChatState.relatedItems.length === 0 ? "0.45" : "1";
    clearRelatedBtn.style.display =
      currentChatState.relatedItems.length === 0 ? "none" : "inline-flex";

    if (currentChatState.relatedItems.length === 0) {
      setRelatedStatus("");
    } else {
      const summary = getString("itempane-related-count", {
        args: {
          count: currentChatState.relatedItems.length,
          mode: getRelatedModeLabel(),
        },
      });
      setRelatedStatus(summary);
    }
  };

  function resetQuickChatConversationForRelatedChange(message: string): void {
    quickChatBindGeneration++;
    currentChatState.abortController?.abort(message);
    currentChatState.conversationHistory = [];
    currentChatState.relatedContextSignature = "";
    currentChatState.relatedContextIncludedCount = 0;
    currentChatState.isChatting = false;
    currentChatState.abortController = null;
    currentChatState.savedPairIds = new Set();
    persistActiveQuickChatThread();
    refreshThreadSelect();
    messagesArea.innerHTML = `<div style="color: #777; text-align: center; padding: 10px;">${escapeHtmlForChat(message)}</div>`;
    quickChatPinnedToBottom = true;
    syncQuickChatThreadControls();
    sendBtn.textContent = "↑";
    sendBtn.title = getString("itempane-send");
    sendBtn.style.background = "#59c0bc";
    sendBtn.disabled = false;
    stopBtn.style.display = "none";
    stopBtn.disabled = false;
  }

  function showRelatedLimitMessage(mode = currentChatState.relatedMode): void {
    const limit = getQuickChatRelatedLimit(mode);
    setRelatedStatus(
      getString("itempane-related-limit-items", {
        args: {
          mode: getRelatedModeLabel(mode),
          max: limit.maxItems,
        },
      }),
      "#f44336",
    );
  }

  function applyRelatedSelection(
    refs: QuickChatRelatedItemRef[],
    mode: QuickChatRelatedMode,
  ): boolean {
    if (!writableThread()) return false;
    const validation = validateQuickChatRelatedSelection(refs, mode);
    if (!validation.ok) {
      showRelatedLimitMessage(mode);
      return false;
    }

    const previousSignature = createQuickChatRelatedContextSignature(
      currentChatState.relatedMode,
      currentChatState.relatedItems,
    );
    const nextSignature = createQuickChatRelatedContextSignature(mode, refs);

    currentChatState.relatedMode = mode;
    currentChatState.relatedItems = refs;
    renderRelatedControls();

    if (previousSignature === nextSignature) {
      return false;
    }

    resetQuickChatConversationForRelatedChange(
      refs.length === 0
        ? getString("itempane-related-context-cleared")
        : getString("itempane-related-context-updated"),
    );
    renderRelatedControls();
    if (refs.length > 0) {
      setRelatedStatus(
        getString("itempane-related-applied-count", {
          args: {
            count: refs.length,
            mode: getRelatedModeLabel(mode),
          },
        }),
        "#4caf50",
      );
    }
    return true;
  }

  async function pickRelatedItemsFromCollection(): Promise<void> {
    const generation = quickChatBindGeneration;
    const result = await openQuickChatRelatedSelectorDialog(
      doc,
      item.id,
      currentChatState.relatedItems,
      currentChatState.relatedMode,
    );
    if (!result || !isBoundGeneration(generation)) return;
    applyRelatedSelection(result.refs, result.mode);
  }

  openPickerBtn.addEventListener("click", () => {
    void pickRelatedItemsFromCollection();
  });
  clearRelatedBtn.addEventListener("click", () => {
    if (currentChatState.relatedItems.length === 0) return;
    applyRelatedSelection([], currentChatState.relatedMode);
  });
  renderRelatedControls();

  const applyQuickChatFontSize = (nextSize: number): void => {
    currentQuickChatFontSize = Math.max(10, Math.min(20, nextSize));
    quickFontLabel.textContent = `${currentQuickChatFontSize}px`;
    messagesArea.style.fontSize = `${currentQuickChatFontSize}px`;
    setPref(
      "sidebarQuickChatFontSize" as any,
      String(currentQuickChatFontSize) as any,
    );
  };

  decreaseFontBtn.addEventListener("click", () => {
    applyQuickChatFontSize(currentQuickChatFontSize - 1);
  });
  increaseFontBtn.addEventListener("click", () => {
    applyQuickChatFontSize(currentQuickChatFontSize + 1);
  });

  const quickChatResizeHandle = createResizeHandle(
    doc,
    messagesArea,
    "sidebarQuickChatHeight",
  );

  // 输入区域
  const isQuickChatAtBottom = (): boolean =>
    messagesArea.scrollHeight -
      messagesArea.scrollTop -
      messagesArea.clientHeight <
    8;
  messagesArea.addEventListener("scroll", () => {
    quickChatPinnedToBottom = isQuickChatAtBottom();
  });
  const scrollQuickChatToBottomIfPinned = (
    wasPinned = quickChatPinnedToBottom,
  ): void => {
    if (!wasPinned || getPref("autoScroll") === false) return;
    messagesArea.scrollTop = messagesArea.scrollHeight;
    quickChatPinnedToBottom = true;
  };

  const inputArea = doc.createElement("div");
  inputArea.style.cssText = `
    padding: 8px;
    border-top: 1px solid rgba(128, 128, 128, 0.2);
    background: rgba(128, 128, 128, 0.025);
  `;

  const composer = doc.createElement("div");
  composer.style.cssText = `
    width: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
    box-sizing: border-box;
    padding: 7px;
    border: 1px solid rgba(128, 128, 128, 0.28);
    border-radius: 15px;
    background: rgba(128, 128, 128, 0.045);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  `;

  const inputBox = doc.createElement("textarea");
  inputBox.placeholder = getString("itempane-question-placeholder");
  inputBox.style.cssText = `
    width: 100%;
    min-height: 38px;
    max-height: 96px;
    box-sizing: border-box;
    padding: 2px 6px;
    border: none;
    outline: none;
    resize: none;
    font-size: 12px;
    line-height: 1.45;
    font-family: inherit;
    color: inherit;
    background: transparent;
  `;

  const composerToolbar = doc.createElement("div");
  composerToolbar.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  `;

  const composerTools = doc.createElement("div");
  composerTools.style.cssText = `
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    flex: 1;
  `;

  const composerActions = doc.createElement("div");
  composerActions.style.cssText = `
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  `;

  const sendBtn = doc.createElement("button");
  sendBtn.textContent = "↑";
  sendBtn.title = getString("itempane-send");
  sendBtn.style.cssText = `
    min-width: 28px;
    height: 28px;
    padding: 0 9px;
    background: #59c0bc;
    color: white;
    border: none;
    border-radius: 999px;
    cursor: pointer;
    font-size: 15px;
    font-weight: 700;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  `;

  const stopBtn = doc.createElement("button");
  stopBtn.textContent = getString("itempane-stop");
  stopBtn.title = getString("itempane-stop-current");
  stopBtn.style.cssText = `
    display: none;
    height: 28px;
    padding: 0 10px;
    background: #f44336;
    color: white;
    border: none;
    border-radius: 999px;
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
    align-items: center;
    justify-content: center;
  `;
  stopBtn.addEventListener("click", () => {
    if (!currentChatState.abortController) return;
    stopBtn.textContent = getString("itempane-stopping");
    stopBtn.style.background = "#9e9e9e";
    (stopBtn as HTMLButtonElement).disabled = true;
    currentChatState.abortController.abort(getString("itempane-stop-current"));
  });

  const resizeQuickChatInput = (): void => {
    inputBox.style.height = "auto";
    inputBox.style.height = `${Math.min(96, Math.max(38, inputBox.scrollHeight))}px`;
  };
  inputBox.addEventListener("input", resizeQuickChatInput);
  inputBox.addEventListener("focus", () => {
    composer.style.borderColor = "rgba(89, 192, 188, 0.7)";
    composer.style.boxShadow = "0 0 0 2px rgba(89, 192, 188, 0.12)";
  });
  inputBox.addEventListener("blur", () => {
    composer.style.borderColor = "rgba(128, 128, 128, 0.28)";
    composer.style.boxShadow = "inset 0 1px 0 rgba(255, 255, 255, 0.06)";
  });

  const startNewQuickChatConversation = (): void => {
    if (!writableThread()) return;
    quickChatBindGeneration++;
    currentChatState.abortController?.abort(
      getString("itempane-quick-chat-new-conversation-abort"),
    );
    currentChatState.conversationHistory = [];
    currentChatState.relatedContextSignature = "";
    currentChatState.relatedContextIncludedCount = 0;
    currentChatState.isChatting = false;
    currentChatState.abortController = null;
    currentChatState.savedPairIds = new Set();
    syncQuickChatThreadControls();
    persistActiveQuickChatThread();
    refreshThreadSelect();

    messagesArea.innerHTML = `<div style="color: #777; text-align: center; padding: 10px;">${escapeHtmlForChat(getString("itempane-quick-chat-new-conversation-created"))}</div>`;
    inputBox.value = "";
    resizeQuickChatInput();
    sendBtn.textContent = "↑";
    sendBtn.title = getString("itempane-send");
    sendBtn.style.background = "#59c0bc";
    (sendBtn as HTMLButtonElement).disabled = false;
    stopBtn.style.display = "none";
    (stopBtn as HTMLButtonElement).disabled = false;
    (inputBox as HTMLTextAreaElement).disabled = false;
    quickChatPinnedToBottom = true;
    inputBox.focus();
  };

  newConversationBtn.addEventListener("click", async () => {
    const hasConversationContent =
      currentChatState.conversationHistory.length > 0 ||
      currentChatState.isChatting ||
      currentChatState.savedPairIds.size > 0 ||
      messagesArea.querySelector("[data-pair-id]") !== null;
    if (!hasConversationContent) {
      startNewQuickChatConversation();
      return;
    }

    const suppressWarning = Boolean(
      getPref("quickChatSuppressNewConversationWarning"),
    );
    if (!suppressWarning) {
      const generation = quickChatBindGeneration;
      const snapshot = currentChatState.sourceMessages;
      const confirmed = await confirmQuickChatNewConversation(doc);
      if (
        !confirmed.ok ||
        !isBoundGeneration(generation) ||
        currentChatState.sourceMessages !== snapshot
      )
        return;
      if (confirmed.suppressFutureWarning) {
        setPref("quickChatSuppressNewConversationWarning", true);
      }
    }

    startNewQuickChatConversation();
  });

  composerTools.appendChild(openPickerBtn);
  composerTools.appendChild(relatedStatus);
  composerTools.appendChild(clearRelatedBtn);
  composerActions.appendChild(stopBtn);
  composerActions.appendChild(sendBtn);
  composerToolbar.appendChild(composerTools);
  composerToolbar.appendChild(composerActions);
  composer.appendChild(relatedPanel);
  composer.appendChild(inputBox);
  composer.appendChild(composerToolbar);
  inputArea.appendChild(composer);
  chatArea.appendChild(chatHeader);
  chatArea.appendChild(messagesArea);
  if (!isPageMode) {
    chatArea.appendChild(quickChatResizeHandle);
  }
  inputArea.style.flex = "0 0 auto";
  chatArea.appendChild(inputArea);
  body.appendChild(chatArea);

  const setQuickChatButtonActive = (
    quickChatBtn: HTMLButtonElement | undefined,
    active: boolean,
  ): void => {
    if (!quickChatBtn) return;
    quickChatBtn.style.background = active
      ? "rgba(89, 192, 188, 0.15)"
      : "transparent";
    quickChatBtn.style.borderColor = active ? "#4db6ac" : "#59c0bc";
  };

  const quickChatHasVisibleMessages = (): boolean =>
    currentChatState.conversationHistory.length > 0 ||
    !!messagesArea.querySelector(
      ".ai-butler-quick-chat-assistant, [data-pair-id]",
    );

  const showPdfStatus = (html: string): void => {
    if (!messagesArea.isConnected || quickChatHasVisibleMessages()) return;
    messagesArea.innerHTML = html;
  };

  const loadPdfContentIfNeeded = (
    controller = createChatAbortController(),
  ): Promise<void> => {
    if (currentChatState.pdfContent) {
      if (!messagesArea.textContent?.trim()) {
        showPdfStatus(
          `<div style="color: #4caf50; text-align: center; padding: 10px;">${getString("itempane-chat-pdf-loaded")}</div>`,
        );
      }
      return Promise.resolve();
    }
    if (quickChatPdfLoad && !quickChatPdfLoad.controller.signal.aborted) {
      return quickChatPdfLoad.ready;
    }
    const isCurrentLoad = () =>
      !controller.signal.aborted && ownsChat() && messagesArea.isConnected;

    const ready = (async () => {
      try {
        const { ContentExtractor } = await import("./contentExtractor");
        const { default: LLMService } = await import("./llmService");
        if (!isCurrentLoad()) return;
        const pdfMode = LLMService.getEffectivePdfProcessMode();

        showPdfStatus(
          `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-chat-loading-pdf")}</div>`,
        );

        const { content: pdfContent, isBase64 } = await waitWithAbort(
          ContentExtractor.extractAnalyzableContentFromItem(
            item,
            pdfMode === "base64",
            pdfMode,
            undefined,
            { abortSignal: controller.signal },
          ),
          controller.signal,
        );

        if (!isCurrentLoad()) return;

        if (pdfContent) {
          currentChatState.pdfMode = pdfMode;
          currentChatState.pdfContent = pdfContent;
          currentChatState.isBase64 = isBase64;
          showPdfStatus(
            `<div style="color: #4caf50; text-align: center; padding: 10px;">${getString("itempane-chat-pdf-loaded")}</div>`,
          );
        } else {
          showPdfStatus(
            `<div style="color: #f44336; text-align: center; padding: 10px;">${getString("itempane-chat-pdf-load-unavailable")}</div>`,
          );
        }
      } catch (err: any) {
        if (!isCurrentLoad()) return;
        ztoolkit.log("[AI-Butler] 快速追问加载 PDF 失败:", err);
        showPdfStatus(
          `<div style="color: #f44336; text-align: center; padding: 10px;">${getString("itempane-chat-load-failed", { args: { message: escapeHtmlForChat(err?.message || getString("common-unknown-error")) } })}</div>`,
        );
      } finally {
        if (quickChatPdfLoad?.controller === controller)
          quickChatPdfLoad = null;
      }
    })();
    quickChatPdfLoad = { controller, ready };
    return ready;
  };

  const showChatArea = async (
    quickChatBtn: HTMLButtonElement | undefined,
  ): Promise<void> => {
    chatArea.style.display = "flex";
    setQuickChatButtonActive(quickChatBtn, true);
    inputBox.focus();
    await loadPdfContentIfNeeded();
  };

  const hideChatArea = (quickChatBtn: HTMLButtonElement | undefined): void => {
    chatArea.style.display = "none";
    setQuickChatButtonActive(quickChatBtn, false);
  };

  const toggleListener: EventListener = (event: Event) => {
    const detail = (
      event as CustomEvent<{ button?: HTMLButtonElement | undefined }>
    ).detail;
    const quickChatBtn = detail?.button;
    if (chatArea.style.display === "none") {
      void showChatArea(quickChatBtn);
    } else {
      hideChatArea(quickChatBtn);
    }
  };
  body.addEventListener("ai-butler-toggle-inline-chat", toggleListener);
  sidebarChats.set(owner, {
    state: currentChatState,
    sync: ensureActiveThreadLoaded,
    dispose() {
      quickChatBindGeneration++;
      body.removeEventListener("ai-butler-toggle-inline-chat", toggleListener);
      const reason = getString("itempane-quick-chat-abort-refreshed");
      currentChatState.abortController?.abort(reason);
      quickChatPdfLoad?.controller.abort(reason);
    },
  });

  void ensureActiveThreadLoaded();
  syncQuickChatThreadControls();

  if (initiallyVisible) {
    void loadPdfContentIfNeeded();
  }

  // 发送消息处理 - 快速追问（上下文为论文 + 当前对话框内历史）
  sendBtn.addEventListener("click", async () => {
    const question = inputBox.value.trim();
    if (currentChatState.isChatting) return;

    if (!question) return;

    const generation = quickChatBindGeneration;
    await ensureActiveThreadLoaded();
    if (
      generation !== quickChatBindGeneration ||
      !messagesArea.isConnected ||
      currentChatState.itemId !== item.id ||
      !currentChatState.threadId ||
      currentChatState.isChatting
    )
      return;

    const thread = writableThread();
    if (!thread) return;
    currentChatState.isChatting = true;
    syncQuickChatThreadControls();
    // A send during preload takes ownership of the same extraction and its signal.
    currentChatState.abortController =
      quickChatPdfLoad && !quickChatPdfLoad.controller.signal.aborted
        ? quickChatPdfLoad.controller
        : createChatAbortController();
    const requestState = currentChatState;
    const requestController = currentChatState.abortController;
    const requestItemId = currentChatState.itemId;
    const requestThreadId = currentChatState.threadId;
    const requestContext = cloneChatContext(requestState);
    const isCurrentRequest = (): boolean =>
      ownsChat() &&
      currentChatState.threadId === requestThreadId &&
      currentChatState.abortController === requestController;
    const canContinue = (): boolean => {
      throwIfAborted(requestController.signal);
      return isCurrentRequest() && messagesArea.isConnected;
    };
    sendBtn.textContent = "…";
    sendBtn.title = getString("itempane-generating-status");
    sendBtn.style.background = "#9e9e9e";
    (sendBtn as HTMLButtonElement).disabled = true;
    stopBtn.textContent = getString("itempane-stop");
    stopBtn.style.background = "#f44336";
    (stopBtn as HTMLButtonElement).disabled = false;
    stopBtn.style.display = "inline-flex";
    (inputBox as HTMLTextAreaElement).disabled = false;

    // 生成唯一对话对 ID（同一函数作用域，catch 里也能用于落盘）
    quickChatPairIdCounter++;
    const pairId = `quick_${Date.now()}_${quickChatPairIdCounter}`;

    // 创建对话对容器
    const pairWrapper = doc.createElement("div");
    pairWrapper.className = "ai-butler-quick-chat-pair";
    pairWrapper.style.cssText = `
      width: 100%;
      inline-size: 100%;
      max-width: 100%;
      max-inline-size: 100%;
      min-width: 0;
      min-inline-size: 0;
      contain: inline-size;
      margin-bottom: 12px;
      padding: 8px;
      border: 1px solid rgba(128, 128, 128, 0.2);
      border-radius: 8px;
      background: transparent;
      user-select: text;
      cursor: text;
    `;
    pairWrapper.setAttribute("data-pair-id", pairId);

    // 显示用户问题
    const userMsgDiv = doc.createElement("div");
    userMsgDiv.className = "ai-butler-quick-chat-user";
    userMsgDiv.style.cssText = `
      width: 100%;
      inline-size: 100%;
      max-width: 100%;
      max-inline-size: 100%;
      min-width: 0;
      min-inline-size: 0;
      contain: inline-size;
      margin-bottom: 8px;
      padding: 8px;
      background: rgba(89, 192, 188, 0.1);
      border-radius: 6px;
      border-left: 3px solid #59c0bc;
      user-select: text;
      cursor: text;
      overflow-x: hidden;
      overflow-wrap: anywhere;
      word-break: break-word;
    `;
    userMsgDiv.innerHTML = `<strong>${getString("itempane-user-label")}</strong> ${escapeHtmlForChat(question)}`;
    pairWrapper.appendChild(userMsgDiv);

    // 创建 AI 回复区域
    const aiMsgDiv = doc.createElement("div");
    aiMsgDiv.className = "ai-butler-quick-chat-assistant";
    aiMsgDiv.style.cssText = `
      margin-bottom: 8px;
      padding: 8px;
      background: rgba(128, 128, 128, 0.05);
      border-radius: 6px;
      border-left: 3px solid #667eea;
      width: 100%;
      inline-size: 100%;
      max-width: 100%;
      max-inline-size: 100%;
      min-width: 0;
      min-inline-size: 0;
      contain: inline-size;
      overflow-x: hidden;
      overflow-wrap: anywhere;
      word-break: break-word;
      white-space: normal;
      user-select: text;
      cursor: text;
    `;
    aiMsgDiv.innerHTML = `<strong>${getString("itempane-assistant-label")}</strong> <em style="color: #999;">${getString("itempane-thinking")}</em>`;
    pairWrapper.appendChild(aiMsgDiv);

    const shouldFollowNewPair = quickChatPinnedToBottom;
    messagesArea.appendChild(pairWrapper);
    scrollQuickChatToBottomIfPinned(shouldFollowNewPair);

    // 清空输入框
    inputBox.value = "";
    resizeQuickChatInput();
    const streamRenderer = new StreamingMarkdownRenderer({
      mount: () => aiMsgDiv,
      renderStreamingSeed: () =>
        `<strong>${getString("itempane-assistant-label")}</strong><br/>`,
      renderFinal: (markdown, suffixHtml = "") =>
        buildQuickChatAssistantHtml(markdown, suffixHtml),
      onAfterRender: () => scrollQuickChatToBottomIfPinned(),
    });
    let sourceLabel = getString("itempane-quick-chat-source-label");
    const signature = createQuickChatRelatedContextSignature(
      requestContext.relatedMode,
      requestContext.relatedItems,
    );
    if (
      requestContext.relatedContextSignature &&
      requestContext.relatedContextSignature !== signature
    ) {
      requestState.conversationHistory = [];
      requestContext.relatedContextSignature = "";
      requestContext.relatedContextIncludedCount = 0;
    }
    const conversation = buildQuickChatConversation(
      requestState.conversationHistory,
      question,
    );
    const pending: ChatPersistMessage = {
      role: "user",
      content: question,
      displayContent: question,
      pairId,
    };
    requestState.conversationHistory.push(pending);

    const finishTurn = (answer?: ChatPersistMessage): boolean => {
      const saved = chatPersist.finishTurn(
        requestItemId,
        requestThreadId,
        pending,
        answer,
        answer && !answer.stopped ? requestContext : undefined,
      );
      if (saved && currentChatState.threadId === requestThreadId) {
        currentChatState.sourceMessages = thread.messages;
      }
      const history = currentChatState.conversationHistory;
      const last = history[history.length - 1];
      if (
        saved &&
        currentChatState.itemId === requestItemId &&
        currentChatState.threadId === requestThreadId &&
        last?.role === "user" &&
        last.pairId === pairId
      ) {
        if (answer) {
          history.splice(-1, 1, pending, answer);
          if (!answer.stopped) Object.assign(currentChatState, requestContext);
        } else {
          delete pending.pairId;
        }
      }
      return saved;
    };

    // Abort fires before a replacement panel can restore this pending question.
    const recordStoppedTurn = (): void => {
      const answer: ChatPersistMessage = {
        role: "assistant",
        content: streamRenderer.text,
        pairId,
        sourceLabel,
        stopped: true,
      };
      if (finishTurn(answer)) {
        renderQuickChatAnswer(aiMsgDiv, answer, streamRenderer);
        if (isCurrentRequest() && messagesArea.isConnected) {
          refreshThreadSelect();
          if (answer.content)
            appendPairActions(pairWrapper, pairId, question, answer);
        }
      }
    };

    try {
      activeChatTurns.set(thread, requestController);
      persistActiveQuickChatThread();
      requestController.signal.addEventListener?.("abort", recordStoppedTurn, {
        once: true,
      });
      if (!requestState.pdfContent) {
        await loadPdfContentIfNeeded(requestController);
        if (!canContinue()) return;
        if (!requestState.pdfContent)
          throw new Error(getString("itempane-chat-pdf-load-unavailable"));
      }
      const { default: LLMService } = await import("./llmService");
      if (!canContinue()) return;

      if (requestContext.relatedItems.length > 0) {
        const hasRelatedContext = conversation
          .slice(0, -1)
          .some(
            (message) =>
              message.role === "user" &&
              message.content.includes("\n\n<RelatedPapers ") &&
              message.content.endsWith("</RelatedPapers>"),
          );
        if (!hasRelatedContext) {
          setRelatedStatus(getString("itempane-related-context-loading"));
          const relatedContextResult = await resolveQuickChatRelatedContext(
            requestContext.relatedItems,
            requestContext.relatedMode,
            { abortSignal: requestController.signal },
          );
          if (!canContinue()) return;
          requestContext.relatedContextSignature =
            relatedContextResult.signature;
          requestContext.relatedContextIncludedCount =
            relatedContextResult.included.length;

          if (relatedContextResult.skipped.length > 0) {
            setRelatedStatus(
              getString("itempane-related-context-skipped", {
                args: { count: relatedContextResult.skipped.length },
              }),
              "#ff9800",
            );
          }
          if (relatedContextResult.included.length > 0) {
            pending.content = buildQuickChatQuestionWithRelatedContext(
              question,
              relatedContextResult,
            );
            sourceLabel = getString("itempane-related-source-label", {
              args: {
                count: relatedContextResult.included.length,
                mode: getRelatedModeLabel(),
              },
            });
          } else {
            setRelatedStatus(
              getString("itempane-related-context-none"),
              "#ff9800",
            );
            sourceLabel = getString("itempane-quick-chat-source-label");
          }
        } else if (requestContext.relatedContextIncludedCount > 0) {
          sourceLabel = getString("itempane-related-source-label", {
            args: {
              count: requestContext.relatedContextIncludedCount,
              mode: getRelatedModeLabel(),
            },
          });
        }
      }

      conversation[conversation.length - 1].content = pending.content;
      const response = await waitWithAbort(
        LLMService.chat({
          content: {
            kind: "zotero-item",
            item,
            attachmentMode: "default",
            preloaded: requestState.pdfMode
              ? {
                  mode: requestState.pdfMode,
                  content: requestState.pdfContent,
                  isBase64: requestState.isBase64,
                }
              : undefined,
          },
          conversation,
          transport: {
            abortSignal: requestController.signal,
          },
          onProgress: (chunk: string) => {
            if (
              !isCurrentRequest() ||
              !messagesArea.isConnected ||
              requestController.signal.aborted
            )
              return;
            streamRenderer.push(chunk);
          },
        }),
        requestController.signal,
      );
      if (!canContinue()) return;

      const answer: ChatPersistMessage = {
        role: "assistant",
        content: response.text,
        pairId,
        noteMetadata: LLMNoteMetadataService.fromResponse("chat", response),
        sourceLabel,
      };
      if (!finishTurn(answer)) return;
      renderQuickChatAnswer(aiMsgDiv, answer, streamRenderer);
      refreshThreadSelect();
      appendPairActions(pairWrapper, pairId, question, answer);
    } catch (err: any) {
      if (isChatAbortError(err, requestController.signal)) {
        recordStoppedTurn();
        return;
      }
      if (!isCurrentRequest()) return;
      finishTurn();
      ztoolkit.log("[AI-Butler] 快速追问发送失败:", err);
      aiMsgDiv.innerHTML = `<strong>${getString("itempane-assistant-label")}</strong> <span style="color: #f44336;">${getString("itempane-error", { args: { error: err?.message || getString("itempane-send-failed") } })}</span>`;
    } finally {
      requestController.signal.removeEventListener?.(
        "abort",
        recordStoppedTurn,
      );
      streamRenderer.dispose();
      const stateIsCurrent = isCurrentRequest();
      if (activeChatTurns.get(thread) === requestController) {
        activeChatTurns.delete(thread);
      }
      if (stateIsCurrent) {
        currentChatState.isChatting = false;
        currentChatState.abortController = null;
      }
      // 发送/停止按钮是共享 DOM：只要没有新的请求在跑就必须复位。
      // 旧实现在这里用 isCurrentRequest() 做唯一条件，一旦请求变“过期”
      // （切线程、换条目、或请求始终不结束），按钮就永远停在
      // “停止中…”且发送键保持禁用 —— 这就是“stop 按钮卡住”。
      if (!currentChatState.isChatting) {
        syncQuickChatThreadControls();
        sendBtn.textContent = "↑";
        sendBtn.title = getString("itempane-send");
        sendBtn.style.background = "#59c0bc";
        (sendBtn as HTMLButtonElement).disabled = false;
        stopBtn.style.display = "none";
        stopBtn.textContent = getString("itempane-stop");
        stopBtn.style.background = "#f44336";
        (stopBtn as HTMLButtonElement).disabled = false;
        (inputBox as HTMLTextAreaElement).disabled = false;
        // 只有当前请求才抢焦点：过期请求不得打断用户（#427）。
        const selected = getSelectedSidebarContext();
        if (
          stateIsCurrent &&
          messagesArea.isConnected &&
          selected?.body === owner
        ) {
          inputBox.focus();
        } else if (selected?.itemId === item.id && selected.body !== owner) {
          void sidebarChats.get(selected.body)?.sync();
        }
      }
    }
  });

  // Enter 发送，Shift+Enter 换行
  inputBox.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      if (currentChatState.isChatting) return;
      e.preventDefault();
      sendBtn.click();
    }
  });
}

async function confirmQuickChatNewConversation(
  doc: Document,
): Promise<{ ok: boolean; suppressFutureWarning: boolean }> {
  const host = doc.body || doc.documentElement;
  if (!host) return { ok: false, suppressFutureWarning: false };

  return new Promise((resolve) => {
    let resolved = false;
    const overlay = doc.createElement("div");
    overlay.style.cssText = `
      position: fixed;
      inset: 0;
      z-index: 100000;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: rgba(15, 23, 42, 0.28);
      box-sizing: border-box;
    `;

    const dialog = doc.createElement("div");
    dialog.style.cssText = `
      width: min(420px, calc(100vw - 32px));
      max-width: 100%;
      padding: 16px;
      border: 1px solid rgba(148, 163, 184, 0.32);
      border-radius: 14px;
      background: Canvas;
      color: CanvasText;
      box-shadow: 0 18px 45px rgba(15, 23, 42, 0.26);
      font-family: system-ui, -apple-system, sans-serif;
      box-sizing: border-box;
    `;
    overlay.appendChild(dialog);

    const finish = (ok: boolean, suppressFutureWarning = false): void => {
      if (resolved) return;
      resolved = true;
      doc.defaultView?.removeEventListener("keydown", onKeyDown, true);
      overlay.remove();
      resolve({ ok, suppressFutureWarning });
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    };
    doc.defaultView?.addEventListener("keydown", onKeyDown, true);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) finish(false);
    });

    const title = doc.createElement("div");
    title.textContent = getString("itempane-quick-chat-new-conversation-title");
    title.style.cssText = `
      font-size: 15px;
      font-weight: 700;
      margin-bottom: 8px;
    `;
    dialog.appendChild(title);

    const message = doc.createElement("div");
    message.textContent = getString(
      "itempane-quick-chat-new-conversation-message",
    );
    message.style.cssText = `
      font-size: 12px;
      line-height: 1.55;
      color: rgba(128, 128, 128, 0.98);
      margin-bottom: 12px;
    `;
    dialog.appendChild(message);

    const optionLabel = doc.createElement("label");
    optionLabel.style.cssText = `
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      margin-bottom: 14px;
      cursor: pointer;
      user-select: none;
    `;
    const dontRemindCheckbox = doc.createElement("input");
    dontRemindCheckbox.type = "checkbox";
    optionLabel.appendChild(dontRemindCheckbox);
    const optionText = doc.createElement("span");
    optionText.textContent = getString(
      "itempane-quick-chat-new-conversation-dont-remind",
    );
    optionLabel.appendChild(optionText);
    dialog.appendChild(optionLabel);

    const actions = doc.createElement("div");
    actions.style.cssText = `
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    `;

    const cancelBtn = doc.createElement("button");
    cancelBtn.textContent = getString("dialog-button-cancel");
    cancelBtn.style.cssText = `
      padding: 6px 12px;
      border: 1px solid rgba(148, 163, 184, 0.42);
      border-radius: 8px;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font-size: 12px;
    `;
    cancelBtn.addEventListener("click", () => finish(false));

    const confirmBtn = doc.createElement("button");
    confirmBtn.textContent = getString(
      "itempane-quick-chat-new-conversation-confirm",
    );
    confirmBtn.style.cssText = `
      padding: 6px 12px;
      border: none;
      border-radius: 8px;
      background: #59c0bc;
      color: white;
      cursor: pointer;
      font-size: 12px;
      font-weight: 700;
    `;
    confirmBtn.addEventListener("click", () =>
      finish(true, dontRemindCheckbox.checked),
    );

    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);
    dialog.appendChild(actions);
    host.appendChild(overlay);
    confirmBtn.focus();
  });
}

/**
 * 转义 HTML 字符（用于聊天显示）
 */
function escapeHtmlForChat(text: string): string {
  return sanitizeQuickChatDomString(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;")
    .replace(/\n/g, "<br/>");
}

function sanitizeQuickChatDomString(text: string): string {
  let result = "";
  const input = String(text ?? "");
  for (let index = 0; index < input.length; index++) {
    const code = input.charCodeAt(index);
    const isUnsafeControl =
      code <= 8 ||
      (code >= 11 && code <= 12) ||
      (code >= 14 && code <= 31) ||
      (code >= 127 && code <= 159);
    if (isUnsafeControl) continue;

    const isUnicodeNonCharacter =
      (code >= 0xfdd0 && code <= 0xfdef) || code === 0xfffe || code === 0xffff;
    if (isUnicodeNonCharacter) continue;

    if (code >= 0xd800 && code <= 0xdbff) {
      const next = input.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        result += input[index] + input[index + 1];
        index += 1;
      } else {
        result += "\uFFFD";
      }
      continue;
    }

    if (code >= 0xdc00 && code <= 0xdfff) {
      result += "\uFFFD";
      continue;
    }

    result += input[index];
  }
  return result;
}

function normalizeQuickChatXhtml(html: string): string {
  return html
    .replace(/&nbsp;/gi, "&#160;")
    .replace(
      /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b([^>]*)>/gi,
      (match, tagName: string, attributes: string) => {
        if (match.endsWith("/>")) return match;
        return `<${tagName}${attributes.replace(/\s*\/?\s*$/, "")}/>`;
      },
    );
}

function normalizeQuickChatMarkdownStructure(markdown: string): string {
  return String(markdown ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(
      /(^|\n)(\d+)\.\s+\*\*([^*\n]{2,80})\*\*\s*:?\s*(?=\n|$)/g,
      (_match, prefix: string, index: string, title: string) =>
        `${prefix}\n### ${index}. ${title.trim()}\n`,
    )
    .replace(
      /(^|\n)\*\*([^*\n]{2,80})\*\*\s*:?\s*(?=\n|$)/g,
      (_match, prefix: string, title: string) =>
        `${prefix}\n### ${title.trim()}\n`,
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function renderQuickChatMarkdown(markdown: string): string {
  const safeMarkdown = sanitizeQuickChatDomString(
    normalizeQuickChatMarkdownStructure(markdown),
  );
  try {
    return normalizeQuickChatXhtml(
      sanitizeQuickChatDomString(
        SummaryView.convertMarkdownToHTMLCore(safeMarkdown),
      ),
    );
  } catch (error) {
    ztoolkit.log("[AI-Butler] 快速追问渲染失败，已降级为纯文本:", error);
    return `<p>${escapeHtmlForChat(safeMarkdown)}</p>`;
  }
}

function buildQuickChatAssistantHtml(
  markdown: string,
  suffixHtml = "",
): string {
  return `<strong>${getString("itempane-assistant-label")}</strong><br/>${renderQuickChatMarkdown(markdown)}${suffixHtml}`;
}

function renderQuickChatAnswer(
  container: HTMLElement,
  answer: ChatPersistMessage,
  renderer?: StreamingMarkdownRenderer,
): void {
  const suffix = answer.stopped
    ? `<div style="color: #777; font-size: 11px; margin-top: 6px;">${getString(answer.content ? "itempane-stopped-note" : "itempane-stopped-empty")}</div>`
    : "";
  const markdown = answer.content;
  try {
    if (renderer) renderer.finalize(markdown, suffix);
    else container.innerHTML = buildQuickChatAssistantHtml(markdown, suffix);
  } catch (error) {
    ztoolkit.log(
      "[AI-Butler] 快速追问写入渲染结果失败，尝试清洗后重试:",
      error,
    );
    try {
      container.innerHTML = buildQuickChatAssistantHtml(
        sanitizeQuickChatDomString(markdown),
        sanitizeQuickChatDomString(suffix),
      );
    } catch (retryError) {
      ztoolkit.log(
        "[AI-Butler] 快速追问清洗后仍写入失败，已降级为纯文本:",
        retryError,
      );
      container.textContent = `${getString("itempane-assistant-label")}\n${sanitizeQuickChatDomString(markdown)}`;
    }
  }
}

async function copyQuickChatText(
  doc: Document,
  text: string,
): Promise<boolean> {
  const safeText = sanitizeQuickChatDomString(text).trim();
  if (!safeText) return false;

  const win = doc.defaultView as any;
  try {
    if (win?.navigator?.clipboard?.writeText) {
      await win.navigator.clipboard.writeText(safeText);
      return true;
    }
  } catch (error) {
    ztoolkit.log("[AI-Butler] 快速追问 Clipboard API 复制失败:", error);
  }

  try {
    const textarea = doc.createElement("textarea");
    textarea.value = safeText;
    textarea.setAttribute("readonly", "readonly");
    textarea.style.cssText = `
      position: fixed;
      left: -9999px;
      top: 0;
      opacity: 0;
    `;
    const copyHost = doc.body || doc.documentElement;
    if (!copyHost) return false;
    copyHost.appendChild(textarea);
    textarea.select();
    const copied = Boolean((doc as any).execCommand?.("copy"));
    textarea.remove();
    return copied;
  } catch (error) {
    ztoolkit.log("[AI-Butler] 快速追问 fallback 复制失败:", error);
    return false;
  }
}

/** 保存快速追问，与完整追问共用 AI 精读笔记。 */
async function saveChatPairToNote(
  item: Zotero.Item,
  pairId: string,
  userMessage: string,
  assistantMessage: string,
  metadata?: LLMNoteMetadata | null,
  sourceLabel = getString("itempane-quick-chat-source-label"),
): Promise<void> {
  await AiNoteService.appendFollowUpPair({
    item,
    pairId,
    userMessage,
    assistantMessage,
    metadata,
    sourceLabel,
  });
  scheduleSidebarRefresh("deepRead", item.id);
}

/**
 * 创建区块标题栏
 */
function createSectionHeader(
  doc: Document,
  title: string,
  color: string,
): HTMLElement {
  const header = doc.createElement("div");
  header.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    background: rgba(128, 128, 128, 0.1);
    cursor: pointer;
    user-select: none;
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
  `;

  const titleSpan = doc.createElement("span");
  titleSpan.style.cssText = `
    font-weight: 500;
    font-size: 12px;
    color: ${color};
    display: flex;
    align-items: center;
    gap: 6px;
  `;
  titleSpan.textContent = title;

  header.appendChild(titleSpan);
  return header;
}

/**
 * 创建高度调整手柄
 */
function createResizeHandle(
  doc: Document,
  target: HTMLElement,
  prefKey: string,
): HTMLElement {
  const resizeHandle = doc.createElement("div");
  resizeHandle.style.cssText = `
    height: 10px;
    background: linear-gradient(to bottom, transparent, rgba(0,0,0,0.03));
    cursor: ns-resize;
    display: flex;
    justify-content: center;
    align-items: center;
    border-top: 1px solid #eee;
  `;
  resizeHandle.innerHTML = `<span style="width: 30px; height: 3px; background: #ccc; border-radius: 2px;"></span>`;

  let isResizing = false;
  let startY = 0;
  let startHeight = 0;

  resizeHandle.addEventListener("mousedown", (e: MouseEvent) => {
    isResizing = true;
    startY = e.clientY;
    startHeight = target.offsetHeight;
    if (doc.body) doc.body.style.cursor = "ns-resize";
    e.preventDefault();
  });

  doc.addEventListener("mousemove", (e: MouseEvent) => {
    if (!isResizing) return;
    const deltaY = e.clientY - startY;
    const newHeight = Math.max(50, startHeight + deltaY);
    target.style.height = `${newHeight}px`;
  });

  doc.addEventListener("mouseup", () => {
    if (isResizing) {
      isResizing = false;
      if (doc.body) doc.body.style.cursor = "";
      const currentHeight = target.offsetHeight;
      setPref(prefKey as any, String(currentHeight) as any);
    }
  });

  return resizeHandle;
}

async function resolveSidebarSummaryNote(
  item: Zotero.Item,
  kind: AiNoteKind = "summary",
): Promise<SidebarSummaryNote | null> {
  const record = await AiNoteService.findNoteRecord(item, kind);
  return record ? { note: record.note, rawHtml: record.rawHtml } : null;
}

function getNoteKindFromElement(element: HTMLElement): AiNoteKind {
  return element.dataset.aiNoteKind === "deepRead" ? "deepRead" : "summary";
}

export function getSidebarNoteElementId(
  baseId: string,
  kind: AiNoteKind,
): string {
  return kind === "summary" ? baseId : `${baseId}-${kind}`;
}

export function getSidebarNoteHeightPrefKey(kind: AiNoteKind): string {
  return kind === "summary" ? "sidebarNoteHeight" : "sidebarDeepReadHeight";
}

export function getSidebarNoteCollapsedPrefKey(kind: AiNoteKind): string {
  return kind === "summary"
    ? "sidebarNoteCollapsed"
    : "sidebarDeepReadCollapsed";
}

export function getSidebarMetadataSelectionKey(
  itemId: number,
  noteId: number,
  kind: AiNoteKind,
): string {
  return `${kind}:${itemId}:${noteId}`;
}

/** Resolve only the version this pane displayed when the action started. */
async function resolveSidebarNoteAction(
  item: Zotero.Item,
  noteContent: HTMLElement,
  kind: AiNoteKind,
) {
  const view = sidebarNoteViews.get(noteContent);
  if (!view?.selection || view.loading) return null;
  const { noteId, blockId } = view.selection;
  const resolved = await resolveSidebarSummaryNote(item, kind);
  if (
    !noteContent.isConnected ||
    sidebarNoteViews.get(noteContent) !== view ||
    sidebarNoteEdits.has(noteContent)
  )
    return null;

  if (resolved?.note.id === noteId) {
    const blocks = getDisplaySummaryBlocks(
      LLMNoteMetadataService.parseSummaryBlocks(resolved.rawHtml),
    );
    const matches = blocks.filter((block) => block.blockId === blockId);
    if (
      (matches.length === 1 || (blockId === null && blocks.length === 0)) &&
      LLMNoteMetadataService.stripSidebarMetadata(
        matches[0]?.content ?? resolved.rawHtml,
      ) === view.displayedContent
    ) {
      return { ...resolved, selectedBlock: matches[0], view };
    }
  }

  // Never apply the original click to a fallback version after reloading.
  const doc = noteContent.ownerDocument;
  if (doc) await loadNoteContent(doc, item, noteContent, kind);
  setSidebarNoteEditStatus(
    noteContent,
    getString("itempane-note-selection-changed"),
    "#d32f2f",
    kind,
  );
  return null;
}

function hideSidebarMetadataMenu(
  noteContent: HTMLElement,
  kind: AiNoteKind = "summary",
): void {
  const menu = getNoteControl<HTMLElement>(
    noteContent,
    "ai-butler-note-metadata-menu",
    kind,
  );
  if (menu) menu.style.display = "none";
}

function hideSidebarMetadataPicker(
  noteContent: HTMLElement,
  kind: AiNoteKind = "summary",
): void {
  const picker = getNoteControl<HTMLElement>(
    noteContent,
    "ai-butler-note-metadata-picker",
    kind,
  );
  const selector = getNoteControl<HTMLSelectElement>(
    noteContent,
    "ai-butler-note-metadata-selector",
    kind,
  );
  const menu = getNoteControl<HTMLElement>(
    noteContent,
    "ai-butler-note-metadata-menu",
    kind,
  );
  if (selector) {
    selector.innerHTML = "";
    selector.onchange = null;
  }
  if (menu) {
    menu.innerHTML = "";
    menu.style.display = "none";
  }
  if (picker) picker.style.display = "none";
}

function getSummaryBlockShortLabel(
  block: ReturnType<typeof LLMNoteMetadataService.parseSummaryBlocks>[number],
): string {
  if (!block.metadata) return getString("itempane-note-model-not-recorded");
  const provider =
    block.metadata.providerName || getString("llm-metadata-unknown-provider");
  const model =
    block.metadata.modelId || getString("llm-metadata-unknown-model");
  return `${provider} / ${model}`;
}

function updateSidebarMetadataButtonLabel(
  noteContent: HTMLElement,
  kind: AiNoteKind,
  selectedIndex: number,
  total: number,
  block: ReturnType<typeof LLMNoteMetadataService.parseSummaryBlocks>[number],
): void {
  const button = getNoteControl<HTMLButtonElement>(
    noteContent,
    "ai-butler-note-metadata-button",
    kind,
  );
  if (!button) return;

  button.textContent = getString("itempane-note-selector-label", {
    args: { current: selectedIndex + 1, total },
  });
  button.title = getSummaryBlockShortLabel(block);
}

function normalizeEditableNoteHtml(html: string): string {
  return html.trim();
}

function hasRenderableSidebarHtml(html: string): boolean {
  return (
    html
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
      .replace(/<!--[^]*?-->/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/\s+/g, "")
      .trim().length > 0
  );
}

function getDisplaySummaryBlocks(
  blocks: ReturnType<typeof LLMNoteMetadataService.parseSummaryBlocks>,
): ReturnType<typeof LLMNoteMetadataService.parseSummaryBlocks> {
  return blocks.filter(
    (block) =>
      block.kind === "metadata" || hasRenderableSidebarHtml(block.content),
  );
}

function readSidebarSummarySelectionMap(): Record<string, string> {
  try {
    const raw = String(getPref(SIDEBAR_SUMMARY_SELECTION_PREF) || "{}");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function getSavedSidebarSummaryBlockId(
  itemId: number,
  noteId: number,
  kind: AiNoteKind = "summary",
): string | null {
  const selections = readSidebarSummarySelectionMap();
  return (
    selections[getSidebarMetadataSelectionKey(itemId, noteId, kind)] ||
    (kind === "summary" ? selections[`${itemId}:${noteId}`] : null) ||
    null
  );
}

function saveSidebarSummaryBlockSelection(
  itemId: number,
  noteId: number,
  kind: AiNoteKind,
  blockId: string,
): void {
  try {
    const selections = readSidebarSummarySelectionMap();
    selections[getSidebarMetadataSelectionKey(itemId, noteId, kind)] = blockId;
    setPref(SIDEBAR_SUMMARY_SELECTION_PREF, JSON.stringify(selections) as any);
  } catch (err) {
    ztoolkit.log("[AI-Butler] Failed to save sidebar model selection:", err);
  }
}

function resolveDefaultSummaryBlockIndex(
  blocks: ReturnType<typeof LLMNoteMetadataService.parseSummaryBlocks>,
  savedBlockId: string | null,
): number {
  if (savedBlockId) {
    const savedIndex = blocks.findIndex(
      (block) => block.blockId === savedBlockId,
    );
    if (savedIndex >= 0) return savedIndex;
  }

  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].kind === "metadata") return i;
  }

  return Math.max(0, blocks.length - 1);
}

function repairHtmlFragmentWithHtmlParser(doc: Document, html: string): string {
  try {
    const mainWin: any =
      Zotero && (Zotero as any).getMainWindow
        ? (Zotero as any).getMainWindow()
        : (globalThis as any);
    const implementation: any =
      mainWin?.document?.implementation || doc.implementation;
    const createHTMLDocument: any = implementation?.createHTMLDocument;
    if (typeof createHTMLDocument !== "function") return html;

    const htmlDoc: Document = createHTMLDocument.call(implementation, "");
    const container = htmlDoc.createElement("div");
    container.innerHTML = html;
    return container.innerHTML;
  } catch (err) {
    ztoolkit.log("[AI-Butler] 修复侧边栏 HTML 片段失败:", err);
    return html;
  }
}

function normalizeHtmlFragmentForXhtml(doc: Document, html: string): string {
  const repaired = repairHtmlFragmentWithHtmlParser(doc, html);
  return repaired
    .replace(/<hr\s*(?:([^>/]*))?>/gi, "<hr $1/>")
    .replace(/<br\s*(?:([^>/]*))?>/gi, "<br $1/>")
    .replace(/<(img|input|meta|link)\b([^>]*?)\/?\s*>/gi, "<$1$2/>")
    .replace(/\s+\/>/g, "/>")
    .replace(/&nbsp;/gi, "&#160;")
    .replace(new RegExp("<(?=[^a-zA-Z/?!])", "g"), "&lt;");
}

/** Omit the generated note title from the preview, preserving stored HTML. */
function hideSidebarNoteTitle(doc: Document, html: string): string {
  try {
    const htmlDoc = doc.implementation.createHTMLDocument("");
    const container = htmlDoc.createElement("div");
    container.innerHTML = html;

    const heading = container.querySelector("h1, h2");
    const headingText = (heading?.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    if (
      /^AI\s*(?:(?:Butler|管家)\s*[-–—:：]\s*)?(?:Summary|Deep Reading|总结|精读)\s*[-–—:：]/i.test(
        headingText,
      )
    ) {
      heading?.remove();
    }

    return container.innerHTML;
  } catch (err) {
    ztoolkit.log("[AI-Butler] 隐藏侧边栏笔记标题失败:", err);
    return html;
  }
}

async function startSidebarNoteEdit(
  doc: Document,
  item: Zotero.Item,
  noteContent: HTMLElement,
): Promise<void> {
  try {
    if (sidebarNoteEdits.has(noteContent)) return;

    const noteKind = getNoteKindFromElement(noteContent);
    const resolvedNote = await resolveSidebarNoteAction(
      item,
      noteContent,
      noteKind,
    );
    if (!resolvedNote || sidebarNoteEdits.has(noteContent)) return;
    const { rawHtml: rawNoteHtml, selectedBlock } = resolvedNote;
    const editableHtml = LLMNoteMetadataService.stripSidebarMetadata(
      selectedBlock ? selectedBlock.content : rawNoteHtml,
    );
    const safeEditableHtml = normalizeHtmlFragmentForXhtml(doc, editableHtml);

    sidebarNoteEdits.set(noteContent, {
      itemId: item.id,
      noteId: resolvedNote.note.id,
      noteKind,
      blockId: selectedBlock?.blockId || null,
      originalRawHtml: rawNoteHtml,
      originalDateModified: String(
        (resolvedNote.note as any).dateModified || "",
      ),
      isSaving: false,
    });

    noteContent.innerHTML = safeEditableHtml || "<p><br/></p>";
    noteContent.contentEditable = "true";
    noteContent.dataset.aiButlerEditMode = "true";
    bindSidebarNoteEditEventGuards(noteContent);
    noteContent.style.outline = "1px solid rgba(89, 192, 188, 0.7)";
    noteContent.style.background = "rgba(89, 192, 188, 0.06)";
    noteContent.style.borderRadius = "4px";
    noteContent.style.minHeight = "100%";
    updateSidebarNoteEditControls(
      noteContent,
      "editing",
      getString("itempane-note-editing"),
      undefined,
      noteKind,
    );

    try {
      noteContent.focus();
    } catch {
      // ignore focus errors in Zotero/XUL documents
    }
  } catch (err: any) {
    ztoolkit.log("[AI-Butler] 进入侧边栏笔记编辑失败:", err);
    updateSidebarNoteEditControls(
      noteContent,
      "preview",
      getString("itempane-note-edit-failed", {
        args: { message: String(err?.message || err) },
      }),
      "#d32f2f",
      getNoteKindFromElement(noteContent),
    );
  }
}

async function saveSidebarNoteEdit(
  doc: Document,
  item: Zotero.Item,
  noteContent: HTMLElement,
): Promise<void> {
  const editState = sidebarNoteEdits.get(noteContent);
  if (!editState || editState.itemId !== item.id || editState.isSaving) return;
  const noteKind = editState.noteKind;

  editState.isSaving = true;
  updateSidebarNoteEditControls(
    noteContent,
    "saving",
    getString("itempane-note-saving"),
    undefined,
    noteKind,
  );

  try {
    const latestNote = await Zotero.Items.getAsync(editState.noteId);
    if (!latestNote) {
      throw new Error(getString("itempane-note-edit-missing"));
    }

    const latestHtml: string = (latestNote as any).getNote?.() || "";
    const latestDateModified = String((latestNote as any).dateModified || "");
    if (latestHtml !== editState.originalRawHtml) {
      throw new Error(getString("itempane-note-stale-error"));
    }
    if (
      latestDateModified &&
      editState.originalDateModified &&
      latestDateModified !== editState.originalDateModified
    ) {
      ztoolkit.log(
        "[AI-Butler] AI note dateModified changed but HTML is unchanged; saving sidebar edits.",
      );
    }

    const editedHtml = normalizeEditableNoteHtml(String(noteContent.innerHTML));
    if (editState.blockId) {
      const latestBlocks = getDisplaySummaryBlocks(
        LLMNoteMetadataService.parseSummaryBlocks(latestHtml),
      );
      const expectedBlock = latestBlocks.find(
        (block) => block.blockId === editState.blockId,
      );
      if (!expectedBlock) {
        throw new Error(getString("itempane-note-edit-structure-changed"));
      }
    }

    const nextHtml = editState.blockId
      ? LLMNoteMetadataService.replaceSummaryBlockContent(
          latestHtml,
          editState.blockId,
          editedHtml,
        )
      : editedHtml;

    (latestNote as any).setNote(nextHtml);
    await (latestNote as any).saveTx();
    scheduleSidebarRefresh(noteKind, item.id, noteContent);

    if (finishSidebarNoteEdit(noteContent, editState)) return;
    updateSidebarNoteEditControls(
      noteContent,
      "preview",
      getString("itempane-note-saved"),
      "#4caf50",
      noteKind,
    );
    noteContent.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-refreshing")}</div>`;
    await loadNoteContent(doc, item, noteContent, noteKind);
    setSidebarNoteEditStatus(
      noteContent,
      getString("itempane-note-saved"),
      "#4caf50",
      noteKind,
    );
    setTimeout(() => {
      if (!sidebarNoteEdits.has(noteContent)) {
        setSidebarNoteEditStatus(noteContent, "", undefined, noteKind);
      }
    }, 1500);
  } catch (err: any) {
    ztoolkit.log("[AI-Butler] 保存侧边栏笔记失败:", err);
    editState.isSaving = false;
    updateSidebarNoteEditControls(
      noteContent,
      "editing",
      err?.message || getString("itempane-note-save-failed"),
      "#d32f2f",
      noteKind,
    );
  }
}

function cancelSidebarNoteEdit(
  doc: Document,
  item: Zotero.Item,
  noteContent: HTMLElement,
): void {
  const editState = sidebarNoteEdits.get(noteContent);
  if (!editState || editState.itemId !== item.id || editState.isSaving) return;
  const noteKind = editState.noteKind;

  if (finishSidebarNoteEdit(noteContent, editState)) return;
  updateSidebarNoteEditControls(
    noteContent,
    "preview",
    getString("itempane-note-cancelled"),
    undefined,
    noteKind,
  );
  noteContent.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-restoring")}</div>`;
  void loadNoteContent(doc, item, noteContent, noteKind);
}

async function deleteSidebarSummaryBlock(
  doc: Document,
  item: Zotero.Item,
  noteContent: HTMLElement,
): Promise<void> {
  if (sidebarNoteEdits.has(noteContent)) {
    setSidebarNoteEditStatus(
      noteContent,
      getString("itempane-note-editing-cannot-delete"),
      "#d32f2f",
      getNoteKindFromElement(noteContent),
    );
    return;
  }

  try {
    const noteKind = getNoteKindFromElement(noteContent);
    const resolvedNote = await resolveSidebarNoteAction(
      item,
      noteContent,
      noteKind,
    );
    if (!resolvedNote) return;
    const { selectedBlock } = resolvedNote;
    if (!selectedBlock) {
      updateSidebarNoteEditControls(
        noteContent,
        "missing",
        getString("itempane-note-no-deletable-summary"),
        undefined,
        noteKind,
      );
      return;
    }

    const label =
      LLMNoteMetadataService.formatSummaryBlockSelectorLabel(selectedBlock);
    const ok = Services.prompt.confirm(
      Zotero.getMainWindow() as any,
      getString("itempane-delete-summary-title"),
      getString("itempane-delete-summary-confirm", { args: { label } }),
    );
    if (!ok) return;

    const latestNote = await Zotero.Items.getAsync(resolvedNote.note.id);
    if (
      !noteContent.isConnected ||
      sidebarNoteViews.get(noteContent) !== resolvedNote.view ||
      sidebarNoteEdits.has(noteContent)
    )
      return;
    if (!latestNote) {
      throw new Error(getString("itempane-note-edit-missing"));
    }

    const latestHtml: string = (latestNote as any).getNote?.() || "";
    const latestBlocks = getDisplaySummaryBlocks(
      LLMNoteMetadataService.parseSummaryBlocks(latestHtml),
    );
    const matches = latestBlocks.filter(
      (block) => block.blockId === selectedBlock.blockId,
    );
    const [latestBlock] = matches;
    if (matches.length !== 1 || latestBlock.content !== selectedBlock.content) {
      throw new Error(getString("itempane-note-delete-structure-changed"));
    }

    const nextHtml = LLMNoteMetadataService.removeSummaryBlock(
      latestHtml,
      selectedBlock.blockId,
    );
    if (!LLMNoteMetadataService.hasSummaryBlocks(nextHtml)) {
      await (latestNote as any).eraseTx?.();
      scheduleSidebarRefresh(noteKind, item.id, noteContent);
      hideSidebarMetadataPicker(noteContent, noteKind);
      noteContent.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-refreshing")}</div>`;
      await loadNoteContent(doc, item, noteContent, noteKind);
      setSidebarNoteEditStatus(
        noteContent,
        getString("itempane-note-deleted-kind", {
          args: { kind: getSidebarNoteKindLabel(noteKind) },
        }),
        "#4caf50",
        noteKind,
      );
      return;
    }

    (latestNote as any).setNote(nextHtml);
    await (latestNote as any).saveTx();

    scheduleSidebarRefresh(noteKind, item.id, noteContent);
    const remaining = getDisplaySummaryBlocks(
      LLMNoteMetadataService.parseSummaryBlocks(nextHtml),
    );
    const nextBlock =
      remaining[
        Math.min(latestBlocks.indexOf(latestBlock), remaining.length - 1)
      ];

    noteContent.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-status-refreshing")}</div>`;
    await loadNoteContent(doc, item, noteContent, noteKind, {
      noteId: resolvedNote.note.id,
      blockId: nextBlock?.blockId ?? null,
    });
    setSidebarNoteEditStatus(
      noteContent,
      getString("itempane-note-deleted-current-summary"),
      "#4caf50",
      noteKind,
    );
  } catch (err: any) {
    ztoolkit.log("[AI-Butler] 删除侧边栏总结失败:", err);
    updateSidebarNoteEditControls(
      noteContent,
      "preview",
      err?.message || getString("itempane-note-delete-failed"),
      "#d32f2f",
      getNoteKindFromElement(noteContent),
    );
  }
}

/**
 * 异步加载笔记内容
 */
async function loadNoteContent(
  doc: Document,
  item: Zotero.Item,
  noteContent: HTMLElement,
  noteKind: AiNoteKind = "summary",
  preferred?: SidebarNoteSelection,
): Promise<void> {
  if (sidebarNoteEdits.has(noteContent)) {
    setSidebarNoteEditStatus(
      noteContent,
      getString("itempane-note-editing-skip-refresh"),
      undefined,
      noteKind,
    );
    return;
  }

  const view = {
    selection: preferred ?? sidebarNoteViews.get(noteContent)?.selection,
    displayedContent: undefined as string | undefined,
    loading: true,
  };
  sidebarNoteViews.set(noteContent, view);
  const isCurrent = () =>
    noteContent.isConnected &&
    sidebarNoteViews.get(noteContent) === view &&
    !sidebarNoteEdits.has(noteContent);
  try {
    resetSidebarNoteContentEditMode(noteContent);
    let aiNoteContent = "";
    const resolvedNote = await resolveSidebarSummaryNote(item, noteKind);

    if (!isCurrent()) return;

    if (!resolvedNote) {
      view.selection = undefined;
      hideSidebarMetadataPicker(noteContent, noteKind);
      noteContent.innerHTML = `
        <div style="text-align: center; color: #9e9e9e; padding: 16px;">
          <div style="font-size: 24px; margin-bottom: 8px;">📄</div>
          <div>${getString("itempane-note-empty-kind", { args: { kind: getSidebarNoteKindLabel(noteKind) } })}</div>
        </div>
      `;
      updateSidebarNoteEditControls(
        noteContent,
        "missing",
        "",
        undefined,
        noteKind,
      );
      return;
    }

    updateSidebarNoteEditControls(
      noteContent,
      "preview",
      "",
      undefined,
      noteKind,
    );
    let rawNoteHtml: string = resolvedNote.rawHtml;
    const guardedNoteHtml = addZoteroNoteOverflowGuards(rawNoteHtml);
    if (guardedNoteHtml !== rawNoteHtml) {
      rawNoteHtml = guardedNoteHtml;
      try {
        (resolvedNote.note as any).setNote?.(guardedNoteHtml);
        await (resolvedNote.note as any).saveTx?.();
      } catch (error) {
        ztoolkit.log("[AI-Butler] 修复 AI 笔记溢出样式失败:", error);
      }
    }
    if (!isCurrent()) return;
    const summaryBlocks = getDisplaySummaryBlocks(
      LLMNoteMetadataService.parseSummaryBlocks(rawNoteHtml),
    );
    const noteId = resolvedNote.note.id;
    const selectedBlockIndex = resolveDefaultSummaryBlockIndex(
      summaryBlocks,
      view.selection?.noteId === noteId
        ? view.selection.blockId
        : getSavedSidebarSummaryBlockId(item.id, noteId, noteKind),
    );
    const selectedBlock = summaryBlocks[selectedBlockIndex];
    view.selection = { noteId, blockId: selectedBlock?.blockId ?? null };
    const metadataSelector = getNoteControl<HTMLSelectElement>(
      noteContent,
      "ai-butler-note-metadata-selector",
      noteKind,
    );
    if (metadataSelector && summaryBlocks.length > 0) {
      const metadataPicker = getNoteControl<HTMLElement>(
        noteContent,
        "ai-butler-note-metadata-picker",
        noteKind,
      );
      const metadataMenu = getNoteControl<HTMLElement>(
        noteContent,
        "ai-butler-note-metadata-menu",
        noteKind,
      );
      metadataSelector.innerHTML = "";
      metadataSelector.onchange = null;
      if (metadataMenu) {
        metadataMenu.innerHTML = "";
      }

      const selectSummaryBlock = (index: number) => {
        if (sidebarNoteEdits.has(noteContent)) {
          setSidebarNoteEditStatus(
            noteContent,
            getString("itempane-note-editing-cannot-switch-model"),
            undefined,
            noteKind,
          );
          return;
        }
        const selected = summaryBlocks[index];
        if (!selected || !isCurrent()) return;
        metadataSelector.value = selected.blockId;
        saveSidebarSummaryBlockSelection(
          item.id,
          resolvedNote.note.id,
          noteKind,
          selected.blockId,
        );
        hideSidebarMetadataMenu(noteContent, noteKind);
        updateSidebarMetadataButtonLabel(
          noteContent,
          noteKind,
          index,
          summaryBlocks.length,
          selected,
        );
        noteContent.innerHTML = `<div style="color: #999; text-align: center; padding: 10px;">${getString("itempane-note-switching-model")}</div>`;
        void loadNoteContent(doc, item, noteContent, noteKind, {
          noteId,
          blockId: selected.blockId,
        });
      };

      summaryBlocks.forEach((block, index) => {
        const label =
          LLMNoteMetadataService.formatSummaryBlockSelectorLabel(block);
        const tooltip = LLMNoteMetadataService.formatSummaryBlockTooltip(block);
        const option = doc.createElement("option");
        option.value = block.blockId;
        option.textContent = label;
        option.title = tooltip;
        metadataSelector.appendChild(option);

        if (metadataMenu) {
          const itemButton = doc.createElement("button");
          itemButton.type = "button";
          itemButton.title = tooltip;
          itemButton.style.cssText = `
            display: grid;
            grid-template-columns: auto minmax(0, 1fr);
            column-gap: 10px;
            align-items: center;
            width: 100%;
            min-height: 38px;
            padding: 8px 10px;
            border: 0;
            border-radius: 8px;
            background: ${index === selectedBlockIndex ? "rgba(89, 192, 188, 0.14)" : "transparent"};
            color: inherit;
            cursor: pointer;
            font-size: 12px;
            line-height: 1.45;
            text-align: left;
          `;

          const countLine = doc.createElement("span");
          countLine.textContent = `${index + 1}/${summaryBlocks.length}`;
          countLine.style.cssText = `
            min-width: 32px;
            font-weight: 800;
            line-height: 1.45;
            color: #59c0bc;
          `;
          const labelLine = doc.createElement("span");
          labelLine.textContent = label;
          labelLine.style.cssText = `
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            line-height: 1.45;
            opacity: 0.86;
          `;
          itemButton.appendChild(countLine);
          itemButton.appendChild(labelLine);
          itemButton.addEventListener("click", (event: Event) => {
            event.stopPropagation();
            selectSummaryBlock(index);
          });
          metadataMenu.appendChild(itemButton);
        }
      });

      metadataSelector.value = selectedBlock.blockId;
      metadataSelector.title =
        LLMNoteMetadataService.formatSummaryBlockTooltip(selectedBlock);
      if (metadataPicker) {
        metadataPicker.style.display = "inline-flex";
      }
      updateSidebarMetadataButtonLabel(
        noteContent,
        noteKind,
        selectedBlockIndex,
        summaryBlocks.length,
        selectedBlock,
      );
    } else {
      hideSidebarMetadataPicker(noteContent, noteKind);
    }

    aiNoteContent = selectedBlock?.content ?? rawNoteHtml;
    aiNoteContent = LLMNoteMetadataService.stripSidebarMetadata(aiNoteContent);
    view.displayedContent = aiNoteContent;

    // 加载主题 CSS
    const { themeManager } = await import("./themeManager");
    const themeCss = await themeManager.loadThemeCss();
    const katexCss = await themeManager.loadKatexCss();
    const adaptedCss = themeManager.adaptCssForSidebar(themeCss);

    if (!isCurrent()) return;

    // 注入样式
    let styleEl = doc.getElementById(
      "ai-butler-note-theme",
    ) as HTMLStyleElement;
    if (!styleEl) {
      styleEl = doc.createElement("style");
      styleEl.id = "ai-butler-note-theme";
      const insertTarget = doc.body || doc.documentElement;
      if (insertTarget) {
        insertTarget.appendChild(styleEl);
      }
    }
    styleEl.textContent =
      katexCss + "\n" + adaptedCss + "\n" + SIDEBAR_NOTE_OVERFLOW_GUARD_CSS;

    /**
     * 清理 LaTeX 公式中的 HTML 标签
     * LLM 有时会在公式中输出 <br> 等 HTML 标签，需要在渲染前移除
     */
    const cleanLatex = (latex: string): string => {
      return normalizeLatexForKatex(latex)
        .replace(/<br\s*\/?>/gi, " ") // <br> or <br/> -> 空格
        .replace(/<\/?(?:span|br|p|div|em|strong|code|sup|sub)\b[^>]*>/gi, ""); // 移除常见 HTML 标签，保留 LaTeX 比较符号
    };

    // Only Zotero's native <pre class="math"> denotes a formula. Keep code
    // and other preformatted text out of all legacy delimiter replacements.
    const renderPreformatted = (element: string): string => {
      const pre = /^<pre\b([^>]*)>([\s\S]*)<\/pre>$/i.exec(element);
      const classes = pre?.[1].match(/\sclass\s*=\s*(["'])(.*?)\1/i)?.[2];
      if (!pre || !classes?.split(/\s+/).includes("math")) return element;
      const innerContent = pre[2];
      const unescaped = decodeMathHtmlEntities(innerContent).trim();
      const latex = stripMathDelimiters(unescaped);
      try {
        const rendered = katex.renderToString(cleanLatex(latex), {
          throwOnError: false,
          displayMode: true,
          output: "html",
          trust: true,
          strict: false,
        });
        return `<div class="katex-scroll-container" style="display:block;width:100%;max-width:100%;min-width:0;overflow-x:auto;overflow-y:hidden;contain:inline-size;"><div class="katex-display">${rendered}</div></div>`;
      } catch {
        return `<code>${innerContent}</code>`;
      }
    };

    // Pre-render LaTeX formulas BEFORE XML validation
    // This prevents LaTeX syntax (like \begin{cases}) from causing XML parsing errors
    const renderLatexFormulas = (content: string): string => {
      let result = content;

      result = result.replace(
        /<p\b([^>]*)>\s*(<span\b([^>]*)class="[^"]*\bmath\b[^"]*"([^>]*)>)/g,
        (
          match: string,
          paragraphAttrs: string,
          spanOpen: string,
          beforeClassAttrs: string,
          afterClassAttrs: string,
        ) => {
          if (
            /text-align\s*:\s*center/i.test(paragraphAttrs) &&
            !/\bdata-ai-butler-display-math\s*=/i.test(spanOpen)
          ) {
            return match.replace(
              spanOpen,
              `<span${beforeClassAttrs}class="math"${afterClassAttrs} data-ai-butler-display-math="true">`,
            );
          }
          return match;
        },
      );

      // 1. Render Zotero native format: <span class="math">...</span> (contains $...$ or $$...$$)
      result = result.replace(
        /<span\b([^>]*)class="[^"]*\bmath\b[^"]*"([^>]*)>([\s\S]*?)<\/span>/g,
        (
          _match: string,
          beforeClassAttrs: string,
          afterClassAttrs: string,
          innerContent: string,
        ) => {
          // content might be $x$ or $$x$$ or escaped HTML
          const unescaped = decodeMathHtmlEntities(innerContent);

          const trimmed = unescaped.trim();
          const mathAttrs = `${beforeClassAttrs} ${afterClassAttrs}`;
          const isMarkedDisplay =
            /\bdata-ai-butler-display-math\s*=\s*["']true["']/i.test(mathAttrs);

          // Check for block formula markers
          // 1. Double dollar signs $$...$$
          // 2. Single dollar sign with \displaystyle (Zotero native block format)
          const isDoubleDollar =
            trimmed.startsWith("$$") && trimmed.endsWith("$$");
          const isSingleDollar =
            trimmed.startsWith("$") && trimmed.endsWith("$");
          const hasDisplayStyle = trimmed.includes("\\displaystyle");

          const rawLatex = stripMathDelimiters(trimmed);
          const isTaggedDisplay = requiresDisplayMath(rawLatex);
          const isBlock =
            isMarkedDisplay ||
            isDoubleDollar ||
            (isSingleDollar && (hasDisplayStyle || isTaggedDisplay));

          if (isBlock) {
            // Removing delimiters
            const latex = isDoubleDollar
              ? trimmed.slice(2, -2)
              : trimmed.slice(1, -1);

            try {
              const rendered = katex.renderToString(cleanLatex(latex), {
                throwOnError: false,
                displayMode: true,
                output: "html",
                trust: true,
                strict: false,
              });
              return `<div class="katex-scroll-container" style="display:block;width:100%;max-width:100%;min-width:0;overflow-x:auto;overflow-y:hidden;contain:inline-size;"><div class="katex-display">${rendered}</div></div>`;
            } catch {
              return `<code>${innerContent}</code>`;
            }
          } else if (isSingleDollar) {
            const latex = trimmed.slice(1, -1);
            const isTaggedDisplay = requiresDisplayMath(latex);
            try {
              const rendered = katex.renderToString(cleanLatex(latex), {
                throwOnError: false,
                displayMode: isTaggedDisplay ? true : false, // inline
                output: "html",
                trust: true,
                strict: false,
              });
              if (isTaggedDisplay) {
                return `<div class="katex-scroll-container" style="display:block;width:100%;max-width:100%;min-width:0;overflow-x:auto;overflow-y:hidden;contain:inline-size;"><div class="katex-display">${rendered}</div></div>`;
              }
              return `<span class="katex-inline">${rendered}</span>`;
            } catch {
              return `<code>${innerContent}</code>`;
            }
          }

          // plain text inside span.math? just return as is
          return _match;
        },
      );

      // 3. Render legacy block formulas $$...$$ (backward compatibility)
      result = result.replace(
        /\$\$([\s\S]*?)\$\$/g,
        (_match: string, formula: string) => {
          try {
            const rendered = katex.renderToString(
              cleanLatex(decodeMathHtmlEntities(formula.trim())),
              {
                throwOnError: false,
                displayMode: true,
                output: "html",
                trust: true,
                strict: false,
              },
            );
            return `<div class="katex-scroll-container" style="display:block;width:100%;max-width:100%;min-width:0;overflow-x:auto;overflow-y:hidden;contain:inline-size;"><div class="katex-display">${rendered}</div></div>`;
          } catch {
            // Render failed, escape the formula for safe display
            const escaped = formula
              .replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;");
            return `<code>$$${escaped}$$</code>`;
          }
        },
      );

      // 4. Render legacy inline formulas $...$ (backward compatibility)
      result = replaceInlineMath(result, (formula) => {
        try {
          const latex = decodeMathHtmlEntities(formula.trim());
          const isTaggedDisplay = requiresDisplayMath(latex);
          const rendered = katex.renderToString(cleanLatex(latex), {
            throwOnError: false,
            displayMode: isTaggedDisplay ? true : false,
            output: "html",
            trust: true,
            strict: false,
          });
          if (isTaggedDisplay) {
            return `<div class="katex-scroll-container" style="display:block;width:100%;max-width:100%;min-width:0;overflow-x:auto;overflow-y:hidden;contain:inline-size;"><div class="katex-display">${rendered}</div></div>`;
          }
          return `<span class="katex-inline">${rendered}</span>`;
        } catch {
          // Render failed, escape the formula for safe display
          const escaped = formula
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
          return `<code>$${escaped}$</code>`;
        }
      });

      return result;
    };

    const previewContent = hideSidebarNoteTitle(doc, aiNoteContent);

    const latexRenderedContent = previewContent
      .split(/(<code\b[\s\S]*?<\/code>|<pre\b[\s\S]*?<\/pre>)/gi)
      .map((part, index) =>
        index % 2 ? renderPreformatted(part) : renderLatexFormulas(part),
      )
      .join("");

    const sanitizedContent = normalizeHtmlFragmentForXhtml(
      doc,
      latexRenderedContent,
    );

    // 3. Validate with DOMParser
    const parser = new DOMParser();
    const docTest = parser.parseFromString(
      `<div>${sanitizedContent}</div>`,
      "application/xhtml+xml",
    );
    const parserError = docTest.querySelector("parsererror");

    if (parserError) {
      // Extract error details
      const errorText =
        parserError.textContent || getString("itempane-note-xml-parse-unknown");
      const serializer = new XMLSerializer();
      const errorHtml = serializer.serializeToString(parserError);

      // Try to parse line and column from error message
      const locationMatch = errorHtml.match(/Line Number (\d+), Column (\d+)/i);
      let errorLocation = "";
      let errorContext = "";

      if (locationMatch) {
        const line = parseInt(locationMatch[1], 10);
        const col = parseInt(locationMatch[2], 10);
        errorLocation = getString("itempane-note-xml-location", {
          args: { line, column: col },
        });

        const lines = sanitizedContent.split(/\r?\n/);
        const errorLineIndex = Math.max(0, line - 1);
        if (lines[errorLineIndex]) {
          errorContext = lines[errorLineIndex].substring(
            Math.max(0, col - 50),
            col + 50,
          );
        } else {
          errorContext = sanitizedContent.substring(
            Math.max(0, line * 50 + col - 50),
            line * 50 + col + 50,
          );
        }
      }

      ztoolkit.log(
        `[AI-Butler] XML Parsing Error: ${errorText}`,
        errorLocation,
      );

      // Helper to escape HTML special chars for safe display
      const escapeHtml = (text: string) =>
        text
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#039;");

      noteContent.innerHTML = "";
      const errorContainer = doc.createElement("div");
      errorContainer.style.cssText = `
        padding: 8px;
        color: #d32f2f;
        background: #ffebee;
        border: 1px solid #ffcdd2;
        border-radius: 4px;
        font-family: monospace;
        font-size: 10px;
        width: 100%;
        box-sizing: border-box;
        overflow: hidden;
      `;

      // Error header with copy button
      const headerRow = doc.createElement("div");
      headerRow.style.cssText = `
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 5px;
        flex-wrap: wrap;
        gap: 4px;
      `;

      const headerText = doc.createElement("div");
      headerText.style.fontWeight = "bold";
      headerText.textContent = getString("itempane-note-render-failed");

      // Prepare full error text for copying
      const fullErrorText = [
        getString("itempane-note-xml-copy-title"),
        errorText,
        "",
        errorLocation
          ? getString("itempane-note-xml-copy-location", {
              args: { location: errorLocation },
            })
          : "",
        "",
        getString("itempane-note-xml-copy-context"),
        errorContext,
      ].join("\n");

      const copyBtn = doc.createElement("button");
      copyBtn.textContent = getString("itempane-copy");
      copyBtn.style.cssText = `
        padding: 2px 6px;
        font-size: 12px;
        border: 1px solid #d32f2f;
        border-radius: 3px;
        background: transparent;
        color: #d32f2f;
        cursor: pointer;
        flex-shrink: 0;
      `;
      copyBtn.addEventListener("click", () => {
        try {
          // Use a temporary textarea to copy text
          const textarea = doc.createElement("textarea");
          textarea.value = fullErrorText;
          textarea.style.cssText = "position: fixed; left: -9999px;";
          const insertTarget = doc.body || doc.documentElement;
          if (insertTarget) {
            insertTarget.appendChild(textarea);
            textarea.select();
            doc.execCommand("copy");
            insertTarget.removeChild(textarea);
          }
          copyBtn.textContent = getString("itempane-copied");
          setTimeout(() => {
            copyBtn.textContent = getString("itempane-copy");
          }, 2000);
        } catch (e) {
          ztoolkit.log("[AI-Butler] Copy failed:", e);
          copyBtn.textContent = getString("itempane-failed");
          setTimeout(() => {
            copyBtn.textContent = getString("itempane-copy");
          }, 2000);
        }
      });

      headerRow.appendChild(headerText);
      headerRow.appendChild(copyBtn);
      errorContainer.appendChild(headerRow);

      // Error location
      if (errorLocation) {
        const locationDiv = doc.createElement("div");
        locationDiv.style.cssText = "margin-bottom: 5px; opacity: 0.8;";
        locationDiv.textContent = `📍 ${errorLocation}`;
        errorContainer.appendChild(locationDiv);
      }

      // Full error content (no collapsible, direct display)
      const errorPre = doc.createElement("pre");
      errorPre.style.cssText = `
        margin: 0;
        padding: 6px;
        background: rgba(0,0,0,0.05);
        border-radius: 3px;
        white-space: pre-wrap;
        word-break: break-word;
        overflow-wrap: break-word;
        max-height: 200px;
        overflow-y: auto;
        font-size: 12px;
        line-height: 1.4;
      `;
      errorPre.textContent = errorText;
      errorContainer.appendChild(errorPre);

      noteContent.appendChild(errorContainer);
    } else {
      // LaTeX formulas already rendered before XML validation
      noteContent.innerHTML = sanitizedContent;
    }
  } catch (err: any) {
    if (!isCurrent()) return;
    view.selection = undefined;
    ztoolkit.log("[AI-Butler] 加载笔记失败:", err);
    noteContent.innerHTML = `<div style="color: #d32f2f; padding: 10px;">${getString("itempane-note-load-failed", { args: { message: escapeHtmlForChat(err.message) } })}</div>`;
  } finally {
    view.loading = false;
  }
}

/**
 * 异步加载一图总结
 */
async function loadImageSummary(
  doc: Document,
  item: Zotero.Item,
  imageContainer: HTMLElement,
  imageBtnContainer: HTMLElement,
): Promise<void> {
  try {
    // Clear buttons to avoid duplicates on refresh
    imageBtnContainer.innerHTML = "";

    let targetItem: any = item;
    if (item.isAttachment && item.isAttachment()) {
      const parentId = item.parentItemID;
      if (parentId) {
        targetItem = await Zotero.Items.getAsync(parentId);
      }
    }

    // 查找一图总结笔记
    const { ImageNoteGenerator } = await import("./imageNoteGenerator");
    const imageNote =
      await ImageNoteGenerator.findExistingImageNote(targetItem);

    if (!imageNote) {
      // 显示生成按钮
      const generateImageBtn = doc.createElement("button");
      generateImageBtn.textContent = getString(
        "itempane-generate-image-summary",
      );
      generateImageBtn.style.cssText = `
        padding: 8px 16px;
        border: 1px solid #9c27b0;
        border-radius: 4px;
        background: transparent;
        color: #9c27b0;
        cursor: pointer;
        font-size: 12px;
        font-weight: 500;
        transition: all 0.2s ease;
      `;
      generateImageBtn.addEventListener("mouseenter", () => {
        generateImageBtn.style.background = "rgba(156, 39, 176, 0.1)";
      });
      generateImageBtn.addEventListener("mouseleave", () => {
        generateImageBtn.style.background = "transparent";
      });
      generateImageBtn.addEventListener("click", async () => {
        try {
          generateImageBtn.disabled = true;
          generateImageBtn.textContent = getString("itempane-adding-to-queue");
          const { TaskQueueManager } = await import("./taskQueue");
          const queueManager = TaskQueueManager.getInstance();
          await queueManager.addImageSummaryTask(targetItem);
          generateImageBtn.textContent = getString("itempane-added-to-queue");
        } catch (err: any) {
          generateImageBtn.textContent = getString("itempane-failed");
          setTimeout(() => {
            generateImageBtn.textContent = getString(
              "itempane-generate-image-summary",
            );
            generateImageBtn.disabled = false;
          }, 2000);
        }
      });

      imageContainer.innerHTML = `
        <div style="color: #9e9e9e; margin-bottom: 8px;">
          <div style="font-size: 24px; margin-bottom: 4px;">🖼️</div>
          <div style="font-size: 12px;">${getString("itempane-no-image-summary")}</div>
        </div>
      `;
      imageContainer.appendChild(generateImageBtn);
      return;
    }

    // 使用新的提取方法获取图片（支持 data URI 和附件引用）
    const imgSrc = await ImageNoteGenerator.getImageFromNote(imageNote);

    if (!imgSrc) {
      imageContainer.innerHTML = `<div style="color: #9e9e9e; font-size: 12px;">${getString("itempane-image-not-found")}</div>`;
      return;
    }

    // 创建图片元素
    const imgElement = doc.createElement("img");
    imgElement.src = imgSrc;
    imgElement.alt = getString("itempane-image-title");
    imgElement.style.cssText = `
      width: 100%;
      max-width: 100%;
      height: auto;
      object-fit: contain;
      border-radius: 4px;
      cursor: pointer;
      transition: transform 0.2s ease;
    `;
    imgElement.addEventListener("mouseenter", () => {
      imgElement.style.transform = "scale(1.02)";
    });
    imgElement.addEventListener("mouseleave", () => {
      imgElement.style.transform = "scale(1)";
    });

    // 点击放大
    imgElement.addEventListener("click", () => {
      void openImageSummaryViewerWindow(imgSrc, targetItem).catch((err) => {
        ztoolkit.log(
          "[AI-Butler] 打开一图总结预览窗口失败，回退到覆盖层:",
          err,
        );
        openImageOverlayFallback(doc, imgSrc);
      });
    });

    // 放大按钮
    const zoomBtn = doc.createElement("button");
    zoomBtn.textContent = "🔍";
    zoomBtn.title = getString("itempane-zoom-image");
    zoomBtn.style.cssText = `
      padding: 4px 8px;
      border: 1px solid #9c27b0;
      border-radius: 4px;
      background: transparent;
      color: #9c27b0;
      cursor: pointer;
      font-size: 12px;
    `;
    zoomBtn.addEventListener("click", () => imgElement.click());
    imageBtnContainer.appendChild(zoomBtn);

    // 下载按钮
    const downloadBtn = doc.createElement("button");
    downloadBtn.textContent = "⬇️";
    downloadBtn.title = getString("itempane-download-image");
    downloadBtn.style.cssText = `
      padding: 4px 8px;
      border: 1px solid #9c27b0;
      border-radius: 4px;
      background: transparent;
      color: #9c27b0;
      cursor: pointer;
      font-size: 12px;
    `;
    downloadBtn.addEventListener("click", async () => {
      try {
        if (imgSrc.startsWith("data:")) {
          const [header, base64Data] = imgSrc.split(",");
          const mimeMatch = header.match(/data:([^;]+)/);
          const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
          // Map MIME type to common file extension (jpeg -> jpg)
          const mimeExt = mimeType.split("/")[1] || "png";
          const ext = mimeExt === "jpeg" ? "jpg" : mimeExt;

          const desktopDir = Services.dirsvc.get("Desk", Ci.nsIFile);
          const filename = `${getString("itempane-image-summary-filename-prefix")}_${targetItem
            .getField("title")
            .substring(0, 30)
            .replace(/[\\/:*?"<>|]/g, "_")}.${ext}`;
          const filePath = PathUtils.join(desktopDir.path, filename);

          const binary = atob(base64Data);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
          }

          await IOUtils.write(filePath, bytes);

          new ztoolkit.ProgressWindow("AI Butler", {
            closeOnClick: true,
            closeTime: 3000,
          })
            .createLine({
              text: getString("itempane-image-saved-desktop", {
                args: { filename },
              }),
              type: "success",
            })
            .show();
        } else {
          new ztoolkit.ProgressWindow("AI Butler", {
            closeOnClick: true,
            closeTime: 3000,
          })
            .createLine({
              text: getString("itempane-data-uri-only"),
              type: "error",
            })
            .show();
        }
      } catch (err: any) {
        ztoolkit.log("[AI-Butler] 下载图片失败:", err);
        new ztoolkit.ProgressWindow("AI Butler", {
          closeOnClick: true,
          closeTime: 3000,
        })
          .createLine({
            text: getString("itempane-download-failed", {
              args: { error: err.message },
            }),
            type: "error",
          })
          .show();
      }
    });
    imageBtnContainer.appendChild(downloadBtn);

    // 打开文件夹按钮
    const openFolderBtn = doc.createElement("button");
    openFolderBtn.textContent = "📂";
    openFolderBtn.title = getString("itempane-open-image-folder");
    openFolderBtn.style.cssText = `
      padding: 4px 8px;
      border: 1px solid #9c27b0;
      border-radius: 4px;
      background: transparent;
      color: #9c27b0;
      cursor: pointer;
      font-size: 12px;
    `;
    openFolderBtn.addEventListener("click", async () => {
      try {
        // 获取图片附件的文件路径
        const imagePath =
          await ImageNoteGenerator.getImageAttachmentPath(imageNote);

        if (imagePath) {
          // 使用 Zotero 的方法打开文件所在文件夹
          const file = Zotero.File.pathToFile(imagePath);
          if (file.exists()) {
            file.reveal();
            new ztoolkit.ProgressWindow("AI Butler", {
              closeOnClick: true,
              closeTime: 2000,
            })
              .createLine({
                text: getString("itempane-folder-opened"),
                type: "success",
              })
              .show();
          } else {
            new ztoolkit.ProgressWindow("AI Butler", {
              closeOnClick: true,
              closeTime: 3000,
            })
              .createLine({
                text: getString("itempane-image-file-missing"),
                type: "error",
              })
              .show();
          }
        } else {
          new ztoolkit.ProgressWindow("AI Butler", {
            closeOnClick: true,
            closeTime: 3000,
          })
            .createLine({
              text: getString("itempane-image-attachment-missing"),
              type: "error",
            })
            .show();
        }
      } catch (err: any) {
        ztoolkit.log("[AI-Butler] 打开文件夹失败:", err);
        new ztoolkit.ProgressWindow("AI Butler", {
          closeOnClick: true,
          closeTime: 3000,
        })
          .createLine({
            text: getString("itempane-open-failed", {
              args: { error: err.message },
            }),
            type: "error",
          })
          .show();
      }
    });
    imageBtnContainer.appendChild(openFolderBtn);

    imageContainer.innerHTML = "";
    imageContainer.appendChild(imgElement);
  } catch (err: any) {
    ztoolkit.log("[AI-Butler] 加载一图总结失败:", err);
    imageContainer.innerHTML = `<div style="color: #d32f2f; font-size: 12px;">${getString("itempane-load-failed", { args: { error: err.message } })}</div>`;
  }
}

async function openImageSummaryViewerWindow(
  imageDataUri: string,
  targetItem: any,
): Promise<void> {
  const mainWin: any =
    Zotero && (Zotero as any).getMainWindow
      ? (Zotero as any).getMainWindow()
      : (globalThis as any);

  if (typeof mainWin?.openDialog !== "function") {
    throw new Error(getString("itempane-error-open-dialog-unavailable"));
  }

  let itemTitle = "";
  try {
    const t = targetItem?.getField?.("title");
    itemTitle = typeof t === "string" ? t : "";
  } catch {
    // ignore
  }

  const screenObj: any = mainWin?.screen;
  const width = screenObj
    ? Math.max(800, Math.floor(screenObj.availWidth * 0.95))
    : 1000;
  const height = screenObj
    ? Math.max(600, Math.floor(screenObj.availHeight * 0.95))
    : 800;

  const title = itemTitle
    ? getString("itempane-image-summary-title-with-item", {
        args: { title: itemTitle },
      })
    : getString("itempane-image-summary-title");
  const viewerURL = `chrome://${config.addonRef}/content/imageSummaryViewer.html`;

  const dialogWin: any = mainWin.openDialog(
    viewerURL,
    "",
    `chrome,centerscreen,resizable=yes,width=${width},height=${height}`,
    { imageDataUri, title },
  );

  if (!dialogWin) {
    throw new Error(getString("itempane-error-viewer-window-failed"));
  }

  // Extra fallback channel in case window.arguments isn't available for some reason
  try {
    (dialogWin as any).__aiButlerImageDataUri = imageDataUri;
    (dialogWin as any).__aiButlerTitle = title;
  } catch {
    // ignore
  }

  try {
    dialogWin.focus();
  } catch {
    // ignore
  }
}

async function openMindmapViewerWindow(
  markdown: string,
  targetItem: any,
): Promise<void> {
  const mainWin: any =
    Zotero && (Zotero as any).getMainWindow
      ? (Zotero as any).getMainWindow()
      : (globalThis as any);

  if (typeof mainWin?.openDialog !== "function") {
    throw new Error(getString("itempane-error-open-dialog-unavailable"));
  }

  let itemTitle = "";
  try {
    const t = targetItem?.getField?.("title");
    itemTitle = typeof t === "string" ? t : "";
  } catch {
    // ignore
  }

  const screenObj: any = mainWin?.screen;
  const height = screenObj
    ? Math.max(800, Math.floor(screenObj.availHeight * 0.9))
    : 900;
  let width = Math.max(650, Math.floor(height * 0.75));
  if (screenObj) {
    width = Math.min(width, Math.floor(screenObj.availWidth * 0.9));
  }

  const title = itemTitle
    ? getString("itempane-mindmap-title-with-item", {
        args: { title: itemTitle },
      })
    : getString("itempane-mindmap-title");
  const viewerURL = `chrome://${config.addonRef}/content/mindmapViewer.html`;

  const dialogWin: any = mainWin.openDialog(
    viewerURL,
    "",
    `chrome,centerscreen,resizable=yes,width=${width},height=${height}`,
    {
      markdown,
      title,
      prefsPrefix: config.prefsPrefix,
    },
  );

  if (!dialogWin) {
    throw new Error(getString("itempane-error-viewer-window-failed"));
  }

  // Extra fallback channel in case window.arguments isn't available for some reason
  try {
    (dialogWin as any).__aiButlerMindmapMarkdown = markdown;
    (dialogWin as any).__aiButlerTitle = title;
    (dialogWin as any).__aiButlerPrefsPrefix = config.prefsPrefix;
  } catch {
    // ignore
  }

  try {
    dialogWin.focus();
  } catch {
    // ignore
  }
}

function openImageOverlayFallback(doc: Document, imageDataUri: string): void {
  const overlay = doc.createElement("div");
  overlay.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: rgba(0, 0, 0, 0.9);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 10000;
    cursor: zoom-out;
  `;

  const fullImg = doc.createElement("img");
  fullImg.src = imageDataUri;
  fullImg.alt = getString("image-note-poster-alt");
  fullImg.style.cssText = `
    max-width: 95%;
    max-height: 95%;
    object-fit: contain;
  `;

  overlay.appendChild(fullImg);

  const win: any = doc.defaultView;
  let disposed = false;

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    try {
      overlay.remove();
    } catch {
      // ignore
    }
    try {
      win?.removeEventListener("keydown", onKeyDown, true);
    } catch {
      // ignore
    }
    try {
      win?.removeEventListener("close", onWindowClose, true);
    } catch {
      // ignore
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      cleanup();
    }
  };

  const onWindowClose = (e: any): any => {
    if (!overlay.isConnected) return;
    try {
      e.preventDefault?.();
      e.stopPropagation?.();
      e.stopImmediatePropagation?.();
      e.returnValue = false;
    } catch {
      // ignore
    }
    cleanup();
    return false;
  };

  overlay.addEventListener("click", () => cleanup());
  win?.addEventListener("keydown", onKeyDown, true);
  win?.addEventListener("close", onWindowClose, true);

  if (doc.body) {
    doc.body.appendChild(overlay);
  } else if (doc.documentElement) {
    doc.documentElement.appendChild(overlay);
  }
}

/**
 * 获取 AI 笔记的 Markdown 内容
 *
 * @param item 文献条目
 * @returns Markdown 格式的笔记内容，如果不存在则返回 null
 */
async function getNoteMarkdownContent(
  item: Zotero.Item,
  noteContent: HTMLElement,
  noteKind: AiNoteKind = "summary",
): Promise<string | null> {
  try {
    const resolvedNote = await resolveSidebarNoteAction(
      item,
      noteContent,
      noteKind,
    );
    if (!resolvedNote) return null;
    const { selectedBlock } = resolvedNote;
    const noteHtml: string = LLMNoteMetadataService.stripSidebarMetadata(
      selectedBlock ? selectedBlock.content : resolvedNote.rawHtml,
    );
    // 将 HTML 转换为 Markdown 文本
    return htmlToMarkdown(noteHtml);
  } catch (err) {
    ztoolkit.log("[AI-Butler] 获取笔记 Markdown 内容失败:", err);
    return null;
  }
}

/**
 * 将 HTML 转换为 Markdown 格式
 *
 * @param html HTML 字符串
 * @returns Markdown 格式的字符串
 */
function htmlToMarkdown(html: string): string {
  let result = html;

  // 移除 style 和 script 标签及其内容
  result = result.replace(/<style[^>]*>.*?<\/style>/gis, "");
  result = result.replace(/<script[^>]*>.*?<\/script>/gis, "");

  // 处理标题
  result = result.replace(/<h1[^>]*>(.*?)<\/h1>/gi, "# $1\n\n");
  result = result.replace(/<h2[^>]*>(.*?)<\/h2>/gi, "## $1\n\n");
  result = result.replace(/<h3[^>]*>(.*?)<\/h3>/gi, "### $1\n\n");
  result = result.replace(/<h4[^>]*>(.*?)<\/h4>/gi, "#### $1\n\n");
  result = result.replace(/<h5[^>]*>(.*?)<\/h5>/gi, "##### $1\n\n");
  result = result.replace(/<h6[^>]*>(.*?)<\/h6>/gi, "###### $1\n\n");

  // 处理粗体和斜体
  result = result.replace(/<strong[^>]*>(.*?)<\/strong>/gi, "**$1**");
  result = result.replace(/<b[^>]*>(.*?)<\/b>/gi, "**$1**");
  result = result.replace(/<em[^>]*>(.*?)<\/em>/gi, "*$1*");
  result = result.replace(/<i[^>]*>(.*?)<\/i>/gi, "*$1*");

  // 处理代码
  result = result.replace(/<code[^>]*>(.*?)<\/code>/gi, "`$1`");
  result = result.replace(/<pre[^>]*>(.*?)<\/pre>/gis, "```\n$1\n```\n");

  // 处理链接
  result = result.replace(
    /<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi,
    "[$2]($1)",
  );

  // 处理列表项
  result = result.replace(/<li[^>]*>(.*?)<\/li>/gi, "- $1\n");
  result = result.replace(/<ul[^>]*>(.*?)<\/ul>/gis, "$1\n");
  result = result.replace(/<ol[^>]*>(.*?)<\/ol>/gis, "$1\n");

  // 处理段落和换行
  result = result.replace(/<p[^>]*>(.*?)<\/p>/gis, "$1\n\n");
  result = result.replace(/<br\s*\/?>/gi, "\n");
  result = result.replace(/<hr\s*\/?>/gi, "\n---\n\n");

  // 处理 div 标签
  result = result.replace(/<div[^>]*>(.*?)<\/div>/gis, "$1\n");

  // 移除剩余的 HTML 标签
  result = result.replace(/<[^>]+>/g, "");

  // 解码 HTML 实体
  result = result
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");

  // 清理多余的空行
  result = result.replace(/\n{3,}/g, "\n\n");

  return result.trim();
}

function decodeHtmlFragmentToText(doc: Document, html: string): string {
  // Fast path: no tags or entities to decode
  if (!/[&<]/.test(html)) return html;

  try {
    // Use an HTML document to decode named entities like &nbsp; safely.
    // In XML/XUL documents, setting innerHTML with unknown HTML entities may throw.
    const mainWin: any =
      Zotero && (Zotero as any).getMainWindow
        ? (Zotero as any).getMainWindow()
        : (globalThis as any);

    const implementation: any =
      mainWin?.document?.implementation || doc.implementation;
    const createHTMLDocument: any = implementation?.createHTMLDocument;

    if (typeof createHTMLDocument === "function") {
      const htmlDoc: Document = createHTMLDocument.call(implementation, "");
      const container = htmlDoc.createElement("div");
      container.innerHTML = html;
      return (container as any).innerText || container.textContent || "";
    }

    // Fallback to DOMParser in HTML mode
    const parsed = new DOMParser().parseFromString(
      `<!doctype html><body>${html}`,
      "text/html",
    );
    const body = parsed.body;
    return (body as any)?.innerText || body?.textContent || "";
  } catch (e) {
    // Last resort: minimal decoding for common cases
    const decodeNumericEntity = (raw: string): string => {
      const codePoint =
        raw.startsWith("x") || raw.startsWith("X")
          ? parseInt(raw.slice(1), 16)
          : parseInt(raw, 10);
      if (
        !Number.isFinite(codePoint) ||
        codePoint < 0 ||
        codePoint > 0x10ffff
      ) {
        return "";
      }
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return "";
      }
    };

    return html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(div|p|pre)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
      .replace(/&#39;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => decodeNumericEntity(`x${hex}`))
      .replace(/&#(\d+);/g, (_, dec) => decodeNumericEntity(dec));
  }
}

function normalizeMindmapMarkdown(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");

  // Strip ASCII control characters except for tab and newline.
  let result = "";
  for (const ch of normalized) {
    const code = ch.charCodeAt(0);
    if (code === 0x09 || code === 0x0a) {
      result += ch;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    result += ch;
  }

  return result;
}

/**
 * 复制文本到剪贴板
 *
 * @param doc Document 对象
 * @param text 要复制的文本
 */
async function copyToClipboard(doc: Document, text: string): Promise<void> {
  try {
    // 优先使用主窗口的剪贴板 API
    const win: any =
      Zotero && (Zotero as any).getMainWindow
        ? (Zotero as any).getMainWindow()
        : (globalThis as any);

    if (win?.navigator?.clipboard?.writeText) {
      await win.navigator.clipboard.writeText(text);
      return;
    }

    // 回退方案：使用 execCommand
    if (!doc.body) {
      throw new Error(getString("itempane-error-document-body-unavailable"));
    }
    const textArea = doc.createElement("textarea");
    textArea.value = text;
    textArea.style.cssText = `
      position: fixed;
      left: -9999px;
      top: -9999px;
    `;
    doc.body.appendChild(textArea);
    textArea.select();

    try {
      doc.execCommand("copy");
    } finally {
      doc.body.removeChild(textArea);
    }
  } catch (err) {
    ztoolkit.log("[AI-Butler] 复制到剪贴板失败:", err);
    throw err;
  }
}

export default {
  registerItemPaneSection,
  refreshCurrentItemPaneSection,
  applySidebarSettingsChange,
};
