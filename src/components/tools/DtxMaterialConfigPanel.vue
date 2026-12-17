<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';

import { applyMaterialConfigToLoadedDtx, getDtxNounCounts } from '@/composables/useDbnoInstancesDtxLoader';
import { useDisplayThemeStore } from '@/composables/useDisplayThemeStore';
import { useViewerContext } from '@/composables/useViewerContext';
import { nounLabel } from '@/utils/propertyDisplay';
import {
  buildExportConfig,
  loadModelDisplayConfig,
  normalizeColorString,
  saveLocalMaterialConfig,
  type MaterialConfigEntry,
  type ModelDisplayConfig,
  type ThemeConfig,
} from '@/utils/three/dtx/materialConfig';

const ctx = useViewerContext();

type PanelTab = 'materials' | 'themes'
const activeTab = ref<PanelTab>('materials');

const baseConfig = ref<ModelDisplayConfig | null>(null);
const defaultMaterial = ref<MaterialConfigEntry>({});
const materialConfigs = ref<Record<string, MaterialConfigEntry>>({});
const instanceConfigs = ref<Record<string, MaterialConfigEntry>>({});
const themeConfigs = ref<Record<string, ThemeConfig>>({});

const selectedNoun = ref('');
const currentMaterial = ref<MaterialConfigEntry>({});
const statusMessage = ref('');
const filterText = ref('');
const newNoun = ref('');

// --- Theme editing state ---
const selectedThemeKey = ref('');
const selectedOwnerKey = ref('');
const currentThemeMaterial = ref<MaterialConfigEntry>({});
const newOwnerKey = ref('');

const themeKeys = computed(() => Object.keys(themeConfigs.value).sort());

const ownerKeys = computed(() => {
  const tc = themeConfigs.value[selectedThemeKey.value];
  if (!tc?.ownerOverrides) return [];
  return Object.keys(tc.ownerOverrides).sort();
});

const nounCounts = computed(() => {
  const viewer = ctx.viewerRef.value as any;
  const dbno = viewer?.__dtxLastLoadedDbno;
  if (!dbno) return new Map<string, number>();
  return new Map(getDtxNounCounts(dbno).map((item) => [item.noun, item.count]));
});

function materialName(noun: string): string {
  return materialConfigs.value[noun]?.name?.trim() || nounLabel(noun);
}

function materialTitle(noun: string): string {
  const name = materialName(noun);
  return name === noun ? noun : `${name}（${noun}）`;
}

const nounList = computed(() => {
  const items = Object.keys(materialConfigs.value || {}).sort();
  const filter = filterText.value.trim().toUpperCase();
  if (!filter) return items;
  return items.filter((noun) => noun.includes(filter) || materialName(noun).toUpperCase().includes(filter));
});

function setStatus(message: string) {
  statusMessage.value = message;
  if (!message) return;
  setTimeout(() => {
    if (statusMessage.value === message) {
      statusMessage.value = '';
    }
  }, 3000);
}

function buildWorkingConfig(): ModelDisplayConfig {
  return {
    ...(baseConfig.value || {}),
    defaultMaterial: { ...defaultMaterial.value },
    materialConfigs: { ...materialConfigs.value },
    instanceConfigs: { ...instanceConfigs.value },
    themes: { ...themeConfigs.value },
  };
}

// --- Material editing ---

function syncCurrentFromSelection(noun: string) {
  const base = defaultMaterial.value || {};
  const entry = materialConfigs.value[noun] || {};
  currentMaterial.value = {
    color: normalizeColorString(entry.color ?? base.color),
    metalness: typeof entry.metalness === 'number' ? entry.metalness : base.metalness ?? 0.1,
    roughness: typeof entry.roughness === 'number' ? entry.roughness : base.roughness ?? 0.5,
  };
}

function commitCurrent() {
  const noun = selectedNoun.value;
  if (!noun) return;
  const color = normalizeColorString(currentMaterial.value.color);
  materialConfigs.value[noun] = {
    ...materialConfigs.value[noun],
    color,
    metalness: typeof currentMaterial.value.metalness === 'number' ? currentMaterial.value.metalness : undefined,
    roughness: typeof currentMaterial.value.roughness === 'number' ? currentMaterial.value.roughness : undefined,
  };
}

function addNoun() {
  const noun = newNoun.value.trim().toUpperCase();
  if (!noun) return;
  if (!materialConfigs.value[noun]) {
    materialConfigs.value[noun] = {
      color: normalizeColorString(defaultMaterial.value.color),
      metalness: defaultMaterial.value.metalness ?? 0.1,
      roughness: defaultMaterial.value.roughness ?? 0.5,
    };
  }
  selectedNoun.value = noun;
  newNoun.value = '';
  syncCurrentFromSelection(noun);
}

// --- Theme editing ---

function syncThemeOverrideFromSelection() {
  const tc = themeConfigs.value[selectedThemeKey.value];
  const entry = tc?.ownerOverrides?.[selectedOwnerKey.value];
  if (entry) {
    currentThemeMaterial.value = {
      color: normalizeColorString(entry.color ?? '#4CAF50'),
      metalness: typeof entry.metalness === 'number' ? entry.metalness : 0.25,
      roughness: typeof entry.roughness === 'number' ? entry.roughness : 0.35,
      opacity: typeof entry.opacity === 'number' ? entry.opacity : 1,
    };
  } else {
    currentThemeMaterial.value = { color: '#4CAF50', metalness: 0.25, roughness: 0.35, opacity: 1 };
  }
}

function commitThemeOverride() {
  const theme = selectedThemeKey.value;
  const owner = selectedOwnerKey.value;
  if (!theme || !owner) return;
  if (!themeConfigs.value[theme]) {
    themeConfigs.value[theme] = { name: theme, ownerOverrides: {} };
  }
  if (!themeConfigs.value[theme].ownerOverrides) {
    themeConfigs.value[theme].ownerOverrides = {};
  }
  const color = normalizeColorString(currentThemeMaterial.value.color);
  themeConfigs.value[theme].ownerOverrides![owner] = {
    ...themeConfigs.value[theme].ownerOverrides![owner],
    color,
    metalness: typeof currentThemeMaterial.value.metalness === 'number' ? currentThemeMaterial.value.metalness : undefined,
    roughness: typeof currentThemeMaterial.value.roughness === 'number' ? currentThemeMaterial.value.roughness : undefined,
    opacity: typeof currentThemeMaterial.value.opacity === 'number' ? currentThemeMaterial.value.opacity : undefined,
  };
}

function addOwnerOverride() {
  const owner = newOwnerKey.value.trim().toUpperCase();
  if (!owner) return;
  const theme = selectedThemeKey.value;
  if (!theme) return;
  if (!themeConfigs.value[theme]) {
    themeConfigs.value[theme] = { name: theme, ownerOverrides: {} };
  }
  if (!themeConfigs.value[theme].ownerOverrides) {
    themeConfigs.value[theme].ownerOverrides = {};
  }
  if (!themeConfigs.value[theme].ownerOverrides![owner]) {
    themeConfigs.value[theme].ownerOverrides![owner] = {
      color: '#4CAF50',
      metalness: 0.25,
      roughness: 0.35,
      opacity: 1,
    };
  }
  selectedOwnerKey.value = owner;
  newOwnerKey.value = '';
  syncThemeOverrideFromSelection();
}

function removeOwnerOverride() {
  const theme = selectedThemeKey.value;
  const owner = selectedOwnerKey.value;
  if (!theme || !owner) return;
  const overrides = themeConfigs.value[theme]?.ownerOverrides;
  if (overrides && overrides[owner]) {
    delete overrides[owner];
    selectedOwnerKey.value = '';
    currentThemeMaterial.value = {};
  }
}

// --- Actions ---

function doCommitAll() {
  if (activeTab.value === 'materials') {
    commitCurrent();
  } else {
    commitThemeOverride();
  }
}

async function applyToScene() {
  doCommitAll();
  const viewer = ctx.viewerRef.value as any;
  const dbno = viewer?.__dtxLastLoadedDbno;
  const dtxLayer = viewer?.__dtxLayer;
  if (!dbno || !dtxLayer) {
    saveLocalMaterialConfig({ nounConfigs: materialConfigs.value, instanceConfigs: instanceConfigs.value, themes: themeConfigs.value });
    setStatus('已保存，当前没有可应用的模型');
    return;
  }
  const config = buildWorkingConfig();
  saveLocalMaterialConfig({ nounConfigs: materialConfigs.value, instanceConfigs: instanceConfigs.value, themes: themeConfigs.value });
  const { currentTheme } = useDisplayThemeStore();
  const result = applyMaterialConfigToLoadedDtx(dtxLayer, dbno, config, currentTheme.value);
  viewer?.scene?.reapplyTransparencyState?.({ objectIds: result.updatedObjectIds });
  setStatus(`已更新 ${result.updatedObjects} 个构件`);
}

function saveLocal() {
  doCommitAll();
  saveLocalMaterialConfig({ nounConfigs: materialConfigs.value, instanceConfigs: instanceConfigs.value, themes: themeConfigs.value });
  setStatus('已保存到本机');
}

async function exportConfig() {
  doCommitAll();
  const exp = buildExportConfig(buildWorkingConfig());
  const json = JSON.stringify(exp, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'model-display.config.json';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  setStatus('已导出配色文件');
}

const editingMaterial = computed(() => activeTab.value === 'materials' ? currentMaterial.value : currentThemeMaterial.value);
const materialFields = [
  { key: 'metalness', label: '金属度' },
  { key: 'roughness', label: '粗糙度' },
  { key: 'opacity', label: '不透明度' },
] as const;
const visibleFields = computed(() => materialFields.filter(field => activeTab.value === 'themes' || field.key !== 'opacity'));

onMounted(async () => {
  const config = await loadModelDisplayConfig();
  baseConfig.value = config;
  defaultMaterial.value = config.defaultMaterial || {};
  materialConfigs.value = { ...(config.materialConfigs || {}) };
  instanceConfigs.value = { ...(config.instanceConfigs || {}) };
  themeConfigs.value = JSON.parse(JSON.stringify(config.themes || {}));
  const first = Object.keys(materialConfigs.value)[0];
  if (first) {
    selectedNoun.value = first;
    syncCurrentFromSelection(first);
  }
  const firstTheme = Object.keys(themeConfigs.value)[0];
  if (firstTheme) {
    selectedThemeKey.value = firstTheme;
    const firstOwner = Object.keys(themeConfigs.value[firstTheme]?.ownerOverrides || {})[0];
    if (firstOwner) {
      selectedOwnerKey.value = firstOwner;
      syncThemeOverrideFromSelection();
    }
  }
});

watch(selectedNoun, (value) => {
  if (!value) return;
  syncCurrentFromSelection(value);
});

watch(selectedThemeKey, () => {
  const first = ownerKeys.value[0] || '';
  selectedOwnerKey.value = first;
  if (first) syncThemeOverrideFromSelection();
});

watch(selectedOwnerKey, () => {
  if (selectedOwnerKey.value) syncThemeOverrideFromSelection();
});
</script>

<template>
  <section class="measure-pane m-dock" data-testid="material-panel" aria-label="颜色配置">
    <div class="m-switch m-section" role="group" aria-label="配色方式">
      <button type="button" :aria-pressed="activeTab === 'materials'" @click="activeTab = 'materials'">构件材质</button>
      <button type="button" :aria-pressed="activeTab === 'themes'" @click="activeTab = 'themes'">主题配色</button>
    </div>
    <div class="material-layout">
      <div class="material-selection">
        <template v-if="activeTab === 'materials'">
          <div class="m-heading">构件类型</div>
          <div class="m-section">
            <input v-model="filterText" type="search" aria-label="筛选构件类型" placeholder="输入名称或代码" />
            <div class="type-list m-scroll" role="group" aria-label="构件类型">
              <button v-for="noun in nounList" :key="noun" type="button"
                :title="materialTitle(noun)" :aria-pressed="selectedNoun === noun" @click="selectedNoun = noun">
                <span>{{ materialName(noun) }}</span>
                <span v-if="nounCounts.has(noun)" class="m-subtle">{{ nounCounts.get(noun) }}</span>
              </button>
              <span v-if="!nounList.length" class="m-help">未找到匹配类型</span>
            </div>
            <form class="m-input" @submit.prevent="addNoun">
              <input v-model="newNoun" aria-label="新构件类型" placeholder="输入类型代码" />
              <button type="submit" :disabled="!newNoun.trim()">添加</button>
            </form>
          </div>
        </template>
        <template v-else>
          <div class="m-heading">主题</div>
          <div class="m-section">
            <select v-if="themeKeys.length" v-model="selectedThemeKey" aria-label="选择主题">
              <option v-for="key in themeKeys" :key="key" :value="key">{{ themeConfigs[key]?.name || key }}</option>
            </select>
            <span v-else class="m-help">暂无主题</span>
          </div>
          <template v-if="selectedThemeKey">
            <div class="m-heading">上级构件类型</div>
            <div class="m-section">
              <div v-if="ownerKeys.length" class="type-list m-scroll" role="group" aria-label="上级构件类型">
                <button v-for="owner in ownerKeys" :key="owner" type="button"
                  :title="materialTitle(owner)" :aria-pressed="selectedOwnerKey === owner" @click="selectedOwnerKey = owner">
                  <span class="color-sample" aria-hidden="true"
                    :style="{ backgroundColor: normalizeColorString(themeConfigs[selectedThemeKey]?.ownerOverrides?.[owner]?.color) }" />
                  {{ materialName(owner) }}
                </button>
              </div>
              <form class="m-input" @submit.prevent="addOwnerOverride">
                <input v-model="newOwnerKey" aria-label="上级构件类型代码" placeholder="输入类型代码，如 BRAN" />
                <button type="submit" :disabled="!newOwnerKey.trim()">添加</button>
              </form>
            </div>
          </template>
        </template>
      </div>
      <div class="material-editor">
        <div class="m-heading">
          <span>材质参数</span>
          <span class="m-subtle">{{ materialTitle(activeTab === 'materials' ? selectedNoun : selectedOwnerKey) }}</span>
        </div>
        <div v-if="activeTab === 'materials' ? selectedNoun : selectedOwnerKey" class="m-section">
          <div class="m-field">
            <span>颜色</span>
            <div class="m-input">
              <input v-model="editingMaterial.color" type="color" aria-label="选择颜色" />
              <input v-model="editingMaterial.color" type="text" aria-label="颜色值" spellcheck="false" />
            </div>
          </div>
          <div v-for="field in visibleFields" :key="field.key" class="m-field">
            <span>{{ field.label }}</span>
            <div class="m-input">
              <input v-model.number="editingMaterial[field.key]" type="range" min="0" max="1" step="0.01"
                :aria-label="field.label + '滑块'" />
              <input v-model.number="editingMaterial[field.key]" type="number" min="0" max="1" step="0.01"
                :aria-label="field.label" />
            </div>
          </div>
          <div v-if="activeTab === 'themes'" class="m-row m-between">
            <span class="m-help">用于 {{ selectedOwnerKey }} 下的构件</span>
            <button type="button" class="m-link" @click="removeOwnerOverride">移除配色</button>
          </div>
        </div>
        <p v-else class="m-section m-help">
          {{ activeTab === 'materials' ? '请选择构件类型。' : '请选择或添加上级构件类型。' }}
        </p>
        <div class="m-section">
          <div class="m-actions">
            <button type="button" title="保存到本机" @click="saveLocal">保存</button>
            <button type="button" class="m-primary" title="保存并应用到当前模型" @click="applyToScene">应用</button>
            <button type="button" title="导出配色文件" @click="exportConfig">导出</button>
          </div>
          <span v-if="statusMessage" role="status" class="m-help">{{ statusMessage }}</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.material-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}
.material-selection, .material-editor { min-width: 0; }
.type-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(74px, 100%), 1fr));
  gap: 3px;
  max-height: clamp(88px, 26vh, 290px);
}
.type-list button { display: flex; flex-wrap: wrap; padding-inline: 3px; }
.type-list button span { min-width: 0; }
.type-list .m-help { grid-column: 1 / -1; }
.color-sample { width: 12px; height: 12px; border: 1px solid var(--m-line); }
.material-editor input[type="color"] { flex: 0 0 36px; height: 28px; padding: 1px; cursor: pointer; }
.material-editor input[type="number"] { flex: 0 0 66px; }
.material-editor input[type="range"] { width: 0; min-width: 0; }
@container measure (min-width: 470px) {
  .material-layout { grid-template-columns: minmax(188px, 40%) minmax(0, 1fr); }
  .material-selection { border-right: 1px solid var(--m-line); }
  .type-list { max-height: max(120px, 65vh); }
}
</style>
