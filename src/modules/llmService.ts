/**
 * 统一 LLM 中间件。
 *
 * 上层功能只描述任务、提示词和内容来源；本层负责：
 * - 读取 Provider 与通用配置
 * - 按 Provider 能力选择 PDF/Base64/Text 输入形态
 * - 执行密钥轮换与重试
 * - 返回统一 LLMResponse
 */
import modelDefaults from "../utils/modelDefaults.json";
import { getString } from "../utils/locale";
import { getPref } from "../utils/prefs";
import { getConfiguredSummaryPrompt } from "../utils/prompts";
import {
  applyOutputLanguageToConversation,
  applyOutputLanguageToPrompt,
} from "../utils/outputLanguage";
import { ApiKeyManager, type ProviderId } from "./apiKeyManager";
import {
  LLMEndpointManager,
  type LLMEndpoint,
  type LLMPdfProcessMode,
} from "./llmEndpointManager";
import { ContentExtractor } from "./contentExtractor";
import { EPUBExtractionError } from "./epubExtractor";
import { PDFExtractor, PDFTextExtractionError } from "./pdfExtractor";
import type { TaskProgressMeta } from "./taskQueue";
import { ProviderRegistry } from "./llmproviders/ProviderRegistry";
import "./llmproviders";
import type { ILlmProvider, PdfFileInfo } from "./llmproviders/ILlmProvider";
import {
  connectionTestTokenLimit,
  type ConnectionTestMode,
} from "./llmproviders/shared/connectionTest";
import {
  normalizeReasoningEffortSetting,
  resolveReasoningEffort,
} from "./llmproviders/shared/reasoning";
import { sanitizeLLMOutputText } from "./llmproviders/shared/outputSanitizer";
import { requestAgentTurn } from "./llmproviders/shared/agentTransport";
import { parseCustomRequestHeaders } from "./llmproviders/shared/requestHeaders";
import type {
  LLMAgentMessage,
  LLMAgentTurn,
  LLMAgentStreamUpdate,
  LLMToolDefinition,
} from "./llmproviders/agentTypes";
import { LLMIncompleteError } from "./llmproviders/shared/completion";
import { getApiRetryDelay, waitForApiRetry } from "./llmproviders/shared/retry";
import {
  isAbortError,
  normalizeAbortError,
  throwIfAborted,
} from "./llmproviders/shared/requestAbort";
import type {
  ConversationMessage,
  LLMAbortSignal,
  LLMContinuationRoundDiagnostic,
  LLMOptions,
  LLMModelInfo,
  LLMProviderCapabilities,
  LLMProviderResult,
  LLMReasoningEffortSetting,
  LLMResponse,
  LLMRequestDiagnostics,
  ProgressCb,
} from "./llmproviders/types";

export type LLMTask =
  | "summary"
  | "mindmap"
  | "table"
  | "literature-review"
  | "chat"
  | "image-summary"
  | "custom";

export type LLMContentPolicy = "auto" | "text" | "pdf-base64" | "mineru";
export type LLMAttachmentMode = "default" | "all";

export type LLMTextContent = {
  kind: "text";
  text: string;
  policy?: LLMContentPolicy;
};

export type LLMZoteroItemContent = {
  kind: "zotero-item";
  item: Zotero.Item;
  policy?: LLMContentPolicy;
  attachmentMode?: LLMAttachmentMode;
  maxAttachments?: number;
  /** False prevents extraction from creating notes, attachments, or external files. */
  persistExtractedContent?: boolean;
  /** Single-item chat preload. Recheck the mode on every routed attempt. */
  preloaded?: { mode: LLMPdfProcessMode; content: string; isBase64: boolean };
};

export type LLMPdfAttachmentContent = {
  kind: "pdf-attachment";
  item?: Zotero.Item;
  attachment: Zotero.Item;
  policy?: LLMContentPolicy;
};

export type LLMAnalyzableAttachmentContent = {
  kind: "analyzable-attachment";
  item?: Zotero.Item;
  attachment: Zotero.Item;
  policy?: LLMContentPolicy;
};

export type LLMPdfFileInput = PdfFileInfo & {
  textContent?: string;
};

export type LLMPdfFilesContent = {
  kind: "pdf-files";
  files: LLMPdfFileInput[];
  policy?: LLMContentPolicy;
  maxAttachments?: number;
};

type LLMLegacyContent = {
  kind: "legacy";
  content: string;
  isBase64: boolean;
  policy?: LLMContentPolicy;
};

export type LLMContentInput =
  | LLMTextContent
  | LLMZoteroItemContent
  | LLMPdfAttachmentContent
  | LLMAnalyzableAttachmentContent
  | LLMPdfFilesContent
  | LLMLegacyContent;

export type LLMGenerationOptions = {
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  reasoningEffort?: LLMReasoningEffortSetting;
  verbosity?: string;
  responseFormat?: string;
  vendorOptions?: Record<string, unknown>;
};

export type LLMLifecycleEvent = TaskProgressMeta & {
  progress?: number;
  message?: string;
};

export type LLMLifecycleCallback = (event: LLMLifecycleEvent) => void;

export type LLMTransportOptions = {
  stream?: boolean;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  retry?: boolean;
  keyRotation?: boolean;
  abortSignal?: LLMAbortSignal;
  onStatus?: LLMLifecycleCallback;
};

export type LLMGenerateRequest = {
  task: LLMTask;
  /** 跳过输出语言注入（返回结构化数据等场景） */
  skipOutputLanguage?: boolean;
  prompt?: string;
  content: LLMContentInput;
  output?: {
    format?: "markdown" | "text" | "json";
  };
  generation?: LLMGenerationOptions;
  transport?: LLMTransportOptions;
  metadata?: Record<string, unknown>;
  onProgress?: ProgressCb;
};

export type LLMChatRequest = {
  content: LLMContentInput;
  conversation: ConversationMessage[];
  /** 任务类型，仅用于判断是否需要注入输出语言 */
  task?: LLMTask;
  /** 跳过输出语言注入（如精读的章节规划 JSON） */
  skipOutputLanguage?: boolean;
  generation?: LLMGenerationOptions;
  transport?: LLMTransportOptions;
  metadata?: Record<string, unknown>;
  onProgress?: ProgressCb;
};

export type LLMAgentRequest = {
  messages: LLMAgentMessage[];
  tools: LLMToolDefinition[];
  endpointId?: string;
  generation?: LLMGenerationOptions;
  transport?: LLMTransportOptions;
  onProgress?: ProgressCb;
  onUpdate?: (update: LLMAgentStreamUpdate) => void;
};

type ResolvedSingleContent = {
  mode: "single";
  content: string;
  isBase64: boolean;
  warnings: string[];
};

type ResolvedMultiFileContent = {
  mode: "multi-file";
  files: PdfFileInfo[];
  warnings: string[];
};

type ResolvedContent = ResolvedSingleContent | ResolvedMultiFileContent;

type ResolvedProvider = {
  id: string;
  impl: ILlmProvider;
  endpoint?: LLMEndpoint;
};

export class LLMApiCallError extends Error {
  public readonly suppressTaskRetry = true;
  public readonly endpointId: string;
  public readonly endpointName: string;
  public readonly providerId: string;
  public readonly originalError?: Error;
  public readonly requestDiagnostics?: LLMRequestDiagnostics;

  constructor(endpoint: LLMEndpoint, error: Error) {
    super(error.message);
    this.name = "LLMApiCallError";
    this.endpointId = endpoint.id;
    this.endpointName = endpoint.name;
    this.providerId = endpoint.providerType;
    this.originalError = error;
    this.requestDiagnostics = (
      error as Error & {
        requestDiagnostics?: LLMRequestDiagnostics;
      }
    ).requestDiagnostics;
    this.stack = error.stack || this.stack;
  }
}

export type LLMApiAttemptDiagnostic = {
  attempt: number;
  endpointId: string;
  endpointName: string;
  providerId: string;
  elapsedMs: number;
  error: string;
  request?: LLMRequestDiagnostics;
};

export class LLMApiExhaustedError extends Error {
  public readonly suppressTaskRetry = true;
  public readonly attempts: number;
  public readonly lastError?: Error;
  public readonly endpointId?: string;
  public readonly endpointName?: string;
  public readonly providerId?: string;
  public readonly requestDiagnostics?: LLMRequestDiagnostics;

  constructor(
    attempts: number,
    lastError?: Error,
    public readonly attemptDiagnostics: LLMApiAttemptDiagnostic[] = [],
  ) {
    const contextLimit =
      lastError instanceof LLMApiCallError
        ? lastError.requestDiagnostics?.ollamaContextLimit
        : undefined;
    super(
      contextLimit
        ? getString("llm-error-ollama-context-limit", { args: contextLimit })
        : getString("llm-error-api-exhausted", {
            args: {
              attempts,
              reason:
                lastError?.message ||
                getString("llm-error-all-endpoints-failed"),
            },
          }),
    );
    this.name = "LLMApiExhaustedError";
    this.attempts = attempts;
    this.lastError = lastError;
    const apiError = lastError as
      | {
          endpointId?: string;
          endpointName?: string;
          providerId?: string;
          requestDiagnostics?: LLMRequestDiagnostics;
        }
      | undefined;
    this.endpointId = apiError?.endpointId;
    this.endpointName = apiError?.endpointName;
    this.providerId = apiError?.providerId;
    this.requestDiagnostics = apiError?.requestDiagnostics;
    this.stack = lastError?.stack || this.stack;
  }
}

export class LLMService {
  private static readonly DEFAULT_AUTO_CONTINUATION_ROUNDS = 2;
  private static readonly MAX_AUTO_CONTINUATION_ROUNDS = 10;
  private static readonly CONTINUATION_DEDUPE_LOOKBACK_CHARS = 4000;
  private static readonly CONTINUATION_MIN_OVERLAP_CHARS = 16;

  static getRequestTimeout(): number {
    const raw = (getPref("requestTimeout") as string) || "300000";
    const val = parseInt(raw, 10) || 300000;
    return Math.max(val, 30000);
  }

  static getAutoContinuationRounds(): number {
    const raw =
      (getPref("autoContinuationRounds" as any) as string) ||
      String(this.DEFAULT_AUTO_CONTINUATION_ROUNDS);
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return this.DEFAULT_AUTO_CONTINUATION_ROUNDS;
    return Math.min(Math.max(parsed, 0), this.MAX_AUTO_CONTINUATION_ROUNDS);
  }

  static mapToKeyManagerId(providerId: string): ProviderId {
    const id = providerId.toLowerCase();
    if (id.includes("gemini") || id === "google") return "google";
    if (id.includes("anthropic") || id.includes("claude")) return "anthropic";
    if (id === "openai-compat") return "openai-compat";
    if (id === "openrouter") return "openrouter";
    if (id === "volcanoark") return "volcanoark";
    if (id === "ollama") return "ollama";
    return "openai";
  }

  static resolveProvider(): ResolvedProvider {
    const endpoint = LLMEndpointManager.prepareRoute().endpoints[0];
    const providerId = endpoint.providerType;
    const impl =
      ProviderRegistry.get(providerId) || ProviderRegistry.get("openai");
    if (!impl) {
      const list = ProviderRegistry.list().join(", ");
      const msg = getString("llm-error-unknown-provider-with-list", {
        args: { provider: providerId, list },
      });
      this.notifyError(msg);
      throw new Error(msg);
    }
    return { id: providerId, impl, endpoint };
  }

  static getCurrentProvider(): ILlmProvider | null {
    try {
      return this.resolveProvider().impl;
    } catch {
      return null;
    }
  }

  static getProviderCapabilities(
    provider: ILlmProvider,
  ): LLMProviderCapabilities {
    if (provider.capabilities) return provider.capabilities;

    return {
      supportsText: true,
      supportsStreaming: true,
      supportsPdfBase64: true,
      maxPdfFiles:
        typeof provider.generateMultiFileSummary === "function" ? 8 : 1,
      supportsSystemPrompt: true,
      supportedParams: ["temperature", "topP", "maxTokens", "stream"],
    };
  }

  static getEffectivePdfProcessMode(endpoint?: LLMEndpoint): LLMPdfProcessMode {
    if (endpoint) {
      return LLMEndpointManager.getEffectivePdfProcessMode(endpoint);
    }

    try {
      const activeEndpoint = LLMEndpointManager.prepareRoute().endpoints[0];
      return LLMEndpointManager.getEffectivePdfProcessMode(activeEndpoint);
    } catch {
      return LLMEndpointManager.getGlobalPdfProcessMode();
    }
  }

  static buildOptions(
    providerId: string | LLMEndpoint,
    generation?: LLMGenerationOptions,
    transport?: LLMTransportOptions,
    extra?: Partial<LLMOptions>,
  ): LLMOptions {
    const endpoint = typeof providerId === "string" ? undefined : providerId;
    const id = (
      typeof providerId === "string" ? providerId : providerId.providerType
    ).toLowerCase();
    const enableTemperature = getPref("enableTemperature") ?? false;
    const enableMaxTokens = getPref("enableMaxTokens") ?? false;
    const enableTopP = getPref("enableTopP") ?? false;

    const common: LLMOptions = {
      stream: transport?.stream ?? getPref("stream") ?? true,
      requestTimeoutMs: transport?.timeoutMs ?? this.getRequestTimeout(),
      requestTotalTimeoutMs: transport?.totalTimeoutMs,
      abortSignal: transport?.abortSignal,
      enablePromptCache:
        (getPref("enablePromptCacheOptimization" as any) as boolean) === true,
      onActivity: transport?.onStatus
        ? ({ kind, diagnostics }) => {
            const content = kind === "content";
            transport.onStatus?.({
              stage: content ? "llm-streaming" : "llm-receiving",
              label: content
                ? getString("progress-llm-streaming")
                : getString("progress-llm-receiving"),
              message: content
                ? getString("progress-llm-streaming-message")
                : getString("progress-llm-receiving"),
              detail: content
                ? getString("progress-llm-first-chunk-detail")
                : getString("progress-llm-receiving-detail"),
              progress: content ? 50 : 47,
              endpointName: endpoint?.name,
              model: diagnostics.model,
            });
          }
        : undefined,
    };

    if (enableTemperature) {
      common.temperature =
        generation?.temperature ??
        (parseFloat((getPref("temperature") as string) || "0.7") || 0.7);
    }
    if (enableTopP) {
      common.topP =
        generation?.topP ??
        (parseFloat((getPref("topP") as string) || "1.0") || 1.0);
    }
    if (enableMaxTokens || generation?.maxOutputTokens !== undefined) {
      common.maxTokens =
        generation?.maxOutputTokens ??
        Number((getPref("maxTokens") as string) || "81920");
    }
    const reasoningEffort = resolveReasoningEffort(
      normalizeReasoningEffortSetting(
        generation?.reasoningEffort ??
          endpoint?.reasoningEffort ??
          getPref("reasoningEffort" as any),
        "default",
      ),
    );
    if (reasoningEffort) {
      common.reasoningEffort = reasoningEffort;
    }
    if (generation?.vendorOptions) {
      common.vendorOptions = generation.vendorOptions;
    }

    if (endpoint) {
      common.apiUrl = endpoint.apiUrl.trim();
      common.apiKey = endpoint.apiKey.trim();
      common.model = endpoint.model.trim();
      common.customHeaders = parseCustomRequestHeaders(endpoint.customHeaders);
    } else if (id.includes("gemini") || id === "google") {
      const keyManagerId = this.mapToKeyManagerId(id);
      common.apiUrl = (
        getPref("geminiApiUrl") || "https://generativelanguage.googleapis.com"
      ).replace(/\/$/, "");
      common.apiKey = ApiKeyManager.getCurrentKey(keyManagerId);
      common.model = (
        getPref("geminiModel") || modelDefaults.geminiModel
      ).trim();
    } else if (id.includes("anthropic") || id.includes("claude")) {
      const keyManagerId = this.mapToKeyManagerId(id);
      common.apiUrl = (
        getPref("anthropicApiUrl") || "https://api.anthropic.com"
      ).replace(/\/$/, "");
      common.apiKey = ApiKeyManager.getCurrentKey(keyManagerId);
      common.model = (
        getPref("anthropicModel") || modelDefaults.anthropicModel
      ).trim();
    } else if (id === "openai-compat") {
      const keyManagerId = this.mapToKeyManagerId(id);
      common.apiUrl = (
        getPref("openaiCompatApiUrl") ||
        "https://api.openai.com/v1/chat/completions"
      ).trim();
      common.apiKey = ApiKeyManager.getCurrentKey(keyManagerId);
      common.model = LLMEndpointManager.legacyCompatibleModel();
    } else if (id === "openrouter") {
      const keyManagerId = this.mapToKeyManagerId(id);
      common.apiUrl = (
        getPref("openRouterApiUrl") ||
        "https://openrouter.ai/api/v1/chat/completions"
      ).trim();
      common.apiKey = ApiKeyManager.getCurrentKey(keyManagerId);
      common.model = (
        getPref("openRouterModel") || "google/gemma-3-27b-it"
      ).trim();
    } else if (id === "volcanoark") {
      const keyManagerId = this.mapToKeyManagerId(id);
      common.apiUrl = (
        getPref("volcanoArkApiUrl") ||
        "https://ark.cn-beijing.volces.com/api/v3/responses"
      ).trim();
      common.apiKey = ApiKeyManager.getCurrentKey(keyManagerId);
      common.model = (
        getPref("volcanoArkModel") || modelDefaults.volcanoArkModel
      ).trim();
    } else if (id === "ollama") {
      const keyManagerId = this.mapToKeyManagerId(id);
      common.apiUrl = (
        getPref("ollamaApiUrl") || "http://localhost:11434"
      ).trim();
      common.apiKey = ApiKeyManager.getCurrentKey(keyManagerId);
      common.model = (getPref("ollamaModel") || "llama3.2").trim();
    } else {
      const keyManagerId = this.mapToKeyManagerId(id);
      common.apiUrl = (getPref("openaiApiUrl") || "").trim();
      common.apiKey = ApiKeyManager.getCurrentKey(keyManagerId);
      common.model = (
        getPref("openaiApiModel") || modelDefaults.openaiApiModel
      ).trim();
    }

    return { ...common, ...(extra || {}) };
  }

  static getLLMOptions(): LLMOptions {
    const { id, endpoint } = this.resolveProvider();
    return this.buildOptions(endpoint || id);
  }

  static async generate(request: LLMGenerateRequest): Promise<LLMResponse> {
    const prompt = request.prompt ?? this.getDefaultPrompt();
    return this.runGenerateWithEndpointRouting(request, prompt);
  }

  static async generateWithEndpoint(
    endpointId: string,
    request: LLMGenerateRequest,
  ): Promise<LLMResponse> {
    const endpoint = this.getRunnableEndpoint(endpointId);
    const prompt = request.prompt ?? this.getDefaultPrompt();
    return this.runGenerateWithFixedEndpoint(endpoint, request, prompt);
  }

  static async generateText(request: LLMGenerateRequest): Promise<string> {
    return (await this.generate(request)).text;
  }

  static async chat(request: LLMChatRequest): Promise<LLMResponse> {
    const route = LLMEndpointManager.prepareRoute();
    return this.chatWithEndpointRouting(request, route);
  }

  /**
   * 为一次多轮对话会话挑选并固定一个端点。
   *
   * `chat()` 每次调用都会重新执行端点路由。轮询策略下，游标随每个真实请求推进，
   * 会让同一篇论文的多轮精读被分发到不同端点，导致服务端上下文缓存按账号失效。
   * 本方法在会话开始时按当前路由策略选出端点，并仅推进一次游标；会话内后续轮次
   * 通过 `chatWithEndpoint()` 复用该端点。
   */
  static acquireChatSessionEndpoint(): LLMEndpoint {
    const route = LLMEndpointManager.prepareRoute();
    const endpoint = route.endpoints[0];
    LLMEndpointManager.markEndpointAttempted(endpoint.id);
    return endpoint;
  }

  static async chatWithEndpoint(
    endpointId: string,
    request: LLMChatRequest,
  ): Promise<LLMResponse> {
    const endpoint = this.getRunnableEndpoint(endpointId);
    return this.runChatWithFixedEndpoint(endpoint, request);
  }

  static async chatText(request: LLMChatRequest): Promise<string> {
    return (await this.chat(request)).text;
  }

  /** Native tool calling uses the same endpoint, credentials and retry boundary. */
  static async agentTurn(request: LLMAgentRequest): Promise<LLMAgentTurn> {
    throwIfAborted(request.transport?.abortSignal);
    const endpoints = request.endpointId
      ? [this.getRunnableEndpoint(request.endpointId)]
      : LLMEndpointManager.prepareRoute().endpoints;
    const maxAttempts =
      request.transport?.retry === false
        ? 1
        : LLMEndpointManager.getMaxAttemptCount();
    let lastError: Error | undefined;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      throwIfAborted(request.transport?.abortSignal);
      const endpoint =
        endpoints[
          request.transport?.keyRotation === false
            ? 0
            : attempt % endpoints.length
        ];
      try {
        this.getProviderForEndpoint(endpoint);
        const options = this.buildOptions(
          endpoint,
          request.generation,
          request.transport,
          {
            stream: request.transport?.stream ?? Boolean(request.onUpdate),
            // Explicit Agent budgets apply even when ordinary generation uses defaults.
            ...(request.generation?.maxOutputTokens !== undefined
              ? { maxTokens: request.generation.maxOutputTokens }
              : {}),
            ...(request.generation?.temperature !== undefined
              ? { temperature: request.generation.temperature }
              : {}),
            ...(request.generation?.topP !== undefined
              ? { topP: request.generation.topP }
              : {}),
          },
        );
        request.transport?.onStatus?.({
          stage: "llm-waiting",
          label: getString("progress-llm-waiting"),
          endpointName: endpoint.name,
          model: endpoint.model,
        });
        return await requestAgentTurn(
          endpoint.providerType,
          request.messages,
          request.tools,
          options,
          request.onProgress,
          request.onUpdate,
        );
      } catch (error: unknown) {
        if (error instanceof LLMIncompleteError) throw error;
        if (isAbortError(error, request.transport?.abortSignal)) {
          throw normalizeAbortError(error, request.transport?.abortSignal);
        }
        lastError = this.toApiCallError(endpoint, error);
        // Do not log request/response text: Agent turns can contain library data.
        ztoolkit.log(
          `[LLMService] Agent request failed (${attempt + 1}/${maxAttempts}).`,
        );
      } finally {
        if (!request.endpointId)
          LLMEndpointManager.markEndpointAttempted(endpoint.id);
      }
      if (lastError)
        await this.waitBeforeRetry(
          lastError,
          attempt,
          maxAttempts,
          request.transport,
        );
    }
    throw new LLMApiExhaustedError(maxAttempts, lastError);
  }

  static async testConnection(): Promise<string> {
    const { id, impl, endpoint } = this.resolveProvider();
    const options = this.buildConnectionTestOptions(id, impl, endpoint);
    return impl.testConnection(options);
  }

  static async testConnectionWithKey(apiKey: string): Promise<string> {
    const { id, impl, endpoint } = this.resolveProvider();
    const options = this.buildConnectionTestOptions(id, impl, endpoint);
    options.apiKey = apiKey;
    return impl.testConnection(options);
  }

  static async listModels(
    providerId?: string,
    optionsOverride?: Partial<LLMOptions>,
  ): Promise<LLMModelInfo[]> {
    const id = ((providerId || getPref("provider") || "openai") as string)
      .trim()
      .toLowerCase();
    const impl = ProviderRegistry.get(id) || ProviderRegistry.get("openai");
    if (!impl) {
      throw new Error(
        getString("llm-error-unknown-provider", { args: { provider: id } }),
      );
    }
    if (typeof impl.listModels !== "function") {
      throw new Error(
        getString("llm-error-model-list-unsupported", {
          args: { provider: id },
        }),
      );
    }

    const options = this.buildOptions(
      id,
      undefined,
      { stream: false },
      {
        ...(optionsOverride || {}),
      },
    );
    return impl.listModels(options);
  }

  static async testEndpointConnection(endpoint: LLMEndpoint): Promise<string> {
    const provider = this.getProviderForEndpoint(endpoint);
    const options = this.buildConnectionTestOptions(
      endpoint.providerType,
      provider,
      endpoint,
    );
    return provider.testConnection(options);
  }

  static endpointSupportsMultiFile(endpoint: LLMEndpoint): boolean {
    const provider = this.getProviderForEndpoint(endpoint);
    return (
      this.getProviderCapabilities(provider).maxPdfFiles > 1 &&
      typeof provider.generateMultiFileSummary === "function"
    );
  }

  static endpointSupportsPdfBase64(endpoint: LLMEndpoint): boolean {
    const provider = this.getProviderForEndpoint(endpoint);
    return this.getProviderCapabilities(provider).supportsPdfBase64;
  }

  private static getRunnableEndpoint(endpointId: string): LLMEndpoint {
    const endpoint = LLMEndpointManager.getEndpoint(endpointId);
    if (!endpoint) {
      throw new Error(
        getString("llm-error-endpoint-not-found", { args: { endpointId } }),
      );
    }
    if (!endpoint.enabled) {
      throw new Error(
        getString("llm-error-endpoint-disabled", {
          args: { endpoint: endpoint.name },
        }),
      );
    }
    return endpoint;
  }

  private static getProviderForEndpoint(endpoint: LLMEndpoint): ILlmProvider {
    const provider = ProviderRegistry.get(endpoint.providerType);
    if (!provider) {
      const list = ProviderRegistry.list().join(", ");
      throw new Error(
        getString("llm-error-unknown-provider-type", {
          args: {
            endpoint: endpoint.name,
            provider: endpoint.providerType,
            available: list,
          },
        }),
      );
    }
    return provider;
  }

  private static buildContinuationPrompt(originalPrompt: string): string {
    const trimmed = (originalPrompt || "").trim();
    return [
      "The previous assistant response was cut off because it reached the output token limit.",
      "Continue exactly from where the previous response stopped.",
      "Do not repeat any content that has already been written. Do not add greetings, explanations, or a new title.",
      trimmed
        ? `Original task for context only; keep following it while continuing: ${trimmed}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  private static appendAutoContinuationWarning(
    warnings: string[],
    rounds: number,
    result: LLMProviderResult,
  ): void {
    if (rounds > 0)
      warnings.push(
        getString("llm-warning-auto-continuation-used", {
          args: { count: rounds },
        }),
      );
    if (result.completion !== "complete")
      warnings.push(
        getString("llm-error-incomplete-output", {
          args: { reason: result.finishReason },
        }),
      );
  }

  private static removeContinuationOverlap(
    previousText: string,
    continuation: string,
  ): string {
    if (!previousText || !continuation) return continuation;
    const previousTail = previousText.slice(
      -this.CONTINUATION_DEDUPE_LOOKBACK_CHARS,
    );
    const maxOverlap = Math.min(previousTail.length, continuation.length);
    for (
      let length = maxOverlap;
      length >= this.CONTINUATION_MIN_OVERLAP_CHARS;
      length--
    ) {
      if (previousTail.slice(-length) === continuation.slice(0, length)) {
        return continuation.slice(length);
      }
    }
    return continuation;
  }

  private static async continueResult(
    initial: LLMProviderResult,
    options: LLMOptions,
    call: (text: string) => Promise<LLMProviderResult>,
    onProgress?: ProgressCb,
  ): Promise<{
    result: LLMProviderResult;
    rounds: number;
  }> {
    let result = initial;
    let rounds = 0;
    const diagnostics: LLMContinuationRoundDiagnostic[] = [];
    while (
      rounds < this.getAutoContinuationRounds() &&
      result.recovery === "continue"
    ) {
      throwIfAborted(options.abortSignal);
      rounds++;
      let next: LLMProviderResult;
      try {
        next = await call(result.text);
      } catch (error) {
        if (isAbortError(error, options.abortSignal))
          throw normalizeAbortError(error, options.abortSignal);
        diagnostics.push({
          round: rounds,
          finishReason: "continuation_failed",
          receivedChars: 0,
          addedChars: 0,
        });
        result = {
          ...result,
          completion: "partial",
          recovery: "retry",
          finishReason: "continuation_failed",
          error: error instanceof Error ? error.message : String(error),
        };
        break;
      }
      const added = this.removeContinuationOverlap(result.text, next.text);
      const sumKnown = (a?: number, b?: number) =>
        a !== undefined && b !== undefined ? a + b : undefined;
      const usage = {
        inputTokens: sumKnown(
          result.usage?.inputTokens,
          next.usage?.inputTokens,
        ),
        outputTokens: sumKnown(
          result.usage?.outputTokens,
          next.usage?.outputTokens,
        ),
        totalTokens: sumKnown(
          result.usage?.totalTokens,
          next.usage?.totalTokens,
        ),
      };
      // A duplicate/empty continuation is not evidence that the missing answer was completed.
      const noProgress =
        !added.trim() || result.text.includes(next.text.trim());
      diagnostics.push({
        round: rounds,
        finishReason: next.providerFinishReason ?? next.finishReason,
        receivedChars: next.text.length,
        addedChars: noProgress ? 0 : added.length,
      });
      if (noProgress) {
        result = {
          ...next,
          text: result.text,
          usage,
          completion: "partial",
          recovery: "none",
          finishReason:
            next.completion === "partial" && next.recovery !== "continue"
              ? next.finishReason
              : "continuation_no_progress",
        };
        break;
      }
      result = { ...next, usage, text: result.text + added };
      // Deliver only the reconciled addition, so the preview matches the saved result.
      try {
        await onProgress?.(added);
      } catch (error) {
        ztoolkit.log("[AI-Butler] Continuation callback failed:", error);
      }
    }
    result.continuationRounds = rounds;
    if (rounds > 0) {
      result.continuationDiagnostics = [
        {
          round: 0,
          finishReason: initial.providerFinishReason ?? initial.finishReason,
          receivedChars: initial.text.length,
          addedChars: initial.text.length,
        },
        ...diagnostics,
      ];
    }
    return { result, rounds };
  }

  private static async autoContinueSummaryText(
    provider: ILlmProvider,
    pdfContent: string,
    isBase64: boolean,
    prompt: string,
    initial: LLMProviderResult,
    options: LLMOptions,
    onProgress?: ProgressCb,
  ) {
    return this.autoContinueChatText(
      provider,
      pdfContent,
      isBase64,
      [{ role: "user", content: prompt }],
      initial,
      options,
      onProgress,
    );
  }

  private static async autoContinueChatText(
    provider: ILlmProvider,
    pdfContent: string,
    isBase64: boolean,
    conversation: ConversationMessage[],
    initial: LLMProviderResult,
    options: LLMOptions,
    onProgress?: ProgressCb,
  ) {
    const task =
      [...conversation].reverse().find((message) => message.role === "user")
        ?.content || "";
    return this.continueResult(
      initial,
      options,
      (text) =>
        provider.chat(
          pdfContent,
          isBase64,
          [
            ...conversation,
            { role: "assistant", content: text },
            { role: "user", content: this.buildContinuationPrompt(task) },
          ],
          options,
        ),
      onProgress,
    );
  }

  private static async autoContinueMultiFileSummary(
    provider: ILlmProvider,
    files: PdfFileInfo[],
    prompt: string,
    initial: LLMProviderResult,
    options: LLMOptions,
    onProgress?: ProgressCb,
  ) {
    return this.continueResult(
      initial,
      options,
      (text) =>
        provider.generateMultiFileSummary!(files, prompt, options, undefined, [
          { role: "assistant", content: text },
          { role: "user", content: this.buildContinuationPrompt(prompt) },
        ]),
      onProgress,
    );
  }

  private static async waitBeforeRetry(
    error: Error,
    attempt: number,
    maxAttempts: number,
    transport?: LLMTransportOptions,
  ): Promise<void> {
    if (attempt + 1 >= maxAttempts) return;
    const delayMs = getApiRetryDelay(error, attempt);
    if (delayMs > 0) {
      const label = getString("progress-llm-retrying", {
        args: {
          attempt: attempt + 2,
          maxAttempts,
          seconds: Math.ceil(delayMs / 1000),
        },
      });
      transport?.onStatus?.({
        stage: "llm-retrying",
        label,
        message: label,
        progress: 45,
        attempt: attempt + 2,
        maxAttempts,
      });
    }
    await waitForApiRetry(delayMs, transport?.abortSignal);
  }

  private static async runEndpointAttempts<T>(
    endpoints: LLMEndpoint[],
    maxAttempts: number,
    transport: LLMTransportOptions | undefined,
    markAttempted: boolean,
    call: (endpoint: LLMEndpoint) => Promise<T>,
  ): Promise<T> {
    let lastError: LLMApiCallError | undefined;
    const attempts: LLMApiAttemptDiagnostic[] = [];
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      throwIfAborted(transport?.abortSignal);
      const endpoint = endpoints[attempt % endpoints.length];
      const started = Date.now();
      try {
        const response = await call(endpoint);
        if (markAttempted)
          LLMEndpointManager.markEndpointAttempted(endpoint.id);
        return response;
      } catch (error: unknown) {
        if (error instanceof LLMIncompleteError) throw error;
        if (isAbortError(error, transport?.abortSignal)) {
          throw normalizeAbortError(error, transport?.abortSignal);
        }
        const extractionError = PDFTextExtractionError.find(error);
        if (extractionError) throw extractionError;
        if (error instanceof EPUBExtractionError) throw error;
        if (markAttempted)
          LLMEndpointManager.markEndpointAttempted(endpoint.id);
        lastError = this.toApiCallError(endpoint, error);
        attempts.push({
          attempt: attempt + 1,
          endpointId: endpoint.id,
          endpointName: endpoint.name,
          providerId: endpoint.providerType,
          elapsedMs: Date.now() - started,
          error: lastError.message,
          request: lastError.requestDiagnostics,
        });
        ztoolkit.log(
          `[LLMService] API failed via ${endpoint.name} (${attempt + 1}/${maxAttempts}): ${lastError.message}`,
        );
        await this.waitBeforeRetry(lastError, attempt, maxAttempts, transport);
      }
    }
    throw new LLMApiExhaustedError(attempts.length, lastError, attempts);
  }

  private static async runGenerateWithEndpointRouting(
    request: LLMGenerateRequest,
    prompt: string,
  ): Promise<LLMResponse> {
    const route = LLMEndpointManager.prepareRoute();
    return this.runEndpointAttempts(
      route.endpoints,
      request.transport?.retry === false ? 1 : route.maxAttempts,
      request.transport,
      true,
      (endpoint) => this.generateOnceWithEndpoint(endpoint, request, prompt),
    );
  }

  private static async generateOnceWithEndpoint(
    endpoint: LLMEndpoint,
    request: LLMGenerateRequest,
    prompt: string,
  ): Promise<LLMResponse> {
    // 输出语言：统一在这里注入，所有 generate 类任务（总结/表格/综述/导图）自动生效
    prompt = applyOutputLanguageToPrompt(prompt, {
      task: request.task,
      skipOutputLanguage: request.skipOutputLanguage,
    });
    const provider = this.getProviderForEndpoint(endpoint);
    const warnings: string[] = [];
    request.transport?.onStatus?.({
      stage: "llm-preparing",
      label: getString("progress-llm-preparing"),
      message: getString("progress-llm-preparing-message"),
      progress: 40,
      endpointName: endpoint.name,
      model: endpoint.model,
      detail: getString("progress-llm-endpoint-detail", {
        args: { provider: endpoint.providerType, endpoint: endpoint.name },
      }),
    });
    throwIfAborted(request.transport?.abortSignal);
    const resolved = await this.resolveContent(
      provider,
      request.content,
      warnings,
      true,
      endpoint,
      request.transport?.onStatus
        ? (message, progress, meta) =>
            request.transport?.onStatus?.({
              ...(meta || {}),
              message,
              progress,
            })
        : undefined,
      request.transport?.abortSignal,
    );
    throwIfAborted(request.transport?.abortSignal);
    const options = this.buildOptions(
      endpoint,
      request.generation,
      request.transport,
    );
    request.transport?.onStatus?.({
      stage: "llm-uploading",
      label: getString("progress-llm-uploading"),
      message: getString("progress-llm-uploading-message"),
      progress: 42,
      endpointName: endpoint.name,
      model: options.model || endpoint.model,
      detail: getString("progress-llm-endpoint-model-detail", {
        args: {
          provider: endpoint.providerType,
          endpoint: endpoint.name,
          model: options.model || endpoint.model || "unknown",
        },
      }),
    });
    const progressProxy = request.onProgress;
    request.transport?.onStatus?.({
      stage: "llm-waiting",
      label: getString("progress-llm-waiting"),
      message: getString("progress-llm-waiting-message"),
      progress: 45,
      endpointName: endpoint.name,
      model: options.model || endpoint.model,
      detail: getString("progress-llm-waiting-detail"),
    });
    let result: LLMProviderResult;
    if (resolved.mode === "multi-file") {
      if (typeof provider.generateMultiFileSummary !== "function") {
        throw new Error(
          getString("llm-error-provider-multi-file-unsupported", {
            args: { provider: endpoint.providerType },
          }),
        );
      }
      try {
        result = await provider.generateMultiFileSummary!(
          resolved.files,
          prompt,
          options,
          progressProxy,
        );
        const continued = await this.autoContinueMultiFileSummary(
          provider,
          resolved.files,
          prompt,
          result,
          options,
          progressProxy,
        );
        result = continued.result;
        this.appendAutoContinuationWarning(
          warnings,
          continued.rounds,
          continued.result,
        );
      } catch (error: unknown) {
        if (error instanceof LLMIncompleteError) throw error;
        if (isAbortError(error, options.abortSignal)) {
          throw normalizeAbortError(error, options.abortSignal);
        }
        throw this.toApiCallError(endpoint, error);
      }
    } else {
      try {
        result = await provider.generateSummary(
          resolved.content,
          resolved.isBase64,
          prompt,
          options,
          progressProxy,
        );
        const continued = await this.autoContinueSummaryText(
          provider,
          resolved.content,
          resolved.isBase64,
          prompt,
          result,
          options,
          progressProxy,
        );
        result = continued.result;
        this.appendAutoContinuationWarning(
          warnings,
          continued.rounds,
          continued.result,
        );
      } catch (error: unknown) {
        if (error instanceof LLMIncompleteError) throw error;
        if (isAbortError(error, options.abortSignal)) {
          throw normalizeAbortError(error, options.abortSignal);
        }
        throw this.toApiCallError(endpoint, error);
      }
    }
    this.assertCompleteResult(result, endpoint, options, warnings);
    request.transport?.onStatus?.({
      stage: "llm-streaming",
      label: getString("progress-llm-complete"),
      message: getString("progress-llm-complete-message"),
      progress: 78,
      endpointName: endpoint.name,
      model: options.model || endpoint.model,
      detail: getString("progress-llm-complete-detail", {
        args: { count: result.text.length },
      }),
    });
    return this.toResponse(
      result,
      endpoint.providerType,
      endpoint,
      options,
      warnings,
    );
  }

  private static async runGenerateWithFixedEndpoint(
    endpoint: LLMEndpoint,
    request: LLMGenerateRequest,
    prompt: string,
  ): Promise<LLMResponse> {
    return this.runEndpointAttempts(
      [endpoint],
      request.transport?.retry === false
        ? 1
        : LLMEndpointManager.getMaxAttemptCount(),
      request.transport,
      false,
      () => this.generateOnceWithEndpoint(endpoint, request, prompt),
    );
  }

  private static async chatWithEndpointRouting(
    request: LLMChatRequest,
    route: ReturnType<typeof LLMEndpointManager.prepareRoute>,
  ): Promise<LLMResponse> {
    return this.runEndpointAttempts(
      route.endpoints,
      request.transport?.retry === false ? 1 : route.maxAttempts,
      request.transport,
      true,
      (endpoint) => this.chatOnceWithEndpoint(endpoint, request),
    );
  }

  private static async chatOnceWithEndpoint(
    endpoint: LLMEndpoint,
    request: LLMChatRequest,
  ): Promise<LLMResponse> {
    // 输出语言：统一在这里注入，覆盖 AI 精读各轮与侧边栏对话
    const conversation = applyOutputLanguageToConversation(
      request.conversation,
      {
        task: request.task,
        skipOutputLanguage: request.skipOutputLanguage,
      },
    );
    const provider = this.getProviderForEndpoint(endpoint);
    const warnings: string[] = [];
    request.transport?.onStatus?.({
      stage: "llm-preparing",
      label: getString("progress-llm-preparing"),
      message: getString("progress-llm-preparing-message"),
      progress: 40,
      endpointName: endpoint.name,
      model: endpoint.model,
      detail: getString("progress-llm-endpoint-detail", {
        args: { provider: endpoint.providerType, endpoint: endpoint.name },
      }),
    });
    throwIfAborted(request.transport?.abortSignal);
    const resolved = await this.resolveContent(
      provider,
      request.content,
      warnings,
      false,
      endpoint,
      request.transport?.onStatus
        ? (message, progress, meta) =>
            request.transport?.onStatus?.({
              ...(meta || {}),
              message,
              progress,
            })
        : undefined,
      request.transport?.abortSignal,
    );
    throwIfAborted(request.transport?.abortSignal);
    if (resolved.mode !== "single") {
      throw new Error(getString("llm-error-chat-multi-file-unsupported"));
    }
    const options = this.buildOptions(
      endpoint,
      request.generation,
      request.transport,
    );
    request.transport?.onStatus?.({
      stage: "llm-uploading",
      label: getString("progress-llm-uploading"),
      message: getString("progress-llm-uploading-message"),
      progress: 42,
      endpointName: endpoint.name,
      model: options.model || endpoint.model,
      detail: getString("progress-llm-endpoint-model-detail", {
        args: {
          provider: endpoint.providerType,
          endpoint: endpoint.name,
          model: options.model || endpoint.model || "unknown",
        },
      }),
    });
    const progressProxy = request.onProgress;
    request.transport?.onStatus?.({
      stage: "llm-waiting",
      label: getString("progress-llm-waiting"),
      message: getString("progress-llm-waiting-message"),
      progress: 45,
      endpointName: endpoint.name,
      model: options.model || endpoint.model,
      detail: getString("progress-llm-waiting-detail"),
    });
    let result: LLMProviderResult;
    try {
      result = await provider.chat(
        resolved.content,
        resolved.isBase64,
        conversation,
        options,
        progressProxy,
      );
      const continued = await this.autoContinueChatText(
        provider,
        resolved.content,
        resolved.isBase64,
        conversation,
        result,
        options,
        progressProxy,
      );
      result = continued.result;
      this.appendAutoContinuationWarning(
        warnings,
        continued.rounds,
        continued.result,
      );
    } catch (error: unknown) {
      if (error instanceof LLMIncompleteError) throw error;
      if (isAbortError(error, options.abortSignal)) {
        throw normalizeAbortError(error, options.abortSignal);
      }
      throw this.toApiCallError(endpoint, error);
    }
    this.assertCompleteResult(result, endpoint, options, warnings);
    request.transport?.onStatus?.({
      stage: "llm-streaming",
      label: getString("progress-llm-complete"),
      message: getString("progress-llm-complete-message"),
      progress: 78,
      endpointName: endpoint.name,
      model: options.model || endpoint.model,
      detail: getString("progress-llm-complete-detail", {
        args: { count: result.text.length },
      }),
    });
    return this.toResponse(
      result,
      endpoint.providerType,
      endpoint,
      options,
      warnings,
    );
  }

  private static async runChatWithFixedEndpoint(
    endpoint: LLMEndpoint,
    request: LLMChatRequest,
  ): Promise<LLMResponse> {
    return this.runEndpointAttempts(
      [endpoint],
      request.transport?.retry === false
        ? 1
        : LLMEndpointManager.getMaxAttemptCount(),
      request.transport,
      false,
      () => this.chatOnceWithEndpoint(endpoint, request),
    );
  }

  private static toApiCallError(
    endpoint: LLMEndpoint,
    error: unknown,
  ): LLMApiCallError {
    return new LLMApiCallError(
      endpoint,
      error instanceof Error ? error : new Error(String(error)),
    );
  }

  private static assertCompleteResult(
    result: LLMProviderResult,
    endpoint: LLMEndpoint,
    options: LLMOptions,
    warnings: string[],
  ): void {
    if (
      result.completion === "complete" &&
      !sanitizeLLMOutputText(result.text).trim()
    ) {
      result.completion = "partial";
      result.recovery = "none";
      result.finishReason = "empty_output";
    }
    if (result.completion !== "complete") {
      throw new LLMIncompleteError(
        this.toResponse(
          result,
          endpoint.providerType,
          endpoint,
          options,
          warnings,
        ),
        result.continuationDiagnostics
          ? [
              {
                endpointId: endpoint.id,
                rounds: result.continuationDiagnostics,
              },
            ]
          : [],
      );
    }
  }

  private static toResponse(
    result: LLMProviderResult,
    providerId: string,
    endpointOrOptions: LLMEndpoint | LLMOptions,
    optionsOrWarnings: LLMOptions | string[],
    maybeWarnings?: string[],
  ): LLMResponse {
    const endpoint =
      "providerType" in endpointOrOptions ? endpointOrOptions : undefined;
    const options = endpoint
      ? (optionsOrWarnings as LLMOptions)
      : (endpointOrOptions as LLMOptions);
    const warnings = endpoint
      ? maybeWarnings || []
      : (optionsOrWarnings as string[]);
    const text = result.text;
    const sanitizedText = sanitizeLLMOutputText(text);
    if (sanitizedText !== text) {
      ztoolkit.log(
        "[AI-Butler] Removed hidden reasoning block(s) from LLM output.",
      );
    }
    return {
      text: sanitizedText,
      completion: result.completion,
      recovery: result.recovery,
      finishReason: result.finishReason,
      usage: result.usage,
      requestId: result.requestId,
      maxOutputTokens: result.maxOutputTokens,
      continuationRounds: result.continuationRounds,
      requestDiagnostics: result.requestDiagnostics,
      providerId,
      endpointId: endpoint?.id,
      providerName:
        endpoint?.name || LLMEndpointManager.providerLabel(providerId),
      model: options.model,
      generatedAt: new Date().toISOString(),
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  private static async resolveContent(
    provider: ILlmProvider,
    input: LLMContentInput,
    warnings: string[],
    allowMultiFile: boolean,
    endpoint?: LLMEndpoint,
    statusCallback?: (
      message: string,
      progress: number,
      meta?: TaskProgressMeta,
    ) => void,
    abortSignal?: LLMAbortSignal,
  ): Promise<ResolvedContent> {
    throwIfAborted(abortSignal);
    if (input.kind === "text") {
      return { mode: "single", content: input.text, isBase64: false, warnings };
    }

    if (input.kind === "legacy") {
      return {
        mode: "single",
        content: input.isBase64
          ? input.content
          : this.normalizeText(input.content),
        isBase64: input.isBase64,
        warnings,
      };
    }

    const capabilities = this.getProviderCapabilities(provider);
    const policy = this.choosePolicy(input.policy, capabilities, endpoint);

    if (input.kind === "zotero-item") {
      const cached = input.preloaded;
      if (
        !allowMultiFile &&
        cached?.content &&
        cached.mode === (policy === "pdf-base64" ? "base64" : policy) &&
        (!cached.isBase64 || policy === "pdf-base64")
      ) {
        return {
          mode: "single",
          content: cached.isBase64
            ? cached.content
            : this.normalizeText(cached.content),
          isBase64: cached.isBase64,
          warnings,
        };
      }
      return this.resolveZoteroItemContent(
        provider,
        input,
        policy,
        capabilities,
        warnings,
        allowMultiFile,
        statusCallback,
        abortSignal,
      );
    }

    if (input.kind === "pdf-attachment") {
      return this.resolvePdfAttachmentContent(
        input,
        policy,
        warnings,
        statusCallback,
        abortSignal,
      );
    }

    if (input.kind === "analyzable-attachment") {
      return this.resolveAnalyzableAttachmentContent(
        input,
        policy,
        warnings,
        statusCallback,
        abortSignal,
      );
    }

    return this.resolvePdfFilesContent(
      provider,
      input,
      policy,
      capabilities,
      warnings,
      allowMultiFile,
    );
  }

  private static choosePolicy(
    requestedPolicy: LLMContentPolicy | undefined,
    _capabilities: LLMProviderCapabilities,
    endpoint?: LLMEndpoint,
  ): LLMContentPolicy {
    const rawMode = (
      requestedPolicy || LLMEndpointManager.getEffectivePdfProcessMode(endpoint)
    )
      .trim()
      .toLowerCase();
    let policy: LLMContentPolicy;
    if (rawMode === "text") policy = "text";
    else if (rawMode === "mineru") policy = "mineru";
    else if (rawMode === "auto") policy = "pdf-base64";
    else {
      policy = "pdf-base64";
    }

    return policy;
  }

  private static async resolveZoteroItemContent(
    provider: ILlmProvider,
    input: LLMZoteroItemContent,
    policy: LLMContentPolicy,
    capabilities: LLMProviderCapabilities,
    warnings: string[],
    allowMultiFile: boolean,
    statusCallback?: (
      message: string,
      progress: number,
      meta?: TaskProgressMeta,
    ) => void,
    abortSignal?: LLMAbortSignal,
  ): Promise<ResolvedContent> {
    const attachmentMode =
      input.attachmentMode ||
      (getPref("pdfAttachmentMode") as string) ||
      "default";
    const maxAttachments = Math.max(input.maxAttachments || Infinity, 1);
    const pdfAttachments = await PDFExtractor.getAllPdfAttachments(input.item);
    throwIfAborted(abortSignal);
    const hasPdf = pdfAttachments.length > 0;

    if (!hasPdf) {
      const textContent =
        await ContentExtractor.extractAnalyzableContentFromItem(
          input.item,
          false,
          policy === "mineru" ? "mineru" : "text",
          statusCallback,
          { persist: input.persistExtractedContent, abortSignal },
        );
      if (textContent.kind === "web-snapshot") {
        warnings.push(getString("llm-warning-web-snapshot-used"));
      } else if (textContent.kind === "epub") {
        warnings.push(getString("llm-warning-epub-used"));
      }
      return {
        mode: "single",
        content: this.normalizeText(textContent.content),
        isBase64: false,
        warnings,
      };
    }

    if (allowMultiFile && policy === "pdf-base64" && attachmentMode === "all") {
      if (pdfAttachments.length > 1) {
        if (
          capabilities.maxPdfFiles <= 1 ||
          typeof provider.generateMultiFileSummary !== "function"
        ) {
          throw new Error(getString("llm-error-multi-pdf-unsupported"));
        }

        const limit = Math.min(maxAttachments, capabilities.maxPdfFiles);
        const selected = pdfAttachments.slice(0, limit);
        if (pdfAttachments.length > selected.length) {
          warnings.push(
            getString("llm-warning-pdf-provider-limit", {
              args: { count: selected.length },
            }),
          );
        }
        const files = await Promise.all(
          selected.map(async (pdf, index) => {
            const filePath =
              await PDFExtractor.ensurePdfAttachmentAvailable(pdf);
            return {
              filePath: filePath || "",
              displayName:
                String(pdf.getField("title") || "").trim() ||
                "PDF-" + (index + 1),
              base64Content:
                await PDFExtractor.extractBase64FromAttachment(pdf),
            };
          }),
        );
        return { mode: "multi-file", files, warnings };
      }
    }

    if (policy === "pdf-base64") {
      const content = await PDFExtractor.extractBase64FromItem(
        input.item,
        statusCallback,
        abortSignal,
      );
      return { mode: "single", content, isBase64: true, warnings };
    }

    if (attachmentMode === "all") {
      const selected = pdfAttachments.slice(0, maxAttachments);
      const parts = await Promise.all(
        selected.map(async (pdf, index) => {
          const title =
            String(pdf.getField("title") || "").trim() || "PDF-" + (index + 1);
          const text = await PDFExtractor.extractTextFromAttachment(
            pdf,
            abortSignal,
          );
          return "\n\n=== " + title + " ===\n" + this.normalizeText(text);
        }),
      );
      return {
        mode: "single",
        content: this.normalizeText(parts.join("\n")),
        isBase64: false,
        warnings,
      };
    }

    const text = await PDFExtractor.extractTextFromItem(
      input.item,
      policy,
      statusCallback,
      { persist: input.persistExtractedContent, abortSignal },
    );
    return {
      mode: "single",
      content: this.normalizeText(text),
      isBase64: false,
      warnings,
    };
  }

  private static async resolvePdfAttachmentContent(
    input: LLMPdfAttachmentContent,
    policy: LLMContentPolicy,
    warnings: string[],
    statusCallback?: (
      message: string,
      progress: number,
      meta?: TaskProgressMeta,
    ) => void,
    abortSignal?: LLMAbortSignal,
  ): Promise<ResolvedContent> {
    if (policy === "pdf-base64") {
      const content = await PDFExtractor.extractBase64FromAttachment(
        input.attachment,
      );
      return { mode: "single", content, isBase64: true, warnings };
    }

    const text =
      policy === "mineru" && input.item
        ? await PDFExtractor.extractTextFromItem(
            input.item,
            "mineru",
            statusCallback,
            { abortSignal },
          )
        : await PDFExtractor.extractTextFromAttachment(
            input.attachment,
            abortSignal,
          );
    return {
      mode: "single",
      content: this.normalizeText(text),
      isBase64: false,
      warnings,
    };
  }

  private static async resolveAnalyzableAttachmentContent(
    input: LLMAnalyzableAttachmentContent,
    policy: LLMContentPolicy,
    warnings: string[],
    statusCallback?: (
      message: string,
      progress: number,
      meta?: TaskProgressMeta,
    ) => void,
    abortSignal?: LLMAbortSignal,
  ): Promise<ResolvedContent> {
    if (PDFExtractor.isPdfAttachment(input.attachment)) {
      return this.resolvePdfAttachmentContent(
        {
          kind: "pdf-attachment",
          item: input.item,
          attachment: input.attachment,
          policy: input.policy,
        },
        policy,
        warnings,
        statusCallback,
        abortSignal,
      );
    }

    if (policy === "pdf-base64") {
      warnings.push(getString("llm-warning-attachment-as-text"));
    }

    const text = await ContentExtractor.extractTextFromAnalyzableAttachment(
      input.attachment,
      abortSignal,
    );
    return {
      mode: "single",
      content: this.normalizeText(text),
      isBase64: false,
      warnings,
    };
  }

  private static resolvePdfFilesContent(
    provider: ILlmProvider,
    input: LLMPdfFilesContent,
    policy: LLMContentPolicy,
    capabilities: LLMProviderCapabilities,
    warnings: string[],
    allowMultiFile: boolean,
  ): ResolvedContent {
    if (
      allowMultiFile &&
      policy === "pdf-base64" &&
      capabilities.maxPdfFiles > 1 &&
      typeof provider.generateMultiFileSummary === "function"
    ) {
      const limit = Math.min(
        input.maxAttachments || Infinity,
        capabilities.maxPdfFiles,
      );
      const files = input.files.slice(0, limit);
      if (files.length < input.files.length) {
        warnings.push(
          getString("llm-warning-pdf-provider-limit", {
            args: { count: files.length },
          }),
        );
      }
      return { mode: "multi-file", files, warnings };
    }

    const first = input.files[0];
    if (!first) throw new Error(getString("llm-error-no-pdf-content"));

    if (
      policy === "pdf-base64" &&
      input.files.length > 1 &&
      (!allowMultiFile ||
        capabilities.maxPdfFiles <= 1 ||
        typeof provider.generateMultiFileSummary !== "function")
    ) {
      throw new Error(getString("llm-error-multi-pdf-unsupported"));
    }

    if (policy === "pdf-base64" && first.base64Content) {
      return {
        mode: "single",
        content: first.base64Content,
        isBase64: true,
        warnings,
      };
    }

    if (policy === "pdf-base64") {
      throw new Error(getString("llm-error-missing-uploadable-pdf"));
    }

    const textParts = input.files
      .map((file) =>
        file.textContent
          ? `\n\n=== ${file.displayName} ===\n${file.textContent}`
          : "",
      )
      .filter((part) => part.trim().length > 0);
    if (textParts.length === 0) {
      throw new Error(getString("llm-error-missing-text-or-pdf"));
    }

    return {
      mode: "single",
      content: this.normalizeText(textParts.join("\n")),
      isBase64: false,
      warnings,
    };
  }

  private static normalizeText(text: string): string {
    return PDFExtractor.truncateText(PDFExtractor.cleanText(text));
  }

  private static buildConnectionTestOptions(
    providerId: string,
    provider: ILlmProvider,
    endpoint?: LLMEndpoint,
  ): LLMOptions {
    const options = this.buildOptions(
      endpoint || providerId,
      undefined,
      { stream: false },
      {
        vendorOptions: {
          connectionTestMode: this.getConnectionTestMode(provider, endpoint),
        },
      },
    );
    options.maxTokens = connectionTestTokenLimit(options.model);
    if (options.model !== modelDefaults.deepseekModel)
      options.reasoningEffort = undefined;
    return options;
  }

  private static getConnectionTestMode(
    provider: ILlmProvider,
    endpoint?: LLMEndpoint,
  ): ConnectionTestMode {
    const policy = this.choosePolicy(
      undefined,
      this.getProviderCapabilities(provider),
      endpoint,
    );
    return policy === "pdf-base64" ? "pdf-base64" : "text";
  }

  private static getDefaultPrompt(): string {
    const saved = (getPref("summaryPrompt") as string) || "";
    return getConfiguredSummaryPrompt(saved);
  }

  private static notifyError(message: string): void {
    try {
      new ztoolkit.ProgressWindow("AI Butler", {
        closeOtherProgressWindows: false,
      })
        .createLine({ text: message, type: "default" })
        .show();
    } catch {
      try {
        Zotero.log(message);
      } catch {
        // 忽略通知失败
      }
    }
  }
}

export default LLMService;
