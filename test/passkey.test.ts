import assert from "node:assert/strict"
import { test } from "node:test"
import { generateKeyPairSync, createHash, sign, type KeyObject } from "node:crypto"
import { decode, encode, verifyAssertion, verifyRegistration } from "../src/passkey.ts"
import { random } from "../src/store.ts"

const site = { origin: "https://gate.test", rpId: "gate.test" }
const challenge = random()
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest()
const ec = () => generateKeyPairSync("ec", { namedCurve: "P-256" })
const keys = ec()
const spki = (key: KeyObject) => key.export({ type: "spki", format: "der" }).toString("base64url")
const client = (type: string, extra = {}) =>
  Buffer.from(JSON.stringify({ type, origin: site.origin, challenge, ...extra }))
const auth = (flags: number, counter = 0) => {
  const data = Buffer.alloc(37)
  sha(site.rpId).copy(data)
  data[32] = flags
  data.writeUInt32BE(counter, 33)
  return data
}

function registration(length = 32) {
  const data = Buffer.alloc(56 + length)
  auth(69).copy(data)
  data.writeUInt16BE(length, 53)
  data[55 + length] = 0xa0
  return { id: encode(data.slice(55, 55 + length)), alg: -7, publicKey: spki(keys.publicKey),
    authenticatorData: encode(data), clientDataJSON: encode(client("webauthn.create")) }
}

const reg = registration()
const key = await verifyRegistration(reg, challenge, site)
const json = client("webauthn.get")
function assertion(data = auth(5), bytes = json) {
  const signed = Buffer.concat([data, sha(bytes)])
  return { id: key.id, clientDataJSON: encode(bytes), authenticatorData: encode(data),
    signature: sign("sha256", signed, keys.privateKey).toString("base64url") }
}
const verify = (value: ReturnType<typeof assertion>, stored = key) =>
  verifyAssertion(value, stored, challenge, site)

test("strict base64url, UTF-8, ceremony, challenge, exact origin and frame", async () => {
  for (const bad of ["", "AA=", "AA+", "AA/", " AA", "AB", "A"]) assert.throws(() => decode(bad))
  for (const bytes of [Buffer.from("null"), Buffer.from("{"), Buffer.from([255])])
    await assert.rejects(verify(assertion(auth(5), bytes)))
  for (const extra of [
    { type: "webauthn.create" }, { challenge: random() }, { topOrigin: site.origin }, { crossOrigin: true },
    ...[":8080", "/", ".other"].map(s => ({ origin: site.origin + s })),
    { origin: "http://gate.test" }, { origin: "https://sub.gate.test" },
  ]) await assert.rejects(verify(assertion(auth(5), client("webauthn.get", extra))))
  await assert.rejects(verifyRegistration({ ...reg, clientDataJSON: encode(json) }, challenge, site))
  await assert.rejects(verifyAssertion(assertion(auth(5), client("webauthn.get", { challenge: "" })), key, "", site))
  await verify(assertion(auth(5), client("webauthn.get", { crossOrigin: false, extra: 1 })))
})

test("RP hash, presence, verification, backup flags and monotonic counters", async () => {
  const other = auth(5)
  sha("other").copy(other)
  for (const data of [other, auth(5).slice(0, 36), auth(1), auth(4), auth(21), auth(13)])
    await assert.rejects(verify(assertion(data)))
  await verify(assertion(auth(29)), { ...key, backupEligible: true })
  assert.equal(await verify(assertion()), 0)
  assert.equal(await verify(assertion(auth(5, 3)), { ...key, counter: 2 }), 3)
  for (const n of [2, 1, 0]) await assert.rejects(verify(assertion(auth(5, n)), { ...key, counter: 2 }))
})

test("registration requires credential data, matching ID and supported SPKI", async () => {
  const enroll = (patch: Partial<typeof reg>) => verifyRegistration({ ...reg, ...patch }, challenge, site)
  const data = decode(reg.authenticatorData)
  data[32] = 5
  for (const bytes of [data, auth(5), decode(reg.authenticatorData).slice(0, -1)])
    await assert.rejects(enroll({ authenticatorData: encode(bytes) }))
  await enroll(registration(1023))
  for (const patch of [
    registration(0), registration(1024), { id: random() }, { alg: -8 }, { alg: "toString" as unknown as number },
    { alg: -257 }, { publicKey: reg.publicKey.slice(0, -4) },
    { publicKey: spki(generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey) },
    { alg: -257, publicKey: spki(generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey) },
  ]) await assert.rejects(enroll(patch))
})

test("signature binds both byte strings and the stored credential", async () => {
  const good = assertion()
  for (const patch of [{ id: random() }, { authenticatorData: encode(auth(5, 1)) },
    { clientDataJSON: encode(client("webauthn.get", { extra: true })) }])
    await assert.rejects(verify({ ...good, ...patch }))
  await assert.rejects(verify(good, { ...key, publicKey: decode(spki(ec().publicKey)) }))
  const flipped = decode(good.signature)
  flipped[flipped.length - 1] = flipped.at(-1)! ^ 1
  await assert.rejects(verify({ ...good, signature: encode(flipped) }))
})

test("strict DER sequence and integer encodings", async () => {
  const good = assertion()
  const der = decode(good.signature)
  const sequence = (...r: number[]) => [48, 5 + r.length, 2, r.length, ...r, 2, 1, 1]
  for (const bytes of [
    [], Array(64).fill(1), der.slice(0, -1), [...der, 0], [48, der.length - 1, ...der.slice(2), 0],
    [48, 1, ...der.slice(2)], [48, 129, ...der.slice(1)], [49, ...der.slice(1)],
    [48, der[1]!, 3, ...der.slice(3)], sequence(128), sequence(0, 1), sequence(), sequence(...Array(33).fill(1)),
  ]) await assert.rejects(verify({ ...good, signature: encode(new Uint8Array(bytes)) }), /encoding|base64url/)
  await assert.rejects(verify({ ...good, signature: encode(Uint8Array.of(48, 6, 2, 1, 0, 2, 1, 0)) }))
})

test("3,000 independent ES256 signatures including short integers", async () => {
  for (let i = 0; i < 3000; i++) await verify(assertion())
})
