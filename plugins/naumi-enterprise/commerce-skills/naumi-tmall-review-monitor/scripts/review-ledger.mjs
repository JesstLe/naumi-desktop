#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import {commerceDirectory} from "../../../commerce-data.js";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HEADERS = [
  "统计日期",
  "商品ID",
  "商品名称",
  "商品主图",
  "评论总数",
  "评论数量口径",
  "本次要求查看条数",
  "本次实际查看条数",
  "差评结论",
  "本次查看范围差评数量",
  "差评内容",
  "评论日期",
  "评论类型",
  "问题类型",
  "严重程度",
  "商家回复",
  "判断来源",
  "采集状态",
  "时间排序状态",
  "采集完整性",
];

function safeFilePart(value, fallback) {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
  return (cleaned || fallback).slice(0, 70);
}

function csvCell(value) {
  let text = String(value ?? "");
  if (typeof value === "string" && /^[\t\r\n ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell.length || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  if (rows.length === 0) return [];
  const headers = rows[0];
  return rows.slice(1).filter((values) => values.some(Boolean)).map((values) =>
    Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]))
  );
}

function writeCsv(filePath, rows) {
  const lines = [HEADERS.map(csvCell).join(",")];
  for (const row of rows) lines.push(HEADERS.map((header) => csvCell(row[header])).join(","));
  fs.writeFileSync(filePath, `\uFEFF${lines.join("\r\n")}\r\n`, "utf8");
}

function markdownCell(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("|", "\\|")
    .replace(/[\r\n]+/g, " ");
}

function writeMarkdown(filePath, rows, item, date) {
  const lines = [
    `# ${item.item_id}-${item.product_title || "未采集到商品名称"}-${date}`,
    "",
    "",
    "| 日期 | 商品ID | 商品名称 | 评论总数 | 实际查看 | 差评结论 | 范围内差评数 | 差评内容 | 评论日期 | 状态 |",
    "| --- | --- | --- | ---: | ---: | --- | ---: | --- | --- | --- |",
  ];
  for (const row of rows) {
    lines.push(`| ${markdownCell(row.统计日期)} | ${markdownCell(row.商品ID)} | ${markdownCell(row.商品名称)} | ${markdownCell(row.评论总数)} | ${markdownCell(row.本次实际查看条数)} | ${markdownCell(row.差评结论)} | ${markdownCell(row.本次查看范围差评数量)} | ${markdownCell(row.差评内容)} | ${markdownCell(row.评论日期)} | ${markdownCell(row.采集状态)} |`);
  }
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function latestLedger(outputDir, itemId, currentCsv) {
  if (!fs.existsSync(outputDir)) return null;
  if (fs.existsSync(currentCsv)) return currentCsv;
  return fs.readdirSync(outputDir)
    .filter((name) => name.startsWith(`${itemId}-`) && name.endsWith(".csv"))
    .map((name) => path.join(outputDir, name))
    .map((filePath) => ({ filePath, date: /-(\d{4}-\d{2}-\d{2})\.csv$/i.exec(filePath)?.[1] ?? "0000-00-00" }))
    .sort((a, b) => b.date.localeCompare(a.date, "en"))[0]?.filePath ?? null;
}

function normalizeHistoryRow(row) {
  return {
    ...row,
    本次要求查看条数: row.本次要求查看条数 || row.本次查看条数 || "",
    本次实际查看条数: row.本次实际查看条数 || row.本次查看条数 || "",
    差评结论: row.差评结论 || (Number(row.差评数量) > 0 ? "发现差评" : "历史记录未标明范围"),
    本次查看范围差评数量: row.本次查看范围差评数量 || row.差评数量 || 0,
    判断来源: row.判断来源 || "历史版本",
    时间排序状态: row.时间排序状态 || "历史版本未记录",
  };
}

function dailyRows(item, date) {
  const reviews = Array.isArray(item.recent_reviews) ? item.recent_reviews : [];
  const negatives = reviews.filter((review) => review.sentiment === "negative");
  const complete = item.review_audit?.complete === true;
  const requested = item.review_audit?.requested_count ?? reviews.length;
  const negativeConclusion = negatives.length > 0
    ? "发现差评"
    : complete
      ? "本次查看范围未发现差评"
      : "未确认";
  const base = {
    统计日期: date,
    商品ID: item.item_id,
    商品名称: item.product_title || "未采集到商品名称",
    商品主图: item.product_image || "",
    评论总数: item.count_capped ? `${item.current_count ?? 100}+` : item.current_count ?? "未知",
    评论数量口径: item.count_capped ? "平台前台截断值，不是精确总数" : item.current_count == null ? "未采集到" : "平台当前显示值",
    本次要求查看条数: requested,
    本次实际查看条数: reviews.length,
    差评结论: negativeConclusion,
    本次查看范围差评数量: negatives.length,
    判断来源: item.review_audit?.analysis_source === "agent_semantic" ? "Agent语义复核" : "规则初判",
    采集状态: item.data_source === "file_import" ? "文件导入" : item.status ?? item.page_status ?? "未知",
    时间排序状态: item.review_audit?.sort_status ?? "未运行",
    采集完整性: complete ? "完整" : "未确认完整",
  };
  if (negatives.length === 0) {
    return [{ ...base, 差评内容: "", 评论日期: "", 评论类型: "", 问题类型: "", 严重程度: "", 商家回复: "" }];
  }
  return negatives.map((review) => ({
    ...base,
    差评内容: review.content,
    评论日期: review.review_date ?? "",
    评论类型: review.kind === "append" ? "追评" : "主评",
    问题类型: (review.classification?.categories ?? []).join("、"),
    严重程度: review.severity ?? review.classification?.confidence ?? "",
    商家回复: review.reply ?? "",
  }));
}

export function defaultLedgerDir(){return commerceDirectory("reviews");}

export function updateLedgers(report, { outputDir = defaultLedgerDir() } = {}) {
  if (!report || !Array.isArray(report.items)) throw new Error("输入报告缺少 items 数组");
  const date = String(report.run_at ?? new Date().toISOString()).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("报告日期格式不正确");
  fs.mkdirSync(outputDir, { recursive: true });
  const outputs = [];

  for (const item of report.items) {
    if (!item?.item_id) continue;
    if (item.page_status !== "complete" || item.current_count == null) continue;
    const title = safeFilePart(item.product_title, "未采集到商品名称");
    const baseName = `${item.item_id}-${title}-${date}`;
    const csvPath = path.join(outputDir, `${baseName}.csv`);
    const markdownPath = path.join(outputDir, `${baseName}.md`);
    const xlsxPath = path.join(outputDir, `${baseName}.xlsx`);
    const previous = latestLedger(outputDir, item.item_id, csvPath);
    const history = previous
      ? parseCsv(fs.readFileSync(previous, "utf8").replace(/^\uFEFF/, "")).map(normalizeHistoryRow)
      : [];
    const retained = history.filter((row) => !(row.商品ID === item.item_id && row.统计日期 === date));
    const rows = [...retained, ...dailyRows(item, date)].sort((a, b) =>
      String(a.统计日期).localeCompare(String(b.统计日期), "zh-CN")
    );
    writeCsv(csvPath, rows);
    writeMarkdown(markdownPath, rows, item, date);
    const xlsxResult = spawnSync(process.execPath, [path.join(ROOT, "scripts", "review-ledger-xlsx.mjs"), "--input", csvPath, "--output", xlsxPath], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 5 * 1024 * 1024,
    });
    const xlsxReady = xlsxResult.status === 0 && fs.existsSync(xlsxPath);
    outputs.push({
      item_id: item.item_id,
      product_title: item.product_title ?? null,
      date,
      csv: csvPath,
      markdown: markdownPath,
      xlsx: xlsxReady ? xlsxPath : null,
      ...(xlsxReady ? {} : { xlsx_warning: (xlsxResult.stderr || xlsxResult.stdout || "当前环境没有可用的 Excel 运行时").trim() }),
      history_rows: rows.length,
    });
  }
  return outputs;
}

async function main() {
  const { values } = parseArgs({ options: { input: { type: "string" }, "output-dir": { type: "string" } } });
  const inputPath = path.resolve(values.input ?? path.join(ROOT, "data", "last-report.json"));
  const report = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const outputDir = values["output-dir"] ? path.resolve(values["output-dir"]) : undefined;
  process.stdout.write(`${JSON.stringify({ ok: true, ledgers: updateLedgers(report, { outputDir }) }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`[review-ledger] ${error.message}\n`);
    process.exitCode = 1;
  });
}
