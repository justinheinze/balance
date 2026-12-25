// Makes a VAPID key pair for notifications (Web Push): the key this copy of
// two pans signs its notifications with. Free; no account anywhere.
//   node scripts/vapid-keys.mjs    prints VAPID_PUBLIC_KEY=... and VAPID_PRIVATE_KEY=...
// `pnpm env:init` and the Docker start-up use it to fill them in.
import { createECDH } from "node:crypto";
import { fileURLToPath } from "node:url";

export function vapidKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const priv = ecdh.getPrivateKey();
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: Buffer.concat([Buffer.alloc(32 - priv.length), priv]).toString("base64url"),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { publicKey, privateKey } = vapidKeys();
  const prefix = process.argv[2] ?? "";
  console.log(`${prefix}VAPID_PUBLIC_KEY=${publicKey}\n${prefix}VAPID_PRIVATE_KEY=${privateKey}`);
}
