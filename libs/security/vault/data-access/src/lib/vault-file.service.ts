import { inject, Injectable } from '@angular/core';

import { VaultService } from './vault.service';

/** Spec 1.196 §5.4: an encrypted document file may be at most 25 MB. */
export const VAULT_FILE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Encrypted document files in the private bucket (`tenant/{tenantId}/vault/{vaultKey}/{fileId}`),
 * moved through 5-minute signed URLs from the `vault` callable. Only ciphertext passes through here.
 */
@Injectable({ providedIn: 'root' })
export class VaultFileService {
  private readonly vaultService = inject(VaultService);

  /** Uploads the ciphertext; sends exactly the headers the signed PUT URL was issued for. */
  public async upload(vaultKey: string, fileId: string, cipher: Blob): Promise<void> {
    if (cipher.size > VAULT_FILE_MAX_BYTES) throw new Error(`VaultFileService.upload: file exceeds ${VAULT_FILE_MAX_BYTES} bytes`);
    const { url, headers } = await this.vaultService.fileUrl(vaultKey, fileId, 'put', cipher.size);
    const res = await fetch(url, { method: 'PUT', headers: headers ?? { 'Content-Type': 'application/octet-stream' }, body: cipher });
    if (!res.ok) throw new Error(`VaultFileService.upload: storage answered ${res.status}`);
  }

  /** Downloads the ciphertext of one file. */
  public async download(vaultKey: string, fileId: string): Promise<Blob> {
    const { url } = await this.vaultService.fileUrl(vaultKey, fileId, 'get');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`VaultFileService.download: storage answered ${res.status}`);
    return res.blob();
  }
}
