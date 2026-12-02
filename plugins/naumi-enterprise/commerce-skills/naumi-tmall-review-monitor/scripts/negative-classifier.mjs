// 评价判定采用“明确问题 + 语境 + 最终结论”的组合证据。
// 词库只提供风险线索，单个普通词命中不会直接判成差评。

const CONTEXT_MARKERS = /(以前|之前|过去|原来|曾经|一开始|最初|别的|其他|多款|多种|上一款|上一个|之前买的|用过的|有人说|听说|评论说|看到.*说|本来以为|原以为|以为|担心|害怕|怕)/;
const CURRENT_PRODUCT = /(这款|这个|这药|本品|该产品|这个产品|这件|它|现在用的|这次买的|收到的)/;
const CORRECTION_MARKERS = /(但|但是|不过|可是|然而|却|反而|后来|之后|结果|没想到|现在|实际|其实|事实|最终|最后|才发现|证明)/;
const SWITCH_TO_CURRENT = /(?:后来|之后|上周|这次|接着|随后|然后)?[^，。！？；;]{0,24}(?:买了|换成|改用|试了|用了|滴了)(?:这款|这个|本品|该产品)/;
const INTRODUCE_CURRENT_PRODUCT = /(?:所以|于是|后来|之后|这次|朋友|医生|同事|家人|看到评价|看了评价)?[^，。！？；;]{0,24}(?:(?:推荐|买|购买|入手|选择|试试|准备试|刚收到|用了?|使用|滴了?)[^，。！？；;]{0,16}(?:这款|这个|这药|本品|该产品|产品|滴耳液|药|器械)|(?:这款|这个|这药|本品|该产品|产品|这药水|滴耳液)[^，。！？；;]{0,16}(?:用了?|使用|滴了?))/;
const PREVIOUS_TREATMENT = /(?:吃了?|服了?|打了?|输了?|试过|用过|使用过)[^，。！？；;]{0,24}(?:药|激素|针|液|方法|办法)[^，。！？；;]{0,10}$/;
const POSITIVE_OUTCOME = /(有效|有用|管用|见效|效果.{0,4}(好|明显)|改善|缓解|治好|恢复|好用|不错|满意|推荐|值得|正品|质量.{0,3}好|问题.{0,4}(解决|处理好)|已经解决)/;
const POSITIVE_BY_CATEGORY = {
  efficacy: /(有效|有用|管用|见效|效果.{0,4}(好|明显)|改善|缓解|治好|治疗.{0,3}好|恢复|好用)/,
  authenticity: /(正品|不是假货|确认.{0,6}(为|是)?正品)/,
  service: /(问题.{0,4}(解决|处理好)|已经解决|客服.{0,6}(解决|处理好))/,
};
const NO_PROBLEM_PREFIX = /(?:没有|没|未|并未|不是|并非|从未|无|不(?:会|再|太|怎么|容易|觉得|感觉|算)?)(?:出现|发现|收到|发生|遇到|感觉|觉得|存在|引发|导致|造成)?[^，。！？；;,.]{0,6}$/;
const POSITIVE_PROBLEM_PREFIX = /(?:缓解|减轻|消除|改善|治好|解决|抗|防止|避免)[^，。！？；;,.]{0,4}$/;
const NOT_USED_YET = /(还没用|尚未使用|没有用过|没用过|暂时没用|刚收到还没用|没用完|没用几次|没用多久|没用(?:这款|这个|本品|该产品)?之前|没用只前)/;
const RESOLVED_SERVICE_OUTCOME = /(?:后来|之后|最终|已经|已)?[^，。！？；;]{0,20}(?:解决了?|处理好(?:了)?|处理完(?:了)?|退款成功|钱已退回|已经到账|补发了?|换新了?)/;
const RESOLVED_HEALTH_OUTCOME = /(?:后来|之后|最终|已经|已)?[^，。！？；;]{0,20}(?:消失了?|消退了?|减轻了?|缓解了?|恢复了?|康复了?|痊愈了?|不见了?|没了|不再|不会了)/;
const CONDITIONAL_PROBLEM = /(?:如果|要是|不然|否则)[^，。！？；;]{0,36}$/;

const ISSUE_RULES = [
  {
    category: "quality",
    label: "质量/做工",
    regex: /(质量(?:很|太|真)?差|劣质|做工粗糙|偷工减料|(?:包装|商品|产品|收到的|瓶子|药液|药水|快递|外盒|盒子|到货|收到|拆开)[^，。！？；;]{0,8}(?:破损|损坏|异味)|坏了|开裂|漏液|发霉|过期|缺件|少发|刺鼻)/g,
  },
  {
    category: "efficacy",
    label: "效果问题",
    regex: /(没有效果|毫无效果|无效|不管用|不起作用|完全没用|没什么用|一点用都没有|没用(?=(?:\s|，|。|！|!|；|;)*(?:不能|也不能|还不能|而且|还|依然|仍然))|(?:这款(?:产品)?|这个(?:产品)?|本品|该产品|当前产品|这件|它|产品)\s*(?:也|真|完全|一点都)?没用|(?:用了|使用后|用过)\s*[^，。！？；;,.]{0,8}没用|越用越(?:严重|差)|症状(?:没有|毫无)改善)/g,
  },
  {
    category: "safety",
    label: "安全/不适",
    regex: /(过敏|红肿|刺痛|灼痛|不良反应|用了?后.{0,8}(难受|不舒服|疼|痒))/g,
    requireCurrentCause: true,
  },
  {
    category: "authenticity",
    label: "真伪问题",
    regex: /(假货|山寨|三无|杂牌|疑似假货)/g,
  },
  {
    category: "mismatch",
    label: "描述不符",
    regex: /(与描述不符|货不对板|图片与实物不符|实物与.{0,6}不符|虚假宣传|严重夸大|被忽悠|有被忽悠的感觉|宣传.{0,20}(?:不符|没提|没有说明|误导|忽悠))/g,
  },
  {
    category: "service",
    label: "售后/客服",
    regex: /(客服态度(?:很|太)?差|客服不回复|售后不处理|一直推诿|拒绝售后|退货困难|退款困难|迟迟不退款)/g,
  },
  {
    category: "logistics",
    label: "物流/履约",
    regex: /(物流(?:很|太)?慢|迟迟不发货|一直不发货|丢件|发错货|漏发)/g,
  },
];

const VERDICT_RULES = [
  {
    category: "recommendation",
    label: "购买建议",
    regex: /(别买|不要买|不推荐|不建议购买|避雷|踩雷|千万别买)/g,
  },
  {
    category: "overall",
    label: "整体评价",
    regex: /(垃圾|骗子|骗人|智商税|坑人|坑爹|太让人失望|非常失望|后悔购买|浪费钱|白买了?|买了等于没买)/g,
  },
  {
    category: "after_sale_action",
    label: "退换/维权",
    regex: /(已经退货|申请退货|要求退款|投诉商家|正在维权|已经举报)/g,
  },
];

const AMBIGUOUS_WORDS = new Set([
  "没用",
  "没有效果",
  "无效",
  "失望",
  "后悔",
  "不推荐",
  "不建议购买",
  "假货",
]);

function nearbyText(text, index, length) {
  return {
    prefix: text.slice(Math.max(0, index - 56), index),
    suffix: text.slice(index + length, index + length + 120),
  };
}

function hasPositiveCorrection(suffix, category) {
  const nearby = suffix.slice(0, 120);
  const categoryPositive = POSITIVE_BY_CATEGORY[category] ?? POSITIVE_OUTCOME;
  return CORRECTION_MARKERS.test(nearby.slice(0, 42)) && categoryPositive.test(nearby);
}

function isNegatedProblem(text, index, matched) {
  const { prefix } = nearbyText(text, index, matched.length);
  if (matched === "没用" && NOT_USED_YET.test(text.slice(Math.max(0, index - 8), index + matched.length + 8))) {
    return true;
  }
  if (CONDITIONAL_PROBLEM.test(prefix)) return true;
  if (matched === "垃圾" && /^场|^桶|^袋|^分类|^处理/.test(text.slice(index + matched.length))) return true;
  if (matched === "亏了" && prefix.endsWith("多")) return true;
  return NO_PROBLEM_PREFIX.test(prefix) || POSITIVE_PROBLEM_PREFIX.test(prefix);
}

function lastMarkerIndex(text, markers) {
  return Math.max(...markers.map((marker) => text.lastIndexOf(marker)));
}

function currentProductCausedIssue(prefix) {
  const nearby = prefix.slice(-56);
  const action = /(?:用了?|使用|滴了?|涂了?|戴了?|收到|打开|拆开)(?:这款|这个|本品|该产品|产品)?(?:以后|之后|后|就|便|开始)?[^，。！？；;]{0,20}$/;
  return CURRENT_PRODUCT.test(nearby) || action.test(nearby);
}

function hasResolvedOutcome(suffix, category) {
  if (["service", "logistics"].includes(category)) return RESOLVED_SERVICE_OUTCOME.test(suffix);
  if (["quality", "authenticity", "mismatch"].includes(category)) {
    return /(?:退款成功|钱已退回|已经到账|补发了?|换新了?)/.test(suffix);
  }
  if (category === "safety") return RESOLVED_HEALTH_OUTCOME.test(suffix);
  if (category === "other") return RESOLVED_SERVICE_OUTCOME.test(suffix) || RESOLVED_HEALTH_OUTCOME.test(suffix);
  return false;
}

function isHistoricalOrResolved(text, index, matched, category) {
  const { prefix, suffix } = nearbyText(text, index, matched.length);
  const currentBeforeIssue = currentProductCausedIssue(prefix) || CURRENT_PRODUCT.test(matched);
  const historical = CONTEXT_MARKERS.test(prefix);
  const categoryPositive = POSITIVE_BY_CATEGORY[category] ?? POSITIVE_OUTCOME;
  const currentPositive = CURRENT_PRODUCT.test(suffix) && categoryPositive.test(suffix);
  const correction = hasPositiveCorrection(suffix, category);
  const switchedToCurrent = SWITCH_TO_CURRENT.test(suffix) && categoryPositive.test(suffix);
  const currentIntroducedAfterIssue = !currentBeforeIssue && INTRODUCE_CURRENT_PRODUCT.test(suffix);
  const resolvedAfterIssue = hasResolvedOutcome(suffix, category);
  const priorCareMentioned = PREVIOUS_TREATMENT.test(prefix)
    || /(?:医院|医生|药房|药物|激素|针灸|烤灯|输液|双氧水)[^，。！？；;]{0,48}$/.test(prefix);
  const previousTreatment = priorCareMentioned && /(买|网上|试|这款|这个|这药|本品|产品|滴耳液|有效|效果)/.test(suffix);
  const lastHistorical = lastMarkerIndex(prefix, ["以前", "之前", "过去", "原来", "别的", "其他", "多款", "多种", "上一款", "上一个"]);
  const lastCurrent = CURRENT_PRODUCT.test(matched)
    ? prefix.length
    : lastMarkerIndex(prefix, ["这款", "这个", "这药", "本品", "该产品", "当前产品"]);
  if (!currentBeforeIssue && lastHistorical > lastCurrent) return true;
  if (previousTreatment) return true;
  if (currentIntroducedAfterIssue && ["efficacy", "safety", "other"].includes(category)) return true;
  if (resolvedAfterIssue) return true;
  if (historical && CURRENT_PRODUCT.test(suffix)) return true;
  if (historical && (currentPositive || correction)) return true;
  if (switchedToCurrent) return true;
  return false;
}

function displayEvidenceText(item) {
  if (item.category === "efficacy" && item.text.includes("没用")) return "没用";
  return item.text;
}

function collectRuleEvidence(text, rules, type, weight) {
  const evidence = [];
  for (const rule of rules) {
    rule.regex.lastIndex = 0;
    for (const match of text.matchAll(rule.regex)) {
      const value = match[0];
      const index = match.index ?? 0;
      if (isNegatedProblem(text, index, value)) continue;
      if (isHistoricalOrResolved(text, index, value, rule.category)) continue;
      if (rule.requireCurrentCause) {
        const { prefix } = nearbyText(text, index, value.length);
        if (!currentProductCausedIssue(prefix)) continue;
      }
      evidence.push({
        type,
        category: rule.category,
        category_label: rule.label,
        text: value,
        weight,
      });
    }
  }
  return evidence;
}

function collectLexiconSignals(text, words, existingEvidence) {
  const matched = [];
  for (const word of words) {
    let index = text.indexOf(word);
    while (index >= 0) {
      const alreadyCovered = existingEvidence.some((item) => item.text.includes(word) || word.includes(item.text));
      const category = /假货|山寨|三无/.test(word) ? "authenticity" : AMBIGUOUS_WORDS.has(word) ? "efficacy" : "other";
      if (
        !alreadyCovered &&
        !isNegatedProblem(text, index, word) &&
        !isHistoricalOrResolved(text, index, word, category)
      ) {
        matched.push(word);
        break;
      }
      index = text.indexOf(word, index + word.length);
    }
  }
  return [...new Set(matched)].slice(0, 5);
}

function buildReason(verdict, evidence, matched) {
  if (verdict === "negative") {
    const labels = [...new Set(evidence.map((item) => item.category_label))];
    const examples = [...new Set(evidence.map((item) => item.text))].slice(0, 3);
    return `明确提到${labels.join("、")}${examples.length ? `（${examples.join("、")}）` : ""}`;
  }
  if (verdict === "concern") {
    return `发现风险线索（${matched.join("、")}），但缺少明确负面结论，建议人工复核`;
  }
  return "未发现针对当前商品的明确负面结论";
}

export function classifyNegative(content, words) {
  const text = String(content ?? "").replace(/\s+/g, " ").trim();
  const cleanWords = Array.isArray(words)
    ? [...new Set(words.map((word) => String(word).trim()).filter(Boolean))]
    : [];

  if (!text) {
    return {
      negative: false,
      verdict: "neutral",
      confidence: "low",
      matched: [],
      categories: [],
      evidence: [],
      reason: "评价内容为空",
    };
  }

  const issueEvidence = collectRuleEvidence(text, ISSUE_RULES, "concrete_issue", 3);
  const verdictEvidence = collectRuleEvidence(text, VERDICT_RULES, "explicit_verdict", 4);
  const evidence = [...issueEvidence, ...verdictEvidence];
  const matched = collectLexiconSignals(text, cleanWords, evidence);
  const score = evidence.reduce((sum, item) => sum + item.weight, 0);
  const negative = evidence.length > 0 && score >= 3;
  const verdict = negative ? "negative" : matched.length > 0 ? "concern" : "neutral";
  const categories = [...new Set(evidence.map((item) => item.category))];

  return {
    negative,
    verdict,
    confidence: negative
      ? verdictEvidence.length > 0 || issueEvidence.length > 1
        ? "high"
        : "medium"
      : matched.length > 0
        ? "low"
        : "medium",
    matched: [...new Set([...evidence.map(displayEvidenceText), ...matched])].slice(0, 5),
    categories,
    evidence: evidence.slice(0, 5),
    reason: buildReason(verdict, evidence, matched),
  };
}
