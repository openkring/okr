// apps/functions/src/email/template-reader.ts
// Reading and compiling a stored template: shared by the mail renderer and the footer renderer.
import { getFirestore } from 'firebase-admin/firestore';
import { TemplateCollection, TemplateKind, TemplateVersionModel, TemplateVersionSubcollection } from '@okr/shared-models';
import { mailLayoutWidth } from '@okr/shared-util-core';
import { compileTemplate } from '../pdf/template-cache';
import { isUsableEmailTemplate, StoredTemplate } from './render-email.logic';

type StoredVersion = Pick<TemplateVersionModel, 'html' | 'text' | 'subject' | 'status'>;

/** Reads `templates/<okey>` and its `versions/<version ?? currentVersion>`. No doc gives `{}`. */
export type TemplateReader = (okey: string, version?: number) => Promise<{ doc?: StoredTemplate; version?: StoredVersion }>;

export const firestoreTemplateReader: TemplateReader = async (okey, version) => {
  const ref = getFirestore().collection(TemplateCollection).doc(okey);
  const snap = await ref.get();
  if (!snap.exists) return {};
  const doc = snap.data() as StoredTemplate;
  const wanted = version ?? doc.currentVersion ?? 0;
  if (wanted < 1) return { doc };
  const versionSnap = await ref.collection(TemplateVersionSubcollection).doc(String(wanted)).get();
  return { doc, version: versionSnap.exists ? (versionSnap.data() as StoredVersion) : undefined };
};

export interface Resolved {
  okey: string;
  version: number;
  html: string;
  text: string;
  subject: string;
  /** the layout's width on a desktop (`mailLayoutWidth` of its doc); a text template carries it too, unused */
  mailWidth: number;
  /** the layout's footer (`templates/{id}` of kind `footer`), '' = none; other kinds carry it too, unused */
  footerKey: string;
}

export function resolvedFrom(okey: string, version: number, v: Partial<StoredVersion>, doc?: StoredTemplate): Resolved {
  return {
    okey, version, html: v.html ?? '', text: v.text ?? '', subject: v.subject ?? '',
    mailWidth: mailLayoutWidth(doc?.mailWidth), footerKey: typeof doc?.footerKey === 'string' ? doc.footerKey : '',
  };
}

/**
 * The doc under a fixed key, if its owner is exactly the expected one and it is usable. `currentVersion`
 * alone does not prove a publish, because a client writes that pointer: the version must say so itself.
 */
export async function readOwned(read: TemplateReader, okey: string, owner: string, kind: TemplateKind): Promise<Resolved | undefined> {
  const { doc, version } = await read(okey);
  const usable = version?.status === 'published' && isUsableEmailTemplate(doc, owner, kind);
  return usable ? resolvedFrom(okey, doc?.currentVersion ?? 0, version, doc) : undefined;
}

export function compiled(t: Resolved, part: 'html' | 'text' | 'subject'): Promise<(vars: Record<string, string>) => string> {
  return compileTemplate(`email:${t.okey}@${t.version}:${part}`, t[part], undefined, { noEscape: part !== 'html', noLog: true });
}
