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

function sidebarFixture(prefs) {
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
  getSidebarTabVisibilityKey,
  getSidebarTabOrderKey,
};
export function setRenderContext(body, item) {
  sidebarRenderContext = { body, item, itemId: item.id, handleOpenAIChat: async () => {} };
}
export { cancelSidebarNoteEdit, saveSidebarNoteEdit };
export function beginEdit(item, note) {
  sidebarNoteEditState = {
    itemId: item.id, noteId: note.id, noteKind: "summary",
    originalRawHtml: note.getNote(), isSaving: false,
  };
  Zotero.Items.getAsync = async (id) => id === note.id ? note : null;
}`,
    ),
    {
      "./uiCustomization": ui,
      "../utils/prefs": prefsModule,
      "../utils/locale": { getString: (key) => key, getLocaleID: (key) => key },
    },
    { Zotero: { Items: { getAsync: async () => null } } },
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
  const { sidebar, ui } = fixture;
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
  let reorders = 0;
  sidebar.renderedSidebarTabs.set(body, {
    itemId: 1,
    visibilityKey: sidebar.getSidebarTabVisibilityKey(
      ui.getSidebarModuleVisibility(),
    ),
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
      closest: () => ({ parentElement: body }),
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
    sidebar.beginEdit(item, note);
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

test("sidebar visibility, table controls and theme rebuild the sidebar, ordering does not", () => {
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
  assert.notEqual(page.readSidebarRebuildPrefs(), before);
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
