<script setup lang="ts">
// A small dashboard launcher for browsers that should not load Home Assistant's full interface or every live preview.
// Direct links keep the current ingress authentication; no token or password is written into them.
import { computed, ref } from "vue";
import { t } from "../i18n";
import { dashboardIndexLink, dashboardLink } from "../model/dashboard-links";
import { qrPath } from "../model/qr";
import { useInventoryStore } from "../stores/inventory";
import { useUiStore } from "../stores/ui";
import Icon from "./ui/Icon.vue";

const inv = useInventoryStore();
const ui = useUiStore();
const selected = ref<string | null>(null);
const screens = computed(() => inv.inventory.screens.filter((screen) => screen.page_document?.format === "pages-v2"));
const indexLink = computed(() => dashboardIndexLink());
const chosen = computed(() => screens.value.find((screen) => screen.id === selected.value) || null);
const chosenLink = computed(() => chosen.value ? dashboardLink(chosen.value) : "");
const qr = computed(() => chosenLink.value ? qrPath(chosenLink.value) : null);
function showQr(id: string) { selected.value = selected.value === id ? null : id; }
async function copy(id: string) {
  const screen = screens.value.find((item) => item.id === id);
  if (screen) await ui.copyText(dashboardLink(screen), null, "address");
}
</script>

<template>
  <section class="launcher" aria-labelledby="dashboard-launcher-title">
    <header class="launcher-head">
      <div>
        <h1 id="dashboard-launcher-title">{{ t("editor.dashboard.launcher.title") }}</h1>
        <p>{{ t("editor.dashboard.launcher.hint") }}</p>
      </div>
      <button type="button" class="btn quiet" id="dashboard-launcher-index" @click="ui.copyText(indexLink, null, 'address')">
        <Icon name="link-variant" />{{ t("editor.dashboard.launcher.copy_index") }}
      </button>
    </header>
    <div v-if="!inv.loaded" class="launcher-status" role="status">
      <span v-if="inv.reachable" class="spin" aria-hidden="true"></span>
      <Icon v-else name="wifi-off" />
      <p>{{ t(inv.reachable ? "editor.dashboard.loading" : "editor.dashboard.load_failed") }}</p>
      <button type="button" class="btn primary" @click="void inv.refresh()">{{ t("editor.dashboard.retry") }}</button>
    </div>
    <p v-else-if="!screens.length" class="launcher-status">{{ t("editor.dashboard.launcher.empty") }}</p>
    <div v-else class="launcher-grid">
      <article v-for="screen in screens" :key="screen.id" class="launcher-card">
        <a class="launcher-open" :href="dashboardLink(screen)" :aria-label="t('editor.dashboard.launcher.open', { name: screen.name })">
          <Icon name="monitor-dashboard" />
          <strong>{{ screen.name }}</strong>
          <small v-if="screen.virtual">{{ t("editor.preview.virtual") }}</small>
        </a>
        <div class="launcher-actions">
          <button type="button" class="btn quiet" @click="copy(screen.id)"><Icon name="content-copy" />{{ t("editor.dashboard.launcher.copy") }}</button>
          <button type="button" class="btn quiet" :aria-expanded="selected === screen.id" @click="showQr(screen.id)"><Icon name="link-variant" />{{ t("editor.dashboard.launcher.qr") }}</button>
        </div>
        <div v-if="selected === screen.id && qr" class="launcher-qr">
          <svg :viewBox="`0 0 ${qr.size} ${qr.size}`" role="img" :aria-label="t('editor.dashboard.launcher.qr_label', { name: screen.name })" shape-rendering="crispEdges">
            <rect width="100%" height="100%" fill="white" />
            <path :d="qr.path" fill="black" />
          </svg>
          <p>{{ t("editor.dashboard.launcher.qr_hint") }}</p>
          <code>{{ chosenLink }}</code>
        </div>
      </article>
    </div>
    <p class="launcher-auth">{{ t("editor.dashboard.launcher.auth") }}</p>
  </section>
</template>

<style scoped>
.launcher { width: min(100%, 1100px); margin: 0 auto; padding: 28px; }
.launcher-head { display: flex; align-items: start; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.launcher-head h1 { font-size: 24px; }
.launcher-head p, .launcher-auth { color: var(--muted); }
.launcher-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 16px; }
.launcher-card { overflow: hidden; border: 1px solid var(--line); border-radius: 16px; background: var(--surface); }
.launcher-open { min-height: 130px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 22px; color: var(--ink); text-align: center; text-decoration: none; }
.launcher-open:hover { background: var(--accent-soft); color: var(--accent); }
.launcher-open .ui-icon { font-size: 42px; color: var(--accent); }
.launcher-open strong { font-size: 19px; }
.launcher-open small, .launcher-auth, .launcher-qr p { color: var(--muted); }
.launcher-actions { display: flex; border-top: 1px solid var(--line); }
.launcher-actions .btn { flex: 1; justify-content: center; border-radius: 0; }
.launcher-status { min-height: 180px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; color: var(--muted); }
.launcher-qr { display: grid; justify-items: center; gap: 10px; padding: 18px; border-top: 1px solid var(--line); text-align: center; }
.launcher-qr svg { width: min(230px, 70vw); height: auto; }
.launcher-qr code { max-width: 100%; overflow-wrap: anywhere; color: var(--muted); font-size: 11px; }
.launcher-auth { margin-top: 20px; font-size: 13px; }
@media (max-width: 640px) {
  .launcher { padding: 20px 14px; }
  .launcher-head { flex-direction: column; }
  .launcher-grid { grid-template-columns: 1fr; }
}
</style>
