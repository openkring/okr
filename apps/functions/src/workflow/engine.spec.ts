import { describe, expect, it } from 'vitest';

import { AvatarInfo, DeliveryChannel } from '@okr/shared-models';

import { MAX_RULE_SENDS_PER_DAY, SUBJECT_RECIPIENT, isDelegateActive, isResponsibilityValid, resolveAssignee, responsibleOf, runAction, runProbe, runWorkflowWith } from './engine';
import { PostalAddress } from '../contract/contract-request.util';
import { ContractKindDoc, ContractSigningRequest, EsignRequest, FileContractRequest, InvoiceDoc, InvoiceWithPositions, LetterPdfRequest, LetterPdfResult, NewApproval, NewTask, OpenChatRoomRequest, OutgoingChatMessage, OutgoingEmail, OwnershipDoc, ResponsibilityDoc, WorkflowActionStepDoc, WorkflowContext, WorkflowDeps, WorkflowRuleDoc } from './types';

const TENANT = 'scs';
const TODAY = '20260813';

function ctx(overrides: Partial<WorkflowContext> = {}): WorkflowContext {
  return {
    tenantId: TENANT,
    event: 'membership.ended',
    personKey: 'p1',
    relatedKey: 'membership.m1',
    subjectName: 'Anna Muster',
    today: TODAY,
    // {category}/{fromCategory} are the ABBREVIATIONS used in message text; the raw
    // category the categoryIs probe compares is membershipCategory.
    params: { category: 'P', fromCategory: 'A', membershipCategory: 'a' },
    ...overrides,
  };
}

function avatar(key: string): AvatarInfo {
  return { key, name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' };
}

function step(over: Partial<WorkflowActionStepDoc> = {}): WorkflowActionStepDoc {
  return { action: 'openTask', actionArg: '', messageKey: '@x.y', dueInDays: 0, writeBack: '', ...over };
}

function rule(overrides: Partial<WorkflowRuleDoc> = {}): WorkflowRuleDoc {
  return { okey: 'r1', event: 'membership.ended', responsibilityKey: 'treasurer', steps: [step()], ...overrides };
}

interface Fake extends WorkflowDeps {
  contracts: FileContractRequest[];
  tasks: NewTask[];
  activities: Record<string, unknown>[];
  emails: OutgoingEmail[];
  messages: OutgoingChatMessage[];
  esigns: EsignRequest[];
  approvals: NewApproval[];
  chats: OpenChatRoomRequest[];
  letters: LetterPdfRequest[];
  signings: ContractSigningRequest[];
  /** every deliveryChannelsFor call, so the `kind` the engine asked for is testable */
  channelAsks: { personKey: string; tenantId: string; source: string }[];
}

function fakeDeps(over: Partial<{
  rules: WorkflowRuleDoc[];
  ownerships: OwnershipDoc[];
  invoices: InvoiceDoc[];
  responsibility?: ResponsibilityDoc;
  responsibilities?: Record<string, ResponsibilityDoc>;
  contractKind?: ContractKindDoc;
  postal?: PostalAddress;
  esignRun?: boolean;
  existingContract?: string;
  emails?: Record<string, string>;
  groupAdmin?: AvatarInfo;
  tenantAdmin?: AvatarInfo;
  openTask: boolean;
  requester?: AvatarInfo;
  email?: string;
  matrixId?: string;
  sendCount?: number;
  pendingApproval?: boolean;
  channels?: DeliveryChannel[];
  invoice?: InvoiceWithPositions;
}> = {}): Fake {
  const tasks: NewTask[] = [];
  const activities: Record<string, unknown>[] = [];
  const emails: OutgoingEmail[] = [];
  const messages: OutgoingChatMessage[] = [];
  const esigns: EsignRequest[] = [];
  const approvals: NewApproval[] = [];
  const chats: OpenChatRoomRequest[] = [];
  const letters: LetterPdfRequest[] = [];
  const signings: ContractSigningRequest[] = [];
  const contracts: FileContractRequest[] = [];
  const channelAsks: { personKey: string; tenantId: string; source: string }[] = [];
  return {
    signings,
    contracts,
    tasks,
    activities,
    emails,
    messages,
    esigns,
    approvals,
    chats,
    letters,
    channelAsks,
    avatarFor: async () => over.requester,
    emailFor: async (k) => over.emails?.[k] ?? over.email ?? '',
    contractKind: async () => over.contractKind,
    postalAddressFor: async () => over.postal,
    hasEsignRun: async () => over.esignRun ?? false,
    queueContractSigning: async (r) => { signings.push(r); },
    contractBySourceRef: async () => over.existingContract,
    fileSignedContract: async (r) => { contracts.push(r); return 'c1'; },
    appBaseUrl: async () => 'https://app.seeclub.org',
    matrixIdFor: async () => over.matrixId ?? '',
    deliveryChannelsFor: async (personKey, tenantId, source): Promise<DeliveryChannel[]> => {
      channelAsks.push({ personKey, tenantId, source });
      return over.channels ?? [DeliveryChannel.Email, DeliveryChannel.Chat];
    },
    generateLetterPdf: async (req): Promise<LetterPdfResult> => {
      letters.push(req);
      return { url: 'https://example.test/letter.pdf', storagePath: 'documents/letter.pdf' };
    },
    loadInvoice: async (): Promise<InvoiceWithPositions | undefined> => over.invoice,
    sendCount: async () => over.sendCount ?? 0,
    sendEmail: async (m) => { emails.push(m); },
    sendChatMessage: async (m) => { messages.push(m); },
    openChatRoom: async (r) => { chats.push(r); },
    startEsign: async (r) => { esigns.push(r); },
    hasPendingApproval: async () => over.pendingApproval ?? false,
    createApproval: async (a) => { approvals.push(a); },
    rules: async () => over.rules ?? [],
    ownerships: async () => over.ownerships ?? [],
    invoices: async () => over.invoices ?? [],
    responsibility: async (key) => over.responsibilities?.[key] ?? over.responsibility,
    groupAdmin: async () => over.groupAdmin,
    tenantAdmin: async () => over.tenantAdmin,
    hasOpenTask: async () => over.openTask ?? false,
    createTask: async (t) => { tasks.push(t); },
    translate: async (_t, key, params) => `${key}|${params['name']}|${params['fromCategory']}->${params['category']}`,
    logActivity: async (_t, payload) => { activities.push(payload); },
  };
}

describe('probes', () => {
  it('an empty probe always fires', async () => {
    await expect(runProbe(rule({ probe: '' }), ctx(), fakeDeps())).resolves.toBe(true);
  });

  it("the category's 'always' item fires like an empty probe", async () => {
    await expect(runProbe(rule({ probe: 'always' }), ctx(), fakeDeps())).resolves.toBe(true);
  });

  it('categoryIs compares against the event, not the database', async () => {
    await expect(runProbe(rule({ probe: 'categoryIs', probeArg: 'passive' }), ctx(), fakeDeps())).resolves.toBe(false);
    const passive = ctx({ params: { membershipCategory: 'passive' } });
    await expect(runProbe(rule({ probe: 'categoryIs', probeArg: 'passive' }), passive, fakeDeps())).resolves.toBe(true);
  });

  it('categoryIs reads membershipCategory, NOT the {category} message placeholder', async () => {
    // the abbreviation 'P' is what a task name renders; a probe matching on it would fire
    // on the wrong members entirely
    const c = ctx({ params: { category: 'passive', membershipCategory: 'a' } });
    await expect(runProbe(rule({ probe: 'categoryIs', probeArg: 'passive' }), c, fakeDeps())).resolves.toBe(false);
  });

  it('decisionIs reads the approval outcome', async () => {
    const approved = ctx({ event: 'approval.decided', params: { decision: 'approved' } });
    await expect(runProbe(rule({ probe: 'decisionIs', probeArg: 'approved' }), approved, fakeDeps())).resolves.toBe(true);
    await expect(runProbe(rule({ probe: 'decisionIs', probeArg: 'rejected' }), approved, fakeDeps())).resolves.toBe(false);
  });

  it('paramIs matches an event parameter by name', async () => {
    const c = ctx({ params: { formKey: 'abc123' } });
    await expect(runProbe(rule({ probe: 'paramIs:formKey=abc123' }), c, fakeDeps())).resolves.toBe(true);
    await expect(runProbe(rule({ probe: 'paramIs:formKey=other' }), c, fakeDeps())).resolves.toBe(false);
  });

  it('paramIs treats a missing param as the empty string', async () => {
    const empty = ctx({ params: {} });
    await expect(runProbe(rule({ probe: 'paramIs:formKey=abc123' }), empty, fakeDeps())).resolves.toBe(false);
    // …so 'name=' deliberately means "absent or empty"
    await expect(runProbe(rule({ probe: 'paramIs:formKey=' }), empty, fakeDeps())).resolves.toBe(true);
  });

  it('paramIs fails closed on a malformed or missing argument', async () => {
    const c = ctx({ params: { formKey: 'abc123' } });
    // no '=' at all — like an unknown probe, a rule that cannot be understood must not fire
    await expect(runProbe(rule({ probe: 'paramIs:formKey' }), c, fakeDeps())).resolves.toBe(false);
    await expect(runProbe(rule({ probe: 'paramIs' }), c, fakeDeps())).resolves.toBe(false);
  });

  it('paramIs trims whitespace around name and value', async () => {
    const c = ctx({ params: { state: 'accepted' } });
    await expect(runProbe(rule({ probe: 'paramIs: state = accepted ' }), c, fakeDeps())).resolves.toBe(true);
  });

  it('paramIs reads rule.probeArg when there is no inline argument', async () => {
    const c = ctx({ params: { kind: 'youth' } });
    await expect(runProbe(rule({ probe: 'paramIs', probeArg: 'kind=youth' }), c, fakeDeps())).resolves.toBe(true);
    await expect(runProbe(rule({ probe: 'paramIs', probeArg: 'kind=adult' }), c, fakeDeps())).resolves.toBe(false);
  });

  it('paramIs ANDs with a second probe — one generic event, many distinct rules', async () => {
    const owing = fakeDeps({ invoices: [{ state: 'overdue' }] });
    const c = ctx({ event: 'form.submitted', params: { formKey: 'austritt' } });
    await expect(runProbe(rule({ probe: 'paramIs:formKey=austritt,hasOpenInvoices' }), c, owing)).resolves.toBe(true);
    // same rule, a different form → the first probe fails the whole list
    await expect(runProbe(rule({ probe: 'paramIs:formKey=schnupper,hasOpenInvoices' }), c, owing)).resolves.toBe(false);
    // same rule, nothing owed → the second probe fails it
    await expect(runProbe(rule({ probe: 'paramIs:formKey=austritt,hasOpenInvoices' }), c, fakeDeps())).resolves.toBe(false);
  });

  it('paramIs cannot carry a colon in an INLINE value — runProbe splits every entry on ":"', async () => {
    // A documented limit of the comma/colon syntax, shared by every probe: the entry is split
    // on ':' before the argument reaches the probe, so 'linkKey=page:x' arrives as 'linkKey=page'.
    // A value that must contain a colon goes in probeArg, which is passed through untouched.
    const c = ctx({ params: { linkKey: 'page:x' } });
    await expect(runProbe(rule({ probe: 'paramIs:linkKey=page:x' }), c, fakeDeps())).resolves.toBe(false);
    await expect(runProbe(rule({ probe: 'paramIs', probeArg: 'linkKey=page:x' }), c, fakeDeps())).resolves.toBe(true);
  });

  it('ANDs a comma-separated probe list and honours inline arguments', async () => {
    const owns = fakeDeps({ ownerships: [{ state: 'active' }] });
    const passive = ctx({ params: { membershipCategory: 'passive' } });
    await expect(runProbe(rule({ probe: 'categoryIs:passive,hasActiveOwnerships' }), passive, owns)).resolves.toBe(true);
    // same rule, member owns nothing → the second probe fails the whole list
    await expect(runProbe(rule({ probe: 'categoryIs:passive,hasActiveOwnerships' }), passive, fakeDeps())).resolves.toBe(false);
    // same rule, category did not change to passive → the first probe fails it
    await expect(runProbe(rule({ probe: 'categoryIs:passive,hasActiveOwnerships' }), ctx(), owns)).resolves.toBe(false);
  });

  it('an unknown probe fails closed and logs', async () => {
    const deps = fakeDeps();
    await expect(runProbe(rule({ probe: 'hasHovercraft' }), ctx(), deps)).resolves.toBe(false);
    expect(deps.activities[0]['error']).toContain('hasHovercraft');
  });

  it('hasActiveOwnerships ignores archived and non-active ownerships', async () => {
    const none = fakeDeps({ ownerships: [{ state: 'waiting' }, { state: 'active', isArchived: true }] });
    await expect(runProbe(rule({ probe: 'hasActiveOwnerships' }), ctx(), none)).resolves.toBe(false);
    const some = fakeDeps({ ownerships: [{ state: 'active' }] });
    await expect(runProbe(rule({ probe: 'hasActiveOwnerships' }), ctx(), some)).resolves.toBe(true);
  });

  it('hasOwnershipOfType matches the resource type argument', async () => {
    const deps = fakeDeps({ ownerships: [{ state: 'active', resourceType: 'locker' }] });
    await expect(runProbe(rule({ probe: 'hasOwnershipOfType', probeArg: 'key' }), ctx(), deps)).resolves.toBe(false);
    await expect(runProbe(rule({ probe: 'hasOwnershipOfType', probeArg: 'locker' }), ctx(), deps)).resolves.toBe(true);
  });

  it('hasOpenInvoices counts pending and overdue only', async () => {
    const closed = fakeDeps({ invoices: [{ state: 'draft' }, { state: 'paid' }, { state: 'cancelled' }] });
    await expect(runProbe(rule({ probe: 'hasOpenInvoices' }), ctx(), closed)).resolves.toBe(false);
    for (const state of ['pending', 'overdue']) {
      const open = fakeDeps({ invoices: [{ state }] });
      await expect(runProbe(rule({ probe: 'hasOpenInvoices' }), ctx(), open)).resolves.toBe(true);
    }
  });

  it('hasOpenInvoices ignores an archived open invoice', async () => {
    const deps = fakeDeps({ invoices: [{ state: 'overdue', isArchived: true }] });
    await expect(runProbe(rule({ probe: 'hasOpenInvoices' }), ctx(), deps)).resolves.toBe(false);
  });

  it('authorIsNotAssignee fires only when somebody else finished the task', async () => {
    const probe = rule({ probe: 'authorIsNotAssignee' });
    const run = (params: Record<string, string>) => runProbe(probe, ctx({ params }), fakeDeps());
    await expect(run({ authorKey: 'a1', assigneeKey: 'a2' })).resolves.toBe(true);
    await expect(run({ authorKey: 'a1', assigneeKey: 'a1' })).resolves.toBe(false);
    // no author = nobody to notify: fails closed rather than messaging the assignee
    await expect(run({ authorKey: '', assigneeKey: 'a2' })).resolves.toBe(false);
  });
});

describe('isDelegateActive', () => {
  const withWindow = (from: string, to: string): ResponsibilityDoc =>
    ({ delegateAvatar: avatar('d1'), delegateValidFrom: from, delegateValidTo: to });

  it('is true inside the window', () => expect(isDelegateActive(withWindow('20260801', '20260831'), TODAY)).toBe(true));
  it('is false before the window', () => expect(isDelegateActive(withWindow('20260901', '20260930'), TODAY)).toBe(false));
  it('is false after the window', () => expect(isDelegateActive(withWindow('20260701', '20260731'), TODAY)).toBe(false));
  it('is false without a window', () => expect(isDelegateActive(withWindow('', ''), TODAY)).toBe(false));
  it('is false without a delegate', () => expect(isDelegateActive({ delegateValidFrom: '20260801' }, TODAY)).toBe(false));
});

describe('isResponsibilityValid', () => {
  it('accepts the live shape (a past validFrom and the 9999 sentinel)', () => {
    expect(isResponsibilityValid({ validFrom: '20190627', validTo: '99991231' }, TODAY)).toBe(true);
  });
  it('accepts open bounds', () => expect(isResponsibilityValid({ validFrom: '', validTo: '' }, TODAY)).toBe(true));
  it('rejects a role that has not started yet', () => expect(isResponsibilityValid({ validFrom: '20270101' }, TODAY)).toBe(false));
  it('rejects a role that was handed over', () => expect(isResponsibilityValid({ validTo: '20260101' }, TODAY)).toBe(false));
});

describe('resolveAssignee', () => {
  it('takes the responsible person', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('resp') } });
    expect((await resolveAssignee(rule(), ctx(), deps))?.key).toBe('resp');
  });

  it('takes the delegate inside the window', async () => {
    const deps = fakeDeps({ responsibility: {
      responsibleAvatar: avatar('resp'), delegateAvatar: avatar('dele'),
      delegateValidFrom: '20260801', delegateValidTo: '20260831',
    } });
    expect((await resolveAssignee(rule(), ctx(), deps))?.key).toBe('dele');
  });

  it('falls back to the group admin and logs', async () => {
    const deps = fakeDeps({ groupAdmin: avatar('ga') });
    expect((await resolveAssignee(rule(), ctx(), deps))?.key).toBe('ga');
    expect(deps.activities[0]['fallback']).toBe('group');
  });

  it('falls back to the tenant admin when there is no group either', async () => {
    const deps = fakeDeps({ tenantAdmin: avatar('admin') });
    expect((await resolveAssignee(rule(), ctx(), deps))?.key).toBe('admin');
    expect(deps.activities.map((a) => a['fallback'])).toEqual(['group', 'tenantAdmin']);
  });

  it('ignores a responsibility whose validity window has passed', async () => {
    const deps = fakeDeps({
      responsibility: { responsibleAvatar: avatar('resp'), validTo: '20260101' },
      tenantAdmin: avatar('admin'),
    });
    expect((await resolveAssignee(rule(), ctx(), deps))?.key).toBe('admin');
  });

  it('ignores an archived responsibility', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('resp'), isArchived: true }, tenantAdmin: avatar('admin') });
    expect((await resolveAssignee(rule(), ctx(), deps))?.key).toBe('admin');
  });

  it("resolves 'subject' to the person the event is about", async () => {
    const deps = fakeDeps({ requester: avatar('author'), tenantAdmin: avatar('admin') });
    expect((await resolveAssignee(rule({ responsibilityKey: SUBJECT_RECIPIENT }), ctx(), deps))?.key).toBe('author');
  });

  it("never falls back to an admin when 'subject' has no avatar", async () => {
    const deps = fakeDeps({ requester: undefined, groupAdmin: avatar('ga'), tenantAdmin: avatar('admin') });
    expect(await resolveAssignee(rule({ responsibilityKey: SUBJECT_RECIPIENT }), ctx(), deps)).toBeUndefined();
    expect(deps.activities[0]['error']).toBe('no subject avatar');
  });
});

describe('runWorkflowWith', () => {
  it('opens a task with the translated message and the related key', async () => {
    const deps = fakeDeps({ rules: [rule()], responsibility: { responsibleAvatar: avatar('resp') } });
    await runWorkflowWith(ctx(), deps);
    expect(deps.tasks).toEqual([{
      tenantId: TENANT, name: '@x.y|Anna Muster|A->P', assignee: avatar('resp'),
      dueInDays: 0, relatedModelType: 'membership', relatedKey: 'membership.m1', linkKey: '', notes: '',
    }]);
  });

  it("carries the event's link target into the task", async () => {
    // relatedKey is the dedup key and may be a per-occurrence uuid with nothing behind it
    // ('report.<uuid>'); linkKey is what the task actually links to.
    const deps = fakeDeps({ rules: [rule()], responsibility: { responsibleAvatar: avatar('resp') } });
    await runWorkflowWith({ ...ctx(), params: { ...ctx().params, linkKey: 'trip.t1' } }, deps);
    expect(deps.tasks[0].linkKey).toBe('trip.t1');
  });

  it("carries the event's free text into the task notes", async () => {
    // the rule's messageKey names every task of a rule identically — what the reporter of a
    // damage actually typed only survives because the emitter puts it into params.notes
    const deps = fakeDeps({ rules: [rule()], responsibility: { responsibleAvatar: avatar('resp') } });
    await runWorkflowWith({ ...ctx(), params: { ...ctx().params, notes: 'Möwe: Steuer defekt' } }, deps);
    expect(deps.tasks[0].notes).toBe('Möwe: Steuer defekt');
  });

  it('skips a rule whose probe does not hold', async () => {
    const deps = fakeDeps({
      rules: [rule({ probe: 'hasActiveOwnerships' })],
      responsibility: { responsibleAvatar: avatar('resp') },
    });
    await runWorkflowWith(ctx(), deps);
    expect(deps.tasks).toHaveLength(0);
  });

  it('skips when an open task for the same relatedKey and assignee exists', async () => {
    const deps = fakeDeps({ rules: [rule()], responsibility: { responsibleAvatar: avatar('resp') }, openTask: true });
    await runWorkflowWith(ctx(), deps);
    expect(deps.tasks).toHaveLength(0);
    expect(deps.activities[0]['skipped']).toBe('duplicate');
  });

  it('ignores an unknown action', async () => {
    const deps = fakeDeps({ rules: [rule({ steps: [step({ action: 'sendCarrierPigeon' })] })], responsibility: { responsibleAvatar: avatar('resp') } });
    await runWorkflowWith(ctx(), deps);
    expect(deps.tasks).toHaveLength(0);
    expect(deps.activities[0]['error']).toContain('sendCarrierPigeon');
  });

  it('lets one failing rule not stop the rest', async () => {
    const deps = fakeDeps({ rules: [rule({ okey: 'b' }), rule({ okey: 'a' })] });
    deps.responsibility = async (key) => {
      if (key === 'boom') throw new Error('nope');
      return { responsibleAvatar: avatar('resp') };
    };
    deps.rules = async () => [
      rule({ okey: 'b', steps: [step({ messageKey: '@second' })] }),
      rule({ okey: 'boom', responsibilityKey: 'boom' }),
    ];
    await runWorkflowWith(ctx(), deps);
    expect(deps.tasks.map((t) => t.name)).toEqual(['@second|Anna Muster|A->P']);
    expect(deps.activities[0]['error']).toBe('nope');
  });

  it('does nothing when the tenant has no rule for the event', async () => {
    const deps = fakeDeps({ rules: [] });
    await runWorkflowWith(ctx({ event: 'membership.created' }), deps);
    expect(deps.tasks).toHaveLength(0);
  });
});

describe('runWorkflowWith — no rule matched', () => {
  it('logs an activity entry when the tenant has no rule for the event', async () => {
    const deps = fakeDeps({ rules: [] });
    await runWorkflowWith(ctx({ event: 'expense.created' }), deps);
    expect(deps.activities).toHaveLength(1);
    expect(deps.activities[0]).toMatchObject({ event: 'expense.created', skipped: 'no rule' });
  });

  it('logs nothing extra when at least one rule matched', async () => {
    const deps = fakeDeps({
      rules: [rule({ event: 'expense.created' })],
      responsibility: { responsibleAvatar: avatar('resp') },
    });
    await runWorkflowWith(ctx({ event: 'expense.created' }), deps);
    expect(deps.activities.some((a) => a['skipped'] === 'no rule')).toBe(false);
  });
});

describe('sendEmail / sendMessage', () => {
  const responsible = { responsibility: { responsibleAvatar: avatar('resp') } };

  it('mails the resolved responsible person, subject and body from the message key', async () => {
    const deps = fakeDeps({ ...responsible, rules: [rule({ steps: [step({ action: 'sendEmail' })] })], email: 'r@example.org' });
    await runWorkflowWith(ctx(), deps);
    expect(deps.emails).toHaveLength(1);
    expect(deps.emails[0].to).toBe('r@example.org');
    expect(deps.emails[0].subject).toBe('@x.y|Anna Muster|A->P');
    expect(deps.emails[0].body).toBe('@x.y.body|Anna Muster|A->P');
  });

  it('does not mail a person without an address', async () => {
    const deps = fakeDeps({ ...responsible, rules: [rule({ steps: [step({ action: 'sendEmail' })] })], email: '' });
    await runWorkflowWith(ctx(), deps);
    expect(deps.emails).toHaveLength(0);
    expect(deps.activities[0]['error']).toBe('no email address');
  });

  it('stops at the daily cap', async () => {
    const deps = fakeDeps({ ...responsible, rules: [rule({ steps: [step({ action: 'sendEmail' })] })], email: 'r@example.org', sendCount: MAX_RULE_SENDS_PER_DAY });
    await runWorkflowWith(ctx(), deps);
    expect(deps.emails).toHaveLength(0);
    expect(deps.activities[0]['skipped']).toBe('daily send cap');
  });

  it('messages the responsible person with a deterministic transaction id', async () => {
    const deps = fakeDeps({ ...responsible, rules: [rule({ steps: [step({ action: 'sendMessage' })] })], matrixId: '@resp:s' });
    await runWorkflowWith(ctx(), deps);
    await runWorkflowWith(ctx(), deps);
    expect(deps.messages).toHaveLength(2);
    // same rule + same event + same subject → same txnId, so Synapse drops the retry
    expect(deps.messages[0].txnId).toBe(deps.messages[1].txnId);
    expect(deps.messages[0].txnId).not.toContain('.');
  });

  it('does not message a person without a Matrix account', async () => {
    const deps = fakeDeps({ ...responsible, rules: [rule({ steps: [step({ action: 'sendMessage' })] })], matrixId: '' });
    await runWorkflowWith(ctx(), deps);
    expect(deps.messages).toHaveLength(0);
    expect(deps.activities[0]['error']).toBe('no matrix account');
  });
});

describe('task.completed → message the author', () => {
  // the rule an admin configures for "somebody else finished my task"
  const taskRule = rule({
    event: 'task.completed', probe: 'authorIsNotAssignee',
    steps: [step({ action: 'sendMessage' })], responsibilityKey: SUBJECT_RECIPIENT,
  });
  const taskCtx = (authorKey: string, assigneeKey: string) => ctx({
    event: 'task.completed', personKey: authorKey, relatedKey: 'task.t1', subjectName: 'Boot putzen',
    params: { taskName: 'Boot putzen', authorKey, authorName: 'Anna Muster', assigneeKey, assigneeName: 'Bert Meier' },
  });

  it('messages the author when somebody else completed the task', async () => {
    const deps = fakeDeps({ rules: [taskRule], requester: avatar('author'), matrixId: '@author:s' });
    await runWorkflowWith(taskCtx('author', 'assignee'), deps);
    expect(deps.messages).toHaveLength(1);
    expect(deps.messages[0].matrixUserId).toBe('@author:s');
  });

  it('stays silent when the author completed their own task', async () => {
    const deps = fakeDeps({ rules: [taskRule], requester: avatar('author'), matrixId: '@author:s' });
    await runWorkflowWith(taskCtx('author', 'author'), deps);
    expect(deps.messages).toHaveLength(0);
  });
});

describe('esign', () => {
  it('substitutes {relatedKey} into the storage path', async () => {
    const deps = fakeDeps({
      responsibility: { responsibleAvatar: avatar('resp') },
      rules: [rule({ steps: [step({ action: 'esign', actionArg: 'docs/{relatedKey}.pdf' })] })],
    });
    await runWorkflowWith(ctx(), deps);
    expect(deps.esigns[0].storagePath).toBe('docs/membership.m1.pdf');
  });

  it('refuses to start without a storage path', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('resp') }, rules: [rule({ steps: [step({ action: 'esign' })] })] });
    await runWorkflowWith(ctx(), deps);
    expect(deps.esigns).toHaveLength(0);
    expect(deps.activities[0]['error']).toContain('storage path');
  });
});

describe('requestApproval', () => {
  const approvalRule = rule({ steps: [step({ action: 'requestApproval', actionArg: 'skiffPlatz', writeBack: 'reservations.state' })] });

  it('creates the approval for the resolved approver, carrying the rule write-back', async () => {
    const deps = fakeDeps({
      rules: [approvalRule],
      responsibility: { responsibleAvatar: avatar('resp') },
      requester: avatar('p1'),
    });
    await runWorkflowWith(ctx(), deps);
    expect(deps.approvals).toHaveLength(1);
    expect(deps.approvals[0].approver?.key).toBe('resp');
    expect(deps.approvals[0].requestedBy?.key).toBe('p1');
    expect(deps.approvals[0].kind).toBe('skiffPlatz');
    expect(deps.approvals[0].writeBack).toBe('reservations.state');
    expect(deps.approvals[0].subjectModelType).toBe('membership');
  });

  it('escalates when the requester IS the responsible person (four eyes)', async () => {
    const deps = fakeDeps({
      rules: [approvalRule],
      responsibility: { responsibleAvatar: avatar('same') },
      requester: avatar('same'),
      groupAdmin: avatar('ga'),
    });
    await runWorkflowWith(ctx(), deps);
    expect(deps.approvals[0].approver?.key).toBe('ga');
    expect(deps.activities[0]['fourEyes']).toContain('requester is the approver');
  });

  it('stalls unassigned rather than letting anyone approve their own request', async () => {
    const deps = fakeDeps({
      rules: [approvalRule],
      responsibility: { responsibleAvatar: avatar('same') },
      requester: avatar('same'),
      groupAdmin: avatar('same'),
      tenantAdmin: avatar('same'),
    });
    await runWorkflowWith(ctx(), deps);
    expect(deps.approvals).toHaveLength(1);
    expect(deps.approvals[0].approver).toBeUndefined();
    expect(deps.activities.some((a) => String(a['fourEyes'] ?? '').includes('unassigned'))).toBe(true);
  });

  it('skips when an approval for the same subject and kind is already pending', async () => {
    const deps = fakeDeps({
      rules: [approvalRule],
      responsibility: { responsibleAvatar: avatar('resp') },
      pendingApproval: true,
    });
    await runWorkflowWith(ctx(), deps);
    expect(deps.approvals).toHaveLength(0);
    expect(deps.activities[0]['skipped']).toBe('approval pending');
  });
});

describe('openChat', () => {
  const chatStep = step({ action: 'openChat', actionArg: 'Ausschuss Boote', messageKey: '' });

  it('queues one room message for the group and the subject person', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') } });
    await runAction(rule({ steps: [chatStep] }), ctx({ params: { notes: 'Steuer gebrochen' } }), deps);
    expect(deps.chats).toHaveLength(1);
    expect(deps.chats[0].groupId).toBe('Ausschuss Boote');
    expect(deps.chats[0].personKey).toBe('p1');
    // no messageKey → the reporter's own text is the opening message
    expect(deps.chats[0].body).toBe('Steuer gebrochen');
  });

  it('prefers the rule message over the raw notes', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') } });
    await runAction(rule({ steps: [step({ action: 'openChat', actionArg: 'support', messageKey: '@x.y' })] }),
      ctx({ params: { notes: 'raw' } }), deps);
    // fakeDeps.translate returns `<key>|<name>|<from>-><to>`, so any non-empty result proves
    // the rule's wording won over params.notes
    expect(deps.chats[0].body.startsWith('@x.y|')).toBe(true);
  });

  it('logs and queues nothing without a group key', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') } });
    await runAction(rule({ steps: [step({ action: 'openChat', actionArg: '' })] }), ctx(), deps);
    expect(deps.chats).toHaveLength(0);
    expect(deps.activities.some((a) => String(a['error']).includes('group key'))).toBe(true);
  });

  it('logs and queues nothing when the event has no subject person', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') } });
    await runAction(rule({ steps: [chatStep] }), ctx({ personKey: '' }), deps);
    expect(deps.chats).toHaveLength(0);
    expect(deps.activities.some((a) => String(a['error']).includes('subject person'))).toBe(true);
  });

  it('runs even when no assignee can be resolved — it addresses a group', async () => {
    const deps = fakeDeps({});    // no responsibility, no group admin, no tenant admin
    await runAction(rule({ steps: [chatStep] }), ctx({ params: { notes: 'x' } }), deps);
    expect(deps.chats).toHaveLength(1);
    // and no assignee-resolution activity was logged either — proof it never resolved one
    expect(deps.activities.some((a) => a['error'] === 'no assignee resolved')).toBe(false);
  });

  it('is subject to the daily send cap', async () => {
    const deps = fakeDeps({ sendCount: MAX_RULE_SENDS_PER_DAY, responsibility: { responsibleAvatar: avatar('t1') } });
    await runAction(rule({ steps: [chatStep] }), ctx({ params: { notes: 'x' } }), deps);
    expect(deps.chats).toHaveLength(0);
  });
});

describe('runAction — steps', () => {
  it('runs every step of a rule, in order', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') }, matrixId: '@t1:x', email: 'a@b.c' });
    await runAction(rule({ steps: [step(), step({ action: 'sendEmail' })] }), ctx(), deps);
    expect(deps.tasks).toHaveLength(1);
    expect(deps.emails).toHaveLength(1);
  });

  it('a failing step does not stop the following ones', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') } });
    deps.createTask = async () => { throw new Error('boom'); };
    await runAction(rule({ steps: [step(), step({ action: 'sendMessage' })] }), ctx(), { ...deps, matrixIdFor: async () => '@t1:x' });
    expect(deps.activities.some((a) => String(a['error']).includes('boom'))).toBe(true);
    expect(deps.messages).toHaveLength(1);
  });

  it('logs and does nothing when a rule has no steps', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') } });
    await runAction(rule({ steps: [] }), ctx(), deps);
    expect(deps.tasks).toHaveLength(0);
    expect(deps.activities.some((a) => String(a['error']).includes('no steps'))).toBe(true);
  });

  it('logs an unknown action per step instead of failing the rule', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') } });
    await runAction(rule({ steps: [step({ action: 'nope' }), step()] }), ctx(), deps);
    expect(deps.tasks).toHaveLength(1);
    expect(deps.activities.some((a) => String(a['error']).includes("unknown action 'nope'"))).toBe(true);
  });

  it('gives two sendMessage steps of the same rule different txnIds, so neither is dropped as a duplicate', async () => {
    const deps = fakeDeps({ responsibility: { responsibleAvatar: avatar('t1') }, matrixId: '@t1:x' });
    await runAction(rule({ steps: [step({ action: 'sendMessage' }), step({ action: 'sendMessage' })] }), ctx(), deps);
    expect(deps.messages).toHaveLength(2);
    expect(deps.messages[0].txnId).not.toBe(deps.messages[1].txnId);
  });
});

describe('deliverNotice / deliverInvoice', () => {
  // the engine is driven through runAction (as every other test here does), so the assignee
  // comes from the rule's responsibility rather than from a passed-in resolver
  const responsible = { responsibility: { responsibleAvatar: avatar('t1') } };
  const notice = (over: Partial<WorkflowActionStepDoc> = {}) => step({ action: 'deliverNotice', actionArg: 'letter-template', ...over });

  it('fans out over all three channels of the recipient', async () => {
    const deps = fakeDeps({
      ...responsible, channels: [DeliveryChannel.Post, DeliveryChannel.Email, DeliveryChannel.Chat],
      email: 'a@b.ch', matrixId: '@p1:m.test',
    });
    await runAction(rule({ steps: [notice()] }), ctx(), deps);
    expect(deps.letters).toHaveLength(1);
    expect(deps.emails).toHaveLength(1);
    expect(deps.messages).toHaveLength(1);
    expect(deps.tasks).toHaveLength(1); // the print-and-post task
  });

  it('leaves the print task linkable to its subject and keeps the letter findable', async () => {
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Post] });
    await runAction(rule({ steps: [notice()] }), ctx({ relatedKey: 'membership.m1' }), deps);
    expect(deps.tasks).toHaveLength(1);
    // linkKey must stay '<modelType>.<okey>' or empty — a storage path there would kill
    // task.form's fallback to relatedKey
    expect(deps.tasks[0].linkKey).toBe('');
    expect(deps.tasks[0].relatedKey).toBe('membership.m1');
    // the storage path outlives the one-hour signed url
    expect(deps.tasks[0].notes).toContain('documents/letter.pdf');
    expect(deps.tasks[0].notes).toContain('https://example.test/letter.pdf');
  });

  it('sends only what the recipient chose', async () => {
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Chat], email: 'a@b.ch', matrixId: '@p1:m.test' });
    await runAction(rule({ steps: [notice()] }), ctx(), deps);
    expect(deps.messages).toHaveLength(1);
    expect(deps.emails).toHaveLength(0);
    expect(deps.letters).toHaveLength(0);
  });

  it('keeps delivering when one channel has no address', async () => {
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Email, DeliveryChannel.Chat], email: '', matrixId: '@p1:m.test' });
    await runAction(rule({ steps: [notice({ actionArg: 'x' })] }), ctx(), deps);
    expect(deps.emails).toHaveLength(0);
    expect(deps.messages).toHaveLength(1);
    expect(deps.activities.some((a) => a['error'] === 'no email address')).toBe(true);
  });

  it('keeps the letter when no assignee can be resolved', async () => {
    // no responsibility, no group admin, no tenant admin → resolveAssignee returns undefined
    const deps = fakeDeps({ channels: [DeliveryChannel.Post] });
    await runAction(rule({ steps: [notice({ actionArg: 'x' })] }), ctx(), deps);
    expect(deps.letters).toHaveLength(1);
    expect(deps.tasks).toHaveLength(0);
    expect(deps.activities.some((a) => a['error'] === 'letter has no assignee')).toBe(true);
  });

  it('refuses the post channel without a template id, and still serves the others', async () => {
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Post, DeliveryChannel.Chat], matrixId: '@p1:m.test' });
    await runAction(rule({ steps: [notice({ actionArg: '  ' })] }), ctx(), deps);
    expect(deps.letters).toHaveLength(0);
    expect(deps.tasks).toHaveLength(0);
    expect(deps.messages).toHaveLength(1);
    expect(deps.activities.some((a) => String(a['error']).includes('template id'))).toBe(true);
  });

  it('gives the chat deliveries of two steps distinct transaction ids', async () => {
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Chat], matrixId: '@p1:m.test' });
    await runAction(rule({ steps: [notice({ actionArg: 'x' }), notice({ actionArg: 'x' })] }), ctx(), deps);
    expect(deps.messages).toHaveLength(2);
    expect(deps.messages[0].txnId).not.toBe(deps.messages[1].txnId);
    // the channel is part of the id, so a chat delivery cannot collide with a plain sendMessage
    expect(deps.messages[0].txnId).toContain('chat');
  });

  it('skips with no channels chosen', async () => {
    const deps = fakeDeps({ ...responsible, channels: [] });
    await runAction(rule({ steps: [notice({ actionArg: 'x' })] }), ctx(), deps);
    expect(deps.emails).toHaveLength(0);
    expect(deps.messages).toHaveLength(0);
    expect(deps.activities.some((a) => a['skipped'] === 'no delivery channel')).toBe(true);
  });

  it('sends nothing and logs once when the recipient switched news off (spec 1.241)', async () => {
    const deps = fakeDeps({ ...responsible, channels: [], email: 'a@b.ch', matrixId: '@p1:m.test' });
    await runAction(rule({ steps: [notice()] }), ctx(), deps);
    expect(deps.letters).toHaveLength(0);
    expect(deps.emails).toHaveLength(0);
    expect(deps.messages).toHaveLength(0);
    expect(deps.activities.filter((a) => a['skipped'] === 'no delivery channel')).toHaveLength(1);
  });

  it('counts the daily send cap once per step, not once per channel', async () => {
    // deliberately BELOW the cap: every channel runs, so a regression that moved the check
    // into deliverOverChannels would consult sendCount three times instead of once
    const counted: number[] = [];
    const deps = fakeDeps({
      ...responsible, channels: [DeliveryChannel.Post, DeliveryChannel.Email, DeliveryChannel.Chat],
      email: 'a@b.ch', matrixId: '@p1:m.test',
    });
    deps.sendCount = async () => { counted.push(1); return 1; };
    await runAction(rule({ steps: [notice()] }), ctx(), deps);
    expect(deps.letters).toHaveLength(1);
    expect(deps.emails).toHaveLength(1);
    expect(deps.messages).toHaveLength(1);
    expect(counted).toHaveLength(1);
  });

  it('still stops every channel once the cap is reached', async () => {
    const deps = fakeDeps({
      ...responsible, channels: [DeliveryChannel.Post, DeliveryChannel.Email, DeliveryChannel.Chat],
      sendCount: MAX_RULE_SENDS_PER_DAY, email: 'a@b.ch', matrixId: '@p1:m.test',
    });
    await runAction(rule({ steps: [notice()] }), ctx(), deps);
    expect(deps.letters).toHaveLength(0);
    expect(deps.emails).toHaveLength(0);
    expect(deps.messages).toHaveLength(0);
    expect(deps.activities.some((a) => a['skipped'] === 'daily send cap')).toBe(true);
  });

  it('keeps delivering when a channel throws', async () => {
    // the realistic failure: not a missing address but a Storage/SMTP/Synapse error
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Post, DeliveryChannel.Chat], matrixId: '@p1:m.test' });
    deps.generateLetterPdf = async () => { throw new Error('boom'); };
    await runAction(rule({ steps: [notice()] }), ctx(), deps);
    expect(deps.messages).toHaveLength(1);
    expect(deps.activities.some((a) => a['channel'] === DeliveryChannel.Post && a['error'] === 'boom')).toBe(true);
  });

  it('asks for the recipient channels of the right source', async () => {
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Chat], matrixId: '@p1:m.test' });
    await runAction(rule({ steps: [notice()] }), ctx(), deps);
    expect(deps.channelAsks).toEqual([{ personKey: 'p1', tenantId: TENANT, source: 'news' }]);

    const invoiceDeps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Chat], matrixId: '@p1:m.test', invoice: { invoice: {}, positions: [] } });
    await runAction(rule({ steps: [step({ action: 'deliverInvoice', actionArg: 'x' })] }), ctx({ relatedKey: 'invoice.i1' }), invoiceDeps);
    expect(invoiceDeps.channelAsks).toEqual([{ personKey: 'p1', tenantId: TENANT, source: 'invoice' }]);
  });

  it('deliverInvoice refuses a relatedKey that is not an invoice', async () => {
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Email], email: 'a@b.ch' });
    await runAction(rule({ steps: [step({ action: 'deliverInvoice', actionArg: 'x' })] }), ctx({ relatedKey: 'membership.m1' }), deps);
    expect(deps.emails).toHaveLength(0);
    expect(deps.activities.some((a) => a['error'] === 'deliverInvoice needs an invoice relatedKey')).toBe(true);
  });

  it('deliverInvoice puts the invoice and its positions in the payload', async () => {
    const invoice: InvoiceWithPositions = { invoice: { okey: 'i1', invoiceId: '2026-001' }, positions: [{ okey: 'p1' }] };
    const deps = fakeDeps({ ...responsible, channels: [DeliveryChannel.Post], invoice });
    await runAction(rule({ steps: [step({ action: 'deliverInvoice', actionArg: 'invoice-template' })] }), ctx({ relatedKey: 'invoice.i1' }), deps);
    expect(deps.letters[0].payload['invoice']).toEqual(invoice.invoice);
    expect(deps.letters[0].payload['positions']).toEqual(invoice.positions);
  });
});

describe('signContract', () => {
  const kindDoc: ContractKindDoc = {
    name: 'Skiff-Lagerplatz', templateKey: 'skiffplatz-vereinbarung', terms: { rent: '600.00' },
    signers: [
      { role: 'applicant', responsibilityKey: '', signOrder: 0, label: 'Mieterin / Mieter' },
      { role: 'responsibility', responsibilityKey: 'president', signOrder: 1, label: 'Präsident SCS' },
    ],
  };
  const approved = () => ctx({
    event: 'approval.decided', personKey: 'anna', relatedKey: 'person.anna',
    params: { decision: 'approved', kind: 'skiffPlatz', approvalKey: 'ap1' },
  });
  const signRule = rule({ steps: [step({ action: 'signContract', actionArg: 'skiffPlatz' })] });
  const base = {
    contractKind: kindDoc,
    postal: { street: 'Seestrasse 1', zipCity: '8712 Stäfa' },
    requester: { key: 'anna', name1: 'Anna', name2: 'Muster', modelType: 'person', type: '', subType: '', label: '' } as AvatarInfo,
    responsibilities: { president: { responsibleAvatar: { key: 'dieter', name1: 'Dieter', name2: 'Widmer' } as AvatarInfo } },
    emails: { anna: 'anna@example.ch', dieter: 'dieter@example.ch' },
  };

  it('queues one signing with the applicant and the resolved officials', async () => {
    const deps = fakeDeps(base);
    await runAction(signRule, approved(), deps);
    expect(deps.signings).toHaveLength(1);
    const s = deps.signings[0];
    expect(s).toMatchObject({ templateId: 'skiffplatz-vereinbarung', sourceRef: 'approval.ap1', personKey: 'anna', kind: 'skiffPlatz' });
    const blocks = (s.payload['signatureBlocks'] as { name: string }[]).map((b) => b.name);
    expect(blocks).toEqual(['Anna Muster', 'Dieter Widmer']);
  });

  it('does not wait on a resolved assignee', async () => {
    const deps = fakeDeps(base);
    await runAction(signRule, approved(), deps);
    expect(deps.signings).toHaveLength(1);
  });

  it('aborts when a signer has no email', async () => {
    const deps = fakeDeps({ ...base, emails: { anna: 'anna@example.ch' } });
    await runAction(signRule, approved(), deps);
    expect(deps.signings).toHaveLength(0);
    expect(deps.activities.some((a) => String(a['error']).includes('email'))).toBe(true);
  });

  it('is idempotent on an existing run', async () => {
    const deps = fakeDeps({ ...base, esignRun: true });
    await runAction(signRule, approved(), deps);
    expect(deps.signings).toHaveLength(0);
  });

  it('refuses an event without an approvalKey', async () => {
    const deps = fakeDeps(base);
    await runAction(signRule, ctx({ personKey: 'anna', params: {} }), deps);
    expect(deps.signings).toHaveLength(0);
  });

  it('aborts when there is no postal address', async () => {
    const deps = fakeDeps({ ...base, postal: undefined });
    await runAction(signRule, approved(), deps);
    expect(deps.signings).toHaveLength(0);
    expect(deps.activities.some((a) => String(a['error']).includes('postal'))).toBe(true);
  });

  it('aborts and logs when a role is vacant (archived responsibility, no admin fallback)', async () => {
    const deps = fakeDeps({ ...base, responsibilities: { president: { isArchived: true, responsibleAvatar: avatar('dieter') } }, tenantAdmin: avatar('admin') });
    await runAction(signRule, approved(), deps);
    expect(deps.signings).toHaveLength(0);
    expect(deps.activities.some((a) => String(a['error']).includes('no responsible person'))).toBe(true);
  });

  describe('responsibleOf', () => {
    const resp = avatar('resp');
    const del = avatar('del');
    it('is undefined for undefined, archived and out-of-window responsibilities', () => {
      expect(responsibleOf(undefined, TODAY)).toBeUndefined();
      expect(responsibleOf({ responsibleAvatar: resp, isArchived: true }, TODAY)).toBeUndefined();
      expect(responsibleOf({ responsibleAvatar: resp, validTo: '20260101' }, TODAY)).toBeUndefined();
      expect(responsibleOf({ responsibleAvatar: resp, validFrom: '20270101' }, TODAY)).toBeUndefined();
    });
    it('chooses the active delegate over the responsible', () => {
      expect(responsibleOf({ responsibleAvatar: resp, delegateAvatar: del, delegateValidFrom: '20260801', delegateValidTo: '20260831' }, TODAY)).toBe(del);
    });
    it('chooses the responsible when the delegate window is over, undefined when vacant', () => {
      expect(responsibleOf({ responsibleAvatar: resp, delegateAvatar: del, delegateValidTo: '20260101' }, TODAY)).toBe(resp);
      expect(responsibleOf({ responsibleAvatar: avatar('') }, TODAY)).toBeUndefined();
    });
  });
});

describe('fileContract', () => {
  const completed = () => ctx({
    event: 'esign.completed', personKey: 'anna', relatedKey: 'approval.ap1',
    params: { kind: 'skiffPlatz', approvalKey: 'ap1', signedPdfPath: 'tenants/scs/esign/e1/signed.pdf', esignId: 'e1' },
  });
  const fileRule = rule({ steps: [
    { action: 'fileContract', actionArg: 'skiffPlatz' },
    { action: 'openChat', actionArg: 'Ausschuss Boote', messageKey: '@workflow/messages.contractFiled' },
  ] });
  const base = {
    contractKind: { name: 'Skiff-Lagerplatz', orgKey: 'scs', contractType: 'lease' } as ContractKindDoc,
    requester: { key: 'anna', name1: 'Anna', name2: 'Muster', modelType: 'person', type: '', subType: '', label: '' } as AvatarInfo,
  };

  it('files the contract and hands the link to the next step', async () => {
    const deps = fakeDeps(base);
    deps.translate = async (_t, key, params) => `${key}|${params['contractLink']}`;
    await runAction(fileRule, completed(), deps);
    expect(deps.contracts[0]).toMatchObject({ sourceRef: 'approval.ap1', signedPdfPath: 'tenants/scs/esign/e1/signed.pdf', orgKey: 'scs' });
    expect(deps.chats[0].body).toBe('@workflow/messages.contractFiled|https://app.seeclub.org/contract/detail/c1');
  });

  it('fileContract is idempotent', async () => {
    const deps = fakeDeps({ ...base, existingContract: 'c0' });
    deps.translate = async (_t, key, params) => `${key}|${params['contractLink']}`;
    await runAction(fileRule, completed(), deps);
    expect(deps.contracts).toHaveLength(0);
    expect(deps.chats[0].body).toContain('/contract/detail/c0');
  });

  // The real translate fills single-brace params and leaves unknown ones literal.
  const fill = async (_t: string, _key: string, params: Record<string, string>) =>
    'Vertrag: {contractLink}'.replace(/\{(\w+)\}/g, (m, k: string) => params[k] ?? m);

  it('kind missing: contractLink reads «wird nachgereicht» and the chat has no placeholder', async () => {
    const deps = fakeDeps({ ...base, contractKind: undefined });
    deps.translate = fill;
    await runAction(fileRule, completed(), deps);
    expect(deps.contracts).toHaveLength(0);
    expect(deps.chats[0].body).toBe('Vertrag: wird nachgereicht');
    expect(deps.chats[0].body).not.toContain('{contractLink}');
    expect(deps.activities.some((a) => String(a['error']).includes('contract kind or applicant missing'))).toBe(true);
  });

  it('appBaseUrl throws: the contract is filed, the link reads «wird nachgereicht», the error is logged', async () => {
    const deps = fakeDeps(base);
    deps.translate = fill;
    deps.appBaseUrl = async () => { throw new Error('no domain'); };
    await runAction(fileRule, completed(), deps);
    expect(deps.contracts).toHaveLength(1);
    expect(deps.chats[0].body).toBe('Vertrag: wird nachgereicht');
    expect(deps.activities.some((a) => String(a['error']).includes('no domain'))).toBe(true);
  });

  it('filing throws: the next chat still gets a readable contractLink', async () => {
    const deps = fakeDeps(base);
    deps.translate = fill;
    deps.fileSignedContract = async () => { throw new Error('gcs down'); };
    await runAction(fileRule, completed(), deps);
    expect(deps.chats[0].body).toBe('Vertrag: wird nachgereicht');
  });
});
