#!/usr/bin/env node
/* eslint-disable no-console */
// Self-hosted blog article generator — PHASE 1. Picks the next available
// topic from topics.json (topics.json carries no status field — "already
// attempted" is derived fresh every run from ground truth: real articles
// and open rejected-attempt PRs, see topicAvailability.mjs), generates a
// draft, self-reviews it, runs it through TWO independent compliance gates,
// and on a clean pass writes it to src/data/generated-articles/<slug>.json.
// On ANY trip from either gate: no article file is written and the process
// exits non-zero — a tripped article is a prompt problem to fix, not noise.
// See README.md for the full design rationale (why two gates, why
// low-volume, why manual cadence, why topic status is derived not stored).
//
// Requires ANTHROPIC_API_KEY. Never commits/pushes anything itself — the
// GitHub Actions workflow (.github/workflows/generate-article.yml) wraps
// this script and opens a PR from its output; this script only writes local
// files.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMessage, extractToolInput } from './anthropicClient.mjs';
import { verifyModel } from './modelVerify.mjs';
import { runLlmClaimGate } from './llmClaimGate.mjs';
import { validateArticleSchema } from './schema.js';
import { reconcileSelfReviewWithDraft } from './selfReviewSchema.mjs';
import { getKnownRoutes, formatKnownRoutesForPrompt } from './knownRoutes.mjs';
import { validateInternalLinks } from './internalLinkGate.mjs';
import { validateIdentityCompleteness } from './identityCompletenessGate.mjs';
import { restoreStrippedInternalLinks } from './internalLinkRestore.mjs';
import { checkArticleShape } from './articleShape.mjs';
import { getKnownSlugs, uniqueSlug, slugify } from './slugs.js';
import { scanArticle, findUncitedClaims, GENERATOR_LOG_ONLY_FINDING_KEYS } from '../blog-compliance/scan.js';
import { getConsumedTopics, getMergedMarkerTopics, getOpenPrAttemptedTopics, pickNextEligibleTopic } from './topicAvailability.mjs';
import { parseQuarantineState, recordTopicRejection } from './quarantineState.mjs';
import { intervalForRejectionCount } from './retryBackoff.mjs';
import { resolveAllCitations, evaluateCitationResolution } from './citationResolver.mjs';
import { appendHostLogEntries, buildHostLogEntries } from './citationHostLog.mjs';
import { computeAllSilent } from './autoPublishGate.mjs';
import { QUEUE_EXHAUSTED_MARKER } from './queueExhaustedMarker.mjs';
import { extractFirstParagraphText } from './notificationEmail.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const TOPICS_PATH = path.join(__dirname, 'topics.json');
const PROMPT_PATH = path.join(__dirname, 'prompt.md');
const GENERATED_DIR = path.join(PROJECT_ROOT, 'src', 'data', 'generated-articles');
const REPORT_PATH = path.join(__dirname, '.last-run-report.json');
// Tracked quarantine state (Phase 3, Model A). Missing = fail closed.
const QUARANTINE_PATH = path.join(__dirname, 'topic-quarantine.json');
const CITATION_HOST_LOG_PATH = path.join(__dirname, 'citation-host-log.json');
const SITE = 'https://temeculavalleyhomes.us';

// Verified live against GET /v1/models — see modelVerify.mjs, which re-runs
// this check at the start of every invocation (not just once at build time),
// so a future deprecation fails loudly on the next run rather than silently.
// Not independently confirmed at the time this file was written: no
// ANTHROPIC_API_KEY was available in the build session (2026-07-25). The
// spec's third candidate, "claude-opus-5", is NOT used anywhere in this
// pipeline and was not verified either way — only the two constants below
// are load-bearing.
export const WRITER_MODEL = 'claude-sonnet-5';
export const REVIEWER_MODEL = 'claude-haiku-4-5-20251001';

const ARTICLE_TOOL_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    slug_suggestion: { type: 'string', description: 'kebab-case slug suggestion; the pipeline will normalize and de-duplicate it, this does not need to be perfect' },
    meta_description: { type: 'string', description: 'Between 70 and 160 characters.' },
    content_html: { type: 'string', description: 'Semantic HTML body: headings, paragraphs, lists. No inline styles, no script tags.' },
    keywords: { type: 'array', items: { type: 'string' }, minItems: 1 },
    citations: {
      type: 'array',
      description: 'One entry per <sup class="citation" data-cite="ID"> marker in content_html (prompt.md rules 4-6). Empty array if content_html has zero citable claims. Never invent an entry with no corresponding marker, and never a source that is not a primary source (statute, constitution, government code, county assessor, county tax collector, court opinion).',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Matches data-cite="ID" in content_html. Sequential: "1", "2", "3"...' },
          sourceName: { type: 'string', description: 'Human-readable source name, e.g. "California Constitution, Article XIII A, section 1" or "Riverside County Tax Collector".' },
          url: { type: 'string', description: 'Direct URL to the primary source. Never temeculavalleyhomes.com (prompt.md rule 7).' },
          sourceType: { type: 'string', enum: ['statute', 'constitution', 'government-code', 'county-assessor', 'county-tax-collector', 'court-opinion', 'other-primary'] },
        },
        required: ['id', 'sourceName', 'url', 'sourceType'],
      },
    },
    faq_items: {
      type: 'array',
      description: 'Question/answer pairs ONLY if the article naturally includes a Q&A section. Empty array if not.',
      items: {
        type: 'object',
        properties: { question: { type: 'string' }, answer: { type: 'string' } },
        required: ['question', 'answer'],
      },
    },
  },
  required: ['title', 'slug_suggestion', 'meta_description', 'content_html', 'keywords', 'citations', 'faq_items'],
};

const DRAFT_TOOL = {
  name: 'submit_article_draft',
  description: 'Submit the generated article draft.',
  input_schema: ARTICLE_TOOL_SCHEMA,
};

// Two-field self-review report (owner decision, 2026-08-07 -- "Self-review
// reporting fix"). Previously violations_found alone, with only a
// free-text instruction asking for an empty array on a clean draft -- see
// selfReviewSchema.mjs's header comment for the exact PR #27 case that
// showed the model doesn't always follow that instruction (a clean draft
// narrated as a 1-item list instead of returning []). draft_was_clean is a
// second, independent signal specifically so the two fields can be checked
// against each other in code (validateSelfReview) rather than trusted on
// their own -- structural, not another prompt instruction to hope holds.
const REVIEW_TOOL = {
  name: 'submit_reviewed_article',
  description: 'Submit the self-reviewed, corrected article.',
  input_schema: {
    type: 'object',
    properties: {
      draft_was_clean: {
        type: 'boolean',
        description: 'true if the draft required zero corrections against the six hard rules; false if at least one real correction was made. Must agree with violations_found: true requires violations_found to be exactly []. A mismatch (true with a non-empty array) is treated as an inconsistent report and holds the PR for a human read regardless of what else is true.',
      },
      violations_found: {
        type: 'array',
        items: { type: 'string' },
        description: 'One entry per ACTUAL CHANGE MADE to the draft -- never narration, never a confirmation that the draft was already clean, never a note about something you noticed and left as it was (an internal link, the identity block). If you changed no text, this array MUST be empty ([]) and draft_was_clean MUST be true. The pipeline compares your output to the draft: entries reported alongside an unchanged article are discarded, not counted. Links to temeculavalleyhomes.us are this site\'s own internal links and are never a violation; only temeculavalleyhomes.com is barred (rule 7).',
      },
      ...ARTICLE_TOOL_SCHEMA.properties,
    },
    required: ['draft_was_clean', 'violations_found', ...ARTICLE_TOOL_SCHEMA.required],
  },
};

function loadTopics(topicsPath = TOPICS_PATH) {
  return JSON.parse(fs.readFileSync(topicsPath, 'utf8'));
}

function loadSystemPrompt() {
  return fs.readFileSync(PROMPT_PATH, 'utf8');
}

// knownRoutesText (Batch B, Part 3, 2026-08-08): appended to the per-run
// user message, not baked into the static system prompt (prompt.md) --
// the live route/article list changes every time a new article publishes,
// so it has to be injected fresh each run, the same reason `topic` already
// is. See prompt.md's "Internal linking" section for the rules governing
// how the model is told to use this list.
async function generateDraft({ apiKey, topic, systemPrompt, knownRoutesText }) {
  const response = await createMessage({
    apiKey,
    model: WRITER_MODEL,
    system: systemPrompt,
    messages: [
      {
        role: 'user',
        content: `Write an article for this topic: "${topic.topic}"\nTarget keyword: "${topic.target_keyword}"\n\nKnown live routes (choose internal link URLs ONLY from this list, per the "Internal linking" section of your system prompt -- never invent a URL):\n${knownRoutesText}`,
      },
    ],
    tools: [DRAFT_TOOL],
    toolChoice: { type: 'tool', name: DRAFT_TOOL.name },
  });
  return extractToolInput(response, DRAFT_TOOL.name);
}

// ROOT FIX (2026-08-31, owner ruling item 2, manual-publish
// formalization): self-review no longer receives the "Known live routes"
// list and is no longer asked to re-validate internal links AT ALL --
// removed here and in prompt.md's self-review pass instructions
// ("Do not touch internal links during self-review"). This function used
// to pass knownRoutesText into the self-review call too (fixed 2026-08-12,
// after PRs #28/#29, 2026-08-09/11, stripped every internal link because
// this pass had no list to check against) -- that mitigated a symptom,
// not the cause: asking an LLM to re-judge exact URL string equality
// proved unreliable even WITH the list in hand (PR #32, 2026-08-17,
// stripped 6 valid links citing a mismatch that didn't exist; PR #38,
// 2026-08-27, stripped 9 of them). The draft pass already receives and is
// instructed to use this same list -- self-review re-checking it is
// redundant at best (nothing has touched the draft's links yet) and the
// actual source of every phantom correction observed. The deterministic
// internalLinkGate.mjs remains the real backstop for a genuinely wrong
// URL from the draft pass; internalLinkRestore.mjs stays wired in below
// as defense-in-depth for now (see its own header comment) until this fix
// proves out against real runs -- not removed in the same pass that
// introduces it.
async function selfReview({ apiKey, draft, systemPrompt }) {
  const response = await createMessage({
    apiKey,
    model: WRITER_MODEL,
    system: systemPrompt,
    messages: [
      {
        role: 'user',
        content: `Review this draft against the ten hard rules and the self-review pass instructions, then submit the corrected version. Per the "Do not touch internal links during self-review" paragraph of your system prompt, leave every internal link in the draft below EXACTLY as it appears -- do not re-validate, strip, or re-wrap any of them. Links to temeculavalleyhomes.us are this site's OWN internal links (George's site) and are correct, not a rule 7 violation -- rule 7 bars only temeculavalleyhomes.com. If you change no text, return draft_was_clean=true and violations_found=[]:\n\n${JSON.stringify(draft, null, 2)}`,
      },
    ],
    tools: [REVIEW_TOOL],
    toolChoice: { type: 'tool', name: REVIEW_TOOL.name },
  });
  return extractToolInput(response, REVIEW_TOOL.name);
}

// Completed 2026-08-07 (Batch A, AI SEO audit item 4) — added
// dateModified, publisher, and mainEntityOfPage; image is included only
// when heroImageUrl is truthy (every article today has hero_image_url:
// null, per assembleArticle() below, so image is correctly omitted on all
// current output — never fabricated).
//
// dateModified defaults to createdAt (datePublished) when not passed,
// matching the rule that a freshly-generated article's dateModified starts
// equal to its datePublished; a future content-edit workflow that actually
// changes an article after publish would need to pass a real, later
// dateModified explicitly — nothing here does that yet.
//
// publisher references the sitewide #agent entity by @id (the same
// RealEstateAgent/LocalBusiness block in index.html) rather than
// duplicating name/logo/etc. here a second time.
//
// mainEntityOfPage links to this article's own WebPage entity
// (`${canonicalUrl}#webpage`) — the per-route WebPage tools/seo-
// prerender.js now builds for every route (see buildWebPageJsonLd() and
// item 1 of this same batch), not an invented, disconnected reference.
export function buildJsonLd({ title, metaDescription, canonicalUrl, createdAt, dateModified, heroImageUrl }) {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: title,
    description: metaDescription,
    url: canonicalUrl,
    datePublished: createdAt,
    dateModified: dateModified || createdAt,
    author: { '@type': 'Person', name: 'George Khazanovskiy' },
    publisher: { '@id': `${SITE}/#agent` },
    mainEntityOfPage: { '@id': `${canonicalUrl}#webpage` },
  };
  if (heroImageUrl) jsonLd.image = heroImageUrl;
  return jsonLd;
}

function buildFaqJsonLd(faqItems) {
  if (!Array.isArray(faqItems) || faqItems.length === 0) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

// Assembles the final article object from the reviewed model output — pure,
// no I/O, exported for tests. Slug resolution is done HERE by code, not
// trusted from the model, because uniqueness is something the pipeline can
// just check deterministically rather than ask the model to guess.
//
// sourceTopic (added 2026-07-26): the exact topics.json "topic" string this
// article was generated from. This is the join key topicAvailability.mjs
// uses to derive "already attempted" from ground truth — see that file's
// header comment. Exact-string, deliberately: editing a topic's wording in
// topics.json makes it newly-eligible for regeneration (README.md).
export function assembleArticle(reviewed, knownSlugs, sourceTopic) {
  const slug = uniqueSlug(reviewed.slug_suggestion, knownSlugs);
  const createdAt = new Date().toISOString();
  const canonicalUrl = `${SITE}/blog/${slug}/`;
  return {
    id: `local-${crypto.randomUUID()}`,
    title: reviewed.title,
    slug,
    content_html: reviewed.content_html,
    meta_description: reviewed.meta_description,
    hero_image_url: null,
    jsonLd: buildJsonLd({ title: reviewed.title, metaDescription: reviewed.meta_description, canonicalUrl, createdAt, heroImageUrl: null }),
    faqJsonLd: buildFaqJsonLd(reviewed.faq_items),
    created_at: createdAt,
    keywords: reviewed.keywords,
    citations: reviewed.citations,
    published: false,
    sourceTopic,
  };
}

// Runs all three compliance gates. Returns { tripped, layer1, layer2,
// layer3 } — never throws on a trip (a trip is an expected, handled
// outcome, not an error); only throws on an actual API/infra failure.
export async function runGates({ apiKey, article }) {
  // logOnlyFindingKeys (2026-07-27): exclusivity:only/superlative demoted
  // for this generator's own articles specifically -- see
  // GENERATOR_LOG_ONLY_FINDING_KEYS's header comment in scan.js. The
  // BabyLoveGrowth batch path (tools/fetch-blog-data.js) calls scanArticle
  // with no options and is unaffected by construction.
  const layer1Result = scanArticle(article, { logOnlyFindingKeys: GENERATOR_LOG_ONLY_FINDING_KEYS });
  // uncitedClaimCandidates (2026-07-26): LOG-ONLY, deliberately NOT added to
  // layer1Result.tripped or folded into `tripped` below -- see
  // findUncitedClaims()'s own header comment in scan.js. Visible in the
  // report for measurement, has zero effect on gate/discard behavior.
  const layer1 = {
    tripped: layer1Result.tripped,
    // Tag each finding with whether it was demoted, so the report is
    // unambiguous about why `tripped` can be false even with findings
    // listed -- every finding still renders (see render-report-md.mjs),
    // the supervised read adjudicates the demoted ones.
    findings: layer1Result.findings.map((f) => ({
      ...f,
      logOnly: GENERATOR_LOG_ONLY_FINDING_KEYS.has(`${f.category}:${f.subcategory || ''}`),
    })),
    uncitedClaimCandidates: findUncitedClaims(article),
  };

  // Layer 2 always runs even if layer 1 already tripped, so a single report
  // shows the full picture from both gates rather than stopping early.
  const layer2Result = await runLlmClaimGate({
    apiKey,
    model: REVIEWER_MODEL,
    title: article.title,
    contentHtml: article.content_html,
    citations: article.citations,
  });
  const layer2 = { tripped: layer2Result.tripped, checklist: layer2Result.checklist };

  // Layer 3 (2026-07-26): real URL resolution for every citation, before
  // the PR opens -- see citationResolver.mjs's header for what this proves
  // and does not prove. Runs independently of layer1/layer2's outcomes,
  // same "always runs, full picture in one report" reasoning.
  const citationResults = await resolveAllCitations(article.citations);
  const citationEval = evaluateCitationResolution(citationResults);
  const layer3 = {
    tripped: citationEval.tripped,
    results: citationResults,
    resolved: citationEval.resolved,
    failed: citationEval.failed,
    unsupported: citationEval.unsupported,
    inconclusive: citationEval.inconclusive,
  };

  return { tripped: layer1.tripped || layer2.tripped || layer3.tripped, layer1, layer2, layer3 };
}

function writeReport(report, reportPath = REPORT_PATH) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`[generate] report written to ${path.relative(PROJECT_ROOT, reportPath)}`);
}

// Called on ANY post-generation discard — a gate trip OR a schema-
// validation failure (2026-07-27: previously only gate trips went through
// here; a schema-invalid draft exited 1 with no marker and no PR, leaving
// zero ground truth — see the "silent-discard gap" incident this fixed).
// Writes a rejected-attempt MARKER only — never the discarded article's
// title, slug, or content_html, regardless of which discard reason fired
// — to <generatedDir>/.rejected/<slugified-topic>.json. Fields:
// sourceTopic, rejectedAt, failureClass ('gate_trip' | 'schema_invalid' |
// 'internal_link_invalid' — the last added 2026-08-08, Batch B Part 3),
// layer1, layer2, layer3 (findings snippets only — the same class of
// quoting already used in the PR report all session, never the draft
// itself), schemaErrors (empty array unless failureClass is
// 'schema_invalid'), internalLinkErrors (empty array unless failureClass
// is 'internal_link_invalid').
//
// This file (and the PR opened from it — see generate-article.yml) is what
// makes getOpenPrAttemptedTopics() see the topic as "spoken for" while that
// PR stays open.
//
// PHASE 3 / MODEL A: merging that PR no longer creates a permanent marker
// hold. The marker becomes audit history, and the QUARANTINE TRANSITION
// written alongside it (same PR, same commit) becomes the hold — one that
// expires on the canonical 7/14/30/60 policy. The operator contract is
// now explicit in both directions: MERGE accepts the rejection and records
// the quarantine; CLOSE UNMERGED overrides it and persists nothing, which
// is why this function writes into the run's working tree only and never
// to main. Nothing here is authoritative until a human merges it.
export function handleTrippedGate(report, { generatedDir = GENERATED_DIR, quarantinePath = QUARANTINE_PATH, topics, now } = {}) {
  const FAILURE_CLASSES = new Set(['schema_invalid', 'internal_link_invalid', 'identity_incomplete']);
  const rejectedAt = now || new Date().toISOString();
  const marker = {
    sourceTopic: report.topic.topic,
    rejectedAt,
    failureClass: FAILURE_CLASSES.has(report.outcome) ? report.outcome : 'gate_trip',
    layer1: report.layer1,
    layer2: report.layer2,
    layer3: report.layer3,
    schemaErrors: report.schemaErrors || [],
    internalLinkErrors: report.internalLinkErrors || [],
    identityErrors: report.identityErrors || [],
  };
  const rejectedDir = path.join(generatedDir, '.rejected');
  fs.mkdirSync(rejectedDir, { recursive: true });
  const markerPath = path.join(rejectedDir, `${slugify(marker.sourceTopic)}.json`);
  fs.writeFileSync(markerPath, `${JSON.stringify(marker, null, 2)}\n`, 'utf8');

  // THE ONE RUNTIME QUARANTINE WRITER. Serialized by generate-article.yml's
  // `concurrency: group: generate-article, cancel-in-progress: false`, and
  // carried to review in the same rejected-attempt PR as the marker above.
  // No other workflow, script, or code path writes this file at runtime;
  // the 3-record Phase 3 migration seed was a one-time commit, not this.
  // recordTopicRejection() handles both the first rejection (count 1) and
  // a repeat of an already-quarantined topic (count N -> N+1, reason and
  // timestamps replaced, retry date recomputed) against the SAME row.
  const quarantineResult = recordQuarantineRejection({
    quarantinePath,
    topics,
    topic: marker.sourceTopic,
    rejectionReason: marker.failureClass,
    rejectedAt,
  });

  return { markerPath, marker, quarantinePath, quarantineRecord: quarantineResult.record };
}

// Reads, transitions, and writes topic-quarantine.json. Kept next to
// handleTrippedGate because it is part of the same rejected-run artifact
// and shares its "local only until merged" property. The backoff interval
// is NEVER recomputed locally — intervalForRejectionCount from
// retryBackoff.mjs is the single canonical 7/14/30/60 policy, injected
// here so a future edit cannot silently diverge from it.
export function recordQuarantineRejection({ quarantinePath, topics, topic, rejectionReason, rejectedAt }) {
  const existing = loadQuarantineState(quarantinePath);
  const updated = recordTopicRejection(
    existing,
    { topic, rejectionReason, rejectedAt },
    { intervalForCount: intervalForRejectionCount },
    topics
  );
  fs.writeFileSync(quarantinePath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  const record = updated.find((r) => r.topic === topic);
  console.log(
    `[generate] quarantine: "${topic}" attempt #${record.rejection_count}, retry eligible ${record.next_eligible_retry_at} `
    + `(written to ${path.relative(PROJECT_ROOT, quarantinePath)} — persisted only if this rejected PR is MERGED).`
  );
  return { records: updated, record };
}

// FAIL-CLOSED loader. A MISSING file is an error, never an implicit empty
// queue: topic-quarantine.json is tracked state, and "the file isn't
// there" means something is wrong with the checkout, not that no topic is
// quarantined. Treating absence as `[]` would silently release every
// quarantined topic at once — the exact silent-degradation class this
// pipeline keeps ruling out. Malformed JSON and any invalid record
// (bad status/date/count/reason, duplicate topic, case-only collision,
// non-monotonic timestamps) fail closed too, via parseQuarantineState.
export function loadQuarantineState(quarantinePath = QUARANTINE_PATH) {
  if (!fs.existsSync(quarantinePath)) {
    throw new Error(
      `[generate] quarantine state file not found at ${quarantinePath}. This file is tracked state — its absence is a `
      + 'broken checkout, not "no topics are quarantined". Refusing to run rather than silently releasing every '
      + 'quarantined topic.'
    );
  }
  return parseQuarantineState(fs.readFileSync(quarantinePath, 'utf8'));
}

// Temporal consistency against the INJECTED now. Deliberately lives here,
// at the impure edge, and not inside quarantineState.mjs — the pure layer
// stays clock-free so its tests are deterministic. A record claiming it
// was rejected in the future is either a clock problem or hand-edited
// state; either way we cannot reason about its retry date, so we stop.
export function assertQuarantineNotInFuture(records, now) {
  const future = (records || []).filter((r) => Date.parse(r.last_rejected_at) > Date.parse(now));
  if (future.length > 0) {
    throw new Error(
      `[generate] ${future.length} quarantine record(s) have last_rejected_at in the future relative to now=${now}: `
      + `${future.map((r) => `${JSON.stringify(r.topic)} @ ${r.last_rejected_at}`).join(', ')}. Refusing to run.`
    );
  }
}

export async function main({
  apiKey = process.env.ANTHROPIC_API_KEY,
  repo = process.env.GITHUB_REPOSITORY,
  generatedDir = GENERATED_DIR,
  topicsPath = TOPICS_PATH,
  reportPath = REPORT_PATH,
  citationHostLogPath = CITATION_HOST_LOG_PATH,
  blogArticlesPath, // passed through to getKnownRoutes; undefined = its own real blog-articles.json default
  exec, // passed through to getOpenPrAttemptedTopics; undefined = its own real execSync default
  quarantinePath = QUARANTINE_PATH, // Phase 3 tracked quarantine state; injectable so tests use a fixture, never the real file
  nowIso, // Phase 3: injectable single clock read. undefined = one real new Date() at selection time
} = {}) {
  if (!apiKey) {
    console.error('[generate] ANTHROPIC_API_KEY not set. Refusing to run.');
    // Minimal structured early-exit report (2026-08-31, Task 3 of the
    // notification-hardening pass) -- without it, this and the other two
    // early-exit paths runGenerationPipeline's own catch below handles
    // (missing GITHUB_REPOSITORY, any fail-closed throw during topic
    // selection) all looked identical to a genuinely exhausted topic queue
    // from a workflow step's point of view (no report file, non-zero
    // exit) -- checkGenerateFailureReason.mjs can now tell them apart
    // instead of guessing. Console output and exit code are unchanged;
    // this only ADDS a report write.
    writeReport({ generatedAt: new Date().toISOString(), outcome: 'missing_api_key' }, reportPath);
    process.exitCode = 1;
    return;
  }

  try {
    await runGenerationPipeline({ apiKey, repo, generatedDir, topicsPath, reportPath, citationHostLogPath, blogArticlesPath, exec, quarantinePath, nowIso });
  } catch (err) {
    // ANY throw from runGenerationPipeline (verifyModel, topicAvailability's
    // own fail-closed gh/git state gathering -- see that module's header
    // comment -- or anything else) used to propagate all the way to the
    // bare `main().catch()` at the bottom of this file with no report
    // written, making it indistinguishable from a genuinely exhausted
    // topic queue. console.error text and process.exitCode=1 here are
    // IDENTICAL to what that bottom-of-file catch already printed for
    // this exact case -- the only change is the added report write.
    console.error(`[generate] FATAL: ${err.message}`);
    writeReport({ generatedAt: new Date().toISOString(), outcome: 'uncaught_exception', errorMessage: err.message }, reportPath);
    process.exitCode = 1;
  }
}

// runGenerationPipeline (2026-08-31, Task 3) -- everything main() used to
// do inline from model verification through a completed/discarded run, now
// its own function purely so main() can wrap the whole thing in one
// try/catch without re-indenting this entire body -- every line below is
// otherwise byte-identical in behavior, console output, and exit codes to
// what main() did directly before this pass.
async function runGenerationPipeline({ apiKey, repo, generatedDir, topicsPath, reportPath, citationHostLogPath, blogArticlesPath, exec, quarantinePath = QUARANTINE_PATH, nowIso }) {
    console.log(`[generate] verifying models against live API: writer=${WRITER_MODEL}, reviewer=${REVIEWER_MODEL}...`);
    await verifyModel(apiKey, WRITER_MODEL);
    await verifyModel(apiKey, REVIEWER_MODEL);
    console.log('[generate] both models verified.');

    if (!repo) {
      console.error('[generate] GITHUB_REPOSITORY not set. Topic selection requires it to check open PR branches — refusing to guess. Run this inside GitHub Actions, or set GITHUB_REPOSITORY=owner/repo explicitly.');
      writeReport({ generatedAt: new Date().toISOString(), outcome: 'missing_repository' }, reportPath);
      process.exitCode = 1;
      return;
    }

    const topics = loadTopics(topicsPath);
  console.log('[generate] checking ground truth for topic availability (real articles + open generator PRs + quarantine)...');
  // ONE clock read for the whole run, taken here at the impure edge and
  // injected downstream. Pure selection never reads a clock — that is what
  // keeps eligibility deterministic and its tests timezone-independent.
  const now = nowIso || new Date().toISOString();
  const consumed = getConsumedTopics(generatedDir);
  const mergedMarkerTopics = getMergedMarkerTopics(generatedDir);
  const prAttempted = getOpenPrAttemptedTopics({ repo, exec }); // throws (fail-closed) on any failure — never falls back to topics.json state
  // Fail closed on a missing/malformed/invalid quarantine file, then on any
  // record claiming a rejection in the future relative to this run's `now`.
  const quarantineRecords = loadQuarantineState(quarantinePath);
  assertQuarantineNotInFuture(quarantineRecords, now);
  console.log(
    `[generate] holds — consumed: ${consumed.size}, open PRs: ${prAttempted.size}, quarantine records: ${quarantineRecords.length} `
    + `(merged audit markers: ${mergedMarkerTopics.size}, now=${now}).`
  );

  // MODEL A. Merged `.rejected/` markers are audit history and do NOT
  // block here; they are passed in only so the fail-closed guard can prove
  // each one still has a quarantine record behind it.
  const topic = pickNextEligibleTopic({
    topics,
    consumedTopics: consumed,
    openPrTopics: prAttempted,
    mergedMarkerTopics,
    quarantineRecords,
    now,
  });
  if (!topic) {
    // Deliberately loud and non-zero (2026-08-03) — this used to be a plain
    // console.log with no exit code, the one early-return in this function
    // that didn't fail the run, unlike every guard clause above and below
    // it. On a schedule that's a silent, permanently-green no-op once
    // topics.json runs dry: no PR, no marker, nothing ground-truth-visible,
    // discovered only by a human happening to notice the queue never
    // refills. `::error::` is the same GitHub Actions annotation mechanism
    // checkRejectedMarker.mjs already uses (there via ::warning::) — it
    // surfaces in the run's Annotations list, not just buried in the log.
    // NOT a gate trip and NOT a bug: no rejected-attempt marker gets
    // written (there is no discarded draft to record — generation never
    // started) and no PR of either kind opens. The fix is operational
    // (add topics to topics.json), not a prompt or gate problem, so it
    // must never look like either of those in the Actions list.
    //
    // QUEUE_EXHAUSTED_MARKER (2026-08-31, Task 3): this specific sentinel
    // is what checkGenerateFailureReason.mjs matches against captured log
    // text to name this exact cause when no report exists to read instead
    // -- imported, not hand-copied, so the two can never silently drift
    // apart (see queueExhaustedMarker.mjs's header comment for why it's
    // its own tiny module).
    console.error(`::error::[generate] ${QUEUE_EXHAUSTED_MARKER} — every topic in topics.json has already been attempted (real article or open rejected-attempt PR). This is not a gate trip and not a bug: add more topics to topics.json. See tools/blog-generator/README.md, "What happens when the queue runs dry."`);
    process.exitCode = 1;
    return;
  }
  console.log(`[generate] topic: "${topic.topic}" (keyword: "${topic.target_keyword}")`);

  const systemPrompt = loadSystemPrompt();

  // knownRoutes (Batch B, Part 3, 2026-08-08): built once per run, used
  // twice -- injected into the draft prompt (so the model can only choose
  // real URLs) and read again after generation by the internal-link gate
  // (so a hallucinated URL can never reach the site even if the prompt
  // instruction isn't followed). Same list both times, by construction --
  // never re-derived a second way that could disagree with itself.
  const knownRoutes = getKnownRoutes({ blogArticlesPath });
  const knownRoutesText = formatKnownRoutesForPrompt(knownRoutes);

  console.log('[generate] pass 1/2: draft...');
  const draft = await generateDraft({ apiKey, topic, systemPrompt, knownRoutesText });

  console.log('[generate] pass 2/2: self-review...');
  const reviewed = await selfReview({ apiKey, draft, systemPrompt });
  // Reconciled against the draft itself (2026-12-03) -- a "correction"
  // that changed no text is not a correction, and an edit the model did
  // not report is not "clean". Compared BEFORE link-restore below mutates
  // reviewed.content_html, so this sees exactly what self-review returned.
  // See reconcileSelfReviewWithDraft() in selfReviewSchema.mjs.
  const selfReviewCheck = reconcileSelfReviewWithDraft({
    draft,
    reviewed,
    fields: Object.keys(ARTICLE_TOOL_SCHEMA.properties),
  });
  if (selfReviewCheck.noOpEntries.length > 0) {
    console.log(`[generate] self-review returned the draft unchanged; ${selfReviewCheck.noOpEntries.length} reported entr${selfReviewCheck.noOpEntries.length === 1 ? 'y' : 'ies'} described no edit and ${selfReviewCheck.noOpEntries.length === 1 ? 'is' : 'are'} NOT counted as corrections:`);
    selfReviewCheck.noOpEntries.forEach((v) => console.log(`    - ${v}`));
  }
  if (!selfReviewCheck.valid) {
    // Does NOT discard the run -- an inconsistent self-review report is not
    // the same class of problem as a gate trip or a schema-invalid article;
    // the draft itself may well be fine (PR #27, 2026-08-07, was). This
    // only ever prevents report.allSilent from being wrongly true; the
    // article still gets written and opens a normal PR for a human read,
    // same as any other non-silent run. See selfReviewSchema.mjs.
    console.error('[generate] self-review report is INTERNALLY INCONSISTENT (draft_was_clean/violations_found mismatch, or an unreported edit) -- holding for a human read regardless of gate results:');
    selfReviewCheck.errors.forEach((e) => console.error(`    - ${e}`));
  } else if (selfReviewCheck.violationsFound.length) {
    console.log(`[generate] self-review found and fixed ${selfReviewCheck.violationsFound.length} violation(s):`);
    selfReviewCheck.violationsFound.forEach((v) => console.log(`    - ${v}`));
  } else {
    console.log('[generate] self-review: draft was clean (zero corrections; article identical to the draft).');
  }

  // Deterministic link-restore backstop (2026-08-19) — PENDING REMOVAL as
  // of 2026-08-31 (owner ruling item 2): self-review no longer receives
  // the known-routes list or any instruction to touch links at all (see
  // selfReview() above), so it should have nothing left to wrongly strip.
  // Kept wired in as defense-in-depth until that's proven against real
  // runs (see internalLinkRestore.mjs's own header comment). Runs here,
  // between self-review and assembleArticle, so the restored content_html
  // is what schema validation, the internal-link gate, and the written
  // article all see — never a separate, second copy of the truth.
  const linkRestore = restoreStrippedInternalLinks(draft.content_html, reviewed.content_html, knownRoutes);
  reviewed.content_html = linkRestore.html;
  if (linkRestore.restored.length > 0) {
    console.log(`[generate] link-restore: self-review wrongly stripped ${linkRestore.restored.length} valid link(s) -- restored:`);
    linkRestore.restored.forEach((r) => console.log(`    - ${r.href} ("${r.text}")`));
  }
  if (linkRestore.skipped.length > 0) {
    console.log(`[generate] link-restore: ${linkRestore.skipped.length} stripped known-route link(s) could not be safely restored (left as plain text):`);
    linkRestore.skipped.forEach((s) => console.log(`    - ${s.href} ("${s.text}") — ${s.reason}`));
  }

  const knownSlugs = getKnownSlugs({ generatedDir });
  const article = assembleArticle(reviewed, knownSlugs, topic.topic);

  console.log('[generate] running compliance gates (layer 1: regex scanner, layer 2: independent LLM review, layer 3: citation URL resolution)...');
  const gateResult = await runGates({ apiKey, article });

  // Durable per-host UNREACHABLE_LIKELY_BOT log, written regardless of
  // trip/success outcome -- a bot-blocked host is worth recording even on
  // an otherwise-clean run, and this is the only way the log accumulates a
  // real per-host hit rate across articles instead of reacting to one
  // impression (see citationHostLog.mjs). Committed, not gitignored, so it
  // survives CI's fresh checkout every run.
  const hostLogEntries = buildHostLogEntries({ runId: process.env.GITHUB_RUN_ID || 'local', sourceTopic: topic.topic, citationResults: gateResult.layer3.results });
  if (hostLogEntries.length > 0) {
    appendHostLogEntries(citationHostLogPath, hostLogEntries);
    console.log(`[generate] logged ${hostLogEntries.length} UNREACHABLE_LIKELY_BOT citation host(s) to ${path.relative(PROJECT_ROOT, citationHostLogPath)} (not a gate trip -- inconclusive, human decides)`);
  }
  // Surfaced unconditionally (trip or not) -- a bot-blocked citation on an
  // otherwise-clean, successfully-generated article is still worth a
  // human's attention in the PR, not just on a discarded run.
  if (gateResult.layer3.inconclusive.length > 0) {
    console.log('[generate] layer 3: UNREACHABLE_LIKELY_BOT citations (inconclusive, NOT a trip on their own, human decides):');
    gateResult.layer3.inconclusive.forEach((r) => {
      console.log(`    [${r.host}] status=${r.status} id=${r.id} "${r.sourceName}" — ${r.url}`);
    });
  }
  // LOG-ONLY, unconditional -- see findUncitedClaims()'s header comment.
  // Never affects trip/discard behavior; visible here purely so a false-
  // positive rate can eventually be measured across real runs.
  if (gateResult.layer1.uncitedClaimCandidates.length > 0) {
    console.log(`[generate] layer 1 (log-only): ${gateResult.layer1.uncitedClaimCandidates.length} uncited-claim candidate(s), not gate-trip-worthy yet:`);
    gateResult.layer1.uncitedClaimCandidates.forEach((f) => {
      console.log(`    [${f.subcategory}] "${f.matchedText}" — ${f.sentence}`);
    });
  }

  // report.article (title/slug of the discarded draft) is deliberately NOT
  // included here — only added in the success path below. A tripped run's
  // report becomes the rejected-attempt PR's body (render-report-md.mjs);
  // it must never carry the discarded article's identity, only the gate
  // findings that justified discarding it.
  const report = {
    generatedAt: new Date().toISOString(),
    topic,
    layer1: gateResult.layer1,
    layer2: gateResult.layer2,
    layer3: gateResult.layer3,
    // violationsFound (2026-08-03): previously computed but never carried
    // into the report — added so it's visible in the PR body/audit trail
    // and so computeAllSilent() (the auto-publish gate) has it without a
    // second parameter thread. Present on every outcome, not just
    // 'generated' — a tripped run's self-review pass still ran.
    // draftWasClean/valid/errors (2026-08-07): the self-review reporting
    // fix — see selfReviewSchema.mjs and autoPublishGate.mjs. valid=false
    // means draft_was_clean and violations_found disagreed; render-report-
    // md.mjs surfaces that explicitly rather than rendering the mismatch
    // as an ordinary-looking correction list.
    selfReview: {
      // Reconciled values (2026-12-03): these describe what actually
      // happened to the text, not only what the model reported. noOpEntries
      // carries, verbatim, anything the model listed while returning the
      // draft unchanged -- audit trail only, never counted.
      draftWasClean: selfReviewCheck.draftWasClean,
      violationsFound: selfReviewCheck.violationsFound,
      noOpEntries: selfReviewCheck.noOpEntries,
      changedFields: selfReviewCheck.changedFields,
      valid: selfReviewCheck.valid,
      errors: selfReviewCheck.errors,
    },
    outcome: null,
  };

  if (gateResult.tripped) {
    report.outcome = 'skipped';
    console.error(`[generate] TRIPPED — discarding. layer1=${gateResult.layer1.tripped} layer2=${gateResult.layer2.tripped} layer3=${gateResult.layer3.tripped}`);
    if (gateResult.layer1.tripped) {
      console.error('[generate] layer 1 (regex scanner) findings:');
      gateResult.layer1.findings.forEach((f) => {
        console.error(`    [${f.category}${f.subcategory ? ':' + f.subcategory : ''}] "${f.matchedText}" — ${f.sentence}`);
      });
    }
    if (gateResult.layer2.tripped) {
      console.error('[generate] layer 2 (LLM claim review) findings:');
      const c = gateResult.layer2.checklist;
      for (const [key, value] of Object.entries(c)) {
        if (key.endsWith('_claim') || key.endsWith('_mismatch') || key === 'uncited_statistic' || key === 'legal_duty_overstated') {
          if (value === true) console.error(`    [${key}] true — evidence: ${c[`${key.replace(/_claim$|_mismatch$|_overstated$/, '')}_evidence`] || c[key.replace('uncited_statistic', 'statistic_evidence')] || '(see checklist)'}`);
        }
      }
      console.error(`    full checklist: ${JSON.stringify(c)}`);
    }
    if (gateResult.layer3.tripped) {
      if (gateResult.layer3.failed.length > 0) {
        console.error('[generate] layer 3 (citation URL resolution) FAILED citations (dead link, not a bot-block):');
        gateResult.layer3.failed.forEach((r) => {
          console.error(`    [${r.host || '(unparseable)'}] status=${r.status ?? '(no response)'} id=${r.id} "${r.sourceName}" — ${r.url}${r.error ? ` — ${r.error}` : ''}`);
        });
      }
      if (gateResult.layer3.unsupported.length > 0) {
        console.error('[generate] layer 3 (citation URL resolution) RESOLVED_UNSUPPORTED citations (URL resolves, but the cited content is not actually there):');
        gateResult.layer3.unsupported.forEach((r) => {
          console.error(`    [${r.host}] status=${r.status} id=${r.id} "${r.sourceName}" — expected token "${r.token}" not found — ${r.url}`);
        });
      }
    }
    const { markerPath } = handleTrippedGate(report, { generatedDir, quarantinePath, topics, now });
    console.log(`[generate] rejected-attempt marker written to ${path.relative(PROJECT_ROOT, markerPath)} — this run's PR holds the topic while it stays open. MERGE records the rejection (marker becomes audit history; the quarantine record above governs availability). CLOSE unmerged overrides it: nothing lands and the topic returns to the queue.`);
    writeReport(report, reportPath);
    process.exitCode = 1;
    return;
  }

  const schemaCheck = validateArticleSchema(article);
  if (!schemaCheck.valid) {
    // Deliberately NOT setting report.article here (title/slug) — same
    // identity-withholding rule as a gate trip above; this report becomes
    // a rejected-attempt PR's body via handleTrippedGate below, exactly
    // like a gate trip, and must never carry the discarded draft's
    // identity, only the findings (here: schema errors) that justified
    // discarding it.
    report.outcome = 'schema_invalid';
    report.schemaErrors = schemaCheck.errors;
    console.error('[generate] article passed both compliance gates but FAILED schema validation:');
    schemaCheck.errors.forEach((e) => console.error(`    - ${e}`));
    const { markerPath } = handleTrippedGate(report, { generatedDir, quarantinePath, topics, now });
    console.log(`[generate] rejected-attempt marker written to ${path.relative(PROJECT_ROOT, markerPath)} — this run's PR holds the topic while it stays open. MERGE records the rejection (marker becomes audit history; the quarantine record above governs availability). CLOSE unmerged overrides it: nothing lands and the topic returns to the queue.`);
    writeReport(report, reportPath);
    process.exitCode = 1;
    return;
  }

  // Internal-link gate (Batch B, Part 3, 2026-08-08) — every internal href
  // in content_html must match the same knownRoutes list injected into the
  // draft prompt above. Runs after schema validation, same discard path as
  // a schema-invalid draft (handleTrippedGate below) -- a hallucinated
  // internal URL is exactly the same class of problem as a malformed
  // article: never written, never published, always leaves a rejected-
  // attempt marker so the topic isn't silently lost.
  const linkCheck = validateInternalLinks(article.content_html, knownRoutes);
  if (!linkCheck.valid) {
    report.outcome = 'internal_link_invalid';
    report.internalLinkErrors = linkCheck.invalidLinks;
    console.error('[generate] article passed schema validation but contains invented/unknown internal link(s):');
    linkCheck.invalidLinks.forEach((l) => console.error(`    - ${l}`));
    const { markerPath } = handleTrippedGate(report, { generatedDir, quarantinePath, topics, now });
    console.log(`[generate] rejected-attempt marker written to ${path.relative(PROJECT_ROOT, markerPath)} — this run's PR holds the topic while it stays open. MERGE records the rejection (marker becomes audit history; the quarantine record above governs availability). CLOSE unmerged overrides it: nothing lands and the topic returns to the queue.`);
    writeReport(report, reportPath);
    process.exitCode = 1;
    return;
  }
  if (linkCheck.checkedCount > 0) {
    console.log(`[generate] internal-link gate: ${linkCheck.checkedCount} internal link(s), all valid.`);
  }

  // Identity COMPLETENESS gate (hardening batch, 2026-08-25) — every
  // generated article's content_html must carry the full fixed identity
  // block (DRE #02034120, "Allison James," the reference phone number in
  // any formatting, askgeorgek@gmail.com). Same discard path as a schema-
  // invalid or internal-link-invalid draft, same reasoning: PR #35
  // ("Vail Ranch," 2026-08-23) shipped a closing paragraph that named
  // George but omitted the rest of the block entirely, caught only by the
  // supervised human PR read — neither compliance gate above was ever
  // designed to catch an OMITTED identity block, only a WRONG one (see
  // tools/blog-compliance/scan.js's findIdentityCompletenessErrors() header
  // comment). Structural now: a draft missing any of the four elements
  // never reaches outcome: 'generated' at all, exactly like a schema-
  // invalid or internal-link-invalid one.
  const identityCheck = validateIdentityCompleteness(article);
  if (!identityCheck.valid) {
    report.outcome = 'identity_incomplete';
    report.identityErrors = identityCheck.errors;
    console.error('[generate] article passed schema and internal-link validation but is missing required identity block element(s):');
    identityCheck.errors.forEach((e) => console.error(`    - ${e}`));
    const { markerPath } = handleTrippedGate(report, { generatedDir, quarantinePath, topics, now });
    console.log(`[generate] rejected-attempt marker written to ${path.relative(PROJECT_ROOT, markerPath)} — this run's PR holds the topic while it stays open. MERGE records the rejection (marker becomes audit history; the quarantine record above governs availability). CLOSE unmerged overrides it: nothing lands and the topic returns to the queue.`);
    writeReport(report, reportPath);
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(generatedDir, { recursive: true });
  const outPath = path.join(generatedDir, `${article.slug}.json`);
  fs.writeFileSync(outPath, `${JSON.stringify(article, null, 2)}\n`, 'utf8');

  // firstParagraphText (2026-08-31, live-run bug fix) -- computed here,
  // once, while `article` is still an in-memory object, and carried
  // forward on the report itself rather than making
  // buildNotificationEmailCli.mjs re-read the article file from disk
  // later. That file is gone from the runner's local working tree by the
  // time the "Build email content (article PR opened...)" workflow step
  // runs -- "Open PR with the generated article" (peter-evans/create-
  // pull-request@v6) commits it to the new PR branch and restores the
  // local tree for that path -- observed live, PR #40 (run 33428265910):
  // ENOENT, the build step silently produced no subject, and the "your
  // article awaits review" email never actually sent. See this file's own
  // git history / README.md for the full incident.
  report.article = { title: article.title, slug: article.slug, firstParagraphText: extractFirstParagraphText(article.content_html) };
  report.outcome = 'generated';
  report.outputPath = path.relative(PROJECT_ROOT, outPath);
  // allSilent (2026-08-03, owner decision; informational-only as of
  // 2026-08-31 — see README.md's decision record): computed here, once,
  // on the report object the PR body reads directly (render-report-md.mjs)
  // — never re-derived separately elsewhere, which would mean two places
  // could disagree about what "silent" means. Purely a quality signal for
  // the human reviewer now, never a workflow trigger — publication is
  // always a human Merge via publish-on-merge.yml. See autoPublishGate.mjs
  // for exactly what this requires.
  // Article shape (2026-12-03): internal-link count and word count of the
  // FINAL article. A finding here holds the PR for review -- it is read by
  // computeAllSilent() just below and by nothing that rejects a draft. See
  // articleShape.mjs.
  report.shape = checkArticleShape(article.content_html);
  if (report.shape.findings.length > 0) {
    console.log(`[generate] article shape: ${report.shape.findings.length} finding(s) -- held for review, NOT rejected:`);
    report.shape.findings.forEach((f) => console.log(`    - ${f.message}`));
  } else {
    console.log(`[generate] article shape: ${report.shape.wordCount} words, ${report.shape.internalLinkCount} internal link(s) -- within limits.`);
  }
  report.allSilent = computeAllSilent(report);
  writeReport(report, reportPath);

  console.log(`[generate] SUCCESS — wrote ${path.relative(PROJECT_ROOT, outPath)}`);
  console.log(`[generate] title: ${article.title}`);
  console.log(`[generate] published: ${article.published} (deliberately false — flipping to true is a separate, explicit edit, whether done by the auto-publish path or a human PR review)`);
  console.log(`[generate] allSilent: ${report.allSilent} (${report.allSilent ? 'eligible for auto-merge/auto-publish' : 'holds for a supervised human read'})`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(`[generate] FATAL: ${err.message}`);
    process.exitCode = 1;
  });
}
