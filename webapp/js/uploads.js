/*
 * Whether users can use files of their own: images and reference videos in the forms, videos in the
 * editor. When not, references are the library's images or the ones the user made here, which the
 * server copies itself (POST /api/uploads). The admin page's switch decides (backend/src/settings.js,
 * user_uploads): the pages load it right after this, as /api/uploads.js. This is what stays if that
 * can't be read. The server refuses the files anyway (backend/src/requests.js, upload).
 */
globalThis.UserUploads = { ENABLED: false };
