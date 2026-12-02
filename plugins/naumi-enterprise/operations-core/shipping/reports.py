"""Portable plain-text/JSON and light HTML reports. No messages are sent."""
from __future__ import annotations

import html
import json
from collections import Counter
from pathlib import Path

QUEUES = {
    "action": "按负责人催办", "unassigned": "待分派", "review": "待核实",
    "historical": "历史积压", "waiting": "未达门槛", "closed": "已结束", "excluded": "非当前范围",
}


def md_escape(value):
    return str(value if value is not None else "").replace("\\", "\\\\").replace("|", "\\|").replace("\r", " ").replace("\n", " ").replace("<", "&lt;").replace(">", "&gt;").replace("`", "'").replace("[", "\\[").replace("]", "\\]")


def render_report(report):
    metadata = report["metadata"]
    cases = report["cases"]
    counts = Counter(c["queue"] for c in cases)
    label = "演示数据 · " if metadata["demo"] else ""
    title = label + "聚水潭未发货巡检清单"
    state = "规则已由团队确认" if metadata["team_rules_confirmed"] else "规则待团队确认"
    lines = [f"# {title}", "", f"- 核对时刻：{metadata['as_of']}", f"- 导出快照：{metadata['snapshot_at']}", f"- 批次：{md_escape(metadata['batch'])}", f"- 数据范围：{md_escape(metadata['scope'])}", f"- 规则状态：{state}", "- 本次只生成清单；消息发送数：0。", "", "## 汇总", ""]
    lines += [f"- {label_}：{counts.get(queue, 0)} 单" for queue, label_ in QUEUES.items()]
    lines += [f"- 待检查原始行：{len(report['source']['invalid_rows'])} 行", f"- 重复原始行：{report['source']['exact_duplicate_rows']} 行", f"- 本次未出现的历史未结事项：{report['history']['unseen_open_cases']} 单（没有自动结案）", ""]
    html_sections = []
    for queue, queue_label in QUEUES.items():
        selected = [c for c in cases if c["queue"] == queue]
        if not selected:
            continue
        lines += [f"## {queue_label}", "", "| 负责人 | 回查单号 | 平台 / 店铺 | 已付款小时 | 时限 | 原因 | 处理建议 |", "|---|---|---|---:|---|---|---|"]
        trs, footnotes = [], []
        for c in selected:
            values = [c["owner"], c["display_id"], c["platform"] + " / " + c["shop"], c["hours_waiting"] if c["hours_waiting"] is not None else "待核实", c["urgency"] + (" · " + c["deadline"] if c["deadline"] else ""), c["category"], c["action"]]
            lines.append("| " + " | ".join(md_escape(v) for v in values) + " |")
            detail = "；".join(c["notes"])
            items = c.get("pending_items", c["items"])
            products = "；".join((i.get("product") or i.get("sku") or "商品待核实") + " × " + (i.get("pending_qty") or "?") for i in items)
            notes = []
            if c.get("previous_snapshot_ignored"):
                notes.append("当前快照较旧或已过期，台账保持此前有效记录")
            elif c.get("seen_before"):
                notes.append("此前已出现")
            notes += [detail, products]
            trs.append("<tr>" + "".join(f"<td>{html.escape(str(v))}</td>" for v in values) + "</tr>" + "<tr class='detail'><td colspan='7'>" + html.escape("；".join(n for n in notes if n)) + "</td></tr>")
            if detail:
                footnotes.append(f"- {md_escape(c['display_id'])}：{md_escape(detail)}")
        lines.append("")
        lines.extend(footnotes)
        lines.append("")
        html_sections.append(f"<section><h2>{queue_label} <small>{len(selected)}</small></h2><div class='scroll'><table><thead><tr>" + "".join(f"<th>{h}</th>" for h in ["负责人", "回查单号", "平台 / 店铺", "已付款小时", "时限", "原因", "处理建议"]) + "</tr></thead><tbody>" + "".join(trs) + "</tbody></table></div></section>")
    if report["source"]["invalid_rows"]:
        lines += ["## 待检查原始行", ""]
        lis = []
        for bad in report["source"]["invalid_rows"]:
            lines.append(f"- 第 {bad['source_row']} 行：{md_escape(bad['reason'])}")
            lis.append(f"<li>第 {bad['source_row']} 行：{html.escape(bad['reason'])}</li>")
        html_sections.append("<section><h2>待检查原始行</h2><ul>" + "".join(lis) + "</ul></section>")
    lines += ["", "## 使用说明", "", "本清单依据本次导出快照生成。未出现在筛选结果中的旧单不自动关闭；负责人缺失保持待分派。完整明细及原始行号见 report.json。", ""]
    cards = "".join(f"<div class='card'><span>{value}</span><strong>{counts.get(key, 0)}</strong></div>" for key, value in QUEUES.items())
    page = f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{html.escape(title)}</title>
<style>body{{margin:0;background:#f5f7fb;color:#223044;font:14px/1.6 system-ui,'Microsoft YaHei',sans-serif}}main{{max-width:1500px;margin:auto;padding:28px}}h1{{font-size:24px;margin:0 0 10px}}h2{{font-size:18px;margin:0 0 12px}}small{{color:#657489;font-size:13px}}.meta{{color:#64748b;margin-bottom:20px}}.cards{{display:flex;gap:12px;flex-wrap:wrap;margin:20px 0}}.card{{background:#fff;border:1px solid #e4eaf2;border-radius:10px;padding:12px 18px;min-width:100px}}.card span{{display:block;color:#64748b}}.card strong{{font-size:25px}}section{{background:#fff;border:1px solid #e4eaf2;border-radius:12px;padding:18px;margin:18px 0}}.scroll{{overflow:auto}}table{{border-collapse:collapse;width:100%;min-width:980px}}th{{text-align:left;background:#f3f6fb;color:#45566e;font-size:12px}}th,td{{padding:10px 12px;border-bottom:1px solid #e9edf3;vertical-align:top}}td:nth-child(2){{font-variant-numeric:tabular-nums;white-space:nowrap}}.detail td{{font-size:12px;color:#6b7280;padding-top:0;overflow-wrap:anywhere}}.notice{{padding:10px 14px;background:#fff7e8;color:#755117;border-radius:8px}}footer{{color:#64748b;font-size:12px}}@media(max-width:600px){{main{{padding:15px}}h1{{font-size:20px}}}}</style></head>
<body><main><h1>{html.escape(title)}</h1><div class="meta">快照 {html.escape(metadata['snapshot_at'])} · 核对 {html.escape(metadata['as_of'])} · {html.escape(metadata['scope'])} / {html.escape(metadata['batch'])}</div><div class="notice">{state} · 只生成清单，消息发送数 0。</div><div class="cards">{cards}</div>{''.join(html_sections)}<footer>未出现在本次筛选结果中的旧单不自动结案。完整明细及原始行号见 report.json。</footer></main></body></html>"""
    return "\n".join(lines), page


def write_report(directory, report):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    markdown, page = render_report(report)
    outputs = {"催办清单.md": markdown, "催办清单.html": page, "report.json": json.dumps(report, ensure_ascii=False, indent=2)}
    for name, content in outputs.items():
        path = directory / name
        path.write_text(content, encoding="utf-8")
        if path.read_text(encoding="utf-8") != content:
            raise OSError(f"报告回读不一致：{path}")
    return {"markdown": str((directory / "催办清单.md").resolve()), "html": str((directory / "催办清单.html").resolve()), "json": str((directory / "report.json").resolve())}
