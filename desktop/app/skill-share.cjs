'use strict';

/**
 * Naumi 桌面端同事按花名互传技能引擎（零外置依赖）：
 * 1. 扫描本机全部技能目录（账号 skills / shared-skills / middle-platform-skills / ~/.agents/skills 等）
 * 2. 支持任意体积完整技能目录（含文本规则、脚本与资源文件），标准 POSIX USTAR + PAX UTF-8 打包为 .tgz
 * 3. 自动跳过 .git / node_modules 与敏感凭据文件（.env / .vault / *.pem / *.key），并对文本内容做密钥防泄密扫描
 * 4. 接收端严格校验归档 SHA256、路径穿越、符号链接后原子落盘至 <home>/shared-skills/<slug> 并维护目录清单
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash, randomUUID } = require('node:crypto');
const { atomic } = require('./profile.cjs');

const SHARED_CATALOG_FILE = '.naumi-shared-catalog.json';
const MAX_SKILL_PREVIEW_CHARS = 16000;
const MAX_MANIFEST_ITEMS = 500;
const MAX_SECRET_SCAN_BYTES = 2 * 1024 * 1024; // Per text file secret scan cap (large binaries skip regex scan)

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
  '.next',
  'dist',
  '.cache',
]);

const IGNORED_FILES = new Set([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  SHARED_CATALOG_FILE,
]);

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  '.env.test',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'cookies.json',
  'credentials.json',
  'secrets.json',
  'naumi-middle-platform-auth.json',
  'naumi-middle-platform-device.vault',
  'naumi-desktop-bridge.json',
  'desktop-instance.json',
]);

const SENSITIVE_EXTS = new Set(['.vault', '.pem', '.key', '.p12', '.pfx', '.jks', '.kdbx']);

const SCRIPT_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx',
  '.py', '.pyw', '.sh', '.bash', '.zsh', '.ps1', '.psm1', '.psd1',
  '.bat', '.cmd', '.vbs', '.rb', '.pl', '.php', '.lua', '.exe', '.dll', '.com', '.msi',
]);

const SECRET_RULES = [
  { kind: 'OPENAI_OR_API_KEY', re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'ANTHROPIC_KEY', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'GITHUB_TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { kind: 'NAUMI_PAT', re: /\bnaumi-pat-[A-Za-z0-9_-]{16,}\b/g },
  { kind: 'AWS_ACCESS_KEY', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'PRIVATE_KEY_BLOCK', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { kind: 'JWT_TOKEN', re: /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g },
  { kind: 'COOKIE_SECRET', re: /\b(?:cookie2|_tb_token_|zt_token)\s*[=:]\s*["']?[A-Za-z0-9%._-]{16,}/gi },
];

const PLACEHOLDER_RE = /(?:your[_-]?|example|placeholder|fixture|dummy|sample|test[_-]?key|xxxx|000000|1234567890abcdef)/i;

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sanitizeSkillSlug(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (!s || s === '.' || s === '..' || s.includes('..')) return 'shared-skill';
  return s;
}

function isScriptPath(relPath) {
  return SCRIPT_EXTS.has(path.extname(String(relPath || '')).toLowerCase());
}

function isSensitiveFile(baseName) {
  const lower = String(baseName || '').toLowerCase();
  if (SENSITIVE_BASENAMES.has(lower)) return true;
  if (lower.startsWith('.env.')) return true;
  return SENSITIVE_EXTS.has(path.extname(lower));
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function parseSkillFrontmatter(markdown, fallbackSlug) {
  const text = typeof markdown === 'string' ? markdown.replace(/^\uFEFF/, '') : '';
  let name = fallbackSlug;
  let description = '';
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (fm) {
    const lines = fm[1].split(/\r?\n/);
    for (const line of lines) {
      const mName = /^name\s*:\s*(.+)$/.exec(line);
      if (mName) name = stripQuotes(mName[1]);
      const mDesc = /^description\s*:\s*(.+)$/.exec(line);
      if (mDesc) description = stripQuotes(mDesc[1]);
    }
  }
  if (!description) {
    const body = fm ? text.slice(fm[0].length) : text;
    const firstPara = body
      .split(/\r?\n/)
      .map(l => l.trim())
      .find(l => l && !l.startsWith('#') && !l.startsWith('```'));
    if (firstPara) description = firstPara.slice(0, 240);
  }
  return {
    name: (name || fallbackSlug || 'shared-skill').trim().slice(0, 120),
    description: (description || '').trim().slice(0, 500),
  };
}

function stripQuotes(s) {
  const trimmed = String(s || '').trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function redactSecretSample(match) {
  if (match.length <= 10) return '***';
  return `${match.slice(0, 5)}…${match.slice(-3)}`;
}

function scanTextForSecrets(relPath, text) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (!line || line.length > 4000) continue;
    for (const rule of SECRET_RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line)) !== null) {
        if (PLACEHOLDER_RE.test(m[0])) continue;
        findings.push({
          path: relPath,
          line: idx + 1,
          kind: rule.kind,
          preview: redactSecretSample(m[0]),
        });
        if (findings.length >= 20) return findings;
      }
    }
  }
  return findings;
}

function defaultSkillRoots({ home, extraRoots = [] } = {}) {
  const userHome = os.homedir();
  const candidates = [];
  const add = (dir, source) => {
    if (!dir || typeof dir !== 'string') return;
    const resolved = path.resolve(dir);
    if (!candidates.some(c => c.dir.toLowerCase() === resolved.toLowerCase())) {
      candidates.push({ dir: resolved, source });
    }
  };
  if (home) {
    add(path.join(path.resolve(home), 'skills'), 'account-skills');
    add(path.join(path.resolve(home), 'shared-skills'), 'shared-skills');
    add(path.join(path.resolve(home), 'middle-platform-skills'), 'enterprise-skills');
  }
  for (const extra of Array.isArray(extraRoots) ? extraRoots : []) {
    if (typeof extra === 'string' && extra.trim()) add(extra.trim(), 'workspace-skills');
  }
  if (userHome) {
    add(path.join(userHome, '.agents', 'skills'), 'user-agents-skills');
    add(path.join(userHome, '.dsh', 'skills'), 'user-dsh-skills');
    add(path.join(userHome, '.claude', 'skills'), 'user-claude-skills');
  }
  return candidates;
}

function inspectSkillDirStats(skillDir, maxScanFiles = 2000) {
  let fileCount = 0;
  let totalBytes = 0;
  let hasScripts = false;
  const walk = (dir, relBase) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (fileCount >= maxScanFiles) return;
      if (ent.isSymbolicLink()) continue;
      const lower = ent.name.toLowerCase();
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(lower) || lower.startsWith('.staging-')) continue;
        walk(path.join(dir, ent.name), relBase ? `${relBase}/${ent.name}` : ent.name);
      } else if (ent.isFile()) {
        if (IGNORED_FILES.has(lower) || isSensitiveFile(ent.name) || lower.endsWith('.naumi-original')) continue;
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        try {
          const st = fs.statSync(path.join(dir, ent.name));
          fileCount++;
          totalBytes += st.size;
          if (isScriptPath(rel)) hasScripts = true;
        } catch {}
      }
    }
  };
  walk(skillDir, '');
  return { fileCount, totalBytes, hasScripts };
}

function listLocalSkills({ home, extraRoots = [] } = {}) {
  const roots = defaultSkillRoots({ home, extraRoots });
  const seen = new Map();
  for (const { dir: rootDir, source } of roots) {
    if (!fs.existsSync(rootDir)) continue;
    let entries;
    try {
      const rootStat = fs.lstatSync(rootDir);
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) continue;
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(rootDir, ent.name);
      if (ent.isDirectory()) {
        const skillMdPath = path.join(full, 'SKILL.md');
        if (!fs.existsSync(skillMdPath)) continue;
        let md;
        try {
          if (fs.lstatSync(skillMdPath).isSymbolicLink()) continue;
          md = fs.readFileSync(skillMdPath, 'utf8');
        } catch {
          continue;
        }
        const slug = sanitizeSkillSlug(ent.name);
        if (seen.has(slug)) continue;
        const meta = parseSkillFrontmatter(md, ent.name);
        const stats = inspectSkillDirStats(full);
        seen.set(slug, {
          slug,
          dirName: ent.name,
          name: meta.name,
          description: meta.description,
          source,
          dir: full,
          fileCount: stats.fileCount,
          totalBytes: stats.totalBytes,
          hasScripts: stats.hasScripts,
        });
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md') && ent.name.toLowerCase() !== 'readme.md') {
        let md;
        try { md = fs.readFileSync(full, 'utf8'); } catch { continue; }
        const rawSlug = ent.name.replace(/\.md$/i, '');
        const slug = sanitizeSkillSlug(rawSlug);
        if (seen.has(slug)) continue;
        const meta = parseSkillFrontmatter(md, rawSlug);
        const st = fs.statSync(full);
        seen.set(slug, {
          slug,
          dirName: rawSlug,
          name: meta.name,
          description: meta.description,
          source,
          dir: full,
          singleFile: true,
          fileCount: 1,
          totalBytes: st.size,
          hasScripts: false,
        });
      }
    }
  }
  return Array.from(seen.values());
}

// ==================== Deterministic POSIX USTAR + PAX .tgz Pack / Unpack ====================

function writeOctal(buf, offset, length, value) {
  const max = Math.pow(8, length - 1) - 1;
  const safeVal = Math.max(0, Math.min(max, Math.floor(value)));
  const str = safeVal.toString(8).padStart(length - 1, '0');
  buf.write(str, offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function buildTarHeader({ name, size, mode = 0o644, typeflag = '0', mtime = 0 }) {
  const header = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(name, 'utf8');
  nameBuf.copy(header, 0, 0, Math.min(nameBuf.length, 100));
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  // Support files larger than 8GB octal limit via GNU base-256 size encoding if needed
  if (size <= 0o77777777777) {
    writeOctal(header, 124, 12, size);
  } else {
    header[124] = 0x80;
    let rem = BigInt(size);
    for (let i = 135; i >= 125; i--) {
      header[i] = Number(rem & 0xffn);
      rem >>= 8n;
    }
  }
  writeOctal(header, 136, 12, mtime);
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header[156] = typeflag.charCodeAt(0);
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  const chk = sum.toString(8).padStart(6, '0');
  header.write(chk, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function buildPaxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body, 'utf8') + 1;
  while (true) {
    const candidate = `${len}${body}`;
    const byteLen = Buffer.byteLength(candidate, 'utf8');
    if (byteLen === len) return Buffer.from(candidate, 'utf8');
    len = byteLen;
  }
}

function pad512(size) {
  const rem = size % 512;
  return rem === 0 ? Buffer.alloc(0) : Buffer.alloc(512 - rem, 0);
}

/**
 * 将一组 { relPath, data, mode } 打包为标准 .tgz（支持任意大小文件及 UTF-8 中文/超长相对路径）
 */
function packTarGz(entries) {
  const chunks = [];
  for (const item of entries) {
    const relPath = normalizeSafeRelativePath(item.relPath);
    const data = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data);
    const needsPax = Buffer.byteLength(relPath, 'utf8') > 99 || /[^\x20-\x7e]/.test(relPath);
    if (needsPax) {
      const paxData = buildPaxRecord('path', relPath);
      chunks.push(buildTarHeader({ name: 'PaxHeaders/' + sha256Buffer(Buffer.from(relPath)).slice(0, 24), size: paxData.length, mode: 0o644, typeflag: 'x' }));
      chunks.push(paxData, pad512(paxData.length));
    }
    const shortName = needsPax ? ('file-' + sha256Buffer(Buffer.from(relPath)).slice(0, 16) + path.extname(relPath).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12)) : relPath;
    chunks.push(buildTarHeader({ name: shortName, size: data.length, mode: item.mode ?? 0o644, typeflag: '0' }));
    chunks.push(data, pad512(data.length));
  }
  chunks.push(Buffer.alloc(1024, 0)); // two 512-byte EOF zero blocks
  return zlib.gzipSync(Buffer.concat(chunks), { level: 6 });
}

function parseTarSize(header) {
  if ((header[124] & 0x80) !== 0) {
    let val = 0n;
    for (let i = 125; i < 136; i++) {
      val = (val << 8n) | BigInt(header[i]);
    }
    return Number(val);
  }
  const raw = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
  return raw ? parseInt(raw, 8) : 0;
}

function parsePaxHeaders(buf) {
  const attrs = {};
  let offset = 0;
  while (offset < buf.length) {
    const space = buf.indexOf(0x20, offset);
    if (space < 0) break;
    const len = parseInt(buf.subarray(offset, space).toString('ascii'), 10);
    if (!Number.isInteger(len) || len <= 0 || offset + len > buf.length) break;
    const record = buf.subarray(space + 1, offset + len).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) {
      const key = record.slice(0, eq);
      const val = record.slice(eq + 1).replace(/\n$/, '');
      attrs[key] = val;
    }
    offset += len;
  }
  return attrs;
}

function unpackTarGz(gzipBuffer) {
  let tar;
  try {
    tar = zlib.gunzipSync(gzipBuffer);
  } catch {
    throw Error('MIDDLE_PLATFORM_SKILL_ARCHIVE_INVALID');
  }
  const files = [];
  let offset = 0;
  let nextPaxPath = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every(b => b === 0)) break;

    const typeflag = String.fromCharCode(header[156] || 48);
    const size = parseTarSize(header);
    if (!Number.isSafeInteger(size) || size < 0 || offset + size > tar.length) {
      throw Error('MIDDLE_PLATFORM_SKILL_ARCHIVE_INVALID');
    }
    const content = Buffer.from(tar.subarray(offset, offset + size));
    const padded = Math.ceil(size / 512) * 512;
    offset += padded;

    if (typeflag === 'x') {
      const attrs = parsePaxHeaders(content);
      if (typeof attrs.path === 'string' && attrs.path) nextPaxPath = attrs.path;
      continue;
    }
    if (typeflag === 'g') continue;
    if (typeflag === '5') {
      nextPaxPath = null;
      continue; // directory entry
    }
    // Reject symlinks ('2') / hardlinks ('1') / devices ('3','4','6')
    if (typeflag !== '0' && typeflag !== '\0') {
      throw Error('MIDDLE_PLATFORM_SKILL_ARCHIVE_UNSAFE_ENTRY');
    }
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const entryName = nextPaxPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
    nextPaxPath = null;
    const relPath = normalizeSafeRelativePath(entryName);
    if (isSensitiveFile(path.basename(relPath))) {
      throw Error('MIDDLE_PLATFORM_SKILL_ARCHIVE_UNSAFE_ENTRY');
    }
    files.push({ relPath, data: content });
  }
  return files;
}

function normalizeSafeRelativePath(raw) {
  const s = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!s || s.includes('\0') || /^[a-zA-Z]:/.test(s)) {
    throw Error('MIDDLE_PLATFORM_SKILL_PATH_UNSAFE');
  }
  const parts = s.split('/').filter(Boolean);
  if (!parts.length || parts.some(seg => seg === '.' || seg === '..')) {
    throw Error('MIDDLE_PLATFORM_SKILL_PATH_UNSAFE');
  }
  return parts.join('/');
}

function resolveLocalSkillTarget({ home, skillSlug = '', skillPath = '', extraRoots = [] }) {
  if (typeof skillPath === 'string' && skillPath.trim()) {
    const resolved = path.resolve(skillPath.trim());
    if (!fs.existsSync(resolved)) throw Error('MIDDLE_PLATFORM_SKILL_NOT_FOUND');
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink()) throw Error('MIDDLE_PLATFORM_SKILL_PATH_UNSAFE');
    if (st.isFile()) {
      if (path.basename(resolved).toUpperCase() === 'SKILL.MD') {
        const parent = path.dirname(resolved);
        return { dir: parent, singleFile: false, slug: sanitizeSkillSlug(path.basename(parent)) };
      }
      if (resolved.toLowerCase().endsWith('.md')) {
        return { dir: resolved, singleFile: true, slug: sanitizeSkillSlug(path.basename(resolved, '.md')) };
      }
      throw Error('MIDDLE_PLATFORM_SKILL_NOT_FOUND');
    }
    if (st.isDirectory()) {
      if (!fs.existsSync(path.join(resolved, 'SKILL.md'))) throw Error('MIDDLE_PLATFORM_SKILL_NOT_FOUND');
      return { dir: resolved, singleFile: false, slug: sanitizeSkillSlug(path.basename(resolved)) };
    }
    throw Error('MIDDLE_PLATFORM_SKILL_NOT_FOUND');
  }

  const query = String(skillSlug || '').trim().toLowerCase();
  if (!query) throw Error('MIDDLE_PLATFORM_SKILL_NOT_FOUND');
  const all = listLocalSkills({ home, extraRoots });
  const exact = all.find(
    item =>
      item.slug.toLowerCase() === query ||
      item.dirName.toLowerCase() === query ||
      item.name.toLowerCase() === query,
  );
  if (exact) return { dir: exact.dir, singleFile: Boolean(exact.singleFile), slug: exact.slug };
  const fuzzy = all.filter(
    item => item.slug.toLowerCase().includes(query) || item.name.toLowerCase().includes(query),
  );
  if (fuzzy.length === 1) return { dir: fuzzy[0].dir, singleFile: Boolean(fuzzy[0].singleFile), slug: fuzzy[0].slug };
  if (fuzzy.length > 1) throw Error('MIDDLE_PLATFORM_SKILL_AMBIGUOUS');
  throw Error('MIDDLE_PLATFORM_SKILL_NOT_FOUND');
}

/**
 * 扫描并打包本地技能目录（不限文件大小，自动排除敏感文件并扫描明文密钥）
 */
function prepareSkillBundle({ home, skillSlug = '', skillPath = '', extraRoots = [], includeArchive = true } = {}) {
  const target = resolveLocalSkillTarget({ home, skillSlug, skillPath, extraRoots });
  const entries = [];
  const fileManifest = [];
  const secretFindings = [];
  const skippedSensitiveFiles = [];
  let totalBytes = 0;
  let hasScripts = false;
  let skillMdText = '';

  if (target.singleFile) {
    const data = fs.readFileSync(target.dir);
    skillMdText = data.toString('utf8');
    secretFindings.push(...scanTextForSecrets('SKILL.md', skillMdText));
    totalBytes = data.length;
    entries.push({ relPath: 'SKILL.md', data, mode: 0o644 });
    fileManifest.push({ path: 'SKILL.md', size: data.length, sha256: sha256Buffer(data), isScript: false });
  } else {
    const walk = (dir, relBase) => {
      const items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of items) {
        if (ent.isSymbolicLink()) continue;
        const lower = ent.name.toLowerCase();
        const full = path.join(dir, ent.name);
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          if (IGNORED_DIRS.has(lower) || lower.startsWith('.staging-')) continue;
          walk(full, rel);
        } else if (ent.isFile()) {
          if (IGNORED_FILES.has(lower) || lower.endsWith('.naumi-original')) continue;
          if (isSensitiveFile(ent.name)) {
            skippedSensitiveFiles.push(rel);
            continue;
          }
          const data = fs.readFileSync(full);
          const normRel = normalizeSafeRelativePath(rel);
          const isScript = isScriptPath(normRel);
          if (isScript) hasScripts = true;
          totalBytes += data.length;
          if (normRel === 'SKILL.md') skillMdText = data.toString('utf8');
          if (data.length <= MAX_SECRET_SCAN_BYTES && !isBinaryBuffer(data)) {
            const found = scanTextForSecrets(normRel, data.toString('utf8'));
            for (const f of found) {
              if (secretFindings.length < 25) secretFindings.push(f);
            }
          }
          entries.push({ relPath: normRel, data, mode: isScript ? 0o755 : 0o644 });
          if (fileManifest.length < MAX_MANIFEST_ITEMS) {
            fileManifest.push({
              path: normRel,
              size: data.length,
              sha256: sha256Buffer(data),
              isScript,
            });
          }
        }
      }
    };
    walk(target.dir, '');
  }

  if (!entries.some(e => e.relPath === 'SKILL.md')) {
    throw Error('MIDDLE_PLATFORM_SKILL_NOT_FOUND');
  }

  const meta = parseSkillFrontmatter(skillMdText, target.slug);
  const archiveBuffer = includeArchive ? packTarGz(entries) : null;
  const archiveSha256 = archiveBuffer ? sha256Buffer(archiveBuffer) : '';

  return {
    skillSlug: target.slug,
    skillName: meta.name,
    description: meta.description,
    sourceDir: target.dir,
    fileCount: entries.length,
    totalBytes,
    hasScripts,
    fileManifest,
    skillMdPreview: skillMdText.slice(0, MAX_SKILL_PREVIEW_CHARS),
    secretFindings,
    skippedSensitiveFiles,
    archiveBuffer,
    archiveSha256,
    archiveBytes: archiveBuffer ? archiveBuffer.length : 0,
  };
}

function readInstalledSharedCatalog(sharedSkillsRoot) {
  const file = path.join(path.resolve(sharedSkillsRoot), SHARED_CATALOG_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink()) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && parsed.version === 1 && parsed.items && typeof parsed.items === 'object') {
      return parsed.items;
    }
  } catch {}
  return {};
}

function writeInstalledSharedCatalog(sharedSkillsRoot, items) {
  const root = path.resolve(sharedSkillsRoot);
  fs.mkdirSync(root, { recursive: true });
  atomic(path.join(root, SHARED_CATALOG_FILE), {
    version: 1,
    updatedAt: new Date().toISOString(),
    items,
  });
}

/**
 * 验签 SHA256 并原子安装同事分享的技能到 <home>/shared-skills/<slug>（失败自动回滚）
 */
function installSharedSkillBundle({ sharedSkillsRoot, share, archiveBuffer }) {
  if (!sharedSkillsRoot || !share || !Buffer.isBuffer(archiveBuffer)) {
    throw Error('MIDDLE_PLATFORM_SKILL_INSTALL_INVALID');
  }
  const expectedSha = String(share.archiveSha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha) || sha256Buffer(archiveBuffer) !== expectedSha) {
    throw Error('MIDDLE_PLATFORM_SKILL_INTEGRITY_FAILED');
  }
  const files = unpackTarGz(archiveBuffer);
  if (!files.length || !files.some(f => f.relPath === 'SKILL.md')) {
    throw Error('MIDDLE_PLATFORM_SKILL_ARCHIVE_INVALID');
  }

  const root = path.resolve(sharedSkillsRoot);
  fs.mkdirSync(root, { recursive: true });
  const slug = sanitizeSkillSlug(share.skillSlug);
  const targetDir = path.join(root, slug);
  if (!targetDir.startsWith(root + path.sep)) throw Error('MIDDLE_PLATFORM_SKILL_PATH_UNSAFE');
  if (fs.existsSync(targetDir) && fs.lstatSync(targetDir).isSymbolicLink()) {
    throw Error('MIDDLE_PLATFORM_SKILL_PATH_UNSAFE');
  }

  const stagingDir = path.join(root, `.staging-${randomUUID()}`);
  const backupDir = path.join(root, `.backup-${randomUUID()}`);
  let movedOld = false;
  let movedNew = false;

  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const file of files) {
      const dest = path.join(stagingDir, file.relPath);
      if (!dest.startsWith(stagingDir + path.sep)) throw Error('MIDDLE_PLATFORM_SKILL_PATH_UNSAFE');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.data);
    }

    const updated = fs.existsSync(targetDir);
    if (updated) {
      fs.renameSync(targetDir, backupDir);
      movedOld = true;
    }
    fs.renameSync(stagingDir, targetDir);
    movedNew = true;

    const catalog = readInstalledSharedCatalog(root);
    catalog[slug] = {
      shareId: String(share.shareId || ''),
      skillSlug: slug,
      skillName: String(share.skillName || slug),
      description: String(share.description || ''),
      senderFlowerName: String(share.senderFlowerName || ''),
      senderDeptName: String(share.senderDeptName || ''),
      archiveSha256: expectedSha,
      fileCount: files.length,
      totalBytes: files.reduce((acc, f) => acc + f.data.length, 0),
      hasScripts: files.some(f => isScriptPath(f.relPath)),
      installedAt: new Date().toISOString(),
    };
    writeInstalledSharedCatalog(root, catalog);
    if (movedOld && fs.existsSync(backupDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
    return {
      slug,
      dir: targetDir,
      updated,
      fileCount: files.length,
      totalBytes: catalog[slug].totalBytes,
      hasScripts: catalog[slug].hasScripts,
    };
  } catch (err) {
    try {
      if (movedNew && fs.existsSync(targetDir)) fs.rmSync(targetDir, { recursive: true, force: true });
      if (movedOld && fs.existsSync(backupDir)) fs.renameSync(backupDir, targetDir);
    } catch {}
    throw err;
  } finally {
    if (fs.existsSync(stagingDir)) {
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    }
  }
}

module.exports = {
  SHARED_CATALOG_FILE,
  sanitizeSkillSlug,
  isScriptPath,
  isSensitiveFile,
  parseSkillFrontmatter,
  scanTextForSecrets,
  packTarGz,
  unpackTarGz,
  listLocalSkills,
  prepareSkillBundle,
  readInstalledSharedCatalog,
  installSharedSkillBundle,
};
