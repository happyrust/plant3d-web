import { describe, expect, it, vi } from 'vitest';

import {
  CIVIL_TRANSLUCENCY_STORAGE_KEYS,
  CIVIL_TRANSLUCENT_NOUNS,
  clampCivilTranslucentOpacity,
  clampCivilTranslucentOpacityPercent,
  DEFAULT_CIVIL_TRANSLUCENCY_CONFIG,
  isCivilTranslucentElement,
  isCivilTranslucentNoun,
  parseCivilTranslucencyConfig,
  resolveCivilTranslucentRoles,
  resolveEffectiveDtxOpacity,
  resolvePickThroughCivilHit,
} from './civilTranslucency';

describe('civilTranslucency', () => {
  it('recognizes all civil nouns case-insensitively and rejects non-civil nouns', () => {
    for (const noun of CIVIL_TRANSLUCENT_NOUNS) {
      expect(isCivilTranslucentNoun(noun)).toBe(true);
      expect(isCivilTranslucentNoun(` ${noun.toLowerCase()} `)).toBe(true);
    }
    expect(isCivilTranslucentNoun('BRAN')).toBe(false);
    expect(isCivilTranslucentNoun('VALV')).toBe(false);
    expect(isCivilTranslucentNoun('EQUI')).toBe(false);
    expect(isCivilTranslucentNoun('SCTN')).toBe(false);
    expect(isCivilTranslucentNoun('TUBI')).toBe(false);
    expect(isCivilTranslucentNoun('')).toBe(false);
    expect(isCivilTranslucentNoun(null)).toBe(false);
  });

  it('treats primitives owned by a civil noun as civil elements', () => {
    expect(isCivilTranslucentElement({ noun: 'BOX', ownerNoun: 'WALL' })).toBe(true);
    expect(isCivilTranslucentElement({ noun: 'EXTR', ownerNoun: 'floor' })).toBe(true);
    expect(isCivilTranslucentElement({ noun: 'BOX', ownerNoun: 'EQUI' })).toBe(false);
    expect(isCivilTranslucentElement({ noun: 'PANE', ownerNoun: 'FRMW' })).toBe(true);
  });

  it('clamps opacity percent and ratio cleanly', () => {
    expect(clampCivilTranslucentOpacityPercent(Number.NaN)).toBe(22);
    expect(clampCivilTranslucentOpacityPercent(1)).toBe(5);
    expect(clampCivilTranslucentOpacityPercent(95)).toBe(70);
    expect(clampCivilTranslucentOpacityPercent(34.6)).toBe(35);

    expect(clampCivilTranslucentOpacity(Number.NaN)).toBe(0.22);
    expect(clampCivilTranslucentOpacity(0.01)).toBe(0.05);
    expect(clampCivilTranslucentOpacity(0.95)).toBe(0.7);
    expect(clampCivilTranslucentOpacity(0.42)).toBe(0.42);
  });

  it('parses config with query > storage > default precedence', () => {
    expect(parseCivilTranslucencyConfig({})).toEqual(DEFAULT_CIVIL_TRANSLUCENCY_CONFIG);

    const storage = new Map<string, string>([
      [CIVIL_TRANSLUCENCY_STORAGE_KEYS.globalEnabled, '1'],
      [CIVIL_TRANSLUCENCY_STORAGE_KEYS.selectedEnabled, '0'],
      [CIVIL_TRANSLUCENCY_STORAGE_KEYS.opacity, '40'],
    ]);
    const storageApi = { getItem: (k: string) => storage.get(k) ?? null };

    expect(parseCivilTranslucencyConfig({ storage: storageApi })).toEqual({
      globalEnabled: true,
      selectedEnabled: false,
      opacity: 0.4,
    });

    const query = new URLSearchParams({
      [CIVIL_TRANSLUCENCY_STORAGE_KEYS.globalEnabled]: 'false',
      [CIVIL_TRANSLUCENCY_STORAGE_KEYS.selectedEnabled]: 'true',
      [CIVIL_TRANSLUCENCY_STORAGE_KEYS.opacity]: '0.55',
    });

    expect(parseCivilTranslucencyConfig({ query, storage: storageApi })).toEqual({
      globalEnabled: false,
      selectedEnabled: true,
      opacity: 0.55,
    });
  });

  it('resolves global and selected roles with selected overriding global', () => {
    const civilSet = new Set(['100_1', '100_2', '100_3']);
    const isCivilRefno = (r: string) => civilSet.has(r);

    expect(
      resolveCivilTranslucentRoles({
        config: { globalEnabled: false, selectedEnabled: false, opacity: 0.22 },
        loadedCivilRefnos: ['100_1', '100_2'],
        selectedRefnos: ['100/1', '100_9'],
        isCivilRefno,
      }),
    ).toEqual(new Map());

    expect(
      resolveCivilTranslucentRoles({
        config: { globalEnabled: false, selectedEnabled: true, opacity: 0.22 },
        loadedCivilRefnos: ['100_1', '100_2'],
        selectedRefnos: ['100/1', '100_9'],
        isCivilRefno,
      }),
    ).toEqual(new Map([['100_1', 'selected']]));

    expect(
      resolveCivilTranslucentRoles({
        config: { globalEnabled: true, selectedEnabled: false, opacity: 0.22 },
        loadedCivilRefnos: ['100_1', '100_2'],
        selectedRefnos: ['100/1'],
        isCivilRefno,
      }),
    ).toEqual(
      new Map([
        ['100_1', 'global'],
        ['100_2', 'global'],
      ]),
    );

    expect(
      resolveCivilTranslucentRoles({
        config: { globalEnabled: true, selectedEnabled: true, opacity: 0.22 },
        loadedCivilRefnos: ['100_1', '100_2'],
        selectedRefnos: ['100/2', '100_9'],
        isCivilRefno,
      }),
    ).toEqual(
      new Map([
        ['100_1', 'global'],
        ['100_2', 'selected'],
      ]),
    );
  });

  it('resolves effective DTX opacity according to layering priority', () => {
    const base = {
      baseOpacity: 0.45,
      civilTranslucentActive: false,
      hasAnyExplicitXray: false,
      explicitXrayed: false,
      explicitXrayDimOpacity: 0.2,
      measurementXrayActive: false,
      measurementXrayKept: false,
      measurementXrayDimOpacity: 0.2,
      focusTransparencyActive: false,
      focusKept: false,
      focusDimOpacity: 0.25,
    };

    expect(resolveEffectiveDtxOpacity({ ...base, civilTranslucentActive: true, hasAnyExplicitXray: true, focusTransparencyActive: true })).toBe(0);
    expect(resolveEffectiveDtxOpacity({ ...base, hasAnyExplicitXray: true, explicitXrayed: true, focusTransparencyActive: true })).toBe(0.2);
    expect(resolveEffectiveDtxOpacity({ ...base, hasAnyExplicitXray: true, explicitXrayed: false, focusTransparencyActive: true })).toBe(0.45);
    expect(resolveEffectiveDtxOpacity({ ...base, measurementXrayActive: true, measurementXrayKept: false, focusTransparencyActive: true })).toBe(0.2);
    expect(resolveEffectiveDtxOpacity({ ...base, measurementXrayActive: true, measurementXrayKept: true, focusTransparencyActive: true })).toBe(0.45);
    expect(resolveEffectiveDtxOpacity({ ...base, focusTransparencyActive: true, focusKept: false })).toBe(0.25);
    expect(resolveEffectiveDtxOpacity({ ...base, focusTransparencyActive: true, focusKept: true })).toBe(0.45);
    expect(resolveEffectiveDtxOpacity(base)).toBe(0.45);
  });

  it('picks through translucent civil objects to the first solid hit behind', () => {
    const queryRayHits = vi.fn(() => [
      { objectId: 'o:100_1:0', distance: 2 },
      { objectId: 'o:100_2:0', distance: 3 },
      { objectId: 'o:100_9:0', distance: 5 },
    ]);
    const civil = new Set(['o:100_1:0', 'o:100_2:0']);

    expect(
      resolvePickThroughCivilHit({
        primaryHit: null,
        isCivilTranslucentObject: (id) => civil.has(id),
        queryRayHits,
      }),
    ).toBeNull();
    expect(queryRayHits).not.toHaveBeenCalled();

    expect(
      resolvePickThroughCivilHit({
        primaryHit: { objectId: 'o:100_8:0' },
        isCivilTranslucentObject: (id) => civil.has(id),
        queryRayHits,
      }),
    ).toBe('o:100_8:0');
    expect(queryRayHits).not.toHaveBeenCalled();

    expect(
      resolvePickThroughCivilHit({
        primaryHit: { objectId: 'o:100_1:0' },
        isCivilTranslucentObject: (id) => civil.has(id),
        queryRayHits,
      }),
    ).toBe('o:100_9:0');
    expect(queryRayHits).toHaveBeenCalledTimes(1);

    expect(
      resolvePickThroughCivilHit({
        primaryHit: { objectId: 'o:100_1:0' },
        isCivilTranslucentObject: (id) => civil.has(id),
        queryRayHits: () => [{ objectId: 'o:100_1:0' }, { objectId: 'o:100_2:0' }],
      }),
    ).toBe('o:100_1:0');
  });
});
