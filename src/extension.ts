import * as path from 'path';
import * as vscode from 'vscode';
import { FEEDBACK_URL, PickerViewProvider } from './pickerViewProvider';
import { setPypiIndexCacheFile } from './registries/pypi';
import { WatchService } from './watch';

/** Returned from activate() for DepCart's own host tests. */
export interface DepCartApi {
  watch: WatchService;
}

export function activate(context: vscode.ExtensionContext): DepCartApi {
  setPypiIndexCacheFile(path.join(context.globalStorageUri.fsPath, 'pypi-names.txt'));
  // Opening a watched package shows it in the picker (called only later, once both exist).
  const watch = new WatchService(context.globalState, (registry, name, version) => provider.showPackage(registry, name, version));
  const provider = new PickerViewProvider(context.extensionUri, context.workspaceState, watch);
  context.subscriptions.push(
    watch,
    watch.onDidChange(() => provider.postWatching()),
    vscode.window.registerWebviewViewProvider(PickerViewProvider.viewId, provider),
    vscode.commands.registerCommand('depcart.feedback', () => vscode.env.openExternal(vscode.Uri.parse(FEEDBACK_URL))),
    vscode.commands.registerCommand('depcart.search', () => provider.focusSearch()),
    // Trusting the folder enables Run in terminal and the workspace's own depcart.aiFallback value.
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void provider.refreshCommands();
      void provider.refreshAiAvailability();
    }),
    vscode.lm.onDidChangeChatModels(() => provider.refreshAiAvailability()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('depcart.aiFallback')) {
        void provider.refreshAiAvailability();
      }
    }),
  );
  watch.start();
  return { watch };
}
