// 问大家台账共享库：存储、归一化、查重
import fs from "node:fs";
import path from "node:path";
import {commerceDirectory} from "../../../commerce-data.js";

export function dataDir(override) {
  const base = override || commerceDirectory("ask");
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function ledgerFile(override) {
  return path.join(dataDir(override), "ledger.json");
}

export function loadLedger(override) {
  const f = ledgerFile(override);
  if (!fs.existsSync(f)) return [];
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e) {
    // 损坏时保留现场，绝不静默清空
    const backup = f + ".corrupted-" + Date.now();
    fs.copyFileSync(f, backup);
    throw new Error(`台账损坏，原件与备份已保留：${backup}`);
  }
}

export function saveLedger(records, override) {
  const file=ledgerFile(override),temp=file+"."+process.pid+".tmp";fs.writeFileSync(temp,JSON.stringify(records,null,2),{mode:0o600});fs.renameSync(temp,file);
}

// 归一化：去空白/标点，小写——用于字面查重
export function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

export function findDuplicate(records, itemId, question) {
  const key = normalize(question);
  if (!key) return null;
  return records.find(
    (r) => String(r.itemId) === String(itemId) && normalize(r.question) === key
  ) || null;
}

export function localDate(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
