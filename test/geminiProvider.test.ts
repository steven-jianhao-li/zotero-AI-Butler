import { expect } from "chai";
import { GeminiProvider } from "../src/modules/llmproviders/GeminiProvider";

describe("Gemini default requests (#464)", function () {
  it("uses the same Flash model and supported parameters for summaries, chat, PDFs and the connection test", async function () {
    const globals = globalThis as unknown as Record<string, unknown>;
    const previous = {
      Zotero: globals.Zotero,
      addon: globals.addon,
      ztoolkit: globals.ztoolkit,
    };
    const requests: {
      url: string;
      generationConfig: Record<string, unknown>;
    }[] = [];
    globals.addon = { data: {} };
    globals.ztoolkit = { log() {} };
    globals.Zotero = {
      Prefs: { get: () => undefined },
      HTTP: {
        request: async (
          _method: string,
          url: string,
          request: { body: string },
        ) => {
          requests.push({
            url,
            generationConfig: JSON.parse(request.body).generationConfig,
          });
          return {
            status: 200,
            response: JSON.stringify({
              candidates: [
                { finishReason: "STOP", content: { parts: [{ text: "OK" }] } },
              ],
            }),
            getAllResponseHeaders: () => "content-type: application/json",
          };
        },
      },
    };
    try {
      const provider = new GeminiProvider();
      const options = {
        apiKey: "fixture",
        apiUrl: "https://example.invalid",
        stream: false,
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 2048,
      };
      const messages = [{ role: "user" as const, content: "Summarize." }];
      await provider.generateSummary("text", false, "", options);
      await provider.chat("", false, messages, options);
      await provider.generateMultiFileSummary(
        [
          {
            filePath: "test.pdf",
            displayName: "test.pdf",
            base64Content: "JVBERg==",
          },
        ],
        "",
        options,
      );
      await provider.testConnection(options);
      expect(requests).to.have.length(4);
      for (const request of requests) {
        expect(request.url).to.contain("/models/gemini-3.8-flash:");
        expect(request.generationConfig).to.have.property("maxOutputTokens");
        expect(request.generationConfig).not.to.have.property("temperature");
        expect(request.generationConfig).not.to.have.property("topP");
      }
      await provider.chat("", false, messages, {
        ...options,
        model: "my-existing-model",
      });
      expect(requests[4].url).to.contain("/models/my-existing-model:");
      expect(requests[4].generationConfig).to.deep.equal({
        temperature: 0.7,
        topP: 0.9,
        maxOutputTokens: 2048,
      });
    } finally {
      for (const [key, original] of Object.entries(previous)) {
        if (original === undefined) delete globals[key];
        else globals[key] = original;
      }
    }
  });
});
