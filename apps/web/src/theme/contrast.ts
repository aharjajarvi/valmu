// The WCAG contrast calculation is shared with the server since T-067, which refuses a custom theme
// with unreadable text (packages/schema/src/core/contrast.ts).
export { AA_TEXT, composite, contrastRatio, mixHex, parseHex, relativeLuminance, type Rgba, toHex } from '@valmu/schema/contrast';
