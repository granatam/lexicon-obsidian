import { ChatGPTError, object } from "./chatgpt-auth";

export const strings = { type: "array", items: { type: "string" } };
export const record = (properties: Record<string, object>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const validText = (value: unknown, length: number, optional = false): value is string =>
  typeof value === "string" &&
  value.length <= length &&
  !value.includes("\0") &&
  (optional || !!value.trim());

export const validList = (
  value: unknown,
  min: number,
  max: number,
  length: number,
): value is string[] =>
  Array.isArray(value) &&
  value.length >= min &&
  value.length <= max &&
  value.every((item) => validText(item, length));

// Providers without schema support can wrap the JSON in a Markdown fence.
// Validate the envelope locally in both cases and keep raw output out of errors.
export function responseList(
  raw: string,
  key: "entries" | "cards",
  limit: number,
  malformed: ChatGPTError,
): unknown[] {
  let data: unknown;
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"));
  } catch {
    throw malformed;
  }
  if (!object(data) || Object.keys(data).length !== 1) throw malformed;
  const entries = data[key];
  if (!Array.isArray(entries) || entries.length > limit) throw malformed;
  return entries;
}
