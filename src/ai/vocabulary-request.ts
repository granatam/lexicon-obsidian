import { onDestroy } from "svelte";
import { writable } from "svelte/store";
import { aiMessage } from "./chatgpt-auth";

// Each dialog owns one request. Cancellation releases the UI immediately, even
// if the provider is still settling the old request when the user tries again.
export function vocabularyRequest(report: (message: string) => void) {
  const pending = writable(false);
  let active: AbortController | undefined;

  function cancel() {
    active?.abort();
    active = undefined;
    pending.set(false);
  }
  onDestroy(cancel);

  async function run<T>(send: (signal: AbortSignal) => Promise<T>) {
    if (active) return;
    const request = new AbortController();
    active = request;
    pending.set(true);
    report("");
    try {
      const result = await send(request.signal);
      if (!request.signal.aborted) return result;
    } catch (error) {
      if (!request.signal.aborted) report(aiMessage(error));
    } finally {
      if (active === request) {
        active = undefined;
        pending.set(false);
      }
    }
  }

  return { subscribe: pending.subscribe, run, cancel };
}
