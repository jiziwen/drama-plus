#!/usr/bin/env node

// .agents/skills/drama-plus-bridge/scripts/standalone-cli.ts
import fs13 from "node:fs";
import path13 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/novel.ts
import fs from "node:fs";
import path from "node:path";
var CHAPTER_HEADING_RE = /^\s*(?:第[零一二三四五六七八九十百千万两0-9]{1,8}[章节回卷部]|Chapter\s+\d+|番外[一二三四五六七八九十0-9\s：:])/iu;
var DEFAULT_WINDOW_MAX_CHARS = 22e3;
var FALLBACK_CHUNK_CHARS = 2500;
function normalizeText(raw) {
  return raw.replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
}
function splitNovelIntoChapters(text) {
  const normalized = normalizeText(text);
  const lines = normalized.split("\n");
  const headingLines = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.length > 80) continue;
    if (CHAPTER_HEADING_RE.test(trimmed)) headingLines.push({ line: i + 1, title: trimmed });
  }
  const chapters = [];
  if (headingLines.length >= 2) {
    for (let i = 0; i < headingLines.length; i++) {
      const startLine = i === 0 ? 1 : headingLines[i].line;
      const endLine = i + 1 < headingLines.length ? headingLines[i + 1].line - 1 : lines.length;
      const chars = lines.slice(startLine - 1, endLine).join("\n").length;
      chapters.push({ index: i + 1, title: headingLines[i].title, chars, startLine, endLine });
    }
    return { lines, chapters };
  }
  let chunkStart = 1;
  let acc = 0;
  let idx = 1;
  for (let i = 0; i < lines.length; i++) {
    acc += lines[i].length + 1;
    const isLast = i === lines.length - 1;
    if (acc >= FALLBACK_CHUNK_CHARS && lines[i].trim() === "" || acc >= FALLBACK_CHUNK_CHARS * 1.4 || isLast) {
      const endLine = i + 1;
      const chars = lines.slice(chunkStart - 1, endLine).join("\n").length;
      if (chars > 0) {
        chapters.push({
          index: idx++,
          title: headingLines[0]?.title && idx === 2 ? headingLines[0].title : `第${idx - 1}段`,
          chars,
          startLine: chunkStart,
          endLine
        });
      }
      chunkStart = endLine + 1;
      acc = 0;
    }
  }
  if (chapters.length === 0) {
    chapters.push({ index: 1, title: "全文", chars: normalized.length, startLine: 1, endLine: lines.length });
  }
  return { lines, chapters };
}
function buildPlanningWindows(params) {
  const { lines, chapters } = splitNovelIntoChapters(params.sourceText);
  const startIdx = Math.max(1, params.chapterStart ?? 1);
  const endIdx = Math.min(chapters.length, params.chapterEnd ?? chapters.length);
  const chosen = chapters.filter((c) => c.index >= startIdx && c.index <= endIdx);
  const list = chosen.length > 0 ? chosen : chapters;
  const maxChars = params.maxWindowChars ?? DEFAULT_WINDOW_MAX_CHARS;
  const winDir = path.join(params.workDir, "windows");
  fs.mkdirSync(winDir, { recursive: true });
  fs.writeFileSync(path.join(params.workDir, "novel_source.txt"), normalizeText(params.sourceText), "utf8");
  const windows = [];
  let bucket = [];
  let bucketChars = 0;
  const flush = () => {
    if (bucket.length === 0) return;
    const winIdx = windows.length + 1;
    const sLine = bucket[0].startLine;
    const eLine = bucket[bucket.length - 1].endLine;
    const numbered = lines.slice(sLine - 1, eLine).map((l, offset) => `L${sLine + offset}: ${l}`).join("\n");
    const filePath = path.join(winDir, `win_${String(winIdx).padStart(3, "0")}.txt`);
    fs.writeFileSync(filePath, numbered, "utf8");
    windows.push({
      windowIndex: winIdx,
      filePath,
      chapterStart: bucket[0].index,
      chapterEnd: bucket[bucket.length - 1].index,
      startLine: sLine,
      endLine: eLine,
      chars: bucketChars
    });
    bucket = [];
    bucketChars = 0;
  };
  for (const ch of list) {
    if (bucket.length > 0 && bucketChars + ch.chars > maxChars) flush();
    bucket.push(ch);
    bucketChars += ch.chars;
  }
  flush();
  const totalSelectedChars = list.reduce((sum, c) => sum + c.chars, 0);
  fs.writeFileSync(
    path.join(params.workDir, "novel_index.json"),
    JSON.stringify({ totalChapters: chapters.length, selectedChapters: list.length, totalSelectedChars, windows }, null, 2),
    "utf8"
  );
  return { windows, lines, totalSelectedChars, selectedChapters: list.length };
}
function readEpisodePlan(planPath) {
  if (!fs.existsSync(planPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(planPath, "utf8"));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.episodes) ? raw.episodes : [];
    const out = [];
    for (let idx = 0; idx < list.length; idx++) {
      const obj = list[idx] && typeof list[idx] === "object" ? list[idx] : {};
      const num = Number(obj.episode ?? obj.number ?? idx + 1);
      if (!Number.isFinite(num) || num <= 0) continue;
      const startLine = Number(obj.startLine ?? obj.start_line);
      const endLine = Number(obj.endLine ?? obj.end_line);
      out.push({
        episode: Math.round(num),
        title: String(obj.title ?? `第${num}集`).trim(),
        ...Number.isFinite(startLine) && startLine > 0 ? { startLine: Math.round(startLine) } : {},
        ...Number.isFinite(endLine) && endLine > 0 ? { endLine: Math.round(endLine) } : {},
        ...typeof obj.notes === "string" ? { notes: obj.notes } : {}
      });
    }
    return out.sort((a, b) => a.episode - b.episode);
  } catch {
    return [];
  }
}
function mergeGlobalRegistries(globalPath, deltaPath) {
  if (!fs.existsSync(deltaPath)) return;
  let delta;
  try {
    delta = JSON.parse(fs.readFileSync(deltaPath, "utf8"));
  } catch {
    return;
  }
  if (!fs.existsSync(globalPath)) {
    fs.writeFileSync(globalPath, JSON.stringify(delta, null, 2), "utf8");
    return;
  }
  let base;
  try {
    base = JSON.parse(fs.readFileSync(globalPath, "utf8"));
  } catch {
    fs.writeFileSync(globalPath, JSON.stringify(delta, null, 2), "utf8");
    return;
  }
  const mergeList = (keyField, baseArr, deltaArr) => {
    const out = Array.isArray(baseArr) ? [...baseArr] : [];
    const byKey = /* @__PURE__ */ new Map();
    out.forEach((item, i) => {
      const k = String(item?.[keyField] ?? item?.name ?? "").trim();
      if (k) byKey.set(k, i);
    });
    if (!Array.isArray(deltaArr)) return out;
    for (const raw of deltaArr) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw;
      const k = String(item[keyField] ?? item.name ?? "").trim();
      if (!k) continue;
      const idx = byKey.get(k);
      if (idx === void 0) {
        byKey.set(k, out.length);
        out.push(item);
      } else {
        const prev = out[idx];
        const merged = { ...item, ...prev };
        if (Array.isArray(prev.costumes) || Array.isArray(item.costumes)) {
          merged.costumes = [.../* @__PURE__ */ new Set([...Array.isArray(prev.costumes) ? prev.costumes : [], ...Array.isArray(item.costumes) ? item.costumes : []])];
        }
        out[idx] = merged;
      }
    }
    return out;
  };
  const next = {
    ...base,
    ...delta,
    characters: mergeList("name", base.characters, delta.characters),
    scenes: mergeList("name", base.scenes, delta.scenes),
    props: mergeList("name", base.props, delta.props),
    creatures: mergeList("name", base.creatures, delta.creatures),
    crowds: mergeList("name", base.crowds, delta.crowds)
  };
  fs.writeFileSync(globalPath, JSON.stringify(next, null, 2), "utf8");
}
function slicePlannedWindows(workDir) {
  const indexFile = path.join(workDir, "novel_index.json");
  const sourceFile = path.join(workDir, "novel_source.txt");
  if (!fs.existsSync(indexFile) || !fs.existsSync(sourceFile)) {
    throw new Error(`请先执行 chunk-novel 初始化目录：${workDir}`);
  }
  const idx = JSON.parse(fs.readFileSync(indexFile, "utf8"));
  const lines = normalizeText(fs.readFileSync(sourceFile, "utf8")).split("\n");
  const registriesPath = path.join(workDir, "registries.json");
  const outDir = path.join(workDir, "episodes_src");
  fs.mkdirSync(outDir, { recursive: true });
  let nextEp = 1;
  const all = [];
  for (const win of idx.windows) {
    const planPath = path.join(workDir, `win_${win.windowIndex}_plan.json`);
    const deltaPath = path.join(workDir, `win_${win.windowIndex}_reg_delta.json`);
    if (fs.existsSync(deltaPath)) mergeGlobalRegistries(registriesPath, deltaPath);
    const planned = readEpisodePlan(planPath);
    if (!planned.length) continue;
    const totalWinLines = Math.max(1, win.endLine - win.startLine + 1);
    for (let i = 0; i < planned.length; i++) {
      const ep = planned[i];
      const epNum = nextEp++;
      let sLine = ep.startLine ?? 0;
      let eLine = ep.endLine ?? 0;
      if (sLine < 1 || eLine < sLine || sLine > lines.length) {
        const perEp = Math.max(1, Math.ceil(totalWinLines / planned.length));
        sLine = Math.max(win.startLine, win.startLine + i * perEp - 2);
        eLine = Math.min(win.endLine, win.startLine + (i + 1) * perEp + 2);
      } else {
        eLine = Math.min(lines.length, eLine);
      }
      const slicePath = path.join(outDir, `ep${String(epNum).padStart(4, "0")}.txt`);
      fs.writeFileSync(slicePath, `${lines.slice(sLine - 1, eLine).join("\n").trim()}
`, "utf8");
      all.push({ ...ep, episode: epNum, startLine: sLine, endLine: eLine, sourceFile: slicePath });
    }
  }
  fs.writeFileSync(path.join(workDir, "episode_plan.json"), JSON.stringify({ episodes: all }, null, 2), "utf8");
  return { totalEpisodes: all.length, episodes: all };
}
function parseStandardScriptEpisodes(text) {
  const chunks = text.replace(/\r\n/g, "\n").split(/(?=^第\d+集[：:])/gmu);
  const out = [];
  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    const m = /^第(\d+)集[：:]\s*([^\n]+)/u.exec(trimmed);
    if (!m) continue;
    const number = Number.parseInt(m[1], 10);
    const title = m[2].trim().replace(/^第\d+集[·：:\s]*/u, "").trim() || m[2].trim();
    const sceneCount = trimmed.match(/^\*{0,2}场次\*{0,2}[：:]/gmu)?.length ?? 0;
    out.push({ number, title, script: `${trimmed}
`, sceneCount });
  }
  return out.sort((a, b) => a.number - b.number);
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage1-exporter.ts
import fs3 from "node:fs";
import path3 from "node:path";
import zlib from "node:zlib";

// .agents/skills/drama-plus-bridge/scripts/lib/stage1-rules.ts
var HEADER_FIELDS = [
  "场次",
  "标题",
  "场景",
  "天气/环境",
  "人物",
  "道具",
  "生物",
  "群众",
  "音色",
  "【台词字数】"
];
var ALLOWED_SCENE_TIMES = ["下雪白天", "夜", "白天", "雪夜"];
var ALLOWED_SCENE_TIME_SET = new Set(ALLOWED_SCENE_TIMES);
var ALLOWED_PROP_STATES = ["撕裂状态", "断裂状态", "碎裂状态"];
var ALLOWED_PROP_STATE_SET = new Set(ALLOWED_PROP_STATES);
var FORBIDDEN_OUTFIT_WORDS = [
  "褶皱",
  "病弱",
  "破损",
  "破烂",
  "染血",
  "带血",
  "带伤",
  "断袖",
  "受伤",
  "狼狈",
  "湿透"
];
var FORBIDDEN_OFFSCREEN_CAST = ["系统", "旁白", "画外音", "信息音轨"];
var FORBIDDEN_FIXED_FURNISHINGS = [
  "龙椅",
  "凤椅",
  "宝座",
  "台阶",
  "丹陛",
  "盘龙柱",
  "巨柱",
  "屏风",
  "御案",
  "条案",
  "挂画",
  "壁画",
  "牌匾",
  "匾额",
  "雕花木窗",
  "木窗",
  "殿门",
  "床榻",
  "龙榻"
];
var FORBIDDEN_DURATION_RE = /(?:总体时长|本场预计时长|预计总时长|预计时长|^\s*(?:\*\*)?时长(?:\*\*)?\s*[：:])/u;
var FORBIDDEN_INFO_PLACEHOLDERS = ["指定人物", "某人", "相关角色", "仅屏幕显示", "仅显示，无人朗读", "无人朗读"];
var FORBIDDEN_VOICE_SUBSTR = ["屏幕", "画面", "字幕", "告示", "招牌"];
var EPISODE_LINE_RE = /^(?:#{1,6}\s*)?第\s*(\d+)\s*集(.*)$/u;
var SCENE_COUNT_RE = /^【总场次数】\s*[：:]\s*(\d+)\s*$/u;
var BARE_SCENE_COUNT_RE = /^总场次数\s*[：:]\s*\d+\s*$/u;
var HEADER_LINE_RE = /^\*\*([^*]+)\*\*[：:]\s*(.+?)\s*$/u;
var SCENE_ID_RE = /^(\d+)-(\d{2,})$/u;
var VOICE_ITEM_RE = /^([^=＝、，,\s]+)[=＝]⏱️\[([^\]]+)\][｜|](\d+岁)$/u;
var DIALOGUE_LINE_RE = /^△\s*([^：:\r\n]+?)[：:]\s*(.+)$/u;
var UNMARKED_SPEAKER_RE = /^[\u4e00-\u9fffA-Za-z0-9_]{1,24}(?:（[^）]{1,20}）|\([^)]{1,20}\))?[：:]\s*\S+/u;
var MIXED_SPEECH_PROSE_RE = /(?:说道|问道|答道|喊道|吼道|冷笑道|怒道|低声道|喃喃道)[：:，,]?\s*[“「『]/u;
var DIVIDER_LINE = "=".repeat(60);
function createAssetRegistrySummary() {
  return {
    characters: /* @__PURE__ */ new Set(),
    scenes: /* @__PURE__ */ new Map(),
    props: /* @__PURE__ */ new Set(),
    creatures: /* @__PURE__ */ new Set(),
    crowds: /* @__PURE__ */ new Set(),
    voices: /* @__PURE__ */ new Map(),
    episodeSceneCounts: /* @__PURE__ */ new Map()
  };
}
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
function splitScriptItems(val) {
  const v = val.trim();
  if (!v || v === "无" || v === "暂无" || v === "-") return [];
  return v.split(/[、，,](?![^（([]*[）)\]])/gu).map((item) => item.trim()).filter(Boolean);
}
function countSpokenChars(text) {
  const matches = text.match(/[0-9A-Za-z\u4e00-\u9fff]/gu);
  return matches ? matches.length : 0;
}
function stripUnquotedParens(text) {
  const quoteRe = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|《[^》]*》/gu;
  const quotes = [];
  for (const m of text.matchAll(quoteRe)) {
    const start = m.index ?? 0;
    quotes.push([start, start + m[0].length]);
  }
  return text.replace(/（[^）]*）|\([^)]*\)/gu, (match, offset) => {
    const end = offset + match.length;
    if (quotes.some(([qs, qe]) => qs <= offset && end <= qe)) {
      return match;
    }
    return "";
  });
}
function checkNoAssetSuffixInSpeech(segment, lineNo, castByBase, creatureByBase, errFn) {
  const bases = [...castByBase.keys(), ...creatureByBase.keys()];
  for (const base of bases) {
    const re = new RegExp(`${escapeRegExp(base)}_`, "u");
    if (re.test(segment)) {
      errFn(lineNo, `口播台词、引号或屏幕文字内严禁泄露资产后缀 \`${base}_...\`: \`${segment}\``);
    }
  }
}
function checkNarrationAssets(line, lineNo, castByBase, castFullSet, propItems, creatureItems, errFn) {
  let masked = line.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|《[^》]*》/gu, "").replace(/【[^】]*】/gu, "");
  const tokens = [...castFullSet, ...propItems, ...creatureItems].sort((a, b) => b.length - a.length);
  for (const tok of tokens) {
    if (!tok) continue;
    masked = masked.split(tok).join(" ".repeat(tok.length));
  }
  for (const [base, fullOpts] of castByBase.entries()) {
    const bareRe = new RegExp(`(?<![\\u4e00-\\u9fffA-Za-z0-9_])${escapeRegExp(base)}(?!_)`, "u");
    if (bareRe.test(masked)) {
      errFn(lineNo, `正文/承接叙述中的在场人物 \`${base}\` 未绑定资产名 [${fullOpts.map((o) => `'${o}'`).join(", ")}]: \`${line}\``);
    }
  }
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage1-validator.ts
import fs2 from "node:fs";
import path2 from "node:path";
function validateStandardScriptText(text, opts) {
  const sourceName = opts?.sourceName ?? "<input>";
  const reg = opts?.summary ?? createAssetRegistrySummary();
  const fixWordCount = Boolean(opts?.fixWordCount);
  const errors = [];
  const normalized = text.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n");
  const hadTrailingNewline = normalized.endsWith("\n");
  const rawLines = normalized.split("\n");
  if (hadTrailingNewline && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  const lines = rawLines.map((ln) => ln.replace(/\s+$/u, ""));
  const err = (lineNo, msg) => {
    errors.push(`${sourceName}:L${lineNo}: ${msg}`);
  };
  const headerFieldSet = new Set(HEADER_FIELDS);
  lines.forEach((ln, index) => {
    const idx = index + 1;
    if (FORBIDDEN_DURATION_RE.test(ln)) {
      err(idx, `严禁输出任何时长字段或时长字样: \`${ln}\``);
    }
    if (BARE_SCENE_COUNT_RE.test(ln)) {
      err(idx, "集头总场次数必须加方括号写为 `【总场次数】：X`（避免站内误判为说话人）");
    }
    if (/^\s*[▲▶▸]/u.test(ln)) {
      err(idx, "台词/OS 前缀必须统一使用空心三角形 `△`，禁止使用实心三角");
    }
    const hm = HEADER_LINE_RE.exec(ln);
    if (hm && headerFieldSet.has(hm[1])) {
      if (hm[2].includes("**")) {
        err(idx, `场头字段值内禁止包含 \`**\`: \`${ln}\``);
      }
    } else if (ln.includes("**")) {
      err(idx, `除场头10个标签外严禁出现 \`**\`: \`${ln}\``);
    }
  });
  let i = 0;
  const n = lines.length;
  let currentEp = null;
  let expectedEpScenes = null;
  let actualEpScenes = 0;
  let dividersInEp = 0;
  const finalizeEpisode = (endLine) => {
    if (currentEp === null) return;
    if (expectedEpScenes === null) {
      err(endLine, `第${currentEp}集缺少 \`【总场次数】：X\` 行`);
    } else if (expectedEpScenes !== actualEpScenes) {
      err(endLine, `第${currentEp}集 \`【总场次数】：${expectedEpScenes}\` 与实际场次数 ${actualEpScenes} 不一致`);
    }
    const expectedDivs = Math.max(actualEpScenes - 1, 0);
    if (dividersInEp !== expectedDivs) {
      err(endLine, `第{currentEp}集`.replace("{currentEp}", String(currentEp)) + `60等号分割线数量应为 ${expectedDivs} 条，实际为 ${dividersInEp} 条`);
    }
    reg.episodeSceneCounts.set(currentEp, actualEpScenes);
  };
  while (i < n) {
    const ln = lines[i];
    const lineNo = i + 1;
    if (!ln) {
      i++;
      continue;
    }
    const epM = EPISODE_LINE_RE.exec(ln);
    if (epM) {
      finalizeEpisode(lineNo);
      currentEp = Number.parseInt(epM[1], 10);
      const rest = epM[2] ?? "";
      if (rest && !/^[\s:：|\-—–]/u.test(rest)) {
        err(lineNo, `集标题 \`第${currentEp}集\` 后必须紧跟冒号或空格以兼容站内导入: \`${ln}\``);
      }
      expectedEpScenes = null;
      actualEpScenes = 0;
      dividersInEp = 0;
      i++;
      while (i < n && !lines[i]) i++;
      if (i < n) {
        const scM = SCENE_COUNT_RE.exec(lines[i]);
        if (scM) {
          expectedEpScenes = Number.parseInt(scM[1], 10);
          i++;
        } else {
          err(i + 1, `集标题正下方必须紧跟 \`【总场次数】：X\`，当前为: \`${lines[i]}\``);
        }
      }
      continue;
    }
    if (ln === DIVIDER_LINE) {
      dividersInEp++;
      i++;
      continue;
    }
    if (ln.startsWith("【30秒编排冲突】")) {
      i++;
      while (i < n && !EPISODE_LINE_RE.test(lines[i])) i++;
      continue;
    }
    if (ln.startsWith("**场次**")) {
      if (currentEp === null) {
        err(lineNo, "出现 `**场次**` 前缺少 `第X集：标题` 集头");
      }
      actualEpScenes++;
      const headerVals = /* @__PURE__ */ new Map();
      let wordCountLineIdx = -1;
      for (let fIdx = 0; fIdx < HEADER_FIELDS.length; fIdx++) {
        const expectedField = HEADER_FIELDS[fIdx];
        if (i + fIdx >= n) {
          err(lineNo, `场头不完整，缺少 \`**${expectedField}**\``);
          break;
        }
        const hLine = lines[i + fIdx];
        const hNo = i + fIdx + 1;
        if ((hLine.match(/\*\*/gu)?.length ?? 0) > 2) {
          err(hNo, `场头每一类必须独立换行，禁止同行拼接多个字段: \`${hLine}\``);
        }
        const hm = HEADER_LINE_RE.exec(hLine);
        if (!hm || hm[1] !== expectedField) {
          err(hNo, `场头第 ${fIdx + 1} 行应为 \`**${expectedField}**：...\`，实际为: \`${hLine}\``);
        } else {
          headerVals.set(expectedField, { lineNo: hNo, value: hm[2].trim() });
          if (expectedField === "【台词字数】") wordCountLineIdx = i + fIdx;
        }
      }
      i += HEADER_FIELDS.length;
      const sceneIdEntry = headerVals.get("场次");
      if (sceneIdEntry) {
        const sm = SCENE_ID_RE.exec(sceneIdEntry.value);
        if (!sm) {
          err(sceneIdEntry.lineNo, `\`**场次**\` 必须严格为 \`集-两位序号\` 且行尾无其他内容，实际为: \`${sceneIdEntry.value}\``);
        } else {
          if (currentEp !== null && Number.parseInt(sm[1], 10) !== currentEp) {
            err(sceneIdEntry.lineNo, `场次集号 ${sm[1]} 与当前第 ${currentEp} 集不一致`);
          }
          if (Number.parseInt(sm[2], 10) !== actualEpScenes) {
            err(sceneIdEntry.lineNo, `场次序号 \`${sceneIdEntry.value}\` 未按 ${String(actualEpScenes).padStart(2, "0")} 顺序递增`);
          }
        }
      }
      const sceneEntry = headerVals.get("场景");
      if (sceneEntry) {
        const envText = headerVals.get("天气/环境")?.value ?? "";
        for (const seg of sceneEntry.value.split("→").map((s) => s.trim()).filter(Boolean)) {
          const parts = seg.split("_");
          if (parts.length !== 3 || parts.some((p) => !p)) {
            err(sceneEntry.lineNo, `\`**场景**\` 必须严格为三段式 \`场景名称_方位_时间/天气\`: \`${seg}\``);
          } else {
            const loc = parts[1];
            const tw = parts[2];
            if (!loc.endsWith("内") && !loc.endsWith("外")) {
              err(sceneEntry.lineNo, `场景第二段方位 \`${loc}\` 必须以 \`内\` 或 \`外\` 结尾（仅区分室内/室外）: \`${seg}\``);
            }
            if (!ALLOWED_SCENE_TIME_SET.has(tw)) {
              err(sceneEntry.lineNo, `场景第三段 \`${tw}\` 非法，仅允许 [${ALLOWED_SCENE_TIMES.map((t) => `'${t}'`).join(", ")}]: \`${seg}\``);
            }
            if (!reg.scenes.has(seg)) reg.scenes.set(seg, envText);
          }
        }
      }
      const castByBase = /* @__PURE__ */ new Map();
      const castFullSet = /* @__PURE__ */ new Set();
      const charEntry = headerVals.get("人物");
      if (charEntry) {
        for (const item of splitScriptItems(charEntry.value)) {
          if (FORBIDDEN_OFFSCREEN_CAST.some((k) => item.includes(k))) {
            err(charEntry.lineNo, `仅发声不出镜的系统/旁白严禁列入 \`**人物**\`: \`${item}\``);
          }
          const parts = item.split("_");
          if (parts.length !== 2 && parts.length !== 3 || parts.some((p) => !p)) {
            err(charEntry.lineNo, `\`**人物**\` 资产必须为 \`人物_服装\` 或 \`人物_服装_状态\`: \`${item}\``);
          } else {
            if (FORBIDDEN_OUTFIT_WORDS.some((fw) => parts[1].includes(fw))) {
              err(charEntry.lineNo, `服装名 \`${parts[1]}\` 内禁止夹杂褶皱/病弱/带血/断袖等状态词（状态须放第3段）: \`${item}\``);
            }
            const base = parts[0];
            const arr = castByBase.get(base) ?? [];
            arr.push(item);
            castByBase.set(base, arr);
            castFullSet.add(item);
            reg.characters.add(item);
          }
        }
      }
      const propItems = [];
      const propEntry = headerVals.get("道具");
      if (propEntry) {
        for (const item of splitScriptItems(propEntry.value)) {
          if (FORBIDDEN_FIXED_FURNISHINGS.some((ff) => item.includes(ff))) {
            err(propEntry.lineNo, `场景自带固定陈设禁止提取进 \`**道具**\`（请移入天气/环境）: \`${item}\``);
          }
          const parts = item.split("_");
          if (parts.length === 2 && !ALLOWED_PROP_STATE_SET.has(parts[1])) {
            err(propEntry.lineNo, `道具状态 \`${parts[1]}\` 非法，未破损省略后缀，破损仅限 [${ALLOWED_PROP_STATES.map((s) => `'${s}'`).join(", ")}]: \`${item}\``);
          } else if (parts.length > 2) {
            err(propEntry.lineNo, `道具最多两段 \`道具名[_破损状态]\`: \`${item}\``);
          }
          propItems.push(item);
          reg.props.add(item);
        }
      }
      const creatureByBase = /* @__PURE__ */ new Map();
      const creatureItems = [];
      const creatureEntry = headerVals.get("生物");
      if (creatureEntry) {
        for (const item of splitScriptItems(creatureEntry.value)) {
          const parts = item.split("_");
          if (parts.length > 2 || parts.some((p) => !p)) {
            err(creatureEntry.lineNo, `生物资产必须为 \`[归属人]生物名\` 或 \`[归属人]生物名_状态\`: \`${item}\``);
          } else if (parts.length === 2 && (parts[1] === "完好" || parts[1] === "正常" || parts[1] === "默认")) {
            err(creatureEntry.lineNo, `生物常态完好时应省略后缀: \`${item}\``);
          }
          const base = parts[0];
          const arr = creatureByBase.get(base) ?? [];
          arr.push(item);
          creatureByBase.set(base, arr);
          creatureItems.push(item);
          reg.creatures.add(item);
        }
      }
      const crowdEntry = headerVals.get("群众");
      if (crowdEntry) {
        for (const item of splitScriptItems(crowdEntry.value)) reg.crowds.add(item);
      }
      const sceneVoices = /* @__PURE__ */ new Set();
      const voiceEntry = headerVals.get("音色");
      if (voiceEntry) {
        for (const entry of splitScriptItems(voiceEntry.value)) {
          const vm = VOICE_ITEM_RE.exec(entry);
          if (!vm) {
            err(voiceEntry.lineNo, `\`**音色**\` 单项格式必须为 \`角色名＝⏱️[描述]｜XX岁\`: \`${entry}\``);
            continue;
          }
          const [_, vName, vDesc, vAge] = vm;
          if (vName.includes("_")) {
            err(voiceEntry.lineNo, `\`**音色**\` 等号前必须用纯名称，不能带 \`_服装\` 后缀: \`${vName}\``);
          }
          if (FORBIDDEN_VOICE_SUBSTR.some((sub) => vName.includes(sub))) {
            err(voiceEntry.lineNo, `\`**音色**\` 名称 \`${vName}\` 禁止含 屏幕/画面/字幕/告示/招牌 字样`);
          }
          const canonicalVoice = `⏱️[${vDesc}]｜${vAge}`;
          const existingVoice = reg.voices.get(vName);
          if (existingVoice && existingVoice !== canonicalVoice) {
            err(voiceEntry.lineNo, `角色 \`${vName}\` 音色跨场不一致！先前锁定为 \`${existingVoice}\`，本场为 \`${canonicalVoice}\``);
          } else {
            reg.voices.set(vName, canonicalVoice);
          }
          sceneVoices.add(vName);
        }
      }
      let computedWords = 0;
      let screenPlotWords = 0;
      let socialWords = 0;
      let expectInfoTarget = false;
      let hasTransition = false;
      while (i < n) {
        const bLine = lines[i];
        const bNo = i + 1;
        if (bLine === DIVIDER_LINE || bLine.startsWith("**场次**") || bLine.startsWith("【30秒编排冲突】") || EPISODE_LINE_RE.test(bLine)) {
          break;
        }
        if (!bLine) {
          i++;
          continue;
        }
        if (bLine.startsWith("【下一段分镜承接】") || bLine.startsWith("【下一集分镜承接】")) {
          hasTransition = true;
          checkNarrationAssets(bLine, bNo, castByBase, castFullSet, propItems, creatureItems, err);
          i++;
          continue;
        }
        if (bLine.startsWith("【信息音频：")) {
          if (FORBIDDEN_INFO_PLACEHOLDERS.some((ph) => bLine.includes(ph))) {
            err(bNo, `\`【信息音频】\` 含有禁用占位词或禁令表述: \`${bLine}\``);
          }
          for (const reqKey of ["发声主体：", "可闻范围：", "朗读对象：", "同步状态："]) {
            if (!bLine.includes(reqKey)) {
              err(bNo, `\`【信息音频】\` 缺少 \`${reqKey}\` 字段: \`${bLine}\``);
            }
          }
          const smVoice = /发声主体：([^；;】]+)/u.exec(bLine);
          if (smVoice) {
            const subj = smVoice[1].trim();
            if (subj !== "系统信息音轨" && subj !== "界面信息音轨" && !sceneVoices.has(subj)) {
              err(bNo, `\`【信息音频】\` 发声主体 \`${subj}\` 未在本场 \`**音色**\` 中声明`);
            }
          }
          expectInfoTarget = !bLine.includes("无同文画面");
          i++;
          continue;
        }
        if (bLine.startsWith("△")) {
          if (expectInfoTarget) {
            err(bNo, "`【信息音频】` 紧接行应为屏幕原文块，不能直接跳到 `△` 人物台词");
            expectInfoTarget = false;
          }
          if (bLine.slice(1).includes("△")) {
            err(bNo, `同一行严禁包含两条 \`△\` 台词: \`${bLine}\``);
          }
          const dm = DIALOGUE_LINE_RE.exec(bLine);
          if (!dm) {
            err(bNo, `\`△\` 台词行格式必须为 \`△说话人[（OS/状态）]：台词内容\`: \`${bLine}\``);
          } else {
            const rawSpk = dm[1].trim();
            const spokenBody = dm[2].trim();
            const spkClean = rawSpk.replace(/（[^）]*）|\([^)]*\)/gu, "").trim();
            const baseSpk = spkClean.split("_")[0];
            if (castByBase.has(baseSpk) && !castFullSet.has(spkClean)) {
              const optsStr = (castByBase.get(baseSpk) ?? []).map((o) => `'${o}'`).join(", ");
              err(bNo, `\`△\` 在场说话人 \`${spkClean}\` 必须绑定本场 \`**人物**\` 资产名 [${optsStr}]`);
            }
            if (!sceneVoices.has(baseSpk)) {
              err(bNo, `\`△\` 说话人 \`${baseSpk}\` 未在本场 \`**音色**\` 中声明`);
            }
            checkNoAssetSuffixInSpeech(spokenBody, bNo, castByBase, creatureByBase, err);
            computedWords += countSpokenChars(stripUnquotedParens(spokenBody));
          }
          i++;
          continue;
        }
        if (expectInfoTarget || bLine.startsWith("【") && bLine.endsWith("】")) {
          checkNoAssetSuffixInSpeech(bLine, bNo, castByBase, creatureByBase, err);
          const c = countSpokenChars(bLine);
          if (expectInfoTarget) {
            computedWords += c;
            screenPlotWords += c;
            expectInfoTarget = false;
          } else if (!/^【第.+集完】$/u.test(bLine)) {
            err(bNo, `屏幕原文块 \`${bLine}\` 缺少上方的 \`【信息音频：……】\` 元数据行（若非屏幕文字请改用「」或纯叙述）`);
          }
          i++;
          continue;
        }
        if (bLine.startsWith("「") && bLine.endsWith("」")) {
          checkNoAssetSuffixInSpeech(bLine, bNo, castByBase, creatureByBase, err);
          const c = countSpokenChars(bLine);
          computedWords += c;
          socialWords += c;
          i++;
          continue;
        }
        if (UNMARKED_SPEAKER_RE.test(bLine) || MIXED_SPEECH_PROSE_RE.test(bLine)) {
          err(bNo, `疑似未拆分的台词/OS混排或漏加空心三角形 \`△\`: \`${bLine}\``);
        }
        for (const qm of bLine.matchAll(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|《[^》]*》/gu)) {
          checkNoAssetSuffixInSpeech(qm[0], bNo, castByBase, creatureByBase, err);
        }
        checkNarrationAssets(bLine, bNo, castByBase, castFullSet, propItems, creatureItems, err);
        i++;
      }
      if (expectInfoTarget) err(i, "场尾残留 `【信息音频：……】` 未紧接屏幕原文块");
      if (screenPlotWords > 80) err(lineNo, `本场剧情承载型屏幕信息共 ${screenPlotWords} 字，超过 V6.4 每场 80 字硬上限`);
      if (socialWords > 80) err(lineNo, `本场非关键社交展示文字共 ${socialWords} 字，超过 V6.4 每场 80 字硬上限`);
      if (!hasTransition) err(lineNo, "本场末尾缺少 `【下一段分镜承接】：...` 或 `【下一集分镜承接】：...`");
      const wcEntry = headerVals.get("【台词字数】");
      if (wcEntry) {
        const wm = /^(\d+)字$/u.exec(wcEntry.value);
        if (!wm) {
          err(wcEntry.lineNo, `\`**【台词字数】**\` 格式必须为 \`X字\`，实际为 \`${wcEntry.value}\``);
        } else {
          const declaredWc = Number.parseInt(wm[1], 10);
          if (declaredWc !== computedWords) {
            if (fixWordCount && wordCountLineIdx >= 0) {
              lines[wordCountLineIdx] = `**【台词字数】**：${computedWords}字`;
            } else {
              err(wcEntry.lineNo, `\`**【台词字数】**：${declaredWc}字\` 与按 V6.4 规则实算的 ${computedWords} 字不一致`);
            }
          }
        }
      }
      continue;
    }
    err(lineNo, `集头与首个 \`**场次**\` 之间存在未归属行: \`${ln}\``);
    i++;
  }
  finalizeEpisode(n);
  const fixedText = lines.join("\n") + (hadTrailingNewline ? "\n" : "");
  return { errors, fixedText, summary: reg };
}
function runValidateScriptFiles(paths, fixWordCount = false) {
  const sharedSummary = createAssetRegistrySummary();
  const allErrors = [];
  for (const rawP of paths) {
    const abs = path2.resolve(rawP);
    const content = fs2.readFileSync(abs, "utf8");
    const { errors, fixedText } = validateStandardScriptText(content, {
      sourceName: rawP,
      summary: sharedSummary,
      fixWordCount
    });
    if (fixWordCount && fixedText !== content.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n")) {
      fs2.writeFileSync(abs, fixedText, "utf8");
    }
    allErrors.push(...errors);
  }
  if (allErrors.length > 0) {
    const lines = [
      `VALIDATION FAILED (${allErrors.length} error(s)):`,
      ...allErrors.map((e) => `  - ${e}`)
    ];
    return { passed: false, errors: allErrors, summary: sharedSummary, message: lines.join("\n") };
  }
  const totalEps = sharedSummary.episodeSceneCounts.size;
  let totalScenes = 0;
  for (const c of sharedSummary.episodeSceneCounts.values()) totalScenes += c;
  const message = `VALIDATION PASSED: ${totalEps} episode(s), ${totalScenes} formal 30s scene(s), ${sharedSummary.characters.size} character asset(s), ${sharedSummary.scenes.size} scene asset(s), ${sharedSummary.props.size} prop(s), ${sharedSummary.creatures.size} creature(s), ${sharedSummary.voices.size} locked voice(s).`;
  return { passed: true, errors: [], summary: sharedSummary, message };
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage1-exporter.ts
var CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>
`;
var RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>
`;
var DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>
`;
var STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="PingFang SC"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>
`;
var CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let crc = 4294967295;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 255] ^ crc >>> 8;
  }
  return (crc ^ 4294967295) >>> 0;
}
function buildZipBufferFromEntries(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/gu, "/"), "utf8");
    const rawBuf = typeof entry.data === "string" ? Buffer.from(entry.data, "utf8") : entry.data;
    const compressed = zlib.deflateRawSync(rawBuf);
    const checksum = crc32(rawBuf);
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(67324752, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(2048, 6);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(33, 12);
    localHdr.writeUInt32LE(checksum, 14);
    localHdr.writeUInt32LE(compressed.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);
    localChunks.push(localHdr, nameBuf, compressed);
    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(33639248, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(2048, 8);
    centralHdr.writeUInt16LE(8, 10);
    centralHdr.writeUInt16LE(0, 12);
    centralHdr.writeUInt16LE(33, 14);
    centralHdr.writeUInt32LE(checksum, 16);
    centralHdr.writeUInt32LE(compressed.length, 20);
    centralHdr.writeUInt32LE(rawBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);
    centralChunks.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compressed.length;
  }
  const centralSize = centralChunks.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(101010256, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}
function xmlEscape(s) {
  return s.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}
function naturalCompare(a, b) {
  const tokA = a.split(/(\d+)/u);
  const tokB = b.split(/(\d+)/u);
  const len = Math.max(tokA.length, tokB.length);
  for (let i = 0; i < len; i++) {
    const x = tokA[i] ?? "";
    const y = tokB[i] ?? "";
    if (x === y) continue;
    if (/^\d+$/u.test(x) && /^\d+$/u.test(y)) {
      const diff = Number.parseInt(x, 10) - Number.parseInt(y, 10);
      if (diff !== 0) return diff;
    }
    return x.toLowerCase().localeCompare(y.toLowerCase());
  }
  return 0;
}
function formatMarkdownHardBreaks(cleanLines) {
  const headerFieldSet = new Set(HEADER_FIELDS);
  const out = [];
  for (let idx = 0; idx < cleanLines.length; idx++) {
    const ln = cleanLines[idx];
    const nxt = idx + 1 < cleanLines.length ? cleanLines[idx + 1] : "";
    const isEp = EPISODE_LINE_RE.test(ln) && SCENE_COUNT_RE.test(nxt);
    const hm = HEADER_LINE_RE.exec(ln);
    const isHdr = Boolean(hm && headerFieldSet.has(hm[1]) && nxt);
    out.push(isEp || isHdr ? `${ln}  ` : ln);
  }
  return `${out.join("\n")}
`;
}
function writeDocxFromLines(lines, outPath) {
  const paraXmls = [];
  for (const rawLine of lines) {
    const line = rawLine.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, "");
    if (!line) {
      paraXmls.push("<w:p></w:p>");
      continue;
    }
    const t = xmlEscape(line);
    if (EPISODE_LINE_RE.test(line)) {
      paraXmls.push(
        `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`
      );
    } else if (HEADER_LINE_RE.test(line)) {
      paraXmls.push(`<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`);
    } else {
      paraXmls.push(`<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`);
    }
  }
  const docXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    "  <w:body>",
    paraXmls.join("\n"),
    "    <w:sectPr/>",
    "  </w:body>",
    "</w:document>",
    ""
  ].join("\n");
  const zipBuf = buildZipBufferFromEntries([
    { name: "[Content_Types].xml", data: CONTENT_TYPES_XML },
    { name: "_rels/.rels", data: RELS_XML },
    { name: "word/_rels/document.xml.rels", data: DOC_RELS_XML },
    { name: "word/styles.xml", data: STYLES_XML },
    { name: "word/document.xml", data: docXml }
  ]);
  fs3.writeFileSync(outPath, zipBuf);
}
function buildAssetReportMarkdown(title, reg) {
  const epNums = [...reg.episodeSceneCounts.keys()].sort((a, b) => a - b);
  let totalScenes = 0;
  for (const c of reg.episodeSceneCounts.values()) totalScenes += c;
  const sections = [
    `# 《${title}》全剧标准资产与锁定音色总表`,
    "",
    `- 总集数：${epNums.length} 集`,
    `- 总正式场次数：${totalScenes} 场`,
    `- 人物资产数：${reg.characters.size} 项｜场景资产数：${reg.scenes.size} 项｜道具资产数：${reg.props.size} 项｜生物资产数：${reg.creatures.size} 项｜群众数：${reg.crowds.size} 项｜锁定音色数：${reg.voices.size} 项`,
    "",
    "## 一、人物资产总表（人物名称_服装[_状态]）",
    "",
    ...[...reg.characters].sort().map((item) => `- \`${item}\``),
    "",
    "## 二、场景资产总表（场景名称_方位_时间/天气）",
    "",
    ...[...reg.scenes.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([sc, env]) => `- \`${sc}\`：${env}`),
    "",
    "## 三、独立道具资产总表",
    "",
    ...reg.props.size ? [...reg.props].sort().map((item) => `- \`${item}\``) : ["- 无"],
    "",
    "## 四、生物资产总表（含状态）",
    "",
    ...reg.creatures.size ? [...reg.creatures].sort().map((item) => `- \`${item}\``) : ["- 无"],
    "",
    "## 五、群众资产总表",
    "",
    ...reg.crowds.size ? [...reg.crowds].sort().map((item) => `- \`${item}\``) : ["- 无"],
    "",
    "## 六、全剧永久锁定音色总表",
    "",
    ...[...reg.voices.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([spk, vStr]) => `- \`${spk}＝${vStr}\``)
  ];
  return `${sections.join("\n")}
`;
}
function exportStandardScriptBundle(params) {
  let files = [];
  if (params.inputDir) {
    const inDir = path3.resolve(params.inputDir);
    files = fs3.readdirSync(inDir).filter((f) => {
      const lower = f.toLowerCase();
      if (!lower.endsWith(".md") && !lower.endsWith(".txt")) return false;
      return fs3.statSync(path3.join(inDir, f)).isFile();
    }).sort(naturalCompare).map((f) => path3.join(inDir, f));
    if (!files.length) {
      throw new Error(`ERROR: No .md or .txt batch files found in ${inDir}`);
    }
  } else if (params.inputFile) {
    files = [path3.resolve(params.inputFile)];
  } else {
    throw new Error("必须指定 --input-dir 或 --input-file");
  }
  const chunks = files.map((fp) => fs3.readFileSync(fp, "utf8").replace(/\r\n/gu, "\n").trim());
  const rawMerged = `${chunks.join("\n\n\n")}
`;
  const reg = createAssetRegistrySummary();
  const { errors, fixedText } = validateStandardScriptText(rawMerged, {
    sourceName: "merged_bundle",
    summary: reg,
    fixWordCount: Boolean(params.fixWordCount)
  });
  if (errors.length > 0) {
    throw new Error(`EXPORT ABORTED — ${errors.length} validation error(s):
${errors.map((e) => `  - ${e}`).join("\n")}`);
  }
  const epNums = [...reg.episodeSceneCounts.keys()].sort((a, b) => a - b);
  if (epNums.length > 0) {
    const start = epNums[0];
    const contiguous = epNums.every((num, idx) => num === start + idx);
    if (!contiguous) {
      throw new Error(`EXPORT ABORTED — Episode numbers are not contiguous: [${epNums.join(", ")}]`);
    }
  }
  const outDir = path3.resolve(params.outputDir);
  fs3.mkdirSync(outDir, { recursive: true });
  const cleanLines = fixedText.replace(/\n+$/u, "").split("\n").map((ln) => ln.replace(/\s+$/u, ""));
  const mdPath = path3.join(outDir, `${params.title}_标准剧本汇总.md`);
  const txtPath = path3.join(outDir, `${params.title}_标准剧本汇总.txt`);
  const docxPath = path3.join(outDir, `${params.title}_标准剧本汇总.docx`);
  const assetPath = path3.join(outDir, "全剧资产总表.md");
  fs3.writeFileSync(mdPath, formatMarkdownHardBreaks(cleanLines), "utf8");
  fs3.writeFileSync(txtPath, `${cleanLines.join("\n")}
`, "utf8");
  writeDocxFromLines(cleanLines, docxPath);
  fs3.writeFileSync(assetPath, buildAssetReportMarkdown(params.title, reg), "utf8");
  return { mdPath, txtPath, docxPath, assetPath, lineCount: cleanLines.length };
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage2-compiler.ts
import fs6 from "node:fs";
import path6 from "node:path";

// backend/src/services/script-video-asset-image-prompt.ts
var previousCharacterLayout = [
  "角色设定参考图（正脸特写＋三视图）。左侧是正脸特写，完整展示头部和肩部。右侧按正面、90 度侧面、背面排列三张等高全身图，头顶和脚底对齐。",
  "四个视图是同一角色的同一套造型，面容、发型、体型、服装和配饰一致。面部表情中性，全身采用自然 A 字站姿。纯白背景，柔和均匀的光线。画面无文字、水印或其他人物。",
  "构图以以上布局为准，以下描述用于角色设定和画风。",
  ""
].join("\n");
var characterLayoutTitle = "角色设定参考图（正脸特写＋服装三视图＋细节特写）。";
var characterLayoutClosing = "构图采用上述布局，以下描述用于角色设定和画风。";
var characterLayout = [
  characterLayoutTitle + "16:9 横向构图，纯白无缝背景，柔和均匀的棚拍光。",
  "左侧约占 32%，为正面头部与肩胸肖像特写。完整展示头顶、面容、发型、已有发饰和服装真实领口层次，角色表情中性。",
  "中部约占 54%，从左到右并排展示严格正面、严格 90 度侧面、严格 180 度背面三个完整全身视图。三个视图均从头顶到鞋底完整入镜，完整保留头部、面容、发型、服装与鞋靴。",
  "三个全身视图严格遵循经典 0.618 黄金人体解剖比例（约 7.5–8 头身影视演员挺拔身姿）：肩宽自然适中（约两头至两头半宽，头肩比例协调）；腰线/腰带位于全身黄金分割点（头顶至腰线占总身高约 38%，腰线至鞋底占总身高约 62%）；胯部/裆线位于全身总高度正中 50%（上半身与下肢等长）；自然垂臂时手腕齐平胯部、指尖落在大腿中上段（明显高于膝盖），大腿与小腿修长匀称有力。",
  "三个全身视图上下预留充足纯白留白（人物总高约占画布高度的 75%–80%，头顶与鞋底均不贴画布边缘），三幅全身严格等比例同身高，发髻顶端、肩线与鞋底基线齐平于同一水平线；自然放松站姿，双臂自然垂落，双手放松空置，不持道具。同一角色的五官、体型、服装和配饰（古装交领统一传统右衽，穿着者左襟压右襟，从观众视角呈小写 y 字形向右腋掩合）在不同视角完全一致。",
  "最右侧约占 14%，从上到下排列三个矩形细节特写，格间以窄白色留白分隔。依次优先展示发型或发饰、肩部或领口的结构与工艺、腰部结构或配饰。按角色已有设定选取辨识细节。",
  "保持各栏服装的颜色、材质、纹样和配饰一致。肤色干净自然，不参考明星或真实网红面容。画面无文字、标签、水印、官方徽章标志或其他人物。" + characterLayoutClosing
].join("\n");
var sceneLayoutHeading = "[5.三宫格多机位排版]";
var sceneLayoutStart = /\[5[.．]\s*(?:四宫格|三宫格|三视角|三视图)?多机位排版\]/u;
var explicitOutdoorTypePattern = /类型\s*[:：]\s*(?:室外|户外|露天|自然环境|半开放|庭院|广场|街道|山林)/u;
var explicitIndoorTypePattern = /类型\s*[:：]\s*[^；。\n]*?(?:室内|殿内|房内|舱内|密室|地宫|牢房|死牢)/u;
var outdoorSceneCuePattern = /(?:室外|户外|露天|大殿外|殿外|宫外|府外|城外|广场|校场|外长廊|长廊|庭院|院落|花园|御道|街道|街巷|山林|山谷|荒野|渡口|码头|竹林|城门外)/u;
var indoorSceneCuePattern = /(?:室内|殿内|大殿内|宫内|寝宫|寝殿|房内|客房|书房|书斋|大堂|正堂|偏殿|正殿|厅内|天牢|牢房|石室|密室|地牢|帐内|营帐|客栈|酒楼|茶楼|车厢|船舱|洞府)/u;
function isIndoorScenePrompt(prompt, name) {
  const combined = `${name ?? ""}
${prompt}`;
  if (explicitOutdoorTypePattern.test(prompt)) return false;
  if (explicitIndoorTypePattern.test(prompt)) {
    if (/(?:经庭院|越庭院|俯全院|露天庭院|庭院平拍)/u.test(prompt)) return false;
    return true;
  }
  if (outdoorSceneCuePattern.test(name ?? "")) return false;
  if (indoorSceneCuePattern.test(combined) && !outdoorSceneCuePattern.test(prompt)) return true;
  return /(?:四壁|围墙内|高顶|殿门|房门|宫殿内|殿内)/u.test(prompt) && !outdoorSceneCuePattern.test(name ?? "");
}
var crowdLayout = "群众群像参考图，16:9 横向构图，纯白无缝背景，柔和均匀光线。按描述人数正面全身自然错落站立，头顶至鞋底完整入镜，真实自然 6.5–7 头身比例，互不遮挡。每个人的长相、身形和服饰有辨识度，双手空置自然垂落。单幅画面，不分栏，不做局部特写。";
function stripCharacterLayout(prompt) {
  for (const prefix of [characterLayout + "\n", previousCharacterLayout]) {
    if (prompt.startsWith(prefix)) return prompt.slice(prefix.length);
  }
  if (prompt.startsWith(characterLayoutTitle)) {
    const layoutEnd = prompt.indexOf(characterLayoutClosing);
    if (layoutEnd !== -1) return prompt.slice(layoutEnd + characterLayoutClosing.length).trimStart();
  }
  return prompt;
}
function scriptVideoAssetImagePrompt(kind, prompt, name, isCrowd = false) {
  if (kind === "character" && isCrowd) {
    const body = stripCharacterLayout(prompt);
    return !body || body.startsWith(crowdLayout) ? body : crowdLayout + "\n" + body;
  }
  if (!prompt.trim()) return prompt;
  if (kind === "prop" || kind === "creature") {
    if (/白(?:色)?(?:无缝)?背景|白底/u.test(prompt) && /居中/u.test(prompt) && /完整(?:展示|入镜|入画)|(?:全身|本体)完整/u.test(prompt) && /(?:只|仅)(?:出现|展示|呈现)|无(?:额外)?人物/u.test(prompt)) return prompt;
    const subject = kind === "prop" ? "道具" : "生物";
    const display = kind === "prop" ? "清晰呈现材质与外形" : "保持自然体态与比例";
    return `${subject}单体参考图。纯白无缝背景，居中以单一视角完整展示${name ? `「${name}」` : "本体"}，${display}。画面只出现该资产及其固有部件，不分屏、不拼贴，无额外人物、手部、其他生物、陪衬道具、剧情布景、可辨文字、标志和水印。以下描述只用于本体外观与画风。
` + prompt;
  }
  if (kind === "scene") {
    if (sceneLayoutStart.test(prompt)) return prompt;
    const indoor = isIndoorScenePrompt(prompt, name);
    return [
      prompt,
      "",
      sceneLayoutHeading,
      "一张 16:9 横向场景设定图，分为「左一右二」三宫格（仅用细线分隔），三幅都是同一三维空间的固定机位空镜。以场景档案定义的入口、空间主轴和固定地标为准；开放空间以主要通道的进入方向作为入口基准。",
      indoor ? "左侧通高格（约占画幅左半 50% 宽、通高，接近 1:1 画幅）：室内高位斜俯拍。机位严格位于完整封闭的室内入口侧上方、低于天花板与横梁下沿的室内空间内部，以广角向下约 35°–45° 斜俯拍，完整呈现深处主墙、中央动线与左右两侧立面；画面上方若带到顶面仅呈现正常的完整室内天花板与吊灯，严禁剖顶、掀屋顶、建筑模型剖切视角或微缩沙盘感，严禁露出墙体顶断面、屋顶外沿或裸露房梁结构；唯一入口大门位于机位正下方背后不入画，左右两侧墙严禁开设额外门洞或通道口。" : "左侧通高格（约占画幅左半 50% 宽、通高，接近 1:1 画幅）：高空斜俯拍。从入口一侧或东南高空约 45° 斜俯瞰，完整呈现整体地形边界、核心结构、中轴动线与出入口方位，各区空间关系保持一致。",
      indoor ? "右上格（约占右半宽上半高，标准 16:9 横屏）：入口向内平视正视。从唯一入口内侧沿主轴向内平视，前景交代中轴动线，中景交代核心空间，远景正对深处主墙与主景，左右交代两侧立面。" : "右上格（约占右半宽上半高，标准 16:9 横屏）：入口向内平视正视。从入口或主通道沿主轴向内平视，前景交代通道和动线，中景交代核心空间，远景交代边界或地标。",
      indoor ? "右下格（约占右半宽下半高，标准 16:9 横屏）：朝入口 180° 平拍反打。从场景深处主景前方向唯一入口沿主轴 180° 反拍，正前清晰交代入口大门全貌与中轴地面，原左手墙陈设在画面右侧、原右手墙陈设在画面左侧，位于机位身后的深处主景本格不出现，建筑、地标和通道的实际位置一致。" : "右下格（约占右半宽下半高，标准 16:9 横屏）：朝入口 180° 平拍反打。从场景深处沿主轴朝入口反拍，原左手边景物在画面右侧、原右手边景物在画面左侧，位于机位身后的深处主景本格不出现，建筑、地标和通道的实际位置一致。",
      "三格沿用同一地点、同一时刻，唯一出入口方位、结构、尺度、陈设位置、材质、光源方向和天气严格一致，只变化机位。画面为纯净无字空镜，严禁在任何格内或左上角添加机位标签、场景名、文字说明、标题条、边框标注或可辨文字；全场无人物、人体、剪影、镜面人影、人像照片、人形雕像、动物、标志和水印。"
    ].join("\n");
  }
  if (kind !== "character" || prompt.startsWith(characterLayout)) return prompt;
  const description = stripCharacterLayout(prompt);
  return characterLayout + "\n" + description;
}

// backend/src/services/script-video-asset-style-filter.ts
var META_WRAPPER_RE = /具体内容（需根据[^）]*）（需根据[^）]*）[^：:\r\n]*[：:]?/gu;
var LINE_LABEL_PREFIX_RE = /^(?:全局核心要求复核确认画面(?:风格|为)|相机\s*\/\s*镜头参数|光影质感|画质规格|色调倾向|影调)\s*[：:]?\s*/u;
var UNIVERSAL_STATIC_DROP_RE = new RegExp([
  // Video / audio / subtitle noise
  "^\\d+\\s*帧",
  "全程无背景音乐",
  "(?:禁止(?:生成|出现)|不许出现|避免)(?:背景音乐|环境氛围音|字幕|文字)",
  "无字幕",
  "不要出现重复的人物",
  "只有(?:必要物理)?音效",
  "仅保留对白",
  "(?:^|和)角色台词$",
  "^具体内容$",
  "^图片画风影调参考$",
  // Kelvin color temperatures (4-5 digits + K, e.g. 3200K / 4200K / 5500K / 6500K; preserves 4K / 8K resolution!) & white balance
  "\\b[1-9]\\d{3,4}\\s*[kK]\\b",
  "白平衡",
  "色温",
  "white\\s*balance",
  "color\\s*temperature",
  // Portrait lens shallow depth-of-field / bokeh (breaks full-body 3-views and 3-grid scene sheets)
  "f\\/\\d+(?:\\.\\d+)?\\s*大光圈",
  "超浅景深",
  "浅景深",
  "焦外柔焦",
  "眼部对焦",
  "\\d+mm(?:\\/\\d+mm)?\\s*中长焦定焦",
  // Global daylight / bright exposure / time-of-day / moody hard-shadow overrides
  "漫反射散射光",
  "均匀散射光",
  "曝光(?:均匀|充足|偏高|偏低)",
  "(?:高|低)曝光",
  "明亮通透",
  "清爽明亮",
  "清爽通透",
  "^明亮$",
  "明亮高质感",
  "整体画面清爽",
  "禁止生成黑夜感",
  "暗部保留充足细节",
  "(?:白天|室内|夜晚)场景(?:保持|使用)",
  "自然日光",
  "街道阳光",
  "光线穿过室内窗边",
  "现代浪漫感",
  "正午",
  "暖阳",
  "城市夜景灯光",
  "咖啡厅玻璃",
  "霓虹反射",
  "natural\\s+daylight",
  "nostalgic\\s+warm\\s+glow",
  "light\\s+airy\\s+atmosphere",
  "dramatic\\s+anime\\s+key\\s+lighting",
  "低调戏剧光",
  "伦勃朗光",
  "硬调肖像",
  "Chiaroscuro",
  "高反差硬光",
  "侧前方主光",
  "弱轮廓光",
  "低调布光",
  "深邃阴影",
  "硬光质感",
  "暗部压黑",
  "柔和高反差但不压黑",
  "画面带有柔和泛光",
  "清晰自然方向光照射",
  "体积光轻微可见",
  "(?:暖|冷)色调",
  "电影\\s*LUT\\s*调色",
  "蓝灰低饱和调色",
  "^暗色系$",
  "冷暖对比",
  "恋爱氛围"
].join("|"), "iu");
var HUMAN_PORTRAIT_DROP_RE = new RegExp([
  "人物皮肤",
  "角色皮肤",
  "皮肤(?:覆|纹理|触发|内部|细节)",
  "哑光定妆",
  "散粉感",
  "真实肌理",
  "细微毛孔",
  "毛孔细节",
  "肤质细腻",
  "肤色",
  "血肉感",
  "自然血色",
  "发丝",
  "自然黑发",
  "微表情",
  "面部(?:光影|干爽)",
  "无泪痕",
  "人物面部",
  "写实人像",
  "单反定妆照",
  "人物质感",
  "布料动力学",
  "character\\s+design",
  "large-eyed"
].join("|"), "iu");
var ISOLATED_OBJECT_ENV_DROP_RE = new RegExp([
  "^16:9\\s*画幅$",
  "暗部(?:层次|黑位)扎实",
  "高光轻柔收束",
  "实拍纪实(?:电影)?氛围",
  "远景空气透视",
  "空间纵深强",
  "空气中有干净细腻的氛围感",
  "painted\\s+backgrounds",
  "hand-painted.*backgrounds",
  "storybook\\s+atmosphere",
  "background\\s+art\\s+quality"
].join("|"), "iu");
var NIGHT_OR_DARK_NAME_RE = /(?:^|[_｜|\-\s·])(?:夜|夜间|深夜|子夜|雪夜|雨夜|凌晨)(?:$|[_｜|\-\s·])|(?:夜景|黑夜|地牢|死牢|天牢|密室|地宫)/u;
var NIGHT_OR_DARK_DESC_RE = /(?:深夜|子夜|黑夜|纯黑如墨|极低照度|深靛蓝|暗夜)/u;
function isNightOrDarkSceneAsset(opts) {
  const header = `${opts.name ?? ""} ${opts.assetIdentity ?? ""}`;
  if (NIGHT_OR_DARK_NAME_RE.test(header)) return true;
  return Boolean(opts.description && NIGHT_OR_DARK_DESC_RE.test(opts.description));
}
function rewriteMixedClauseForNonCharacter(clause, kind) {
  let out = clause.replace(/未修图(?:影视剧|古装剧组)?单反定妆照(?:与)?/gu, "").replace(
    /保留人物与服(?:饰|化道)固有色/gu,
    kind === "scene" ? "保留建筑与环境器物固有色" : kind === "prop" ? "保留器物固有色" : "保留生物固有色"
  ).replace(
    /超精致\s*3D\s*建模人物/gu,
    kind === "scene" ? "超精致 3D 场景建模" : kind === "prop" ? "超精致 3D 器物建模" : "超精致 3D 生物建模"
  );
  if (kind === "scene") {
    out = out.replace(/棉麻布料垂坠与(?=.+器物)/gu, "").replace(/金属兵刃带(?=.+旧化质感)/gu, "金属与器物带");
  } else if (kind === "prop") {
    out = out.replace(/棉麻布料垂坠与(?=.+器物)/gu, "");
  }
  return out.trim();
}
function adaptStylePrefixForAsset(stylePrefix, opts) {
  const raw = (stylePrefix ?? "").trim();
  if (!raw) return "";
  const usesAsciiPunct = !/[，。；]/u.test(raw) && /,\s/u.test(raw);
  const cleanedBlock = raw.replace(META_WRAPPER_RE, "\n");
  const rawClauses = cleanedBlock.split(/[\r\n]+/u).map((line) => line.trim().replace(LINE_LABEL_PREFIX_RE, "")).flatMap((line) => line.split(/[，；。]+|,\s+|;\s+|\.\s+/u));
  const kept = [];
  const seen = /* @__PURE__ */ new Set();
  for (const piece of rawClauses) {
    let clause = piece.trim().replace(/^[、，,;；.。：:\s]+|[、，,;；.。\s]+$/gu, "");
    if (!clause) continue;
    if (opts.kind !== "character") {
      clause = rewriteMixedClauseForNonCharacter(clause, opts.kind);
      if (!clause) continue;
    }
    if (clause.includes("、") && !/(?:织物|皮毛|器物|材质|纹理)/u.test(clause)) {
      const subKept = clause.split("、").map((s) => s.trim()).filter((s) => s && !UNIVERSAL_STATIC_DROP_RE.test(s) && (opts.kind === "character" || !HUMAN_PORTRAIT_DROP_RE.test(s)));
      clause = subKept.join("、");
      if (!clause) continue;
    }
    if (UNIVERSAL_STATIC_DROP_RE.test(clause)) continue;
    if (opts.kind !== "character" && HUMAN_PORTRAIT_DROP_RE.test(clause)) continue;
    if ((opts.kind === "prop" || opts.kind === "creature") && ISOLATED_OBJECT_ENV_DROP_RE.test(clause)) continue;
    const dedupeKey = clause.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    kept.push(clause);
  }
  if (!kept.length) return "";
  return usesAsciiPunct ? kept.join(", ") : `${kept.join("，")}。`;
}
function sanitizeExtractedAssetPrompt(kind, prompt, name, assetIdentity) {
  let out = prompt.trim();
  if (!out) return out;
  if (kind === "scene") {
    out = out.replace(/^(\[0[.．]\s*画风与光影\]\s*[:：]?\s*)([^\r\n]+)/mu, (_all, tag, body) => {
      const hasEmptyShotTail = /纯空镜/u.test(body);
      const adapted = adaptStylePrefixForAsset(body.replace(/[，,、\s]*纯空镜[。.]?/gu, ""), {
        kind: "scene",
        name,
        assetIdentity,
        description: out
      }).replace(/[。.]$/u, "");
      const core = adapted || "沿用项目画风媒介质感";
      return `${tag}${hasEmptyShotTail ? `${core}，纯空镜。` : `${core}。`}`;
    });
    if (isNightOrDarkSceneAsset({ name, assetIdentity, description: out })) {
      out = out.replace(/[1-9]\d{3,4}\s*[kK]\s*正午[^，,；;。\r\n]*[，,；;]?/gu, "").replace(/正午(?:清澈)?(?:浅暖白)?日光[，,；;]?/gu, "").replace(/白天场景保持明亮自然日光[，,]?\s*禁止生成黑夜感[，,；;。]?/gu, "");
    }
  }
  return out;
}
function mergeAdaptedStyleIntoAssetPrompt(stylePrefix, opts) {
  const sanitizedDesc = sanitizeExtractedAssetPrompt(opts.kind, opts.description, opts.name, opts.assetIdentity);
  const adapted = adaptStylePrefixForAsset(stylePrefix, opts);
  if (!adapted) return sanitizedDesc;
  const adaptedCore = adapted.replace(/[。.]$/u, "").trim();
  const firstClause = adaptedCore.split(/[，,]/u)[0]?.trim() || "";
  if (sanitizedDesc.includes(adaptedCore) || firstClause.length >= 6 && sanitizedDesc.includes(firstClause)) {
    return sanitizedDesc;
  }
  if (opts.kind === "scene") {
    if (/^\[0[.．]\s*画风/mu.test(sanitizedDesc)) return sanitizedDesc;
    if (/^\[1[.．]\s*空间档案\]/mu.test(sanitizedDesc)) {
      return `[0.画风与光影] ${adaptedCore}，纯空镜。
${sanitizedDesc}`;
    }
  }
  return `${adapted}
${sanitizedDesc}`;
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-pack-builders.ts
import { createHash as createHash2 } from "node:crypto";
import fs5 from "node:fs";
import path5 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-style-and-schema.ts
import { createHash } from "node:crypto";
import fs4 from "node:fs";
import os from "node:os";
import path4 from "node:path";
function normalizePackKey(value) {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, "");
}
function episodeAssetSourceDigest(script) {
  return createHash("sha256").update(script.trim()).digest("hex");
}
function formatScriptVideoVoiceTemplate(character, voiceTag, dialogue = "把场地清出来，四周派人把守，闲人一概不准靠近。") {
  const prefix = "禁止出现背景音乐，禁止字幕：帮我制作一个视频，一个古风3d人物坐在桌子前，情感丰富地念出这段台词：";
  const speaker = character.trim().replace(/[\r\n]+/gu, " ") || "角色";
  const tag = voiceTag.trim().replace(/[\r\n]+/gu, " ").replace(/^[【[]+|[】\]]+$/gu, "").trim() || "自然声线";
  return `${prefix}
${speaker}：【${tag}】：“${dialogue}”`;
}
function globalSettingsStylePresetId(value) {
  const hex = createHash("sha256").update(`settings-style-preset:${value}`).digest("hex");
  return `custom-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
var BUILTIN_STYLE_SEEDS = [
  {
    id: globalSettingsStylePresetId("photoreal-live"),
    value: "photoreal-live",
    name: "仿真人实拍",
    prefix: "真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部层次扎实，中性真实白平衡，保留人物与服饰固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥蓬松自然发丝与真实微表情，棉麻布料垂坠与器物旧化质感朴实厚重，未修图影视剧单反定妆照实拍纪实氛围。"
  },
  {
    id: globalSettingsStylePresetId("daguaren-live"),
    value: "daguaren-live",
    name: "古装实拍·大官人",
    prefix: "东方古装真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部黑位扎实且保留微弱环境反光，白平衡中性微暖，保留人物与服化道固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥略毛躁自然黑发与真实微表情，粗麻斜纹织物、哑光皮毛与做旧哑光黄铜器物质感朴实厚重，未修图古装剧组单反定妆照与实拍纪实电影氛围。"
  },
  {
    id: globalSettingsStylePresetId("3d"),
    value: "3d",
    name: "3D 漫剧",
    prefix: "8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。"
  },
  {
    id: globalSettingsStylePresetId("cool-tone"),
    value: "cool-tone",
    name: "冷色调",
    prefix: "3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，HDR高动态范围成像，细节极度丰富真实，低调高反差影调，蓝灰低饱和调色，暗部压黑但保留细节，人物皮肤触发高级次表面散射SSS，肤质细腻真实。"
  },
  {
    id: globalSettingsStylePresetId("warm-tone"),
    value: "warm-tone",
    name: "暖色调",
    prefix: "3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，现代甜宠3D漫剧明亮高质感影调，清爽通透，柔和高反差但不压黑，人物皮肤触发高级次表面散射SSS，肤质细腻真实。"
  },
  {
    id: globalSettingsStylePresetId("anime"),
    value: "anime",
    name: "日漫赛璐璐",
    prefix: "Japanese TV anime style, clean cel shading with hard-edged shadow shapes, crisp uniform black line art, vivid saturated color palette, expressive large-eyed character design with on-model proportions, detailed hand-painted anime backgrounds, avoid 3D CGI look, avoid photorealism"
  },
  {
    id: globalSettingsStylePresetId("ghibli"),
    value: "ghibli",
    name: "吉卜力手绘",
    prefix: "Studio Ghibli hand-drawn animation style, soft painterly brushwork with organic hand-crafted line quality, lush warm watercolor painted backgrounds, muted earthy natural color palette, avoid hard cel shading, avoid 3D render look, avoid photorealism"
  },
  {
    id: globalSettingsStylePresetId("watercolor"),
    value: "watercolor",
    name: "水彩绘本",
    prefix: "delicate watercolor storybook illustration, soft translucent color washes, visible cold-press paper texture, fluid hand-painted brushstrokes, harmonious pastel palette, avoid 3D rendering, avoid photorealism"
  },
  {
    id: globalSettingsStylePresetId("comic"),
    value: "comic",
    name: "美式漫画",
    prefix: "Western graphic-novel comic book style, bold confident black ink outlines, halftone dot shading and screentone gradients, dynamic saturated colors, avoid photorealistic rendering, avoid 3D CGI look"
  },
  {
    id: globalSettingsStylePresetId("guofeng"),
    value: "guofeng",
    name: "国风 2.5D",
    prefix: "Chinese guofeng 2.5D illustration style, semi-realistic donghua-quality character art, elegant flowing line work, rich traditional Chinese aesthetic elements, refined silk and fabric textures, avoid photorealism, avoid plastic 3D look"
  },
  {
    id: globalSettingsStylePresetId("webtoon"),
    value: "webtoon",
    name: "韩系网漫",
    prefix: "Korean webtoon manhwa style, clean digital painting with soft gradient shading, slim elegant character proportions, large expressive eyes, avoid 3D render look, avoid photorealism"
  },
  {
    id: globalSettingsStylePresetId("noir"),
    value: "noir",
    name: "黑白漫画",
    prefix: "black and white manga illustration, high-contrast monochrome ink work, dynamic hatching and cross-hatching shading, strictly no color, avoid photorealism, avoid 3D render look"
  },
  {
    id: globalSettingsStylePresetId("pen-ink-sketch"),
    value: "pen-ink-sketch",
    name: "钢笔写生",
    prefix: "monochrome pen-and-ink observational sketch, black ink on subtly textured white drawing paper, economical freehand contours, black and white only, avoid photorealism and 3D rendering"
  },
  {
    id: globalSettingsStylePresetId("skill-native-live"),
    value: "skill-native-live",
    name: "套装自带画风 · 真人实拍",
    prefix: ""
  },
  {
    id: globalSettingsStylePresetId("skill-native-3d"),
    value: "skill-native-3d",
    name: "套装自带画风 · 3D CG",
    prefix: ""
  },
  {
    id: globalSettingsStylePresetId("skill-native-2d"),
    value: "skill-native-2d",
    name: "套装自带画风 · 2D 动漫",
    prefix: ""
  }
];
function readCachedStylePresets(cwd = process.cwd()) {
  const candidates = [
    path4.join(cwd, ".drama-bridge-cache.json"),
    path4.join(os.homedir(), ".config", "drama-plus-bridge", "style-cache.json")
  ];
  for (const fp of candidates) {
    if (!fs4.existsSync(fp)) continue;
    try {
      const parsed = JSON.parse(fs4.readFileSync(fp, "utf8"));
      if (Array.isArray(parsed.stylePresets) && parsed.stylePresets.length > 0) {
        return parsed.stylePresets.filter(
          (s) => Boolean(s && typeof s === "object" && typeof s.name === "string")
        ).map((s) => ({
          id: String(s.id || globalSettingsStylePresetId(s.value || s.name)),
          name: String(s.name),
          prefix: String(s.prefix ?? ""),
          ...s.value ? { value: String(s.value) } : {},
          ...s.description ? { description: String(s.description) } : {}
        }));
      }
    } catch {
    }
  }
  return [];
}
function saveCachedStylePresets(presets, cwd = process.cwd()) {
  const localPath = path4.join(cwd, ".drama-bridge-cache.json");
  try {
    let existing = {};
    if (fs4.existsSync(localPath)) {
      existing = JSON.parse(fs4.readFileSync(localPath, "utf8"));
    }
    fs4.writeFileSync(localPath, JSON.stringify({ ...existing, updatedAt: (/* @__PURE__ */ new Date()).toISOString(), stylePresets: presets }, null, 2), "utf8");
  } catch {
  }
  try {
    const globalDir = path4.join(os.homedir(), ".config", "drama-plus-bridge");
    fs4.mkdirSync(globalDir, { recursive: true });
    fs4.writeFileSync(path4.join(globalDir, "style-cache.json"), JSON.stringify({ updatedAt: (/* @__PURE__ */ new Date()).toISOString(), stylePresets: presets }, null, 2), "utf8");
  } catch {
  }
}
function listAvailableStylePresets(extra) {
  const merged = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of [...extra ?? [], ...readCachedStylePresets(), ...BUILTIN_STYLE_SEEDS]) {
    if (!item.name?.trim() || item.id === "empty") continue;
    const key = normalizePackKey(item.name);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}
function resolveStandaloneStylePreset(query, extra) {
  const all = listAvailableStylePresets(extra);
  if (!query?.trim()) {
    throw new Error(`必须通过 --style 指定画风定调！可选画风：${all.map((s) => `${s.name}(${s.value || s.id})`).join(" / ")}`);
  }
  const q = query.trim().toLowerCase();
  const hit = all.find(
    (s) => s.id.toLowerCase() === q || (s.value ?? "").toLowerCase() === q || s.name.toLowerCase() === q || s.name.toLowerCase().includes(q)
  );
  if (!hit) {
    throw new Error(`未找到画风「${query}」（如刚在网页新建了自定义画风，请先执行 node drama-bridge.mjs sync 同步）。当前可用画风：${all.map((s) => s.name).join(" / ")}`);
  }
  return hit;
}
var DRAMA_3D_HEADER = "8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。";
var DRAMA_3D_COMBAT_HEADER = "8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态、汗渍/血渍附着超写实，布料动力学真实，金属兵刃带使用划痕与旧化质感。";
var LIVE_HEADER = "8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态与面部微表情，面部干爽无泪痕无多余水渍，真实布料垂坠与器物旧化质感。";
var LIVE_COMBAT_HEADER = "8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态、汗渍/血渍自然附着与面部微表情，真实布料垂坠与金属兵刃使用划痕质感。";
function deriveStoryboardStyleProfile(preset) {
  const name = preset?.name?.trim() || "3D 漫剧";
  const prefix = preset?.prefix?.trim() || "";
  const combined = `${name} ${prefix}`;
  const is2dAnime = /2D\s*动漫|日漫|赛璐璐|吉卜力|水彩绘本|cel\s*shading|anime\s*style|Ghibli|watercolor/iu.test(combined) && !/真人实拍|3D\s*CG|3D\s*漫剧/iu.test(name);
  const isLive = !is2dAnime && /仿真人|真人实拍|实拍写实|影视实拍|古装实拍|实拍电影|live-action|photoreal/iu.test(combined) && !/3D\s*CG|3D\s*漫剧|3D\s*建模|UE5/iu.test(name);
  if (isLive) {
    const isNative = /套装自带画风/u.test(name);
    const isDefault = !prefix || prefix.includes("8K 影视级仿真人实拍");
    return {
      mode: "live-action",
      name,
      qualityHeader: isNative ? "（沿用当前套装/Skill 自带真人实拍画质头）" : isDefault ? LIVE_HEADER : `${prefix.replace(/[。.]$/u, "")}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，面部干爽无泪痕无多余水渍。`,
      combatQualityHeader: isNative ? "（沿用当前套装/Skill 自带真人实拍战损画质头）" : isDefault ? LIVE_COMBAT_HEADER : `${prefix.replace(/[。.]$/u, "")}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，真实汗渍/血渍附着。`,
      allowComicImpactFrames: false,
      forbiddenTerms: ["3D 建模人物", "3D建模人物", "3D CG", "UE5 Path Tracing", "虚幻引擎", "Lumen 全局光照", "Nanite", "PBR 物理材质", "赛璐璐", "cel shading", "漫画冲击帧", "黑白红高反差"],
      vfxDirective: "纯电影实拍光影与真实物理特效体系（零 3D 建模词、零动漫赛璐璐、完全禁用黑白红漫画冲击帧）；打斗改用实拍高速手持震动、升格慢动作、真实物理火星与碎石尘爆。"
    };
  }
  if (is2dAnime) {
    const clean2 = prefix.replace(/\s+/gu, " ").trim().replace(/[。.]$/u, "");
    const header2 = clean2 ? `${clean2}，16:9 画幅，全程无背景音乐，无字幕，无水印。` : "（沿用当前套装/Skill 自带 2D 动漫风格头）";
    return {
      mode: "2d-anime",
      name,
      qualityHeader: header2,
      combatQualityHeader: header2,
      allowComicImpactFrames: true,
      forbiddenTerms: ["真人实拍摄影", "单反定妆照", "全画幅电影定焦实景拍摄", "3D 建模人物", "3D建模人物", "UE5 Path Tracing", "虚幻引擎", "Nanite"],
      vfxDirective: "全程保持统一 2D 动漫/手绘美术体系，严禁混入真人单反实拍或 UE5 3D 建模词。"
    };
  }
  if (/3D\s*漫剧|3D\s*CG|UE5|冷色调|暖色调/iu.test(name) || !prefix && !/套装自带画风/u.test(name) || prefix.includes("8K 3D CG 写实")) {
    const isNative = /套装自带画风/u.test(name);
    return {
      mode: "3d-cg",
      name,
      qualityHeader: isNative ? "（沿用当前套装/Skill 自带 3D CG 画质头）" : DRAMA_3D_HEADER,
      combatQualityHeader: isNative ? "（沿用当前套装/Skill 自带 3D CG 战斗画质头）" : DRAMA_3D_COMBAT_HEADER,
      allowComicImpactFrames: true,
      forbiddenTerms: ["真人实拍摄影", "单反定妆照", "全画幅电影定焦实景拍摄", "赛璐璐", "cel shading"],
      vfxDirective: "写实 3D CG 电影光影体系（零真人单反实拍词、零 2D 赛璐璐）；文戏不使用冲击帧，仅正式战斗碰撞按三级写出冲击帧参数。"
    };
  }
  const clean = prefix.replace(/\s+/gu, " ").trim().replace(/[。.]$/u, "");
  const header = `${clean}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，面部干爽无泪痕无多余水渍。`;
  return {
    mode: "custom",
    name,
    qualityHeader: header,
    combatQualityHeader: header,
    allowComicImpactFrames: true,
    forbiddenTerms: ["3D 建模人物", "UE5 Path Tracing", "Nanite"],
    vfxDirective: `严格遵循「${name}」画风体系渲染，全程无BGM、无字幕、无水印。`
  };
}
var VALID_ASSET_KINDS = /* @__PURE__ */ new Set(["character", "scene", "prop", "creature", "audio"]);
function assertValidDramaPackSchema(raw) {
  if (!raw || typeof raw !== "object") throw new Error("制作包 JSON 格式无效");
  const obj = raw;
  if (obj.schema !== "drama-pack-v1") throw new Error(`不支持的制作包 schema：${String(obj.schema)}（应为 drama-pack-v1）`);
  if (!Array.isArray(obj.assets) || !Array.isArray(obj.episodes)) {
    throw new Error("制作包必须包含 assets 与 episodes 数组");
  }
  if (obj.assets.length === 0 && obj.episodes.length === 0) {
    throw new Error("制作包至少需要包含 1 项资产或 1 个分集");
  }
  for (const a of obj.assets) {
    if (!a || typeof a !== "object") throw new Error("资产项必须为对象");
    const asset = a;
    if (typeof asset.name !== "string" || !asset.name.trim()) throw new Error("资产名称不能为空");
    if (typeof asset.kind !== "string" || !VALID_ASSET_KINDS.has(asset.kind)) {
      throw new Error(`资产「${asset.name}」类型无效：${String(asset.kind)}`);
    }
  }
  for (const e of obj.episodes) {
    if (!e || typeof e !== "object") throw new Error("分集项必须为对象");
    const ep = e;
    if (typeof ep.number !== "number" || !Number.isInteger(ep.number) || ep.number < 1) {
      throw new Error(`分集集号必须为正整数：${String(ep.number)}`);
    }
    if (typeof ep.title !== "string" || !ep.title.trim()) throw new Error(`第 ${ep.number} 集标题不能为空`);
    if (typeof ep.script !== "string") throw new Error(`第 ${ep.number} 集 script 字段必须为字符串`);
    if (!Array.isArray(ep.segments)) throw new Error(`第 ${ep.number} 集 segments 必须为数组`);
    for (const s of ep.segments) {
      const seg = s;
      if (typeof seg.title !== "string" || !seg.title.trim()) throw new Error(`第 ${ep.number} 集存在无标题片段`);
      if (typeof seg.duration !== "number" || seg.duration <= 0 || seg.duration > 30) {
        throw new Error(`第 ${ep.number} 集片段「${seg.title}」时长须在 (0, 30] 秒之间，当前：${String(seg.duration)}`);
      }
      if (typeof seg.prompt !== "string" || !seg.prompt.trim() || seg.prompt.length > 2e4) {
        throw new Error(`第 ${ep.number} 集片段「${seg.title}」分镜提示词为空或超过 20000 字`);
      }
    }
  }
  return obj;
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-pack-builders.ts
var PLACEHOLDER_JUNK_RE = /(?:\bTODO\b|待补充|此处省略|【略】|\{\{[^{}]{1,60}\}\})/iu;
var EXTERNAL_TEMPLATE_LEAK_RE = /(?:@(?:CHR|SCN|PRP|AUD)-[A-Za-z0-9_\u4e00-\u9fa5-]+|<node\b|&lt;node&gt;|\{\{[^{}]{1,60}\}\})/gu;
var STRAY_LATIN_TAIL_ON_CJK_RE = /[\u4e00-\u9fa5][\u00c0-\u024f]+$/u;
var ILLEGAL_ASSET_NAME_CHAR_RE = /[@`"'\r\n\t]/u;
var DIALOGUE_COSTUME_LEAK_RE = /^△[^：\n]+_[^：\n]+[：:]\s*[“"「]?[^”"」\n]*[\u4e00-\u9fa5]{1,12}_[\u4e00-\u9fa5]{1,12}/gmu;
var UNIVERSAL_GORE_400_RE = /血肉模糊|皮肉翻卷|残肢|断肢|内脏|开膛|脑浆|割喉/u;
function findUnnegatedForbiddenTerm(prompt, forbiddenTerms) {
  for (const term of forbiddenTerms) {
    const idx = prompt.indexOf(term);
    if (idx === -1) continue;
    const before = prompt.slice(Math.max(0, idx - 14), idx);
    if (/(?:avoid\s+|禁止|拒绝|严禁|无|不含|不要)\s*$/iu.test(before)) continue;
    return term;
  }
  return void 0;
}
function validateStandaloneStage1Gate(episodes) {
  const errors = [];
  if (!episodes.length) errors.push("剧本包为空：未包含任何分集");
  const seenNums = /* @__PURE__ */ new Set();
  for (const ep of episodes) {
    const label = `第 ${ep.number} 集（${ep.title}）`;
    if (seenNums.has(ep.number)) errors.push(`${label} 存在重复集号 ${ep.number}`);
    seenNums.add(ep.number);
    const text = (ep.script || "").trim();
    if (text.length < 40) {
      errors.push(`${label} 剧本正文过短（${text.length} 字），疑似残缺稿`);
      continue;
    }
    if (!/^\*{0,2}场次\*{0,2}[：:]/mu.test(text)) {
      errors.push(`${label} 缺少标准「**场次**：」场头结构，小李短剧无法按场识别`);
    }
    const junk = PLACEHOLDER_JUNK_RE.exec(text);
    if (junk) errors.push(`${label} 残留未完成占位符「${junk[0]}」`);
    const leak = DIALOGUE_COSTUME_LEAK_RE.exec(text);
    DIALOGUE_COSTUME_LEAK_RE.lastIndex = 0;
    if (leak) errors.push(`${label} 口播台词内疑似混入「_服装」资产后缀：${leak[0].slice(0, 42)}`);
  }
  if (errors.length) {
    throw new Error(`阶段 1 剧本包硬门禁拦截（共 ${errors.length} 处错误，已阻止打包/推送）：
- ${errors.join("\n- ")}`);
  }
}
function validateStandaloneStage2Gate(assets, opts) {
  const errors = [];
  if (!assets.length) errors.push("资产包为空：未提取到任何资产");
  const forbiddenTerms = (opts?.styleProfile?.forbiddenTerms ?? []).filter(
    (t) => t !== "漫画冲击帧" && t !== "黑白红高反差"
  );
  for (const asset of assets) {
    const name = asset.name.trim();
    if (ILLEGAL_ASSET_NAME_CHAR_RE.test(name)) errors.push(`资产名「${name}」包含非法符号（禁止含 @、引号或反引号）`);
    if (STRAY_LATIN_TAIL_ON_CJK_RE.test(name)) errors.push(`资产名「${name}」末尾疑似误触乱码字符，请清理后再打包`);
    if (asset.kind !== "audio") {
      const prompt = (asset.imagePrompt || "").trim();
      if (prompt.length < 20) errors.push(`资产「${name}」生图提示词过短（${prompt.length} 字）`);
      const junk = PLACEHOLDER_JUNK_RE.exec(prompt) || EXTERNAL_TEMPLATE_LEAK_RE.exec(prompt);
      EXTERNAL_TEMPLATE_LEAK_RE.lastIndex = 0;
      if (junk) errors.push(`资产「${name}」生图提示词残留未替换模板占位符「${junk[0]}」`);
      const goreHit = UNIVERSAL_GORE_400_RE.exec(prompt);
      if (goreHit) errors.push(`资产「${name}」含平台通用 API-400 高危血腥违禁词「${goreHit[0]}」，请改用安全影视伤妆描述`);
      if (forbiddenTerms.length) {
        const hitTerm = findUnnegatedForbiddenTerm(prompt, forbiddenTerms);
        if (hitTerm) errors.push(`资产「${name}」与本剧锁定画风「${opts?.styleProfile?.name}」串台（混入冲突媒介词「${hitTerm}」）`);
      }
    }
  }
  if (errors.length) {
    throw new Error(`阶段 2 资产包硬门禁拦截（共 ${errors.length} 处错误，已阻止打包/推送）：
- ${errors.join("\n- ")}`);
  }
}
function extractPromptMentions(prompt, whitelistByNorm) {
  const matched = /* @__PURE__ */ new Set();
  const unknown = [];
  const mentionRe = /@([^\s@，。！？、；：,.!?;:（）()【】[\]「」『』“”"'《》<>]+)/gu;
  const sortedKnown = [...whitelistByNorm.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const m of prompt.matchAll(mentionRe)) {
    const rawToken = m[1].trim();
    if (!rawToken) continue;
    const normToken = normalizePackKey(rawToken);
    if (whitelistByNorm.has(normToken)) {
      matched.add(whitelistByNorm.get(normToken));
      continue;
    }
    const prefixHit = sortedKnown.find(([, realName]) => rawToken.startsWith(realName))?.[1];
    if (prefixHit) matched.add(prefixHit);
    else unknown.push(`@${rawToken.slice(0, 28)}`);
  }
  return { matchedNames: [...matched], unknownTokens: [...new Set(unknown)] };
}
function validateStandaloneStage3Gate(episodes, opts) {
  const errors = [];
  if (!episodes.length) errors.push("分镜包为空：未包含任何分集");
  const whitelistByNorm = opts?.whitelistNames?.length ? new Map(opts.whitelistNames.filter(Boolean).map((n) => [normalizePackKey(n), n.trim()])) : null;
  const seenNums = /* @__PURE__ */ new Set();
  for (const ep of episodes) {
    const epLabel = `第 ${ep.number} 集`;
    if (seenNums.has(ep.number)) errors.push(`${epLabel} 存在重复集号`);
    seenNums.add(ep.number);
    if (!ep.segments.length) {
      errors.push(`${epLabel} 没有任何分镜片段（segments 为空）`);
      continue;
    }
    ep.segments.forEach((seg, idx) => {
      const segLabel = `${epLabel}第 ${idx + 1} 段（${seg.title}）`;
      const prompt = (seg.prompt || "").trim();
      if (prompt.length < 30) errors.push(`${segLabel} 分镜提示词过短（${prompt.length} 字），疑似残缺`);
      const junk = PLACEHOLDER_JUNK_RE.exec(prompt);
      if (junk) errors.push(`${segLabel} 残留未完成占位符「${junk[0]}」`);
      const leaks = [...prompt.matchAll(EXTERNAL_TEMPLATE_LEAK_RE)].map((m) => m[0]);
      if (leaks.length) {
        errors.push(`${segLabel} 残留未转换的外部 Skill 模板标记（${[...new Set(leaks)].slice(0, 3).join("、")}），必须替换为项目真实 @资产名`);
      }
      if (opts?.styleProfile?.forbiddenTerms.length) {
        const badTerm = findUnnegatedForbiddenTerm(prompt, opts.styleProfile.forbiddenTerms);
        if (badTerm) errors.push(`${segLabel} 与本剧锁定画风「${opts.styleProfile.name}」串台（禁止混入冲突媒介词「${badTerm}」）`);
      }
      if (whitelistByNorm && whitelistByNorm.size > 0) {
        if (seg.assetNames?.length) {
          const badDeclared = seg.assetNames.filter((n) => !whitelistByNorm.has(normalizePackKey(n)));
          if (badDeclared.length) errors.push(`${segLabel} assetNames 引用了项目不存在的资产：${badDeclared.join("、")}`);
        }
        const { matchedNames, unknownTokens } = extractPromptMentions(prompt, whitelistByNorm);
        if (unknownTokens.length) errors.push(`${segLabel} 正文出现了未在项目资产白名单建档的 @提及：${unknownTokens.slice(0, 4).join("、")}`);
        if (matchedNames.length === 0 && (!seg.assetNames || seg.assetNames.length === 0)) {
          errors.push(`${segLabel} 未绑定任何项目真实资产（正文无有效 @资产名 且 assetNames 为空），会导致抽卡丢失参考图`);
        }
      }
    });
  }
  if (errors.length) {
    throw new Error(`阶段 3 分镜包硬门禁拦截（共 ${errors.length} 处错误，已阻止打包/推送）：
- ${errors.join("\n- ")}`);
  }
}
function assertStandalonePackPassesAllGates(pack, extraStyles) {
  const hasAssets = pack.assets.length > 0;
  const hasEpisodes = pack.episodes.length > 0;
  const hasSegments = pack.episodes.some((ep) => ep.segments.length > 0);
  let styleProfile = null;
  const rawStyle = pack.project?.stylePreset;
  if (typeof rawStyle === "string" && rawStyle.trim()) {
    try {
      styleProfile = deriveStoryboardStyleProfile(resolveStandaloneStylePreset(rawStyle, extraStyles));
    } catch {
      styleProfile = deriveStoryboardStyleProfile({ name: rawStyle, prefix: "" });
    }
  } else if (rawStyle && typeof rawStyle === "object") {
    styleProfile = deriveStoryboardStyleProfile(rawStyle);
  }
  if (hasAssets) validateStandaloneStage2Gate(pack.assets, { styleProfile });
  if (hasEpisodes && !hasSegments) validateStandaloneStage1Gate(pack.episodes);
  if (hasSegments) validateStandaloneStage3Gate(pack.episodes, { styleProfile });
}
function buildStandaloneStage1Pack(params) {
  const style = resolveStandaloneStylePreset(params.styleQuery, params.extraStyles);
  fs5.mkdirSync(params.workDir, { recursive: true });
  const mergedScriptPath = params.scriptPath ? path5.resolve(params.scriptPath) : path5.join(params.workDir, `${params.dramaName}_标准剧本.md`);
  if (!params.scriptPath) {
    const epFiles = fs5.readdirSync(params.workDir).filter((f) => /^ep\d{3,4}\.md$/u.test(f)).sort((a, b) => a.localeCompare(b));
    if (!epFiles.length) throw new Error(`目录 ${params.workDir} 下未找到任何 epNNN.md 分集剧本文件`);
    const merged = epFiles.map((f) => fs5.readFileSync(path5.join(params.workDir, f), "utf8").trim()).filter(Boolean).join("\n\n") + "\n";
    fs5.writeFileSync(mergedScriptPath, merged, "utf8");
  }
  const episodes = parseStandardScriptEpisodes(fs5.readFileSync(mergedScriptPath, "utf8"));
  if (!episodes.length) throw new Error(`未在 ${mergedScriptPath} 中识别到标准「第N集：标题」分集结构`);
  const validated = assertValidDramaPackSchema({
    schema: "drama-pack-v1",
    project: {
      title: params.dramaName,
      stylePreset: { id: style.id, name: style.name, prefix: style.prefix }
    },
    assets: [],
    episodes: episodes.map((ep) => ({
      number: ep.number,
      title: ep.title,
      script: ep.script.trim(),
      segments: []
    }))
  });
  validateStandaloneStage1Gate(validated.episodes);
  const packPath = params.outPackPath ? path5.resolve(params.outPackPath) : path5.join(params.workDir, `${params.dramaName}_01_剧本包.drama-pack.json`);
  fs5.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, mergedScriptPath, episodeCount: episodes.length, styleName: style.name };
}
var memberHash = (a) => createHash2("sha256").update(`${a.kind}:${normalizePackKey(a.assetIdentity || a.name)}`).digest("hex");
function loadRawAssetSpecs(absInput) {
  const rawItems = [];
  const loadJsonFile = (fp) => {
    const parsed = JSON.parse(fs5.readFileSync(fp, "utf8"));
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.assets) ? parsed.assets : [];
    for (const item of arr) if (item && typeof item === "object") rawItems.push(item);
  };
  if (fs5.statSync(absInput).isDirectory()) {
    for (const f of fs5.readdirSync(absInput).filter((n) => n.endsWith(".json")).sort()) {
      loadJsonFile(path5.join(absInput, f));
    }
  } else {
    loadJsonFile(absInput);
  }
  if (!rawItems.length) throw new Error(`未在 ${absInput} 中读取到任何有效资产项`);
  return rawItems;
}
function buildStandaloneStage2Pack(params) {
  const style = params.styleQuery?.trim() ? resolveStandaloneStylePreset(params.styleQuery, params.extraStyles) : void 0;
  const rawItems = loadRawAssetSpecs(path5.resolve(params.assetsInputPath));
  const byKey = /* @__PURE__ */ new Map();
  const violations = [];
  for (const item of rawItems) {
    const name = String(item.name || "").trim();
    if (!name) continue;
    const passthroughPrompt = String(
      item.imagePrompt || item.fullImagePrompt || item.visualDescription || item.prompt || ""
    ).trim();
    if (!passthroughPrompt) {
      violations.push(`资产「${name}」缺少生图提示词 imagePrompt`);
      continue;
    }
    const isCrowd = Boolean(item.isCrowd);
    const key = `${item.kind}:${normalizePackKey(name)}`;
    const prev = byKey.get(key);
    const eps = [.../* @__PURE__ */ new Set([...prev?.episodeNumbers ?? [], ...item.episodeNumbers ?? []])].sort((a, b) => a - b);
    const aliases = [.../* @__PURE__ */ new Set([...prev?.aliases ?? [], ...item.aliases ?? []])];
    const baseSpeaker = (item.assetIdentity?.split(/[｜|]/u)[0] || name.split("_")[0] || name).trim();
    const resolvedVoiceDesc = item.voiceDescription?.trim() || (item.voiceTag?.trim() && !isCrowd && (item.kind === "character" || item.kind === "creature") ? formatScriptVideoVoiceTemplate(baseSpeaker, item.voiceTag.trim()) : void 0);
    byKey.set(key, {
      name,
      kind: item.kind,
      ...isCrowd ? { isCrowd: true } : {},
      ...item.assetIdentity || prev?.assetIdentity ? { assetIdentity: item.assetIdentity || prev?.assetIdentity } : {},
      ...aliases.length ? { aliases } : {},
      ...eps.length ? { episodeNumbers: eps } : {},
      ...item.baseAssetName || prev?.baseAssetName ? { baseAssetName: item.baseAssetName || prev?.baseAssetName } : {},
      imagePrompt: prev?.imagePrompt || passthroughPrompt,
      ...resolvedVoiceDesc || prev?.voiceDescription ? { voiceDescription: resolvedVoiceDesc || prev?.voiceDescription } : {},
      ...item.confirmedVoiceAge || prev?.confirmedVoiceAge ? { confirmedVoiceAge: item.confirmedVoiceAge || prev?.confirmedVoiceAge } : {},
      ...item.voiceMode || prev?.voiceMode ? { voiceMode: item.voiceMode || prev?.voiceMode } : {}
    });
  }
  if (violations.length) throw new Error(`资产包字段校验未通过（共 ${violations.length} 处）：
- ${violations.join("\n- ")}`);
  const assets = [...byKey.values()];
  const ready = [];
  const candidateScript = params.scriptPath ? path5.resolve(params.scriptPath) : path5.join(params.workDir, `${params.dramaName}_标准剧本.md`);
  if (fs5.existsSync(candidateScript)) {
    for (const ep of parseStandardScriptEpisodes(fs5.readFileSync(candidateScript, "utf8"))) {
      const epAssets = assets.filter((a) => a.episodeNumbers?.includes(ep.number));
      if (epAssets.length > 0) {
        ready.push({ number: ep.number, digest: episodeAssetSourceDigest(ep.script.trim()), members: epAssets.map(memberHash) });
      }
    }
  }
  fs5.mkdirSync(params.workDir, { recursive: true });
  const validated = assertValidDramaPackSchema({
    schema: "drama-pack-v1",
    project: {
      title: params.dramaName,
      ...style ? { stylePreset: { id: style.id, name: style.name, prefix: style.prefix } } : {}
    },
    ...ready.length ? { assetTransfer: { ready } } : {},
    assets,
    episodes: []
  });
  validateStandaloneStage2Gate(validated.assets, { styleProfile: style ? deriveStoryboardStyleProfile(style) : null });
  const packPath = params.outPackPath ? path5.resolve(params.outPackPath) : path5.join(params.workDir, `${params.dramaName}_02_资产包.drama-pack.json`);
  fs5.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, assetCount: assets.length, readyEpisodes: ready.length, styleName: style?.name ?? "Skill 原生直通" };
}
function buildStandaloneStage3Pack(params) {
  const absMerged = path5.resolve(params.mergedStoryboardPath);
  const rawList = [];
  if (fs5.statSync(absMerged).isDirectory()) {
    for (const f of fs5.readdirSync(absMerged).filter((n) => n.endsWith(".json")).sort()) {
      const obj = JSON.parse(fs5.readFileSync(path5.join(absMerged, f), "utf8"));
      if (Array.isArray(obj.episodes)) rawList.push(...obj.episodes);
      else rawList.push(obj);
    }
  } else {
    const raw = JSON.parse(fs5.readFileSync(absMerged, "utf8"));
    if (!Array.isArray(raw.episodes) || !raw.episodes.length) {
      throw new Error(`合并分镜文件 ${absMerged} 中未包含任何 episodes`);
    }
    rawList.push(...raw.episodes);
  }
  const scriptByNum = /* @__PURE__ */ new Map();
  for (const cand of [path5.join(params.workDir, "episodes-input.md"), path5.join(params.workDir, `${params.dramaName}_标准剧本.md`)]) {
    if (!fs5.existsSync(cand)) continue;
    for (const ep of parseStandardScriptEpisodes(fs5.readFileSync(cand, "utf8"))) {
      if (!scriptByNum.has(ep.number)) scriptByNum.set(ep.number, { title: ep.title, script: ep.script.trim() });
    }
  }
  let whitelistNames = null;
  let savedWhitelistStyle = null;
  const wlFile = path5.join(params.workDir, "storyboard-out", "_pipeline", "project_assets_whitelist.json");
  if (fs5.existsSync(wlFile)) {
    try {
      const wlRaw = JSON.parse(fs5.readFileSync(wlFile, "utf8"));
      whitelistNames = (wlRaw.assets ?? []).map((a) => String(a.name || "").trim()).filter(Boolean);
      if (wlRaw.styleProfile) savedWhitelistStyle = wlRaw.styleProfile;
    } catch {
    }
  }
  const style = params.styleQuery ? resolveStandaloneStylePreset(params.styleQuery, params.extraStyles) : void 0;
  const activeStyleProfile = style ? deriveStoryboardStyleProfile(style) : savedWhitelistStyle;
  let segmentCount = 0;
  const episodes = rawList.map((ep, idx) => {
    const num = Number(ep.number ?? idx + 1);
    const fallback = scriptByNum.get(num);
    const segs = Array.isArray(ep.segments) ? ep.segments : [];
    segmentCount += segs.length;
    return {
      number: num,
      title: String(ep.title || fallback?.title || `第${num}集`).trim(),
      script: String(ep.script || fallback?.script || "").trim(),
      ...Array.isArray(ep.assetNames) ? { assetNames: ep.assetNames } : {},
      segments: segs.map((s, sIdx) => ({
        title: String(s.title || `第${sIdx + 1}段`).trim(),
        duration: Math.min(30, Math.max(1, Number(s.duration ?? 25))),
        ...typeof s.summary === "string" && s.summary.trim() ? { summary: s.summary.trim().slice(0, 1e3) } : {},
        ...typeof s.combat === "boolean" ? { combat: s.combat } : {},
        preservePromptFormat: s.preservePromptFormat !== false,
        ...Array.isArray(s.assetNames) ? { assetNames: s.assetNames } : {},
        prompt: String(s.prompt || "").trim()
      }))
    };
  }).sort((a, b) => a.number - b.number);
  fs5.mkdirSync(params.workDir, { recursive: true });
  const validated = assertValidDramaPackSchema({
    schema: "drama-pack-v1",
    project: {
      title: params.dramaName,
      ...style ? { stylePreset: { id: style.id, name: style.name, prefix: style.prefix } } : {}
    },
    assets: [],
    episodes
  });
  validateStandaloneStage3Gate(validated.episodes, { whitelistNames, styleProfile: activeStyleProfile });
  const packPath = params.outPackPath ? path5.resolve(params.outPackPath) : path5.join(params.workDir, `${params.dramaName}_03_分镜包.drama-pack.json`);
  fs5.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, episodeCount: episodes.length, segmentCount };
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage2-compiler.ts
var PINK_ELEPHANT_OIL_RE = /禁用油光|拒绝油光|禁止磨皮|拒绝3D|禁止CG|无油光反光/u;
var SCENE_COMPASS_RE = /(?:东侧|西侧|南侧|北侧|东墙|西墙|南墙|北墙|东北角|东南角|西北角|西南角|东北侧|东南侧|西北侧|西南侧)/u;
var SCENE_NIGHT_BRIGHT_RE = /(?:银白月光|冷白月光|清亮月色|银白色月光|均匀洒满)/u;
var NIGHT_SCENE_NAME_RE = /(?:^|[_｜|\-\s·])(?:夜|夜间|深夜|子夜|雪夜|雨夜|凌晨)(?:$|[_｜|\-\s·])/u;
var NIGHT_DAYLIGHT_LEAK_RE = /(?:[4-9]\d{3}\s*[kK]|1\d{4}\s*[kK]|正午(?:清澈)?(?:浅暖白)?日光|自然日光|白天场景保持明亮|禁止生成黑夜感|明亮通透|曝光充足偏高)/u;
function compileStandardThreeViewAssets(params) {
  const style = resolveStandaloneStylePreset(params.styleQuery, params.extraStyles);
  const styleProfile = deriveStoryboardStyleProfile(style);
  const rawItems = loadRawAssetSpecs(path6.resolve(params.assetsInputPath));
  const violations = [];
  const compiledAssets = [];
  for (const item of rawItems) {
    const name = String(item.name || "").trim();
    if (!name) continue;
    const desc = String(item.visualDescription || item.imagePrompt || "").trim();
    if (!desc) {
      violations.push(`资产「${name}」缺少 visualDescription 外观描述`);
      continue;
    }
    if (styleProfile.mode === "live-action") {
      const oilHit = PINK_ELEPHANT_OIL_RE.exec(desc);
      if (oilHit) {
        violations.push(`实拍资产「${name}」含反向激活油光词「${oilHit[0]}」，请改为纯正向哑光肤质词`);
      }
    }
    if (item.kind === "scene") {
      const compassHit = SCENE_COMPASS_RE.exec(desc);
      if (compassHit) {
        violations.push(`场景「${name}」含生图模型难以理解的绝对罗盘词「${compassHit[0]}」，请换算为以主入口面朝深处为准的相对坐标（深处正墙 / 左手墙 / 右手墙 / 入口墙（机位身后） / 左后墙角 / 右前墙角）`);
      }
      if (NIGHT_SCENE_NAME_RE.test(`${name} ${item.assetIdentity ?? ""}`)) {
        const brightHit = SCENE_NIGHT_BRIGHT_RE.exec(desc);
        if (brightHit) {
          violations.push(`夜戏场景「${name}」含易提亮成清晨的月光词「${brightHit[0]}」，请改用深靛蓝/深蓝黑极低照度暗夜压暗表述`);
        }
      }
    }
    const isCrowd = Boolean(item.isCrowd);
    const bodyWithAdaptedStyle = mergeAdaptedStyleIntoAssetPrompt(style.prefix, {
      kind: item.kind,
      name,
      assetIdentity: item.assetIdentity,
      description: desc,
      isCrowd
    });
    const imagePrompt = scriptVideoAssetImagePrompt(item.kind, bodyWithAdaptedStyle, name, isCrowd);
    if (item.kind === "scene" && NIGHT_SCENE_NAME_RE.test(`${name} ${item.assetIdentity ?? ""}`)) {
      const daylightHit = NIGHT_DAYLIGHT_LEAK_RE.exec(imagePrompt);
      if (daylightHit) {
        violations.push(`夜戏场景「${name}」混入白昼/高亮色温词「${daylightHit[0]}」，请仅保留媒介质感并按夜戏极低照度布光`);
      }
    }
    const { visualDescription: _vd, ...rest } = item;
    compiledAssets.push({ ...rest, name, imagePrompt });
  }
  if (violations.length) {
    throw new Error(`标准 0.618 三视图流派门禁拦截（共 ${violations.length} 处）：
- ${violations.join("\n- ")}`);
  }
  fs6.mkdirSync(params.workDir, { recursive: true });
  const compiledPath = path6.join(params.workDir, "assets-compiled.json");
  fs6.writeFileSync(compiledPath, JSON.stringify({ assets: compiledAssets }, null, 2), "utf8");
  return buildStandaloneStage2Pack({
    workDir: params.workDir,
    dramaName: params.dramaName,
    styleQuery: params.styleQuery,
    assetsInputPath: compiledPath,
    scriptPath: params.scriptPath,
    outPackPath: params.outPackPath,
    extraStyles: params.extraStyles
  });
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage3-qc-runner.ts
import fs8 from "node:fs";
import path8 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/stage3-audit-and-io.ts
import fs7 from "node:fs";
import path7 from "node:path";
function safeStoryboardFilename(s) {
  return s.replace(/[\\/:*?"<>|\s]+/gu, "_").replace(/^_+|_+$/gu, "");
}
function splitMetaItems(val) {
  if (!val || val === "无") return [];
  return val.split(/[、，,→]+|->/gu).map((p) => p.trim()).filter((p) => Boolean(p && p !== "无"));
}
function parseStandardScriptForQc(scriptRaw) {
  const lines = scriptRaw.replace(/^\uFEFF/u, "").trim().split(/\r?\n/u);
  let epTitle = "";
  if (lines.length > 0) {
    const m0 = /^第(\d+)集[：:]\s*(.+)$/u.exec(lines[0].trim());
    if (m0) epTitle = m0[2].trim();
  }
  const whitelist = /* @__PURE__ */ new Set();
  const charAssets = /* @__PURE__ */ new Set();
  const origSpoken = [];
  let inInfoBlock = false;
  for (const rawLn of lines) {
    const ln = rawLn.trim();
    if (!ln) continue;
    const mMeta = /^\*{0,2}(场景|人物|角色|道具|生物|群众)\*{0,2}[：:]\s*(.+)$/u.exec(ln);
    if (mMeta) {
      const kindCn = mMeta[1];
      for (const item of splitMetaItems(mMeta[2].trim())) {
        whitelist.add(item);
        if (kindCn === "人物" || kindCn === "角色" || kindCn === "群众") charAssets.add(item);
      }
      continue;
    }
    if (ln.startsWith("【信息音频：")) {
      inInfoBlock = true;
      continue;
    }
    if (inInfoBlock) {
      if (ln.startsWith("【") && ln.endsWith("】")) {
        origSpoken.push({ kind: "INFO", speaker: "系统信息音轨", text: ln.slice(1, -1) });
      }
      inInfoBlock = false;
      continue;
    }
    if (ln.startsWith("△")) {
      const mTri = /^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$/u.exec(ln);
      if (mTri) {
        origSpoken.push({ kind: "DLG", speaker: mTri[1].trim(), text: mTri[4].trim() });
      }
    }
  }
  return { epTitle, whitelist, charAssets, origSpoken };
}
function loadProjectAssetsWhitelist(jsonPath) {
  const raw = fs7.readFileSync(jsonPath, "utf8").replace(/^\uFEFF/u, "");
  const data = JSON.parse(raw);
  const items = Array.isArray(data) ? data : Array.isArray(data.assets) ? data.assets : [];
  const styleProfile = !Array.isArray(data) && data.styleProfile && typeof data.styleProfile === "object" ? data.styleProfile : null;
  const whitelist = /* @__PURE__ */ new Set();
  const charAssets = /* @__PURE__ */ new Set();
  const sceneAssets = /* @__PURE__ */ new Set();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    const name = String(rec.name ?? "").trim();
    const kind = String(rec.kind ?? "").trim().toLowerCase();
    if (!name) continue;
    whitelist.add(name);
    if (["character", "crowd", "人物", "角色", "群众"].includes(kind)) charAssets.add(name);
    else if (["scene", "场景"].includes(kind)) sceneAssets.add(name);
  }
  return { whitelist, charAssets, sceneAssets, styleProfile };
}
function normalizeAssetPipeSpacing(text, knownNames) {
  const names = [...new Set([...knownNames].filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!names.length) return text;
  const pat = new RegExp(`@(${names.map(escapeRegExp).join("|")})([｜|])`, "gu");
  return text.replace(pat, "@$1 $2");
}
function mergeAllStoryboardPacks(outDir, outPath, startEp = 1, endEp = 9999) {
  const absDir = path7.resolve(outDir);
  const files = fs7.existsSync(absDir) ? fs7.readdirSync(absDir).filter((f) => /^ep\d+_.*_分镜导入包\.json$/u.test(f)).sort() : [];
  const episodes = [];
  for (const name of files) {
    const m = /^ep(\d+)_/u.exec(name);
    if (!m) continue;
    const epN = Number.parseInt(m[1], 10);
    if (epN < startEp || epN > endEp) continue;
    const data = JSON.parse(fs7.readFileSync(path7.join(absDir, name), "utf8"));
    if (Array.isArray(data.episodes)) episodes.push(...data.episodes);
  }
  episodes.sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0));
  const absOut = path7.resolve(outPath);
  fs7.mkdirSync(path7.dirname(absOut), { recursive: true });
  fs7.writeFileSync(absOut, JSON.stringify({ schema: "drama-pack-v1", assets: [], episodes }, null, 2), "utf8");
  console.log(`Merged ${episodes.length} episodes (ep ${startEp}-${endEp}) -> ${absOut}`);
  return { count: episodes.length, outPath: absOut };
}
function finalAuditStoryboards(outDir, startEp, endEp, mergedPath) {
  const absDir = path7.resolve(outDir);
  const allFiles = fs7.existsSync(absDir) ? fs7.readdirSync(absDir) : [];
  const missingTxt = [];
  const missingJson = [];
  const dupJson = [];
  const schemaErrors = [];
  let totalSegs = 0;
  let totalShots = 0;
  let combatSegs = 0;
  let totalDur = 0;
  const uniqueAssets = /* @__PURE__ */ new Set();
  for (let ep = startEp; ep <= endEp; ep++) {
    const prefix = `ep${String(ep).padStart(3, "0")}_`;
    const txts = allFiles.filter((f) => f.startsWith(prefix) && f.endsWith("_分镜.txt")).sort();
    const jsons = allFiles.filter((f) => f.startsWith(prefix) && f.endsWith("_分镜导入包.json")).sort();
    if (!txts.length) missingTxt.push(ep);
    if (!jsons.length) {
      missingJson.push(ep);
      continue;
    }
    if (jsons.length > 1) dupJson.push([ep, jsons]);
    const data = JSON.parse(fs7.readFileSync(path7.join(absDir, jsons[0]), "utf8"));
    if (data.schema !== "drama-pack-v1") schemaErrors.push(`ep${String(ep).padStart(3, "0")}: bad schema`);
    if (!Array.isArray(data.assets) || data.assets.length !== 0) schemaErrors.push(`ep${String(ep).padStart(3, "0")}: non-empty assets`);
    const eps = Array.isArray(data.episodes) ? data.episodes : [];
    if (eps.length !== 1 || eps[0]?.number !== ep) {
      schemaErrors.push(`ep${String(ep).padStart(3, "0")}: invalid episode entry`);
      continue;
    }
    for (const a of eps[0].assetNames ?? []) uniqueAssets.add(a);
    for (const seg of eps[0].segments ?? []) {
      totalSegs++;
      totalDur += Number(seg.duration ?? 0);
      if (seg.combat) combatSegs++;
      if (seg.preservePromptFormat !== true) schemaErrors.push(`ep${String(ep).padStart(3, "0")}: preservePromptFormat != True`);
      totalShots += [...String(seg.prompt ?? "").matchAll(/^\[镜头\d+\]/gmu)].length;
    }
  }
  let mergedOk = true;
  let mergedInfo = "(not checked)";
  if (mergedPath) {
    const absMerged = path7.resolve(mergedPath);
    if (!fs7.existsSync(absMerged)) {
      mergedOk = false;
      mergedInfo = `MISSING: ${absMerged}`;
    } else {
      const mb = fs7.statSync(absMerged).size / (1024 * 1024);
      const mdata = JSON.parse(fs7.readFileSync(absMerged, "utf8"));
      const nums = Array.isArray(mdata.episodes) ? mdata.episodes.map((e) => Number(e.number)) : [];
      const expected = Array.from({ length: endEp - startEp + 1 }, (_, i) => startEp + i);
      mergedOk = mdata.schema === "drama-pack-v1" && Array.isArray(mdata.assets) && mdata.assets.length === 0 && nums.length === expected.length && nums.every((n, i) => n === expected[i]);
      mergedInfo = `${path7.basename(absMerged)} | ${mb.toFixed(2)} MB | eps=${nums.length} | valid=${mergedOk}`;
    }
  }
  console.log(`=== FINAL AUDIT (Ep ${String(startEp).padStart(3, "0")}-${String(endEp).padStart(3, "0")}, expected ${endEp - startEp + 1}) ===`);
  console.log(`  Missing .txt    : ${missingTxt.length} [${missingTxt.slice(0, 10).join(", ")}]`);
  console.log(`  Missing .json   : ${missingJson.length} [${missingJson.slice(0, 10).join(", ")}]`);
  console.log(`  Duplicate .json : ${dupJson.length}`);
  console.log(`  Schema errors   : ${schemaErrors.length} [${schemaErrors.slice(0, 5).join(", ")}]`);
  console.log(`  Segments/Shots  : ${totalSegs} segments | ${totalShots} shots`);
  console.log(`  Total Duration  : ${totalDur.toFixed(1)}s (${(totalDur / 60).toFixed(1)} min / ${(totalDur / 3600).toFixed(2)} hr)`);
  console.log(`  Combat Segments : ${combatSegs}`);
  console.log(`  Unique @Assets  : ${uniqueAssets.size}`);
  console.log(`  Merged Pack     : ${mergedInfo}`);
  if (missingTxt.length || missingJson.length || dupJson.length || schemaErrors.length || !mergedOk) {
    throw new Error("FINAL AUDIT FAILED");
  }
  console.log("=== FINAL AUDIT PASSED 100% ===");
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage3-qc-gates.ts
var QUALITY_SIG = "8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质";
var IMPACT_SIGNATURES = {
  轻碰撞: "黑白红高反差漫画冲击帧+0.05s Hitstop打击顿帧",
  重碰撞: "高反差黑白猩红放射冲击帧+0.1s强打击顿帧",
  大招爆发: "全屏黑白红硬派漫改冲击帧+高密放射状黑白速度线+0.15s极限Hitstop顿帧定格"
};
var REQUIRED_SHOT_FIELDS = [
  "【复合运镜】：",
  "【极速动势与拆招】：",
  "【锚定特效与碰撞】：",
  "【环境反馈】：",
  "【音效】：",
  "【台词】：",
  "【信息音频】："
];
var MENTION_TOKEN_RE = /@([^\s，。、；：！？（）()【】「」｜·\n]+)/gu;
function extractMentionTokens(text) {
  const out = [];
  for (const m of text.matchAll(MENTION_TOKEN_RE)) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}
function stripQuotedDialogue(ln) {
  if (ln.startsWith("【台词】：") || ln.startsWith("【信息音频】：")) {
    return ln.replace(/「.+」(?=｜|$)/gu, "");
  }
  return ln;
}
function normalizeQualityText(s) {
  return (s || "").replace(/\*\*|\s+/gu, "");
}
function deriveQualitySignature(styleProfile) {
  if (!styleProfile || typeof styleProfile !== "object") return null;
  if (typeof styleProfile.qualitySignature === "string" && styleProfile.qualitySignature.trim()) {
    return styleProfile.qualitySignature.trim();
  }
  const header = normalizeQualityText(String(styleProfile.qualityHeader ?? ""));
  if (!header || header.startsWith("（沿用当前套装")) return null;
  const first = header.split(/[，,]/u)[0] ?? "";
  return first.length >= 8 ? first : header.slice(0, 30);
}
function checkGate1ZeroMarkdown(body, axisNotes) {
  const errors = [];
  const mdChecks = [
    ["bold **", /\*\*/gmu],
    ["heading #", /^#{1,6}\s/gmu],
    ["codeblock ```", /```/gmu],
    ["backtick `", /`/gmu],
    ["bullet - ", /^- /gmu],
    ["quote > ", /^> /gmu]
  ];
  for (const [label, pat] of mdChecks) {
    const hits = [...body.matchAll(pat)];
    if (hits.length > 0) {
      errors.push(`[Gate1-Markdown] Found ${hits.length} '${label}' violation(s) in draft.`);
    }
    if (axisNotes && [...axisNotes.matchAll(pat)].length > 0) {
      errors.push(`[Gate1-Markdown] Found '${label}' in axis-notes file.`);
    }
  }
  return errors;
}
var EYE_TEAR_GLOW_RE = /眼底血丝|眼中血丝|红血丝|眼眶泛红|眼眶发红|面部汗珠|晶莹汗珠|眼角生理泪光|眼角泪光|热泪盈眶|双目放光|瞳孔骤燃|眼中精光|眼睛一亮|眼底寒芒|瞳孔亮起|瞳孔反光/u;
function checkGate2ForbiddenVocab(body, activeStyleName, forbiddenStyleTerms) {
  const errors = [];
  const lines = body.split(/\r?\n/u);
  lines.forEach((ln, idx) => {
    const lineNo = idx + 1;
    const chk = stripQuotedDialogue(ln);
    if (/化作|化为|变成/u.test(chk)) {
      errors.push(`[Gate2-EntityTransform] Line ${lineNo} has forbidden '化作/化为/变成': ${ln.slice(0, 90)}`);
    }
    if (/男声|女声|音色/u.test(chk)) {
      errors.push(`[Gate2-VoiceTag] Line ${lineNo} has forbidden voice label: ${ln.slice(0, 90)}`);
    }
    if (/水墨飞白|泼墨|宣纸质感|雾山五行/u.test(chk)) {
      errors.push(`[Gate2-InkStyle] Line ${lineNo} has forbidden ink-style term: ${ln.slice(0, 90)}`);
    }
    if (/向前冲|向后退|面朝前方|面朝后方|向左躲|向右躲/u.test(chk)) {
      errors.push(`[Gate2-RelativeDir] Line ${lineNo} has forbidden relative direction word: ${ln.slice(0, 90)}`);
    }
    if (/(?<![自非])主角|对手/u.test(chk)) {
      errors.push(`[Gate2-PronounAlias] Line ${lineNo} uses forbidden alias '主角/对手': ${ln.slice(0, 90)}`);
    }
    const mEye = EYE_TEAR_GLOW_RE.exec(chk);
    if (mEye) {
      errors.push(`[Gate2-EyeTearGlow] Line ${lineNo} has Seedance blood-tear/glow-eye trigger '${mEye[0]}': ${ln.slice(0, 90)}`);
    }
    if (forbiddenStyleTerms.length > 0) {
      const posChk = chk.replace(/(?:不使用|严禁出现|禁用|禁止|绝不|无|零)[^，。；\n]{0,18}/gu, "");
      for (const term of forbiddenStyleTerms) {
        if (posChk.includes(term)) {
          errors.push(`[Gate2-StyleViolation] Line ${lineNo} violates locked style '${activeStyleName}' with forbidden term '${term}': ${ln.slice(0, 90)}`);
          break;
        }
      }
    }
  });
  return errors;
}
var VFX_FACE_LEAK_RE = /眼底|眼眶|血丝|红血丝|泪光|泪痕|泪水|汗珠|黑眼圈|疲惫神态|神态|表情|面色|脸色|苍白|发红|泛红|青筋|眼神光|瞳孔反光|眼角/u;
var SILENT_MOUTH_RE = /沉声开口|张口喊|高声宣读|开口说道|低声说道|开口道|脱口而出|张嘴喊/u;
var MOUTH_CLOSED_RE = /双唇紧闭|闭唇|紧闭双唇|不开口/u;
var OS_OPEN_MOUTH_RE = /张了张嘴|嘴唇微颤|微张双唇|张口/u;
var SFX_FAKE_RE = /补刀声|吐槽声|挑衅声|打脸声|震撼声/u;
var SINGLE_LOOK_AT_RE = /(?:看向|望向|锁向|瞪向|扫向|盯向|转向|瞄向|瞥向|凝视|注视|朝向)[^，。；\n]{0,36}@([^\s，。、；：！？（）()【】「」｜·\n]+)/gu;
function checkShotCraftGates8And10And11(params) {
  const { snum, sn, sb, camTxt, actTxt, allowComicImpact, activeStyleName, charAssets, hasDlg, hasLiveDlg, hasOsDlg, hasInfo } = params;
  const errors = [];
  const mVfx = /^【锚定特效与碰撞】：([^\n]+)/mu.exec(sb);
  if (mVfx) {
    const vfxTxt = mVfx[1];
    if (!allowComicImpact) {
      if (/冲击帧\+|触发轻碰撞|触发重碰撞|触发大招/u.test(vfxTxt)) {
        errors.push(`[Gate8-LiveActionNoComicImpact] Seg ${snum} Shot ${sn}: locked style '${activeStyleName}' forbids comic impact frames; use real-camera shake/slow-mo/physical debris.`);
      }
    } else {
      if (vfxTxt.includes("触发轻碰撞") && !vfxTxt.includes(IMPACT_SIGNATURES.轻碰撞)) {
        errors.push(`[Gate8-ImpactFmt] Seg ${snum} Shot ${sn}: 轻碰撞 triggered without full mandatory parameters.`);
      }
      if (vfxTxt.includes("触发重碰撞") && !vfxTxt.includes(IMPACT_SIGNATURES.重碰撞)) {
        errors.push(`[Gate8-ImpactFmt] Seg ${snum} Shot ${sn}: 重碰撞 triggered without full mandatory parameters.`);
      }
      if (vfxTxt.includes("触发大招") && !vfxTxt.includes(IMPACT_SIGNATURES.大招爆发)) {
        errors.push(`[Gate8-ImpactFmt] Seg ${snum} Shot ${sn}: 大招爆发 triggered without full mandatory parameters.`);
      }
    }
    const vfxLeak = VFX_FACE_LEAK_RE.exec(vfxTxt);
    if (vfxLeak) {
      errors.push(`[Gate11-VfxFaceLeak] Seg ${snum} Shot ${sn}: 【锚定特效与碰撞】 must only describe pure lighting/particles/combat impact, forbidden face/eye/expression term '${vfxLeak[0]}'.`);
    }
  }
  const mSfx = /^【音效】：([^\n]+)/mu.exec(sb);
  if (mSfx) {
    const sfxTxt = mSfx[1];
    if (/@[^\s，。、；：！？（）()【】「」｜·\n]+/u.test(sfxTxt)) {
      errors.push(`[Gate11-SfxDirty] Seg ${snum} Shot ${sn}: 【音效】 must not contain @asset tag: ${sfxTxt.slice(0, 80)}`);
    }
    if (/[「」“”"]/u.test(sfxTxt)) {
      errors.push(`[Gate11-SfxDirty] Seg ${snum} Shot ${sn}: 【音效】 must not contain quotes: ${sfxTxt.slice(0, 80)}`);
    }
    const mFake = SFX_FAKE_RE.exec(sfxTxt);
    if (mFake) {
      errors.push(`[Gate11-SfxDirty] Seg ${snum} Shot ${sn}: 【音效】 has non-physical term '${mFake[0]}'.`);
    }
  }
  const shotHdrLine = sb.split(/\r?\n/u)[0] ?? "";
  const camScope = `${shotHdrLine} ${camTxt}`;
  const isSingleClose = /单人|面部近景|特写|中近景|近景/u.test(camScope) && !/过肩|前景|双人|三人|多人|同框|全景|中景|对峙|群像|双主/u.test(camScope);
  if (isSingleClose && actTxt) {
    const camChars = extractMentionTokens(camTxt).filter((a) => charAssets.has(a));
    const actChars = extractMentionTokens(actTxt).filter((a) => charAssets.has(a));
    const primaryChar = camChars[0] ?? actChars[0] ?? null;
    for (const mLook of actTxt.matchAll(SINGLE_LOOK_AT_RE)) {
      const targetA = mLook[1];
      if (charAssets.has(targetA) && targetA !== primaryChar) {
        errors.push(`[Gate11-SingleShotOffscreenLook] Seg ${snum} Shot ${sn}: single-subject shot must not reference off-screen '@${targetA}' via gaze/look; use camera-relative wording like '目光越过镜头左侧落向铁门方向'.`);
      }
    }
  }
  if (!hasDlg && !hasInfo) {
    const mSm = SILENT_MOUTH_RE.exec(actTxt);
    if (mSm) {
      errors.push(`[Gate10-SilentMouth] Seg ${snum} Shot ${sn}: silent shot action contains speaking verb '${mSm[0]}'.`);
    }
  } else if (!hasLiveDlg && (hasOsDlg || hasInfo)) {
    const shotHasChar = extractMentionTokens(`${camTxt} ${actTxt}`).some((a) => charAssets.has(a));
    if (shotHasChar) {
      if (!MOUTH_CLOSED_RE.test(actTxt)) {
        errors.push(`[Gate10-OSMouthClosed] Seg ${snum} Shot ${sn}: OS/off-screen/info-audio shot with visible character must explicitly state '双唇紧闭不开口说话' in 【极速动势与拆招】.`);
      }
      const mOm = OS_OPEN_MOUTH_RE.exec(actTxt);
      if (mOm) {
        errors.push(`[Gate10-OSMouthClosed] Seg ${snum} Shot ${sn}: OS/info-audio shot must not contain open-mouth phrase '${mOm[0]}'.`);
      }
    }
  }
  return errors;
}
var ROMANCE_TOUCH_RE = /指尖[^，。；\n]{0,6}(?:擦过|碰到|触到|相触|相碰|轻触|划过)|指腹[^，。；\n]{0,12}(?:落在|拭去|擦去|擦过|轻触|抚过)|不经意[^，。；\n]{0,8}(?:擦过|触碰|碰到|相触|相碰)|手背相碰|手指相触|掌心相贴|掌心[^，。；\n]{0,8}擦过|(?:擦去|拭去)[^，。；\n]{0,12}唇角|扶住[^，。；\n]{0,10}(?:腰|肩)|揽住[^，。；\n]{0,8}腰|(?:跌进|撞进|扑进|跌入)[^，。；\n]{0,10}怀|额头相抵|鼻尖几乎相触|呼吸交缠|四目相对/u;
var ROMANCE_CLOSEUP_CAM_RE = /特写|大特写|微距|面部近景/u;
var ROMANCE_REACTION_RE = /薄红|红晕|粉晕|绯色|耳尖|耳廓|耳根|睫毛|长睫|眼睫|目光怔|视线[^，。；\n]{0,6}(?:错开|移开|垂落|躲闪)|瞳孔微微|喉结|呼吸[^，。；\n]{0,4}(?:一滞|骤停|微促)|咬住下唇|轻咬下唇|唇角[^，。；\n]{0,8}(?:上扬|抿)/u;
var ROMANCE_FORBIDDEN_RE = /满脸通红|面红耳赤|脸红得|涨红|红透|血红|通红|眼里有光|眼含星光|眸中星光|眸光潋滟|眼波流光/u;
function checkGate13RomanceCloseups(shotBlocks, snum) {
  const errs = [];
  const parsed = [];
  for (const sb of shotBlocks) {
    const ms = /^\[镜头(\d+)\]/u.exec(sb);
    if (!ms) continue;
    const sn = Number.parseInt(ms[1], 10);
    const hdr = sb.split(/\r?\n/u)[0] ?? "";
    const mCam = /^【复合运镜】：([^\n]+)/mu.exec(sb);
    const mAct = /^【极速动势与拆招】：([^\n]+)/mu.exec(sb);
    const cam = `${hdr} ${mCam?.[1] ?? ""}`;
    const act = mAct?.[1] ?? "";
    parsed.push({ sn, cam, act });
    const bad = ROMANCE_FORBIDDEN_RE.exec(act);
    if (bad) {
      errs.push(`[Gate13-RomanceOverdose] Seg ${snum} Shot ${sn}: '${bad[0]}' renders as heavy red/glowing eyes; use subtle wording like '两颊浮起极淡自然薄红 / 耳尖悄然泛起淡淡薄红 / 目光怔住半拍'.`);
    }
  }
  for (let idx = 0; idx < parsed.length; idx++) {
    const { sn, act } = parsed[idx];
    const mTouch = ROMANCE_TOUCH_RE.exec(act);
    if (!mTouch) continue;
    const windowSlice = parsed.slice(idx, idx + 4);
    const hasReaction = windowSlice.some((s2) => ROMANCE_CLOSEUP_CAM_RE.test(s2.cam) && ROMANCE_REACTION_RE.test(s2.act));
    if (!hasReaction) {
      errs.push(`[Gate13-RomanceCloseup] Seg ${snum} Shot ${sn}: romantic touch '${mTouch[0]}' must be followed (same or next 3 shots) by a single-subject close-up reaction (脸颊薄红/耳尖薄红/睫毛轻颤/目光怔住/喉结滚动) in 【极速动势与拆招】.`);
    }
  }
  return errs;
}
var SCREEN_BRACKET_RE = /【画面[^】\n]{1,6}】/gu;
var SCREEN_PLAIN_RE = /画面(?:左侧|右侧|左边|右边|中左|中右)/gu;
var CAM_FACING_RE = /朝向|面朝|正对|背对|对准/u;
function checkGate14CameraRelative(shotBlocks, snum) {
  const errors = [];
  const warnings = [];
  for (const sb of shotBlocks) {
    const ms = /^\[镜头(\d+)\]/u.exec(sb);
    if (!ms) continue;
    const sn = Number.parseInt(ms[1], 10);
    for (const m of sb.matchAll(SCREEN_BRACKET_RE)) {
      errors.push(`[Gate14-ScreenCoord] Seg ${snum} Shot ${sn}: bracket screen coordinate '${m[0]}' causes flat PPT staging; describe positions relative to the camera and scene landmarks instead.`);
    }
    const mCam = /^【复合运镜】：([^\n]+)/mu.exec(sb);
    const cam = mCam?.[1] ?? "";
    if (cam && !(cam.includes("机位") && CAM_FACING_RE.test(cam))) {
      errors.push(`[Gate14-CameraAnchor] Seg ${snum} Shot ${sn}: 【复合运镜】 must open with a camera anchor ('机位位于<地标/某人身后>，离地约X米，朝向<地标>').`);
    }
    const plain = [...sb.matchAll(SCREEN_PLAIN_RE)].map((m) => m[0]);
    if (plain.length > 0) {
      warnings.push(`[Gate14-ScreenWord] Seg ${snum} Shot ${sn}: uses '${plain[0]}' (${plain.length}x); prefer camera-relative wording.`);
    }
  }
  if (shotBlocks.length > 0) {
    const last = shotBlocks[shotBlocks.length - 1];
    const ml = /^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^｜\n]+)/u.exec(last);
    const silent = last.includes("【台词】：无。") && last.includes("【信息音频】：无。");
    if (ml && silent && Number.parseFloat(ml[4]) >= 1.8 && /僵立|对望|定格|空镜|环顾|伫立|静立|凝望/u.test(ml[5])) {
      warnings.push(`[Gate14-FillerShot] Seg ${snum} Shot ${ml[1]}: silent tail shot '${ml[5].trim()}' (${ml[4]}s) looks like filler; merge the ending hold into the last meaningful shot.`);
    }
  }
  return { errors, warnings };
}
var SLOW_WORD_RE = /缓缓|缓慢|慢慢|一点点|一点一点|渐渐|徐徐|悠悠|良久|久久/gu;
var SLOWMO_OK_RE = /0\.[3-7]x|慢镜|升格|心动|心跳/u;
function checkGate15Pacing(shotBlocks, snum) {
  const warns = [];
  let slowHits = 0;
  for (const sb of shotBlocks) {
    const ml = /^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^｜\n]+)/u.exec(sb);
    if (!ml) continue;
    const sn = Number.parseInt(ml[1], 10);
    const du = Number.parseFloat(ml[4]);
    const title = ml[5];
    const body = stripQuotedDialogue(
      sb.split(/\r?\n/u).filter((ln) => ln.startsWith("【复合运镜】") || ln.startsWith("【极速动势与拆招】")).join("\n")
    );
    const slowOk = SLOWMO_OK_RE.test(sb);
    if (!slowOk) {
      slowHits += [...body.matchAll(SLOW_WORD_RE)].length;
    }
    if (du > 3.5 && !slowOk) {
      warns.push(`[Gate15-LongShot] Seg ${snum} Shot ${sn}: '${title.trim()}' lasts ${du}s (>3.5s); split it or tighten to 1.8–3.2s.`);
    }
  }
  const spans = [];
  for (const sb of shotBlocks) {
    for (const m of sb.matchAll(/^【(?:台词|信息音频)】：([\d.]+)[–-]([\d.]+)s/gmu)) {
      spans.push([Number.parseFloat(m[1]), Number.parseFloat(m[2])]);
    }
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (let idx = 0; idx + 1 < spans.length; idx++) {
    const a2 = spans[idx][1];
    const b1 = spans[idx + 1][0];
    if (b1 - a2 > 1) {
      warns.push(`[Gate15-NarrationGap] Seg ${snum}: ${(b1 - a2).toFixed(1)}s silence between voice lines (${a2}s→${b1}s); keep OS/dialogue flowing like voice-over (gap ≤ 0.4s), cut the silent beat or lay voice over it.`);
    }
  }
  if (slowHits >= 3) {
    warns.push(`[Gate15-SlowWords] Seg ${snum}: ${slowHits} slow-motion words (缓缓/慢慢/一点点/渐渐...) outside slow-mo shots; Seedance stretches these actions — rewrite as brisk verbs (利落/一把/快步/猛地).`);
  }
  return warns;
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage3-qc-runner.ts
function qcAndBuildStoryboardEpisode(opts) {
  const profile = opts.profile ?? "female";
  const isFemale = profile === "female";
  const maxSpeed = opts.maxSpeed ?? (isFemale ? 6.05 : 6.5);
  const outDir = path8.resolve(opts.outDir);
  const epNum = opts.ep;
  const dramaName = opts.dramaName?.trim() || "短剧";
  const scriptPath = opts.scriptPath ? path8.resolve(opts.scriptPath) : path8.join(outDir, "_episodes_src", `ep${String(epNum).padStart(3, "0")}.txt`);
  if (!fs8.existsSync(scriptPath)) throw new Error(`[FATAL] Script file not found: ${scriptPath}`);
  const scriptRaw = fs8.readFileSync(scriptPath, "utf8").replace(/^\uFEFF/u, "");
  const parsed = parseStandardScriptForQc(scriptRaw);
  const epTitle = opts.title?.trim() || parsed.epTitle || `第${epNum}集`;
  const fullTitle = epTitle.startsWith(`第${epNum}集`) ? epTitle : `第${epNum}集·${epTitle}`;
  let usingProjectAssets = false;
  let whitelist = new Set(parsed.whitelist);
  let charAssets = new Set(parsed.charAssets);
  let sceneAssets = /* @__PURE__ */ new Set();
  let styleProfile = null;
  if (opts.projectAssetsPath) {
    const paPath = path8.resolve(opts.projectAssetsPath);
    if (!fs8.existsSync(paPath)) throw new Error(`[FATAL] --project-assets file not found: ${paPath}`);
    const loaded = loadProjectAssetsWhitelist(paPath);
    styleProfile = loaded.styleProfile;
    if (loaded.whitelist.size > 0) {
      usingProjectAssets = true;
      whitelist = loaded.whitelist;
      charAssets = loaded.charAssets;
      sceneAssets = loaded.sceneAssets;
    }
  }
  const activeQualitySig = deriveQualitySignature(styleProfile) || QUALITY_SIG;
  const activeStyleName = typeof styleProfile?.name === "string" && styleProfile.name.trim() ? styleProfile.name.trim() : "3D 漫剧";
  const allowComicImpact = styleProfile && typeof styleProfile.allowComicImpactFrames === "boolean" ? styleProfile.allowComicImpactFrames : true;
  const forbiddenStyleTerms = Array.isArray(styleProfile?.forbiddenTerms) ? styleProfile.forbiddenTerms.map((t) => String(t).trim()).filter(Boolean) : [];
  for (const ea of opts.extraAssets ?? []) {
    const clean = ea.trim().replace(/^@+/u, "");
    if (clean) whitelist.add(clean);
  }
  const draftPath = path8.resolve(opts.draftPath);
  if (!fs8.existsSync(draftPath)) throw new Error(`[FATAL] Draft file not found: ${draftPath}`);
  let body = fs8.readFileSync(draftPath, "utf8").replace(/^\uFEFF/u, "").trim();
  const leadIdx = body.indexOf("←承上：");
  if (leadIdx >= 0) body = body.slice(leadIdx).trim();
  else throw new Error("[FATAL] Draft contains no segment starting with '←承上：'.");
  let axisNotes = "";
  if (opts.axisPath) {
    const apPath = path8.resolve(opts.axisPath);
    if (fs8.existsSync(apPath)) axisNotes = fs8.readFileSync(apPath, "utf8").replace(/^\uFEFF/u, "").trim();
  }
  const rawSegs = body.split(/(?=←承上：)/gu).map((s) => s.trim()).filter(Boolean);
  const errors = [];
  const warnings = [];
  errors.push(...checkGate1ZeroMarkdown(body, axisNotes));
  errors.push(...checkGate2ForbiddenVocab(body, activeStyleName, forbiddenStyleTerms));
  const foundAssets = [];
  for (const a of extractMentionTokens(body)) {
    if (!foundAssets.includes(a)) foundAssets.push(a);
  }
  const unknown = foundAssets.filter((a) => !whitelist.has(a));
  if (unknown.length > 0) {
    const srcLabel = usingProjectAssets ? "project asset library (--project-assets)" : `ep${String(epNum).padStart(3, "0")} script whitelist`;
    errors.push(`[Gate3-UnknownAsset] Found @assets not in ${srcLabel}: [${unknown.map((u) => `'${u}'`).join(", ")}] | Allowed: [${[...whitelist].sort().map((u) => `'${u}'`).join(", ")}]`);
  }
  let totalDur = 0;
  let totalSilent = 0;
  let totalShots = 0;
  const extractedSpoken = [];
  const packSegments = [];
  const tocEntries = [];
  rawSegs.forEach((raw, segIdx) => {
    const expectedNum = segIdx + 1;
    const hdrRe = new RegExp(`^第${epNum}集-第(\\d+)段｜([\\d.]+)秒｜([^｜\\n]+)｜([^\\n]+)$`, "mu");
    const mHdr = hdrRe.exec(raw);
    if (!mHdr) {
      errors.push(`[Gate4-Header] Segment #${expectedNum} missing valid '第${epNum}集-第Y段｜XX.X秒｜场景 · 角色｜核心卖点' line.`);
      return;
    }
    const snum = Number.parseInt(mHdr[1], 10);
    const sdur = Number.parseFloat(mHdr[2]);
    const shortTitle = mHdr[4].trim();
    tocEntries.push(mHdr[0].trim());
    if (snum !== expectedNum) errors.push(`[Gate4-Order] Expected segment ${expectedNum}, got ${snum}.`);
    if (sdur < 10 || sdur > 30) errors.push(`[Gate4-DurationLimit] Seg ${snum} duration ${sdur}s outside [10.0, 30.0]s.`);
    if (!normalizeQualityText(raw).includes(normalizeQualityText(activeQualitySig))) {
      errors.push(`[Gate4-QualityLine] Seg ${snum} missing mandatory '${activeStyleName}' quality header signature '${activeQualitySig}'.`);
    }
    for (const reqHdr of ["场景：", "人物：", "道具：", "特效基准："]) {
      if (!new RegExp(`^${escapeRegExp(reqHdr)}`, "mu").test(raw)) {
        errors.push(`[Gate4-SegMeta] Seg ${snum} missing header field '${reqHdr}'.`);
      }
    }
    const shots = [...raw.matchAll(/^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^\n]+)$/gmu)];
    if (!shots.length) {
      errors.push(`[Gate4-Shots] Seg ${snum} has no valid '[镜头X] a–bs｜cs｜标题｜运镜' headers.`);
      return;
    }
    if (sdur >= 18 && shots.length < 5) {
      errors.push(`[Gate6-Density] Seg ${snum} (${sdur.toFixed(1)}s) has only ${shots.length} shots (<5 anti-laziness minimum).`);
    }
    let prevEnd = 0;
    let shotSum = 0;
    shots.forEach((sh, idx) => {
      const shIdx = idx + 1;
      const n = Number.parseInt(sh[1], 10);
      const st = Number.parseFloat(sh[2]);
      const en = Number.parseFloat(sh[3]);
      const du = Number.parseFloat(sh[4]);
      if (n !== shIdx) errors.push(`[Gate4-ShotNum] Seg ${snum}: expected [镜头${shIdx}], got [镜头${n}].`);
      if (Math.abs(st - prevEnd) > 0.011) errors.push(`[Gate4-TimeGap] Seg ${snum} Shot ${n}: starts at ${st}s, previous ended at ${prevEnd}s.`);
      if (Math.abs(en - st - du) > 0.011) errors.push(`[Gate4-ShotDur] Seg ${snum} Shot ${n}: ${en}-${st}=${(en - st).toFixed(1)}s != declared ${du}s.`);
      if (du > 6.5) warnings.push(`[Gate6-LongShot] Seg ${snum} Shot ${n} is ${du.toFixed(1)}s (>6.5s); verify narrative justification.`);
      prevEnd = en;
      shotSum += du;
    });
    totalShots += shots.length;
    if (Math.abs(shotSum - sdur) > 0.011) {
      errors.push(`[Gate4-SumMismatch] Seg ${snum}: shots sum ${shotSum.toFixed(1)}s != declared ${sdur.toFixed(1)}s.`);
    }
    const mFooter = /^时间合计：([^\n]+)=\s*([\d.]+)秒整$/mu.exec(raw);
    if (!mFooter || Math.abs(Number.parseFloat(mFooter[2]) - sdur) > 0.011) {
      errors.push(`[Gate4-FooterSum] Seg ${snum}: missing or mismatched '时间合计：... = ${sdur.toFixed(1)}秒整'.`);
    } else {
      const nums = [...mFooter[1].matchAll(/[\d.]+/gu)].map((m) => Number.parseFloat(m[0]));
      const fSum = nums.reduce((a, b) => a + b, 0);
      if (Math.abs(fSum - sdur) > 0.011) {
        errors.push(`[Gate4-FooterMath] Seg ${snum}: footer expression sums to ${fSum.toFixed(1)}s != ${sdur.toFixed(1)}s.`);
      }
    }
    totalDur += sdur;
    const shotBlocks = raw.split(/(?=^\[镜头\d+\])/gmu).slice(1);
    let segLastSpokenEnd = null;
    const segShotsBody = shotBlocks.join("\n");
    if (isFemale) {
      errors.push(...checkGate13RomanceCloseups(shotBlocks, snum));
      const g14 = checkGate14CameraRelative(shotBlocks, snum);
      errors.push(...g14.errors);
      warnings.push(...g14.warnings);
      warnings.push(...checkGate15Pacing(shotBlocks, snum));
    }
    const headerPart = raw.split("[镜头1]", 1)[0] ?? "";
    const headerDeclared = [];
    for (const hln of headerPart.split(/\r?\n/u)) {
      if (hln.startsWith("人物：") || hln.startsWith("道具：")) {
        for (const a of extractMentionTokens(hln)) {
          if (!headerDeclared.includes(a) && !sceneAssets.has(a)) headerDeclared.push(a);
        }
      }
    }
    const shotsAssetsSet = new Set(extractMentionTokens(segShotsBody));
    for (const ha of headerDeclared) {
      if (!shotsAssetsSet.has(ha)) {
        errors.push(`[Gate11-GhostHeaderAsset] Seg ${snum}: header declares '@${ha}' with 0 appearances in [镜头1..N] (remove unused ghost asset).`);
      }
    }
    for (const sb of shotBlocks) {
      const ms = /^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s/u.exec(sb);
      if (!ms) continue;
      const sn = Number.parseInt(ms[1], 10);
      const shSt = Number.parseFloat(ms[2]);
      const shEn = Number.parseFloat(ms[3]);
      const shDu = Number.parseFloat(ms[4]);
      for (const rf of REQUIRED_SHOT_FIELDS) {
        if (!sb.includes(rf)) errors.push(`[Gate4-ShotField] Seg ${snum} Shot ${sn} missing required field '${rf}'.`);
      }
      const mCam = /^【复合运镜】：([^\n]+)/mu.exec(sb);
      const camTxt = mCam?.[1]?.trim() ?? "";
      const mAct = /^【极速动势与拆招】：([^\n]+)/mu.exec(sb);
      const actTxt = mAct?.[1]?.trim() ?? "";
      if (mAct && actTxt.length < 28) {
        errors.push(`[Gate6-ThinAction] Seg ${snum} Shot ${sn} action description too short (${actTxt.length} chars < 28).`);
      }
      let hasDlg = false;
      let hasLiveDlg = false;
      let hasOsDlg = false;
      let hasInfo = false;
      const shotSpoken = [];
      for (const ln of sb.split(/\r?\n/u)) {
        if (ln.startsWith("【台词】：")) {
          if (ln.trim() === "【台词】：无。") continue;
          hasDlg = true;
          const mt = /^【台词】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)/u.exec(ln);
          if (!mt) {
            errors.push(`[Gate5-DialogueFmt] Seg ${snum} Shot ${sn}: malformed 【台词】 line: ${ln}`);
            continue;
          }
          const t1 = Number.parseFloat(mt[1]);
          const t2 = Number.parseFloat(mt[2]);
          const spk = mt[3];
          const dtxt = mt[4];
          if (/内心独白|OS|画外音|旁白/u.test(spk)) hasOsDlg = true;
          else hasLiveDlg = true;
          if (segLastSpokenEnd === null || t2 > segLastSpokenEnd) segLastSpokenEnd = t2;
          shotSpoken.push({ t1, t2, snum, sn, kind: "DLG", spk, text: dtxt });
          if (t1 < shSt - 0.05 || t2 > shEn + 0.05 || t2 <= t1) {
            errors.push(`[Gate5-AudioBounds] Seg ${snum} Shot ${sn}: dialogue ${t1}-${t2}s outside shot ${shSt}-${shEn}s.`);
          }
          const hanCount = (dtxt.match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length;
          const spd = t2 > t1 ? hanCount / (t2 - t1) : 99;
          if (spd > maxSpeed) {
            errors.push(`[Gate5-Speed] Seg ${snum} Shot ${sn}: ${hanCount} chars / ${(t2 - t1).toFixed(1)}s = ${spd.toFixed(2)} c/s (>${maxSpeed}) | 「${dtxt}」`);
          } else if (isFemale && hanCount >= 6 && spd < 3.8) {
            warnings.push(`[Gate15-SlowSpeech] Seg ${snum} Shot ${sn}: ${spd.toFixed(2)} c/s (<3.8) drags; target 4.0–6.0 c/s | 「${dtxt}」`);
          }
          if (isFemale && /语速偏快|语速极快|语速很快|飞快说出/u.test(ln)) {
            warnings.push(`[Gate15-RushCue] Seg ${snum} Shot ${sn}: avoid '语速偏快/语速极快' in voice cue (causes Seedance to over-accelerate past 6 c/s); control pacing via timestamps only.`);
          }
        } else if (ln.startsWith("【信息音频】：")) {
          if (ln.trim() === "【信息音频】：无。") continue;
          hasInfo = true;
          const mt = /^【信息音频】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)/u.exec(ln);
          if (!mt) {
            errors.push(`[Gate5-InfoFmt] Seg ${snum} Shot ${sn}: malformed 【信息音频】 line: ${ln}`);
            continue;
          }
          const t1 = Number.parseFloat(mt[1]);
          const t2 = Number.parseFloat(mt[2]);
          const spk = mt[3];
          const dtxt = mt[4];
          if (segLastSpokenEnd === null || t2 > segLastSpokenEnd) segLastSpokenEnd = t2;
          shotSpoken.push({ t1, t2, snum, sn, kind: "INFO", spk, text: dtxt });
          if (t1 < shSt - 0.05 || t2 > shEn + 0.05 || t2 <= t1) {
            errors.push(`[Gate5-AudioBounds] Seg ${snum} Shot ${sn}: info audio ${t1}-${t2}s outside shot ${shSt}-${shEn}s.`);
          }
          const hanCount = (dtxt.match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length;
          const spd = t2 > t1 ? hanCount / (t2 - t1) : 99;
          if (spd > maxSpeed) {
            errors.push(`[Gate5-Speed] Seg ${snum} Shot ${sn}: ${hanCount} chars / ${(t2 - t1).toFixed(1)}s = ${spd.toFixed(2)} c/s (>${maxSpeed}) | 「${dtxt}」`);
          }
        }
      }
      errors.push(...checkShotCraftGates8And10And11({
        snum,
        sn,
        sb,
        camTxt,
        actTxt,
        allowComicImpact,
        activeStyleName,
        charAssets,
        hasDlg,
        hasLiveDlg,
        hasOsDlg,
        hasInfo
      }));
      shotSpoken.sort((a, b) => a.t1 - b.t1 || a.t2 - b.t2);
      for (const item of shotSpoken) {
        extractedSpoken.push({ snum: item.snum, sn: item.sn, kind: item.kind, spk: item.spk, text: item.text });
      }
      if (!hasDlg && !hasInfo) totalSilent += shDu;
    }
    if (segLastSpokenEnd !== null && sdur - segLastSpokenEnd < 0.49) {
      errors.push(`[Gate9-EndingHold] Seg ${snum}: segment ends at ${sdur.toFixed(1)}s while last audio ends at ${segLastSpokenEnd.toFixed(1)}s (hold=${(sdur - segLastSpokenEnd).toFixed(2)}s < 0.50s; extend last shot or trim last audio end by >=0.5s).`);
    }
    const mUp = /^←承上：([^\n]+)/mu.exec(raw);
    const mDn = /^→承下：([^\n]+)/mu.exec(raw);
    if (!mUp || !mDn) errors.push(`[Gate4-Hooks] Seg ${snum} missing '←承上：' or '→承下：'.`);
    const summary = `承上：${mUp?.[1]?.trim() ?? ""} 承下：${mDn?.[1]?.trim() ?? ""}`.trim().slice(0, 980);
    const cleanPromptLines = raw.split(/\r?\n/u).filter(
      (ln) => !(ln.startsWith("←承上：") || ln.startsWith("时间合计：") || ln.startsWith("→承下："))
    );
    const cleanPrompt = normalizeAssetPipeSpacing(cleanPromptLines.join("\n").trim(), whitelist);
    if (cleanPrompt.length > 2e4) errors.push(`[Gate4-PromptLen] Seg ${snum} prompt length ${cleanPrompt.length} exceeds 20000.`);
    const segAssets = [];
    for (const a of extractMentionTokens(cleanPrompt)) {
      if (!segAssets.includes(a)) segAssets.push(a);
    }
    if (segAssets.length > 30) errors.push(`[Gate12-ImageQuota] Seg ${snum} references ${segAssets.length} unique @assets (>30 Seedance 2.5 max).`);
    packSegments.push({
      title: `第${snum}段·${shortTitle}`,
      duration: Math.round(sdur * 10) / 10,
      summary,
      combat: cleanPrompt.includes("冲击帧+"),
      preservePromptFormat: true,
      assetNames: segAssets,
      prompt: cleanPrompt
    });
  });
  const silentPct = totalDur > 0 ? totalSilent / totalDur * 100 : 0;
  if (silentPct > 15) warnings.push(`[Gate6-SilentRatio] Silent ratio ${silentPct.toFixed(1)}% (${totalSilent.toFixed(1)}s / ${totalDur.toFixed(1)}s) > 15%.`);
  if (parsed.origSpoken.length > 0) {
    const origJoined = parsed.origSpoken.map((x) => x.text).join("");
    const extJoined = extractedSpoken.map((x) => x.text).join("");
    if (origJoined !== extJoined) {
      const minLen = Math.min(origJoined.length, extJoined.length);
      let diffPos = minLen;
      for (let idx = 0; idx < minLen; idx++) {
        if (origJoined[idx] !== extJoined[idx]) {
          diffPos = idx;
          break;
        }
      }
      const sCtx = origJoined.slice(Math.max(0, diffPos - 20), diffPos + 30);
      const eCtx = extJoined.slice(Math.max(0, diffPos - 20), diffPos + 30);
      errors.push(`[Gate7-DialogueFidelity] Mismatch at char #${diffPos} (orig_len=${origJoined.length}, ext_len=${extJoined.length})!
  Original : ...${sCtx}...
  Extracted: ...${eCtx}...`);
    }
  }
  if (errors.length > 0) {
    const epTag = String(epNum).padStart(3, "0");
    throw new Error(`=== QC FAILED FOR EP ${epTag} WITH ${errors.length} ERROR(S) ===
${errors.map((e) => ` - ${e}`).join("\n")}`);
  }
  const safeT = safeStoryboardFilename(epTitle).slice(0, 36);
  const baseName = `ep${String(epNum).padStart(3, "0")}_第${epNum}集_${safeT}`;
  const outTxtPath = opts.outTxtPath ? path8.resolve(opts.outTxtPath) : path8.join(outDir, `${baseName}_分镜.txt`);
  const outJsonPath = opts.outJsonPath ? path8.resolve(opts.outJsonPath) : path8.join(outDir, `${baseName}_分镜导入包.json`);
  const headerLines = [
    `《${dramaName}》第${epNum}集 全集分镜脚本（疯子导演手艺 × 小李短剧标准纯文本版）`,
    `本集标题：${fullTitle}`,
    "",
    `全集分镜总目录（共${packSegments.length}段｜${totalShots}镜｜总时长${totalDur.toFixed(1)}秒）`,
    ...tocEntries,
    ...axisNotes ? ["", axisNotes] : [],
    "",
    "====================================================================",
    ""
  ];
  fs8.mkdirSync(path8.dirname(outTxtPath), { recursive: true });
  fs8.writeFileSync(outTxtPath, `${headerLines.join("\n")}${normalizeAssetPipeSpacing(body, whitelist)}
`, "utf8");
  const packObj = {
    schema: "drama-pack-v1",
    assets: [],
    episodes: [{ number: epNum, title: fullTitle, script: scriptRaw.trim(), assetNames: foundAssets, segments: packSegments }]
  };
  fs8.mkdirSync(path8.dirname(outJsonPath), { recursive: true });
  fs8.writeFileSync(outJsonPath, JSON.stringify(packObj, null, 2), "utf8");
  const gateCount = isFemale ? 14 : 12;
  console.log(`=== ALL ${gateCount} QC GATES PASSED (100% ZERO-DEFECT) ===`);
  console.log(`Episode        : #${String(epNum).padStart(3, "0")} (${fullTitle})`);
  console.log(`Segments/Shots : ${packSegments.length} segments | ${totalShots} shots | ${totalDur.toFixed(1)}s total`);
  console.log(`Silent Ratio   : ${totalSilent.toFixed(1)}s / ${totalDur.toFixed(1)}s (${silentPct.toFixed(1)}%)`);
  console.log(`Bound @Assets  : ${foundAssets.length} -> [${foundAssets.map((a) => `'${a}'`).join(", ")}]`);
  console.log(`Dialogue Match : 100% exact (${parsed.origSpoken.length} original items -> ${extractedSpoken.length} shot audio lines)`);
  for (const w of warnings) console.log(`WARN: ${w}`);
  console.log(`Plain-Text Out : ${outTxtPath}`);
  console.log(`Drama-Pack Out : ${outJsonPath}`);
  return { outTxtPath, outJsonPath, warnings, segmentCount: packSegments.length, shotCount: totalShots, totalDuration: totalDur };
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage3-series-splitter.ts
import fs9 from "node:fs";
import path9 from "node:path";
var ASSET_VALID_RE = /^[^\s，。、；：！？（）()【】「」｜·\n]+$/u;
var TRI_RE = /^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$/u;
function readTextAuto(filePath) {
  const raw = fs9.readFileSync(filePath);
  for (const enc of ["utf-8", "gb18030"]) {
    try {
      const decoder = new TextDecoder(enc, { fatal: true });
      return decoder.decode(raw).replace(/^\uFEFF/u, "");
    } catch {
    }
  }
  return raw.toString("utf8").replace(/^\uFEFF/u, "");
}
function splitMetaItems2(val) {
  if (!val || val === "无") return [];
  return val.split(/[、，,→]+|->/gu).map((p) => p.trim()).filter((p) => Boolean(p && p !== "无"));
}
function splitVolumeFile(srcPath) {
  const raw = readTextAuto(srcPath).replace(/\r\n/gu, "\n");
  const chunks = raw.split(/(?=^第\d+集[：:])/gmu);
  const episodes = [];
  const seen = /* @__PURE__ */ new Set();
  for (const chRaw of chunks) {
    const ch = chRaw.trim();
    if (!ch) continue;
    const m = /^第(\d+)集[：:]\s*([^\r\n]+)/u.exec(ch);
    if (!m) continue;
    const epNum = Number.parseInt(m[1], 10);
    const epTitle = m[2].trim();
    if (seen.has(epNum)) throw new Error(`Duplicate episode ${epNum} in ${srcPath}`);
    seen.add(epNum);
    episodes.push({ epNum, epTitle, epText: ch });
  }
  episodes.sort((a, b) => a.epNum - b.epNum);
  if (!episodes.length) throw new Error(`No episodes matching '^第N集：' found in ${srcPath}`);
  return episodes;
}
function analyzeEpisode(epNum, epTitle, epText, outFile, volIdx, volLabel) {
  fs9.writeFileSync(outFile, `${epText}
`, "utf8");
  const lines = epText.split(/\r?\n/u);
  const scenes = [];
  const characters = [];
  const props = [];
  const creatures = [];
  let sceneCount = 0;
  let dlgCount = 0;
  let infoCount = 0;
  let spokenChars = 0;
  let firstAction = "";
  let endingHook = "";
  const edgeErrors = [];
  let inInfo = false;
  let passedFirstMeta = false;
  const addUnique = (lst, item) => {
    if (!lst.includes(item)) lst.push(item);
  };
  lines.forEach((rawLn, idx) => {
    const lnIdx = idx + 1;
    const ln = rawLn.trim();
    if (!ln) return;
    if (/^\*{0,2}场次\*{0,2}[：:]/u.test(ln)) {
      sceneCount++;
      return;
    }
    const mMeta = /^\*{0,2}(场景|人物|角色|道具|生物)\*{0,2}[：:]\s*(.+)$/u.exec(ln);
    if (mMeta) {
      const k = mMeta[1];
      for (const it of splitMetaItems2(mMeta[2].trim())) {
        if (!ASSET_VALID_RE.test(it)) {
          edgeErrors.push(`ep${String(epNum).padStart(3, "0")} L${lnIdx}: invalid @asset char in '${it}'`);
        }
        if (k === "场景") addUnique(scenes, it);
        else if (k === "人物" || k === "角色") addUnique(characters, it);
        else if (k === "道具") addUnique(props, it);
        else if (k === "生物") addUnique(creatures, it);
      }
      return;
    }
    if (ln.startsWith("**【台词字数】**") || ln.startsWith("【台词字数】")) {
      passedFirstMeta = true;
      return;
    }
    const mHook = /^【下一(?:段|集)分镜承接】[：:]\s*(.+)$/u.exec(ln);
    if (mHook) {
      endingHook = mHook[1].trim();
      return;
    }
    if (ln.startsWith("【信息音频：")) {
      inInfo = true;
      return;
    }
    if (inInfo) {
      if (ln.startsWith("【") && ln.endsWith("】")) {
        infoCount++;
        spokenChars += (ln.slice(1, -1).match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length;
      } else {
        edgeErrors.push(`ep${String(epNum).padStart(3, "0")} L${lnIdx}: info-audio block not wrapped in 【...】: ${ln.slice(0, 60)}`);
      }
      inInfo = false;
      return;
    }
    if (ln.startsWith("△")) {
      const mTri = TRI_RE.exec(ln);
      if (mTri) {
        dlgCount++;
        spokenChars += (mTri[4].trim().match(/[\u4e00-\u9fff0-9A-Za-z]/gu) ?? []).length;
      } else {
        edgeErrors.push(`ep${String(epNum).padStart(3, "0")} L${lnIdx}: malformed △ line: ${ln.slice(0, 60)}`);
      }
      return;
    }
    if (passedFirstMeta && !firstAction && !["=", "*", "【", "第"].some((p) => ln.startsWith(p))) {
      firstAction = ln.slice(0, 220);
    }
  });
  if (sceneCount === 0) edgeErrors.push(`ep${String(epNum).padStart(3, "0")}: scene_count == 0`);
  if (dlgCount + infoCount === 0) edgeErrors.push(`ep${String(epNum).padStart(3, "0")}: zero spoken lines/info-audio found`);
  if (!endingHook) endingHook = `第${epNum}集收束，承接下一集剧情推进。`;
  return {
    rec: {
      episode: epNum,
      vol: volIdx,
      vol_label: volLabel,
      title: epTitle,
      file: outFile,
      scene_count: sceneCount,
      dialogue_count: dlgCount,
      info_audio_count: infoCount,
      total_spoken_chars: spokenChars,
      scenes,
      characters,
      props,
      creatures,
      first_action: firstAction,
      ending_hook: endingHook
    },
    edgeErrors
  };
}
function splitAndIndexSeries(params) {
  const batchSize = params.batchSize ?? 5;
  const leadInHook = params.leadInHook ?? "全剧开篇零帧入画，承接首集首场开场情境。";
  const outDir = path9.resolve(params.outDir);
  const epSrcDir = path9.join(outDir, "_episodes_src");
  const pipeDir = path9.join(outDir, "_pipeline");
  fs9.mkdirSync(epSrcDir, { recursive: true });
  fs9.mkdirSync(pipeDir, { recursive: true });
  const volSpecs = params.volumes.map((spec, i) => {
    const idx = i + 1;
    const m = /^([^:\\/]{2,}):(.+)$/u.exec(spec);
    const label = m ? m[1].trim() : `第${idx}卷`;
    const filePath = path9.resolve(m ? m[2].trim() : spec.trim());
    if (!fs9.existsSync(filePath)) throw new Error(`[FATAL] Volume script file not found: ${filePath}`);
    return { idx, label, filePath };
  });
  const allEpisodes = [];
  const allErrors = [];
  const volSummaries = [];
  const globalSeen = /* @__PURE__ */ new Set();
  const scCnt = /* @__PURE__ */ new Map();
  const chCnt = /* @__PURE__ */ new Map();
  const prCnt = /* @__PURE__ */ new Map();
  const crCnt = /* @__PURE__ */ new Map();
  const inc = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const vs of volSpecs) {
    const eps = splitVolumeFile(vs.filePath);
    const volNums = [];
    for (const ep of eps) {
      if (globalSeen.has(ep.epNum)) {
        allErrors.push(`Duplicate episode #${ep.epNum} across volumes (${vs.label})`);
        continue;
      }
      globalSeen.add(ep.epNum);
      volNums.push(ep.epNum);
      const outFile = path9.join(epSrcDir, `ep${String(ep.epNum).padStart(3, "0")}.txt`);
      const { rec, edgeErrors } = analyzeEpisode(ep.epNum, ep.epTitle, ep.epText, outFile, vs.idx, vs.label);
      allEpisodes.push(rec);
      allErrors.push(...edgeErrors);
      rec.scenes.forEach((s) => inc(scCnt, s));
      rec.characters.forEach((c) => inc(chCnt, c));
      rec.props.forEach((p) => inc(prCnt, p));
      rec.creatures.forEach((b) => inc(crCnt, b));
    }
    volSummaries.push({
      vol: vs.idx,
      vol_label: vs.label,
      source: vs.filePath,
      start_ep: Math.min(...volNums),
      end_ep: Math.max(...volNums),
      count: volNums.length
    });
  }
  allEpisodes.sort((a, b) => a.episode - b.episode);
  const sortedNums = allEpisodes.map((e) => e.episode);
  if (sortedNums.length > 0) {
    const seenSet = new Set(sortedNums);
    const gaps = [];
    for (let n = sortedNums[0]; n <= sortedNums[sortedNums.length - 1]; n++) {
      if (!seenSet.has(n)) gaps.push(n);
    }
    if (gaps.length > 0) allErrors.push(`Episode number gap(s) detected: [${gaps.slice(0, 20).join(", ")}]`);
  }
  const epByNum = new Map(allEpisodes.map((e) => [e.episode, e]));
  const batches = [];
  for (const vs of volSummaries) {
    const vEps = allEpisodes.filter((e) => e.vol === vs.vol);
    for (let i = 0; i < vEps.length; i += batchSize) {
      const bnum = Math.floor(i / batchSize) + 1;
      const chunk = vEps.slice(i, i + batchSize);
      const firstEp = chunk[0].episode;
      const prevHook = epByNum.get(firstEp - 1)?.ending_hook ?? leadInHook;
      batches.push({
        key: `v${vs.vol}-${String(bnum).padStart(2, "0")}`,
        vol: vs.vol,
        vol_label: vs.vol_label,
        batch_num: bnum,
        episodes: chunk.map((c) => c.episode),
        prev_hook: prevHook
      });
    }
  }
  const mostCommon = (m, limit = 25) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  const fmtTop = (m, limit = 25) => {
    const top = mostCommon(m, limit);
    return top.length ? top.map(([k, v]) => `\`@${k}\`(${v}集)`).join("、") : "无";
  };
  const topScenes = mostCommon(scCnt, 8).map(([k]) => k);
  const mdLines = [
    `# 《${params.dramaName}》全剧资产与跨集衔接锚点总表`,
    "",
    `- 总集数：${allEpisodes.length} 集（第 ${sortedNums[0]} 集 ～ 第 ${sortedNums[sortedNums.length - 1]} 集）｜分卷数：${volSummaries.length}｜总批次数：${batches.length}（每批最多 ${batchSize} 集）`,
    `- 独立场景资产：${scCnt.size} 项｜独立人物资产：${chCnt.size} 项｜独立道具资产：${prCnt.size} 项｜独立生物资产：${crCnt.size} 项`,
    `- V6.4 解析边界异常数：${allErrors.length}`,
    "",
    "## 一、高频核心场景固定 180° 主轴线总锚点（全剧跨卷统一，严禁跳轴）",
    "",
    "所有批次独立聊天框必须严格遵守以下统一空间默认法则（避免同场景跨集左右翻转）：",
    "- **本剧高频核心场景（重点锁死）**：" + (topScenes.length ? topScenes.map((s) => `\`@${s}\``).join("、") : "按单集场头锁死") + "。",
    "- 每集动笔前必须在 `_work/epNNN_axis.txt` 显式写明本集全部场景的机位侧向、角色左右站位与过肩左右肩绑定，同场景跨集严格沿用同一左右关系。",
    "",
    "## 二、全剧高频核心资产 Top 25（参考）",
    "",
    `- **高频场景**：${fmtTop(scCnt)}`,
    `- **高频人物**：${fmtTop(chCnt)}`,
    `- **高频道具**：${fmtTop(prCnt)}`,
    `- **高频生物**：${fmtTop(crCnt)}`,
    "",
    `## 三、全剧批次划分（共 ${batches.length} 批）与跨集衔接锚点`,
    ""
  ];
  for (const b of batches) {
    const e0 = b.episodes[0];
    const e1 = b.episodes[b.episodes.length - 1];
    mdLines.push(`### ${b.key}（${b.vol_label}批 ${String(b.batch_num).padStart(2, "0")}）｜第 ${String(e0).padStart(3, "0")}–${String(e1).padStart(3, "0")} 集`);
    mdLines.push(`- **承接上集钩子（第 ${e0 - 1} 集尾）**：${b.prev_hook}`);
    for (const epNum of b.episodes) {
      const ep = epByNum.get(epNum);
      mdLines.push(`- **第${String(ep.episode).padStart(3, "0")}集《${ep.title}》**（${ep.scene_count}场｜${ep.dialogue_count}句台词+${ep.info_audio_count}条信息音｜约${ep.total_spoken_chars}字）`);
      mdLines.push(`  - 场景：${ep.scenes.map((s) => `\`${s}\``).join("、")}`);
      mdLines.push(`  - 集尾承下：${ep.ending_hook}`);
    }
    mdLines.push("");
  }
  const anchorPath = path9.join(pipeDir, "02_全剧资产与跨集衔接锚点表.md");
  fs9.writeFileSync(anchorPath, mdLines.join("\n"), "utf8");
  const indexPath = path9.join(pipeDir, "series_index.json");
  fs9.writeFileSync(indexPath, JSON.stringify({
    drama_name: params.dramaName,
    out_dir: outDir,
    batch_size: batchSize,
    anchor_path: anchorPath,
    volumes: volSummaries,
    batches,
    episodes: allEpisodes
  }, null, 2), "utf8");
  console.log(`=== SPLIT & INDEX COMPLETE: 《${params.dramaName}》 ===`);
  console.log(`  Total Episodes : ${allEpisodes.length} eps | ${batches.length} batches (size=${batchSize})`);
  console.log(`  Index File     : ${indexPath}`);
  console.log(`  Anchor File    : ${anchorPath}`);
  if (allErrors.length > 0) {
    throw new Error(`Parser Edge-Case Errors (${allErrors.length}):
${allErrors.slice(0, 25).map((e) => `  ! ${e}`).join("\n")}`);
  }
  return { indexPath, anchorPath, totalEpisodes: allEpisodes.length, batchCount: batches.length };
}

// .agents/skills/drama-plus-bridge/scripts/lib/stage3-multi-chat.ts
import fs10 from "node:fs";
import os2 from "node:os";
import path10 from "node:path";
var DEFAULT_ORCHESTRATOR_MODEL = "gemini-4-neon-high";
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function antigravityApiCall(method, payload) {
  const ls = process.env.ANTIGRAVITY_LS_ADDRESS;
  const tok = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!ls || !tok) {
    throw new Error("[FATAL] Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN in env.");
  }
  const url = `http://${ls}/product.v1.ConversationService/${method}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
      "x-antigravity-csrf-token": tok
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25e3)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} calling ${method}: ${text}`);
  return JSON.parse(text);
}
function checkEpDone(outDir, epNum) {
  if (!fs10.existsSync(outDir)) return false;
  const prefix = `ep${String(epNum).padStart(3, "0")}_`;
  const files = fs10.readdirSync(outDir);
  return files.some((f) => f.startsWith(prefix) && f.endsWith("_分镜导入包.json")) && files.some((f) => f.startsWith(prefix) && f.endsWith("_分镜.txt"));
}
async function getRunState(cid) {
  try {
    const gc = await antigravityApiCall("GetConversation", { conversationId: cid });
    return String(gc.state?.runState ?? "UNKNOWN");
  } catch (ex) {
    return `ERR(${ex instanceof Error ? ex.message : String(ex)})`;
  }
}
function buildBatchPrompt(params) {
  const { indexData, batch, outDir, dramaName, skillRoot, profile, onlyMissing } = params;
  const epByNum = new Map(indexData.episodes.map((e) => [e.episode, e]));
  let chunk = batch.episodes.map((n) => epByNum.get(n)).filter(Boolean);
  if (onlyMissing) chunk = chunk.filter((ep) => !checkEpDone(outDir, ep.episode));
  const eStart = chunk[0].episode;
  const eEnd = chunk[chunk.length - 1].episode;
  const prevHook = eStart === batch.episodes[0] ? batch.prev_hook : epByNum.get(eStart - 1)?.ending_hook ?? batch.prev_hook;
  const specPath = path10.join(skillRoot, "references", "storyboard-director-spec.md");
  const exemplarPath = path10.join(skillRoot, "references", "gold-segment-exemplar.md");
  const romancePath = path10.join(skillRoot, "references", "female-romance-closeup-craft.md");
  const qcScript = path10.join(skillRoot, "scripts", "qc_and_pack.mjs");
  const workDir = path10.join(outDir, "_work");
  const srcDir = path10.join(outDir, "_episodes_src");
  const gatePassBanner = profile === "female" ? "=== ALL 14 QC GATES PASSED (100% ZERO-DEFECT) ===" : "=== ALL 12 QC GATES PASSED (100% ZERO-DEFECT) ===";
  const epListStr = chunk.map(
    (ep) => `  - 第${String(ep.episode).padStart(3, "0")}集《${ep.title}》 | 剧本：\`${ep.file}\` | 场次：${ep.scene_count}场 | 约${ep.total_spoken_chars}字 | 集尾衔接：${ep.ending_hook}`
  ).join("\n");
  return [
    `你是《${dramaName}》${batch.vol_label}分镜流水线【${batch.vol_label}批次 ${String(batch.batch_num).padStart(2, "0")}（第 ${String(eStart).padStart(3, "0")}–${String(eEnd).padStart(3, "0")} 集）】专属分镜导演。`,
    `你的任务是高质量、零误差完成本批次全部 ${chunk.length} 集剧本的分镜脚本编写，并通过纯 Node 自动化硬质检脚本打包导出小李短剧（drama-plus）兼容的双产物（\`_分镜.txt\` + \`_分镜导入包.json\`）。`,
    "",
    "### 第一步：必读母本规范与标杆示范（严禁跳过）",
    `1. 导演母本规范：\`${specPath}\``,
    `2. 满分单段标杆示范：\`${exemplarPath}\``,
    ...profile === "female" && fs10.existsSync(romancePath) ? [`3. 女频心动特写手艺规范：\`${romancePath}\``] : [],
    `- 本剧高频场景轴线总锚点（仅读前 45 行即可）：\`${indexData.anchor_path}\``,
    "",
    `### 本批次分配任务（共 ${chunk.length} 集）`,
    `- 承接上一集（第 ${eStart - 1} 集）集尾钩子：${prevHook}`,
    epListStr,
    "",
    `### 第二步：严格逐集流水线执行（从第 ${eStart} 集到第 ${eEnd} 集，每完成并 100% 质检通过 1 集后再写下一集）`,
    `1. 读取本集剧本 \`${path10.join(srcDir, "epNNN.txt")}\`；`,
    `2. 写出纯文本 180° 轴线表 \`${path10.join(workDir, "epNNN_axis.txt")}\`（零 Markdown 符号！）；`,
    `3. 写出整集纯文本分镜初稿 \`${path10.join(workDir, "epNNN_draft.txt")}\`（零 Markdown！原稿所有 \`△\` 台词/OS 与 \`【信息音频】\` 100% 一字不差顺次保留）；`,
    "4. 立即用 `run_command` 运行纯 Node 硬质检与打包脚本：",
    `   \`node "${qcScript}" --drama-name "${dramaName}" --out-dir "${outDir}" --ep N --draft "${path10.join(workDir, "epNNN_draft.txt")}" --axis "${path10.join(workDir, "epNNN_axis.txt")}"\``,
    `5. 必须看到终端打印 \`${gatePassBanner}\` 且退出码为 0 才算第 N 集完稿；若有报错必须精准修复后重跑直至 0 报错通过！`
  ].join("\n");
}
async function runMultiChatOrchestrator(opts) {
  const outDir = path10.resolve(opts.outDir);
  const pipeDir = path10.join(outDir, "_pipeline");
  fs10.mkdirSync(path10.join(outDir, "_work"), { recursive: true });
  const idxPath = path10.join(pipeDir, "series_index.json");
  if (!fs10.existsSync(idxPath)) {
    throw new Error(`[FATAL] Missing series_index.json at ${idxPath}. Run split_and_index_series.mjs first.`);
  }
  const indexData = JSON.parse(fs10.readFileSync(idxPath, "utf8"));
  const dramaName = opts.dramaName?.trim() || indexData.drama_name || "短剧";
  const targetModel = opts.model?.trim() || DEFAULT_ORCHESTRATOR_MODEL;
  const profile = opts.profile ?? "female";
  const skillFolder = profile === "fengzi" ? "fengzi-storyboard-pack" : "female-storyboard-pack";
  const skillRoot = opts.skillRoot ? path10.resolve(opts.skillRoot) : path10.resolve(process.cwd(), ".agents", "skills", "03-storyboard", skillFolder);
  const regPath = path10.join(pipeDir, "batch_registry.json");
  const reg = fs10.existsSync(regPath) ? JSON.parse(fs10.readFileSync(regPath, "utf8")) : { model: targetModel, batches: {} };
  const saveReg = () => fs10.writeFileSync(regPath, JSON.stringify(reg, null, 2), "utf8");
  const launchBatch = async (batch, force = false) => {
    const prevRec = reg.batches[batch.key];
    if (prevRec && !force) {
      console.log(`[SKIP] Batch ${batch.key} already launched: cid=${prevRec.conversationId}`);
      return prevRec;
    }
    const epsToRun = force ? batch.episodes.filter((n) => !checkEpDone(outDir, n)) : batch.episodes;
    if (!epsToRun.length) {
      console.log(`[DONE] Batch ${batch.key} already has all episodes on disk.`);
      return prevRec;
    }
    const eStart = epsToRun[0];
    const eEnd = epsToRun[epsToRun.length - 1];
    const suffix = force && prevRec ? "·续跑" : "";
    const title = `${dramaName}${batch.vol_label}分镜·批${String(batch.batch_num).padStart(2, "0")}（第${String(eStart).padStart(3, "0")}-${String(eEnd).padStart(3, "0")}集）${suffix}`;
    const promptText = buildBatchPrompt({ indexData, batch, outDir, dramaName, skillRoot, profile, onlyMissing: force });
    const payload = {
      title,
      model: targetModel,
      tags: ["storyboard", `vol${batch.vol}`, batch.key],
      prompt: [{ text: promptText }],
      ...process.env.ANTIGRAVITY_PROJECT_ID ? { projectId: process.env.ANTIGRAVITY_PROJECT_ID } : {}
    };
    const resp = await antigravityApiCall("CreateConversation", payload);
    const conv = resp.conversation ?? resp;
    const cid = String(conv.id ?? "");
    const history = prevRec ? [...prevRec.history ?? []] : [];
    if (prevRec?.conversationId) {
      history.push({ conversationId: prevRec.conversationId, episodes: prevRec.episodes, launchedAt: prevRec.launchedAt });
    }
    const info = {
      key: batch.key,
      vol: batch.vol,
      batch: batch.batch_num,
      episodes: epsToRun,
      title,
      model_requested: targetModel,
      conversationId: cid,
      launchedAt: (/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19),
      launchedEpoch: Math.floor(Date.now() / 1e3),
      retries: prevRec ? (prevRec.retries ?? 0) + 1 : 0,
      history
    };
    reg.batches[batch.key] = info;
    saveReg();
    console.log(`[LAUNCHED] Batch ${batch.key} (Ep ${String(eStart).padStart(3, "0")}-${String(eEnd).padStart(3, "0")}) -> cid=${cid} | model=${targetModel}`);
    return info;
  };
  if (opts.verifyAllModels) {
    const brainRoot = path10.join(process.env.ANTIGRAVITY_APP_DATA_DIR || path10.join(os2.homedir(), ".gemini", "antigravity"), "brain");
    const modelCounts = {};
    const nonTarget = [];
    const missingLogs = [];
    const allCids = [];
    for (const [key, rec] of Object.entries(reg.batches).sort((a, b) => a[0].localeCompare(b[0]))) {
      allCids.push([key, rec.conversationId]);
      rec.history?.forEach((h, i) => allCids.push([`${key}#h${i + 1}`, h.conversationId]));
    }
    for (const [label, cid] of allCids) {
      const tpath = path10.join(brainRoot, cid, ".system_generated", "logs", "transcript.jsonl");
      if (!fs10.existsSync(tpath)) {
        missingLogs.push([label, cid]);
        continue;
      }
      const models = /* @__PURE__ */ new Set();
      for (const ln of fs10.readFileSync(tpath, "utf8").split(/\r?\n/u)) {
        if (!ln.trim()) continue;
        try {
          const obj = JSON.parse(ln);
          if (obj.model) models.add(obj.model);
        } catch {
        }
      }
      for (const m of models) modelCounts[m] = (modelCounts[m] ?? 0) + 1;
      if (models.size !== 1 || !models.has(targetModel)) nonTarget.push([label, cid, [...models].sort()]);
    }
    console.log(`=== MODEL AUDIT (${allCids.length} conversations checked, expected=${targetModel}) ===`);
    console.log(`  Model counts : ${JSON.stringify(modelCounts)}`);
    console.log(`  Missing logs : ${JSON.stringify(missingLogs)}`);
    console.log(`  Mismatched   : ${JSON.stringify(nonTarget)}`);
    if (nonTarget.length || missingLogs.length) throw new Error("MODEL AUDIT FAILED");
    return;
  }
  if (opts.launchKeys?.length) {
    const byKey = new Map(indexData.batches.map((b) => [b.key, b]));
    const delayMs = Math.round((opts.delaySec ?? 1.5) * 1e3);
    for (let i = 0; i < opts.launchKeys.length; i++) {
      const k = opts.launchKeys[i];
      const b = byKey.get(k);
      if (!b) throw new Error(`[ERR] Unknown batch key: ${k}`);
      await launchBatch(b, Boolean(opts.force));
      if (i + 1 < opts.launchKeys.length && delayMs > 0) await sleep(delayMs);
    }
    return;
  }
  if (opts.tick) {
    const maxConcurrent = opts.maxConcurrent ?? 5;
    const delayMs = Math.round((opts.delaySec ?? 1.5) * 1e3);
    const running = [];
    const doneBatches = [];
    const incompleteIdle = [];
    const notLaunched = [];
    for (const b of indexData.batches) {
      const doneEps = b.episodes.filter((e) => checkEpDone(outDir, e));
      if (doneEps.length === b.episodes.length) {
        doneBatches.push(b.key);
        continue;
      }
      const rec = reg.batches[b.key];
      if (!rec) {
        notLaunched.push(b);
        continue;
      }
      const state = await getRunState(rec.conversationId);
      if (state === "RUN_STATE_RUNNING") {
        running.push([b.key, doneEps.length, b.episodes.length, rec.conversationId]);
      } else {
        const missing = b.episodes.filter((e) => !doneEps.includes(e));
        const age = Math.floor(Date.now() / 1e3) - (rec.launchedEpoch || 0);
        incompleteIdle.push({ b, missing, state, cid: rec.conversationId, age, retries: rec.retries || 0 });
      }
    }
    let slots = Math.max(0, maxConcurrent - running.length);
    const launchedNow = [];
    const stillIdle = [];
    for (const item of incompleteIdle) {
      if (opts.autoRecoverIdle && slots > 0 && item.age > 90 && item.retries < 2) {
        const info = await launchBatch(item.b, true);
        if (info) launchedNow.push([`${item.b.key}(retry)`, info.conversationId]);
        slots--;
        if (delayMs > 0) await sleep(delayMs);
      } else {
        stillIdle.push(item);
      }
    }
    for (const b of notLaunched.slice(0, slots)) {
      const info = await launchBatch(b, false);
      if (info) launchedNow.push([b.key, info.conversationId]);
      if (delayMs > 0) await sleep(delayMs);
    }
    const allEps2 = indexData.episodes.map((e) => e.episode);
    const totalDone2 = allEps2.filter((n) => checkEpDone(outDir, n)).length;
    console.log(`=== WAVE TICK SUMMARY ===`);
    console.log(`  Total Completed : ${totalDone2} / ${allEps2.length} eps (${doneBatches.length} / ${indexData.batches.length} batches)`);
    console.log(`  Active Running  : ${running.length} + ${launchedNow.length} new (cap=${maxConcurrent})`);
    if (stillIdle.length) {
      console.log(`  [WARN] Incomplete IDLE batches (${stillIdle.length}): ${stillIdle.map((i) => `${i.b.key}(missing:${i.missing.join(",")})`).join("; ")}`);
    }
    return;
  }
  const allEps = indexData.episodes.map((e) => e.episode);
  const totalDone = allEps.filter((n) => checkEpDone(outDir, n)).length;
  console.log(`=== 《${dramaName}》全 ${indexData.batches.length} 批分镜进度看板 (目标模型: ${targetModel}) ===`);
  for (const b of indexData.batches) {
    const doneEps = b.episodes.filter((e) => checkEpDone(outDir, e));
    const rec = reg.batches[b.key];
    const cid = rec?.conversationId ?? "-";
    const state = !rec ? "NOT_LAUNCHED" : doneEps.length === b.episodes.length ? "DONE_DISK" : await getRunState(cid);
    console.log(`  ${b.key.padEnd(6)} [Ep ${String(b.episodes[0]).padStart(3, "0")}-${String(b.episodes.at(-1)).padStart(3, "0")}] | Disk: ${doneEps.length}/${b.episodes.length} | State: ${state.padEnd(18)} | cid=${cid}`);
  }
  console.log(`--- 总计完成: ${totalDone} / ${allEps.length} 集 ---`);
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-project-ops.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import fs12 from "node:fs";
import path12 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-remote-io.ts
import { createHash as createHash3, randomUUID } from "node:crypto";
import fs11 from "node:fs";
import os3 from "node:os";
import path11 from "node:path";
var DEFAULT_ONLINE_URL = "https://shuiqing.tech";
var LOCAL_CONFIG_FILENAME = ".drama-bridge.json";
var SYNC_MANIFEST_FILENAME = ".drama-bridge-sync-manifest.json";
var GLOBAL_CRED_PATH = path11.join(os3.homedir(), ".config", "drama-plus-bridge", "credentials.json");
var LEGACY_CUSTODY_SESSION = path11.join(os3.homedir(), ".cache", "drama-plus-custody", "session.json");
function readJsonIfExists(filePath) {
  if (!fs11.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs11.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}
function sha256Hex(content) {
  return createHash3("sha256").update(content).digest("hex");
}
function resolveStandaloneRemoteAuth(opts) {
  const cwd = opts?.cwd ?? process.cwd();
  const localCfg = readJsonIfExists(path11.join(cwd, LOCAL_CONFIG_FILENAME));
  const globalCfg = readJsonIfExists(GLOBAL_CRED_PATH);
  const custodyPath = opts?.cookieFile || process.env.DRAMA_COOKIE_FILE || LEGACY_CUSTODY_SESSION;
  let legacyCfg = {};
  if (fs11.existsSync(custodyPath)) {
    const raw = fs11.readFileSync(custodyPath, "utf8").trim();
    if (raw.startsWith("{")) {
      try {
        legacyCfg = JSON.parse(raw);
      } catch {
      }
    } else if (raw) {
      legacyCfg = { cookie: raw };
    }
  }
  const explicitUrl = opts?.serverUrl || opts?.baseUrl || process.env.DRAMA_BRIDGE_SERVER;
  const configuredUrl = localCfg?.serverUrl || localCfg?.baseUrl || globalCfg?.serverUrl || globalCfg?.baseUrl;
  const rawBaseUrl = explicitUrl || (opts?.online ? configuredUrl || legacyCfg.baseUrl || DEFAULT_ONLINE_URL : configuredUrl) || "";
  const baseUrl = rawBaseUrl.trim().replace(/\/+$/u, "");
  if (!baseUrl) return null;
  const sameHost = (cfgUrl) => !cfgUrl || cfgUrl.replace(/\/+$/u, "") === baseUrl;
  const token = opts?.token || process.env.DRAMA_BRIDGE_TOKEN || (sameHost(localCfg?.serverUrl || localCfg?.baseUrl) ? localCfg?.token : void 0) || (sameHost(globalCfg?.serverUrl || globalCfg?.baseUrl) ? globalCfg?.token : void 0);
  return {
    baseUrl,
    token,
    cookie: process.env.DRAMA_COOKIE || localCfg?.cookie || legacyCfg.cookie,
    basicAuth: process.env.DRAMA_BASIC_AUTH || localCfg?.basicAuth || legacyCfg.basicAuth,
    activeGroup: opts?.activeGroup || process.env.DRAMA_ACTIVE_GROUP || localCfg?.activeGroup || globalCfg?.activeGroup,
    username: localCfg?.username || globalCfg?.username,
    sessionId: localCfg?.sessionId || globalCfg?.sessionId || legacyCfg.sessionId || randomUUID()
  };
}
async function detectAutoLocalServerAuth() {
  const ports = [...new Set([process.env.PORT, "3013", "5679"].filter(Boolean))];
  for (const p of ports) {
    const baseUrl = `http://127.0.0.1:${p}`;
    try {
      const ping = await fetch(`${baseUrl}/api/v1/health`, { signal: AbortSignal.timeout(700) });
      if (!ping.ok) continue;
      const auth = { baseUrl, sessionId: randomUUID() };
      const probe = await fetch(`${baseUrl}/api/v1/script-video/style-presets`, {
        headers: { Origin: baseUrl },
        signal: AbortSignal.timeout(800)
      });
      if (probe.ok) return auth;
    } catch {
    }
  }
  return null;
}
async function requireActiveBridgeAuth(opts) {
  const auth = resolveStandaloneRemoteAuth(opts) ?? await detectAutoLocalServerAuth();
  if (!auth) {
    throw new Error(
      "尚未连接小李短剧服务器。请先运行：node drama-bridge.mjs bind --server <站点地址> --code <网页绑定码>（或在网页复制带绑定码的开工指令）"
    );
  }
  return auth;
}
async function fetchBridgeJson(auth, apiPath, init) {
  const url = `${auth.baseUrl}/api/v1${apiPath}`;
  const isForm = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const headers = {
    Accept: "application/json",
    Origin: auth.baseUrl,
    "X-Script-Video-Session": auth.sessionId,
    ...!isForm && init?.body ? { "Content-Type": "application/json" } : {},
    ...init?.headers ?? {}
  };
  if (auth.token) headers["X-Drama-Bridge-Token"] = auth.token;
  if (auth.activeGroup) headers["X-Drama-Active-Group"] = auth.activeGroup;
  if (auth.cookie) headers.Cookie = auth.cookie;
  if (auth.basicAuth) {
    headers.Authorization = auth.basicAuth.startsWith("Basic ") ? auth.basicAuth : `Basic ${Buffer.from(auth.basicAuth, "utf8").toString("base64")}`;
  }
  const res = await fetch(url, { ...init, headers });
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const hint = res.status === 401 ? "（登录凭证无效或已过期，请在网页重新复制指令或运行 node drama-bridge.mjs bind 更新接入码）" : "";
    const err = new Error(`${payload?.message || `HTTP ${res.status} (${url})`}${hint}`);
    err.status = res.status;
    throw err;
  }
  return payload && typeof payload === "object" && "data" in payload ? payload.data : payload;
}
function saveBridgeCredentials(cfg, cwd = process.cwd()) {
  const localPath = path11.join(cwd, LOCAL_CONFIG_FILENAME);
  fs11.writeFileSync(localPath, `${JSON.stringify(cfg, null, 2)}
`, "utf8");
  try {
    fs11.mkdirSync(path11.dirname(GLOBAL_CRED_PATH), { recursive: true });
    fs11.writeFileSync(GLOBAL_CRED_PATH, `${JSON.stringify(cfg, null, 2)}
`, "utf8");
  } catch {
  }
}
async function bindBridgeServer(params) {
  const baseUrl = params.serverUrl.trim().replace(/\/+$/u, "");
  if (!baseUrl) throw new Error("请通过 --server 指定小李短剧站点地址（如 https://shuiqing.tech）");
  const cwd = params.cwd ?? process.cwd();
  let finalToken = params.token?.trim() || "";
  let username = "";
  let defaultGroupId = params.activeGroup?.trim() || "";
  if (params.code?.trim()) {
    const tempAuth = { baseUrl, token: params.code.trim(), sessionId: randomUUID() };
    const exchanged = await fetchBridgeJson(tempAuth, "/drama-skills/bridge/exchange", {
      method: "POST",
      body: JSON.stringify({ code: params.code.trim() })
    });
    finalToken = exchanged.token;
    username = exchanged.username || "";
    if (!defaultGroupId && exchanged.defaultGroupId) defaultGroupId = exchanged.defaultGroupId;
  } else if (finalToken) {
    const verifyAuth = { baseUrl, token: finalToken, sessionId: randomUUID() };
    const status = await fetchBridgeJson(
      verifyAuth,
      "/drama-skills/bridge/token-status"
    );
    username = status.username || "";
    if (!defaultGroupId && status.defaultGroupId) defaultGroupId = status.defaultGroupId;
  } else {
    const probeAuth = { baseUrl, sessionId: randomUUID() };
    await fetchBridgeJson(probeAuth, "/script-video/style-presets");
  }
  saveBridgeCredentials({
    serverUrl: baseUrl,
    ...finalToken ? { token: finalToken } : {},
    ...defaultGroupId ? { activeGroup: defaultGroupId } : {},
    ...username ? { username } : {},
    sessionId: randomUUID()
  }, cwd);
  return { serverUrl: baseUrl, username: username || "local", activeGroup: defaultGroupId || null, bound: true };
}
async function syncSkillsBundleFromServer(params) {
  const cwd = params.cwd ?? process.cwd();
  const bundle = await fetchBridgeJson(params.auth, "/drama-skills/bridge/bundle");
  if (Array.isArray(bundle.stylePresets) && bundle.stylePresets.length > 0) {
    saveCachedStylePresets(bundle.stylePresets, cwd);
  }
  const manifestPath = path11.join(cwd, SYNC_MANIFEST_FILENAME);
  const prevManifest = readJsonIfExists(manifestPath)?.hashes ?? {};
  const nextManifest = { ...prevManifest };
  const updatedFiles = [];
  const preservedLocalEdits = [];
  for (const file of bundle.files) {
    const cleanRel = file.relPath.replace(/\\/gu, "/").replace(/^\/+/u, "");
    if (!cleanRel || cleanRel.includes("..") || !cleanRel.startsWith(".agents/")) continue;
    const absTarget = path11.resolve(cwd, cleanRel);
    if (!absTarget.startsWith(path11.resolve(cwd, ".agents"))) continue;
    const remoteBuf = file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content, "utf8");
    const remoteHash = sha256Hex(remoteBuf);
    if (fs11.existsSync(absTarget) && !params.force) {
      const localHash = sha256Hex(fs11.readFileSync(absTarget));
      if (localHash === remoteHash) {
        nextManifest[cleanRel] = remoteHash;
        continue;
      }
      const prevSyncedHash = prevManifest[cleanRel];
      if (prevSyncedHash && localHash !== prevSyncedHash) {
        preservedLocalEdits.push(cleanRel);
        continue;
      }
    }
    fs11.mkdirSync(path11.dirname(absTarget), { recursive: true });
    fs11.writeFileSync(absTarget, remoteBuf);
    nextManifest[cleanRel] = remoteHash;
    updatedFiles.push(cleanRel);
  }
  fs11.writeFileSync(manifestPath, JSON.stringify({ syncedAt: bundle.generatedAt, hashes: nextManifest }, null, 2), "utf8");
  const syncedBridgeDist = path11.join(cwd, ".agents", "skills", "drama-plus-bridge", "runtime", "drama-bridge.mjs");
  const rootBridgeMjs = path11.join(cwd, "drama-bridge.mjs");
  if (fs11.existsSync(syncedBridgeDist) && fs11.existsSync(rootBridgeMjs)) {
    try {
      fs11.copyFileSync(syncedBridgeDist, rootBridgeMjs);
      fs11.chmodSync(rootBridgeMjs, 493);
    } catch {
    }
  }
  return {
    serverUrl: params.auth.baseUrl,
    syncedFiles: updatedFiles.length,
    totalServerFiles: bundle.files.length,
    stylePresetCount: bundle.stylePresets?.length ?? 0,
    preservedLocalEdits
  };
}
var STAGE_TO_DIR = {
  novel: "01-script",
  assets: "02-assets",
  storyboard: "03-storyboard"
};
async function pushLocalSkillToServer(params) {
  const cwd = params.cwd ?? process.cwd();
  const stageDir = STAGE_TO_DIR[params.stage];
  if (!stageDir) throw new Error(`无效阶段 ${String(params.stage)}（可选：novel / assets / storyboard）`);
  const localDir = path11.resolve(cwd, ".agents", "skills", stageDir, params.skillId);
  if (!fs11.existsSync(localDir) || !fs11.existsSync(path11.join(localDir, "SKILL.md"))) {
    throw new Error(`本地未找到 Skill 目录或缺少 SKILL.md：${localDir}`);
  }
  const overview = await fetchBridgeJson(
    params.auth,
    "/drama-skills"
  );
  const existing = overview.skills.find((s) => s.stage === params.stage && s.id === params.skillId);
  let targetId = params.skillId;
  let createdNew = false;
  if (params.asCopy || !existing) {
    const skillMd = fs11.readFileSync(path11.join(localDir, "SKILL.md"), "utf8");
    const titleMatch = /^(?:title|name)\s*:\s*(.+)$/mu.exec(skillMd);
    const displayName = params.copyName?.trim() || (params.asCopy ? `${existing?.displayName || params.skillId}（副本）` : titleMatch?.[1]?.trim() || params.skillId);
    const created = await fetchBridgeJson(params.auth, "/drama-skills", {
      method: "POST",
      body: JSON.stringify(
        params.asCopy && existing ? { mode: "copy", stage: params.stage, displayName, sourceId: params.skillId } : { mode: "blank", stage: params.stage, displayName }
      )
    });
    targetId = created.id;
    createdNew = true;
  }
  const pushedFiles = [];
  const manifestPath = path11.join(cwd, SYNC_MANIFEST_FILENAME);
  const manifest = readJsonIfExists(manifestPath) ?? { hashes: {} };
  const hashes = manifest.hashes ?? {};
  const walkPush = async (dir, relPrefix) => {
    for (const ent of fs11.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".backup.json" || ent.name === ".DS_Store" || ent.name === "__pycache__") continue;
      const abs = path11.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        await walkPush(abs, rel);
      } else if (ent.isFile() && /\.(?:md|txt|json|yaml|yml)$/iu.test(ent.name)) {
        const content = fs11.readFileSync(abs, "utf8");
        const fullRel = `.agents/skills/${stageDir}/${params.skillId}/${rel}`;
        const curHash = sha256Hex(content);
        if (!createdNew && hashes[fullRel] === curHash && rel !== "TUNING.md") continue;
        await fetchBridgeJson(
          params.auth,
          `/drama-skills/${encodeURIComponent(params.stage)}/${encodeURIComponent(targetId)}/file`,
          { method: "PUT", body: JSON.stringify({ path: rel, content }) }
        );
        if (targetId === params.skillId) hashes[fullRel] = curHash;
        pushedFiles.push(rel);
      }
    }
  };
  await walkPush(localDir, "");
  fs11.writeFileSync(manifestPath, JSON.stringify({ ...manifest, hashes }, null, 2), "utf8");
  return { stage: params.stage, targetId, createdNew, pushedFiles };
}
async function listServerNovels(auth) {
  const overview = await fetchBridgeJson(
    auth,
    "/drama-skills"
  );
  return overview.novels ?? [];
}
async function pullNovelFromServer(params) {
  const novels = await listServerNovels(params.auth);
  const q = params.novelQuery.trim();
  const baseName = path11.basename(q);
  const hit = novels.find((n) => n.fileName === q || n.fileName === baseName || n.title === q || n.relPath === q) ?? novels.find((n) => n.title.includes(q) || n.fileName.includes(q));
  if (!hit) {
    throw new Error(`线上小说库未找到「${q}」。当前已有小说：${novels.map((n) => n.fileName).join("、") || "无"}`);
  }
  const res = await fetchBridgeJson(
    params.auth,
    `/drama-skills/novels/${encodeURIComponent(hit.fileName)}/content`
  );
  const outDir = path11.resolve(params.cwd ?? process.cwd(), "data", "agy-studio", "novels");
  fs11.mkdirSync(outDir, { recursive: true });
  const localPath = path11.join(outDir, res.fileName);
  fs11.writeFileSync(localPath, res.content, "utf8");
  return { fileName: res.fileName, localPath, charCount: hit.charCount };
}
async function pushNovelToServer(params) {
  const abs = path11.resolve(params.filePath);
  const content = fs11.readFileSync(abs);
  const form = new FormData();
  form.append("file", new Blob([content], { type: "text/plain;charset=utf-8" }), path11.basename(abs));
  if (params.title?.trim()) form.append("title", params.title.trim());
  return await fetchBridgeJson(params.auth, "/drama-skills/novels", { method: "POST", body: form });
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-project-ops.ts
async function listRemoteStylesStandalone(auth) {
  const raw = await fetchBridgeJson(
    auth,
    "/script-video/style-presets"
  );
  const presets = raw.filter((p) => p.id !== "empty" && p.name?.trim()).map((p) => ({
    id: p.id,
    name: p.name,
    prefix: p.prefix ?? "",
    ...p.value ? { value: p.value } : {},
    ...p.description ? { description: p.description } : {}
  }));
  if (presets.length > 0) saveCachedStylePresets(presets);
  return presets;
}
async function listRemoteProjectsStandalone(auth) {
  const raw = await fetchBridgeJson(auth, "/script-video/projects");
  return raw.map((p) => ({
    id: String(p.id),
    title: String(p.title ?? ""),
    episodeCount: p.episodeCount ?? (Array.isArray(p.episodes) ? p.episodes.length : void 0),
    assetCount: Array.isArray(p.assets) ? p.assets.length : void 0,
    stylePreset: p.stylePreset?.name ?? p.settings?.stylePreset?.name,
    updatedAt: p.updatedAt
  }));
}
async function pullProjectStandalone(params) {
  const rawList = await listRemoteProjectsStandalone(params.auth);
  const hit = rawList.find((p) => p.id === params.projectQuery || p.title === params.projectQuery);
  const targetId = hit?.id || params.projectQuery;
  const project = await fetchBridgeJson(params.auth, `/script-video/projects/${encodeURIComponent(targetId)}`);
  fs12.mkdirSync(params.workDir, { recursive: true });
  const pipelineDir = path12.join(params.workDir, "storyboard-out", "_pipeline");
  fs12.mkdirSync(pipelineDir, { recursive: true });
  const scriptChunks = project.episodes.filter((ep) => Boolean(ep.script?.trim() || ep.confirmedScript?.trim())).sort((a, b) => (a.number ?? 0) - (b.number ?? 0)).map((ep, idx) => {
    const num = ep.number ?? idx + 1;
    const text = (ep.confirmedScript || ep.script || "").trim();
    const cleanTitle = (ep.title || `第${num}集`).replace(/^第\d+集[·：:\s]*/u, "");
    return /^第\d+集[：:]/u.test(text) ? text : `第${num}集：${cleanTitle}
${text}`;
  });
  const episodesInputPath = path12.join(params.workDir, "episodes-input.md");
  fs12.writeFileSync(episodesInputPath, `${scriptChunks.join("\n\n")}
`, "utf8");
  const styleProfile = deriveStoryboardStyleProfile(project.settings?.stylePreset);
  const items = project.assets.filter((a) => a.kind !== "audio" && a.name?.trim()).map((a) => {
    const isCrowd = Boolean(a.isCrowd);
    return {
      name: a.name.trim(),
      kind: isCrowd ? "crowd" : a.kind,
      isCrowd,
      hasImage: Boolean(a.image?.trim() || a.images && a.images.length > 0),
      hasVoice: a.kind === "character" ? isCrowd || Boolean(a.voiceAudio?.url?.trim()) || a.voiceMode === "model" : true,
      visualCue: (a.imagePrompt || "").replace(/\s+/gu, " ").trim().slice(0, 72)
    };
  });
  const whitelistJsonPath = path12.join(pipelineDir, "project_assets_whitelist.json");
  const briefMdPath = path12.join(pipelineDir, "project_assets_brief.md");
  fs12.writeFileSync(whitelistJsonPath, JSON.stringify({
    projectId: project.id,
    projectTitle: project.title,
    total: items.length,
    styleProfile,
    assets: items
  }, null, 2), "utf8");
  const briefLines = [
    `# 《${project.title}》项目锁定画风与真实资产白名单`,
    `- **视觉类型**：${styleProfile.name}（\`${styleProfile.mode}\`）`,
    `- **常规段必用画质头**：\`${styleProfile.qualityHeader}\``,
    `- **战斗/战损段画质头**：\`${styleProfile.combatQualityHeader}\``,
    `- **特效与打斗铁律**：${styleProfile.vfxDirective}`,
    ...styleProfile.forbiddenTerms.length ? [`- **反串风禁用词**：${styleProfile.forbiddenTerms.join(" / ")}`] : [],
    "",
    `## 真实资产白名单（共 ${items.length} 项，分镜内所有 @资产名 必须 100% 命中下表）`,
    ...items.map((i) => `- \`@${i.name}\` (${i.kind}${i.hasImage ? " · 已生图" : " · 待生图"})`)
  ];
  fs12.writeFileSync(briefMdPath, `${briefLines.join("\n")}
`, "utf8");
  return {
    projectId: project.id,
    projectTitle: project.title,
    styleName: styleProfile.name,
    episodeCount: scriptChunks.length,
    assetCount: items.length,
    missingImages: items.filter((i) => !i.hasImage).length,
    missingVoices: items.filter((i) => i.kind === "character" && !i.hasVoice).length,
    episodesInputPath,
    whitelistJsonPath,
    briefMdPath
  };
}
async function pushPackStandalone(params) {
  const absPack = path12.resolve(params.packPath);
  const rawText = fs12.readFileSync(absPack, "utf8");
  const rawObj = JSON.parse(rawText);
  const validated = assertValidDramaPackSchema(rawObj);
  assertStandalonePackPassesAllGates(validated);
  let targetId = params.projectId;
  if (targetId && !targetId.startsWith("project-")) {
    const list = await listRemoteProjectsStandalone(params.auth);
    const hit = list.find((p) => p.id === targetId || p.title === targetId);
    if (hit) targetId = hit.id;
  }
  if (params.createNew || !targetId) {
    try {
      return await fetchBridgeJson(params.auth, "/script-video/import-pack/create-project", {
        method: "POST",
        body: JSON.stringify({ pack: rawObj, ...params.projectTitle ? { projectTitle: params.projectTitle } : {} })
      });
    } catch (err) {
      if (err?.status !== 404) throw err;
      const title = params.projectTitle || rawObj.project?.title?.trim() || "新建导入短剧项目";
      const remoteStyles = await listRemoteStylesStandalone(params.auth).catch(() => []);
      const desiredStyle = rawObj.project?.stylePreset;
      const wantName = typeof desiredStyle === "string" ? desiredStyle : desiredStyle?.name;
      const matchedRemoteStyle = wantName ? remoteStyles.find((s) => s.name === wantName || s.id === wantName) : void 0;
      const stylePayload = matchedRemoteStyle ?? (typeof desiredStyle === "object" && desiredStyle?.name ? { id: `custom-${randomUUID2()}`, name: desiredStyle.name, prefix: desiredStyle.prefix || "" } : void 0);
      const created = await fetchBridgeJson(params.auth, "/script-video/projects", {
        method: "POST",
        body: JSON.stringify({ title, ...stylePayload ? { stylePreset: stylePayload } : {} })
      });
      targetId = created.id;
    }
  }
  if (validated.assets.length > 0 && validated.episodes.length === 0) {
    const form = new FormData();
    form.append("file", new Blob([rawText], { type: "application/json" }), path12.basename(absPack));
    form.append("conflictPolicy", "skip");
    form.append("overwriteExistingMedia", "false");
    form.append("restoreLinks", "true");
    const summary = await fetchBridgeJson(
      params.auth,
      `/script-video/projects/${encodeURIComponent(targetId)}/import-asset-pack`,
      { method: "POST", body: form }
    );
    return { projectId: targetId, mode: "stage2-asset-pack", summary };
  }
  let effectivePackObj = rawObj;
  if (validated.episodes.some((e) => !e.script?.trim())) {
    const existing = await fetchBridgeJson(
      params.auth,
      `/script-video/projects/${encodeURIComponent(targetId)}`
    ).catch(() => null);
    if (existing?.episodes?.length) {
      const byNum = /* @__PURE__ */ new Map();
      existing.episodes.forEach((ep, idx) => {
        const num = ep.number ?? idx + 1;
        byNum.set(num, { title: ep.title || `第${num}集`, script: (ep.confirmedScript || ep.script || "").trim() });
      });
      effectivePackObj = {
        ...rawObj,
        episodes: validated.episodes.map((ep, idx) => {
          const prev = byNum.get(ep.number ?? idx + 1);
          return { ...ep, title: ep.title || prev?.title, script: ep.script?.trim() || prev?.script || "（分镜导入）" };
        })
      };
    }
  }
  const res = await fetchBridgeJson(
    params.auth,
    `/script-video/projects/${encodeURIComponent(targetId)}/import-pack`,
    {
      method: "POST",
      body: JSON.stringify({
        pack: effectivePackObj,
        conflictPolicy: "update",
        overwriteExistingMedia: false
      })
    }
  );
  return { projectId: targetId, summary: res?.summary ?? res };
}
function inspectStandaloneStudioProgress(workDir) {
  const exists = fs12.existsSync(workDir);
  if (!exists) return { workDir, exists: false };
  const files = fs12.readdirSync(workDir);
  const winDir = path12.join(workDir, "windows");
  const epSrcDir = path12.join(workDir, "episodes_src");
  const sbDir = path12.join(workDir, "storyboard-out");
  const rawAssetsDir = path12.join(workDir, "assets-raw");
  const totalWindows = fs12.existsSync(winDir) ? fs12.readdirSync(winDir).filter((f) => /^win_\d+\.txt$/u.test(f)).length : 0;
  const plannedWindows = files.filter((f) => /^win_\d+_plan\.json$/u.test(f)).length;
  const totalEpSlices = fs12.existsSync(epSrcDir) ? fs12.readdirSync(epSrcDir).filter((f) => /^ep\d+\.txt$/u.test(f)).length : 0;
  const finishedScriptEps = files.filter((f) => /^ep\d+\.md$/u.test(f)).sort();
  const finishedAssetBatches = fs12.existsSync(rawAssetsDir) ? fs12.readdirSync(rawAssetsDir).filter((f) => f.endsWith(".json")).sort() : [];
  const finishedStoryboards = fs12.existsSync(sbDir) ? fs12.readdirSync(sbDir).filter((f) => /^ep\d+.*_分镜导入包\.json$/u.test(f)).sort() : [];
  const packs = files.filter((f) => f.endsWith(".drama-pack.json")).sort();
  return {
    workDir,
    exists: true,
    stage1_script: { totalWindows, plannedWindows, totalEpSlices, finishedEpisodes: finishedScriptEps.length, latestEpisode: finishedScriptEps.at(-1) ?? null },
    stage2_assets: { batchFiles: finishedAssetBatches },
    stage3_storyboard: { finishedEpisodes: finishedStoryboards.length, latestStoryboard: finishedStoryboards.at(-1) ?? null },
    readyPacks: packs
  };
}

// .agents/skills/drama-plus-bridge/scripts/standalone-cli.ts
function parseCliArgs(argv) {
  const positional = [];
  const flags = /* @__PURE__ */ new Map();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const values = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        values.push(argv[i + 1]);
        i++;
      }
      if (values.length === 0) {
        flags.set(key, true);
      } else {
        const prev = flags.get(key);
        flags.set(key, Array.isArray(prev) ? [...prev, ...values] : values);
      }
    } else {
      positional.push(token);
    }
  }
  const str = (k, fallback) => {
    const v = flags.get(k);
    return Array.isArray(v) ? v[0] ?? fallback : fallback;
  };
  const list = (k) => {
    const v = flags.get(k);
    return Array.isArray(v) ? v : [];
  };
  const num = (k) => {
    const v = str(k);
    return v !== void 0 ? Number.parseInt(v, 10) : void 0;
  };
  const numFloat = (k) => {
    const v = str(k);
    return v !== void 0 ? Number.parseFloat(v) : void 0;
  };
  const bool = (k) => flags.get(k) === true || str(k) === "true";
  return { cmd: positional[0] || "help", positional: positional.slice(1), str, list, num, numFloat, bool };
}
function defaultStudioDir(dramaName) {
  const safe = dramaName.trim().replace(/[\\/:*?"<>|]+/gu, "_");
  return path13.resolve(process.cwd(), "data", "agy-studio", safe);
}
async function main() {
  const { cmd, positional, str, list, num, numFloat, bool } = parseCliArgs(process.argv.slice(2));
  const authOpts = () => ({
    serverUrl: str("server"),
    baseUrl: str("base-url"),
    token: str("token"),
    activeGroup: str("group"),
    online: bool("online"),
    cookieFile: str("cookie-file")
  });
  if (cmd === "bind") {
    const serverUrl = str("server") || str("base-url");
    if (!serverUrl) throw new Error("用法：bind --server <站点URL> [--code <一次性绑定码> | --token <个人接入码>] [--group <分组ID>]");
    const bound = await bindBridgeServer({
      serverUrl,
      code: str("code"),
      token: str("token"),
      activeGroup: str("group")
    });
    if (!bool("no-sync")) {
      const auth = await requireActiveBridgeAuth(authOpts());
      const synced = await syncSkillsBundleFromServer({ auth, force: bool("force") });
      console.log(JSON.stringify({ ...bound, sync: synced }, null, 2));
      return;
    }
    console.log(JSON.stringify(bound, null, 2));
    return;
  }
  if (cmd === "sync") {
    if (str("code") && (str("server") || str("base-url"))) {
      await bindBridgeServer({
        serverUrl: str("server") || str("base-url"),
        code: str("code"),
        activeGroup: str("group")
      });
    }
    const auth = await requireActiveBridgeAuth(authOpts());
    const res = await syncSkillsBundleFromServer({ auth, force: bool("force") });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "push-skill") {
    const stage = str("stage");
    const skillId = str("id") || str("skill");
    if (!stage || !skillId) {
      throw new Error('用法：push-skill --stage <novel|assets|storyboard> --id <skillId> [--as-copy --name "<副本名>"]');
    }
    const auth = await requireActiveBridgeAuth(authOpts());
    const res = await pushLocalSkillToServer({
      auth,
      stage,
      skillId,
      asCopy: bool("as-copy"),
      copyName: str("name")
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "novels") {
    const auth = await requireActiveBridgeAuth(authOpts());
    const novels = await listServerNovels(auth);
    console.log(JSON.stringify({ count: novels.length, novels }, null, 2));
    return;
  }
  if (cmd === "pull-novel") {
    const query = str("novel") || positional[0];
    if (!query) throw new Error("用法：pull-novel --novel <书名或文件名>");
    const auth = await requireActiveBridgeAuth(authOpts());
    const res = await pullNovelFromServer({ auth, novelQuery: query });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "push-novel") {
    const fp = str("file") || positional[0];
    if (!fp) throw new Error("用法：push-novel --file <本地小说.txt> [--title <书名>]");
    const auth = await requireActiveBridgeAuth(authOpts());
    const res = await pushNovelToServer({ auth, filePath: fp, title: str("title") });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (cmd === "styles") {
    const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth();
    if (auth) {
      const remote = await listRemoteStylesStandalone(auth);
      const presets = remote.map((p) => ({ id: p.id, value: p.value, name: p.name, promptPreview: p.prefix.slice(0, 90) }));
      console.log(JSON.stringify({ source: auth.baseUrl, count: presets.length, presets }, null, 2));
      return;
    }
    const cached = listAvailableStylePresets().map((p) => ({ id: p.id, value: p.value, name: p.name, promptPreview: p.prefix.slice(0, 90) }));
    console.log(JSON.stringify({ source: "cached-or-builtin", count: cached.length, presets: cached }, null, 2));
    return;
  }
  if (cmd === "projects") {
    const auth = await requireActiveBridgeAuth(authOpts());
    const projects = await listRemoteProjectsStandalone(auth);
    console.log(JSON.stringify({ source: auth.baseUrl, count: projects.length, projects }, null, 2));
    return;
  }
  if (cmd === "status") {
    const drama = str("drama");
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : drama ? defaultStudioDir(drama) : "";
    if (!workDir) throw new Error("请提供 --work-dir <dir> 或 --drama <剧名>");
    console.log(JSON.stringify(inspectStandaloneStudioProgress(workDir), null, 2));
    return;
  }
  if (cmd === "chunk-novel") {
    let novelFile = str("novel");
    const drama = str("drama");
    if (!novelFile || !drama) throw new Error("用法：chunk-novel --novel <小说.txt> --drama <剧名> [--work-dir <dir>] [--chapter-start 1 --chapter-end 28]");
    if (!fs13.existsSync(path13.resolve(novelFile))) {
      const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth();
      if (auth) {
        const pulled = await pullNovelFromServer({ auth, novelQuery: novelFile });
        novelFile = pulled.localPath;
      }
    }
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : defaultStudioDir(drama);
    const text = fs13.readFileSync(path13.resolve(novelFile), "utf8");
    const res = buildPlanningWindows({
      sourceText: text,
      workDir,
      chapterStart: num("chapter-start"),
      chapterEnd: num("chapter-end"),
      maxWindowChars: num("max-window-chars")
    });
    console.log(JSON.stringify({
      workDir,
      selectedChapters: res.selectedChapters,
      totalSelectedChars: res.totalSelectedChars,
      windowCount: res.windows.length,
      windows: res.windows
    }, null, 2));
    return;
  }
  if (cmd === "slice-windows") {
    const drama = str("drama");
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : drama ? defaultStudioDir(drama) : "";
    if (!workDir) throw new Error("用法：slice-windows --work-dir <dir>（或 --drama <剧名>）");
    console.log(JSON.stringify({ workDir, ...slicePlannedWindows(workDir) }, null, 2));
    return;
  }
  if (cmd === "validate-script") {
    const files = [...positional, ...list("files"), ...str("file") ? [str("file")] : []];
    if (!files.length) throw new Error("用法：validate-script <ep001.md> [ep002.md ...] [--fix-word-count]");
    const res = runValidateScriptFiles(files, bool("fix-word-count"));
    console.log(res.message);
    if (!res.passed) process.exit(1);
    return;
  }
  if (cmd === "export-script-bundle") {
    const title = str("title") || str("drama");
    const outputDir = str("output-dir") || (title ? defaultStudioDir(title) : void 0);
    if (!title || !outputDir || !str("input-dir") && !str("input-file")) {
      throw new Error("用法：export-script-bundle (--input-dir <dir> | --input-file <md>) --title <剧名> [--output-dir <dir>] [--fix-word-count]");
    }
    const res = exportStandardScriptBundle({
      inputDir: str("input-dir"),
      inputFile: str("input-file"),
      outputDir,
      title,
      fixWordCount: bool("fix-word-count")
    });
    console.log(`EXPORT SUCCEEDED -> ${path13.resolve(outputDir)}`);
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  const maybeFetchStyles = async () => {
    const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth();
    if (!auth) return void 0;
    return await listRemoteStylesStandalone(auth).catch(() => void 0);
  };
  if (cmd === "pack-stage1") {
    const drama = str("drama");
    const style = str("style");
    if (!drama || !style) throw new Error("用法：pack-stage1 --drama <剧名> --style <画风名或value> [--work-dir <dir>] [--script <剧本.md>]");
    const extraStyles = await maybeFetchStyles();
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : defaultStudioDir(drama);
    console.log(JSON.stringify(buildStandaloneStage1Pack({
      workDir,
      dramaName: drama,
      styleQuery: style,
      scriptPath: str("script"),
      outPackPath: str("out"),
      extraStyles
    }), null, 2));
    return;
  }
  if (cmd === "compile-assets") {
    const drama = str("drama");
    const style = str("style");
    const assetsPath = str("assets");
    if (!drama || !style || !assetsPath) {
      throw new Error("用法：compile-assets --drama <剧名> --style <画风名或value> --assets <assets-raw目录或JSON> [--script <标准剧本.md>] [--work-dir <dir>]");
    }
    const extraStyles = await maybeFetchStyles();
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : defaultStudioDir(drama);
    console.log(JSON.stringify(compileStandardThreeViewAssets({
      workDir,
      dramaName: drama,
      styleQuery: style,
      assetsInputPath: assetsPath,
      scriptPath: str("script"),
      outPackPath: str("out"),
      extraStyles
    }), null, 2));
    return;
  }
  if (cmd === "pack-stage2") {
    const drama = str("drama");
    const assetsPath = str("assets");
    if (!drama || !assetsPath) {
      throw new Error("用法：pack-stage2 --drama <剧名> --assets <资产JSON文件或目录> [--style <画风名或value>] [--script <标准剧本.md>] [--work-dir <dir>]");
    }
    const extraStyles = str("style") ? await maybeFetchStyles() : void 0;
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : defaultStudioDir(drama);
    console.log(JSON.stringify(buildStandaloneStage2Pack({
      workDir,
      dramaName: drama,
      styleQuery: str("style"),
      assetsInputPath: assetsPath,
      scriptPath: str("script"),
      outPackPath: str("out"),
      extraStyles
    }), null, 2));
    return;
  }
  if (cmd === "split-series") {
    const dramaName = str("drama-name") || str("drama");
    const outDir = str("out-dir");
    const volumes = list("volumes");
    if (!dramaName || !outDir || !volumes.length) {
      throw new Error('用法：split-series --drama-name <剧名> --out-dir <分镜目录> --volumes "<卷标:>剧本1.md" [...] [--batch-size 5]');
    }
    splitAndIndexSeries({
      dramaName,
      outDir,
      volumes,
      batchSize: num("batch-size"),
      leadInHook: str("lead-in-hook")
    });
    return;
  }
  if (cmd === "qc-storyboard") {
    const outDir = str("out-dir");
    if (!outDir) throw new Error("用法：qc-storyboard --out-dir <目录> (--ep <N> --draft <draft.txt> | --merge-all | --final-audit)");
    const startEp = num("start-ep") ?? 1;
    const endEp = num("end-ep") ?? 9999;
    const dramaName = str("drama-name") || str("drama") || "短剧";
    if (bool("merge-all")) {
      const outMerged = str("out-merged") || path13.join(path13.resolve(outDir), `${dramaName}_合并分镜导入包.json`);
      mergeAllStoryboardPacks(outDir, outMerged, startEp, endEp);
      return;
    }
    if (bool("final-audit")) {
      finalAuditStoryboards(outDir, startEp, endEp, str("out-merged"));
      return;
    }
    const ep = num("ep");
    const draft = str("draft");
    if (!ep || !draft) throw new Error("单集质检请提供 --ep <N> --draft <draft.txt>");
    const profileRaw = str("profile");
    const profile = profileRaw === "fengzi" ? "fengzi" : "female";
    qcAndBuildStoryboardEpisode({
      profile,
      dramaName,
      outDir,
      ep,
      draftPath: draft,
      axisPath: str("axis"),
      scriptPath: str("script"),
      title: str("title"),
      extraAssets: list("extra-assets"),
      projectAssetsPath: str("project-assets"),
      maxSpeed: numFloat("max-speed"),
      outTxtPath: str("out-txt"),
      outJsonPath: str("out-json")
    });
    return;
  }
  if (cmd === "multi-chat") {
    const outDir = str("out-dir");
    if (!outDir) throw new Error("用法：multi-chat --out-dir <目录> [--drama-name <剧名>] [--status | --tick | --launch v1-01 | --verify-all-models]");
    await runMultiChatOrchestrator({
      outDir,
      dramaName: str("drama-name") || str("drama"),
      skillRoot: str("skill-root"),
      profile: str("profile") === "fengzi" ? "fengzi" : "female",
      model: str("model"),
      tick: bool("tick"),
      autoRecoverIdle: bool("auto-recover-idle"),
      maxConcurrent: num("max-concurrent"),
      delaySec: numFloat("delay"),
      launchKeys: list("launch"),
      force: bool("force"),
      verifyAllModels: bool("verify-all-models")
    });
    return;
  }
  if (cmd === "pack-stage3") {
    const drama = str("drama");
    const merged = str("merged");
    if (!drama || !merged) throw new Error("用法：pack-stage3 --drama <剧名> --merged <merged-pack.json> [--style <画风>] [--work-dir <dir>]");
    const extraStyles = str("style") ? await maybeFetchStyles() : void 0;
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : defaultStudioDir(drama);
    console.log(JSON.stringify(buildStandaloneStage3Pack({
      workDir,
      dramaName: drama,
      mergedStoryboardPath: merged,
      styleQuery: str("style"),
      outPackPath: str("out"),
      extraStyles
    }), null, 2));
    return;
  }
  if (cmd === "pull-project") {
    const proj = str("project");
    if (!proj) throw new Error("用法：pull-project --project <projectId或剧名> [--work-dir <dir>]");
    const auth = await requireActiveBridgeAuth(authOpts());
    const workDir = str("work-dir") ? path13.resolve(str("work-dir")) : defaultStudioDir(proj);
    console.log(JSON.stringify(await pullProjectStandalone({ auth, projectQuery: proj, workDir }), null, 2));
    return;
  }
  if (cmd === "push-pack") {
    const pack = str("pack");
    if (!pack) throw new Error("用法：push-pack --pack <xxx.drama-pack.json> [--project <id或剧名> | --create --title <剧名>]");
    const auth = await requireActiveBridgeAuth(authOpts());
    console.log(JSON.stringify(await pushPackStandalone({
      auth,
      packPath: pack,
      projectId: str("project"),
      createNew: bool("create") || !str("project"),
      projectTitle: str("title")
    }), null, 2));
    return;
  }
  console.log([
    "drama-bridge 零依赖纯 Node 全流程桥接器（支持远程零源码工作区 & 本机直连）：",
    "  bind --server <URL> [--code <绑定码> | --token <接入码>]   绑定站点并自动同步最新规则",
    "  sync [--force]                                             拉取线上最新三阶段 Skill、TUNING.md 与画风预设",
    '  push-skill --stage <novel|assets|storyboard> --id <id> [--as-copy --name "<名>"] 将修改的 Skill 写回线上',
    "  novels | pull-novel --novel <名> | push-novel --file <txt> 查看/拉取/上传小说原文",
    "  styles | projects | status --drama <剧名>                  查看实时画风、项目列表与磁盘断点进度",
    "  chunk-novel --novel <txt或书名> --drama <剧名>             0-Token 小说拆章建窗（本地不存在时自动从线上拉取）",
    "  slice-windows --drama <剧名>                               合并注册表并物理切出单集原文 episodes_src/",
    "  validate-script <ep001.md ...> [--fix-word-count]          阶段 1 纯 Node 9 重硬门禁剧本校验",
    "  export-script-bundle --input-dir <dir> --title <剧名>      阶段 1 导出 MD/TXT/DOCX 与全剧资产总表",
    "  pack-stage1 --drama <剧名> --style <画风>                  产出 01_剧本包.drama-pack.json",
    "  compile-assets --drama <剧名> --style <画风> --assets <dir> 阶段 2 标准 0.618 三视图纯 Node 编译打包",
    "  pack-stage2 --drama <剧名> --assets <json/dir>             阶段 2 通用零塞词原样直通打包",
    "  pull-project --project <id或剧名>                          拉取定稿剧本 + 真实资产白名单",
    "  split-series --drama-name <剧名> --out-dir <dir> --volumes <md> 多卷剧本拆集与跨集衔接锚点表",
    "  qc-storyboard --out-dir <dir> --ep <N> --draft <txt> [--profile female|fengzi] 阶段 3 纯 Node 14/12 重质检",
    "  pack-stage3 --drama <剧名> --merged <merged.json>          产出 03_分镜包.drama-pack.json",
    "  push-pack --pack <json> [--project <id> | --create]        一键直推新建或无损增量导入小李短剧"
  ].join("\n"));
}
main().catch((err) => {
  console.error(`[drama-bridge ERROR] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
