import { useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Boxes, Check, CircleAlert, FileText, GitBranch, GitCompare, History, ListChecks, Maximize2, Minus, Pause, Plus,
  Send, ShieldAlert, Shapes, TableProperties, Workflow, X,
} from 'lucide-react';
import DOMPurify from 'dompurify';
import { componentDescription, componentDiagram, erDiagram, flowDescription, sequenceDiagram } from './diagrams.mjs';
import './webview.css';

const vscode = acquireVsCodeApi();
let diagramSequence = 0;
const statusText = value => value.replaceAll('_', ' ');
const viewText = { existing: 'Existing behavior', proposed: 'Proposed behavior', comparison: 'Existing vs proposed' };

function themeCss() {
  const foreground = 'var(--vscode-editor-foreground, var(--text))';
  const background = 'var(--vscode-editor-background, var(--surface))';
  return `
    .node rect, .node polygon, .node circle, .entityBox, .actor { fill: ${background}; stroke: ${foreground}; }
    .node text, .label, .edgeLabel .label, .edgeLabel .label text, text.actor, .actor tspan,
    .messageText, .nodeLabel, .edgeLabel { fill: ${foreground}; color: ${foreground}; }
    .relationshipLine, .flowchart-link, .edgePath .path, .messageLine0, .messageLine1, .actor-line { stroke: ${foreground}; }
    .marker, #arrowhead path, .arrowheadPath { stroke: ${foreground} !important; fill: ${foreground}; }
    .edgeLabel, .labelBkg, .relationshipLabelBox, .edgeLabel .label rect {
      fill: ${background}; background-color: ${background};
    }
  `;
}

function Mermaid({ source, label, description }) {
  const container = useRef(null);
  const dialog = useRef(null);
  const descriptionId = useId();
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(100);
  useEffect(() => {
    let disposed = false;
    setFailed(false);
    async function render() {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', htmlLabels: false,
          flowchart: { htmlLabels: false, useMaxWidth: false }, er: { useMaxWidth: false },
          sequence: { useMaxWidth: false }, suppressErrorRendering: true, themeCSS: themeCss() });
        const { svg } = await mermaid.render(`canvasDiagram${++diagramSequence}`, source);
        if (!disposed && container.current) {
          container.current.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
        }
      } catch {
        if (!disposed) { setFailed(true); }
      }
    }
    void render();
    return () => { disposed = true; };
  }, [source]);
  function openExpanded() {
    setZoom(100);
    dialog.current?.showModal();
  }
  return <figure className="figure">
    {!failed && <button className="diagram-expand" type="button" aria-label={`Expand ${label}`} title={`Expand ${label}`} onClick={openExpanded}>
      <Maximize2 size={16} />
    </button>}
    {failed ? <div className="diagram failed" role="note">
      <p>Diagram renderer unavailable for this view. The text description below carries the same information.</p>
      <details><summary>Diagram source</summary><pre>{source}</pre></details>
    </div> : <div className="diagram" ref={container} role="img" aria-label={label} aria-describedby={descriptionId}>
      Rendering diagram...
    </div>}
    <figcaption id={descriptionId}><strong>Text description:</strong> {description}</figcaption>
    <dialog ref={dialog} className="diagram-dialog" aria-label={`Expanded: ${label}`}>
      <div className="diagram-dialog-bar">
        <strong>{label}</strong>
        <div className="zoom-controls" role="group" aria-label="Diagram zoom">
          <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 100}
            onClick={() => setZoom(value => Math.max(100, value - 25))}><Minus size={16} /></button>
          <output aria-live="polite">{zoom}%</output>
          <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 400}
            onClick={() => setZoom(value => Math.min(400, value + 25))}><Plus size={16} /></button>
          <button type="button" aria-label="Close expanded diagram" title="Close" onClick={() => dialog.current?.close()}><X size={16} /></button>
        </div>
      </div>
      {failed ? <div className="diagram failed" role="note">
        <p>Diagram renderer unavailable.</p>
        <details><summary>Diagram source</summary><pre>{source}</pre></details>
      </div> : <ExpandedMermaid source={source} label={label} descriptionId={descriptionId} zoom={zoom} />}
    </dialog>
  </figure>;
}

function ExpandedMermaid({ source, label, descriptionId, zoom }) {
  const container = useRef(null);
  useEffect(() => {
    let disposed = false;
    async function render() {
      try {
        const { default: mermaid } = await import('mermaid');
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', htmlLabels: false,
          flowchart: { htmlLabels: false, useMaxWidth: false }, er: { useMaxWidth: false },
          sequence: { useMaxWidth: false }, suppressErrorRendering: true, themeCSS: themeCss() });
        const { svg } = await mermaid.render(`expandedDiagram${++diagramSequence}`, source);
        if (!disposed && container.current) {
          container.current.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
        }
      } catch {
        container.current?.replaceChildren();
      }
    }
    void render();
    return () => { disposed = true; };
  }, [source]);
  return <div className="expanded-diagram-scroll">
    <div className="expanded-diagram" ref={container} role="img" aria-label={`${label}, expanded`} aria-describedby={descriptionId}
      style={{ '--diagram-zoom': zoom / 100 }} />
  </div>;
}

function List({ title, items, level = 2, empty }) {
  if (!items?.length) { return empty ? <section><Heading level={level}>{title}</Heading><p className="muted">{empty}</p></section> : null; }
  return <section><Heading level={level}>{title}</Heading>
    <ul className="rules">{items.map((item, index) => <li key={index}>{item}</li>)}</ul></section>;
}

function Heading({ level, children }) {
  return level === 3 ? <h3>{children}</h3> : <h2>{children}</h2>;
}

function Status({ value }) {
  return <span className={`badge ${value}`}>{value}</span>;
}

function view(proposal) {
  if (proposal.schemaVersion === 1) {
    const { models, relationships, lifecycle, invariants, migration } = proposal;
    return { scopes: ['model'], model: { models, relationships, lifecycle, invariants, migration }, revision: null };
  }
  return proposal;
}

function scopeLabel(scopes) {
  return scopes.map(scope => scope === 'model' ? 'Model' : 'Design').join(' & ');
}

function Since({ previous, proposal, hash, decisionDirectory }) {
  const revision = proposal.schemaVersion === 2 ? proposal.revision : null;
  if (!previous && !(revision?.number > 1)) { return null; }
  const changedAfterApproval = previous?.status === 'approved' && previous.proposalHash !== hash;
  const chainMismatch = revision?.supersedes && previous && previous.proposalHash !== revision.supersedes;
  return <section className="since" aria-labelledby="since-title">
    <h2 id="since-title"><History size={17} /> Since last revision</h2>
    {changedAfterApproval && <p className="notice warning" role="alert"><CircleAlert size={18} />
      This revision differs from the previously approved one. The earlier approval does not cover it.</p>}
    {chainMismatch && <p className="notice warning" role="alert"><CircleAlert size={18} />
      This revision names a superseded hash that does not match the latest recorded decision.</p>}
    {previous ? <>
      <p>Latest recorded decision: <strong>{statusText(previous.status)}</strong>
        {previous.revision ? ` on revision ${previous.revision}` : ''} ({previous.decidedAt}). <span className="muted">{previous.record}</span></p>
      {previous.feedback && <><h3>Your feedback</h3><p className="quote">{previous.feedback}</p></>}
      {Object.keys(previous.answers).length > 0 && <><h3>Your answers</h3>
        <dl className="answers">{Object.entries(previous.answers).filter(([, value]) => value).map(([id, value]) =>
          <div key={id}><dt>{id}</dt><dd>{value}</dd></div>)}</dl></>}
    </> : <p className="muted">No earlier decision record for this proposal was found in {decisionDirectory}.</p>}
    {revision?.changes.length > 0 && <List title="What changed in this revision" level={3} items={revision.changes} />}
  </section>;
}

function Overview({ design }) {
  return <>
    <section><h2>Problem</h2><p>{design.problem}</p></section>
    <List title="Current behavior" items={design.currentBehavior} />
    <section><h2>Scope</h2><div className="columns">
      <div><h3>Included</h3><ul className="rules">{design.scope.included.map((item, index) => <li key={index}>{item}</li>)}</ul></div>
      <div><h3>Excluded</h3>{design.scope.excluded.length ?
        <ul className="rules">{design.scope.excluded.map((item, index) => <li key={index}>{item}</li>)}</ul> :
        <p className="muted">Nothing explicitly excluded.</p>}</div>
    </div></section>
    <List title="Constraints" items={design.constraints} />
    <List title="Intended behavior changes" items={design.behaviorChanges} empty="No intended behavior changes." />
    <List title="Behavior explicitly preserved" items={design.behaviorPreserved} />
  </>;
}

function Components({ design }) {
  const names = Object.fromEntries(design.components.map(component => [component.id, component.name]));
  return <>
    <section><h2>Components and interactions</h2>
      <p className="muted">Solid outline: existing. Dashed: proposed. Thick: changed. Dotted: removed. Labels repeat the status.</p>
      <Mermaid source={componentDiagram(design)} label="Component and interaction diagram"
        description={componentDescription(design)} />
    </section>
    <section><h2>Components</h2><div className="table-scroll"><table>
      <caption className="sr-only">Components</caption>
      <thead><tr><th>Component</th><th>Status</th><th>Responsibility & ownership</th><th>Interfaces</th></tr></thead>
      <tbody>{design.components.map(component => <tr key={component.id}>
        <th scope="row">{component.name}<code className="storage">{component.id}</code></th>
        <td><Status value={component.status} /></td>
        <td><p>{component.responsibility}</p>{component.owner && <p className="muted">Owner: {component.owner}</p>}</td>
        <td>{component.interfaces.length ? <ul>{component.interfaces.map((item, index) => <li key={index}>{item}</li>)}</ul> : <span className="muted">None listed</span>}</td>
      </tr>)}</tbody>
    </table></div></section>
    {design.interactions.length > 0 && <section><h2>Interactions</h2><ol className="relationships">
      {design.interactions.map((interaction, index) => <li key={index}>
        <strong>{names[interaction.from]} to {names[interaction.to]}</strong> <Status value={interaction.status} />
        <p>{interaction.description}</p>
      </li>)}</ol></section>}
  </>;
}

function Flows({ design }) {
  const names = Object.fromEntries(design.components.map(component => [component.id, component.name]));
  if (!design.flows.length) { return <section><h2>Flows</h2><p className="muted">No end-to-end flows described.</p></section>; }
  return design.flows.map(flow => <section key={flow.id}>
    <div className="section-title"><h2>{flow.title}</h2><Status value={flow.status} /></div>
    <Mermaid source={sequenceDiagram(flow, design)} label={`${flow.title} sequence diagram`}
      description={flowDescription(flow, design)} />
    <ol className="steps">{flow.steps.map((step, index) => <li key={index}>
      <strong>{names[step.from]} to {names[step.to]}:</strong> {step.action} <Status value={step.status} />
    </li>)}</ol>
    <List title="Errors, retries and recovery" level={3} items={flow.failureHandling} empty="No failure handling described." />
  </section>);
}

function Alternatives({ design }) {
  return <>
    {design.alternatives.map(alternative => {
      const recommended = design.recommendation.alternative === alternative.id;
      return <section key={alternative.id} className={recommended ? 'alternative recommended' : 'alternative'}>
        <div className="section-title"><h2>{alternative.title}</h2>{recommended && <span className="badge proposed">Agent recommendation</span>}</div>
        <p>{alternative.summary}</p>
        <div className="columns">
          <List title="Advantages" level={3} items={alternative.pros} empty="None listed." />
          <List title="Disadvantages" level={3} items={alternative.cons} empty="None listed." />
        </div>
        {recommended && <p><strong>Rationale:</strong> {design.recommendation.rationale}</p>}
      </section>;
    })}
    <List title="Consequences of the recommendation" items={design.consequences} />
  </>;
}

function Impacts({ design, assumptions }) {
  return <>
    <List title="Data and provenance" items={design.impacts.data} />
    <List title="Compatibility" items={design.impacts.compatibility} />
    <List title="Migration" items={design.impacts.migration} />
    <List title="Rollout" items={design.impacts.rollout} />
    <List title="Validation" items={design.impacts.validation} />
    <List title="Risks" items={design.risks} />
    <List title="Assumptions" items={assumptions} />
  </>;
}

function Canvas({ design }) {
  return design.diagrams.map(diagram => <section key={diagram.id}>
    <div className="section-title"><h2>{diagram.title}</h2><span className="badge">{viewText[diagram.view]} · {diagram.kind}</span></div>
    <Mermaid source={diagram.source} label={`${diagram.title}: ${viewText[diagram.view]}`} description={diagram.description} />
  </section>);
}

function Models({ model }) {
  return model.models.map(entry => <section key={entry.name}>
    <div className="section-title"><h2>{entry.name}</h2><span>{entry.fields.length} fields</span></div>
    <p>{entry.description}</p>
    <div className="table-scroll"><table><caption className="sr-only">{entry.name} fields</caption>
      <thead><tr><th>Field</th><th>Type</th><th>Presence</th><th>Meaning & Constraints</th></tr></thead>
      <tbody>{entry.fields.map(field => <tr key={field.name}>
        <th scope="row"><code>{field.name}</code><span className="storage">{field.storage}</span></th>
        <td>{field.type}</td><td>{field.required ? 'Required' : 'Optional'}</td>
        <td><p>{field.description}</p><p className="muted">{field.mutability}</p>
          {field.constraints.length > 0 && <ul>{field.constraints.map((constraint, index) => <li key={index}>{constraint}</li>)}</ul>}
        </td>
      </tr>)}</tbody>
    </table></div>
  </section>);
}

function Relationships({ model }) {
  return <section><h2>Relationships</h2>
    {model.relationships.length > 0 && <Mermaid source={erDiagram(model)} label="Model relationship diagram"
      description={model.relationships.map(relation =>
        `${relation.from} to ${relation.to}: ${relation.cardinality.replaceAll('-', ' ')}`).join('; ')} />}
    {model.relationships.length === 0 && <p>No relationships proposed.</p>}
    <ol className="relationships">{model.relationships.map((relation, index) => <li key={index}>
      <strong>{relation.from} / {relation.to}</strong><span>{relation.cardinality.replaceAll('-', ' ')}</span>
      <p>{relation.description}</p>
    </li>)}</ol>
  </section>;
}

function App() {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [answers, setAnswers] = useState({});
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    function receive(event) {
      const message = event.data;
      if (message?.type === 'proposal') {
        setData(message); setTab(null); setFeedback(''); setAnswers({}); setStale(false); setSaving(false);
      } else if (message?.type === 'stale') {
        setStale(true);
      } else if (message?.type === 'error') {
        setError(message.message); setSaving(false);
      }
    }
    window.addEventListener('message', receive);
    vscode.postMessage({ type: 'ready' });
    return () => window.removeEventListener('message', receive);
  }, []);
  if (!data) { return <main><p role="status">Loading proposal...</p></main>; }
  const { proposal, hash, source, example, previous, decisionDirectory } = data;
  const content = view(proposal);
  const { design, model } = content;
  const locked = stale || saving;
  const hasQuestions = proposal.questions.length > 0;
  const answeredCount = proposal.questions.filter(question => answers[question.id]?.trim()).length;
  const hasChanges = Boolean(feedback.trim() || Object.values(answers).some(value => value.trim()));
  function submit(action) {
    setSaving(true); setError('');
    vscode.postMessage({ type: 'decision', hash, submission: { action, feedback, answers } });
  }
  const tabs = [
    ...(design ? [['overview', FileText, 'Overview'], ['components', Boxes, 'Components'], ['flows', Workflow, 'Flows'],
      ['alternatives', GitCompare, 'Alternatives'], ['impacts', ShieldAlert, 'Impacts & Risks'],
      ...(design.diagrams.length ? [['canvas', Shapes, 'Diagrams']] : [])] : []),
    ...(model ? [['models', TableProperties, 'Models'], ['relationships', GitBranch, 'Relationships'],
      ['rules', ListChecks, design ? 'Model Rules & Migration' : 'Rules & Migration']] : []),
  ];
  const current = tab ?? tabs[0][0];
  const covered = [
    design && 'the displayed problem, components, flows, chosen alternative and behavior changes',
    model && 'the displayed models, fields, relationships, rules and migration mapping',
  ].filter(Boolean).join(', and ');
  return <main>
    <header className="page-header">
      <div><p className="eyebrow">{example ? 'Practice Review' : `${scopeLabel(content.scopes)} Review`}</p><h1>{proposal.title}</h1>
        <p className="summary">{proposal.summary}</p>
        <p className="source">{source} <span>{content.revision ? `Revision ${content.revision.number} · ` : ''}{hash.slice(0, 12)}</span></p>
      </div>
      <span className="status">{stale ? 'Outdated' : 'Pending review'}</span>
    </header>
    {example && <p className="notice">Example decisions are practice only and do not approve a repository change.</p>}
    {stale && <p className="notice warning" role="alert"><CircleAlert size={18} />Proposal changed. Close this review and reopen the current revision.</p>}
    {error && <p className="notice warning" role="alert">{error}</p>}
    <Since previous={previous} proposal={proposal} hash={hash} decisionDirectory={decisionDirectory} />
    <div className="layout">
      <div className="proposal">
        <nav className="tabs" aria-label="Proposal sections">{tabs.map(([id, Icon, label]) =>
          <button key={id} type="button" aria-pressed={current === id} onClick={() => setTab(id)}><Icon size={17} />{label}</button>)}</nav>
        {current === 'overview' && <Overview design={design} />}
        {current === 'components' && <Components design={design} />}
        {current === 'flows' && <Flows design={design} />}
        {current === 'alternatives' && <Alternatives design={design} />}
        {current === 'impacts' && <Impacts design={design} assumptions={proposal.assumptions} />}
        {current === 'canvas' && <Canvas design={design} />}
        {current === 'models' && <Models model={model} />}
        {current === 'relationships' && <Relationships model={model} />}
        {current === 'rules' && <>
          <List title="Lifecycle" items={model.lifecycle} />
          <List title="Invariants" items={model.invariants} />
          <List title="Migration & Existing Data" items={model.migration} />
          {!design && <List title="Assumptions" items={proposal.assumptions} />}
        </>}
      </div>
      <aside aria-label="Review decision">
        <h2>Review Decision</h2>
        {hasQuestions && <p className="question-summary">{answeredCount} of {proposal.questions.length} answered. Answers must be incorporated into a revised proposal before approval.</p>}
        <fieldset disabled={locked} className="question-fields">
          {proposal.questions.map(question => <fieldset key={question.id} className="question">
            <legend>{question.prompt}</legend>
            {question.options?.length ? question.options.map(option => <label className="option" key={option}>
              <input type="radio" name={question.id} value={option} checked={answers[question.id] === option}
                onChange={() => setAnswers({ ...answers, [question.id]: option })} />
              <span>{option}</span>{question.recommended === option && <small>Recommended</small>}
            </label>) : <textarea aria-label={question.prompt} rows={3} value={answers[question.id] ?? ''}
              onChange={event => setAnswers({ ...answers, [question.id]: event.target.value })} />}
          </fieldset>)}
          <label className="feedback-label" htmlFor="feedback">Feedback</label>
          <textarea id="feedback" rows={5} value={feedback} onChange={event => setFeedback(event.target.value)} />
        </fieldset>
        <p className="scope">Approval covers {covered} for this revision only and is recorded as {scopeLabel(content.scopes).toLowerCase()} approval. It never authorizes deleting, resetting or reseeding existing data.</p>
        <div className="actions">
          {hasQuestions ?
            <button type="button" className="primary" disabled={locked || !hasChanges} onClick={() => submit('requestChanges')}><Send size={17} />Submit Answers</button> :
            <>
              <button type="button" className="primary" disabled={locked || hasChanges} onClick={() => submit('approve')}><Check size={18} />Approve Proposal</button>
              <button type="button" disabled={locked || !hasChanges} onClick={() => submit('requestChanges')}><Send size={17} />Request Changes</button>
            </>}
          <button type="button" disabled={saving} onClick={() => submit('defer')}><Pause size={17} />Defer</button>
        </div>
      </aside>
    </div>
  </main>;
}

createRoot(document.getElementById('root')).render(<App />);
