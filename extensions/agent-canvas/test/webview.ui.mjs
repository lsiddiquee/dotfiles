import { test, expect } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import { proposalHash } from '../src/proposal.mjs';

const readExample = async name => JSON.parse(await readFile(new URL(`../examples/${name}`, import.meta.url), 'utf8'));
const proposal = await readExample('library.proposal.json');
const sidePath = await readExample('pipeline-side-path.proposal.json');
const adapter = await readExample('provider-adapter.proposal.json');
const combined = await readExample('combined.proposal.json');

async function open(page, input = proposal, extra = {}) {
  await page.addInitScript(() => {
    window.reviewMessages = [];
    window.acquireVsCodeApi = () => ({ postMessage: message => window.reviewMessages.push(message) });
  });
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.reviewMessages.some(message => message.type === 'ready'))).toBe(true);
  await page.evaluate(data => window.postMessage(data, '*'), {
    type: 'proposal', proposal: input, hash: proposalHash(input), source: 'design/review.proposal.json',
    example: false, previous: null, decisionDirectory: '.local/reviews', ...extra,
  });
  await expect(page.getByRole('heading', { name: input.title, exact: true })).toBeVisible();
}

const lastMessage = page => page.evaluate(() => window.reviewMessages.at(-1));

test('questions start unanswered, block approval, and submit feedback to the host', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: 'Approve Proposal' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Submit Answers' })).toBeDisabled();
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Yes', exact: false }).first().check();
  await page.getByLabel('Feedback', { exact: true }).fill('Retain completed loans with append-only corrections.');
  await page.getByRole('button', { name: 'Submit Answers' }).click();
  const message = await lastMessage(page);
  expect(message.submission.action).toBe('requestChanges');
  expect(message.submission.answers.emptyBook).toBe('Yes');
  expect(message.hash).toBe(proposalHash(proposal));
});

test('resolved proposal allows explicit approval; feedback and stale revisions disable it', async ({ page }) => {
  await open(page, { ...proposal, questions: [] });
  const approve = page.getByRole('button', { name: 'Approve Proposal' });
  await expect(approve).toBeEnabled();
  await page.getByLabel('Feedback', { exact: true }).fill('Change borrower requirement.');
  await expect(approve).toBeDisabled();
  await page.getByLabel('Feedback', { exact: true }).fill('');
  await approve.click();
  expect((await lastMessage(page)).submission).toEqual({ action: 'approve', feedback: '', answers: {} });
  await page.evaluate(() => window.postMessage({ type: 'error', message: 'Save failed' }, '*'));
  await expect(page.getByRole('alert')).toHaveText('Save failed');
  await expect(approve).toBeEnabled();
  await page.evaluate(() => window.postMessage({ type: 'stale' }, '*'));
  await expect(approve).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Defer', exact: true })).toBeEnabled();
});

test('schemaVersion 1 models and diagram render in the desktop editor', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1100 });
  await open(page);
  await expect(page.getByText('Model Review', { exact: true })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await mkdir('test-results/screenshots', { recursive: true });
  await page.screenshot({ path: 'test-results/screenshots/models.png', fullPage: true });
  await page.getByRole('button', { name: 'Relationships', exact: true }).click();
  const diagram = page.getByRole('img', { name: 'Model relationship diagram' });
  await expect(diagram.locator('svg')).toBeVisible();
  for (const name of ['Book', 'Copy', 'Loan']) {
    await expect(diagram.locator('svg text').filter({ hasText: name }).first()).toBeVisible();
  }
  await page.getByRole('button', { name: 'Rules & Migration', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Migration & Existing Data' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('diagram follows live editor colors without replacing the SVG', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Relationships', exact: true }).click();
  const diagram = page.getByRole('img', { name: 'Model relationship diagram' });
  await expect(diagram.locator('svg text').filter({ hasText: 'Book' }).first()).toBeVisible();
  const svgId = await diagram.locator('svg').getAttribute('id');
  for (const palette of [
    { background: 'rgb(25, 30, 35)', foreground: 'rgb(226, 238, 230)' },
    { background: 'rgb(255, 255, 255)', foreground: 'rgb(15, 55, 90)' },
  ]) {
    await page.evaluate(colors => {
      document.body.style.setProperty('--vscode-editor-background', colors.background);
      document.body.style.setProperty('--vscode-editor-foreground', colors.foreground);
    }, palette);
    await expect.poll(() => diagram.evaluate(element => {
      const style = selector => getComputedStyle(element.querySelector(selector));
      return { background: getComputedStyle(element).backgroundColor, nodeFill: style('.node rect').fill,
        text: style('.node text').fill, line: style('.relationshipLine').stroke };
    })).toEqual({ background: palette.background, nodeFill: palette.background, text: palette.foreground,
      line: palette.foreground });
    await expect(diagram.locator('svg')).toHaveAttribute('id', svgId);
  }
});

test('design review shows narrative, components, flows, alternatives and impacts with text equivalents', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1100 });
  await open(page, sidePath);
  await expect(page.getByText('Design Review', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Models', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Behavior explicitly preserved' })).toBeVisible();
  await expect(page.getByText('Published route remains rule-based.')).toBeVisible();
  await mkdir('test-results/screenshots', { recursive: true });
  await page.screenshot({ path: 'test-results/screenshots/design-overview.png', fullPage: true });

  await page.getByRole('button', { name: 'Components', exact: true }).click();
  const components = page.getByRole('img', { name: 'Component and interaction diagram' });
  await expect(components.locator('svg')).toBeVisible();
  await expect(components.locator('svg text').filter({ hasText: 'Classifier worker [proposed]' }).first()).toBeVisible();
  await expect(page.getByText('Classifier worker (proposed)', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/design-components.png', fullPage: true });

  await page.getByRole('button', { name: 'Flows', exact: true }).click();
  const flow = page.getByRole('img', { name: 'Ingest with side-path classification sequence diagram' });
  await expect(flow.locator('svg')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Errors, retries and recovery' })).toBeVisible();

  await page.getByRole('button', { name: 'Alternatives', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Experimental side path', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'New Route stage in the normal pipeline' })).toBeVisible();
  await expect(page.getByText('Agent recommendation')).toHaveCount(1);

  await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
  const canvas = page.getByRole('img', { name: 'Document text data flow: Existing vs proposed' });
  await expect(canvas.locator('svg')).toBeVisible();
  await expect(page.getByText(sidePath.design.diagrams[0].description, { exact: false })).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/design-canvas.png', fullPage: true });

  await page.getByRole('button', { name: 'Impacts & Risks', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Rollout' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('diagram expansion is available across design sections and preserves review state', async ({ page }) => {
  await open(page, sidePath);
  await page.getByLabel('Feedback', { exact: true }).fill('Keep the existing flow.');

  for (const [tabName, diagramName] of [
    ['Components', 'Component and interaction diagram'],
    ['Flows', 'Ingest with side-path classification sequence diagram'],
    ['Diagrams', 'Document text data flow: Existing vs proposed'],
  ]) {
    await page.getByRole('button', { name: tabName, exact: true }).click();
    const diagram = page.getByRole('img', { name: diagramName, exact: true });
    await expect(diagram).toBeVisible();
    await page.getByRole('button', { name: `Expand ${diagramName}`, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `Expanded: ${diagramName}`, exact: true });
    await expect(dialog).toBeVisible();
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(dialog.getByText('125%', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close expanded diagram', exact: true }).click();
    await expect(dialog).not.toBeVisible();
  }

  await expect(page.getByLabel('Feedback', { exact: true })).toHaveValue('Keep the existing flow.');
});

test('an unrenderable diagram falls back to its text description and source', async ({ page }) => {
  const broken = structuredClone(sidePath);
  broken.design.diagrams[0].source = 'flowchart LR\n  a --> ((( broken';
  await open(page, broken);
  await page.getByRole('button', { name: 'Diagrams', exact: true }).click();
  await expect(page.getByText('Diagram renderer unavailable for this view.', { exact: false }).first()).toBeVisible();
  await expect(page.getByText(broken.design.diagrams[0].description, { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Diagram source').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve Proposal' })).toHaveCount(0);
});

test('combined review shows both scopes and states that approval covers both', async ({ page }) => {
  await open(page, combined);
  await expect(page.getByText('Model & Design Review', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Models', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flows', exact: true })).toBeVisible();
  await expect(page.getByText('recorded as model & design approval', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Model Rules & Migration', exact: true }).click();
  await expect(page.getByText('Additive Reminder table; existing loans have no reminders.', { exact: false })).toBeVisible();
});

test('a revision shows previous feedback, what changed, and warns when it differs from an approved revision', async ({ page }) => {
  await open(page, adapter, { previous: {
    status: 'approved', proposalHash: 'a'.repeat(64), revision: 1, decidedAt: '2026-12-22T09:00:00.000Z',
    feedback: '', answers: {}, record: '20261222T090000Z-provider-adapter-recovery-responsibilities-r1-approved.json',
  } });
  await expect(page.getByRole('heading', { name: 'Since last revision' })).toBeVisible();
  await expect(page.getByText('The earlier approval does not cover it.', { exact: false })).toBeVisible();
  await expect(page.getByText('does not match the latest recorded decision', { exact: false })).toBeVisible();
  await expect(page.getByText(adapter.revision.changes[0])).toBeVisible();
  await expect(page.getByText('Revision 2', { exact: false })).toBeVisible();
});

test('previous feedback is shown when a requested change is revised', async ({ page }) => {
  await open(page, adapter, { previous: {
    status: 'changes_requested', proposalHash: adapter.revision.supersedes, revision: 1,
    decidedAt: '2026-12-22T09:00:00.000Z', feedback: 'Keep per-provider limits.', answers: { limits: 'Per provider' },
    record: '20261222T090000Z-provider-adapter-recovery-responsibilities-r1-changes-requested.json',
  } });
  await expect(page.getByText('Keep per-provider limits.')).toBeVisible();
  await expect(page.getByText('Per provider', { exact: true })).toBeVisible();
  await expect(page.getByText('earlier approval', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Approve Proposal' })).toBeEnabled();
});

test('proposal strings are rendered as text, not executable markup', async ({ page }) => {
  const title = '<img src=x onerror="window.reviewInjected=true">';
  const hostile = structuredClone(sidePath);
  hostile.title = title;
  hostile.design.components[0].name = '<img src=x onerror="window.reviewInjected=true">';
  await open(page, hostile);
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Component and interaction diagram' }).locator('svg')).toBeVisible();
  expect(await page.evaluate(() => window.reviewInjected)).toBeUndefined();
  await expect(page.locator('h1 img, svg img')).toHaveCount(0);
});
