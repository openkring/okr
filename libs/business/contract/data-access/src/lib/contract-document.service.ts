import { inject, Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { ChainDoc, collectChainDocs, findGeneratedChain, hasOpenSignature } from '@okr/business-contract-util';
import { activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import {
  ContractCollection, ContractDocState, ContractDocumentCollection, ContractDocumentModel, ContractDocumentRef, ContractDocumentRole, ContractModel,
} from '@okr/shared-models';

export interface SignedContractDocument {
  key: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  thumbnailUrl: string;
}

@Injectable({ providedIn: 'root' })
export class ContractDocumentService {
  private readonly functions = getFunctions(activeFirebaseApp(), 'europe-west6');
  private readonly firestoreService = inject(FirestoreService);

  /**
   * The generated file of a contract with its earlier versions, newest first; empty when none was generated (spec 1.246).
   * A file that is missing or not for this user ends the chain. Rejects when the server cannot be asked.
   */
  public async readGeneratedChain(contract: ContractModel): Promise<ChainDoc[]> {
    const refs = contract.documents ?? [];
    return findGeneratedChain(refs, await collectChainDocs(refs, (docKey) => this.readChainDoc(docKey)));
  }

  /** Whether a file of the contract is out for signature or not filed yet. Asks the server, and rejects when it cannot be asked. */
  public async hasOpenSignature(contractKey: string): Promise<boolean> {
    const stored = await this.firestoreService.readObjectStrict<ContractModel>(`${ContractCollection}/${contractKey}`);
    return hasOpenSignature((await collectChainDocs(stored?.documents ?? [], (docKey) => this.readChainDoc(docKey))).values());
  }

  /** Signed-PUT upload. The same `file.name` goes to both callables; the PUT sends `file.type` exactly as declared. */
  public async upload(
    contractKey: string,
    file: File,
    meta: { role: ContractDocumentRole; title: string; docState: ContractDocState; priorVersionKey?: string }
  ): Promise<ContractDocumentRef> {
    const req = httpsCallable<
      { contractKey: string; fileName: string; mimeType: string; size: number },
      { docKey: string; uploadUrl: string }
    >(this.functions, 'requestContractUpload');
    const { data } = await req({ contractKey, fileName: file.name, mimeType: file.type, size: file.size });
    const put = await fetch(data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
    if (!put.ok) throw new Error(`upload failed: ${put.status}`);
    const reg = httpsCallable<unknown, { ref: ContractDocumentRef }>(this.functions, 'registerContractDocument');
    const res = await reg({ contractKey, docKey: data.docKey, fileName: file.name, ...meta });
    return res.data.ref;
  }

  public async sign(documentKeys: string[]): Promise<SignedContractDocument[]> {
    if (documentKeys.length === 0) return [];
    const fn = httpsCallable<{ documentKeys: string[] }, { documents: SignedContractDocument[] }>(
      this.functions,
      'signContractDocuments'
    );
    return (await fn({ documentKeys })).data.documents;
  }

  /** Shares one file with every member of the contract's tenant, or stops sharing it (spec 1.97 §5.2). */
  public async setShared(contractKey: string, docKey: string, shared: boolean): Promise<ContractDocumentRef[]> {
    const fn = httpsCallable<{ contractKey: string; docKey: string; shared: boolean }, { documents: ContractDocumentRef[] }>(
      this.functions,
      'setContractDocumentShared'
    );
    return (await fn({ contractKey, docKey, shared })).data.documents;
  }

  /** `withoutAi`: the text was composed from the contract's fields, without Gemini (an older server leaves it out). */
  public async summarize(contractKey: string): Promise<{ abstract: string; suggestedTags: string[]; withoutAi?: boolean }> {
    const fn = httpsCallable<{ contractKey: string }, { abstract: string; suggestedTags: string[]; withoutAi?: boolean }>(
      this.functions,
      'summarizeContract'
    );
    return (await fn({ contractKey })).data;
  }

  private async readChainDoc(docKey: string): Promise<ChainDoc | undefined> {
    try {
      const doc = await this.firestoreService.readObjectStrict<ContractDocumentModel>(`${ContractDocumentCollection}/${docKey}`);
      if (!doc) return undefined;
      // old documents lack the newer fields
      return {
        okey: docKey, priorVersionKey: doc.priorVersionKey ?? '', version: String(doc.version ?? ''), mimeType: doc.mimeType ?? '',
        date: doc.dateOfDocCreation ?? '', generated: doc.generated, signing: doc.signing,
      };
    } catch (error) {
      if ((error as { code?: unknown }).code === 'permission-denied') return undefined;
      throw error;
    }
  }
}
