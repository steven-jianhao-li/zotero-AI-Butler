import assert from "node:assert/strict";
import { atob, btoa } from "node:buffer";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers";
import { URL } from "node:url";
import { TextDecoder, TextEncoder } from "node:util";
import vm from "node:vm";
import { transformSync } from "esbuild";

function compile(path, extra = "") {
  const source = readFileSync(
    new URL(`../src/${path}`, import.meta.url),
    "utf8",
  );
  return transformSync(source + extra, {
    loader: "ts",
    format: "cjs",
    target: "es2018",
    supported: { "dynamic-import": false },
  }).code;
}

function run(code, imports, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => imports[name] || {},
    ztoolkit: { log() {} },
    ...globals,
  });
  return module.exports;
}

function sidebarFixture(prefs, globals = {}, imports = {}) {
  const store = { ...prefs };
  const prefsModule = {
    getPref: (key) => store[key],
    setPref: (key, value) => {
      store[key] = value;
    },
  };
  const ui = run(compile("modules/uiCustomization.ts"), {
    "../utils/prefs": prefsModule,
  });
  const sidebar = run(
    compile(
      "modules/ItemPaneSection.ts",
      `
export {
  getAvailableSidebarTabs,
  readSidebarInputs,
  restoreSidebarDraft,
  applySidebarTabOverflow,
  reorderSidebarTabBar,
  renderedSidebarTabs,
  sidebarSectionRefreshers,
  getSelectedSidebarContext,
  scheduleSidebarRefresh,
  getSidebarTabOrderKey,
  loadNoteContent,
  startSidebarNoteEdit,
  deleteSidebarSummaryBlock,
  getNoteMarkdownContent,
};
export function setRenderContext(body, item) {
  sidebarContexts.set(body, { body, item, itemId: item.id,
    visibilityKey: getSidebarTabVisibilityKey(getSidebarModuleVisibility()),
    handleOpenAIChat: async () => {} });
}
// Records the body as built with the current module visibility, as a render does.
export function markRendered(body) {
  sidebarContexts.get(body).visibilityKey = getSidebarTabVisibilityKey(getSidebarModuleVisibility());
}
export { cancelSidebarNoteEdit, saveSidebarNoteEdit, updateSidebarNoteEditControls, sidebarNoteEdits };
export function beginEdit(item, note, editor) {
  sidebarNoteEdits.set(editor, {
    itemId: item.id, noteId: note.id, noteKind: "summary",
    originalRawHtml: note.getNote(), isSaving: false,
  });
  Zotero.Items.getAsync = async (id) => id === note.id ? note : null;
}`,
    ),
    {
      "./uiCustomization": ui,
      "../utils/prefs": prefsModule,
      "../utils/locale": { getString: (key) => key, getLocaleID: (key) => key },
      "../compatibility/host": { isLegacyHost: () => false },
      "../../package.json": {
        config: { addonID: "ai-butler@test", addonRef: "aibutler" },
      },
      ...imports,
    },
    { Zotero: { Items: { getAsync: async () => null } }, ...globals },
  );
  return { sidebar, ui, store };
}

const visibility = (overrides = {}) =>
  JSON.stringify({
    actionButtons: true,
    note: false,
    deepRead: true,
    table: false,
    imageSummary: false,
    mindmap: true,
    quickChat: true,
    ...overrides,
  });

const ids = (tabs) => Array.from(tabs, (tab) => tab.id);

test("reader tabs follow the saved sidebar module order (#469)", () => {
  const { sidebar, ui } = sidebarFixture({
    sidebarModuleVisibility: visibility(),
  });
  assert.deepEqual(ids(sidebar.getAvailableSidebarTabs()), [
    "chat",
    "deepRead",
    "mindmap",
  ]);

  ui.setSidebarModuleOrder([
    "actionButtons",
    "note",
    "mindmap",
    "deepRead",
    "table",
    "imageSummary",
    "quickChat",
  ]);
  assert.deepEqual(ids(sidebar.getAvailableSidebarTabs()), [
    "chat",
    "mindmap",
    "deepRead",
  ]);
});

test("a grouped tab takes the place of its earliest enabled module", () => {
  const { sidebar, ui } = sidebarFixture({
    sidebarModuleVisibility: visibility({
      actionButtons: false,
      note: true,
      imageSummary: true,
    }),
  });
  ui.setSidebarModuleOrder([
    "actionButtons",
    "imageSummary",
    "note",
    "deepRead",
    "table",
    "mindmap",
    "quickChat",
  ]);
  // actionButtons is hidden, so the chat tab sits where quickChat is.
  // table is hidden, so quick read sits where imageSummary is.
  assert.deepEqual(ids(sidebar.getAvailableSidebarTabs()), [
    "quickRead",
    "summary",
    "deepRead",
    "mindmap",
    "chat",
  ]);
});

function fakeElement(name) {
  return {
    name,
    style: {
      setProperty(key, value) {
        this[key] = value;
      },
    },
    classList: { contains: () => false },
  };
}

function fakeContainer(children) {
  return {
    children,
    insertBefore(node, ref) {
      this.children.splice(this.children.indexOf(node), 1);
      this.children.splice(this.children.indexOf(ref), 0, node);
    },
    appendChild(node) {
      const index = this.children.indexOf(node);
      if (index >= 0) this.children.splice(index, 1);
      this.children.push(node);
    },
  };
}

function tabBarFixture(tabs, activeId, maxVisible) {
  const tabButtons = new Map();
  const overflowMenuItems = new Map();
  for (const tab of tabs) {
    const button = fakeElement(tab.id);
    button.classList = {
      contains: (name) => name === "is-active" && tab.id === activeId,
    };
    tabButtons.set(tab.id, button);
    overflowMenuItems.set(tab.id, fakeElement(tab.id));
  }
  const moreWrap = fakeElement("more");
  const refresh = fakeElement("refresh");
  const nav = fakeContainer([...tabButtons.values(), moreWrap, refresh]);
  Object.defineProperty(nav, "scrollWidth", {
    get: () =>
      [...tabButtons.values()].filter((b) => b.style.display !== "none").length,
  });
  nav.clientWidth = maxVisible - 1; // fits() allows 1px of slack
  const moreMenu = fakeContainer([...overflowMenuItems.values()]);
  const shownButtons = () =>
    nav.children
      .filter((el) => tabButtons.get(el.name) === el)
      .filter((el) => el.style.display !== "none")
      .map((el) => el.name);
  const menuItems = () =>
    moreMenu.children
      .filter((el) => el.style.display !== "none")
      .map((el) => el.name);
  return {
    tabButtons,
    overflowMenuItems,
    moreWrap,
    moreMenu,
    nav,
    shownButtons,
    menuItems,
  };
}

test("overflow collapses the trailing tabs and keeps the active one", () => {
  const { sidebar } = sidebarFixture({
    sidebarModuleVisibility: visibility({ note: true, table: true }),
  });
  const tabs = sidebar.getAvailableSidebarTabs();
  assert.deepEqual(ids(tabs), [
    "chat",
    "summary",
    "deepRead",
    "quickRead",
    "mindmap",
  ]);
  const bar = tabBarFixture(tabs, "quickRead", 3);
  sidebar.applySidebarTabOverflow(
    bar.nav,
    tabs,
    bar.tabButtons,
    bar.overflowMenuItems,
    bar.moreWrap,
  );
  assert.deepEqual(bar.shownButtons(), ["chat", "summary", "quickRead"]);
  assert.deepEqual(bar.menuItems(), ["deepRead", "mindmap"]);
  assert.equal(bar.moreWrap.style.display, "block");
});

function renderedBarFixture(prefs = { sidebarModuleVisibility: visibility() }) {
  const fixture = sidebarFixture(prefs);
  const { sidebar } = fixture;
  const tabs = sidebar.getAvailableSidebarTabs();
  const bar = tabBarFixture(tabs, "deepRead", 10);
  // A rebuild clears innerHTML before it looks for the document.
  const body = {
    isConnected: true,
    innerHTML: "unsent draft",
    get childNodes() {
      return this.innerHTML ? [{}] : [];
    },
    querySelector: () => null,
  };
  sidebar.setRenderContext(body, { id: 1, isRegularItem: () => true });
  sidebar.markRendered(body);
  let reorders = 0;
  sidebar.renderedSidebarTabs.set(body, {
    orderKey: sidebar.getSidebarTabOrderKey(tabs),
    reorder: (next) => {
      reorders += 1;
      sidebar.reorderSidebarTabBar(
        next,
        tabs,
        bar.nav,
        bar.tabButtons,
        bar.overflowMenuItems,
        bar.moreWrap,
        bar.moreMenu,
      );
    },
  });
  return { ...fixture, tabs, bar, body, reorders: () => reorders };
}

const MINDMAP_FIRST = [
  "mindmap",
  "deepRead",
  "actionButtons",
  "note",
  "table",
  "imageSummary",
  "quickChat",
];

test("an order-only settings change reorders open sidebars in place (#469)", async () => {
  const { sidebar, ui, tabs, bar, body } = renderedBarFixture();
  ui.setSidebarModuleOrder(MINDMAP_FIRST);
  await sidebar.applySidebarSettingsChange({ rebuild: false });

  assert.equal(body.innerHTML, "unsent draft");
  assert.deepEqual(ids(tabs), ["mindmap", "deepRead", "chat"]);
  assert.deepEqual(bar.shownButtons(), ["mindmap", "deepRead", "chat"]);
  assert.deepEqual(
    bar.nav.children.slice(-2).map((el) => el.name),
    ["more", "refresh"],
  );
  assert.deepEqual(
    bar.moreMenu.children.map((el) => el.name),
    ["mindmap", "deepRead", "chat"],
  );
});

test("saving again after the auto-save keeps the unsent draft", async () => {
  const { sidebar, ui, body, reorders } = renderedBarFixture();
  ui.setSidebarModuleOrder(MINDMAP_FIRST);
  // Auto-save, then the user clicks Save with nothing else changed.
  await sidebar.applySidebarSettingsChange({ rebuild: false });
  await sidebar.applySidebarSettingsChange({ rebuild: false });
  assert.equal(body.innerHTML, "unsent draft");
  assert.equal(reorders(), 1);
});

test("a save that changes other settings still rebuilds the sidebar", async () => {
  const { sidebar, ui, body, reorders } = renderedBarFixture();
  ui.setSidebarModuleVisibility(JSON.parse(visibility({ mindmap: false })));
  ui.setSidebarModuleOrder(MINDMAP_FIRST);
  await sidebar.applySidebarSettingsChange({ rebuild: true });
  assert.equal(reorders(), 0);
  assert.equal(body.innerHTML, "");
});

test("the sidebar refresh button still rebuilds after an order change", async () => {
  const { sidebar, ui, body } = renderedBarFixture();
  ui.setSidebarModuleOrder(MINDMAP_FIRST);
  await sidebar.refreshCurrentItemPaneSection({ force: true });
  assert.equal(body.innerHTML, "");
});

for (const action of ["save", "cancel", "failed save"]) {
  test(`deferred settings wait for the note editor to close (${action})`, async () => {
    const { sidebar, ui, body } = renderedBarFixture();
    const item = { id: 1 };
    const doc = { getElementById: () => null };
    const editor = {
      isConnected: true,
      closest: () => ({ parentElement: body, querySelector: () => null }),
      dataset: { aiButlerEditMode: "true" },
      style: {},
      innerHTML: "unsaved changes",
    };
    let saved;
    const note = {
      id: 2,
      getNote: () => "original",
      setNote: (html) => {
        saved = html;
      },
      saveTx: async () => {},
    };
    let rebuilds = 0;
    sidebar.renderedSidebarTabs.get(body).rebuild = () => {
      rebuilds++;
    };
    body.contains = (child) => child === editor;
    sidebar.beginEdit(item, note, editor);
    ui.setSidebarModuleVisibility(JSON.parse(visibility({ mindmap: false })));
    await sidebar.applySidebarSettingsChange({ rebuild: true });
    await sidebar.applySidebarSettingsChange({ rebuild: false });
    assert.equal(rebuilds, 0);
    assert.equal(editor.innerHTML, "unsaved changes");

    if (action === "failed save") {
      note.getNote = () => "changed elsewhere";
      await sidebar.saveSidebarNoteEdit(doc, item, editor);
      assert.equal(rebuilds, 0);
      assert.equal(editor.dataset.aiButlerEditMode, "true");
    }
    if (action === "save") {
      await sidebar.saveSidebarNoteEdit(doc, item, editor);
      assert.equal(saved, "unsaved changes");
    } else {
      sidebar.cancelSidebarNoteEdit(doc, item, editor);
      assert.equal(saved, undefined);
    }
    assert.equal(rebuilds, 1);
    assert.equal(editor.dataset.aiButlerEditMode, undefined);
  });
}

function settingsPageFixture(prefs) {
  const store = { ...prefs };
  const prefsModule = {
    getPref: (key) => store[key],
    setPref: (key, value) => {
      store[key] = value;
    },
  };
  const ui = run(compile("modules/uiCustomization.ts"), {
    "../utils/prefs": prefsModule,
  });
  const page = run(
    compile(
      "modules/views/settings/UiSettingsPage.ts",
      "\nexport { readSidebarRebuildPrefs };",
    ),
    { "../../../utils/prefs": prefsModule, "../../uiCustomization": ui },
  );
  return { page, ui, store };
}

test("only visibility and theme rebuild the sidebar, table controls and ordering update in place", () => {
  const { page, ui, store } = settingsPageFixture({
    sidebarModuleVisibility: visibility(),
    markdownTheme: "github",
  });
  const before = page.readSidebarRebuildPrefs();
  ui.setSidebarModuleOrder(MINDMAP_FIRST);
  assert.equal(page.readSidebarRebuildPrefs(), before);

  store.enableTableFeature = true;
  assert.equal(page.readSidebarRebuildPrefs(), before);
  store.enableTableFeature = false;
  assert.equal(page.readSidebarRebuildPrefs(), before);
  store.enableTableFeature = true;
  store.markdownTheme = "academic";
  assert.notEqual(page.readSidebarRebuildPrefs(), before);
  store.markdownTheme = "github";
  ui.setSidebarModuleVisibility(JSON.parse(visibility({ mindmap: false })));
  assert.notEqual(page.readSidebarRebuildPrefs(), before);
});

test("the first save normalizing stored JSON prefs does not rebuild the sidebar", () => {
  // Older defaults lack menu items added later; saving rewrites them in full.
  const { page, ui } = settingsPageFixture({
    sidebarModuleVisibility: visibility(),
    contextMenuItemVisibility: JSON.stringify({ generateSummary: true }),
    contextMenuItemOrder: JSON.stringify(["dashboard", "generateSummary"]),
  });
  const before = page.readSidebarRebuildPrefs();
  ui.setContextMenuItemVisibility(ui.getContextMenuItemVisibility());
  ui.setContextMenuItemOrder(ui.getContextMenuItemOrder());
  ui.setSidebarModuleVisibility(ui.getSidebarModuleVisibility());
  assert.equal(page.readSidebarRebuildPrefs(), before);
});

test("the first save writing unset prefs with their fallback does not rebuild", () => {
  const { page, store } = settingsPageFixture({
    sidebarModuleVisibility: visibility(),
  });
  const before = page.readSidebarRebuildPrefs();
  store.tableStrategy = "skip";
  store.markdownTheme = "github";
  assert.equal(page.readSidebarRebuildPrefs(), before);
  store.markdownTheme = "academic";
  assert.notEqual(page.readSidebarRebuildPrefs(), before);
});

test("auto-scroll and unrelated settings do not defer a destructive rebuild (#471)", () => {
  const { page, ui, store } = settingsPageFixture({ autoScroll: true });
  const before = page.readSidebarRebuildPrefs();
  store.autoScroll = false;
  store.autoScan = true;
  store.saveChatHistory = false;
  store.noteStrategy = "append";
  ui.setContextMenuCollapsed(true);
  assert.equal(page.readSidebarRebuildPrefs(), before);
});

test("a forced rebuild restores only this paper's draft and active tab (#471)", () => {
  const { sidebar, body } = renderedBarFixture();
  const text = "unsent\nquestion";
  body.querySelector = (selector) =>
    selector.includes("textarea")
      ? { value: text }
      : { dataset: { tabId: "deepRead" } };
  const inputs = sidebar.readSidebarInputs(body, 1);
  const replacement = { value: "" };
  sidebar.restoreSidebarDraft(
    { querySelector: () => replacement },
    inputs.draft,
  );
  assert.equal(replacement.value, text);
  assert.equal(inputs.previousTab, "deepRead");
  assert.equal(sidebar.readSidebarInputs(body, 2).draft, undefined);
  assert.equal(sidebar.readSidebarInputs(body, 2).previousTab, undefined);
  // The user may have disabled quick chat in the same settings change.
  sidebar.restoreSidebarDraft({ querySelector: () => null }, inputs.draft);
});

function registeredSection() {
  let hooks;
  let observer;
  const lookups = [];
  const timers = new Map();
  let timerId = 0;
  const flushTimers = () => {
    for (const [id, callback] of [...timers]) {
      if (timers.delete(id)) callback();
    }
  };
  const win = { Zotero_Tabs: { selectedID: "current" } };
  const fixture = sidebarFixture(
    { sidebarModuleVisibility: visibility() },
    {
      setTimeout: (callback) => {
        timers.set(++timerId, callback);
        return timerId;
      },
      clearTimeout: (id) => timers.delete(id),
      Zotero: {
        Notifier: {
          registerObserver(value) {
            assert.equal(observer, undefined);
            observer = value;
            return "sidebar";
          },
          unregisterObserver(id) {
            assert.equal(id, "sidebar");
            observer = undefined;
          },
        },
        Items: {
          getAsync: async (itemId) => {
            lookups.push(itemId);
            return null;
          },
        },
        ItemPaneManager: {
          registerSection: (options) => {
            hooks = options;
          },
        },
      },
    },
  );
  fixture.sidebar.registerItemPaneSection(async () => {});
  const open = (tabID = "current", id = 1) => {
    const body = {
      isConnected: true,
      contains: () => false,
      innerHTML: "rendered",
      querySelector: () => null,
      closest: () => ({ tabID }),
      ownerDocument: { defaultView: win },
    };
    let refreshes = 0;
    hooks.onInit({
      body,
      refresh: async () => {
        refreshes += 1;
      },
    });
    fixture.sidebar.setRenderContext(body, { id, isRegularItem: () => true });
    return { body, refreshes: () => refreshes };
  };
  const select = (tabID) => {
    win.Zotero_Tabs.selectedID = tabID;
    observer?.notify("select", "tab", [tabID]);
    flushTimers();
  };
  return {
    ...fixture,
    hooks,
    open,
    select,
    lookups,
    flushTimers,
    observing: () => !!observer,
  };
}

test("a visibility change asks Zotero to rebuild the other open sidebars", async () => {
  const { sidebar, ui, open } = registeredSection();
  const current = open();
  const library = open("zotero-pane");
  const backgroundReader = open("B", 2);
  // A rebuild stops when it reaches the (omitted) document.
  current.body.ownerDocument = null;
  sidebar.setRenderContext(current.body, {
    id: 1,
    isRegularItem: () => true,
  });

  ui.setSidebarModuleVisibility(JSON.parse(visibility({ mindmap: false })));
  // The background reader was already rebuilt (e.g. it was shown meanwhile).
  sidebar.markRendered(backgroundReader.body);
  await sidebar.applySidebarSettingsChange({ rebuild: true });

  assert.equal(library.refreshes(), 1);
  assert.equal(backgroundReader.refreshes(), 0);
  // The current sidebar is rebuilt directly, not through Zotero's cached render.
  assert.equal(current.refreshes(), 0);
});

test("an order-only change does not rebuild the other open sidebars", async () => {
  const { sidebar, ui, open } = registeredSection();
  const current = open();
  const background = open("B", 2);
  sidebar.setRenderContext(current.body, {
    id: 1,
    isRegularItem: () => true,
  });
  ui.setSidebarModuleOrder([
    "mindmap",
    "actionButtons",
    "note",
    "deepRead",
    "table",
    "imageSummary",
    "quickChat",
  ]);
  await sidebar.applySidebarSettingsChange({ rebuild: false });
  assert.equal(background.refreshes(), 0);
});

test("A → B → A targets cached A and queues B even if B rendered last", async () => {
  const { sidebar, ui, open, select } = registeredSection();
  const a = open("A");
  const b = open("B", 2);
  select("B");
  assert.equal(sidebar.getSelectedSidebarContext().body, b.body);
  select("A");
  assert.equal(sidebar.getSelectedSidebarContext().body, a.body);
  ui.setSidebarModuleVisibility(JSON.parse(visibility({ mindmap: false })));
  // Switch away while the selected item's asynchronous lookup is in flight.
  const saving = sidebar.applySidebarSettingsChange({ rebuild: true });
  assert.equal(a.refreshes(), 0);
  assert.equal(b.refreshes(), 1);
  sidebar.markRendered(b.body);
  select("B");
  await saving;
  assert.equal(a.body.innerHTML, "rendered");
  assert.equal(b.refreshes(), 1);
  select("A");
  assert.equal(a.refreshes(), 1);
});

function recordRefreshQueries(view) {
  const queries = [];
  view.body.querySelector = (selector) => {
    queries.push(selector);
    return null;
  };
  return queries;
}

test("switching away during debounce refreshes only the original paper on return", async () => {
  const { sidebar, open, select, lookups } = registeredSection();
  const targets = recordRefreshQueries(open("A", 1));
  const other = recordRefreshQueries(open("B", 2));
  select("A");
  sidebar.scheduleSidebarRefresh("summary", 1);
  select("B");
  assert.deepEqual(lookups, []);
  sidebar.scheduleSidebarRefresh("table", 2);
  select("A");
  await new Promise(setImmediate);
  assert.deepEqual(lookups, [1]);
  assert.deepEqual(targets, ["#ai-butler-note-content"]);
  select("B");
  await new Promise(setImmediate);
  assert.deepEqual(other, ["#ai-butler-table-content"]);
  select("A");
  await new Promise(setImmediate);
  assert.deepEqual(lookups, [1, 2]);
  assert.equal(targets.length, 1);
});

test("a tab switch during the item lookup leaves the refresh pending", async () => {
  const { sidebar, open, select, flushTimers } = registeredSection();
  const targets = recordRefreshQueries(open("A", 1));
  open("B", 2);
  select("A");
  sidebar.scheduleSidebarRefresh("deepRead", 1);
  flushTimers();
  select("B");
  await new Promise(setImmediate);
  assert.deepEqual(targets, []);
  select("A");
  await new Promise(setImmediate);
  assert.deepEqual(targets, ["#ai-butler-note-content-deepRead"]);
});

test("background completions coalesce independently for every cached view of the paper", async () => {
  const { sidebar, open, select, lookups, hooks } = registeredSection();
  const library = recordRefreshQueries(open("zotero-pane", 1));
  const reader = recordRefreshQueries(open("A", 1));
  const closed = open("C", 1);
  open("B", 2);
  select("B");
  sidebar.scheduleSidebarRefresh("summary", 1);
  sidebar.scheduleSidebarRefresh("summary", 1);
  sidebar.scheduleSidebarRefresh("mindmap", 1);
  hooks.onDestroy({ body: closed.body });
  select("C");
  assert.deepEqual(lookups, []);
  const expected = ["#ai-butler-note-content", "#ai-butler-mindmap-container"];
  select("A");
  await new Promise(setImmediate);
  assert.deepEqual(reader, expected);
  assert.deepEqual(library, []);
  select("zotero-pane");
  await new Promise(setImmediate);
  assert.deepEqual(library, expected);
  assert.deepEqual(lookups, [1, 1]);
});

test("a local note change requests a refresh only in other views of the paper", async () => {
  const { sidebar, open, select } = registeredSection();
  const library = open("zotero-pane", 1);
  const source = {};
  library.body.contains = (node) => node === source;
  const local = recordRefreshQueries(library);
  const reader = recordRefreshQueries(open("A", 1));
  select("zotero-pane");
  sidebar.scheduleSidebarRefresh("summary", 1, source);
  select("zotero-pane");
  await new Promise(setImmediate);
  assert.deepEqual(local, []);
  select("A");
  await new Promise(setImmediate);
  assert.deepEqual(reader, ["#ai-butler-note-content"]);
});

test("returning to a cached library retries only a still-stale section", async () => {
  const { sidebar, ui, open, select } = registeredSection();
  const library = open("zotero-pane");
  const reader = open("A");
  select("A");
  ui.setSidebarModuleVisibility(JSON.parse(visibility({ mindmap: false })));
  // Zotero recorded the request while the library was hidden but did not
  // call onRender when its tab was reselected.
  await sidebar.applySidebarSettingsChange({ rebuild: false });
  assert.equal(library.refreshes(), 1);
  sidebar.markRendered(reader.body);
  select("zotero-pane");
  assert.equal(library.refreshes(), 2);
  sidebar.markRendered(library.body);
  select("A");
  select("zotero-pane");
  assert.equal(library.refreshes(), 2);
  assert.equal(reader.refreshes(), 0);
});

test("a destroyed sidebar is no longer refreshed", async () => {
  const { sidebar, ui, hooks, open, observing } = registeredSection();
  const closed = open();
  hooks.onDestroy({ body: closed.body });
  assert.equal(sidebar.sidebarSectionRefreshers.size, 0);
  assert.equal(observing(), false);
  ui.setSidebarModuleVisibility(JSON.parse(visibility({ mindmap: false })));
  await sidebar.applySidebarSettingsChange({ rebuild: true });
  assert.equal(closed.refreshes(), 0);
});

test("a cached reader keeps its editor even when another paper rendered last", () => {
  const { sidebar, hooks, open } = registeredSection();
  const a = open();
  const b = open("B", 2);
  const item = { id: 1, isRegularItem: () => true };
  const editor = { style: {}, dataset: { aiButlerEditMode: "true" } };
  a.body.contains = (node) => node === editor;
  a.body.innerHTML = "uncommitted edit";
  sidebar.beginEdit(item, { id: 3, getNote: () => "original" }, editor);
  sidebar.setRenderContext(b.body, { ...item, id: 2 });
  hooks.onRender({ body: a.body, item });
  assert.equal(a.body.innerHTML, "uncommitted edit");
  hooks.onDestroy({ body: b.body });
  assert.equal(sidebar.sidebarNoteEdits.has(editor), true);
  hooks.onDestroy({ body: a.body });
  assert.equal(sidebar.sidebarNoteEdits.size, 0);
});

test("save controls belong to the editor's own section even with duplicate IDs", () => {
  const { sidebar } = sidebarFixture({});
  const local = fakeElement("save");
  const other = fakeElement("save");
  const editor = {
    ownerDocument: { getElementById: () => other },
    closest: (selector) => {
      assert.equal(selector, ".ai-butler-note-section");
      return {
        querySelector: (id) =>
          id === "#ai-butler-save-note-btn" ? local : null,
      };
    },
  };
  sidebar.updateSidebarNoteEditControls(editor, "editing");
  assert.equal(local.style.display, "inline-flex");
  assert.equal(other.style.display, undefined);
});

function noteFixture({
  confirmDelete = false,
  replaceInlineMath = (html) => html,
} = {}) {
  const locale = {
    getString: (key, options) =>
      options?.args?.label ?? options?.args?.model ?? key,
  };
  const metadata = run(
    compile("modules/llmNoteMetadata.ts"),
    { "../utils/locale": locale },
    { atob, btoa, TextDecoder, TextEncoder },
  );
  const service = metadata.LLMNoteMetadataService;
  const item = { id: 1 };
  const note = {
    id: 2,
    html: "",
    getNote() {
      return this.html;
    },
    setNote(html) {
      this.html = html;
    },
    saveTx: async () => {},
  };
  const setBlocks = (...ids) => {
    note.html = ids
      .map((id) =>
        service.wrapHtml(`<p>Block-${id}</p>`, {
          ...service.fromResponse("summary", { model: id }),
          blockId: id,
        }),
      )
      .join("");
  };
  setBlocks("X", "Y", "Z");
  const prompts = [];
  const { sidebar } = sidebarFixture(
    {},
    {
      Zotero: {
        getMainWindow: () => null,
        Items: { getAsync: async () => note },
      },
      Services: {
        prompt: {
          confirm: (_win, _title, message) => {
            prompts.push(message);
            return confirmDelete;
          },
        },
      },
      DOMParser: class {
        parseFromString() {
          return { querySelector: () => null };
        }
      },
    },
    {
      "../utils/locale": locale,
      "./llmNoteMetadata": metadata,
      "./aiNoteService": {
        AiNoteService: {
          findNoteRecord: async () => ({ note, rawHtml: note.html }),
        },
      },
      "./noteMarkdown": {
        ...run(compile("modules/noteMarkdown.ts"), {}),
        addZoteroNoteOverflowGuards: (html) => html,
        replaceInlineMath,
      },
      katex: {
        renderToString: (latex, { displayMode }) =>
          `[${displayMode ? "block" : "inline"} ${latex}]`,
      },
      "./themeManager": {
        themeManager: {
          loadThemeCss: async () => "",
          loadKatexCss: async () => "",
          adaptCssForSidebar: () => "",
        },
      },
    },
  );
  const element = (tag) => ({
    ...fakeElement(tag),
    dataset: {},
    children: [],
    appendChild(child) {
      this.children.push(child);
    },
    addEventListener(event, listener) {
      this[event] = listener;
    },
    set innerHTML(_html) {
      this.children = [];
    },
  });
  const doc = {
    createElement: element,
    getElementById: () => element("style"),
    addEventListener() {},
  };
  const open = async () => {
    const menu = element("menu");
    const selector = element("select");
    const section = {
      querySelector: (id) =>
        ({
          "#ai-butler-note-metadata-menu": menu,
          "#ai-butler-note-metadata-selector": selector,
        })[id] ?? null,
    };
    const content = {
      isConnected: true,
      ownerDocument: doc,
      style: {},
      dataset: {},
      closest: () => section,
      addEventListener() {},
      focus() {},
    };
    const reload = () => sidebar.loadNoteContent(doc, item, content);
    await reload();
    return {
      content,
      reload,
      async choose(index) {
        menu.children[index].click({ stopPropagation() {} });
        await new Promise(setImmediate);
      },
      copy: () => sidebar.getNoteMarkdownContent(item, content),
      edit: () => sidebar.startSidebarNoteEdit(doc, item, content),
      remove: () => sidebar.deleteSidebarSummaryBlock(doc, item, content),
    };
  };
  return { open, setBlocks, note, prompts };
}

test("copy, edit and delete follow the displayed block when another panel removes an earlier version", async () => {
  const { open, setBlocks, prompts } = noteFixture();
  const reader = await open();
  await reader.choose(1);
  assert.match(reader.content.innerHTML, /Block-Y/);
  const library = await open();
  await library.choose(0);
  setBlocks("Y", "Z");
  await library.reload();
  assert.equal(await reader.copy(), "Block-Y");
  await reader.remove();
  assert.deepEqual(prompts, ["Y"]);
  await reader.edit();
  assert.equal(reader.content.contentEditable, "true");
  assert.match(reader.content.innerHTML, /Block-Y/);
});

test("the preview renders legacy math only outside code and preformatted text (#481)", async () => {
  const { replaceInlineMath } = run(compile("modules/noteMarkdown.ts"), {});
  const { open, setBlocks } = noteFixture({
    replaceInlineMath: (html) =>
      replaceInlineMath(html, (formula) => `[formula ${formula}]`),
  });
  const code = [
    "<code>df$price * df$count</code>",
    "<code>kill $$; wait $$</code>",
    '<pre><code class="language-tex">\\(x_i\\) and $y$</code></pre>',
    "<pre>\\(x_i\\) and $$x$$</pre>",
    '<pre class="language-math">$$source$$</pre>',
    '<pre data-class="math">$$source$$</pre>',
  ].join(" ");
  setBlocks(`$x$ ${code} \\(y\\) <pre class="math">$$z$$</pre>`);
  const { content } = await open();
  assert.ok(content.innerHTML.includes(`[formula x] ${code} [formula y]`));
  assert.ok(content.innerHTML.includes("[block z]"));
});

test("confirmed deletions in two panels remove only the displayed versions", async () => {
  const { open, note, prompts } = noteFixture({ confirmDelete: true });
  const reader = await open();
  await reader.choose(1);
  const library = await open();
  await library.choose(0);
  await library.remove();
  assert.doesNotMatch(note.html, /Block-X/);
  assert.equal(await library.copy(), "Block-Y");
  await reader.remove();
  assert.deepEqual(prompts, ["X", "Y"]);
  assert.doesNotMatch(note.html, /Block-[XY]/);
  assert.equal(await reader.copy(), "Block-Z");
});

test("reloading a preview keeps its own block ID and new panels honor saved selections", async () => {
  const { open, setBlocks } = noteFixture();
  const reader = await open();
  await reader.choose(1);
  const library = await open();
  assert.match(library.content.innerHTML, /Block-Y/);
  await library.choose(2);
  setBlocks("Y", "Z");
  await reader.reload();
  assert.match(reader.content.innerHTML, /Block-Y/);
  assert.equal(await library.copy(), "Block-Z");
});

for (const action of ["edit", "remove", "copy"]) {
  test(`a same-ID edit in another window cancels ${action} and refreshes the preview`, async () => {
    const { open, note, prompts } = noteFixture({ confirmDelete: true });
    const reader = await open();
    await reader.choose(1);
    note.html = note.html.replace("Block-Y", "Updated elsewhere");
    const result = await reader[action]();
    if (action === "copy") assert.equal(result, null);
    assert.notEqual(reader.content.contentEditable, "true");
    assert.deepEqual(prompts, []);
    assert.match(note.html, /Updated elsewhere/);
    assert.match(reader.content.innerHTML, /Updated elsewhere/);
  });

  test(`a missing version cancels ${action} without targeting the replacement`, async () => {
    const { open, setBlocks, prompts } = noteFixture();
    const reader = await open();
    await reader.choose(1);
    setBlocks("X", "Z");
    const result = await reader[action]();
    if (action === "copy") assert.equal(result, null);
    assert.notEqual(reader.content.contentEditable, "true");
    assert.deepEqual(prompts, []);
    assert.doesNotMatch(reader.content.innerHTML, /Block-Y/);
  });
}

test("a replacement note cannot reuse the displayed note's block IDs", async () => {
  const { open, note, prompts } = noteFixture();
  const reader = await open();
  note.id++;
  await reader.remove();
  assert.deepEqual(prompts, []);
});
