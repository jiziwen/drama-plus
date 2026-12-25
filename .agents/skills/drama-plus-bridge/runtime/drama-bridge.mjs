#!/usr/bin/env node

// .agents/skills/drama-plus-bridge/scripts/standalone-cli.ts
import fs14 from "node:fs";
import path14 from "node:path";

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

// .agents/skills/drama-plus-bridge/scripts/lib/skill-script-delegate.ts
import { spawnSync } from "node:child_process";
import fs2 from "node:fs";
import path2 from "node:path";
import { fileURLToPath } from "node:url";
var __dirname = path2.dirname(fileURLToPath(import.meta.url));
function resolveWorkspaceSkillScript(params) {
  const cwd = params.cwd ?? process.cwd();
  const roots = [
    path2.resolve(cwd, ".agents", "skills", params.stageFolder),
    // Fallback when drama-bridge.mjs is invoked from .agents/skills/drama-plus-bridge/runtime/ or scripts/lib/
    path2.resolve(__dirname, "..", "..", params.stageFolder),
    path2.resolve(__dirname, "..", "..", "..", params.stageFolder)
  ];
  const orderedIds = [...new Set(params.preferredSkillIds.map((s) => s?.trim()).filter((s) => Boolean(s)))];
  for (const base of roots) {
    if (!fs2.existsSync(base)) continue;
    for (const id of orderedIds) {
      const candidate = path2.join(base, id, "scripts", params.scriptName);
      if (fs2.existsSync(candidate)) return candidate;
    }
    for (const ent of fs2.readdirSync(base, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const candidate = path2.join(base, ent.name, "scripts", params.scriptName);
      if (fs2.existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    `本地未找到执行脚本 .agents/skills/${params.stageFolder}/*/scripts/${params.scriptName}；请先运行 node drama-bridge.mjs sync 从网站拉取完整规则与脚本。`
  );
}
function delegateToWorkspaceSkillScript(params) {
  const scriptPath = resolveWorkspaceSkillScript(params);
  const res = spawnSync(process.execPath, [scriptPath, ...params.rawArgs], {
    stdio: "inherit",
    cwd: params.cwd ?? process.cwd()
  });
  if (res.error) throw res.error;
  process.exit(res.status ?? 1);
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-pack-builders.ts
import { createHash as createHash2 } from "node:crypto";
import fs6 from "node:fs";
import path6 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/pack-quality-gates.ts
import fs4 from "node:fs";
import path4 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/pack-spatial-blocking-gate.ts
var MENTION_RE = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'《》<>｜|]+)/gu;
var EXPLICIT_SPATIAL_HEADER_RE = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:空间站位(?:基准)?|空间与站位(?:基准)?|站位基准|空间锚点|空间调度(?:基准)?|轴线与站位)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu;
var SPATIAL_COORDINATE_CUE_RE = /(?:画左|画右|画面左|画面右|画中|左前|右前|左后|右后|左侧|右侧|左方|右方|左肩|右肩|左手|右手|正中|中央|中轴|深处|近端|远端|内侧|外侧|东侧|西侧|南侧|北侧|正北|正南|正东|正西|左后角|右后角|左前角|右前角|门口|门边|门内|门外|门侧|门缝|窗前|窗边|窗下|桌旁|桌前|桌左|桌右|案前|案旁|床前|床畔|床侧|榻边|榻前|刑架|水缸|木箱|柜旁|墙边|墙角|角落|前景|背景|180\s*[°度]|同轴|机位位于)/u;
var RELATIVE_PAIR_CUE_RE = /(?:画左|画右|左侧|右侧|左前|右前|左后|右后|前景|背景|深处|对面|相对|对视|过肩|左后肩|右后肩|身旁|身侧|身前|身后|一左一右|近处)/u;
var PROP_PLACEMENT_CUE_RE = /(?:左手|右手|双手|手持|提着|端着|握着|握稳|攥着|攥紧|举高|举着|抱着|佩戴|腰间|怀中|置于|轻置|放在|放下|摆在|搁在|立于|落在|插在|挂在|地面|地上|青砖|桌上|木桌|案上|箱内|木箱|架上|床头|榻上|墙角|水缸|手边|身旁)/u;
var VAGUE_BLOCKING_CLICHE_RE = /(?:(?:两个人|两人|二人|几个人|几人|众人)站在一起|一个人站在旁边|几个人面对面|(?:人物|主角)站在房间中央|(?:两个人|两人)进行交谈)/u;
var TAIL_INHERIT_STATE_RE = /(?:承接上镜|承接前镜|延续上镜|保持上镜|维持上镜|上镜末态|前镜末态|原位|原姿|原处|原地|保持原|维持原|仍立于|仍站在|仍立在|仍位于|仍处于|仍半跪|仍跪|仍半蹲|仍蹲|仍端坐|仍跌坐|仍坐|仍躺|仍卧|仍趴|仍倚|仍受缚|仍被铁链|仍锁在|仍持|仍提|仍端|仍握|仍攥|仍置|零走动|不移位|无位移)/u;
var AXIS_FLIP_RE = /(?:反打|对侧机位|背面机位|越轴|180\s*[°度]\s*反转)/gu;
var NON_STANDING_POSTURE_RE = /(?:半跪|跪地|跪在|跪于|双膝跪|半蹲|蹲在|蹲于|蹲下|蹲身|跌坐|端坐|坐在|坐于|盘坐|瘫坐|躺在|躺于|卧在|趴在|倒地|伏地|蜷缩)/u;
var RISE_UP_ACTION_RE = /(?:起身|站起|直起身|立起|站回)/u;
var EXPLICIT_UPRIGHT_CLAIM_RE = /(?:站立|站在|立于|立在|相对而立|并肩而立|并肩站立|挺立|伫立)/u;
var EXIT_SCENE_ACTION_RE = /(?:步出|走出|跨出|跑出|逃出|冲出|离开|退下|退去|消失在门外)/u;
function extractHeaderMentions(prompt, labelPattern) {
  const re = new RegExp(`^[ \\t]*(?:[-*+][ \\t]+)?\\*{0,2}[【\\[]?(?:${labelPattern})[】\\]]?\\*{0,2}[ \\t]*[：:][ \\t]*(.+)$`, "mu");
  const line = re.exec(prompt)?.[1]?.trim();
  if (!line || /^(?:无|暂无|空)$/u.test(line)) return [];
  return [...line.matchAll(MENTION_RE)].map((m) => m[1].trim()).filter(Boolean);
}
function hasUnnegatedAxisFlip(text) {
  for (const m of text.matchAll(AXIS_FLIP_RE)) {
    const idx = m.index ?? 0;
    const before = text.slice(Math.max(0, idx - 10), idx);
    if (/(?:不|禁|严禁|勿|无|非|未|零|避免)\s*$/u.test(before)) continue;
    return m[0];
  }
  return null;
}
function containsAssetMention(text, rawAssetName) {
  const target = normGateSceneKey(rawAssetName);
  if (!target) return false;
  for (const m of text.matchAll(MENTION_RE)) {
    const tok = normGateSceneKey(m[1]);
    if (tok === target || tok.startsWith(target)) return true;
  }
  return false;
}
function extractAttributedClausesByCharacter(text, knownCharacters) {
  const byNorm = /* @__PURE__ */ new Map();
  for (const c of knownCharacters) {
    const k = normGateSceneKey(c);
    if (k && !byNorm.has(k)) byNorm.set(k, k);
  }
  const result = /* @__PURE__ */ new Map();
  for (const k of byNorm.keys()) result.set(k, []);
  if (byNorm.size === 0) return result;
  const sortedKeys = [...byNorm.keys()].sort((a, b) => b.length - a.length);
  const matchKnownChar = (rawTok) => {
    const nk = normGateSceneKey(rawTok);
    if (byNorm.has(nk)) return nk;
    return sortedKeys.find((k) => nk.startsWith(k)) ?? null;
  };
  for (const sentence of text.split(/[。！？；;\n]/u)) {
    let activeSubject = null;
    for (const rawClause of sentence.split(/[，,]/u)) {
      const clause = rawClause.trim();
      if (!clause) continue;
      let clauseSubject = null;
      for (const m of clause.matchAll(MENTION_RE)) {
        const matchedKey = matchKnownChar(m[1]);
        if (!matchedKey) continue;
        const idx = m.index ?? 0;
        const before = clause.slice(Math.max(0, idx - 6), idx);
        if (/(?:在|于|朝|向|距|离|对|替|给|帮|被|把|将)\s*$/u.test(before)) continue;
        clauseSubject = matchedKey;
        break;
      }
      const effectiveSubject = clauseSubject ?? activeSubject;
      if (clauseSubject) activeSubject = clauseSubject;
      if (effectiveSubject) {
        result.get(effectiveSubject).push(clause);
      }
    }
  }
  return result;
}
function validateSegmentSpatialBlocking(params) {
  const errors = [];
  const { segLabel, prompt, shots } = params;
  if (params.checkVagueCliche !== false) {
    const vagueHit = VAGUE_BLOCKING_CLICHE_RE.exec(prompt);
    if (vagueHit) {
      errors.push(
        `${segLabel} 出现了空间调度禁用模糊描述「${vagueHit[0]}」（违反《AI视频人物站位与空间调度 Skill》第一章），必须替换为明确的空间坐标、人物间距、身体/头部/视线朝向与姿态`
      );
    }
  }
  if (params.checkSpatialAnchor === false) return errors;
  if (shots.length === 0 && prompt.length < 100) return errors;
  const hasSpatialHeader = EXPLICIT_SPATIAL_HEADER_RE.test(prompt);
  const firstShotIdx = shots.length > 0 ? prompt.indexOf(shots[0].header) : -1;
  const headerAndEarlyShots = firstShotIdx >= 0 ? `${prompt.slice(0, firstShotIdx)}
${shots.slice(0, 2).map((s) => s.body).join("\n")}` : prompt;
  if (!hasSpatialHeader && !SPATIAL_COORDINATE_CUE_RE.test(headerAndEarlyShots)) {
    errors.push(
      `${segLabel} 缺少资产参考站位与空间坐标锚定（未写出「空间站位基准：...」，且开场镜头无画左/画右、场景参照物方位或 180° 机位侧描述），模型生视频会自由乱排站位！请对照场景资产补齐空间站位基准`
    );
  }
  const declaredChars = extractHeaderMentions(prompt, "人物|角色");
  if (declaredChars.length >= 2 && !hasSpatialHeader && !RELATIVE_PAIR_CUE_RE.test(prompt)) {
    errors.push(
      `${segLabel} 同段出场 ${declaredChars.length} 名人物（${declaredChars.slice(0, 3).map((c) => `@${c}`).join("、")}），但未交代多人相对空间站位（如画左/画右、前景/深处或相对场景参照物方位）`
    );
  }
  const declaredProps = extractHeaderMentions(prompt, "道具");
  if (declaredProps.length > 0) {
    const spatialHeaderLine = EXPLICIT_SPATIAL_HEADER_RE.exec(prompt)?.[1] || "";
    const bodyWithoutPropHeader = `${spatialHeaderLine}
${shots.length > 0 ? shots.map((s) => s.body).join("\n") : prompt.replace(/^[ \t]*\*{0,2}[【\[]?道具[】\]]?\*{0,2}[ \t]*[：:].*$/gmu, "")}`;
    for (const prop of declaredProps) {
      if (!containsAssetMention(bodyWithoutPropHeader, prop)) {
        errors.push(`${segLabel} 头部声明了道具「@${prop}」，但空间站位基准与各镜头正文中均未交代「@${prop}」的持握归属或放置坐标`);
      }
    }
    if (!PROP_PLACEMENT_CUE_RE.test(bodyWithoutPropHeader)) {
      errors.push(
        `${segLabel} 声明了道具（${declaredProps.map((p) => `@${p}`).join("、")}），但未写明由谁左/右手持握或置于场景具体何处，极易导致道具随机漂移`
      );
    }
  }
  return errors;
}
function validateTailShotFollowsPrevBlocking(params) {
  const errors = [];
  const { curLabel, curPrompt, curSpan, shots } = params;
  if (shots.length < 2) return errors;
  const prevShot = shots[shots.length - 2];
  const lastShot = shots[shots.length - 1];
  const flipHit = hasUnnegatedAxisFlip(lastShot.body);
  if (flipHit) {
    errors.push(
      `${curLabel} 最后 1 秒全景尾镜严禁切换反打或越轴机位（检测到「${flipHit}」），必须与上一镜保持同一 180° 轴线侧同轴拉/切全景，否则画左画右会瞬间对调`
    );
  }
  if (!TAIL_INHERIT_STATE_RE.test(lastShot.body)) {
    errors.push(
      `${curLabel} 最后 1 秒全景尾镜未显式锁死上一镜末态（缺少「承接上镜末态 / 仍保持原位原姿」等延续锚定），视频模型会在最后 1 秒重新排站位！请写明【承接上镜末态】并逐一固定在场人物与道具在上一镜结束瞬间的原位置与原姿态`
    );
    return errors;
  }
  if (!SPATIAL_COORDINATE_CUE_RE.test(lastShot.body)) {
    errors.push(
      `${curLabel} 最后 1 秒全景尾镜缺少具体空间参照物或画左/画右坐标，请写清人物与道具相对「@${curSpan.endingScene}」固定陈设的方位`
    );
  }
  const prevAttr = extractAttributedClausesByCharacter(prevShot.body, curSpan.characters);
  const lastAttr = extractAttributedClausesByCharacter(lastShot.body, curSpan.characters);
  if (curSpan.characters.length > 0) {
    const priorShotsText = shots.slice(0, -1).map((s) => s.body).join("\n");
    for (const charName of curSpan.characters) {
      const charKey = normGateSceneKey(charName);
      const inPrev = containsAssetMention(prevShot.body, charName);
      const inLast = containsAssetMention(lastShot.body, charName);
      const inAnyPrior = containsAssetMention(priorShotsText, charName);
      if (!inAnyPrior && inLast) {
        errors.push(
          `${curLabel} 最后 1 秒全景尾镜凭空出现了前序镜头未登场的「@${charName}」，尾镜只能定格前序已在场人物`
        );
      } else if (inPrev && !inLast) {
        const charPrevClauses = (prevAttr.get(charKey) ?? []).join("；");
        if (!EXIT_SCENE_ACTION_RE.test(charPrevClauses)) {
          errors.push(
            `${curLabel} 上一镜仍在场的「@${charName}」在最后 1 秒全景尾镜中未交代位置，会导致末秒人物蒸发或站位跳变`
          );
        }
      }
    }
  }
  if (NON_STANDING_POSTURE_RE.test(prevShot.body) && !RISE_UP_ACTION_RE.test(prevShot.body) && !RISE_UP_ACTION_RE.test(lastShot.body)) {
    if (curSpan.characters.length >= 2) {
      for (const charName of curSpan.characters) {
        const charKey = normGateSceneKey(charName);
        const prevClauses = (prevAttr.get(charKey) ?? []).join("；");
        if (!prevClauses || !NON_STANDING_POSTURE_RE.test(prevClauses) || RISE_UP_ACTION_RE.test(prevClauses)) continue;
        const lastClauses = (lastAttr.get(charKey) ?? []).join("；");
        if (lastClauses && EXPLICIT_UPRIGHT_CLAIM_RE.test(lastClauses)) {
          errors.push(
            `${curLabel} 末秒姿态突变穿帮：「@${charName}」在上一镜处于非站立姿态（蹲/跪/坐/卧且未起身），但最后 1 秒尾镜却写成了站立态，会导致末秒人物突然弹起！请保持原姿定格`
          );
        }
      }
    } else if (EXPLICIT_UPRIGHT_CLAIM_RE.test(lastShot.body) || !NON_STANDING_POSTURE_RE.test(lastShot.body)) {
      errors.push(
        `${curLabel} 末秒姿态突变穿帮：上一镜人物处于蹲/跪/坐/卧等非站立姿态且未起身，但最后 1 秒全景尾镜未保留该姿态（或误写为站立/站在），会导致最后一秒人物突然弹起变站位`
      );
    }
  }
  const declaredProps = extractHeaderMentions(curPrompt, "道具");
  for (const prop of declaredProps) {
    let lastPropShotBody = "";
    for (let i = shots.length - 2; i >= 0; i--) {
      if (containsAssetMention(shots[i].body, prop)) {
        lastPropShotBody = shots[i].body;
        break;
      }
    }
    if (!lastPropShotBody) continue;
    const placedDown = /(?:置于|轻置|放在|放下|搁在|摆在)/u.test(lastPropShotBody) && !/(?:提起|拿起|端起|拾起|抓起)/u.test(lastPropShotBody);
    if (placedDown) {
      const propLastClauses = lastShot.body.split(/[，,。；;\n]/u).filter((c) => containsAssetMention(c, prop)).join("；");
      if (/(?:手持|提着|端着|握着|举着|左手持|右手持|左手提|右手提)/u.test(propLastClauses)) {
        errors.push(
          `${curLabel} 末秒道具位置跳变：道具「@${prop}」在前序镜头已放下且未重新拿起，但最后 1 秒尾镜却写成了手持/提着，请改为仍置于原落点`
        );
      }
    }
  }
  if (params.nextPrompt) {
    const nextShots = parseStoryboardShotSlices(params.nextPrompt);
    if (nextShots.length > 0) {
      const nextShot1 = nextShots[0].body;
      const allNonStandingInTail = NON_STANDING_POSTURE_RE.test(lastShot.body) && !EXPLICIT_UPRIGHT_CLAIM_RE.test(lastShot.body);
      if (allNonStandingInTail && EXPLICIT_UPRIGHT_CLAIM_RE.test(nextShot1) && !RISE_UP_ACTION_RE.test(nextShot1)) {
        errors.push(
          `跨段首尾站位穿帮：${curLabel} 最后 1 秒尾镜人物仍处于蹲/跪/坐/卧态，但 ${params.nextLabel || "下一段"} 第 1 镜未写「起身」过渡就直接写成站立态，会导致两段衔接处瞬移`
        );
      }
    }
  }
  return errors;
}

// .agents/skills/drama-plus-bridge/scripts/lib/pack-tail-continuity-gate.ts
var TIME_SKIP_TAIL_RE = /(?:黑屏转场|淡入黑屏|黑屏淡出|渐黑收尾|数日后|三天后|次日清晨|次日一早|几个时辰后|多年后|回忆结束)/u;
var TIME_SKIP_HEAD_RE = /^(?:【[^】]{0,20}】|\s)*(?:数日后|三天后|次日|几个时辰后|翌日|半月后|回忆起)/u;
var TAIL_PANORAMIC_CUE_RE = /正面全景|俯视全景|微俯视全景|高机位全景|同轴全景|同侧全景|全景站位|全景定格|全景收尾|大景站位|中全景定格|站位俯视|垂直俯拍|垂直俯视/u;
var MECHANICAL_TAIL_ANCHOR_RE = /全景站位|全景定格|全景收尾|大景站位|同轴全景定格|承接上镜末态|站位尾帧|尾帧锚点|尾帧定格|供下一段截取/u;
function normGateSceneKey(raw) {
  return String(raw || "").replace(/^@+/u, "").replace(/\*\*/gu, "").trim().normalize("NFKC").replace(/[\s\-－＿·・]+/gu, "_").toLowerCase();
}
function parseStoryboardShotSlices(prompt) {
  const text = String(prompt || "").trim();
  if (!text) return [];
  const shotHeaderRe = /^(?:[-*+]\s*)?\*{0,2}(?:\[镜头\s*\d+\][^\n]*|镜头\s*\d+\s*[（(【\[][^\n]+|\[\d{1,2}:\d{2}(?:\.\d+)?\s*[-–~]\s*\d{1,2}:\d{2}(?:\.\d+)?\][^\n]*|\[\d+(?:\.\d+)?s?\s*[-–~]\s*\d+(?:\.\d+)?s\][^\n]*|Shot\s*\d+\b[^\n]*)/gimu;
  const matches = [...text.matchAll(shotHeaderRe)];
  if (matches.length === 0) return [];
  return matches.map((m, idx) => {
    const startIdx = m.index;
    const endIdx = idx + 1 < matches.length ? matches[idx + 1].index : text.length;
    const header = m[0].trim();
    const body = text.slice(startIdx, endIdx).trim();
    let durationSec = null;
    let endSec = null;
    const pipeFmt = /(\d+(?:\.\d+)?)\s*[–\-~]\s*(\d+(?:\.\d+)?)s?\s*[｜|]\s*(\d+(?:\.\d+)?)s/iu.exec(header);
    if (pipeFmt) {
      endSec = Number.parseFloat(pipeFmt[2]);
      durationSec = Number.parseFloat(pipeFmt[3]);
    } else {
      const rangeSec = /(\d+(?:\.\d+)?)s?\s*[–\-~至到]\s*(\d+(?:\.\d+)?)s/iu.exec(header);
      if (rangeSec) {
        const s = Number.parseFloat(rangeSec[1]);
        const e = Number.parseFloat(rangeSec[2]);
        if (e >= s) {
          endSec = e;
          durationSec = Number((e - s).toFixed(3));
        }
      } else {
        const mmss = /\[(\d{1,2}):(\d{2}(?:\.\d+)?)\s*[-–~]\s*(\d{1,2}):(\d{2}(?:\.\d+)?)\]/u.exec(header);
        if (mmss) {
          const s = Number.parseInt(mmss[1], 10) * 60 + Number.parseFloat(mmss[2]);
          const e = Number.parseInt(mmss[3], 10) * 60 + Number.parseFloat(mmss[4]);
          if (e >= s) {
            endSec = e;
            durationSec = Number((e - s).toFixed(3));
          }
        }
      }
    }
    return { header, body, durationSec, endSec };
  });
}
function looksLikeSceneToken(token, knownScenesNorm) {
  const k = normGateSceneKey(token);
  if (knownScenesNorm.has(k)) return true;
  return /(?:_(?:室内|室外|院内|院外|门外|内景|外景|日|夜|白天|清晨|黄昏|傍晚)|(?:牢房|走廊|院落|小院|卧房|杂物房|大殿|书房|客栈|街道|山林|渡口|广场|厨房|偏殿|密室))$/u.test(token);
}
function extractSegmentSceneSpan(prompt, knownScenesNorm) {
  const text = String(prompt || "").trim();
  const mentionRe = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'《》<>｜|]+)/gu;
  const sceneLine = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:场景锚点|场景|背景)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(text)?.[1];
  let openingScene = "";
  let endingScene = "";
  if (sceneLine) {
    const lineTokens = [...sceneLine.matchAll(mentionRe)].map((m) => m[1].trim()).filter(Boolean);
    if (lineTokens.length === 1) {
      openingScene = lineTokens[0];
      endingScene = lineTokens[0];
    } else if (lineTokens.length >= 2) {
      openingScene = lineTokens[0];
      endingScene = lineTokens[lineTokens.length - 1];
    } else {
      const plainParts = sceneLine.split(/[；;→]|->|切入|切换至|切换到|转入/u).map((s) => s.replace(/[（(][^）)]*[）)]/gu, "").replace(/^@+/u, "").trim()).filter(Boolean);
      if (plainParts.length > 0) {
        openingScene = plainParts[0];
        endingScene = plainParts[plainParts.length - 1];
      }
    }
  }
  const shots = parseStoryboardShotSlices(text);
  if (shots.length > 0) {
    const shotSceneMentions = [];
    shots.forEach((shot, sIdx) => {
      for (const m of shot.body.matchAll(mentionRe)) {
        const tok = m[1].trim();
        if (looksLikeSceneToken(tok, knownScenesNorm)) {
          shotSceneMentions.push({ shotIdx: sIdx, scene: tok });
        }
      }
    });
    if (shotSceneMentions.length > 0) {
      if (!openingScene) openingScene = shotSceneMentions[0].scene;
      for (let i = shotSceneMentions.length - 1; i >= 0; i--) {
        const cand = shotSceneMentions[i];
        const shotBody = shots[cand.shotIdx].body;
        const idx = shotBody.lastIndexOf(`@${cand.scene}`);
        const before = idx >= 0 ? shotBody.slice(Math.max(0, idx - 10), idx) : "";
        if (!/(?:严禁出现|禁止出现|不出现|不含)\s*$/u.test(before)) {
          if (!endingScene || openingScene && normGateSceneKey(cand.scene) !== normGateSceneKey(openingScene) && sceneLine?.includes(cand.scene)) {
            endingScene = cand.scene;
          }
          break;
        }
      }
    }
  }
  if (!openingScene || !endingScene) {
    const allScenes = [...text.matchAll(mentionRe)].map((m) => m[1].trim()).filter((tok) => looksLikeSceneToken(tok, knownScenesNorm));
    if (allScenes.length > 0) {
      if (!openingScene) openingScene = allScenes[0];
      if (!endingScene) endingScene = allScenes[allScenes.length - 1];
    }
  }
  const charLine = /^[ \t]*\*{0,2}[【\[]?(?:人物锚点|人物)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(text)?.[1];
  const characters = charLine ? [...charLine.matchAll(mentionRe)].map((m) => m[1].trim()) : [];
  return { openingScene, endingScene, characters };
}
function lastShotHasSpokenDialogue(shotBody) {
  if (/【台词】[：:]\s*无[。.]?/u.test(shotBody)) return false;
  if (/【台词】[：:]\s*(?!无)\S+/u.test(shotBody)) return true;
  if (/【配音指令】[：:]\s*(?!无)\S+/u.test(shotBody)) return true;
  return false;
}
function validateSameSceneTailRuleBetweenSegments(params) {
  const errors = [];
  const curSpan = extractSegmentSceneSpan(params.curPrompt, params.knownScenesNorm);
  if (!curSpan.endingScene) return errors;
  let nextOpeningScene = "";
  let hasDiscontinuityJump = TIME_SKIP_TAIL_RE.test(params.curPrompt.slice(-300));
  if (params.nextPrompt) {
    const nextSpan = extractSegmentSceneSpan(params.nextPrompt, params.knownScenesNorm);
    nextOpeningScene = nextSpan.openingScene;
    if (TIME_SKIP_HEAD_RE.test(params.nextPrompt.slice(0, 260))) {
      hasDiscontinuityJump = true;
    }
  } else if (params.nextEpisodeOpeningScene) {
    nextOpeningScene = params.nextEpisodeOpeningScene;
  }
  const sameBoundaryScene = Boolean(
    nextOpeningScene && normGateSceneKey(curSpan.endingScene) === normGateSceneKey(nextOpeningScene)
  );
  const requiresTail1s = sameBoundaryScene && !hasDiscontinuityJump;
  const shots = parseStoryboardShotSlices(params.curPrompt);
  if (shots.length === 0) return errors;
  const lastShot = shots[shots.length - 1];
  if (requiresTail1s) {
    if (params.curDuration > 30.005 || lastShot.endSec !== null && lastShot.endSec > 30.005) {
      errors.push(
        `${params.curLabel} 与 ${params.nextLabel || "下一段"} 在同场景「@${curSpan.endingScene}」连戏：段尾 1 秒全景站位镜头必须包含在 ≤ 30 秒总时长内，当前超出 30 秒上限`
      );
    }
    if (/淡入黑屏|黑屏淡出|渐黑/u.test(lastShot.body)) {
      errors.push(
        `${params.curLabel} 结尾场景为「@${curSpan.endingScene}」，${params.nextLabel || "下一段"}开场同为「@${nextOpeningScene}」连戏，最后一镜严禁黑屏淡出`
      );
    }
    if (!TAIL_PANORAMIC_CUE_RE.test(lastShot.body)) {
      errors.push(
        `${params.curLabel} 结尾场景为「@${curSpan.endingScene}」，${params.nextLabel || "下一段"}开场同为「@${nextOpeningScene}」连续有戏：最后一镜必须单拆为约 1 秒（0.8–1.5s）无台词的「正面全景/微俯视全景」站位镜头，供下一段截取尾帧连戏`
      );
      return errors;
    }
    if (lastShot.durationSec !== null && (lastShot.durationSec < 0.75 || lastShot.durationSec > 1.55)) {
      errors.push(
        `${params.curLabel} 同场景连戏「@${curSpan.endingScene}」的最后一个全景站位尾镜时长须为约 1 秒（0.8–1.5s 独立镜头），当前最后一镜为 ${lastShot.durationSec}s（严禁把尾帧站位混进前一个长镜头里）`
      );
    }
    if (lastShotHasSpokenDialogue(lastShot.body)) {
      errors.push(
        `${params.curLabel} 同场景连戏「@${curSpan.endingScene}」的最后 1 秒全景站位尾镜必须保持无声（「【台词】：无。」），防止截取尾帧时人物张嘴半截`
      );
    }
    if (errors.length === 0) {
      errors.push(...validateTailShotFollowsPrevBlocking({
        curLabel: params.curLabel,
        curPrompt: params.curPrompt,
        curSpan,
        shots,
        nextLabel: params.nextLabel,
        nextPrompt: params.nextPrompt
      }));
    }
  } else {
    const isShortTail = lastShot.durationSec !== null && lastShot.durationSec >= 0.75 && lastShot.durationSec <= 1.55;
    const isSilent = !lastShotHasSpokenDialogue(lastShot.body);
    if (shots.length >= 2 && isShortTail && isSilent && MECHANICAL_TAIL_ANCHOR_RE.test(lastShot.body)) {
      const targetDesc = nextOpeningScene ? `下一段开场已切换至「@${nextOpeningScene}」（与本段结尾「@${curSpan.endingScene}」非同场景连戏）` : `后续无同场景「@${curSpan.endingScene}」连戏片段`;
      errors.push(
        `${params.curLabel} ${targetDesc}，不需要最后 1 秒全景站位尾帧！请删除末尾机械硬塞的 ${lastShot.durationSec}s 全景站位/定格尾镜，改为正常剧情动作或情绪卡点收尾`
      );
    }
  }
  return errors;
}

// .agents/skills/drama-plus-bridge/scripts/lib/qa-gates-config.ts
import fs3 from "node:fs";
import path3 from "node:path";
var DEFAULT_STRICT_QA_GATES = {
  antiLaziness: true,
  spatialBlockingAnchor: true,
  forbidVagueBlocking: true,
  tailOneSecondContinuity: true
};
function resolveFolderQaGatesConfig(opts) {
  if (opts?.pushOnly) {
    return {
      antiLaziness: false,
      spatialBlockingAnchor: false,
      forbidVagueBlocking: false,
      tailOneSecondContinuity: false
    };
  }
  const startDirs = [opts?.cwd, opts?.workDir, process.cwd()].filter(Boolean);
  for (const rawDir of startDirs) {
    let cur = path3.resolve(rawDir);
    for (let depth = 0; depth < 5; depth++) {
      const candidate = path3.join(cur, ".agents", "qa-gates.json");
      if (fs3.existsSync(candidate)) {
        try {
          const parsed = JSON.parse(fs3.readFileSync(candidate, "utf8"));
          return {
            antiLaziness: parsed.antiLaziness !== false,
            spatialBlockingAnchor: parsed.spatialBlockingAnchor !== false,
            forbidVagueBlocking: parsed.forbidVagueBlocking !== false,
            tailOneSecondContinuity: parsed.tailOneSecondContinuity !== false
          };
        } catch {
          return { ...DEFAULT_STRICT_QA_GATES };
        }
      }
      const parent = path3.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return { ...DEFAULT_STRICT_QA_GATES };
}

// .agents/skills/drama-plus-bridge/scripts/lib/pack-quality-gates.ts
var LAZY_SUMMARY_RE = /(?:两人(?:寒暄|交谈|商量|聊)了几句|一番(?:交谈|寒暄|解释|打斗|厮杀)后|简单交代了|过程从略|过程略|此处从略|下略|不再赘述|省略\d+字)/u;
function stripCjkPunct(raw) {
  return raw.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/gu, "");
}
function extractDialogueQuotesFromNovel(novelText) {
  const quotes = [];
  for (const m of novelText.matchAll(/[“「]([^”」\r\n]{6,120})[”」]/gu)) {
    const clean = stripCjkPunct(m[1]);
    if (clean.length >= 6) quotes.push(clean);
  }
  return [...new Set(quotes)];
}
function extractScriptDeltaLines(scriptText) {
  const results = [];
  for (const line of scriptText.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("△")) continue;
    const colonIdx = trimmed.search(/[：:]/u);
    if (colonIdx === -1) continue;
    const spoken = trimmed.slice(colonIdx + 1).trim().replace(/^[“"「]|[”"」]$/gu, "");
    const core = stripCjkPunct(spoken);
    if (core.length >= 5) results.push({ raw: trimmed, core });
  }
  return results;
}
function containsCorePhrase(haystackClean, core) {
  if (haystackClean.includes(core)) return true;
  if (core.length >= 8) {
    const head = core.slice(0, 6);
    const tail = core.slice(-6);
    return haystackClean.includes(head) || haystackClean.includes(tail);
  }
  return false;
}
function validateStage1AntiLaziness(episodes, opts) {
  const gates = opts?.gates ?? resolveFolderQaGatesConfig({ workDir: opts?.workDir });
  if (!gates.antiLaziness) return { errors: [], stats: { checkedNovelSlices: 0, minRetentionPct: 100 } };
  const errors = [];
  let checkedNovelSlices = 0;
  let minRetentionPct = 100;
  for (const ep of episodes) {
    const label = `第 ${ep.number} 集（${ep.title}）`;
    const text = (ep.script || "").trim();
    const lazyHit = LAZY_SUMMARY_RE.exec(text);
    if (lazyHit) {
      errors.push(`${label} 出现偷懒概括套话「${lazyHit[0]}」，必须展开为具体可视动作与对白`);
    }
    const sceneSplits = text.split(/^\*{0,2}场次\*{0,2}[：:]/gmu).slice(1);
    if (sceneSplits.length > 0) {
      sceneSplits.forEach((block, idx) => {
        const lines = block.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
        const bodyLines = lines.filter(
          (l) => !/^(?:\*{0,2}(?:标题|场景|天气\/环境|人物|道具|生物|群众|音色|【台词字数】)\*{0,2}[：:]|【下一[段集]分镜承接】|={4,})/u.test(l)
        );
        const bodyChars = bodyLines.join("").length;
        if (bodyChars < 55) {
          errors.push(`${label} 第 ${idx + 1} 场正文描写过短（仅 ${bodyChars} 字），禁止空壳场次或一句话带过`);
        }
      });
    }
    if (opts?.workDir) {
      const candidates = [
        path4.join(opts.workDir, "episodes_src", `ep${String(ep.number).padStart(4, "0")}.txt`),
        path4.join(opts.workDir, "episodes_src", `ep${String(ep.number).padStart(3, "0")}.txt`)
      ];
      const srcFile = candidates.find((fp) => fs4.existsSync(fp));
      if (srcFile) {
        const rawSrc = fs4.readFileSync(srcFile, "utf8");
        const cleanSrc = rawSrc.replace(/^L\d+:\s?/gmu, "").trim();
        if (cleanSrc.length >= 300) {
          checkedNovelSlices++;
          const ratio = text.length / cleanSrc.length;
          if (ratio < 0.5) {
            errors.push(
              `${label} 疑似大幅删减压缩原著：原著切片 ${cleanSrc.length} 字，剧本仅 ${text.length} 字（保真比 ${(ratio * 100).toFixed(0)}% < 50% 下限）`
            );
          }
          const quotes = extractDialogueQuotesFromNovel(cleanSrc);
          if (quotes.length >= 3) {
            const cleanScript = stripCjkPunct(text);
            const missed = quotes.filter((q) => !containsCorePhrase(cleanScript, q));
            const keptPct = Math.round((quotes.length - missed.length) / quotes.length * 100);
            if (keptPct < minRetentionPct) minRetentionPct = keptPct;
            if (keptPct < 65) {
              errors.push(
                `${label} 原著对白丢失过多：原著 ${quotes.length} 句对白仅保留 ${quotes.length - missed.length} 句（${keptPct}% < 65%），漏掉原句示例：「${missed[0].slice(0, 22)}…」`
              );
            }
          }
        }
      }
    }
  }
  return { errors, stats: { checkedNovelSlices, minRetentionPct } };
}
function extractDeclaredScriptAssetNames(scriptText) {
  const found = /* @__PURE__ */ new Map();
  const headerMap = [
    { re: /^\*{0,2}人物\*{0,2}[：:]\s*(.+)$/gmu, kind: "character" },
    { re: /^\*{0,2}场景\*{0,2}[：:]\s*(.+)$/gmu, kind: "scene" },
    { re: /^\*{0,2}道具\*{0,2}[：:]\s*(.+)$/gmu, kind: "prop" },
    { re: /^\*{0,2}生物\*{0,2}[：:]\s*(.+)$/gmu, kind: "creature" },
    { re: /^\*{0,2}群众\*{0,2}[：:]\s*(.+)$/gmu, kind: "character" }
  ];
  for (const { re, kind } of headerMap) {
    for (const m of scriptText.matchAll(re)) {
      const tokens = m[1].split(/[、，,；;→/]|->/u).map((s) => s.replace(/^@+/u, "").replace(/[（(][^）)]*[）)]/gu, "").replace(/\*\*/gu, "").trim()).filter((s) => s && s !== "无" && s !== "暂无" && s !== "空" && !/^同上/u.test(s));
      for (const name of tokens) {
        const key = `${kind}:${normGateSceneKey(name)}`;
        if (!found.has(key)) found.set(key, { kind, name });
      }
    }
  }
  return [...found.values()];
}
function validateStage2AntiLaziness(assets, opts) {
  const gates = opts?.gates ?? resolveFolderQaGatesConfig();
  if (!gates.antiLaziness) return { errors: [], declaredCount: 0 };
  const errors = [];
  for (const asset of assets) {
    if (asset.kind === "audio" || asset.imageFile) continue;
    const name = asset.name.trim();
    const prompt = (asset.imagePrompt || "").trim();
    const minLen = asset.kind === "character" ? 60 : asset.kind === "scene" ? 55 : 32;
    if (prompt.length < minLen) {
      errors.push(
        `资产「${name}」（${asset.kind}）生图提示词过于简略（仅 ${prompt.length} 字 < ${minLen} 字下限），严禁偷懒只写标签，须补齐外观材质/空间陈设/光影细节`
      );
      continue;
    }
    const lazyHit = LAZY_SUMMARY_RE.exec(prompt);
    if (lazyHit) {
      errors.push(`资产「${name}」含偷懒省略词「${lazyHit[0]}」`);
    }
  }
  let declaredCount = 0;
  if (opts?.scriptText?.trim()) {
    const declared = extractDeclaredScriptAssetNames(opts.scriptText);
    declaredCount = declared.length;
    if (declared.length > 0) {
      const existingNorm = new Set(assets.map((a) => normGateSceneKey(a.name)));
      const missing = declared.filter((d) => !existingNorm.has(normGateSceneKey(d.name)));
      if (missing.length > 0) {
        const sample = missing.slice(0, 8).map((m) => `${m.name}(${m.kind})`).join("、");
        errors.push(
          `剧本场头声明的出场资产有 ${missing.length} 项被漏提：${sample}${missing.length > 8 ? " 等" : ""}（严禁偷懒删减出场资产）`
        );
      }
    }
  }
  return { errors, declaredCount };
}
function validateStage3AntiLazinessAndTailContinuity(episodes, opts) {
  const gates = opts?.gates ?? resolveFolderQaGatesConfig();
  const errors = [];
  const knownScenesNorm = new Set((opts?.sceneAssetNames ?? []).map(normGateSceneKey));
  for (const ep of episodes) {
    for (const seg of ep.segments) {
      const line = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:场景|背景)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(seg.prompt || "")?.[1];
      if (line) {
        for (const m of line.matchAll(/@([^\s@，,。！？、；;：:（）()【】[\]「」]+)/gu)) {
          knownScenesNorm.add(normGateSceneKey(m[1]));
        }
      }
    }
  }
  let totalShots = 0;
  let checkedDialogueLines = 0;
  const sortedEps = [...episodes].sort((a, b) => a.number - b.number);
  sortedEps.forEach((ep, epIdx) => {
    const epLabel = `第 ${ep.number} 集`;
    const nextEp = epIdx + 1 < sortedEps.length && sortedEps[epIdx + 1].number === ep.number + 1 ? sortedEps[epIdx + 1] : void 0;
    const nextEpFirstPrompt = nextEp?.segments?.[0]?.prompt;
    ep.segments.forEach((seg, idx) => {
      const segLabel = `${epLabel}第 ${idx + 1} 段（${seg.title}）`;
      const prompt = (seg.prompt || "").trim();
      const dur = Number(seg.duration) || 15;
      const minPromptChars = Math.max(120, Math.round(dur * 14));
      if (gates.antiLaziness && prompt.length < minPromptChars) {
        errors.push(
          `${segLabel} 时长 ${dur}s 但分镜正文仅 ${prompt.length} 字（低于防偷懒下限 ${minPromptChars} 字），必须写清景别运镜、人物具体动作微表情与光影音效`
        );
      }
      const lazyHit = gates.antiLaziness ? LAZY_SUMMARY_RE.exec(prompt) : null;
      if (lazyHit) {
        errors.push(`${segLabel} 含偷懒省略词「${lazyHit[0]}」`);
      }
      const shots = parseStoryboardShotSlices(prompt);
      totalShots += shots.length;
      if (gates.antiLaziness && dur >= 8 && shots.length > 0) {
        const minShots = Math.max(2, Math.floor(dur / 6.5));
        if (shots.length < minShots) {
          errors.push(
            `${segLabel} 时长 ${dur}s 仅拆了 ${shots.length} 个镜头（防偷懒要求至少 ${minShots} 镜，平均单镜不超过 6.5s），禁止用超长水镜头敷衍`
          );
        }
      }
      if (opts?.enforceTailGate !== false) {
        if (gates.spatialBlockingAnchor || gates.forbidVagueBlocking) {
          errors.push(...validateSegmentSpatialBlocking({
            segLabel,
            prompt,
            shots,
            checkSpatialAnchor: gates.spatialBlockingAnchor,
            checkVagueCliche: gates.forbidVagueBlocking
          }));
        }
        if (gates.tailOneSecondContinuity) {
          const nextSeg = idx + 1 < ep.segments.length ? ep.segments[idx + 1] : void 0;
          const tailErrors = validateSameSceneTailRuleBetweenSegments({
            curLabel: segLabel,
            curDuration: dur,
            curPrompt: prompt,
            nextLabel: nextSeg ? `${epLabel}第 ${idx + 2} 段` : nextEp ? `第 ${nextEp.number} 集第 1 段` : void 0,
            nextPrompt: nextSeg ? nextSeg.prompt : nextEpFirstPrompt,
            knownScenesNorm
          });
          errors.push(...tailErrors);
        }
      }
    });
    const epScript = (ep.script || "").trim() || opts?.scriptByEpisode?.get(ep.number) || "";
    if (gates.antiLaziness && epScript) {
      const deltaLines = extractScriptDeltaLines(epScript);
      if (deltaLines.length > 0) {
        checkedDialogueLines += deltaLines.length;
        const allSegClean = stripCjkPunct(ep.segments.map((s) => s.prompt || "").join("\n"));
        const missed = deltaLines.filter((d) => !containsCorePhrase(allSegClean, d.core));
        const keptRatio = (deltaLines.length - missed.length) / deltaLines.length;
        const requiredRatio = deltaLines.length <= 5 ? 1 : 0.85;
        if (keptRatio + 1e-9 < requiredRatio) {
          errors.push(
            `${epLabel} 分镜偷删了剧本台词/OS：剧本共 ${deltaLines.length} 句 △ 台词/OS，分镜漏掉了 ${missed.length} 句（如：${missed.slice(0, 2).map((m) => m.raw.slice(0, 32)).join("；")}）`
          );
        }
      }
    }
  });
  return { errors, totalShots, checkedDialogueLines };
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-style-and-schema.ts
import { createHash } from "node:crypto";
import fs5 from "node:fs";
import os from "node:os";
import path5 from "node:path";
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
    path5.join(cwd, ".drama-bridge-cache.json"),
    path5.join(os.homedir(), ".config", "drama-plus-bridge", "style-cache.json")
  ];
  for (const fp of candidates) {
    if (!fs5.existsSync(fp)) continue;
    try {
      const parsed = JSON.parse(fs5.readFileSync(fp, "utf8"));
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
  const localPath = path5.join(cwd, ".drama-bridge-cache.json");
  try {
    let existing = {};
    if (fs5.existsSync(localPath)) {
      existing = JSON.parse(fs5.readFileSync(localPath, "utf8"));
    }
    fs5.writeFileSync(localPath, JSON.stringify({ ...existing, updatedAt: (/* @__PURE__ */ new Date()).toISOString(), stylePresets: presets }, null, 2), "utf8");
  } catch {
  }
  try {
    const globalDir = path5.join(os.homedir(), ".config", "drama-plus-bridge");
    fs5.mkdirSync(globalDir, { recursive: true });
    fs5.writeFileSync(path5.join(globalDir, "style-cache.json"), JSON.stringify({ updatedAt: (/* @__PURE__ */ new Date()).toISOString(), stylePresets: presets }, null, 2), "utf8");
  } catch {
  }
}
function listAvailableStylePresets(extra) {
  const merged = [];
  const byKey = /* @__PURE__ */ new Map();
  for (const item of [...extra ?? [], ...readCachedStylePresets(), ...BUILTIN_STYLE_SEEDS]) {
    if (!item.name?.trim() || item.id === "empty") continue;
    const key = normalizePackKey(item.name);
    const existing = byKey.get(key);
    if (existing) {
      if (item.value && (!existing.value || existing.value === existing.id)) {
        existing.value = item.value;
      }
      continue;
    }
    const copy = { ...item };
    byKey.set(key, copy);
    merged.push(copy);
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
function validateStandaloneStage1Gate(episodes, opts) {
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
  if (!errors.length) {
    errors.push(...validateStage1AntiLaziness(episodes, opts).errors);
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
  if (!errors.length) {
    errors.push(...validateStage2AntiLaziness(assets, { scriptText: opts?.scriptText }).errors);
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
  if (!errors.length) {
    errors.push(...validateStage3AntiLazinessAndTailContinuity(episodes, {
      sceneAssetNames: opts?.sceneAssetNames ?? void 0,
      scriptByEpisode: opts?.scriptByEpisode
    }).errors);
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
  if (hasSegments) {
    const sceneAssetNames = pack.assets.filter((a) => a.kind === "scene").map((a) => a.name);
    validateStandaloneStage3Gate(pack.episodes, { styleProfile, sceneAssetNames });
  }
}
function buildStandaloneStage1Pack(params) {
  const style = resolveStandaloneStylePreset(params.styleQuery, params.extraStyles);
  fs6.mkdirSync(params.workDir, { recursive: true });
  const mergedScriptPath = params.scriptPath ? path6.resolve(params.scriptPath) : path6.join(params.workDir, `${params.dramaName}_标准剧本.md`);
  if (!params.scriptPath) {
    const epFiles = fs6.readdirSync(params.workDir).filter((f) => /^ep\d{3,4}\.md$/u.test(f)).sort((a, b) => a.localeCompare(b));
    if (!epFiles.length) throw new Error(`目录 ${params.workDir} 下未找到任何 epNNN.md 分集剧本文件`);
    const merged = epFiles.map((f) => fs6.readFileSync(path6.join(params.workDir, f), "utf8").trim()).filter(Boolean).join("\n\n") + "\n";
    fs6.writeFileSync(mergedScriptPath, merged, "utf8");
  }
  const episodes = parseStandardScriptEpisodes(fs6.readFileSync(mergedScriptPath, "utf8"));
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
  validateStandaloneStage1Gate(validated.episodes, { workDir: params.workDir });
  const packPath = params.outPackPath ? path6.resolve(params.outPackPath) : path6.join(params.workDir, `${params.dramaName}_01_剧本包.drama-pack.json`);
  fs6.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, mergedScriptPath, episodeCount: episodes.length, styleName: style.name };
}
var memberHash = (a) => createHash2("sha256").update(`${a.kind}:${normalizePackKey(a.assetIdentity || a.name)}`).digest("hex");
function loadRawAssetSpecs(absInput) {
  const rawItems = [];
  const loadJsonFile = (fp) => {
    const parsed = JSON.parse(fs6.readFileSync(fp, "utf8"));
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.assets) ? parsed.assets : [];
    for (const item of arr) if (item && typeof item === "object") rawItems.push(item);
  };
  if (fs6.statSync(absInput).isDirectory()) {
    for (const f of fs6.readdirSync(absInput).filter((n) => n.endsWith(".json")).sort()) {
      loadJsonFile(path6.join(absInput, f));
    }
  } else {
    loadJsonFile(absInput);
  }
  if (!rawItems.length) throw new Error(`未在 ${absInput} 中读取到任何有效资产项`);
  return rawItems;
}
function buildStandaloneStage2Pack(params) {
  const style = params.styleQuery?.trim() ? resolveStandaloneStylePreset(params.styleQuery, params.extraStyles) : void 0;
  const rawItems = loadRawAssetSpecs(path6.resolve(params.assetsInputPath));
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
  const candidateScript = params.scriptPath ? path6.resolve(params.scriptPath) : path6.join(params.workDir, `${params.dramaName}_标准剧本.md`);
  let scopedScriptText;
  if (fs6.existsSync(candidateScript)) {
    const rawScriptFile = fs6.readFileSync(candidateScript, "utf8");
    const parsedEps = parseStandardScriptEpisodes(rawScriptFile);
    const coveredNums = new Set(assets.flatMap((a) => a.episodeNumbers ?? []));
    scopedScriptText = coveredNums.size > 0 ? parsedEps.filter((ep) => coveredNums.has(ep.number)).map((ep) => ep.script).join("\n\n") : rawScriptFile;
    for (const ep of parsedEps) {
      const epAssets = assets.filter((a) => a.episodeNumbers?.includes(ep.number));
      if (epAssets.length > 0) {
        ready.push({ number: ep.number, digest: episodeAssetSourceDigest(ep.script.trim()), members: epAssets.map(memberHash) });
      }
    }
  }
  fs6.mkdirSync(params.workDir, { recursive: true });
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
  validateStandaloneStage2Gate(validated.assets, {
    styleProfile: style ? deriveStoryboardStyleProfile(style) : null,
    scriptText: scopedScriptText
  });
  const packPath = params.outPackPath ? path6.resolve(params.outPackPath) : path6.join(params.workDir, `${params.dramaName}_02_资产包.drama-pack.json`);
  fs6.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, assetCount: assets.length, readyEpisodes: ready.length, styleName: style?.name ?? "Skill 原生直通" };
}
function buildStandaloneStage3Pack(params) {
  const absMerged = path6.resolve(params.mergedStoryboardPath);
  const rawList = [];
  if (fs6.statSync(absMerged).isDirectory()) {
    for (const f of fs6.readdirSync(absMerged).filter((n) => n.endsWith(".json")).sort()) {
      const obj = JSON.parse(fs6.readFileSync(path6.join(absMerged, f), "utf8"));
      if (Array.isArray(obj.episodes)) rawList.push(...obj.episodes);
      else rawList.push(obj);
    }
  } else {
    const raw = JSON.parse(fs6.readFileSync(absMerged, "utf8"));
    if (!Array.isArray(raw.episodes) || !raw.episodes.length) {
      throw new Error(`合并分镜文件 ${absMerged} 中未包含任何 episodes`);
    }
    rawList.push(...raw.episodes);
  }
  const scriptByNum = /* @__PURE__ */ new Map();
  for (const cand of [path6.join(params.workDir, "episodes-input.md"), path6.join(params.workDir, `${params.dramaName}_标准剧本.md`)]) {
    if (!fs6.existsSync(cand)) continue;
    for (const ep of parseStandardScriptEpisodes(fs6.readFileSync(cand, "utf8"))) {
      if (!scriptByNum.has(ep.number)) scriptByNum.set(ep.number, { title: ep.title, script: ep.script.trim() });
    }
  }
  let whitelistNames = null;
  let sceneAssetNames = null;
  let savedWhitelistStyle = null;
  const wlFile = path6.join(params.workDir, "storyboard-out", "_pipeline", "project_assets_whitelist.json");
  if (fs6.existsSync(wlFile)) {
    try {
      const wlRaw = JSON.parse(fs6.readFileSync(wlFile, "utf8"));
      whitelistNames = (wlRaw.assets ?? []).map((a) => String(a.name || "").trim()).filter(Boolean);
      sceneAssetNames = (wlRaw.assets ?? []).filter((a) => a.kind === "scene" && a.name).map((a) => String(a.name));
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
  fs6.mkdirSync(params.workDir, { recursive: true });
  const validated = assertValidDramaPackSchema({
    schema: "drama-pack-v1",
    project: {
      title: params.dramaName,
      ...style ? { stylePreset: { id: style.id, name: style.name, prefix: style.prefix } } : {}
    },
    assets: [],
    episodes
  });
  const scriptOnlyMap = /* @__PURE__ */ new Map();
  for (const [k, v] of scriptByNum.entries()) scriptOnlyMap.set(k, v.script);
  validateStandaloneStage3Gate(validated.episodes, {
    whitelistNames,
    sceneAssetNames,
    scriptByEpisode: scriptOnlyMap,
    styleProfile: activeStyleProfile
  });
  const packPath = params.outPackPath ? path6.resolve(params.outPackPath) : path6.join(params.workDir, `${params.dramaName}_03_分镜包.drama-pack.json`);
  fs6.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, episodeCount: episodes.length, segmentCount };
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-project-ops.ts
import { randomUUID as randomUUID4 } from "node:crypto";
import fs13 from "node:fs";
import path13 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/asset-spatial-brief.ts
import fs7 from "node:fs";
import path7 from "node:path";
function extractAssetSpatialReferenceSummary(kind, rawPrompt) {
  let text = String(rawPrompt || "").trim();
  if (!text) return "";
  text = text.replace(/^\[0\.[^\]]*\][^\n]*\r?\n?/u, "");
  text = text.replace(/^【正向提示词】\s*/u, "").replace(/^(?:16:9|1:1|9:16|4:3|3:2)[^，,。；\n]{0,36}?(?:三宫格|三视图|单体|群像)?设定图[，,。；\s]*/u, "").replace(/\s+/gu, " ").trim();
  const maxChars = kind === "scene" ? 240 : kind === "prop" || kind === "creature" ? 160 : 120;
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}
function renderStyleAndAssetsSection(params) {
  const { heading, styleProfile, items, tipLine, maxSpatialEntries } = params;
  const sceneItems = items.filter((i) => i.kind === "scene" && i.spatialRef);
  const propItems = items.filter((i) => (i.kind === "prop" || i.kind === "creature") && i.spatialRef);
  const cap = maxSpatialEntries ?? Number.POSITIVE_INFINITY;
  const lines = [
    `# ${heading}`,
    ...tipLine ? [`> ${tipLine}`, ""] : [],
    `- **视觉类型**：${styleProfile.name}（\`${styleProfile.mode}\`）`,
    `- **常规段必用画质头**：\`${styleProfile.qualityHeader}\``,
    `- **战斗/战损段画质头**：\`${styleProfile.combatQualityHeader}\``,
    `- **特效与打斗铁律**：${styleProfile.vfxDirective}`,
    ...styleProfile.forbiddenTerms.length ? [`- **反串风禁用词**：${styleProfile.forbiddenTerms.join(" / ")}`] : [],
    "",
    `## 真实资产白名单（共 ${items.length} 项，分镜内所有 @资产名 必须 100% 命中下表）`,
    ...items.map((i) => `- \`@${i.name}\` (${i.kind}${i.hasImage ? " · 已生图" : " · 待生图"})`)
  ];
  if (sceneItems.length > 0 || propItems.length > 0) {
    const shownScenes = sceneItems.slice(0, cap);
    const remainingCap = Math.max(0, cap - shownScenes.length);
    const shownProps = propItems.slice(0, remainingCap);
    lines.push(
      "",
      "## 场景与关键道具空间参考基准（排分镜立「空间站位基准」必对齐，严禁编造相反陈设方位）",
      ...shownScenes.map((s) => `- **场景 \`@${s.name}\`**：${s.spatialRef}`),
      ...shownProps.map((p) => `- **${p.kind === "creature" ? "生物" : "道具"} \`@${p.name}\`**：${p.spatialRef}`)
    );
    const omitted = sceneItems.length - shownScenes.length + (propItems.length - shownProps.length);
    if (omitted > 0) {
      lines.push(`- *（其余 ${omitted} 项跨集资产已按单集拆分至 \`ep_briefs/epNNN_brief.md\`，写哪集只读哪集以节省 Token）*`);
    }
  }
  return `${lines.join("\n")}
`;
}
function formatProjectAssetsBriefMarkdown(params) {
  const isLargeProject = params.items.length > 36 && params.hasPerEpisodeBriefs;
  return renderStyleAndAssetsSection({
    heading: `《${params.projectTitle}》项目锁定画风与真实资产白名单`,
    styleProfile: params.styleProfile,
    items: params.items,
    tipLine: params.hasPerEpisodeBriefs ? "【省 Token 懒加载提示】生第 N 集分镜或派只读子 Agent 检查第 N 集时，请直接只读单集精简包 `storyboard-out/_pipeline/ep_briefs/epNNN_brief.md` + `scripts-live/epNNN.md`，无需加载全剧几十集剧本与未出场资产！" : void 0,
    maxSpatialEntries: isLargeProject ? 36 : void 0
  });
}
function writePerEpisodeAssetBriefs(params) {
  const epBriefDir = path7.join(params.pipelineDir, "ep_briefs");
  fs7.mkdirSync(epBriefDir, { recursive: true });
  const written = [];
  params.episodes.forEach((ep, idx) => {
    const epNum = ep.number ?? idx + 1;
    const script = ep.script?.trim() || ep.confirmedScript?.trim() || "";
    if (!script) return;
    const matched = params.items.filter((item) => {
      if (item.sourceEpisodes?.includes(epNum)) return true;
      if (script.includes(item.name)) return true;
      const baseName = item.name.split("_")[0]?.replace(/（群众）|\(群众\)/gu, "").trim();
      return Boolean(baseName && baseName.length >= 2 && script.includes(baseName));
    });
    const scopedItems = matched.length > 0 ? matched : params.items;
    const pad = String(epNum).padStart(3, "0");
    const outFile = path7.join(epBriefDir, `ep${pad}_brief.md`);
    fs7.writeFileSync(
      outFile,
      renderStyleAndAssetsSection({
        heading: `《${params.projectTitle}》第 ${epNum} 集专属出场资产与空间参考简报（仅含本集关联 ${scopedItems.length}/${params.items.length} 项）`,
        styleProfile: params.styleProfile,
        items: scopedItems
      }),
      "utf8"
    );
    written.push(outFile);
  });
  return written;
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-live-patch.ts
import { randomUUID } from "node:crypto";
import fs10 from "node:fs";
import path10 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/storyboard-dialogue-lock.ts
import fs8 from "node:fs";
import path8 from "node:path";
var MENTION_RE2 = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'《》<>｜|]+)/gu;
var SILENT_VALUE_RE = /^(?:无|无台词|无对白|无旁白|静音|空|none|n\/a)[。.！!；;\s]*$/iu;
function normalizeSpokenVerbatim(raw) {
  return raw.trim().replace(/^[「『“"']+|[」』”"']+$/gu, "").normalize("NFKC").replace(/\s+/gu, " ").trim();
}
function normalizeSpeakerKey(raw) {
  const clean = raw.replace(/^@+/u, "").replace(/[（(][^）)]*[）)]/gu, "").replace(/\*\*/gu, "").trim();
  return normGateSceneKey(clean);
}
function extractOrderedDialoguesFromSegment(prompt, segmentIndex = 0) {
  const entries = [];
  const lines = String(prompt || "").split(/\r?\n/u);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const tagMatch = /^(?:[-*+]\s*)?\*{0,2}[【\[](台词|对白|旁白|独白|内心独白|角色台词|配音台词)[】\]]\*{0,2}\s*[：:]\s*(.+)$/u.exec(line);
    if (tagMatch) {
      const tagKind = tagMatch[1];
      const rest = tagMatch[2].trim();
      if (SILENT_VALUE_RE.test(rest)) continue;
      const isTagOs = /旁白|独白/u.test(tagKind) || /[(（\[【][^）)\]】]*(?:OS|内心独白|独白|旁白|画外音)[^）)\]】]*[)）】\]]/iu.test(rest);
      const speakerMention = /@([^\s@，,。！？、；;：:（）()【】[\]「」『』“”"'｜|]+)/u.exec(rest)?.[1] || "";
      const quoted = [...rest.matchAll(/「([^」]+)」|『([^』]+)』|“([^”]+)”|"([^"]+)"/gu)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim()).filter(Boolean);
      if (quoted.length > 0) {
        for (const q of quoted) {
          const spokenNorm = normalizeSpokenVerbatim(q);
          if (!spokenNorm || SILENT_VALUE_RE.test(spokenNorm)) continue;
          entries.push({
            segmentIndex,
            speakerNorm: normalizeSpeakerKey(speakerMention),
            isOsOrVo: isTagOs,
            spokenNorm,
            rawPreview: q.slice(0, 60)
          });
        }
      } else {
        const parts = rest.split(/[｜|]/u).map((s) => s.trim()).filter(Boolean);
        const candidate = parts.find(
          (p) => !/^\d+(?:\.\d+)?\s*[-–~]\s*\d+/u.test(p) && !/^@/u.test(p) && !SILENT_VALUE_RE.test(p)
        ) ?? rest;
        const spokenNorm = normalizeSpokenVerbatim(candidate);
        if (spokenNorm && !SILENT_VALUE_RE.test(spokenNorm)) {
          entries.push({
            segmentIndex,
            speakerNorm: normalizeSpeakerKey(speakerMention),
            isOsOrVo: isTagOs,
            spokenNorm,
            rawPreview: candidate.slice(0, 60)
          });
        }
      }
      continue;
    }
    const deltaMatch = /^△\s*([^：:\n]+?)\s*[：:]\s*(.+)$/u.exec(line);
    if (deltaMatch) {
      const head = deltaMatch[1].trim();
      const speechRaw = deltaMatch[2].trim();
      if (SILENT_VALUE_RE.test(speechRaw)) continue;
      const isOsOrVo = /[(（][^）)]*(?:OS|独白|旁白|画外音)[^）)]*[)）]/iu.test(head);
      const spokenNorm = normalizeSpokenVerbatim(speechRaw);
      if (!spokenNorm) continue;
      entries.push({
        segmentIndex,
        speakerNorm: normalizeSpeakerKey(head),
        isOsOrVo,
        spokenNorm,
        rawPreview: speechRaw.slice(0, 60)
      });
    }
  }
  return entries;
}
function assertZeroDialogueMutationBetweenPrompts(beforePrompt, afterPrompt, label = "分镜片段") {
  const beforeList = extractOrderedDialoguesFromSegment(beforePrompt, 1);
  const afterList = extractOrderedDialoguesFromSegment(afterPrompt, 1);
  if (beforeList.length !== afterList.length) {
    throw new Error(
      `[剧情/台词保护锁拦截] ${label} 台词/OS 句数发生变化（修前 ${beforeList.length} 句 vs 修后 ${afterList.length} 句）！反穿帮调整唯一铁律：严禁增删、合并或漏掉任何一句台词`
    );
  }
  for (let i = 0; i < beforeList.length; i++) {
    const b = beforeList[i];
    const a = afterList[i];
    if (b.spokenNorm !== a.spokenNorm) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 第 ${i + 1} 句台词正文被改动！反穿帮只准调整站位与镜头衔接，严禁改动台词一字一句：
  修前：「${b.rawPreview}」
  修后：「${a.rawPreview}」`
      );
    }
    if (b.speakerNorm && a.speakerNorm && b.speakerNorm !== a.speakerNorm) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 第 ${i + 1} 句台词「${b.rawPreview}」的说话人被篡改（${b.speakerNorm} -> ${a.speakerNorm}）`
      );
    }
    if (b.isOsOrVo !== a.isOsOrVo) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 第 ${i + 1} 句台词「${b.rawPreview}」的口播/内心OS属性被篡改`
      );
    }
  }
  return { dialogueCount: afterList.length };
}
function parseComparableSegmentsFromContent(rawContent, hintExt = "") {
  const trimmed = rawContent.trim();
  if (!trimmed) throw new Error("分镜文件内容为空");
  if (hintExt === ".json" || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((s, i) => ({
        title: String(s?.title || `第${i + 1}段`),
        duration: Number(s?.duration) || 15,
        prompt: String(s?.prompt || "")
      }));
    }
    const obj = parsed;
    if (Array.isArray(obj.segments)) {
      return obj.segments.map((s, i) => ({
        title: String(s?.title || `第${i + 1}段`),
        duration: Number(s?.duration) || 15,
        prompt: String(s?.prompt || "")
      }));
    }
    if (Array.isArray(obj.episodes)) {
      const out = [];
      for (const ep of obj.episodes) {
        const epNum = Number(ep?.number) || 1;
        for (const [sIdx, s] of (ep?.segments ?? []).entries()) {
          out.push({
            title: `第${epNum}集-第${sIdx + 1}段（${String(s?.title || "")}）`,
            duration: Number(s?.duration) || 15,
            prompt: String(s?.prompt || "")
          });
        }
      }
      return out;
    }
  }
  const segHeaderRe = /^(?:###?\s*)?(?:第\s*\d+\s*集\s*[-·]\s*第\s*\d+\s*段[^\n]*|分镜\s*\d+\s*[（(｜|][^\n]*)/gmu;
  const matches = [...trimmed.matchAll(segHeaderRe)];
  if (matches.length === 0) {
    return [{ title: "第1段", duration: 15, prompt: trimmed }];
  }
  return matches.map((m, idx) => {
    const start = m.index;
    const end = idx + 1 < matches.length ? matches[idx + 1].index : trimmed.length;
    const head = m[0].trim();
    const durMatch = /(\d+(?:\.\d+)?)\s*(?:秒|s)\b/iu.exec(head);
    return {
      title: head.slice(0, 48),
      duration: durMatch ? Number.parseFloat(durMatch[1]) : 15,
      prompt: trimmed.slice(start, end).trim()
    };
  });
}
function countNonTailPlotShots(prompt) {
  const shots = parseStoryboardShotSlices(prompt);
  if (shots.length <= 1) return shots.length;
  const last = shots[shots.length - 1];
  const isSilent1sTail = last.durationSec !== null && last.durationSec >= 0.75 && last.durationSec <= 1.55 && TAIL_PANORAMIC_CUE_RE.test(last.body) && extractOrderedDialoguesFromSegment(last.body).length === 0;
  return isSilent1sTail ? shots.length - 1 : shots.length;
}
function extractDeclaredCharacterSet(prompt) {
  const line = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:人物|角色)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(prompt)?.[1];
  if (!line) return /* @__PURE__ */ new Set();
  return new Set([...line.matchAll(MENTION_RE2)].map((m) => normGateSceneKey(m[1])).filter(Boolean));
}
function verifyBlockingFixFiles(params) {
  const absBefore = path8.resolve(params.beforePath);
  const absAfter = path8.resolve(params.afterPath);
  if (!fs8.existsSync(absBefore)) throw new Error(`未找到修前初稿文件：${absBefore}`);
  if (!fs8.existsSync(absAfter)) throw new Error(`未找到修穿帮后文件：${absAfter}`);
  const beforeSegs = parseComparableSegmentsFromContent(fs8.readFileSync(absBefore, "utf8"), path8.extname(absBefore).toLowerCase());
  const afterSegs = parseComparableSegmentsFromContent(fs8.readFileSync(absAfter, "utf8"), path8.extname(absAfter).toLowerCase());
  if (beforeSegs.length !== afterSegs.length) {
    throw new Error(
      `[剧情/台词保护锁拦截] 分镜段落数量被改变（修前 ${beforeSegs.length} 段 vs 修后 ${afterSegs.length} 段）！反穿帮子 Agent 严禁合并、删减或拆分原有分镜段落`
    );
  }
  const knownScenesNorm = /* @__PURE__ */ new Set();
  for (const s of afterSegs) {
    const line = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:场景|背景)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(s.prompt)?.[1];
    if (line) {
      for (const m of line.matchAll(MENTION_RE2)) knownScenesNorm.add(normGateSceneKey(m[1]));
    }
  }
  let verifiedDialogueLines = 0;
  const gateErrors = [];
  for (let i = 0; i < afterSegs.length; i++) {
    const bSeg = beforeSegs[i];
    const aSeg = afterSegs[i];
    const label = `第 ${i + 1} 段（${aSeg.title}）`;
    const { dialogueCount } = assertZeroDialogueMutationBetweenPrompts(bSeg.prompt, aSeg.prompt, label);
    verifiedDialogueLines += dialogueCount;
    const bPlotShots = countNonTailPlotShots(bSeg.prompt);
    const aPlotShots = countNonTailPlotShots(aSeg.prompt);
    if (bPlotShots >= 2 && aPlotShots < bPlotShots) {
      throw new Error(
        `[剧情/台词保护锁拦截] ${label} 原有剧情镜头被删减合并（修前 ${bPlotShots} 个剧情镜 -> 修后 ${aPlotShots} 个剧情镜），反穿帮严禁删减剧情动作节拍`
      );
    }
    const bChars = extractDeclaredCharacterSet(bSeg.prompt);
    const aChars = extractDeclaredCharacterSet(aSeg.prompt);
    for (const c of bChars) {
      if (!aChars.has(c)) {
        throw new Error(`[剧情/台词保护锁拦截] ${label} 原有出场人物「${c}」在修穿帮后被删掉，严禁删改出场角色`);
      }
    }
    const shots = parseStoryboardShotSlices(aSeg.prompt);
    gateErrors.push(...validateSegmentSpatialBlocking({ segLabel: label, prompt: aSeg.prompt, shots }));
    const nextSeg = i + 1 < afterSegs.length ? afterSegs[i + 1] : void 0;
    gateErrors.push(...validateSameSceneTailRuleBetweenSegments({
      curLabel: label,
      curDuration: aSeg.duration,
      curPrompt: aSeg.prompt,
      nextLabel: nextSeg ? `第 ${i + 2} 段` : void 0,
      nextPrompt: nextSeg?.prompt,
      knownScenesNorm
    }));
  }
  if (gateErrors.length > 0) {
    throw new Error(`修穿帮后分镜仍未通过空间站位与末 1 秒连戏硬门禁（共 ${gateErrors.length} 处）：
- ${gateErrors.join("\n- ")}`);
  }
  return {
    ok: true,
    segmentCount: afterSegs.length,
    verifiedDialogueLines,
    beforePath: absBefore,
    afterPath: absAfter
  };
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-live-snapshot.ts
import fs9 from "node:fs";
import path9 from "node:path";
function normalizeLookupKey(raw) {
  return raw.trim().replace(/^@+/u, "").replace(/\s+/gu, "").toLowerCase();
}
function cardHasLiveVideo(card) {
  if (!card) return false;
  if (typeof card.videoUrl === "string" && card.videoUrl.trim().length > 0) return true;
  return Array.isArray(card.videoVersions) && card.videoVersions.some((v) => typeof v?.url === "string" && v.url.trim().length > 0);
}
function writeLiveProjectSnapshotFiles(params) {
  const { project, workDir } = params;
  const pipelineDir = path9.join(workDir, "storyboard-out", "_pipeline");
  const liveScriptsDir = path9.join(workDir, "scripts-live");
  fs9.mkdirSync(pipelineDir, { recursive: true });
  fs9.mkdirSync(liveScriptsDir, { recursive: true });
  let totalCards = 0;
  let videoCards = 0;
  const syncedLocalEpisodes = [];
  const sortedEps = [...project.episodes || []].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  const snapshotEpisodes = sortedEps.map((ep, idx) => {
    const epNum = ep.number ?? idx + 1;
    const scriptText = ep.script?.trim() || ep.confirmedScript?.trim() || "";
    const cards = (ep.cards || []).map((c, cIdx) => {
      totalCards++;
      const hasVideo = cardHasLiveVideo(c);
      if (hasVideo) videoCards++;
      const finalPromptEditText = c.finalPromptEdit?.text;
      return {
        segment: cIdx + 1,
        cardId: c.id,
        title: c.title || `第${cIdx + 1}段`,
        duration: c.duration ?? 0,
        summary: c.summary || "",
        prompt: c.prompt || "",
        ...finalPromptEditText !== void 0 ? { finalPromptEditText } : {},
        effectivePrompt: finalPromptEditText ?? c.prompt ?? "",
        hasVideo,
        ...c.videoUrl ? { videoUrl: c.videoUrl } : {},
        videoVersionCount: Array.isArray(c.videoVersions) ? c.videoVersions.length : c.videoUrl ? 1 : 0,
        status: c.status || "draft",
        assetIds: c.assetIds || []
      };
    });
    if (scriptText) {
      const epFile = `ep${String(epNum).padStart(3, "0")}.md`;
      const cleanTitle = (ep.title || `第${epNum}集`).replace(/^第\d+集[·：:\s]*/u, "");
      const fullMd = /^第\d+集[：:]/u.test(scriptText) ? `${scriptText}
` : `第${epNum}集：${cleanTitle}
${scriptText}
`;
      fs9.writeFileSync(path9.join(liveScriptsDir, epFile), fullMd, "utf8");
      if (params.syncLocalEpisodeFiles) {
        fs9.writeFileSync(path9.join(workDir, epFile), fullMd, "utf8");
        syncedLocalEpisodes.push(epFile);
      }
    }
    return {
      episodeId: ep.id,
      number: epNum,
      title: ep.title || `第${epNum}集`,
      hasScript: Boolean(scriptText),
      scriptLength: scriptText.length,
      cardCount: cards.length,
      videoCardCount: cards.filter((c) => c.hasVideo).length,
      cards
    };
  });
  const snapshotAssets = (project.assets || []).map((a) => ({
    assetId: a.id,
    name: a.name,
    kind: a.kind,
    ...a.isCrowd ? { isCrowd: true } : {},
    ...a.assetIdentity ? { assetIdentity: a.assetIdentity } : {},
    ...a.aliases?.length ? { aliases: a.aliases } : {},
    hasImage: Boolean(a.image?.trim() || a.images && a.images.length > 0),
    ...a.image ? { image: a.image } : {},
    imagePrompt: a.imagePrompt || "",
    ...a.voiceMode ? { voiceMode: a.voiceMode } : {},
    ...a.voiceDescription ? { voiceDescription: a.voiceDescription } : {},
    ...a.voiceAudio?.url ? { voiceAudioUrl: a.voiceAudio.url } : {}
  }));
  const liveSnapshotPath = path9.join(pipelineDir, "project_live_snapshot.json");
  fs9.writeFileSync(liveSnapshotPath, JSON.stringify({
    projectId: project.id,
    projectTitle: project.title,
    revision: project.revision ?? null,
    pulledAt: (/* @__PURE__ */ new Date()).toISOString(),
    totalAssets: snapshotAssets.length,
    totalEpisodes: snapshotEpisodes.length,
    totalCards,
    videoCards,
    assets: snapshotAssets,
    episodes: snapshotEpisodes
  }, null, 2), "utf8");
  return { liveSnapshotPath, liveScriptsDir, totalCards, videoCards, syncedLocalEpisodes };
}
function filterDramaPackEpisodesInput(rawPackObj, episodesFilterRaw) {
  if (!episodesFilterRaw?.trim() || !Array.isArray(rawPackObj.episodes)) return rawPackObj;
  const wanted = /* @__PURE__ */ new Set();
  for (const part of episodesFilterRaw.split(/[,，\s]+/u)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/u.exec(trimmed);
    if (range) {
      const a = Number.parseInt(range[1], 10);
      const b = Number.parseInt(range[2], 10);
      for (let n = Math.min(a, b); n <= Math.max(a, b); n++) wanted.add(n);
    } else {
      const num = Number.parseInt(trimmed, 10);
      if (Number.isFinite(num) && num > 0) wanted.add(num);
    }
  }
  if (wanted.size === 0) return rawPackObj;
  const filtered = rawPackObj.episodes.filter((ep, idx) => {
    const n = typeof ep.number === "number" ? ep.number : idx + 1;
    return wanted.has(n);
  });
  if (filtered.length === 0) {
    throw new Error(`制作包中未找到指定集号（--episodes ${episodesFilterRaw}）`);
  }
  return { ...rawPackObj, episodes: filtered };
}
async function resolveProjectAndSummary(transport, projectQuery) {
  let targetId = projectQuery.trim();
  if (!targetId.startsWith("project-")) {
    const list = await transport.getJson("/script-video/projects");
    const hit = list.find((p) => p.id === targetId || p.title === targetId);
    if (!hit) {
      const available = list.slice(0, 12).map((p) => `${p.title || "(无标题)"} (${p.id})`).join(" / ");
      throw new Error(`未找到项目「${projectQuery}」。当前可用项目：${available || "无"}`);
    }
    targetId = hit.id;
  }
  try {
    const summary = await transport.getJson(`/script-video/projects/${encodeURIComponent(targetId)}?view=summary`);
    if (summary && Array.isArray(summary.episodes) && Array.isArray(summary.assets)) {
      return { projectId: targetId, summary, isFullProject: false };
    }
  } catch {
  }
  const full = await transport.getJson(`/script-video/projects/${encodeURIComponent(targetId)}`);
  return { projectId: targetId, summary: full, isFullProject: true };
}
async function fetchLiveEpisodeByNumber(transport, projectQuery, episodeNumber) {
  const { projectId, summary, isFullProject } = await resolveProjectAndSummary(transport, projectQuery);
  const epMeta = summary.episodes.find((ep, idx) => (ep.number ?? idx + 1) === episodeNumber);
  if (!epMeta) {
    const nums = summary.episodes.map((ep, idx) => ep.number ?? idx + 1).join(", ");
    throw new Error(`项目《${summary.title}》中未找到第 ${episodeNumber} 集（当前已有集号：${nums || "无"}）`);
  }
  if (isFullProject && Array.isArray(epMeta.cards)) {
    return { projectId, projectTitle: summary.title, assets: summary.assets, episode: epMeta };
  }
  const detail = await transport.getJson(
    `/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(epMeta.id)}`
  );
  const episode = "episode" in detail && detail.episode ? detail.episode : detail;
  return { projectId, projectTitle: summary.title, assets: summary.assets, episode };
}
function applyExactFindReplace(source, findText, replaceText, replaceAll, label) {
  if (!findText) throw new Error(`${label}：--find 不能为空`);
  if (!source.includes(findText)) {
    const preview = source.slice(0, 220).replace(/\s+/gu, " ");
    throw new Error(`${label}未命中待替换文本「${findText}」（线上实时内容开头预览：${preview}...）。请先用 inspect-episode / pull-project 查看网页最新文本，切勿盲改！`);
  }
  if (!replaceAll) {
    const first = source.indexOf(findText);
    const second = source.indexOf(findText, first + findText.length);
    if (second !== -1) {
      throw new Error(`${label}中「${findText}」出现了多次，请提供更长上下文使匹配唯一，或显式加 --replace-all`);
    }
    return source.slice(0, first) + replaceText + source.slice(first + findText.length);
  }
  return source.split(findText).join(replaceText);
}
async function inspectLiveEpisode(params) {
  const { projectId, projectTitle, episode } = await fetchLiveEpisodeByNumber(
    params.transport,
    params.projectQuery,
    params.episodeNumber
  );
  const script = episode.script?.trim() || episode.confirmedScript?.trim() || "";
  const cards = (episode.cards || []).map((c, idx) => ({
    segment: idx + 1,
    cardId: c.id,
    title: c.title || `第${idx + 1}段`,
    duration: c.duration ?? 0,
    hasVideo: cardHasLiveVideo(c),
    ...c.videoUrl ? { videoUrl: c.videoUrl } : {},
    videoVersionCount: Array.isArray(c.videoVersions) ? c.videoVersions.length : c.videoUrl ? 1 : 0,
    hasFinalPromptEdit: Boolean(c.finalPromptEdit?.text),
    effectivePrompt: c.finalPromptEdit?.text ?? c.prompt ?? "",
    formalPrompt: c.prompt ?? ""
  }));
  const payload = {
    projectId,
    projectTitle,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    title: episode.title || `第${params.episodeNumber}集`,
    script,
    cardCount: cards.length,
    videoCardCount: cards.filter((c) => c.hasVideo).length,
    cards
  };
  if (params.outPath) {
    const abs = path9.resolve(params.outPath);
    fs9.mkdirSync(path9.dirname(abs), { recursive: true });
    fs9.writeFileSync(abs, JSON.stringify(payload, null, 2), "utf8");
  }
  return payload;
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-live-patch.ts
var ANTI_400_GORE_RE = /(?:血肉模糊|皮开肉绽|深可见骨|白骨森森|断肢残骸|脑浆|内脏流出)/u;
async function patchLiveEpisodeScript(params) {
  const { projectId, projectTitle, episode } = await fetchLiveEpisodeByNumber(
    params.transport,
    params.projectQuery,
    params.episodeNumber
  );
  const liveScript = episode.script?.trim() || episode.confirmedScript?.trim() || "";
  let nextScript;
  if (params.findText !== void 0) {
    nextScript = applyExactFindReplace(
      liveScript,
      params.findText,
      params.replaceText ?? "",
      Boolean(params.replaceAll),
      `第 ${params.episodeNumber} 集线上实时剧本`
    );
  } else if (params.scriptFile) {
    const incoming = fs10.readFileSync(path10.resolve(params.scriptFile), "utf8").trim();
    if (!incoming) throw new Error("传入的 --script-file 内容为空");
    if (params.workDir && !params.force) {
      const epFile = `ep${String(params.episodeNumber).padStart(3, "0")}.md`;
      const baselinePath = path10.join(params.workDir, "scripts-live", epFile);
      if (fs10.existsSync(baselinePath)) {
        const baseline = fs10.readFileSync(baselinePath, "utf8").trim();
        const norm = (s) => s.replace(/\r\n/gu, "\n").trim();
        if (liveScript && norm(liveScript) !== norm(baseline) && norm(liveScript) !== norm(incoming)) {
          fs10.writeFileSync(baselinePath, `${liveScript}
`, "utf8");
          throw new Error(
            `检测到第 ${params.episodeNumber} 集剧本在网页端已被手动修改！已将网页最新版保存至 ${baselinePath}，请先合并网页手改内容（或优先用 --find/--replace 局部替换，确需整集覆盖再加 --force）`
          );
        }
      }
    }
    nextScript = incoming;
  } else {
    throw new Error('patch-script 需要提供 (--find "<原文本>" --replace "<新文本>") 或 --script-file <剧本文件>');
  }
  const fields = {
    script: nextScript,
    confirmedScript: nextScript
  };
  if (params.newTitle?.trim()) fields.title = params.newTitle.trim();
  await params.transport.patchChanges(projectId, {
    clientId: `bridge-${randomUUID()}`,
    sequence: 1,
    loadedEpisodeIds: [episode.id],
    changes: [{ target: "episode", id: episode.id, fields }]
  });
  if (params.workDir) {
    const liveDir = path10.join(params.workDir, "scripts-live");
    fs10.mkdirSync(liveDir, { recursive: true });
    const epFile = `ep${String(params.episodeNumber).padStart(3, "0")}.md`;
    fs10.writeFileSync(path10.join(liveDir, epFile), `${nextScript}
`, "utf8");
  }
  return {
    ok: true,
    mode: "patch-script",
    projectId,
    projectTitle,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    preservedCards: (episode.cards || []).length,
    preservedVideos: (episode.cards || []).filter((c) => cardHasLiveVideo(c)).length,
    scriptChars: nextScript.length
  };
}
async function patchLiveAsset(params) {
  const { projectId, summary } = await resolveProjectAndSummary(params.transport, params.projectQuery);
  const key = normalizeLookupKey(params.assetName);
  const candidates = summary.assets.filter((a) => {
    if (params.kind && a.kind !== params.kind) return false;
    return normalizeLookupKey(a.name || "") === key || typeof a.assetIdentity === "string" && normalizeLookupKey(a.assetIdentity) === key;
  });
  if (candidates.length === 0) {
    throw new Error(`项目《${summary.title}》中未找到资产「${params.assetName}」`);
  }
  if (candidates.length > 1) {
    throw new Error(`资产名「${params.assetName}」匹配到多项（${candidates.map((c) => `${c.kind}:${c.name}`).join(", ")}），请加 --kind 指定分类`);
  }
  const asset = candidates[0];
  let nextPrompt;
  if (params.findText !== void 0) {
    nextPrompt = applyExactFindReplace(
      asset.imagePrompt || "",
      params.findText,
      params.replaceText ?? "",
      Boolean(params.replaceAll),
      `资产「${asset.name}」线上实时提示词`
    );
  } else if (params.promptFile) {
    nextPrompt = fs10.readFileSync(path10.resolve(params.promptFile), "utf8").trim();
  } else if (params.prompt !== void 0) {
    nextPrompt = params.prompt.trim();
  }
  if (nextPrompt !== void 0 && ANTI_400_GORE_RE.test(nextPrompt)) {
    throw new Error(`资产「${asset.name}」提示词包含易触发 API 400 拦截的重度血腥词，请改为温和暗色痕迹描述`);
  }
  const fields = {};
  if (nextPrompt !== void 0) fields.imagePrompt = nextPrompt;
  if (params.voiceDescription?.trim()) fields.voiceDescription = { text: params.voiceDescription.trim() };
  if (Object.keys(fields).length === 0) {
    throw new Error("patch-asset 需要提供 (--find/--replace | --prompt | --prompt-file | --voice)");
  }
  await params.transport.patchChanges(projectId, {
    clientId: `bridge-${randomUUID()}`,
    sequence: 1,
    changes: [{ target: "asset", id: asset.id, fields }]
  });
  return {
    ok: true,
    mode: "patch-asset",
    projectId,
    projectTitle: summary.title,
    assetId: asset.id,
    assetName: asset.name,
    kind: asset.kind,
    preservedExistingImage: Boolean(asset.image?.trim()),
    preservedExistingVoice: Boolean(asset.voiceAudio?.url),
    updatedFields: Object.keys(fields)
  };
}
function collectMentionedAssetIds(text, assets) {
  const matched = [];
  const sorted = [...assets].filter((a) => a.kind !== "audio" && a.name?.trim()).sort((a, b) => b.name.length - a.name.length);
  for (const a of sorted) {
    if (text.includes(`@${a.name}`)) matched.push(a.id);
  }
  return matched;
}
async function patchLiveStoryboardCard(params) {
  const { projectId, projectTitle, assets, episode } = await fetchLiveEpisodeByNumber(
    params.transport,
    params.projectQuery,
    params.episodeNumber
  );
  const cards = episode.cards || [];
  if (cards.length === 0) {
    throw new Error(`第 ${params.episodeNumber} 集当前尚无任何分镜段，请先用 push-pack 导入该集初始分镜`);
  }
  const segTrim = params.segmentRef.trim();
  const targetIdx = /^\d+$/u.test(segTrim) ? Number.parseInt(segTrim, 10) - 1 : cards.findIndex((c) => c.id === segTrim);
  const card = cards[targetIdx];
  if (!card) {
    throw new Error(`第 ${params.episodeNumber} 集未找到目标分镜段「${segTrim}」（该集共 ${cards.length} 段，段号范围 1..${cards.length}）`);
  }
  const hasVideo = cardHasLiveVideo(card);
  if (hasVideo && !params.allowVideoCard) {
    throw new Error(
      `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段「${card.title || card.id}」已有生成视频（${card.videoUrl || "历史版本"}）！为防误改段号已拦截；若确实要修改本段提示词请加 --allow-video-card（原视频 URL 与历史版本仍会完整保留）`
    );
  }
  const fields = {};
  const unset = [];
  let effectiveTextForAssets = "";
  if (params.findText !== void 0) {
    const rep = params.replaceText ?? "";
    const all = Boolean(params.replaceAll);
    const inFinal = Boolean(card.finalPromptEdit?.text && card.finalPromptEdit.text.includes(params.findText));
    const inFormal = Boolean((card.prompt || "").includes(params.findText));
    if (!inFinal && !inFormal) {
      applyExactFindReplace(
        card.finalPromptEdit?.text ?? card.prompt ?? "",
        params.findText,
        rep,
        all,
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段线上实时分镜`
      );
    }
    if (inFinal && card.finalPromptEdit) {
      const nextFinal = applyExactFindReplace(card.finalPromptEdit.text, params.findText, rep, all, "视频提示词(finalPromptEdit)");
      fields.finalPromptEdit = { ...card.finalPromptEdit, text: nextFinal };
      effectiveTextForAssets = nextFinal;
    }
    if (inFormal) {
      const nextFormal = applyExactFindReplace(card.prompt || "", params.findText, rep, all, "正式分镜(prompt)");
      fields.prompt = nextFormal;
      if (!effectiveTextForAssets) effectiveTextForAssets = nextFormal;
    }
  } else if (params.promptFile || params.prompt !== void 0) {
    const fullPrompt = params.promptFile ? fs10.readFileSync(path10.resolve(params.promptFile), "utf8").trim() : params.prompt.trim();
    if (!fullPrompt) throw new Error("分镜提示词不能为空");
    fields.prompt = fullPrompt;
    fields.preservePromptFormat = true;
    effectiveTextForAssets = fullPrompt;
    if (card.finalPromptEdit) unset.push("finalPromptEdit");
  }
  if (effectiveTextForAssets) {
    if (params.lockDialogue) {
      const prevEffective = card.finalPromptEdit?.text ?? card.prompt ?? "";
      assertZeroDialogueMutationBetweenPrompts(
        prevEffective,
        effectiveTextForAssets,
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段`
      );
    }
    if (ANTI_400_GORE_RE.test(effectiveTextForAssets)) {
      throw new Error(`第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段包含易触发 API 400 的重度血腥词，请改为温和暗色伤痕描述`);
    }
    const gates = resolveFolderQaGatesConfig();
    const effDur = params.newDuration ?? Number(card.duration) ?? 15;
    const minPromptChars = Math.max(120, Math.round(effDur * 14));
    if (gates.antiLaziness && effectiveTextForAssets.length < minPromptChars) {
      throw new Error(
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段（${effDur}s）修改后仅 ${effectiveTextForAssets.length} 字（低于防偷懒下限 ${minPromptChars} 字），禁止简化缩水`
      );
    }
    const shots = parseStoryboardShotSlices(effectiveTextForAssets);
    if (gates.antiLaziness && effDur >= 8 && shots.length > 0 && shots.length < Math.max(2, Math.floor(effDur / 6.5))) {
      throw new Error(
        `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段（${effDur}s）仅 ${shots.length} 镜，低于防偷懒镜头数下限`
      );
    }
    const knownScenesNorm = new Set(
      assets.filter((a) => a.kind === "scene" && a.name?.trim()).map((a) => a.name.trim().normalize("NFKC").replace(/[\s\-－＿·・]+/gu, "_").toLowerCase())
    );
    const segLabel = `第 ${params.episodeNumber} 集第 ${targetIdx + 1} 段`;
    const spatialErrors = gates.spatialBlockingAnchor || gates.forbidVagueBlocking ? validateSegmentSpatialBlocking({
      segLabel,
      prompt: effectiveTextForAssets,
      shots,
      checkSpatialAnchor: gates.spatialBlockingAnchor,
      checkVagueCliche: gates.forbidVagueBlocking
    }) : [];
    const nextCard = targetIdx + 1 < cards.length ? cards[targetIdx + 1] : void 0;
    const tailErrors = gates.tailOneSecondContinuity ? validateSameSceneTailRuleBetweenSegments({
      curLabel: segLabel,
      curDuration: effDur,
      curPrompt: effectiveTextForAssets,
      nextLabel: nextCard ? `第 ${params.episodeNumber} 集第 ${targetIdx + 2} 段` : void 0,
      nextPrompt: nextCard ? nextCard.finalPromptEdit?.text ?? nextCard.prompt ?? "" : void 0,
      knownScenesNorm
    }) : [];
    const combinedGateErrors = [...spatialErrors, ...tailErrors];
    if (combinedGateErrors.length > 0) {
      throw new Error(`分镜空间站位与段尾连戏门禁拦截：
- ${combinedGateErrors.join("\n- ")}`);
    }
    const mentionedIds = collectMentionedAssetIds(effectiveTextForAssets, assets);
    fields.assetIds = [.../* @__PURE__ */ new Set([...card.assetIds || [], ...mentionedIds])];
  }
  if (params.newTitle?.trim()) fields.title = params.newTitle.trim();
  if (params.newSummary?.trim()) fields.summary = params.newSummary.trim();
  if (params.newDuration !== void 0 && Number.isFinite(params.newDuration) && params.newDuration > 0) {
    if (params.newDuration < 4 || params.newDuration > 30) {
      throw new Error(`单段分镜时长须在 4–30 秒之间，当前传入：${params.newDuration}`);
    }
    fields.duration = params.newDuration;
  }
  if (Object.keys(fields).length === 0 && unset.length === 0) {
    throw new Error("patch-card 需要提供 (--find/--replace | --prompt | --prompt-file | --title | --duration | --summary)");
  }
  const changes = [{
    target: "card",
    episodeId: episode.id,
    id: card.id,
    ...Object.keys(fields).length ? { fields } : {},
    ...unset.length ? { unset } : {}
  }];
  if (fields.preservePromptFormat === true && typeof fields.prompt === "string") {
    const syncDuration = typeof fields.duration === "number" ? fields.duration : Number.isFinite(Number(card.duration)) && Number(card.duration) > 0 ? Number(card.duration) : 30;
    const existingShots = Array.isArray(card.shots) ? card.shots : [];
    if (existingShots.length > 0 && existingShots[0]?.id) {
      changes.push({
        target: "shot",
        episodeId: episode.id,
        cardId: card.id,
        id: existingShots[0].id,
        fields: {
          duration: syncDuration,
          camera: "—",
          action: fields.prompt,
          dialogue: ""
        }
      });
      for (const extra of existingShots.slice(1)) {
        if (extra?.id) {
          changes.push({
            target: "shot",
            episodeId: episode.id,
            cardId: card.id,
            id: extra.id,
            remove: true
          });
        }
      }
    } else {
      const newShotId = randomUUID();
      changes.push({
        target: "shot",
        episodeId: episode.id,
        cardId: card.id,
        id: newShotId,
        value: {
          id: newShotId,
          duration: syncDuration,
          camera: "—",
          action: fields.prompt,
          dialogue: ""
        }
      });
    }
  }
  await params.transport.patchChanges(projectId, {
    clientId: `bridge-${randomUUID()}`,
    sequence: 1,
    loadedEpisodeIds: [episode.id],
    changes
  });
  const untouchedVideoSegments = cards.map((c, i) => ({ seg: i + 1, hasVideo: cardHasLiveVideo(c) })).filter((x, i) => i !== targetIdx && x.hasVideo).map((x) => x.seg);
  return {
    ok: true,
    mode: "patch-card",
    projectId,
    projectTitle,
    episodeId: episode.id,
    episodeNumber: params.episodeNumber,
    patchedSegment: targetIdx + 1,
    cardId: card.id,
    targetCardKeptVideo: hasVideo,
    untouchedSegmentsCount: cards.length - 1,
    untouchedVideoSegments,
    updatedFields: Object.keys(fields),
    ...unset.length ? { clearedFields: unset } : {}
  };
}
async function dispatchLivePatchCliCommand(params) {
  const { cmd, getTransport, defaultStudioDir: defaultStudioDir2, str, num, bool } = params;
  if (cmd === "verify-blocking-fix") {
    const beforePath = str("before");
    const afterPath = str("after");
    if (!beforePath || !afterPath) {
      throw new Error("用法：verify-blocking-fix --before <修前分镜初稿> --after <子Agent修穿帮后分镜稿>");
    }
    console.log(JSON.stringify(verifyBlockingFixFiles({ beforePath, afterPath }), null, 2));
    return true;
  }
  if (cmd === "inspect-episode") {
    const proj = str("project");
    const ep = num("episode");
    if (!proj || !ep) throw new Error("用法：inspect-episode --project <id或剧名> --episode <集号> [--out <json路径>]");
    console.log(JSON.stringify(await inspectLiveEpisode({
      transport: await getTransport(),
      projectQuery: proj,
      episodeNumber: ep,
      outPath: str("out")
    }), null, 2));
    return true;
  }
  if (cmd === "patch-script") {
    const proj = str("project");
    const ep = num("episode");
    if (!proj || !ep) throw new Error('用法：patch-script --project <id或剧名> --episode <集号> (--find "<原句>" --replace "<新句>" [--replace-all] | --script-file <ep.md> [--force]) [--title "<新标题>"]');
    const workDir = str("work-dir") ? path10.resolve(str("work-dir")) : defaultStudioDir2(proj);
    console.log(JSON.stringify(await patchLiveEpisodeScript({
      transport: await getTransport(),
      projectQuery: proj,
      episodeNumber: ep,
      findText: str("find"),
      replaceText: str("replace"),
      replaceAll: bool("replace-all"),
      scriptFile: str("script-file"),
      newTitle: str("title"),
      workDir,
      force: bool("force")
    }), null, 2));
    return true;
  }
  if (cmd === "patch-asset") {
    const proj = str("project");
    const assetName = str("name") || str("asset");
    if (!proj || !assetName) throw new Error('用法：patch-asset --project <id或剧名> --name <资产名> [--kind <分类>] (--find "<原词>" --replace "<新词>" | --prompt "<完整词>" | --prompt-file <file>) [--voice "<音色>"]');
    console.log(JSON.stringify(await patchLiveAsset({
      transport: await getTransport(),
      projectQuery: proj,
      assetName,
      kind: str("kind"),
      findText: str("find"),
      replaceText: str("replace"),
      replaceAll: bool("replace-all"),
      prompt: str("prompt"),
      promptFile: str("prompt-file"),
      voiceDescription: str("voice")
    }), null, 2));
    return true;
  }
  if (cmd === "patch-card") {
    const proj = str("project");
    const ep = num("episode");
    const seg = str("segment") || str("card");
    if (!proj || !ep || !seg) throw new Error('用法：patch-card --project <id或剧名> --episode <集号> --segment <段号1..N或cardId> (--find "<原词>" --replace "<新词>" | --prompt "<完整词>" | --prompt-file <file>) [--duration <秒>] [--title "<标题>"] [--lock-dialogue] [--allow-video-card]');
    console.log(JSON.stringify(await patchLiveStoryboardCard({
      transport: await getTransport(),
      projectQuery: proj,
      episodeNumber: ep,
      segmentRef: seg,
      findText: str("find"),
      replaceText: str("replace"),
      replaceAll: bool("replace-all"),
      prompt: str("prompt"),
      promptFile: str("prompt-file"),
      newTitle: str("title"),
      newDuration: num("duration"),
      newSummary: str("summary"),
      allowVideoCard: bool("allow-video-card"),
      lockDialogue: bool("lock-dialogue")
    }), null, 2));
    return true;
  }
  return false;
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-remote-io.ts
import { createHash as createHash3, randomUUID as randomUUID3 } from "node:crypto";
import fs12 from "node:fs";
import path12 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-bridge-auth.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import fs11 from "node:fs";
import os2 from "node:os";
import path11 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var DEFAULT_ONLINE_URL = "https://shuiqing.tech";
var LOCAL_CONFIG_FILENAME = ".drama-bridge.json";
var GLOBAL_CRED_PATH = path11.join(os2.homedir(), ".config", "drama-plus-bridge", "credentials.json");
var LEGACY_CUSTODY_SESSION = path11.join(os2.homedir(), ".cache", "drama-plus-custody", "session.json");
function resolvePackagedSkillConfigPath() {
  try {
    const scriptDir = path11.dirname(fileURLToPath2(import.meta.url));
    const candidate = path11.resolve(scriptDir, "..", LOCAL_CONFIG_FILENAME);
    return fs11.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}
function normalizeServerOrigin(raw) {
  return String(raw || "").trim().replace(/\/+$/u, "");
}
function isLocalBridgeServerUrl(raw) {
  const clean = normalizeServerOrigin(raw);
  if (!clean) return false;
  try {
    const u = new URL(clean);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/gu, "");
    return h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "::1" || h.endsWith(".local") || /^192\.168\.\d+\.\d+$/u.test(h) || /^10\.\d+\.\d+\.\d+$/u.test(h) || /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/u.test(h);
  } catch {
    return false;
  }
}
function readJsonIfExists(filePath) {
  if (!fs11.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs11.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}
function findProfileForOrigin(cfg, origin) {
  if (!cfg || !origin) return null;
  const hit = cfg.profiles?.[origin];
  if (hit) return hit;
  const topOrigin = normalizeServerOrigin(cfg.serverUrl || cfg.baseUrl);
  if (topOrigin === origin) return cfg;
  return null;
}
function resolveStandaloneRemoteAuth(opts) {
  const cwd = opts?.cwd ?? process.cwd();
  const cwdCfg = readJsonIfExists(path11.join(cwd, LOCAL_CONFIG_FILENAME));
  const skillCfgPath = !cwdCfg ? resolvePackagedSkillConfigPath() : null;
  const localCfg = cwdCfg ?? (skillCfgPath ? readJsonIfExists(skillCfgPath) : null);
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
  const explicitUrl = normalizeServerOrigin(opts?.serverUrl || opts?.baseUrl || process.env.DRAMA_BRIDGE_SERVER);
  const localBoundUrl = normalizeServerOrigin(localCfg?.serverUrl || localCfg?.baseUrl);
  if (localBoundUrl && !isLocalBridgeServerUrl(localBoundUrl)) {
    if (explicitUrl && explicitUrl !== localBoundUrl) {
      throw new Error(
        `当前文件夹已绑定线上站点（${localBoundUrl}），线上工作区仅允许推送至该线上站点；如需连接本机或其他环境，请另开本地测试文件夹或重新运行 bind。`
      );
    }
  }
  let baseUrl = "";
  if (explicitUrl) {
    baseUrl = explicitUrl;
  } else if (opts?.online) {
    if (localBoundUrl && !isLocalBridgeServerUrl(localBoundUrl)) {
      baseUrl = localBoundUrl;
    } else {
      const onlineGlobal = Object.keys(globalCfg?.profiles ?? {}).find((u) => !isLocalBridgeServerUrl(u)) || (!isLocalBridgeServerUrl(globalCfg?.serverUrl || globalCfg?.baseUrl) ? normalizeServerOrigin(globalCfg?.serverUrl || globalCfg?.baseUrl) : "");
      baseUrl = onlineGlobal || normalizeServerOrigin(legacyCfg.baseUrl) || DEFAULT_ONLINE_URL;
    }
  } else {
    baseUrl = localBoundUrl;
  }
  if (!baseUrl) return null;
  const localProf = findProfileForOrigin(localCfg, baseUrl);
  const globalProf = findProfileForOrigin(globalCfg, baseUrl);
  const legacyOrigin = normalizeServerOrigin(legacyCfg.baseUrl || DEFAULT_ONLINE_URL);
  const legacyMatch = !isLocalBridgeServerUrl(baseUrl) && (!legacyCfg.baseUrl || legacyOrigin === baseUrl);
  const token = opts?.token || process.env.DRAMA_BRIDGE_TOKEN || localProf?.token || globalProf?.token;
  return {
    baseUrl,
    token,
    cookie: process.env.DRAMA_COOKIE || localProf?.cookie || globalProf?.cookie || (legacyMatch ? legacyCfg.cookie : void 0),
    basicAuth: process.env.DRAMA_BASIC_AUTH || localProf?.basicAuth || globalProf?.basicAuth || (legacyMatch ? legacyCfg.basicAuth : void 0),
    activeGroup: opts?.activeGroup || process.env.DRAMA_ACTIVE_GROUP || localProf?.activeGroup || globalProf?.activeGroup,
    username: localProf?.username || globalProf?.username,
    sessionId: localProf?.sessionId || globalProf?.sessionId || legacyCfg.sessionId || randomUUID2()
  };
}
async function detectAutoLocalServerAuth() {
  const ports = [...new Set([process.env.PORT, "3013", "5679"].filter(Boolean))];
  for (const p of ports) {
    const baseUrl = `http://127.0.0.1:${p}`;
    try {
      const ping = await fetch(`${baseUrl}/api/v1/health`, { signal: AbortSignal.timeout(700) });
      if (!ping.ok) continue;
      const auth = { baseUrl, sessionId: randomUUID2() };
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
  const origin = normalizeServerOrigin(cfg.serverUrl);
  const profileEntry = {
    ...cfg,
    serverUrl: origin,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const localPath = path11.join(cwd, LOCAL_CONFIG_FILENAME);
  const prevLocal = readJsonIfExists(localPath);
  const nextLocalProfiles = { ...prevLocal?.profiles ?? {} };
  const prevLocalTopOrigin = normalizeServerOrigin(prevLocal?.serverUrl || prevLocal?.baseUrl);
  if (prevLocalTopOrigin && !nextLocalProfiles[prevLocalTopOrigin]) {
    nextLocalProfiles[prevLocalTopOrigin] = {
      serverUrl: prevLocalTopOrigin,
      ...prevLocal?.token ? { token: prevLocal.token } : {},
      ...prevLocal?.activeGroup ? { activeGroup: prevLocal.activeGroup } : {},
      ...prevLocal?.username ? { username: prevLocal.username } : {},
      ...prevLocal?.sessionId ? { sessionId: prevLocal.sessionId } : {}
    };
  }
  nextLocalProfiles[origin] = profileEntry;
  fs11.writeFileSync(localPath, `${JSON.stringify({ ...profileEntry, profiles: nextLocalProfiles }, null, 2)}
`, "utf8");
  try {
    const prevGlobal = readJsonIfExists(GLOBAL_CRED_PATH);
    const nextGlobalProfiles = { ...prevGlobal?.profiles ?? {} };
    const prevGlobalTopOrigin = normalizeServerOrigin(prevGlobal?.serverUrl || prevGlobal?.baseUrl);
    if (prevGlobalTopOrigin && !nextGlobalProfiles[prevGlobalTopOrigin]) {
      nextGlobalProfiles[prevGlobalTopOrigin] = {
        serverUrl: prevGlobalTopOrigin,
        ...prevGlobal?.token ? { token: prevGlobal.token } : {},
        ...prevGlobal?.activeGroup ? { activeGroup: prevGlobal.activeGroup } : {},
        ...prevGlobal?.username ? { username: prevGlobal.username } : {},
        ...prevGlobal?.sessionId ? { sessionId: prevGlobal.sessionId } : {}
      };
    }
    nextGlobalProfiles[origin] = profileEntry;
    fs11.mkdirSync(path11.dirname(GLOBAL_CRED_PATH), { recursive: true });
    fs11.writeFileSync(GLOBAL_CRED_PATH, `${JSON.stringify({ profiles: nextGlobalProfiles }, null, 2)}
`, "utf8");
  } catch {
  }
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-remote-io.ts
var SYNC_MANIFEST_FILENAME = ".drama-bridge-sync-manifest.json";
function sha256Hex(content) {
  return createHash3("sha256").update(content).digest("hex");
}
async function bindBridgeServer(params) {
  const baseUrl = normalizeServerOrigin(params.serverUrl);
  if (!baseUrl) throw new Error("请通过 --server 指定小李短剧站点地址（如 https://shuiqing.tech）");
  const cwd = params.cwd ?? process.cwd();
  let finalToken = params.token?.trim() || "";
  let username = "";
  let defaultGroupId = params.activeGroup?.trim() || "";
  if (params.code?.trim()) {
    const tempAuth = { baseUrl, token: params.code.trim(), sessionId: randomUUID3() };
    const exchanged = await fetchBridgeJson(tempAuth, "/drama-skills/bridge/exchange", {
      method: "POST",
      body: JSON.stringify({ code: params.code.trim() })
    });
    finalToken = exchanged.token;
    username = exchanged.username || "";
    if (!defaultGroupId && exchanged.defaultGroupId) defaultGroupId = exchanged.defaultGroupId;
  } else if (finalToken) {
    const verifyAuth = { baseUrl, token: finalToken, sessionId: randomUUID3() };
    const status = await fetchBridgeJson(
      verifyAuth,
      "/drama-skills/bridge/token-status"
    );
    username = status.username || "";
    if (!defaultGroupId && status.defaultGroupId) defaultGroupId = status.defaultGroupId;
  } else {
    const probeAuth = { baseUrl, sessionId: randomUUID3() };
    await fetchBridgeJson(probeAuth, "/script-video/style-presets");
  }
  saveBridgeCredentials({
    serverUrl: baseUrl,
    ...finalToken ? { token: finalToken } : {},
    ...defaultGroupId ? { activeGroup: defaultGroupId } : {},
    ...username ? { username } : {},
    sessionId: randomUUID3()
  }, cwd);
  void LOCAL_CONFIG_FILENAME;
  return { serverUrl: baseUrl, username: username || "local", activeGroup: defaultGroupId || null, bound: true };
}
async function syncSkillsBundleFromServer(params) {
  const cwd = params.cwd ?? process.cwd();
  const bundle = await fetchBridgeJson(params.auth, "/drama-skills/bridge/bundle");
  if (Array.isArray(bundle.stylePresets) && bundle.stylePresets.length > 0) {
    saveCachedStylePresets(bundle.stylePresets, cwd);
  }
  const manifestPath = path12.join(cwd, SYNC_MANIFEST_FILENAME);
  const prevManifestDoc = readJsonIfExists(manifestPath);
  const sameOriginSync = !prevManifestDoc?.serverUrl || normalizeServerOrigin(prevManifestDoc.serverUrl) === params.auth.baseUrl;
  const prevManifest = sameOriginSync ? prevManifestDoc?.hashes ?? {} : {};
  const nextManifest = { ...prevManifest };
  const updatedFiles = [];
  const preservedLocalEdits = [];
  const backedUpOnForce = [];
  const backupStamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/gu, "-");
  for (const file of bundle.files) {
    const cleanRel = file.relPath.replace(/\\/gu, "/").replace(/^\/+/u, "");
    if (!cleanRel || cleanRel.includes("..") || !cleanRel.startsWith(".agents/")) continue;
    const absTarget = path12.resolve(cwd, cleanRel);
    if (!absTarget.startsWith(path12.resolve(cwd, ".agents"))) continue;
    const remoteBuf = file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content, "utf8");
    const remoteHash = sha256Hex(remoteBuf);
    if (fs12.existsSync(absTarget)) {
      const localBuf = fs12.readFileSync(absTarget);
      const localHash = sha256Hex(localBuf);
      if (localHash === remoteHash) {
        nextManifest[cleanRel] = remoteHash;
        continue;
      }
      const prevSyncedHash = prevManifest[cleanRel];
      if (!params.force && prevSyncedHash && localHash !== prevSyncedHash) {
        preservedLocalEdits.push(cleanRel);
        continue;
      }
      if (params.force && prevSyncedHash && localHash !== prevSyncedHash) {
        const backupAbs = path12.join(cwd, ".agents", ".local-backups", backupStamp, cleanRel.replace(/^\.agents\//u, ""));
        fs12.mkdirSync(path12.dirname(backupAbs), { recursive: true });
        fs12.writeFileSync(backupAbs, localBuf);
        backedUpOnForce.push(cleanRel);
      }
    }
    fs12.mkdirSync(path12.dirname(absTarget), { recursive: true });
    fs12.writeFileSync(absTarget, remoteBuf);
    nextManifest[cleanRel] = remoteHash;
    updatedFiles.push(cleanRel);
  }
  fs12.writeFileSync(
    manifestPath,
    JSON.stringify({ serverUrl: params.auth.baseUrl, syncedAt: bundle.generatedAt, hashes: nextManifest }, null, 2),
    "utf8"
  );
  const syncedBridgeDist = path12.join(cwd, ".agents", "skills", "drama-plus-bridge", "runtime", "drama-bridge.mjs");
  const rootBridgeMjs = path12.join(cwd, "drama-bridge.mjs");
  if (fs12.existsSync(syncedBridgeDist) && fs12.existsSync(rootBridgeMjs)) {
    try {
      fs12.copyFileSync(syncedBridgeDist, rootBridgeMjs);
      fs12.chmodSync(rootBridgeMjs, 493);
    } catch {
    }
  }
  return {
    serverUrl: params.auth.baseUrl,
    syncedFiles: updatedFiles.length,
    totalServerFiles: bundle.files.length,
    stylePresetCount: bundle.stylePresets?.length ?? 0,
    preservedLocalEdits,
    ...backedUpOnForce.length ? { backedUpOnForce } : {}
  };
}
var STAGE_TO_DIR = {
  novel: "01-script",
  assets: "02-assets",
  storyboard: "03-storyboard"
};
function isLocalBridgeServerUrl2(rawUrl) {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/gu, "");
    return h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "::1" || h.endsWith(".local");
  } catch {
    return false;
  }
}
async function pushLocalSkillToServer(params) {
  if (!isLocalBridgeServerUrl2(params.auth.baseUrl)) {
    throw new Error(
      `线上环境（${params.auth.baseUrl}）已禁止通过 Agent 修改或推送 Skill！仅允许本地开发环境通过 Agent 修改；线上仅支持在网页端选择、查看与手动点击「编辑」。`
    );
  }
  const cwd = params.cwd ?? process.cwd();
  const stageDir = STAGE_TO_DIR[params.stage];
  if (!stageDir) throw new Error(`无效阶段 ${String(params.stage)}（可选：novel / assets / storyboard）`);
  const localDir = path12.resolve(cwd, ".agents", "skills", stageDir, params.skillId);
  if (!fs12.existsSync(localDir) || !fs12.existsSync(path12.join(localDir, "SKILL.md"))) {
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
    const skillMd = fs12.readFileSync(path12.join(localDir, "SKILL.md"), "utf8");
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
  const manifestPath = path12.join(cwd, SYNC_MANIFEST_FILENAME);
  const manifest = readJsonIfExists(manifestPath) ?? { hashes: {} };
  const sameOrigin = !manifest.serverUrl || normalizeServerOrigin(manifest.serverUrl) === params.auth.baseUrl;
  const hashes = sameOrigin ? manifest.hashes ?? {} : {};
  const walkPush = async (dir, relPrefix) => {
    for (const ent of fs12.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".backup.json" || ent.name === ".DS_Store" || ent.name === "__pycache__") continue;
      const abs = path12.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        await walkPush(abs, rel);
      } else if (ent.isFile() && /\.(?:md|txt|json|ya?ml|mjs|cjs|js|py|ts|sh)$/iu.test(ent.name)) {
        const content = fs12.readFileSync(abs, "utf8");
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
  fs12.writeFileSync(manifestPath, JSON.stringify({ ...manifest, serverUrl: params.auth.baseUrl, hashes }, null, 2), "utf8");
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
  const baseName = path12.basename(q);
  const hit = novels.find((n) => n.fileName === q || n.fileName === baseName || n.title === q || n.relPath === q) ?? novels.find((n) => n.title.includes(q) || n.fileName.includes(q));
  if (!hit) {
    throw new Error(`线上小说库未找到「${q}」。当前已有小说：${novels.map((n) => n.fileName).join("、") || "无"}`);
  }
  const res = await fetchBridgeJson(
    params.auth,
    `/drama-skills/novels/${encodeURIComponent(hit.fileName)}/content`
  );
  const outDir = path12.resolve(params.cwd ?? process.cwd(), "data", "agy-studio", "novels");
  fs12.mkdirSync(outDir, { recursive: true });
  const localPath = path12.join(outDir, res.fileName);
  fs12.writeFileSync(localPath, res.content, "utf8");
  return { fileName: res.fileName, localPath, charCount: hit.charCount };
}
async function pushNovelToServer(params) {
  const abs = path12.resolve(params.filePath);
  const content = fs12.readFileSync(abs);
  const form = new FormData();
  form.append("file", new Blob([content], { type: "text/plain;charset=utf-8" }), path12.basename(abs));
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
function createStandalonePatchTransport(auth) {
  return {
    getJson: (apiPath) => fetchBridgeJson(auth, apiPath),
    patchChanges: (projectId, payload) => fetchBridgeJson(auth, `/script-video/projects/${encodeURIComponent(projectId)}/changes`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    })
  };
}
async function pullProjectStandalone(params) {
  const rawList = await listRemoteProjectsStandalone(params.auth);
  const hit = rawList.find((p) => p.id === params.projectQuery || p.title === params.projectQuery);
  const targetId = hit?.id || params.projectQuery;
  const project = await fetchBridgeJson(params.auth, `/script-video/projects/${encodeURIComponent(targetId)}`);
  fs13.mkdirSync(params.workDir, { recursive: true });
  const pipelineDir = path13.join(params.workDir, "storyboard-out", "_pipeline");
  fs13.mkdirSync(pipelineDir, { recursive: true });
  const scriptChunks = project.episodes.filter((ep) => Boolean(ep.script?.trim() || ep.confirmedScript?.trim())).sort((a, b) => (a.number ?? 0) - (b.number ?? 0)).map((ep, idx) => {
    const num = ep.number ?? idx + 1;
    const text = ep.script?.trim() || ep.confirmedScript?.trim() || "";
    const cleanTitle = (ep.title || `第${num}集`).replace(/^第\d+集[·：:\s]*/u, "");
    return /^第\d+集[：:]/u.test(text) ? text : `第${num}集：${cleanTitle}
${text}`;
  });
  const episodesInputPath = path13.join(params.workDir, "episodes-input.md");
  fs13.writeFileSync(episodesInputPath, `${scriptChunks.join("\n\n")}
`, "utf8");
  const styleProfile = deriveStoryboardStyleProfile(project.settings?.stylePreset);
  const items = project.assets.filter((a) => a.kind !== "audio" && a.name?.trim()).map((a) => {
    const isCrowd = Boolean(a.isCrowd);
    const kind = isCrowd ? "crowd" : a.kind;
    return {
      name: a.name.trim(),
      kind,
      isCrowd,
      hasImage: Boolean(a.image?.trim() || a.images && a.images.length > 0),
      hasVoice: a.kind === "character" ? isCrowd || Boolean(a.voiceAudio?.url?.trim()) || a.voiceMode === "model" : true,
      visualCue: (a.imagePrompt || "").replace(/\s+/gu, " ").trim().slice(0, 72),
      spatialRef: extractAssetSpatialReferenceSummary(kind, a.imagePrompt),
      ...Array.isArray(a.sourceEpisodes) ? { sourceEpisodes: a.sourceEpisodes } : {}
    };
  });
  const whitelistJsonPath = path13.join(pipelineDir, "project_assets_whitelist.json");
  const briefMdPath = path13.join(pipelineDir, "project_assets_brief.md");
  fs13.writeFileSync(whitelistJsonPath, JSON.stringify({
    projectId: project.id,
    projectTitle: project.title,
    total: items.length,
    styleProfile,
    assets: items
  }, null, 2), "utf8");
  const epBriefFiles = writePerEpisodeAssetBriefs({
    pipelineDir,
    projectTitle: project.title,
    styleProfile,
    items,
    episodes: project.episodes
  });
  fs13.writeFileSync(
    briefMdPath,
    formatProjectAssetsBriefMarkdown({
      projectTitle: project.title,
      styleProfile,
      items,
      hasPerEpisodeBriefs: epBriefFiles.length > 0
    }),
    "utf8"
  );
  const liveSnap = writeLiveProjectSnapshotFiles({
    project,
    workDir: params.workDir,
    syncLocalEpisodeFiles: params.syncLocalEpisodeFiles
  });
  return {
    projectId: project.id,
    projectTitle: project.title,
    styleName: styleProfile.name,
    episodeCount: scriptChunks.length,
    assetCount: items.length,
    totalCards: liveSnap.totalCards,
    videoCards: liveSnap.videoCards,
    missingImages: items.filter((i) => !i.hasImage).length,
    missingVoices: items.filter((i) => i.kind === "character" && !i.hasVoice).length,
    episodesInputPath,
    whitelistJsonPath,
    briefMdPath,
    liveSnapshotPath: liveSnap.liveSnapshotPath,
    ...liveSnap.syncedLocalEpisodes.length ? { syncedLocalEpisodes: liveSnap.syncedLocalEpisodes } : {}
  };
}
async function pushPackStandalone(params) {
  const absPack = path13.resolve(params.packPath);
  const rawText = fs13.readFileSync(absPack, "utf8");
  const rawObj = filterDramaPackEpisodesInput(JSON.parse(rawText), params.episodesFilter);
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
      const stylePayload = matchedRemoteStyle ?? (typeof desiredStyle === "object" && desiredStyle?.name ? { id: `custom-${randomUUID4()}`, name: desiredStyle.name, prefix: desiredStyle.prefix || "" } : void 0);
      const created = await fetchBridgeJson(params.auth, "/script-video/projects", {
        method: "POST",
        body: JSON.stringify({ title, ...stylePayload ? { stylePreset: stylePayload } : {} })
      });
      targetId = created.id;
    }
  }
  if (validated.assets.length > 0 && validated.episodes.length === 0) {
    const form = new FormData();
    form.append("file", new Blob([rawText], { type: "application/json" }), path13.basename(absPack));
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
        byNum.set(num, { title: ep.title || `第${num}集`, script: ep.script?.trim() || ep.confirmedScript?.trim() || "" });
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
  const exists = fs13.existsSync(workDir);
  if (!exists) return { workDir, exists: false };
  const files = fs13.readdirSync(workDir);
  const winDir = path13.join(workDir, "windows");
  const epSrcDir = path13.join(workDir, "episodes_src");
  const sbDir = path13.join(workDir, "storyboard-out");
  const rawAssetsDir = path13.join(workDir, "assets-raw");
  const totalWindows = fs13.existsSync(winDir) ? fs13.readdirSync(winDir).filter((f) => /^win_\d+\.txt$/u.test(f)).length : 0;
  const plannedWindows = files.filter((f) => /^win_\d+_plan\.json$/u.test(f)).length;
  const totalEpSlices = fs13.existsSync(epSrcDir) ? fs13.readdirSync(epSrcDir).filter((f) => /^ep\d+\.txt$/u.test(f)).length : 0;
  const finishedScriptEps = files.filter((f) => /^ep\d+\.md$/u.test(f)).sort();
  const finishedAssetBatches = fs13.existsSync(rawAssetsDir) ? fs13.readdirSync(rawAssetsDir).filter((f) => f.endsWith(".json")).sort() : [];
  const finishedStoryboards = fs13.existsSync(sbDir) ? fs13.readdirSync(sbDir).filter((f) => /^ep\d+.*_分镜导入包\.json$/u.test(f)).sort() : [];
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
      if (values.length === 0) flags.set(key, true);
      else {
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
  const num = (k) => {
    const v = str(k);
    return v !== void 0 ? Number.parseInt(v, 10) : void 0;
  };
  const bool = (k) => flags.get(k) === true || str(k) === "true";
  return {
    cmd: positional[0] || "help",
    positional: positional.slice(1),
    rawSubArgs: argv.slice(1),
    str,
    num,
    bool
  };
}
function defaultStudioDir(dramaName) {
  const safe = dramaName.trim().replace(/[\\/:*?"<>|]+/gu, "_");
  return path14.resolve(process.cwd(), "data", "agy-studio", safe);
}
async function main() {
  const { cmd, positional, rawSubArgs, str, num, bool } = parseCliArgs(process.argv.slice(2));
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
    const workDir = str("work-dir") ? path14.resolve(str("work-dir")) : drama ? defaultStudioDir(drama) : "";
    if (!workDir) throw new Error("请提供 --work-dir <dir> 或 --drama <剧名>");
    console.log(JSON.stringify(inspectStandaloneStudioProgress(workDir), null, 2));
    return;
  }
  if (cmd === "chunk-novel") {
    let novelFile = str("novel");
    const drama = str("drama");
    if (!novelFile || !drama) throw new Error("用法：chunk-novel --novel <小说.txt> --drama <剧名> [--work-dir <dir>] [--chapter-start 1 --chapter-end 28]");
    if (!fs14.existsSync(path14.resolve(novelFile))) {
      const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth();
      if (auth) {
        const pulled = await pullNovelFromServer({ auth, novelQuery: novelFile });
        novelFile = pulled.localPath;
      }
    }
    const workDir = str("work-dir") ? path14.resolve(str("work-dir")) : defaultStudioDir(drama);
    const text = fs14.readFileSync(path14.resolve(novelFile), "utf8");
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
    const workDir = str("work-dir") ? path14.resolve(str("work-dir")) : drama ? defaultStudioDir(drama) : "";
    if (!workDir) throw new Error("用法：slice-windows --work-dir <dir>（或 --drama <剧名>）");
    console.log(JSON.stringify({ workDir, ...slicePlannedWindows(workDir) }, null, 2));
    return;
  }
  const maybeFetchStyles = async () => {
    const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth();
    if (!auth) return void 0;
    const styles = await listRemoteStylesStandalone(auth).catch(() => void 0);
    if (styles?.length) saveCachedStylePresets(styles);
    return styles;
  };
  if (cmd === "validate-script") {
    delegateToWorkspaceSkillScript({
      stageFolder: "01-script",
      preferredSkillIds: [str("skill"), "female-novel-to-script", "novel-to-standard-script"],
      scriptName: "validate_script.mjs",
      rawArgs: rawSubArgs
    });
  }
  if (cmd === "export-script-bundle") {
    delegateToWorkspaceSkillScript({
      stageFolder: "01-script",
      preferredSkillIds: [str("skill"), "female-novel-to-script", "novel-to-standard-script"],
      scriptName: "export_bundle.mjs",
      rawArgs: rawSubArgs
    });
  }
  if (cmd === "compile-assets") {
    await maybeFetchStyles();
    delegateToWorkspaceSkillScript({
      stageFolder: "02-assets",
      preferredSkillIds: [str("skill"), "drama-asset-pack"],
      scriptName: "compile_and_pack.mjs",
      rawArgs: rawSubArgs
    });
  }
  if (cmd === "split-series") {
    const preferred = str("profile") === "fengzi" ? "fengzi-storyboard-pack" : "female-storyboard-pack";
    delegateToWorkspaceSkillScript({
      stageFolder: "03-storyboard",
      preferredSkillIds: [str("skill"), preferred, "fengzi-storyboard-pack"],
      scriptName: "split_and_index_series.mjs",
      rawArgs: rawSubArgs
    });
  }
  if (cmd === "qc-storyboard") {
    const preferred = str("profile") === "fengzi" ? "fengzi-storyboard-pack" : "female-storyboard-pack";
    delegateToWorkspaceSkillScript({
      stageFolder: "03-storyboard",
      preferredSkillIds: [str("skill"), preferred, "fengzi-storyboard-pack"],
      scriptName: "qc_and_pack.mjs",
      rawArgs: rawSubArgs
    });
  }
  if (cmd === "multi-chat") {
    const preferred = str("profile") === "fengzi" ? "fengzi-storyboard-pack" : "female-storyboard-pack";
    delegateToWorkspaceSkillScript({
      stageFolder: "03-storyboard",
      preferredSkillIds: [str("skill"), preferred, "fengzi-storyboard-pack"],
      scriptName: "multi_chat_orchestrator.mjs",
      rawArgs: rawSubArgs
    });
  }
  if (cmd === "pack-stage1") {
    const drama = str("drama");
    const style = str("style");
    if (!drama || !style) throw new Error("用法：pack-stage1 --drama <剧名> --style <画风名或value> [--work-dir <dir>] [--script <剧本.md>]");
    const extraStyles = await maybeFetchStyles();
    const workDir = str("work-dir") ? path14.resolve(str("work-dir")) : defaultStudioDir(drama);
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
  if (cmd === "pack-stage2") {
    const drama = str("drama");
    const assetsPath = str("assets");
    if (!drama || !assetsPath) {
      throw new Error("用法：pack-stage2 --drama <剧名> --assets <资产JSON文件或目录> [--style <画风名或value>] [--script <标准剧本.md>] [--work-dir <dir>]");
    }
    const extraStyles = str("style") ? await maybeFetchStyles() : void 0;
    const workDir = str("work-dir") ? path14.resolve(str("work-dir")) : defaultStudioDir(drama);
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
  if (cmd === "pack-stage3") {
    const drama = str("drama");
    const merged = str("merged");
    if (!drama || !merged) throw new Error("用法：pack-stage3 --drama <剧名> --merged <merged-pack.json> [--style <画风>] [--work-dir <dir>]");
    const extraStyles = str("style") ? await maybeFetchStyles() : void 0;
    const workDir = str("work-dir") ? path14.resolve(str("work-dir")) : defaultStudioDir(drama);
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
    if (!proj) throw new Error("用法：pull-project --project <projectId或剧名> [--work-dir <dir>] [--sync-local]");
    const auth = await requireActiveBridgeAuth(authOpts());
    const workDir = str("work-dir") ? path14.resolve(str("work-dir")) : defaultStudioDir(proj);
    console.log(JSON.stringify(await pullProjectStandalone({
      auth,
      projectQuery: proj,
      workDir,
      syncLocalEpisodeFiles: bool("sync-local")
    }), null, 2));
    return;
  }
  if (cmd === "push-pack") {
    const pack = str("pack");
    if (!pack) throw new Error("用法：push-pack --pack <xxx.drama-pack.json> [--project <id或剧名> | --create --title <剧名>] [--episodes <1,2-4>]");
    const auth = await requireActiveBridgeAuth(authOpts());
    console.log(JSON.stringify(await pushPackStandalone({
      auth,
      packPath: pack,
      projectId: str("project"),
      createNew: bool("create") || !str("project"),
      projectTitle: str("title"),
      episodesFilter: str("episodes") || str("episode")
    }), null, 2));
    return;
  }
  if (await dispatchLivePatchCliCommand({
    cmd,
    getTransport: async () => createStandalonePatchTransport(await requireActiveBridgeAuth(authOpts())),
    defaultStudioDir,
    str,
    num,
    bool
  })) {
    return;
  }
  console.log([
    "drama-bridge 零依赖纯 Node 通信与打包底座（各流派校验/编译规则已完全解耦至各 Skill 自带 scripts/*.mjs）：",
    "  bind --server <URL> [--code <绑定码> | --token <接入码>]   绑定站点并自动拉取全部规则与执行脚本",
    "  sync [--force]                                             拉取线上最新三阶段 Skill、scripts/*.mjs 与画风预设",
    '  push-skill --stage <novel|assets|storyboard> --id <id> [--as-copy --name "<名>"] 将修改的规则或脚本推回线上',
    "  novels | pull-novel --novel <名> | push-novel --file <txt> 查看/拉取/上传小说原文",
    "  styles | projects | status --drama <剧名>                  查看实时画风、项目列表与磁盘断点进度",
    "  chunk-novel --novel <txt或书名> --drama <剧名>             0-Token 小说拆章建窗",
    "  slice-windows --drama <剧名>                               合并注册表并物理切出单集原文 episodes_src/",
    "  pack-stage1 --drama <剧名> --style <画风>                  产出 01_剧本包.drama-pack.json",
    "  pack-stage2 --drama <剧名> --assets <json/dir>             通用零塞词原样直通产出 02_资产包.drama-pack.json",
    "  pull-project --project <id或剧名>                          拉取定稿剧本 + 真实资产白名单",
    "  pack-stage3 --drama <剧名> --merged <merged.json>          产出 03_分镜包.drama-pack.json",
    "  pull-project --project <id或剧名> [--sync-local]            拉取最新定稿剧本、真实资产白名单与分镜/视频实时快照",
    "  inspect-episode --project <id或剧名> --episode <集号>       实时查看单集最新剧本、各段分镜词与已生成视频保护状态",
    "  patch-script / patch-asset / patch-card                    单集剧本 / 单资产 / 单段分镜精准局部写回（零重置、保视频）",
    "  push-pack --pack <json> [--project <id> | --create]        一键直推新建或无损增量导入小李短剧",
    "  (兼容转发：validate-script / export-script-bundle / compile-assets / split-series / qc-storyboard 动态转发至本地对应 Skill scripts/*.mjs)"
  ].join("\n"));
}
main().catch((err) => {
  console.error(`[drama-bridge ERROR] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
