import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildExportConfig,
  clearModelDisplayConfigCache,
  loadModelDisplayConfig,
  resolveInvalidTubiMaterial,
  resolveMaterialWithTheme,
  saveLocalMaterialConfig,
  type ModelDisplayConfig,
} from './materialConfig';

import { DISPLAY_THEME_PRESETS } from '@/composables/useDisplayThemeStore';

const bundled: ModelDisplayConfig = JSON.parse(readFileSync('public/config/model-display.config.json', 'utf8'));

function colour(noun: string, owner = '', spec?: number | null, config = bundled) {
  return resolveMaterialWithTheme(config, '1_1', noun, owner, 'e3d', spec).color.getHexString();
}

describe('随包发布的 E3D 专业色', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearModelDisplayConfigCache();
  });

  it('单独到达的直管、弯头、托盘与同批到达时同色', () => {
    for (const noun of ['PIPE', 'BRAN', 'TUBI', 'ELBO', 'BEND', 'TEE', 'CROS', 'REDU', 'CAP', 'COUP', 'OLET', 'WELD', 'PCOM', 'FTUB', 'CTRAY', 'TRAY']) {
      expect(colour(noun), noun).toBe('00bc00');
      expect(colour(noun, 'BRAN', 0), noun).toBe('00bc00');
    }
    expect(colour(' elbo ', ' bran ', 1)).toBe('00bc00');
    expect(colour('FTUB', 'BRAN', 2)).toBe('00bc00');
    expect(colour('BEND', 'BRAN', 2)).toBe('00bc00');
    expect(DISPLAY_THEME_PRESETS.find((item) => item.mode === 'e3d')?.colorHint.toLowerCase()).toBe('#' + colour('TUBI'));
  });

  it('已知专业及构件强调色优先，设备和其它专业不继承管线绿', () => {
    expect(colour('BEND', 'BRAN', 4)).toBe('7cb342');
    expect(colour('TUBI', 'BRAN', 3)).toBe('2fa8c6');
    expect(colour('EQUI', '', 2)).toBe('c8b27a');
    expect(colour('ELBO', 'EQUI', 1)).toBe('4682b4');
    expect(colour('VALV', 'BRAN', 1)).toBe('f0c24a');
    expect(colour('FLAN', 'BRAN', 1)).toBe('c9ced6');
    expect(colour('INST', 'BRAN', 1)).toBe('29b8ce');
    expect(colour('BOX', 'STRU')).toBe('c9be9c');
    expect(colour('ROOM')).toBe('90a4ae');
    expect(colour('WALL')).toBe('90a4ae');
    expect(resolveInvalidTubiMaterial(bundled).color.getHexString()).toBe('f59e0b');
  });

  it('支架型钢、管夹、吊杆、连接件分色，板件保留可见性', () => {
    for (const noun of ['SUPP', 'SUPPO', 'SCTN', 'GENSEC']) expect(colour(noun, 'FRMW')).toBe('bc8d7d');
    for (const noun of ['HROD', 'HELE']) expect(colour(noun, 'HANG', 1)).toBe('003eff');
    for (const noun of ['HANG', 'PFIT']) expect(colour(noun)).toBe('ff7e00');
    expect(colour(' pcla ', 'HANG', 1)).toBe('bc00bc');
    expect(colour('PCLA')).toBe('bc00bc');
    for (const noun of ['PANE', 'PANEL']) {
      expect(colour(noun)).toBe('aad3ff');
      expect(resolveMaterialWithTheme(bundled, '1_1', noun, '', 'e3d')).toMatchObject({ opacity: 0.45, hidden: false });
    }
  });

  it('出厂灰、默认和三维设计沿用各自的材质', () => {
    for (const noun of ['TUBI', 'FTUB', 'PCLA', 'HELE', 'SCTN', 'PANE']) {
      const m = resolveMaterialWithTheme(bundled, '1_1', noun, 'BRAN', 'e3dFactory', 1);
      expect(m.color.getHexString(), noun).toBe('bdbdbd');
      expect(m.opacity).toBe(1);
    }
    expect(resolveMaterialWithTheme(bundled, '1_1', 'ELBO', 'BRAN', 'default', 1).color.getHexString()).toBe('4682b4');
    expect(resolveMaterialWithTheme(bundled, '1_1', 'FTUB', 'BRAN', 'default', 2).color.getHexString()).toBe('e8a33d');
    expect(resolveMaterialWithTheme(bundled, '1_1', 'TUBI', 'BRAN', 'design3d', 1).color.getHexString()).toBe('315cf2');
  });

  it('主题本地覆盖与实例指定色可共存，导出再读取保留 PDMS 引用和未覆盖的规则', async () => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => map.set(key, value),
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => bundled })));
    saveLocalMaterialConfig({
      nounConfigs: {},
      instanceConfigs: { '1_2': { color: '#445566' } },
      themes: { e3d: {
        disciplineMaterials: { '1': { color: '#113355' } },
        nounAccents: { pcla: { color: '#ccbbff' } },
        routeDisciplineByNoun: { ' tray ': 4 },
        ownerOverrides: { BRAN: { color: '#789abc' } },
      } },
    });
    const config = await loadModelDisplayConfig({ force: true });
    const exported = buildExportConfig(config);
    map.clear();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => JSON.parse(JSON.stringify(exported)) })));
    const reloaded = await loadModelDisplayConfig({ force: true });
    expect(buildExportConfig(bundled)).not.toHaveProperty('instanceConfigs');
    expect(exported.themes?.e3d?.nounAccents?.HROD?.color).toBe('pdms:royalblue');
    for (const c of [config, reloaded]) {
      expect(colour('ELBO', '', null, c)).toBe('113355');
      expect(colour('ELBO', 'BRAN', 0, c)).toBe('789abc');
      expect(colour('ELBO', 'BRAN', 1, c)).toBe('113355');
      expect(colour('TRAY', '', 0, c)).toBe('7cb342');
      expect(colour('PCLA', '', 1, c)).toBe('ccbbff');
      expect(colour('HROD', '', 1, c)).toBe('003eff');
      expect(resolveMaterialWithTheme(c, '1/2', 'PCLA', 'HANG', 'e3d', 1).color.getHexString()).toBe('445566');
    }
  });
});
