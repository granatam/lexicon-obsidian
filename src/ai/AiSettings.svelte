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

<section class="panel-section ai-settings">
  <h2>AI vocabulary</h2>
  <div class="preference-rows">
    <div class="connection-row">
      <div>
        <strong>✧ ChatGPT</strong>
        <p role="status" class={["caption", { connected: active?.connected }]}>
          {task ||
            (!provider
              ? "Unavailable"
              : active?.connected
                ? "Connected · Using ChatGPT plan"
                : active
                  ? "ChatGPT plan usage is not connected"
                  : "Not connected")}
        </p>
      </div>
      {#if provider}
        {#if task === "Waiting for browser…"}
          <button onclick={() => provider.connection.cancelSignIn()}>Cancel sign-in</button>
        {:else if active?.connected}
          <button
            disabled={!!task || !active.signedIn}
            onclick={() => run("Disconnecting…", () => provider.connection.disconnect())}
          >
            Disconnect
          </button>
        {:else}
          <button
            class="primary"
            disabled={!!task}
            onclick={() => run("Waiting for browser…", () => connect(active?.id))}
          >
            Continue with ChatGPT
          </button>
        {/if}
      {/if}
    </div>
    {#if provider}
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
          Model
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
      {#if active}
        <details>
          <summary>Account actions</summary>
          <div class="actions">
            {#if active.connected}
              <button
                disabled={!!task}
                onclick={() => run("Waiting for browser…", () => connect(active?.id))}
              >
                Reconnect
              </button>
            {/if}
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
            {#if !active.connected && active.signedIn}<button
                disabled={!!task || !active.signedIn}
                onclick={() => run("Disconnecting…", () => provider.connection.disconnect())}
              >
                Disconnect
              </button>{/if}
          </div>
        </details>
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
    <details>
      <summary>What is shared with ChatGPT?</summary>
      <p>
        Generation sends the word or first meaning (both if supplied), languages, topic name, level
        and instructions. Bulk requests include generation options and previous suggestions to avoid
        repeats. Other notes stay local.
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
