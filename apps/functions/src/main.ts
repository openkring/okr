import './init'; // Import the initialization logic to ensure Firebase Admin SDK is initialized

import * as Test from './test';
import * as Address from './address';
import * as FinanceDocument from './finance-document';
import * as FinanceCreated from './finance-created';
import * as Calendar from './calendar';
import * as Replication from './replication';
import * as Auth from './auth';
import * as AccountSync from './auth/account-sync';
import * as AuthAdmin from './auth/auth-admin';
import * as LoginId from './auth/login-id';
import * as LoginWithLoginId from './auth/login-with-login-id';
import * as Passkey from './auth/passkey';
import * as StepUp from './auth/step-up';
import * as LoginIdAdmin from './auth/login-id-admin';
import * as MatrixSimple from './matrix-simple';
import * as MatrixMembershipSync from './matrix-simple/membership-sync';
import * as MatrixPostPolicy from './matrix-simple/post-policy-sync';
import * as MatrixAdmin from './matrix-simple/matrix-admin';
import * as MatrixUser from './matrix-simple/matrix-user';
import * as Rag from './rag';
import * as Ocr from './ocr';
import * as Vectorize from './vectorize';
import * as Video from './video';
import * as FileTransfer from './file-transfer';
import * as Learning from './learning';
import * as Group from './group';
import * as Course from './course';
import * as Storage from './storage';
import * as Membership from './membership';
import * as Expense from './expense';
import * as Booking from './booking';
import * as Invoice from './invoice';
import * as Bill from './bill';
import * as BankImport from './bank-import';
import * as Email from './email';
import * as Bexio from './bexio';
import * as BexioRouter from './bexio/bexio-router';
import * as BexioSchedules from './bexio/bexio-schedules';
import * as Gateway from './_gateway';
import * as ZefixRouter from './_gateway/zefix-router';
import * as Location from './location';
import * as Srv from './srv';
import * as SrvRouter from './srv/srv-router';
import * as Flighttracker from './flighttracker';
import * as Session from './session';
import * as Task from './task';
import * as Trip from './trip';
import * as Pdf from './pdf';
import * as Esign from './esign';
import * as Alias from './alias';
import * as Forms from './forms';
import * as Vcard from './vcard';
import * as ContactsDav from './contacts-dav';
import * as Person from './person';
import * as Privacy from './privacy';
import * as Tenant from './tenant';
import * as WorkflowEmit from './workflow/emit';
import * as WorkflowUiEvent from './workflow/ui-event';
import * as WorkflowOutbox from './workflow/outbox';
import * as Approval from './approval';
import * as Content from './content';
import * as Contract from './contract';
import * as Journal from './journal';
import * as Marketplace from './marketplace';
import * as uhu from './uhu';

// For local development: firebase emulators:start --only functions

// This file only imports and re-exports: each function loads its own modules only (scripts/split-functions.mjs).
// Code that every function needs belongs in init.ts.

// auth
export const createCustomToken = Auth.createCustomToken; // uid
export const createFirebaseUser = Auth.createFirebaseUser; // email, password, displayName
export const getUidByEmail = Auth.getUidByEmail;  // email
export const getFirebaseUser = Auth.getFirebaseUser; // uid
export const setPassword = Auth.setPassword; // uid, password
export const updateFirebaseUser = Auth.updateFirebaseUser; // uid, email, displayName, emailVerified, disabled, phone, photoUrl
export const listFirebaseUsers = Auth.listFirebaseUsers;
export const listBkUsers = Auth.listBkUsers;
export const listMyLoginTenants = Auth.listMyLoginTenants;
// app switcher without a second sign-in (2026-12-18): one-time code for the person's own login in another tenant
export { createTenantHandoff, redeemTenantHandoff } from './auth/tenant-handoff';
export const deleteFirebaseAuthUser = Auth.deleteFirebaseAuthUser;
export const sendEmail = Auth.sendEmail;

// replication
export const onAddressChange = Replication.onAddressChange;
export const onResourceChange = Replication.onResourceChange;
export const onPersonChange = Replication.onPersonChange;
export const onOrgChange = Replication.onOrgChange;
export const onAppConfigChange = Replication.onAppConfigChange;
// a new personal or work relation goes to the operator tenant (bka) too
export { onPersonalRelCreated, onWorkrelCreated } from './operator-share';

// matrix-simple (Simpler Firebase → Matrix token exchange)
export const getMatrixCredentials = MatrixSimple.getMatrixCredentials;
export const requestGroupRoomAccess = MatrixSimple.requestGroupRoomAccess;
export const provisionMatrixUser = MatrixSimple.provisionMatrixUser;
export const renameMatrixRoom = MatrixSimple.renameMatrixRoom;
export const invitePersonToGroupRoom = MatrixSimple.invitePersonToGroupRoom;
export const kickPersonFromGroupRoom = MatrixSimple.kickPersonFromGroupRoom;
export const deleteMatrixRoom = MatrixSimple.deleteMatrixRoom;
export const setKioskCallRoomPolicy = MatrixSimple.setKioskCallRoomPolicy;
export const deactivateMatrixUser = MatrixSimple.deactivateMatrixUser;
export const repairMatrixDisplayNames = MatrixSimple.repairMatrixDisplayNames;
export const repairMatrixAvatars = MatrixSimple.repairMatrixAvatars;
export const listMatrixRooms = MatrixSimple.listMatrixRooms;
export const getRoomDetails = MatrixSimple.getRoomDetails;
export const getAllMembersFromRoom = MatrixSimple.getAllMembersFromRoom;
export const getRoomMessages = MatrixSimple.getRoomMessages;
export const getMemberDetails = MatrixSimple.getMemberDetails;
export const addMatrixRoomAlias = MatrixSimple.addMatrixRoomAlias;
export const sendCallNotification = MatrixSimple.sendCallNotification;
export const registerMatrixPusher = MatrixSimple.registerMatrixPusher;
export const unregisterMatrixPusher = MatrixSimple.unregisterMatrixPusher;
export const matrixPushGateway = MatrixSimple.matrixPushGateway;
export const backfillMatrixRoomTenants = MatrixSimple.backfillMatrixRoomTenants;
// Mandantenzuordnung von Hand, fuer Raeume die der Backfill nicht ableiten kann (Bruecken-Raeume)
export const listUnassignedMatrixRooms = MatrixSimple.listUnassignedMatrixRooms;
export const assignMatrixRoomTenants = MatrixSimple.assignMatrixRoomTenants;
// Ad-hoc-Chats: ein Chat mit mehreren Personen ohne eigene Gruppe (spec 2026-09-01)
export const createAdhocChat = MatrixSimple.createAdhocChat;
export const leaveAdhocChat = MatrixSimple.leaveAdhocChat;
export const addAdhocChatMembers = MatrixSimple.addAdhocChatMembers;
// Chat-Aktionen (TOC 1.109): Mitglied aus Ad-hoc-Chat entfernen, «Für alle» anheften
export const removeAdhocChatMember = MatrixSimple.removeAdhocChatMember;
export const setChatPins = MatrixSimple.setChatPins;
export const sendChatEmailDigests = MatrixSimple.sendChatEmailDigests;
// onGroupDocWritten: groups/{groupId}, one trigger fanning out to the seven former group triggers (replication, adminKeys, name, postPolicy, chatMode, chatCleanup, pinboard; 1.118 A3)
export const onGroupDocWritten = Group.onGroupDocWritten;
// onResponsibilityDocWritten: responsibilities/{id}, one trigger fanning out to mailAlias (Infomaniak redirection of the role address, spec 1.186)
// and vault (members of the office's vault, spec 1.196 §6); resendMailAliasConfirmation: callable (spec 1.186)
export { onResponsibilityDocWritten } from './responsibility';
export { resendMailAliasConfirmation } from './infomaniak';
// Tresor (spec 1.196 §9.1): onVaultWritten fills an office vault's members on create and removes entries, shares and files on delete;
// onUserKeysWritten stamps keysReplacedAt and tells the person; onVaultRecoveryWritten checks approvals (§15.5) and tells trustees and members;
// vault: callable (fileUrl, deleteFile, endHandover, pendingMembers, replaceBackupKey, proposeTrusteeChange; recoveryShare is retired, §15.3).
// The daily windows, leaver pruning and trustee-change expiry run in nightlyMaintenance (vaultWindows).
export { onVaultWritten, onUserKeysWritten, onVaultRecoveryWritten, vault } from './vault';
// onCourseDocWritten: courses/{courseId}, mirrors trainers[]/responsiblePersons[] into trainerKeys/responsibleKeys for firestore.rules (spec 1.132 §6.1)
export const onCourseDocWritten = Course.onCourseDocWritten;
// requestCourseCompensation: a responsible person asks for the trainers' compensation of a locked course → forReview bookings + treasurer task (spec 1.132 §7.6)
export const requestCourseCompensation = Course.requestCourseCompensation;
// Trainer-Abrechnung (spec 1.167 §7.4): previewTrainerInvoice renders the draft PDF; sendTrainerInvoice prices the month,
// writes the trainer invoice + draft bill (native books) and tasks the treasurer; downloadTrainerInvoice serves the sent PDF;
// rejectTrainerInvoice sends it back (treasurer), markTrainerInvoicePaid closes it in bexio books
export { previewTrainerInvoice, sendTrainerInvoice, downloadTrainerInvoice, rejectTrainerInvoice, markTrainerInvoicePaid, onBillWrittenTrainerMirror, onTrainerAgreementWritten } from './trainer-billing';
// Haushalte (spec 1.168): saveHousehold is the only write path of `households` (members change name/payer/contact/bundle or leave; admins do the rest)
export { saveHousehold } from './household';
// courseAnswer: the page behind the personal course invitation link — an invited applicant answers without login (spec 1.152 §8.3)
export const courseAnswer = Course.courseAnswer;
// listCourseApplicants: the applicants a course manager may invite, filtered by D7 (name, type, age, course, state only) (spec 1.152 §8.1, §11)
export const listCourseApplicants = Course.listCourseApplicants;
// inviteApplicantsToCourse: mails the personal answer link and sets courseState 'invited' (spec 1.152 §8.2)
export const inviteApplicantsToCourse = Course.inviteApplicantsToCourse;
// courseApplicantCounts: places taken per course for the course list, one call per list (spec 1.152 §10, A7)
export const courseApplicantCounts = Course.courseApplicantCounts;
// onMembershipDocWritten: memberships/{membershipId}, one trigger fanning out to the four former membership triggers (matrixSync, pinboardSource, accountSync, exitSettlement; 1.118 A4)
export const onMembershipDocWritten = Membership.onMembershipDocWritten;
export const resolveNotesRoom = MatrixSimple.resolveNotesRoom;

// Pinnwand: alle schreiben an alle, Antworten privat (spec 2026-10-11, TOC 1.95)
export const sendChatReminders = MatrixSimple.sendChatReminders;
export const createPinboard = MatrixSimple.createPinboard;
export const updatePinboard = MatrixSimple.updatePinboard;
export const archivePinboard = MatrixSimple.archivePinboard;
export const leavePinboard = MatrixSimple.leavePinboard;
export const joinPinboard = MatrixSimple.joinPinboard;
export const listAvailablePinboards = MatrixSimple.listAvailablePinboards;
// membership → Matrix-room sync (server-side backstop; chat design review #3)
export const reconcileGroupRoomMembers = MatrixMembershipSync.reconcileGroupRoomMembers;
export const syncRoomPostPolicy = MatrixPostPolicy.syncRoomPostPolicy;
// matrixAdmin: one router callable for the 19 Matrix admin callables above, which stay as aliases (TOC 3.41 A1)
export const matrixAdmin = MatrixAdmin.matrixAdmin;
// matrixUser: one router callable for 15 user-facing chat callables above (aliases) plus syncFirebaseProfileToMatrix (op only, no export) (TOC 3.41 A2)
export const matrixUser = MatrixUser.matrixUser;
// group-room drift: report room members without a membership, and prune them on demand
export const auditGroupRoomMembers = MatrixMembershipSync.auditGroupRoomMembers;
export const pruneGroupRoomExtras = MatrixMembershipSync.pruneGroupRoomExtras;

// membership → user-account sync (spec 2026-08-12-membership-account-sync-design.md)
export const syncPersonAccount = AccountSync.syncPersonAccount;

// Benutzername (spec 2026-09-30-login-id-spec.md): daily backfill sweep — assigns a loginId
// to every user who does not yet have one
export const assignMissingLoginIds = LoginId.assignMissingLoginIds;
// Login by Benutzername (spec 2026-09-30-login-id-spec.md §5.1): verifies the password server-side
// and hands back a custom token so the client never learns the account's email.
export const loginWithLoginId = LoginWithLoginId.loginWithLoginId;
export const passkey = Passkey.passkey;
// The signed-in person confirms by password before a sensitive action (spec 1.228, Plan F); by passkey: ops of `passkey`.
export const stepUp = StepUp.stepUp;
// Admin changes to the login identity (spec 2026-09-30-login-id-spec.md §3, §6b): hand the real
// email from one account to another (the swap), and change a Benutzername on purpose.
export const swapLoginEmail = LoginIdAdmin.swapLoginEmail;
export const setLoginId = LoginIdAdmin.setLoginId;
// authAdmin: one router callable for setUserRoles and the 12 auth admin callables above (createCustomToken … deleteFirebaseAuthUser,
// syncPersonAccount, swapLoginEmail, setLoginId), which stay as aliases (TOC 3.41 A5)
export const authAdmin = AuthAdmin.authAdmin;

// workflow trigger rules — event producers, the side-effect outbox and the approval step
// (specs 2026-08-12-workflow-trigger-rules-design.md, 2026-08-15-approval-workflow-spec.md)
export const onReservationCreated = WorkflowEmit.onReservationCreated;
export { onApplicationDocWritten } from './workflow/on-application-doc-written';
// UI-originated triggers: a CMS button press / a menu selection with no document behind it
export const emitUiEvent = WorkflowUiEvent.emitUiEvent;
export const onWorkflowOutbox = WorkflowOutbox.onWorkflowOutbox;
export const decideApproval = Approval.decideApproval;
export const onApprovalDecided = Approval.onApprovalDecided;

// oidc-bridge removed (C-3): unused, insecure OIDC IdP. Matrix auth uses the
// token-exchange approach (getMatrixCredentials in matrix-simple) instead.

// calendar
export const generateCalendarICS = Calendar.generateCalendarICS;
export const getPublicCalEvents = Calendar.getPublicCalEvents;
export const ensureCalendarFeedToken = Calendar.ensureCalendarFeedToken;
export const calendarFeed = Calendar.calendarFeed;
export const onCalEventCommentCreated = Calendar.onCalEventCommentCreated;
export const onCalEventDocumentCreated = Calendar.onCalEventDocumentCreated;
export const onInvitationCreated = Calendar.onInvitationCreated;
export const onInvitationWritten = Calendar.onInvitationWritten;
export const onCaleventWritten = Calendar.onCaleventWritten;
export const invitationAnswer = Calendar.invitationAnswer;
export const getOnlineMeetingToken = Calendar.getOnlineMeetingToken;
export const inviteGuestByEmail = Calendar.inviteGuestByEmail;
export const notifyCaleventOrganiser = Calendar.notifyCaleventOrganiser;
export const subscribeExternalCalendar = Calendar.subscribeExternalCalendar;     // spec 1.240
export const refreshExternalCalendar = Calendar.refreshExternalCalendar;
export const unsubscribeExternalCalendar = Calendar.unsubscribeExternalCalendar;
export { calendarSync } from './calendar/google-sync';        // spec 1.244: router: connectStart, connectFinish, syncNow, disconnect (own sync only)
export { calendarSyncOauth } from './calendar/google-sync';   // Google OAuth redirect URI: parks the sealed grant as pending, 302 back to /calevent/my/c-calevents

export { onCalendarSyncEvent, onCalendarSyncComment } from './calendar/google-sync';   // spec 1.244: calevent/comment writes go to the connected Google calendars
export { congratsFile, onCongratsDeleted } from './congrats';   // spec 1.251: files of the celebration cards (upload, read, seen) and their clean-up
export { onCalendarSyncDeleted } from './calendar/google-sync';   // a deleted calendar-syncs row revokes the grant and removes token, state and Google calendar (retry)

// badge
export { onBadgeCountsWritten } from './badge/on-badge-counts-written';
export { onUserNotificationsWritten } from './user/on-user-notifications-written';   // users/{uid}: keep `notifications` and the old delivery fields in step, badge follows the switches (spec 1.241)
export { syncPortalDevice } from './badge/sync-portal-device';
export { deleteMyLogin } from './auth/delete-my-login';

// email
export const onMailJob = Email.onMailJob;
export const sendGroupEmail = Email.sendGroupEmail;
export const renderEmailPreview = Email.renderEmailPreview;
export const getMailingRecipients = Email.getMailingRecipients;  // Versand Zustellung table (spec 1.145)
export const sendMailing = Email.sendMailing;                    // Versand: checks the caller, writes mailings (spec 1.145 P2)
export const sendTestMailing = Email.sendTestMailing;            // Versand: the caller's draft as one mail to the caller's own account (spec 1.176)
export const onMailing = Email.onMailing;                        // Versand fan-out: mailJobs, notices, push
export const mailingAnswer = Email.mailingAnswer;                // Versand: answer page behind the mail's personal link
export const mailingWeb = Email.mailingWeb;                      // Versand: public web version behind «Im Browser ansehen» (spec 1.172)
export const setMailingWebVersion = Email.setMailingWebVersion;  // Versand: turns the web version off (spec 1.172)
export const getNoticeAttachment = Email.getNoticeAttachment;    // signed URL for a Mitteilung file
export const getMailingLetters = Email.getMailingLetters;        // Versand Post: state + signed URL of the letters PDF (P3)
export const getMailingDeliveries = Email.getMailingDeliveries;  // Versand overview: Mailtrap status per E-Mail recipient (emailEvents)
export { quoteMailingLetters } from './pingen';                    // Versand Post: letters, pages, price + signed token before sending (spec 1.150)
export { setPostDefaults } from './pingen/set-post-defaults';    // Versand Post: an admin stores the tenant's default letter options (spec 1.150)
export { onSendingCreated } from './pingen';                        // Versand Post: submits each queued letter to Pingen, failure becomes a task (spec 1.150)

// bexio router (3.41 A6) + one 06:00 sync slot (D4); the six names below stay as aliases
export const bexio = BexioRouter.bexio;
export const bexioMorningSync = BexioSchedules.bexioMorningSync;

// bexio contact sync
export const getBexioContacts = Bexio.getBexioContacts;
export const createBexioContact = Bexio.createBexioContact;
export const updateBexioContact = Bexio.updateBexioContact;

// bexio invoice create
export const createBexioInvoice = Bexio.createBexioInvoice;

// bexio invoice sync
export const showInvoicePdf = Bexio.showInvoicePdf;

// bexio bill sync
export const showBillPdf = Bexio.showBillPdf;

// bexio journal sync
export const scheduleBexioJournalSync = Bexio.scheduleBexioJournalSync;

// srv router (3.41 A8); the four names below stay as aliases
export const srv = SrvRouter.srv;

// srv (Regasoft SRV) contact sync
export const getSrvContacts = Srv.getSrvContacts;
export const getSrvMemberDetail = Srv.getSrvMemberDetail;
export const createSrvContact = Srv.createSrvContact;
export const updateSrvContact = Srv.updateSrvContact;

// zefix router (3.41 A8); zefixSearch/zefixGetByUid stay as aliases
export const zefix = ZefixRouter.zefix;

// zefix registry lookup
// external-data-gateway: zefix retrofitted onto the gateway (cache + quota + attribution)
export const zefixSearch = Gateway.zefixSearch;
export const zefixGetByUid = Gateway.zefixGetByUid;

// search.ch person-address lookup
// external-data-gateway: retrofitted onto the gateway (tenant-scoped cache + quota + attribution)
export const searchChSearchPerson = Gateway.searchChSearchPerson;

// google file search rag
export const getOrCreateStore = Rag.getOrCreateStore;
export const queryRag = Rag.queryRag;
// OCR result trigger (the OCR/RAG storage handlers run inside onStorageFinalized / onStorageDeleted below)
export const onOcrResultWritten = Ocr.onOcrResultWritten;
export const redoExpenseOcr = Ocr.redoExpenseOcr;
// document renderings: raster → SVG (vtracer)
export const vectorizeDocument = Vectorize.vectorizeDocument;
// storage trigger: album videos → playable mp4 + poster frame (ffmpeg renderings)
export const onAlbumVideoFinalized = Video.onAlbumVideoFinalized;
// storage triggers (default bucket): finalize = OCR + RAG index; delete = RAG remove + album renderings reap.
// Delete only covers real Storage deletions; the UI's delete ARCHIVES and leaves the object in place.
export const onStorageFinalized = Storage.onStorageFinalized;
export const onStorageDeleted = Storage.onStorageDeleted;
// expense creation (CF-only writes to the `expenses` collection)
export const createExpense = Expense.createExpense;
export const deleteExpense = Expense.deleteExpense;
export const updateExpense = Expense.updateExpense;
export const onExpenseDone = Expense.onExpenseDone;
// treasurer approve/reject on forReview bookings (bookings/booking-lines are CF-write-only)
export const reviewBooking = Booking.reviewBooking;
// manual journal entries (create/update/delete) — same reason: bookings are CF-write-only
export const writeBooking = Booking.writeBooking;
// yearly depreciation run: one booking per books and fiscal year + one asset movement per asset (spec 1.103)
export { postDepreciation } from './asset/post-depreciation';
// add a Beleg to a booking: signed upload into the private bucket, then the finance-document + documentKeys
export const prepareBookingVoucherUpload = Booking.prepareBookingVoucherUpload;
export const attachBookingVoucher = Booking.attachBookingVoucher;
export const writeInvoice = Invoice.writeInvoice;
export const issueInvoice = Invoice.issueInvoice;
export const recordInvoicePayment = Invoice.recordInvoicePayment;
// Stripe tenant billing: save a payment method, pay one of our invoices online (success arrives by webhook)
export { createPaymentMethodSession, removePaymentMethod } from './collection/payment-method';
export { createInvoicePaymentSession } from './collection/pay-invoice';
export { setSubscriptionOptions, setBillingEmail } from './billing/options';
// Prepaid credit (Guthaben): quote, top-up invoice, auto top-up settings; the auto top-up and the credit of a paid top-up
export { quoteCredit, createTopUpInvoice, setAutoTopUp } from './credit/credit-callables';
export { onAutoTopUpRequested } from './credit/auto-topup.trigger';
// a billing invoice turned paid: credits a top-up; a paid subscription invoice can return pastDue/closing to active
export { onBillingInvoicePaid } from './credit/topup-paid.trigger';
// Website publish (spec 1.153): render the public site from Firestore and release it to its Hosting site; rollback
export { publishWebsite, rollbackWebsite, getHostingDomains, listWebsiteReview, checkWebsiteLinks, createWebsite, setWebsiteArchived, updateWebsiteOperator, onPageWrittenForWebsite, onSectionWrittenForWebsite } from './website';
// Monthly billing run (plan 2): the morning job on the 1st requests one run per billed tenant; this trigger bills it
export { onBillingRunRequested } from './billing/billing-run';
// Tenant admins read their own bkaiser invoices (operator books are closed to them under the rules) and a signed PDF link
export { listMyBillingInvoices, getMyBillingInvoicePdf } from './billing/my-invoices';
export { clearBillingFlags, getBillingOverview, setTenantBilling, setTenantState } from './billing/operator';
export const cancelInvoice = Invoice.cancelInvoice;
export const createPaymentConfirmation = Invoice.createPaymentConfirmation;
export const createInvoiceReminder = Invoice.createInvoiceReminder;
export const sendInvoiceEmail = Invoice.sendInvoiceEmail;
export const getInvoiceEmailDraft = Invoice.getInvoiceEmailDraft;
export const previewInvoicePdf = Invoice.previewInvoicePdf;
export const markInvoiceSent = Invoice.markInvoiceSent;
export const getReminderPrintPdf = Invoice.getReminderPrintPdf;
export const waiveReminderFee = Invoice.waiveReminderFee;
export const recordBillPayment = Bill.recordBillPayment;
export const unlinkBillPayment = Bill.unlinkBillPayment;
export const writeBill = Bill.writeBill;
export const bookBill = Bill.bookBill;
export const updateBillDetails = Bill.updateBillDetails;
export const getBillsForApproval = Bill.getBillsForApproval;
// createdAt on new bookings, bills and invoices: the accounting overview's «Seit deinem letzten Besuch»
export const onBookingCreated = FinanceCreated.onBookingCreated;
export const onBillCreated = FinanceCreated.onBillCreated;
export const onInvoiceCreated = FinanceCreated.onInvoiceCreated;
// bank import: the only write path from bank-import-rows into the ledger (spec 1.60 §7)
export const postBankImport = BankImport.postBankImport;
// bexio journal import: mapped entries posted directly as bookings (spec 1.60 §12)
export const postJournalImport = BankImport.postJournalImport;

// address
export const generateQrBill = Address.generateQrBill;

// location conversion (address ↔ coords ↔ what3words)
export const convertLocation = Location.convertLocation;
// postal address → coordinates (the Maps key of the apps cannot geocode)
export const geocodeAddress = Location.geocodeAddress;
export const getTimezone = Location.getTimezone;
// place search (swisstopo SearchServer) for the diary, through the gateway
export const searchPlaces = Gateway.searchPlaces;
// location avatar: Gemeinde coat of arms → canton/Bundesland → country flag, as shared avatars/location.<okey>
export const onLocationWritten = Location.onLocationWritten;

// flight tracker
export const getFlightInfo = Flighttracker.getFlightInfo;
// air traffic map (adsb.lol through the gateway)
export { getAirTraffic } from './flighttracker/air-traffic';

// session analytics
export const endSession = Session.endSession;
// session start / heartbeat with country + ASN and the session rules (security event detection, spec 1.228 §4.2)
export { registerSession } from './security';
// exports, prints, deletes and failed vault unlocks reported by the app, with the export/delete/vault rules (spec 1.228 §4.4)
export { logActivity } from './security';
// operator actions on a security event: status, note, force logout, disable, legal hold, verify (spec 1.228 §6.2)
export { handleSecurityEvent } from './security';
// the operator locks all client writes of the project, or opens them again (spec 1.228 §4.9, Plan E)
export { setSecurityLock } from './security';
// the operator exports the evidence of one or more security events as a ZIP (legal hold first, spec 1.228 §6.3, Plan E)
export { exportSecurityReport } from './security';
// every 10 minutes: login, enumeration and reset bursts from the sign-in log and the attempt counters (spec 1.228 §5)
export { securitySweep } from './security';
// role, group-admin, payment-approver and app-config security changes with the role rules P1–P4 and T7 (spec 1.228 §4.6–4.7)
export { securityAppConfigWritten, securityGroupWritten, securityResponsibilityWritten, securityUserWritten } from './security';
// IBAN changes (addresses, bills) and accounting backend switches for the payment fraud rules F1 and F3 (spec 1.228 §8a)
export { securityAccountingConfigWritten, securityAddressWritten, securityBillWritten } from './security';
// deletes, overwrites and encrypted-looking content per writer, and decoy docs, on persons, docs, bookings and trips (rules W1–W3, W9;
// addresses and bills are counted by the two triggers above; spec 1.228 Plan E)
export { securityDocumentWritten, securityJournalWritten, securityPersonWritten, securityTripWritten } from './security';
// mail jobs a user wrote directly to at least 50 recipients, with the mass mailing rules M1–M2 (spec 1.228 §8a)
export { securityMailJobCreated } from './security';
// Cloud Audit Log entries from the log sink's topic `security-audit`: ransomware and infrastructure rules, client password and email changes (spec 1.228 Plan E)
export { securityAudit } from './security';
// BLOCKING: Firebase Auth asks it at every sign-in with email and password (spec 1.228 Plan F). It is deployed only
// when it is named. Never remove this line while it is live: unregister it first (security/before-sign-in.ts).
// Straight from its file, so that no other security module can break its start.
export { beforeSignIn } from './security/before-sign-in';

// task notifications
export { onTaskDocWritten } from './task/on-task-doc-written';
// closed-group task list: membership check for chatMode 'members' groups (spec 1.75)
export const listGroupTasks = Task.listGroupTasks;

// trip statistics
export const onTripWrite             = Trip.onTripWrite;
// Logbuch damage / bug reports — emitted as workflow events, consequences configured as rules
export const reportIncident          = Trip.reportIncident;

// test
export const getEcho = Test.getEcho;

// public api (SCS website)
import * as PublicApi from './publicApi';
export const publicApi = PublicApi.publicApi;

// pdf document generation
export const generateDocument = Pdf.generateDocument;
export const getDonorReceipt = Pdf.getDonorReceipt;

// e-signature (DeepSign)
export const esignScanPredefined     = Esign.esignScanPredefined;
export const esignSendDocument       = Esign.esignSendDocument;
export const esignGetDocumentDetails = Esign.esignGetDocumentDetails;
export const esignResendInvitation   = Esign.esignResendInvitation;
export const esignDelete             = Esign.esignDelete;
export const esignSendByEmail        = Esign.esignSendByEmail;
export const esignWebhook            = Esign.esignWebhook;
export const esignArchiveSigned      = Esign.esignArchiveSigned;
export const esignWorkflowEvents     = Esign.esignWorkflowEvents;

// form submission + JS token endpoint
export const getFormToken = Forms.getFormToken;
export const submitForm = Forms.submitForm;
export const getFormDefinition = Forms.getFormDefinition;

// vCard export (spec 17)
export const vcardExport = Vcard.vcardExport;

// contacts mirror: read-only CardDAV for Apple Contacts (spec 1.159)
export const contactsDav = ContactsDav.contactsDav;
export const contactsDavAdmin = ContactsDav.contactsDavAdmin;

// person duplicate detection + cross-tenant merge
export const findPersonDuplicates = Person.findPersonDuplicates;
export const mergePersonIntoTenant = Person.mergePersonIntoTenant;

// org cross-tenant share — dual-tenant orgs for the partner channel (spec 1.26 C1 §6)
export { mergeOrgIntoTenant } from './org';

// partner channel — C3 metering ingest + commission run, C5 prospect signup
export { pushMetering, runCommission, submitProspect, pushMeteringToPlatform } from './business';
// C5 §5 — the partner-facing pool, and bkaiser's revocation lever
export { listProspects, claimProspect, releaseProspect, revokeProspect } from './business';
// C5 §5 — the same pool as the PARTNER's installation reaches it: an in-product proxy over the
// four above, so no partner hand-rolls a client (the C3 `pushMeteringToPlatform` argument).
export { listPoolProspects, claimPoolProspect, releasePoolProspect } from './business';

// C4 §3/§4 — the 3LS escalation queue. bkaiser-side (partner-authenticated submit/list/comment plus
// the admin-only classify/triage), and the partner-side proxy every installation ships.
export { submitTicket, listTickets, commentTicket, classifyTicket, triageTicket } from './business';
export { submitSupportTicket, listSupportTickets, commentSupportTicket } from './business';
// CRM chart: total users per month + go-live markers (platform-tenant admins only)
export { prospectUserHistory } from './business';

// diary UI (Teilprojekt 3): weather for an entry written in the app
export { fetchDiaryWeather } from './diary/fetch-diary-weather';
// spec 1.106: the photos and documents of one diary day, read live from its Drive folder
export { getDiaryMediaImage, listDiaryMedia } from './diary/list-diary-media';
// spec 1.34 TP4: day entries of the archive owner into their Drive day folder
export { exportDiaryBacklog, onDiaryDocWritten } from './diary/export-diary';
// Jasstafel (spec 1.67): a finished game's result into every diary that collects it (spec 1.77 §12.5)
export { recordDiaryLine } from './diary/record-diary-line';
// spec 1.245: the place nearest to the phone's position, morning and evening
export { recordDiaryPosition } from './diary/record-diary-position';
export { getLogbuchTrack } from './trip/get-logbuch-track';
// tracker Höhenprofil (spec 1.128): terrain heights for Strecken without GPS altitude
export { getTerrainElevations } from './elevation';
// travel journal «Eisberge» layer (spec 2.122): current Antarctic iceberg positions, BYU via the gateway
export { getIcebergs } from './iceberg';
// Übersetzer (idea 2.126): text translation + language list, Google Cloud Translation via the gateway
export { translator } from './translator';
// Swiss timetable (OJP 2.0): tracker lines (1.129 §4.2), connections (1.131), stops + departure board (1.130)
export { getTransitRoute, planTrip, searchStops, getDepartures } from './transit';
// spec 1.77 §12.4: the diary app chooses, the source app confirms
export { listMyDiaryPullOptions } from './diary/list-my-diary-pull-options';
export { listMyDiaryRequests } from './diary/list-my-diary-requests';
export { setDiaryConsent } from './diary/set-diary-consent';

// re-derive the dob/dod replicas from the live vault (the dateOfDeath migration ran and was retired 2026-10-24, spec 1.118 D3)
export { resyncVaultReplicas } from './person/resync-vault-replicas';

// mirror the tenants a person holds an account in (spec 2026-09-06 open events, decision 9)
export { onUserWritten, backfillAccountTenants } from './person/account-mirror';
export { onPersonWrittenAvatar, onAvatarCreated } from './person/avatar-mirror';

// exit fee settlement (spec 1.105): the exitSettlement handler of onMembershipDocWritten opens,
// updates, closes or reopens the treasurer's pro-rata settlement task on a changed exit; a
// not-yet-invoiced fee row is rebuilt pro rata instead.
// the treasurer's decision on that task: refund, adjust the invoice or exit on 31.12.
export { settleMembershipExit } from './member-fee/settle-membership-exit';

// member-fees generic positions (2026-09-17): 'native' accountingBackend counterpart to
// uploadToBexio/createBexioInvoice — posts 'ready' member-fees as real InvoiceModel +
// InvoicePositionModel documents
export { postMemberFees } from './member-fee/post-member-fees';

// Kostenrechnung 1.65 §6.4: free-text → cost-centre key and current-year backfill (treasurer)
export { migrateCostCenters } from './cost-center/migrate-cost-centers';
export { getMyCostCenterReport } from './cost-center/get-my-cost-center-report';
// ledger: balances per books and year, recomputed from the ledger (spec 1.177) — ops refreshLedgerBalances, getAnnualAccounts
export { ledger } from './ledger';

// address-directory projection rebuild/backfill (privacy 1.19 Phase 4)
export { rebuildAddressDirectory } from './address/rebuild-address-directory';

// tiered on-demand vault read (privacy 1.19 Phase 4, D9/D-P4-1)
export { getAddressView } from './address/get-address-view';

// postal moves (spec 1.164 §6): swisstopo search and the only write path for move / correction / cancel
export { searchSwissAddress } from './address/residence.callables';
export { recordPostalMove } from './address/residence.callables';
export { correctPostalAddress } from './address/residence.callables';
export { cancelPostalMove } from './address/residence.callables';

// tenant allocation (spec 1.47): move a person between tenants, with an audit entry
export { allocateTenant, getAllocationEmails } from './tenant-allocation';

// exchange rates
export { fetchMeteoSwissRadar } from './weather/fetch-meteoswiss-radar';
// «Orte ändern» on the weather page (2026-12-21): tags a member's new place and fetches its forecast at once
export { addWeatherPlace } from './weather/add-weather-place';

// payment
export { generatePain001 } from './payment/generate-pain001';
export { approvePaymentOrder } from './payment/approve-payment-order';
export { parseQrInvoice } from './payment/parse-qr-invoice';

// privacy 1.19 Phase 5B: GDPR/revDSG subject-access export delivery (D-P5-1) —
// exportMyData zips + signs the caller's own export (stale artifacts are reaped by nightlyMaintenance)
// signFinanceDocuments: short-lived links to vouchers in the private bucket (spec 1.74)
export const signFinanceDocuments = FinanceDocument.signFinanceDocuments;
// signVideoUrls: signed imgix poster/mp4 URLs for album videos in the private bucket (spec 1.82)
export const signVideoUrls = Video.signVideoUrls;
// prepareChatVideoUpload: chat video → room album in the private bucket, signed upload URL (spec 1.82 §8)
export const prepareChatVideoUpload = Video.prepareChatVideoUpload;
// convertChatHeic: HEIC → JPEG for chat photos from browsers that cannot decode HEIC (Chrome, Firefox, Android)
export const convertChatHeic = Video.convertChatHeic;
// ad-hoc video calls (spec 1.187): ring, answer, add a person, rejoin, hang up — Jitsi passes + ring/missed pushes
export const startVideoCall = Video.startVideoCall;
export const answerVideoCall = Video.answerVideoCall;
export const inviteToVideoCall = Video.inviteToVideoCall;
export const rejoinVideoCall = Video.rejoinVideoCall;
export const leaveVideoCall = Video.leaveVideoCall;
export const exportMyData = Privacy.exportMyData;

// privacy 1.19 Phase 5B: tenant-scoped right to erasure (D-P5-2/D-P5-6, D-L2) —
// previewMyErasure builds the honest preflight report, eraseMyData executes the erasure
// the member confirmed (token-checked against a freshly rebuilt preview)
export const previewMyErasure = Privacy.previewMyErasure;
export const eraseMyData = Privacy.eraseMyData;

// privacy 1.19 Phase 5D: admin-only conformance audit — eleven checks over the tenant's
// Firestore data, its Bearbeitungsverzeichnis and its policy state. Reads only; every
// finding links to the screen where a human fixes it.
export const runPrivacyAudit = Privacy.runPrivacyAudit;

// alias (spec 2026-08-22): der EINZIGE Schreibpfad auf `aliases`. Die Collection ist
// `allow write: if false`, weil die Document-ID deterministisch ist und ein Client-setDoc
// einen bereits gedruckten Alias still ueberschreiben wuerde; nur `.create()` des Admin SDK
// wirft bei Kollision. createAlias praegt IMMER neu (Messpunkt), resolveAlias ist idempotent
// (Identitaet des Ziels) — Spec, Entscheid 4.
export const createAlias = Alias.createAlias;
export const resolveAlias = Alias.resolveAlias;

// feature building blocks — admin-only, single server-side write path for a tenant's
// feature selection (D-BB-9). Wired with the Angular-free metadata half of the catalogue
// (`@okr/tenant-util`'s `FEATURE_BLOCKS`) — see `apps/functions/src/tenant/index.ts`.
export const applyFeatureSelection = Tenant.applyFeatureSelection;

// admin-only listing of a tenant's Storage objects (AOC "Dateien ohne DB-Eintrag").
// A client-side listAll() cannot work: storage.rules authorises via the cross-service
// firestore.get(), which does not resolve on a `list` request — see ./tenant/list-storage-files.ts.
export const listTenantStorageFiles = Tenant.listTenantStorageFiles;

// group-admin deletion of files/folders inside a group's files segment. firestore.rules
// cannot express "caller is an admin of this group" (GroupModel.admins is a list of maps),
// so this is the only write path a group admin who is neither content manager, folder
// owner nor document author has. See ./content/delete-group-content.ts.
export const deleteGroupContent = Content.deleteGroupContent;
export const updateGroupFolder = Content.updateGroupFolder;

// public, unauthenticated health check for external uptime monitoring (BetterStack).
// Verifies the backend is up and can reach Firestore. See ./health.
export { healthz } from './health';

// contracts (spec 1.5 §6.2; the daily deadline scan is the contractDeadlineScan job of morningJobs)
export const onContractWritten = Contract.onContractWritten;
// contract dossier files: signed upload, register (SHA-256) and signed view links (spec 1.5 §7)
export const requestContractUpload = Contract.requestContractUpload;
export const registerContractDocument = Contract.registerContractDocument;
export const signContractDocuments = Contract.signContractDocuments;
// member-shared dossier files behind a ContractDocument button (spec 1.97 §5)
export const setContractDocumentShared = Contract.setContractDocumentShared;
export const openSharedContractDocument = Contract.openSharedContractDocument;
export const requestContract = Contract.requestContract;
// request status under a contract button (spec 1.88 §5.3)
export const getContractRequestStatus = Contract.getContractRequestStatus;
// on-demand Gemini abstract of a contract file (spec 1.5 §7.3)
export { summarizeContract } from './contract/summarize';
// a contract from a template with form fields: preview, download and saving (spec 1.246)
export { generateContractDocument } from './contract/generate-contract';
export { manageContractSigning, sendContractForSignature } from './contract/sign-contract';

// «Daten extrahieren» on a web address: reads the website, returns proposals, stores nothing (spec 1.230)
export { extractWebAddress, fetchWebImage } from './web-extract';

// platform cost dashboard (spec 1.198): admin trigger of the nightly gcpCostSync job, caller's tenant only
export { syncGcpCostNow } from './subscription-cost';

// prepareFileTransferUpload: quick file transfer, resumable upload sessions in the private bucket (spec 1.115)
export const prepareFileTransferUpload = FileTransfer.prepareFileTransferUpload;
// sendFileTransfer: quick file transfer, personal links, notifications and chat card (spec 1.115)
export const sendFileTransfer = FileTransfer.sendFileTransfer;
// getFileTransfer: quick file transfer, the view for a logged-in member (sender, admin, person recipient) (spec 1.115)
export const getFileTransfer = FileTransfer.getFileTransfer;
// openFileTransferFile: quick file transfer, signed play/download url for a member, logs opened/downloaded (spec 1.115)
export const openFileTransferFile = FileTransfer.openFileTransferFile;
// endFileTransfer: quick file transfer, sender or admin ends an open transfer early, deletes the files (spec 1.115)
export const endFileTransfer = FileTransfer.endFileTransfer;
// requestFileTransferLimit: quick file transfer, member asks for higher limits via the tenant support room (spec 1.115)
export const requestFileTransferLimit = FileTransfer.requestFileTransferLimit;

// saveLearningItem: learning rooms, a curator edits title, topics, notes, links and attachments of an item (spec 1.115)
export const saveLearningItem = Learning.saveLearningItem;
// prepareLearningUpload: learning rooms, a curator uploads into a topic — document + signed upload URL (spec 1.115)
export const prepareLearningUpload = Learning.prepareLearningUpload;
// completeLearningUpload: learning rooms, verifies a finished upload, sets the download token and doc.url (spec 1.115)
export const completeLearningUpload = Learning.completeLearningUpload;
// travel journal (spec 1.113 plan 4)
export const applyJournalChange = Journal.applyJournalChange;
export const prepareJournalPhotoUploads = Journal.prepareJournalPhotoUploads;
export const signJournalPhotos = Journal.signJournalPhotos;
export const ensureJournalPeerSecret = Journal.ensureJournalPeerSecret;
export const journalGuest = Journal.journalGuest;
export const manageJournalGuest = Journal.manageJournalGuest;
export const journalGuestAccess = Journal.journalGuestAccess;
export const notifyJournalGuests = Journal.notifyJournalGuests;
// browser video upload: signed source URL, ffmpeg conversion to the web version + posters, daily sweep of abandoned originals (phase 5)
export const prepareJournalVideoUpload = Journal.prepareJournalVideoUpload;
export const convertJournalVideo = Journal.convertJournalVideo;
export const sweepJournalVideoSources = Journal.sweepJournalVideoSources;
// exportJournalBook: the travel book as print PDF/X-4 or screen PDF, streamed into the private bucket (spec 1.113 phase 2)
export const exportJournalBook = Journal.exportJournalBook;
// deleteLearningItem: learning rooms, a curator removes an item — detach from the room folder or archive (spec 1.115)
export const deleteLearningItem = Learning.deleteLearningItem;
// onRatingWritten: learning rooms, a rating write refreshes docs/{docKey}.ratingCount/ratingSum (spec 1.115)
export const onRatingWritten = Learning.onRatingWritten;

// getServiceStatus: AOC Dienst-Status, the live status of the external services, cached for five minutes (spec 1.137)
export { getServiceStatus } from './aoc-status/get-service-status';
export { checkFunctionPackages } from './package-scan';   // operator: npm packages of the deployed functions vs OSV.dev (spec 1.199)

// Gemini cost control (spec 1.231): the operator sets the budget and blocks / unblocks Gemini; the trigger mails the warnings
export { updateGeminiControl } from './_gemini/control';   // operator only: budget, block, unblock; control + claimed warnings + activity in one transaction
export { onGeminiUsageWritten } from './_gemini/warning-trigger';   // gemini-usage/{month}: mail the operator admins at 80 %, 100 % and when Google refuses

// time-slot schedulers (spec 1.118 A9): replace fifteen separate onSchedule functions
export { nightlyMaintenance, morningJobs, eveningJobs, halfHourlyJobs } from './_schedules';

// inbound webhook receiver: one function for all senders (`/<clientId>`), plus the trigger that processes each stored event (spec 1.142)
export { webhooks, onWebhookEvent } from './_webhooks';
export { webhookSelftestScheduled, runWebhookSelftestNow } from './_webhooks/run-selftest';

// newsCenter: NewsCenter relay — feed text of a configured channel, relayed webcam stills, admin link resolver (design 2026-11-08 §7)
export { newsCenter } from './news';

// marketingAgent: Marketing Agent phase 1 — summary, follow-up draft and website reading for a prospect via Gemini, drafts only (spec 1.192 §6)
export { marketingAgent } from './marketing';

// Newsletter (spec 1.169)
export { onNewsletterSignupCreated } from './newsletter/signup';   // double-opt-in mail for a fresh sign-up
export { newsletterConfirm } from './newsletter/confirm';   // the link of the double-opt-in mail
export { newsletterUnsubscribe, leaveNewsletter } from './newsletter/unsubscribe';   // the unsubscribe link of every issue; the in-app leave action
export { importNewsletterSubscribers } from './newsletter/import';   // admin-only Mailchimp import, consent already given
export { saveNewsletter, subscribeNewsletter, addNewsletterSubscriber, listNewsletterIssues, getNewsletterIssue } from './newsletter/manage';   // spec 1.213: manage, subscribe in the app, membership question, past issues (list + one)

// Marketplace (spec 1.183 phase A): approval notices, comment count + notices, e-mail relay of inquiries; expiry runs in nightlyMaintenance
export const onListingWritten = Marketplace.onListingWritten;
export const onListingCommentCreated = Marketplace.onListingCommentCreated;
export const onInquiryCreated = Marketplace.onInquiryCreated;

// Users help users (UHU, spec 1.188 phase A): the only writers of requests, the thanks counter, the rating queue and moderation
export const sendUhuRequest = uhu.sendUhuRequest;   // new request: server-set tenants/names/channels, open limits in one transaction, push + mail the helper
export const acceptUhuRequest = uhu.acceptUhuRequest;   // helper accepts: bot-created DM with both clubs in the marker, then state accepted
export const thankUhuHelp = uhu.thankUhuHelp;   // requester thanks once: thankedAt + thanksCount, note into the DM, push
export const rateUhuHelp = uhu.rateUhuHelp;   // requester rates once: empty uhu-rated marker + anonymous uhu-rating-queue item
export const getUhuRequestState = uhu.getUhuRequestState;   // requester only: is the request rated (the «Bewerten» action)
export const thankUhuEntry = uhu.thankUhuEntry;   // library reader thanks an entry once: uhu-rated marker + thanksCount, push the author
export const rateUhuEntry = uhu.rateUhuEntry;   // library reader rates an entry once: uhu-rated marker + anonymous uhu-rating-queue item (entryKey)
export const getUhuEntryState = uhu.getUhuEntryState;   // library reader: has the caller rated / thanked the entry
export const prepareUhuEntryVideoUpload = uhu.prepareUhuEntryVideoUpload;   // entry author: signed PUT (15 min, ≤ 100 MB) for a new uhu/library/<key>/<uuid>.<ext> in the private bucket
export const signUhuEntryVideo = uhu.signUhuEntryVideo;   // signed imgix poster + MP4 of an entry's uploaded video (reader of a published entry, author, moderator)
export const onUhuRequestWritten = uhu.onUhuRequestWritten;   // state change: push the other party, delete private/contact on declined/cancelled/expired/closed
export const onUhuReportCreated = uhu.onUhuReportCreated;   // new report: push + mail the operator admins
export const ensureUhuAdminHelpers = uhu.ensureUhuAdminHelpers;   // users/{uid}: default 2LS profile for a club admin (pause on role removal)
export const ensureUhuAdminHelpersOnConfig = uhu.ensureUhuAdminHelpersOnConfig;   // app-config/{tenantId}: profiles for all admins when UHU is switched on
export const reviewUhuEntry = uhu.reviewUhuEntry;   // moderator: approve (published + publishedAt) or return (draft + reviewNote) an entry in review; push the author
export const setUhuModerator = uhu.setUhuModerator;   // operator only: set / delete roles.uhuModerator on the person's users doc
export const setUhuHelperPartner = uhu.setUhuHelperPartner;   // operator only: partner mark on a helper (active partner only; '' clears)
export const listUhuModerators = uhu.listUhuModerators;   // operator only: every user with roles.uhuModerator (name, club) — the users rules hide other clubs' users
export const listUhuPartners = uhu.listUhuPartners;   // operator only: active partners {partnerKey, name} (org name, else partner name) for the helper partner picker
export const onUhuLibraryWritten = uhu.onUhuLibraryWritten;   // entry enters review: push every moderator; delete a replaced / archived / deleted entry's video file
export const moderateUhu = uhu.moderateUhu;   // moderator (operator or roles.uhuModerator): hide (archive; rating counters back; a library entry → state hidden) or dismiss a report

// macOS file sync (spec 1.190): App Check token for the Node sync program, which has no reCAPTCHA
export { mintFileSyncAppCheckToken } from './file-sync/mint-app-check-token';
export { createFileSyncLoginCode, redeemFileSyncLoginCode } from './file-sync/login-code';

// External office integration, Google Drive (spec external-office-integration): the Drive push notifications are the
// `gdrive` client of `webhooks`, the import + channel renewal run in the half-hourly slot (externalDocSync)
export { externalDoc } from './external-doc';   // router: connectStart, connectFinish, pickerToken, link, importNow, setAutoImport, unlink, disconnect (own connections/links only)
export { externalDocOauth } from './external-doc';   // Google OAuth redirect URI: parks the sealed grant as pending (connectFinish activates it for the initiator), 302 back to /private/external-docs
