import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { proposalHash } from '../src/proposal.mjs';

const require = createRequire(import.meta.url);
const bundle = await readFile(new URL('../dist/extension.cjs', import.meta.url), 'utf8');
const readExample = async name => JSON.parse(await readFile(new URL(`../examples/${name}`, import.meta.url), 'utf8'));
const example = await readExample('library.proposal.json');
const design = await readExample('provider-adapter.proposal.json');
const combined = await readExample('combined.proposal.json');
const resolved = { ...example, questions: [] };
const LEGACY = 'modelReview_reviewModelProposal';
const REVIEW = 'agentCanvas_reviewProposal';
const DIRECTORY = '.local/reviews';

function event() {
  const listeners = new Set();
  return {
    subscribe(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener); } }; },
    async emit(value) { await Promise.all([...listeners].map(listener => listener(value))); },
  };
}

async function host(t, proposal = example) {
  const directory = await mkdtemp(path.join(tmpdir(), 'agent-canvas-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'workspace');
  const storage = path.join(directory, 'storage');
  await mkdir(root);
  const source = path.join(root, 'proposal.json');
  await writeFile(source, JSON.stringify(proposal));
  const cancelled = event();
  const changed = event();
  const panels = [];
  const waiting = [];
  const uri = value => ({ fsPath: value, toString: () => `file://${value}` });
  const fs = {
    async stat(value) { return { size: (await readFile(value.fsPath)).length }; },
    readFile: value => readFile(value.fsPath),
    async readDirectory(value) { return (await readdir(value.fsPath)).map(name => [name, 1]); },
    createDirectory: value => mkdir(value.fsPath, { recursive: true }),
    writeFile: (value, content) => writeFile(value.fsPath, content),
    delete: value => rm(value.fsPath, { force: true }),
  };
  function createPanel() {
    const received = event();
    const disposed = event();
    const posted = event();
    const panel = {
      closed: false, messages: [], received, posted,
      reveal() {}, dispose() { if (!panel.closed) { panel.closed = true; void disposed.emit(); } },
      onDidDispose: disposed.subscribe,
      webview: { cspSource: 'https://webview.test', asWebviewUri: value => value.toString(),
        onDidReceiveMessage: received.subscribe,
        async postMessage(value) { panel.messages.push(value); await posted.emit(value); return true; } },
    };
    panels.push(panel);
    waiting.shift()?.(panel);
    return panel;
  }
  const tools = new Map();
  const vscode = {
    Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts)) },
    workspace: { isTrusted: true, workspaceFolders: [{ uri: uri(root) }], fs,
      asRelativePath: value => path.relative(root, value.fsPath),
      createFileSystemWatcher() { return { dispose() {}, onDidChange: changed.subscribe,
        onDidDelete: changed.subscribe, onDidCreate: changed.subscribe }; } },
    RelativePattern: class {}, ViewColumn: { Active: 1 },
    window: { createWebviewPanel: createPanel },
    commands: { registerCommand() { return { dispose() {} }; } },
    lm: { registerTool(name, tool) { tools.set(name, tool); return { dispose() {} }; } },
    LanguageModelToolResult: class { constructor(content) { this.content = content; } },
    LanguageModelTextPart: class { constructor(value) { this.value = value; } },
  };
  const module = { exports: {} };
  vm.runInNewContext(bundle, { module, exports: module.exports, Buffer, console,
    require: name => name === 'vscode' ? vscode : require(name) });
  module.exports.activate({ extensionUri: uri(path.resolve('.')), storageUri: uri(storage), subscriptions: [] });
  const token = { isCancellationRequested: false, onCancellationRequested: cancelled.subscribe };
  return { root, storage, source, fs, cancelled, changed, panels,
    get panel() { return panels.at(-1); },
    nextPanel: () => new Promise(resolve => waiting.push(resolve)),
    async open(input = { proposalPath: 'proposal.json', decisionDirectory: DIRECTORY }, tool = REVIEW) {
      const opened = this.nextPanel();
      const pending = tools.get(tool).invoke({ input }, token).then(result => JSON.parse(result.content[0].value));
      const panel = await opened;
      const shown = new Promise(resolve => panel.posted.subscribe(message => {
        if (message.type === 'proposal') { resolve(message); }
      }));
      await panel.received.emit({ type: 'ready' });
      return { pending, panel, shown: await shown };
    },
    format: (tool = REVIEW) => tools.get(tool).invoke({ input: {} }, token).then(result => JSON.parse(result.content[0].value)),
    invoke: (input, tool = REVIEW) => tools.get(tool).invoke({ input }, token),
    submit: (panel, action, hash, feedback = '') => panel.received.emit({ type: 'decision', hash,
      submission: { action, feedback, answers: {} } }),
  };
}

const records = async app => readdir(path.join(app.root, DIRECTORY)).catch(() => []);

test('empty tool input returns the authoring format without opening a review', async t => {
  const app = await host(t);
  const legacy = await app.format(LEGACY);
  assert.equal(legacy.status, 'format');
  assert.equal(legacy.schema.properties.schemaVersion.const, 1);
  assert.deepEqual(legacy.example, example);
  const current = await app.format();
  assert.equal(current.schema.properties.schemaVersion.const, 2);
  assert.deepEqual(current.examples.revisedDesign, design);
  assert.deepEqual(current.examples.design.scopes, ['design']);
  assert.equal(app.panels.length, 0);
});

test('closing or cancelling a review records cancelled, never approval or deferral', async t => {
  for (const action of ['close', 'cancel']) {
    const app = await host(t, combined);
    const { pending, panel } = await app.open();
    if (action === 'close') { panel.dispose(); } else { await app.cancelled.emit(); }
    const result = await pending;
    assert.equal(result.status, 'cancelled');
    assert.deepEqual([result.modelApproved, result.designApproved], [false, false]);
    assert.equal(result.destructiveOperationsAuthorized, false);
    assert.match(path.basename(result.recordPath), /^\d{8}T\d{6}Z-overdue-loan-reminders-r1-cancelled\.json$/);
  }
});

test('legacy tool also reports cancellation distinctly for schemaVersion 1', async t => {
  const app = await host(t);
  const { pending, panel } = await app.open(undefined, LEGACY);
  panel.dispose();
  const result = await pending;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.resultVersion, undefined);
});

test('host rejects a stale proposal, then allows safe deferral', async t => {
  const app = await host(t, resolved);
  const { pending, panel } = await app.open();
  await writeFile(app.source, JSON.stringify({ ...resolved, summary: 'A different model.' }));
  await app.changed.emit();
  assert.equal(panel.messages.at(-1).type, 'stale');
  await app.submit(panel, 'approve', proposalHash(resolved));
  assert.equal(panel.messages.at(-1).type, 'error');
  await app.submit(panel, 'defer', proposalHash(resolved));
  assert.equal((await pending).status, 'deferred');
});

test('explicit approval saves a readable record with the exact proposal snapshot and closes the tab', async t => {
  const app = await host(t, resolved);
  const { pending, panel } = await app.open();
  await app.submit(panel, 'approve', proposalHash(resolved));
  const result = await pending;
  assert.equal(result.status, 'approved');
  assert.equal(result.proposalHash, proposalHash(resolved));
  assert.match(path.basename(result.recordPath), /^\d{8}T\d{6}Z-library-copies-and-loan-history-approved\.json$/);
  const saved = JSON.parse(await readFile(result.recordPath, 'utf8'));
  assert.deepEqual(saved.proposal, resolved);
  assert.equal(saved.recordPath, undefined);
  assert.equal(panel.closed, true);
});

test('every recorded decision closes the review tab', async t => {
  for (const [action, feedback, status] of [['defer', '', 'deferred'], ['requestChanges', 'Clarify retries.', 'changes_requested']]) {
    const app = await host(t, design);
    const { pending, panel } = await app.open();
    await app.submit(panel, action, proposalHash(design), feedback);
    const result = await pending;
    assert.equal(result.status, status);
    assert.equal(JSON.parse(await readFile(result.recordPath, 'utf8')).status, status);
    assert.equal(panel.closed, true);
  }
});

test('combined approval records model and design approval distinctly', async t => {
  const app = await host(t, combined);
  const { pending, panel } = await app.open();
  await app.submit(panel, 'approve', proposalHash(combined));
  const result = await pending;
  assert.deepEqual([result.resultVersion, result.status, result.modelApproved, result.designApproved],
    [2, 'approved', true, true]);
  assert.deepEqual(result.scopes, ['model', 'design']);
  assert.equal(result.destructiveOperationsAuthorized, false);
});

test('legacy tool rejects schemaVersion 2; the review tool accepts schemaVersion 1 unchanged', async t => {
  const legacy = await host(t, design);
  await assert.rejects(legacy.invoke({ proposalPath: 'proposal.json', decisionDirectory: DIRECTORY }, LEGACY), /schemaVersion/);
  assert.equal(legacy.panels.length, 0);
  const app = await host(t, resolved);
  const { pending, panel, shown } = await app.open();
  assert.deepEqual(JSON.parse(JSON.stringify(shown.proposal)), resolved);
  await app.submit(panel, 'approve', proposalHash(resolved));
  const result = await pending;
  assert.equal(result.resultVersion, undefined);
  assert.equal(result.status, 'approved');
});

test('a failed save keeps the review tab open for retry', async t => {
  const app = await host(t, resolved);
  const write = app.fs.writeFile;
  app.fs.writeFile = async () => { throw new Error('Storage unavailable'); };
  const { pending, panel } = await app.open();
  await app.submit(panel, 'approve', proposalHash(resolved));
  assert.equal(panel.messages.at(-1).type, 'error');
  assert.equal(panel.closed, false);
  app.fs.writeFile = write;
  await app.submit(panel, 'approve', proposalHash(resolved));
  assert.equal((await pending).status, 'approved');
  assert.equal(panel.closed, true);
});

test('cancellation during save cannot leave an approval record', async t => {
  const app = await host(t, resolved);
  let release;
  let began;
  const saving = new Promise(resolve => { began = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const write = app.fs.writeFile;
  let first = true;
  app.fs.writeFile = async (...args) => {
    if (first) { first = false; began(); await blocked; }
    await write(...args);
  };
  const { pending, panel } = await app.open();
  const submitting = app.submit(panel, 'approve', proposalHash(resolved));
  await saving;
  await app.cancelled.emit();
  release();
  await submitting;
  assert.equal((await pending).status, 'cancelled');
  const names = await records(app);
  assert.equal(names.length, 1);
  assert.match(names[0], /-cancelled\.json$/);
});

test('records stay in the explicitly chosen workspace directory', async t => {
  for (const decisionDirectory of ['.local/reviews', 'docs/reviews']) {
    const app = await host(t, resolved);
    const { pending, panel } = await app.open({ proposalPath: 'proposal.json', decisionDirectory });
    await app.submit(panel, 'approve', proposalHash(resolved));
    const result = await pending;
    assert.equal(path.dirname(result.recordPath), path.join(app.root, decisionDirectory));
    assert.equal(result.source, 'proposal.json');
    assert.equal(JSON.parse(await readFile(result.recordPath, 'utf8')).source, 'proposal.json');
    await assert.rejects(readdir(app.storage), { code: 'ENOENT' });
  }
});

test('record location must be explicit, workspace-contained and outside git internals', async t => {
  const app = await host(t);
  await symlink(path.dirname(app.root), path.join(app.root, 'outside'));
  for (const decisionDirectory of [undefined, '', '..', '/tmp', '.git/reviews', 'outside/reviews']) {
    await assert.rejects(app.invoke({ proposalPath: 'proposal.json', decisionDirectory }), /directory|workspace/i);
  }
  assert.equal(app.panels.length, 0);
});

test('a revision opens a fresh review showing the previous feedback and needs its own approval', async t => {
  const first = { ...design, revision: { number: 1, changes: [] } };
  const app = await host(t, first);
  const round1 = await app.open();
  assert.equal(round1.shown.previous, null);
  await app.submit(round1.panel, 'requestChanges', proposalHash(first), 'Keep per-provider retry limits.');
  const requested = await round1.pending;
  assert.equal(requested.status, 'changes_requested');
  assert.equal(round1.panel.closed, true);
  const revised = { ...design, revision: { ...design.revision, supersedes: proposalHash(first) } };
  await writeFile(app.source, JSON.stringify(revised));
  const round2 = await app.open();
  assert.equal(app.panels.length, 2);
  assert.equal(round2.shown.hash, proposalHash(revised));
  assert.equal(round2.shown.previous.status, 'changes_requested');
  assert.equal(round2.shown.previous.feedback, 'Keep per-provider retry limits.');
  assert.equal(round2.shown.previous.proposalHash, revised.revision.supersedes);
  await app.submit(round2.panel, 'approve', proposalHash(revised));
  const approved = await round2.pending;
  assert.deepEqual([approved.status, approved.revision, approved.designApproved], ['approved', 2, true]);
  const names = (await records(app)).sort();
  assert.equal(names.length, 2);
  assert.match(names.find(name => name.includes('-r1-')), /-r1-changes-requested\.json$/);
  assert.match(names.find(name => name.includes('-r2-')), /-r2-approved\.json$/);
});

test('a design changed after approval is shown against the prior approval and is not approved by it', async t => {
  const app = await host(t, design);
  const round1 = await app.open();
  await app.submit(round1.panel, 'approve', proposalHash(design));
  assert.equal((await round1.pending).status, 'approved');
  const changed = structuredClone(design);
  changed.revision = { number: 3, supersedes: proposalHash(design), changes: ['Shared retry limit for both providers.'] };
  changed.design.behaviorPreserved = changed.design.behaviorPreserved.slice(1);
  await writeFile(app.source, JSON.stringify(changed));
  const round2 = await app.open();
  assert.equal(round2.shown.previous.status, 'approved');
  assert.notEqual(round2.shown.previous.proposalHash, round2.shown.hash);
  await app.submit(round2.panel, 'defer', proposalHash(changed));
  const result = await round2.pending;
  assert.deepEqual([result.status, result.designApproved], ['deferred', false]);
});

test('tool rejects traversal and symlink escape outside the workspace', async t => {
  const app = await host(t);
  const outside = path.join(app.root, '..', 'outside.json');
  await writeFile(outside, JSON.stringify(example));
  await symlink(outside, path.join(app.root, 'escape.json'));
  await assert.rejects(app.invoke({ proposalPath: '../outside.json', decisionDirectory: DIRECTORY }), /inside/);
  await assert.rejects(app.invoke({ proposalPath: 'escape.json', decisionDirectory: DIRECTORY }), /inside/);
});
