import { createHash } from 'node:crypto';
import { z } from 'zod';

const text = z.string().trim().min(1).max(12000);
const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/);
const texts = z.array(text).max(100);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

const field = z.strictObject({
  name: identifier, type: text, required: z.boolean(), description: text,
  storage: z.enum(['stored', 'derived']), mutability: text, constraints: texts,
});
const models = z.array(z.strictObject({
  name: identifier, description: text, fields: z.array(field).min(1).max(100),
})).min(1).max(40);
const relationships = z.array(z.strictObject({
  from: identifier, to: identifier,
  cardinality: z.enum(['one-to-one', 'one-to-many', 'one-to-zero-or-many', 'many-to-many']),
  description: text,
})).max(100);
const questions = z.array(z.strictObject({
  id: identifier, prompt: text, options: texts.optional(), recommended: text.optional(),
})).max(40);

export const proposalSchemaV1 = z.strictObject({
  schemaVersion: z.literal(1), title: text, summary: text, models, relationships,
  lifecycle: texts, invariants: texts, migration: texts, assumptions: texts, questions,
});

const change = z.enum(['existing', 'proposed', 'changed', 'removed']);
export const diagramKinds = ['c4-context', 'c4-container', 'flowchart', 'sequence', 'data-flow'];

const modelScope = z.strictObject({
  models, relationships, lifecycle: texts, invariants: texts, migration: texts,
});
const designScope = z.strictObject({
  problem: text,
  currentBehavior: texts.min(1),
  scope: z.strictObject({ included: texts.min(1), excluded: texts }),
  constraints: texts,
  components: z.array(z.strictObject({
    id: identifier, name: text, status: change, responsibility: text, owner: text.optional(), interfaces: texts,
  })).min(1).max(40),
  interactions: z.array(z.strictObject({
    from: identifier, to: identifier, status: change, description: text,
  })).max(100),
  flows: z.array(z.strictObject({
    id: identifier, title: text, status: change,
    steps: z.array(z.strictObject({ from: identifier, to: identifier, action: text, status: change })).min(1).max(60),
    failureHandling: texts,
  })).max(20),
  alternatives: z.array(z.strictObject({
    id: identifier, title: text, summary: text, pros: texts, cons: texts,
  })).min(2).max(12),
  recommendation: z.strictObject({ alternative: identifier, rationale: text }),
  consequences: texts,
  behaviorChanges: texts,
  behaviorPreserved: texts.min(1),
  impacts: z.strictObject({
    data: texts, compatibility: texts, migration: texts, rollout: texts, validation: texts.min(1),
  }),
  risks: texts,
  diagrams: z.array(z.strictObject({
    id: identifier, title: text, kind: z.enum(diagramKinds), view: z.enum(['existing', 'proposed', 'comparison']),
    source: z.string().trim().min(1).max(20000), description: text,
  })).max(12),
});

export const proposalSchemaV2 = z.strictObject({
  schemaVersion: z.literal(2), title: text, summary: text,
  revision: z.strictObject({ number: z.int().min(1).max(1000), supersedes: sha256.optional(), changes: texts }),
  scopes: z.array(z.enum(['model', 'design'])).min(1).max(2),
  model: modelScope.optional(), design: designScope.optional(),
  assumptions: texts, questions,
});

function unique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) { throw new Error(`Duplicate ${label}: ${value}`); }
    seen.add(value);
  }
  return seen;
}

function validateModel(scope) {
  const names = unique(scope.models.map(model => model.name), 'model');
  for (const model of scope.models) { unique(model.fields.map(entry => `${model.name}.${entry.name}`), 'field'); }
  for (const relationship of scope.relationships) {
    if (!names.has(relationship.from) || !names.has(relationship.to)) {
      throw new Error('Relationship references an unknown model.');
    }
  }
}

const diagramKeywords = {
  'c4-context': ['flowchart', 'graph'], 'c4-container': ['flowchart', 'graph'], flowchart: ['flowchart', 'graph'],
  'data-flow': ['flowchart', 'graph'], sequence: ['sequenceDiagram'],
};

function validateDiagram(diagram) {
  if (/%%\s*\{/.test(diagram.source)) { throw new Error(`Diagram ${diagram.id}: Mermaid directives are not allowed.`); }
  const lines = diagram.source.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('%%'));
  if (!diagramKeywords[diagram.kind].includes(lines[0]?.split(/\s+/)[0])) {
    throw new Error(`Diagram ${diagram.id}: ${diagram.kind} must start with ${diagramKeywords[diagram.kind].join(' or ')}.`);
  }
  if (lines.some(line => /^click\s/i.test(line) || /\bhref\b|javascript:/i.test(line))) {
    throw new Error(`Diagram ${diagram.id}: interactive links are not allowed.`);
  }
}

function validateDesign(design) {
  const components = unique(design.components.map(component => component.id), 'component');
  const known = id => {
    if (!components.has(id)) { throw new Error(`Unknown component: ${id}`); }
  };
  for (const interaction of design.interactions) { known(interaction.from); known(interaction.to); }
  unique(design.flows.map(flow => flow.id), 'flow');
  for (const flow of design.flows) { for (const step of flow.steps) { known(step.from); known(step.to); } }
  const alternatives = unique(design.alternatives.map(alternative => alternative.id), 'alternative');
  if (!alternatives.has(design.recommendation.alternative)) {
    throw new Error('Recommendation must reference an alternative.');
  }
  unique(design.diagrams.map(diagram => diagram.id), 'diagram');
  design.diagrams.forEach(validateDiagram);
}

function validateQuestions(entries) {
  unique(entries.map(question => question.id), 'question');
  for (const question of entries) {
    if (question.recommended && question.options?.length && !question.options.includes(question.recommended)) {
      throw new Error('Question recommendation must match an option.');
    }
  }
}

export function parseProposal(input, versions = [1, 2]) {
  const version = input?.schemaVersion;
  if (!versions.includes(version)) {
    throw new Error(`Unsupported schemaVersion ${JSON.stringify(version)}; this tool accepts ${versions.join(' or ')}.`);
  }
  if (version === 1) {
    const proposal = proposalSchemaV1.parse(input);
    validateModel(proposal);
    validateQuestions(proposal.questions);
    return proposal;
  }
  const proposal = proposalSchemaV2.parse(input);
  unique(proposal.scopes, 'scope');
  for (const scope of ['model', 'design']) {
    if (proposal.scopes.includes(scope) !== Boolean(proposal[scope])) {
      throw new Error(`The ${scope} section must be present exactly when scopes include "${scope}".`);
    }
  }
  if (proposal.model) { validateModel(proposal.model); }
  if (proposal.design) { validateDesign(proposal.design); }
  const { number, supersedes, changes } = proposal.revision;
  if (number > 1 && (!supersedes || !changes.length)) {
    throw new Error('Revisions after 1 must name the superseded proposal hash and list what changed.');
  }
  if (number === 1 && supersedes) { throw new Error('Revision 1 cannot supersede another revision.'); }
  validateQuestions(proposal.questions);
  return proposal;
}

export function proposalScopes(proposal) {
  return proposal.schemaVersion === 1 ? ['model'] : proposal.scopes;
}

function canonical(value) {
  if (Array.isArray(value)) { return value.map(canonical); }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function proposalHash(proposal) {
  return createHash('sha256').update(JSON.stringify(canonical(proposal))).digest('hex');
}

const submissionSchema = z.strictObject({
  action: z.enum(['approve', 'requestChanges', 'defer']),
  feedback: z.string().trim().max(20000),
  answers: z.record(z.string(), z.string().trim().max(12000)),
});

function outcome(proposal, hash, status, extra) {
  const base = {
    status, proposalHash: hash, decidedAt: new Date().toISOString(), ...extra,
    destructiveOperationsAuthorized: false,
  };
  if (proposal.schemaVersion === 1) { return base; }
  const approved = status === 'approved';
  return {
    resultVersion: 2, ...base, title: proposal.title, revision: proposal.revision.number, scopes: proposal.scopes,
    modelApproved: approved && proposal.scopes.includes('model'),
    designApproved: approved && proposal.scopes.includes('design'),
  };
}

export function createDecision(proposal, displayedHash, input) {
  if (proposalHash(proposal) !== displayedHash) {
    throw new Error('Proposal changed. Reopen it and review the current revision.');
  }
  const submission = submissionSchema.parse(input);
  for (const [questionId, answer] of Object.entries(submission.answers)) {
    const question = proposal.questions.find(entry => entry.id === questionId);
    if (!question) { throw new Error('Answer references an unknown question.'); }
    if (question.options?.length && answer && !question.options.includes(answer)) {
      throw new Error('Answer must match a question option.');
    }
  }
  if (submission.action === 'approve' && proposal.questions.length) {
    throw new Error('Resolve unresolved questions in a revised proposal before approval.');
  }
  if (submission.action === 'approve' && submission.feedback) {
    throw new Error('Submit feedback as requested changes before approving a revised proposal.');
  }
  if (submission.action === 'requestChanges' && !submission.feedback &&
      !Object.values(submission.answers).some(Boolean)) {
    throw new Error('Provide feedback or question answers before requesting changes.');
  }
  const statuses = { approve: 'approved', requestChanges: 'changes_requested', defer: 'deferred' };
  return outcome(proposal, displayedHash, statuses[submission.action],
    { feedback: submission.feedback, answers: submission.answers });
}

export function cancelledDecision(proposal, displayedHash, reason) {
  return outcome(proposal, displayedHash, 'cancelled', { reason, feedback: '', answers: {} });
}

export function recordName(proposal, decision) {
  const stamp = decision.decidedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const slug = proposal.title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60).replace(/^-+|-+$/g, '') || 'proposal';
  const revision = proposal.schemaVersion === 2 ? `-r${proposal.revision.number}` : '';
  return `${stamp}-${slug}${revision}-${decision.status.replaceAll('_', '-')}`;
}
