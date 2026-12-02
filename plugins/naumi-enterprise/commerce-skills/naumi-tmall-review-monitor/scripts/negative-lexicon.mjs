// 差评词库匹配：加载 config/negative-lexicon.json（可由界面/服务端更新），
// 词库提供风险信号，最终判断还会结合前后文与当前商品结论。
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ROOT } from "./common.mjs";
import { classifyNegative } from "./negative-classifier.mjs";

const DEFAULT_WORDS = ["差评", "垃圾", "骗子", "假货", "退货", "退款", "没用", "失望", "破损", "过期", "别买", "避雷"];

let cache = null;

export function normalizeLexiconWords(value) {
  if (!Array.isArray(value)) throw new Error("差评词格式不正确");
  const words = [...new Set(value.map((word) => String(word).trim()).filter(Boolean))];
  if (!words.length) throw new Error("词库不能为空");
  if (words.length > 500) throw new Error("差评词最多保存 500 个，请删减后重试");
  if (words.some((word) => word.length > 64)) throw new Error("单个差评词过长，请拆分后重试");
  return words;
}

export function setLexicon(words) {
  const clean = Array.isArray(words)
    ? [...new Set(words.map((w) => String(w).trim()).filter(Boolean))]
    : [];
  cache = clean.length ? clean : DEFAULT_WORDS;
  return cache;
}

function readLexicon() {
  const candidates = [
    path.join(ROOT, "negative-lexicon.json"),
    path.join(ROOT, "config", "negative-lexicon.json"),
  ];
  for (const p of candidates) {
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf-8"));
      if (Array.isArray(j.words) && j.words.length) {
        return j.words.map((w) => String(w).trim()).filter(Boolean);
      }
    } catch {
      /* 尝试下一个 */
    }
  }
  return DEFAULT_WORDS;
}

export function loadLexicon() {
  if (!cache) cache = readLexicon();
  return cache;
}

export function reloadLexicon() {
  cache = readLexicon();
  return cache;
}

export function lexiconRevision() {
  return `context-v5-${createHash("sha256").update(JSON.stringify(loadLexicon())).digest("hex").slice(0, 16)}`;
}

export function matchNegative(content) {
  return classifyNegative(content, loadLexicon());
}
