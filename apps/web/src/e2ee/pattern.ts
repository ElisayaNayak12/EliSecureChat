/**
 * The "Private pattern" wallpaper: like the print inside a security envelope, drawn from this chat's 60-digit security
 * code. Both people see the same pattern, and it changes if anyone's keys do.
 */
const TILE = 240;

export function securityPattern(code: string): string {
  const seed = code.replace(/\D/g, "");
  let i = 0;
  const next = (min: number, max: number) => {
    const n = Number(seed.slice(i, i + 3).padEnd(3, "5"));
    i = (i + 3) % Math.max(3, seed.length - 2);
    return min + (n / 999) * (max - min);
  };
  let d = "";
  const waves = 2 + Math.round(next(0, 1));
  for (let w = 0; w < waves; w++) {
    const vertical = w % 2 === 1;
    const lines = Math.round(next(9, 15));
    const cycles = Math.round(next(1, 4)); // whole cycles, so the tile repeats without a seam
    const amplitude = next(6, 20);
    const phase = next(0, Math.PI * 2);
    const drift = Math.round(next(0, 2));
    for (let l = 0; l < lines; l++) {
      for (let s = 0; s <= 48; s++) {
        const along = (s * TILE) / 48;
        const across = (l * TILE) / lines + Math.sin((along / TILE + (l / lines) * drift) * Math.PI * 2 * (cycles || 1) + phase) * amplitude;
        d += `${s ? "L" : "M"}${(vertical ? across : along).toFixed(1)} ${(vertical ? along : across).toFixed(1)}`;
      }
    }
  }
  const copies = [[0, 0], [TILE, 0], [-TILE, 0], [0, TILE], [0, -TILE]].map(([x, y]) => `<use href="#p" x="${x}" y="${y}"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}"><defs><path id="p" d="${d}"/></defs><g fill="none" stroke="#7d8f86" stroke-opacity=".3" stroke-width=".8">${copies}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
