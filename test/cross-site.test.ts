import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { chromium, firefox, type Browser, type BrowserContext, type Page } from "playwright-core"
import { open, server } from "../src/node.ts"
import { sample, standIn, type Remote } from "../src/source.ts"
import { encode } from "../src/passkey.ts"
import { random } from "../src/store.ts"

type BrowserName = "chrome" | "firefox"

async function testKey() {
  // TEST KEY: RSA material for the in-page Firefox authenticator. Not a real passkey.
  const keys = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
  }, true, ["sign", "verify"])
  return {
    id: random(),
    spki: encode(new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey))),
    pkcs8: encode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey))),
  }
}

async function armChrome(page: Page, source?: { cdp: Awaited<ReturnType<BrowserContext["newCDPSession"]>>, id: string }) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } })
  if (source) {
    const { credentials } = await source.cdp.send("WebAuthn.getCredentials", { authenticatorId: source.id })
    for (const credential of credentials)
      await cdp.send("WebAuthn.addCredential", { authenticatorId, credential })
  }
  return { cdp, id: authenticatorId }
}

async function armFirefox(context: BrowserContext, key: Awaited<ReturnType<typeof testKey>>) {
  await context.addInitScript(({ id, spki, pkcs8 }) => {
    // TEST KEY: answers WebAuthn in the page. Not a real passkey.
    const decode = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0))
    const encodeBytes = (bytes: ArrayBuffer | Uint8Array) =>
      btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
    const sha256 = async (bytes: BufferSource) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    const credential = {
      id, type: "public-key", rawId: decode(id).buffer,
      getClientExtensionResults: () => ({}),
      toJSON: () => ({}),
    }
    const create = async (options: CredentialCreationOptions) => {
      const pub = options!.publicKey!
      localStorage.setItem("test-key-user", encodeBytes(pub.user.id as ArrayBuffer))
      localStorage.setItem("test-key-counter", "0")
      const challenge = encodeBytes(pub.challenge as ArrayBuffer)
      const clientDataJSON = new TextEncoder().encode(JSON.stringify({
        type: "webauthn.create", challenge, origin: location.origin,
      }))
      const rpId = pub.rp?.id ?? location.hostname
      const rp = await sha256(new TextEncoder().encode(rpId))
      const cred = decode(id)
      const auth = new Uint8Array(55 + cred.length + 1)
      auth.set(rp)
      auth[32] = 0x45
      auth[54] = cred.length
      auth.set(cred, 55)
      auth[55 + cred.length] = 0xa0
      const publicKey = decode(spki)
      return {
        ...credential,
        response: {
          clientDataJSON: clientDataJSON.buffer,
          attestationObject: new ArrayBuffer(0),
          getAuthenticatorData: () => auth.buffer,
          getPublicKey: () => publicKey.buffer,
          getPublicKeyAlgorithm: () => -257,
          getTransports: () => ["internal"],
        },
        authenticatorAttachment: "platform",
      } as unknown as Credential
    }
    const get = async (options: CredentialRequestOptions) => {
      const pub = options!.publicKey!
      const challenge = encodeBytes(pub.challenge as ArrayBuffer)
      const clientDataJSON = new TextEncoder().encode(JSON.stringify({
        type: "webauthn.get", challenge, origin: location.origin,
      }))
      const rpId = pub.rpId ?? location.hostname
      const rp = await sha256(new TextEncoder().encode(rpId))
      const counter = Number(localStorage.getItem("test-key-counter") || "0") + 1
      localStorage.setItem("test-key-counter", String(counter))
      const auth = new Uint8Array(37)
      auth.set(rp)
      auth[32] = 0x05
      auth[36] = counter
      const privateKey = await crypto.subtle.importKey("pkcs8", decode(pkcs8),
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"])
      const signed = new Uint8Array(auth.length + 32)
      signed.set(auth)
      signed.set(await sha256(clientDataJSON), auth.length)
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, signed)
      return {
        ...credential,
        response: {
          clientDataJSON: clientDataJSON.buffer,
          authenticatorData: auth.buffer,
          signature,
          userHandle: decode(localStorage.getItem("test-key-user") || id).buffer,
        },
        authenticatorAttachment: "platform",
      } as unknown as Credential
    }
    Object.defineProperty(navigator.credentials, "create", { configurable: true, writable: true, value: create })
    Object.defineProperty(navigator.credentials, "get", { configurable: true, writable: true, value: get })
  }, key)
}

async function launch(name: BrowserName) {
  return name === "chrome" ? chromium.launch({ channel: "chrome" }) : firefox.launch()
}

for (const name of ["chrome", "firefox"] as const) {
  test("plan link from another site in " + name, async t => {
    const file = open(":memory:")
    const token = random()
    const settings = {
      POIMO_URL: "https://test.invalid", remote: undefined as Remote | undefined,
      GATE_RECOVERY_CODE: random(), GATE_ORIGIN: "", GATE_SETUP_CODE: random(),
    }
    const app = server(file.db, settings)
    t.after(() => { app.close(); file.close() })
    await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve))
    const addr = app.address()
    assert(addr && typeof addr === "object")
    const origin = settings.GATE_ORIGIN = "http://localhost:" + addr.port
    settings.remote = standIn(sample({ source: settings.POIMO_URL, project: "demo", goal: "7", version: "1" }), token, new Set())

    const other = createServer((req, res) => {
      const host = req.headers.host ?? ""
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(`<!doctype html><html><body>
        <a id="plan" href="${origin}/plans/demo/7/1" target="_blank" rel="noreferrer">Open plan</a>
        <form id="cross" method="post" action="${origin}/logout"><button>Sign out from the other site</button></form>
        <p>${host}</p></body></html>`)
    })
    t.after(() => other.close())
    await new Promise<void>(resolve => other.listen(0, "127.0.0.1", resolve))
    const otherAddr = other.address()
    assert(otherAddr && typeof otherAddr === "object")
    const otherOrigin = "http://127.0.0.1:" + otherAddr.port

    const browser: Browser = await launch(name)
    t.after(() => browser.close())
    const context = await browser.newContext()
    t.after(() => context.close())
    const key = name === "firefox" ? await testKey() : undefined
    if (key) await armFirefox(context, key)

    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    const chromeKey = name === "chrome" ? await armChrome(page) : undefined
    await page.goto(origin)
    await page.getByLabel("Your name").fill("Owner")
    await page.getByLabel("Setup code").fill(settings.GATE_SETUP_CODE)
    await page.getByRole("button").click()
    await page.getByText("Signed in as Owner").waitFor()
    await page.goto(origin + "/projects")
    await page.getByLabel("Project reference").fill("demo")
    await page.getByLabel("poimo token").fill(token)
    await page.getByRole("button", { name: "Add project" }).click()
    await page.getByRole("link", { name: "demo" }).waitFor()
    await page.goto(origin + "/projects/demo")
    await page.getByRole("button", { name: "Make approver" }).last().click()
    await page.getByText("Revoke approval rights").waitFor()

    const openFromOtherSite = async () => {
      const tab = await context.newPage()
      tab.setDefaultTimeout(20000)
      await tab.goto(otherOrigin)
      const popupPromise = context.waitForEvent("page")
      await tab.locator("#plan").click()
      const popup = await popupPromise
      popup.setDefaultTimeout(20000)
      if (chromeKey) await armChrome(popup, chromeKey)
      return { tab, popup }
    }

    const signedIn = await openFromOtherSite()
    await signedIn.popup.locator("h1").waitFor()
    assert.equal(await signedIn.popup.locator("h1").innerText(), "Review plan")
    await signedIn.popup.close()
    await signedIn.tab.close()

    await page.goto(origin + "/account")
    await page.getByText("Sign out").click()
    await page.getByRole("button", { name: "Sign in with a passkey" }).waitFor()

    const once = await openFromOtherSite()
    await once.popup.getByRole("button", { name: "Sign in with a passkey" }).waitFor()
    await once.popup.getByRole("button", { name: "Sign in with a passkey" }).click()
    await once.popup.locator("h1").waitFor()
    await once.popup.getByRole("heading", { name: "Review plan" }).waitFor({ timeout: 10000 })
    assert.equal(await once.popup.locator("h1").innerText(), "Review plan")
    await once.popup.close()
    await once.tab.close()

    await page.goto(origin)
    await page.getByText("Signed in as Owner").waitFor()
    const csrf = await context.newPage()
    csrf.setDefaultTimeout(20000)
    await csrf.goto(otherOrigin)
    await csrf.locator("#cross button").click()
    await csrf.waitForLoadState("networkidle")
    await page.goto(origin + "/plans/demo/7/1")
    await page.getByRole("heading", { name: "Review plan" }).waitFor()
    await page.goto(origin)
    await page.getByText("Signed in as Owner").waitFor()
    await csrf.close()
  })
}
