import type { Page, Response } from '@playwright/test';

/** 按历史响应选取有独立几何的构件，避免用定位结果本身决定该不该检查相机。 */
export async function readProjectedRefnos<T>(page: Page, open: () => Promise<T>) {
  const reads: Promise<string[]>[] = [];
  function capture(response: Response) {
    const request = response.request();
    if (request.method() !== 'POST' || !response.ok() || !new URL(request.url()).pathname.endsWith('/model/history/query')) return;
    const { tool } = request.postDataJSON();
    if (tool !== 'instances' && tool !== 'tubes') return;
    reads.push(response.json().then((rows: { source_refno: string; container_refno?: string; mesh_id?: string }[]) =>
      rows.filter(row => String(row.mesh_id ?? '').trim()).map(row => {
        const refno = tool === 'tubes' ? row.container_refno ?? row.source_refno : row.source_refno;
        return refno.replace('/', '_');
      })));
  }
  page.on('response', capture);
  try {
    const result = await open();
    const projected = new Set((await Promise.all(reads)).flat());
    if (!projected.size) throw new Error('未收到可核对的历史几何，无法验证构件定位');
    return { result, projected };
  } finally {
    page.off('response', capture);
  }
}
