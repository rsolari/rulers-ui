import fs from 'fs';
import path from 'path';

export interface RuleChapter {
  slug: string;
  number: string;
  title: string;
  filename: string;
}

const RULES_DIR = path.join(process.cwd(), 'rules');
const VALID_SLUG_RE = /^[a-zA-Z0-9_-]+$/;

let cachedChapters: RuleChapter[] | null = null;
const cachedContent = new Map<string, string>();

function ensureLoaded(): RuleChapter[] {
  if (cachedChapters) return cachedChapters;

  const files = fs.readdirSync(RULES_DIR)
    .filter(f => f.endsWith('.md'))
    .sort();

  cachedChapters = files.map(filename => {
    const slug = filename.replace('.md', '');
    const number = slug.split('-')[0];
    const content = fs.readFileSync(path.join(RULES_DIR, filename), 'utf-8');
    cachedContent.set(slug, content);
    const firstLine = content.split('\n')[0];
    const title = firstLine.replace(/^#+\s*/, '') || slug;
    return { slug, number, title, filename };
  });

  return cachedChapters;
}

export function getRuleChapters(): RuleChapter[] {
  return ensureLoaded();
}

export function getRuleContent(slug: string): string | null {
  if (!VALID_SLUG_RE.test(slug)) return null;
  ensureLoaded();
  return cachedContent.get(slug) ?? null;
}
