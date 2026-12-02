import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { updateLedgers } from "../plugins/naumi-enterprise/commerce-skills/naumi-tmall-review-monitor/scripts/review-ledger.mjs";

function report(date, count, reviews) {
  return {
    run_at: `${date} 10:00:00`,
    items: [{
      item_id: "123456789012",
      product_title: "测试商品",
      product_image: "https://example.com/item.jpg",
      current_count: count,
      count_capped: false,
      page_status: "complete",
      status: "changed",
      recent_reviews: reviews,
      review_audit: { complete: true, requested_count: reviews.length, sort_status: "confirmed" },
    }],
  };
}

test("ledger keeps history and replaces the same-day snapshot", () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "tmall-ledger-"));
  try {
    updateLedgers(report("2026-09-03", 10, [{ content: "很好", sentiment: "neutral" }]), { outputDir });
    updateLedgers(report("2026-09-04", 12, [{
      content: "用了就坏了",
      review_date: "2026-09-04",
      sentiment: "negative",
      kind: "review",
      classification: { categories: ["quality"], confidence: "high" },
    }]), { outputDir });
    const latest = updateLedgers(report("2026-09-04", 13, [{ content: "现在正常", sentiment: "neutral" }]), { outputDir })[0];
    const csv = fs.readFileSync(latest.csv, "utf8");
    assert.match(path.basename(latest.csv), /^123456789012-测试商品-2026-09-04\.csv$/);
    assert.match(csv, /2026-09-03/);
    assert.match(csv, /2026-09-04/);
    assert.match(csv, /,13,平台当前显示值,1,1,本次查看范围未发现差评,0,/);
    assert.doesNotMatch(csv, /用了就坏了/);
    assert.equal((csv.match(/2026-09-04/g) ?? []).length, 1);
    assert.ok(fs.existsSync(latest.xlsx));
  } finally {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
});

test("failed collection never writes a long-term ledger row", () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "tmall-ledger-failed-"));
  try {
    const failed = report("2026-09-04", null, []);
    failed.items[0].page_status = "error";
    failed.items[0].status = "error";
    assert.deepEqual(updateLedgers(failed, { outputDir }), []);
    assert.deepEqual(fs.readdirSync(outputDir), []);
  } finally {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
});

test("ledger neutralizes spreadsheet and markdown injection and labels capped counts", () => {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "tmall-ledger-safe-"));
  try {
    const unsafe = report("2026-09-04", 100, [{
      content: "=HYPERLINK(\"https://invalid.example\",\"点击\") <script>alert(1)</script>",
      review_date: "2026-09-04",
      sentiment: "negative",
      classification: { categories: ["quality"], confidence: "high" },
    }]);
    unsafe.items[0].count_capped = true;
    const result = updateLedgers(unsafe, { outputDir })[0];
    const csv = fs.readFileSync(result.csv, "utf8");
    const markdown = fs.readFileSync(result.markdown, "utf8");
    assert.match(csv, /100\+,平台前台截断值/);
    assert.match(csv, /'=HYPERLINK/);
    assert.doesNotMatch(markdown, /<script>/);
    assert.match(markdown, /&lt;script&gt;/);
  } finally {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
});
