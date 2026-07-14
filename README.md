# AI PR Review through OpenRouter

An agentic, whole-repo-aware pull request reviewer that runs as a GitHub Action and is powered by any [OpenRouter](https://openrouter.ai) model.

## Usage

```yaml
on:
  pull_request:
    types: [opened]

permissions:
  contents: read
  pull-requests: write

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: khairulashraff/ai-review-action@v1
        with:
          open_router_key: ${{ secrets.OPENROUTER_API_KEY }}
```

A full example is in [`examples/pr-review.yml`](examples/pr-review.yml).

## Inputs

| Input             | Required | Default                 | Description                                                            |
| ----------------- | -------- | ----------------------- | ---------------------------------------------------------------------- |
| `open_router_key` | no       | —                       | OpenRouter API key (store as a repo secret). When empty (e.g. a fork PR) the review is skipped. |
| `model_id`        | no       | `z-ai/glm-5.2`          | Any OpenRouter model id.                                               |
| `max_iterations`  | no       | `50`                    | Max agent tool-call iterations.                                        |
| `prompt`          | no       | built-in template       | Inline review instructions that replace the built-in template.         |
| `prompt_file`     | no       | built-in template       | Path (in the checkout) to review instructions. Takes precedence over `prompt`. |
| `pr_number`       | no       | resolved from the event | Pull request number; defaults to the number from the triggering event. |
| `github_token`    | no       | `${{ github.token }}`   | Token used to read the PR and post the comment.                        |

## Development

A Node action executes `dist/index.js` directly with **no `npm install`**, so the bundle is committed to the repo.

```bash
npm install
npm run typecheck    # tsc --noEmit
npm run build        # esbuild → dist/index.js
npm run check-dist   # fails if the committed dist/ is stale vs. src/
```

After changing anything in `src/`, rebuild and commit `dist/`.
