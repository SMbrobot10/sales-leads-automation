# Sales Leads Automation

Browser-only Playwright automation for a Trello CRM board and a Google Form.

## What It Does

- Reads cards from the `New Leads` list in Trello
- Parses contact details and JSON metadata from each card
- Qualifies leads using the `income` field in the card metadata
- If `income > 100000`:
  - generates a human-style summary with local `codex exec`
  - submits the Google Form
  - moves the Trello card to `Qualified`
- Otherwise:
  - skips the Google Form
  - moves the Trello card to `Not Qualified`
- Records the Trello page and Google Form page into separate `.mp4` files under `screen_records/`

## Files

- [trello-to-form.js](/Users/stevenbrotherton/Desktop/sales_leads_automation/trello-to-form.js): main automation workflow
- [codex_summary_pty.py](/Users/stevenbrotherton/Desktop/sales_leads_automation/codex_summary_pty.py): PTY wrapper for `codex exec`, used to get clean summary text from the local Codex CLI
- [launch-debug-chrome.sh](/Users/stevenbrotherton/Desktop/sales_leads_automation/launch-debug-chrome.sh): launches a Chrome session with remote debugging enabled so Playwright can attach to a real user-controlled browser
- [AGENTS.md](/Users/stevenbrotherton/Desktop/sales_leads_automation/AGENTS.md): project guidance for future agents

## Run

1. Start the attachable Chrome session:

```bash
./launch-debug-chrome.sh
```

2. In that Chrome window, make sure Trello and the Google Form are both accessible with the desired signed-in account.

3. Run the workflow:

```bash
ATTACH_TO_CDP=true BROWSER=chrome KEEP_OPEN=true node trello-to-form.js
```

## Useful Environment Variables

- `LEAD_LIMIT`: limit how many cards are processed from `New Leads`
- `INCOME_THRESHOLD`: qualification cutoff, default `100000`
- `USE_CODEX_SUMMARY=false`: skip the Codex-generated summary and use the fallback summary builder
- `RECORD_SCREENS=false`: disable Trello/Form screen recording
- `KEEP_OPEN=true`: leave the attached browser session open after the run
- `QUALIFIED_LIST_NAME`: override the Trello destination list for qualified leads
- `NOT_QUALIFIED_LIST_NAME`: override the Trello destination list for non-qualified leads

## Important Notes

- This workflow is intentionally live. It does not have a dry-run gate anymore.
- The Chrome attach flow is used because Google auth is done manually in a normal browser session that Playwright then controls through CDP.
- If the board needs to be reprocessed, cards must be returned to `New Leads` first.
