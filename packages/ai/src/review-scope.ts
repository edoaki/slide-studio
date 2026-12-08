import { find_page } from '../../core/src/edit-scope.js';
import { fig_args, parse, SourceLines } from '../../core/src/source.js';
import type { Item } from './context.js';

/** Resolve against each version independently, including pages that use a requested figure. */
export function reviewPages(source: string, items: Item[], includeText = false) {
  const doc = parse(source), lines = new SourceLines(source);
  const figures = new Set(items.filter(i => i.key.startsWith('fig:')).map(i => i.key.slice(4)));
  const selected = new Set(items.filter(i => !i.key.startsWith('fig:')).map(i =>
    find_page(doc, {key: i.key, title: i.page_title})));
  return doc.pages.filter(page => selected.has(page) || figures.size && [...page.walk()].some(chunk =>
    chunk.kind === 'fig' && figures.has(fig_args(lines.slice(chunk.start, chunk.end))?.ref ?? '')
  )).map(page => ({
    index: page.index, id: page.id, title: page.title,
    ...(includeText && page.end - page.start <= 6000 ? {text: lines.slice(page.start, page.end)} : {}),
    fromLine: lines.index_at(page.start) + 1, toLine: lines.index_at(Math.max(page.start, page.end - 1)) + 1,
  }));
}

export interface ReviewImage {page: string; sourcePage: number | null; slide: number; step: number; image: string}
