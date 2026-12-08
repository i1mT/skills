function groupedReferences(pairs, owners) {
  const totals = new Map();
  for (const edge of pairs.values()) {
    const source = owners.get(edge.source);
    const target = owners.get(edge.target);
    if (!source || !target || source === target) continue;
    const key = JSON.stringify([source, target]);
    if (!totals.has(key)) totals.set(key, { source, target, count: 0 });
    totals.get(key).count += 1;
  }
  return [...totals.values()].sort((a, b) => b.count - a.count);
}

function makeReferenceViews({ graph, documents, byPath, pairs, warnings, statusNames, makeNode, makeEdge }) {
  const directoryOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
  const basename = path => path.split('/').at(-1);
  const node = (id, title, kind, extra = {}) => ({ id, title, kind, children: new Map(), total: 0, ...extra });
  const statusOrder = new Map([...warnings].map((status, index) => [status, index]));
  function matches(text, terms) {
    const searchable = text.toLocaleLowerCase();
    return terms.every(term => searchable.includes(term));
  }

  function child(parent, key, create) {
    if (!parent.children.has(key)) parent.children.set(key, { ...create(), parent });
    return parent.children.get(key);
  }

  function disconnected(terms) {
    const root = node('@disconnected', graph.entries.length ? '未连到入口' : '未指定入口', 'directory');
    for (const doc of documents) {
      if (doc.depth !== null || !matches(`${doc.path} ${doc.title}`, terms)) continue;
      let group = root;
      root.total += 1;
      for (const name of directoryOf(doc.path).split('/').filter(Boolean)) {
        const id = `${group.id}/${name}`;
        group = child(group, name, () => node(id, name, 'directory'));
        group.total += 1;
      }
      child(group, doc.path, () => node(doc.path, doc.title, 'document', { path: doc.path }));
    }
    return root;
  }

  function flagged(terms) {
    const root = node('@references', '待核对引用', 'reference-group');
    for (const [index, edge] of graph.edges.entries()) {
      if (!warnings.has(edge.status)) continue;
      const status = statusNames[edge.status];
      const doc = byPath.get(edge.source);
      if (!matches(`${edge.source} ${doc.title} ${edge.raw} ${edge.target || ''} ${edge.fragment} ${edge.label} ${status} ${(edge.candidates || []).join(' ')}`, terms)) continue;
      root.total += 1;
      const group = child(root, edge.status, () => node(`@references/${edge.status}`, status, 'reference-group', { status: edge.status }));
      group.total += 1;
      const source = child(group, edge.source, () => node(`${group.id}/${edge.source}`, doc.title, 'source', { path: edge.source }));
      source.total += 1;
      const target = edge.fragment ? `${basename(edge.target || edge.raw.split('#')[0]) || basename(edge.source)}#${edge.fragment}` : edge.raw;
      child(source, index, () => node(`@reference-edge/${index}`, target, 'target', { edge }));
    }
    return root;
  }

  function ordered(view) {
    const records = [...view.children.values()];
    if (view.id === '@references') return records.sort((a, b) => statusOrder.get(a.status) - statusOrder.get(b.status));
    if (view.kind === 'directory') {
      return records.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.title.localeCompare(b.title, 'zh-CN'));
    }
    return records;
  }

  function graphNode(record, center = false) {
    if (record.kind === 'document') return makeNode(record.path);
    const unit = record.kind === 'directory' ? '篇' : '条';
    const count = record.kind === 'target' ? '' : `\n${record.total.toLocaleString('zh-CN')} ${unit}${!center ? ' ›' : ''}`;
    const shared = { id: record.id, label: record.title + count };
    if (record.kind === 'target') {
      const missing = record.edge.status === 'missing-file' || record.edge.status === 'missing-anchor';
      return { data: { ...shared, size: 16, color: missing ? '#e5a092' : '#e8bf81' }, classes: 'reference-target' };
    }
    if (record.kind === 'source') {
      return { ...makeNode(record.path, center), data: { ...shared, size: center ? 31 : 16, color: '#e8bf81' },
               classes: center ? 'center evidence' : 'evidence' };
    }
    return { data: { ...shared, size: center ? 31 : 19, color: record.kind === 'directory' ? '#82bdc5' : '#e8bf81' },
             classes: center ? 'center graph-group' : 'graph-group' };
  }

  function model(view, page, limit) {
    const all = ordered(view);
    const visible = all.slice(page * limit, (page + 1) * limit);
    const members = visible.map(record => record.id);
    const records = new Map([[view.id, view], ...visible.map(record => [record.id, record])]);
    const edges = visible.map(record => makeEdge(view.id, record.id, record.kind === 'target' ? 'reference-warning' : 'grouping'));
    let moreReferences = 0;
    if (view.kind === 'directory') {
      const owners = new Map();
      for (const record of visible) {
        const stack = [record];
        while (stack.length) {
          const item = stack.pop();
          if (item.path) owners.set(item.path, record.id);
          for (const nested of item.children.values()) stack.push(nested);
        }
      }
      const local = groupedReferences(pairs, owners);
      const shown = local.slice(0, Math.floor(limit / 2));
      for (const { source, target, count } of shown) {
        const aggregate = records.get(source).kind === 'directory' || records.get(target).kind === 'directory';
        edges.push(makeEdge(source, target, aggregate ? 'directory-reference' : 'path', aggregate ? count : 0));
      }
      moreReferences = local.length - shown.length;
    }
    return {
      nodes: [graphNode(view, true), ...visible.map(record => graphNode(record))],
      edges, members, all: all.length, limit, center: view.id, records, moreReferences
    };
  }

  return { root: (mode, terms) => mode === 'unreachable' ? disconnected(terms) : flagged(terms), model };
}
