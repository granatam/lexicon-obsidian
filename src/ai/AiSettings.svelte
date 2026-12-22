<script lang="ts">
  import { onMount } from "svelte";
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
  let task = $state("");
  let error = $state("");
  let notice = $state("");
  let active = $derived(status?.profiles.find((item) => item.id === status?.active));
  const usage = "https://chatgpt.com/settings/usage";
  async function connect(profile?: string, fresh = false) {
    if (await provider?.connection.signIn(profile, fresh)) welcome();
  }

  async function refresh(withModels = true) {
    if (!provider) return;
    status = await provider.connection.status();
    const connected = status.profiles.some((item) => item.id === status?.active && item.connected);
    changed(connected);
    catalog = withModels && connected ? await provider.models() : undefined;
  }
  async function run(label: string, operation?: () => Promise<void>, withModels = true) {
    if (task || !provider) return;
    task = label;
    error = notice = "";
    try {
      await operation?.();
      await refresh(withModels);
      if (label === "Verifying…") notice = "Verified: a request completed using your ChatGPT plan.";
      if (label === "Waiting for browser…" && !active?.connected)
        notice =
          "Signed in. Reconnect and allow ChatGPT plan usage to enable vocabulary generation.";
    } catch (failure) {
      error = aiMessage(failure);
      await refresh(false).catch(() => undefined);
    } finally {
      task = "";
    }
  }
  onMount(() => {
    void run("Checking connection…");
    return () => provider?.connection.cancelSignIn();
  });
</script>

<section class="panel-section">
  <h2>AI vocabulary</h2>
  {#if !provider}
    <p>{reason}</p>
  {:else}
    <p>
      Optional. Eligible ChatGPT Plus and Pro users can use their plan or available ChatGPT credits
      for AI vocabulary. No separate API billing is used.
    </p>
    <p class="caption">
      Generation sends your input, language choices, topic name, and any generation instructions to
      ChatGPT. Lexicon does not send other notes.
    </p>
    <a href={usage} target="_blank" rel="noopener noreferrer">Manage usage</a>
    <p role="status">
      {task ||
        (active?.connected
          ? "Connected · Using ChatGPT plan"
          : active
            ? "ChatGPT plan usage is not connected"
            : "Not connected")}
    </p>
    {#if status?.profiles.length}
      <label class="field">
        ChatGPT account
        <select
          value={status.active}
          disabled={!!task}
          onchange={(e) => {
            const id = e.currentTarget.value;
            void run("Switching account…", () => provider.connection.select(id));
          }}
        >
          {#each status.profiles as profile, index (profile.id)}
            <option value={profile.id}>{profile.account ?? "ChatGPT"} · {index + 1}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#if active?.connected && catalog?.models.length}
      <label class="field">
        ChatGPT model
        <select
          value={catalog.model ?? catalog.models[0].id}
          disabled={!!task}
          onchange={(e) => {
            const model = e.currentTarget.value;
            const id = catalog?.id;
            if (id) void run("Saving model…", () => provider.connection.setModel(id, model));
          }}
        >
          {#each catalog.models as model (model.id)}
            <option value={model.id}>{model.name}</option>
          {/each}
        </select>
      </label>
    {/if}
    <div class="actions">
      {#if !active}
        <button
          class="primary"
          disabled={!!task}
          onclick={() => run("Waiting for browser…", () => connect())}
        >
          Continue with ChatGPT
        </button>
      {:else}
        <button
          disabled={!!task}
          onclick={() => run("Waiting for browser…", () => connect(active?.id))}
        >
          Reconnect
        </button>
        <button
          disabled={!!task}
          onclick={() => run("Waiting for browser…", () => connect(undefined, true))}
        >
          Add account
        </button>
        {#if active.connected}
          <button disabled={!!task} onclick={() => run("Verifying…", () => provider.verify())}>
            Verify connection
          </button>
        {/if}
        <button
          disabled={!!task || !active.signedIn}
          onclick={() => run("Disconnecting…", () => provider.connection.disconnect())}
        >
          Disconnect
        </button>
      {/if}
      {#if task === "Waiting for browser…"}
        <button onclick={() => provider.connection.cancelSignIn()}>Cancel sign-in</button>
      {/if}
    </div>
    {#if error}<p role="alert">{error}</p>{/if}
    {#if notice}<p role="status">{notice}</p>{/if}
  {/if}
</section>
