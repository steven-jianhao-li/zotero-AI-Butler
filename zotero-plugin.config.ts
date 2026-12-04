import modelDefaults from "./src/utils/modelDefaults.json";
import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";
import { buildCompatibility } from "./scripts/build-compatibility.mjs";
import { bundleKatexAssets } from "./scripts/bundle-katex-assets.mjs";

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  updateURL: `https://github.com/{{owner}}/{{repo}}/releases/download/release/update.json`,
  xpiDownloadLink:
    "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",

  build: {
    hooks: {
      "build:bundle": async (context) => {
        // Renderer class names and fonts must match before legacy assets are copied.
        await bundleKatexAssets(context.dist);
        await buildCompatibility(context);
      },
    },
    assets: ["addon/**/*.*"],
    define: {
      ...pkg.config,
      ...modelDefaults,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        target: "firefox115",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
      {
        entryPoints: ["src/compatibility/runtime.ts"],
        bundle: true,
        target: "firefox115",
        outfile: ".scaffold/build/addon/content/scripts/compatibility.js",
      },
      {
        entryPoints: ["src/prefs-entry.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        target: "firefox115",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}-prefs.js`,
      },
    ],
  },

  test: {
    waitForPlugin: `() => Zotero.${pkg.config.addonInstance}.data.initialized`,
  },

  // If you need to see a more detailed log, uncomment the following line:
  // logLevel: "trace",
});
