#!/usr/bin/env node

// .agents/skills/drama-plus-bridge/scripts/standalone-cli.ts
import fs8 from "node:fs";
import path8 from "node:path";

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
import fs4 from "node:fs";
import path4 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-style-and-schema.ts
import { createHash } from "node:crypto";
import fs3 from "node:fs";
import os from "node:os";
import path3 from "node:path";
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
    path3.join(cwd, ".drama-bridge-cache.json"),
    path3.join(os.homedir(), ".config", "drama-plus-bridge", "style-cache.json")
  ];
  for (const fp of candidates) {
    if (!fs3.existsSync(fp)) continue;
    try {
      const parsed = JSON.parse(fs3.readFileSync(fp, "utf8"));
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
  const localPath = path3.join(cwd, ".drama-bridge-cache.json");
  try {
    let existing = {};
    if (fs3.existsSync(localPath)) {
      existing = JSON.parse(fs3.readFileSync(localPath, "utf8"));
    }
    fs3.writeFileSync(localPath, JSON.stringify({ ...existing, updatedAt: (/* @__PURE__ */ new Date()).toISOString(), stylePresets: presets }, null, 2), "utf8");
  } catch {
  }
  try {
    const globalDir = path3.join(os.homedir(), ".config", "drama-plus-bridge");
    fs3.mkdirSync(globalDir, { recursive: true });
    fs3.writeFileSync(path3.join(globalDir, "style-cache.json"), JSON.stringify({ updatedAt: (/* @__PURE__ */ new Date()).toISOString(), stylePresets: presets }, null, 2), "utf8");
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
  fs4.mkdirSync(params.workDir, { recursive: true });
  const mergedScriptPath = params.scriptPath ? path4.resolve(params.scriptPath) : path4.join(params.workDir, `${params.dramaName}_标准剧本.md`);
  if (!params.scriptPath) {
    const epFiles = fs4.readdirSync(params.workDir).filter((f) => /^ep\d{3,4}\.md$/u.test(f)).sort((a, b) => a.localeCompare(b));
    if (!epFiles.length) throw new Error(`目录 ${params.workDir} 下未找到任何 epNNN.md 分集剧本文件`);
    const merged = epFiles.map((f) => fs4.readFileSync(path4.join(params.workDir, f), "utf8").trim()).filter(Boolean).join("\n\n") + "\n";
    fs4.writeFileSync(mergedScriptPath, merged, "utf8");
  }
  const episodes = parseStandardScriptEpisodes(fs4.readFileSync(mergedScriptPath, "utf8"));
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
  const packPath = params.outPackPath ? path4.resolve(params.outPackPath) : path4.join(params.workDir, `${params.dramaName}_01_剧本包.drama-pack.json`);
  fs4.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, mergedScriptPath, episodeCount: episodes.length, styleName: style.name };
}
var memberHash = (a) => createHash2("sha256").update(`${a.kind}:${normalizePackKey(a.assetIdentity || a.name)}`).digest("hex");
function loadRawAssetSpecs(absInput) {
  const rawItems = [];
  const loadJsonFile = (fp) => {
    const parsed = JSON.parse(fs4.readFileSync(fp, "utf8"));
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.assets) ? parsed.assets : [];
    for (const item of arr) if (item && typeof item === "object") rawItems.push(item);
  };
  if (fs4.statSync(absInput).isDirectory()) {
    for (const f of fs4.readdirSync(absInput).filter((n) => n.endsWith(".json")).sort()) {
      loadJsonFile(path4.join(absInput, f));
    }
  } else {
    loadJsonFile(absInput);
  }
  if (!rawItems.length) throw new Error(`未在 ${absInput} 中读取到任何有效资产项`);
  return rawItems;
}
function buildStandaloneStage2Pack(params) {
  const style = params.styleQuery?.trim() ? resolveStandaloneStylePreset(params.styleQuery, params.extraStyles) : void 0;
  const rawItems = loadRawAssetSpecs(path4.resolve(params.assetsInputPath));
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
  const candidateScript = params.scriptPath ? path4.resolve(params.scriptPath) : path4.join(params.workDir, `${params.dramaName}_标准剧本.md`);
  if (fs4.existsSync(candidateScript)) {
    for (const ep of parseStandardScriptEpisodes(fs4.readFileSync(candidateScript, "utf8"))) {
      const epAssets = assets.filter((a) => a.episodeNumbers?.includes(ep.number));
      if (epAssets.length > 0) {
        ready.push({ number: ep.number, digest: episodeAssetSourceDigest(ep.script.trim()), members: epAssets.map(memberHash) });
      }
    }
  }
  fs4.mkdirSync(params.workDir, { recursive: true });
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
  const packPath = params.outPackPath ? path4.resolve(params.outPackPath) : path4.join(params.workDir, `${params.dramaName}_02_资产包.drama-pack.json`);
  fs4.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, assetCount: assets.length, readyEpisodes: ready.length, styleName: style?.name ?? "Skill 原生直通" };
}
function buildStandaloneStage3Pack(params) {
  const absMerged = path4.resolve(params.mergedStoryboardPath);
  const rawList = [];
  if (fs4.statSync(absMerged).isDirectory()) {
    for (const f of fs4.readdirSync(absMerged).filter((n) => n.endsWith(".json")).sort()) {
      const obj = JSON.parse(fs4.readFileSync(path4.join(absMerged, f), "utf8"));
      if (Array.isArray(obj.episodes)) rawList.push(...obj.episodes);
      else rawList.push(obj);
    }
  } else {
    const raw = JSON.parse(fs4.readFileSync(absMerged, "utf8"));
    if (!Array.isArray(raw.episodes) || !raw.episodes.length) {
      throw new Error(`合并分镜文件 ${absMerged} 中未包含任何 episodes`);
    }
    rawList.push(...raw.episodes);
  }
  const scriptByNum = /* @__PURE__ */ new Map();
  for (const cand of [path4.join(params.workDir, "episodes-input.md"), path4.join(params.workDir, `${params.dramaName}_标准剧本.md`)]) {
    if (!fs4.existsSync(cand)) continue;
    for (const ep of parseStandardScriptEpisodes(fs4.readFileSync(cand, "utf8"))) {
      if (!scriptByNum.has(ep.number)) scriptByNum.set(ep.number, { title: ep.title, script: ep.script.trim() });
    }
  }
  let whitelistNames = null;
  let savedWhitelistStyle = null;
  const wlFile = path4.join(params.workDir, "storyboard-out", "_pipeline", "project_assets_whitelist.json");
  if (fs4.existsSync(wlFile)) {
    try {
      const wlRaw = JSON.parse(fs4.readFileSync(wlFile, "utf8"));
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
  fs4.mkdirSync(params.workDir, { recursive: true });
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
  const packPath = params.outPackPath ? path4.resolve(params.outPackPath) : path4.join(params.workDir, `${params.dramaName}_03_分镜包.drama-pack.json`);
  fs4.writeFileSync(packPath, JSON.stringify(validated, null, 2), "utf8");
  return { packPath, episodeCount: episodes.length, segmentCount };
}

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-project-ops.ts
import { randomUUID as randomUUID3 } from "node:crypto";
import fs7 from "node:fs";
import path7 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-remote-io.ts
import { createHash as createHash3, randomUUID as randomUUID2 } from "node:crypto";
import fs6 from "node:fs";
import path6 from "node:path";

// .agents/skills/drama-plus-bridge/scripts/lib/standalone-bridge-auth.ts
import { randomUUID } from "node:crypto";
import fs5 from "node:fs";
import os2 from "node:os";
import path5 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var DEFAULT_ONLINE_URL = "https://shuiqing.tech";
var LOCAL_CONFIG_FILENAME = ".drama-bridge.json";
var GLOBAL_CRED_PATH = path5.join(os2.homedir(), ".config", "drama-plus-bridge", "credentials.json");
var LEGACY_CUSTODY_SESSION = path5.join(os2.homedir(), ".cache", "drama-plus-custody", "session.json");
function resolvePackagedSkillConfigPath() {
  try {
    const scriptDir = path5.dirname(fileURLToPath2(import.meta.url));
    const candidate = path5.resolve(scriptDir, "..", LOCAL_CONFIG_FILENAME);
    return fs5.existsSync(candidate) ? candidate : null;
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
  if (!fs5.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs5.readFileSync(filePath, "utf8"));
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
  const cwdCfg = readJsonIfExists(path5.join(cwd, LOCAL_CONFIG_FILENAME));
  const skillCfgPath = !cwdCfg ? resolvePackagedSkillConfigPath() : null;
  const localCfg = cwdCfg ?? (skillCfgPath ? readJsonIfExists(skillCfgPath) : null);
  const globalCfg = readJsonIfExists(GLOBAL_CRED_PATH);
  const custodyPath = opts?.cookieFile || process.env.DRAMA_COOKIE_FILE || LEGACY_CUSTODY_SESSION;
  let legacyCfg = {};
  if (fs5.existsSync(custodyPath)) {
    const raw = fs5.readFileSync(custodyPath, "utf8").trim();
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
    sessionId: localProf?.sessionId || globalProf?.sessionId || legacyCfg.sessionId || randomUUID()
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
  const origin = normalizeServerOrigin(cfg.serverUrl);
  const profileEntry = {
    ...cfg,
    serverUrl: origin,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const localPath = path5.join(cwd, LOCAL_CONFIG_FILENAME);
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
  fs5.writeFileSync(localPath, `${JSON.stringify({ ...profileEntry, profiles: nextLocalProfiles }, null, 2)}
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
    fs5.mkdirSync(path5.dirname(GLOBAL_CRED_PATH), { recursive: true });
    fs5.writeFileSync(GLOBAL_CRED_PATH, `${JSON.stringify({ profiles: nextGlobalProfiles }, null, 2)}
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
    const tempAuth = { baseUrl, token: params.code.trim(), sessionId: randomUUID2() };
    const exchanged = await fetchBridgeJson(tempAuth, "/drama-skills/bridge/exchange", {
      method: "POST",
      body: JSON.stringify({ code: params.code.trim() })
    });
    finalToken = exchanged.token;
    username = exchanged.username || "";
    if (!defaultGroupId && exchanged.defaultGroupId) defaultGroupId = exchanged.defaultGroupId;
  } else if (finalToken) {
    const verifyAuth = { baseUrl, token: finalToken, sessionId: randomUUID2() };
    const status = await fetchBridgeJson(
      verifyAuth,
      "/drama-skills/bridge/token-status"
    );
    username = status.username || "";
    if (!defaultGroupId && status.defaultGroupId) defaultGroupId = status.defaultGroupId;
  } else {
    const probeAuth = { baseUrl, sessionId: randomUUID2() };
    await fetchBridgeJson(probeAuth, "/script-video/style-presets");
  }
  saveBridgeCredentials({
    serverUrl: baseUrl,
    ...finalToken ? { token: finalToken } : {},
    ...defaultGroupId ? { activeGroup: defaultGroupId } : {},
    ...username ? { username } : {},
    sessionId: randomUUID2()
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
  const manifestPath = path6.join(cwd, SYNC_MANIFEST_FILENAME);
  const prevManifestDoc = readJsonIfExists(manifestPath);
  const sameOriginSync = !prevManifestDoc?.serverUrl || normalizeServerOrigin(prevManifestDoc.serverUrl) === params.auth.baseUrl;
  const prevManifest = sameOriginSync ? prevManifestDoc?.hashes ?? {} : {};
  const nextManifest = { ...prevManifest };
  const updatedFiles = [];
  const preservedLocalEdits = [];
  for (const file of bundle.files) {
    const cleanRel = file.relPath.replace(/\\/gu, "/").replace(/^\/+/u, "");
    if (!cleanRel || cleanRel.includes("..") || !cleanRel.startsWith(".agents/")) continue;
    const absTarget = path6.resolve(cwd, cleanRel);
    if (!absTarget.startsWith(path6.resolve(cwd, ".agents"))) continue;
    const remoteBuf = file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content, "utf8");
    const remoteHash = sha256Hex(remoteBuf);
    if (fs6.existsSync(absTarget) && !params.force) {
      const localHash = sha256Hex(fs6.readFileSync(absTarget));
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
    fs6.mkdirSync(path6.dirname(absTarget), { recursive: true });
    fs6.writeFileSync(absTarget, remoteBuf);
    nextManifest[cleanRel] = remoteHash;
    updatedFiles.push(cleanRel);
  }
  fs6.writeFileSync(
    manifestPath,
    JSON.stringify({ serverUrl: params.auth.baseUrl, syncedAt: bundle.generatedAt, hashes: nextManifest }, null, 2),
    "utf8"
  );
  const syncedBridgeDist = path6.join(cwd, ".agents", "skills", "drama-plus-bridge", "runtime", "drama-bridge.mjs");
  const rootBridgeMjs = path6.join(cwd, "drama-bridge.mjs");
  if (fs6.existsSync(syncedBridgeDist) && fs6.existsSync(rootBridgeMjs)) {
    try {
      fs6.copyFileSync(syncedBridgeDist, rootBridgeMjs);
      fs6.chmodSync(rootBridgeMjs, 493);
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
  const localDir = path6.resolve(cwd, ".agents", "skills", stageDir, params.skillId);
  if (!fs6.existsSync(localDir) || !fs6.existsSync(path6.join(localDir, "SKILL.md"))) {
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
    const skillMd = fs6.readFileSync(path6.join(localDir, "SKILL.md"), "utf8");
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
  const manifestPath = path6.join(cwd, SYNC_MANIFEST_FILENAME);
  const manifest = readJsonIfExists(manifestPath) ?? { hashes: {} };
  const sameOrigin = !manifest.serverUrl || normalizeServerOrigin(manifest.serverUrl) === params.auth.baseUrl;
  const hashes = sameOrigin ? manifest.hashes ?? {} : {};
  const walkPush = async (dir, relPrefix) => {
    for (const ent of fs6.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".backup.json" || ent.name === ".DS_Store" || ent.name === "__pycache__") continue;
      const abs = path6.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        await walkPush(abs, rel);
      } else if (ent.isFile() && /\.(?:md|txt|json|ya?ml|mjs|cjs|js|py|ts|sh)$/iu.test(ent.name)) {
        const content = fs6.readFileSync(abs, "utf8");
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
  fs6.writeFileSync(manifestPath, JSON.stringify({ ...manifest, serverUrl: params.auth.baseUrl, hashes }, null, 2), "utf8");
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
  const baseName = path6.basename(q);
  const hit = novels.find((n) => n.fileName === q || n.fileName === baseName || n.title === q || n.relPath === q) ?? novels.find((n) => n.title.includes(q) || n.fileName.includes(q));
  if (!hit) {
    throw new Error(`线上小说库未找到「${q}」。当前已有小说：${novels.map((n) => n.fileName).join("、") || "无"}`);
  }
  const res = await fetchBridgeJson(
    params.auth,
    `/drama-skills/novels/${encodeURIComponent(hit.fileName)}/content`
  );
  const outDir = path6.resolve(params.cwd ?? process.cwd(), "data", "agy-studio", "novels");
  fs6.mkdirSync(outDir, { recursive: true });
  const localPath = path6.join(outDir, res.fileName);
  fs6.writeFileSync(localPath, res.content, "utf8");
  return { fileName: res.fileName, localPath, charCount: hit.charCount };
}
async function pushNovelToServer(params) {
  const abs = path6.resolve(params.filePath);
  const content = fs6.readFileSync(abs);
  const form = new FormData();
  form.append("file", new Blob([content], { type: "text/plain;charset=utf-8" }), path6.basename(abs));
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
  fs7.mkdirSync(params.workDir, { recursive: true });
  const pipelineDir = path7.join(params.workDir, "storyboard-out", "_pipeline");
  fs7.mkdirSync(pipelineDir, { recursive: true });
  const scriptChunks = project.episodes.filter((ep) => Boolean(ep.script?.trim() || ep.confirmedScript?.trim())).sort((a, b) => (a.number ?? 0) - (b.number ?? 0)).map((ep, idx) => {
    const num = ep.number ?? idx + 1;
    const text = ep.script?.trim() || ep.confirmedScript?.trim() || "";
    const cleanTitle = (ep.title || `第${num}集`).replace(/^第\d+集[·：:\s]*/u, "");
    return /^第\d+集[：:]/u.test(text) ? text : `第${num}集：${cleanTitle}
${text}`;
  });
  const episodesInputPath = path7.join(params.workDir, "episodes-input.md");
  fs7.writeFileSync(episodesInputPath, `${scriptChunks.join("\n\n")}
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
  const whitelistJsonPath = path7.join(pipelineDir, "project_assets_whitelist.json");
  const briefMdPath = path7.join(pipelineDir, "project_assets_brief.md");
  fs7.writeFileSync(whitelistJsonPath, JSON.stringify({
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
  fs7.writeFileSync(briefMdPath, `${briefLines.join("\n")}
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
  const absPack = path7.resolve(params.packPath);
  const rawText = fs7.readFileSync(absPack, "utf8");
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
      const stylePayload = matchedRemoteStyle ?? (typeof desiredStyle === "object" && desiredStyle?.name ? { id: `custom-${randomUUID3()}`, name: desiredStyle.name, prefix: desiredStyle.prefix || "" } : void 0);
      const created = await fetchBridgeJson(params.auth, "/script-video/projects", {
        method: "POST",
        body: JSON.stringify({ title, ...stylePayload ? { stylePreset: stylePayload } : {} })
      });
      targetId = created.id;
    }
  }
  if (validated.assets.length > 0 && validated.episodes.length === 0) {
    const form = new FormData();
    form.append("file", new Blob([rawText], { type: "application/json" }), path7.basename(absPack));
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
  const exists = fs7.existsSync(workDir);
  if (!exists) return { workDir, exists: false };
  const files = fs7.readdirSync(workDir);
  const winDir = path7.join(workDir, "windows");
  const epSrcDir = path7.join(workDir, "episodes_src");
  const sbDir = path7.join(workDir, "storyboard-out");
  const rawAssetsDir = path7.join(workDir, "assets-raw");
  const totalWindows = fs7.existsSync(winDir) ? fs7.readdirSync(winDir).filter((f) => /^win_\d+\.txt$/u.test(f)).length : 0;
  const plannedWindows = files.filter((f) => /^win_\d+_plan\.json$/u.test(f)).length;
  const totalEpSlices = fs7.existsSync(epSrcDir) ? fs7.readdirSync(epSrcDir).filter((f) => /^ep\d+\.txt$/u.test(f)).length : 0;
  const finishedScriptEps = files.filter((f) => /^ep\d+\.md$/u.test(f)).sort();
  const finishedAssetBatches = fs7.existsSync(rawAssetsDir) ? fs7.readdirSync(rawAssetsDir).filter((f) => f.endsWith(".json")).sort() : [];
  const finishedStoryboards = fs7.existsSync(sbDir) ? fs7.readdirSync(sbDir).filter((f) => /^ep\d+.*_分镜导入包\.json$/u.test(f)).sort() : [];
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
  return path8.resolve(process.cwd(), "data", "agy-studio", safe);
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
    const workDir = str("work-dir") ? path8.resolve(str("work-dir")) : drama ? defaultStudioDir(drama) : "";
    if (!workDir) throw new Error("请提供 --work-dir <dir> 或 --drama <剧名>");
    console.log(JSON.stringify(inspectStandaloneStudioProgress(workDir), null, 2));
    return;
  }
  if (cmd === "chunk-novel") {
    let novelFile = str("novel");
    const drama = str("drama");
    if (!novelFile || !drama) throw new Error("用法：chunk-novel --novel <小说.txt> --drama <剧名> [--work-dir <dir>] [--chapter-start 1 --chapter-end 28]");
    if (!fs8.existsSync(path8.resolve(novelFile))) {
      const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth();
      if (auth) {
        const pulled = await pullNovelFromServer({ auth, novelQuery: novelFile });
        novelFile = pulled.localPath;
      }
    }
    const workDir = str("work-dir") ? path8.resolve(str("work-dir")) : defaultStudioDir(drama);
    const text = fs8.readFileSync(path8.resolve(novelFile), "utf8");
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
    const workDir = str("work-dir") ? path8.resolve(str("work-dir")) : drama ? defaultStudioDir(drama) : "";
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
    const workDir = str("work-dir") ? path8.resolve(str("work-dir")) : defaultStudioDir(drama);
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
    const workDir = str("work-dir") ? path8.resolve(str("work-dir")) : defaultStudioDir(drama);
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
    const workDir = str("work-dir") ? path8.resolve(str("work-dir")) : defaultStudioDir(drama);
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
    const workDir = str("work-dir") ? path8.resolve(str("work-dir")) : defaultStudioDir(proj);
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
    "  push-pack --pack <json> [--project <id> | --create]        一键直推新建或无损增量导入小李短剧",
    "  (兼容转发：validate-script / export-script-bundle / compile-assets / split-series / qc-storyboard 动态转发至本地对应 Skill scripts/*.mjs)"
  ].join("\n"));
}
main().catch((err) => {
  console.error(`[drama-bridge ERROR] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
