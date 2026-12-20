// Browser code: upload a file straight to object storage, then let the server verify what arrived.
import { Attachments } from './application.js';

export async function uploadAttachment(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const contentType = file.type.toLowerCase();

  // 1. Ask for a signed upload. The server picks the key and checks the type and size against the store.
  const intent = await Attachments.createUpload({ contentType, size: file.size, sha256 });
  // 2. Send the bytes to the storage provider, not through your server.
  const response = await fetch(intent.url, { method: intent.method, headers: intent.headers, body: file });
  if (!response.ok) throw new Error(`Upload failed with HTTP ${response.status}.`);
  // 3. The server reads the stored object's size, type and digest, and returns them with a short-lived receipt.
  return Attachments.completeUpload({ key: intent.object.key, contentType, size: file.size, sha256 });
}
