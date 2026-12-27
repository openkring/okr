import { Injectable, signal } from '@angular/core';

/**
 * «Zur Unterschrift senden» in the wizard: the contract is saved, and its page takes over. Kept in memory only, so that a
 * reloaded page or a link never starts it.
 */
@Injectable({ providedIn: 'root' })
export class ContractSendRequest {
  private readonly request = signal<{ contractKey: string; docKey: string } | undefined>(undefined);

  public set(contractKey: string, docKey: string): void {
    this.request.set({ contractKey, docKey });
  }

  /** The file of this contract that is to be sent, '' when there is none. */
  public docKeyFor(contractKey: string): string {
    const request = this.request();
    return request?.contractKey === contractKey ? request.docKey : '';
  }

  public clear(): void {
    this.request.set(undefined);
  }
}
