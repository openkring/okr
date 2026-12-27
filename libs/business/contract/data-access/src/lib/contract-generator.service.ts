import { Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp } from '@okr/shared-config';
import { ContractBase, GenerateContractRequest, GenerateContractResponse, GenerateInput } from '@okr/business-contract-util';

/** the server takes up to two minutes; the client waits a little longer */
const TIMEOUT_MS = 130_000;

/** Generates a contract from a template on the server (spec 1.246). Errors reach the caller unchanged, see `wizardProblem`. */
@Injectable({ providedIn: 'root' })
export class ContractGeneratorService {
  private readonly functions = getFunctions(activeFirebaseApp(), 'europe-west6');

  /** Renders the document without storing it in a contract. The returned link is valid for ten minutes. */
  public async preview(input: GenerateInput, format: 'pdf' | 'docx', baseDocKey?: string): Promise<GenerateContractResponse> {
    return this.generate({ ...input, purpose: 'preview', format, ...(baseDocKey ? { baseDocKey } : {}) });
  }

  /**
   * Saves the document in the contract. A repeated call with the same `docKey` stores it once. `replaced` is for a new
   * version: the file it replaces, and the contract as the user saw it.
   */
  public async save(input: GenerateInput, contractKey: string, docKey: string, replaced?: { baseDocKey: string; base: ContractBase }): Promise<GenerateContractResponse> {
    return this.generate({ ...input, purpose: 'save', contractKey, docKey, ...replaced });
  }

  private async generate(request: GenerateContractRequest): Promise<GenerateContractResponse> {
    const fn = httpsCallable<GenerateContractRequest, GenerateContractResponse>(this.functions, 'generateContractDocument', { timeout: TIMEOUT_MS });
    return (await fn(request)).data;
  }
}
