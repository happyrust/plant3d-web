import { toRefnoKey } from '@/utils/refnoKey';

export const CIVIL_TRANSLUCENT_NOUNS = [
  'PANE',
  'FLOOR',
  'CFLOOR',
  'SLAB',
  'WALL',
  'STWALL',
  'GWALL',
  'CWALL',
  'SWALL',
  'SCREED',
  'CEILING',
  'ROOF',
] as const;

export const CIVIL_TRANSLUCENT_NOUN_SET: ReadonlySet<string> = new Set(CIVIL_TRANSLUCENT_NOUNS);

export type CivilTranslucentRole = 'global' | 'selected';

export type CivilTranslucencyConfig = Readonly<{
  globalEnabled: boolean;
  selectedEnabled: boolean;
  opacity: number;
}>;

export const MIN_CIVIL_TRANSLUCENT_OPACITY_PERCENT = 5;
export const MAX_CIVIL_TRANSLUCENT_OPACITY_PERCENT = 70;
export const DEFAULT_CIVIL_TRANSLUCENT_OPACITY_PERCENT = 22;

export const DEFAULT_CIVIL_TRANSLUCENCY_CONFIG: CivilTranslucencyConfig = Object.freeze({
  globalEnabled: false,
  selectedEnabled: true,
  opacity: DEFAULT_CIVIL_TRANSLUCENT_OPACITY_PERCENT / 100,
});

export const CIVIL_TRANSLUCENCY_STORAGE_KEYS = Object.freeze({
  globalEnabled: 'dtx_civil_global_translucent',
  selectedEnabled: 'dtx_civil_selected_translucent',
  opacity: 'dtx_civil_translucent_opacity',
});

function normalizeNoun(noun: string | null | undefined): string {
  return String(noun ?? '').trim().toUpperCase();
}

export function isCivilTranslucentNoun(noun: string | null | undefined): boolean {
  const normalized = normalizeNoun(noun);
  return normalized.length > 0 && CIVIL_TRANSLUCENT_NOUN_SET.has(normalized);
}

export function isCivilTranslucentElement(meta: {
  noun?: string | null;
  ownerNoun?: string | null;
}): boolean {
  return isCivilTranslucentNoun(meta.noun) || isCivilTranslucentNoun(meta.ownerNoun);
}

export function clampCivilTranslucentOpacityPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CIVIL_TRANSLUCENT_OPACITY_PERCENT;
  return Math.max(
    MIN_CIVIL_TRANSLUCENT_OPACITY_PERCENT,
    Math.min(MAX_CIVIL_TRANSLUCENT_OPACITY_PERCENT, Math.round(value)),
  );
}

export function clampCivilTranslucentOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.opacity;
  const min = MIN_CIVIL_TRANSLUCENT_OPACITY_PERCENT / 100;
  const max = MAX_CIVIL_TRANSLUCENT_OPACITY_PERCENT / 100;
  return Math.max(min, Math.min(max, value));
}

function parseBoolSetting(raw: string | null | undefined): boolean | null {
  if (raw === null || raw === undefined) return null;
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === '1' || normalized === 'true') return true;
  if (normalized === '0' || normalized === 'false') return false;
  return null;
}

function parseOpacitySetting(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const ratio = parsed > 1 ? parsed / 100 : parsed;
  return clampCivilTranslucentOpacity(ratio);
}

function readSetting(
  key: string,
  query?: Pick<URLSearchParams, 'get'> | null,
  storage?: Pick<Storage, 'getItem'> | null,
): string | null {
  try {
    const qVal = query?.get(key);
    if (qVal !== null && qVal !== undefined && String(qVal).trim() !== '') {
      return qVal;
    }
  } catch {
    // ignore query access errors
  }
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function parseCivilTranslucencyConfig(params: {
  query?: Pick<URLSearchParams, 'get'> | null;
  storage?: Pick<Storage, 'getItem'> | null;
}): CivilTranslucencyConfig {
  const globalRaw = readSetting(CIVIL_TRANSLUCENCY_STORAGE_KEYS.globalEnabled, params.query, params.storage);
  const selectedRaw = readSetting(CIVIL_TRANSLUCENCY_STORAGE_KEYS.selectedEnabled, params.query, params.storage);
  const opacityRaw = readSetting(CIVIL_TRANSLUCENCY_STORAGE_KEYS.opacity, params.query, params.storage);

  return {
    globalEnabled: parseBoolSetting(globalRaw) ?? DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.globalEnabled,
    selectedEnabled: parseBoolSetting(selectedRaw) ?? DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.selectedEnabled,
    opacity: parseOpacitySetting(opacityRaw) ?? DEFAULT_CIVIL_TRANSLUCENCY_CONFIG.opacity,
  };
}

export type ResolveCivilTranslucentRolesInput = Readonly<{
  config: CivilTranslucencyConfig;
  loadedCivilRefnos: Iterable<string>;
  selectedRefnos: Iterable<string>;
  isCivilRefno: (refno: string) => boolean;
}>;

export function resolveCivilTranslucentRoles(
  input: ResolveCivilTranslucentRolesInput,
): Map<string, CivilTranslucentRole> {
  const roles = new Map<string, CivilTranslucentRole>();

  if (input.config.globalEnabled) {
    for (const raw of input.loadedCivilRefnos) {
      const refno = toRefnoKey(raw);
      if (refno) roles.set(refno, 'global');
    }
  }

  if (input.config.selectedEnabled) {
    for (const raw of input.selectedRefnos) {
      const refno = toRefnoKey(raw);
      if (!refno) continue;
      if (input.isCivilRefno(refno)) {
        roles.set(refno, 'selected');
      }
    }
  }

  return roles;
}

export type EffectiveDtxOpacityInput = Readonly<{
  baseOpacity: number;
  civilTranslucentActive: boolean;
  hasAnyExplicitXray: boolean;
  explicitXrayed: boolean;
  explicitXrayDimOpacity: number;
  measurementXrayActive: boolean;
  measurementXrayKept: boolean;
  measurementXrayDimOpacity: number;
  focusTransparencyActive: boolean;
  focusKept: boolean;
  focusDimOpacity: number;
}>;

export function resolveEffectiveDtxOpacity(input: EffectiveDtxOpacityInput): number {
  if (input.civilTranslucentActive) return 0;
  if (input.hasAnyExplicitXray) {
    return input.explicitXrayed ? input.explicitXrayDimOpacity : input.baseOpacity;
  }
  if (input.measurementXrayActive) {
    return input.measurementXrayKept ? input.baseOpacity : input.measurementXrayDimOpacity;
  }
  if (input.focusTransparencyActive) {
    return input.focusKept ? input.baseOpacity : input.focusDimOpacity;
  }
  return input.baseOpacity;
}

export function resolvePickThroughCivilHit<T extends { objectId: string }>(params: {
  primaryHit: { objectId: string } | null;
  isCivilTranslucentObject: (objectId: string) => boolean;
  queryRayHits: () => readonly T[];
}): string | null {
  const { primaryHit } = params;
  if (!primaryHit) return null;
  if (!params.isCivilTranslucentObject(primaryHit.objectId)) {
    return primaryHit.objectId;
  }
  const rayHits = params.queryRayHits();
  for (const hit of rayHits) {
    if (!params.isCivilTranslucentObject(hit.objectId)) {
      return hit.objectId;
    }
  }
  return primaryHit.objectId;
}
