import { readFileSync } from "node:fs";

/** the version of package.json, which lies one directory above src/ and dist/ */
export function packageVersion(packageFile: URL = new URL("../package.json", import.meta.url)): string {
  let version: unknown;
  try {
    version = (JSON.parse(readFileSync(packageFile, "utf8")) as { version?: unknown }).version;
  } catch (error: unknown) {
    throw new Error(`the version cannot be read from package.json: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof version !== "string" || version.length === 0) {
    throw new Error("package.json has no version");
  }
  return version;
}
