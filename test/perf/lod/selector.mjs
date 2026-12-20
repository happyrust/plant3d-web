// 在隔离的 Vite 运行环境直接跑生产选段器。这里不含 GPU 或网格下载时间。
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';
import { PerspectiveCamera } from 'three';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
});
const quantile = (samples, p) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1];
const median = values => quantile(values, 0.5);
try {
  const { selectDrawRanges, drawRangeViewFromCamera } =
    await vite.ssrLoadModule('/src/utils/three/dtx/culling/drawRangeSelector.ts');
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 1000);
  for (const n of [137, 1888, 7400, 79409]) {
    const spheres = new Float32Array(n * 4);
    const triStart = new Uint32Array(n);
    const triCount = new Uint32Array(n).fill(300);
    const starts = new Uint32Array(n);
    const counts = new Uint32Array(n).fill(12);
    const flags = new Uint8Array(n).fill(1);
    const output = { starts: new Int32Array(n), counts: new Int32Array(n) };
    for (let i = 0; i < n; i++) {
      spheres.set([i % 101 - 50, i % 51 - 25, -40 - (i % 159), 0.5 + (i % 17) * 0.45], i * 4);
      triStart[i] = 300 * i;
      starts[i] = 300 * n + 12 * i;
    }
    const frames = Array.from({ length: 120 }, (_, i) => {
      camera.position.set(Math.cos(i / 20) * 6, 0, 55 + 72 * Math.sin(i * Math.PI / 60));
      camera.updateMatrixWorld();
      return drawRangeViewFromCamera(camera);
    });
    const run = enabled => {
      const lod = enabled ? { triStart: starts, triCount: counts, minPx: 48, state: new Uint8Array(n) } : undefined;
      const input = { objectCount: n, spheres, triStart, triCount, visibleFlags: flags, visibleStride: 1,
        visibleOffset: 0, viewportHeightPx: 1080, minPx: 0, view: frames[0], lod };
      const timings = [];
      let triangles = 0;
      let segments = 0;
      for (const view of frames) {
        input.view = view;
        const t = performance.now();
        const result = selectDrawRanges(input, output);
        timings.push(performance.now() - t);
        triangles += result.triangleCount;
        segments += result.segmentCount;
      }
      return [quantile(timings, 0.95), triangles / frames.length, segments / frames.length];
    };
    run(false);
    run(true);
    const rows = [[], []];
    for (let round = 0; round < 5; round++) {
      for (const mode of [round % 2, 1 - round % 2]) rows[mode].push(run(Boolean(mode)));
    }
    const [off, on] = rows.map(r => ({
      cpuP95Ms: +median(r.map(v => v[0])).toFixed(4),
      triangles: Math.round(median(r.map(v => v[1]))),
      segments: Math.round(median(r.map(v => v[2]))),
    }));
    if (on.triangles >= off.triangles) throw new Error('LOD 未降低提交量');
    console.log(JSON.stringify({ synthetic: true, n, off, on }));
  }
} finally {
  await vite.close();
}
