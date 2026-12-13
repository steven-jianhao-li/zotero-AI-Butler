import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import vm from "node:vm";
import { transformSync } from "esbuild";

const compile = (source) =>
  transformSync(source, { loader: "ts", format: "cjs" }).code;

test("provider requests require a process opt-in and never use manual credentials", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "butler-opt-in-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "scripts"));
  await mkdir(join(root, "src", "utils"), { recursive: true });
  for (const file of [
    "scripts/gen-env-setup.mjs",
    "src/utils/modelDefaults.json",
    "package.json",
  ])
    await copyFile(file, join(root, file));
  await writeFile(
    join(root, ".env"),
    [
      "AIBUTLER_LIVE_PROVIDER_TESTS=1",
      "GEMINI_API_KEY=standard-fixture",
      "MANUAL_GEMINI_API_KEY=manual-fixture",
    ].join("\n"),
  );
  const suite = compile(await readFile("test/llmProviders.test.ts", "utf8"));
  // Register Mocha cases without running callbacks or loading any HTTP client.
  for (const enabled of [false, true]) {
    const env = { ...process.env };
    delete env.AIBUTLER_LIVE_PROVIDER_TESTS;
    if (enabled) env.AIBUTLER_LIVE_PROVIDER_TESTS = "1";
    execFileSync(process.execPath, ["scripts/gen-env-setup.mjs"], {
      cwd: root,
      env,
    });
    const setup = await readFile(
      join(root, "test/00.env-setup.test.ts"),
      "utf8",
    );
    assert.equal(setup.includes("standard-fixture"), enabled);
    assert.ok(!setup.includes("manual-fixture"));
    const cases = [];
    const runtime = vm.createContext({
      Zotero: { Prefs: { set() {} } },
      require: () => ({ ProviderRegistry: { list: () => ["fixture"] } }),
      describe: (_title, register) => register(),
      it: (title) => {
        cases.push(title);
        return { timeout() {} };
      },
      after() {},
    });
    for (const code of [compile(setup), suite])
      vm.runInContext(
        code,
        Object.assign(runtime, { module: { exports: {} } }),
      );
    assert.ok(cases.includes("should have at least one provider registered"));
    assert.equal(cases.includes("connection"), enabled);
    if (!enabled) assert.equal(cases.length, 1);
  }
});
