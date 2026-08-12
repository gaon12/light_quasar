import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const extensionRoot = path.join(projectRoot, "extension");
const manifest = JSON.parse(
  await readFile(path.join(extensionRoot, "manifest.json"), "utf8"),
);
const packageJson = JSON.parse(
  await readFile(path.join(projectRoot, "package.json"), "utf8"),
);

test("manifest uses MV3 with the minimum host-only content-script surface", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, undefined);
  assert.deepEqual(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts.length, 1);

  const [contentScript] = manifest.content_scripts;
  assert.equal(contentScript.run_at, "document_start");
  assert.deepEqual(contentScript.matches, [
    "https://quasarzone.com/*",
    "https://www.quasarzone.com/*",
  ]);
});

test("every manifest content-script asset exists inside the extension", async () => {
  const [contentScript] = manifest.content_scripts;
  const assets = [...contentScript.css, ...contentScript.js];

  for (const asset of assets) {
    const resolved = path.resolve(extensionRoot, asset);
    assert.equal(
      path.relative(extensionRoot, resolved).startsWith(".."),
      false,
    );
    await access(resolved);
  }
});

test("package and extension versions stay synchronized", () => {
  assert.equal(manifest.version, packageJson.version);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(manifest.description.length <= 132);
});
