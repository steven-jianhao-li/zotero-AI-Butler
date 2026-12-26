import { expect } from "chai";
import { OpenAICompatProvider } from "../src/modules/llmproviders/OpenAICompatProvider";
import { isLocalApiUrl } from "../src/modules/llmproviders/shared/localEndpoint";
import type { LLMOptions } from "../src/modules/llmproviders/types";

const globals = globalThis as unknown as Record<string, unknown>;
const options: LLMOptions = {
  apiUrl: "https://example.invalid/v1/chat/completions",
  apiKey: "test-key",
  maxTokens: 2048,
  stream: false,
};
const conversation = [{ role: "user" as const, content: "Reply with OK." }];

describe("OpenAI-compatible API key on local servers", function () {
  const provider = new OpenAICompatProvider();
  const originals = new Map<string, unknown>();
  let requests: { url: string; headers: Record<string, string> }[];

  beforeEach(function () {
    for (const key of ["Zotero", "addon", "ztoolkit"])
      originals.set(key, globals[key]);
    requests = [];
    globals.addon = { data: {} };
    globals.ztoolkit = { log() {} };
    globals.Zotero = {
      Prefs: { get: () => undefined },
      HTTP: {
        request: async (
          _method: string,
          url: string,
          request: { headers: Record<string, string> },
        ) => {
          requests.push({ url, headers: request.headers });
          const choice = { message: { content: "OK" }, finish_reason: "stop" };
          return {
            status: 200,
            response: JSON.stringify({ choices: [choice] }),
            getAllResponseHeaders: () => "content-type: application/json",
          };
        },
      },
    };
  });

  afterEach(function () {
    for (const [key, value] of originals) {
      if (value === undefined) delete globals[key];
      else globals[key] = value;
    }
    originals.clear();
  });

  it("recognizes loopback and private-network hosts", function () {
    for (const url of [
      "http://localhost:8000/v1",
      "http://127.0.0.1:1234/v1/chat/completions",
      "http://[::1]:8080/v1",
      "http://192.168.1.20:8000/v1",
      "http://10.0.0.5/v1",
      "http://172.16.0.2:8000",
      "http://studio.local:8000/v1",
      "https://studio.localhost:8443/v1",
      "http://localhost.:8000/v1",
      "https://studio.local./v1",
    ]) {
      expect(isLocalApiUrl(url), url).to.equal(true);
    }
    for (const url of [
      "https://api.openai.com/v1",
      "https://api.deepseek.com/v1/chat/completions",
      "http://172.32.0.1/v1",
      "http://localhost.example.com/v1",
      "ftp://localhost/v1",
      "ws://127.0.0.1:8000/v1",
      "file://studio.local/v1",
      "not a url",
      "",
    ]) {
      expect(isLocalApiUrl(url), url).to.equal(false);
    }
  });

  it("does not send keyless requests to non-HTTP endpoints", async function () {
    const result = await provider
      .listModels({
        ...options,
        apiUrl: "ftp://localhost/v1",
        apiKey: "",
      })
      .catch((error: Error) => error);
    expect(result).to.be.instanceOf(Error);
    expect(requests).to.have.length(0);
  });

  it("sends no Authorization header to a keyless local server", async function () {
    await provider.chat("", false, conversation, {
      ...options,
      apiUrl: "http://localhost:8000/v1",
      apiKey: "",
      model: "local-model",
    });
    expect(requests).to.have.length(1);
    expect(requests[0].url).to.equal(
      "http://localhost:8000/v1/chat/completions",
    );
    expect(requests[0].headers).not.to.have.property("Authorization");
  });

  it("still requires a key for hosted APIs", async function () {
    let failed = false;
    try {
      await provider.chat("", false, conversation, {
        ...options,
        apiKey: "",
        model: "some-model",
      });
    } catch {
      failed = true;
    }
    expect(failed).to.equal(true);
    expect(requests).to.have.length(0);
  });
});
