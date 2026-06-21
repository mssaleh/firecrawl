import { createOpenAI } from "@ai-sdk/openai";
import { config } from "../config";
import { createOllama } from "ollama-ai-provider-v2";
import { anthropic, createAnthropic } from "@ai-sdk/anthropic";
import { groq } from "@ai-sdk/groq";
import { google } from "@ai-sdk/google";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { fireworks } from "@ai-sdk/fireworks";
import { deepinfra } from "@ai-sdk/deepinfra";
import { createVertex } from "@ai-sdk/google-vertex";

type Provider =
  | "openai"
  | "ollama"
  | "anthropic"
  | "groq"
  | "google"
  | "openrouter"
  | "fireworks"
  | "deepinfra"
  | "vertex";
const defaultProvider: Provider = config.OLLAMA_BASE_URL ? "ollama" : "openai";

const providerList: Record<Provider, any> = {
  openai: createOpenAI({
    apiKey: config.OPENAI_API_KEY,
    baseURL: config.OPENAI_BASE_URL,
  }), //OPENAI_API_KEY
  ollama: createOllama({
    baseURL: config.OLLAMA_BASE_URL,
    // [nvc fork] Ollama Cloud requires a Bearer token (local Ollama needs none).
    ...(config.OLLAMA_API_KEY
      ? { headers: { Authorization: `Bearer ${config.OLLAMA_API_KEY}` } }
      : {}),
  }),
  // [nvc fork] Point the Anthropic provider at an Anthropic-COMPATIBLE gateway when
  // ANTHROPIC_BASE_URL is set (e.g. Ollama Cloud https://ollama.com/v1). Tool-use there
  // ENFORCES the schema, which is what makes self-host json/extract reliable on a non-OpenAI
  // model (Ollama ignores OpenAI response_format AND its native format — L20/L8). Such
  // gateways authenticate with `Authorization: Bearer <token>`, NOT Anthropic's x-api-key.
  anthropic: config.ANTHROPIC_BASE_URL
    ? createAnthropic({
        baseURL: config.ANTHROPIC_BASE_URL,
        apiKey: config.ANTHROPIC_API_KEY ?? "placeholder",
        fetch: (async (url: any, init: any) => {
          const headers = new Headers(init?.headers as any);
          if (config.ANTHROPIC_API_KEY) {
            headers.set("Authorization", `Bearer ${config.ANTHROPIC_API_KEY}`);
          }
          headers.delete("x-api-key");
          const resp = await fetch(url, { ...init, headers });
          // [nvc fork] Reasoning models on Anthropic-compatible gateways (Ollama Cloud) emit
          // `thinking` content blocks WITHOUT the `signature` the AI-SDK strictly validates ->
          // ZodError -> extract returns null. Strip thinking/redacted_thinking from non-streamed
          // JSON responses so only the tool_use/text blocks remain (generateObject is non-streamed).
          const ct = resp.headers.get("content-type") || "";
          if (ct.includes("application/json")) {
            try {
              const body: any = await resp.clone().json();
              if (body && Array.isArray(body.content)) {
                const filtered = body.content.filter(
                  (b: any) =>
                    b && b.type !== "thinking" && b.type !== "redacted_thinking",
                );
                if (filtered.length !== body.content.length) {
                  body.content = filtered;
                  const h = new Headers(resp.headers);
                  h.delete("content-length");
                  return new Response(JSON.stringify(body), {
                    status: resp.status,
                    statusText: resp.statusText,
                    headers: h,
                  });
                }
              }
            } catch {
              /* not JSON we can rewrite — return the original response */
            }
          }
          return resp;
        }) as unknown as typeof fetch,
      })
    : anthropic, //ANTHROPIC_API_KEY
  groq, //GROQ_API_KEY
  google, //GOOGLE_GENERATIVE_AI_API_KEY
  openrouter: createOpenRouter({
    apiKey: config.OPENROUTER_API_KEY,
  }),
  fireworks, //FIREWORKS_API_KEY
  deepinfra, //DEEPINFRA_API_KEY
  vertex: createVertex({
    project: "firecrawl",
    //https://github.com/vercel/ai/issues/6644 bug
    baseURL:
      "https://aiplatform.googleapis.com/v1/projects/firecrawl/locations/global/publishers/google",
    location: "global",
    googleAuthOptions: config.VERTEX_CREDENTIALS
      ? {
          credentials: JSON.parse(atob(config.VERTEX_CREDENTIALS)),
        }
      : {
          keyFile: "./gke-key.json",
        },
  }),
};

export function getModel(name: string, provider: Provider = defaultProvider) {
  // [nvc fork] LLM_PROVIDER, when set, forces ALL model calls onto a single provider so a
  // self-host single-provider setup works even though upstream hardcodes provider="openai"
  // and model="gpt-4o-mini" at many call sites (json/extract, llmstxt, engine picker, …).
  // Combined with MODEL_NAME (the model override below) this makes e.g. Ollama Cloud via the
  // Anthropic-compatible endpoint serve every LLM feature. See L20.
  const forced = config.LLM_PROVIDER as Provider | undefined;
  if (forced && (providerList as Record<string, any>)[forced]) {
    provider = forced;
  }
  if (name === "gemini-2.5-pro") {
    name = "gemini-2.5-pro";
  }
  const modelName = config.MODEL_NAME || name;
  // o3-mini returns empty text via the Responses API — force Chat Completions
  if (provider === "openai" && modelName.startsWith("o3-mini")) {
    return providerList.openai.chat(modelName);
  }
  return providerList[provider](modelName);
}

export function getEmbeddingModel(
  name: string,
  provider: Provider = defaultProvider,
) {
  return config.MODEL_EMBEDDING_NAME
    ? providerList[provider].embedding(config.MODEL_EMBEDDING_NAME)
    : providerList[provider].embedding(name);
}
