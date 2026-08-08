/**
 * Colour reasoning.
 *
 * Everything here is deterministic and dependency-free. It powers three things:
 *   1. naming colours picked out of a photo in the browser
 *   2. scoring whether two garments actually go together
 *   3. describing a wardrobe's palette back to the user (and to the model)
 */

export interface Rgb { r: number; g: number; b: number }
export interface Hsl { h: number; s: number; l: number }

export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const part = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }

  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  return { h, s, l };
}

export function hexToHsl(hex: string): Hsl {
  return rgbToHsl(hexToRgb(hex));
}

export const NEUTRAL_FAMILIES = new Set([
  'black', 'charcoal', 'grey', 'light grey', 'white', 'cream', 'beige', 'tan', 'brown', 'navy',
]);

/**
 * Maps a hex value onto a wardrobe-relevant colour family. These names are
 * chosen to match how people actually describe clothes ("navy", "olive",
 * "burgundy") rather than to be a perceptually rigorous partition.
 */
export function colorFamily(hex: string): string {
  const { h, s, l } = hexToHsl(hex);

  // Absolute chroma, not HSL saturation. Saturation is normalised by lightness,
  // so a pale cream reports s≈0.7 despite being visually almost colourless —
  // chroma is what actually distinguishes "cream" from "yellow".
  const { r, g, b } = hexToRgb(hex);
  const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;

  // Achromatic band first: saturation is what separates "grey" from "blue".
  if (s < 0.12 || chroma < 0.06 || l < 0.06 || l > 0.96) {
    if (l < 0.12) return 'black';
    if (l < 0.28) return 'charcoal';
    if (l < 0.62) return 'grey';
    if (l < 0.86) return 'light grey';
    return 'white';
  }

  // Warm, low-chroma, light tones read as neutrals in a wardrobe.
  if (h >= 15 && h < 55) {
    if (chroma < 0.25 && l > 0.8) return 'cream';
    if (s < 0.35 && l > 0.78) return 'cream';
    if (s < 0.45 && l > 0.62) return 'beige';
    if (s < 0.55 && l > 0.42) return 'tan';
    if (l < 0.42) return 'brown';
  }

  if (h < 15 || h >= 345) return l < 0.3 ? 'burgundy' : l > 0.75 ? 'blush' : 'red';
  if (h < 40) return l < 0.35 ? 'brown' : 'orange';
  if (h < 68) return l < 0.4 ? 'olive' : 'yellow';
  if (h < 100) return l < 0.4 ? 'olive' : 'lime';
  if (h < 160) return l < 0.3 ? 'forest green' : 'green';
  if (h < 195) return 'teal';
  if (h < 210) return l < 0.35 ? 'navy' : 'sky blue';
  if (h < 250) {
    if (l < 0.32) return 'navy';
    if (l > 0.72) return 'sky blue';
    return 'blue';
  }
  if (h < 290) return l < 0.35 ? 'plum' : 'purple';
  if (h < 330) return l > 0.7 ? 'pink' : 'magenta';
  return l > 0.7 ? 'blush' : 'red';
}

export function isNeutral(hex: string): boolean {
  return NEUTRAL_FAMILIES.has(colorFamily(hex));
}

/** Relative luminance, used for light/dark balance across an outfit. */
export function luminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const channel = (v: number) => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * How well two colours work together, 0..1.
 *
 * The rules encode standard colour-theory relationships, with the practical
 * wardrobe caveat that neutrals are near-universal partners and that two
 * loud saturated colours 60-120 degrees apart is the classic clash.
 */
export function colorHarmony(hexA: string, hexB: string): number {
  const a = hexToHsl(hexA);
  const b = hexToHsl(hexB);
  const neutralA = isNeutral(hexA);
  const neutralB = isNeutral(hexB);

  if (neutralA && neutralB) {
    // Black with navy, and black with brown, are the two classic near-misses.
    const famA = colorFamily(hexA);
    const famB = colorFamily(hexB);
    const risky = new Set(['black|navy', 'navy|black', 'black|brown', 'brown|black']);
    if (risky.has(`${famA}|${famB}`)) return 0.62;
    // Otherwise neutral-on-neutral is safe, and better with tonal contrast.
    const contrast = Math.abs(luminance(hexA) - luminance(hexB));
    return 0.82 + Math.min(0.15, contrast * 0.3);
  }

  if (neutralA || neutralB) {
    // One neutral anchoring one colour is the most reliable combination there is.
    const chromatic = neutralA ? b : a;
    return chromatic.s > 0.85 && chromatic.l > 0.55 ? 0.82 : 0.92;
  }

  const distance = hueDistance(a.h, b.h);
  const saturationLoad = (a.s + b.s) / 2;

  let base: number;
  if (distance <= 18) base = 0.86;          // monochrome / very close
  else if (distance <= 45) base = 0.78;     // analogous
  else if (distance <= 80) base = 0.48;     // awkward middle distance
  else if (distance <= 120) base = 0.58;    // triadic-ish, works when muted
  else if (distance <= 150) base = 0.52;
  else base = 0.72;                         // complementary

  // Muted tones forgive almost any hue relationship; saturated ones don't.
  const mutedBonus = saturationLoad < 0.4 ? 0.14 : saturationLoad > 0.75 ? -0.1 : 0;
  // Differing lightness helps two chromatic colours coexist.
  const lightnessSpread = Math.abs(a.l - b.l);
  const spreadBonus = Math.min(0.08, lightnessSpread * 0.2);

  return Math.max(0.1, Math.min(1, base + mutedBonus + spreadBonus));
}

/** The dominant colour of an item, used when a garment has several. */
export function primaryHex(colors: Array<{ hex: string }>): string | null {
  return colors.length > 0 ? colors[0].hex : null;
}

/**
 * A short human description of a palette, e.g. "mostly navy, grey and white".
 * Used in both the UI and the model context.
 */
export function describePalette(hexes: string[], limit = 3): string {
  const counts = new Map<string, number>();
  for (const hex of hexes) {
    const family = colorFamily(hex);
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  if (ranked.length === 0) return 'no colours recorded';
  if (ranked.length === 1) return ranked[0][0];
  return `${ranked.slice(0, -1).map((entry) => entry[0]).join(', ')} and ${ranked[ranked.length - 1][0]}`;
}

/** Named suggestions for what pairs well with a family — used for gap advice. */
export function partnersFor(family: string): string[] {
  const map: Record<string, string[]> = {
    navy: ['white', 'grey', 'tan', 'burgundy', 'olive'],
    black: ['white', 'grey', 'charcoal', 'cream'],
    charcoal: ['white', 'light grey', 'navy', 'burgundy'],
    grey: ['navy', 'white', 'black', 'blush'],
    white: ['navy', 'black', 'olive', 'tan'],
    cream: ['brown', 'olive', 'navy', 'tan'],
    beige: ['navy', 'white', 'brown', 'olive'],
    tan: ['navy', 'white', 'olive', 'brown'],
    brown: ['cream', 'beige', 'olive', 'navy'],
    olive: ['tan', 'cream', 'navy', 'brown'],
    burgundy: ['navy', 'grey', 'cream', 'charcoal'],
    green: ['cream', 'tan', 'navy'],
    blue: ['white', 'grey', 'tan'],
    red: ['navy', 'white', 'charcoal'],
  };
  return map[family] ?? ['white', 'navy', 'grey'];
}
