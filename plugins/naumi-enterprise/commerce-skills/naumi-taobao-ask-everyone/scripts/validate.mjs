// 问题文本校验：长度 / 台账查重 / 极限词提醒
// 用法:
//   node validate.mjs --text "这款驱虫喷雾猫咪能用吗" [--item 1049143103018] [--data-dir X]
//   node validate.mjs --file questions.csv [--data-dir X]
// 输出 JSON: { ok, results: [{ line, itemId, question, ok, problems, warnings }] }
import { loadLedger, findDuplicate } from "./lib.mjs";

const args = process.argv.slice(2);
function argOf(name) {
  const i = args.indexOf(name);
  return i !== -1 && i + 1 < args.length ? args[i + 1] : null;
}
const dataDir = argOf("--data-dir");
const text = argOf("--text");
const file = argOf("--file");
const itemArg = argOf("--item");

const LIMIT_WORDS = [
  "最", "第一", "顶级", "极致", "国家级", "世界级", "纯天然", "特效", "根治",
  "百分百", "100%", "绝对", "唯一", "首个", "冠军", "秘方", "无敌",
];

const LENGTH_MIN = 4, LENGTH_MAX = 40;

function checkOne(question, itemId, ledger, seen) {
  const problems = [], warnings = [];
  if(!/^\d{6,15}$/.test(String(itemId??"")))problems.push("缺少有效商品ID（6到15位数字）");
  const q = String(question || "").trim();
  if (!q) { problems.push("问题为空"); return { ok: false, problems, warnings }; }
  if (q.length < LENGTH_MIN) problems.push(`只有${q.length}个字，至少${LENGTH_MIN}字`);
  if (q.length > LENGTH_MAX) problems.push(`${q.length}个字，超过${LENGTH_MAX}字上限`);
  if (itemId) {
    const dup = findDuplicate(ledger, itemId, q);
    if (dup) problems.push(`与台账历史重复（${dup.time}发过）`);
    const batchKey = `${itemId}::${q}`;
    if (seen && seen.has(batchKey)) problems.push("本批次内重复");
    if (seen) seen.add(batchKey);
  }
  const hit = LIMIT_WORDS.filter((w) => q.includes(w));
  if (hit.length) warnings.push(`含极限词/敏感词：${hit.join("、")}（广告法风险，建议改写）`);
  if (/^(怎么样|好吗|好用吗|如何)\s*？?$/.test(q)) warnings.push("过于泛泛，建议加入品类或场景（参考 content-guide）");
  return { ok: problems.length === 0, problems, warnings };
}

function parseCsv(content) {
  // 两列CSV：商品ID,提问内容；支持引号包裹
  const rows = [];
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const cells = [];
    let cur = "", inQ = false;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (c === '"') {
        if (inQ && raw[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (c === "," && !inQ) { cells.push(cur); cur = ""; }
      else cur += c;
    }
    cells.push(cur);
    if (/^商品ID$/.test(cells[0].trim()) && /^提问内容$/.test(cells[1]?.trim() || "")) continue; // 表头
    rows.push({ itemId: (cells[0] || "").trim(), question: (cells[1] || "").trim() });
  }
  return rows;
}

const ledger = loadLedger(dataDir);
const results = [];
const seen = new Set();

if (text) {
  results.push({ line: 0, itemId: itemArg || "", question: text, ...checkOne(text, itemArg, ledger, seen) });
} else if (file) {
  const { readFileSync } = await import("node:fs");
  const raw=readFileSync(file,"utf8").replace(/^\uFEFF/,""),value=/\.json$/i.test(file)?JSON.parse(raw):null;
  const rows=value?(Array.isArray(value)?value:value.questions).map(r=>({itemId:String(r.itemId??r.item_id??r["商品ID"]??""),question:String(r.question??r["提问内容"]??"")})):parseCsv(raw);
  if(rows.length>200)throw Error("单批准备最多200条，请分批确认");
  rows.forEach((r, i) => {
    results.push({ line: i + 1, itemId: r.itemId, question: r.question, ...checkOne(r.question, r.itemId, ledger, seen) });
  });
} else {
  console.error("用法: node validate.mjs --text \"问题\" [--item 商品ID] 或 --file questions.csv");
  process.exit(2);
}

const out = { ok: results.length>0 && results.every((r) => r.ok), total: results.length, results };
console.log(JSON.stringify(out, null, 2));
process.exit(out.ok ? 0 : 1);
