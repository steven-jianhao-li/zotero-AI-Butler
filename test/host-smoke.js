/* eslint-disable no-unused-vars -- Entry points are invoked by Zotero's addon loader. */
/* global PathUtils, AGENT_STREAM_FIXTURE_URL, EPUB_PROBE_PATH, EPUB_FIXTURE_PATH */
var hostServices =
  typeof Services === "undefined"
    ? Components.utils.import("resource://gre/modules/Services.jsm").Services
    : Services;
var hostAddons =
  typeof ChromeUtils !== "undefined" && ChromeUtils.importESModule
    ? ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs")
        .AddonManager
    : Components.utils.import("resource://gre/modules/AddonManager.jsm")
        .AddonManager;
var hostFiles =
  typeof IOUtils === "undefined"
    ? Components.utils.import("resource://gre/modules/osfile.jsm").OS.File
    : IOUtils;
var probeTimer;
// XPCOM timers need a live JS reference while an async probe is suspended.
var waitTimer;
function install() {}
function uninstall() {}
function shutdown() {}
function startup() {
  probeTimer = Components.classes["@mozilla.org/timer;1"].createInstance(
    Components.interfaces.nsITimer,
  );
  probeTimer.initWithCallback(
    runProbe,
    1500,
    Components.interfaces.nsITimer.TYPE_ONE_SHOT,
  );
}
async function runProbe() {
  var checks = {};
  var errors = [];
  var observer = {
    observe: function (message) {
      errors.push(message.message);
    },
  };
  hostServices.console.registerListener(observer);
  function stage(label) {
    checks.stage = label;
    dump("AI_BUTLER_PROBE: " + label + "\n");
  }
  async function waitForPromise(promise, label) {
    stage(label);
    var completed = false;
    var failure;
    Promise.resolve(promise).then(
      function () {
        completed = true;
      },
      function (error) {
        failure = error;
        completed = true;
      },
    );
    await waitFor(function () {
      return completed;
    }, label);
    if (failure) throw failure;
  }
  async function waitFor(predicate, label) {
    for (var attempt = 0; attempt < 200; attempt++) {
      if (predicate()) return;
      await new Promise(function (resolve) {
        waitTimer = Components.classes["@mozilla.org/timer;1"].createInstance(
          Components.interfaces.nsITimer,
        );
        waitTimer.initWithCallback(
          resolve,
          100,
          Components.interfaces.nsITimer.TYPE_ONE_SHOT,
        );
      });
      waitTimer = null;
    }
    throw new Error("Timed out: " + label);
  }
  function assert(condition, label) {
    if (!condition) throw new Error(label);
    checks[label] = true;
    stage(label);
  }
  try {
    var main;
    await waitFor(function () {
      main = hostServices.wm.getMostRecentWindow("navigator:browser");
      return main && main.Zotero;
    }, "host window");
    var host = main.Zotero;
    await waitForPromise(host.initializationPromise, "host initialization");
    await waitForPromise(host.uiReadyPromise, "host UI ready");
    checks.version = host.version;
    var legacy = /^6\./.test(host.version);
    var addon = legacy
      ? await new Promise(function (resolve) {
          hostAddons.getAddonByID("zotero-ai-butler@github.com", resolve);
        })
      : await hostAddons.getAddonByID("zotero-ai-butler@github.com");
    assert(addon && addon.isActive && addon.isCompatible, "installation");
    await waitFor(function () {
      return host.AIButler && host.AIButler.data.initialized;
    }, "plugin initialization");
    assert(
      !!main.document.getElementById("ai-butler-library-toolbar-btn"),
      "toolbar",
    );
    assert(
      legacy === !!main.document.getElementById("ai-butler-legacy-tab"),
      "hostSpecificSidebar",
    );
    assert(
      main.ZoteroPane.itemsView.getColumns().filter(function (column) {
        return column.dataKey.indexOf("aiButler") >= 0;
      }).length === 2,
      "columns",
    );
    var scope = Components.utils.getGlobalForObject(
      host.AIButler.hooks.onStartup,
    );
    var toolkit = host.AIButler.data.ztoolkit;
    var originalLog = toolkit.log.bind(toolkit);
    toolkit.log = function () {
      for (var index = 0; index < arguments.length; index++) {
        if (arguments[index] && arguments[index].stack) {
          errors.push(String(arguments[index]) + "\n" + arguments[index].stack);
          dump("AI_BUTLER_PROBE: " + errors[errors.length - 1] + "\n");
        }
      }
      return originalLog.apply(null, arguments);
    };
    assert(
      legacy ? !!scope.OS : scope.IOUtils === IOUtils,
      "filesystemBoundary",
    );
    var epubScope = {
      Zotero: host,
      addon: host.AIButler,
      ztoolkit: toolkit,
      ChromeUtils: scope.ChromeUtils,
      IOUtils: scope.IOUtils,
    };
    var epubProbeFile = Components.classes[
      "@mozilla.org/file/local;1"
    ].createInstance(Components.interfaces.nsIFile);
    epubProbeFile.initWithPath(EPUB_PROBE_PATH);
    hostServices.scriptloader.loadSubScript(
      hostServices.io.newFileURI(epubProbeFile).spec,
      epubScope,
    );
    await epubScope.EPUBProbe.runEpubHostChecks(EPUB_FIXTURE_PATH, assert);
    if (!legacy) {
      var paper = new host.Item("journalArticle");
      paper.setField("title", "AI Butler UI regression fixture");
      await paper.saveTx();
      var note = new host.Item("note");
      note.parentID = paper.id;
      note.setNote("<h1>AI summary</h1><p>Editor focus fixture.</p>");
      note.addTag("AI-Generated");
      await note.saveTx();
      var sidebarVisibilityPref =
        "extensions.zotero.aiButler.sidebarModuleVisibility";
      var sidebarTabPref = "extensions.zotero.aiButler.sidebarActiveTab";
      var previousSidebarVisibility = host.Prefs.get(
        sidebarVisibilityPref,
        true,
      );
      var previousSidebarTab = host.Prefs.get(sidebarTabPref, true);
      host.Prefs.set(
        sidebarVisibilityPref,
        JSON.stringify({
          actionButtons: false,
          note: true,
          deepRead: false,
          table: false,
          imageSummary: false,
          mindmap: false,
          quickChat: false,
        }),
        true,
      );
      host.Prefs.set(sidebarTabPref, "summary", true);
      var secondPaper = new host.Item("journalArticle");
      secondPaper.setField("title", "Sidebar viewport second paper");
      await secondPaper.saveTx();
      var secondNote = new host.Item("note");
      secondNote.parentID = secondPaper.id;
      secondNote.setNote("<p>Second sidebar summary fixture.</p>");
      secondNote.addTag("AI-Generated");
      await secondNote.saveTx();
      var previousTable = new host.Item("note");
      previousTable.parentID = secondPaper.id;
      previousTable.setNote(
        '<pre data-ai-table-raw="true">Existing table</pre>',
      );
      previousTable.addTag("AI-Table");
      await previousTable.saveTx();
      main.maximize();
      try {
        for (var sidebarFixture of [
          [paper, "Editor focus fixture."],
          [secondPaper, "Second sidebar summary fixture."],
          [paper, "Editor focus fixture."],
          [secondPaper, "Second sidebar summary fixture."],
        ]) {
          await main.ZoteroPane.selectItem(sidebarFixture[0].id);
          var sidebarShell;
          await waitFor(function () {
            sidebarShell = main.document.querySelector(
              ".ai-butler-sidebar-shell",
            );
            return (
              sidebarShell &&
              sidebarShell.textContent.includes(sidebarFixture[1])
            );
          }, "sidebar summary loaded");
          var sidebarBody = sidebarShell.parentElement;
          var sidebarSection = sidebarBody.closest("item-pane-custom-section");
          var sidebarScroller = sidebarSection.parentElement;
          // Keep enough scroll range to move a zero-height section into view.
          var beforeSidebar = main.document.createElementNS(
            "http://www.w3.org/1999/xhtml",
            "div",
          );
          var afterSidebar = beforeSidebar.cloneNode();
          beforeSidebar.style.height = afterSidebar.style.height =
            main.innerHeight * 2 + "px";
          beforeSidebar.style.flexShrink = afterSidebar.style.flexShrink = "0";
          sidebarSection.before(beforeSidebar);
          sidebarSection.after(afterSidebar);
          try {
            sidebarScroller.scrollTop = 0;
            // Reproduce the initial off-screen measurement, then recover by scroll alone.
            main.dispatchEvent(new main.Event("resize"));
            var hiddenMeasurements = 0;
            await waitFor(function () {
              var hidden =
                sidebarBody.getBoundingClientRect().top > main.innerHeight &&
                sidebarBody.style.height === "0px";
              hiddenMeasurements = hidden ? hiddenMeasurements + 1 : 0;
              // Drain initial ResizeObserver deliveries before testing position-only changes.
              return hiddenMeasurements >= 3;
            }, "offscreen sidebar has zero height");
            var summaryBeforeScroll = sidebarShell.textContent;
            sidebarSection.scrollIntoView({
              block: "start",
              behavior: "instant",
            });
            await waitFor(function () {
              return (
                sidebarBody.getBoundingClientRect().height > 100 &&
                sidebarShell.getBoundingClientRect().height > 100
              );
            }, "sidebar recovers by scrolling without resize");
            assert(
              sidebarBody.querySelector(".ai-butler-sidebar-shell") ===
                sidebarShell &&
                sidebarShell.textContent === summaryBeforeScroll,
              "sidebarScrollPreservesLoadedSummary" + sidebarFixture[0].id,
            );
          } catch (error) {
            checks.sidebarViewportFailure = {
              bodyConnected: sidebarBody.isConnected,
              shellConnected: sidebarShell.isConnected,
              bodyTop: sidebarBody.getBoundingClientRect().top,
              bodyHeight: sidebarBody.getBoundingClientRect().height,
              styleHeight: sidebarBody.style.height,
              viewportHeight: main.innerHeight,
              scrollTop: sidebarScroller.scrollTop,
              scrollHeight: sidebarScroller.scrollHeight,
              clientHeight: sidebarScroller.clientHeight,
              currentShell:
                sidebarBody.querySelector(".ai-butler-sidebar-shell") ===
                sidebarShell,
            };
            throw error;
          } finally {
            beforeSidebar.remove();
            afterSidebar.remove();
          }
        }
        assert(true, "sidebarViewportRecoveryAfterItemSwitch");

        var visibility = JSON.parse(
          host.Prefs.get(sidebarVisibilityPref, true),
        );
        visibility.table = true;
        var findSidebar = function (query) {
          return main.document.querySelector(
            ".ai-butler-sidebar-shell " + query,
          );
        };
        var toggleChat = async function (enabled) {
          visibility.quickChat = enabled;
          host.Prefs.set(
            sidebarVisibilityPref,
            JSON.stringify(visibility),
            true,
          );
          findSidebar(".ai-butler-sidebar-refresh").click();
          await waitFor(function () {
            return !!findSidebar("#ai-butler-inline-chat textarea") === enabled;
          }, "toggle quick chat");
        };
        await toggleChat(true);
        var refill = findSidebar(".ai-butler-table-section button");
        var originalId = previousTable.id;
        refill.click();
        assert(
          refill.style.pointerEvents === "none",
          "tableRegenerationStarted",
        );
        await waitFor(function () {
          return refill.style.pointerEvents === "auto";
        }, "table regeneration without a PDF");
        var retained = await host.Items.getAsync(originalId);
        assert(
          secondPaper.getNotes().includes(originalId) &&
            retained &&
            retained.getNote().includes("Existing table"),
          "missingPdfPreservesTable",
        );
        var composer = findSidebar("#ai-butler-inline-chat textarea");
        composer.value = "Unsent question";
        composer.dispatchEvent(new main.Event("input"));
        await toggleChat(false);
        await toggleChat(true);
        assert(
          findSidebar("#ai-butler-inline-chat textarea").value ===
            "Unsent question",
          "hiddenChatPreservesDraft",
        );
      } finally {
        host.Prefs.set(sidebarVisibilityPref, previousSidebarVisibility, true);
        host.Prefs.set(sidebarTabPref, previousSidebarTab, true);
      }
      await main.ZoteroPane.selectItem(note.id);
      var editor;
      var editable;
      await waitFor(function () {
        editor = host.Notes._editorInstances.find(function (instance) {
          return instance._item && instance._item.id === note.id;
        });
        editable =
          editor && editor._iframeWindow.document.querySelector(".ProseMirror");
        return editable;
      }, "native note editor");
      await waitForPromise(editor._initPromise, "native editor initialization");
      stage("native editor ready");
      editable.focus();
      var editorDocument = editable.ownerDocument;
      // Focus alone does not always place a caret in a freshly loaded editor.
      var caret = editorDocument.createRange();
      caret.selectNodeContents(editable);
      caret.collapse(false);
      var selection = editorDocument.getSelection();
      selection.removeAllRanges();
      selection.addRange(caret);
      var redraws = 0;
      var columnRefreshes = 0;
      var refreshColumns = host.ItemTreeManager.refreshColumns;
      var redrawObserver = host.Notifier.registerObserver(
        {
          notify: function (event, type, ids) {
            if (
              event === "redraw" &&
              type === "item" &&
              (!ids.length || ids.indexOf(paper.id) >= 0)
            )
              redraws++;
          },
        },
        ["item"],
        "ai-butler-ui-focus-probe",
      );
      host.ItemTreeManager.refreshColumns = function () {
        columnRefreshes++;
        return refreshColumns.apply(this, arguments);
      };
      try {
        editorDocument.execCommand("insertText", false, "Saved edit 398");
        editorDocument.execCommand("insertParagraph", false, null);
        await waitFor(function () {
          return note.getNote().indexOf("Saved edit 398") >= 0;
        }, "native note autosave");
        await waitFor(function () {
          return redraws > 0;
        }, "status row redraw");
        assert(columnRefreshes === 0, "statusRedrawWithoutColumnRebuild");
        assert(
          host.Notes._editorInstances.indexOf(editor) >= 0 &&
            editorDocument.activeElement === editable &&
            main.ZoteroPane.getSelectedItems()[0].id === note.id,
          "nativeNoteEditorKeepsFocus",
        );
      } finally {
        host.ItemTreeManager.refreshColumns = refreshColumns;
        host.Notifier.unregisterObserver(redrawObserver);
      }
    }
    var tab = main.document.createXULElement
      ? main.document.createXULElement("browser")
      : main.document.createElementNS(
          "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul",
          "browser",
        );
    tab.setAttribute("type", "content");
    tab.setAttribute("style", "width:800px;height:600px");
    tab.setAttribute("src", "chrome://aiButler/content/mindmap.html");
    main.document.documentElement.appendChild(tab);
    try {
      await waitFor(function () {
        return (
          tab.contentWindow && tab.contentWindow.wrappedJSObject.initMindmap
        );
      }, "mindmap load");
      tab.contentWindow.wrappedJSObject.initMindmap(
        "# Compatibility\n## Unicode 中文",
      );
      await waitFor(function () {
        return tab.contentDocument.querySelector("svg .markmap-node");
      }, "mindmap render");
      assert(true, "mindmap");
    } finally {
      tab.remove();
    }
    // Zotero 10+ rejects the old single-library lookup with multiple rows selected.
    var tree = main.ZoteroPane.collectionsView;
    var multiSelect =
      typeof main.ZoteroPane.getSelectedLibraryIDs === "function" &&
      typeof tree.restoreSelection === "function";
    if (multiSelect) {
      var rows = [];
      for (var name of ["First collection", "Second collection"]) {
        var collection = new host.Collection();
        collection.name = name;
        await collection.saveTx();
        rows.push("C" + collection.id);
      }
      await tree.restoreSelection(rows);
      assert(
        main.ZoteroPane.getSelectedCollections().length === 2,
        "multiSelection",
      );
    }
    await waitForPromise(host.AIButler.hooks.onOpenSettings(), "open settings");
    var dashboard;
    await waitFor(function () {
      var windows = hostServices.wm.getEnumerator(null);
      while (windows.hasMoreElements()) {
        var candidate = windows.getNext();
        if (candidate.document.getElementById("ai-butler-main-window"))
          dashboard = candidate;
      }
      return (
        dashboard &&
        dashboard.document.getElementById("ai-butler-settings-scaffold")
      );
    }, "dashboard settings");
    assert(true, "settings");
    var settingsDoc = dashboard.document;
    if (multiSelect) {
      var agentError = settingsDoc.querySelector(".agent-ui-error");
      await waitFor(function () {
        return (
          agentError.textContent ||
          settingsDoc.querySelector(".agent-session-row.is-active")
        );
      }, "Agent session initialization");
      assert(!agentError.textContent, "agentWithMultipleCollections");
      await tree.selectLibrary(host.Libraries.userLibraryID);
    }
    function editBatch(size, interval) {
      settingsDoc.getElementById("settings-nav-api").click();
      var sizeInput = settingsDoc.getElementById("setting-batchSize");
      var intervalInput = settingsDoc.getElementById("setting-batchInterval");
      sizeInput.value = size;
      intervalInput.value = interval;
      intervalInput.dispatchEvent(
        new dashboard.Event("input", { bubbles: true }),
      );
    }
    function savedBatch(size, interval) {
      return (
        host.Prefs.get("extensions.zotero.aiButler.batchSize", true) === size &&
        host.Prefs.get("extensions.zotero.aiButler.batchInterval", true) ===
          interval
      );
    }
    editBatch("4", "3");
    settingsDoc.getElementById("settings-api-save").click();
    settingsDoc.getElementById("settings-nav-data").click();
    await host.Promise.delay(900);
    assert(savedBatch("4", "3"), "queueSettingsSurviveNavigationAfterSave");
    editBatch("2", "5");
    settingsDoc.getElementById("settings-nav-data").click();
    assert(savedBatch("2", "5"), "queueSettingsFlushOnNavigation");

    if (!legacy) {
      var chromeFlags = dashboard.docShell.treeOwner
        .QueryInterface(Components.interfaces.nsIInterfaceRequestor)
        .getInterface(Components.interfaces.nsIAppWindow).chromeFlags;
      assert(
        !(
          chromeFlags &
          Components.interfaces.nsIWebBrowserChrome.CHROME_OPENAS_DIALOG
        ),
        "mainWindowUsesNativeWindowControls",
      );
      dashboard.maximize();
      await waitFor(function () {
        return dashboard.windowState === dashboard.STATE_MAXIMIZED;
      }, "main window maximize");
      assert(true, "mainWindowMaximizes");
      dashboard.restore();
      await waitFor(function () {
        return dashboard.windowState === dashboard.STATE_NORMAL;
      }, "main window restore");
      assert(true, "mainWindowRestores");
      // Exercise the real click handler in a chrome dialog, using only fixture items.
      var citationScope = {
        Zotero: host,
        Services: hostServices,
        setTimeout: main.setTimeout.bind(main),
        clearTimeout: main.clearTimeout.bind(main),
        addon: host.AIButler,
        ztoolkit: toolkit,
        URL: main.URL,
        PathUtils: PathUtils,
        IOUtils: hostFiles,
      };
      var citationFile = Components.classes[
        "@mozilla.org/file/local;1"
      ].createInstance(Components.interfaces.nsIFile);
      citationFile.initWithPath(AGENT_CITATION_PROBE_PATH);
      hostServices.scriptloader.loadSubScript(
        hostServices.io.newFileURI(citationFile).spec,
        citationScope,
      );
      await citationScope.AgentCitationProbe.runAgentUIHostChecks(
        dashboard.document,
        assert,
        AGENT_STREAM_FIXTURE_URL,
      );
      var citationHost = dashboard.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      );
      dashboard.document.documentElement.appendChild(citationHost);
      var externalLaunches = 0;
      var launchURL = host.launchURL;
      host.launchURL = function () {
        externalLaunches++;
      };
      try {
        citationScope.AgentCitationProbe.renderAgentMarkdown(
          citationHost,
          "[Fixture paper](zotero://select/library/items/" + paper.key + ")",
        );
        citationHost.querySelector("a").click();
        await waitFor(function () {
          var selectedItems = main.ZoteroPane.getSelectedItems();
          return selectedItems.length === 1 && selectedItems[0].id === paper.id;
        }, "Agent citation selects library item");
        assert(externalLaunches === 0, "agentCitationBypassesExternalProtocol");
        assert(
          citationHost.querySelector("[role=alert]").hidden,
          "agentCitationNoError",
        );
        await host.Items.trashTx([paper.id]);
        citationHost.querySelector("a").click();
        await waitFor(function () {
          return !citationHost.querySelector("[role=alert]").hidden;
        }, "Agent missing citation feedback");
        assert(externalLaunches === 0, "agentMissingCitationStaysInternal");
      } finally {
        host.launchURL = launchURL;
        citationHost.remove();
      }
    }
    if (legacy) addon.userDisabled = true;
    else await addon.disable();
    await waitFor(function () {
      return !host.AIButler;
    }, "disable");
    await waitFor(function () {
      return dashboard.closed;
    }, "dashboard close");
    assert(
      dashboard.closed &&
        !main.document.getElementById("ai-butler-library-toolbar-btn") &&
        !main.document.getElementById("ai-butler-legacy-tab"),
      "cleanup",
    );
    if (legacy) addon.userDisabled = false;
    else await addon.enable();
    await waitFor(function () {
      return host.AIButler && host.AIButler.data.initialized;
    }, "reenable");
    assert(
      !!main.document.getElementById("ai-butler-library-toolbar-btn"),
      "reenable",
    );
    if (legacy) addon.userDisabled = true;
    else await addon.disable();
    await waitFor(function () {
      return !host.AIButler;
    }, "final cleanup");
  } catch (error) {
    checks.failure = String(error) + "\n" + error.stack;
    dump("AI_BUTLER_PROBE: " + checks.failure + "\n");
  }
  checks.finished = true;
  var report = JSON.stringify({ checks: checks, errors: errors }, null, 2);
  try {
    if (hostFiles.writeUTF8) await hostFiles.writeUTF8(REPORT_PATH, report);
    else
      await hostFiles.writeAtomic(REPORT_PATH, report, { encoding: "utf-8" });
  } finally {
    hostServices.console.unregisterListener(observer);
    hostServices.startup.quit(Components.interfaces.nsIAppStartup.eForceQuit);
  }
}
/* global Components, Services, ChromeUtils, IOUtils, REPORT_PATH, AGENT_CITATION_PROBE_PATH, dump */
