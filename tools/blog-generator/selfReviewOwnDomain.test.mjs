// Regression tests for the 2026-12-03 self-review fix, driven by the REAL
// self-review outputs of PRs #90, #93 and #96 (fixtures/self-review/).
//
// Two distinct failures, one cause. Self-review read the site's own domain
// (temeculavalleyhomes.us) as the rule-7 competitor (temeculavalleyhomes.com):
//   - #90, #96: it stripped every internal link and rewrote the anchor text.
//   - #93 (also #95, #97): it changed nothing, but still reported
//     "corrections" that were only notes about the links.
// Either way the run was held as "N correction(s)".
//
// What is real in the fixtures and what is not is stated in each fixture's
// own _provenance block. In short: violations_found and the reviewed
// article are verbatim; the pipeline does not keep the pre-review draft,
// so for #90/#96 the draft is represented only by the anchors the run log
// recorded as stripped.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconcileSelfReviewWithDraft, changedArticleFields, validateSelfReview } from './selfReviewSchema.mjs';
import { computeAllSilent } from './autoPublishGate.mjs';
import { restoreStrippedInternalLinks, extractAnchors } from './internalLinkRestore.mjs';
import { renderReportMarkdown } from './render-report-md.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(HERE, f), 'utf8').replace(/\r\n/g, '\n');
const fixture = (pr) => JSON.parse(read(`fixtures/self-review/pr-${pr}.json`));

const FIELDS = ['title', 'slug_suggestion', 'meta_description', 'content_html', 'keywords', 'citations'];

// A report whose three compliance layers are perfectly clean -- the state
// all of #90/#93/#96 were actually in -- so the only thing deciding
// computeAllSilent() below is the self-review block under test.
function reportWith(selfReview) {
  return {
    outcome: 'generated',
    layer1: { tripped: false, findings: [], uncitedClaimCandidates: [] },
    layer2: { tripped: false },
    layer3: { tripped: false, failed: [], unsupported: [], inconclusive: [] },
    shape: { wordCount: 1200, internalLinkCount: 3, findings: [] },
    selfReview,
  };
}

function selfReviewBlock(r) {
  return { draftWasClean: r.draftWasClean, violationsFound: r.violationsFound, noOpEntries: r.noOpEntries, valid: r.valid, errors: r.errors };
}

// The draft for a link-stripping run: the reviewed article plus the
// anchors the run log says self-review removed. Enough for both the
// "did the text change" comparison and the link-restore call, which only
// ever reads anchors out of the draft.
function draftWithStrippedAnchors(fx) {
  const anchors = fx.link_restore_skipped.map((s) => `<a href="${s.href}">${s.text}</a>`).join(' ');
  return { ...fx.self_review_output, content_html: `${fx.self_review_output.content_html}<p>${anchors}</p>` };
}

describe('PR #93 — self-review changed nothing but reported 2 "corrections"', () => {
  const fx = fixture(93);
  const reviewed = fx.self_review_output;
  const draft = { ...reviewed }; // unchanged run: the draft IS the reviewed article
  delete draft.draft_was_clean;
  delete draft.violations_found;

  test('the fixture really is the #93 case: consistent report, 2 entries, links intact', () => {
    assert.equal(reviewed.draft_was_clean, false);
    assert.equal(reviewed.violations_found.length, 2);
    assert.equal(validateSelfReview(reviewed).valid, true, 'the two fields agree with each other -- which is why the old check could not see this');
    assert.equal(extractAnchors(reviewed.content_html).length, 6);
    assert.match(reviewed.violations_found[0], /temeculavalleyhomes\.us/);
    assert.match(reviewed.violations_found[0], /left exactly as drafted/);
  });

  test('before the fix: the raw report holds the run', () => {
    const raw = { draftWasClean: reviewed.draft_was_clean, violationsFound: reviewed.violations_found };
    assert.equal(computeAllSilent(reportWith(raw)), false);
  });

  test('reconciled: zero corrections, entries kept as uncounted notes', () => {
    const r = reconcileSelfReviewWithDraft({ draft, reviewed, fields: FIELDS });
    assert.deepEqual(r.changedFields, []);
    assert.equal(r.draftWasClean, true);
    assert.deepEqual(r.violationsFound, []);
    assert.deepEqual(r.noOpEntries, reviewed.violations_found, 'nothing the model said is thrown away -- it is just not counted');
    assert.equal(r.valid, true);
  });

  test('reconciled: the unchanged, gate-clean run is silent under computeAllSilent (self-review condition unchanged)', () => {
    const r = reconcileSelfReviewWithDraft({ draft, reviewed, fields: FIELDS });
    assert.equal(computeAllSilent(reportWith(selfReviewBlock(r))), true);
  });

  test('the PR body still shows the discarded notes, labelled as not counted', () => {
    const r = reconcileSelfReviewWithDraft({ draft, reviewed, fields: FIELDS });
    const base = reportWith(selfReviewBlock(r));
    const md = renderReportMarkdown({
      ...base,
      topic: { topic: 't', target_keyword: 'k' },
      article: { title: 't', id: 'x' },
      layer2: { ...base.layer2, checklist: {} },
      layer3: { ...base.layer3, results: [] },
    });
    assert.match(md, /Not counted — self-review returned the draft unchanged/);
    assert.ok(md.includes(reviewed.violations_found[1]));
    assert.doesNotMatch(md, /correction\(s\) found and fixed/);
  });
});

for (const pr of [90, 96]) {
  describe(`PR #${pr} — self-review stripped the site's own .us links as "competitor" links`, () => {
    const fx = fixture(pr);
    const reviewed = fx.self_review_output;
    const draft = draftWithStrippedAnchors(fx);

    test('the fixture really is the case: every link gone, and the entry blames temeculavalleyhomes.us under rule 7', () => {
      assert.equal(extractAnchors(reviewed.content_html).length, 0);
      assert.equal(reviewed.violations_found.length, 1);
      assert.match(reviewed.violations_found[0], /temeculavalleyhomes\.us/);
      assert.match(reviewed.violations_found[0], /rule 7/);
      assert.ok(fx.link_restore_skipped.length >= 3);
      for (const s of fx.link_restore_skipped) {
        assert.match(s.href, /^https:\/\/temeculavalleyhomes\.us\/blog\/[a-z0-9-]+\/$/, 'every stripped link was to the site\'s own domain');
      }
    });

    test('a real edit still counts: reconciliation does NOT turn a link-strip into a clean run', () => {
      const r = reconcileSelfReviewWithDraft({ draft, reviewed, fields: FIELDS });
      assert.deepEqual(r.changedFields, ['content_html']);
      assert.equal(r.draftWasClean, false);
      assert.deepEqual(r.violationsFound, reviewed.violations_found);
      assert.deepEqual(r.noOpEntries, []);
      assert.equal(computeAllSilent(reportWith(selfReviewBlock(r))), false);
    });

    // Characterization of TODAY's internalLinkRestore.mjs, not a change to
    // it. Records exactly why the backstop did not save these articles:
    // self-review did not just unwrap the links, it rewrote the sentence,
    // so the original anchor text no longer exists anywhere in the article
    // and there is no unambiguous place to put the link back.
    test('internalLinkRestore (unchanged) cannot restore them: the anchor text was rewritten, not just unwrapped', () => {
      const knownRoutes = fx.link_restore_skipped.map((s) => ({ url: s.href, title: s.text }));
      const out = restoreStrippedInternalLinks(draft.content_html, reviewed.content_html, knownRoutes);
      assert.deepEqual(out.restored, []);
      assert.equal(out.html, reviewed.content_html);
      assert.deepEqual(out.skipped, fx.link_restore_skipped, 'reproduces the run log line for line');
      for (const s of out.skipped) {
        assert.equal(s.reason, 'text not found unwrapped in reviewed html');
        assert.equal(reviewed.content_html.includes(s.text), false);
      }
    });
  });
}

describe('reconcileSelfReviewWithDraft — the direction that got STRICTER', () => {
  const draft = { title: 'T', content_html: '<p>a <a href="https://temeculavalleyhomes.us/blog/">blog</a></p>', keywords: ['k'], citations: [] };

  test('text changed but the model claimed a clean draft -> held, flagged as an unreported edit', () => {
    const reviewed = { ...draft, content_html: '<p>a blog</p>', draft_was_clean: true, violations_found: [] };
    const r = reconcileSelfReviewWithDraft({ draft, reviewed, fields: FIELDS });
    assert.equal(r.draftWasClean, false);
    assert.equal(r.valid, false);
    assert.match(r.errors.join(), /changed the article \(content_html\) but reported no correction/);
    assert.equal(computeAllSilent(reportWith(selfReviewBlock(r))), false);
  });

  test('PR #27 shape (clean=true + narration) with an unchanged article -> clean, narration uncounted', () => {
    const reviewed = { ...draft, draft_was_clean: true, violations_found: ['No hard-rule violations found -- returned unchanged'] };
    const r = reconcileSelfReviewWithDraft({ draft, reviewed, fields: FIELDS });
    assert.equal(r.draftWasClean, true);
    assert.deepEqual(r.violationsFound, []);
    assert.equal(r.noOpEntries.length, 1);
  });

  test('key order and field order do not count as a change; a real citation change does', () => {
    const a = { citations: [{ id: 'c1', url: 'https://x/', title: 'X' }], keywords: ['a', 'b'] };
    const b = { keywords: ['a', 'b'], citations: [{ title: 'X', url: 'https://x/', id: 'c1' }] };
    assert.deepEqual(changedArticleFields(a, b, FIELDS), []);
    assert.deepEqual(changedArticleFields(a, { ...b, citations: [] }, FIELDS), ['citations']);
    assert.deepEqual(changedArticleFields(a, { ...b, keywords: ['b', 'a'] }, FIELDS), ['keywords']);
  });

  test('no draft to compare against -> nothing is inferred, the report passes through as-is', () => {
    const reviewed = { draft_was_clean: false, violations_found: ['x'] };
    const r = reconcileSelfReviewWithDraft({ draft: null, reviewed, fields: FIELDS });
    assert.equal(r.draftWasClean, false);
    assert.deepEqual(r.violationsFound, ['x']);
    assert.equal(r.changedFields, null);
  });
});

describe('the .us / .com distinction is stated where self-review reads it', () => {
  const PROMPT = read('prompt.md');
  const GENERATE = read('generate.mjs');

  test('prompt.md rule 7 names .us as the site\'s own domain and .com as the only barred one', () => {
    assert.match(PROMPT, /`temeculavalleyhomes\.us` \(ending in \*\*\.us\*\*\) is George's\s+own site/);
    assert.match(PROMPT, /the ONLY domain this rule bars/);
  });

  test('prompt.md self-review section says .us links are never a violation and only real edits are reported', () => {
    const section = PROMPT.slice(PROMPT.indexOf('## Self-review pass instructions'));
    assert.match(section, /Links to `temeculavalleyhomes\.us` are the site's own internal links/);
    assert.match(section, /Report only edits you actually made/);
  });

  test('the self-review tool schema and user message carry the same distinction', () => {
    assert.match(GENERATE, /Links to temeculavalleyhomes\.us are this site\\'s own internal links and are never a violation; only temeculavalleyhomes\.com is barred/);
    assert.match(GENERATE, /Links to temeculavalleyhomes\.us are this site's OWN internal links/);
  });

  test('the generator compares against the draft using the schema\'s own field list', () => {
    assert.match(GENERATE, /reconcileSelfReviewWithDraft\(\{\s*draft,\s*reviewed,\s*fields: Object\.keys\(ARTICLE_TOOL_SCHEMA\.properties\),/);
  });
});
