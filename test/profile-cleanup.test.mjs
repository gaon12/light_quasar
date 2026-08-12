import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { removeOwnedProfileDirectory } from "../scripts/profile.mjs";

test("profile cleanup removes only its own temporary browser directory", async () => {
  const ownedDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "light-quasar-cleanup-test-"),
  );
  await removeOwnedProfileDirectory(ownedDirectory);
  await assert.rejects(fs.access(ownedDirectory));

  const unownedDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "unowned-test-"),
  );
  try {
    await assert.rejects(
      removeOwnedProfileDirectory(unownedDirectory),
      /Refusing to remove an unowned browser profile/,
    );
    await fs.access(unownedDirectory);
  } finally {
    await fs.rm(unownedDirectory, { force: true, recursive: true });
  }
});
