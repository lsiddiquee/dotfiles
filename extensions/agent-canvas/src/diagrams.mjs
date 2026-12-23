const entities = { '#': '#35;', '"': '#quot;', ';': '#59;', '<': '#lt;', '>': '#gt;', '|': '#124;' };

export function label(value, max = 70) {
  const flat = value.replace(/\s+/g, ' ').trim();
  const short = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  return short.replace(/[#";<>|]/g, character => entities[character]);
}

const marker = status => status === 'existing' ? '' : ` [${status}]`;

export function erDiagram(model) {
  const cardinalities = {
    'one-to-one': '||--||', 'one-to-many': '||--|{', 'one-to-zero-or-many': '||--o{', 'many-to-many': '}o--o{',
  };
  const lines = model.relationships.map((relation, index) =>
    `    ${relation.from} ${cardinalities[relation.cardinality]} ${relation.to} : relation_${index + 1}`);
  return `erDiagram\n    direction LR\n${lines.join('\n')}`;
}

export function componentDiagram(design) {
  const lines = ['flowchart LR'];
  for (const component of design.components) {
    lines.push(`  c_${component.id}["${label(component.name, 50)}${marker(component.status)}"]:::${component.status}`);
  }
  for (const interaction of design.interactions) {
    lines.push(`  c_${interaction.from} -- "${label(interaction.description, 50)}${marker(interaction.status)}" --> c_${interaction.to}`);
  }
  lines.push('  classDef existing stroke-width:1px', '  classDef proposed stroke-width:2px,stroke-dasharray:6 4',
    '  classDef changed stroke-width:3px', '  classDef removed stroke-width:1px,stroke-dasharray:2 3');
  return lines.join('\n');
}

export function componentDescription(design) {
  const names = Object.fromEntries(design.components.map(component => [component.id, component.name]));
  const parts = design.components.map(component => `${component.name} (${component.status})`);
  const links = design.interactions.map(interaction =>
    `${names[interaction.from]} to ${names[interaction.to]}: ${interaction.description} (${interaction.status})`);
  return `Components: ${parts.join('; ')}.${links.length ? ` Interactions: ${links.join('; ')}.` : ''}`;
}

export function sequenceDiagram(flow, design) {
  const names = Object.fromEntries(design.components.map(component => [component.id, component.name]));
  const participants = [...new Set(flow.steps.flatMap(step => [step.from, step.to]))];
  return ['sequenceDiagram',
    ...participants.map(id => `  participant p_${id} as ${label(names[id], 40)}`),
    ...flow.steps.map(step => `  p_${step.from}->>p_${step.to}: ${label(step.action, 90)}${marker(step.status)}`),
  ].join('\n');
}

export function flowDescription(flow, design) {
  const names = Object.fromEntries(design.components.map(component => [component.id, component.name]));
  return flow.steps.map((step, index) =>
    `${index + 1}. ${names[step.from]} to ${names[step.to]}: ${step.action} (${step.status})`).join(' ');
}
