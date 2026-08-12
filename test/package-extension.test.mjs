import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createExtensionArchive } from "../scripts/package-extension.mjs";

const rootDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const extensionDirectory = path.join(rootDirectory, "extension");

test("extension packaging is deterministic and puts loadable files at the archive root", async () => {
  const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "light-quasar-package-test-"),
  );
  try {
    const firstPath = path.join(temporaryDirectory, "first.zip");
    const secondPath = path.join(temporaryDirectory, "second.zip");
    const first = await createExtensionArchive({
      extensionDirectory,
      outputPath: firstPath,
    });
    const second = await createExtensionArchive({
      extensionDirectory,
      outputPath: secondPath,
    });
    const firstBytes = await fs.readFile(firstPath);
    const secondBytes = await fs.readFile(secondPath);
    assert.deepEqual(firstBytes, secondBytes);
    assert.deepEqual(first.entries, [
      "manifest.json",
      "src/content.js",
      "src/optimizer-core.js",
      "src/styles.css",
    ]);
    assert.deepEqual(second.entries, first.entries);

    const archived = readStoredZip(firstBytes);
    for (const name of first.entries) {
      assert.deepEqual(
        archived.get(name),
        await fs.readFile(path.join(extensionDirectory, ...name.split("/"))),
      );
    }
    assert.ok(archived.has("manifest.json"));
    assert.ok(
      ![...archived.keys()].some((name) => name.startsWith("extension/")),
    );
  } finally {
    await fs.rm(temporaryDirectory, { force: true, recursive: true });
  }
});

function readStoredZip(archive) {
  const entries = new Map();
  let offset = 0;
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const method = archive.readUInt16LE(offset + 8);
    const size = archive.readUInt32LE(offset + 18);
    const nameLength = archive.readUInt16LE(offset + 26);
    const extraLength = archive.readUInt16LE(offset + 28);
    assert.equal(method, 0);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = archive
      .subarray(nameStart, nameStart + nameLength)
      .toString("utf8");
    entries.set(name, archive.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  assert.equal(archive.readUInt32LE(offset), 0x02014b50);
  return entries;
}
