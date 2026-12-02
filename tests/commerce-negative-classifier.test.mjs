import assert from "node:assert/strict";
import test from "node:test";
import { classifyNegative } from "../plugins/naumi-enterprise/commerce-skills/naumi-tmall-review-monitor/scripts/negative-classifier.mjs";

const WORDS = ["没用", "没有效果", "无效", "假货", "破损", "过敏"];

test("past failures of other products do not make a positive review negative", () => {
  const result = classifyNegative(
    "以前用了很多别的产品都没用，这款产品给我治疗好了",
    WORDS,
  );
  assert.equal(result.negative, false);
});

test("a current negative conclusion is still negative", () => {
  const result = classifyNegative("以前用的产品没用，这款也没用", WORDS);
  assert.equal(result.negative, true);
  assert.deepEqual(result.matched, ["没用"]);
});

test("unrelated praise does not hide a product problem", () => {
  const result = classifyNegative("产品没用，但是客服态度很好", WORDS);
  assert.equal(result.negative, true);
});

test("praise for another product aspect does not hide an efficacy problem", () => {
  const result = classifyNegative("这款产品没用，但是包装和质量很好", WORDS);
  assert.equal(result.negative, true);
});

test("later efficacy can correct an early ambiguous conclusion", () => {
  const result = classifyNegative("一开始觉得没用，后来坚持使用真的有效", WORDS);
  assert.equal(result.negative, false);
});

test("strong concrete problems remain negative despite other praise", () => {
  const result = classifyNegative("包装破损，但是产品效果很好", WORDS);
  assert.equal(result.negative, true);
  assert.deepEqual(result.matched, ["包装破损"]);
});

test("a disproved suspicion is not treated as a negative review", () => {
  const result = classifyNegative("本来以为是假货，后来确认收到的是正品", WORDS);
  assert.equal(result.negative, false);
});

test("one weak lexicon word alone does not create a negative verdict", () => {
  const result = classifyNegative("退款这个功能在哪里操作", WORDS);
  assert.equal(result.negative, false);
  assert.equal(result.verdict, "neutral");
});

test("not having used the product is not the same as saying it is useless", () => {
  const result = classifyNegative("刚收到还没用，等使用后再来追评", WORDS);
  assert.equal(result.negative, false);
});

test("an explicit recommendation not to buy is a negative review", () => {
  const result = classifyNegative("用了三天没有改善，不建议购买", WORDS);
  assert.equal(result.negative, true);
  assert.ok(result.categories.includes("recommendation"));
  assert.equal(result.confidence, "high");
});

test("a negated concrete problem is not negative", () => {
  const result = classifyNegative("包装很好，没有破损，确认是正品", WORDS);
  assert.equal(result.negative, false);
});

test("an objective limitation is not automatically a negative review", () => {
  const result = classifyNegative("机身有点重，使用需要适应，整体还可以", WORDS);
  assert.equal(result.negative, false);
});

test("resolved service concern is not treated as a negative review", () => {
  const result = classifyNegative("一开始担心售后不处理，后来问题已经解决", WORDS);
  assert.equal(result.negative, false);
});

test("a clear final complaint about wasting money is negative", () => {
  const result = classifyNegative("不知道能起什么作用，白买了", WORDS);
  assert.equal(result.negative, true);
  assert.ok(result.categories.includes("overall"));
});

test("a clear complaint about misleading promotion is negative", () => {
  const result = classifyNegative("宣传说是专用品，收到后说明完全没提，有被忽悠的感觉", WORDS);
  assert.equal(result.negative, true);
  assert.ok(result.categories.includes("mismatch"));
});

test("a past wasted purchase does not taint praise for the current product", () => {
  const result = classifyNegative("以前买别的产品白买了，这款确实有效果", WORDS);
  assert.equal(result.negative, false);
});

test("an earlier ineffective medicine does not taint a later effective current product", () => {
  const result = classifyNegative(
    "吃了敏使朗无效，换了西比灵还是晕，上周买了这个耳石滴耳液，第二天头晕有改善，值得购买",
    WORDS,
  );
  assert.equal(result.negative, false);
});

test("failed treatment before buying the current product is not blamed on the current product", () => {
  const result = classifyNegative(
    "突发性的耳鸣还伴随着头晕，打了很多天的激素不管用，朋友推荐来的产品，试试这个滴耳液，查了是正品，而且确实是2类医疗器械产品",
    WORDS,
  );
  assert.equal(result.negative, false);
  assert.equal(result.verdict, "neutral");
});

test("a product bought after ineffective medicine remains neutral before use", () => {
  const result = classifyNegative(
    "吃药一直没有效果，所以买了这款产品，刚收到准备试试",
    WORDS,
  );
  assert.equal(result.negative, false);
});

test("a resolved refund issue is not kept as a negative or concern", () => {
  const result = classifyNegative(
    "客服开始不回复，后来已经给我退款处理好了",
    [...WORDS, "退款", "客服不回复"],
  );
  assert.equal(result.negative, false);
  assert.equal(result.verdict, "neutral");
});

test("an unresolved current product failure remains negative", () => {
  const result = classifyNegative(
    "这款产品用了十天还是不管用，客服也没有处理",
    WORDS,
  );
  assert.equal(result.negative, true);
});

test("a symptom that improved after using the product is not a product safety issue", () => {
  const result = classifyNegative(
    "之前耳朵总是红肿刺痛，用了这款滴耳液一周后红肿消退，刺痛也没了",
    WORDS,
  );
  assert.equal(result.negative, false);
  assert.equal(result.verdict, "neutral");
});

test("explicit absence of discomfort is not a safety issue", () => {
  const result = classifyNegative("这款滴耳液温和，不刺痛，也不会过敏", WORDS);
  assert.equal(result.negative, false);
});

test("an adverse reaction caused by the current product remains negative", () => {
  const result = classifyNegative("用了这款滴耳液后开始刺痛红肿，只能停用", WORDS);
  assert.equal(result.negative, true);
  assert.ok(result.categories.includes("safety"));
});

test("a nearby garbage dump is not an overall product complaint", () => {
  const result = classifyNegative(
    "家附近有个垃圾场天天很吵，耳朵一直难受，用了这款后很快缓解，效果不错",
    [...WORDS, "垃圾"],
  );
  assert.equal(result.negative, false);
});

test("not finishing or barely using the product does not mean it is useless", () => {
  assert.equal(classifyNegative("没用完症状就缓解了", WORDS).verdict, "neutral");
  assert.equal(classifyNegative("真没用几次就好了", WORDS).verdict, "neutral");
});

test("a standalone useless verdict with a failed function remains negative", () => {
  const result = classifyNegative("没用，不能止痒，价格还很高", WORDS);
  assert.equal(result.negative, true);
});

test("the phrase thanks to does not trigger the word loss", () => {
  const result = classifyNegative("多亏了这款滴耳液，现在已经恢复了", [...WORDS, "亏了"]);
  assert.equal(result.verdict, "neutral");
});

test("failed acupuncture does not taint a successful current medicine review", () => {
  const result = classifyNegative(
    "上班之后压力太大导致耳鸣，试过针灸但没什么用，这药目前用了差不多一盒，真的有用，耳鸣有所好转",
    WORDS,
  );
  assert.equal(result.negative, false);
  assert.equal(result.verdict, "neutral");
});

test("a current product that stopped working remains negative", () => {
  const result = classifyNegative("这款以前还有效，现在完全不管用", WORDS);
  assert.equal(result.negative, true);
});

test("an unrelated symptom improvement does not hide damaged packaging", () => {
  const result = classifyNegative("包装破损，但是用了产品后疼痛已经缓解了", WORDS);
  assert.equal(result.negative, true);
  assert.ok(result.categories.includes("quality"));
});

test("damaged skin before treatment is not damaged product packaging", () => {
  const result = classifyNegative(
    "外耳道皮肤破损感染，滴耳液用了几次后伤口愈合，效果很好",
    WORDS,
  );
  assert.equal(result.verdict, "neutral");
});
