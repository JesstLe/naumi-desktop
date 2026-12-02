"""Read exports without modifying them. Preserve identifiers as text."""
from __future__ import annotations

import csv
import io
import json
import re
from datetime import date, datetime
from pathlib import Path


class InputError(ValueError):
    pass


ALIASES = {
    "order_id": ["order_id", "内部订单号", "内部单号", "ERP内部订单号", "o_id"],
    "online_id": ["online_id", "线上订单号", "线上单号", "so_id"],
    "external_id": ["external_id", "外部交易单号", "平台订单号"],
    "platform": ["platform", "平台", "平台名称"],
    "shop": ["shop", "店铺", "店铺名称", "shop_name"],
    "paid_at": ["paid_at", "付款时间", "支付时间", "pay_date"],
    "status": ["status", "订单状态", "状态"],
    "tags": ["tags", "标签", "多标签", "标记|多标签", "标记丨多标签", "labels"],
    "problem": ["problem", "问题类型", "异常类型", "question_type"],
    "remark": ["remark", "问题描述", "异常说明", "question_desc"],
    "item_id": ["item_id", "订单明细号", "明细ID"],
    "sku": ["sku", "商品编码", "SKU编码", "sku_id"],
    "product": ["product", "商品名称", "商品信息"],
    "pending_qty": ["pending_qty", "待发数量", "未发货数量", "剩余待发数量"],
    "available_qty": ["available_qty", "可配货库存", "可配货数"],
    "warehouse": ["warehouse", "发货仓", "发货仓库"],
    "deadline": ["deadline", "最晚发货时间", "承诺最晚发货时间", "item_plan_delivery_date"],
    "item_status": ["item_status", "商品状态", "明细状态"],
    "refund_status": ["refund_status", "退款状态", "明细退款状态"],
}
ID_FIELDS = {"order_id", "online_id", "external_id", "item_id", "sku"}


def text(value):
    if value is None:
        return ""
    if isinstance(value, (datetime, date)):
        return value.isoformat(sep=" ") if isinstance(value, datetime) else value.isoformat()
    return str(value).strip()


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as exc:
        raise InputError(f"JSON 读取失败：{Path(path).name}；{exc}") from exc


def read_table(path, sheet=None):
    path = Path(path)
    if not path.is_file():
        raise InputError(f"找不到导出文件：{path}")
    suffix = path.suffix.lower()
    if suffix in {".csv", ".tsv"}:
        raw = path.read_bytes()
        content = None
        for encoding in ("utf-8-sig", "gb18030"):
            try:
                content = raw.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
        if content is None:
            raise InputError("请将文件保存为 UTF-8 CSV。")
        delimiter = "\t" if suffix == ".tsv" else ","
        try:
            delimiter = csv.Sniffer().sniff(content[:8192], delimiters=",\t;").delimiter
        except csv.Error:
            pass
        return list(csv.reader(io.StringIO(content), delimiter=delimiter)), None
    if suffix == ".json":
        data = read_json(path)
        if isinstance(data, dict):
            data = data.get("orders")
        if not isinstance(data, list) or any(not isinstance(row, dict) for row in data):
            raise InputError("JSON 格式应为对象数组，或 {\"orders\": [...]}；每项代表一行明细。")
        headers = list(dict.fromkeys(k for row in data for k in row))
        return [headers] + [[row.get(h, "") for h in headers] for row in data], None
    if suffix == ".xlsx":
        try:
            import openpyxl
        except ImportError as exc:
            raise InputError("读取 XLSX 前运行：python -m pip install -r requirements.txt") from exc
        try:
            wb = openpyxl.load_workbook(path, read_only=True, data_only=False)
        except Exception as exc:
            raise InputError(f"Excel 读取失败：{exc}") from exc
        try:
            visible = [s for s in wb.worksheets if s.sheet_state == "visible"]
            if sheet:
                if sheet not in wb.sheetnames:
                    raise InputError(f"工作表不存在：{sheet}；可选：{', '.join(wb.sheetnames)}")
                ws = wb[sheet]
            elif len(visible) == 1:
                ws = visible[0]
            else:
                raise InputError("文件有多个工作表，请指定 --sheet：" + ", ".join(s.title for s in visible))
            rows = list(ws.iter_rows(values_only=True))
            return rows, ws.title
        finally:
            wb.close()
    raise InputError("导出文件请使用 .xlsx、.csv、.tsv 或 .json；旧 .xls 请先另存为 .xlsx。")


def header_map(headers, overrides=None):
    overrides = overrides or {}
    if not isinstance(overrides, dict) or set(overrides) - set(ALIASES):
        raise InputError("columns.json 应为内部字段名到导出列名的对象；字段名见 references/fields.md。")
    stripped = [text(h) for h in headers]
    nonempty = [h for h in stripped if h]
    if len(nonempty) != len(set(nonempty)):
        raise InputError("表头存在重名列，请先为重名列设置不同名称。")
    mapped = {}
    for field, aliases in ALIASES.items():
        names = [overrides[field]] if field in overrides else aliases
        if any(not isinstance(n, str) for n in names):
            raise InputError(f"columns.json 的 {field} 应指定一个列名字符串。")
        found = [i for i, h in enumerate(stripped) if h in names]
        if len(found) > 1:
            raise InputError(f"字段 {field} 匹配到多列，请在 columns.json 明确选择。")
        if found:
            mapped[field] = found[0]
        elif field in overrides:
            raise InputError(f"指定列不存在：{overrides[field]}（{field}）")
    if len(set(mapped.values())) != len(mapped):
        raise InputError("一列被映射为多个字段，请修正 columns.json。")
    return stripped, mapped


def locate_headers(rows, overrides=None, header_row=None):
    if overrides is not None and (not isinstance(overrides, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in overrides.items())):
        raise InputError("columns.json 应为内部字段名到列名的字符串对象。")
    if not rows:
        raise InputError("文件为空，没有表头。")
    if header_row is not None:
        if header_row < 1 or header_row > len(rows):
            raise InputError("--header-row 超出文件范围（从 1 开始）。")
        index = header_row - 1
    else:
        wanted = {a for aliases in ALIASES.values() for a in aliases}
        wanted.update((overrides or {}).values())
        scores = [(sum(text(v) in wanted for v in row), i) for i, row in enumerate(rows[:20])]
        score, index = max(scores, key=lambda pair: (pair[0], -pair[1]))
        if score < 2:
            raise InputError("表头待映射。请先确认表头行，并用 --header-row 指定；再填写 columns.json。")
    headers, mapped = header_map(rows[index], overrides)
    return index, headers, mapped


def inspect_export(path, overrides=None, sheet=None, header_row=None):
    rows, selected_sheet = read_table(path, sheet)
    index, headers, mapped = locate_headers(rows, overrides, header_row)
    return {
        "file": Path(path).name,
        "sheet": selected_sheet,
        "header_row": index + 1,
        "headers": headers,
        "recognized": {k: headers[v] for k, v in mapped.items()},
        "unrecognized_columns": [h for i, h in enumerate(headers) if h and i not in mapped.values()],
        "missing_for_auto_classification": [f for f in ("platform", "shop", "paid_at", "status") if f not in mapped],
        "has_order_identifier": bool({"order_id", "online_id", "external_id"} & mapped.keys()),
        "data_rows": sum(any(text(v) for v in row) for row in rows[index+1:]),
        "note": "字段探测只读表头和行数，不将任何未确认列自动映射为可配货库存或待发数量。",
    }


def identifier(value, field):
    if value is None or value == "":
        return ""
    if isinstance(value, bool):
        raise InputError(f"{field} 为布尔值，请重新导出为文本。")
    if isinstance(value, (float, int)):
        if isinstance(value, float) and (not value.is_integer()):
            raise InputError(f"{field} 为小数或非有限数值。")
        if abs(value) >= 10**15:
            raise InputError(f"{field} 为 16 位及以上的数值单元格，可能已经丢失精度，请从源系统重新导出文本订单号。")
        return str(int(value))
    value = text(value)
    if value.startswith(("=", "+", "@")):
        raise InputError(f"{field} 是公式或特殊表达式，请重新导出原始文本编号。")
    if re.fullmatch(r"[-+]?\d+(?:\.\d+)?[eE][-+]?\d+", value):
        raise InputError(f"{field} 使用科学计数法，请重新导出文本编号。")
    if re.fullmatch(r"\d+\.\d+", value):
        raise InputError(f"{field} 带有小数形式，请核对原始编号。")
    # Excel's explicit text prefix is not part of the business identifier.
    return value[1:] if value.startswith("'") else value


def load_export(path, overrides=None, sheet=None, header_row=None, platform=None):
    rows, selected_sheet = read_table(path, sheet)
    index, headers, mapped = locate_headers(rows, overrides, header_row)
    if not ({"order_id", "online_id", "external_id"} & mapped.keys()):
        raise InputError("缺少可识别的订单号列，请先 inspect 并配置 columns.json。")
    result, errors, seen = [], [], {}
    duplicates = 0
    for row_number, row in enumerate(rows[index+1:], index+2):
        if not any(text(v) for v in row):
            continue
        normalized = {}
        try:
            if len(row) > len(headers) and any(text(value) for value in row[len(headers):]):
                raise InputError("该行字段数超过表头，请检查分隔符和原始导出内容。")
            for field, pos in mapped.items():
                value = row[pos] if pos < len(row) else None
                normalized[field] = identifier(value, field) if field in ID_FIELDS else text(value)
            if platform:
                if normalized.get("platform") and normalized["platform"] != platform:
                    raise InputError("--platform 与文件中的平台值冲突；混合平台文件请补齐平台列。")
                normalized["platform"] = platform
            if not any(normalized.get(f) for f in ("order_id", "online_id", "external_id")):
                raise InputError("订单号为空。")
            key = json.dumps(normalized, ensure_ascii=False, sort_keys=True)
            if key in seen:
                duplicates += 1
                seen[key].setdefault("duplicate_source_rows", []).append(row_number)
                continue
            normalized["source_row"] = row_number
            seen[key] = normalized
            result.append(normalized)
        except InputError as exc:
            errors.append({"source_row": row_number, "reason": str(exc)})
    return result, {
        "file": Path(path).name,
        "sheet": selected_sheet,
        "header_row": index + 1,
        "columns": {k: headers[v] for k, v in mapped.items()},
        "invalid_rows": errors,
        "exact_duplicate_rows": duplicates,
        "input_rows": len(result) + len(errors) + duplicates,
        "valid_unique_rows": len(result),
    }
