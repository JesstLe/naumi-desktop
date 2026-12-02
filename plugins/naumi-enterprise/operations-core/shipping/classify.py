"""Business decisions are deterministic; unknown values stay visible for review."""
from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from pathlib import Path

from import_orders import InputError, text

TZ = timezone(timedelta(hours=8), name="Asia/Shanghai")
STATUS = {
    "异常": "Question", "Question": "Question",
    "待付款": "WaitPay", "WaitPay": "WaitPay",
    "已付款待审核": "WaitConfirm", "WaitConfirm": "WaitConfirm",
    "已客审待财审": "WaitFConfirm", "WaitFConfirm": "WaitFConfirm",
    "发货中": "Delivering", "发货中(打单拣货)": "Delivering", "Delivering": "Delivering",
    "等待外仓发货": "WaitOuterSent", "等供销商|外仓发货": "WaitOuterSent", "WaitOuterSent": "WaitOuterSent",
    "已发货": "Sent", "Sent": "Sent", "已取消": "Cancelled", "取消": "Cancelled", "Cancelled": "Cancelled",
    "被合并": "Merged", "Merged": "Merged", "被拆分": "Split", "Split": "Split",
}
TERMINAL = {"Sent", "Cancelled"}
ITEM_TERMINAL = {"Sent", "Cancelled", "OuterSent", "已发货", "已取消", "外仓发货", "已退款", "退款成功"}
ITEM_PENDING = {"", "None", "WaitPay", "WaitConfirm", "Question", "WaitDeliver", "WaitFConfirm", "Delivering", "WaitOuterSent", "异常", "待发货", "未发货", "发货中"}
REFUND_DONE = {"退款成功", "已退款", "全部退款", "全额退款成功"}
REFUND_PENDING = {"退款中", "退款申请中", "用户已申请退款", "待退款", "退款待处理"}
REFUND_CLEAR = {"", "无", "无退款", "未退款", "退款关闭", "退款拒绝", "无售后"}
SPECIAL = ("特殊单", "修改地址", "改地址", "代发", "补发", "换货")


def parse_time(value, field="时间"):
    value = text(value)
    if not value or not re.search(r"[ T]\d{1,2}:\d{2}", value):
        raise InputError(f"{field} 缺少完整日期时间，请使用 YYYY-MM-DD HH:MM:SS。")
    try:
        result = datetime.fromisoformat(value.replace("/", "-").replace("Z", "+00:00"))
    except ValueError as exc:
        raise InputError(f"{field} 格式待核实。") from exc
    if result.tzinfo is None:
        result = result.replace(tzinfo=TZ)
    return result.astimezone(TZ)


def validate_rules(rules):
    if not isinstance(rules, dict) or rules.get("mode") != "report_only":
        raise InputError("本版本只支持 mode=report_only。")
    if rules.get("timezone") != "Asia/Shanghai":
        raise InputError("本流程使用 Asia/Shanghai 时区。")
    hours = rules.get("platform_wait_hours")
    if not isinstance(hours, dict) or not hours:
        raise InputError("platform_wait_hours 需要至少一个平台及小时数。")
    for name, number in list(hours.items()) + [(k, rules.get(k)) for k in ("near_deadline_hours", "historical_days", "max_snapshot_age_hours")]:
        if isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number) or number <= 0:
            raise InputError(f"规则 {name} 需要大于 0 的有限数值。")
    if not isinstance(rules.get("eligible_statuses"), list) or not rules["eligible_statuses"] or any(s not in set(STATUS.values()) - TERMINAL for s in rules["eligible_statuses"]):
        raise InputError("eligible_statuses 应指定已支持的未发货状态代码。")
    if not isinstance(rules.get("team_rules_confirmed"), bool):
        raise InputError("team_rules_confirmed 应为 true 或 false。")


def quantity(value):
    if value == "":
        return None
    try:
        number = float(value)
        if not math.isfinite(number) or number < 0 or not number.is_integer():
            return None
        return int(number)
    except (TypeError, ValueError):
        return None


def status_value(raw):
    if raw in STATUS:
        return STATUS[raw]
    found = {STATUS[token] for token in re.split(r"[\s,，;；]+", raw) if token in STATUS}
    return next(iter(found)) if len(found) == 1 else None


def split_tags(value):
    return {s.strip() for s in re.split(r"[,，;；|丨、\n]+", value) if s.strip()}


def order_key(row):
    if row.get("order_id"):
        identity = ["erp", row["order_id"]]
    elif row.get("online_id"):
        identity = ["online", row.get("platform", ""), row.get("shop", ""), row["online_id"]]
    else:
        identity = ["external", row.get("platform", ""), row.get("shop", ""), row["external_id"]]
    return hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()[:24]


def read_owners(path):
    if not path or not Path(path).exists():
        raise InputError("负责人映射文件不存在；使用 init 生成空表，未填写时订单进入待分派。")
    with Path(path).open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        required = {"平台", "店铺", "标签", "问题类型", "负责人"}
        if not required.issubset(set(reader.fieldnames or [])):
            raise InputError("负责人表需要列：平台,店铺,标签,问题类型,负责人。")
        rows = []
        for i, record in enumerate(reader, 2):
            if not any(text(v) for v in record.values()):
                continue
            entry = {k: text(record.get(k)) for k in required}
            if not entry["负责人"]:
                raise InputError(f"负责人表第 {i} 行缺少负责人。")
            rows.append(entry)
    return rows


def resolve_owner(case, owners):
    matches = []
    for rule in owners:
        pairs = [("平台", case["platform"]), ("店铺", case["shop"])]
        if any(rule[k] not in ("", "*", value) for k, value in pairs):
            continue
        if rule["标签"] not in ("", "*") and rule["标签"] not in case["tags"]:
            continue
        if rule["问题类型"] not in ("", "*") and rule["问题类型"] not in case["problems"] + [case["category"]]:
            continue
        specificity = sum(rule[k] not in ("", "*") for k in ("平台", "店铺", "标签", "问题类型"))
        matches.append((specificity, rule["负责人"]))
    if not matches:
        return "待分派", "unassigned"
    highest = max(score for score, _ in matches)
    names = {name for score, name in matches if score == highest}
    if len(names) != 1:
        return "负责人冲突：" + " / ".join(sorted(names)), "conflict"
    return next(iter(names)), "matched"


def classify_orders(rows, rules, owners, as_of, snapshot_at):
    validate_rules(rules)
    groups = defaultdict(list)
    for row in rows:
        groups[order_key(row)].append(row)
    stale = (as_of - snapshot_at).total_seconds() > rules["max_snapshot_age_hours"] * 3600
    result = []
    for key, items in groups.items():
        first = items[0]
        case = {
            "key": key,
            "order_id": first.get("order_id", ""),
            "online_id": first.get("online_id", ""),
            "external_id": first.get("external_id", ""),
            "display_id": first.get("external_id") or first.get("online_id") or first.get("order_id"),
            "platform": first.get("platform", ""), "shop": first.get("shop", ""),
            "tags": sorted(set().union(*(split_tags(i.get("tags", "")) for i in items))),
            "problems": sorted({i["problem"] for i in items if i.get("problem")}),
            "source_rows": [i["source_row"] for i in items],
            "items": items, "hours_waiting": None, "deadline": "", "urgency": "待核实时限",
            "category": "待核实", "action": "核对订单字段", "queue": "review", "notes": [],
            "state": "open", "owner": "待分派", "owner_status": "unassigned",
            "snapshot_stale": stale,
        }
        inconsistent = []
        for field in ("platform", "shop", "paid_at", "status"):
            values = {i.get(field, "") for i in items}
            if len(values) > 1:
                inconsistent.append(field)
        if inconsistent:
            case["notes"].append("同一订单明细的订单级字段不一致：" + ", ".join(inconsistent))
        elif not case["platform"] or not case["shop"]:
            case["notes"].append("平台或店铺缺失，先确认导出范围和字段映射。")
        elif case["platform"] not in rules["platform_wait_hours"]:
            case.update(queue="excluded", category="非纳管平台", action="核对纳管范围", state="out_of_scope")
        else:
            _classify_one(case, items, rules, as_of, snapshot_at)
        if stale:
            case["notes"].append("导出快照超过有效期；本次结果需要重新导出核对。")
            case.update(queue="review", category="待刷新快照", action="重新导出后复查", state="open")
        if not rules["team_rules_confirmed"]:
            case["notes"].append("当前使用待团队确认的规则。")
        case["owner"], case["owner_status"] = resolve_owner(case, owners)
        if case["queue"] == "action" and case["owner_status"] != "matched":
            case["queue"] = "unassigned"
        result.append(case)
    rank = {"已超时": 0, "临近截止": 1, "待核实时限": 2, "未到截止": 3, "不适用": 4}
    return sorted(result, key=lambda c: (rank.get(c["urgency"], 9), c["owner"], c["display_id"]))


def _classify_one(case, items, rules, as_of, snapshot_at):
    first = items[0]
    status = status_value(first.get("status", ""))
    case["status"] = status or first.get("status", "")
    if status in TERMINAL:
        case.update(queue="closed", category="已发货" if status == "Sent" else "已取消", state="closed", action="结束普通催发", urgency="不适用")
        return
    if status is None:
        case["notes"].append("订单状态未识别，先确认导出列和状态含义。")
        return
    if status not in rules["eligible_statuses"]:
        case.update(queue="excluded", category="非当前巡检状态", state="out_of_scope", action="本版只巡检配置中的订单状态")
        return
    try:
        paid = parse_time(first.get("paid_at", ""), "付款时间")
        if paid > snapshot_at:
            raise InputError("付款时间晚于导出快照时间。")
    except InputError as exc:
        case["notes"].append(str(exc))
        return
    hours = (as_of - paid).total_seconds() / 3600
    case["hours_waiting"] = round(hours, 2)
    case["paid_at"] = paid.isoformat()
    active, special_notes = [], []
    for row in items:
        item_status = row.get("item_status", "")
        refund = row.get("refund_status", "")
        if item_status in ITEM_TERMINAL or refund in REFUND_DONE:
            continue
        if refund in REFUND_PENDING or "退款" in row.get("problem", ""):
            special_notes.append("退款申请中，转售后核实")
        elif refund not in REFUND_CLEAR:
            special_notes.append("退款状态待确认：" + refund)
        qty = quantity(row.get("pending_qty", ""))
        if qty == 0:
            continue
        active.append(row)
    case["pending_items"] = active
    deadlines, invalid_deadline = [], False
    for row in active:
        if not row.get("deadline"):
            invalid_deadline = True
            continue
        try:
            deadlines.append(parse_time(row["deadline"], "最晚发货时间"))
        except InputError:
            invalid_deadline = True
    if deadlines:
        deadline = min(deadlines)
        case["deadline"] = deadline.isoformat()
        remaining = (deadline - as_of).total_seconds() / 3600
        case["urgency"] = "已超时" if remaining < 0 else "临近截止" if remaining <= rules["near_deadline_hours"] else "未到截止"
    if invalid_deadline:
        case["notes"].append("至少一个未履约明细的最晚发货时间缺失或格式待核实。")
        if case["urgency"] != "已超时":
            case["urgency"] = "待核实时限"
    if hours < rules["platform_wait_hours"][case["platform"]]:
        case.update(queue="waiting", category="未达提醒门槛", state="waiting", action="后续用新快照继续复查")
        return
    if any(row.get("duplicate_source_rows") and not row.get("item_id") for row in items):
        case["notes"].append("存在完全相同但无明细号的重复行，请核对是重复导出还是不同明细，待发数量暂不推断。")
        return
    if any(row.get("item_status", "") not in ITEM_PENDING | ITEM_TERMINAL for row in items):
        case["notes"].append("存在未识别的商品状态，请核对剩余履约明细。")
        return
    if not active:
        case.update(category="履约状态待确认", action="明细均无待发任务，但订单仍属异常；核对整单状态")
        return
    combined = " ".join(case["tags"] + case["problems"] + [i.get("remark", "") for i in items])
    if special_notes:
        case.update(category="售后核实", action="核对退款及剩余履约需求")
        case["notes"].extend(sorted(set(special_notes)))
        return
    if hours >= rules["historical_days"] * 24:
        case.update(queue="historical", category="历史积压", action="单独盘点历史单处置，不混入日常催发")
        return
    if "预售" in combined or "约定发货" in combined:
        case.update(category="预售/约定发货", action="核对约定期限及未发货原因")
        return
    if any(term in combined for term in SPECIAL):
        case.update(category="特殊单", action="按特殊单分工核实")
        return
    stock = defaultdict(list)
    for row in active:
        if not row.get("sku") or quantity(row.get("pending_qty", "")) is None or quantity(row.get("available_qty", "")) is None:
            case["notes"].append("商品编码、待发数量或可配货库存缺失/格式待核实。普通数量和总库存不会自动代替。")
            return
        stock[(row.get("warehouse", ""), row["sku"])].append(row)
    shortages = []
    for (warehouse, sku), group in stock.items():
        quantities = {quantity(i["available_qty"]) for i in group}
        if len(quantities) != 1:
            case["notes"].append(f"相同仓库/SKU 的可配货库存不一致：{sku}")
            return
        need = sum(quantity(i["pending_qty"]) for i in group)
        available = next(iter(quantities))
        if available < need:
            shortages.append({"sku": sku, "warehouse": warehouse, "pending_qty": need, "available_qty": available})
    case["shortages"] = shortages
    if shortages:
        case.update(queue="action", category="缺货", action="确认补货时间及平台发货期限")
    else:
        case.update(queue="action", category="库存足够仍未发", action="核对异常拦截和仓库处理进度")
