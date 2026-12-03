import * as vscode from 'vscode';
import { MeshStore } from './meshStore';
import { AgentMeshViewProvider } from './webviewProvider';

export function activate(context: vscode.ExtensionContext): void {
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    return;
  }

  const store = new MeshStore(workspaceFolder.uri.fsPath);
  const provider = new AgentMeshViewProvider(context.extensionUri, store);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(AgentMeshViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  let refreshTimer: NodeJS.Timeout | undefined;
  const scheduleRefresh = () => {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
    }
    refreshTimer = setTimeout(() => {
      void provider.refresh();
    }, 200);
  };

  const meshWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(workspaceFolder, '.antigravity-mesh/**/*'),
  );
  meshWatcher.onDidCreate(scheduleRefresh);
  meshWatcher.onDidChange(scheduleRefresh);
  meshWatcher.onDidDelete(scheduleRefresh);
  context.subscriptions.push(meshWatcher);

  const pollInterval = setInterval(() => {
    void provider.refresh();
  }, 5000);
  context.subscriptions.push({ dispose: () => clearInterval(pollInterval) });

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityMesh.refresh', async () => {
      const res = await store.syncWithRemote();
      await provider.refresh(res.message);
    }),
    vscode.commands.registerCommand('antigravityMesh.toggleAutopilot', async () => {
      const snap = await store.getSnapshot();
      const res = await store.toggleAutopilot(!snap.autopilot.enabled);
      await provider.refresh(res.message);
    }),
    vscode.commands.registerCommand('antigravityMesh.submitRequest', async () => {
      const title = await vscode.window.showInputBox({
        prompt: 'Enter feature or change request for the Agent Mesh',
        placeHolder: 'e.g., Add OAuth2 PKCE login flow',
      });
      if (!title) {
        return;
      }
      const res = await store.submitChangeRequest(title, title, 'all', 'normal');
      vscode.window.showInformationMessage(res.message);
      await provider.refresh(res.message);
    }),
    vscode.commands.registerCommand('antigravityMesh.mergeBranch', async () => {
      const snap = await store.getSnapshot();
      if (snap.agentBranches.length === 0) {
        vscode.window.showInformationMessage('No agent/* branches found.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        snap.agentBranches.map((b) => ({
          label: b.branch,
          description: `${b.aheadCount} commit(s) ahead of ${snap.mainBranch}${b.completed ? ' (ready)' : ''}`,
        })),
        { placeHolder: `Select an agent/* branch to merge into ${snap.mainBranch}` },
      );
      if (!picked) {
        return;
      }
      const res = await store.mergeAgentBranch(picked.label);
      if (res.ok) {
        vscode.window.showInformationMessage(res.message);
      } else {
        vscode.window.showErrorMessage(res.message);
      }
      await provider.refresh(res.message);
    }),
  );
}

export function deactivate(): void {
  // No-op: detached autopilot daemon respects .autopilot_enabled flag
}
