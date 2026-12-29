/** Relative luminance as WCAG defines it, from 0 for black to 1 for white. */
function luminance(hex: string): number {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
    const channel = Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  }, 0);
}

/** White up to the luminance where it still reaches 4.5:1, black above it, where black reaches 4.6:1 or more. */
export const textOn = (background: string) => (luminance(background) <= 0.1833 ? "#ffffff" : "#000000");
