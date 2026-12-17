# Connecting Jira

Hand the skill a Jira key or an issue link:

```text
/scenario-test PROJ-123
/scenario-test https://example.atlassian.net/browse/PROJ-123
```

The skill tries three routes, in this order, and you can name another one at any time:

| Route | What it needs | Credentials masked |
| --- | --- | --- |
| [1. API token](#route-1-api-token) | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, or `JIRA_CREDENTIALS_FILE` | Yes, by `fetch-jira.mjs` |
| [2. Atlassian tool in the session](#route-2-an-atlassian-tool-in-the-session) | An Atlassian MCP server or another session tool that reads Jira | No |
| [3. Paste the ticket](#route-3-paste-the-ticket) | Nothing | No, the agent flags credentials it sees |

Route 1 is the only one that works in a [headless run](ci-pipelines.md), because nobody is there to sign in to a tool or paste text.

## Route 1: API token

`scripts/fetch-jira.mjs` reads the ticket over the Jira REST API with basic auth (your e-mail and an API token). The token never reaches the model: the script reads it, prints the ticket text, and the model sees only that text.

Create a token at [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens), using an account that can read the projects you test.

### Option A: environment variables

```sh
export JIRA_BASE_URL=https://example.atlassian.net
export JIRA_EMAIL=qa-bot@example.com
export JIRA_API_TOKEN=<token>
```

Set all three. If any of them is set, the script uses only these variables and ignores `JIRA_CREDENTIALS_FILE`, and it fails with `Missing Jira configuration: <names>` when one is missing. `JIRA_BASE_URL` must be an `http` or `https` address without a user name or password in it.

### Option B: a credentials file outside the repository

Point `JIRA_CREDENTIALS_FILE` at a JSON file that is not in the repository, so it can never be committed:

```sh
export JIRA_CREDENTIALS_FILE="$HOME/.config/jira/credentials.json"
```

The file holds either the variable names:

```json
{ "JIRA_BASE_URL": "https://example.atlassian.net", "JIRA_EMAIL": "qa-bot@example.com", "JIRA_API_TOKEN": "<token>" }
```

or the shorter keys `site`, `email` and `token`. A `site` without a scheme gets `https://` in front:

```json
{ "site": "example.atlassian.net", "email": "qa-bot@example.com", "token": "<token>" }
```

If the file has any of the `JIRA_*` keys, the short keys are ignored.

### Check the setup

```sh
node "<plugin root>/scripts/fetch-jira.mjs" --check
```

It prints `configured` and exits 0 when the variables or the file hold a complete, valid configuration, and prints `not configured` and exits 1 when nothing is set. A broken configuration (an unreadable file, a missing value, a bad URL) exits 1 with the reason. `--check` does not contact Jira; the first real fetch tells you whether the token works:

```sh
node "<plugin root>/scripts/fetch-jira.mjs" PROJ-123
```

| Message | Meaning |
| --- | --- |
| `Jira refused the credentials` | HTTP 401: wrong e-mail or token |
| `ticket PROJ-123 not found or not visible to this account` | HTTP 404: wrong key, or the account cannot see the project |
| `Jira request failed with status <n>` | Any other error status |

The skill runs `--check` first. On `configured` it fetches the ticket; otherwise it goes on to route 2.

### What the script prints

The summary, the type, the creation date (`Created: 2026-01-02`), the description, any field whose name contains "acceptance criteria", the comments, and the file names of attachments, marked `Attachments (not read)`. Attachments themselves are never downloaded, and the skill says so in its brief.

Comments come oldest first, up to the last 30, each labelled with its number and date and followed by its author: `Comment 3 (2026-01-05), <author>: <text>`. The heading says how many there are, `Comments (3, oldest first):`, and when some were left out, how many were not read: `Comments (last 30 of 41, oldest first, 11 not read):`. The skill says in its read back what was not read.

`check-disputes.mjs --jira <key or URL>` reads the ticket the same way, masks it the same way, and uses the section labels (`Description`, `Comment 2 (2026-01-07)`) as the places it reports. It prints one JSON line with the places and questions, never the ticket text.

Before printing, the script masks credentials that people pasted into the ticket and the Jira token itself, and ends with a line `masked: <count>`. It masks values written as `password: ...`, `token=...`, `api key: ...` and similar, passwords inside URLs, `Authorization` headers, private key blocks, JSON web tokens, and the token formats of AWS, GitHub, Slack and Atlassian, plus `sk-` keys. Anything else, such as a password typed in a sentence, is not recognised.

## Route 2: an Atlassian tool in the session

When `fetch-jira.mjs --check` says `not configured`, the skill uses the session's Atlassian tools if there are any, for example the Atlassian MCP server added to Claude Code. The tool signs in as you, in the session, and the ticket text reaches the model unmasked, so this route is for interactive use only.

## Route 3: paste the ticket

With neither of the above, the skill asks you to paste the ticket. Paste the summary, description and acceptance criteria. Pasted text is not masked, so the agent points out any credential it sees and advises rotating it.

## The `jira.site` hint in the profile

The profile may name your Jira site:

```json
"jira": { "site": "example.atlassian.net" }
```

This is only a hint for the agent. It is not used for fetching and holds no credentials; keep the token, e-mail and address of route 1 out of the profile. See [profile.md](../skills/scenario-test/profile.md).

## What reaches the model

| Reaches the model | Stays out |
| --- | --- |
| Ticket text as printed by `fetch-jira.mjs`, with credentials masked | The Jira token, the e-mail and the credentials file |
| The names of attachments | The attachments |
| Requirements in the agent's own words | Customer names, e-mails and order numbers from the ticket, which the plugin does not copy into the spec or the brief |

The full rules are in [privacy.md](../skills/scenario-test/privacy.md).
