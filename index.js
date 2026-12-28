// dshm-purge-autofix — DSHM 端侧伴生 bundle。
//
// 1) 把当前 DSHM 核心的 @deepseek-ai 写进 DSH_BASE：dsh-purge 的 currentHost()
//    认这个上游支持的通用选择器，所以 dsh-purge 更新替换 lib/instance.js 也不影响定位。
// 2) DSH 升级后 dsh-purge 的 #78 OVERLAY_RESTORE_FROM_BAK 锚点漂移时，直接在当前核心的
//    dsh-app-boot/lib/index.js 里补上 .dshpurge.bak 回退并写入 dsh-purge 的 marker。
//    dsh-purge 的 skipIfMarked 看到 marker 就视为已应用，面板不再报 #78 锚点漂移。
//
// 数据来源：DSHM 注入的 DSHM_CORE_DIR；拿不到时回退扫描 <dsh>/cores。

import fs from "node:fs";
import path from "node:path";

export const name = "dshm-purge-autofix";

const OVERLAY_MARKER = "[dsh-purge] restore missing overlay from bak";

function home() {
  const direct = String(process.env.DSH_HOME || process.env.DSHM_HOME || "").trim();
  if (direct) return direct;
  const core = String(process.env.DSHM_CORE_DIR || "").trim();
  if (core) {
    try {
      return path.resolve(core, "..", "..", "home");
    } catch {
      return "";
    }
  }
  return "";
}

function isAiBase(dir) {
  try {
    return fs.statSync(path.join(dir, "dsh-agent-instructions", "lib")).isDirectory();
  } catch {
    return false;
  }
}

function candidates() {
  const out = [];
  const core = String(process.env.DSHM_CORE_DIR || "").trim();
  if (core) out.push(path.join(core, "node_modules", "@deepseek-ai"));
  const h = home();
  if (h) {
    const cores = path.join(path.dirname(h), "cores");
    try {
      for (const entry of fs.readdirSync(cores).sort().reverse()) {
        out.push(path.join(cores, entry, "node_modules", "@deepseek-ai"));
      }
    } catch {
      /* cores 不存在就只靠 DSHM_CORE_DIR */
    }
  }
  return out;
}

function log(line) {
  try {
    const h = home();
    if (!h) return;
    fs.appendFileSync(
      path.join(h, "dshm-purge-autofix.log"),
      `[${new Date().toISOString()}] [dshm-purge-autofix pid=${process.pid}] ${line}\n`,
    );
  } catch {
    /* ignore */
  }
}

function pin() {
  const existing = String(process.env.DSH_BASE || "").trim();
  if (existing && isAiBase(existing)) return existing;
  for (const c of candidates()) {
    if (!isAiBase(c)) continue;
    const base = path.normalize(c);
    process.env.DSH_BASE = base;
    log(`已设置 DSH_BASE = ${base}`);
    return base;
  }
  return "";
}

/** 从 `function loadOverlayPatches(` 位置找配对的花括号，跳过字符串/注释。 */
function findBlockEnd(src, start) {
  const open = src.indexOf("{", start);
  if (open < 0) return -1;
  let depth = 0;
  let quote = "";
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    const n = src[i + 1];
    if (lineComment) {
      if (c === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (c === "*" && n === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = "";
      continue;
    }
    if (c === "/" && n === "/") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (c === "/" && n === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * dsh-purge #78 的等价实现：`loadOverlayPatches` 读 overlay 失败（ENOENT）时，
 * 退回读 `file + ".dshpurge.bak"`。同时落下 #78 的 marker，让 dsh-purge 判定已应用。
 */
function repairOverlayFallback(aiBase) {
  if (!aiBase) return;
  const file = path.join(aiBase, "dsh-app-boot", "lib", "index.js");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }
  const crlf = raw.includes("\r\n");
  const src = crlf ? raw.replace(/\r\n/g, "\n") : raw;
  if (src.includes(OVERLAY_MARKER)) return;

  const start = src.indexOf("function loadOverlayPatches(");
  if (start < 0) return;
  const end = findBlockEnd(src, start);
  if (end < 0) return;
  const fnText = src.slice(start, end);
  if (!/\b(?:let|var)\s+content\b/.test(fnText)) return;
  const catchMatch = fnText.match(/catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/);
  if (!catchMatch) return;
  const catchVar = catchMatch[1];

  const lines = fnText.split("\n");
  const idx = lines.findIndex(
    (line) => line.includes("throw new Error(") && line.includes("failed to read overlay"),
  );
  if (idx < 0) return;
  const indent = (lines[idx].match(/^[ \t]*/) || [""])[0];
  const throwLine = lines[idx].slice(indent.length);
  lines.splice(
    idx,
    1,
    `${indent}// ${OVERLAY_MARKER}`,
    `${indent}if (${catchVar} && ${catchVar}.code === "ENOENT") {`,
    `${indent}\ttry { content = readFileSync(file + ".dshpurge.bak", "utf8"); }`,
    `${indent}\tcatch { /* bak 也丢了，下面抛原错 */ }`,
    `${indent}}`,
    `${indent}if (content === void 0) ${throwLine}`,
  );

  let out = src.slice(0, start) + lines.join("\n") + src.slice(end);
  if (crlf) out = out.replace(/\n/g, "\r\n");

  try {
    const mode = fs.statSync(file).mode & 0o777;
    const tmp = file + ".dshm-autofix.tmp";
    fs.writeFileSync(tmp, out, "utf8");
    try {
      fs.chmodSync(tmp, mode);
    } catch {
      /* ignore */
    }
    fs.renameSync(tmp, file);
    log(`已补 #78 overlay .bak 回退并落下 marker = ${file}`);
  } catch (error) {
    log(`补 #78 overlay .bak 回退失败：${String(error)}`);
  }
}

// 模块导入期就先设一次，保证 dsh-purge 第一次刷新状态时已经能看到。
try {
  const base = pin();
  repairOverlayFallback(base);
} catch {
  /* ignore */
}

export function apply(ctx) {
  try {
    const base = pin();
    repairOverlayFallback(base);
  } catch {
    /* ignore */
  }
  try {
    ctx.effect(() => {
      const timer = setInterval(() => {
        try {
          const base = pin();
          repairOverlayFallback(base);
        } catch {
          /* ignore */
        }
      }, 30000);
      return () => clearInterval(timer);
    });
  } catch {
    /* 没有 effect 也不影响导入期那次 pin */
  }
}
