import { gradientText } from "../theme.js";

/** As letras do logo em três linhas de meio bloco, os mesmos glifos das barras de progresso. */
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
/** GAQNO em destaque e HARNESS neutro: duas palavras, uma marca. */
export const LOGO_ROWS = [0, 1, 2].map((row) => ({ brand: word("GAQNO", row), name: word("HARNESS", row) }));

/** O logo de toda tela. `shine` é a coluna por onde passa o brilho; sem ela, ele fica parado. */
export const logoLines = (shine?: number): string[] => LOGO_ROWS.map(({ brand, name }) => ` ${gradientText(brand, shine)}   ${name}`);

/** A mesma marca onde as duas palavras não cabem lado a lado. */
export const compactLogoLines = (shine?: number): string[] => LOGO_ROWS.map(({ brand }) => ` ${gradientText(brand, shine)}`);

export const LOGO_WIDTH = LOGO_ROWS[0].brand.length + LOGO_ROWS[0].name.length + 4;
