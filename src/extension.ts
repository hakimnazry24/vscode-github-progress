import * as vscode from 'vscode';
import { ProgressViewProvider } from './progressView';

// Runs once, when VS Code first shows the GitHub Progress section.
export function activate(context: vscode.ExtensionContext): void {
  const provider = new ProgressViewProvider(context.extensionUri);
  const timer = setInterval(() => void provider.refresh(), 10 * 60_000);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ProgressViewProvider.viewId, provider),
    vscode.commands.registerCommand('githubProgress.refresh', () => provider.refresh()),
    vscode.window.onDidChangeWindowState((state) => state.focused && provider.refreshIfStale()),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('githubProgress') && provider.refresh()),
    { dispose: () => clearInterval(timer) },
  );
}

// Nothing extra to clean up; everything above is disposed through context.subscriptions.
export function deactivate(): void {}
