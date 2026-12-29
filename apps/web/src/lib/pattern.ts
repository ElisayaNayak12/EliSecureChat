/*
 * The inside of a security envelope is printed with a dense pattern so nobody can read the
 * letter through the paper. Each chat gets its own, drawn from its safety number: both people
 * see the same pattern, and it changes if anyone's key does.
 */

const TILE = 240;

function digits(seed: string) {
  let i = 0;
  return (min: number, max: number) => {
    const n = Number(seed.slice(i, i + 3).padEnd(3, "5"));
    i = (i + 3) % Math.max(3, seed.length - 2);
    return min + (n / 999) * (max - min);
  };
}

/** A tiling lattice of interfering waves, like banknote guilloche. */
export function envelopePattern(seed: string, color: string): string {
  const next = digits(seed);
  const waves = 2 + Math.round(next(0, 1));
  const paths: string[] = [];
  for (let w = 0; w < waves; w++) {
    const vertical = w % 2 === 1;
    const lines = Math.round(next(9, 15));
    const cycles = Math.round(next(1, 4)); // whole cycles, so the tile repeats without a seam
    const amplitude = next(6, 20);
    const phase = next(0, Math.PI * 2);
    const drift = Math.round(next(0, 2));
    for (let l = 0; l < lines; l++) {
      const base = (l * TILE) / lines;
      const shift = (l / lines) * Math.PI * 2 * drift;
      let d = "";
      for (let s = 0; s <= 48; s++) {
        const along = (s * TILE) / 48;
        const across = base + Math.sin((along / TILE) * Math.PI * 2 * cycles + phase + shift) * amplitude;
        d += `${s ? "L" : "M"}${(vertical ? across : along).toFixed(1)} ${(vertical ? along : across).toFixed(1)}`;
      }
      paths.push(d);
    }
  }
  // Lines that wander past an edge are drawn again on the opposite side.
  const d = paths.join("");
  const copies = [[0, 0], [TILE, 0], [-TILE, 0], [0, TILE], [0, -TILE]].map(([x, y]) => `<use href="#p" x="${x}" y="${y}"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}"><defs><path id="p" d="${d}"/></defs><g fill="none" stroke="${color}" stroke-width=".8">${copies}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** Stable digits for things that have no safety number, such as groups. */
export function seedFrom(text: string): string {
  let out = "";
  let h = 2166136261;
  for (let round = 0; out.length < 60; round++) {
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i) ^ round, 16777619);
    out += String(h >>> 0).padStart(10, "0").slice(-5);
  }
  return out;
}
