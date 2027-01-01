import crypto from 'node:crypto';
import path from 'node:path';

export function computeSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function resolveConfinedPath(baseDir: string, untrustedSegment: string): string {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, untrustedSegment);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Geçersiz dosya yolu: dizin sınırı aşıldı.');
  }
  return resolved;
}
