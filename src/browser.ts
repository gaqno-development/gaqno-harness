import { spawn } from "node:child_process";

export function openInBrowser(url: string): void {
  if (!/^https?:/.test(url)) return;
  spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
