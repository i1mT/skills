#!/usr/bin/env python3
"""Publish the HTML report and Markdown from one structured review."""

import argparse
import json
from pathlib import Path
import re
from urllib.parse import quote

from health import CRITERIA, HEALTH_LABELS, ISSUE_TYPES, REVIEW_STATES, health_review

ASSETS = Path(__file__).resolve().parent.parent / "assets"
PRIORITIES = {"high": "优先修复", "medium": "值得改进", "low": "稍后处理"}


def json_for_html(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c")


def render_html(graph, review=None):
    template = (ASSETS / "doc-tree.html").read_text(encoding="utf-8")
    libraries = (ASSETS / "vendor" / "graph-libraries.js").read_text(encoding="utf-8")
    views = (ASSETS / "doc-graph-views.js").read_text(encoding="utf-8")
    network = (ASSETS / "doc-network.js").read_text(encoding="utf-8")
    report = (ASSETS / "doc-report.js").read_text(encoding="utf-8")
    health = {"checks": health_review(graph, review), "labels": HEALTH_LABELS, "issue_types": ISSUE_TYPES}
    assets = {"LIBRARIES": libraries, "VIEWS": views, "NETWORK": network, "REPORT": report,
              "REVIEW": json_for_html(review), "DATA": json_for_html(graph), "HEALTH": json_for_html(health)}
    return re.sub(r"__DOC_GRAPH_([A-Z]+)__", lambda match: assets[match[1]], template)


def require_object(value, where):
    if not isinstance(value, dict):
        raise ValueError(f"{where} must be an object")
    return value


def require_text(obj, key, where):
    if not isinstance(obj.get(key), str) or not obj[key].strip():
        raise ValueError(f"{where}.{key} must be a nonempty string")


def require_list(obj, key, where, *, nonempty=False):
    value = obj.get(key)
    if not isinstance(value, list) or (nonempty and not value):
        requirement = "a nonempty array" if nonempty else "an array"
        raise ValueError(f"{where}.{key} must be {requirement}")
    return value


def validate_locations(locations, graph, where):
    docs = graph["documents"]
    for index, value in enumerate(locations, 1):
        label = f"{where}[{index}]"
        location = require_object(value, label)
        require_text(location, "path", label)
        require_text(location, "note", label)
        path = location["path"]
        if path not in docs:
            raise ValueError(f"{label}.path is outside the scanned graph: {path}")
        line = location.get("line")
        if line is not None and (type(line) is not int or not 1 <= line <= docs[path]["lines"]):
            raise ValueError(f"{label}.line is outside {path}")
        target = location.get("target")
        if target is not None and (not isinstance(target, str) or target not in docs):
            raise ValueError(f"{label}.target must identify a document in the graph")


def require_texts(values, where):
    if any(not isinstance(value, str) or not value.strip() for value in values):
        raise ValueError(f"{where} must contain only nonempty strings")


def validate_review(review, graph):
    review = require_object(review, "review")
    require_text(review, "conclusion", "review")
    require_texts(require_list(review, "scope_notes", "review"), "scope_notes")
    require_texts(require_list(review, "observations", "review"), "observations")
    for key, value in require_object(review.get("checks", {}), "checks").items():
        check = require_object(value, f"checks.{key}")
        require_text(check, "status", f"checks.{key}")
        if key not in CRITERIA or check["status"] not in REVIEW_STATES:
            raise ValueError(f"checks.{key} must use a documented criterion and status")
        if check["status"] != "unreviewed" or "note" in check:
            require_text(check, "note", f"checks.{key}")
    for index, value in enumerate(require_list(review, "tasks", "review"), 1):
        where = f"tasks[{index}]"
        task = require_object(value, where)
        for key in ("title", "outcome"):
            require_text(task, key, where)
        validate_locations(require_list(task, "path", where, nonempty=True), graph, f"{where}.path")
    ids = set()
    for index, value in enumerate(require_list(review, "findings", "review"), 1):
        where = f"findings[{index}]"
        finding = require_object(value, where)
        for key in ("id", "type", "subject", "impact", "priority"):
            require_text(finding, key, where)
        if finding["id"] in ids or finding["priority"] not in PRIORITIES:
            raise ValueError(f"{where} must have a distinct id and priority in {', '.join(PRIORITIES)}")
        ids.add(finding["id"])
        if finding["type"] not in ISSUE_TYPES:
            raise ValueError(f"{where}.type must use a preset issue type: {', '.join(ISSUE_TYPES)}")
        validate_locations(require_list(finding, "evidence", where, nonempty=True), graph, f"{where}.evidence")
        fix = require_object(finding.get("fix"), f"{where}.fix")
        for key in ("title", "preserve"):
            require_text(fix, key, f"{where}.fix")
        for key in ("summary", "acceptance"):
            if key in fix:
                require_text(fix, key, f"{where}.fix")
        for key in ("files", "steps", "verify"):
            values = require_list(fix, key, f"{where}.fix", nonempty=True)
            require_texts(values, f"{where}.fix.{key}")


def markdown_location(location, graph):
    path = location["path"]
    label = f"{path}:{location['line']}" if location.get("line") else path
    destination = quote(str(Path(graph["root"]) / path), safe="/")
    if location.get("line"):
        destination += f":{location['line']}"
    return f"[{label}]({destination}) · {location['note']}"


def render_findings(graph, review):
    summary = graph["summary"]
    entries = ", ".join(f"`{path}`" for path in graph["entries"]) or "未指定"
    lines = [f"# {graph['repository']} 文档诊断", "", review["conclusion"], "",
             "[打开文档图谱](doc-tree.html) · [执行修复计划](fix-plan.md)", "", "## 扫描范围", "",
             f"入口 {entries}。扫描 {summary['documents']} 篇，入口可达 {summary['reachable']} 篇，"
             f"其中 {summary['reachable_by_links']} 篇有完整的显式引用路径。未连到入口 {summary['unreachable']} 篇。", ""]
    if review["scope_notes"]:
        lines.extend([*(f"- {note}" for note in review["scope_notes"]), ""])
    lines.extend(["## 健康判断", ""])
    for check in health_review(graph, review):
        outcome = f"{check['title']} · {HEALTH_LABELS[check['state']]}"
        if check["note"]:
            outcome += f"。{check['note']}"
        if check["findings"]:
            outcome += f"（{', '.join(check['findings'])}）"
        lines.append(f"- {outcome}")
    lines.append("")
    if review["tasks"]:
        lines.extend(["## 任务走读", ""])
        for task in review["tasks"]:
            lines.extend([f"### {task['title']}", "", task["outcome"], "",
                          *(f"- {markdown_location(location, graph)}" for location in task["path"]), ""])
    lines.extend(["## 已确认问题", ""])
    if not review["findings"]:
        lines.extend(["本次走读未确认需要修复的文档问题。", ""])
    for item in review["findings"]:
        issue_type = ISSUE_TYPES[item["type"]]["title"]
        lines.extend([f"### {item['id']} · {issue_type} · {item['subject']}", "",
                      f"**{PRIORITIES[item['priority']]}** · {item['impact']}", "",
                      *(f"- {markdown_location(location, graph)}" for location in item["evidence"]), ""])
    if review["observations"]:
        lines.extend(["## 待判断的结构线索", "", *(f"- {note}" for note in review["observations"]), ""])
    return "\n".join(lines)


def render_plan(graph, review):
    lines = [f"# {graph['repository']} 文档修复计划", "", "[诊断证据](findings.md) · [文档图谱](doc-tree.html)", ""]
    if not review["findings"]:
        lines.extend(["本次诊断没有需要安排的修复。", ""])
    for item in review["findings"]:
        fix = item["fix"]
        issue_type = ISSUE_TYPES[item["type"]]["title"]
        lines.extend([f"## {item['id']} · {fix['title']}", "",
                      f"**{issue_type}** · {item['subject']} · {PRIORITIES[item['priority']]}", "",
                      "**编辑位置**　" + "、".join(fix["files"]), "",
                      *(f"{index}. {step}" for index, step in enumerate(fix["steps"], 1)), "",
                      f"**保留**　{fix['preserve']}", "", "**验收**", "",
                      *(f"- {check}" for check in fix["verify"]), ""])
    lines.extend(["## 复跑", "", "从同一个仓库工作区、沿用本次入口和排除规则重新生成文档图。"
                  "将修复后的结果写入新目录，比较涉及的引用和任务路径。", ""])
    return "\n".join(lines)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path, help="Directory containing doc-graph.json")
    cli.add_argument("--review", type=Path, help="Completed JSON review. Defaults to review.json in the output directory.")
    args = cli.parse_args()
    output = args.output.resolve()
    review_file = args.review or output / "review.json"
    try:
        graph = json.loads((output / "doc-graph.json").read_text(encoding="utf-8"))
        review = json.loads(review_file.read_text(encoding="utf-8"))
        validate_review(review, graph)
    except (OSError, ValueError) as error:
        cli.error(str(error))

    reports = {"doc-tree.html": render_html(graph, review), "findings.md": render_findings(graph, review),
               "fix-plan.md": render_plan(graph, review)}
    for name, contents in reports.items():
        (output / name).write_text(contents, encoding="utf-8")
    print("健康判断 · " + " / ".join(f"{check['title']} {HEALTH_LABELS[check['state']]}" for check in health_review(graph, review)))
    print(f"已确认 {len(review['findings'])} 项问题")
    for item in review["findings"]:
        location = item["evidence"][0]
        position = f"{location['path']}:{location.get('line') or 1}"
        issue_type = ISSUE_TYPES[item["type"]]["title"]
        print(f"{item['id']}  {PRIORITIES[item['priority']]}  {issue_type}  {item['subject']}  {position}")
    for name in (*reports, "doc-graph.json"):
        print(output / name)


if __name__ == "__main__":
    main()
