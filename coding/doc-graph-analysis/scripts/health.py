"""Graph signals and task-based outcomes for the documentation health model."""

import json
from pathlib import Path

MODEL = json.loads((Path(__file__).resolve().parent.parent / "references" / "health-model.json").read_text(encoding="utf-8"))
CRITERIA = {item["id"]: item for item in MODEL["criteria"]}
ISSUE_TYPES = {item["id"]: item for item in MODEL["issue_types"]}
REVIEW_STATES = {"sampled", "needs_review", "unreviewed"}


def measure_health(graph):
    docs, summary = graph["documents"], graph["summary"]
    statuses = summary["references_by_status"]
    entries = []
    for path in graph["entries"]:
        imports = graph["entry_summaries"][path]
        entries.append({
            "path": path, "characters": docs[path]["characters"], "imports": len(imports["imports"]),
            "import_characters": imports["import_characters"],
            "start_characters": docs[path]["characters"] + imports["import_characters"],
        })
    reachable = [doc for doc in docs.values() if doc["depth"] is not None]
    wide = sorted(reachable, key=lambda doc: (-doc["out_degree"], -doc["characters"], doc["path"]))[:8]
    return {
        "version": MODEL["version"],
        "entry": {"entries": entries},
        "discovery": {"implicit_only": summary["reachable"] - summary["reachable_by_links"],
                      "unreachable": summary["unreachable"],
                      "unreachable_scoped_entries": sum(doc["scoped_entry"] for doc in docs.values() if doc["depth"] is None)},
        "disclosure": {"max_depth": summary["max_depth"],
                       "widest": [{"path": doc["path"], "links": doc["out_degree"], "characters": doc["characters"]} for doc in wide]},
        "integrity": {"missing_files": statuses.get("missing-file", 0), "missing_anchors": statuses.get("missing-anchor", 0),
                      "unconfirmed": sum(statuses.get(status, 0) for status in ("ambiguous", "unverified-path", "unverified-anchor", "unreadable"))},
        "convergence": {"cycle_groups": summary["cycle_groups"], "largest_cycle_group": max(map(len, graph["cycles"]), default=0)},
    }


def metric_labels(signals):
    entry = max(signals["entry"]["entries"], key=lambda item: item["start_characters"], default=None)
    discovery = signals["discovery"]
    disclosure = signals["disclosure"]
    integrity = signals["integrity"]
    convergence = signals["convergence"]
    return {
        "entry": [f"{entry['path']} · {entry['start_characters']:,} 字符（含 {entry['imports']} 篇导入）"] if entry else ["未指定入口"],
        "discovery": [f"{discovery['implicit_only']} 篇需经过正文路径", f"{discovery['unreachable']} 篇未连入"],
        "disclosure": ([f"最深 {disclosure['max_depth']} 层"] if disclosure["max_depth"] is not None else [])
                      + ([f"最多 {disclosure['widest'][0]['links']} 个直接目标"] if disclosure["widest"] else []),
        "integrity": [f"{integrity['missing_files']} 条缺文件", f"{integrity['missing_anchors']} 条缺小节",
                      f"{integrity['unconfirmed']} 条待核对"],
        "convergence": [f"{convergence['cycle_groups']} 个循环组", f"最大组 {convergence['largest_cycle_group']} 篇"],
    }


def health_review(graph, review):
    signals = graph.get("health_signals") or measure_health(graph)
    metrics = metric_labels(signals)
    assessment = review.get("checks", {}) if review else {}
    findings = review.get("findings", []) if review else []
    findings_by_criterion = {}
    for item in findings:
        criterion = ISSUE_TYPES[item["type"]]["criterion"]
        findings_by_criterion.setdefault(criterion, []).append(item["id"])
    result = []
    for rule in MODEL["criteria"]:
        key = rule["id"]
        observed = assessment.get(key, {})
        related = findings_by_criterion.get(key, [])
        types = [issue_type["id"] for issue_type in ISSUE_TYPES.values() if issue_type["criterion"] == key]
        result.append({**rule, "metrics": metrics[key], "state": "issues" if related else observed.get("status", "unreviewed"),
                       "note": observed.get("note", ""), "findings": related, "issue_types": types})
    return result


HEALTH_LABELS = {"issues": "有待改进", "sampled": "抽查通过", "needs_review": "待判断", "unreviewed": "未走读"}
