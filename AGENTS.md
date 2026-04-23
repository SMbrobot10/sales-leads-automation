# Agent Notes

## Project Purpose

This project automates lead handling between:

- Trello board: `CRM sample`
- Google Form: `Buyer Intake`

The workflow is browser-only. Do not replace it with Trello or Google APIs.

## Current Workflow

The main script is [trello-to-form.js](/Users/stevenbrotherton/Desktop/sales_leads_automation/trello-to-form.js).

For each card in the `New Leads` list:

1. Open the Trello card
2. Parse:
   - `Email`
   - `Phone`
   - `Address`
   - `Notes`
   - trailing JSON metadata block
3. Read `metadata.income`
4. If `income > 100000`:
   - create a summary using [codex_summary_pty.py](/Users/stevenbrotherton/Desktop/sales_leads_automation/codex_summary_pty.py)
   - submit the Google Form
   - move the card to `Qualified`
5. Otherwise:
   - skip the Google Form
   - move the card to `Not Qualified`

## Auth Model

- Preferred run mode is `ATTACH_TO_CDP=true` with a Chrome session launched by [launch-debug-chrome.sh](/Users/stevenbrotherton/Desktop/sales_leads_automation/launch-debug-chrome.sh)
- The user signs into Trello and Google manually in that Chrome session
- Playwright attaches to that browser over CDP

Do not spend time trying to bypass Google anti-automation checks. The accepted pattern here is manual login in a real browser, then browser automation after authentication.

## Recording

If `RECORD_SCREENS` is not disabled, the script records:

- Trello page activity
- Google Form page activity

Outputs go to [screen_records](/Users/stevenbrotherton/Desktop/sales_leads_automation/screen_records).

## Files That Matter

- [trello-to-form.js](/Users/stevenbrotherton/Desktop/sales_leads_automation/trello-to-form.js): main workflow
- [codex_summary_pty.py](/Users/stevenbrotherton/Desktop/sales_leads_automation/codex_summary_pty.py): local Codex PTY wrapper
- [launch-debug-chrome.sh](/Users/stevenbrotherton/Desktop/sales_leads_automation/launch-debug-chrome.sh): attachable Chrome launcher
- [README.md](/Users/stevenbrotherton/Desktop/sales_leads_automation/README.md): operator instructions

## Change Guidance

- Preserve the browser-only behavior
- Keep selectors tied to visible page structure rather than unstable CSS classes where possible
- Be careful with reruns: the script is live and moves cards out of `New Leads`
- If testing requires a full rerun, the board state may need to be reset first
