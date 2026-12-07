import { computed, effectScope, ref, watch, type Ref } from 'vue';

import type {
  DraftSheetDetail,
  DraftSheetListItem,
  DraftTheme,
} from '@/api/draftApi';
import type { DraftHitMeta } from '@/components/draft/draftViewport';

import {
  fetchDraftSheetDetail,
  fetchDraftSheets,
  formatDraftApiError,
} from '@/api/draftApi';
import { GenModelV1ApiError } from '@/api/genModelV1Api';
import { normalizeDraftRefno } from '@/components/draft/draftViewport';
import { ensurePanelAndActivate } from '@/composables/useDockApi';
import { setGlobalSelectedRefno, useSelectionStore } from '@/composables/useSelectionStore';
import { showModelByRefnosWithAck } from '@/composables/useViewerContext';
import { emitToast } from '@/ribbon/toastBus';

const project = ref('');
const mdb = ref('');
const sheets = ref<DraftSheetListItem[]>([]);
const totalSheets = ref(0);
const sheetsNotice = ref<string | null>(null);
const sheetsLoading = ref(false);
const sheetsError = ref<string | null>(null);

const searchQuery = ref('');
const ownerFilter = ref('');

const selectedSheetRefno = ref<string | null>(null);
const sheetDetail = ref<DraftSheetDetail | null>(null);
const detailLoading = ref(false);
const detailError = ref<string | null>(null);

const DRAFT_THEME_STORAGE_KEY = 'plant3d-web:draft-paper-theme';

function readStoredDraftTheme(): DraftTheme {
  if (typeof window === 'undefined') {
    return 'light';
  }
  try {
    const raw = window.localStorage.getItem(DRAFT_THEME_STORAGE_KEY);
    if (raw === 'cad_dark' || raw === 'light') {
      return raw;
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
  return 'light';
}

function writeStoredDraftTheme(nextTheme: DraftTheme): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(DRAFT_THEME_STORAGE_KEY, nextTheme);
  } catch {
    // ignore storage errors in restricted contexts
  }
}

const theme = ref<DraftTheme>(readStoredDraftTheme());
const checkEnabled = ref(true);
const layerVisibility = ref<Record<string, boolean>>({});
const selectedElement = ref<DraftHitMeta | null>(null);

let sheetsAbort: AbortController | null = null;
let detailAbort: AbortController | null = null;
let selectionSyncBound = false;

function ensureSelectionSync(globalSelectedRefno: Ref<string | null>): void {
  if (selectionSyncBound) {
    return;
  }
  selectionSyncBound = true;
  const scope = effectScope(true);
  scope.run(() => {
    watch(globalSelectedRefno, (next) => {
      if (!selectedElement.value) {
        return;
      }
      const normalized = normalizeDraftRefno(next).refno;
      if (normalized !== selectedElement.value.refno) {
        selectedElement.value = null;
      }
    });
  });
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  return err instanceof GenModelV1ApiError && err.code === 'cancelled';
}

export function useDraftStore() {
  const { selectedRefno: globalSelectedRefno } = useSelectionStore();
  ensureSelectionSync(globalSelectedRefno);

  const ownerOptions = computed(() => {
    const seen = new Set<string>();
    for (const s of sheets.value) {
      const owner = s.owner_name.trim();
      if (owner) {
        seen.add(owner);
      }
    }
    return [...seen];
  });

  const filteredSheets = computed(() => {
    const q = searchQuery.value.trim().toLowerCase();
    const owner = ownerFilter.value.trim().toLowerCase();
    return sheets.value.filter((s) => {
      if (owner && s.owner_name.toLowerCase() !== owner) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        s.name.toLowerCase().includes(q) ||
        s.owner_name.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.refno.toLowerCase().includes(q) ||
        s.refno_key.toLowerCase().includes(q)
      );
    });
  });

  async function loadSheetDetailInternal(
    refno: string,
    preserveLayerVisibility: boolean,
  ): Promise<void> {
    detailAbort?.abort();
    const controller = new AbortController();
    detailAbort = controller;
    detailLoading.value = true;
    detailError.value = null;

    try {
      const detail = await fetchDraftSheetDetail(refno, {
        theme: theme.value,
        check: checkEnabled.value,
        signal: controller.signal,
      });
      if (detailAbort !== controller) {
        return;
      }
      sheetDetail.value = detail;
      const nextVis: Record<string, boolean> = {};
      for (const layer of detail.layers) {
        nextVis[layer.id] = preserveLayerVisibility
          ? (layerVisibility.value[layer.id] ?? layer.visible)
          : layer.visible;
      }
      layerVisibility.value = nextVis;
    } catch (err) {
      if (isAbortError(err) || detailAbort !== controller) {
        return;
      }
      detailError.value = formatDraftApiError(err);
    } finally {
      if (detailAbort === controller) {
        detailLoading.value = false;
      }
    }
  }

  async function loadSheets(
    options: { refresh?: boolean; selectFirstIfEmpty?: boolean } = {},
  ): Promise<void> {
    sheetsAbort?.abort();
    const controller = new AbortController();
    sheetsAbort = controller;
    sheetsLoading.value = true;
    sheetsError.value = null;

    try {
      const res = await fetchDraftSheets({
        refresh: options.refresh,
        signal: controller.signal,
      });
      if (sheetsAbort !== controller) {
        return;
      }
      project.value = res.project;
      mdb.value = res.mdb;
      totalSheets.value = res.total;
      sheets.value = res.sheets;
      sheetsNotice.value = res.notice;

      const firstSheet = res.sheets[0];
      if (options.selectFirstIfEmpty && !selectedSheetRefno.value && firstSheet) {
        await selectSheet(firstSheet.refno);
      }
    } catch (err) {
      if (isAbortError(err) || sheetsAbort !== controller) {
        return;
      }
      sheetsError.value = formatDraftApiError(err);
    } finally {
      if (sheetsAbort === controller) {
        sheetsLoading.value = false;
      }
    }
  }

  async function selectSheet(refno: string): Promise<void> {
    const normalized = normalizeDraftRefno(refno);
    if (!normalized.refno) {
      return;
    }
    const isSame = selectedSheetRefno.value === normalized.refno;
    selectedSheetRefno.value = normalized.refno;
    if (!isSame) {
      selectedElement.value = null;
      sheetDetail.value = null;
      layerVisibility.value = {};
    }
    await loadSheetDetailInternal(normalized.refno, isSame);
  }

  function setTheme(nextTheme: DraftTheme): void {
    theme.value = nextTheme;
    writeStoredDraftTheme(nextTheme);
  }

  async function toggleCheckEnabled(): Promise<void> {
    checkEnabled.value = !checkEnabled.value;
    if (selectedSheetRefno.value) {
      await loadSheetDetailInternal(selectedSheetRefno.value, true);
    }
  }

  function toggleLayer(layerId: string): void {
    const current = layerVisibility.value[layerId] ?? true;
    layerVisibility.value = {
      ...layerVisibility.value,
      [layerId]: !current,
    };
  }

  function setAllLayersVisible(visible: boolean): void {
    if (!sheetDetail.value) {
      return;
    }
    const nextVis: Record<string, boolean> = {};
    for (const layer of sheetDetail.value.layers) {
      nextVis[layer.id] = visible;
    }
    layerVisibility.value = nextVis;
  }

  function selectElement(meta: DraftHitMeta | null): void {
    selectedElement.value = meta;
    if (meta?.refno) {
      setGlobalSelectedRefno(meta.refno);
    }
  }

  function openPropertiesForElement(rawRefno: string | null | undefined): void {
    const normalized = normalizeDraftRefno(rawRefno);
    if (!normalized.refno) {
      return;
    }
    setGlobalSelectedRefno(normalized.refno);
    ensurePanelAndActivate('properties');
  }

  async function jumpTo3D(rawRefno: string | null | undefined): Promise<void> {
    const normalized = normalizeDraftRefno(rawRefno);
    if (!normalized.refno) {
      return;
    }
    setGlobalSelectedRefno(normalized.refno);
    const ack = await showModelByRefnosWithAck({
      refnos: [normalized.refno],
      flyTo: true,
      highlight: true,
      ensureViewerReady: true,
    });
    if (ack.ok.length > 0) {
      emitToast({
        level: 'success',
        message: `已在三维视图定位构件 ${normalized.refno}`,
      });
      return;
    }
    emitToast({
      level: 'info',
      message: `已选中 ${normalized.refno}（该二维元素未映射到三维模型或三维视图未就绪）`,
    });
  }

  return {
    project,
    mdb,
    sheets,
    totalSheets,
    sheetsNotice,
    sheetsLoading,
    sheetsError,
    searchQuery,
    ownerFilter,
    ownerOptions,
    filteredSheets,
    selectedSheetRefno,
    sheetDetail,
    detailLoading,
    detailError,
    theme,
    checkEnabled,
    layerVisibility,
    selectedElement,
    globalSelectedRefno,
    loadSheets,
    selectSheet,
    setTheme,
    toggleCheckEnabled,
    toggleLayer,
    setAllLayersVisible,
    selectElement,
    openPropertiesForElement,
    jumpTo3D,
  };
}
