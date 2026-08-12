import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const rootDirectory = path.resolve(path.dirname(scriptPath), "..");
const defaultExtensionDirectory = path.join(rootDirectory, "extension");
const defaultDistDirectory = path.join(rootDirectory, "dist");
const utf8Flag = 0x0800;
const storedMethod = 0;
const dosTime = 0;
const dosDate = 0x0021;
const maximumClassicZipValue = 0xffffffff;

export async function createExtensionArchive({
  extensionDirectory = defaultExtensionDirectory,
  outputPath,
} = {}) {
  const resolvedExtensionDirectory = await fs.realpath(extensionDirectory);
  const manifest = JSON.parse(
    await fs.readFile(
      path.join(resolvedExtensionDirectory, "manifest.json"),
      "utf8",
    ),
  );
  const resolvedOutputPath = path.resolve(
    outputPath ||
      path.join(defaultDistDirectory, `light-quasar-v${manifest.version}.zip`),
  );
  const entries = await collectFiles(resolvedExtensionDirectory);
  if (entries.length === 0)
    throw new Error("The extension directory is empty.");
  if (entries.length > 0xffff) {
    throw new Error("Classic ZIP supports at most 65,535 extension files.");
  }

  const archive = createStoredZip(entries);
  await fs.mkdir(path.dirname(resolvedOutputPath), { recursive: true });
  await fs.writeFile(resolvedOutputPath, archive, { flush: true });
  return {
    bytes: archive.length,
    entries: entries.map((entry) => entry.name),
    outputPath: resolvedOutputPath,
    version: manifest.version,
  };
}

async function collectFiles(directory) {
  const entries = [];

  async function visit(currentDirectory, relativeDirectory = "") {
    const children = await fs.readdir(currentDirectory, {
      withFileTypes: true,
    });
    children.sort((left, right) => left.name.localeCompare(right.name, "en"));

    for (const child of children) {
      const absolutePath = path.join(currentDirectory, child.name);
      const relativePath = path.posix.join(
        relativeDirectory,
        child.name.replaceAll("\\", "/"),
      );
      if (child.isSymbolicLink()) {
        throw new Error(
          `Symlinks are not allowed in extension archives: ${relativePath}`,
        );
      }
      if (child.isDirectory()) {
        await visit(absolutePath, relativePath);
      } else if (child.isFile()) {
        entries.push({
          data: await fs.readFile(absolutePath),
          name: relativePath,
        });
      }
    }
  }

  await visit(directory);
  entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
  return entries;
}

function createStoredZip(entries) {
  const localRecords = [];
  const centralRecords = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const size = entry.data.length;
    if (size > maximumClassicZipValue || localOffset > maximumClassicZipValue) {
      throw new Error("The extension archive exceeds classic ZIP size limits.");
    }
    const checksum = crc32(entry.data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(utf8Flag, 6);
    localHeader.writeUInt16LE(storedMethod, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    const localRecord = Buffer.concat([localHeader, name, entry.data]);
    localRecords.push(localRecord);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(utf8Flag, 8);
    centralHeader.writeUInt16LE(storedMethod, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralRecords.push(Buffer.concat([centralHeader, name]));
    localOffset += localRecord.length;
  }

  const centralDirectory = Buffer.concat(centralRecords);
  if (
    centralDirectory.length > maximumClassicZipValue ||
    localOffset + centralDirectory.length > maximumClassicZipValue
  ) {
    throw new Error("The extension archive exceeds classic ZIP size limits.");
  }
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(localOffset, 16);
  endRecord.writeUInt16LE(0, 20);
  return Buffer.concat([...localRecords, centralDirectory, endRecord]);
}

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer)
    value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return value >>> 0;
});

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    const result = await createExtensionArchive();
    console.log(
      `Created ${result.outputPath} (${result.bytes} bytes, ${result.entries.length} files).`,
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.stack || error.message : String(error),
    );
    process.exitCode = 1;
  }
}
