/*
 * Whether users can send files of their own (images and reference videos). Off since 2026-12-21, for
 * the advertising networks' rules. References are then the library's images or the ones the user made
 * here, which the server copies itself (POST /api/uploads). Used by the forms and by the backend
 * (backend/src/requests.js), which enforces it: a plain script, no imports.
 */
globalThis.UserUploads = { ENABLED: false };
