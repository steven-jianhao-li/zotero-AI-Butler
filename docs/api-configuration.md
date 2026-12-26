# API 配置指南

本指南详细介绍如何配置各大 AI 平台的 API，让 AI 管家为您工作。

## 支持的平台

AI 管家目前支持以下 7 种 API 接入方式：

| 平台                 | 接口类型                          | 适用场景                              |
| -------------------- | --------------------------------- | ------------------------------------- |
| **Google Gemini**    | 原生 Gemini API                   | 多模态能力强，支持直接读取 PDF        |
| **OpenAI**           | OpenAI 新接口(v1/responses)       | GPT 系列模型                          |
| **Anthropic Claude** | 原生 Claude API                   | Claude 系列模型                       |
| **OpenAI 兼容**      | OpenAI 兼容接口(chat/completions) | 第三方服务商（硅基流动、DeepSeek 等） |
| **OpenRouter**       | 统一 LLM 接口                     | 🌐 聚合数百种模型，一个 API 通用      |
| **火山方舟**         | 火山引擎 Responses API            | 🆕 豆包大模型，每日200万tokens免费    |
| **Ollama**           | 本地 Ollama `/api/chat`           | 本地/局域网大模型，通常无需 API 密钥  |

---

## Google Gemini 配置

### 获取 API 密钥

1. 访问 [Google AI Studio](https://aistudio.google.com/)
2. 使用 Google 账号登录
3. 点击左侧 **"Get API key"** → **"Create API key"**
4. 复制生成的 API 密钥
5. 确保配额层级不是 **"不可用"**，否则无法使用 API。若所有 API 配额都为 **"不可用"**，建议更换 Google 账号。

![AI Studio 配额层级](images/api-config-gemini-quota.png)

### 在插件中配置

1. 打开 **AI 管家仪表盘** → **快捷设置**
2. 进入 **模型平台** 页面，添加或展开 **Gemini**
3. 粘贴 API 密钥
4. 模型名称填写（例如：`gemini-3.8-flash`，确保模型名称正确，模型名称可从[Google Gemini API 文档](https://ai.google.dev/gemini-api/docs/models)获取）
5. 点击 **"测试连接"**

![Gemini API 配置](images/quick-start-google-gemini-api-config.png)

![Gemini API 测试连接](images/quick-start-google-gemini-api-test.png)

### 免费层级限制说明

Google AI Studio 免费层级对不同模型有不同的速率限制。查看可用的模型和限制：

1. 访问 [AI Studio 用量页面](https://aistudio.google.com/usage)
2. 点击 **"速率限制"**
3. 选择 **"所有模型"** 查看各模型的免费额度

![AI Studio 免费层级模型列表](images/api-config-gemini-rate-limits.png)

> ⚠️ **注意**：上图截取于 2025 年 12 月 22 日，Google 可能随时调整免费层级支持的模型和配额，请以实际页面为准。

---

## OpenAI 配置

### 官方文档

- **API 文档**：[OpenAI API Reference](https://platform.openai.com/docs/api-reference)
- **模型列表**：[OpenAI Models](https://platform.openai.com/docs/models)
- **定价**：[OpenAI Pricing](https://openai.com/api/pricing/)

### 获取 API 密钥

1. 访问 [OpenAI Platform](https://platform.openai.com/)
2. 登录后进入 **Dashboard** → **API Keys**
3. 点击 **"Create new secret key"**
4. 复制生成的密钥（只显示一次，请妥善保存）

### 在插件中配置

1. 打开 **AI 管家仪表盘** → **快捷设置**
2. 进入 **模型平台** 页面，添加或展开 **OpenAI**
3. 粘贴 API 密钥
4. 模型名称填写（从 [官方模型列表](https://platform.openai.com/docs/models) 获取，模型名在Snapshots下，例如：`gpt-6.2-sol`）
5. 如使用支持推理的 GPT / o 系列模型，可在 **模型平台** 页面展开对应模型详情并调整 **思维链长度**；OpenAI 官方端点默认使用 **斟酌**
6. 点击 **"测试连接"**

![OpenAI 模型名获取](images/api-config-openai-models.png)

---

## Anthropic Claude 配置

### 官方文档

- **API 文档**：[Anthropic API Reference](https://docs.anthropic.com/en/api/getting-started)
- **模型列表**：[Anthropic Models](https://platform.claude.com/docs/en/about-claude/models/overview)
- **定价**：[Anthropic Pricing](https://www.anthropic.com/pricing)

### 获取 API 密钥

1. 访问 [Anthropic Console](https://console.anthropic.com/)
2. 注册并登录账号
3. 进入 **Settings** → **API Keys**
4. 点击 **"Create Key"** 创建密钥

### 在插件中配置

1. 打开 **AI 管家仪表盘** → **快捷设置**
2. 进入 **模型平台** 页面，添加或展开 **Anthropic**
3. 粘贴 API 密钥
4. 模型名称填写（从 [官方模型列表](https://platform.claude.com/docs/en/about-claude/models/overview) 获取，例如：`claude-sonnet-5-5`）
5. 点击 **"测试连接"**

---

## OpenAI 兼容接口（第三方平台）

首次安装默认使用 OpenAI 的 Chat Completions 地址和 `gpt-6-luna`。切换到第三方服务时，请填写该平台提供的模型 ID。

许多第三方 AI 服务商提供兼容 OpenAI Chat Completions 格式的 API。配置时需要从各平台官方文档获取：

- **Base URL**：API 服务地址
- **模型名称**：平台支持的模型标识符

### 常见平台文档

| 平台         | API 文档                                                                                           | Base URL                                                |
| ------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **硅基流动** | [SiliconFlow Docs](https://docs.siliconflow.cn/cn/api-reference/chat-completions/chat-completions) | `https://api.siliconflow.cn/v1/chat/completions`        |
| **DeepSeek** | [DeepSeek API](https://api-docs.deepseek.com/)                                                     | `https://api.deepseek.com/v1/chat/completions`          |
| **智谱 AI**  | [GLM API](https://open.bigmodel.cn/dev/api)                                                        | `https://open.bigmodel.cn/api/paas/v4/chat/completions` |
| **Moonshot** | [Kimi API](https://platform.moonshot.cn/docs/api/chat)                                             | `https://api.moonshot.cn/v1/chat/completions`           |

### 配置方法

1. 打开 **AI 管家仪表盘** → **快捷设置**
2. 进入 **模型平台** 页面，添加或展开 **OpenAI 兼容**
3. 填写以下信息：
   - **API 密钥**：从第三方平台控制台获取；本机或局域网内的 OpenAI 兼容服务（地址为 `localhost`、`127.0.0.1`、`192.168.x.x` 等）未开启鉴权时可留空
   - **API 地址**：填写上表Base URL或参考平台官方文档
   - **模型名称**：从平台官方文档获取（注意大小写和格式）

### 本地 OpenAI 兼容服务示例（Rapid-MLX）

[Rapid-MLX](https://github.com/raullenchai/Rapid-MLX) 是 Apple Silicon Mac 上的本地推理服务，提供 OpenAI 兼容接口。

1. 安装（需要 Python 3.12+）：`pip install rapid-mlx`
2. 在单独的终端中启动服务（保持运行）：`rapid-mlx serve qwen3.5-4b-4bit --port 8000`
3. 在插件中添加 **OpenAI 兼容** 模型：
   - **API 密钥**：留空
   - **API 地址**：`http://localhost:8000/v1`
   - **模型名称**：`qwen3.5-4b-4bit`（也可点击获取模型列表）
4. 本地模型通常不支持直接上传 PDF，请将 **PDF 处理方式** 设为 **文本提取** 或 **MinerU**

> Rapid-MLX 官方构建默认会发送匿名使用统计；如需关闭，可用 `rapid-mlx --no-telemetry serve qwen3.5-4b-4bit --port 8000` 启动（仅对本次运行生效）。

### 硅基流动配置示例

1. 访问 [硅基流动官网](https://siliconflow.cn/) 注册账号
2. 在控制台 → API Keys 获取密钥
3. 在 [模型列表](https://docs.siliconflow.cn/cn/docs/model-names) 选择模型
4. 在插件中配置：
   - **Base URL**：`https://api.siliconflow.cn/v1`
   - **模型名称**：例如 `Qwen/Qwen2.5-72B-Instruct`

### DeepSeek 配置示例

1. 访问 [DeepSeek 开放平台](https://platform.deepseek.com/) 注册账号
2. 获取 API 密钥
3. 参考 [模型文档](https://api-docs.deepseek.com/zh-cn/) 选择模型
4. 在插件中配置：
   - **Base URL**：`https://api.deepseek.com/v1`
   - **模型名称**：例如 `deepseek-flash`

DeepSeek 一键配置使用 `deepseek-flash` 的非思考模式，可直接用于快速摘要。

---

## OpenRouter 配置

OpenRouter 提供统一的 LLM API 接口，聚合了数百种 AI 模型，让您能够通过一个 API 密钥访问来自 OpenAI、Anthropic、Google、Meta 等多家厂商的模型。

### 官方文档

- **官网**：[OpenRouter](https://openrouter.ai/)
- **API 文档**：[OpenRouter Docs](https://openrouter.ai/docs)
- **模型列表**：[OpenRouter Models](https://openrouter.ai/models)
- **价格**：[OpenRouter Pricing](https://openrouter.ai/pricing)

### 获取 API 密钥

1. 访问 [OpenRouter](https://openrouter.ai/)
2. 注册账号（支持 Google 登录）
3. 进入 **Dashboard** → **Keys**
4. 创建新的 API Key

### 推荐理由

- 🌐 **模型丰富**：一个 API 访问 GPT-5、Claude、Gemini、Llama 等数百种模型
- 💰 **灵活定价**：按需付费，不同模型价格透明
- 🔄 **高可用性**：自动故障转移，保证服务稳定

### 在插件中配置

1. 打开 **AI 管家仪表盘** → **快捷设置**
2. 进入 **模型平台** 页面，添加或展开 **OpenRouter**
3. 填写以下信息：
   - **API 地址**：`https://openrouter.ai/api/v1/chat/completions`
   - **API 密钥**：从 OpenRouter Dashboard 获取
   - **模型名称**：例如 `google/gemma-3-27b-it`
4. 点击 **"测试连接"**

> 💡 **提示**：在 [模型列表](https://openrouter.ai/models) 页面可查看所有可用模型及其价格。

---

## 火山方舟（豆包大模型）配置

火山引擎旗下的大模型服务平台，提供豆包 (Doubao) 系列大模型，支持多模态理解。

### 官方文档

- **API 文档**：[火山方舟 Responses API](https://www.volcengine.com/docs/82379/1902647)
- **模型列表**：[豆包大模型](https://www.volcengine.com/docs/82379/1330310)
- **控制台**：[火山方舟控制台](https://console.volcengine.com/ark)

### 获取 API 密钥

1. 访问 [火山引擎控制台](https://console.volcengine.com/)
2. 注册并完成实名认证
3. 进入 **火山方舟** → **API Key 管理**
4. 创建 API Key

### 推荐模型

| 模型名称                      | 特点                  |
| ----------------------------- | --------------------- |
| `doubao-seed-2-0-lite-260428` | 🌟 推荐，多模态能力强 |

### 免费额度

🎁 **每日 200 万 tokens 免费**，足够个人日常使用。

### 在插件中配置

1. 打开 **AI 管家仪表盘** → **快捷设置**
2. 进入 **模型平台** 页面，添加或展开 **火山方舟 (Volcano Ark)**
3. 填写以下信息：
   - **API 地址**：`https://ark.cn-beijing.volces.com/api/v3/responses`
   - **API 密钥**：从火山方舟控制台获取
   - **模型名称**：例如 `doubao-seed-2-0-lite-260428`
4. 点击 **"测试连接"**

> ⚠️ **注意**：火山方舟现在使用 Responses API（`/api/v3/responses`）而非旧的 Chat Completions API。如果您之前配置了旧地址，请点击 **"重置默认"** 按钮更新配置。

---

## Ollama 本地模型配置

Ollama 适合调用本机或局域网内运行的大模型服务。AI 管家会使用 Ollama 原生 `/api/chat` 接口，并可从 `/api/tags` 获取本地模型列表。

### 准备 Ollama

1. 安装并启动 Ollama。
2. 拉取需要的模型，例如：`ollama pull llama3.2` 或 `ollama pull qwen2.5:7b`。
3. 确认服务地址可访问，默认是 `http://localhost:11434`。

### 在插件中配置

1. 打开 **AI 管家仪表盘** → **快捷设置**。
2. 进入 **模型平台** 页面，添加或展开 **Ollama**。
3. 填写以下信息：
   - **API 地址**：默认 `http://localhost:11434`，也可填写局域网地址。
   - **API 密钥**：本地 Ollama 通常留空；如果你的反向代理设置了鉴权，则填写 token。
   - **模型名称**：例如 `llama3.2`、`qwen2.5:7b`、`deepseek-r1:8b`。
4. 点击 **"测试连接"**。

> 注意：Ollama 原生接口不支持直接上传 PDF Base64。使用 Ollama 阅读论文时，请在 **模型平台** 页面展开该模型详情，在 **PDF 处理方式** 选择 **文本提取** 或 **MinerU**；也可以在 **API 配置** 页面把全局 PDF 处理模式改为文本提取。AI 管家不会静默改写您选择的 PDF 处理模式；如果仍选择 Base64，会显示明确错误。

---

## 自定义请求头

如果中转 API 要求额外的请求头，进入 **模型平台**，展开对应模型详情，在 **自定义请求头（JSON）** 中填写 JSON 对象：

```json
{
  "User-Agent": "my-client/1.0",
  "X-Client-Name": "my-client"
}
```

请求头名称和值请按服务商要求填写，值必须是字符串，不能包含换行。设置会自动保存，仅对当前模型生效，支持所有模型供应商的总结、聊天、Agent、连接测试和模型列表请求。同名请求头不区分大小写，自定义值会覆盖默认值，包括认证请求头；留空或填写 `{}` 可恢复默认请求头。格式错误时，输入框下方会提示原因，请求会在发送前报错。

## PDF 处理模式

AI 管家提供统一的 PDF 输入中间件。您可以在 **API 配置** 页面设置全局默认 PDF 处理方式，也可以在 **模型平台** 页面为每个模型单独覆盖。这样同一套路由中可以让 Gemini/GPT-4o 使用 Base64，让 Ollama、部分 OpenAI-compatible 中转模型使用文本提取或 MinerU。

| 模式                | 说明                            | 适用场景                              |
| ------------------- | ------------------------------- | ------------------------------------- |
| **多模态 (Base64)** | 将 PDF 编码后发送给模型         | 支持多模态的模型（如 Gemini、GPT-4o） |
| **文本提取**        | 提取 PDF 文字内容发送           | 不支持多模态的模型                    |
| **MinerU**          | 使用 MinerU 提取高质量 Markdown | 公式、表格和复杂排版较多的论文        |

选择 **MinerU** 后，可以继续配置解析模型版本：**VLM** 是推荐的高质量解析模型，**Pipeline** 是更轻量的模型，适合速度优先或额度敏感的场景。

### MinerU 服务配置

在 **快捷设置** → **API 配置** → **MinerU 解析配置** 中，通过 **MinerU 服务** 选择：

- **官方服务**：使用 `mineru.net`，填写官方 API Key，并选择 VLM 或 Pipeline 模型。
- **自定义服务器**：填写本机、局域网或远程的 HTTP/HTTPS 地址，例如 `http://127.0.0.1:8000`，再选择服务器的接口格式。服务器无需鉴权时，API Key 可留空；需要 Bearer 鉴权时填写自定义服务器的 Key。

| 接口格式                         | 适用服务                                         | 地址示例                                                              |
| -------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| **MinerU 2.x / 3.x（原生接口）** | `mineru-api` 提供的 `/file_parse` 接口           | `http://127.0.0.1:8000` 或 `http://127.0.0.1:8000/file_parse`         |
| **MinerU 4.x（V1 API）**         | `mineru-kit api-server` 提供的上传和解析任务接口 | `http://127.0.0.1:8000` 或 `http://127.0.0.1:8000/v1`                 |
| **官方 API v4 兼容接口**         | 实现官方批量上传、任务轮询协议的服务器           | `https://your-server.example` 或 `https://your-server.example/api/v4` |

地址可以包含反向代理路径前缀。原生接口和 V1 API 使用服务端默认解析模型；VLM/Pipeline 模型版本选项用于官方服务及 API v4 兼容接口。

官方与自定义服务的地址、Key 分别保存，切换服务后会保留已有配置。自建服务同样支持保存和复用解析后的 Markdown 及图片。自定义服务器配置或请求失败时会报告错误，请检查地址、接口格式和服务状态。

### 切换方法

1. 打开 **AI 管家仪表盘** → **快捷设置**
2. 进入 **API 配置** 页面，找到 **"全局 PDF 处理模式"** 设置默认行为
3. 如果某个模型需要单独设置，进入 **模型平台** 页面并展开对应模型详情，在 **"PDF 处理方式"** 中选择覆盖模式

> 💡 **提示**：如果遇到 "The model is not a VLM"、中转站不兼容 PDF 输入等 API 报错，优先给这个模型单独切换为 **文本提取** 或 **MinerU**。其他支持 Base64 的模型可以继续保留多模态模式。

### 多 PDF 附件

当论文条目包含多个 PDF 时，可以在 **"多 PDF 附件模式"** 中选择：

| 模式           | 说明                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------- |
| **仅默认 PDF** | 使用最早添加的 PDF 附件                                                                     |
| **全部 PDF**   | 当前 Provider 支持多 PDF 时上传多个附件；不支持时显示错误，请切换为默认 PDF 或更换 Provider |

思维导图、填表、文献综述和后续追问现在共用同一套 LLM 输入中间件，因此 **文本提取模式会对所有这些功能生效**。

---

## gcli2api 免费方案（进阶）

如果您希望免费使用 Gemini 模型但遇到 API 限制，可以参考 [gcli2api](https://github.com/su-kaka/gcli2api) 方案。

详细部署教程请参阅：[Discussion #54 - gcli2api 配置教程](https://github.com/steven-jianhao-li/zotero-AI-Butler/discussions/54#discussioncomment-15199692)

---

## 下一步

- 遇到配置问题？查看：[常见问题 FAQ](faq.md)
- 遇到报错？查看：[故障排除](troubleshooting.md)
