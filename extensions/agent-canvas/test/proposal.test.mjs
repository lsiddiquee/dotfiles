import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  cancelledDecision, createDecision, parseProposal, proposalHash, recordName,
} from '../src/proposal.mjs';
import { componentDiagram, label, sequenceDiagram } from '../src/diagrams.mjs';

const proposal = () => ({
  schemaVersion: 1,
  title: 'Library copies',
  summary: 'Track individual physical copies and their loans.',
  models: [{
    name: 'Copy', description: 'One physical copy',
    fields: [{ name: 'id', type: 'Identifier', required: true,
      description: 'Permanent identity', storage: 'stored', mutability: 'Immutable', constraints: ['Unique'] }],
  }],
  relationships: [], lifecycle: ['Available -> On loan -> Available'],
  invariants: ['At most one active loan per copy.'],
  migration: ['Preserve existing data.'], assumptions: [], questions: [],
});
const example = async name => JSON.parse(await readFile(new URL(`../examples/${name}`, import.meta.url), 'utf8'));
const sidePath = await example('pipeline-side-path.proposal.json');
const adapter = await example('provider-adapter.proposal.json');
const combined = await example('combined.proposal.json');
const approve = { action: 'approve', feedback: '', answers: {} };

test('validates fields and rejects ambiguous or invalid proposal data', () => {
  assert.equal(parseProposal(proposal()).models[0].fields[0].required, true);
  const invalid = proposal();
  invalid.models[0].fields[0].required = 'yes';
  assert.throws(() => parseProposal(invalid));
  assert.throws(() => parseProposal({ ...proposal(), injectedApproval: true }));
  assert.throws(() => parseProposal({ ...proposal(), models: [] }));
  assert.throws(() => parseProposal({ ...proposal(), schemaVersion: 3 }), /schemaVersion/);
});

test('schemaVersion 1 proposals keep their content and hash meaning', () => {
  const original = proposal();
  assert.deepEqual(parseProposal(original), original);
  assert.deepEqual(parseProposal(original, [1]), original);
  assert.equal(proposalHash(parseProposal(original)), proposalHash(original));
  const decision = createDecision(parseProposal(original), proposalHash(original), approve);
  assert.equal(decision.resultVersion, undefined);
  assert.equal(decision.modelApproved, undefined);
});

test('relationship references must resolve and identifiers must be unique', () => {
  assert.throws(() => parseProposal({ ...proposal(), relationships: [{
    from: 'Copy', to: 'Loan', cardinality: 'one-to-many', description: 'Records loans',
  }] }));
  const duplicate = proposal();
  duplicate.models.push(structuredClone(duplicate.models[0]));
  assert.throws(() => parseProposal(duplicate));
});

test('hash ignores object key order but detects field and rule changes', () => {
  const original = proposal();
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  assert.equal(proposalHash(original), proposalHash(reordered));
  const changed = structuredClone(original);
  changed.models[0].fields[0].type = 'Integer';
  assert.notEqual(proposalHash(original), proposalHash(changed));
});

test('approval is explicit and bound to the displayed proposal revision', () => {
  const original = parseProposal(proposal());
  const hash = proposalHash(original);
  const decision = createDecision(original, hash, approve);
  assert.equal(decision.status, 'approved');
  assert.equal(decision.proposalHash, hash);
  assert.equal(decision.destructiveOperationsAuthorized, false);
  assert.throws(() => createDecision({ ...original, summary: 'Changed' }, hash, approve), /changed/i);
  assert.throws(() => createDecision(original, hash, { action: 'enable', feedback: '', answers: {} }));
});

test('open questions block approval even after answers; revision must incorporate answers', () => {
  const original = parseProposal({ ...proposal(), questions: [{
    id: 'retirement', prompt: 'Can lost copies be retired?', options: ['Yes', 'No'],
  }] });
  const hash = proposalHash(original);
  assert.throws(() => createDecision(original, hash,
    { action: 'approve', feedback: '', answers: { retirement: 'Yes' } }), /unresolved/i);
  const result = createDecision(original, hash,
    { action: 'requestChanges', feedback: '', answers: { retirement: 'Yes' } });
  assert.equal(result.status, 'changes_requested');
  assert.equal(result.answers.retirement, 'Yes');
});

test('changes require feedback or answers, defer does not approve', () => {
  const original = parseProposal(proposal());
  const hash = proposalHash(original);
  assert.throws(() => createDecision(original, hash,
    { action: 'requestChanges', feedback: '', answers: {} }), /feedback/i);
  assert.throws(() => createDecision(original, hash,
    { action: 'approve', feedback: 'Change identity', answers: {} }), /feedback/i);
  assert.throws(() => createDecision(original, hash,
    { action: 'defer', feedback: '', answers: { invented: 'yes' } }));
  assert.equal(createDecision(original, hash, { action: 'defer', feedback: '', answers: {} }).status, 'deferred');
});

test('bundled design examples are valid schemaVersion 2 proposals', () => {
  for (const entry of [sidePath, adapter, combined]) { assert.equal(parseProposal(entry).schemaVersion, 2); }
  assert.deepEqual(sidePath.scopes, ['design']);
  assert.equal(sidePath.model, undefined);
  assert.throws(() => parseProposal(sidePath, [1]), /schemaVersion/);
});

test('design-only proposals need no model; scope and sections must agree', () => {
  assert.throws(() => parseProposal({ ...sidePath, scopes: ['model', 'design'] }), /model section/);
  assert.throws(() => parseProposal({ ...sidePath, model: combined.model }), /model section/);
  assert.throws(() => parseProposal({ ...combined, scopes: ['design', 'design'] }));
});

test('design references, alternatives and recommendation are checked', () => {
  const broken = structuredClone(sidePath);
  broken.design.interactions[0].to = 'missing';
  assert.throws(() => parseProposal(broken), /Unknown component/);
  const step = structuredClone(sidePath);
  step.design.flows[0].steps[0].from = 'missing';
  assert.throws(() => parseProposal(step), /Unknown component/);
  const recommendation = structuredClone(sidePath);
  recommendation.design.recommendation.alternative = 'missing';
  assert.throws(() => parseProposal(recommendation), /Recommendation/);
  const single = structuredClone(sidePath);
  single.design.alternatives = single.design.alternatives.slice(0, 1);
  assert.throws(() => parseProposal(single));
  const unpreserved = structuredClone(sidePath);
  unpreserved.design.behaviorPreserved = [];
  assert.throws(() => parseProposal(unpreserved));
});

test('revisions after 1 must name the superseded hash and what changed', () => {
  assert.throws(() => parseProposal({ ...adapter, revision: { number: 2, changes: ['x'] } }), /superseded/);
  assert.throws(() => parseProposal({ ...adapter, revision: { ...adapter.revision, changes: [] } }), /superseded/);
  assert.throws(() => parseProposal({ ...sidePath, revision: { number: 1, supersedes: adapter.revision.supersedes, changes: [] } }));
});

test('agent diagrams are restricted to allowlisted, non-interactive Mermaid views', () => {
  const withSource = (source, kind = 'flowchart') => {
    const copy = structuredClone(sidePath);
    copy.design.diagrams = [{ ...copy.design.diagrams[0], kind, source }];
    return copy;
  };
  assert.throws(() => parseProposal(withSource('%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\n a-->b')), /directives/);
  assert.throws(() => parseProposal(withSource('flowchart LR\n a-->b\n click a "https://example.test"')), /interactive/);
  assert.throws(() => parseProposal(withSource('flowchart LR\n a-->b', 'sequence')), /sequenceDiagram/);
  assert.throws(() => parseProposal(withSource('pie\n "a": 1')), /must start/);
  assert.equal(parseProposal(withSource('sequenceDiagram\n A->>B: hi', 'sequence')).design.diagrams[0].kind, 'sequence');
});

test('design and model approvals are recorded distinctly; non-approvals approve nothing', () => {
  const both = createDecision(parseProposal(combined), proposalHash(combined), approve);
  assert.deepEqual([both.resultVersion, both.modelApproved, both.designApproved, both.revision], [2, true, true, 1]);
  const design = createDecision(parseProposal(adapter), proposalHash(adapter), approve);
  assert.deepEqual([design.modelApproved, design.designApproved], [false, true]);
  for (const action of ['defer', 'requestChanges']) {
    const result = createDecision(parseProposal(adapter), proposalHash(adapter), { action, feedback: 'Later', answers: {} });
    assert.deepEqual([result.modelApproved, result.designApproved], [false, false]);
  }
  const cancelled = cancelledDecision(parseProposal(combined), proposalHash(combined), 'Review closed.');
  assert.deepEqual([cancelled.status, cancelled.modelApproved, cancelled.designApproved], ['cancelled', false, false]);
});

test('record names are human-readable and carry revision and outcome', () => {
  const decision = { decidedAt: '2026-12-23T10:15:30.123Z', status: 'changes_requested' };
  assert.equal(recordName(adapter, decision), '20261223T101530Z-provider-adapter-recovery-responsibilities-r2-changes-requested');
  assert.equal(recordName(proposal(), { ...decision, status: 'approved' }), '20261223T101530Z-library-copies-approved');
  assert.equal(recordName({ ...proposal(), title: '???' }, decision), '20261223T101530Z-proposal-changes-requested');
});

test('generated diagrams escape proposal text and mark non-existing elements', () => {
  assert.equal(label('a "b" ; <c> | #d'), 'a #quot;b#quot; #59; #lt;c#gt; #124; #35;d');
  const components = componentDiagram(sidePath.design);
  assert.match(components, /c_classifier\["Classifier worker \[proposed\]"\]:::proposed/);
  assert.doesNotMatch(components, /\bend\b/);
  const sequence = sequenceDiagram(adapter.design.flows[0], adapter.design);
  assert.match(sequence, /^sequenceDiagram\n {2}participant p_caller as Completion service/);
  assert.match(sequence, /#gt;/);
});
