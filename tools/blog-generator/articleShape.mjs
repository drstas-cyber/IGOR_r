// Article-shape checks (2026-12-03) -- two measurements that HOLD a draft
// for the owner's review. They never reject it.
//
// Why this exists: the first supervised run after auto-merge came back
// (run 47103394832, PR #103, 2026-12-03) was perfectly silent on every
// compliance layer and auto-merged -- with 13 internal links and about
// 1,050 words. prompt.md asked for a handful of links and roughly
// 1,800-2,200 words. Nothing measured either, so nothing held it.
//
// Thresholds (owner decision, 2026-12-03, chosen against the 47 articles
// generated to date):
//   - MAX_INTERNAL_LINKS = 6. Zero is allowed (prompt.md: no good fit on
//     the list means no link). 38 of 47 past articles are at or under 6.
//   - MIN_WORD_COUNT = 1000. A FLOOR, not the target: no article has yet
//     reached the 1,800-word target (range 873-1,408, median 1,116 by this file's own counting rule), so a
//     floor at the target would hold every run. 41 of 47 are at or over
//     1,000. Note the run that prompted this (1,028 words by this counting rule) clears this
//     floor; it would have been held by the link check.
//   Both together: 32 of 47 past articles pass.
//
// What "held, not rejected" means in code: a finding here does not trip a
// gate, does not discard the draft and does not write a rejected-attempt
// marker. The article is written and its PR opens exactly as before. The
// only effect is that computeAllSilent() (autoPublishGate.mjs) returns
// false, so the workflow's auto-merge step is skipped and the "held for
// review" email goes out.
//
// How the two numbers are counted -- stated because a threshold is only
// as meaningful as its counting rule:
//   - Internal links: internalLinkGate.mjs's own extractInternalHrefs(),
//     so "internal" means exactly what the deterministic link gate means
//     by it (root-relative or temeculavalleyhomes.us; tel:, mailto: and
//     other domains are not counted). Every anchor counts, repeats too.
//   - Words: content_html with tags removed and entities reduced to a
//     single character, split on whitespace. The closing identity block is
//     part of content_html and is counted.
//
// Pure, no I/O.
import { extractInternalHrefs } from './internalLinkGate.mjs';

export const MAX_INTERNAL_LINKS = 6;
export const MIN_WORD_COUNT = 1000;

export function countWords(contentHtml) {
  if (!contentHtml) return 0;
  const text = String(contentHtml)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-zA-Z#0-9]+;/g, ' ');
  // A token counts only if it has a letter or digit -- stray punctuation
  // left behind when a tag is removed ("</a>." -> " .") is not a word.
  return text.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;
}

export function checkArticleShape(contentHtml) {
  const wordCount = countWords(contentHtml);
  const internalLinkCount = extractInternalHrefs(contentHtml).length;
  const findings = [];

  if (internalLinkCount > MAX_INTERNAL_LINKS) {
    findings.push({
      check: 'internal_link_count',
      message: `${internalLinkCount} internal links — the limit is ${MAX_INTERNAL_LINKS} (zero is allowed).`,
    });
  }
  if (wordCount < MIN_WORD_COUNT) {
    findings.push({
      check: 'word_count',
      message: `${wordCount} words — the floor is ${MIN_WORD_COUNT}.`,
    });
  }

  return {
    wordCount,
    internalLinkCount,
    limits: { maxInternalLinks: MAX_INTERNAL_LINKS, minWordCount: MIN_WORD_COUNT },
    findings,
  };
}
