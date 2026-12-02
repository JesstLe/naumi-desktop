#!/usr/bin/env python3
"""Local-only SCM preparation. No browser, ADB, HTTP, or platform mutations."""
import argparse
import contextlib
import csv
import hashlib
import html
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata
import zipfile
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

VERSION = "1.0.0"
LABELS = {
    "requestedAt": "填写时间", "operator": "运营", "brand": "品牌",
    "productName": "产品名称", "categoryPath": "组套类目", "categoryContact": "类目对应的小二",
    "originalItemId": "原商品ID", "skuRequirement": "SKU需求", "skuName": "SKU名称",
    "note": "特殊备注", "account": "星图账号", "merchantProductId": "商家产品ID",
    "marketTemplateId": "市场模板ID", "templateOrBarcode": "市场模板ID或69码（待区分）",
    "shortItemId": "短ID", "bindingStatus": "SKU绑定", "shippingBranch": "单品包邮",
    "oneProductBranch": "一品", "owner": "组套负责人", "reportedProgress": "组套进度",
    "trace": "特殊工作留痕", "shop": "店铺", "salesMode": "销售方式",
    "supplier": "供应商", "shippingTemplate": "运费模板", "primaryCategory": "一级类目",
    "leafCategory": "叶子类目", "feedbackProductId": "商品ID（运营反馈）",
    "barcode": "69码/条码", "price": "价格", "taxRate": "税率", "skuId": "SKU ID",
}
IDS = {"originalItemId", "merchantProductId", "marketTemplateId", "shortItemId",
       "barcode", "feedbackProductId", "skuId"}
CORE = ("account", "brand", "productName", "originalItemId", "skuName", "categoryPath")
SCM = ("shop", "salesMode", "supplier", "brand", "categoryPath", "shippingTemplate",
       "productName", "skuName")
LONG_SHORT = ("merchantProductId", "marketTemplateId", "primaryCategory")
EMPTY = {"", "待补", "待填写", "待确认", "待生成", "未知", "unknown", "null", "none", "-", "/"}


class InputError(Exception):
    pass


class Conflict(Exception):
    pass


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value):
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def now():
    return datetime.now(timezone.utc).isoformat()


def norm(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value))).lower()


def field_for(header):
    h = norm(header)
    by_name = {norm(k): k for k in LABELS}
    if h in by_name:
        return by_name[h]
    if h.startswith("市场模板id"):
        return "templateOrBarcode" if "69" in h or "或者" in h or "或" in h else "marketTemplateId"
    if h.startswith("sku名称"):
        return "skuName"
    if h.startswith("sku") and "运营自行绑定" in h:
        return "skuRequirement"
    exact = {
        "填写时间": "requestedAt", "运营": "operator", "品牌": "brand", "品牌(填写正确)": "brand",
        "产品名称": "productName", "产品名称(原产品名)": "productName", "原产品名": "productName",
        "组套类目": "categoryPath", "组套类目(填写完整)": "categoryPath", "类目对应的小二": "categoryContact",
        "组套(原产品id)": "originalItemId", "原商品id": "originalItemId", "原产品id": "originalItemId",
        "sku需求": "skuRequirement", "sku": "skuRequirement", "运营(特殊备注)": "note", "特殊备注": "note",
        "星图账号": "account", "星图账号(必填)": "account", "商家产品id": "merchantProductId",
        "短id": "shortItemId", "sku绑定": "bindingStatus", "单品包邮": "shippingBranch", "一品": "oneProductBranch",
        "组套负责人": "owner", "组套进度": "reportedProgress", "特殊工作留痕": "trace",
        "店铺": "shop", "销售方式": "salesMode", "供应商": "supplier", "运费模板": "shippingTemplate",
        "一级类目": "primaryCategory", "叶子类目": "leafCategory", "商品id(运营反馈)": "feedbackProductId",
        "对应运营": "operator", "69码": "barcode", "条码": "barcode", "价格": "price", "税率": "taxRate",
        "skuid": "skuId",
    }
    return exact.get(h)


def text_value(value):
    if value is None:
        return ""
    return str(value).strip()


def usable(value):
    return "" if value.strip().lower() in EMPTY else value.strip()


def value_issues(field, value, kind):
    value = usable(value)
    if not value:
        return []
    issues = []
    if kind == "f" or (kind == "text" and value.startswith("=")):
        return ["FORMULA_REQUIRES_REVIEW"]
    if kind == "e":
        return ["EXCEL_ERROR"]
    if field in IDS:
        if kind != "text":
            issues.append("NUMERIC_ID_REQUIRES_REVIEW")
            if len(re.sub(r"\D", "", value)) >= 16:
                issues.append("ID_PRECISION_RISK")
        if not re.fullmatch(r"[0-9]+", value):
            issues.append("ID_FORMAT_REQUIRES_REVIEW")
    if field == "price":
        try:
            p = Decimal(value)
            if not p.is_finite() or p <= 0:
                raise InvalidOperation
        except InvalidOperation:
            issues.append("PRICE_REQUIRES_REVIEW")
    return issues


def candidate(field, value, kind, source, number_format=""):
    value = "" if value is None else str(value)
    return {"raw": value, "type": kind, "numberFormat": number_format,
            "source": source, "issues": value_issues(field, value, kind)}


def column_name(index):
    result = ""
    while index:
        index, rem = divmod(index - 1, 26)
        result = chr(65 + rem) + result
    return result


def parse_table(rows, file, sheet, header_row=None):
    def recognized(row):
        return {field_for(c[0]) for c in row if field_for(c[0])}
    if header_row:
        candidates = [header_row - 1] if header_row <= len(rows) else []
    else:
        candidates = [i for i, row in enumerate(rows[:30])
                      if {"productName", "originalItemId"} <= recognized(row) and len(recognized(row)) >= 4]
    if len(candidates) != 1:
        raise InputError("HEADER_AMBIGUOUS_OR_MISSING: specify --header-row")
    at = candidates[0]
    headers = [text_value(c[0]) for c in rows[at]]
    if not {"productName", "originalItemId"} <= recognized(rows[at]):
        raise InputError("HEADER_REQUIRED: productName and originalItemId")
    result = []
    for row_num, row in enumerate(rows[at + 1:], at + 2):
        if not any(text_value(c[0]) for c in row):
            continue
        record = {"fields": {}, "extras": [], "origins": [{"file": file, "sheet": sheet, "row": row_num}], "resolutions": {}}
        for col, (raw, kind, fmt) in enumerate(row, 1):
            header = headers[col - 1] if col <= len(headers) else ""
            source = {"file": file, "sheet": sheet, "row": row_num, "cell": f"{column_name(col)}{row_num}"}
            field = field_for(header)
            item = candidate(field, raw, kind, source, fmt)
            if field:
                record["fields"].setdefault(field, []).append(item)
            elif text_value(raw) or header:
                record["extras"].append({"header": header, **item})
        result.append(record)
    return result


def read_records(path, sheets, header_row):
    ext = path.suffix.lower()
    if ext in {".csv", ".tsv"}:
        if sheets:
            raise InputError("SHEET_OPTION_ONLY_FOR_XLSX")
        with path.open(encoding="utf-8-sig", newline="") as handle:
            rows = [[(x, "text", "") for x in row]
                    for row in csv.reader(handle, delimiter="\t" if ext == ".tsv" else ",")]
        return parse_table(rows, str(path), path.stem, header_row)
    if ext == ".xlsx":
        try:
            import openpyxl
        except ImportError as exc:
            raise InputError("XLSX_REQUIRES_OPENPYXL") from exc
        book = openpyxl.load_workbook(path, read_only=True, data_only=False, keep_links=False)
        try:
            selected = sheets or (book.sheetnames if len(book.sheetnames) == 1 else [])
            if not selected:
                raise InputError("SELECT_SHEET: " + ", ".join(book.sheetnames))
            if len(set(selected)) != len(selected) or any(s not in book.sheetnames for s in selected):
                raise InputError("SHEET_INVALID_OR_DUPLICATE")
            result = []
            for name in selected:
                sheet = book[name]
                if (sheet.max_row or 0) > 100000 or (sheet.max_column or 0) > 300:
                    raise InputError("SHEET_TOO_LARGE: export the relevant range")
                rows = [[(c.value, "text" if c.data_type in {"s", "inlineStr"} else c.data_type, c.number_format)
                         for c in row] for row in sheet.iter_rows()]
                result.extend(parse_table(rows, str(path), name, header_row))
            return result
        finally:
            book.close()
    if ext == ".json":
        if sheets or header_row:
            raise InputError("TABLE_OPTIONS_NOT_FOR_JSON")
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict) or not isinstance(data.get("records"), list):
            raise InputError("JSON_REQUIRES_RECORDS_ARRAY")
        records = []
        for index, item in enumerate(data["records"]):
            if not isinstance(item, dict) or not isinstance(item.get("fields"), dict) or not isinstance(item.get("sources"), dict):
                raise InputError("JSON_REQUIRES_FIELDS_AND_SOURCES")
            record = {"fields": {}, "extras": [], "origins": [{"file": str(path), "record": index}], "resolutions": {}}
            for field, value in item["fields"].items():
                if not isinstance(value, str):
                    raise InputError("JSON_VALUES_MUST_BE_STRINGS: " + field)
                source = item["sources"].get(field)
                if not isinstance(source, dict) or not all(isinstance(source.get(k), str) and source[k].strip() for k in ("file", "locator")):
                    raise InputError("JSON_SOURCE_REQUIRED: " + field)
                entry = candidate(field, value, "text", source)
                if field in LABELS:
                    record["fields"][field] = [entry]
                else:
                    record["extras"].append({"header": field, **entry})
            records.append(record)
        return records
    raise InputError("SUPPORTED_INPUTS: .xlsx .csv .tsv .json")


def record_payload(record):
    return {"fields": {k: [{x: v[x] for x in ("raw", "type", "numberFormat")} for v in vs]
                       for k, vs in record["fields"].items()},
            "extras": [{k: v[k] for k in ("header", "raw", "type", "numberFormat")} for v in record["extras"]]}


def deduplicate(records):
    unique = {}
    for record in records:
        key = digest(record_payload(record))
        if key in unique:
            other = unique[key]
            other["origins"].extend(record["origins"])
            for field, values in record["fields"].items():
                other["fields"][field].extend(values)
            other["extras"].extend(record["extras"])
        else:
            record["recordId"] = key[:20]
            unique[key] = record
    result = list(unique.values())
    identities = {}
    for record in result:
        identity = tuple(effective(record, f)[0] for f in ("account", "originalItemId", "skuName"))
        if all(identity):
            identities.setdefault(identity, []).append(record)
    for group in identities.values():
        if len(group) > 1:
            for record in group:
                record["identityConflict"] = [r["recordId"] for r in group if r is not record]
    return result


def effective(record, field):
    if field in record["resolutions"]:
        value = record["resolutions"][field]["value"]
        issues = value_issues(field, value, "text")
        return (usable(value) if not issues else ""), issues
    items = record["fields"].get(field, [])
    values = {usable(i["raw"]) for i in items if usable(i["raw"])}
    issues = sorted({issue for i in items for issue in i["issues"]})
    if len(values) > 1:
        issues.append("CONFLICTING_COLUMNS")
    return (next(iter(values)) if len(values) == 1 and not issues else ""), issues


def derive(record, account):
    values, problems = {}, []
    for field in set(record["fields"]) | set(record["resolutions"]):
        value, issues = effective(record, field)
        values[field] = value
        problems.extend({"field": field, "code": code} for code in issues)
    if values.get("templateOrBarcode"):
        raw = values["templateOrBarcode"]
        if not any(f in record["resolutions"] and values.get(f) == raw for f in ("marketTemplateId", "barcode")):
            problems.append({"field": "templateOrBarcode", "code": "TEMPLATE_OR_BARCODE_AMBIGUOUS"})
    if values.get("account") and values["account"] != account:
        problems.append({"field": "account", "code": "ACCOUNT_MISMATCH"})
    if record.get("identityConflict"):
        problems.append({"field": "originalItemId", "code": "CONFLICTING_RECORDS"})
    missing = [f for f in CORE if not values.get(f)]
    scm_missing = [f for f in SCM if not values.get(f)]
    ls_missing = [f for f in LONG_SHORT if not values.get(f)]
    record.update({"effectiveValues": values, "issues": problems, "missing": missing,
                   "stage": "NEEDS_REVIEW" if missing or problems else "PREVIEW_READY",
                   "platformStatus": "UNKNOWN",
                   "scm": {"fields": {f: values.get(f, "") for f in SCM}, "missing": scm_missing,
                           "platformGeneratedLater": ["generatedBarcode"], "writeExecuted": False},
                   "longShort": {"fields": {f: values.get(f, "") for f in (*LONG_SHORT, "leafCategory", "operator", "feedbackProductId")},
                                 "missing": ls_missing, "dataStatus": "NEEDS_REVIEW" if ls_missing or problems or not values.get("account") else "DATA_READY",
                                 "flowVerified": False, "writeExecuted": False},
                   "branches": {"skuBinding": "OPERATIONS_OWNED", "shipping": "CONDITIONAL_UNVERIFIED",
                                "oneProduct": "CONDITIONAL_UNVERIFIED"}})


def refresh(state):
    identities = {}
    for record in state["records"]:
        key = tuple(effective(record, f)[0] for f in ("account", "originalItemId", "skuName"))
        if all(key):
            identities.setdefault(key, []).append(record)
    for group in identities.values():
        if len(group) > 1:
            for record in group:
                record["identityConflict"] = sorted(set(record.get("identityConflict", [])) |
                                                    {r["recordId"] for r in group if r is not record})
    for record in state["records"]:
        derive(record, state["account"])
    state["summary"] = {"records": len(state["records"]),
                        "needsReview": sum(r["stage"] == "NEEDS_REVIEW" for r in state["records"]),
                        "longShortDataReady": sum(r["longShort"]["dataStatus"] == "DATA_READY" for r in state["records"]),
                        "platformWrites": 0}


def md(value):
    value = html.escape(str(value), quote=False).replace("\\", "\\\\")
    for char in "|`[]*_":
        value = value.replace(char, "\\" + char)
    return value.replace("\r", "").replace("\n", " / ")


def render(state):
    lines = ["# 组套填报预览", "", f"版本 {state['revision']} · 记录 {len(state['records'])} · 平台操作 0",
             "", "本地资料预览；平台状态 UNKNOWN。填报顺序、回执和入口需实机核验。", ""]
    for r in state["records"]:
        lines += [f"## {r['recordId']} — {md(r['effectiveValues'].get('productName', '待核对'))}",
                  "", f"资料状态：{r['stage']}；长转短资料：{r['longShort']['dataStatus']}", "",
                  "| 字段 | 有效值 | 原始值 | 来源/人工确认 |", "|---|---|---|---|"]
        for field in LABELS:
            items = r["fields"].get(field, [])
            if not items and field not in r["resolutions"]:
                continue
            sources = [canonical(i["source"]) for i in items]
            if field in r["resolutions"]:
                sources.append("人工确认：" + r["resolutions"][field]["evidence"])
            lines.append("| " + " | ".join(md(x) for x in (LABELS[field], r["effectiveValues"].get(field, ""),
                                                        " / ".join(dict.fromkeys(i["raw"] for i in items)), " / ".join(sources))) + " |")
        lines += ["", "### 待处理", ""]
        lines += [f"- 补充：{LABELS[f]}" for f in r["missing"]]
        lines += [f"- 核对：{LABELS.get(i['field'], i['field'])} / {i['code']}" for i in r["issues"]]
        if not r["missing"] and not r["issues"]:
            lines.append("- 基本资料检查通过；仍须查看各目标表单缺项。")
        for title, form in (("SCM 基础填写预览", r["scm"]), ("长转短填写预览", r["longShort"])):
            lines += ["", "### " + title, "", "| 字段 | 值 |", "|---|---|"]
            lines += [f"| {LABELS[f]} | {md(v) or '待补充/待平台产生'} |" for f, v in form["fields"].items()]
        lines += ["", "平台后续生成：组套条码；不在本地造号。SKU 绑定交运营。单品包邮/一品待核适用条件。", ""]
        if r["extras"]:
            lines += ["### 未映射资料（保留原文）", "", "| 标题 | 原值 | 来源 |", "|---|---|---|"]
            lines += [f"| {md(x['header'])} | {md(x['raw'])} | {md(canonical(x['source']))} |" for x in r["extras"]]
        lines.append("")
    return "\n".join(lines)


def private_output(out):
    if out.is_symlink():
        raise InputError("OUTPUT_SYMLINK")
    out = out.resolve()
    parent = out
    while not parent.exists():
        parent = parent.parent
    if not parent.is_dir():
        raise InputError("OUTPUT_PARENT_NOT_DIRECTORY")
    repo = next((p for p in [parent, *parent.parents] if (p / ".git").exists()), None)
    if repo:
        for name in ("checkpoint.json", "preview.md", ".bundle.lock"):
            check = subprocess.run(["git", "-C", str(repo), "check-ignore", "--quiet", "--", str(out / name)],
                                   capture_output=True, timeout=10)
            tracked = subprocess.run(["git", "-C", str(repo), "ls-files", "--error-unmatch", "--", str(out / name)],
                                     capture_output=True, timeout=10)
            if check.returncode != 0 or tracked.returncode == 0:
                raise InputError("OUTPUT_MUST_BE_GIT_IGNORED")
    return out


@contextlib.contextmanager
def locked(out):
    out.mkdir(parents=True, exist_ok=True)
    lock = out / ".bundle.lock"
    try:
        fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError as exc:
        raise Conflict("BATCH_BUSY: existing lock; do not auto-delete") from exc
    try:
        with os.fdopen(fd, "w") as stream:
            stream.write(str(os.getpid()))
        yield
    finally:
        lock.unlink()


def atomic_write(path, content):
    if path.is_symlink():
        raise InputError("OUTPUT_FILE_SYMLINK")
    fd, tmp = tempfile.mkstemp(prefix=".bundle-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def save(out, state):
    if any((out / name).is_symlink() for name in ("checkpoint.json", "preview.md")):
        raise InputError("OUTPUT_FILE_SYMLINK")
    refresh(state)
    state.pop("integrity", None)
    state["integrity"] = digest(state)
    atomic_write(out / "checkpoint.json", json.dumps(state, ensure_ascii=False, indent=2) + "\n")
    atomic_write(out / "preview.md", render(state))


def load(out):
    path = out / "checkpoint.json"
    if path.is_symlink():
        raise InputError("CHECKPOINT_SYMLINK")
    state = json.loads(path.read_text(encoding="utf-8"))
    signature = state.pop("integrity", None)
    if signature != digest(state) or state.get("schemaVersion") != 1 or state.get("skillVersion") != VERSION:
        raise Conflict("CHECKPOINT_INTEGRITY_OR_VERSION_MISMATCH")
    state["integrity"] = signature
    return state


def run(args):
    out = private_output(Path(args.out))
    if args.command == "status":
        state = load(out)
        return {"result": "STATUS", "revision": state["revision"], **state["summary"]}
    with locked(out):
        if args.command == "prepare":
            path = Path(args.input).resolve(strict=True)
            if path in {(out / "checkpoint.json"), (out / "preview.md")}:
                raise InputError("INPUT_OUTPUT_COLLISION")
            account = args.account.strip()
            if not usable(account):
                raise InputError("ACCOUNT_REQUIRED")
            source_hash = hashlib.sha256(path.read_bytes()).hexdigest()
            request = {"path": str(path), "sha256": source_hash, "sheets": sorted(args.sheet or []),
                       "headerRow": args.header_row, "account": account}
            if (out / "checkpoint.json").exists():
                state = load(out)
                if state["request"] != request:
                    raise Conflict("SOURCE_OR_OPTIONS_CHANGED: use a new output directory")
                refresh(state)
                atomic_write(out / "preview.md", render(state))
                return {"result": "RESUMED", "revision": state["revision"], **state["summary"]}
            if (out / "preview.md").exists():
                raise Conflict("ORPHAN_PREVIEW: use a new output directory")
            records = read_records(path, args.sheet, args.header_row)
            if hashlib.sha256(path.read_bytes()).hexdigest() != source_hash:
                raise Conflict("SOURCE_CHANGED_DURING_READ")
            if not records:
                raise InputError("NO_DATA_RECORDS")
            state = {"schemaVersion": 1, "skillVersion": VERSION, "revision": 1, "createdAt": now(),
                     "request": request, "account": account, "records": deduplicate(records), "events": []}
            save(out, state)
            return {"result": "PREPARED", "revision": 1, **state["summary"]}
        state = load(out)
        if state["revision"] != args.expected_revision:
            raise Conflict("REVISION_CONFLICT")
        record = next((r for r in state["records"] if r["recordId"] == args.record), None)
        if record is None:
            raise InputError("RECORD_NOT_FOUND")
        if args.field not in LABELS or args.field == "templateOrBarcode":
            raise InputError("RESOLVE_A_CANONICAL_UNAMBIGUOUS_FIELD")
        value, evidence = args.value.strip(), args.evidence.strip()
        if not usable(value) or not evidence:
            raise InputError("VALUE_AND_EVIDENCE_REQUIRED")
        if value_issues(args.field, value, "text"):
            raise InputError("RESOLUTION_VALUE_REQUIRES_REVIEW")
        previous = record["resolutions"].get(args.field)
        if previous and previous["value"] == value and previous["evidence"] == evidence:
            return {"result": "UNCHANGED", "revision": state["revision"], **state["summary"]}
        state["revision"] += 1
        record["resolutions"][args.field] = {"value": value, "evidence": evidence, "revision": state["revision"]}
        state["events"].append({"kind": "LOCAL_RESOLUTION", "recordId": args.record, "field": args.field,
                                "previous": previous, "revision": state["revision"], "at": now()})
        save(out, state)
        return {"result": "RESOLVED", "revision": state["revision"], **state["summary"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    prepare = sub.add_parser("prepare")
    prepare.add_argument("input")
    prepare.add_argument("--account", required=True)
    prepare.add_argument("--sheet", action="append")
    prepare.add_argument("--header-row", type=int)
    prepare.add_argument("--out", required=True)
    status = sub.add_parser("status")
    status.add_argument("--out", required=True)
    resolve = sub.add_parser("resolve")
    for field in ("out", "record", "field", "value", "evidence"):
        resolve.add_argument("--" + field, required=True)
    resolve.add_argument("--expected-revision", type=int, required=True)
    args = parser.parse_args()
    try:
        if getattr(args, "header_row", None) is not None and args.header_row < 1:
            raise InputError("HEADER_ROW_MUST_BE_POSITIVE")
        result = run(args)
        print(canonical(result))
        return 0
    except Conflict as exc:
        print("CONFLICT: " + str(exc), file=sys.stderr)
        return 3
    except (InputError, OSError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile) as exc:
        print("ERROR: " + str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
