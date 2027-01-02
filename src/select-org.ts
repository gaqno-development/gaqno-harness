import { checkOrgName, currentOrg, takeOrgFlag } from "./org.js";

try {
  const { org, args } = takeOrgFlag(process.argv.slice(2));
  process.argv.splice(2, process.argv.length, ...args);
  if (org) process.env.HARNESS_ORG = org;
  if (currentOrg()) checkOrgName(currentOrg());
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
