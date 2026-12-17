<script setup lang="ts">
import { computed } from 'vue';

import {
  RENDER_LOOK_EFFECT_TOGGLES,
  useRenderLookStore,
  type RenderLookEffectToggle,
  type RenderLookMode,
} from '@/composables/useRenderLookStore';
import { SGL_LOOK_PRESETS, type SglLookPresetId } from '@/viewer/e3dLook/sglLookPresets';

const store = useRenderLookStore();

const modeOptions: { id: RenderLookMode; label: string; description: string }[] = [
  { id: 'pbr', label: '标准', description: '按专业配色，选中时高亮描边。' },
  { id: 'sgl', label: 'E3D 外观', description: '按 E3D 预设显示，可调整边线和阴影。' },
];

const presetOptions = computed(() => Object.values(SGL_LOOK_PRESETS));

const isSgl = computed(() => store.enabled.value);

function onModeChange(mode: RenderLookMode): void {
  if (store.mode.value === mode) return;
  store.setMode(mode);
}

function onPresetChange(id: SglLookPresetId): void {
  if (store.preset.value === id) return;
  store.setPreset(id);
}

function presetEffectDefault(key: RenderLookEffectToggle['key']): boolean {
  const p = store.currentPreset.value;
  return key === 'aa' ? p.antiAlias : p[key];
}

function isEffectModified(key: RenderLookEffectToggle['key']): boolean {
  return store.getEffect(key) !== presetEffectDefault(key);
}

const urlHint = computed(() => {
  if (!isSgl.value) return '?dtx_look=pbr';
  const preset = store.preset.value === 'e3d31-factory' ? 'factory' : 'machine';
  const parts = ['?dtx_look=sgl', `dtx_look_preset=${preset}`];
  const p = store.currentPreset.value;
  if (store.hlr.value !== p.hlr) parts.push(`dtx_look_hlr=${store.hlr.value ? 1 : 0}`);
  if (store.ao.value !== p.ao) parts.push(`dtx_look_ao=${store.ao.value ? 1 : 0}`);
  if (store.gradient.value !== p.gradient) parts.push(`dtx_look_gradient=${store.gradient.value ? 1 : 0}`);
  if (store.aa.value !== p.antiAlias) parts.push(`dtx_look_aa=${store.aa.value ? 1 : 0}`);
  return parts.join('&');
});
</script>

<template>
  <section class="render-mode-settings-panel measure-pane m-dock" data-testid="render-mode-settings-panel" aria-label="渲染模式">
    <div class="m-heading">渲染模式<span class="m-subtle">自动保存</span></div>
    <div class="m-section">
      <div class="m-switch" role="group" aria-label="模型外观">
        <button v-for="opt in modeOptions" :key="opt.id" type="button"
          :aria-pressed="store.mode.value === opt.id"
          :data-testid="`render-mode-option-${opt.id}`"
          :title="opt.description" @click="onModeChange(opt.id)">
          {{ opt.label }}
        </button>
      </div>
      <p class="m-help">版本分屏时不生效。</p>
    </div>

    <div class="m-heading">E3D 预设</div>
    <div class="m-section">
      <label v-for="preset in presetOptions" :key="preset.id" class="m-check">
        <input type="radio" name="render-look-preset"
          :data-testid="`render-mode-preset-${preset.id}`"
          :checked="store.preset.value === preset.id" :disabled="!isSgl"
          @change="onPresetChange(preset.id)" />
        {{ preset.label }}
        <span class="m-subtle">{{ preset.description }}</span>
      </label>
      <p class="m-help">{{ isSgl ? '切换预设将重置下方效果。' : '选择“E3D 外观”后可调整预设和效果。' }}</p>
    </div>

    <div class="m-heading">显示效果</div>
    <div class="m-section">
      <label v-for="toggle in RENDER_LOOK_EFFECT_TOGGLES" :key="toggle.key" class="m-check" :title="toggle.description">
        <input type="checkbox" :data-testid="`render-mode-effect-${toggle.key}`"
          :checked="store.getEffect(toggle.key)" :disabled="!isSgl"
          @change="store.setEffect(toggle.key, ($event.target as HTMLInputElement).checked)" />
        {{ toggle.label }}
        <span v-if="isEffectModified(toggle.key)" class="m-subtle">已改</span>
      </label>
      <button type="button" data-testid="render-mode-reset-preset"
        :disabled="!isSgl || !store.isModifiedFromPreset.value" @click="store.resetToPresetDefaults()">
        恢复预设
      </button>
    </div>
    <details class="m-fold">
      <summary>链接参数</summary>
      <div class="m-section"><code data-testid="render-mode-url-hint">{{ urlHint }}</code></div>
    </details>
  </section>
</template>

<style scoped>
.m-check:has(input:disabled) { color: var(--m-muted); cursor: default; }
.m-check input:disabled { cursor: default; }
</style>
