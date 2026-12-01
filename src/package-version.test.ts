import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { packageVersion } from "./package-version.js";

function withPackageFile(content: string | undefined, run: (file: URL) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "package-version-"));
  try {
    const file = join(directory, "package.json");
    if (content !== undefined) writeFileSync(file, content);
    run(pathToFileURL(file));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("packageVersion defaults to the version of the package.json of this project", () => {
  const expected = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  assert.match(expected, /^\d+\.\d+\.\d+/);
  assert.equal(packageVersion(), expected);
});

test("packageVersion reads the version of the given file", () => {
  withPackageFile('{"name":"x","version":"7.8.9"}', (file) => assert.equal(packageVersion(file), "7.8.9"));
});

test("packageVersion fails loudly without a readable version", () => {
  withPackageFile('{"name":"x"}', (file) => assert.throws(() => packageVersion(file), /package\.json has no version/));
  withPackageFile("not json", (file) => assert.throws(() => packageVersion(file), /the version cannot be read from package\.json/));
  withPackageFile(undefined, (file) => assert.throws(() => packageVersion(file), /the version cannot be read from package\.json/));
});
