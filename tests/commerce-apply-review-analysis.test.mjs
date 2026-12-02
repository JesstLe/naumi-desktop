import assert from "node:assert/strict";
import test from "node:test";
import { applyAnalysis } from "../plugins/naumi-enterprise/commerce-skills/naumi-tmall-review-monitor/scripts/apply-review-analysis.mjs";

test("agent semantic analysis is persisted into the report", () => {
  const report = {
    items: [{
      item_id: "123456",
      recent_reviews: [{ review_hash: "abc", content: "一般", sentiment: "neutral", classification: {} }],
      review_audit: { complete: true, negative_count: 0, concern_count: 0, has_negative: false },
    }],
  };
  const analysis = {
    items: [{
      item_id: "123456",
      reviews: [{ review_hash: "abc", sentiment: "negative", severity: "medium", issues: ["效果问题"], summary: "买家明确表示体验不佳" }],
    }],
  };
  const result = applyAnalysis(report, analysis);
  assert.equal(result.items[0].recent_reviews[0].sentiment, "negative");
  assert.equal(result.items[0].review_audit.analysis_source, "agent_semantic");
  assert.equal(result.items[0].review_audit.negative_count, 1);
  assert.equal(result.items[0].review_audit.has_negative, true);
});
