import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { versionJsonPlugin } from '../../scripts/vite/versionJsonPlugin';

type EmittedAsset = { type: string; fileName: string; source: string };

describe('构建产物里的 version.json', () => {
  it('由构建按 package.json 的版本、提交和构建时间写出，和编进页面代码的是同一组值', () => {
    const info = { version: '0.2.13', commit: 'abc1234def', buildDate: '2026-11-30T08:00:00.000Z' };
    const emitted: EmittedAsset[] = [];
    const plugin = versionJsonPlugin(info);

    expect(plugin.apply).toBe('build');
    plugin.generateBundle.call({
      emitFile(file: EmittedAsset) {
        emitted.push(file);
        return 'ref';
      },
    });

    expect(emitted).toHaveLength(1);
    expect(emitted[0].type).toBe('asset');
    expect(emitted[0].fileName).toBe('version.json');
    expect(JSON.parse(emitted[0].source)).toEqual(info);
  });

  it('public/ 里不再放静态的 version.json：它会原样进产物，版本号和提交都是旧的', () => {
    expect(existsSync(resolve(process.cwd(), 'public', 'version.json'))).toBe(false);
  });
});
