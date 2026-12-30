---
name: create-external-client-app
description: >-
  Set up the Salesforce Gateway LLM External Client Application in a Salesforce org —
  integration user, permission set, External Client Application + OAuth policies,
  credential retrieval, client_credentials smoke test — step by step with a
  check before and after each change. TRIGGER when: the user asks to
  create/set up/provision/verify the Salesforce Gateway LLM External Client
  Application, "configure Salesforce" for the LLM Gateway guide, or log in to
  a new org for that purpose. DO NOT TRIGGER when: the credentials already
  exist and the user wants them applied to a MuleSoft LLM Proxy (skill
  bind-external-client-app).
license: Apache-2.0
compatibility: Requires bash 3.2+, Salesforce CLI (sf) v2+, jq, curl, and an authenticated Salesforce org (My Domain).
allowed-tools: Bash Read AskUserQuestion
metadata:
  author: nschejtman
  version: "0.1.0"
---

# Set up Salesforce Gateway LLM External Client Application

The setup is split into small step scripts in `scripts/`. **You** orchestrate them: collect values in the conversation, show the plan, get approval, then run each step as **check → validate → apply**, reading each step's JSON result before moving on.

## When to Use This Skill

**Use this skill when the user asks to:**

- "Create the Salesforce Gateway External Client Application in my org"
- "Configure Salesforce for the LLM Gateway"
- "Verify the Salesforce Gateway client_credentials flow works"

**Trigger keywords:** create · set up · provision · verify · External Client Application · Salesforce Gateway · LLM Gateway · client_credentials · integration user.

**Do NOT use this skill when:** the user wants to apply existing Salesforce Gateway credentials to a MuleSoft LLM Proxy — use skill bind-external-client-app.

## Prerequisites

`scripts/prereqs.sh` checks these; run it first (step 1 of the workflow).

```bash
sf --version   # Salesforce CLI v2+ (npm install --global @salesforce/cli)
jq --version
curl --version
```

The target org must use a My Domain URL (`https://<mydomain>.my.salesforce.com`); `scripts/login.sh` logs in to a new one.

## Bundled scripts

One script per step; each prints one JSON object on stdout. `-h` shows flags.

| Script | Purpose | Output |
| --- | --- | --- |
| `scripts/prereqs.sh [-o]` | Local tools; with `-o`, org auth + API version | stdout |
| `scripts/list-orgs.sh` | Connected sf CLI orgs (tokens removed) | stdout |
| `scripts/sf-org-list.sh` | `sf org list --json` with secrets stripped | stdout |
| `scripts/login.sh` | Browser login to a new org | stdout |
| `scripts/plan.sh` | Validates inputs, prints Configuration + Plan text | stdout (text) |
| `scripts/service-user.sh` | Run-as integration user | stdout |
| `scripts/permset.sh` | Permission set (ApiEnabled) + assignment | stdout |
| `scripts/secret-rest.sh` | Org setting "Allow REST API access to consumer secrets" | stdout |
| `scripts/external-client-app.sh` | External Client Application + OAuth policies | stdout |
| `scripts/credentials.sh` | Fetch Client ID (+ secret) | `./salesforce-gateway.env` (chmod 600) |
| `scripts/smoke-test.sh` | client_credentials token request | stdout |

## Reference files

- **`references/steps.md`** — flags, defaults, modes, statuses and deployed metadata for every script. Read it when a step returns an unexpected status or the user asks for an override.

## Workflow

`<S>` below = the absolute path to the `scripts/` directory next to this `SKILL.md`. Resolve it from the loaded skill's file path. Substitute it literally — shell variables don't persist between command calls. Run from the **user's working directory** (don't `cd` into the skill) so the secret file lands there.

**Write `<F>` out literally in every command** (`-o tf-org -u a@b.com -e c@d.com`). Never put the flags in a shell variable (`F="-o …"; script $F`): zsh doesn't word-split it and the script gets one bad argument.

### Conversation flow (follow exactly)
The user wants every run to feel the same. Between tool calls, write short plain-prose messages, with no headings and no filler:
- **Start**: one line: `Using create-external-client-app to set up the Salesforce Gateway LLM External Client Application. I'll start with the local prerequisites and the org list.`
- **Every progress message**: say what just happened in 1–2 sentences, then what comes next (`Next I'll …` / `Next is …` / `Last step is …`). Don't narrate commands, and don't dump raw JSON.
- **Summarize; don't tabulate intermediate results.** Prereqs, orgs and pre-flight each get one sentence (examples in steps 1 and 3). The only tables are the plan text (step 2) and the final report (step 7).
- **Questions**: use the host's interactive question tool when available; otherwise ask in chat. Each question must make sense on its own (the user may see only the dialog), so put the context and state inside the question text. Never infer consent from a suggested or preselected answer.
- **Status lines**: `<Step> ✔ <result> <Id>`, e.g. `Integration user ✔ created 005…`. Use `⚠️` for the secret-REST step, e.g. `⚠️ Secret REST: already enabled, skipped.`
- **Mistakes**: if a command fails because of how you called it, say so in one line (`The flags didn't … so I'll rerun with …`) and rerun it. Don't apologize at length.

### Contract (all step scripts)
- Values come only from flags — no prompts, no `.env`. Every script accepts the same flag set, so build it once and pass it **identically** to every step: `<F>` = `-o <org> -u <service-user> -e <admin-email>` plus any optional overrides (`--app-name`, `--app-label`, `--permset-name`, `--permset-label`, `--scopes`, `--callback-url`, `--profile`, `--user-alias`, `--first-name`, `--last-name`, `--api-version`, `--env-file`).
- stdout = exactly one JSON object `{step, mode, status, ...}`; stderr = progress logs (`==>`, `✔`, `[WARN]`, `[ERROR]`). Run with `2>&1` so you see both; `-v` adds debug detail.
- Modes: `--check` (default; read-only, verifies the target state), `--validate` (read-only; check-only deploy / lookups), `--apply` (makes the change, then re-runs the check itself).
- Exit: 0 ok · 1 not in desired state (`missing`/`drift`/`disabled`) · 2 bad input · 3 prerequisite/org · 4 deploy failed · 5 credentials · 6 smoke test rejected.

### Step 1: Collect inputs (in the conversation; don't guess)
First run `<S>/prereqs.sh 2>&1` (local tools; stop and report `failures` if it fails) and `<S>/list-orgs.sh 2>&1`, chained in **one** Bash call. If `list-orgs.sh` reports `auth_unavailable`, the Salesforce CLI could not access macOS Keychain from the sandbox. Retry that read-only step with approved access outside the sandbox; do not treat it as an empty org list or ask the user to log in again. Then summarize in one sentence and say what's next, e.g. `Prereqs are good, and I found three connected orgs (gus, tf-org, tf-org-2). Next I'll set up the integration user as the run-as user for the External Client Application, using the admin's email for it.` Don't print an org table. The dialog shows the details.

Then ask **all four inputs together** if the question tool supports four questions. If it supports fewer, ask in consecutive batches in this order. Use single-select questions. Ask every run — even if the user named some values: put the named value first as "(Recommended)" so they can confirm it. A preselected option does not count as a response.

| # | header | question | options (2–4; free text always via "Other") |
|---|---|---|---|
| 1 | `Org` | "Which Salesforce org should the Salesforce Gateway LLM External Client Application be created in?" | up to 3 orgs (prefer connected; label = alias, description = username + URL) + **"Log in to a new org"** (description: "give its My Domain URL and an alias next") |
| 2 | `Integration user` | "Integration user (-u): a NEW user created as the External Client Application's run-as user — client_credentials tokens act as this user. Must be a unique username in user@domain form." | up to 3 suggestions `salesforce-gateway-svc.<alias>@<domain of that org's username>` for the orgs listed in Q1 (description: "for org <alias>") + mention typing one via Other |
| 3 | `Admin email` | "Admin email (-e): the External Client Application's contact owner; also used as the new integration user's email." | distinct emails/usernames of the listed orgs' logged-in users (description: "logged-in user of <alias>"), max 4 |
| 4 | `Secret REST` | must start with `⚠️ SECURITY WARNING:` + the warning text from "Secret via REST" (say "the selected org" for `<org>`), ending "Enable -x?" | **"⚠️ Enable (-x)"** — "org-wide; never turned off automatically (optional turn-off at the end)" · **"Don't enable (--no-secret-rest)"** — "client secret must then be copied from Setup UI" |

After the answers:
- Validate `-u`/`-e` look like `user@domain`; if a suggestion's org doesn't match the chosen org, or a value is invalid, ask again for just that value.
- **New org**: ask for its **My Domain URL** (`https://<mydomain>.my.salesforce.com`, only custom domains) and an alias, say "Logging in to `<url>` as `<alias>` — complete the login in the browser window that opens.", and run `<S>/login.sh -o <alias> --instance-url <url> 2>&1` in a command session that can remain active while the user completes browser login. On failure report it and ask whether to retry. If Q2/Q3 were answered with another org's suggestion, re-ask them for the new org.
- Optional overrides only if the user brings them up.
- Then `<S>/prereqs.sh -o <org> 2>&1` — org authenticated and API version supported.

### Step 2: Show the plan (mandatory, before anything else touches the org)
Run `<S>/plan.sh <F> [-x|--no-secret-rest] 2>&1`. Stdout is the `Configuration:` + `Plan` text (exit 2 + JSON errors if inputs are invalid — fix with the user). **Paste it verbatim in your message.** Open with one line that names the defaults the user didn't choose, e.g. `Plan (defaults: profile, names, scopes, callback URL, API version, credentials file):`, and close with `Next is the read-only pre-flight.` Tool output alone doesn't count as showing it. The plan uses readable step titles ("Create the integration user", "Grant API access to the integration user", …). When you refer to steps in the plan, the approval dialog or progress messages, use those titles and never script names.

### Step 3: Pre-flight (read-only)
Run each `--check`; for steps not already `ok`, run `--validate` when its dependencies exist:
| Step | check | validate | depends on |
|---|---|---|---|
| user | `service-user.sh --check <F>` | `service-user.sh --validate <F>` (profile exists; create vs reuse) | — |
| permset | `permset.sh --check <F>` | `permset.sh --validate <F>` (check-only deploy) | — (assignment needs the user) |
| secret REST (only with `-x`) | `secret-rest.sh --check -o <org>` (~90s) | `secret-rest.sh --validate -o <org>` | — |
| External Client Application | `external-client-app.sh --check <F>` | `external-client-app.sh --validate <F>` | user + permset exist |

Run the checks/validates in as few Bash calls as possible. Then report in **one or two sentences**, not a table: what's missing (and will be created/deployed in order), what's already `ok` (skipped), and any drift. Example: `Pre-flight shows the integration user, permission set, and External Client Application all missing (I'll create/deploy them in order), while Secret REST is already enabled in tf-org-2, so I'll skip that step.` Steps already `ok` are skipped. Relay `drift` entries (expected vs actual) — on an existing External Client Application, apply overwrites those fields.

**Secret REST already ON before the run** (`-x` chosen, check `ok`): skip apply step 3, remember that **this run didn't enable it**, and carry that fact into the approval (step 4), the turn-off question (step 6) and the report (step 7). Still offer the turn-off in step 6.

### Step 4: Approval
Ask for explicit approval before any change. The user may see only the dialog: include the full `plan.sh` text in the "Proceed" option's preview if supported, or in the preceding message otherwise. State org, integration user, admin, External Client Application name, `-x` yes/no (with ⚠️ if yes, see below) and which steps will be applied/skipped in the question text. Template:
`Apply changes in org <org>? Integration user: <user> (new|existing). Admin: <email>. External Client Application: <app>. Steps applied: <list>. Skipped: <list with reason, e.g. secret REST (already enabled in the org)>. ⚠️ -x: enables org-wide secret REST access (<"already ON in this org, so nothing to change" if so>).`
Options: **"Proceed"** (with preview) and **"Cancel"**.

### Step 5: Apply, one step at a time
In order; skip steps whose check was `ok`. After each, read the JSON: continue only on exit 0 (`status` `created`/`applied`/`unchanged`); otherwise stop, show `error`/`errors`/`drift`, and propose a fix. You may chain consecutive steps in one Bash call with `&&` so a failure stops the chain. Group the results into **two progress messages**:
- after steps 1–3: `Integration user ✔ created 005…. Permission set ✔ applied and assigned. ⚠️ Secret REST: <enabled | already enabled, skipped>. Next I'll validate and apply the External Client Application.`
- after steps 4–6: `The smoke test passed. Last step is the optional turn-off of the secret REST setting.` (if there's no `-x`, go straight to the report)
1. `<S>/service-user.sh --apply <F> 2>&1`
2. `<S>/permset.sh --apply <F> 2>&1`
3. only with `-x`: `<S>/secret-rest.sh --apply --yes -o <org> 2>&1`
4. `<S>/external-client-app.sh --validate <F> 2>&1` if it wasn't validated in pre-flight, then `<S>/external-client-app.sh --apply <F> 2>&1`
5. `<S>/credentials.sh <F> 2>&1` — read-only in the org; writes `SALESFORCE_GATEWAY_CLIENT_ID`, `SALESFORCE_GATEWAY_TOKEN_ENDPOINT` (+ `SALESFORCE_GATEWAY_CLIENT_SECRET` if retrievable) to `./salesforce-gateway.env` (chmod 600); returns `client_id`, `secret_retrieved`, `env_file`, `token_endpoint`.
6. If `secret_retrieved`: `<S>/smoke-test.sh -o <org> [--env-file <path>] 2>&1` (reads both values from the env file). Exit 6 (`rejected`): policies can take ~1 min to propagate — wait ~60s and re-run once before reporting.

Re-running is safe: checks are read-only, the user is reused, deploys are upserts.

### Step 6: Optional: turn the secret REST setting back off (only if `-x` was used)
After step 5, ask via the question tool or chat. **Always state explicitly whether the client secret was already retrieved** — that's what makes turning it off safe (or not). Base it on `credentials.sh`'s `secret_retrieved` / `env_file`:
If the setting was already ON before this run, insert `Note: it was already ON before this run (not enabled by this setup).` right after the first sentence of the question.
- **Secret retrieved** — question: `⚠️ The org-wide setting "Allow REST API access to consumer secrets" is still ON in <org>. ✔ The client secret was already retrieved and saved as `SALESFORCE_GATEWAY_CLIENT_SECRET` in <env_file>, so turning the setting off won't affect it. Turn it off now?` Options: **"Turn off (Recommended)"** — "secret in <env_file> stays valid; only future REST fetches of secrets are blocked (the MuleSoft credentials skill would need it on again to fetch the secret itself)" — and **"Leave it on"**.
- **Secret NOT retrieved** — question: `⚠️ The org-wide setting … is still ON in <org>. ✖ The client secret was NOT retrieved. If you turn it off, the secret can only be copied from Setup UI. Turn it off anyway?` Options: **"Leave it on and retry credentials"** / **"Turn off anyway"**.

Run: `<S>/secret-rest.sh --apply --disable -o <org> --env-file <env_file> 2>&1`. Its log line and JSON (`secret_retrieved`, `env_file`) confirm the secret state — relay that line. Done = exit 0, `status: applied`, `enabled: false` (~90s re-check). Don't post a separate message for this step; go straight to the final report (step 7), which covers it.
- Leave on: keep the ⚠️ warning in the final report.
- Later/standalone: if the user asks to turn it off, run `secret-rest.sh --check --disable -o <org> --env-file <path>` then `--apply --disable` with the same flags, and say whether the secret was already retrieved (from the script's output) before applying.

### Step 7: Report
Open with one headline sentence: `The Salesforce Gateway LLM External Client Application is set up in <org>, and the client_credentials smoke test passed.` (or say what failed). Then a two-column markdown table `Item | Value`, with rows in this order:
| Item | Value |
|---|---|
| My Domain | `https://…` |
| Token endpoint | `<my domain>/services/oauth2/token` |
| Client ID | `3MVG…` |
| External Client Application | `<app name> (<0xI… id>)` |
| Run-as user | `<username> (<005… id>), new|existing` |
| Permission set | `<name>, assigned to the run-as user` |
| Scopes | `<scopes> (the token came back with scope <scope>)` |
| Credentials file | `<env_file> (SALESFORCE_GATEWAY_CLIENT_ID, SALESFORCE_GATEWAY_TOKEN_ENDPOINT and SALESFORCE_GATEWAY_CLIENT_SECRET, chmod 600)`, or say the secret was "not retrieved — copy from Setup UI or re-run with `-x`" |
| Smoke test | `Token issued (Bearer)` / failure reason |

After the table, give the secret-REST outcome (only if `-x` was used):
- **Turned off in step 6**: `✔ Secret REST setting turned off again in <org>. The client secret had already been retrieved and is saved in <env_file>.` (or say it was not retrieved). If the setting was ON before this run, follow with a separate paragraph: `That setting was already on before this run, so I didn't enable it. Turning it off changed an existing org setting. If anything else relied on REST access to consumer secrets in this org, you'd need to re-enable it.`
- **Still on**: **end with the full ⚠️ SECURITY WARNING block** below as a reminder.

## Secret via REST (`-x`)
Enables an **org-wide** setting. Always ask (question 4 of the input dialog in step 1, before the plan). Use this warning verbatim (`<org>` filled in, or "the selected org" in the input dialog) in that question, the plan message, the run report and any re-run — don't paraphrase:
> ⚠️ **SECURITY WARNING** — `-x` enables the **org-wide** setting "Allow REST API access to consumer secrets" in `<org>`. Any user with `ViewClientSecret` + `ExternalClientAppDeveloper` can read the consumer secret of **any** External Client Application in the org via REST, not just this one. **Needed if you plan to use the skill that injects these credentials into MuleSoft**, because that skill needs the secret, and only this setting lets it be fetched automatically. It **stays on** unless you turn it off in the optional final step (offered once the secret is fetched) or manually in Setup.

**The ⚠️ emoji is required every time** the warning or the `-x` choice is shown — it's the visual cue that this is a security-relevant, org-wide change, so never drop it:
- message text: the full blockquote above, starting with `> ⚠️ **SECURITY WARNING**`
- input dialog (step 1, question 4): the `question` text starts with `⚠️ SECURITY WARNING:` followed by the warning; the "Enable (-x)" option label is `⚠️ Enable (-x)` and its description restates "org-wide; never turned off automatically"
- approval dialog (step 4): if `-x`, the question text includes `⚠️ -x: enables org-wide secret REST access`
- turn-off question (step 6): starts with `⚠️` (text given there)
- step status lines and the final report: prefix the secret-REST step with ⚠️; repeat the script's `[WARN] ⚠️  SECURITY WARNING` line

Consent = "⚠️ Enable (-x)" chosen in step 1 (and confirmed again in the step 4 approval). `secret-rest.sh --apply` refuses without `--yes`; pass `--yes` only after that consent.

## Secrets
`credentials.sh` writes `SALESFORCE_GATEWAY_CLIENT_ID=…`, `SALESFORCE_GATEWAY_TOKEN_ENDPOINT=…` and `SALESFORCE_GATEWAY_CLIENT_SECRET=…` to `--env-file` (default `./salesforce-gateway.env` in the user's working directory; other lines in an existing file are kept). The file is written atomically and is **owner-only** (chmod 600). The secret is never printed. **Do not read, cat, source, or paste that file** or echo the secret; just say where it is and which keys it holds. Never run `sf org list --json` or `sf org display --json` yourself — they print access tokens; to inspect orgs use `<S>/sf-org-list.sh` (same JSON, tokens removed). The Client ID and token endpoint are not secret (both are in the JSON result).

## Troubleshooting

**`list-orgs.sh` returns `auth_unavailable`:** the Salesforce CLI can't reach macOS Keychain from the sandbox. Re-run that read-only step with approved access outside the sandbox; it is not an empty org list, so don't ask the user to log in again.

**A script reports one bad argument / `invalid_input` for flags that look right:** the flags were passed through a shell variable (zsh doesn't word-split it). Write `<F>` out literally and re-run.

**`smoke-test.sh` exits 6 (`rejected`):** OAuth policies can take ~1 min to propagate. Wait ~60s and re-run once before reporting a failure.

**`credentials.sh` returns `secret_retrieved: false`:** the org setting "Allow REST API access to consumer secrets" is off. Re-run with `-x` (after the security warning and consent) or copy the secret from Setup UI.

**`external-client-app.sh --check` reports `drift`:** an existing app differs from the target (`drift: [{field, expected, actual}]`). Relay it; `--apply` overwrites those fields.

## Related Skills

- **skill bind-external-client-app**: applies the `salesforce-gateway.env` credentials this skill writes to a MuleSoft LLM Proxy via the "Credential Injection - OAuth2" outbound policy. Run it after this skill.
