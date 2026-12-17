import fs from "node:fs/promises";
import path from "node:path";

export interface StoredObjectMeta {
  key: string;
  sizeBytes: number;
  contentType: string;
  storedAt: string;
}

export interface ObjectStorageAdapter {
  putObject(key: string, body: Buffer | string, contentType?: string): Promise<StoredObjectMeta>;
  getObject(key: string): Promise<Buffer | null>;
  deleteObject(key: string): Promise<void>;
}

function normalizeSafeKey(key: string): string {
  const cleaned = key.replace(/\\/g, "/").replace(/^\/+/, "");
  if (cleaned.includes("..")) {
    throw new Error("Invalid object storage key: path traversal prohibited");
  }
  return cleaned;
}

export class LocalObjectStorage implements ObjectStorageAdapter {
  constructor(private readonly baseDir: string) {}

  private resolvePath(key: string): string {
    const safe = normalizeSafeKey(key);
    const full = path.resolve(this.baseDir, safe);
    const root = path.resolve(this.baseDir);
    if (!full.startsWith(root)) {
      throw new Error("Resolved storage path escapes base directory");
    }
    return full;
  }

  async putObject(
    key: string,
    body: Buffer | string,
    contentType = "application/json"
  ): Promise<StoredObjectMeta> {
    const target = this.resolvePath(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
    await fs.writeFile(target, buf);
    return {
      key: normalizeSafeKey(key),
      sizeBytes: buf.byteLength,
      contentType,
      storedAt: new Date().toISOString(),
    };
  }

  async getObject(key: string): Promise<Buffer | null> {
    const target = this.resolvePath(key);
    try {
      return await fs.readFile(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw err;
    }
  }

  async deleteObject(key: string): Promise<void> {
    const target = this.resolvePath(key);
    try {
      await fs.unlink(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }
}

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

/**
 * S3-compatible HTTP object storage adapter (MinIO / R2 / AWS S3 custom endpoint).
 * Requires OBJECT_STORAGE_ENDPOINT and credentials when OBJECT_STORAGE_DRIVER=s3.
 */
export class S3CompatibleObjectStorage implements ObjectStorageAdapter {
  constructor(private readonly config: S3StorageConfig) {
    if (!config.endpoint || !config.bucket) {
      throw new Error("S3 storage requires endpoint and bucket configuration");
    }
  }

  private buildUrl(key: string): string {
    const safe = normalizeSafeKey(key);
    return `${this.config.endpoint.replace(/\/$/, "")}/${this.config.bucket}/${safe}`;
  }

  async putObject(
    key: string,
    body: Buffer | string,
    contentType = "application/json"
  ): Promise<StoredObjectMeta> {
    const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
    const response = await fetch(this.buildUrl(key), {
      method: "PUT",
      headers: {
        "Content-Type": contentType,
        "x-amz-access-key": this.config.accessKey,
      },
      body: new Uint8Array(buf),
    });
    if (!response.ok) {
      throw new Error(`Object storage PUT failed with status ${response.status}`);
    }
    return {
      key: normalizeSafeKey(key),
      sizeBytes: buf.byteLength,
      contentType,
      storedAt: new Date().toISOString(),
    };
  }

  async getObject(key: string): Promise<Buffer | null> {
    const response = await fetch(this.buildUrl(key), {
      headers: {
        "x-amz-access-key": this.config.accessKey,
      },
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Object storage GET failed with status ${response.status}`);
    }
    const arr = await response.arrayBuffer();
    return Buffer.from(arr);
  }

  async deleteObject(key: string): Promise<void> {
    const response = await fetch(this.buildUrl(key), {
      method: "DELETE",
      headers: {
        "x-amz-access-key": this.config.accessKey,
      },
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`Object storage DELETE failed with status ${response.status}`);
    }
  }
}

export function createObjectStorage(options: {
  driver: "local" | "s3";
  localDir: string;
  endpoint?: string;
  bucket?: string;
  accessKey?: string;
  secretKey?: string;
}): ObjectStorageAdapter {
  if (options.driver === "s3" && options.endpoint && options.bucket) {
    return new S3CompatibleObjectStorage({
      endpoint: options.endpoint,
      bucket: options.bucket,
      accessKey: options.accessKey ?? "",
      secretKey: options.secretKey ?? "",
    });
  }
  return new LocalObjectStorage(options.localDir);
}
