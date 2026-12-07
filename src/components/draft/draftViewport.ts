import type { DraftSheetListItem } from '@/api/draftApi';

export type DraftViewTransform = {
  x: number;
  y: number;
  scale: number;
};

export type DraftViewBox = {
  minX: number;
  minY: number;
  width: number;
  height: number;
};

export type DraftHitMeta = {
  refno: string | null;
  refnoKey: string | null;
  noun: string | null;
  name: string | null;
  text: string | null;
  layerId: string | null;
};

export type DraftSheetGroup = {
  ownerName: string;
  items: DraftSheetListItem[];
};

export function normalizeDraftRefno(raw: string | null | undefined): {
  refno: string | null;
  refnoKey: string | null;
} {
  if (!raw) {
    return { refno: null, refnoKey: null };
  }
  let trimmed = raw.trim();
  if (!trimmed) {
    return { refno: null, refnoKey: null };
  }
  if (trimmed.startsWith('pe:')) {
    trimmed = trimmed.slice(3).trim();
  }
  if (trimmed.startsWith('=')) {
    trimmed = trimmed.slice(1).trim();
  }
  const match = /^(\d+)[/_](\d+)$/.exec(trimmed);
  if (!match) {
    return { refno: null, refnoKey: null };
  }
  const w0 = match[1];
  const w1 = match[2];
  if (w0 === '0' || w1 === '0') {
    return { refno: null, refnoKey: null };
  }
  return {
    refno: `${w0}/${w1}`,
    refnoKey: `${w0}_${w1}`,
  };
}

export function parseSvgViewBox(svgEl: SVGElement): DraftViewBox {
  const raw = svgEl.getAttribute('viewBox');
  if (raw) {
    const parts = raw
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    const [minX, minY, width, height] = parts;
    if (
      parts.length === 4 &&
      minX !== undefined &&
      minY !== undefined &&
      width !== undefined &&
      height !== undefined &&
      Number.isFinite(minX) &&
      Number.isFinite(minY) &&
      Number.isFinite(width) &&
      Number.isFinite(height) &&
      width > 0 &&
      height > 0
    ) {
      return {
        minX,
        minY,
        width,
        height,
      };
    }
  }
  const w = Number.parseFloat(svgEl.getAttribute('width') ?? '');
  const h = Number.parseFloat(svgEl.getAttribute('height') ?? '');
  return {
    minX: 0,
    minY: 0,
    width: Number.isFinite(w) && w > 0 ? w : 841,
    height: Number.isFinite(h) && h > 0 ? h : 594,
  };
}

export function fitTransform(
  viewBox: DraftViewBox,
  viewportWidth: number,
  viewportHeight: number,
  paddingPx = 24,
): DraftViewTransform {
  if (viewportWidth <= 0 || viewportHeight <= 0 || viewBox.width <= 0 || viewBox.height <= 0) {
    return { x: 0, y: 0, scale: 1 };
  }
  const availW = Math.max(16, viewportWidth - paddingPx * 2);
  const availH = Math.max(16, viewportHeight - paddingPx * 2);
  const scale = Math.min(40, Math.max(0.02, Math.min(availW / viewBox.width, availH / viewBox.height)));
  const x = (viewportWidth - viewBox.width * scale) / 2;
  const y = (viewportHeight - viewBox.height * scale) / 2;
  return { x, y, scale };
}

export function zoomAtPoint(
  current: DraftViewTransform,
  factor: number,
  cursorX: number,
  cursorY: number,
  minScale = 0.05,
  maxScale = 40,
): DraftViewTransform {
  const nextScale = Math.min(maxScale, Math.max(minScale, current.scale * factor));
  const ratio = nextScale / current.scale;
  return {
    x: cursorX - (cursorX - current.x) * ratio,
    y: cursorY - (cursorY - current.y) * ratio,
    scale: nextScale,
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SAFE_DATA_IMAGE_HREF = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i;

function compactUrlSchemeValue(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) {
      out += raw[i] ?? '';
    }
  }
  return out.toLowerCase();
}

function isDangerousUriValue(raw: string): boolean {
  const compact = compactUrlSchemeValue(raw);
  return (
    compact.startsWith('javascript:') ||
    compact.startsWith('vbscript:') ||
    compact.startsWith('data:text/html')
  );
}

function isSafeSvgHref(raw: string): boolean {
  const compact = compactUrlSchemeValue(raw);
  if (!compact) return false;
  if (compact.startsWith('#')) return true;
  return SAFE_DATA_IMAGE_HREF.test(compact);
}

export function sanitizeDraftSvg(rawSvg: string, targetDoc: Document = document): SVGSVGElement | null {
  if (!rawSvg.trim() || typeof DOMParser === 'undefined') {
    return null;
  }
  const parsed = new DOMParser().parseFromString(rawSvg, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) {
    return null;
  }
  const root = parsed.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg' || root.namespaceURI !== SVG_NS) {
    return null;
  }

  for (const dangerous of root.querySelectorAll(
    'script, foreignObject, iframe, object, embed, animate, set, animateTransform, animateMotion, style',
  )) {
    dangerous.remove();
  }

  for (const el of [root, ...root.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || isDangerousUriValue(attr.value)) {
        el.removeAttribute(attr.name);
        continue;
      }
      const isHrefAttr = name === 'href' || name === 'xlink:href' || attr.localName.toLowerCase() === 'href';
      if (isHrefAttr && !isSafeSvgHref(attr.value)) {
        el.removeAttribute(attr.name);
      }
    }
  }

  const vb = parseSvgViewBox(root as unknown as SVGElement);
  const imported = targetDoc.importNode(root, true) as unknown as SVGSVGElement;
  imported.setAttribute('width', String(vb.width));
  imported.setAttribute('height', String(vb.height));
  imported.style.display = 'block';
  return imported;
}

export function applyLayerVisibility(svgRoot: Element, visibility: Record<string, boolean>): void {
  const groups = svgRoot.querySelectorAll<SVGGElement>('.draft-layer[data-layer-id]');
  for (const group of groups) {
    const layerId = group.getAttribute('data-layer-id');
    if (!layerId) continue;
    const isVisible = visibility[layerId] ?? true;
    group.style.display = isVisible ? '' : 'none';
  }
}

export function applySelectedHighlight(
  svgRoot: Element,
  selectedRefno: string | null | undefined,
): number {
  for (const prev of svgRoot.querySelectorAll('.draft-selected')) {
    prev.classList.remove('draft-selected');
  }
  const normalized = normalizeDraftRefno(selectedRefno);
  if (!normalized.refno) {
    return 0;
  }
  let matched = 0;
  for (const el of svgRoot.querySelectorAll('[data-refno]')) {
    const candidate = normalizeDraftRefno(el.getAttribute('data-refno'));
    if (candidate.refno === normalized.refno) {
      el.classList.add('draft-selected');
      matched += 1;
    }
  }
  return matched;
}

export function extractHitMeta(target: Element | null, boundary: Element | null): DraftHitMeta | null {
  let cursor: Element | null = target;
  let picked: Element | null = null;
  let layerId: string | null = null;

  while (cursor && cursor !== boundary) {
    if (
      !picked &&
      (cursor.hasAttribute('data-refno') ||
        cursor.hasAttribute('data-noun') ||
        cursor.hasAttribute('data-name'))
    ) {
      if (cursor.getAttribute('data-noun') !== 'SHEE') {
        picked = cursor;
      }
    }
    if (!layerId && cursor.classList.contains('draft-layer')) {
      layerId = cursor.getAttribute('data-layer-id');
    }
    cursor = cursor.parentElement;
  }

  if (!picked) {
    return null;
  }

  const normalized = normalizeDraftRefno(picked.getAttribute('data-refno'));
  const noun = picked.getAttribute('data-noun');
  const name = picked.getAttribute('data-name');
  const textContent = picked.textContent?.trim() || null;

  return {
    refno: normalized.refno,
    refnoKey: normalized.refnoKey,
    noun: noun || null,
    name: name || null,
    text: textContent,
    layerId,
  };
}

export function groupSheetsByOwner(sheets: DraftSheetListItem[]): DraftSheetGroup[] {
  const byOwner = new Map<string, DraftSheetListItem[]>();
  for (const sheet of sheets) {
    const ownerName = sheet.owner_name.trim() || '(未分组)';
    const bucket = byOwner.get(ownerName);
    if (bucket) {
      bucket.push(sheet);
    } else {
      byOwner.set(ownerName, [sheet]);
    }
  }
  return [...byOwner.entries()].map(([ownerName, items]) => ({ ownerName, items }));
}
