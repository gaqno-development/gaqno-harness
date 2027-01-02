import { currentOrg } from "../org.js";
import { accent, bold, muted, warn } from "../theme.js";
import { oneLine } from "./text.js";

export interface LinkedPlaces {
  org?: string;
  board?: string;
}

export const orgLabel = (): string => (currentOrg() ? muted(currentOrg()!) : "");

export function linkedLabel({ org, board }: LinkedPlaces): string {
  const pulls = org ? `${muted("organização")} ${bold(oneLine(org))}` : warn("sem organização: /connect");
  return [pulls, board ? muted(oneLine(board)) : warn("sem quadro: /connect")].join(muted(" · "));
}

export const brandTitle = (): string => [`${accent("◆")} ${bold("GAQNO HARNESS")}`, orgLabel()].filter(Boolean).join(muted(" · "));
export const brandMark = (): string => [accent("◆"), orgLabel()].filter(Boolean).join(" ");
