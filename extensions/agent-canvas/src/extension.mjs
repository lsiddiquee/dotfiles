import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { cancelledDecision, createDecision, parseProposal, proposalHash, recordName } from './proposal.mjs';

const MAX_FILE_BYTES = 512 * 1024;
const LEGACY_TOOL = 'modelReview_reviewModelProposal';
const REVIEW_TOOL = 'agentCanvas_reviewProposal';
const EXAMPLES = {
  'library.proposal.json': 'Model only (schema v1): library copies and loans',
  'pipeline-side-path.proposal.json': 'Design only: experimental side path in an existing pipeline',
  'provider-adapter.proposal.json': 'Design only, revision 2: provider adapter recovery responsibilities',
  'combined.proposal.json': 'Model and design: retained loan history with a reminder flow',
};
const activeReviews = new Map();

async function readJson(uri) {
  const stat = await vscode.workspace.fs.stat(uri);
  if (stat.size > MAX_FILE_BYTES) { throw new Error('Proposal exceeds 512 KiB.'); }
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.length > MAX_FILE_BYTES) { throw new Error('Proposal exceeds 512 KiB.'); }
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
}

async function readProposal(uri, versions) {
  return parseProposal(await readJson(uri), versions);
}

async function workspaceRoot(purpose) {
  if (!vscode.workspace.isTrusted) { throw new Error('Agent Canvas requires a trusted workspace.'); }
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length !== 1) { throw new Error(`Open one workspace folder to ${purpose} unambiguously.`); }
  return realpath(folders[0].uri.fsPath);
}

async function workspaceProposal(relativePath) {
  const root = await workspaceRoot('select a proposal');
  if (typeof relativePath !== 'string' || path.isAbsolute(relativePath) || !relativePath.endsWith('.json')) {
    throw new Error('Provide a workspace-relative .json proposal path.');
  }
  const target = await realpath(path.resolve(root, relativePath));
  const relative = path.relative(root, target);
  if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    throw new Error('Proposal must remain inside the workspace, including symlink targets.');
  }
  return vscode.Uri.file(target);
}

async function workspaceDirectory(relativePath) {
  const root = await workspaceRoot('save decisions');
  if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) {
    throw new Error('Provide the confirmed workspace-relative decisionDirectory.');
  }
  const target = path.resolve(root, relativePath);
  const inside = value => {
    const relative = path.relative(root, value);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) &&
      !relative.split(path.sep).includes('.git');
  };
  if (target === root || !inside(target)) { throw new Error('Decision directory must remain inside the workspace and outside .git.'); }
  let ancestor = target;
  while (true) {
    try {
      if (!inside(await realpath(ancestor))) { throw new Error('Decision directory symlink must remain inside the workspace and outside .git.'); }
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') { throw error; }
      ancestor = path.dirname(ancestor);
    }
  }
  return vscode.Uri.file(target);
}

async function latestDecision(directory, source) {
  let entries;
  try { entries = await vscode.workspace.fs.readDirectory(directory); } catch { return null; }
  let latest = null;
  for (const [name] of entries) {
    if (!name.endsWith('.json')) { continue; }
    try {
      const record = await readJson(vscode.Uri.joinPath(directory, name));
      if (record.source !== source || record.example || typeof record.decidedAt !== 'string') { continue; }
      if (!latest || record.decidedAt > latest.decidedAt) {
        latest = { status: record.status, proposalHash: record.proposalHash, revision: record.revision,
          decidedAt: record.decidedAt, feedback: record.feedback ?? '', answers: record.answers ?? {},
          reason: record.reason, record: name };
      }
    } catch { /* unrelated or unreadable files are not decision records */ }
  }
  return latest;
}

async function chooseDecisionDirectory() {
  return vscode.window.showInputBox({
    title: 'Agent Canvas Decision Storage',
    prompt: 'Workspace-relative review-record directory from repository policy (.local/ for ignored records, or a committed directory)',
    placeHolder: '.local/reviews or docs/reviews',
    ignoreFocusOut: true,
  });
}

function html(webview, extensionUri) {
  const nonce = randomBytes(24).toString('hex');
  const asset = name => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview', name));
  const policy = `default-src 'none'; script-src 'nonce-${nonce}' ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:;`;
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${policy}"><link rel="stylesheet" href="${asset('review.css')}"><title>Agent Canvas Review</title></head><body><div id="root"></div><script type="module" nonce="${nonce}" src="${asset('review.js')}"></script></body></html>`;
}

async function review(context, sourceUri, decisionDirectory, token, { example = false, versions = [1, 2] } = {}) {
  const key = sourceUri.toString();
  if (activeReviews.has(key)) {
    activeReviews.get(key).reveal();
    throw new Error('This proposal is already being reviewed. Finish or close that review first.');
  }
  const directory = await workspaceDirectory(decisionDirectory);
  const proposal = await readProposal(sourceUri, versions);
  if (token?.isCancellationRequested) { throw new vscode.CancellationError(); }
  const displayedHash = proposalHash(proposal);
  const source = example ? 'Bundled example (practice only)' : vscode.workspace.asRelativePath(sourceUri, false);
  const previous = example ? null : await latestDecision(directory, source);
  const panel = vscode.window.createWebviewPanel('agentCanvasReview', `Review: ${proposal.title}`,
    vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview')],
    });
  activeReviews.set(key, panel);

  async function save(decision) {
    await workspaceDirectory(decisionDirectory);
    await vscode.workspace.fs.createDirectory(directory);
    await workspaceDirectory(decisionDirectory);
    const base = recordName(proposal, decision);
    let record;
    for (let attempt = 1; attempt <= 100; attempt += 1) {
      record = vscode.Uri.joinPath(directory, `${base}${attempt > 1 ? `-${attempt}` : ''}.json`);
      try { await vscode.workspace.fs.stat(record); } catch { break; }
    }
    await vscode.workspace.fs.writeFile(record,
      Buffer.from(`${JSON.stringify({ ...decision, example, source, proposal }, null, 2)}\n`));
    return record;
  }

  return new Promise(resolve => {
    let finished = false;
    let submitting = false;
    const subscriptions = [];
    const display = () => panel.webview.postMessage({ type: 'proposal', proposal, hash: displayedHash,
      source, example, previous, decisionDirectory });
    const finish = result => {
      finished = true;
      activeReviews.delete(key);
      subscriptions.forEach(subscription => subscription.dispose());
      resolve(result);
    };
    const cancel = async reason => {
      if (finished) { return; }
      finished = true;
      const decision = cancelledDecision(proposal, displayedHash, reason);
      let recordPath;
      try { recordPath = (await save(decision)).fsPath; } catch { /* the returned result still reports cancellation */ }
      finish({ ...decision, example, source, recordPath });
    };
    subscriptions.push(panel.onDidDispose(() => cancel('Review closed without a decision.')));
    if (token) {
      subscriptions.push(token.onCancellationRequested(() => {
        void cancel('Review cancelled.');
        panel.dispose();
      }));
    }
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(sourceUri.fsPath)), path.basename(sourceUri.fsPath)));
    subscriptions.push(watcher);
    const stale = () => panel.webview.postMessage({ type: 'stale' });
    subscriptions.push(watcher.onDidChange(stale), watcher.onDidDelete(stale), watcher.onDidCreate(stale));
    subscriptions.push(panel.webview.onDidReceiveMessage(async message => {
      if (finished || !message || typeof message !== 'object') { return; }
      if (message.type === 'ready') { await display(); }
      if (message.type !== 'decision' || submitting) { return; }
      submitting = true;
      let record;
      let committed = false;
      try {
        if (message.hash !== displayedHash) { throw new Error('Review revision does not match.'); }
        const current = message.submission?.action === 'defer' ? proposal : await readProposal(sourceUri, versions);
        if (finished) { return; }
        const decision = createDecision(current, displayedHash, message.submission);
        record = await save(decision);
        if (finished) { return; }
        if (decision.status !== 'deferred') {
          const latest = await readProposal(sourceUri, versions);
          if (finished) { return; }
          if (proposalHash(latest) !== displayedHash) {
            throw new Error('Proposal changed while saving. Reopen and review the current revision.');
          }
        }
        committed = true;
        finish({ ...decision, example, source, recordPath: record.fsPath });
        panel.dispose();
      } catch (error) {
        if (!finished) {
          await panel.webview.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      } finally {
        if (record && !committed) { await vscode.workspace.fs.delete(record); }
        submitting = false;
      }
    }));
    panel.webview.html = html(panel.webview, context.extensionUri);
  });
}

async function format(context, legacy) {
  const read = async name => JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(
    vscode.Uri.joinPath(context.extensionUri, ...name.split('/')))).toString('utf8'));
  if (legacy) {
    return { status: 'format', schema: await read('schemas/proposal.v1.schema.json'),
      example: await read('examples/library.proposal.json') };
  }
  return {
    status: 'format', schemaVersion: 2, schema: await read('schemas/proposal.v2.schema.json'),
    examples: {
      design: await read('examples/pipeline-side-path.proposal.json'),
      revisedDesign: await read('examples/provider-adapter.proposal.json'),
      modelAndDesign: await read('examples/combined.proposal.json'),
    },
    notes: 'schemaVersion 1 model proposals remain accepted unchanged. Use scopes ["design"] when no model changes.',
  };
}

export function activate(context) {
  context.subscriptions.push(vscode.commands.registerCommand('agentCanvas.openExample', async () => {
    try {
      const picked = await vscode.window.showQuickPick(
        Object.entries(EXAMPLES).map(([file, label]) => ({ label, file })), { title: 'Agent Canvas Example' });
      if (!picked) { return; }
      const directory = await chooseDecisionDirectory();
      if (directory === undefined) { return; }
      await review(context, vscode.Uri.joinPath(context.extensionUri, 'examples', picked.file), directory, undefined,
        { example: true });
    } catch (error) { vscode.window.showErrorMessage(String(error)); }
  }));
  context.subscriptions.push(vscode.commands.registerCommand('agentCanvas.openProposal', async () => {
    try {
      const selected = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Proposal: ['json'] } });
      if (!selected?.[0]) { return; }
      const source = await workspaceProposal(vscode.workspace.asRelativePath(selected[0], false));
      const directory = await chooseDecisionDirectory();
      if (directory === undefined) { return; }
      await review(context, source, directory);
    } catch (error) { vscode.window.showErrorMessage(String(error)); }
  }));
  for (const [name, versions] of [[LEGACY_TOOL, [1]], [REVIEW_TOOL, [1, 2]]]) {
    context.subscriptions.push(vscode.lm.registerTool(name, {
      async invoke(options, token) {
        if (options.input.proposalPath === undefined) {
          return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(
            JSON.stringify(await format(context, name === LEGACY_TOOL)))]);
        }
        const source = await workspaceProposal(options.input.proposalPath);
        const result = await review(context, source, options.input.decisionDirectory, token, { versions });
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(result))]);
      },
    }));
  }
}
