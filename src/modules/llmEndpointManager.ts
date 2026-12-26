import modelDefaults from "../utils/modelDefaults.json";
import { getString } from "../utils/locale";
import { getPref, getUserPref, setPref } from "../utils/prefs";
import { defaultCompatibleModel } from "./llmproviders/shared/generationParams";
import {
  isLocalApiUrl,
  parseHttpApiUrl,
} from "./llmproviders/shared/localEndpoint";
import type { ProviderId } from "./apiKeyManager";
import { normalizeReasoningEffortSetting } from "./llmproviders/shared/reasoning";
import type { LLMReasoningEffortSetting } from "./llmproviders/types";

export type LLMEndpointProviderType = ProviderId;
export type LLMRoutingStrategy = "priority" | "roundRobin";
export type LLMPdfProcessMode = "base64" | "text" | "mineru";
export type LLMEndpointPdfProcessMode = "global" | LLMPdfProcessMode;

export interface LLMEndpoint {
  id: string;
  name: string;
  providerType: LLMEndpointProviderType;
  apiUrl: string;
  apiKey: string;
  model: string;
  customHeaders?: string;
  reasoningEffort?: LLMReasoningEffortSetting;
  pdfProcessMode?: LLMEndpointPdfProcessMode;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LLMEndpointRoute {
  endpoints: LLMEndpoint[];
  strategy: LLMRoutingStrategy;
  maxAttempts: number;
}

export interface ProviderDefaults {
  label: string;
  apiUrl: string;
  model: string;
  reasoningEffort?: LLMReasoningEffortSetting;
}

type ProviderDefaultsConfig = Omit<ProviderDefaults, "label"> & {
  labelKey: string;
};

const PROVIDER_DEFAULTS: Record<
  LLMEndpointProviderType,
  ProviderDefaultsConfig
> = {
  "openai-compat": {
    labelKey: "llm-endpoint-provider-openai-compat",
    apiUrl: "https://api.openai.com/v1/chat/completions",
    model: modelDefaults.openaiCompatModel,
    reasoningEffort: "default",
  },
  openai: {
    labelKey: "llm-endpoint-provider-openai",
    apiUrl: "https://api.openai.com/v1/responses",
    model: modelDefaults.openaiApiModel,
    reasoningEffort: "medium",
  },
  google: {
    labelKey: "llm-endpoint-provider-google",
    apiUrl: "https://generativelanguage.googleapis.com",
    model: modelDefaults.geminiModel,
    reasoningEffort: "default",
  },
  anthropic: {
    labelKey: "llm-endpoint-provider-anthropic",
    apiUrl: "https://api.anthropic.com",
    model: modelDefaults.anthropicModel,
    reasoningEffort: "default",
  },
  openrouter: {
    labelKey: "llm-endpoint-provider-openrouter",
    apiUrl: "https://openrouter.ai/api/v1/chat/completions",
    model: "google/gemma-3-27b-it",
    reasoningEffort: "default",
  },
  volcanoark: {
    labelKey: "llm-endpoint-provider-volcanoark",
    apiUrl: "https://ark.cn-beijing.volces.com/api/v3/responses",
    model: modelDefaults.volcanoArkModel,
    reasoningEffort: "default",
  },
  ollama: {
    labelKey: "llm-endpoint-provider-ollama",
    apiUrl: "http://localhost:11434",
    model: "llama3.2",
    reasoningEffort: "default",
  },
};

const PROVIDER_TYPES = Object.keys(
  PROVIDER_DEFAULTS,
) as LLMEndpointProviderType[];

const LEGACY_PRIMARY_ENDPOINT_ID = "endpoint-legacy-primary";

function nowIso(): string {
  return new Date().toISOString();
}

function makeEndpointId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `endpoint-${Date.now().toString(36)}-${random}`;
}

function safeProviderType(raw: unknown): LLMEndpointProviderType {
  const value = String(raw || "").toLowerCase();
  if (value.includes("gemini")) return "google";
  if (value.includes("claude")) return "anthropic";
  if (value.includes("ollama")) return "ollama";
  if (PROVIDER_TYPES.includes(value as LLMEndpointProviderType)) {
    return value as LLMEndpointProviderType;
  }
  return "openai";
}

function normalizeGlobalPdfProcessMode(raw: unknown): LLMPdfProcessMode {
  const value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value === "text" || value === "mineru") return value;
  return "base64";
}

function normalizeEndpointPdfProcessMode(
  raw: unknown,
): LLMEndpointPdfProcessMode {
  const value = String(raw || "")
    .trim()
    .toLowerCase();
  if (value === "base64" || value === "text" || value === "mineru") {
    return value;
  }
  return "global";
}

function parseJsonArray(raw: unknown): unknown[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeEndpoint(
  raw: Partial<LLMEndpoint>,
  fallbackIndex: number,
): LLMEndpoint {
  const providerType = safeProviderType(raw.providerType);
  const defaults = providerDefaults(providerType);
  const apiUrl = String(raw.apiUrl || defaults.apiUrl).trim();
  const createdAt = raw.createdAt || nowIso();
  return {
    id: String(raw.id || "").trim() || makeEndpointId(),
    name:
      String(raw.name || "").trim() || `${defaults.label} ${fallbackIndex + 1}`,
    providerType,
    apiUrl,
    apiKey: String(raw.apiKey || "").trim(),
    model:
      String(raw.model || "").trim() ||
      (providerType === "openai-compat"
        ? defaultCompatibleModel(apiUrl)
        : defaults.model),
    customHeaders:
      typeof raw.customHeaders === "string" ? raw.customHeaders.trim() : "",
    reasoningEffort: normalizeReasoningEffortSetting(
      raw.reasoningEffort,
      defaults.reasoningEffort || "default",
    ),
    pdfProcessMode: normalizeEndpointPdfProcessMode(raw.pdfProcessMode),
    enabled: raw.enabled !== false,
    createdAt,
    updatedAt: raw.updatedAt || createdAt,
  };
}

function providerDefaults(
  providerType: LLMEndpointProviderType,
): ProviderDefaults {
  const { labelKey, ...defaults } =
    PROVIDER_DEFAULTS[providerType] || PROVIDER_DEFAULTS.openai;
  return {
    ...defaults,
    label: getString(labelKey),
  };
}

export class LLMEndpointManager {
  static providerTypes(): LLMEndpointProviderType[] {
    return [...PROVIDER_TYPES];
  }

  static providerDefaults(
    providerType: LLMEndpointProviderType,
  ): ProviderDefaults {
    return providerDefaults(providerType);
  }

  static legacyCompatibleModel(): string {
    const apiUrl = String(getPref("openaiCompatApiUrl") || "");
    const saved = getUserPref("openaiCompatModel")?.trim();
    if (saved) return saved;
    // Early configurations could store a gateway's model under the OpenAI key.
    const legacyModel =
      !getPref("openaiCompatModel")?.trim() &&
      getUserPref("openaiApiModel")?.trim();
    return legacyModel || defaultCompatibleModel(apiUrl);
  }

  static providerLabel(providerType: string): string {
    return this.providerDefaults(safeProviderType(providerType)).label;
  }

  static providerAllowsEmptyApiKey(
    providerType: string,
    apiUrl?: string,
  ): boolean {
    const type = safeProviderType(providerType);
    if (type === "ollama") return true;
    // Self-hosted OpenAI-compatible servers usually run without a key.
    return type === "openai-compat" && isLocalApiUrl(apiUrl);
  }

  static isEndpointUsable(
    endpoint: Pick<LLMEndpoint, "apiUrl" | "apiKey" | "model" | "providerType">,
  ): boolean {
    return (
      endpoint.apiUrl.trim().length > 0 &&
      endpoint.model.trim().length > 0 &&
      (endpoint.apiKey.trim().length > 0 ||
        this.providerAllowsEmptyApiKey(endpoint.providerType, endpoint.apiUrl))
    );
  }

  static normalizePdfProcessMode(raw: unknown): LLMEndpointPdfProcessMode {
    return normalizeEndpointPdfProcessMode(raw);
  }

  static getGlobalPdfProcessMode(): LLMPdfProcessMode {
    return normalizeGlobalPdfProcessMode(getPref("pdfProcessMode" as any));
  }

  static getEffectivePdfProcessMode(
    endpoint?: Pick<LLMEndpoint, "pdfProcessMode"> | null,
  ): LLMPdfProcessMode {
    const endpointMode = normalizeEndpointPdfProcessMode(
      endpoint?.pdfProcessMode,
    );
    return endpointMode === "global"
      ? this.getGlobalPdfProcessMode()
      : endpointMode;
  }

  static pdfProcessModeLabel(mode: LLMEndpointPdfProcessMode): string {
    switch (normalizeEndpointPdfProcessMode(mode)) {
      case "base64":
        return getString("endpoint-pdf-base64-short");
      case "text":
        return getString("endpoint-pdf-text-short");
      case "mineru":
        return "MinerU";
      default:
        return getString("endpoint-pdf-global-short");
    }
  }

  static createEndpoint(
    providerType: LLMEndpointProviderType = "openai-compat",
  ): LLMEndpoint {
    const defaults = this.providerDefaults(providerType);
    const timestamp = nowIso();
    return {
      id: makeEndpointId(),
      name: defaults.label,
      providerType,
      apiUrl: defaults.apiUrl,
      apiKey: "",
      model: defaults.model,
      customHeaders: "",
      reasoningEffort: defaults.reasoningEffort || "default",
      pdfProcessMode: "global",
      enabled: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  }

  static getEndpoints(): LLMEndpoint[] {
    const stored = this.readStoredEndpoints();
    if (stored.length > 0) return stored;
    const migrated = [this.createLegacyEndpoint()];
    this.saveEndpoints(migrated);
    return migrated;
  }

  static getEnabledEndpoints(): LLMEndpoint[] {
    return this.getEndpoints().filter((endpoint) => endpoint.enabled);
  }

  static saveEndpoints(endpoints: LLMEndpoint[]): void {
    const seen = new Set<string>();
    const normalized = endpoints.map((endpoint, index) => {
      const item = normalizeEndpoint(endpoint, index);
      while (seen.has(item.id)) item.id = makeEndpointId();
      seen.add(item.id);
      item.updatedAt = nowIso();
      return item;
    });
    setPref("llmEndpoints", JSON.stringify(normalized));
  }

  static upsertEndpoint(endpoint: LLMEndpoint): void {
    const endpoints = this.getEndpoints();
    const index = endpoints.findIndex((item) => item.id === endpoint.id);
    if (index >= 0) endpoints[index] = endpoint;
    else endpoints.push(endpoint);
    this.saveEndpoints(endpoints);
  }

  static removeEndpoint(endpointId: string): void {
    this.saveEndpoints(
      this.getEndpoints().filter((endpoint) => endpoint.id !== endpointId),
    );
  }

  static moveEndpoint(endpointId: string, direction: -1 | 1): void {
    const endpoints = this.getEndpoints();
    const index = endpoints.findIndex((endpoint) => endpoint.id === endpointId);
    const next = index + direction;
    if (index < 0 || next < 0 || next >= endpoints.length) return;
    const [endpoint] = endpoints.splice(index, 1);
    endpoints.splice(next, 0, endpoint);
    this.saveEndpoints(endpoints);
  }

  static getRoutingStrategy(): LLMRoutingStrategy {
    const raw = String(getPref("llmRoutingStrategy") || "").trim();
    return raw === "roundRobin" ? "roundRobin" : "priority";
  }

  static setRoutingStrategy(strategy: LLMRoutingStrategy): void {
    setPref("llmRoutingStrategy", strategy);
  }

  static getMaxAttemptCount(): number {
    const raw = String(getPref("maxApiSwitchCount" as any) || "3");
    const parsed = parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 3;
  }

  static prepareRoute(): LLMEndpointRoute {
    let enabled = this.getEnabledEndpoints();
    if (!enabled.some((endpoint) => this.isEndpointUsable(endpoint))) {
      this.syncLegacyPrimaryEndpointFromPrefs();
      enabled = this.getEnabledEndpoints();
    }
    if (enabled.length === 0) {
      throw new Error(getString("llm-error-no-enabled-endpoints"));
    }

    const strategy = this.getRoutingStrategy();
    const maxAttempts = this.getMaxAttemptCount();
    if (strategy === "priority") {
      return { endpoints: enabled, strategy, maxAttempts };
    }

    const cursor = this.getRoundRobinCursor();
    const start = enabled.findIndex((endpoint) => endpoint.id === cursor);
    const startIndex = start >= 0 ? start : 0;
    return {
      endpoints: [
        ...enabled.slice(startIndex),
        ...enabled.slice(0, startIndex),
      ],
      strategy,
      maxAttempts,
    };
  }

  static markEndpointAttempted(endpointId: string): void {
    if (this.getRoutingStrategy() !== "roundRobin") return;
    const enabled = this.getEnabledEndpoints();
    if (enabled.length === 0) return;
    const index = enabled.findIndex((endpoint) => endpoint.id === endpointId);
    const next = enabled[(index >= 0 ? index + 1 : 0) % enabled.length];
    if (next) setPref("llmRoundRobinCursor", next.id);
  }

  static getEndpoint(endpointId: string): LLMEndpoint | undefined {
    return this.getEndpoints().find((endpoint) => endpoint.id === endpointId);
  }

  static isMultiModelSummaryEnabled(): boolean {
    return (getPref("multiModelSummaryEnabled") as boolean) === true;
  }

  static setMultiModelSummaryEnabled(enabled: boolean): void {
    setPref("multiModelSummaryEnabled", enabled);
  }

  static getMultiModelSummaryEndpointIds(): string[] {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const value of parseJsonArray(
      getPref("multiModelSummaryEndpointIds"),
    )) {
      const id = String(value || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }

  static setMultiModelSummaryEndpointIds(ids: string[]): void {
    const seen = new Set<string>();
    const normalized = ids
      .map((id) => String(id || "").trim())
      .filter((id) => {
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    setPref("multiModelSummaryEndpointIds", JSON.stringify(normalized));
  }

  static getMultiModelSummaryEndpoints(): LLMEndpoint[] {
    const selectedIds = this.getMultiModelSummaryEndpointIds();
    if (selectedIds.length === 0) return [];

    const enabledById = new Map(
      this.getEnabledEndpoints().map((endpoint) => [endpoint.id, endpoint]),
    );
    return selectedIds
      .map((id) => enabledById.get(id))
      .filter((endpoint): endpoint is LLMEndpoint => Boolean(endpoint));
  }

  static validateEndpoint(endpoint: LLMEndpoint): string[] {
    const missing: string[] = [];
    if (!endpoint.name.trim()) missing.push("name");
    if (!endpoint.apiUrl.trim()) missing.push("apiUrl");
    if (
      !this.providerAllowsEmptyApiKey(endpoint.providerType, endpoint.apiUrl) &&
      !endpoint.apiKey.trim()
    ) {
      missing.push("apiKey");
    }
    if (!endpoint.model.trim()) missing.push("model");
    return missing;
  }

  static syncLegacyPrimaryEndpointFromPrefs(): LLMEndpoint | null {
    const stored = this.readStoredEndpoints();
    const legacyEndpoint = this.createLegacyEndpoint();

    if (stored.length === 0) {
      this.saveEndpoints([legacyEndpoint]);
      return legacyEndpoint;
    }

    const index = stored.findIndex(
      (endpoint) => endpoint.id === LEGACY_PRIMARY_ENDPOINT_ID,
    );
    if (index < 0) return null;

    const previous = stored[index];
    const synced: LLMEndpoint = {
      ...legacyEndpoint,
      createdAt: previous.createdAt,
      enabled: previous.enabled,
      customHeaders: previous.customHeaders || "",
      pdfProcessMode: previous.pdfProcessMode || "global",
    };

    if (this.endpointCoreEquals(previous, synced)) {
      return previous;
    }

    stored[index] = synced;
    this.saveEndpoints(stored);
    return synced;
  }

  private static readStoredEndpoints(): LLMEndpoint[] {
    return parseJsonArray(getPref("llmEndpoints")).map((item, index) =>
      normalizeEndpoint(item as Partial<LLMEndpoint>, index),
    );
  }

  private static getRoundRobinCursor(): string {
    return String(getPref("llmRoundRobinCursor") || "").trim();
  }

  private static createLegacyEndpoint(): LLMEndpoint {
    const providerType = safeProviderType(
      getPref("provider") || "openai-compat",
    );
    const defaults = this.providerDefaults(providerType);
    const timestamp = nowIso();
    return {
      id: LEGACY_PRIMARY_ENDPOINT_ID,
      name: defaults.label,
      providerType,
      apiUrl: this.getLegacyApiUrl(providerType),
      apiKey: this.getLegacyApiKey(providerType),
      model:
        providerType === "openai-compat"
          ? this.legacyCompatibleModel()
          : this.getLegacyModel(providerType) || defaults.model,
      reasoningEffort: this.getLegacyReasoningEffort(providerType),
      pdfProcessMode: "global",
      enabled: true,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  }

  private static getLegacyApiUrl(
    providerType: LLMEndpointProviderType,
  ): string {
    const keyByProvider = {
      openai: "openaiApiUrl",
      "openai-compat": "openaiCompatApiUrl",
      google: "geminiApiUrl",
      anthropic: "anthropicApiUrl",
      openrouter: "openRouterApiUrl",
      volcanoark: "volcanoArkApiUrl",
      ollama: "ollamaApiUrl",
    } as const;
    return (
      getPref(keyByProvider[providerType])?.trim() ||
      PROVIDER_DEFAULTS[providerType].apiUrl
    );
  }

  static getLegacyApiKey(providerType: LLMEndpointProviderType): string {
    const keyByProvider = {
      openai: "openaiApiKey",
      "openai-compat": "openaiCompatApiKey",
      google: "geminiApiKey",
      anthropic: "anthropicApiKey",
      openrouter: "openRouterApiKey",
      volcanoark: "volcanoArkApiKey",
      ollama: "ollamaApiKey",
    } as const;
    const value = getPref(keyByProvider[providerType])?.trim() || "";
    if (providerType !== "openai-compat" || value) return value;

    // Early versions shared a key between the two OpenAI APIs. Never copy it
    // to a local service or a different origin during migration or resync.
    const target = parseHttpApiUrl(this.getLegacyApiUrl(providerType));
    if (!target || isLocalApiUrl(target.href)) return "";
    const source = parseHttpApiUrl(this.getLegacyApiUrl("openai"));
    return source?.origin === target.origin
      ? getPref("openaiApiKey")?.trim() || ""
      : "";
  }

  private static getLegacyModel(providerType: LLMEndpointProviderType): string {
    const keyByProvider: Record<LLMEndpointProviderType, string> = {
      openai: "openaiApiModel",
      "openai-compat": "openaiCompatModel",
      google: "geminiModel",
      anthropic: "anthropicModel",
      openrouter: "openRouterModel",
      volcanoark: "volcanoArkModel",
      ollama: "ollamaModel",
    };
    const value = String(getPref(keyByProvider[providerType] as any) || "");
    return value.trim();
  }

  private static getLegacyReasoningEffort(
    providerType: LLMEndpointProviderType,
  ): LLMReasoningEffortSetting {
    const defaults = this.providerDefaults(providerType);
    const reasoningEffort = normalizeReasoningEffortSetting(
      getPref("reasoningEffort" as any),
      defaults.reasoningEffort || "default",
    );
    return reasoningEffort === "default"
      ? defaults.reasoningEffort || "default"
      : reasoningEffort;
  }

  private static endpointCoreEquals(a: LLMEndpoint, b: LLMEndpoint): boolean {
    return (
      a.id === b.id &&
      a.name === b.name &&
      a.providerType === b.providerType &&
      a.apiUrl === b.apiUrl &&
      a.apiKey === b.apiKey &&
      a.model === b.model &&
      (a.customHeaders || "") === (b.customHeaders || "") &&
      a.reasoningEffort === b.reasoningEffort &&
      (a.pdfProcessMode || "global") === (b.pdfProcessMode || "global") &&
      a.enabled === b.enabled
    );
  }
}

export default LLMEndpointManager;
