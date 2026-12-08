import { themeKey, themeValues } from './theme-contract.js';
import { DESIGN_VARS } from '../block-design.js';
// Shared, dependency-free contract for the staged secure preview bridge.
// This file is the runtime half of packages/contracts/src/edit-bridge.ts. Keep
// the protocol string and message shapes in sync; the TypeScript contract is
// owned by the integrator and must not be edited from this stage.
export const PROTOCOL = 'slide-studio-edit/1';

export const EVENT_TYPES = Object.freeze([
  'ready', 'deckchange', 'layout', 'key', 'link.open', 'failure',
  'insert.pointer', 'insert.paste', 'edit.lint', 'theme.select', 'edit.layout', 'edit.intent', 'text.state', 'text.heading', 'toc.select', 'cover.intent', 'block.intent',
  'pointer',
]);

// Stage 1 only forwards presentation keys. Keep this an allowlist; do not
// silently turn the key event into an arbitrary shortcut transport.
// 発表者ビューの枠と投影用ウィンドウでは、一覧（o）とページ番号の入力（数字・Enter・Backspace）も親へ送る
export const HOST_KEYS = Object.freeze(['o', 'Enter', 'Backspace', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
export const KEY_ALLOWLIST = Object.freeze(['Escape', 'f', ...HOST_KEYS]);

// Navigation commands are the only operations in stage 1. No command accepts
// HTML, JavaScript, selectors, filesystem paths or an arbitrary remote URL.
export const COMMAND_METHODS = Object.freeze([
  'presentationKey', 'go', 'move', 'jump', 'goStage', 'resize', 'setFilter', 'theme.swap', 'finish', 'pageWheel', 'pointer.track', 'clicks.edges',
  'lint.inspect', 'theme.configure', 'theme.preview', 'theme.inspect', 'theme.mark', 'theme.gradient', 'edit.configure', 'edit.select', 'edit.hover', 'edit.designing', 'edit.measure', 'edit.locks', 'edit.issues', 'edit.markStep', 'text.begin', 'text.command', 'text.cellAt', 'edit.themeValues', 'edit.themePreview', 'cover.inspect', 'cover.configure', 'cover.select', 'block.configure', 'block.dropAt', 'block.clear', 'block.cancel',
]);

const MAX_SLIDES = 10000;
const MAX_STEPS = 100000;
const MAX_INDICES = 100000;
const MAX_DELTA = 100000;
const MAX_PAGE = 1000000;
// Stage 2 edit traffic is deliberately bounded: every layout/event is cloned,
// clipped and size-checked before it can reach the parent cache.
const MAX_EDIT_KEYS = 10000;
const MAX_EDIT_RECTS = 256;
const MAX_EDIT_RULES = 256;
const MAX_EDIT_COORD = 100000000;
const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;
const EDIT_LAYER_VALUES = Object.freeze(['1', '2', '3']);
const EDIT_ALIGN_VALUES = Object.freeze(['left', 'center', 'right']);

export function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isFiniteInteger(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isBoolean(value) {
  return value === true || value === false;
}

export function isSafeString(value, { allowEmpty = false, max = 4096 } = {}) {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.length > 0);
}

function safeDecode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

// The nonce lives only in the URL fragment, e.g. "#3/0&n=<nonce>". Removing it
// must leave the legacy page/step fragment byte-for-byte intact for authored
// deck scripts that run after the first head agent.
export function parseNonceFragment(hash) {
  if (typeof hash !== 'string') return { hash: '', nonce: null };
  if (!hash.startsWith('#')) return { hash, nonce: null };
  const parts = hash.slice(1).split('&');
  let nonce = null;
  const rest = [];
  for (const part of parts) {
    if (part.startsWith('n=')) {
      if (nonce === null) nonce = safeDecode(part.slice(2));
      continue;
    }
    rest.push(part);
  }
  if (nonce === null) return { hash, nonce: null };
  return { hash: rest.length ? `#${rest.join('&')}` : '', nonce };
}

export function stripNonceFromHash(hash) {
  return parseNonceFragment(hash).hash;
}

// "#{1-based page}/{step}&n=..." is the legacy hash plus an opaque nonce.
export function capabilityHash(index, step, nonce) {
  const page = isFiniteInteger(index, 0, MAX_PAGE) ? index + 1 : 1;
  const at = isFiniteInteger(step, 0, MAX_STEPS) ? step : 0;
  return `#${page}/${at}${nonce ? `&n=${encodeURIComponent(nonce)}` : ''}`;
}

export function createIdentity(deck, version, generation) {
  if (!isSafeString(deck) || !isSafeString(version) || !isSafeString(generation)) {
    throw new TypeError('invalid frame identity');
  }
  return { deck, version, generation };
}

export function validateIdentity(value, expected) {
  if (!isRecord(value)) return false;
  if (!isSafeString(value.deck) || !isSafeString(value.version) || !isSafeString(value.generation)) return false;
  if (!expected) return true;
  return value.deck === expected.deck
    && value.version === expected.version
    && value.generation === expected.generation;
}

export function makeHello(nonce) {
  if (!isSafeString(nonce)) throw new TypeError('invalid nonce');
  return { protocol: PROTOCOL, type: 'hello', nonce };
}

export function validateHello(value, expected = {}) {
  if (!isRecord(value)) return false;
  if (value.protocol !== PROTOCOL || value.type !== 'hello') return false;
  if (!isSafeString(value.nonce)) return false;
  if (expected.nonce != null && value.nonce !== expected.nonce) return false;
  if (expected.protocol != null && value.protocol !== expected.protocol) return false;
  return true;
}

function validSlide(value) {
  if (!isRecord(value)) return false;
  if (!isFiniteInteger(value.index, 0, MAX_SLIDES)) return false;
  if (!(value.page === null || isFiniteInteger(value.page, 0, MAX_PAGE))) return false;
  if (!isSafeString(value.id, { allowEmpty: true })) return false;
  if (!isSafeString(value.title, { allowEmpty: true, max: 65536 })) return false;
  if (!isBoolean(value.chapter) || !isBoolean(value.sectionStart)) return false;
  if (!isSafeString(value.group, { allowEmpty: true })) return false;
  if (!isFiniteInteger(value.maxStep, 0, MAX_STEPS)) return false;
  if (!Array.isArray(value.pdfMarks) || !value.pdfMarks.every(m => isFiniteInteger(m, 0, MAX_STEPS))) return false;
  if (value.cites !== undefined && (!Array.isArray(value.cites) || value.cites.length > 4096 || !value.cites.every(key => isSafeString(key, {max:4096})))) return false;
  if (value.figures !== undefined && (!Array.isArray(value.figures) || value.figures.length > 10000 || !value.figures.every(f => isRecord(f) && isSafeString(f.key, {max:4096}) && isFiniteInteger(f.steps, 0, MAX_STEPS)))) return false;
  if (value.stageNumbers !== undefined) {
    if (!Array.isArray(value.stageNumbers)) return false;
    if (!value.stageNumbers.every(n => isFiniteInteger(n, 0, MAX_STEPS))) return false;
  }
  return true;
}

export function validateSnapshot(value, expected) {
  if (!isRecord(value)) return false;
  if (!validateIdentity(value, expected)) return false;
  if (!isFiniteInteger(value.index, 0, MAX_SLIDES)) return false;
  if (!isFiniteInteger(value.step, 0, MAX_STEPS)) return false;
  if (!isFiniteInteger(value.maxStep, 0, MAX_STEPS)) return false;
  if (!Array.isArray(value.slides) || value.slides.length > MAX_SLIDES) return false;
  if (!value.slides.every(validSlide)) return false;
  if (typeof value.background !== 'string' || value.background.length > 512) return false;
  if (!isFiniteNumber(value.scale) || value.scale < 0 || value.scale > 1000) return false;
  if (value.hasReferences !== undefined && !isBoolean(value.hasReferences)) return false;
  if (value.pageInput !== undefined && (typeof value.pageInput !== 'string' || !/^[0-9]{0,6}$/.test(value.pageInput))) return false;
  if (value.overviewOpen !== undefined && !isBoolean(value.overviewOpen)) return false;
  if (value.sourceVersion !== undefined && !isSafeString(value.sourceVersion, { max: 4096 })) return false;
  if (value.stageAt !== undefined && !isFiniteInteger(value.stageAt, 0, MAX_STEPS)) return false;
  if (value.stageNumbers !== undefined) {
    if (!Array.isArray(value.stageNumbers)) return false;
    if (!value.stageNumbers.every(row => Array.isArray(row) && row.every(n => isFiniteInteger(n, 0, MAX_STEPS)))) return false;
  }
  return true;
}

// Return a fresh, plain copy so caller-owned objects cannot mutate the cache.
export function parseSnapshot(value, expected) {
  if (!validateSnapshot(value, expected)) return null;
  const snapshot = {
    deck: value.deck, version: value.version, generation: value.generation,
    index: value.index, step: value.step, maxStep: value.maxStep,
    background: value.background, scale: value.scale,
    slides: value.slides.map(s => {
      const slide = {
        index: s.index, page: s.page, id: s.id, title: s.title,
        chapter: s.chapter, group: s.group, sectionStart: s.sectionStart,
        maxStep: s.maxStep, pdfMarks: s.pdfMarks.slice(),
      };
      if (Array.isArray(s.figures)) slide.figures = s.figures.map(f => ({key:f.key, steps:f.steps}));
      if (Array.isArray(s.cites)) slide.cites = s.cites.slice();
      if (Array.isArray(s.stageNumbers)) slide.stageNumbers = s.stageNumbers.slice();
      return slide;
    }),
  };
  if (value.hasReferences !== undefined) snapshot.hasReferences = value.hasReferences;
  if (value.pageInput !== undefined) snapshot.pageInput = value.pageInput;
  if (value.overviewOpen !== undefined) snapshot.overviewOpen = value.overviewOpen;
  if (value.sourceVersion !== undefined) snapshot.sourceVersion = value.sourceVersion;
  if (value.stageAt !== undefined) snapshot.stageAt = value.stageAt;
  if (Array.isArray(value.stageNumbers)) {
    snapshot.stageNumbers = value.stageNumbers.map(row => row.slice());
  }
  return snapshot;
}

export function validateThemeName(name) {
  // A theme name is not a URL. It is encoded once by the content agent and
  // resolved against the fixed /theme/{name}.css content route.
  if (!isSafeString(name, { max: 256 })) return false;
  if (name === '.' || name === '..') return false;
  if (/[\u0000-\u001f\u007f/\\?#]/.test(name)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(name)) return false;
  return true;
}

export function isEditKey(value) {
  if (!isSafeString(value, { max: 4096 })) return false;
  // Source keys are opaque to the bridge, but never contain control bytes.
  return !/[\u0000-\u001f\u007f]/.test(value);
}

function validNullableKey(value) {
  return value === null || isEditKey(value);
}

function validEditLayer(value) {
  return EDIT_LAYER_VALUES.includes(value);
}

function validEditEnvelope(data) {
  return isRecord(data) && isSafeString(data.sourceVersion,{max:256}) && isFiniteInteger(data.sequence,1);
}
function validCoverState(state) {
  if (!isRecord(state) || !validateEditRect(state.rect) || !isRecord(state.values) || !isRecord(state.formats)) return false;
  if (!['left','top'].every(k => Number.isFinite(state[k]) && Math.abs(state[k]) <= MAX_EDIT_COORD)) return false;
  if (!['size','affSize'].every(k => isRecord(state.formats[k]) && Number.isFinite(state.formats[k].size) && state.formats[k].size > 0 && state.formats[k].size <= 10000 && isBoolean(state.formats[k].bold))) return false;
  return Object.entries(state.values).every(([k,v]) => {
    if (k === 'position') return ['bottom','left','right'].includes(v);
    if (k === 'font' || k === 'affFont') return ['','sans','serif','mono'].includes(v);
    if (k === 'bold' || k === 'affBold') return isBoolean(v);
    if (k === 'x' || k === 'y') return Number.isFinite(v) && Math.abs(v) <= MAX_EDIT_COORD;
    return ['size','affSize'].includes(k) && Number.isFinite(v) && v > 0 && v <= 10000;
  });
}
function validTextState(state) {
  if (state === null) return true;
  if (!isRecord(state) || !validateEditRect(state.rect) || !['left','center','right','justify','start','end'].includes(state.align)) return false;
  if (typeof state.html !== 'string' || state.html.length > 1000000 || !isRecord(state.colors) || !isRecord(state.format)) return false;
  return Object.keys(state.colors).length <= 5 && Object.values(state.colors).every(v=>typeof v==='string'&&v.length<=1024)
    && Number.isFinite(state.format.px) && state.format.px > 0 && state.format.px <= 10000 && isBoolean(state.format.bold) && isBoolean(state.format.italic);
}
function validBlockIntent(data) {
  if (!validEditEnvelope(data) || data.trusted !== true) return false;
  if (data.kind === 'layout') return true;
  if (data.kind === 'gesture') return isBoolean(data.active);
  if (data.kind === 'outside') return ['move','drop','cancel'].includes(data.phase) && isEditKey(data.key) && isRecord(data.point) && Number.isFinite(data.point.x) && Number.isFinite(data.point.y) && Math.abs(data.point.x)<100000 && Math.abs(data.point.y)<100000;
  if (data.kind === 'context') return isEditKey(data.key) && isRecord(data.point) && isFiniteNumber(data.point.x) && isFiniteNumber(data.point.y) && Math.abs(data.point.x) < 100000 && Math.abs(data.point.y) < 100000;
  if (data.kind === 'select') return isEditKey(data.key);
  if (data.kind === 'padded') return ['columns','box','text','image','fig','column'].includes(data.padKind) && (data.value===null || typeof data.value==='string' && /^-?[0-9.]+px(?: -?[0-9.]+px){0,3}$/.test(data.value));
  return data.kind === 'operation' && isEditKey(data.key) && ['setSize','setPad','setSpace','setColumnWidths','setCoverLayout','setTextOptions','move'].includes(data.name) && JSON.stringify(data).length < 100000;
}

export function validateEditRect(value) {
  if (!isRecord(value)) return false;
  for (const name of ['left', 'top', 'right', 'bottom']) {
    if (!isFiniteNumber(value[name])) return false;
    if (Math.abs(value[name]) > MAX_EDIT_COORD) return false;
  }
  return true;
}

function validEditGeometry(value) {
  if (!isRecord(value)) return false;
  if (!isEditKey(value.key)) return false;
  if (!EDIT_ALIGN_VALUES.includes(value.align)) return false;
  if (!Array.isArray(value.rects) || value.rects.length > MAX_EDIT_RECTS) return false;
  return value.rects.every(validateEditRect);
}

export function validateEditLayout(value) {
  if (!isRecord(value)) return false;
  if (!isSafeString(value.sourceVersion, { max: 4096 })) return false;
  if (!isFiniteInteger(value.sequence, 0, MAX_SEQUENCE)) return false;
  if (!isFiniteNumber(value.scale) || value.scale < 0 || value.scale > 1000) return false;
  if (!Array.isArray(value.blocks) || value.blocks.length > MAX_EDIT_KEYS) return false;
  const seen = new Set();
  for (const block of value.blocks) {
    if (!validEditGeometry(block)) return false;
    if (seen.has(block.key)) return false;
    seen.add(block.key);
  }
  if (!(value.selection === null || validateEditRect(value.selection))) return false;
  return true;
}

export function parseEditLayout(value) {
  if (!validateEditLayout(value)) return null;
  return {
    sourceVersion: value.sourceVersion,
    sequence: value.sequence,
    scale: value.scale,
    blocks: value.blocks.map(block => ({
      key: block.key,
      align: block.align,
      ...(Number.isFinite(block.fontSize) ? {fontSize:block.fontSize} : {}),
      rects: block.rects.map(rect => ({
        left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
      })),
    })),
    selection: value.selection === null ? null : {
      left: value.selection.left, top: value.selection.top,
      right: value.selection.right, bottom: value.selection.bottom,
    },
  };
}

function validMods(value) {
  return isRecord(value)
    && isBoolean(value.shift) && isBoolean(value.alt)
    && isBoolean(value.ctrl) && isBoolean(value.meta);
}

function validPoint(value) {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  return isFiniteNumber(value.x) && isFiniteNumber(value.y)
    && Math.abs(value.x) <= MAX_EDIT_COORD && Math.abs(value.y) <= MAX_EDIT_COORD
    && isBoolean(value.lineEnd);
}

export function validateEditIntent(value) {
  if (!isRecord(value)) return false;
  if (!isSafeString(value.sourceVersion, { max: 4096 })) return false;
  if (!isFiniteInteger(value.sequence, 0, MAX_SEQUENCE)) return false;
  switch (value.kind) {
    case 'select':
      return validNullableKey(value.key)
        && isBoolean(value.again) && isBoolean(value.text)
        && validPoint(value.point) && value.trusted === true;
    case 'hover':
      return validNullableKey(value.key);
    case 'stepMenu':
      return isEditKey(value.key) && value.trusted === true;
    case 'blur':
      return true;
    case 'key': {
      if (value.type !== 'keydown' && value.type !== 'keyup') return false;
      if (!isSafeString(value.key, { allowEmpty: true, max: 64 })) return false;
      if (!isSafeString(value.code, { max: 64 })) return false;
      if (!isBoolean(value.repeat) || !isBoolean(value.isComposing) || value.trusted !== true) return false;
      return validMods(value.mods);
    }
    default:
      return false;
  }
}

export function parseEditIntent(value) {
  if (!validateEditIntent(value)) return null;
  const out = {
    sourceVersion: value.sourceVersion,
    sequence: value.sequence,
    kind: value.kind,
  };
  if (value.kind === 'select') {
    out.key = value.key;
    out.again = value.again;
    out.text = value.text;
    out.point = value.point === null ? null : {
      x: value.point.x, y: value.point.y, lineEnd: value.point.lineEnd,
    };
    out.trusted = value.trusted;
  } else if (value.kind === 'hover') {
    out.key = value.key;
  } else if (value.kind === 'stepMenu') {
    out.key = value.key;
    out.trusted = value.trusted;
  } else if (value.kind === 'key') {
    out.type = value.type;
    out.key = value.key;
    out.code = value.code;
    out.repeat = value.repeat;
    out.isComposing = value.isComposing;
    out.trusted = value.trusted;
    out.mods = {
      shift: value.mods.shift, alt: value.mods.alt,
      ctrl: value.mods.ctrl, meta: value.mods.meta,
    };
  }
  return out;
}

function validateEditConfigure(params) {
  if (!isSafeString(params.sourceVersion, { max: 4096 })) return false;
  if (!Array.isArray(params.keys) || params.keys.length > MAX_EDIT_KEYS) return false;
  if (!params.keys.every(isEditKey)) return false;
  if (!isRecord(params.layers)) return false;
  const layerKeys = Object.keys(params.layers);
  if (layerKeys.length > MAX_EDIT_KEYS) return false;
  if (!layerKeys.every(key => isEditKey(key) && validEditLayer(params.layers[key]))) return false;
  if (!Array.isArray(params.keymap) || params.keymap.length > MAX_EDIT_RULES) return false;
  if (!params.keymap.every(rule => isRecord(rule)
    && isSafeString(rule.code, { max: 64 })
    && isBoolean(rule.shift) && isBoolean(rule.alt)
    && isBoolean(rule.ctrl) && isBoolean(rule.meta)
    && isBoolean(rule.preventDefault))) return false;
  return isBoolean(params.enabled);
}

function validateEditSelect(params) {
  return validNullableKey(params.key) && validNullableKey(params.frameKey);
}

// Keys a host may forward to the player while presenting. PageDown/PageUp are
// what presentation remotes (clickers) send.
export const PRESENTATION_KEYS = Object.freeze([
  'ArrowLeft','ArrowRight','ArrowUp','ArrowDown','PageDown','PageUp',
  ' ','o','Escape','Enter','Backspace','0','1','2','3','4','5','6','7','8','9',
]);

// Presenter laser pointer. Coordinates are normalized to the 1280x720 slide
// (0..1 on both axes) so every window can draw it at its own scale.
export function slidePoint(clientX, clientY, rect) {
  const hidden = { x: 0, y: 0, visible: false };
  if (!rect || typeof rect !== 'object') return hidden;
  const { left, top, width, height } = rect;
  if (![clientX, clientY, left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return hidden;
  const x = (clientX - left) / width, y = (clientY - top) / height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return hidden;
  const round = v => Math.round(v * 10000) / 10000;
  return { x: round(x), y: round(y), visible: true };
}

export function validatePointer(value) {
  if (!isRecord(value) || !isBoolean(value.visible) || Object.keys(value).length !== 3) return false;
  return [value.x, value.y].every(v => isFiniteNumber(v) && v >= 0 && v <= 1);
}

export function validateParams(method, params) {
  if (!isRecord(params)) params = {};
  switch (method) {
    case 'pointer.track':
    case 'clicks.edges': return Object.keys(params).length === 1 && isBoolean(params.enabled);
    case 'presentationKey':
      return ['keydown','keyup'].includes(params.type) && PRESENTATION_KEYS.includes(params.key) && isBoolean(params.repeat);
    case 'go':
      return isFiniteInteger(params.index, 0, MAX_SLIDES)
        && isFiniteInteger(params.step, 0, MAX_STEPS);
    case 'move':
    case 'jump':
      return isFiniteInteger(params.delta, -MAX_DELTA, MAX_DELTA);
    case 'goStage':
      return isFiniteInteger(params.stage, 0, MAX_STEPS);
    case 'resize':
      return Object.keys(params).length === 0 || Object.keys(params).length === 2 && ['width','height'].every(k => isFiniteNumber(params[k]) && params[k] > 0 && params[k] <= 100000);
    case 'finish':
      return Object.keys(params).length === 0;
    case 'setFilter':
      return params.indices === null
        || (Array.isArray(params.indices)
          && params.indices.length <= MAX_INDICES
          && params.indices.every(i => isFiniteInteger(i, 0, MAX_SLIDES)));
    case 'theme.swap':
      return validateThemeName(params.name)
        && isSafeString(params.version, { max: 512 })
        && (params.sourceVersion === undefined
          || isSafeString(params.sourceVersion, { max: 4096 }));
    case 'pageWheel':
      return isFiniteNumber(params.deltaX) && isFiniteNumber(params.deltaY)
        && Math.abs(params.deltaX) <= 1e6 && Math.abs(params.deltaY) <= 1e6
        && isFiniteInteger(params.deltaMode, 0, 2)
        && isBoolean(params.shiftKey) && isBoolean(params.altKey)
        && isBoolean(params.ctrlKey) && isBoolean(params.metaKey);
    case 'block.configure': return isSafeString(params.sourceVersion,{max:256}) && validNullableKey(params.key) && isBoolean(params.live) && ['inner','outer','gap',null].includes(params.padMode) && typeof params.color === 'string' && /^(?:#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s]+\))$/.test(params.color) && (params.structure == null || isRecord(params.structure) && typeof params.text === 'string' && params.text.length <= 2000000 && JSON.stringify(params.structure).length < 4000000);
    case 'block.dropAt': return ['x','y'].every(k=>Number.isFinite(params[k])&&Math.abs(params[k])<1000000);
    case 'block.clear': case 'block.cancel': return Object.keys(params).length === 0;
    case 'cover.inspect': return Object.keys(params).length === 0;
    case 'cover.configure': return isBoolean(params.enabled);
    case 'cover.select': return isBoolean(params.selected);
    case 'edit.themeValues': return Object.keys(params).length === 0;
    case 'edit.themePreview': return isRecord(params.values) && Object.keys(params.values).length <= 100 && Object.entries(params.values).every(([k,v]) => DESIGN_VARS.includes(k) && (v === null || typeof v === 'string' && v.length <= 1024 && !/[;{}]|url\s*\(/i.test(v)));
    case 'text.begin':
      return isSafeString(params.lease, {max:128}) && isSafeString(params.sourceVersion, {max:256})
        && (params.heading === true || validNullableKey(params.key)) && typeof params.html === 'string' && params.html.length <= 1000000
        && (params.point == null || ['x','y'].every(k => Number.isFinite(params.point[k]) && Math.abs(params.point[k]) < 1000000))
        && (params.cell == null || ['r','c'].every(k => Number.isInteger(params.cell[k]) && params.cell[k] >= 0 && params.cell[k] < 10000))
        && (params.create == null || ['before','after','start','end','col-before','col-after','wrap-left','wrap-right'].includes(params.create))
        && (params.cells == null || JSON.stringify(params.cells).length <= 1000000);
    case 'text.cellAt':
      return validNullableKey(params.key) && params.point && ['x','y'].every(k => Number.isFinite(params.point[k]));
    case 'text.command':
      if (!isSafeString(params.lease, {max:128})) return false;
      if (['finish','focus','bold','italic','clearFormat','linkState'].includes(params.action)) return true;
      if (params.action === 'color') return params.value == null || /^(?:#[0-9a-fA-F]{3,8}|accent|good|warn|highlight)$/.test(params.value);
      if (params.action === 'size') return Number.isFinite(params.value) && params.value > 0 && params.value <= 1000;
      if (params.action === 'stepSize') return params.value === -1 || params.value === 1;
      if (params.action === 'align') return ['left','center','right','justify'].includes(params.value);
      if (params.action === 'setLink') return (params.value == null || isSafeString(params.value, {allowEmpty:true,max:8192})) && (params.text == null || isSafeString(params.text, {allowEmpty:true,max:100000}));
      return false;
    case 'lint.inspect': return Object.keys(params).length===0;
    case 'theme.configure': return isBoolean(params.shown) && isBoolean(params.sample);
    case 'theme.preview': return themeValues(params.vars) && themeValues(params.values) && isBoolean(params.shown);
    case 'theme.inspect': return params.key === undefined || themeKey(params.key);
    case 'theme.mark': return params.key === null || themeKey(params.key);
    case 'theme.gradient': return params.action === 'open' ? ['--header-fill','--background-fill','--section-fill','--cover-fill'].includes(params.key) : params.action === 'content' ? isBoolean(params.showContent) : ['close','geometry'].includes(params.action);
    case 'edit.configure':
      return validateEditConfigure(params);
    case 'edit.select':
      return validateEditSelect(params);
    case 'edit.hover':
      return validNullableKey(params.key);
    case 'edit.designing':
      return isBoolean(params.active);
    case 'edit.markStep': return params.step === null || Number.isSafeInteger(params.step) && params.step >= 0 && params.step <= 10000;
    case 'edit.issues':
      return Array.isArray(params.rects) && params.rects.length <= 256 && params.rects.every(r => r && ['x','y','w','h'].every(k => Number.isFinite(r[k]) && Math.abs(r[k]) < 1000000)) && ['error','warning'].includes(params.level);
    case 'edit.locks':
      return Array.isArray(params.figures) && params.figures.length <= 10000
        && params.figures.every(key => isSafeString(key, { max: 4096 }))
        && typeof params.color === 'string' && /^(?:#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s]+\))$/.test(params.color);
    case 'edit.measure':
      return Object.keys(params).length === 0;
    default:
      return false;
  }
}

export function makeRequest(identity, id, method, params = {}) {
  if (!validateIdentity(identity)) throw new TypeError('invalid identity');
  if (!isFiniteInteger(id, 1)) throw new TypeError('invalid request id');
  if (!COMMAND_METHODS.includes(method) || !validateParams(method, params)) {
    throw new TypeError('invalid bridge request');
  }
  return { protocol: PROTOCOL, type: 'request', id, ...identity, method, params };
}

export function validateRequest(value, expected) {
  if (!isRecord(value)) return false;
  if (value.protocol !== PROTOCOL || value.type !== 'request') return false;
  if (!isFiniteInteger(value.id, 1)) return false;
  if (!validateIdentity(value, expected)) return false;
  if (!COMMAND_METHODS.includes(value.method)) return false;
  return validateParams(value.method, value.params);
}

export function makeResponse(identity, id, ok, result, error) {
  const out = { protocol: PROTOCOL, type: 'response', id, ...identity, ok: !!ok };
  if (ok) out.result = result;
  else out.error = { code: error?.code || 'error', message: error?.message || 'error' };
  return out;
}

export function validateResponse(value, expected) {
  if (!isRecord(value)) return false;
  if (value.protocol !== PROTOCOL || value.type !== 'response') return false;
  if (!isFiniteInteger(value.id, 1)) return false;
  if (!validateIdentity(value, expected)) return false;
  if (!isBoolean(value.ok)) return false;
  if (!value.ok) {
    if (!isRecord(value.error)) return false;
    if (!isSafeString(value.error.code, { max: 128 })) return false;
    if (!isSafeString(value.error.message, { max: 2048 })) return false;
  }
  return true;
}

export function makeEvent(identity, event, data) {
  if (!validateIdentity(identity)) throw new TypeError('invalid identity');
  if (!EVENT_TYPES.includes(event)) throw new TypeError('invalid event');
  return { protocol: PROTOCOL, type: 'event', ...identity, event, data };
}

function validLinkOpen(data) {
  if (!isRecord(data) || !isSafeString(data.url, { max: 8192 })) return false;
  try {
    const url = new URL(data.url);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol);
  } catch { return false; }
}

export function validateEvent(value, expected) {
  if (!isRecord(value)) return false;
  if (value.protocol !== PROTOCOL || value.type !== 'event') return false;
  if (!validateIdentity(value, expected)) return false;
  if (!EVENT_TYPES.includes(value.event)) return false;
  if (value.event === 'ready' || value.event === 'deckchange') return validateSnapshot(value.data, expected);
  if (value.event === 'link.open') return validLinkOpen(value.data);
  if (value.event === 'pointer') return validatePointer(value.data);
  if (value.event === 'failure') {
    return isRecord(value.data)
      && isSafeString(value.data.code, { max: 128 })
      && isSafeString(value.data.message, { max: 2048 });
  }
  if (value.event === 'key') {
    const data = value.data;
    if (!isRecord(data)) return false;
    if (data.type !== 'keydown' && data.type !== 'keyup') return false;
    if (!isSafeString(data.key, { allowEmpty: true, max: 64 })) return false;
    if (!KEY_ALLOWLIST.includes(data.key)) return false;
    if (data.code !== undefined && !isSafeString(data.code, { allowEmpty: true, max: 64 })) return false;
    if (data.repeat !== undefined && !isBoolean(data.repeat)) return false;
    if (data.isComposing !== undefined && !isBoolean(data.isComposing)) return false;
    if (data.kind !== undefined && !isSafeString(data.kind, { max: 64 })) return false;
    if (!isRecord(data.mods)) return false;
    return isBoolean(data.mods.shift) && isBoolean(data.mods.alt)
      && isBoolean(data.mods.ctrl) && isBoolean(data.mods.meta);
  }
  if (value.event === 'insert.pointer' || value.event === 'insert.paste') {
    const d=value.data;
    if(!isRecord(d)||d.trusted!==true||!isSafeString(d.sourceVersion,{max:256}))return false;
    if(value.event==='insert.pointer')return true;
    return Array.isArray(d.files)&&d.files.length>0&&d.files.length<=32&&d.files.every(f=>isRecord(f)
      &&isSafeString(f.name,{max:4096})&&isSafeString(f.type,{allowEmpty:true,max:256})
      &&(f.type.startsWith('image/')||/\.html?$/i.test(f.name))&&f.bytes instanceof ArrayBuffer)
      &&d.files.reduce((n,f)=>n+f.bytes.byteLength,0)<=32*1024*1024;
  }
  if (value.event === 'edit.lint') {
    const rect = r => isRecord(r) && ['x','y','w','h'].every(k => Number.isFinite(r[k]) && Math.abs(r[k]) <= 1000000);
    return isRecord(value.data) && isSafeString(value.data.sourceVersion,{max:256})
      && Array.isArray(value.data.issues) && value.data.issues.length <= 2048
      && value.data.issues.every(x => isRecord(x) && isFiniteInteger(x.slide,0,MAX_SLIDES)
        && (x.block === null || isEditKey(x.block))
        && isSafeString(x.message,{allowEmpty:true,max:16384}) && isSafeString(x.short,{allowEmpty:true,max:16384})
        && [null,'left','right','top','bottom'].includes(x.side)
        && Array.isArray(x.rects) && x.rects.length <= 256 && x.rects.every(rect)
        && (x.area === null || rect(x.area))) && JSON.stringify(value.data).length <= 1500000;
  }
  if (value.event === 'theme.select') return isRecord(value.data) && value.data.trusted === true && themeKey(value.data.key) && isFiniteInteger(value.data.index,0,MAX_SLIDES) && isSafeString(value.data.sourceVersion,{max:256});
  if (value.event === 'block.intent') return validBlockIntent(value.data);
  if (value.event === 'cover.intent') return validEditEnvelope(value.data) && value.data.trusted === true && ['select','layout','commit'].includes(value.data.kind) && validCoverState(value.data.state);
  if (value.event === 'toc.select') return isRecord(value.data) && value.data.trusted === true && isSafeString(value.data.sourceVersion,{max:256}) && isBoolean(value.data.selected) && isFiniteInteger(value.data.index,0,MAX_SLIDES) && Number.isFinite(value.data.px) && isSafeString(value.data.ink,{allowEmpty:true,max:256}) && isRecord(value.data.colors) && Object.entries(value.data.colors).every(([k,v]) => ['--ink','--accent','--good','--warn','--mark'].includes(k) && isSafeString(v,{allowEmpty:true,max:256}));
  if (value.event === 'text.heading') return isRecord(value.data) && value.data.trusted === true && isSafeString(value.data.sourceVersion,{max:256}) && isRecord(value.data.point) && ['x','y'].every(k=>Number.isFinite(value.data.point[k]));
  if (value.event === 'text.state') return validEditEnvelope(value.data) && validTextState(value.data.state) && (value.data.selectKey === undefined || value.data.kind === 'finished' && validNullableKey(value.data.selectKey)) && isSafeString(value.data.lease, {max:128}) && isSafeString(value.data.sourceVersion, {max:256}) && Number.isSafeInteger(value.data.sequence) && ['input','selection','finished','cell','link'].includes(value.data.kind) && (value.data.html == null || typeof value.data.html === 'string' && value.data.html.length <= 1000000) && JSON.stringify(value.data).length <= 1500000;
  if (value.event === 'edit.layout') return validateEditLayout(value.data);
  if (value.event === 'edit.intent') return validateEditIntent(value.data);
  // layout data is intentionally opaque in stage 1; it is still identity
  // checked and cloned before it reaches a caller.
  return value.data === undefined || isRecord(value.data) || Array.isArray(value.data);
}

export function parsePreviewCapability(value) {
  if (!isRecord(value) || !isSafeString(value.url, { max: 8192 })) {
    throw new TypeError('invalid preview capability');
  }
  let parsed;
  try { parsed = new URL(value.url); } catch { throw new TypeError('invalid preview capability URL'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new TypeError('invalid preview capability protocol');
  if (!isSafeString(value.origin, { max: 255 })) throw new TypeError('invalid preview capability origin');
  if (parsed.origin !== value.origin) throw new TypeError('preview capability origin mismatch');
  if (!isSafeString(value.version) && !(isFiniteNumber(value.version) && value.version >= 0)) {
    throw new TypeError('invalid preview capability version');
  }
  return { url: parsed.href, origin: parsed.origin, version: String(value.version) };
}
