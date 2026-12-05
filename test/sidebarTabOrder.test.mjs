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
  applySidebarTabOverflow,
  reorderSidebarTabBar,
  renderedSidebarTabs,
  getSidebarTabVisibilityKey,
  getSidebarTabOrderKey,
};
export function setRenderContext(body, item) {
  sidebarRenderContext = { body, item, itemId: item.id, handleOpenAIChat: async () => {} };
}`,
    ),
    { "./uiCustomization": ui, "../utils/prefs": prefsModule },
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

test("an order-only settings change reorders open sidebars in place (#469)", async () => {
  const { sidebar, ui } = sidebarFixture({
    sidebarModuleVisibility: visibility(),
  });
  const tabs = sidebar.getAvailableSidebarTabs();
  const bar = tabBarFixture(tabs, "deepRead", 10);
  const body = { isConnected: true, innerHTML: "unsent draft" };
  sidebar.setRenderContext(body, { id: 1, isRegularItem: () => true });
  sidebar.renderedSidebarTabs.set(body, {
    visibilityKey: sidebar.getSidebarTabVisibilityKey(
      ui.getSidebarModuleVisibility(),
    ),
    orderKey: sidebar.getSidebarTabOrderKey(tabs),
    reorder: (next) =>
      sidebar.reorderSidebarTabBar(
        next,
        tabs,
        bar.nav,
        bar.tabButtons,
        bar.overflowMenuItems,
        bar.moreWrap,
        bar.moreMenu,
      ),
  });

  ui.setSidebarModuleOrder([
    "mindmap",
    "deepRead",
    "actionButtons",
    "note",
    "table",
    "imageSummary",
    "quickChat",
  ]);
  await sidebar.refreshCurrentItemPaneSection({ force: true });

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

test("a visibility change still rebuilds the sidebar", async () => {
  const { sidebar, ui } = sidebarFixture({
    sidebarModuleVisibility: visibility(),
  });
  const tabs = sidebar.getAvailableSidebarTabs();
  const body = { isConnected: true };
  let reordered = false;
  sidebar.renderedSidebarTabs.set(body, {
    visibilityKey: sidebar.getSidebarTabVisibilityKey(
      ui.getSidebarModuleVisibility(),
    ),
    orderKey: sidebar.getSidebarTabOrderKey(tabs),
    reorder: () => {
      reordered = true;
    },
  });
  ui.setSidebarModuleVisibility({ mindmap: false });
  ui.setSidebarModuleOrder([
    "deepRead",
    "actionButtons",
    "note",
    "table",
    "imageSummary",
    "mindmap",
    "quickChat",
  ]);
  await sidebar.refreshCurrentItemPaneSection({ force: true });
  assert.equal(reordered, false);
});
