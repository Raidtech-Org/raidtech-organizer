<script lang="ts">
  import mark from '../assets/raidtech-logo.png';

  let { height = 28 }: { height?: number } = $props();
</script>

<!-- The Raidtech mark has its own colors, readable on both themes; the name follows the text color. -->
<span class="logo" style:--logo-size="{height}px">
  <img src={mark} alt="" aria-hidden="true" width={height} {height} />
  <span class="name">Raidtech <span class="muted-part">Organizer</span></span>
</span>

<style>
  .logo {
    display: inline-flex;
    align-items: center;
    gap: calc(var(--logo-size) * 0.32);
    color: var(--text);
    white-space: nowrap;
  }

  img {
    display: block;
  }

  .name {
    font-family: var(--font-brand);
    font-weight: 700;
    font-size: calc(var(--logo-size) * 0.68);
    letter-spacing: 0.01em;
    line-height: 1;
  }

  .muted-part {
    color: var(--accent-text);
  }
</style>
