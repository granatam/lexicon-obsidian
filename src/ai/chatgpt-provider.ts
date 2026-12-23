import { ChatGPTAuth, ChatGPTError, object, resource, type Transport } from "./chatgpt-auth";

export type Attachment = {
  mime: "image/png" | "image/jpeg" | "application/pdf";
  dataUrl: string;
};

export type VocabularyProvider = {
  generate(
    instructions: string,
    input: string,
    signal: AbortSignal,
    schema?: object,
    attachment?: Attachment,
  ): Promise<string>;
};

function requestError(status: number, body: unknown) {
  const error = object(body) && object(body.error) ? body.error : body;
  const code = object(error) && typeof error.code === "string" ? error.code : undefined;
  if (status === 413 || code === "context_length_exceeded")
    return new ChatGPTError(
      "This source exceeds the model limit. Try a smaller file or fewer entries.",
      status,
      code,
    );
  if (status === 429 || code === "subscription_sharing_usage_limit_exceeded")
    return new ChatGPTError(
      "ChatGPT usage limit reached. Review your app or plan limit in Manage usage.",
      status,
      code,
    );
  if (status === 401)
    return new ChatGPTError(
      "ChatGPT did not accept the connection. Reconnect in Lexicon settings.",
      status,
      code,
    );
  if (status === 403 || code === "subscription_sharing_user_not_eligible")
    return new ChatGPTError(
      "ChatGPT plan usage is not available for this account, workspace, or region. Check permission and eligibility.",
      status,
      code,
    );
  if (status === 503 || code === "subscription_sharing_usage_unavailable")
    return new ChatGPTError(
      "ChatGPT plan usage is temporarily unavailable. Try again later.",
      status,
      code,
    );
  if (code === "subscription_sharing_unsupported_capability" || status === 400)
    return new ChatGPTError(
      "ChatGPT rejected this request. Try a different model in Lexicon settings.",
      status,
      code,
    );
  return new ChatGPTError("ChatGPT could not complete the response. Try again.", status, code);
}

export async function responseText(response: Response, signal: AbortSignal) {
  if (!response.ok)
    throw requestError(response.status, await response.json().catch(() => undefined));
  if (!response.body) throw new ChatGPTError("ChatGPT returned an empty stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 1_000_000)
        throw new ChatGPTError("ChatGPT returned an oversized response.");
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const event = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data || data === "[DONE]") continue;
        const item: unknown = JSON.parse(data);
        if (!object(item)) continue;
        if (item.type === "response.completed") {
          if (!output.trim()) throw new ChatGPTError("ChatGPT returned no text. Try again.");
          return output;
        }
        if (item.type === "response.incomplete")
          throw new ChatGPTError("ChatGPT returned an incomplete response. Try a smaller request.");
        if (item.type === "response.failed" || item.type === "error")
          throw requestError(200, item.response ?? item);
        if (item.type === "response.refusal.delta")
          throw new ChatGPTError(
            "ChatGPT declined this request. Check the vocabulary input and try again.",
          );
        if (item.type === "response.output_text.delta" && typeof item.delta === "string")
          output += item.delta;
        if (output.length > 350_000)
          throw new ChatGPTError("ChatGPT returned an oversized response.");
      }
    }
    throw new ChatGPTError("The ChatGPT stream ended before completion. Try again.");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export class ChatGPTProvider implements VocabularyProvider {
  constructor(
    readonly connection: ChatGPTAuth,
    private transport: Transport,
  ) {}

  private async catalog(token: string, signal: AbortSignal) {
    const response = await this.transport(`${resource}/models`, {
      headers: { authorization: `Bearer ${token}` },
      signal,
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) throw requestError(response.status, body);
    if (!object(body) || !Array.isArray(body.models))
      throw new ChatGPTError("ChatGPT did not return an account model catalog.");
    const models = body.models.flatMap((model: unknown) =>
      object(model) &&
      model.visibility === "list" &&
      typeof model.slug === "string" &&
      typeof model.display_name === "string"
        ? [{ id: model.slug, name: model.display_name }]
        : [],
    );
    if (!models.length)
      throw new ChatGPTError("No compatible models are listed for this ChatGPT account.");
    return models;
  }

  async models() {
    const { token, id, model } = await this.connection.access();
    return { id, model, models: await this.catalog(token, this.connection.signal(20_000)) };
  }

  async generate(
    instructions: string,
    input: string,
    signal?: AbortSignal,
    schema?: object,
    attachment?: Attachment,
  ) {
    const requestSignal = this.connection.signal(120_000, signal);
    const { token, model } = await this.connection.access();
    const selected = model ?? (await this.catalog(token, requestSignal))[0].id;
    const content = attachment
      ? [
          { type: "input_text", text: input },
          attachment.mime === "application/pdf"
            ? { type: "input_file", filename: "source.pdf", file_data: attachment.dataUrl }
            : { type: "input_image", image_url: attachment.dataUrl, detail: "high" },
        ]
      : input;
    const request = (format?: object) =>
      this.transport(`${resource}/responses`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: selected,
          instructions,
          input: [{ role: "user", content }],
          stream: true,
          store: false,
          ...(format ? { text: { format } } : {}),
        }),
        signal: requestSignal,
      });
    let response = await request(
      schema ? { type: "json_schema", name: "vocabulary", strict: true, schema } : undefined,
    );
    if (schema && response.status === 400) {
      const body: unknown = await response.json().catch(() => undefined);
      const error = object(body) && object(body.error) ? body.error : undefined;
      const param = error?.param;
      if (
        typeof param !== "string" ||
        !["text", "text.format", "text.format.type"].includes(param) ||
        ![
          "subscription_sharing_unsupported_capability",
          "unsupported_value",
          "unsupported_parameter",
        ].includes(String(error?.code))
      )
        throw requestError(400, body);
      response = await request();
    }
    return responseText(response, requestSignal);
  }

  async verify() {
    await this.generate("Reply with exactly: Lexicon connected.", "Verify the ChatGPT connection.");
  }
}
