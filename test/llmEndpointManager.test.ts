import { expect } from "chai";
import { config } from "../package.json";
import {
  LLMEndpointManager,
  type LLMEndpoint,
} from "../src/modules/llmEndpointManager";

const prefKeys = [
  "llmEndpoints",
  "llmRoutingStrategy",
  "llmRoundRobinCursor",
  "multiModelSummaryEnabled",
  "multiModelSummaryEndpointIds",
  "maxApiSwitchCount",
  "reasoningEffort",
  "pdfProcessMode",
  "provider",
  "openaiApiUrl",
  "openaiApiKey",
  "openaiApiModel",
  "openaiCompatApiUrl",
  "openaiCompatApiKey",
  "openaiCompatModel",
  "geminiApiUrl",
  "geminiApiKey",
  "geminiModel",
  "anthropicApiUrl",
  "anthropicApiKey",
  "anthropicModel",
  "openRouterApiUrl",
  "openRouterApiKey",
  "openRouterModel",
  "volcanoArkApiUrl",
  "volcanoArkApiKey",
  "volcanoArkModel",
  "ollamaApiUrl",
  "ollamaApiKey",
  "ollamaModel",
];

function prefName(key: string): string {
  return `${config.prefsPrefix}.${key}`;
}

function makeEndpoint(id: string, enabled = true): LLMEndpoint {
  return {
    id,
    name: id.toUpperCase(),
    providerType: "openai",
    apiUrl: "https://api.openai.com/v1/responses",
    apiKey: `sk-${id}`,
    model: "gpt-5",
    enabled,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("LLMEndpointManager", function () {
  const originals = new Map<string, unknown>();

  beforeEach(function () {
    originals.clear();
    for (const key of prefKeys) {
      const fullKey = prefName(key);
      originals.set(key, Zotero.Prefs.get(fullKey, true));
      Zotero.Prefs.clear(fullKey, true);
    }
  });

  afterEach(function () {
    for (const key of prefKeys) {
      const fullKey = prefName(key);
      const value = originals.get(key);
      if (value === undefined) Zotero.Prefs.clear(fullKey, true);
      else Zotero.Prefs.set(fullKey, value as any, true);
    }
  });

  it("migrates an empty endpoint list from legacy provider prefs", function () {
    Zotero.Prefs.set(prefName("llmEndpoints"), "[]", true);
    Zotero.Prefs.set(prefName("provider"), "openai-compat", true);
    Zotero.Prefs.set(
      prefName("openaiCompatApiUrl"),
      "https://example.test/v1/chat/completions",
      true,
    );
    Zotero.Prefs.set(prefName("openaiCompatApiKey"), "sk-legacy", true);
    Zotero.Prefs.set(prefName("openaiCompatModel"), "legacy-model", true);

    const endpoints = LLMEndpointManager.getEndpoints();

    expect(endpoints).to.have.length(1);
    expect(endpoints[0]).to.include({
      id: "endpoint-legacy-primary",
      providerType: "openai-compat",
      apiUrl: "https://example.test/v1/chat/completions",
      apiKey: "sk-legacy",
      model: "legacy-model",
      reasoningEffort: "default",
      enabled: true,
    });
  });

  it("never imports an OpenAI key for a keyless local endpoint, including on resync", function () {
    const url = "http://192.168.1.20:8000/v1";
    Zotero.Prefs.set(prefName("provider"), "openai-compat", true);
    Zotero.Prefs.set(prefName("openaiCompatApiUrl"), url, true);
    Zotero.Prefs.set(prefName("openaiCompatApiKey"), "  ", true);
    Zotero.Prefs.set(prefName("openaiCompatModel"), "local-model", true);
    Zotero.Prefs.set(prefName("openaiApiKey"), "unrelated-key", true);

    const [local] = LLMEndpointManager.getEndpoints();
    expect(local.apiKey).to.equal("");
    expect(LLMEndpointManager.isEndpointUsable(local)).to.equal(true);
    Zotero.Prefs.set(prefName("openaiApiUrl"), url + "/responses", true);
    LLMEndpointManager.syncLegacyPrimaryEndpointFromPrefs();
    expect(LLMEndpointManager.getEndpoints()[0].apiKey).to.equal("");

    Zotero.Prefs.set(prefName("openaiCompatApiKey"), " local-token ", true);
    LLMEndpointManager.syncLegacyPrimaryEndpointFromPrefs();
    expect(LLMEndpointManager.getEndpoints()[0].apiKey).to.equal("local-token");
  });

  it("limits legacy OpenAI key reuse to the same hosted origin", function () {
    Zotero.Prefs.set(prefName("provider"), "openai-compat", true);
    Zotero.Prefs.set(prefName("openaiApiKey"), "legacy-key", true);
    Zotero.Prefs.set(
      prefName("openaiApiUrl"),
      "https://api.openai.com/v1/responses",
      true,
    );
    Zotero.Prefs.set(
      prefName("openaiCompatApiUrl"),
      "https://api.openai.com/v1/chat/completions",
      true,
    );
    expect(LLMEndpointManager.getEndpoints()[0].apiKey).to.equal("legacy-key");

    for (const url of [
      "https://example.invalid/v1",
      "http://api.openai.com/v1",
      "ftp://localhost/v1",
      "not a URL",
    ]) {
      Zotero.Prefs.set(prefName("openaiCompatApiUrl"), url, true);
      LLMEndpointManager.syncLegacyPrimaryEndpointFromPrefs();
      expect(LLMEndpointManager.getEndpoints()[0].apiKey, url).to.equal("");
    }
  });

  it("defaults official OpenAI endpoints to medium reasoning effort", function () {
    Zotero.Prefs.set(prefName("llmEndpoints"), "[]", true);
    Zotero.Prefs.set(prefName("provider"), "openai", true);

    const endpoints = LLMEndpointManager.getEndpoints();

    expect(endpoints[0]).to.include({
      providerType: "openai",
      reasoningEffort: "medium",
    });
  });

  it("syncs the migrated legacy endpoint from current provider prefs", function () {
    LLMEndpointManager.saveEndpoints([
      {
        ...makeEndpoint("endpoint-legacy-primary"),
        apiKey: "",
        model: "",
      },
    ]);
    Zotero.Prefs.set(prefName("provider"), "google", true);
    Zotero.Prefs.set(
      prefName("geminiApiUrl"),
      "https://generativelanguage.googleapis.com",
      true,
    );
    Zotero.Prefs.set(prefName("geminiApiKey"), "gemini-key", true);
    Zotero.Prefs.set(prefName("geminiModel"), "gemini-test-model", true);

    const synced = LLMEndpointManager.syncLegacyPrimaryEndpointFromPrefs();
    const endpoints = LLMEndpointManager.getEndpoints();

    expect(synced).not.to.equal(null);
    expect(synced!).to.include({
      id: "endpoint-legacy-primary",
      providerType: "google",
      apiKey: "gemini-key",
      model: "gemini-test-model",
      enabled: true,
    });
    expect(endpoints).to.have.length(1);
    expect(LLMEndpointManager.isEndpointUsable(endpoints[0])).to.equal(true);
  });

  it("defaults only the official Chat Completions URL when a stored model is empty", function () {
    const official = LLMEndpointManager.createEndpoint("openai-compat");
    expect(official.model).to.equal("gpt-6-luna");
    const gateway = {
      ...official,
      id: "gateway",
      apiUrl: "https://example.invalid/v1",
      model: "",
    };
    LLMEndpointManager.saveEndpoints([
      official,
      gateway,
      { ...gateway, id: "existing", model: "gpt-3.5-turbo" },
    ]);
    expect(
      LLMEndpointManager.getEndpoints().map((endpoint) => endpoint.model),
    ).to.deep.equal(["gpt-6-luna", "", "gpt-3.5-turbo"]);
  });

  it("does not overwrite manually created endpoints during legacy sync", function () {
    LLMEndpointManager.saveEndpoints([makeEndpoint("manual")]);
    Zotero.Prefs.set(prefName("provider"), "google", true);
    Zotero.Prefs.set(prefName("geminiApiKey"), "gemini-key", true);
    Zotero.Prefs.set(prefName("geminiModel"), "gemini-test-model", true);

    const synced = LLMEndpointManager.syncLegacyPrimaryEndpointFromPrefs();
    const endpoints = LLMEndpointManager.getEndpoints();

    expect(synced).to.equal(null);
    expect(endpoints).to.have.length(1);
    expect(endpoints[0]).to.include({
      id: "manual",
      providerType: "openai",
      apiKey: "sk-manual",
      model: "gpt-5",
    });
  });

  it("normalizes stored reasoning effort values", function () {
    LLMEndpointManager.saveEndpoints([
      { ...makeEndpoint("a"), reasoningEffort: "high" },
      {
        ...makeEndpoint("b"),
        providerType: "openai-compat",
        reasoningEffort: "invalid" as any,
      },
    ]);

    const endpoints = LLMEndpointManager.getEndpoints();

    expect(endpoints[0].reasoningEffort).to.equal("high");
    expect(endpoints[1].reasoningEffort).to.equal("default");
  });

  it("normalizes endpoint PDF modes and resolves global fallback", function () {
    Zotero.Prefs.set(prefName("pdfProcessMode"), "mineru", true);
    LLMEndpointManager.saveEndpoints([
      { ...makeEndpoint("a"), pdfProcessMode: "text" },
      { ...makeEndpoint("b"), pdfProcessMode: "invalid" as any },
    ]);

    const endpoints = LLMEndpointManager.getEndpoints();

    expect(endpoints[0].pdfProcessMode).to.equal("text");
    expect(endpoints[1].pdfProcessMode).to.equal("global");
    expect(
      LLMEndpointManager.getEffectivePdfProcessMode(endpoints[0]),
    ).to.equal("text");
    expect(
      LLMEndpointManager.getEffectivePdfProcessMode(endpoints[1]),
    ).to.equal("mineru");
  });

  it("returns priority route order and skips disabled endpoints", function () {
    LLMEndpointManager.saveEndpoints([
      makeEndpoint("a"),
      makeEndpoint("b", false),
      makeEndpoint("c"),
    ]);
    LLMEndpointManager.setRoutingStrategy("priority");
    Zotero.Prefs.set(prefName("maxApiSwitchCount"), "5", true);

    const route = LLMEndpointManager.prepareRoute();

    expect(route.strategy).to.equal("priority");
    expect(route.maxAttempts).to.equal(5);
    expect(route.endpoints.map((endpoint) => endpoint.id)).to.deep.equal([
      "a",
      "c",
    ]);
  });

  it("advances round-robin cursor after each attempted endpoint", function () {
    LLMEndpointManager.saveEndpoints([
      makeEndpoint("a"),
      makeEndpoint("b"),
      makeEndpoint("c"),
      makeEndpoint("d"),
    ]);
    LLMEndpointManager.setRoutingStrategy("roundRobin");
    Zotero.Prefs.set(prefName("llmRoundRobinCursor"), "b", true);

    const route = LLMEndpointManager.prepareRoute();
    expect(route.endpoints.map((endpoint) => endpoint.id)).to.deep.equal([
      "b",
      "c",
      "d",
      "a",
    ]);

    LLMEndpointManager.markEndpointAttempted("b");
    expect(Zotero.Prefs.get(prefName("llmRoundRobinCursor"), true)).to.equal(
      "c",
    );
    LLMEndpointManager.markEndpointAttempted("c");
    expect(Zotero.Prefs.get(prefName("llmRoundRobinCursor"), true)).to.equal(
      "d",
    );
  });

  it("throws clearly when no enabled endpoint exists", function () {
    LLMEndpointManager.saveEndpoints([makeEndpoint("a", false)]);

    expect(() => LLMEndpointManager.prepareRoute()).to.throw(
      "未配置可用的 LLM Endpoint",
    );
  });

  it("allows Ollama endpoints without API keys", function () {
    const endpoint: LLMEndpoint = {
      ...makeEndpoint("ollama"),
      providerType: "ollama",
      apiUrl: "http://localhost:11434",
      apiKey: "",
      model: "llama3.2",
    };

    expect(LLMEndpointManager.validateEndpoint(endpoint)).to.deep.equal([]);
    LLMEndpointManager.saveEndpoints([endpoint]);

    const route = LLMEndpointManager.prepareRoute();
    expect(route.endpoints[0]).to.include({
      providerType: "ollama",
      apiKey: "",
      model: "llama3.2",
    });
  });

  it("allows keyless OpenAI-compatible endpoints only on local hosts", function () {
    const local: LLMEndpoint = {
      ...makeEndpoint("local"),
      providerType: "openai-compat",
      apiUrl: "http://localhost:8000/v1",
      apiKey: "",
      model: "local-model",
    };
    const hosted: LLMEndpoint = {
      ...local,
      apiUrl: "https://api.openai.com/v1/chat/completions",
    };

    expect(LLMEndpointManager.validateEndpoint(local)).to.deep.equal([]);
    expect(LLMEndpointManager.isEndpointUsable(local)).to.equal(true);
    expect(LLMEndpointManager.validateEndpoint(hosted)).to.deep.equal([
      "apiKey",
    ]);
    expect(LLMEndpointManager.isEndpointUsable(hosted)).to.equal(false);
  });

  it("returns selected enabled endpoints for multi-model summaries", function () {
    LLMEndpointManager.saveEndpoints([
      makeEndpoint("a"),
      makeEndpoint("b", false),
      makeEndpoint("c"),
    ]);
    LLMEndpointManager.setMultiModelSummaryEnabled(true);
    LLMEndpointManager.setMultiModelSummaryEndpointIds([
      "c",
      "missing",
      "b",
      "c",
      "a",
    ]);

    expect(LLMEndpointManager.isMultiModelSummaryEnabled()).to.equal(true);
    expect(LLMEndpointManager.getMultiModelSummaryEndpointIds()).to.deep.equal([
      "c",
      "missing",
      "b",
      "a",
    ]);
    expect(
      LLMEndpointManager.getMultiModelSummaryEndpoints().map(
        (endpoint) => endpoint.id,
      ),
    ).to.deep.equal(["c", "a"]);
  });
});
