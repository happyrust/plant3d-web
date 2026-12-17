<script setup lang="ts">
import { computed } from 'vue';

import {
  ANNOTATION_STYLE_PRESETS,
  type AnnotationStylePreset,
  type AnnotationStyleConfig,
  type AnnotationLeaderStyleConfig,
  useAnnotationStyleStore,
} from '@/composables/useAnnotationStyleStore';

const { style, resetToDefaults, applyPreset, cloudDrawMode, setCloudDrawMode } = useAnnotationStyleStore();

const styleKinds: (keyof AnnotationStyleConfig)[] = ['text', 'cloud', 'rect', 'obb'];

const kindLabels: Record<keyof AnnotationStyleConfig, string> = {
  text: '文字批注',
  cloud: '云线批注',
  rect: '矩形批注',
  obb: '包围盒批注',
};

const presetOptions: { id: AnnotationStylePreset; label: string; description: string }[] = [
  { id: 'soft', label: '柔和', description: '细线，适合浏览' },
  { id: 'clear', label: '清晰', description: '常规线宽' },
  { id: 'bold', label: '醒目', description: '粗线，突出重点' },
];

const activePreset = computed(() => presetOptions.find(({ id }) => (
  styleKinds.every((kind) => {
    const current = style[kind];
    const preset = ANNOTATION_STYLE_PRESETS[id][kind];
    return current.color === preset.color && current.haloColor === preset.haloColor
      && current.lineWidth === preset.lineWidth && current.haloLineWidth === preset.haloLineWidth
      && current.opacity === preset.opacity && current.haloOpacity === preset.haloOpacity;
  })
))?.id);

function toHex(value: number): string {
  return `#${value.toString(16).padStart(6, '0')}`;
}

function updateHex(kind: keyof AnnotationStyleConfig, value: string) {
  const next = Number.parseInt(value.replace('#', ''), 16);
  if (Number.isFinite(next)) {
    style[kind].color = next;
  }
}

function lineStyle(line: AnnotationLeaderStyleConfig, halo = false) {
  return {
    height: `${halo ? line.haloLineWidth : line.lineWidth}px`,
    background: toHex(halo ? line.haloColor : line.color),
    opacity: halo ? line.haloOpacity : line.opacity,
  };
}
</script>

<template>
  <section class="annotation-style-panel measure-pane m-dock" data-testid="annotation-style-panel" aria-label="批注样式">
    <div class="m-heading">云线轮廓</div>
    <div class="m-section" data-testid="annotation-style-cloud-draw-mode">
      <label class="m-check">
        <input type="radio" name="cloud-draw-mode" :checked="cloudDrawMode === 'screen2d'"
          @change="setCloudDrawMode('screen2d')" />
        屏幕二维
        <span class="m-subtle">保持拖框大小</span>
      </label>
      <label class="m-check">
        <input type="radio" name="cloud-draw-mode" :checked="cloudDrawMode === 'bbox3d'"
          @change="setCloudDrawMode('bbox3d')" />
        三维包围盒
        <span class="m-subtle">随构件缩放</span>
      </label>
    </div>

    <div class="m-heading">
      引线预设
      <span class="m-subtle">应用到全部批注</span>
    </div>
    <div class="m-section">
      <button v-for="preset in presetOptions" :key="preset.id" type="button"
        :data-testid="`annotation-style-preset-${preset.id}`"
        :aria-pressed="activePreset === preset.id" :title="preset.description"
        @click="applyPreset(preset.id)">
        {{ preset.label }}
        <span class="line-sample" aria-hidden="true">
          <span :style="lineStyle(ANNOTATION_STYLE_PRESETS[preset.id].text, true)" />
          <span :style="lineStyle(ANNOTATION_STYLE_PRESETS[preset.id].text)" />
        </span>
      </button>
    </div>

    <details v-for="kind in styleKinds" :key="kind" class="m-fold" :open="kind === 'text'">
      <summary>
        <span class="line-sample" :data-testid="`annotation-style-preview-${kind}`" aria-hidden="true">
          <span :data-testid="`annotation-style-preview-halo-${kind}`" :style="lineStyle(style[kind], true)" />
          <span :data-testid="`annotation-style-preview-line-${kind}`" :style="lineStyle(style[kind])" />
        </span>
        {{ kindLabels[kind] }}
      </summary>
      <div class="m-section">
        <label class="m-field">
          <span>主线宽度 (px)</span>
          <input v-model.number="style[kind].lineWidth" type="number" min="1" max="20" step="0.25" />
        </label>
        <label class="m-field">
          <span>主线颜色</span>
          <input :value="toHex(style[kind].color)" type="color"
            @input="updateHex(kind, ($event.target as HTMLInputElement).value)" />
        </label>
        <label class="m-field">
          <span>描边宽度 (px)</span>
          <input v-model.number="style[kind].haloLineWidth" type="number" min="1" max="30" step="0.25" />
        </label>
        <label class="m-field">
          <span>描边不透明度</span>
          <input v-model.number="style[kind].haloOpacity" type="number" min="0" max="1" step="0.05" />
        </label>
      </div>
    </details>
    <div class="m-section">
      <button type="button" :disabled="activePreset === 'clear'" @click="resetToDefaults()">恢复默认引线</button>
    </div>
  </section>
</template>

<style scoped>
.line-sample {
  display: grid;
  align-items: center;
  height: 20px;
  min-width: 0;
  flex: 1;
  margin-left: 12px;
}
.line-sample > span { grid-area: 1 / 1; border-radius: 2px; }
summary .line-sample { float: right; width: 40%; margin: 0; }
@container measure (min-width: 220px) {
  .m-field { grid-template-columns: minmax(95px, 1fr) minmax(0, 1fr); }
}
</style>
