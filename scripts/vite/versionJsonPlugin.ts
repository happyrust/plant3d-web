export type BuildVersionInfo = {
  version: string;
  commit: string;
  buildDate: string;
};

type AssetEmitter = {
  emitFile(file: { type: 'asset'; fileName: string; source: string }): string;
};

/**
 * 构建时写出 version.json。传进来的是 vite.config.ts 编进页面代码的同一组值
 * （版本号取 package.json），所以产物里的 version.json 和页面自己报的版本不会对不上。
 */
export function versionJsonPlugin(info: BuildVersionInfo) {
  return {
    name: 'plant3d-version-json',
    apply: 'build' as const,
    generateBundle(this: AssetEmitter) {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify(info, null, 2)}\n` });
    },
  };
}
