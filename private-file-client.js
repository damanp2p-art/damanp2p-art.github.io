/* DAMAN P2P encrypted private-file client.
 * Passphrases and unlocked private keys remain in browser memory only.
 * The caller supplies api(path, payload) -> JSON response.
 */
import {
  createPrivateIdentity,
  unlockPrivateIdentity,
  encryptPrivateFile,
  decryptPrivateFile
} from "./private-crypto.js";

export async function ensurePrivateIdentity(api, passphrase) {
  if (typeof api !== "function") throw new Error("private_api_required");
  let bundle = await api("/private-identity", { action: "get" });
  if (!bundle?.registered) {
    const created = await createPrivateIdentity(passphrase);
    await api("/private-identity", { action: "register", ...created });
    bundle = await api("/private-identity", { action: "get" });
  }
  if (!bundle?.registered || !bundle.publicKey || !bundle.encryptedPrivateKey ||
      !bundle.ownerUid || !bundle.ownerPublicKey) {
    throw new Error("private_identity_unavailable");
  }
  const privateKey = await unlockPrivateIdentity(bundle.encryptedPrivateKey, passphrase);
  return { ...bundle, privateKey };
}

export async function uploadEncryptedPrivateFile(api, uid, passphrase, file, purpose, chatId, kycSlot = "id_front") {
  if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(uid)) throw new Error("invalid_uid");
  if (!(file instanceof Blob)) throw new Error("invalid_file");
  const identity = await ensurePrivateIdentity(api, passphrase);
  const recipients = { [uid]: identity.publicKey };
  if (identity.ownerUid !== uid) recipients[identity.ownerUid] = identity.ownerPublicKey;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const record = await encryptPrivateFile(bytes, file.type, recipients);
  const payload = { encryptedPrivate: true, record };
  if (purpose === "kyc") {
    if (!/^(id_front|id_back|selfie_\d)$/.test(kycSlot)) throw new Error("invalid_kyc_slot");
    payload.slot = kycSlot;
  } else if (purpose === "chat" || purpose === "receipt") {
    payload.private = purpose;
    if (purpose === "chat") {
      if (typeof chatId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(chatId)) throw new Error("invalid_chat_id");
      payload.chatId = chatId;
      const chat = await api("/private-identity", { action: "chat-partner", chatId });
      if (!chat?.partnerUid || !/^[A-Za-z0-9_-]{1,64}$/.test(chat.partnerUid)) throw new Error("chat_partner_unavailable");
      const partner = await api("/private-identity", { action: "public", uid: chat.partnerUid, chatId });
      if (!partner?.publicKey) throw new Error("chat_partner_identity_required");
      recipients[chat.partnerUid] = partner.publicKey;
      // Re-encrypt with the complete participant set plus the platform owner.
      const completeRecord = await encryptPrivateFile(bytes, file.type, recipients);
      return api("/upload", { ...payload, record: completeRecord });
    }
  } else {
    throw new Error("invalid_private_purpose");
  }
  return api("/upload", payload);
}

export async function downloadAndDecryptPrivateFile(api, recipientUid, passphrase, ref) {
  if (typeof recipientUid !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(recipientUid)) throw new Error("invalid_uid");
  const identity = await ensurePrivateIdentity(api, passphrase);
  const response = await api("/file", { ref });
  if (!response?.encrypted || !response.record) throw new Error("legacy_or_unencrypted_private_file");
  const bytes = await decryptPrivateFile(response.record, recipientUid, identity.privateKey);
  return new Blob([bytes], { type: response.record.mime });
}

export function privateFileAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("private_file_read_failed"));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}
