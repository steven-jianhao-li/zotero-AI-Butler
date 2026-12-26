import { expect } from "chai";
import { LLMEndpointManager } from "../src/modules/llmEndpointManager";
import { EndpointSettingsPanel } from "../src/modules/views/ui/EndpointSettingsPanel";
import { getString } from "../src/utils/locale";
import { clearPref, getUserPref, setPref } from "../src/utils/prefs";

describe("Endpoint API key hints", function () {
  let previous: string | undefined;

  beforeEach(function () {
    previous = getUserPref("llmEndpoints");
  });

  afterEach(function () {
    if (previous === undefined) clearPref("llmEndpoints");
    else setPref("llmEndpoints", previous);
  });

  function expand(provider: "openai-compat" | "ollama", apiUrl: string) {
    const endpoint = {
      ...LLMEndpointManager.createEndpoint(provider),
      apiUrl,
      model: "test-model",
      apiKey: "test-token",
    };
    LLMEndpointManager.saveEndpoints([endpoint]);
    const panel = new EndpointSettingsPanel().getElement();
    panel
      .querySelector<HTMLButtonElement>(`#endpoint-expand-${endpoint.id}`)!
      .click();
    const input = (name: string) =>
      panel.querySelector<HTMLInputElement>(
        `#setting-endpoint-${endpoint.id}-${name}`,
      )!;
    return { input, url: input("url"), key: input("key") };
  }

  it("updates key hints in both directions without replacing the input", function () {
    const hosted = "https://example.invalid/v1";
    const { input, url, key } = expand("openai-compat", hosted);
    const group = key.parentElement!.parentElement!;
    const edit = (value: string) => {
      url.value = value;
      const event = url.ownerDocument.createEvent("Event");
      event.initEvent("input", true, false);
      url.dispatchEvent(event);
    };
    const check = (optional: boolean) => {
      expect(input("key")).to.equal(key);
      expect(key.value).to.equal("test-token");
      expect(key.placeholder).to.equal(
        optional ? getString("endpoint-optional") : "sk-...",
      );
      expect(group.querySelector("label")!.textContent).to.equal(
        getString(
          optional
            ? "endpoint-api-key-label"
            : "endpoint-api-key-required-label",
        ),
      );
      expect(group.querySelector(".form-description")!.textContent).to.equal(
        getString(
          optional ? "endpoint-local-key-help" : "endpoint-api-key-help",
        ),
      );
    };
    check(false);
    edit("http://localhost:8000/v1");
    check(true);
    edit(hosted);
    check(false);
  });

  it("distinguishes local OpenAI-compatible servers from Ollama on first render", function () {
    const url = "http://127.0.0.1:8000/v1";
    const local = expand("openai-compat", url);
    const ollama = expand("ollama", url);
    expect(local.key.parentElement!.parentElement!.textContent).to.include(
      getString("endpoint-local-key-help"),
    );
    expect(ollama.key.parentElement!.parentElement!.textContent).to.include(
      getString("endpoint-ollama-key-help"),
    );
  });
});
