<script lang="ts">
  import { api } from '../lib/api.js';
  import { messageOf } from '../lib/errors.js';
  import { t } from '../lib/i18n.svelte.js';

  interface IgnoredFile {
    path: string;
    ignoredAt: string;
  }

  let files = $state<IgnoredFile[] | undefined>(undefined);
  let failure = $state<unknown>(undefined);
  let busy = $state<string | undefined>(undefined);
  let restored = $state<string | undefined>(undefined);

  async function load(): Promise<void> {
    try {
      files = (await api.get<{ items: IgnoredFile[] }>('/api/ignored-files')).items;
      failure = undefined;
    } catch (error) {
      failure = error;
    }
  }

  async function restore(path: string): Promise<void> {
    busy = path;
    failure = undefined;
    try {
      await api.post('/api/ignored-files/restore', { paths: [path] });
      restored = path;
      await load();
    } catch (error) {
      failure = error;
    } finally {
      busy = undefined;
    }
  }

  void load();
</script>

<section class="card">
  <h2>{t('web.settings.ignored.title')}</h2>
  <p class="muted hint">{t('web.settings.ignored.intro')}</p>

  {#if failure}
    <p class="alert alert-danger" role="alert">{messageOf(t, failure)}</p>
  {/if}
  {#if restored}
    <p class="ok" role="status">{t('web.settings.ignored.restored', { path: restored })}</p>
  {/if}

  {#if files === undefined}
    {#if !failure}<p class="muted" role="status">{t('web.loading')}</p>{/if}
  {:else if files.length === 0}
    <p class="muted">{t('web.settings.ignored.none')}</p>
  {:else}
    <ul>
      {#each files as file (file.path)}
        <li>
          <code>{file.path}</code>
          <button
            type="button"
            class="btn compact"
            disabled={busy !== undefined}
            onclick={() => void restore(file.path)}
          >
            {t('web.settings.ignored.restore')}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  h2 {
    font-size: 16px;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  code {
    overflow-wrap: anywhere;
    font-size: 13px;
  }
</style>
