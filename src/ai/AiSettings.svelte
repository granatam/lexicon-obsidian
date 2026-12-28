<script lang="ts">
  import { Notice } from "obsidian";
  import { onMount } from "svelte";
  import ContextMenu from "../ContextMenu.svelte";
  import Icon from "../Icon.svelte";
  import { aiMessage } from "./chatgpt-auth";
  import type { ChatGPTProvider } from "./chatgpt-provider";

  let {
    provider,
    reason,
    changed,
    welcome,
  }: {
    provider?: ChatGPTProvider;
    reason?: string;
    changed: (connected: boolean) => void;
    welcome: () => void;
  } = $props();
  type Status = Awaited<ReturnType<ChatGPTProvider["connection"]["status"]>>;
  type Models = Awaited<ReturnType<ChatGPTProvider["models"]>>;
  let status = $state.raw<Status>();
  let catalog = $state.raw<Models>();
  const labels = {
    check: "Checking connection…",
    signIn: "Waiting for browser…",
    disconnect: "Disconnecting…",
    account: "Switching account…",
    model: "Saving model…",
    verify: "Verifying…",
  };
  type Task = keyof typeof labels;
  let task = $state<Task>();
  let error = $state("");
  let notice = $state("");
  let closed = false;
  let active = $derived(status?.profiles.find((item) => item.id === status?.active));
  let accounts = $derived.by(() => {
    const profiles = status?.profiles ?? [];
    const names = profiles.map((profile) => profile.account ?? "ChatGPT");
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    const occurrences = new Map<string, number>();
    return profiles.map(({ id }, index) => {
      const name = names[index];
      if (counts.get(name) === 1) return { id, label: name };
      const occurrence = (occurrences.get(name) ?? 0) + 1;
      occurrences.set(name, occurrence);
      return { id, label: `${name} · ${occurrence}` };
    });
  });
  const usage = "https://chatgpt.com/settings/usage";
  function connect(fresh = false) {
    return run("signIn", async () => {
      if ((await provider?.connection.signIn(fresh ? undefined : active?.id, fresh)) && !closed)
        welcome();
    });
  }

  async function refresh(withModels = true) {
    if (!provider || closed) return;
    const current = await provider.connection.status();
    if (closed) return;
    status = current;
    changed(current.connected);
    catalog = withModels && current.connected ? await provider.models() : undefined;
  }
  async function run(action: Task, operation?: () => Promise<void>) {
    if (task || !provider) return;
    task = action;
    error = notice = "";
    try {
      await operation?.();
      await refresh();
      if (action === "verify" && !closed)
        new Notice("Verified: a request completed using your ChatGPT plan.");
      if (action === "signIn" && !active?.connected)
        notice =
          "Signed in. Reconnect and allow ChatGPT plan usage to enable vocabulary generation.";
    } catch (failure) {
      error = aiMessage(failure);
      // Re-read local state after failed refreshes or disconnects. If storage
      // is inaccessible, clear stale account details and keep the original error.
      try {
        await refresh(false);
      } catch {
        if (!closed) {
          status = catalog = undefined;
          changed(false);
        }
      }
    } finally {
      task = undefined;
    }
  }
  onMount(() => {
    void run("check");
    return () => {
      closed = true;
      provider?.connection.cancelSignIn();
    };
  });
</script>

<section class="panel-section ai-settings">
  <h2>AI vocabulary</h2>
  <div class="preference-rows">
    <div class="connection-row">
      <div>
        <strong>✧ ChatGPT</strong>
        <p role="status" class={["caption", { connected: active?.connected }]}>
          {task
            ? labels[task]
            : !provider
              ? "Unavailable"
              : active?.connected
                ? "Connected · Using ChatGPT plan"
                : active
                  ? "ChatGPT plan usage is not connected"
                  : "Not connected"}
        </p>
      </div>
      {#if provider}
        <div class="actions">
          {#if task === "signIn"}
            <button onclick={() => provider.connection.cancelSignIn()}>Cancel sign-in</button>
          {:else if !active?.connected}
            <button class="primary" disabled={!!task} onclick={() => connect()}>
              Continue with ChatGPT
            </button>
          {/if}
          {#if active}
            <ContextMenu label="ChatGPT account actions">
              {#snippet children(close)}
                {#snippet accountAction(
                  label: string,
                  perform: () => Promise<void>,
                  danger = false,
                )}
                  <button
                    class={["quiet", { "context-danger": danger }]}
                    disabled={!!task}
                    onclick={() => {
                      close();
                      void perform();
                    }}
                  >
                    <span class="context-label">{label}</span>
                  </button>
                {/snippet}
                {#if active?.connected}
                  {@render accountAction("Reconnect", connect)}
                {/if}
                {@render accountAction("Add account", () => connect(true))}
                {#if active?.connected}
                  {@render accountAction("Verify connection", () =>
                    run("verify", () => provider.verify()),
                  )}
                {/if}
                {#if active?.signedIn}
                  {@render accountAction(
                    "Disconnect",
                    () => run("disconnect", () => provider.connection.disconnect()),
                    true,
                  )}
                {/if}
              {/snippet}
            </ContextMenu>
          {/if}
        </div>
      {/if}
    </div>
    {#if provider}
      {#if accounts.length === 1}
        <div>
          <span>ChatGPT account</span>
          <span class="account-name">{accounts[0].label}</span>
        </div>
      {:else if accounts.length > 1}
        <label class="field">
          ChatGPT account
          <span class="select-with-chevron">
            <select
              value={status?.active}
              disabled={!!task}
              onchange={(e) => {
                const id = e.currentTarget.value;
                void run("account", () => provider.connection.select(id));
              }}
            >
              {#each accounts as account (account.id)}
                <option value={account.id}>{account.label}</option>
              {/each}
            </select>
            <Icon name="chevron" />
          </span>
        </label>
      {/if}
      {#if active?.connected && catalog?.id === active.id && catalog.models.length}
        <label class="field">
          Model
          <span class="select-with-chevron">
            <select
              value={catalog.model ?? catalog.models[0].id}
              disabled={!!task}
              onchange={(e) => {
                const model = e.currentTarget.value;
                const id = catalog?.id;
                if (id) void run("model", () => provider.connection.setModel(id, model));
              }}
            >
              {#each catalog.models as model (model.id)}
                <option value={model.id}>{model.name}</option>
              {/each}
            </select>
            <Icon name="chevron" />
          </span>
        </label>
      {/if}
    {/if}
    <a href={usage} target="_blank" rel="noopener noreferrer">
      Manage usage <span aria-hidden="true">↗</span>
    </a>
  </div>
  <div class="settings-note caption">
    {#if !provider}<p>{reason}</p>{/if}
    <p>
      AI vocabulary assistance is optional. Eligible requests use your ChatGPT plan or available
      credits, subject to usage limits. Access depends on your account, workspace and region. No
      separate API billing.
    </p>
    <details class="privacy-disclosure">
      <summary><Icon name="chevron" /> What is shared with ChatGPT?</summary>
      <p>
        Generation sends the word or first meaning (both if supplied), languages, topic name, level
        and instructions. Bulk requests include generation options and previously suggested words.
        Import sends your selected source or its pages, language choices and translation preference.
        Duplicate checks stay on this device.
      </p>
      <a
        href="https://developers.openai.com/siwc/token-sharing-open-source"
        target="_blank"
        rel="noopener noreferrer"
      >
        ChatGPT plan access
      </a>
    </details>
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
</section>
