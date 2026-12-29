type Bytes = Uint8Array<ArrayBuffer>
type Site = { origin: string, rpId: string }
export type Passkey = { id: string, alg: number, publicKey: Bytes, counter: number, backupEligible: boolean }
export type Registration = { id: string, clientDataJSON: string, authenticatorData: string, publicKey: string, alg: number }
export type Assertion = { id: string, clientDataJSON: string, authenticatorData: string, signature: string }

const algorithms: Record<number, { name: string, namedCurve?: string, hash: string }> = {
  [-7]: { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" },
  [-257]: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
}

const sha256 = async (bytes: Bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
const equal = (a: Bytes, b: Bytes) => a.length === b.length && a.every((byte, i) => byte === b[i])

export function encode(bytes: Bytes) {
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join(""))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
}

export function decode(text: unknown): Bytes {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text)) throw Error("invalid base64url")
  const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0))
  if (encode(bytes) !== text) throw Error("invalid base64url")
  return bytes
}

async function importKey(alg: number, spki: Bytes) {
  const algorithm = typeof alg === "number" && Object.hasOwn(algorithms, alg) && algorithms[alg]
  if (!algorithm) throw Error("unsupported algorithm")
  const key = await crypto.subtle.importKey("spki", spki, algorithm, false, ["verify"])
  const bits = (key.algorithm as { modulusLength?: number }).modulusLength
  if (bits !== undefined && (bits < 2048 || bits > 4096)) throw Error("unsupported key size")
  return { key, algorithm }
}

function checkClientData(bytes: Bytes, type: string, challenge: string, site: Site) {
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  if (data?.type !== type) throw Error("wrong type")
  decode(challenge)
  if (data.challenge !== challenge) throw Error("wrong challenge")
  if (data.origin !== site.origin) throw Error("wrong origin")
  if ((data.crossOrigin !== undefined && data.crossOrigin !== false) || data.topOrigin !== undefined) throw Error("framed by another site")
}

async function checkAuthenticatorData(bytes: Bytes, site: Site) {
  if (bytes.length < 37) throw Error("short authenticator data")
  if (!equal(bytes.subarray(0, 32), await sha256(new TextEncoder().encode(site.rpId)))) throw Error("wrong site")
  const flags = bytes[32]!
  if (!(flags & 0x01)) throw Error("person not present")
  if (!(flags & 0x04)) throw Error("person not verified")
  const backupEligible = Boolean(flags & 0x08)
  if (flags & 0x10 && !backupEligible) throw Error("invalid backup flags")
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  return { flags, backupEligible, counter: view.getUint32(33), view }
}

// ECDSA signatures arrive as DER: 30 len 02 len r 02 len s. Web Crypto takes r and s, 32 bytes each.
function rawSignature(der: Bytes): Bytes {
  const raw = new Uint8Array(64)
  let offset = 2
  for (const end of [32, 64]) {
    const size = der[offset + 1] ?? 0
    let value = der.subarray(offset + 2, offset + 2 + size)
    if (der[offset] !== 2 || !size || value.length !== size || value[0]! & 0x80) throw Error("invalid signature encoding")
    if (value[0] === 0 && size > 1) {
      if (!(value[1]! & 0x80)) throw Error("invalid signature encoding")
      value = value.subarray(1)
    }
    if (value.length > 32) throw Error("invalid signature encoding")
    raw.set(value, end - value.length)
    offset += 2 + size
  }
  if (der[0] !== 0x30 || der[1] !== der.length - 2 || offset !== der.length) throw Error("invalid signature encoding")
  return raw
}

export async function verifyRegistration(response: Registration, challenge: string, site: Site): Promise<Passkey> {
  checkClientData(decode(response.clientDataJSON), "webauthn.create", challenge, site)
  const data = decode(response.authenticatorData)
  const { flags, counter, backupEligible, view } = await checkAuthenticatorData(data, site)
  if (!(flags & 0x40) || data.length < 55) throw Error("missing credential")
  const size = view.getUint16(53)
  if (!size || size > 1023 || data.length <= 55 + size) throw Error("invalid credential id")
  if (encode(data.slice(55, 55 + size)) !== response.id) throw Error("credential id mismatch")
  const publicKey = decode(response.publicKey)
  await importKey(response.alg, publicKey)
  return { id: response.id, alg: response.alg, publicKey, counter, backupEligible }
}

// Returns the counter to store. The caller stores it in the transaction that spends the challenge.
export async function verifyAssertion(response: Assertion, passkey: Passkey, challenge: string, site: Site) {
  if (response.id !== passkey.id) throw Error("wrong passkey")
  const clientData = decode(response.clientDataJSON)
  checkClientData(clientData, "webauthn.get", challenge, site)
  const data = decode(response.authenticatorData)
  const { counter, backupEligible } = await checkAuthenticatorData(data, site)
  if (backupEligible !== passkey.backupEligible) throw Error("backup eligibility changed")

  const signed = new Uint8Array(data.length + 32)
  signed.set(data)
  signed.set(await sha256(clientData), data.length)
  const { key, algorithm } = await importKey(passkey.alg, passkey.publicKey)
  const signature = decode(response.signature)
  const raw = algorithm.name === "ECDSA" ? rawSignature(signature) : signature
  if (!await crypto.subtle.verify(algorithm, key, raw, signed)) throw Error("invalid signature")
  if ((counter || passkey.counter) && counter <= passkey.counter) throw Error("counter did not advance")
  return counter
}
