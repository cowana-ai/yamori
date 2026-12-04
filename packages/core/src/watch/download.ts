import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface DownloadAsset {
  label: string;
  url: string;
  bytes: number;
  sha256: string;
}

export interface DownloadOptions {
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
  onProgress?: (received: number, total: number) => void;
}

export class ChecksumError extends Error {
  override name = 'ChecksumError';
}

export async function downloadChecked(
  asset: DownloadAsset,
  destination: string,
  { fetch: fetcher = globalThis.fetch, signal, onProgress }: DownloadOptions,
): Promise<void> {
  const response = await fetcher(asset.url, { redirect: 'follow', ...(signal ? { signal } : {}) });
  if (!response.ok || !response.body) throw new Error(`The ${asset.label} download failed (HTTP ${response.status}).`);
  const body = response.body as unknown as AsyncIterable<Uint8Array>;
  const hash = crypto.createHash('sha256');
  let received = 0;
  async function* chunks() {
    for await (const chunk of body) {
      received += chunk.length;
      if (received > asset.bytes) throw new ChecksumError(`The ${asset.label} download exceeded its expected size.`);
      hash.update(chunk);
      yield chunk;
      onProgress?.(received, asset.bytes);
    }
  }
  await pipeline(Readable.from(chunks()), fs.createWriteStream(destination, { flags: 'wx' }), signal ? { signal } : {});
  if (received !== asset.bytes || hash.digest('hex') !== asset.sha256) {
    throw new ChecksumError(
      `The downloaded ${asset.label} did not match its expected size or checksum. Nothing was kept.`,
    );
  }
}
