/**
 * 独立 3D 线框二进制流（`POST /api/v1/model/lines` `PML1`）解码与能力门控拉取
 * （2026-11-27 全链路线框计划 Phase 5 Task 5.1）。
 *
 * 线上格式（小端，全部段起止均 8 字节对齐，零拷贝直建 `Float32Array`）：
 * - Stream Header (16 B): "PML1" | u16 version(1) | u16 flags(0) | u32 groupCount | u32 totalSegments
 * - Group Frame (40 B + ceil8(rootLen) + segmentCount * 24):
 *     u8 kindCode (0..4) | u8 rootLen | u16 reserved(0)
 *     u32 entryCount | u32 segmentCount | u32 dbnum
 *     [f32; 6] worldBounds (minX, minY, minZ, maxX, maxY, maxZ)
 *     root UTF-8 bytes + zero pad to 8 B
 *     segmentCount * 6 * f32 LE (24 B/seg，天然 8 字节对齐)
 * - Stream Trailer (8 B): "PMLE" | u32 groupCount
 */
import {
  GenModelV1ApiError,
  MAX_MODEL_RECORDS_ROOTS,
  MODEL_LINE_KINDS,
  genModelV1Health,
  genModelV1ModelLinesBinary,
  type GenModelV1RequestOptions,
  type ModelLineKind,
} from '@/api/genModelV1Api';
import { toRefnoKey } from '@/utils/refnoKey';

const STREAM_MAGIC = 'PML1';
const TRAILER_MAGIC = 'PMLE';
const STREAM_VERSION = 1;
const STREAM_HEADER_BYTES = 16;
const GROUP_HEADER_BYTES = 40;
const TRAILER_BYTES = 8;

const ceil8 = (n: number) => (n + 7) & ~7;

export class ModelLinesFormatError extends Error {
  constructor(message: string) {
    super(`model/lines PML1 二进制流格式错误：${message}`);
    this.name = 'ModelLinesFormatError';
  }
}

export type DecodedLineGroup = {
  /** 归一化后的下划线 refno（`a_b`） */
  rootKey: string;
  /** 服务端原始根串（`a/b`） */
  rootRaw: string;
  dbnum: number;
  kind: ModelLineKind;
  entryCount: number;
  segmentCount: number;
  worldBounds: [[number, number, number], [number, number, number]];
  /** 零拷贝 `Float32Array` 视图，长度 = `segmentCount * 6`，世界系毫米 `[x0,y0,z0,x1,y1,z1,...]` */
  points: Float32Array;
};

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[start + i]!);
  return out;
}

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

/**
 * 零拷贝解码 8 字节对齐 `PML1` 二进制流。
 * 31,618 条 `REFGLN` 轴网线（~760 KB）解码耗时 < 1 ms 且零 GC 拷贝。
 */
export function decodeModelLinesBinary(buffer: ArrayBuffer): DecodedLineGroup[] {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.byteLength < STREAM_HEADER_BYTES + TRAILER_BYTES) {
    throw new ModelLinesFormatError(`流长度过短（${bytes.byteLength} 字节）`);
  }
  if (readAscii(bytes, 0, 4) !== STREAM_MAGIC) {
    throw new ModelLinesFormatError('流头魔数不是 PML1');
  }
  const version = view.getUint16(4, true);
  if (version !== STREAM_VERSION) {
    throw new ModelLinesFormatError(`不支持的版本 ${version}`);
  }
  const groupCount = view.getUint32(8, true);
  const headerTotalSegs = view.getUint32(12, true);

  let pos = STREAM_HEADER_BYTES;
  let seenSegs = 0;
  const groups: DecodedLineGroup[] = [];

  for (let g = 0; g < groupCount; g++) {
    if (pos + GROUP_HEADER_BYTES > bytes.byteLength) {
      throw new ModelLinesFormatError(`第 ${g} 组头在偏移 ${pos} 处截断`);
    }
    const kindCode = bytes[pos]!;
    const kind = MODEL_LINE_KINDS[kindCode];
    if (!kind) {
      throw new ModelLinesFormatError(`未知 LineKind 码 ${kindCode}`);
    }
    const rootLen = bytes[pos + 1]!;
    const entryCount = view.getUint32(pos + 4, true);
    const segmentCount = view.getUint32(pos + 8, true);
    const dbnum = view.getUint32(pos + 12, true);
    const worldBounds: [[number, number, number], [number, number, number]] = [
      [
        view.getFloat32(pos + 16, true),
        view.getFloat32(pos + 20, true),
        view.getFloat32(pos + 24, true),
      ],
      [
        view.getFloat32(pos + 28, true),
        view.getFloat32(pos + 32, true),
        view.getFloat32(pos + 36, true),
      ],
    ];
    pos += GROUP_HEADER_BYTES;

    const paddedRoot = ceil8(rootLen);
    if (pos + paddedRoot > bytes.byteLength) {
      throw new ModelLinesFormatError(`第 ${g} 组根名在偏移 ${pos} 处截断`);
    }
    const rootRaw = textDecoder.decode(bytes.subarray(pos, pos + rootLen));
    const rootKey = toRefnoKey(rootRaw) || rootRaw;
    pos += paddedRoot;

    if (pos % 8 !== 0) {
      throw new ModelLinesFormatError(`第 ${g} 组端点偏移 ${pos} 未按 8 字节对齐`);
    }
    const payloadBytes = segmentCount * 24;
    if (pos + payloadBytes > bytes.byteLength) {
      throw new ModelLinesFormatError(`第 ${g} 组端点载荷在偏移 ${pos} 处截断`);
    }
    // 零拷贝直接映射原 ArrayBuffer（8 字节对齐，天然满足 Float32Array 4 字节对齐）
    const points = new Float32Array(buffer, pos, segmentCount * 6);
    pos += payloadBytes;
    seenSegs += segmentCount;

    groups.push({
      rootKey,
      rootRaw,
      dbnum,
      kind,
      entryCount,
      segmentCount,
      worldBounds,
      points,
    });
  }

  if (pos + TRAILER_BYTES !== bytes.byteLength) {
    throw new ModelLinesFormatError(`流尾位置不符：pos=${pos} len=${bytes.byteLength}`);
  }
  if (readAscii(bytes, pos, 4) !== TRAILER_MAGIC) {
    throw new ModelLinesFormatError('流尾魔数不是 PMLE');
  }
  const trailerGroups = view.getUint32(pos + 4, true);
  if (trailerGroups !== groupCount) {
    throw new ModelLinesFormatError(`流尾组数 ${trailerGroups} 与头 ${groupCount} 不一致`);
  }
  if (seenSegs !== headerTotalSegs) {
    throw new ModelLinesFormatError(`实际段数 ${seenSegs} 与头 ${headerTotalSegs} 不一致`);
  }

  return groups;
}

/** 编码 `PML1` 二进制流（单测金样与离线基准用，与服务端 `encode_lines_binary` 逐字节一致）。 */
export function encodeModelLinesBinary(
  groups: readonly {
    rootRaw: string;
    dbnum: number;
    kind: ModelLineKind;
    entryCount: number;
    segmentCount: number;
    worldBounds: [[number, number, number], [number, number, number]];
    points: Float32Array | readonly number[];
  }[],
): ArrayBuffer {
  let totalSegs = 0;
  let totalBytes = STREAM_HEADER_BYTES + TRAILER_BYTES;
  const encodedRoots: Uint8Array[] = [];
  for (const g of groups) {
    const rb = textEncoder.encode(g.rootRaw);
    encodedRoots.push(rb);
    totalSegs += g.segmentCount;
    totalBytes += GROUP_HEADER_BYTES + ceil8(rb.byteLength) + g.segmentCount * 24;
  }

  const buffer = new ArrayBuffer(totalBytes);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  bytes.set([0x50, 0x4d, 0x4c, 0x31], 0); // "PML1"
  view.setUint16(4, STREAM_VERSION, true);
  view.setUint16(6, 0, true);
  view.setUint32(8, groups.length, true);
  view.setUint32(12, totalSegs, true);

  let pos = STREAM_HEADER_BYTES;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    const rb = encodedRoots[i]!;
    const paddedRoot = ceil8(rb.byteLength);
    const kindCode = MODEL_LINE_KINDS.indexOf(g.kind);
    bytes[pos] = kindCode < 0 ? 4 : kindCode;
    bytes[pos + 1] = rb.byteLength;
    view.setUint16(pos + 2, 0, true);
    view.setUint32(pos + 4, g.entryCount, true);
    view.setUint32(pos + 8, g.segmentCount, true);
    view.setUint32(pos + 12, g.dbnum, true);
    view.setFloat32(pos + 16, g.worldBounds[0][0], true);
    view.setFloat32(pos + 20, g.worldBounds[0][1], true);
    view.setFloat32(pos + 24, g.worldBounds[0][2], true);
    view.setFloat32(pos + 28, g.worldBounds[1][0], true);
    view.setFloat32(pos + 32, g.worldBounds[1][1], true);
    view.setFloat32(pos + 36, g.worldBounds[1][2], true);
    pos += GROUP_HEADER_BYTES;
    bytes.set(rb, pos);
    pos += paddedRoot;
    const dst = new Float32Array(buffer, pos, g.segmentCount * 6);
    if (g.points instanceof Float32Array) {
      dst.set(g.points);
    } else {
      for (let k = 0; k < g.segmentCount * 6; k++) dst[k] = g.points[k]!;
    }
    pos += g.segmentCount * 24;
  }

  bytes.set([0x50, 0x4d, 0x4c, 0x45], pos); // "PMLE"
  view.setUint32(pos + 4, groups.length, true);
  return buffer;
}

const capabilityByBase = new Map<string, boolean>();

export function resetModelLinesCapabilityCache(): void {
  capabilityByBase.clear();
}

export async function probeModelLinesCapability(options?: GenModelV1RequestOptions): Promise<boolean> {
  const key = options?.baseUrl ?? '__default__';
  if (capabilityByBase.has(key)) {
    return capabilityByBase.get(key)!;
  }
  let supported = false;
  try {
    const health = await genModelV1Health(options);
    supported = health.capabilities?.model_lines === true;
  } catch {
    supported = false;
  }
  capabilityByBase.set(key, supported);
  return supported;
}

/**
 * 探测能力后批量拉取一组根名下的 3D 线框。
 * 老后端未宣告 `capabilities.model_lines: true` 或回 404/405 时自动降级返回空数组，不阻断实体加载。
 */
export async function fetchModelLinesForRoots(
  roots: readonly string[],
  options?: GenModelV1RequestOptions & { kinds?: ModelLineKind[] },
): Promise<DecodedLineGroup[]> {
  const unique = Array.from(new Set(roots.map((r) => r.trim()).filter(Boolean)));
  if (unique.length === 0) return [];
  const supported = await probeModelLinesCapability(options);
  if (!supported) return [];

  const all: DecodedLineGroup[] = [];
  for (let i = 0; i < unique.length; i += MAX_MODEL_RECORDS_ROOTS) {
    const chunk = unique.slice(i, i + MAX_MODEL_RECORDS_ROOTS);
    try {
      const req =
        chunk.length === 1
          ? { generationRoot: chunk[0], kinds: options?.kinds }
          : { generationRoots: chunk, kinds: options?.kinds };
      const buf = await genModelV1ModelLinesBinary(req, options);
      all.push(...decodeModelLinesBinary(buf));
    } catch (error) {
      if (
        error instanceof GenModelV1ApiError &&
        (error.status === 404 || error.status === 405 || error.code === 'not_found' || error.code === 'method_not_allowed')
      ) {
        capabilityByBase.set(options?.baseUrl ?? '__default__', false);
        return [];
      }
      throw error;
    }
  }
  return all;
}
