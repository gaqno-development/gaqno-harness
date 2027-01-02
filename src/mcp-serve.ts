import { relay } from "./mcp-relay.js";

const valueOf = (flag: string): string => process.argv[process.argv.indexOf(flag) + 1];

if (await relay(valueOf("--central"), valueOf("--allow").split(","))) process.exit(0);
await import("./cli.js");
