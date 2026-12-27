import { Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp } from '@okr/shared-config';
import {
  ContractBase, GenerateContractRequest, GenerateContractResponse, GenerateInput, ManageSigningRequest, ManageSigningResponse,
  SendForSignatureRequest, SendForSignatureResponse, SigningAction,
} from '@okr/business-contract-util';

/** the server takes up to two minutes, four to send for signature and three to look after a signature; the client waits a little longer */
const TIMEOUT_MS = 130_000;
const SIGNATURE_TIMEOUT_MS = 250_000;
const MANAGE_TIMEOUT_MS = 190_000;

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

  /** Shows what would be sent for signature: the file, and who signs it. Saves nothing. */
  public async prepareSignature(request: Pick<SendForSignatureRequest, 'contractKey' | 'baseDocKey' | 'docKey'>): Promise<SendForSignatureResponse> {
    return this.sendForSignature({ ...request, step: 'prepare' });
  }

  /** Sends what `prepareSignature` has shown. A repeated call with the same `docKey` sends it once. */
  public async startSignature(request: Pick<SendForSignatureRequest, 'contractKey' | 'baseDocKey' | 'docKey' | 'fingerprint'>): Promise<SendForSignatureResponse> {
    return this.sendForSignature({ ...request, step: 'start' });
  }

  /** Asks how far the signature of a file is, ends it, or files the signed contract. */
  public async manageSigning(contractKey: string, docKey: string, action: SigningAction): Promise<ManageSigningResponse> {
    const fn = httpsCallable<ManageSigningRequest, ManageSigningResponse>(this.functions, 'manageContractSigning', { timeout: MANAGE_TIMEOUT_MS });
    return (await fn({ contractKey, docKey, action })).data;
  }

  private async sendForSignature(request: SendForSignatureRequest): Promise<SendForSignatureResponse> {
    const fn = httpsCallable<SendForSignatureRequest, SendForSignatureResponse>(this.functions, 'sendContractForSignature', { timeout: SIGNATURE_TIMEOUT_MS });
    return (await fn(request)).data;
  }

  private async generate(request: GenerateContractRequest): Promise<GenerateContractResponse> {
    const fn = httpsCallable<GenerateContractRequest, GenerateContractResponse>(this.functions, 'generateContractDocument', { timeout: TIMEOUT_MS });
    return (await fn(request)).data;
  }
}
