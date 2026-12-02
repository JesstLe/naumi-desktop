#!/usr/bin/env node

import fs from "node:fs";
import {commerceDirectory} from "../../../commerce-data.js";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { updateLedgers } from "./review-ledger.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED_SENTIMENTS = new Set(["negative", "concern", "neutral"]);
const ALLOWED_SEVERITIES = new Set(["high", "medium", "low", ""]);

export function applyAnalysis(report, analysis) {
  if (!Array.isArray(report?.items)) throw new Error("采集报告缺少 items 数组");
  if (!Array.isArray(analysis?.items)) throw new Error("语义复核文件缺少 items 数组");
  const byItem = new Map(analysis.items.map((item) => [String(item.item_id), item]));
  for (const item of report.items) {
    const itemAnalysis = byItem.get(String(item.item_id));
    if (!itemAnalysis) continue;
    const byHash = new Map((itemAnalysis.reviews ?? []).map((review) => [String(review.review_hash), review]));
    for (const review of item.recent_reviews ?? []) {
      const override = byHash.get(String(review.review_hash));
      if (!override) continue;
      if (!ALLOWED_SENTIMENTS.has(override.sentiment)) throw new Error(`不支持的 sentiment：${override.sentiment}`);
      const severity = override.severity ?? "";
      if (!ALLOWED_SEVERITIES.has(severity)) throw new Error(`不支持的 severity：${severity}`);
      review.sentiment = override.sentiment;
      review.severity = severity || null;
      review.issues = Array.isArray(override.issues) ? override.issues.join(",") : String(override.issues ?? "");
      review.analysis_summary = String(override.summary ?? "");
      review.analysis_source = "agent_semantic";
      review.classification = {
        ...(review.classification ?? {}),
        verdict: override.sentiment,
        reason: String(override.summary ?? review.classification?.reason ?? "Agent 语义复核"),
        categories: Array.isArray(override.issues) ? override.issues : review.classification?.categories ?? [],
      };
    }
    const reviews = item.recent_reviews ?? [];
    const negatives = reviews.filter((review) => review.sentiment === "negative");
    const concerns = reviews.filter((review) => review.sentiment === "concern");
    item.review_audit = {
      ...(item.review_audit ?? {}),
      analysis_source: "agent_semantic",
      negative_count: negatives.length,
      concern_count: concerns.length,
      has_negative: negatives.length > 0 ? true : item.review_audit?.complete === true ? false : null,
    };
  }
  return report;
}

function main() {
  const { values } = parseArgs({
    options: {
      report: { type: "string" },
      analysis: { type: "string" },
      output: { type: "string" },
      "ledger-dir": { type: "string" },
    },
  });
  if (!values.analysis) throw new Error("必须提供 --analysis 语义复核 JSON");
  const reportPath = path.resolve(values.report ?? path.join(commerceDirectory("reports"), "last-report.json"));
  const analysisPath = path.resolve(values.analysis);
  const outputPath = path.resolve(values.output ?? path.join(commerceDirectory("reports"), "last-report.analyzed.json"));
  const analyzed = applyAnalysis(
    JSON.parse(fs.readFileSync(reportPath, "utf8")),
    JSON.parse(fs.readFileSync(analysisPath, "utf8"))
  );
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, `${JSON.stringify(analyzed, null, 2)}\n`, "utf8");
  const outputDir = values["ledger-dir"] ? path.resolve(values["ledger-dir"]) : undefined;
  const ledgers = updateLedgers(analyzed, { outputDir });
  process.stdout.write(`${JSON.stringify({ ok: true, analyzed_report: outputPath, ledgers }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`[apply-review-analysis] ${error.message}\n`);
    process.exitCode = 1;
  }
}
