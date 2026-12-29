import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Config } from "./config.ts";

/** Private object storage. Keys look like "<workspaceId>/<kind>/<id>" and never come from user input. */
export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** Null when the object does not exist. */
  get(key: string): Promise<{ stream: Readable; size: number } | null>;
  delete(key: string): Promise<void>;
  /** Rejects with the reason when files cannot be kept. */
  check(): Promise<void>;
}

const KEY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)+$/;
function assertKey(key: string) {
  if (!KEY.test(key) || key.includes("..")) throw new Error(`Invalid storage key: ${key}`);
}

class FileStorage implements Storage {
  constructor(private readonly root: string) {}
  private path(key: string) {
    assertKey(key);
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) throw new Error("Storage key escapes its root");
    return path;
  }
  async put(key: string, body: Buffer) {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    // Write then rename, so a crash cannot leave a half-written object under its final name.
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, body);
    await rename(temporary, path);
  }
  async get(key: string) {
    const path = this.path(key);
    const info = await stat(path).catch(() => null);
    return info?.isFile() ? { stream: createReadStream(path), size: info.size } : null;
  }
  async delete(key: string) {
    const path = this.path(key);
    await rm(path, { force: true });
    const folder = dirname(path);
    if (folder !== this.root && (await readdir(folder).catch(() => ["x"])).length === 0)
      await rmdir(folder).catch(() => {});
  }
  async check() {
    // Only writing proves it: the folder may belong to another user, be mounted read-only or be on a full disk.
    const file = resolve(this.root, `.check-${randomUUID()}`);
    await mkdir(this.root, { recursive: true });
    await writeFile(file, "HELIX").finally(() => rm(file, { force: true }));
  }
}

class S3Storage implements Storage {
  private readonly client: S3Client;
  constructor(
    private readonly bucket: string,
    s3: Config["s3"],
  ) {
    this.client = new S3Client({
      region: s3.region,
      forcePathStyle: s3.forcePathStyle,
      ...(s3.endpoint ? { endpoint: s3.endpoint } : {}),
      ...(s3.accessKeyId && s3.secretAccessKey
        ? { credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey } }
        : {}),
    });
  }
  async put(key: string, body: Buffer, contentType: string) {
    assertKey(key);
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }
  async get(key: string) {
    assertKey(key);
    try {
      const object = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return object.Body ? { stream: object.Body as Readable, size: object.ContentLength ?? 0 } : null;
    } catch (error) {
      if (error instanceof NoSuchKey) return null;
      throw error;
    }
  }
  async delete(key: string) {
    assertKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async check() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }
}

export function createStorage(config: Config): Storage {
  if (config.storageUrl.startsWith("s3://"))
    return new S3Storage(config.storageUrl.slice("s3://".length).replace(/\/$/, ""), config.s3);
  if (config.storageUrl.startsWith("file:")) return new FileStorage(resolve(config.storageUrl.slice("file:".length)));
  throw new Error("STORAGE_URL must start with file: or s3://");
}
