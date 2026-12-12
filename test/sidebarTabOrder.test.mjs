import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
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

function sidebarFixture(prefs, globals = {}) {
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
  applySidebarTabOverflow,
  reorderSidebarTabBar,
  renderedSidebarTabs,
  sidebarSectionRefreshers,
  getSelectedSidebarContext,
  scheduleSidebarRefresh,
  getSidebarTabOrderKey,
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

function uiSettingsSource() {
  return readFileSync(
    new URL("../src/modules/views/settings/UiSettingsPage.ts", import.meta.url),
    "utf8",
  );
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
      "\nexport { readSidebarRebuildPrefs, SIDEBAR_REBUILD_PREFS };",
    ),
    { "../../../utils/prefs": prefsModule, "../../uiCustomization": ui },
  );
  return { page, ui, store };
}

test("settings saves rebuild the sidebar only when something besides the order changed", () => {
  const { page, ui, store } = settingsPageFixture({
    sidebarModuleVisibility: visibility(),
    markdownTheme: "github",
  });
  const before = page.readSidebarRebuildPrefs();
  ui.setSidebarModuleOrder(MINDMAP_FIRST);
  assert.equal(page.readSidebarRebuildPrefs(), before);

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

test("every pref the UI settings page saves, except the order, can trigger a rebuild", () => {
  const source = uiSettingsSource();
  const save = source.slice(
    source.indexOf("const saveCurrentSettings"),
    source.indexOf("scheduleAutoSave = () =>"),
  );
  const saved = new Set(
    [...save.matchAll(/setPref\(\s*"(\w+)"/g)].map((m) => m[1]),
  );
  // uiCustomization setters write the pref named after them.
  for (const [, name] of save.matchAll(
    /\bset((?:ContextMenu|SidebarModule)\w+)\(/g,
  )) {
    saved.add(name[0].toLowerCase() + name.slice(1));
  }
  const { page } = settingsPageFixture({});
  const rebuildPrefs = new Set(page.SIDEBAR_REBUILD_PREFS);
  assert.ok(saved.has("sidebarModuleOrder"));
  assert.equal(rebuildPrefs.has("sidebarModuleOrder"), false);
  saved.delete("sidebarModuleOrder");
  assert.deepEqual(
    [...saved].filter((key) => !rebuildPrefs.has(key)),
    [],
  );
});

function registeredSection() {
  let hooks;
  let observer;
  const lookups = [];
  const timers = [];
  const win = { Zotero_Tabs: { selectedID: "current" } };
  const fixture = sidebarFixture(
    { sidebarModuleVisibility: visibility() },
    {
      setTimeout: (callback) => timers.push(callback),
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
    for (const timer of timers.splice(0)) timer();
  };
  return {
    ...fixture,
    hooks,
    open,
    select,
    lookups,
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

test("a debounced task refresh cannot spill over to a different paper", () => {
  const { sidebar, open, select, lookups } = registeredSection();
  open("A", 1);
  open("B", 2);
  select("A");
  sidebar.scheduleSidebarRefresh("summary", 1);
  select("B");
  assert.deepEqual(lookups, []);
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
