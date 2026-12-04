import modelDefaults from "../../../utils/modelDefaults.json";
import type { LLMOptions } from "../types";
import { buildChatCompletionTokenLimit } from "./outputTokens";
import {
  isGPT6Model,
  resolveOpenAIReasoningEffort,
  resolveReasoningEffort,
} from "./reasoning";

export function defaultCompatibleModel(apiUrl?: string): string {
  const url = apiUrl?.trim();
  return !url || /^https:\/\/api\.openai\.com(?::443)?(?:\/|$)/i.test(url)
    ? modelDefaults.openaiCompatModel
    : "";
}

export function openAISamplingParams(model: string, options: LLMOptions) {
  if (
    isGPT6Model(model) &&
    resolveOpenAIReasoningEffort(model, options.reasoningEffort) !== "none"
  )
    return {};
  return {
    ...(options.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
    ...(options.topP !== undefined ? { top_p: options.topP } : {}),
  };
}

export function compatibleChatParams(
  model: string,
  options: LLMOptions,
  hasTools = false,
) {
  let effort = isGPT6Model(model)
    ? resolveOpenAIReasoningEffort(model, options.reasoningEffort)
    : resolveReasoningEffort(options.reasoningEffort);
  // Luna's Chat Completions endpoint only accepts function tools without reasoning.
  if (hasTools && /^(?:(?:openai|models)\/)*gpt-6-luna(?:-|$)/i.test(model))
    effort = "none";
  const params: Record<string, unknown> = {
    ...buildChatCompletionTokenLimit(model, options.maxTokens),
    ...openAISamplingParams(model, { ...options, reasoningEffort: effort }),
  };
  if (
    effort === "none" &&
    model === modelDefaults.deepseekModel &&
    /^https:\/\/api\.deepseek\.com(?::443)?(?:\/|$)/i.test(options.apiUrl || "")
  ) {
    params.thinking = { type: "disabled" };
  } else if (effort) {
    params.reasoning_effort = effort;
  }
  return params;
}

export function shouldOmitAnthropicTemperature(model: string): boolean {
  const id = model.trim().toLowerCase();
  if (/claude[-_/]sonnet[-_/]5(?:[-_/.]|$)/.test(id)) return true;
  if (!/claude[-_/]opus[-_/]4/.test(id)) return false;
  if (/(^|[-_/])latest($|[-_/])/.test(id)) return true;
  const minor = id.match(/claude[-_/]opus[-_/]4[-_/.](\d+)/);
  return minor !== null && Number(minor[1]) >= 7;
}

export function geminiGenerationConfig(model: string, options: LLMOptions) {
  // Gemini 3.6+ deprecates sampling. The retired 2.5 Pro ID also routes to 3.8.
  const omitSampling =
    /^(?:models\/)?gemini-(?:2\.5-pro(?:$|-)|3\.(?:[6-9]|\d{2,})(?:-|$)|[4-9](?:[.-]|$))/i.test(
      model,
    );
  return {
    ...(!omitSampling && options.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
    ...(!omitSampling && options.topP !== undefined
      ? { topP: options.topP }
      : {}),
    ...(options.maxTokens !== undefined
      ? { maxOutputTokens: options.maxTokens }
      : {}),
  };
}
