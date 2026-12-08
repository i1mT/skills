#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = ["markdown-it-py==4.2.0"]
# ///

import argparse
from collections import Counter, defaultdict, deque
from fnmatch import fnmatchcase
from functools import wraps
from html.parser import HTMLParser
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import subprocess
import unicodedata
from urllib.parse import quote, unquote, urlsplit

from markdown_it import MarkdownIt
from markdown_it.rules_inline import link
from markdown_it.rules_inline.backticks import backtick
from markdown_it.rules_inline.html_inline import html_inline

from health import measure_health
from publish_review import render_html

DOC_TYPES = {".md", ".markdown", ".mdx"}
AGENT_NAMES = ("agents.md", "agent.md", "claude.md")
INDEX_NAMES = (*AGENT_NAMES, "readme.md", "readme.markdown", "readme.mdx", "index.md", "index.mdx")
WALK_SKIP = {".git", "node_modules", ".venv", "vendor", "__pycache__"}
WIKI = re.compile(r"\[\[([^\[\]\n]+)\]\]")
IMPORT = re.compile(r"@([^\s`<>]+?\.(?:md|markdown|mdx)(?:#[^\s`<>]+)?)(?=\s|$)", re.I)
PLAIN_PATH = re.compile(
    r"(?<![\w./:@~%{}-])((?:/|\./|(?:\.\./)+)?(?:[\w.%+-]+/)+[\w.%+-]+\.(?:markdown|mdx|md))"
    r"(?![\w./%+-])", re.I
)


def located(rule, token_type):
    @wraps(rule)
    def parse(state, silent):
        start, size = state.pos, len(state.tokens)
        inside_link = bool(state.linkLevel)
        matched = rule(state, silent)
        if matched and not silent:
            for token in state.tokens[size:]:
                if token.type == token_type:
                    token.meta.update(offset=start, end=state.pos, inside_link=inside_link)
                    break
        return matched
    return parse


def extra_reference(state, silent):
    start = state.pos
    if state.src[start] == "[" and state.linkLevel == 0:
        match, kind = WIKI.match(state.src, start, state.posMax), "wiki"
    elif state.src[start] == "@" and state.linkLevel == 0:
        line_start = state.src.rfind("\n", 0, start) + 1
        if state.src[line_start:start].strip():
            return False
        match, kind = IMPORT.match(state.src, start, state.posMax), "import"
    else:
        return False
    if match is None:
        return False
    if not silent:
        token = state.push("doc_reference", "", 0)
        token.content = match[1]
        token.meta.update(offset=start, kind=kind)
    state.pos = match.end()
    return True


def markdown_parser():
    parser = MarkdownIt("commonmark", {"store_labels": True})
    parser.inline.ruler.at("link", located(link, "link_open"))
    parser.inline.ruler.at("backticks", located(backtick, "code_inline"))
    parser.inline.ruler.at("html_inline", located(html_inline, "html_inline"))
    parser.inline.add_terminator_char("@")
    parser.inline.ruler.before("link", "doc_reference", extra_reference)
    return parser


class HtmlReferences(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.anchors = set()
        self.links = []
        self.hidden = None

    def handle_starttag(self, tag, attrs):
        if self.hidden:
            return
        if tag in {"pre", "code", "script", "style", "template"}:
            self.hidden = tag
            return
        values = dict(attrs)
        if values.get("id"):
            self.anchors.add(values["id"])
        if tag == "a":
            if values.get("name"):
                self.anchors.add(values["name"])
            if values.get("href"):
                self.links.append((self.getpos()[0] - 1, values["href"], values.get("title", "")))

    def handle_endtag(self, tag):
        if self.hidden == tag:
            self.hidden = None


def inline_text(tokens):
    return "".join(
        child.content if child.type not in {"softbreak", "hardbreak"} else " "
        for child in tokens
        if child.type in {"text", "code_inline", "image", "softbreak", "hardbreak", "doc_reference"}
    ).strip()


def github_slug(text):
    return "".join(
        "-" if char == " " else char for char in text.lower()
        if char in {"_", "-", " "} or unicodedata.category(char)[0] in "LMN"
    )


def is_path_reference(text):
    path = text.partition("#")[0]
    if any(char in path for char in "\n\r*?{}<>|`") or ":" in path or "..." in path or "…" in path:
        return False
    if path.startswith("//"):
        return False
    return PurePosixPath(path).suffix.lower() in DOC_TYPES or path.endswith("/")


def parse_document(parser, text, relative):
    tokens = parser.parse(text)
    refs, headings = [], []
    anchors, slug_history = set(), set()
    title = ""

    def add(line, kind, target, label):
        refs.append(dict(source=relative, line=line, kind=kind, raw=target, label=label))

    def add_html(content, line):
        html = HtmlReferences()
        html.feed(content)
        html.close()
        anchors.update(html.anchors)
        for offset, target, label in html.links:
            add(line + offset, "html", target, label)

    for index, token in enumerate(tokens):
        if token.type == "html_block":
            add_html(token.content, token.map[0] + 1)
        if token.type != "inline":
            continue
        first_line = token.map[0] + 1
        children = token.children or []
        previous = tokens[index - 1]
        if previous.type == "heading_open":
            label = inline_text(children)
            base = github_slug(label)
            if base:
                slug, suffix = base, 0
                while slug in slug_history:
                    suffix += 1
                    slug = f"{base}-{suffix}"
                slug_history.add(slug)
                anchors.add(slug)
                headings.append(dict(line=first_line, text=label, anchor=slug, level=int(previous.tag[1])))
            if previous.tag == "h1" and not title:
                title = label

        # An inline block shares one source map. Location metadata gives exact
        # lines for Markdown links and backticks within multiline paragraphs.
        html_hidden = None
        within_link, cursor = False, 0
        for child_index, child in enumerate(children):
            line = first_line + token.content.count("\n", 0, child.meta.get("offset", 0))
            cursor = max(cursor, child.meta.get("end", 0))
            if child.type == "html_inline":
                marker = re.match(r"<(/?)(pre|code|script|style|template)\b", child.content, re.I)
                if marker:
                    tag = marker[2].lower()
                    if marker[1] and tag == html_hidden:
                        html_hidden = None
                    elif not marker[1] and not html_hidden and not child.content.endswith("/>"):
                        html_hidden = tag
                elif not html_hidden:
                    add_html(child.content, line)
                continue
            if html_hidden:
                continue
            if child.type == "link_open":
                within_link = True
                end = next((i for i in range(child_index + 1, len(children)) if children[i].type == "link_close"), child_index + 1)
                add(line, "markdown", child.attrGet("href") or "", inline_text(children[child_index + 1:end]))
            elif child.type == "link_close":
                within_link = False
            elif child.type == "text" and not within_link:
                for match in PLAIN_PATH.finditer(child.content):
                    target = match[1]
                    offset = token.content.find(target, cursor)
                    if offset >= 0:
                        cursor = offset + len(target)
                        add(first_line + token.content.count("\n", 0, offset), "path", target, target)
            elif child.type == "doc_reference":
                target, _, label = child.content.partition("|")
                add(line, child.meta["kind"], target, label)
            elif child.type == "code_inline" and not child.meta.get("inside_link") and is_path_reference(child.content):
                add(line, "path", child.content, child.content)
    document = dict(path=relative, title=title or PurePosixPath(relative).name,
                    characters=len(text), lines=len(text.splitlines()), headings=headings,
                    scoped_entry="/" in relative and PurePosixPath(relative).name.lower() in AGENT_NAMES)
    return document, anchors, refs


def discover(root, excluded):
    mode = "git"
    try:
        process = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."],
                                 cwd=root, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    except FileNotFoundError:
        process = None
    if process is not None and process.returncode == 0:
        paths = (os.fsdecode(raw) for raw in process.stdout.split(b"\0") if raw)
    else:
        mode = "filesystem"
        walked = []
        for directory, dirs, files in os.walk(root):
            dirs[:] = [name for name in dirs if name not in WALK_SKIP]
            walked.extend((Path(directory) / name).relative_to(root).as_posix() for name in files)
        paths = walked
    names = sorted({path for path in paths if PurePosixPath(path).suffix.lower() in DOC_TYPES})
    selected = [path for path in names if not any(fnmatchcase(path, pattern) for pattern in excluded)]
    return mode, selected


def normalized(base, value):
    path = posixpath.normpath(posixpath.join(base, value.lstrip("/")))
    if path == ".." or path.startswith("../"):
        return None
    return path


class Resolver:
    def __init__(self, root, documents, anchors, unreadable):
        self.root, self.documents, self.anchors, self.unreadable = root, documents, anchors, unreadable
        self.wiki_names = defaultdict(list)
        self.indexes = defaultdict(dict)
        for path in documents:
            self.wiki_names[PurePosixPath(path).stem.casefold()].append(path)
            self.indexes[posixpath.dirname(path) or "."][posixpath.basename(path).lower()] = path

    def wiki_matches(self, directory, raw):
        if raw.startswith("/") or raw.startswith(("./", "../")):
            bases = ["." if raw.startswith("/") else directory]
        elif "/" in raw:
            bases = [directory, "."]
        else:
            name = PurePosixPath(raw)
            if name.suffix.lower() in DOC_TYPES:
                return [path for path in self.wiki_names[name.stem.casefold()]
                        if PurePosixPath(path).name.casefold() == raw.casefold()]
            return self.wiki_names[raw.casefold()]
        paths = [normalized(base, raw) for base in bases]
        matches = []
        for path in dict.fromkeys(p for p in paths if p is not None):
            if PurePosixPath(path).suffix.lower() in DOC_TYPES:
                matches.extend([path] if path in self.documents else [])
            else:
                matches.extend(path + suffix for suffix in sorted(DOC_TYPES) if path + suffix in self.documents)
        return list(dict.fromkeys(matches))

    def resolve(self, ref):
        try:
            url = urlsplit(ref["raw"])
        except ValueError:
            return None
        if not ref["raw"] or url.scheme or url.netloc or ref["raw"].startswith("//"):
            return None
        raw, fragment = unquote(url.path), unquote(url.fragment)
        source, kind = ref["source"], ref["kind"]
        directory = posixpath.dirname(source) or "."
        base = "." if raw.startswith("/") else directory
        path = normalized(base, raw) if raw else source
        if path is None or raw.startswith("~/") or (kind == "import" and raw.startswith("/")):
            return self.result(ref, path, fragment, "out-of-scope")
        candidates = self.wiki_matches(directory, raw) if kind == "wiki" and raw else []
        if len(candidates) > 1:
            return self.result(ref, None, fragment, "ambiguous", candidates=candidates)
        if candidates:
            path = candidates[0]
        if kind == "path" and path not in self.documents and path not in self.indexes and not raw.startswith(("/", "./", "../")):
            if raw in self.documents or raw.rstrip("/") in self.indexes:
                path = raw.rstrip("/")
        if path in self.indexes and (self.root / path).is_dir():
            indexes = self.indexes[path]
            index = next((indexes[name] for name in INDEX_NAMES if name in indexes), None)
            if index:
                return self.doc_ref(ref, index, fragment, via_directory=path)
        if path in self.documents:
            return self.doc_ref(ref, path, fragment)
        is_doc = PurePosixPath(path).suffix.lower() in DOC_TYPES
        if path in self.unreadable:
            return self.result(ref, path, fragment, "unreadable")
        try:
            file = self.root / path
            local = file.resolve().is_relative_to(self.root)
            exists = local and file.exists()
        except (OSError, RuntimeError, ValueError):
            return self.result(ref, path, fragment, "unreadable")
        if not local or (is_doc and exists):
            return self.result(ref, path, fragment, "out-of-scope")
        if kind == "path":
            if not is_doc:
                return None
            return self.result(ref, path, fragment, "unverified-path")
        if exists and not is_doc:
            return None
        return self.result(ref, path, fragment, "missing-file")

    @staticmethod
    def result(ref, target, fragment, status, **extra):
        return dict(ref, target=target, fragment=fragment, status=status, **extra)

    def doc_ref(self, ref, target, fragment, **extra):
        status = "ok"
        anchors = self.anchors[target]
        if ref["kind"] == "wiki" and fragment and fragment not in anchors:
            slug = github_slug(fragment.strip())
            if slug in anchors:
                fragment = slug
        if fragment and fragment not in anchors:
            status = "unverified-anchor" if target.lower().endswith(".mdx") or fragment.startswith(":~:text=") else "missing-anchor"
        return self.result(ref, target, fragment, status, **extra)


def read_documents(root, paths):
    parser = markdown_parser()
    documents, anchors, unreadable, refs = {}, {}, {}, []
    for path in paths:
        file = root / path
        # A deleted tracked path is not part of the current worktree.
        if not file.exists() and not file.is_symlink():
            continue
        try:
            if not file.resolve().is_relative_to(root):
                unreadable[path] = "link outside the scan root"
                continue
            text = file.read_text(encoding="utf-8-sig")
        except (OSError, RuntimeError, UnicodeError) as error:
            unreadable[path] = str(error)
            continue
        document, anchors[path], found = parse_document(parser, text, path)
        documents[path] = document
        refs.extend(found)
    resolver = Resolver(root, documents, anchors, unreadable)
    edges = [edge for ref in refs if (edge := resolver.resolve(ref)) is not None]
    return documents, unreadable, edges


def select_entries(documents, requested):
    if requested:
        entries = [None if path.startswith("/") else normalized(".", path) for path in requested]
        if any(entry not in documents for entry in entries):
            raise ValueError("--entry must point to a readable Markdown file relative to the scan root")
        return list(dict.fromkeys(entries))
    root_docs = {path.lower(): path for path in documents if "/" not in path}
    agent = [root_docs[name] for name in AGENT_NAMES if name in root_docs]
    return agent or [root_docs[name] for name in INDEX_NAMES[3:] if name.startswith("readme.") and name in root_docs][:1]


def walk(outgoing, entries):
    parents = dict.fromkeys(entries)
    depths = dict.fromkeys(entries, 0)
    roots = {entry: entry for entry in entries}
    queue = deque(entries)
    while queue:
        parent = queue.popleft()
        for child in outgoing[parent]:
            if child in depths:
                continue
            parents[child] = parent
            depths[child] = depths[parent] + 1
            roots[child] = roots[parent]
            queue.append(child)
    return parents, depths, roots


def cycle_groups(outgoing, incoming):
    # Iterative Kosaraju traversal so deep documentation does not hit Python's recursion limit.
    visited, finished = set(), []
    for start in outgoing:
        if start in visited:
            continue
        visited.add(start)
        stack = [(start, iter(outgoing[start]))]
        while stack:
            node, children = stack[-1]
            child = next(children, None)
            if child is None:
                finished.append(node)
                stack.pop()
            elif child not in visited:
                visited.add(child)
                stack.append((child, iter(outgoing[child])))
    visited.clear()
    groups = []
    for start in reversed(finished):
        if start in visited:
            continue
        visited.add(start)
        stack, group = [start], []
        while stack:
            node = stack.pop()
            group.append(node)
            for parent in incoming[node]:
                if parent not in visited:
                    visited.add(parent)
                    stack.append(parent)
        if len(group) > 1:
            groups.append(sorted(group))
    return sorted(groups, key=lambda group: (-len(group), group[0]))


def reachable_imports(edges, entries):
    import_edges = defaultdict(set)
    for edge in edges:
        if edge["kind"] == "import" and edge["traversable"]:
            import_edges[edge["source"]].add(edge["target"])
    result = {}
    for entry in entries:
        parents, _, _ = walk(import_edges, [entry])
        result[entry] = sorted(path for path in parents if path != entry)
    return result


def make_graph(root, output, mode, excluded, documents, unreadable, entries, edges):
    outgoing = {path: {} for path in documents}
    incoming = {path: {} for path in documents}
    explicit = {path: {} for path in documents}
    for edge in edges:
        src, dst = edge["source"], edge["target"]
        edge["traversable"] = edge["status"] in {"ok", "missing-anchor", "unverified-anchor"} and dst in documents and src != dst
        if edge["traversable"]:
            outgoing[src][dst] = None
            incoming[dst][src] = None
            if edge["kind"] != "path":
                explicit[src][dst] = None
    parents, depths, roots = walk(outgoing, entries)
    _, explicit_depths, _ = walk(explicit, entries)
    groups = cycle_groups(outgoing, incoming)
    cycle_ids = {path: index for index, group in enumerate(groups, 1) for path in group}
    for edge in edges:
        src, dst = edge["source"], edge["target"]
        if not edge["traversable"]:
            continue
        edge["tree"] = parents.get(dst) == src
        if src in cycle_ids and cycle_ids[src] == cycle_ids.get(dst):
            edge["cycle_group"] = cycle_ids[src]
    entry_maps = {entry: walk(outgoing, [entry]) for entry in entries}
    imports = reachable_imports(edges, entries)
    for path, doc in documents.items():
        doc.update(
            url=quote(os.path.relpath(root / path, output), safe="/"),
            parent=parents.get(path), depth=depths.get(path), entry=roots.get(path),
            explicit_depth=explicit_depths.get(path),
            in_degree=len(incoming[path]), out_degree=len(outgoing[path]),
            cycle_group=cycle_ids.get(path),
            entry_depths={entry: maps[1][path] for entry, maps in entry_maps.items() if path in maps[1]},
        )
    status = Counter(edge["status"] for edge in edges)
    return dict(
        schema_version=1, repository=root.name or str(root), root=str(root),
        scope=dict(discovery=mode, excludes=excluded, unreadable=unreadable),
        entries=entries, documents=documents, edges=edges, cycles=groups,
        entry_summaries={entry: dict(reachable=len(entry_maps[entry][1]),
                                    max_depth=max(entry_maps[entry][1].values()),
                                    imports=imports[entry],
                                    import_characters=sum(documents[path]["characters"] for path in imports[entry]))
                         for entry in entries},
        summary=dict(documents=len(documents), reachable=len(depths), reachable_by_links=len(explicit_depths),
                     unreachable=len(documents) - len(depths),
                     max_depth=max(depths.values(), default=None), edges=sum(map(len, outgoing.values())),
                     cycle_groups=len(groups), scoped_entries=sum(doc["scoped_entry"] for doc in documents.values()),
                     references_by_status=dict(sorted(status.items())),
                     depths=dict(sorted(Counter(depths.values()).items()))),
    )


def print_summary(graph, output):
    docs, summary = graph["documents"], graph["summary"]
    print(json.dumps(dict(entries=graph["entries"], entry_summaries={
        entry: {key: value for key, value in metrics.items() if key != "imports"}
        for entry, metrics in graph["entry_summaries"].items()
    }, **summary), ensure_ascii=True))
    reachable = [doc for doc in docs.values() if doc["depth"] is not None]
    for metric in ("out_degree", "characters", "depth"):
        ranked = sorted(reachable, key=lambda doc: (-doc[metric], doc["path"]))[:8]
        print(f"{metric}: " + ", ".join(f"{doc['path']} ({doc[metric]})" for doc in ranked))
    if not graph["entries"]:
        print("No agent or README entry found. Rerun with --entry to analyze reachability.")
    print(f"{output / 'doc-tree.html'}\n{output / 'doc-graph.json'}")


def main():
    cli = argparse.ArgumentParser(description="Map a repository's Markdown references and render its reading tree.")
    cli.add_argument("repository", type=Path)
    cli.add_argument("--output", required=True, type=Path)
    cli.add_argument("--entry", action="append", default=[], help="Repository-relative Markdown entry (repeatable)")
    cli.add_argument("--exclude", action="append", default=[], metavar="GLOB", help="Repository-relative glob, such as 'docs/archive/**'")
    args = cli.parse_args()
    root, output = args.repository.resolve(), args.output.resolve()
    if not root.is_dir():
        cli.error(f"Repository directory does not exist: {root}")
    excluded = list(args.exclude)
    if output.is_relative_to(root):
        for name in ("findings.md", "fix-plan.md"):
            excluded.append((output / name).relative_to(root).as_posix())
    mode, paths = discover(root, excluded)
    documents, unreadable, edges = read_documents(root, paths)
    # Input exists independently of output. A failed scan leaves no empty report.
    try:
        entries = select_entries(documents, args.entry)
    except ValueError as error:
        cli.error(str(error))
    graph = make_graph(root, output, mode, excluded, documents, unreadable, entries, edges)
    graph["health_signals"] = measure_health(graph)
    report = render_html(graph)
    output.mkdir(parents=True, exist_ok=True)
    (output / "doc-graph.json").write_text(json.dumps(graph, ensure_ascii=True, indent=2) + "\n", encoding="utf-8")
    (output / "doc-tree.html").write_text(report, encoding="utf-8")
    print_summary(graph, output)


if __name__ == "__main__":
    main()
