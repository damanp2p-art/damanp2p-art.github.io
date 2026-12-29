/* DAMAN P2P private-file cryptography core.
 * Browser Web Crypto only. This module is intentionally not wired into uploads yet:
 * public-key registration and authorization must be deployed atomically with it.
 */
const VERSION = 1;
const PBKDF2_ITERATIONS = 310000;
const enc = new TextEncoder();
const dec = new TextDecoder();
const subtle = () => {
  if (!globalThis.crypto?.subtle) throw new Error("webcrypto_unavailable");
  return globalThis.crypto.subtle;
};
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const un64 = (value) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const jsonBytes = (v) => enc.encode(JSON.stringify(v));
const validRecipientId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);

function validateRsaPublicJwk(jwk) {
  if (!jwk || jwk.kty !== "RSA" || typeof jwk.n !== "string" || typeof jwk.e !== "string" ||
      jwk.d !== undefined || jwk.p !== undefined || jwk.q !== undefined || jwk.dp !== undefined ||
      jwk.dq !== undefined || jwk.qi !== undefined || jwk.oth !== undefined) {
    throw new Error("invalid_recipient_public_key");
  }
  const modulus = un64(jwk.n.replace(/-/g, "+").replace(/_/g, "/"));
  if (modulus.length !== 384 || (modulus[0] & 0x80) === 0 || jwk.e !== "AQAB") {
    throw new Error("invalid_recipient_public_key");
  }
  return true;
}

async function deriveWrappingKey(passphrase, salt, iterations = PBKDF2_ITERATIONS) {
  if (typeof passphrase !== "string" || passphrase.length < 12) throw new Error("passphrase_too_short");
  const material = await subtle().importKey("raw", enc.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function createPrivateIdentity(passphrase) {
  const pair = await subtle().generateKey({ name: "RSA-OAEP", modulusLength: 3072,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
  const publicKey = await subtle().exportKey("jwk", pair.publicKey);
  const privateJwk = await subtle().exportKey("jwk", pair.privateKey);
  const salt = random(16), iv = random(12);
  const wrappingKey = await deriveWrappingKey(passphrase, salt);
  const ciphertext = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: enc.encode("DAMAN-P2P-PRIVATE-KEY-v1") },
    wrappingKey, jsonBytes(privateJwk));
  return {
    publicKey,
    encryptedPrivateKey: { version: VERSION, kdf: "PBKDF2-SHA256", iterations: PBKDF2_ITERATIONS,
      cipher: "AES-256-GCM", salt: b64(salt), iv: b64(iv), data: b64(new Uint8Array(ciphertext)) }
  };
}

export async function unlockPrivateIdentity(encryptedPrivateKey, passphrase) {
  if (!encryptedPrivateKey || encryptedPrivateKey.version !== VERSION || encryptedPrivateKey.kdf !== "PBKDF2-SHA256" ||
      encryptedPrivateKey.cipher !== "AES-256-GCM" || encryptedPrivateKey.iterations < 200000 || encryptedPrivateKey.iterations > 1000000) {
    throw new Error("invalid_private_key_bundle");
  }
  const salt = un64(encryptedPrivateKey.salt), iv = un64(encryptedPrivateKey.iv);
  if (salt.length !== 16 || iv.length !== 12) throw new Error("invalid_private_key_bundle");
  const key = await deriveWrappingKey(passphrase, salt, encryptedPrivateKey.iterations);
  const plain = await subtle().decrypt({ name: "AES-GCM", iv, additionalData: enc.encode("DAMAN-P2P-PRIVATE-KEY-v1") },
    key, un64(encryptedPrivateKey.data));
  return subtle().importKey("jwk", JSON.parse(dec.decode(plain)),
    { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
}

export async function encryptPrivateFile(fileBytes, mime, recipientPublicKeys) {
  const bytes = fileBytes instanceof Uint8Array ? fileBytes : new Uint8Array(fileBytes);
  if (!bytes.length || bytes.length > 650000) throw new Error("private_file_size_limit");
  if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) throw new Error("invalid_private_mime");
  const recipients = Object.entries(recipientPublicKeys || {});
  if ((recipients.length !== 1 && recipients.length !== 2) || recipients.some(([id]) => !validRecipientId(id))) {
    throw new Error("exactly_two_valid_recipients_required");
  }
  if (recipients.length === 2 && recipients[0][0] === recipients[1][0]) throw new Error("duplicate_recipient");
  for (const [, jwk] of recipients) validateRsaPublicJwk(jwk);
  const fileKey = await subtle().generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const iv = random(12), aad = enc.encode(`${VERSION}|${mime}|${bytes.length}`);
  const ciphertext = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: aad }, fileKey, bytes);
  const rawKey = await subtle().exportKey("raw", fileKey);
  const envelopes = {};
  for (const [id, jwk] of recipients) {
    const pub = await subtle().importKey("jwk", jwk, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
    envelopes[id] = b64(new Uint8Array(await subtle().encrypt({ name: "RSA-OAEP" }, pub, rawKey)));
  }
  return { version: VERSION, algorithm: "AES-256-GCM", keyWrap: "RSA-OAEP-3072-SHA256", mime,
    size: bytes.length, iv: b64(iv), ciphertext: b64(new Uint8Array(ciphertext)), envelopes };
}

export async function decryptPrivateFile(record, recipientId, privateKey) {
  if (!record || record.version !== VERSION || record.algorithm !== "AES-256-GCM" ||
      record.keyWrap !== "RSA-OAEP-3072-SHA256" || !["image/jpeg", "image/png", "image/webp"].includes(record.mime) ||
      !Number.isInteger(record.size) || record.size < 1 || record.size > 650000 ||
      !validRecipientId(recipientId) || !record.envelopes || typeof record.envelopes[recipientId] !== "string") {
    throw new Error("not_an_authorized_recipient");
  }
  const rawKey = await subtle().decrypt({ name: "RSA-OAEP" }, privateKey, un64(record.envelopes[recipientId]));
  const fileKey = await subtle().importKey("raw", rawKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const aad = enc.encode(`${record.version}|${record.mime}|${record.size}`);
  const plain = await subtle().decrypt({ name: "AES-GCM", iv: un64(record.iv), additionalData: aad }, fileKey, un64(record.ciphertext));
  if (plain.byteLength !== record.size) throw new Error("private_file_integrity_error");
  return new Uint8Array(plain);
}
