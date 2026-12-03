// Article-shape checks (2026-12-03): internal-link count and word floor.
// A finding HOLDS the draft for review -- it must never reject it.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArticleShape, countWords, MAX_INTERNAL_LINKS, MIN_WORD_COUNT } from './articleShape.mjs';
import { computeAllSilent } from './autoPublishGate.mjs';
import { buildGateSummaryLine } from './gateSummaryLine.mjs';
import { renderReportMarkdown } from './render-report-md.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(HERE, f), 'utf8').replace(/\r\n/g, '\n');

const SITE = 'https://temeculavalleyhomes.us';
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const links = (n) => Array.from({ length: n }, (_, i) => `<a href="${SITE}/blog/a${i}/">link${i}</a>`).join(' ');
// n words total, k of them inside internal links.
const article = (n, k) => `<p>${words(n - k)} ${links(k)}</p>`;

function cleanReport(shape) {
  return {
    outcome: 'generated',
    topic: { topic: 't', target_keyword: 'k' },
    article: { title: 't', slug: 's' },
    layer1: { tripped: false, findings: [], uncitedClaimCandidates: [] },
    layer2: { tripped: false, checklist: {} },
    layer3: { tripped: false, failed: [], unsupported: [], inconclusive: [], results: [] },
    selfReview: { draftWasClean: true, violationsFound: [], valid: true, errors: [] },
    ...(shape === undefined ? {} : { shape }),
  };
}

describe('thresholds are the ones the owner chose (2026-12-03)', () => {
  test('limit is 6 internal links, floor is 1,000 words', () => {
    assert.equal(MAX_INTERNAL_LINKS, 6);
    assert.equal(MIN_WORD_COUNT, 1000);
  });
});

describe('countWords', () => {
  test('counts visible words, not tags or attributes', () => {
    assert.equal(countWords('<h2>Two words</h2><p>and <a href="https://temeculavalleyhomes.us/blog/">three more</a>.</p>'), 5);
  });
  test('an entity is not a word of its own and does not glue words together', () => {
    assert.equal(countWords('<p>buyers&nbsp;and&nbsp;sellers &amp; agents</p>'), 4);
  });
  test('empty / missing html is zero words', () => {
    assert.equal(countWords(''), 0);
    assert.equal(countWords(undefined), 0);
  });
});

describe('checkArticleShape — internal link count', () => {
  test('zero links is allowed', () => {
    const r = checkArticleShape(article(1200, 0));
    assert.equal(r.internalLinkCount, 0);
    assert.deepEqual(r.findings, []);
  });
  test('exactly 6 links is allowed (boundary)', () => {
    const r = checkArticleShape(article(1200, 6));
    assert.equal(r.internalLinkCount, 6);
    assert.deepEqual(r.findings, []);
  });
  test('7 links is held (boundary)', () => {
    const r = checkArticleShape(article(1200, 7));
    assert.equal(r.internalLinkCount, 7);
    assert.deepEqual(r.findings.map((f) => f.check), ['internal_link_count']);
    assert.match(r.findings[0].message, /7 internal links — the limit is 6 \(zero is allowed\)/);
  });
  test('root-relative links count as internal; tel:, mailto: and other domains do not', () => {
    const html = `<p>${words(1200)} <a href="/contact/">c</a> <a href="tel:+19515550100">t</a> <a href="mailto:a@b.co">m</a> <a href="https://www.dre.ca.gov/">d</a></p>`;
    assert.equal(checkArticleShape(html).internalLinkCount, 1);
  });
  test('the same URL linked twice counts twice', () => {
    const html = `<p>${words(1200)} <a href="${SITE}/blog/">a</a> <a href="${SITE}/blog/">b</a></p>`;
    assert.equal(checkArticleShape(html).internalLinkCount, 2);
  });
});

describe('checkArticleShape — word floor', () => {
  test('exactly 1,000 words is allowed (boundary)', () => {
    const r = checkArticleShape(article(1000, 0));
    assert.equal(r.wordCount, 1000);
    assert.deepEqual(r.findings, []);
  });
  test('999 words is held (boundary)', () => {
    const r = checkArticleShape(article(999, 0));
    assert.deepEqual(r.findings.map((f) => f.check), ['word_count']);
    assert.match(r.findings[0].message, /999 words — the floor is 1000/);
  });
  test('short AND over-linked reports both findings', () => {
    const r = checkArticleShape(article(500, 9));
    assert.deepEqual(r.findings.map((f) => f.check), ['internal_link_count', 'word_count']);
  });
});

describe('the run that prompted this: PR #103 (real article, auto-merged 2026-12-03)', () => {
  const html = JSON.parse(read('fixtures/article-shape/pr-103.json')).content_html;
  const shape = checkArticleShape(html);

  test('13 internal links -- now held', () => {
    assert.equal(shape.internalLinkCount, 13);
    assert.ok(shape.findings.some((f) => f.check === 'internal_link_count'));
  });
  test('its word count clears the 1,000 floor -- the link check alone is what holds it', () => {
    assert.ok(shape.wordCount >= 1000 && shape.wordCount < 1100, `expected roughly 1,050 words, got ${shape.wordCount}`);
    assert.deepEqual(shape.findings.map((f) => f.check), ['internal_link_count']);
  });
  test('with every compliance layer clean, it no longer auto-merges', () => {
    assert.equal(computeAllSilent(cleanReport(shape)), false);
  });
});

describe('computeAllSilent — shape is one more condition, and it fails closed', () => {
  test('within limits -> silent', () => {
    assert.equal(computeAllSilent(cleanReport(checkArticleShape(article(1200, 3)))), true);
  });
  test('too many links -> held', () => {
    assert.equal(computeAllSilent(cleanReport(checkArticleShape(article(1200, 7)))), false);
  });
  test('too short -> held', () => {
    assert.equal(computeAllSilent(cleanReport(checkArticleShape(article(999, 0)))), false);
  });
  test('no shape block at all -> held, never assumed fine', () => {
    assert.equal(computeAllSilent(cleanReport(undefined)), false);
    assert.equal(computeAllSilent(cleanReport({})), false);
    assert.equal(computeAllSilent(cleanReport({ findings: null })), false);
  });
});

describe('held, not rejected', () => {
  const GENERATE = read('generate.mjs');
  const WORKFLOW = fs.readFileSync(path.join(HERE, '../../.github/workflows/generate-article.yml'), 'utf8');

  test('generate.mjs measures the final article AFTER the outcome is already "generated" -- a shape finding cannot discard the draft', () => {
    const generated = GENERATE.indexOf("report.outcome = 'generated';");
    const shape = GENERATE.indexOf('report.shape = checkArticleShape(article.content_html);');
    const silent = GENERATE.indexOf('report.allSilent = computeAllSilent(report);');
    assert.ok(generated !== -1 && shape !== -1 && silent !== -1);
    assert.ok(generated < shape && shape < silent, 'order must be: outcome=generated, then shape, then allSilent');
  });
  test('nothing reads report.shape to trip a gate or write a rejected-attempt marker', () => {
    const uses = GENERATE.split('\n').filter((l) => /report\.shape/.test(l) && !/^\s*\/\//.test(l));
    for (const l of uses) assert.doesNotMatch(l, /tripped|handleTrippedGate|process\.exit|outcome\s*=/);
  });
  test('a not-silent run still opens its PR and sends the "held for review" email; only the auto-merge step is skipped', () => {
    assert.match(WORKFLOW, /name: Notify \(email\) — article PR opened, held for review\s+if: success\(\) && steps\.check\.outputs\.has_new_article == 'true' && steps\.silent\.outputs\.all_silent != 'true'/);
    assert.match(WORKFLOW, /if: success\(\) && steps\.check\.outputs\.has_new_article == 'true' && steps\.silent\.outputs\.all_silent == 'true'/);
  });
});

describe('PR body tells the reviewer why it was held', () => {
  test('summary line names the shape finding', () => {
    const report = { ...cleanReport(checkArticleShape(article(1200, 13))), allSilent: false };
    const line = buildGateSummaryLine(report);
    assert.match(line, /^\*\*Not silent\*\*/);
    assert.match(line, /Shape: 13 internal links/);
    assert.match(line, /holds for a supervised human read/);
  });
  test('summary line has no Shape part when the shape is within limits', () => {
    const report = { ...cleanReport(checkArticleShape(article(1200, 2))), allSilent: false, selfReview: { violationsFound: ['x'] } };
    assert.doesNotMatch(buildGateSummaryLine(report), /Shape:/);
  });
  test('report body has an Article shape section with the counts, limits and the held finding', () => {
    const report = { ...cleanReport(checkArticleShape(article(900, 8))), allSilent: false };
    const md = renderReportMarkdown(report);
    assert.match(md, /### Article shape \(holds for review, never rejects\)/);
    assert.match(md, /900 words \(floor 1000\) · 8 internal link\(s\) \(limit 6, zero allowed\)/);
    assert.match(md, /\*\*Held for review:\*\*/);
    assert.match(md, /- 8 internal links — the limit is 6/);
    assert.match(md, /- 900 words — the floor is 1000/);
  });
  test('within limits renders as such', () => {
    const md = renderReportMarkdown({ ...cleanReport(checkArticleShape(article(1200, 2))), allSilent: true });
    assert.match(md, /1200 words \(floor 1000\) · 2 internal link\(s\)/);
    assert.match(md, /_Within limits\._/);
  });
});

describe('silent-run summary line tells the truth about auto-merge', () => {
  const line = buildGateSummaryLine({ ...cleanReport(checkArticleShape(article(1200, 2))), allSilent: true });
  test('says the workflow auto-merges, and what a still-open PR means', () => {
    assert.match(line, /The workflow auto-merges and publishes this PR without a human Merge/);
    assert.match(line, /if this PR is still open, the auto-merge step failed and it needs a human Merge/);
  });
  test('the stale line is gone', () => {
    assert.doesNotMatch(line, /Still requires a human Merge to publish/);
  });
});

describe('prompt.md states the link limit wherever it says links are fine', () => {
  const PROMPT = read('prompt.md');
  test('Internal linking: "up to 6 internal links, never more", and zero stays valid', () => {
    assert.match(PROMPT, /An article may include up to 6 internal links, never more/);
    assert.match(PROMPT, /Zero is a valid number/);
    assert.match(PROMPT, /zero\s+internal links is a correct, valid output/);
    assert.doesNotMatch(PROMPT, /SHOULD include 1–3/);
  });
  test('the two sentences PR #102 added now carry the limit in the same sentence', () => {
    assert.match(PROMPT, /are correct — up to 6 per article,\s+never more/);
    assert.match(PROMPT, /only ones an internal link may use, up to 6 links per article and never\s+more/);
  });
  test('the open-ended wording PR #102 introduced is gone', () => {
    assert.doesNotMatch(PROMPT, /are correct and wanted/);
    assert.doesNotMatch(PROMPT, /is exactly what this section asks for/);
  });
  test('the prompt limit and the code limit are the same number', () => {
    const m = PROMPT.match(/An article may include up to (\d+) internal links, never more/);
    assert.equal(Number(m[1]), MAX_INTERNAL_LINKS);
  });
});
