function makeNetwork({ graph, documents, byPath, children, readingPath, findings, warnings, statusNames, onSelect, onReference }) {
  const { cytoscape, hierarchy, tree } = DocGraphLibraries;
  const container = document.querySelector('#network');
  const navigation = document.querySelector('#graph-navigation');
  const rail = document.querySelector('.report-rail');
  const stackedPanel = window.matchMedia('(max-width: 850px)');
  const trail = document.querySelector('#graph-trail');
  const pageCount = document.querySelector('#graph-page-count');
  const previous = document.querySelector('#graph-prev');
  const next = document.querySelector('#graph-next');
  const crossButton = document.querySelector('#graph-cross');
  const crossTool = document.querySelector('#graph-cross-tool');
  const layoutTool = document.querySelector('#graph-layout-tool');
  const legend = document.querySelector('#map-legend');
  const hint = document.querySelector('#map-hint');
  const layoutButtons = [...document.querySelectorAll('[data-layout]')];
  const compact = window.matchMedia('(max-width: 640px)');
  const palette = ['#70cfb3', '#85b9ed', '#dfb683', '#b9a6e5', '#97c894', '#78c4db', '#de9aa9'];
  const entries = new Set(graph.entries);
  const firstScope = graph.entries.length === 1 ? graph.entries[0] : null;
  const issueNodes = new Set(findings.flatMap(item => item.evidence.flatMap(record => [record.path, record.target].filter(Boolean))));
  const weights = new Map();
  const colors = new Map();
  let scope = firstScope;
  let page = 0;
  let layout = 'network';
  let showCross = false;
  let inspection = null;
  let selection = null;
  let viewport;
  let activeView = 'tree';
  let viewQuery = '';
  let alternate = null;

  const reachable = documents.filter(doc => doc.depth !== null).sort((a, b) => a.depth - b.depth);
  const pairs = new Map();
  for (const edge of graph.edges) {
    if (edge.traversable) pairs.set(JSON.stringify([edge.source, edge.target]), edge);
  }
  let branchIndex = 0;
  for (const entry of graph.entries) {
    for (const branch of children.get(entry) || []) colors.set(branch, palette[branchIndex++ % palette.length]);
  }
  for (const doc of reachable) {
    if (doc.depth > 1) colors.set(doc.path, colors.get(doc.parent));
  }
  for (const doc of reachable.toReversed()) {
    weights.set(doc.path, 1 + (children.get(doc.path) || []).reduce((sum, child) => sum + weights.get(child), 0));
  }
  const referenceViews = makeReferenceViews({ graph, documents, byPath, pairs, warnings, statusNames, makeNode, makeEdge });

  const cy = cytoscape({
    container,
    layout: { name: 'preset' },
    autoungrabify: true,
    autounselectify: true,
    boxSelectionEnabled: false,
    minZoom: .05,
    maxZoom: 3.4,
    style: [
      { selector: 'node', style: {
        'width': 'data(size)', 'height': 'data(size)', 'background-color': 'data(color)',
        'label': 'data(label)', 'font-family': 'Helvetica Neue, PingFang SC, sans-serif',
        'font-size': 15, 'line-height': 1.28, 'text-wrap': 'wrap', 'text-max-width': 190,
        'text-valign': 'center', 'text-halign': 'right', 'text-margin-x': 11, 'color': '#e0edef',
        'text-background-color': '#141e24', 'text-background-opacity': .94, 'text-background-padding': 3,
        'text-background-shape': 'roundrectangle', 'text-events': 'yes', 'min-zoomed-font-size': 5.5, 'z-index': 2
      } },
      { selector: 'node.left', style: { 'text-halign': 'left', 'text-margin-x': -11 } },
      { selector: 'node.center', style: {
        'text-halign': 'center', 'text-valign': 'top', 'text-margin-x': 0, 'text-margin-y': -12, 'font-size': 17,
        'font-weight': 700, 'background-color': '#e9f3ed', 'border-width': 3, 'border-color': '#62ab9c', 'z-index': 5
      } },
      { selector: 'node.has-children', style: { 'border-width': 2.5, 'border-color': '#527c7c' } },
      { selector: 'node.has-finding, node.evidence', style: { 'border-width': 3, 'border-color': '#e6b978' } },
      { selector: 'node.graph-group', style: { 'shape': 'roundrectangle', 'border-width': 2, 'border-color': '#87b2b6' } },
      { selector: 'node.reference-target', style: { 'shape': 'diamond' } },
      { selector: 'node.selected', style: { 'border-width': 4, 'border-color': '#f6dfad', 'z-index': 6 } },
      { selector: 'edge', style: {
        'curve-style': 'bezier', 'width': 1.3, 'line-color': 'data(color)', 'target-arrow-color': 'data(color)',
        'target-arrow-shape': 'triangle', 'arrow-scale': .65, 'opacity': .64, 'z-index': 1
      } },
      { selector: 'edge.cross, edge.directory-reference', style: {
        'line-color': '#b0bfcd', 'target-arrow-color': '#b0bfcd', 'width': 'data(width)', 'opacity': .7,
        'label': 'data(count)', 'font-size': 11, 'color': '#dce6ea', 'text-background-color': '#141e24',
        'text-background-opacity': 1, 'text-background-padding': 3
      } },
      { selector: 'edge.cross', style: { 'line-style': 'dashed' } },
      { selector: 'edge.grouping', style: {
        'line-color': '#71939e', 'line-style': 'dashed', 'target-arrow-shape': 'none', 'opacity': .72
      } },
      { selector: 'edge.reference-warning', style: {
        'line-color': '#e8b178', 'target-arrow-color': '#e8b178', 'width': 2.2, 'opacity': .92
      } },
      { selector: 'edge.evidence', style: { 'line-color': '#e6b978', 'target-arrow-color': '#e6b978', 'width': 2.6, 'opacity': .96 } }
    ]
  });

  function title(path) {
    return entries.has(path) ? path : byPath.get(path).title;
  }

  function branchLimit() {
    return compact.matches ? 6 : 14;
  }

  function makeNode(path, center = false, evidence = false) {
    const childrenCount = (children.get(path) || []).length;
    const count = !center && !inspection && childrenCount ? `\n${weights.get(path)} 篇 ›` : '';
    return {
      data: { id: path, label: title(path) + count, color: colors.get(path) || '#a8bec3',
              size: center ? 33 : childrenCount ? 17 : 11 },
      classes: [center ? 'center' : '', childrenCount ? 'has-children' : '', issueNodes.has(path) ? 'has-finding' : '',
                evidence ? 'evidence' : '', selection === path ? 'selected' : ''].join(' ')
    };
  }

  function makeEdge(source, target, style, count = 0) {
    return { data: {
      id: `${style}:${JSON.stringify([source, target])}`, source, target, color: colors.get(target) || '#81aaa8',
      count: count || '', width: Math.min(3.4, 1.1 + Math.log2(count + 1) * .32)
    }, classes: style };
  }

  function branchRelations(branches) {
    const owners = new Map();
    for (const branch of branches) {
      const stack = [branch];
      while (stack.length) {
        const path = stack.pop();
        owners.set(path, branch);
        for (const child of children.get(path) || []) stack.push(child);
      }
    }
    return groupedReferences(pairs, owners);
  }

  function makeBrowseModel() {
    const limit = branchLimit();
    const all = scope ? children.get(scope) || [] : graph.entries;
    const members = all.slice(page * limit, (page + 1) * limit);
    const relations = layout === 'network' && showCross ? branchRelations(members) : [];
    const crossLimit = compact.matches ? 4 : 8;
    const crossEdges = relations.slice(0, crossLimit);
    const edges = scope ? members.map(path => makeEdge(scope, path, 'path')) : [];
    edges.push(...crossEdges.map(({ source, target, count }) => makeEdge(source, target, 'cross', count)));
    return {
      nodes: [...(scope ? [makeNode(scope, true)] : []), ...members.map(path => makeNode(path, entries.has(path)))],
      edges, members, all: all.length, limit, cross: { shown: crossEdges.length, total: relations.length }
    };
  }

  function makeEvidenceModel() {
    const limit = inspection.trace ? (compact.matches ? 2 : 4) : branchLimit();
    const members = inspection.paths.slice(page * limit, (page + 1) * limit);
    const emphasized = new Set(members);
    const paths = new Set(members);
    if (inspection.trace) {
      const routes = members.map(readingPath);
      const longest = Math.max(0, ...routes.map(route => route.length));
      for (let offset = 2; offset <= longest; offset += 1) {
        for (const route of routes) {
          if (paths.size >= branchLimit() + 1) break;
          const step = route.at(-offset);
          if (step) paths.add(step);
        }
      }
    }
    const refs = new Map();
    for (const path of paths) {
      const parent = byPath.get(path).parent;
      if (paths.has(parent)) refs.set(JSON.stringify([parent, path]), makeEdge(parent, path, 'path'));
    }
    let linked = 0;
    for (const [source, target] of inspection.links) {
      if (linked === branchLimit() || !paths.has(source) || !paths.has(target)) continue;
      const key = JSON.stringify([source, target]);
      if (!pairs.has(key) || refs.get(key)?.classes === 'evidence') continue;
      refs.set(key, makeEdge(source, target, 'evidence'));
      linked += 1;
    }
    return {
      nodes: [...paths].map(path => makeNode(path, entries.has(path), emphasized.has(path))),
      edges: [...refs.values()], members, all: inspection.paths.length, limit
    };
  }

  function pathPositions(model) {
    if (alternate) {
      positionBranches(model.members, model.center);
      return;
    }
    if (inspection) {
      const paths = new Set(model.nodes.map(node => node.data.id));
      const roots = [...paths].filter(path => !paths.has(byPath.get(path).parent));
      const forest = hierarchy({ paths: roots }, node => {
        const childrenInGraph = node.paths || (children.get(node.path) || []).filter(path => paths.has(path));
        return childrenInGraph.map(path => ({ path }));
      });
      tree().nodeSize([82, compact.matches ? 183 : 231])(forest);
      for (const node of forest.descendants().slice(1)) {
        cy.getElementById(node.data.path).position({ x: (node.depth - 1) * (compact.matches ? 183 : 231), y: node.x });
      }
      return;
    }
    if (!scope) {
      cy.layout({ name: 'grid', animate: false, fit: false, cols: compact.matches ? 1 : 2,
                  boundingBox: { x1: -220, y1: -210, w: 440, h: 420 } }).run();
      return;
    }
    positionBranches(model.members, scope);
  }

  function positionBranches(members, center) {
    const split = Math.ceil(members.length / 2);
    for (const [part, side] of [[members.slice(0, split), 1], [members.slice(split), -1]]) {
      for (const [index, path] of part.entries()) {
        const y = (index - (part.length - 1) / 2) * 66;
        const bend = layout === 'network' ? Math.abs(y) * .31 : 0;
        const distance = compact.matches ? 160 : 244;
        const node = cy.getElementById(path);
        node.position({ x: (distance - bend) * side, y });
        node.toggleClass('left', side < 0);
      }
    }
    cy.getElementById(center).position({ x: 0, y: 0 });
  }

  function graphArea() {
    const canvas = container.getBoundingClientRect();
    const controls = navigation.getBoundingClientRect();
    const panel = rail.getBoundingClientRect();
    const horizontalPad = stackedPanel.matches ? 23 : 46;
    const left = horizontalPad;
    const right = (stackedPanel.matches ? canvas.width : panel.left - canvas.left) - horizontalPad;
    const bottom = (stackedPanel.matches ? panel.top - canvas.top : canvas.height) - (stackedPanel.matches ? 17 : 55);
    const top = Math.max(16, Math.min(controls.bottom - canvas.top + 25, bottom - 110));
    return { left, top, right, bottom };
  }

  function fit() {
    if (!cy.nodes().length || !container.clientWidth) return;
    cy.resize();
    const bounds = cy.nodes().boundingBox({ includeLabels: true, useCache: false });
    const { left, top, right, bottom } = graphArea();
    const horizontal = (right - left) / Math.max(bounds.w, 1);
    const vertical = (bottom - top) / Math.max(bounds.h, 1);
    const zoom = Math.max(cy.minZoom(), Math.min(horizontal, vertical, 1.28));
    cy.viewport({ zoom, pan: { x: (left + right - zoom * (bounds.x1 + bounds.x2)) / 2,
                               y: (top + bottom - zoom * (bounds.y1 + bounds.y2)) / 2 } });
  }

  function addTrailButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'plain-button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    trail.append(button);
  }

  function updateControls(model) {
    layoutTool.hidden = Boolean(alternate);
    trail.replaceChildren();
    if (alternate) {
      updateReferenceControls(model);
      return;
    }
    addTrailButton('入口总览', () => browse(firstScope));
    const path = !inspection && scope ? readingPath(scope).filter(step => step !== firstScope) : [];
    path.forEach((step, index) => {
      const separator = document.createElement('span');
      separator.textContent = '›';
      trail.append(separator);
      if (index === path.length - 1) addTrailText(title(step));
      else addTrailButton(title(step), () => browse(step));
    });
    if (inspection) addTrailText(`› ${inspection.label}`);
    else if (scope === firstScope && firstScope) addTrailText(`› ${firstScope}`);

    setPageControls(model, inspection ? '个相关文档' : scope ? '个直接分支' : '个入口');
    crossTool.hidden = Boolean(inspection) || layout !== 'network' || model.members.length < 2;
    crossButton.setAttribute('aria-pressed', String(showCross));

    if (inspection) {
      legend.textContent = '金色显示当前证据 · 只展开这一组相关文档';
      hint.textContent = '点节点查看原文 · 返回入口总览可继续浏览';
    } else if (!scope && !graph.entries.length) {
      legend.textContent = '扫描未指定入口。可搜索文档，或使用 --entry 指定入口。';
      hint.textContent = '';
    } else {
      legend.textContent = layout === 'network' && showCross
        ? `跨分支连线 ${model.cross.shown} / ${model.cross.total}，数字为去重引用数`
        : '分支标题下的数字为该分支覆盖的文档数';
      hint.textContent = '点击分支查看下一级 · 缩放不会展开额外节点';
    }
  }

  function setPageControls(model, unit) {
    const start = model.all ? page * model.limit + 1 : 0;
    const end = model.all ? start + model.members.length - 1 : 0;
    pageCount.textContent = `${start === end ? end : `${start}–${end}`} / ${model.all} ${unit}`;
    previous.hidden = next.hidden = model.all <= model.limit;
    previous.disabled = page === 0;
    next.disabled = (page + 1) * model.limit >= model.all;
  }

  function updateReferenceControls(model) {
    const path = [];
    for (let current = alternate; current; current = current.parent) path.unshift(current);
    path.forEach((item, index) => {
      if (index) {
        const separator = document.createElement('span');
        separator.textContent = '›';
        trail.append(separator);
      }
      if (item === alternate) addTrailText(item.title);
      else addTrailButton(item.title, () => openReferenceScope(item));
    });
    const unit = alternate.kind === 'directory' ? '个节点' : alternate.kind === 'source' ? '条引用' : '组';
    setPageControls(model, unit);
    crossTool.hidden = true;
    if (!model.all) {
      legend.textContent = '没有匹配的内容';
      hint.textContent = '';
    } else if (activeView === 'unreachable') {
      legend.textContent = '虚线表示目录归组 · 实线表示文档引用';
      hint.textContent = model.moreReferences ? `本页还省略 ${model.moreReferences} 组引用连线` : '点击目录展开 · 点击文档查看引用';
    } else {
      legend.textContent = alternate.kind === 'source' ? '箭头从源文档指向待核对的目标' : '虚线表示按引用状态或来源归组';
      hint.textContent = alternate.kind === 'source' ? '点击目标或连线查看证据' : '点击分组查看下一级';
    }
  }

  function addTrailText(value) {
    const text = document.createElement('strong');
    text.textContent = value;
    trail.append(text);
  }

  function render() {
    viewport = alternate ? referenceViews.model(alternate, page, branchLimit())
      : inspection ? makeEvidenceModel() : makeBrowseModel();
    cy.batch(() => {
      cy.elements().remove();
      cy.add([...viewport.nodes, ...viewport.edges]);
    });
    if (!alternate && inspection && !inspection.trace && viewport.edges.length) {
      cy.layout({ name: 'fcose', quality: 'default', animate: false, fit: false,
                  packComponents: false, nodeRepulsion: 8000, idealEdgeLength: 148 }).run();
    } else {
      cy.batch(() => pathPositions(viewport));
    }
    updateControls(viewport);
    fit();
  }

  function browse(path) {
    scope = path;
    inspection = null;
    page = 0;
    render();
  }

  function openReferenceScope(record) {
    alternate = record;
    page = 0;
    render();
  }

  function accentNode(id) {
    cy.nodes('.selected').removeClass('selected');
    cy.getElementById(id).addClass('selected');
  }

  function activate(path) {
    if (alternate) {
      const record = viewport.records.get(path);
      if (!record) return;
      if (record !== alternate && record.children.size) openReferenceScope(record);
      else if (record.edge) {
        accentNode(path);
        onReference(record.edge);
      } else if (record.path) {
        accentNode(path);
        onSelect(record.path);
      }
      return;
    }
    selection = path;
    if (!inspection && path !== scope && (children.get(path) || []).length) {
      browse(path);
    } else {
      accentNode(path);
    }
    onSelect(path);
  }

  function zoom(factor) {
    const { left, top, right, bottom } = graphArea();
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: (left + right) / 2, y: (top + bottom) / 2 } });
  }
  cy.on('tap', 'node', event => activate(event.target.id()));
  cy.on('tap', 'edge.reference-warning', event => activate(event.target.data('target')));
  cy.on('mouseover mouseout', 'node, edge.reference-warning', event => { container.style.cursor = event.type === 'mouseover' ? 'pointer' : ''; });
  container.addEventListener('keydown', event => {
    const moves = { ArrowLeft: [42, 0], ArrowRight: [-42, 0], ArrowUp: [0, 42], ArrowDown: [0, -42] };
    if (moves[event.key]) {
      const [x, y] = moves[event.key];
      cy.panBy({ x, y });
    } else if (event.key === '+' || event.key === '=') zoom(1.23);
    else if (event.key === '-') zoom(1 / 1.23);
    else if (event.key === '0') fit();
    else if (event.key === 'Escape') {
      if (alternate) openReferenceScope(alternate.parent || alternate);
      else browse(firstScope);
    } else if (event.key === 'Enter' && (alternate || scope || viewport.members.length)) {
      activate(alternate ? viewport.members[0] || alternate.id : scope || viewport.members[0]);
    }
    else return;
    event.preventDefault();
  });
  for (const button of layoutButtons) button.addEventListener('click', () => {
    layout = button.dataset.layout;
    for (const item of layoutButtons) item.setAttribute('aria-pressed', String(item.dataset.layout === layout));
    render();
  });
  previous.addEventListener('click', () => { page -= 1; render(); });
  next.addEventListener('click', () => { page += 1; render(); });
  crossButton.addEventListener('click', () => { showCross = !showCross; render(); });
  document.querySelector('#zoom-in').addEventListener('click', () => zoom(1.23));
  document.querySelector('#zoom-out').addEventListener('click', () => zoom(1 / 1.23));
  document.querySelector('#fit').addEventListener('click', fit);
  compact.addEventListener('change', () => { page = 0; render(); });
  let lastArea = '';
  const resize = new ResizeObserver(() => {
    const area = JSON.stringify(graphArea());
    if (lastArea === area) return;
    lastArea = area;
    fit();
  });
  for (const panel of [container, navigation, rail]) resize.observe(panel);
  render();

  return {
    setView(mode, terms = []) {
      const query = terms.join(' ');
      if (mode === activeView && query === viewQuery) return;
      activeView = mode;
      viewQuery = query;
      alternate = mode === 'tree' ? null : referenceViews.root(mode, terms);
      page = 0;
      render();
    },
    focus(paths, links = [], { label = '证据路径', trace = true } = {}) {
      inspection = { paths: [...new Set(paths)].filter(path => byPath.has(path)), links, label, trace };
      page = 0;
      render();
    },
    reveal: browse
  };
}
