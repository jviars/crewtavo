/**
 * Cloud Storage behind the supabase-js `db.storage` surface the codebase uses.
 *
 * Buckets: the Supabase bucket `files` maps to the Firebase default bucket with the
 * same object paths (`<company_id>/<folder>/…`); the `backups` bucket maps to the
 * same bucket under the `backups/` prefix (see services/backups.ts — the pg_dump-style
 * backup itself is replaced by a Firestore export, AUDIT.md).
 *
 * Methods mirror @supabase/storage-js 2.118 (StorageFileApi): upload, uploadToSignedUrl,
 * createSignedUploadUrl, update, move, copy, createSignedUrl(s), info, exists,
 * getPublicUrl, remove, list, download (with .asStream()). The browser's tus resumable
 * uploads go through the compat /storage/v1/upload/resumable endpoints (lib/firegateway.ts),
 * which use the same token scheme as createSignedUploadUrl here.
 */
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import type { Bucket, File } from "@google-cloud/storage";
import { firebaseBucket } from "./firebase.js";
import type { FireDb } from "./firedb.js";
import type { FireResult } from "./firedb.js";

type FileBody = ArrayBuffer | ArrayBufferView | Blob | Buffer | File | FormData | NodeJS.ReadableStream | ReadableStream<Uint8Array> | URLSearchParams | string;

async function toBuffer(body: FileBody): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  if (body instanceof FormData) {
    const first = [...body.values()][0];
    if (first instanceof Blob) return Buffer.from(await first.arrayBuffer());
    return Buffer.from(String(first ?? ""));
  }
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  // Node Readable stream.
  const chunks: Buffer[] = [];
  for await (const chunk of body as NodeJS.ReadableStream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function storageError(message: string, statusCode = "400"): { message: string; statusCode: string } {
  return { message, statusCode };
}

/** A download result that is awaitable ({data: Blob}) and has .asStream(). */
class FireDownload implements PromiseLike<FireResult<Blob>> {
  constructor(
    private run: () => Promise<FireResult<Blob>>,
    private runStream: () => Promise<FireResult<ReadableStream<Uint8Array>>>,
  ) {}
  then<TResult1 = FireResult<Blob>, TResult2 = never>(
    onfulfilled?: ((value: FireResult<Blob>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled, onrejected);
  }
  catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<FireResult<Blob> | TResult> {
    return this.run().catch(onrejected);
  }
  finally(onfinally?: (() => void) | null): Promise<FireResult<Blob>> {
    return this.run().finally(onfinally);
  }
  asStream(): FireStreamDownload {
    return new FireStreamDownload(this.runStream);
  }
}

class FireStreamDownload implements PromiseLike<FireResult<ReadableStream<Uint8Array>>> {
  constructor(private run: () => Promise<FireResult<ReadableStream<Uint8Array>>>) {}
  then<TResult1 = FireResult<ReadableStream<Uint8Array>>, TResult2 = never>(
    onfulfilled?: ((value: FireResult<ReadableStream<Uint8Array>>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled, onrejected);
  }
  catch<TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null): Promise<FireResult<ReadableStream<Uint8Array>> | TResult> {
    return this.run().catch(onrejected);
  }
  finally(onfinally?: (() => void) | null): Promise<FireResult<ReadableStream<Uint8Array>>> {
    return this.run().finally(onfinally);
  }
}

export interface FileObjectLike {
  name: string;
  id: string | null;
  updated_at: string | null;
  created_at: string | null;
  last_accessed_at: string | null;
  metadata: { size: number; mimetype: string; cacheControl?: string } | null;
}

export class FireStorageBucket {
  private db: FireDb;
  private bucket: Bucket;
  private prefix: string;
  readonly bucketId: string;

  constructor(db: FireDb, bucketId: string) {
    this.db = db;
    this.bucket = firebaseBucket(db.env);
    this.bucketId = bucketId;
    this.prefix = bucketId === "backups" ? "backups/" : "";
  }

  private file(path: string): File {
    return this.bucket.file(`${this.prefix}${path}`);
  }

  async upload(
    path: string,
    fileBody: FileBody,
    options?: { contentType?: string; cacheControl?: string; upsert?: boolean; contentEncoding?: string },
  ): Promise<FireResult<{ id: string; path: string; fullPath: string }>> {
    const file = this.file(path);
    if (options?.upsert !== true) {
      const [exists] = await file.exists();
      if (exists) return { data: null, error: storageError("The resource already exists", "409") };
    }
    try {
      const buffer = await toBuffer(fileBody);
      await file.save(buffer, {
        contentType: options?.contentType,
        metadata: { cacheControl: options?.cacheControl, contentEncoding: options?.contentEncoding },
      });
      return { data: { id: path, path, fullPath: `${this.bucketId}/${path}` }, error: null };
    } catch (e) {
      return { data: null, error: storageError(e instanceof Error ? e.message : "Upload failed", "500") };
    }
  }

  async update(path: string, fileBody: FileBody, options?: { contentType?: string; cacheControl?: string }): Promise<FireResult<{ id: string; path: string; fullPath: string }>> {
    return this.upload(path, fileBody, { ...options, upsert: true });
  }

  async uploadToSignedUrl(
    path: string,
    token: string,
    fileBody: FileBody,
    options?: { contentType?: string },
  ): Promise<FireResult<{ path: string; fullPath: string }>> {
    // The token is a signed upload URL issued by createSignedUploadUrl (stored in Firestore).
    const doc = await this.db.firestore.collection("upload_tokens").doc(token).get();
    if (!doc.exists) return { data: null, error: storageError("That upload link has expired.", "403") };
    const rec = doc.data() as { path?: string };
    if (rec.path && rec.path !== path) return { data: null, error: storageError("That upload link is for a different file.", "403") };
    const buffer = await toBuffer(fileBody);
    const res = await fetch(doc.data()?.signedUrl as string, {
      method: "PUT",
      headers: { "content-type": options?.contentType ?? "application/octet-stream" },
      body: buffer as unknown as BodyInit,
    });
    if (!res.ok) return { data: null, error: storageError(`Upload failed (${res.status}).`, String(res.status)) };
    return { data: { path, fullPath: `${this.bucketId}/${path}` }, error: null };
  }

  async createSignedUploadUrl(
    path: string,
    options?: { upsert?: boolean },
  ): Promise<FireResult<{ signedUrl: string; token: string; path: string }>> {
    const file = this.file(path);
    const [url] = await file.getSignedUrl({ version: "v4", action: "resumable", expires: Date.now() + 60 * 60 * 1000 });
    const token = randomUUID();
    await this.db.firestore.collection("upload_tokens").doc(token).set({
      path,
      signedUrl: url,
      upsert: options?.upsert ?? false,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });
    return { data: { signedUrl: url, token, path }, error: null };
  }

  download(path: string): FireDownload {
    const run = async (): Promise<FireResult<Blob>> => {
      try {
        const [buffer] = await this.file(path).download();
        return { data: new Blob([buffer as unknown as BlobPart]), error: null };
      } catch {
        return { data: null, error: storageError("That file doesn't exist.", "404") };
      }
    };
    const runStream = async (): Promise<FireResult<ReadableStream<Uint8Array>>> => {
      const [exists] = await this.file(path).exists();
      if (!exists) return { data: null, error: storageError("That file doesn't exist.", "404") };
      const nodeStream = this.file(path).createReadStream();
      return { data: Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, error: null };
    };
    return new FireDownload(run, runStream);
  }

  async list(
    path = "",
    options?: { search?: string; limit?: number; offset?: number; sortBy?: { column: "name" | "created_at" | "updated_at"; order?: "asc" | "desc" } },
  ): Promise<FireResult<FileObjectLike[]>> {
    const prefix = `${this.prefix}${path ? `${path}/` : ""}`;
    const [files] = await this.bucket.getFiles({ prefix, maxResults: options?.limit ?? 100 });
    let objects = files.map((f) => ({
      name: f.name.slice(prefix.length).split("/")[0] ?? f.name,
      id: f.name,
      updated_at: f.metadata.updated ? new Date(f.metadata.updated as string).toISOString() : null,
      created_at: f.metadata.timeCreated ? new Date(f.metadata.timeCreated as string).toISOString() : null,
      last_accessed_at: null,
      metadata: {
        size: Number(f.metadata.size ?? 0),
        mimetype: (f.metadata.contentType as string) ?? "application/octet-stream",
        cacheControl: f.metadata.cacheControl as string | undefined,
      },
    }));
    if (options?.search) objects = objects.filter((o) => o.name.includes(options.search!));
    if (options?.sortBy) {
      const { column, order } = options.sortBy;
      const dir = order === "desc" ? -1 : 1;
      objects.sort((a, b) => {
        const av = (a as unknown as Record<string, string | null>)[column] ?? "";
        const bv = (b as unknown as Record<string, string | null>)[column] ?? "";
        return av < bv ? -dir : av > bv ? dir : 0;
      });
    }
    if (options?.offset) objects = objects.slice(options.offset);
    return { data: objects, error: null };
  }

  async remove(paths: string[]): Promise<FireResult<FileObjectLike[]>> {
    const removed: FileObjectLike[] = [];
    for (const path of paths) {
      try {
        await this.file(path).delete({ ignoreNotFound: true });
        removed.push({ name: path.split("/").pop() ?? path, id: path, updated_at: null, created_at: null, last_accessed_at: null, metadata: null });
      } catch (e) {
        return { data: null, error: storageError(e instanceof Error ? e.message : "Couldn't delete that file.", "500") };
      }
    }
    return { data: removed, error: null };
  }

  async move(fromPath: string, toPath: string): Promise<FireResult<{ message: string }>> {
    try {
      await this.file(fromPath).move(this.file(toPath));
      return { data: { message: "Moved." }, error: null };
    } catch (e) {
      return { data: null, error: storageError(e instanceof Error ? e.message : "Couldn't move that file.", "500") };
    }
  }

  async copy(fromPath: string, toPath: string): Promise<FireResult<{ path: string }>> {
    try {
      await this.file(fromPath).copy(this.file(toPath));
      return { data: { path: toPath }, error: null };
    } catch (e) {
      return { data: null, error: storageError(e instanceof Error ? e.message : "Couldn't copy that file.", "500") };
    }
  }

  async createSignedUrl(
    path: string,
    expiresIn: number,
    options?: { download?: boolean | string },
  ): Promise<FireResult<{ signedUrl: string }>> {
    try {
      const [url] = await this.file(path).getSignedUrl({
        version: "v4",
        action: "read",
        expires: Date.now() + expiresIn * 1000,
        ...(options?.download ? { responseDisposition: typeof options.download === "string" ? options.download : "attachment" } : {}),
      });
      return { data: { signedUrl: url }, error: null };
    } catch (e) {
      return { data: null, error: storageError(e instanceof Error ? e.message : "Couldn't sign that link.", "500") };
    }
  }

  async createSignedUrls(
    paths: string[],
    expiresIn: number,
  ): Promise<FireResult<{ error: string | null; path: string; signedUrl: string }[]>> {
    const out: { error: string | null; path: string; signedUrl: string }[] = [];
    for (const path of paths) {
      const made = await this.createSignedUrl(path, expiresIn);
      out.push({ error: made.error ? made.error.message : null, path, signedUrl: made.data?.signedUrl ?? "" });
    }
    return { data: out, error: null };
  }

  getPublicUrl(path: string): { data: { publicUrl: string } } {
    return { data: { publicUrl: `https://storage.googleapis.com/${this.bucket.name}/${this.prefix}${path}` } };
  }

  async info(path: string): Promise<FireResult<{ id: string; version: string; name: string; bucket_id: string; created_at: string; size: number; contentType?: string; metadata: Record<string, unknown> }>> {
    try {
      const [metadata] = await this.file(path).getMetadata();
      return {
        data: {
          id: path,
          version: (metadata.generation as string) ?? "1",
          name: path.split("/").pop() ?? path,
          bucket_id: this.bucketId,
          created_at: metadata.timeCreated ? new Date(metadata.timeCreated as string).toISOString() : "",
          size: Number(metadata.size ?? 0),
          contentType: metadata.contentType as string | undefined,
          metadata: { mimetype: metadata.contentType, size: Number(metadata.size ?? 0), cacheControl: metadata.cacheControl },
        },
        error: null,
      };
    } catch {
      return { data: null, error: storageError("That file doesn't exist.", "404") };
    }
  }

  async exists(path: string): Promise<FireResult<boolean>> {
    const [exists] = await this.file(path).exists();
    return { data: exists, error: null };
  }

  async purgeCache(): Promise<FireResult<null>> {
    // Cloud Storage has no per-object CDN purge in this setup; uploads are versioned by
    // unique names, so cached copies can't go stale. Kept for API compatibility.
    return { data: null, error: null };
  }
}

export class FireStorage {
  constructor(private db: FireDb) {}
  from(bucketId: string): FireStorageBucket {
    return new FireStorageBucket(this.db, bucketId);
  }
}
