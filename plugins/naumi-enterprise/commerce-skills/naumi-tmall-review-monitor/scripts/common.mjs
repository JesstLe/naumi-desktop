// 共享工具：配置加载、商品ID校验、URL 拼接、输出约定。
// 输出约定：stdout 只允许最终 JSON 报告；所有进度/调试日志一律走 stderr。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ROOT 解析：开发期=项目根；sidecar exe 模式=安装目录（由入口设置 TRM_ROOT）
export const ROOT = process.env.TRM_ROOT
  ? path.resolve(process.env.TRM_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function redactLogText(value) {
  return String(value ?? "")
    .replace(/(mi_id（服务端下发）\s*:\s*)\S+/gi, "$1[已隐藏]")
    .replace(/([?&]mi_id=)[^&\s"'<>]+/gi, "$1[已隐藏]")
    .replace(/("mi_id"\s*:\s*")[^"]+/gi, "$1[已隐藏]")
    .replace(/(\bmi_id\s*[=:]\s*)(?!\[已隐藏\])[^&\s,"'<>}]+/gi, "$1[已隐藏]");
}

export function eprint(...args) {
  console.error(...args.map((value) => typeof value === "string" ? redactLogText(value) : value));
}

export function employeeErrorMessage(error) {
  const message = String(typeof error === "string" ? error : error?.message ?? "").trim();
  const technical = /^(bad request|internal server error|unsupported media type|not found)$/i.test(message)
    || /unsupported media type|not valid json|unexpected token|\bFST_|SQLITE|database is locked|net::ERR_|protocol error|executable doesn't exist|target .* closed|page\.\w+:|\bCDP\b|\bAPI\b|\bmi[_ -]?id\b|\blocalhost\b|127\.0\.0\.1|\b[\w.-]+\.mjs\b|\b(?:EACCES|EBUSY|ECONN\w*|EEXIST|EINVAL|EISDIR|EMFILE|ENOENT|ENOSPC|ENOTDIR|ENOTEMPTY|ENOTFOUND|EPERM|EPIPE|TypeError|ReferenceError|SyntaxError|TimeoutError|browserType|playwright|sidecar|runtime|fetch failed)\b/i.test(message);
  if (message && !technical) return message;
  const statusCode = Number(error?.statusCode ?? 500);
  return statusCode >= 400 && statusCode < 500
    ? "请求格式不正确，请重新打开软件后再试"
    : "操作没有完成，请稍后重试；如果一直失败，请重新打开软件";
}

// 结构化进度事件：stderr 单行 ##PROGRESS {json}，供 UI 渲染业务步骤流。
export function progress(event, data = {}) {
  eprint(`##PROGRESS ${JSON.stringify({ event, ...data, at: Date.now() })}`);
}

export function loadConfig(configPath) {
  const candidates = configPath
    ? [path.resolve(configPath)]
    : [
        path.join(ROOT, "config", "config.json"),
        path.join(ROOT, "config", "config.example.json"),
      ];
  for (const c of candidates) {
    if (existsSync(c)) {
      const cfg = JSON.parse(readFileSync(c, "utf-8"));
      for (const [section, key] of [["chrome", "profile_dir"], ["storage", "db_path"]]) {
        if (typeof cfg[section]?.[key] === "string") {
          cfg[section][key] = cfg[section][key].replace(/%([^%]+)%/g, (match, name) => process.env[name] ?? match);
        }
      }
      cfg._path = c;
      if (path.basename(c) === "config.example.json") {
        eprint(`[config] 警告：当前使用的是示例配置 ${c}，建议复制为 config/config.json 再改`);
      }
      return cfg;
    }
  }
  throw new Error("未找到配置文件，请把 config/config.example.json 复制为 config/config.json 并填写 mi_id");
}

export function validateItemId(id) {
  const s = String(id ?? "").trim();
  if (!/^\d{6,15}$/.test(s)) {
    throw new Error("请输入正确的商品 ID（6 到 15 位数字）");
  }
  return s;
}

export function buildItemUrl(cfg, itemId) {
  return cfg.tmall.item_url_template
    .replaceAll("{item_id}", itemId)
    .replaceAll("{mi_id}", cfg.tmall.mi_id);
}

export function buildTaobaoItemUrl(cfg, itemId) {
  const template = cfg.taobao?.item_url_template ?? "https://item.taobao.com/item.htm?id={item_id}";
  return template.replaceAll("{item_id}", itemId);
}

export function emitJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
