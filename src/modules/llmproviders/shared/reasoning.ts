import type { LLMReasoningEffort, LLMReasoningEffortSetting } from "../types";

const VALID_REASONING_EFFORTS = new Set<string>([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

export function normalizeReasoningEffortSetting(
  value: unknown,
  fallback: LLMReasoningEffortSetting = "default",
): LLMReasoningEffortSetting {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!raw) return fallback;
  if (raw === "auto" || raw === "inherit" || raw === "default") {
    return "default";
  }
  if (VALID_REASONING_EFFORTS.has(raw)) {
    return raw as LLMReasoningEffort;
  }
  return fallback;
}

export function resolveReasoningEffort(
  value: unknown,
): LLMReasoningEffort | undefined {
  const setting = normalizeReasoningEffortSetting(value, "default");
  return setting === "default" ? undefined : setting;
}

function openAIModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^(?:(?:models|openai)\/)+/, "");
}

export function isGPT6Model(model: string): boolean {
  return /^gpt-6(?:[.-]|$)/.test(openAIModelId(model));
}

export function isOpenAIReasoningModel(model: string): boolean {
  const id = openAIModelId(model);
  return (
    /^gpt-[56](?:[.-]|$)/.test(id) ||
    /^o\d(?:[.-]|$)/.test(id) ||
    /^codex(?:[.-]|$)/.test(id)
  );
}

export function resolveOpenAIReasoningEffort(
  model: string,
  value: unknown,
): LLMReasoningEffort | undefined {
  const effort = resolveReasoningEffort(value);
  if (!effort || !isOpenAIReasoningModel(model)) return undefined;

  const id = openAIModelId(model);
  if (isGPT6Model(id) && effort === "minimal") return "low";
  if (/^gpt-6\.2-(?:sol|astra)(?:-|$)/.test(id) && effort === "none")
    return "low";
  if (/^gpt-5-pro(?:[.-]|$)/.test(id)) {
    return "high";
  }

  return effort;
}

export function resolveOpenRouterReasoningEffort(
  value: unknown,
): LLMReasoningEffort | undefined {
  return resolveReasoningEffort(value);
}
