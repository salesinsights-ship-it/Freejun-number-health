# FreJun Number Health Management System (v3)

Google Apps Script web app on a Google Sheet. It monitors ~85 FreJun calling numbers, checks them on Truecaller (authorised API or manual daily check), diagnoses connectivity drops, replaces spam numbers automatically within limits, and posts to Slack.

```
apps-script/   the app (pushed to Apps Script by clasp)
tests/         64 automated tests (mocked Apps Script, simulated FreJun / Truecaller / Slack)
preview/       offline test preview (simulated data) + its build script
docs/          setup and operating guide (.docx)
.github/       CI (tests) and CD (deploy on push to main)
```

No secrets live in this repo. API keys and Slack webhooks are entered in the app (Integration Settings) and stored in Script Properties.

---

## First-time setup (once, about 20 minutes)

### 1. Create the Sheet and the script project
1. Create a Google Sheet with your Suraasa account, e.g. "FreJun Number Health".
2. In the Sheet: **Extensions › Apps Script**. Name the project.
3. In the Apps Script editor: **Project Settings** › copy the **Script ID**.

### 2. Allow clasp to push code
1. Open https://script.google.com/home/usersettings and turn **Google Apps Script API** ON.
2. On your computer (Node 18+):
   ```bash
   npm install
   npx clasp login            # opens the browser; sign in with the same Suraasa account
   cp .clasp.json.example .clasp.json
   # edit .clasp.json and paste the Script ID
   npm test                   # all suites should pass
   npx clasp push --force     # uploads apps-script/ to the project
   ```

### 3. Run setup once
In the Apps Script editor, select the function `setup` › **Run** › allow the permissions. It creates all tabs, default settings, the hourly and 10-minute triggers, and makes you ADMIN.

### 4. Deploy the web app
**Deploy › New deployment › Web app**
- Execute as: **Me**
- Who has access: **Anyone within Suraasa**

Copy the **/exec URL** — that is the app link. Copy the **Deployment ID** too.

### 5. Connect GitHub (so every push to `main` deploys)
Repo **Settings › Secrets and variables › Actions › New repository secret**:

| Secret | Value |
|---|---|
| `CLASPRC_JSON` | contents of `~/.clasprc.json` (created by `clasp login`) |
| `SCRIPT_ID` | the Script ID from step 1 |
| `DEPLOYMENT_ID` | the Deployment ID from step 4 |

Now: push to `main` → tests run → code is pushed → the same deployment is updated, so the app URL never changes. Tests failing stops the deploy.

### 6. Connect the integrations (in the app, Integration Settings)
1. **FreJun:** FreJun › Settings › Developer › API Key › Create (from a user with the "manage numbers" permission). Paste into `FREJUN_API_KEY` › **Test FreJun connection** › set `FREJUN_ENABLED = TRUE`.
2. **Slack:** `SLACK_WEBHOOK_URL` (#frejun-number-health) and `SLACK_REPS_WEBHOOK_URL` (reps group) › **Send Slack test message**. Add each rep's Slack member ID in Number Allocation › Representatives.
3. **Truecaller API (official / authorised only):** set `TRUECALLER_API_PROVIDER`, `TRUECALLER_API_URL`, `TC_PATH_*`, save `TRUECALLER_API_KEY` › **Test lookup** › set `TRUECALLER_SOURCE = API`.
4. **Automation:** keep 5+ spare clean numbers in FreJun, then set `SPAM_ACTION = AUTO_SWAP`.
5. Click **Run scheduler now**, then **Sync call logs now**. Check Overview for "unmapped statuses" and confirm `CALL_DURATION_UNIT`.

Full detail: `docs/FreJun_Number_Health_Guide.docx`.

---

## Day-to-day changes
```bash
git checkout -b my-change
# edit apps-script/...
npm test
git push            # CI runs tests on the branch
# merge to main     # deploys automatically
```
Manual deploy without GitHub: `DEPLOYMENT_ID=xxxx npm run deploy`.

## Test preview
Open `preview/index.html` in a browser: the real app on simulated data (nothing touches live systems). After changing the app, rebuild it with `npm run build:preview`.

## Notes
- `clasp login` credentials (`.clasprc.json`) grant access to your Apps Script projects. Never commit them; rotate them if a teammate leaves.
- Optional FreJun webhooks need a second deployment with access "Anyone" (see the guide). Hourly polling works without it.
- If `setup()` later reports new settings or tabs after an update, just run it again — it never deletes data.
