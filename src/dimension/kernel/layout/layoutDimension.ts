import { layoutAngular } from './angular';
import { layoutChain } from './chain';
import { layoutExplicit } from './explicit';
import { layoutLinear } from './linear';
import { layoutProjected } from './projected';
import { layoutRadial } from './radial';

import type { LayoutContext } from './context';
import type {
  ExplicitLayoutInput,
  InteractionState,
  LayoutResult,
  NormalizedDimensionInput,
} from '../types';

type LayoutInput = NormalizedDimensionInput | ExplicitLayoutInput;
// All records in a frame share a projector, font, theme and format.
// Keep those caches outside the per-input map.
type ByInput = WeakMap<LayoutInput, Partial<Record<InteractionState, LayoutResult>>>;
type ByFormat = WeakMap<LayoutContext['format'], ByInput>;
type ByTheme = WeakMap<LayoutContext['theme'], ByFormat>;
type ByFont = WeakMap<LayoutContext['font'], ByTheme>;
const cache = new WeakMap<object, ByFont>();

function forContext(context: LayoutContext): ByInput {
  const projection = context.projector.layoutCacheKey ?? context.projector;
  let fonts = cache.get(projection);
  if (!fonts) {
    fonts = new WeakMap();
    cache.set(projection, fonts);
  }
  let themes = fonts.get(context.font);
  if (!themes) {
    themes = new WeakMap();
    fonts.set(context.font, themes);
  }
  let formats = themes.get(context.theme);
  if (!formats) {
    formats = new WeakMap();
    themes.set(context.theme, formats);
  }
  let inputs = formats.get(context.format);
  if (!inputs) {
    inputs = new WeakMap();
    formats.set(context.format, inputs);
  }
  return inputs;
}

export function layoutDimension(
  input: LayoutInput,
  context: LayoutContext,
): LayoutResult {
  const inputs = forContext(context);
  let states = inputs.get(input);
  if (!states) {
    states = {};
    inputs.set(input, states);
  }
  return states[context.interaction] ??= computeLayout(input, context);
}

function computeLayout(input: LayoutInput, context: LayoutContext): LayoutResult {
  if ('lines' in input) return layoutExplicit(input, context);
  switch (input.kind) {
    case 'linear':
      return layoutLinear(input, context);
    case 'projected':
      return layoutProjected(input, context);
    case 'angular':
      return layoutAngular(input, context);
    case 'radial':
      return layoutRadial(input, context);
    case 'chain':
      return layoutChain(input, context);
  }
}
