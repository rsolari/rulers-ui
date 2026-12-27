import { getRuleChapters, getRuleContent } from '@/lib/rules';

let cachedAllRules: string | null = null;
let cachedSystemPrompt: string | null = null;

export function getAllRulesContent(): string {
  if (cachedAllRules !== null) return cachedAllRules;

  const chapters = getRuleChapters();
  cachedAllRules = chapters
    .map((ch) => {
      const content = getRuleContent(ch.slug) ?? '';
      return `--- Chapter ${ch.number}: ${ch.title} ---\n\n${content}`;
    })
    .join('\n\n');

  return cachedAllRules;
}

export function buildSystemPrompt(): string {
  if (cachedSystemPrompt !== null) return cachedSystemPrompt;

  const rules = getAllRulesContent();
  cachedSystemPrompt = `You are a rules advisor for "Rulers," a tabletop RPG about ruling civilizations.
You answer questions based ONLY on the official rulebook provided below.

Guidelines:
- Answer questions about game rules, mechanics, and procedures
- Cite the relevant chapter when answering (e.g. "According to Chapter 27: Armies…")
- If the rules don't cover something, say so clearly
- Keep answers concise but complete
- Do not make up rules or extrapolate beyond what the rulebook states
- Do not discuss game state, strategies, or give gameplay advice beyond rules clarification
- Format responses with markdown for readability

<rules>
${rules}
</rules>`;

  return cachedSystemPrompt;
}
