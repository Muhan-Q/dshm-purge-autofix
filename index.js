// dshm-purge-autofix — DSHM 端侧伴生 bundle。
//
// 作用：在每个 DSH 进程里，把当前 DSHM 核心的 @deepseek-ai 写进 DSH_BASE。
// dsh-purge 的 currentHost() 认 DSH_BASE（上游明确支持的通用选择器），
// 所以 dsh-purge 以后怎么升级都不用再改它的 lib/instance.js。
//
// 数据来源：DSHM 注入的 DSHM_CORE_DIR；拿不到时回退扫描 <dsh>/cores。

import fs from "node:fs";
import path from "node:path";

export const name = "dshm-purge-autofix";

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

// 模块导入期就先设一次，保证 dsh-purge 第一次刷新状态时已经能看到。
try {
  pin();
} catch {
  /* ignore */
}

export function apply(ctx) {
  try {
    pin();
  } catch {
    /* ignore */
  }
  try {
    ctx.effect(() => {
      const timer = setInterval(() => {
        try {
          pin();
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
