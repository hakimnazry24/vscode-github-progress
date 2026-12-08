# GitHub Progress

A small section under the VS Code file explorer showing what you did on GitHub today: commits, PRs opened, PRs merged and reviews, for one or more accounts, plus a 7-day bar chart.

Numbers follow the GitHub profile's rules: commits on a repo's main branch, PRs and issues by the day they were opened, reviews on other people's PRs. "Today" starts at your local midnight.

## Setup

1. Sign in every account with the GitHub CLI: `gh auth login` (run it once per account).
2. List them in your VS Code settings:
   ```json
   "githubProgress.accounts": ["your-login", "your-work-login"]
   ```

The section refreshes when it opens, every 10 minutes, when VS Code regains focus, and with the ↻ button.

## Develop

```bash
npm install
```

Press **F5** in VS Code to open a test window with the extension loaded.

## Install

```bash
npm run package
code --install-extension github-progress-0.1.0.vsix
```

Then reload VS Code.
