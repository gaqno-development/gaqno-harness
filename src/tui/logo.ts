import { gradientText } from "../theme.js";

const GLYPHS: Record<string, [string, string, string]> = {
  G: ["█▀▀▀", "█ ▀█", "▀▀▀▀"],
  A: ["▄▀▀▄", "█▀▀█", "▀  ▀"],
  Q: ["█▀▀█", "█  █", "▀▀▀▄"],
  N: ["█▄ █", "█ ▀█", "▀  ▀"],
  O: ["█▀▀█", "█  █", "▀▀▀▀"],
  H: ["█  █", "█▀▀█", "▀  ▀"],
  R: ["█▀▀▄", "█▀▀▄", "▀  ▀"],
  E: ["█▀▀▀", "█▀▀ ", "▀▀▀▀"],
  S: ["█▀▀▀", "▀▀▀█", "▀▀▀▀"],
};

const word = (text: string, row: number): string => [...text].map((ch) => GLYPHS[ch][row]).join(" ");
export const LOGO_ROWS = [0, 1, 2].map((row) => ({ brand: word("GAQNO", row), name: word("HARNESS", row) }));

export const logoLines = (shine?: number): string[] => LOGO_ROWS.map(({ brand, name }) => ` ${gradientText(brand, shine)}   ${name}`);

export const compactLogoLines = (shine?: number): string[] => LOGO_ROWS.map(({ brand }) => ` ${gradientText(brand, shine)}`);

export const LOGO_WIDTH = LOGO_ROWS[0].brand.length + LOGO_ROWS[0].name.length + 4;
