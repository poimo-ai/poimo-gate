# poimo-gate

poimo-gate is an open-source project for teams that want to review plans and sign them with a passkey on their own gate.

**Machines do not check receipts yet.** Enforcement will come in a later version of poimo-agent. This first release of the format includes an offline checker. The gate now supports first-owner setup and passkey sign-in.

## Run with Docker

Choose the permanent hostname **before anyone enrolls**. Passkeys belong to that hostname. Changing it can lock out everyone. For a local trial use http://localhost. For a team, use a dedicated HTTPS origin and a reverse proxy on the host. Terminate TLS there, forward to the loopback port and preserve the browser's Origin header. Replace the localhost origin below with your exact HTTPS origin without a trailing slash. If the proxy on that host needs port 80, publish another loopback port, such as `127.0.0.1:8787:8787`, and forward to it. Do not expose the plain HTTP port on the network.

Export a random `GATE_SETUP_CODE` from a password manager (at least 24 characters). Optionally export `POIMO_URL` for a connected gate. With Docker running, use

```sh
docker run --detach --name poimo-gate --restart unless-stopped --publish 127.0.0.1:80:8787 --volume poimo-gate-data:/data --env GATE_ORIGIN=http://localhost --env GATE_SETUP_CODE --env GATE_RECOVERY_CODE --env POIMO_URL ghcr.io/poimo-ai/poimo-gate:0.3.0
```

Open the gate, register the owner, then open **Short example** from Home and sign it. Remove the setup code from the environment and recreate the container. The example does not require a connection to poimo. Keep Docker access private because it exposes the environment and storage.

### Update or recover

Back up first. Stop and remove the container with `docker stop poimo-gate` and `docker rm poimo-gate`. Repeat the run command with the desired published version, keeping the same volume and origin. After updating to 0.3.0, sign out and in once: browsers keep the previous session cookie for up to eight hours. Home then lists recently signed plans, and Projects, People, Your account and Activity are separate pages. For an owner who has lost every passkey, export a fresh random `GATE_RECOVERY_CODE` before recreating the container, visit `/recover`, then unset the code and recreate the container again.

### Back up and restore

The archive contains the private signing key, tokens and sessions. Use protected encrypted storage. Stop the gate for a consistent copy. Choose a new archive filename for each backup.

```sh
umask 077
docker stop poimo-gate
docker run --rm --volume poimo-gate-data:/data:ro ghcr.io/poimo-ai/poimo-gate:0.3.0 tar -C /data -cf - . > gate-backup.tar
docker start poimo-gate
```

Restore to a fresh volume only. Use the same image version as the backup.

```sh
docker volume create poimo-gate-restored
docker run --rm -i --volume poimo-gate-restored:/data ghcr.io/poimo-ai/poimo-gate:0.3.0 tar -C /data -xf - < gate-backup.tar
```

**Restoring an old backup can revive removed passkeys, sessions and signing rights.** Keep the restored gate isolated. Stop and remove the previous container, run the restored one with the original origin and `poimo-gate-restored` in place of `poimo-gate-data`, verify the public key, and review and remove obsolete access before reconnecting it.

## Try the checker

Use Node.js 24. From the repository root, run

```sh
npm ci --ignore-scripts
npm test
npm run check -- vectors/TEST.pub vectors/valid.json https://source.invalid demo 7 3 vectors/goal vectors/plan vectors/A vectors/B
```

Expect `valid`. Replace `vectors/plan` with `vectors/changed-plan` to see `plan hash mismatch`. All keys in the vectors directory are for tests only.

For your own receipt, obtain the public key directly from the gate operator and supply the expected references independently.

```text
node check.ts KEY RECEIPT SOURCE PROJECT GOAL VERSION GOAL_FILE PLAN_FILE [TASK_FILE ...]
```

The key file holds base64 text with an optional final LF or CRLF. Supply the receipt JSON and the original binary documents. The checker exits with 0 for success, 1 for refusal or file errors, and 2 for missing arguments. See the [v1 format](docs/format.md) for coverage and [test cases](vectors/cases.json) for expected results.

## Try first-owner setup locally

Use Node.js 24. The tests also need Chrome installed, and Playwright's Firefox (`npx playwright-core install firefox`). Chrome uses a virtual authenticator; Firefox uses a test key marked as a test key. They also use a local SQLite Durable Object.

Run `node src/node.ts` with `GATE_ORIGIN=http://localhost:8787` and `GATE_SETUP_CODE` set privately to a fresh random value of at least 24 characters. Open that exact address. Enter your name and code, optionally name the passkey, and create a discoverable passkey with user verification. Home shows the public key and key ID. Sign out from **Your account**, sign back in, and compare those values. Remove the setup setting after enrollment. Protect the local `gate.sqlite` file like a signing key. Add a backup passkey from **Your account** and open the link on a separate device.

The gate accepts a canonical HTTPS origin without a path or trailing slash, with HTTP allowed for localhost development. The configured hostname is the passkey relying party ID. It allows five setup attempts per minute across the whole gate. Challenges last two minutes and sessions last eight hours.

## Manage access

Sign in as the owner to invite people from **People**, and to register project references and their poimo tokens from **Projects**. The add-project form lists **Who signs**, with the owner already checked. One passkey adds the project, its token and its signers. A project's page shows the same list with the current signers checked. **Save signers** asks for one passkey, however many people change. If nobody is checked, the page says that nobody can sign its plans. Saving the same list asks for no passkey. If someone loses the right, the gate names them first and says they can no longer sign this project's plans or open its earlier receipts. If the list changed while the page was open, nothing is saved and the current list is shown. Treat the database as private because it holds the tokens. The gate never displays a saved token. Every other change requires passkey confirmation. The owner can review activity on **Activity**. Home lists the plans you signed lately. Sign out is on **Your account**. **Your account** lists each passkey with its optional name, the date it was added, a short piece of its identifier, and whether it is the one in use. An older passkey with no recorded date shows that the date is unknown.

To replace a project's token, for example after poimo issues a new one, sign in as the owner, open **Projects**, open the project, paste the new token into **New token** and press **Replace token**. The gate names the project and says that the old token stops being used at once, including for receipts still waiting to be sent. Cancel leaves the token unchanged. After you continue, confirm with your passkey. The project keeps its reference, its signers and its signed receipts. The gate uses the new token from then on, including when it retries receipts still waiting for delivery.

Send invitation and replacement links privately. They work once for one hour. Opening a replacement link does not use it up. The page says that earlier passkeys will stop working before the new one is created. A replacement invalidates all the recipient’s previous passkeys and sessions when the new passkey is created. To recover the existing owner, set a fresh random `GATE_RECOVERY_CODE` of at least 24 characters privately, visit `/recover` and read that earlier passkeys will stop working, then register a new passkey. Remove the setting afterwards. Each recovery code works once.

Anyone signed in can add a backup passkey or remove a passkey if another remains. Removing a passkey asks you to confirm first: that passkey stops working, its sessions end and the links it created are cancelled. If it is the passkey in use, the page also says you will be signed out. **Replace all passkeys** on **People** says that nothing changes until the person opens the link and creates the new passkey; then all of their earlier passkeys stop working. When you create a passkey in setup, on a join link or on `/recover`, you may give it a name of up to 80 characters. That name is separate from the person's name.

## Review and sign

Open the short or large example from the quiet links on the owner's Home page. They run locally, even without a poimo connection. Signing an example produces a distinct example receipt which the real checker refuses.

For a connected project, set `POIMO_URL` to the canonical HTTPS origin of the poimo installation. The [gate API](docs/api.md) describes the two calls the source must implement. Open `/plans/PROJECT/GOAL/VERSION` as a signer of that project. If the owner is not a signer, Plan unavailable links to that project's Who signs list. The gate saves the original documents and displays every signed field as source, grouped as Goal, Criteria, Plan and each task. It marks unusual characters by code point, counts long runs of spaces and line breaks, and shows both the label and the destination of Markdown links. On a computer the index sits at the side and Sign stays in the top bar. On a phone Sign stays in the bottom bar, the current section name stays at the top, and the index and menu open from buttons. Sign becomes available after all sections load. Reading has no deadline. If your session ends, sign back in to the same snapshot. A link to `/read/SNAPSHOT#task-4` opens that task.

The gate accepts up to **204,800 bytes** across the original documents. The large example contains 204,158 bytes. In local workerd testing, saving a snapshot took a median 1.11 ms of process CPU and rendering a section took 0.12 ms. Deployed limits and cold starts can differ. Chrome tests write desktop and mobile screenshots to `review-1280.png` and `review-375.png`.

Download the receipt and use the checker above with the original documents. Failed delivery leaves the receipt available and schedules another attempt. Keep the database private. It retains snapshots and receipts, including their source text.

## Install on Cloudflare

Use an account and GitHub repository that only trusted gate operators control. Before starting, restrict installed GitHub Apps to selected repositories. Keep coding agents and poimo's GitHub App out of the new copy. Anyone who can deploy code can read the signing key or change who may sign.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/poimo-ai/poimo-gate)

1. Press the button, sign in to a free Cloudflare account and connect GitHub. Choose a new repository and Worker. For `GATE_SETUP_CODE`, enter at least 24 random characters from a password manager. Keep the code there. The button copies the repository and sets up the Worker and SQLite Durable Object.
2. Open the address Cloudflare provides. The gate should ask for `GATE_ORIGIN`. **Before enrolling anyone**, open Workers & Pages, select the Worker, and go to **Settings → Builds**. Under **Git repository**, select **Disconnect**. Confirm that there is no connected repository, active branch build or live preview. On GitHub, open the newly created copy and go to **Settings → Integrations → GitHub Apps**. Check for untrusted apps, including those installed on **All repositories**, which can also access this copy. Check for untrusted collaborators too. Stop if an untrusted build has already run.
3. Choose the permanent hostname now. Moving from workers.dev to another domain later breaks passkeys. In Settings → Variables and Secrets, add `GATE_ORIGIN` as a text variable with the exact HTTPS origin, without a trailing slash. Save and deploy. Open that address again. The setup form should appear. The configuration uses [keep_vars](https://developers.cloudflare.com/workers/wrangler/configuration/) to retain dashboard variables on subsequent Wrangler deployments.
4. Enter the saved setup code and your name. Create a passkey. Check that the page identifies you as the owner and shows a public key and key ID. Remove the setup secret. If you lose all owner passkeys, set a fresh random `GATE_RECOVERY_CODE` as a Worker secret, use `/recover` to enroll a new key, then remove the secret.
5. Open Short example, read through the last task and sign. A receipt marked as an example should appear.
6. Return home and repeat with Large example. The full plan of about 200 KB should appear and sign without a Cloudflare error. Only a real free account can confirm deployed CPU limits.
7. On a phone, open the short example's link and sign there too. Use a synced passkey or add a phone passkey from the owner's account first.
8. In the disconnected copy, open a pull request changing a line. Verify there is no preview URL or Cloudflare build, and that the gate still shows the same key. If a result differs, record the step and what happened on the goal.

[Version URLs](https://developers.cloudflare.com/workers/configuration/previews/) are disabled in this repository. That cannot stop a branch from changing configuration or using a build token. Keep [Workers Builds disconnected](https://developers.cloudflare.com/workers/ci-cd/builds/#disconnecting-builds).

### Update by hand

Leave Git disconnected. Update from a trusted computer that coding agents cannot use, with Node.js 24. Use a fresh clone of this repository, not your copy. Replace `COMMIT` with the full hash of the version you want, and `WORKER` with the name shown in Workers & Pages.

```sh
git clone https://github.com/poimo-ai/poimo-gate.git
cd poimo-gate
git checkout COMMIT
npx wrangler@4.177.0 login
npx wrangler@4.177.0 whoami
npx wrangler@4.177.0 deployments list --name WORKER
npx wrangler@4.177.0 deploy --dry-run --name WORKER
```

Before deploying, read what changed since the version you run, for example with `git diff OLD_COMMIT COMMIT`. Keep a note of the commit you deploy each time. Check that `whoami` shows the account that owns the gate and that the deployments listed are the gate's. If you have several accounts, set `CLOUDFLARE_ACCOUNT_ID` to that one. A wrong name or account creates another, empty gate and leaves yours unchanged. The dry run should list the `GATE` binding and deploys nothing. Then run

```sh
npx wrangler@4.177.0 deploy --name WORKER
npx wrangler@4.177.0 logout
```

Open the gate. It should show the same key ID and people as before. Deploying keeps the gate's data, its secrets and the variables set in the dashboard. After updating to 0.3.0, sign out and in once: browsers keep the previous session cookie for up to eight hours. Home lists recently signed plans. Projects, People, Your account and Activity are separate pages, and each project has a **Who signs** list.

**There is no Cloudflare restore in this version.** Cloudflare retains [30 days of SQLite history](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), but the gate has no control for restoring it. Losing the Worker, its data or the account means enrolling everyone again and giving every machine the new public key.

## Release checks for the organization owner

After the versioned Docker image is published, open the poimo-ai organization on GitHub. Choose Packages → poimo-gate → Package settings and change the package visibility to public. In the repository's Actions tab, run **Try the published image**. The anonymous pull and the setup-page check should pass. The job cannot pass while the package is private.
