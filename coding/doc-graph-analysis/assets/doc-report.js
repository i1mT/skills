'use strict';
const graph = JSON.parse(document.querySelector('#graph-data').textContent);
const review = JSON.parse(document.querySelector('#review-data').textContent);
const health = JSON.parse(document.querySelector('#health-data').textContent);
const documents = Object.values(graph.documents);
const byPath = new Map(documents.map(doc => [doc.path, doc]));
const bySource = new Map();
const byTarget = new Map();
const children = new Map();
const treeTargets = new Set();
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const results = document.querySelector('#results');
const search = document.querySelector('#search');
const inspector = document.querySelector('#inspector');
const referenceDetail = document.querySelector('#reference-detail');
const diagnostics = document.querySelector('#diagnostics');
const healthPanel = document.querySelector('#health-panel');
const railButtons = [...document.querySelectorAll('[data-rail]')];
const number = new Intl.NumberFormat('zh-CN');
const warnings = new Set(['missing-file', 'missing-anchor', 'ambiguous', 'unverified-anchor', 'unverified-path', 'unreadable']);
const statusNames = {
  'missing-file': '找不到目标', 'missing-anchor': '找不到小节', ambiguous: '有多个候选',
  'unverified-anchor': '小节需确认', 'unverified-path': '文中路径需确认', 'out-of-scope': '范围外', unreadable: '无法读取'
};
const kindNames = { markdown: 'Markdown 链接', path: '文中路径', import: '@ 导入', wiki: 'Wiki 链接', html: 'HTML 链接' };
let selection = null;
let mode = 'tree';
let pageSize = 60;

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function collect(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

for (const edge of graph.edges) {
  collect(bySource, edge.source, edge);
  if (edge.target && byPath.has(edge.target) && edge.target !== edge.source) collect(byTarget, edge.target, edge);
  if (edge.tree && !treeTargets.has(edge.target)) {
    collect(children, edge.source, edge.target);
    treeTargets.add(edge.target);
  }
}

function annotations(doc) {
  const tags = [];
  if (doc.scoped_entry) tags.push(element('span', 'tag', '目录入口'));
  const count = (bySource.get(doc.path) || []).filter(edge => warnings.has(edge.status)).length;
  if (count) tags.push(element('span', 'tag warn', `${count} 条待核对`));
  if (doc.cycle_group) tags.push(element('span', 'tag', '有循环引用'));
  return tags;
}

function fileButton(doc, fullPath, onClick) {
  const button = element('button', 'file');
  const segments = doc.path.split('/');
  const basename = segments.at(-1);
  const display = doc.scoped_entry ? segments.slice(-2).join('/') : basename;
  button.type = 'button';
  button.title = doc.path;
  button.setAttribute('aria-current', String(selection === doc.path));
  button.append(element('span', 'file-name', fullPath ? doc.path : display));
  if (doc.title !== basename) button.append(element('span', 'file-note', doc.title));
  button.append(...annotations(doc));
  button.addEventListener('click', onClick);
  return button;
}

function readingPath(path) {
  const route = [];
  for (let current = path; current; current = byPath.get(current).parent) route.push(current);
  return route.reverse();
}

function openMap() {
  search.value = '';
  changeMode('tree');
}

function navigate(path) {
  openMap();
  selectDoc(path, true);
}

function edgeList(label, edges, outgoing, open) {
  const details = element('details');
  details.open = open && edges.length > 0;
  details.append(element('summary', '', `${label}（${number.format(edges.length)}）`));
  if (!edges.length) return details;
  const list = element('ul', 'edge-list');
  for (const edge of edges) {
    const item = element('li');
    const path = outgoing ? edge.target : edge.source;
    const display = edge.label || edge.raw;
    const mark = [kindNames[edge.kind]];
    if (edge.status !== 'ok') mark.push(statusNames[edge.status]);
    if (edge.via_directory) mark.push('经目录入口');
    if (edge.traversable) mark.push(edge.tree ? '树上路径' : '其他引用');
    if (edge.cycle_group) mark.push(`循环 ${edge.cycle_group}`);
    item.append(element('small', warnings.has(edge.status) ? 'edge-meta warn' : 'edge-meta', mark.join(' · ')));
    if (byPath.has(path) && selection !== path) {
      const go = element('button', 'plain-button edge-title', display);
      go.type = 'button';
      go.addEventListener('click', () => navigate(path));
      item.append(go);
    } else {
      item.append(element('span', 'edge-title', display));
    }
    item.append(element('span', 'edge-evidence', `${edge.source}:${edge.line} → ${edge.target || edge.raw}${edge.target && edge.fragment ? '#' + edge.fragment : ''}`));
    for (const candidate of edge.candidates || []) {
      const go = element('button', 'plain-button edge-evidence', candidate);
      go.type = 'button';
      go.addEventListener('click', () => navigate(candidate));
      item.append(go);
    }
    list.append(item);
  }
  details.append(list);
  return details;
}

function selectDoc(path, fit = false) {
  selection = path;
  if (fit && results.hidden) network.focus([path], [], { label: '文档路径' });
  showRail('inspector');
  document.querySelector('#empty-inspector').hidden = true;
  referenceDetail.hidden = true;
  document.querySelector('#doc-detail').hidden = false;
  const expand = document.querySelector('#expand-doc');
  expand.hidden = !(children.get(path) || []).length;
  const locate = document.querySelector('#locate-doc');
  locate.hidden = results.hidden;
  for (const button of results.querySelectorAll('.file')) button.setAttribute('aria-current', String(button.title === path));
  const doc = byPath.get(path);
  document.querySelector('#doc-title').textContent = doc.title;
  document.querySelector('#doc-path').textContent = path;
  document.querySelector('#open-doc').href = './' + doc.url;
  const meta = [`${number.format(doc.characters)} 字符`, `${number.format(doc.lines)} 行`];
  if (doc.depth !== null) meta.push(`第 ${doc.depth} 层`);
  if (doc.depth !== null && doc.explicit_depth === null) meta.push('需沿文中路径查找');
  if (doc.scoped_entry) meta.push('目录入口');
  document.querySelector('#doc-meta').textContent = meta.join(' · ');
  const breadcrumb = document.querySelector('#reading-path');
  breadcrumb.replaceChildren();
  if (doc.depth === null) {
    breadcrumb.textContent = graph.entries.length ? '当前入口的显式引用未连到此文档。' : '当前扫描未指定入口。';
  } else {
    const route = readingPath(path);
    const routeChars = route.reduce((total, step) => total + byPath.get(step).characters, 0);
    breadcrumb.append(element('span', '', `${route.length} 页 · ${number.format(routeChars)} 字符`));
    for (const step of route.slice(0, -1)) {
      const go = element('button', 'plain-button', step);
      go.type = 'button';
      go.addEventListener('click', () => navigate(step));
      breadcrumb.append(go, element('span', '', '→'));
    }
    if (route.length > 1) breadcrumb.append(element('span', '', doc.title));
  }
  const outgoing = bySource.get(path) || [];
  const issues = outgoing.filter(edge => warnings.has(edge.status));
  const references = document.querySelector('#references');
  references.replaceChildren(
    edgeList('待核对的引用', issues, true, true),
    edgeList('引用到的文档与目标', outgoing.filter(edge => !warnings.has(edge.status)), true, !issues.length),
    edgeList('引用此文档的位置', byTarget.get(path) || [], false, false)
  );
}


function selectReference(edge) {
  selection = edge.source;
  showRail('inspector');
  document.querySelector('#empty-inspector').hidden = true;
  document.querySelector('#doc-detail').hidden = true;
  referenceDetail.hidden = false;
  inspector.scrollTop = 0;

  const header = element('div', 'doc-header');
  const title = element('h2', 'reference-title', statusNames[edge.status]);
  const source = sourceLink(edge.source, `${edge.source}:${edge.line}`, 'edge-evidence');
  header.append(title, source);
  const body = element('div', 'doc-body');
  const destination = edge.target ? edge.target + (edge.fragment ? `#${edge.fragment}` : '') : edge.raw;
  body.append(element('p', 'edge-meta warn', kindNames[edge.kind]));
  if (edge.label && edge.label !== destination) body.append(element('p', 'edge-title', edge.label));
  body.append(element('p', 'edge-evidence', destination));
  if (byPath.has(edge.target)) body.append(sourceLink(edge.target, '打开目标文档 ↗'));
  for (const candidate of edge.candidates || []) {
    body.append(sourceLink(candidate, candidate, 'edge-evidence'));
  }
  referenceDetail.replaceChildren(header, body);
}

function updateView() {
  const terms = search.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  network.setView(mode, mode === 'tree' ? [] : terms);
  results.hidden = mode !== 'tree' || !terms.length;
  if (results.hidden) return;
  const matching = documents.filter(doc => terms.every(term => `${doc.path} ${doc.title}`.toLocaleLowerCase().includes(term)));
  const list = element('div', 'results');
  for (const doc of matching.slice(0, pageSize)) {
    list.append(fileButton(doc, true, () => navigate(doc.path)));
  }
  results.replaceChildren(element('p', 'notice', matching.length ? `${number.format(matching.length)} 篇文档` : '没有匹配的文档。'), list);
  if (matching.length > pageSize) {
    const more = element('button', 'more', '显示更多');
    more.type = 'button';
    more.addEventListener('click', () => { pageSize += 60; updateView(); });
    results.append(more);
  }
}

function changeMode(next) {
  if (next !== mode) search.value = '';
  mode = next;
  const placeholders = { tree: '搜索路径或标题', unreachable: '搜索未连入的文档', issues: '搜索来源或引用目标' };
  search.placeholder = placeholders[mode];
  search.setAttribute('aria-label', placeholders[mode]);
  pageSize = 60;
  for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  updateView();
}

function overview() {
  document.title = `${graph.repository} · 文档图谱`;
  document.querySelector('#repository').textContent = graph.repository;
  const { documents, reachable, reachable_by_links } = graph.summary;
  document.querySelector('#entry-summary').textContent = graph.entries.length
    ? `${number.format(documents)} 篇 · ${number.format(reachable)} 从入口可达 · ${number.format(reachable_by_links)} 显式可达`
    : `${number.format(documents)} 篇 · 未指定入口`;
}

function showRail(name) {
  for (const panel of [diagnostics, healthPanel, inspector]) panel.hidden = panel.id !== name;
  for (const button of railButtons) button.setAttribute('aria-pressed', String(button.dataset.rail === name));
}

function highlightLocations(locations, label = '证据路径') {
  openMap();
  const paths = [...new Set(locations.flatMap(location => [location.path, location.target].filter(Boolean)))];
  const links = locations.filter(location => location.target).map(location => [location.path, location.target]);
  network.focus(paths, links, { label });
}

function action(label, handler, style = 'plain-button') {
  const button = element('button', style, label);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

function outputLinks(items) {
  const links = element('div', 'report-links');
  for (const [path, label] of items) {
    const link = element('a', '', label);
    link.href = './' + path;
    link.target = '_blank';
    link.rel = 'noopener';
    links.append(link);
  }
  return links;
}

function sourceLink(path, label, className = '') {
  const link = element('a', className, label);
  link.href = './' + byPath.get(path).url;
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

function evidenceLinks(locations) {
  const list = element('ul', 'issue-evidence');
  for (const location of locations) {
    const row = element('li');
    const label = location.line ? `${location.path}:${location.line}` : location.path;
    const focus = action(label, () => highlightLocations([location]), 'plain-button evidence-link');
    const source = sourceLink(location.path, '原文 ↗');
    source.setAttribute('aria-label', `打开源文档 ${location.path}`);
    row.append(focus, source);
    list.append(row);
  }
  return list;
}

function openFinding(finding) {
  const type = health.issue_types[finding.type];
  highlightLocations(finding.evidence, finding.subject);
  showRail('diagnostics');
  const body = element('div', 'issue-detail');
  const back = action('‹ 全部问题', () => {
    renderDiagnostics();
    diagnostics.querySelector(`[data-finding="${CSS.escape(finding.id)}"]`)?.focus();
  }, 'plain-button issue-back');
  body.append(back, element('h2', '', type.title), element('p', 'issue-subject', finding.subject), element('p', '', finding.impact),
              element('h3', '', '怎么改'), element('p', '', finding.fix.summary || finding.fix.steps[0]),
              element('h3', '', '验收'), element('p', '', finding.fix.acceptance || finding.fix.verify[0]),
              element('h3', '', '证据'), evidenceLinks(finding.evidence));
  diagnostics.replaceChildren(body, outputLinks([['fix-plan.md', '完整修复步骤 ↗']]));
  diagnostics.scrollTop = 0;
  back.focus({ preventScroll: true });
}

function renderDiagnostics() {
  const intro = element('div', 'diagnostic-intro');
  if (!review) {
    intro.append(element('h2', '', '待发布诊断'));
    diagnostics.replaceChildren(intro);
    return;
  }
  intro.append(element('h2', '', `${review.findings.length} 项已确认问题`));
  const list = review.findings.map(finding => {
    const labels = { high: '优先', medium: '改进', low: '稍后' };
    const card = action('', () => openFinding(finding), 'finding');
    card.dataset.finding = finding.id;
    card.append(element('span', `priority ${finding.priority}`, labels[finding.priority]),
                element('span', 'finding-title', health.issue_types[finding.type].title),
                element('span', 'finding-subject', finding.subject));
    return card;
  });
  diagnostics.replaceChildren(intro, ...list, outputLinks([['findings.md', '诊断报告 ↗'], ['fix-plan.md', '修复计划 ↗']]));
}

function ruleRow(label, value) {
  const paragraph = element('p');
  paragraph.append(element('strong', '', `${label}　`), document.createTextNode(value));
  return paragraph;
}

function renderHealth() {
  const intro = element('div', 'diagnostic-intro');
  intro.append(element('h2', '', '健康标准'), element('p', '', '用真实任务判断文档是否好找、好读、能落到具体说明。'));
  healthPanel.append(intro);
  for (const check of health.checks) {
    const section = element('details', 'health-check');
    section.dataset.criterion = check.id;
    section.name = 'health-criteria';
    const summary = element('summary');
    const text = element('span');
    text.append(element('span', 'health-name', check.title), element('span', 'health-metrics', check.metrics.join(' · ')));
    summary.append(text, element('span', `health-state ${check.state}`, health.labels[check.state]));
    const body = element('div', 'health-body');
    body.append(ruleRow('达标条件', check.goal));
    if (check.note) body.append(ruleRow('本次结果', check.note));
    body.append(ruleRow('如何检测', check.detect), ruleRow('何时需要改', check.confirm), ruleRow('改进方向', check.improve),
                ruleRow('预设问题', check.issue_types.map(id => health.issue_types[id].title).join('、')));
    for (const id of check.findings) {
      const finding = review.findings.find(item => item.id === id);
      body.append(action(finding.subject + ' ›', () => openFinding(finding)));
    }
    if (check.id === 'convergence') {
      graph.cycles.forEach((group, index) => {
        body.append(action(`循环组 ${index + 1}（${group.length} 篇）`, () => {
          openMap();
          const links = graph.edges.filter(edge => edge.cycle_group === index + 1).map(edge => [edge.source, edge.target]);
          network.focus(group, links, { label: `循环组 ${index + 1}`, trace: false });
        }));
      });
    }
    section.append(summary, body);
    healthPanel.append(section);
  }
  healthPanel.append(outputLinks([['doc-graph.json', '扫描数据 ↗'], ...(review ? [['findings.md', '任务走读 ↗']] : [])]));
}

const network = makeNetwork({
  graph, documents, byPath, children, readingPath, findings: review?.findings || [], warnings, statusNames,
  onSelect: path => selectDoc(path), onReference: selectReference
});
overview();
renderDiagnostics();
renderHealth();
for (const button of modeButtons) button.addEventListener('click', () => changeMode(button.dataset.mode));
for (const button of railButtons) button.addEventListener('click', () => {
  if (button.dataset.rail === 'diagnostics') renderDiagnostics();
  showRail(button.dataset.rail);
});
search.addEventListener('input', () => { pageSize = 60; updateView(); });
document.querySelector('#expand-doc').addEventListener('click', () => {
  if (!selection) return;
  openMap();
  network.reveal(selection);
});
document.querySelector('#locate-doc').addEventListener('click', () => { if (selection) navigate(selection); });
