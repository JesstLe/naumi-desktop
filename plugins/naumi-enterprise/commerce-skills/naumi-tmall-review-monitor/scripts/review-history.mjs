#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { defaultLedgerDir, parseCsv } from "./review-ledger.mjs";
import { validateItemId } from "./common.mjs";

function latestCsv(dir, itemId) {
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir)
    .filter((name) => name.startsWith(`${itemId}-`) && name.endsWith(".csv"))
    .map((name) => ({ name, date: /-(\d{4}-\d{2}-\d{2})\.csv$/i.exec(name)?.[1] ?? "0000-00-00" }))
    .sort((a, b) => b.date.localeCompare(a.date, "en"))[0] ?? null;
}

export function readLedgerHistory(itemIds, { ledgerDir = defaultLedgerDir() } = {}) {
  return itemIds.map(validateItemId).map((itemId) => {
    const latest = latestCsv(ledgerDir, itemId);
    if (!latest) return { item_id: itemId, status: "not_found", rows: [] };
    const filePath = path.join(ledgerDir, latest.name);
    const rows = parseCsv(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    return {
      item_id: itemId,
      status: "available",
      latest_date: latest.date,
      product_title: rows.at(-1)?.商品名称 ?? null,
      product_image: rows.at(-1)?.商品主图 ?? null,
      file: filePath,
      rows,
    };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      items: { type: "string", multiple: true },
      "ledger-dir": { type: "string" },
    },
  });
  const ids = [...new Set([...(values.items ?? []), ...positionals])];
  if (!ids.length) {
    process.stderr.write("[review-history] 必须提供 --items 商品ID\n");
    process.exitCode = 1;
  } else {
    const items = readLedgerHistory(ids, {
      ledgerDir: values["ledger-dir"] ? path.resolve(values["ledger-dir"]) : undefined,
    });
    process.stdout.write(`${JSON.stringify({
      ok: true,
      mode: "history_only",
      browser_used: false,
      items,
      summary: {
        total: items.length,
        available: items.filter((item) => item.status === "available").length,
        missing: items.filter((item) => item.status === "not_found").length,
      },
    }, null, 2)}\n`);
  }
}
