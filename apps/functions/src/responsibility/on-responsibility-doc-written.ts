import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { ResponsibilityCollection } from '@okr/shared-models';

import { runHandlers, type NamedHandler } from '../_fanout';
import { handleMailAlias } from '../infomaniak/on-responsibility-written';
import { infomaniakApiToken } from '../infomaniak/infomaniak-client';
import { handleVaultMembership } from '../vault/vault-membership';
import type { ResponsibilityWrittenEvent } from './responsibility-written-event';

/**
 * The `responsibilities/{id}` handlers, one trigger (no new function instance, CPU quota in europe-west6).
 * Every handler gets the same event and keeps its own early returns; runHandlers isolates a throwing one.
 * - mailAlias: the Infomaniak redirection of the role address (spec 1.186)
 * - vault: the members of the office's vault (spec 1.196 §6)
 */
export const RESPONSIBILITY_HANDLERS: NamedHandler<ResponsibilityWrittenEvent>[] = [
  { name: 'mailAlias', run: handleMailAlias },
  { name: 'vault', run: handleVaultMembership },
];

export const onResponsibilityDocWritten = onDocumentWritten(
  { document: `${ResponsibilityCollection}/{id}`, region: 'europe-west6', secrets: [infomaniakApiToken] },
  async (event) => {
    await runHandlers('onResponsibilityDocWritten', event, RESPONSIBILITY_HANDLERS);
  },
);
