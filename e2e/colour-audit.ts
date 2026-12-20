// In-page colour audit for the theme tests (spec § 12.5 "Themes", T-009 C3). Own code instead
// of axe-core, which is MPL-2.0 (D-022). `auditColours` runs inside the page through
// `page.evaluate`, so it must not reference anything outside its own body.
//
// Accent tokens may be scoped (T-033): an element can redefine `--color-accent` and
// `--color-on-accent` for itself and its children (the colour dot of another workspace, the
// preview of the colour picker). An element's colours are allowed when they are the value of a
// token on `<html>` or of an accent token in scope at that element. Every scoped accent must meet
// `minRatio` against each accent surface, and no other token may be scoped.

export interface ColourFinding {
  element: string;
  property: string;
  value: string;
  text?: string;
  ratio?: number;
}

export interface ColourAudit {
  /** Rendered elements looked at. */
  elements: number;
  /** Elements with their own text whose contrast was measured. */
  textElements: number;
  /** Text below `minRatio` against its effective background. */
  lowContrast: ColourFinding[];
  /** A colour that is not one of the theme tokens. */
  hardCoded: ColourFinding[];
  /** Relative luminance of the page background. */
  canvasLuminance: number;
}

export function auditColours(args: {
  tokenNames: readonly string[];
  minRatio: number;
  /** The tokens that may be scoped to an element: `accent`, `on-accent`. */
  accentTokens: readonly string[];
  /** The tokens a scoped `accent` is checked against. */
  accentSurfaces: readonly string[];
}): ColourAudit {
  interface Rgba {
    r: number;
    g: number;
    b: number;
    a: number;
  }
  const parse = (value: string): Rgba | null => {
    const m = /^rgba?\(([^)]+)\)$/.exec(value.trim());
    if (!m?.[1]) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0] ?? 0, g: p[1] ?? 0, b: p[2] ?? 0, a: p[3] ?? 1 };
  };
  const over = (top: Rgba, bottom: Rgba): Rgba => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });
  const channel = (v: number): number => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (c: Rgba): number => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  const ratio = (a: Rgba, b: Rgba): number => {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const elementName = (el: Element): string => {
    const id = el.getAttribute('data-testid');
    return `${el.tagName.toLowerCase()}${id ? `[data-testid=${id}]` : ''}${el.id ? `#${el.id}` : ''}`;
  };

  // The token values as the browser computes them.
  const probe = document.createElement('span');
  document.body.appendChild(probe);
  const rootStyle = getComputedStyle(document.documentElement);
  const computed = new Map<string, string>();
  const toComputed = (value: string): string => {
    let out = computed.get(value);
    if (out === undefined) {
      probe.style.color = '';
      probe.style.color = value;
      out = getComputedStyle(probe).color;
      computed.set(value, out);
    }
    return out;
  };
  const rootValue = (name: string): string => rootStyle.getPropertyValue(`--color-${name}`).trim();
  const allowed = new Set<string>(['rgba(0, 0, 0, 0)']);
  for (const name of args.tokenNames) allowed.add(toComputed(rootValue(name)));

  const canvas = parse(getComputedStyle(document.body).backgroundColor) ?? { r: 255, g: 255, b: 255, a: 1 };
  const background = (el: Element): Rgba => {
    const chain: Rgba[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const bg = parse(getComputedStyle(node).backgroundColor);
      if (bg && bg.a > 0) chain.push(bg);
      if (bg && bg.a >= 1) break;
    }
    let result: Rgba = { ...canvas, a: 1 };
    for (const bg of chain.reverse()) result = over(bg, result);
    return result;
  };

  const result: ColourAudit = { elements: 0, textElements: 0, lowContrast: [], hardCoded: [], canvasLuminance: luminance(canvas) };
  const surfaces = args.accentSurfaces.map((name) => parse(toComputed(rootValue(name)))).filter((c): c is Rgba => c !== null);
  const checkedScopes = new Set<string>();
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (el === probe || el.getClientRects().length === 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden') continue;
    result.elements++;
    // Tokens in scope at this element: only the accent tokens may differ from `<html>`.
    const scoped = new Set<string>();
    for (const name of args.tokenNames) {
      const value = style.getPropertyValue(`--color-${name}`).trim();
      if (value === rootValue(name)) continue;
      if (!args.accentTokens.includes(name)) {
        result.hardCoded.push({ element: elementName(el), property: `--color-${name}`, value });
        continue;
      }
      const colour = toComputed(value);
      scoped.add(colour);
      if (name === 'accent' && !checkedScopes.has(colour)) {
        checkedScopes.add(colour);
        const c = parse(colour);
        const worst = c ? Math.min(...surfaces.map((s) => ratio(c, s))) : 0;
        if (worst < args.minRatio) {
          result.lowContrast.push({ element: elementName(el), property: '--color-accent', value: colour, ratio: Math.round(worst * 100) / 100 });
        }
      }
    }
    const check = (property: string, value: string): void => {
      if (!allowed.has(value) && !scoped.has(value)) result.hardCoded.push({ element: elementName(el), property, value });
    };
    check('color', style.color);
    check('background-color', style.backgroundColor);
    for (const side of ['top', 'right', 'bottom', 'left']) {
      if (style.getPropertyValue(`border-${side}-style`) !== 'none' && Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0) {
        check(`border-${side}-color`, style.getPropertyValue(`border-${side}-color`));
      }
    }
    if (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) check('outline-color', style.outlineColor);

    const ownText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent ?? '')
      .join('')
      .trim();
    if (ownText === '') continue;
    result.textElements++;
    const fg = parse(style.color);
    if (!fg) continue;
    const bg = background(el);
    const r = ratio(over(fg, bg), bg);
    if (r < args.minRatio) {
      result.lowContrast.push({ element: elementName(el), property: 'color', value: style.color, text: ownText.slice(0, 40), ratio: Math.round(r * 100) / 100 });
    }
  }
  probe.remove();
  return result;
}
