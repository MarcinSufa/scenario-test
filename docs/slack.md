# Connecting Slack

A Slack thread is often where a bug is first described. scenario-test reads it in one of three ways:

| Mode | You pass | Needs |
| --- | --- | --- |
| [Interactive, with a Slack tool](#interactive-with-a-slack-tool) | The message link | A Slack MCP server or another session tool that reads messages |
| [Interactive, pasted](#interactive-without-a-slack-tool) | Text starting with `Slack post:` | Nothing |
| [Headless (bot or CI)](#headless-a-bot-or-ci-job) | `--slack-file <post.txt>` | A file with the post and its replies |

Whatever the mode, the skill turns the post into a brief of numbered requirements and reads it back before writing any test, so a loose thread ends up in the same shape as a precise Jira ticket.

## Interactive, with a Slack tool

In Slack, use **Copy link** on the message that starts the report and pass the link:

```text
/scenario-test https://example.slack.com/archives/C0123ABCD/p1700000000000000
```

The skill uses a Slack tool in the session to read the message and its thread. It does not open attachments, screenshots or linked files; it lists what it could not read, together with any part of the thread it could not reach, so you can paste the missing part.

## Interactive, without a Slack tool

With no Slack tool in the session, the skill asks you to paste the post. You can also paste it from the start. Begin the text with `Slack post:` so the skill treats it as a Slack source without a link:

```text
/scenario-test Slack post: Exporting the invoice list to CSV gives 24 rows, but the list shows 25. The last invoice is missing.
Reply: Same here, only the last one is missing.
```

Paste the replies as well when they add facts, such as the expected value or the steps. Pasted text is not masked, so the agent points out any credential it sees and advises rotating it.

## Headless: a bot or CI job

A [headless run](ci-pipelines.md) has no person and no Slack tool, so it refuses a raw Slack link with exit 2 before anything starts:

```text
A headless run cannot read a Slack thread. Paste the post and its replies into a file and pass it with --slack-file.
```

The bot that received the request reads the thread with its own Slack token, writes the text to a file and passes the file:

```sh
node "<plugin root>/scripts/headless.mjs" --slack-file post.txt --summary-file summary.json
```

`headless.mjs` adds the `Slack post:` prefix itself, so write only the conversation into the file. An empty file is refused. A file the bot might write, with the starting post first and each reply on its own line:

```text
Exporting the invoice list to CSV gives 24 rows, but the list shows 25. The last invoice is missing.
Reply: Same here, only the last one is missing.
Reply: Expected: the CSV holds every invoice in the list.
```

The bot's Slack token stays with the bot: the session that runs the scenario sees only the text in the file. Before the session starts, `headless.mjs` masks known credential patterns (such as passwords, `xoxb-` tokens, bearer headers and API keys) and the values of the variables the profile requires. The bot should still leave out personal data the agent does not need, such as user IDs or e-mail addresses.

The run ends with an exit code and a summary file; [ci-pipelines.md](ci-pipelines.md#exit-codes) explains both. A bot can post the summary's `next` sentence and `verdict` back to the thread.
