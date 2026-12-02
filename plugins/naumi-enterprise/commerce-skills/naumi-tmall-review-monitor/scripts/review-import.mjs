#!/usr/bin/env node

import { createHash } from "node:crypto";
import fs from "node:fs";
import {commerceDirectory} from "../../../commerce-data.js";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateItemId } from "./common.mjs";
import { classifyNegative } from "./negative-classifier.mjs";
import { parseCsv, updateLedgers } from "./review-ledger.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FIELD_ALIASES = {
  itemId: ["商品ID", "商品id", "item_id", "itemId"],
  title: ["商品名称", "产品名称", "product_title", "title"],
  image: ["商品主图", "产品图片", "product_image", "image"],
  count: ["评论总数", "评论数量", "current_count", "review_count"],
  content: ["评论内容", "评价内容", "content", "review"],
  date: ["评论日期", "评价日期", "review_date", "created_at"],
  kind: ["评论类型", "评价类型", "kind"],
  reply: ["商家回复", "reply"],
};

function field(row, aliases) {
  for (const alias of aliases) {
    const value = row?.[alias];
    if (value !== undefined && value !== null && String(value).trim() !== "") return String(value).trim();
  }
  return "";
}

function parseCount(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d+)(\+)?$/);
  if (!match) throw new Error(`评论总数必须是非负整数或“数字+”：${text || "空值"}`);
  return { value: Number(match[1]), capped: Boolean(match[2]) };
}

function reviewHash(itemId, review) {
  return createHash("sha256")
    .update([itemId, review.review_date, review.kind, review.content].join("\n"))
    .digest("hex");
}

function localDate() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeRowsInput(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.rows)) return value.rows;
  if (Array.isArray(value?.items)) {
    return value.items.flatMap((item) => {
      const reviews = Array.isArray(item.recent_reviews) ? item.recent_reviews : [];
      if (!reviews.length) {
        return [{
          item_id: item.item_id,
          product_title: item.product_title,
          product_image: item.product_image,
          current_count: item.current_count,
        }];
      }
      return reviews.map((review) => ({
        item_id: item.item_id,
        product_title: item.product_title,
        product_image: item.product_image,
        current_count: item.current_count,
        content: review.content,
        review_date: review.review_date ?? review.created_at,
        kind: review.kind,
        reply: review.reply,
      }));
    });
  }
  throw new Error("JSON 必须是行数组、包含 rows 数组，或包含 items 数组的巡检报告");
}

export function readImportRows(inputPath) {
  const text = fs.readFileSync(inputPath, "utf8").replace(/^\uFEFF/, "");
  if (path.extname(inputPath).toLowerCase() === ".json") return normalizeRowsInput(JSON.parse(text));
  return parseCsv(text);
}

export function buildImportedReport(rows, {
  reviewLimit,
  runDate = localDate(),
  negativeWords = [],
  sourceName = "file",
} = {}) {
  const limit = Number(reviewLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("--review-limit 必须是 1 到 100 的整数");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(runDate)) throw new Error("--date 必须是 YYYY-MM-DD");
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("导入文件没有数据行");

  const groups = new Map();
  for (const row of rows) {
    const itemId = validateItemId(field(row, FIELD_ALIASES.itemId));
    const count = parseCount(field(row, FIELD_ALIASES.count));
    const current = groups.get(itemId) ?? {
      itemId,
      title: "",
      image: "",
      count,
      reviews: [],
    };
    if (current.count.value !== count.value || current.count.capped !== count.capped) {
      throw new Error(`商品 ${itemId} 的评论总数不一致`);
    }
    current.title ||= field(row, FIELD_ALIASES.title);
    current.image ||= field(row, FIELD_ALIASES.image);
    const content = field(row, FIELD_ALIASES.content);
    if (content) {
      const classification = classifyNegative(content, negativeWords);
      const review = {
        content,
        review_date: field(row, FIELD_ALIASES.date),
        kind: /追评|append/i.test(field(row, FIELD_ALIASES.kind)) ? "append" : "review",
        reply: field(row, FIELD_ALIASES.reply),
        sentiment: classification.verdict,
        classification,
      };
      review.review_hash = reviewHash(itemId, review);
      current.reviews.push(review);
    }
    groups.set(itemId, current);
  }

  const items = [...groups.values()].map((group) => {
    const reviews = group.reviews
      .sort((a, b) => String(b.review_date).localeCompare(String(a.review_date), "zh-CN"))
      .slice(0, limit);
    const negatives = reviews.filter((review) => review.sentiment === "negative");
    const concerns = reviews.filter((review) => review.sentiment === "concern");
    return {
      item_id: group.itemId,
      product_title: group.title || "未提供商品名称",
      product_image: group.image || null,
      previous_count: null,
      current_count: group.count.value,
      count_capped: group.count.capped,
      page_status: "complete",
      count_source: null,
      status: "ok",
      data_source: "file_import",
      new_reviews: [],
      recent_reviews: reviews,
      review_audit: {
        sort_mode: "time",
        sort_status: group.reviews.every((review) => review.review_date) ? "confirmed" : "unverified",
        requested_count: limit,
        reviewed_count: reviews.length,
        complete: reviews.length >= limit,
        has_negative: negatives.length > 0 ? true : reviews.length >= limit ? false : null,
        negative_count: negatives.length,
        concern_count: concerns.length,
        analysis_source: "rule_import",
      },
    };
  });

  return {
    run_at: `${runDate} 00:00:00`,
    data_source: sourceName,
    items,
    summary: {
      total: items.length,
      changed: 0,
      page_incomplete: 0,
      item_unavailable: 0,
      errors: 0,
      new_reviews_total: 0,
      negative_items: items.filter((item) => item.review_audit.has_negative === true).length,
      negative_reviews_recent: items.reduce((sum, item) => sum + item.review_audit.negative_count, 0),
      stopped_by_verification: false,
    },
  };
}

export function importReviewFile(inputPath, {
  reviewLimit,
  runDate,
  ledgerDir,
  outputPath,
  lexiconPath = path.join(ROOT, "config", "negative-lexicon.json"),
} = {}) {
  const words = JSON.parse(fs.readFileSync(lexiconPath, "utf8")).words ?? [];
  const report = buildImportedReport(readImportRows(inputPath), {
    reviewLimit,
    runDate,
    negativeWords: words,
    sourceName: path.basename(inputPath),
  });
  const resolvedOutput = path.resolve(outputPath ?? path.join(commerceDirectory("reports"), "last-import-report.json"));
  fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });
  fs.writeFileSync(resolvedOutput, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const ledgers = updateLedgers(report, { outputDir: ledgerDir ? path.resolve(ledgerDir) : undefined });
  return { ok: true, mode: "offline_import", report_path: resolvedOutput, report, ledgers };
}

function main() {
  const { values } = parseArgs({
    options: {
      input: { type: "string" },
      "review-limit": { type: "string" },
      date: { type: "string" },
      output: { type: "string" },
      "ledger-dir": { type: "string" },
    },
  });
  if (!values.input) throw new Error("必须提供 --input CSV 或 JSON 文件");
  const result = importReviewFile(path.resolve(values.input), {
    reviewLimit: values["review-limit"],
    runDate: values.date,
    outputPath: values.output,
    ledgerDir: values["ledger-dir"],
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`[review-import] ${error.message}\n`);
    process.exitCode = 1;
  }
}
