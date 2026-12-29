/**
 * ML-KEM-768 (FIPS 203), the post-quantum half of the hybrid encryption. Kept out of envelope.ts so that file stays
 * dependency-free: the Flutter interop tools import it directly.
 */
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { b64, type Kem } from "./envelope";

export const kem: Kem = {
  generate() {
    const pair = ml_kem768.keygen();
    return { publicKey: b64.from(pair.publicKey), secretKey: pair.secretKey };
  },
  encapsulate(publicKey) {
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(b64.to(publicKey));
    return { ct: b64.from(cipherText), secret: sharedSecret };
  },
  decapsulate: (ct, secretKey) => ml_kem768.decapsulate(b64.to(ct), secretKey),
};
