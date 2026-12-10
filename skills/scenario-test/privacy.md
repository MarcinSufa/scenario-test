# Privacy rules

## Kept away from the model, committed files, and the pull request block

- Application passwords and tokens stay in the repository env file and storage state. Scripts and Playwright read them.
- The Jira token is read only by `fetch-jira.mjs`.
- Credentials pasted into a ticket are masked by `fetch-jira.mjs` on the token route before text is printed.
- Raw run output includes Playwright terminal output, report stdout and stderr, and report attachments. It may contain logged data or tokens. Run and probe scripts save it in the evidence folder and print none of it.
- Every run records a video of each tested project (login and other setup projects excluded) and keeps failure screenshots. The dashboard embeds both, and they show whatever the app showed, including real data in a shared environment. Tell the person this, and have them watch the dashboard before sharing it outside the team.

Scripts give the model outcomes, step titles, and file paths. They give an assertion message and page snapshot only for an environment marked `testDataOnly`. For any other environment, the run names the failing step and log path for the person to open. Raw output remains unsafe in every environment.

## Limits

- Ticket or post text reaches the model. MCP and paste routes do not filter it first, so a credential in a ticket is seen. Say so in the read back, copy it nowhere, and advise rotating it.
- The skill's access rule is an instruction only; no mechanical control enforces it.

## Written data

- Write requirements, specs, and file names in your own words. Do not copy customer names, e-mail addresses, phone numbers, order numbers, or other identifiers from the source. Follow repository rules for test data. A filename summary describes behaviour, never a source value.
- Record an actual result literally only when it is a product value, such as a number, label, or status, and not personal or customer data.
- Do not read traces or videos yourself, and do not publish them anywhere; they stay in the local evidence folder. Text in the dashboard is masked for known credential values and common credential patterns; images and videos are not masked.
