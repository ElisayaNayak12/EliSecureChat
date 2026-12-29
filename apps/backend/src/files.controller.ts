import { createReadStream, createWriteStream, rmSync } from "fs";
import { join } from "path";
import { Transform } from "stream";
import { pipeline } from "stream/promises";
import { Controller, Get, Inject, NotFoundException, Param, PayloadTooLargeException, Post, Req, StreamableFile } from "@nestjs/common";
import type { Request } from "express";
import { type DeviceAuth, Me } from "./common/auth.guard";
import { config } from "./common/config";
import { newToken, rateLimit } from "./common/security";
import { Store } from "./store/store";

const USER_QUOTA = 2 * 1024 ** 3;

/** Stores opaque encrypted bytes. Names, types and keys never reach the server. */
@Controller("files")
export class FilesController {
  constructor(@Inject(Store) private readonly store: Store) {}

  @Post()
  async upload(@Me() auth: DeviceAuth, @Req() req: Request) {
    rateLimit(`file:${auth.userId}`, 120, 3600);
    if (this.store.blobUsage(auth.userId) > USER_QUOTA) throw new PayloadTooLargeException("STORAGE_FULL");
    const id = newToken();
    const path = join(this.store.blobDir, id);
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > config.maxFileBytes) done(new PayloadTooLargeException("FILE_TOO_LARGE"));
        else done(null, chunk);
      },
    });
    try {
      await pipeline(req, limit, createWriteStream(path, { flags: "wx" }));
    } catch (err) {
      rmSync(path, { force: true });
      throw err;
    }
    this.store.addBlob(id, auth.userId, size);
    return { id };
  }

  @Get(":id")
  download(@Param("id") id: string) {
    // Looked up in the database first, so the path can only be an id this server created.
    const blob = this.store.blob(id);
    if (!blob) throw new NotFoundException("FILE_NOT_FOUND");
    return new StreamableFile(createReadStream(join(this.store.blobDir, blob.id)), {
      length: blob.size,
      type: "application/octet-stream",
    });
  }
}
