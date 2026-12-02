// 问大家台账：add / list / report / dedupe
// 用法:
//   node ledger.mjs add --item 1049143103018 --title "商品标题" --question "…" --status posted|failed|skipped --message "备注"
//   node ledger.mjs list [--item 商品ID] [--today]
//   node ledger.mjs report [--date 2026-09-18]
//   node ledger.mjs dedupe --item 商品ID --question "…"
// 通用: [--data-dir X]
import { loadLedger, saveLedger, findDuplicate, localDate, dataDir } from "./lib.mjs";

const args = process.argv.slice(2);
const cmd = args[0];
function argOf(name) {
  const i = args.indexOf(name);
  return i !== -1 && i + 1 < args.length ? args[i + 1] : null;
}
const dataDirOverride = argOf("--data-dir");

function now() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${localDate(d.getTime())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

if (cmd === "add") {
  const item = argOf("--item");
  const question = argOf("--question");
  const status = argOf("--status");
  if(!["posted","failed","skipped","unknown"].includes(status))throw Error("必须明确记录 posted/failed/skipped/unknown 状态");
  if(status==="posted"&&!argOf("--message"))throw Error("成功状态需要真实可见回执");
  if (!item || !question) {
    console.error("缺少 --item 或 --question");
    process.exit(2);
  }
  const records = loadLedger(dataDirOverride);
  const record = {
    time: now(),
    itemId: String(item),
    itemTitle: argOf("--title") || "",
    question,
    status, // posted | failed | skipped
    message: argOf("--message") || "",
  };
  records.push(record);
  saveLedger(records, dataDirOverride);
  console.log(JSON.stringify({ ok: true, record }));
} else if (cmd === "list") {
  let records = loadLedger(dataDirOverride);
  const item = argOf("--item");
  if (item) records = records.filter((r) => String(r.itemId) === String(item));
  if (args.includes("--today")) records = records.filter((r) => r.time.startsWith(localDate(Date.now())));
  console.log(JSON.stringify({ total: records.length, records }, null, 2));
} else if (cmd === "report") {
  const date = argOf("--date") || localDate(Date.now());
  const records = loadLedger(dataDirOverride).filter((r) => r.time.startsWith(date));
  const by = (s) => records.filter((r) => r.status === s).length;
  console.log(
    JSON.stringify(
      {
        date,
        total: records.length,
        posted: by("posted"),
        failed: by("failed"),
        skipped: by("skipped"),
        records,
      },
      null,
      2
    )
  );
} else if (cmd === "dedupe") {
  const item = argOf("--item");
  const question = argOf("--question");
  if (!item || !question) {
    console.error("缺少 --item 或 --question");
    process.exit(2);
  }
  const dup = findDuplicate(loadLedger(dataDirOverride), item, question);
  console.log(JSON.stringify({ duplicate: !!dup, match: dup }));
} else {
  console.error("用法: node ledger.mjs add|list|report|dedupe …");
  process.exit(2);
}
