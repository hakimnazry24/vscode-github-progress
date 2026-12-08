import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { AccountStats, DayCount, SignInError, fetchAccountStats } from './github';

// One account's row: its numbers, or why they're missing.
interface AccountResult {
  login: string;
  stats?: AccountStats;
  error?: string;
  needsSignIn?: boolean;
}

// The "GitHub Progress" section under the file explorer.
export class ProgressViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'githubProgress.view';
  private view?: vscode.WebviewView;
  private lastRefresh = 0;

  constructor(private readonly extensionUri: vscode.Uri) {}

  // VS Code calls this the first time the section is expanded.
  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media')],
    };
    view.webview.onDidReceiveMessage((message: { type: string }) => {
      if (message.type === 'signIn') {
        const terminal = vscode.window.createTerminal('GitHub sign-in');
        terminal.show();
        terminal.sendText('gh auth login');
      }
      if (message.type === 'openSettings') {
        void vscode.commands.executeCommand('workbench.action.openSettings', 'githubProgress.accounts');
      }
    });
    view.onDidChangeVisibility(() => this.refreshIfStale());
    view.onDidDispose(() => (this.view = undefined));
    void this.refresh();
  }

  // Fetches every account's numbers and redraws; skipped while the section is collapsed.
  async refresh(): Promise<void> {
    if (!this.view?.visible) {
      return;
    }
    this.lastRefresh = Date.now();
    const now = new Date();
    const logins = vscode.workspace.getConfiguration('githubProgress').get<string[]>('accounts', []);
    const results = await Promise.all(
      logins.map(async (login): Promise<AccountResult> => {
        try {
          return { login, stats: await fetchAccountStats(login, now) };
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          return { login, error, needsSignIn: err instanceof SignInError };
        }
      }),
    );
    if (this.view) {
      this.view.webview.html = this.render(results, now);
    }
  }

  // Refreshes only if the numbers are over a minute old, so switching windows doesn't flood GitHub.
  refreshIfStale(): void {
    if (Date.now() - this.lastRefresh > 60_000) {
      void this.refresh();
    }
  }

  // Builds the section's HTML: contributions, their breakdown, one block per account, then the weekly bars.
  private render(results: AccountResult[], now: Date): string {
    const webview = this.view!.webview;
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'panel.css'));
    const nonce = randomUUID().replace(/-/g, '');
    const loaded = results.flatMap((result) => (result.stats ? [result.stats] : []));
    const sum = (pick: (stats: AccountStats) => number) => loaded.reduce((total, stats) => total + pick(stats), 0);
    const week = (loaded[0]?.week ?? []).map((day, i) => ({ date: day.date, count: sum((s) => s.week[i].count) }));
    const max = Math.max(1, ...week.map((day) => day.count));
    const contributions = sum((s) => s.contributions);
    const nothingYet = loaded.length > 0 && contributions + sum((s) => s.prsMerged) === 0;
    const day = now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    const time = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

    const content = results.length === 0
      ? `<p class="muted">No accounts yet. <a data-action="openSettings">Add your GitHub logins</a></p>`
      : `<div class="hero">
           <span class="hero-number${contributions > 0 ? ' active' : ''}">${contributions}</span>
           <span class="muted">contributions</span>
         </div>
         <div class="totals">
           ${total(sum((s) => s.commits), 'commits')}
           ${total(sum((s) => s.prsOpened), 'PRs opened')}
           ${total(sum((s) => s.prsMerged), 'merged')}
           ${total(sum((s) => s.reviews), 'reviews')}
         </div>
         <div class="accounts">${results.map(accountBlock).join('')}</div>
         ${nothingYet ? `<p class="muted">Yesterday: ${week[5]?.count ?? 0} contributions.</p>` : ''}
         <div class="week">${week.map((d, i) => bar(d, max, i === week.length - 1)).join('')}</div>`;

    return `<!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta http-equiv="Content-Security-Policy"
              content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
        <link rel="stylesheet" href="${cssUri}">
      </head>
      <body>
        <div class="head"><span>Today · ${day}</span><span class="muted">updated ${time}</span></div>
        ${content}
        <script nonce="${nonce}">
          const vscode = acquireVsCodeApi();
          document.querySelectorAll('[data-action]').forEach((link) =>
            link.addEventListener('click', () => vscode.postMessage({ type: link.dataset.action })));
        </script>
      </body>
      </html>`;
  }
}

// One number in the breakdown row under the contributions.
function total(value: number, label: string): string {
  return `<div><div class="big">${value}</div><div class="label">${label}</div></div>`;
}

// One account: name and contributions on the first line, what they're made of (or a sign-in link) below.
function accountBlock(result: AccountResult, index: number): string {
  const s = result.stats;
  const count = s ? `<span class="account-total${s.contributions > 0 ? ' active' : ''}">${s.contributions}</span>` : '';
  const top = `<div class="account-top"><span class="dot c${index % 3}"></span><span class="name">${escapeHtml(result.login)}</span>${count}</div>`;
  if (!s) {
    const reason = result.needsSignIn ? `can't sign in · <a data-action="signIn">fix</a>` : `couldn't load`;
    return `<div class="account">${top}<div class="account-detail warn" title="${escapeHtml(result.error ?? '')}">${reason}</div></div>`;
  }
  return `<div class="account">${top}<div class="account-detail">${breakdown(s)}</div></div>`;
}

// The account's non-zero activity in words, e.g. "12 commits · 9 PRs (9 merged) · 1 new repo".
function breakdown(s: AccountStats): string {
  const merged = s.prsMerged > 0 ? `${s.prsMerged} merged` : '';
  const prs = s.prsOpened > 0 ? plural(s.prsOpened, 'PR') + (merged ? ` (${merged})` : '') : merged;
  const parts = [
    s.commits > 0 ? plural(s.commits, 'commit') : '',
    prs,
    s.reviews > 0 ? plural(s.reviews, 'review') : '',
    s.issues > 0 ? plural(s.issues, 'issue') : '',
    s.reposCreated > 0 ? plural(s.reposCreated, 'new repo') : '',
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'Nothing yet today';
}

// "1 commit" or "12 commits".
function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

// One day in the weekly chart; today is drawn brighter.
function bar(day: DayCount, max: number, isToday: boolean): string {
  const height = Math.max(2, Math.round((day.count / max) * 24));
  const letter = new Date(`${day.date}T00:00`).toLocaleDateString(undefined, { weekday: 'narrow' });
  return `<div class="bar${isToday ? ' today' : ''}" title="${day.date}: ${day.count} contributions">
            <div class="fill" style="height:${height}px"></div><span>${letter}</span>
          </div>`;
}

// Makes text safe to put inside HTML.
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
