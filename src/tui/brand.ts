import { currentOrg } from "../org.js";
import { accent, bold, muted } from "../theme.js";

export const orgLabel = (): string => (currentOrg() ? muted(currentOrg()!) : "");

export const brandTitle = (): string => [`${accent("◆")} ${bold("GAQNO HARNESS")}`, orgLabel()].filter(Boolean).join(muted(" · "));
export const brandMark = (): string => [accent("◆"), orgLabel()].filter(Boolean).join(" ");
