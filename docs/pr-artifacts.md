# The report on a pull request

`pr-artifact.mjs` puts a run's results on the **Artifacts** tab of a GitHub pull request, so a reviewer can watch the test without downloading anything:

| Artifact | Type | What the reviewer sees |
| --- | --- | --- |
| `scenario-test-report` | Markdown | Each test with its outcome, requirement, steps, the failure sentence, likely cause, the video (plays in place) and the failure screenshots |
| `scenario-test-dashboard` | HTML | The full dashboard, packed by `single-file.mjs`. The video plays on a canvas with the step timeline, because GitHub's preview allows no `<video>` |

The videos and screenshots are uploaded to GitHub once and linked from the report. A dashboard over 12 MiB is skipped with a warning; the report still has every video and screenshot. Running the script again replaces both artifacts with a new version.

## Publish from your machine

After a run, take the dashboard folder (the agent names it; in a headless run it is `dashboardDir` in the summary) and the pull request number:

```sh
node "<plugin root>/scripts/pr-artifact.mjs" <dashboard folder> --repo <owner/name> --pr <number>
```

- **Sign in** with `gh auth login`, or set `GH_TOKEN` to a token that can write pull requests in that repository.
- **Two runs on one pull request** (for example red and green) need different names: `--name scenario-test-red` publishes `scenario-test-red-report` and `scenario-test-red-dashboard`.
- **No Artifacts tab**, or you want the report elsewhere: `--out report.md` writes the Markdown to a file and uploads nothing. Its videos and screenshots point at the local `media` folder.

## Publish from GitHub Actions

Keep the token that writes to the pull request out of the job that runs the agent: the agent has a shell and can change any file a later step runs. Let the agent job upload the dashboard folder as a workflow artifact, and publish it from a second job. That job needs `contents: write` as well as `pull-requests: write`: with `contents: read` GitHub refuses the video and screenshot uploads with 404.:

```yaml
  publish-report:
    needs: agent
    if: needs.agent.outputs.dashboard == 'true'
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
      contents: write
    steps:
      - uses: actions/checkout@v7
        with:
          repository: MarcinSufa/scenario-test
          ref: ${{ env.SCENARIO_TEST_REF }}
          path: plugin
      - uses: actions/download-artifact@v8
        with:
          name: scenario-test-dashboard-folder
          path: dashboard
      - run: node plugin/scripts/pr-artifact.mjs dashboard --repo "$GITHUB_REPOSITORY" --pr "$PR"
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
```

In the agent job, upload the folder only when every environment in the profile has `"testDataOnly": true`, read **before** the agent starts, as the [draft pull request workflow](examples/scenario-test-draft-pr.yml) does for the packed dashboard. Set `dashboard` to `true` among the job's outputs when you did.

## Who can see it

The report and the dashboard show whatever the app showed: videos and screenshots are not masked. Everyone who can read the repository can open the artifacts and the uploaded files, and in a public repository that is everyone. Publish only runs against an account that sees test data only.
