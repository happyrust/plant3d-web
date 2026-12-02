/**
 * gen-model-v1 的 `DeliveryDeleteSource`（模型中心「待删除节点」页签，gen-model #94）。
 *
 * - `tree` → `GET /api/v1/datacenter/deletes/tree`（spec §4.14.1）：SITE → ZONE 计数，原样带出墓碑标记与「未归属区域」数；
 * - `records` → `GET /api/v1/datacenter/deletes`（spec §4.14）：某个 ZONE 用 `zone_refno=`，「未归属区域」用 `unassigned=true`。
 *
 * refno 进出都在这里换：服务端回 `a/b`，端口一律本仓内部键 `a_b`。错误不吞，`GenModelV1ApiError` 原样抛给调用方。
 */
import type {
  DeliveryDeleteFilter,
  DeliveryDeletePage,
  DeliveryDeleteRecord,
  DeliveryDeleteScope,
  DeliveryDeleteSource,
  DeliveryDeleteTree,
} from '../ports';

import {
  fromV1Refno,
  genModelV1DatacenterDeletes,
  genModelV1DatacenterDeleteTree,
  type DatacenterDeleteRowDto,
  type DatacenterDeletesResponse,
  type DatacenterDeleteTreeResponse,
} from '@/api/genModelV1Api';

export type DeliveryDeleteApi = {
  tree: typeof genModelV1DatacenterDeleteTree;
  deletes: typeof genModelV1DatacenterDeletes;
};

export const defaultDeliveryDeleteApi: DeliveryDeleteApi = {
  tree: genModelV1DatacenterDeleteTree,
  deletes: genModelV1DatacenterDeletes,
};

export type GenModelV1DeliveryDeleteSourceOptions = {
  /** 测试注桩 */
  api?: DeliveryDeleteApi;
};

export function deliveryDeleteTreeFromDto(resp: DatacenterDeleteTreeResponse): DeliveryDeleteTree {
  return {
    total: resp.total,
    unassigned: resp.unassigned,
    superseded: resp.superseded ?? 0,
    unassignedSuperseded: resp.unassigned_superseded ?? 0,
    nouns: (resp.nouns ?? []).slice(),
    sites: resp.sites.map((site) => ({
      siteRefno: site.site_refno ? fromV1Refno(site.site_refno) : null,
      siteName: site.site_name || null,
      siteDeleted: site.site_deleted === true,
      count: site.count,
      supersededCount: site.superseded_count ?? 0,
      zones: site.zones.map((zone) => ({
        zoneRefno: fromV1Refno(zone.zone_refno),
        zoneName: zone.zone_name || null,
        zoneDeleted: zone.zone_deleted === true,
        count: zone.count,
        supersededCount: zone.superseded_count ?? 0,
      })),
    })),
  };
}

export function deliveryDeleteRecordFromDto(row: DatacenterDeleteRowDto): DeliveryDeleteRecord {
  return {
    refno: fromV1Refno(row.refno),
    name: row.name,
    type: row.type,
    zoneRefno: row.zone_refno ? fromV1Refno(row.zone_refno) : null,
    dbnum: row.dbnum,
    sesno: row.sesno,
    sesnoTime: row.sesno_time || null,
    reason: row.reason,
    superseded: row.superseded === true,
    supersededBy: row.superseded_by ? fromV1Refno(row.superseded_by) : null,
  };
}

function pageFromDto(resp: DatacenterDeletesResponse): DeliveryDeletePage {
  return {
    items: resp.items.map(deliveryDeleteRecordFromDto),
    total: resp.total,
    start: resp.start,
    hasMore: resp.has_more,
  };
}

export function createGenModelV1DeliveryDeleteSource(
  options: GenModelV1DeliveryDeleteSourceOptions = {},
): DeliveryDeleteSource {
  const api = options.api ?? defaultDeliveryDeleteApi;
  return {
    async tree(filter: DeliveryDeleteFilter = {}, requestOptions = {}) {
      return deliveryDeleteTreeFromDto(await api.tree(filter, { signal: requestOptions.signal }));
    },
    async records(scope: DeliveryDeleteScope, page, filter: DeliveryDeleteFilter = {}, requestOptions = {}) {
      const resp = await api.deletes({
        ...filter,
        ...('zoneRefno' in scope ? { zoneRefno: scope.zoneRefno } : { unassigned: true }),
        start: page.start,
        limit: page.limit,
      }, { signal: requestOptions.signal });
      return pageFromDto(resp);
    },
  };
}
