import { runAnalysisPipeline } from "./vendor/mma/js/pipeline/runAnalysisPipeline.js";
import { OsuFileParser } from "./vendor/mma/js/parser/osuFileParser.js";
import { convertSmSscToOsuText } from "./vendor/mma/js/parser/smSscToOsuConverter.js";
import { convertMcToOsuText } from "./vendor/mma/js/parser/mcToOsuConverter.js";
import { classifyCompanellaDifficulty } from "./vendor/mma/js/estimator/companellaEstimator.js";
import { applyCompanellaToMixedResult } from "./vendor/mma/js/estimator/mixedEstimator.js";

const $ = (id) => document.getElementById(id);

const SUPPORTED_EXTENSIONS = new Set(["osu", "sm", "ssc", "mc"]);
const COMPARE_ALGORITHMS = ["Sunny", "Daniel", "Azusa", "Roxy", "Polaris", "XDC1", "Proj7k", "Mixed"];

const state = {
  file: null,
  extension: "",
  fileName: "",
  rawText: "",
  osuText: "",
  result: null,
  graph: null,
  graphHoverIndex: -1,
  busy: false,
  pendingRun: false,
  runTimer: null,
  compareBusy: false,
  companellaPreload: "idle",
  preloadTimer: null,
};

const graphGeometry = {
  width: 0,
  height: 0,
  padLeft: 50,
  padRight: 18,
  padTop: 18,
  padBottom: 30,
};

function init() {
  const dropzone = $("dropzone");
  const fileInput = $("fileInput");

  const chooseFile = () => fileInput.click();

  dropzone.addEventListener("click", chooseFile);
  dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      chooseFile();
    }
  });

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) handleFile(file);
    fileInput.value = "";
  });

  for (const eventName of ["dragenter", "dragover"]) {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      event.stopPropagation();
      dropzone.classList.add("dragover");
    });
  }
  dropzone.addEventListener("dragleave", (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
  });
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dropzone.classList.remove("dragover");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) handleFile(file);
  });

  const controls = document.querySelector(".controls");
  const schedule = () => scheduleAnalyze();
  controls.addEventListener("change", (event) => {
    if (event.target === fileInput) return;
    updateConditionalFields();
    if (event.target && event.target.id === "algorithm") updateCompanellaAvailability();
    if (event.target && (event.target.id === "algorithm" || event.target.id === "companion")) {
      if (state.companellaPreload === "error") state.companellaPreload = "idle";
      scheduleCompanellaPreload();
    }
    schedule();
  });
  controls.addEventListener("input", (event) => {
    if (event.target === fileInput) return;
    if (event.target && ["rate", "customOd", "smDifficulty"].includes(event.target.id)) {
      schedule();
    }
  });

  $("analyzeButton").addEventListener("click", () => analyzeCurrentFile());
  $("compareButton").addEventListener("click", () => runComparison());

  $("graphCanvas").addEventListener("mousemove", handleGraphMove);
  $("graphCanvas").addEventListener("mouseleave", () => {
    state.graphHoverIndex = -1;
    $("graphTooltip").hidden = true;
    drawGraph();
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => drawGraph()).observe($("chartWrap"));
  } else {
    window.addEventListener("resize", () => drawGraph());
  }

  updateConditionalFields();
  updateCompanellaAvailability();
  scheduleCompanellaPreload(350);
}

function updateConditionalFields() {
  $("customOdField").hidden = $("odMode").value !== "custom";
  const ext = state.extension;
  $("smDifficultyField").hidden = !(ext === "sm" || ext === "ssc");
}

function updateCompanellaAvailability() {
  const algorithm = $("algorithm").value;
  const relevant = algorithm === "Mixed" || algorithm === "Companella";
  const companion = $("companion");
  companion.disabled = !relevant;
  companion.title = relevant
    ? "4K 谱面会运行 Companella；其他键数自动跳过"
    : "当前算法不使用 Companella";
}

function setCompanellaPreloadStatus(text) {
  const status = $("companellaPreloadStatus");
  if (!status) return;
  status.textContent = text;
  status.hidden = !text;
}

function scheduleCompanellaPreload(delay = 300) {
  if (state.preloadTimer) clearTimeout(state.preloadTimer);
  state.preloadTimer = setTimeout(() => {
    state.preloadTimer = null;
    preloadCompanellaModel();
  }, delay);
}

async function preloadCompanellaModel() {
  if (state.companellaPreload === "loading" || state.companellaPreload === "done") return;

  const algorithm = $("algorithm").value;
  const companion = $("companion");
  if (!companion || companion.disabled || !companion.checked) return;
  if (algorithm !== "Mixed" && algorithm !== "Companella") return;

  state.companellaPreload = "loading";
  setCompanellaPreloadStatus(" · 模型预加载中…");
  try {
    // 用有限数值触发一次轻量推理，让 ONNX Runtime、WASM 和模型会话提前完成初始化。
    // 这次推理的结果不参与任何估算，只用于预热缓存。
    await classifyCompanellaDifficulty({
      msdValues: {
        Overall: 1,
        Stream: 1,
        Jumpstream: 1,
        Handstream: 1,
        Stamina: 1,
        JackSpeed: 1,
        Chordjack: 1,
        Technical: 1,
      },
      interludeStar: 1,
      sunnyStar: 1,
    });
    state.companellaPreload = "done";
    setCompanellaPreloadStatus(" · 模型已预加载");
  } catch (error) {
    state.companellaPreload = "error";
    setCompanellaPreloadStatus(" · 预加载失败");
    console.warn("Companella preload failed:", error);
  }
}

function getExtension(name) {
  const dot = String(name).lastIndexOf(".");
  return dot >= 0 ? String(name).slice(dot + 1).toLowerCase() : "";
}

function looksLikeOsu(text) {
  return typeof text === "string" && text.includes("[HitObjects]") && /[\r\n]/.test(text);
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function formatNumber(value, digits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return number.toFixed(digits);
}

function formatPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${(number * 100).toFixed(1)}%`;
}

function formatTimeSeconds(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value < 0) return "—";
  const total = Math.round(value);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    return `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function resolveEffectiveOd(baseOd, odFlag) {
  const base = Number(baseOd);
  if (!Number.isFinite(base) || base < 0) {
    if (odFlag == null) return null;
    if (odFlag === "HR" || odFlag === "EZ") return null;
    const numeric = Number(odFlag);
    return Number.isFinite(numeric) ? numeric : null;
  }
  if (odFlag == null) return base;
  if (odFlag === "HR") return 6.462 + (0.715 * base);
  if (odFlag === "EZ") return -20.761 + (2.566 * base);
  const numeric = Number(odFlag);
  return Number.isFinite(numeric) ? numeric : base;
}

function setStatus(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.classList.toggle("busy", kind === "busy");
  el.classList.toggle("error", kind === "error");
}

function showError(message) {
  const el = $("errorBox");
  el.textContent = message;
  el.hidden = false;
}

function hideError() {
  const el = $("errorBox");
  el.hidden = true;
  el.textContent = "";
}

function setBusy(busy) {
  state.busy = busy;
  const hasFile = Boolean(state.file);
  $("analyzeButton").disabled = busy || !hasFile;
  $("compareButton").disabled = busy || !hasFile;
}

function showEmptyState(title = "还没有谱面", detail = "在左侧选择或拖入一个谱面文件，结果会显示在这里。") {
  $("resultArea").hidden = true;
  const empty = $("emptyState");
  empty.hidden = false;
  const heading = empty.querySelector("h2");
  const paragraphs = empty.querySelectorAll("p");
  if (heading) heading.textContent = title;
  if (paragraphs[0]) paragraphs[0].textContent = detail;
  if (paragraphs[1]) paragraphs[1].textContent = "所有计算都在你的浏览器本地完成，不会上传文件或结果。";
}

function clearGraph() {
  state.graph = null;
  state.graphHoverIndex = -1;
  const canvas = $("graphCanvas");
  const context = canvas.getContext("2d");
  if (context) context.clearRect(0, 0, canvas.width, canvas.height);
  const empty = $("graphEmpty");
  if (empty) empty.hidden = false;
  $("graphBadge").textContent = "无数据";
  $("graphTooltip").hidden = true;
}

function clearCompare() {
  $("compareBody").replaceChildren();
  $("compareBadge").textContent = "未运行";
}

function clearResult() {
  state.result = null;
  clearGraph();
  clearCompare();
  $("debugJson").textContent = "";
  showEmptyState();
}

async function handleFile(file) {
  const extension = getExtension(file.name);
  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    showError(`不支持的文件类型 .${extension || "?"}。支持 .osu / .sm / .ssc / .mc。`);
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    showError("文件超过 50MB，暂不处理。");
    return;
  }

  let text;
  try {
    text = await file.text();
  } catch (error) {
    showError(`读取文件失败：${error.message || error}`);
    return;
  }
  text = stripBom(text);
  if (!text.trim()) {
    showError("文件内容为空。");
    return;
  }

  state.file = file;
  state.extension = extension;
  state.fileName = file.name;
  state.rawText = text;
  state.osuText = "";
  state.result = null;
  state.compareBusy = false;
  $("fileName").textContent = `${file.name} · ${formatBytes(file.size)}`;
  $("fileBadge").textContent = extension.toUpperCase();
  $("smDifficultyField").hidden = !(extension === "sm" || extension === "ssc");
  $("analyzeButton").disabled = false;
  $("compareButton").disabled = false;
  hideError();
  clearResult();
  setStatus("正在读取并分析…", "busy");
  scheduleAnalyze(40);
}

function prepareOsuText() {
  const raw = state.rawText;
  if (!raw) throw new Error("没有读取到谱面内容。");

  if (state.extension === "osu") {
    if (!looksLikeOsu(raw)) throw new Error("不是有效的 .osu 谱面文本（缺少 [HitObjects]）。");
    return raw;
  }

  if (state.extension === "sm" || state.extension === "ssc") {
    if (looksLikeOsu(raw)) return raw;
    const difficulty = $("smDifficulty").value.trim() || null;
    const converted = convertSmSscToOsuText({
      text: raw,
      format: state.extension,
      difficulty,
    });
    if (!converted || !converted.osuText) throw new Error("Etterna 谱面转换失败。");
    return converted.osuText;
  }

  if (state.extension === "mc") {
    if (looksLikeOsu(raw)) return raw;
    const converted = convertMcToOsuText(raw);
    if (!converted || !converted.osuText) throw new Error("Malody .mc 谱面转换失败。");
    return converted.osuText;
  }

  throw new Error(`不支持的文件类型 ${state.extension}`);
}

function readOptions() {
  const rate = Number($("rate").value);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("倍速必须是大于 0 的数字。");
  }

  const odMode = $("odMode").value;
  let odFlag = null;
  if (odMode === "HR" || odMode === "EZ") {
    odFlag = odMode;
  } else if (odMode === "custom") {
    const customOd = Number($("customOd").value);
    if (!Number.isFinite(customOd)) throw new Error("自定义 OD 不是有效数字。");
    odFlag = customOd;
  }

  const cvtValue = $("cvtFlag").value;
  const cvtFlag = cvtValue === "none" ? null : cvtValue;

  return {
    algorithm: $("algorithm").value,
    rate,
    odFlag,
    cvtFlag,
    classicMod: $("classicMod").checked,
    forceSunnyReferenceHo: $("forceSunnyReferenceHo").checked,
    forceSunnyWindow: $("forceSunnyWindow").checked,
    enableAnalyzeLN: $("enableAnalyzeLN").checked,
    enableAlwaysShowLNDifficulty: $("enableAlwaysShowLNDifficulty").checked,
    extended: $("extendedEstimationRange").checked,
    withGraph: $("withGraph").checked,
    companion: $("companion").checked,
    etternaVersion: $("etternaVersion").value,
    companellaEtternaVersion: $("companellaEtternaVersion").value,
  };
}

function applySunnyWindow(pipeline, rework, estDiff, actualAlgorithm, options) {
  const sunnyWindow = pipeline.sunnyWindow;
  if (!sunnyWindow) return { rework, estDiff, lnStar: null };

  const windowParts = String(sunnyWindow.estDiff ?? "")
    .split("||")
    .map((part) => part.trim())
    .filter(Boolean);
  const lnPart = windowParts.length > 1 ? windowParts[windowParts.length - 1] : null;
  const lnStar = sunnyWindow.lnStar ?? null;

  const allow = rework?.unsupported !== true
    && actualAlgorithm !== "Proj7k"
    && (actualAlgorithm !== "XDC1"
      || Number(rework?.lnRatio) >= 0.15
      || options.enableAlwaysShowLNDifficulty === true);

  if (!lnPart || !allow) return { rework, estDiff, lnStar };

  const parts = String(estDiff ?? "")
    .split("||")
    .map((part) => part.trim())
    .filter(Boolean);
  const rcPart = parts[0] || "";
  const merged = rcPart ? `${rcPart} || ${lnPart}` : lnPart;

  let nextRework = rework;
  if (rework?.mixedCompanellaPlan) {
    nextRework = {
      ...rework,
      mixedCompanellaPlan: {
        ...rework.mixedCompanellaPlan,
        lnDifficulty: lnPart,
        lnRatio: 4e65,
      },
    };
  }

  return { rework: nextRework, estDiff: merged, lnStar };
}

async function analyzeOne(osuText, options) {
  const parser = new OsuFileParser(osuText);
  parser.process();
  const parsedData = parser.getParsedData();

  if (parsedData.status === "NotMania") {
    throw new Error("仅支持 osu!mania 谱面（Mode = 3）。");
  }
  if (parsedData.status === "Fail") {
    throw new Error("谱面解析失败。");
  }
  if (!parsedData.columns || parsedData.columns.length === 0) {
    throw new Error("谱面中没有音符。");
  }

  const columnCount = Number(parsedData.columnCount) || 0;
  if (!columnCount) {
    throw new Error("未能识别谱面键数（CircleSize）。");
  }

  const algorithm = options.algorithm;
  const wantsCompanella = options.companion === true
    && columnCount === 4
    && (algorithm === "Mixed" || algorithm === "Companella");

  const pipelineOptions = {
    speedRate: options.rate,
    odFlag: options.odFlag,
    cvtFlag: options.cvtFlag,
    withGraph: options.withGraph === true,
    forceSunnyReferenceHo: options.forceSunnyReferenceHo === true,
    forceSunnyWindow: options.forceSunnyWindow === true,
    enableAnalyzeLN: options.enableAnalyzeLN === true,
    enableAlwaysShowLNDifficulty: options.enableAlwaysShowLNDifficulty === true,
    display6kLevel: false,
    extendedEstimationRange: options.extended === true,
    withPattern: false,
    withEtterna: wantsCompanella,
    withInterlude: wantsCompanella,
    etternaVersion: options.etternaVersion,
    companellaEtternaVersion: options.companellaEtternaVersion,
    classicMod: options.classicMod === true,
    withPpMetrics: false,
  };

  const pipeline = await runAnalysisPipeline({
    rawText: osuText,
    estimatorAlgorithm: algorithm,
    options: pipelineOptions,
    parsed: parser,
  });

  const warnings = [];
  if (Array.isArray(pipeline.errors)) {
    for (const message of pipeline.errors) warnings.push(String(message));
  }

  let rework = pipeline.rework;
  if (!rework) throw new Error("估算器没有返回结果。");

  let estDiff = rework.estDiff;
  let numericDifficulty = rework.numericDifficulty;
  let actualAlgorithm = pipeline.actualEstimatorAlgorithm || algorithm;
  let lnStar = null;

  const sunnyWindowResult = applySunnyWindow(pipeline, rework, estDiff, actualAlgorithm, options);
  rework = sunnyWindowResult.rework;
  estDiff = sunnyWindowResult.estDiff;
  lnStar = sunnyWindowResult.lnStar;

  if (wantsCompanella) {
    try {
      const msdValues = pipeline.companellaEttResult?.values ?? pipeline.ettResult?.values;
      const companella = await classifyCompanellaDifficulty({
        msdValues,
        interludeStar: pipeline.interludeStar,
        sunnyStar: Number(rework.star),
      });

      if (algorithm === "Companella") {
        estDiff = companella.estDiff;
        numericDifficulty = companella.numericDifficulty;
        actualAlgorithm = "Companella";
      } else if (rework.mixedCompanellaPlan) {
        const applied = applyCompanellaToMixedResult({
          estDiff,
          numericDifficulty,
          numericDifficultyHint: rework.numericDifficultyHint,
          mixedCompanellaPlan: rework.mixedCompanellaPlan,
        }, companella);
        estDiff = applied.estDiff;
        numericDifficulty = applied.numericDifficulty;
        if (applied.companellaCapsule) actualAlgorithm = applied.companellaCapsule;
      }
    } catch (error) {
      warnings.push(`Companella 未生效：${error.message || error}`);
      if (algorithm === "Companella") actualAlgorithm = "Sunny";
    }
  } else if (algorithm === "Companella") {
    actualAlgorithm = "Sunny";
    warnings.push("Companella 仅在 4K 且启用 Companella 时运行；本次结果回退 Sunny。");
  }

  const starts = parsedData.noteStarts || [];
  let minStart = Infinity;
  let maxStart = -Infinity;
  for (const value of starts) {
    if (!Number.isFinite(value)) continue;
    if (value < minStart) minStart = value;
    if (value > maxStart) maxStart = value;
  }
  const durationS = Number.isFinite(minStart) && Number.isFinite(maxStart)
    ? (maxStart - minStart) / 1000
    : 0;

  const summary = pipeline.parsedSummary || {};
  const baseOd = Number(summary.od);
  const effectiveOd = resolveEffectiveOd(baseOd, options.odFlag);
  const result = {
    estDiff: estDiff == null ? "Unknown" : String(estDiff),
    numericDifficulty: Number.isFinite(Number(numericDifficulty)) ? Number(numericDifficulty) : null,
    star: Number(rework.star),
    lnRatio: Number(summary.lnRatio ?? rework.lnRatio) || 0,
    columnCount: Number(summary.columnCount) || columnCount,
    od: baseOd,
    effectiveOd,
    odFlag: options.odFlag,
    noteCount: parsedData.columns.length,
    durationS,
    metadata: summary.metadata || {},
    actualAlgorithm,
    graph: options.withGraph ? (rework.graph || null) : null,
    lnStar,
    warnings,
    companionRan: wantsCompanella,
    debug: {
      algorithm,
      actualAlgorithm,
      estDiff,
      numericDifficulty,
      star: rework.star,
      lnRatio: summary.lnRatio ?? rework.lnRatio,
      columnCount: summary.columnCount ?? columnCount,
      od: baseOd,
      effectiveOd,
      odFlag: options.odFlag,
      noteCount: parsedData.columns.length,
      durationS,
      lnStar,
      companionRan: wantsCompanella,
      options: pipelineOptions,
      pipelineErrors: pipeline.errors || [],
      warnings,
    },
  };

  return result;
}

function scheduleAnalyze(delay = 280) {
  if (!state.file) return;
  if (state.runTimer) clearTimeout(state.runTimer);
  state.runTimer = setTimeout(() => {
    state.runTimer = null;
    analyzeCurrentFile();
  }, delay);
}

async function analyzeCurrentFile() {
  if (!state.file) return;
  if (state.busy) {
    state.pendingRun = true;
    return;
  }

  state.busy = true;
  setBusy(true);
  setStatus("正在分析…", "busy");
  hideError();

  try {
    const osuText = prepareOsuText();
    state.osuText = osuText;
    const options = readOptions();
    const result = await analyzeOne(osuText, options);
    state.result = result;
    renderResult(result, options);
    setStatus(`分析完成 · ${options.algorithm}`, "");
  } catch (error) {
    state.result = null;
    clearResult();
    const message = error && error.message ? error.message : String(error);
    showError(message);
    setStatus("分析失败", "error");
    showEmptyState("分析失败", "请查看左侧的错误信息。");
  } finally {
    state.busy = false;
    setBusy(false);
    if (state.pendingRun) {
      state.pendingRun = false;
      scheduleAnalyze(20);
    }
  }
}

function renderEstimateLabel(text) {
  const container = $("estimateLabel");
  container.replaceChildren();
  const parts = String(text).split("||").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) {
    container.textContent = "—";
    return;
  }
  parts.forEach((part, index) => {
    if (index > 0) {
      const separator = document.createElement("span");
      separator.className = "label-sep";
      separator.textContent = "||";
      container.appendChild(separator);
    }
    const span = document.createElement("span");
    span.className = `label-part${index === 1 ? " ln" : ""}`;
    span.textContent = part;
    container.appendChild(span);
  });
}

function createMetric(label, value, hint = "") {
  const div = document.createElement("div");
  div.className = "metric";

  const labelEl = document.createElement("span");
  labelEl.className = "metric-label";
  labelEl.textContent = label;

  const valueEl = document.createElement("strong");
  valueEl.className = "metric-value";
  valueEl.textContent = value;

  div.append(labelEl, valueEl);
  if (hint) {
    const hintEl = document.createElement("span");
    hintEl.className = "metric-hint";
    hintEl.textContent = hint;
    div.appendChild(hintEl);
  }
  return div;
}

function renderResult(result, options) {
  $("emptyState").hidden = true;
  $("resultArea").hidden = false;

  renderEstimateLabel(result.estDiff);
  $("starValue").textContent = Number.isFinite(result.star) ? result.star.toFixed(2) : "—";
  $("numericValue").textContent = result.numericDifficulty === null
    ? "—"
    : formatNumber(result.numericDifficulty, 2);
  $("algorithmValue").textContent = result.actualAlgorithm || "—";

  const meta = result.metadata || {};
  const title = meta.Title || meta.title || state.fileName || "未知标题";
  const artist = meta.Artist || meta.artist || "";
  const version = meta.Version || meta.version || "";
  const creator = meta.Creator || meta.creator || "";
  const metaParts = [title, artist, version, creator].filter(Boolean);
  $("resultMetaLine").textContent = metaParts.join(" · ");

  const baseOd = Number(result.od);
  const effectiveOd = result.effectiveOd == null ? NaN : Number(result.effectiveOd);
  const hasEffectiveOd = Number.isFinite(effectiveOd);
  const baseOdText = Number.isFinite(baseOd) && baseOd >= 0 ? baseOd.toFixed(1) : "—";
  const odDisplay = hasEffectiveOd
    ? (result.odFlag == null
      ? effectiveOd.toFixed(1)
      : `${effectiveOd.toFixed(1)}（谱面 ${baseOdText}）`)
    : "—";

  const metrics = [
    ["键数", `${result.columnCount}K`],
    ["LN 占比", formatPercent(result.lnRatio)],
    ["OD", odDisplay],
    ["音符数", result.noteCount.toLocaleString("zh-CN")],
    ["时长", formatDuration(result.durationS)],
    ["输入类型", `${state.extension.toUpperCase()}${state.extension === "osu" ? "" : " → .osu"}`],
    ["倍速", `${options.rate.toFixed(2)}x`],
  ];
  if (result.lnStar !== null && Number.isFinite(Number(result.lnStar))) {
    metrics.push(["LN 星数", Number(result.lnStar).toFixed(2)]);
  }
  if (result.companionRan) {
    metrics.push(["Companella", "已运行"]);
  }

  const grid = $("metricGrid");
  grid.replaceChildren();
  for (const [label, value] of metrics) {
    grid.appendChild(createMetric(label, value));
  }

  const warnings = $("warningList");
  warnings.replaceChildren();
  for (const message of result.warnings) {
    const div = document.createElement("div");
    div.className = "warning";
    div.textContent = message;
    warnings.appendChild(div);
  }

  $("debugJson").textContent = JSON.stringify(result.debug, null, 2);

  clearCompare();
  updateGraph(result.graph);
}

function updateGraph(graph) {
  state.graph = graph;
  state.graphHoverIndex = -1;
  const hasGraph = graph
    && graph.times
    && graph.values
    && graph.times.length > 1
    && graph.values.length > 1;

  $("graphEmpty").hidden = hasGraph;
  $("graphBadge").textContent = hasGraph ? `${graph.times.length.toLocaleString("zh-CN")} 点` : "无数据";
  if (!hasGraph) {
    const canvas = $("graphCanvas");
    const context = canvas.getContext("2d");
    if (context) context.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  requestAnimationFrame(() => drawGraph());
}

function buildGraphPoints(graph) {
  const times = Array.from(graph.times);
  const values = Array.from(graph.values);
  const count = Math.min(times.length, values.length);
  if (count < 2) return { times: [], values: [] };

  const maxPoints = 3000;
  const step = Math.max(1, Math.ceil(count / maxPoints));
  const points = { times: [], values: [] };
  for (let index = 0; index < count; index += step) {
    const time = Number(times[index]);
    const value = Number(values[index]);
    if (!Number.isFinite(time) || !Number.isFinite(value)) continue;
    points.times.push(time);
    points.values.push(value);
  }
  const lastTime = Number(times[count - 1]);
  const lastValue = Number(values[count - 1]);
  if (Number.isFinite(lastTime) && Number.isFinite(lastValue)) {
    const lastPointTime = points.times[points.times.length - 1];
    if (lastPointTime !== lastTime) {
      points.times.push(lastTime);
      points.values.push(lastValue);
    }
  }
  return points;
}

function drawGraph() {
  const graph = state.graph;
  const canvas = $("graphCanvas");
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;

  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(2, Math.floor(rect.width));
  const height = Math.max(2, Math.floor(rect.height));
  if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
  }

  const context = canvas.getContext("2d");
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width, height);

  if (!graph || !graph.times || !graph.values) return;
  const allTimes = Array.from(graph.times);
  const allValues = Array.from(graph.values);
  const count = Math.min(allTimes.length, allValues.length);
  if (count < 2) return;

  const points = buildGraphPoints(graph);
  if (points.times.length < 2) return;

  const pad = graphGeometry;
  pad.width = width;
  pad.height = height;
  const plotLeft = pad.padLeft;
  const plotRight = width - pad.padRight;
  const plotTop = pad.padTop;
  const plotBottom = height - pad.padBottom;

  let xMin = points.times[0];
  let xMax = points.times[points.times.length - 1];
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const value of points.values) {
    if (value < yMin) yMin = value;
    if (value > yMax) yMax = value;
  }
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) return;
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return;
  if (yMax - yMin < 1e-9) {
    yMin -= 1;
    yMax += 1;
  }
  const yPad = (yMax - yMin) * 0.08;
  yMin -= yPad;
  yMax += yPad;

  const xOf = (time) => plotLeft + ((time - xMin) / (xMax - xMin)) * (plotRight - plotLeft);
  const yOf = (value) => plotBottom - ((value - yMin) / (yMax - yMin)) * (plotBottom - plotTop);

  const gridColor = "rgba(148, 163, 184, 0.12)";
  const textColor = "#7d8da7";
  context.lineWidth = 1;
  context.font = "11px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";

  for (let i = 0; i <= 4; i += 1) {
    const y = plotTop + ((plotBottom - plotTop) * i) / 4;
    context.beginPath();
    context.moveTo(plotLeft, y);
    context.lineTo(plotRight, y);
    context.strokeStyle = gridColor;
    context.stroke();
    const value = yMax - ((yMax - yMin) * i) / 4;
    context.fillStyle = textColor;
    context.textAlign = "right";
    context.textBaseline = "middle";
    context.fillText(formatNumber(value, 1), plotLeft - 8, y);
  }

  for (let i = 0; i <= 4; i += 1) {
    const x = plotLeft + ((plotRight - plotLeft) * i) / 4;
    context.beginPath();
    context.moveTo(x, plotTop);
    context.lineTo(x, plotBottom);
    context.strokeStyle = gridColor;
    context.stroke();
    const time = xMin + ((xMax - xMin) * i) / 4;
    context.fillStyle = textColor;
    context.textAlign = i === 0 ? "left" : (i === 4 ? "right" : "center");
    context.textBaseline = "top";
    context.fillText(formatTimeSeconds(time), x, plotBottom + 7);
  }

  const gradient = context.createLinearGradient(0, plotTop, 0, plotBottom);
  gradient.addColorStop(0, "rgba(98, 240, 209, 0.28)");
  gradient.addColorStop(1, "rgba(98, 240, 209, 0.01)");

  context.beginPath();
  context.moveTo(xOf(points.times[0]), plotBottom);
  for (let i = 0; i < points.times.length; i += 1) {
    context.lineTo(xOf(points.times[i]), yOf(points.values[i]));
  }
  context.lineTo(xOf(points.times[points.times.length - 1]), plotBottom);
  context.closePath();
  context.fillStyle = gradient;
  context.fill();

  context.beginPath();
  for (let i = 0; i < points.times.length; i += 1) {
    const x = xOf(points.times[i]);
    const y = yOf(points.values[i]);
    if (i === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.strokeStyle = "#62f0d1";
  context.lineWidth = 1.8;
  context.stroke();

  if (state.graphHoverIndex >= 0 && state.graphHoverIndex < count) {
    const time = Number(allTimes[state.graphHoverIndex]);
    const value = Number(allValues[state.graphHoverIndex]);
    if (Number.isFinite(time) && Number.isFinite(value) && time >= xMin && time <= xMax) {
      const x = xOf(time);
      const y = yOf(value);
      context.beginPath();
      context.moveTo(x, plotTop);
      context.lineTo(x, plotBottom);
      context.strokeStyle = "rgba(255, 209, 102, 0.55)";
      context.lineWidth = 1;
      context.stroke();
      context.beginPath();
      context.arc(x, y, 4, 0, Math.PI * 2);
      context.fillStyle = "#ffd166";
      context.fill();
      context.strokeStyle = "rgba(6, 10, 19, 0.9)";
      context.lineWidth = 2;
      context.stroke();
    }
  }
}

function handleGraphMove(event) {
  const graph = state.graph;
  if (!graph || !graph.times || !graph.values) return;
  const canvas = $("graphCanvas");
  const rect = canvas.getBoundingClientRect();
  const pad = graphGeometry;
  const x = event.clientX - rect.left;
  if (x < pad.padLeft || x > rect.width - pad.padRight) {
    state.graphHoverIndex = -1;
    $("graphTooltip").hidden = true;
    drawGraph();
    return;
  }

  const allTimes = Array.from(graph.times);
  const allValues = Array.from(graph.values);
  const count = Math.min(allTimes.length, allValues.length);
  if (count === 0) return;

  let xMin = Number(allTimes[0]);
  let xMax = Number(allTimes[count - 1]);
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) return;

  const plotLeft = pad.padLeft;
  const plotRight = rect.width - pad.padRight;
  const targetTime = xMin + ((x - plotLeft) / (plotRight - plotLeft)) * (xMax - xMin);

  let low = 0;
  let high = count - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (Number(allTimes[middle]) < targetTime) low = middle;
    else high = middle;
  }
  const lowDistance = Math.abs(Number(allTimes[low]) - targetTime);
  const highDistance = Math.abs(Number(allTimes[high]) - targetTime);
  const index = lowDistance <= highDistance ? low : high;
  state.graphHoverIndex = index;
  drawGraph();

  const time = Number(allTimes[index]);
  const value = Number(allValues[index]);
  const tooltip = $("graphTooltip");
  tooltip.textContent = `时间 ${formatTimeSeconds(time)}\n难度值 ${formatNumber(value, 2)}`;
  tooltip.hidden = false;
  const wrapRect = $("chartWrap").getBoundingClientRect();
  const localX = event.clientX - wrapRect.left;
  const localY = event.clientY - wrapRect.top;
  const tooltipWidth = tooltip.offsetWidth || 120;
  const tooltipHeight = tooltip.offsetHeight || 44;
  let left = localX + 14;
  if (left + tooltipWidth > wrapRect.width - 8) left = localX - tooltipWidth - 12;
  let top = localY - tooltipHeight - 10;
  if (top < 6) top = localY + 14;
  tooltip.style.left = `${Math.max(6, left)}px`;
  tooltip.style.top = `${Math.max(6, Math.min(top, wrapRect.height - tooltipHeight - 6))}px`;
}

async function runComparison() {
  if (!state.file || state.busy) return;
  const osuText = state.osuText || prepareOsuText();
  const baseOptions = {
    ...readOptions(),
    withGraph: false,
    companion: false,
    forceSunnyWindow: false,
  };

  state.compareBusy = true;
  state.busy = true;
  setBusy(true);
  setStatus("正在对比各算法…", "busy");
  $("compareBadge").textContent = "运行中";
  $("compareBody").replaceChildren();
  hideError();

  const rows = [];
  try {
    for (const algorithm of COMPARE_ALGORITHMS) {
      try {
        const result = await analyzeOne(osuText, { ...baseOptions, algorithm });
        rows.push({
          algorithm,
          estDiff: result.estDiff,
          star: result.star,
          numeric: result.numericDifficulty,
          actual: result.actualAlgorithm,
          notes: result.warnings.length ? result.warnings.join("；") : "",
        });
      } catch (error) {
        rows.push({
          algorithm,
          error: error && error.message ? error.message : String(error),
        });
      }
      renderCompareRows(rows);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    $("compareBadge").textContent = "已完成";
    setStatus(`对比完成 · ${rows.length} 个算法`, "");
  } catch (error) {
    showError(error && error.message ? error.message : String(error));
    setStatus("对比失败", "error");
    $("compareBadge").textContent = "失败";
  } finally {
    state.compareBusy = false;
    state.busy = false;
    setBusy(false);
    if (state.pendingRun) {
      state.pendingRun = false;
      scheduleAnalyze(20);
    }
  }
}

function renderCompareRows(rows) {
  const body = $("compareBody");
  body.replaceChildren();
  if (rows.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 6;
    td.className = "compare-empty";
    td.textContent = "对比尚无结果。";
    tr.appendChild(td);
    body.appendChild(tr);
    return;
  }

  for (const row of rows) {
    const tr = document.createElement("tr");
    const algorithmCell = document.createElement("td");
    algorithmCell.textContent = row.algorithm;
    tr.appendChild(algorithmCell);

    if (row.error) {
      const errorCell = document.createElement("td");
      errorCell.textContent = "失败";
      tr.appendChild(errorCell);
      for (let i = 0; i < 3; i += 1) {
        const td = document.createElement("td");
        td.textContent = "—";
        tr.appendChild(td);
      }
      const noteCell = document.createElement("td");
      noteCell.textContent = row.error;
      tr.appendChild(noteCell);
    } else {
      const labelCell = document.createElement("td");
      labelCell.textContent = row.estDiff;
      tr.appendChild(labelCell);

      const starCell = document.createElement("td");
      starCell.textContent = Number.isFinite(row.star) ? row.star.toFixed(2) : "—";
      tr.appendChild(starCell);

      const numericCell = document.createElement("td");
      numericCell.textContent = row.numeric === null ? "—" : formatNumber(row.numeric, 2);
      tr.appendChild(numericCell);

      const actualCell = document.createElement("td");
      actualCell.textContent = row.actual || "—";
      tr.appendChild(actualCell);

      const noteCell = document.createElement("td");
      noteCell.textContent = row.notes || "—";
      tr.appendChild(noteCell);
    }
    body.appendChild(tr);
  }
}

init();
