import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ModelLinesFormatError,
  decodeModelLinesBinary,
  encodeModelLinesBinary,
  fetchModelLinesForRoots,
  resetModelLinesCapabilityCache,
} from './modelLines';

const BASE = 'http://gen-model.test';

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('modelLines PML1 binary decoder and capability-gated client', () => {
  beforeEach(() => {
    resetModelLinesCapabilityCache();
  });

  it('round-trips multi-group PML1 binary stream with zero-copy 8-byte-aligned Float32Array views', () => {
    const buf = encodeModelLinesBinary([
      {
        rootRaw: '251007/12',
        dbnum: 251007,
        kind: 'grid',
        entryCount: 2,
        segmentCount: 2,
        worldBounds: [
          [0, 0, 0],
          [1000, 2000, 3000],
        ],
        points: [0, 0, 0, 1000, 0, 0, 0, 2000, 0, 0, 2000, 3000],
      },
      {
        rootRaw: '250212/99',
        dbnum: 250212,
        kind: 'terrain',
        entryCount: 53,
        segmentCount: 1,
        worldBounds: [
          [-10, -20, 5],
          [10, 20, 5],
        ],
        points: [-10, -20, 5, 10, 20, 5],
      },
    ]);

    expect(buf.byteLength % 8).toBe(0);
    const decoded = decodeModelLinesBinary(buf);
    expect(decoded).toHaveLength(2);

    expect(decoded[0]!.rootKey).toBe('251007_12');
    expect(decoded[0]!.kind).toBe('grid');
    expect(decoded[0]!.entryCount).toBe(2);
    expect(decoded[0]!.segmentCount).toBe(2);
    // 零拷贝断言：共享底层 ArrayBuffer 且起始偏移为 8 的倍数
    expect(decoded[0]!.points.buffer).toBe(buf);
    expect(decoded[0]!.points.byteOffset % 8).toBe(0);
    expect(Array.from(decoded[0]!.points)).toEqual([0, 0, 0, 1000, 0, 0, 0, 2000, 0, 0, 2000, 3000]);

    expect(decoded[1]!.rootKey).toBe('250212_99');
    expect(decoded[1]!.kind).toBe('terrain');
    expect(decoded[1]!.points.buffer).toBe(buf);
    expect(decoded[1]!.points.byteOffset % 8).toBe(0);
  });

  it('rejects invalid magic, version, truncation, and mismatched trailer', () => {
    const valid = encodeModelLinesBinary([
      {
        rootRaw: '8000/1',
        dbnum: 8000,
        kind: 'drafting_aid',
        entryCount: 1,
        segmentCount: 1,
        worldBounds: [
          [0, 0, 0],
          [1, 1, 1],
        ],
        points: [0, 0, 0, 1, 1, 1],
      },
    ]);

    expect(() => decodeModelLinesBinary(new ArrayBuffer(8))).toThrow(ModelLinesFormatError);
    expect(() => decodeModelLinesBinary(valid.slice(0, valid.byteLength - 4))).toThrow(ModelLinesFormatError);

    const badMagic = valid.slice(0);
    new Uint8Array(badMagic)[0] = 0x58;
    expect(() => decodeModelLinesBinary(badMagic)).toThrow(ModelLinesFormatError);

    const badTrailer = valid.slice(0);
    new DataView(badTrailer).setUint32(badTrailer.byteLength - 4, 99, true);
    expect(() => decodeModelLinesBinary(badTrailer)).toThrow(ModelLinesFormatError);
  });

  it('decodes 31,618 grid segments (ams251007 scale) zero-copy under 5 ms', () => {
    const segs = 31_618;
    const pts = new Float32Array(segs * 6);
    for (let i = 0; i < segs; i++) {
      pts[i * 6 + 3] = i;
    }
    const buf = encodeModelLinesBinary([
      {
        rootRaw: '251007/12',
        dbnum: 251007,
        kind: 'grid',
        entryCount: segs,
        segmentCount: segs,
        worldBounds: [
          [0, 0, 0],
          [segs, 0, 0],
        ],
        points: pts,
      },
    ]);

    const t0 = performance.now();
    const decoded = decodeModelLinesBinary(buf);
    const elapsedMs = performance.now() - t0;

    expect(decoded).toHaveLength(1);
    expect(decoded[0]!.segmentCount).toBe(segs);
    expect(decoded[0]!.points.buffer).toBe(buf);
    expect(decoded[0]!.points[(segs - 1) * 6 + 3]).toBe(segs - 1);
    expect(elapsedMs).toBeLessThan(5);
  });

  it('skips /model/lines silently when legacy backend omits capabilities.model_lines', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/health')) {
        return jsonResp(200, { status: 'ok', capabilities: { dbnum_model_ensure: true } });
      }
      throw new Error(`unexpected call to ${url}`);
    });

    const lines = await fetchModelLinesForRoots(['250212_1'], { baseUrl: BASE, fetchImpl: fetchMock });
    expect(lines).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetches binary PML1 stream when backend advertises capabilities.model_lines=true', async () => {
    const bin = encodeModelLinesBinary([
      {
        rootRaw: '250212/1',
        dbnum: 250212,
        kind: 'terrain',
        entryCount: 53,
        segmentCount: 2,
        worldBounds: [
          [0, 0, 0],
          [10, 10, 10],
        ],
        points: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 10, 10],
      },
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/v1/health')) {
        return jsonResp(200, { status: 'ok', capabilities: { model_lines: true } });
      }
      if (url.endsWith('/api/v1/model/lines')) {
        expect(JSON.parse(String(init?.body))).toEqual({ format: 'bin', generation_root: '250212/1' });
        return new Response(bin, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
      }
      throw new Error(`unexpected call to ${url}`);
    });

    const lines = await fetchModelLinesForRoots(['250212_1'], { baseUrl: BASE, fetchImpl: fetchMock });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.kind).toBe('terrain');
    expect(lines[0]!.entryCount).toBe(53);
    expect(lines[0]!.segmentCount).toBe(2);
  });
});
