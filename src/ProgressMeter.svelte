<script lang="ts">
  let { fraction, label }: { fraction: number; label?: string } = $props();
</script>

<progress
  class="progress-track"
  max="1"
  value={fraction}
  aria-label={label}
  aria-hidden={label ? undefined : true}
></progress>
