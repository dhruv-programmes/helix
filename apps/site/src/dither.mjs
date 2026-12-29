// The usual 8 by 8 pattern that turns shades into dots.
export const BAYER = [0, 1, 2].reduce(
  (m) => [
    ...m.map((row) => [...row.map((v) => 4 * v), ...row.map((v) => 4 * v + 2)]),
    ...m.map((row) => [...row.map((v) => 4 * v + 3), ...row.map((v) => 4 * v + 1)]),
  ],
  [[0]],
);
/** Dots that thin out from the top right corner, in a strip that stays above the words. The style sheet colours them. */
export function ditherSvg({ width = 720, height = 60, cell = 10 } = {}) {
  let circles = "";
  for (let row = 0; row * cell < height; row++)
    for (let column = 0; column * cell < width; column++) {
      const [x, y] = [column * cell + cell / 2, row * cell + cell / 2];
      const shade = Math.max(0, 1 - Math.hypot((width - x) / 8.5, y) / 84) ** 1.2;
      if (shade > (BAYER[row % 8][column % 8] + 0.5) / 64) circles += `<circle cx="${x}" cy="${y}" r="1.7"/>`;
    }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${circles}</svg>`;
}
