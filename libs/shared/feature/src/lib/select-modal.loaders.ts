/**
 * Loaders for select modals opened from other libs. Import a modal through these, not from the
 * barrel: a static import keeps the modal, and with it Ionic's form controls and @angular/forms,
 * in the startup bundle of every app whose dashboard reaches the caller.
 */
export const loadPersonSelectModal = () => import('./person-select.modal').then(m => m.PersonSelectModal);
