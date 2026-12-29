import type { AppContext } from "../kernel/context.ts";
import { HelixError, unavailable } from "../kernel/errors.ts";
import { loadIntegration } from "./credentials.ts";
import { BlockedAddressError, type OutboundResponse, outbound } from "./outbound.ts";

export interface AiRequest {
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  /** Includes any thinking the model does before it answers. */
  maxTokens: number;
}
export interface AiAnswer {
  text: string;
  /** The model that answered, as the provider reported it. */
  model: string;
}

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-6";
const ANTHROPIC_URL = "https://api.anthropic.com";
const TIMEOUT_MS = 30_000;
const CUT_OFF = "\n\n(The answer was cut off at the length limit.)";

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  read(body: unknown): AiAnswer;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

function finished(answer: string | null, cutOff: boolean, model: string): AiAnswer {
  if (!answer)
    throw unavailable(
      cutOff
        ? "The AI provider used its whole length limit before answering. Ask a narrower question."
        : "The AI provider sent an empty answer. Try again.",
    );
  return { text: cutOff ? answer + CUT_OFF : answer, model };
}

/** Anthropic Messages API: https://platform.claude.com/docs/en/api/messages */
function anthropic(config: Record<string, unknown>, secret: string | null, request: AiRequest): Call {
  const model = text(config.model) ?? DEFAULT_ANTHROPIC_MODEL;
  const base = (text(config.baseUrl) ?? ANTHROPIC_URL).replace(/\/+$/, "").replace(/\/v1$/, "");
  return {
    url: `${base}/v1/messages`,
    headers: { "anthropic-version": "2026-10-21", ...(secret ? { "x-api-key": secret } : {}) },
    body: {
      model,
      max_tokens: request.maxTokens,
      system: request.system,
      messages: request.messages,
      // This model always thinks first; low effort keeps short answers well inside the timeout. Not every model
      // accepts the setting, so a model someone chose keeps its own default.
      ...(model === DEFAULT_ANTHROPIC_MODEL ? { output_config: { effort: "low" } } : {}),
    },
    read(body) {
      const reply = record(body);
      if (reply.stop_reason === "refusal") throw unavailable("The AI provider declined to answer this question.");
      const blocks = Array.isArray(reply.content) ? reply.content.map(record) : [];
      const answer = blocks
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
      return finished(text(answer), reply.stop_reason === "max_tokens", text(reply.model) ?? model);
    },
  };
}

/** The /chat/completions shape shared by OpenAI, Ollama, vLLM, LM Studio and most gateways. */
function openAiCompatible(config: Record<string, unknown>, secret: string | null, request: AiRequest): Call {
  const [base, model] = [text(config.baseUrl), text(config.model)];
  if (!base || !model)
    throw unavailable("The AI connection needs an address and a model. Complete it under Integrations.");
  const limit = /^https:\/\/api\.openai\.com(?:\/|$)/.test(base) ? "max_completion_tokens" : "max_tokens";
  return {
    url: `${base.replace(/\/+$/, "").replace(/\/chat\/completions$/, "")}/chat/completions`,
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
    body: {
      model,
      [limit]: request.maxTokens,
      stream: false,
      messages: [{ role: "system", content: request.system }, ...request.messages],
    },
    read(body) {
      const reply = record(body);
      const choice = record(Array.isArray(reply.choices) ? reply.choices[0] : null);
      const message = record(choice.message);
      if (choice.finish_reason === "content_filter" || text(message.refusal))
        throw unavailable("The AI provider declined to answer this question.");
      return finished(text(message.content), choice.finish_reason === "length", text(reply.model) ?? model);
    },
  };
}

function connectionProblem(error: unknown): HelixError {
  if (error instanceof BlockedAddressError || error instanceof HelixError) return unavailable(error.message);
  const { name, code } = record(error) as { name?: string; code?: string };
  if (name === "AbortError" || name === "TimeoutError" || code === "ABORT_ERR")
    return unavailable(`The AI provider did not answer within ${TIMEOUT_MS / 1000} seconds. Try again.`);
  return unavailable(
    `The AI provider could not be reached${code ? ` (${code})` : ""}. Check the address under Integrations.`,
  );
}

function statusProblem(response: OutboundResponse, body: unknown, secret: string | null): HelixError {
  const { status } = response;
  if (status === 401 || status === 403)
    return unavailable("The AI provider rejected the API key. Update it under Integrations.");
  if (status === 404)
    return unavailable("The AI provider does not know this model or address. Check both under Integrations.");
  if (status === 429) return unavailable("The AI provider is limiting requests. Wait a moment and try again.");
  if (status >= 500) return unavailable(`The AI provider has a problem (status ${status}). Try again later.`);
  if (status >= 300 && status < 400)
    return unavailable("The AI provider's address redirects elsewhere. Enter the final address under Integrations.");
  // Both APIs answer { error: { message } }. Some providers echo part of the request, so the key is removed.
  const detail = text(record(record(body).error).message)?.slice(0, 300);
  const safe = detail && secret ? detail.replaceAll(secret, "[redacted]") : detail;
  return unavailable(`The AI provider refused the request (status ${status})${safe ? `: ${safe}` : "."}`);
}

/**
 * One question, one answer, from the workspace's connected AI provider. Null when none is connected.
 * Throws an error that can be shown to the person asking; it never contains the credential.
 */
export async function complete(ctx: AppContext, workspaceId: string, request: AiRequest): Promise<AiAnswer | null> {
  const integration = await loadIntegration(ctx, workspaceId, "ai");
  if (!integration) return null;
  const { config, secret } = integration;
  const call = config.provider === "openai_compatible" ? openAiCompatible : anthropic;
  const { url, headers, body, read } = call(config, secret, request);
  const response = await outbound(ctx, url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
    timeoutMs: TIMEOUT_MS,
  }).catch((error: unknown) => {
    throw connectionProblem(error);
  });
  let reply: unknown;
  try {
    reply = JSON.parse(response.text);
  } catch {
    reply = null;
  }
  if (response.status !== 200) throw statusProblem(response, reply, secret);
  if (reply === null) throw unavailable("The AI provider's answer was not JSON. Check the address under Integrations.");
  return read(reply);
}
