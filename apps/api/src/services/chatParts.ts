/**
 * The neutral pieces of an answer (core ChatPart, assistant_messages.parts) as each service takes
 * them, and the fingerprint of the key an answer was written with. The transcript — the writing
 * service's own shape — can't leave its service, so an answer written by another is converted from
 * its pieces: the text and the tool calls and results carry over in the reading service's shape,
 * and the thinking goes back only to the same model on the same key (its native record, kept with
 * the piece). What's here is pure shape conversion, unit-tested on its own.
 */
import { createHash } from "node:crypto";
import type { ChatModel, ChatPart, ChatService } from "@crewtavo/core/assistantChat";

/** Marks Crewtavo's note among the messages kept for an OpenRouter or Ollama model, until they're sent (routerMessages). */
export const ROUTER_NOTE = "crewtavo_note";

/**
 * A fingerprint of the key a service answered with — never the key itself. A piece of thinking's
 * native record goes back only when this matches, so a rotated key loses the thinking but never
 * sends it to the wrong account. A plan's is the person's own sign-in, which outlives its tokens;
 * Ollama's thinking isn't signed, so its server and key together are enough.
 */
export function keyFingerprint(
  service: ChatService,
  services: {
    claude?: { apiKey: string } | null;
    chatgpt?: { apiKey: string } | null;
    openrouter?: { apiKey: string } | null;
    vercel?: { apiKey: string } | null;
    ollama?: { url: string; apiKey?: string | null } | null;
    plan?: { person: { userId: string } } | null;
  },
): string {
  const secret =
    service === "claude"
      ? services.claude?.apiKey
      : service === "chatgpt"
        ? services.chatgpt?.apiKey
        : service === "openrouter"
          ? services.openrouter?.apiKey
          : service === "vercel"
            ? services.vercel?.apiKey
            : service === "ollama"
              ? `${services.ollama?.url ?? ""} ${services.ollama?.apiKey ?? ""}`
              : `plan:${services.plan?.person.userId ?? ""}`;
  return createHash("sha256").update(secret ?? "").digest("hex").slice(0, 16);
}

/**
 * The tool-result pieces a round makes, in the order the calls were made, beside the transcript's
 * own record of them. A call that made a file (assistant-tools/files.ts MADE_FILE) has its file
 * piece right after its result: the piece is for the screen alone, so no service's conversion reads it.
 */
export function resultParts(calls: Array<{ id: string; name: string }>, results: Record<string, { ok: boolean; text: string; file?: import("@crewtavo/core/assistantChat").ChatPartFile }>): ChatPart[] {
  const out: ChatPart[] = [];
  for (const c of calls.filter((c) => results[c.id])) {
    out.push({ type: "tool-result", id: c.id, name: c.name, ok: results[c.id]!.ok, text: results[c.id]!.text });
    if (results[c.id]!.file) out.push({ type: "file", file: results[c.id]!.file! });
  }
  return out;
}

/** Whether a piece of thinking's own record may go back to this service: same service, same model, same key. */
const keptNative = (part: ChatPart, service: ChatService, key: string, model: string): boolean =>
  part.type === "thinking" && !!part.native && part.native.service === service && part.native.model === model && part.native.key === key;

/** A tool call's id as Claude takes it: letters, digits, dashes and underscores alone. */
const cleanId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "_");

/**
 * The pieces as Claude takes them: what the answer said and its tool calls in assistant messages,
 * the results in user messages between them, its signed thinking blocks back in their places when
 * it's the same model and key (and never otherwise — a changed prefix drops them, and another
 * service's thinking is never Claude's).
 */
function claudeEntries(parts: ChatPart[], key: string, model: string): unknown[] {
  const out: unknown[] = [];
  let assistant: unknown[] = [];
  let results: unknown[] = [];
  const flushAssistant = () => {
    if (assistant.length) out.push({ role: "assistant", content: assistant });
    assistant = [];
  };
  const flushResults = () => {
    if (results.length) out.push({ role: "user", content: results });
    results = [];
  };
  for (const part of parts) {
    if (part.type === "tool-result") {
      flushAssistant();
      results.push({ type: "tool_result", tool_use_id: cleanId(part.id), content: part.text, ...(part.ok ? {} : { is_error: true }) });
      continue;
    }
    flushResults();
    if (part.type === "text") {
      if (part.text) assistant.push({ type: "text", text: part.text });
    } else if (part.type === "tool-call") assistant.push({ type: "tool_use", id: cleanId(part.id), name: part.name, input: part.input ?? {} });
    else if (part.type === "thinking") {
      if (keptNative(part, "claude", key, model)) assistant.push(part.native!.data);
    } else if (part.type === "note") {
      flushAssistant();
      out.push({ role: "system", content: part.text });
    }
  }
  flushAssistant();
  flushResults();
  return out;
}

/**
 * The pieces as OpenAI's Responses API takes them, on a company key or a person's plan: a flat list
 * of items, the sealed reasoning items back among them only for the same model and key.
 */
function openAiEntries(parts: ChatPart[], service: "chatgpt" | "plan", key: string, model: string): unknown[] {
  const out: unknown[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      if (part.text) out.push({ type: "message", role: "assistant", content: [{ type: "output_text", text: part.text }] });
    } else if (part.type === "thinking") {
      if (keptNative(part, service, key, model)) out.push(part.native!.data);
    } else if (part.type === "tool-call") out.push({ type: "function_call", call_id: part.id, name: part.name, arguments: JSON.stringify(part.input ?? {}) });
    else if (part.type === "tool-result") out.push({ type: "function_call_output", call_id: part.id, output: part.text });
    else if (part.type === "note") out.push({ role: "developer", content: part.text });
  }
  return out;
}

/**
 * The pieces as a chat-completions service takes them (OpenRouter's shape, which Ollama's cloud
 * shares): each round an assistant message with its words, its record of its reasoning and its
 * tool calls together, then the results as tool messages. Shared by the router and Ollama writers
 * below, which differ in how a result is named and whether a call's arguments are text or object.
 */
function chatEntries(
  parts: ChatPart[],
  key: string,
  model: string,
  service: "openrouter" | "vercel" | "ollama",
  resultOf: (part: Extract<ChatPart, { type: "tool-result" }>) => Record<string, unknown>,
  callOf: (part: Extract<ChatPart, { type: "tool-call" }>) => unknown,
): unknown[] {
  const out: unknown[] = [];
  let texts: string[] = [];
  let thinking: string[] = [];
  let details: unknown[] = [];
  let calls: unknown[] = [];
  const flush = () => {
    if (texts.length || calls.length) {
      out.push({
        role: "assistant",
        // OpenRouter and Vercel AI Gateway write null where a round is only calls; Ollama's own record is always a string.
        content: texts.length ? texts.join("\n\n") : service !== "ollama" && calls.length ? null : "",
        ...(thinking.length ? { thinking: thinking.join("\n\n") } : {}),
        ...(details.length ? { reasoning_details: details } : {}),
        ...(calls.length ? { tool_calls: calls } : {}),
      });
    }
    texts = [];
    thinking = [];
    details = [];
    calls = [];
  };
  for (const part of parts) {
    if (part.type === "tool-result") {
      flush();
      out.push(resultOf(part));
      continue;
    }
    if (part.type === "note") {
      flush();
      out.push({ role: "user", content: part.text, [ROUTER_NOTE]: true });
      continue;
    }
    if (part.type === "text") {
      if (part.text) texts.push(part.text);
    } else if (part.type === "tool-call") calls.push(callOf(part));
    else if (part.type === "thinking" && keptNative(part, service, key, model)) {
      if (service !== "ollama") details.push(...((part.native!.data as unknown[]) ?? []));
      else if (part.text) thinking.push(part.text);
    }
  }
  flush();
  return out;
}

/** The pieces as OpenRouter and Vercel AI Gateway take them: reasoning_details back on the round's message for the same model, arguments written out as text. */
function routerEntries(parts: ChatPart[], service: "openrouter" | "vercel", key: string, model: string): unknown[] {
  return chatEntries(
    parts,
    key,
    model,
    service,
    (part) => ({ role: "tool", tool_call_id: part.id, content: part.text }),
    (part) => ({ id: part.id, type: "function", function: { name: part.name, arguments: JSON.stringify(part.input ?? {}) } }),
  );
}

/** The pieces as Ollama takes them: results named by the tool rather than a call id (its calls have none), arguments as objects. */
function ollamaEntries(parts: ChatPart[], key: string, model: string): unknown[] {
  return chatEntries(
    parts,
    key,
    model,
    "ollama",
    (part) => ({ role: "tool", tool_name: part.name, content: part.text }),
    (part) => ({ function: { name: part.name, arguments: part.input ?? {} } }),
  );
}

/**
 * An answer's pieces as the service being asked takes them. `key` and `model` are the asking
 * side's: a piece of thinking's own record goes back only when they are the ones it was written
 * with. What a service can't take is left out rather than losing the rest: another service's
 * thinking never carries over, and a note rides as that service takes one.
 */
export function serviceEntries(service: ChatService, parts: ChatPart[], key: string, model: ChatModel["id"]): unknown[] {
  if (service === "claude") return claudeEntries(parts, key, model);
  if (service === "chatgpt" || service === "plan") return openAiEntries(parts, service, key, model);
  if (service === "openrouter" || service === "vercel") return routerEntries(parts, service, key, model);
  return ollamaEntries(parts, key, model);
}
