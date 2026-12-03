#!/usr/bin/env node
/* eslint-disable no-console */
// Thin CLI glue for the four email templates (notificationEmail.mjs) --
// reads whatever JSON/args a given trigger has available, calls the right
// pure builder, and writes `subject`/`html_body` to $GITHUB_OUTPUT so the
// calling workflow step can pass them straight into the notify-email
// composite action. All real content decisions live in
// notificationEmail.mjs (tested); this file only wires arguments to it,
// matching this repo's "pure core, thin I/O shell" split used everywhere
// else (setPublished.mjs, headersCacheEntry.mjs, publishOnMerge.mjs).
//
// Usage:
//   node buildNotificationEmailCli.mjs --kind=article-pr --report=<path> --preview-url=<url> --pr-url=<url>
//   node buildNotificationEmailCli.mjs --kind=rejected-pr --report=<path> --pr-url=<url>
//   node buildNotificationEmailCli.mjs --kind=published --slug=<slug> --title=<title>
//   node buildNotificationEmailCli.mjs --kind=failure --reason=<text> [--detail=<text>] --run-url=<url>
//   node buildNotificationEmailCli.mjs --kind=marker-merged --topic=<text> --marker-file=<path> --pr-url=<url> [--quarantine-file=<path>]
//
// --quarantine-file defaults to the real tools/blog-generator/topic-quarantine.json
// and production never passes it. It exists for pipeline-drill.yml's Drill 3,
// which needs a quarantine record for its fixture topic and must not write
// one into the real file (same pattern as markerMerged.mjs's `root`).
//
// Never throws past its own top-level catch -- see main()'s wrapper below.
// This is a notification convenience feature; a bug here must cost a
// missing email, never a red pipeline (the calling workflow step also
// sets continue-on-error: true as an independent second layer of the same
// guarantee, same pattern as updatePrPreviewLink.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractFirstParagraphText,
  buildArticlePrEmail,
  buildRejectedPrEmail,
  buildPublishedEmail,
  buildFailureEmail,
  buildMarkerMergedEmail,
  deriveFailureClassLabel,
  summarizeRejectionFindings,
  buildFailureDetail,
} from './notificationEmail.mjs';
import { buildGateSummaryLine } from './gateSummaryLine.mjs';
import { evaluatePublishStatus } from './publishStatusReport.mjs';
// BATCH F: hasCacheEntry was imported here but never called -- the published
// verdict has always come from evaluatePublishStatus() below. Option D
// removed that export, and the dead import alone was enough to crash this
// CLI at module load. Deliberately NOT replaced with the new validator:
// this file must keep inheriting the shared contract rather than parsing
// _headers itself.
import { articlePath } from './setPublished.mjs';
import { parseQuarantineState } from './quarantineState.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const HEADERS_PATH = path.join(PROJECT_ROOT, 'public', '_headers');
const QUARANTINE_PATH = path.join(__dirname, 'topic-quarantine.json');

const BLOG_DATA_PATH = path.join(PROJECT_ROOT, 'src', 'data', 'blog-articles.json');
const SITE = 'https://temeculavalleyhomes.us';

// Resolves a topic to its quarantine record for the notification copy.
// Uses the CANONICAL parser (parseQuarantineState) rather than a second
// JSON.parse of the same file -- one parser, one validation contract, so
// these emails can never disagree with what topic selection sees.
//
// FAIL-CLOSED, per the Phase 3 contract: a merged marker whose topic has
// no matching quarantine record is the ambiguous state Model A refuses to
// guess about. The calling workflow step is continue-on-error, so this
// degrades to a missing email rather than a blocked run -- which is the
// right trade against sending a confident email quoting a retry date that
// does not exist.
function quarantineRecordForTopic(topic, quarantinePath = QUARANTINE_PATH) {
  if (!topic) return null;
  const records = parseQuarantineState(fs.readFileSync(quarantinePath, 'utf8'));
  const record = records.find((r) => r.topic === topic);
  if (!record) {
    throw new Error(
      `[buildNotificationEmailCli] merged marker topic ${JSON.stringify(topic)} has no quarantine record in `
      + `${quarantinePath}. Under Model A the quarantine record is the hold and the marker is audit history, so this `
      + 'is an ambiguous state -- refusing to report a retry date that does not exist.'
    );
  }
  return record;
}

function argValue(flag) {
  const arg = process.argv.find((a) => a.startsWith(`--${flag}=`));
  return arg ? arg.slice(flag.length + 3) : undefined;
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function readBlogArticlesSlugs() {
  if (!fs.existsSync(BLOG_DATA_PATH)) return [];
  try {
    const parsed = readJson(BLOG_DATA_PATH);
    return Array.isArray(parsed) ? parsed.map((a) => a.slug).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function buildForKind(kind) {
  if (kind === 'article-pr') {
    const report = readJson(argValue('report'));
    // firstParagraphText (2026-08-31, live-run bug fix) -- read from the
    // REPORT first, where generate.mjs now computes and carries it
    // forward. Never re-read the article file from disk as the primary
    // path: by the time this step runs in the real workflow, "Open PR
    // with the generated article" (peter-evans/create-pull-request@v6)
    // has already committed that file to the new PR branch and restored
    // the runner's local working tree for that path, so it's gone --
    // observed live, PR #40 (run 33428265910): ENOENT, this step silently
    // produced no subject, and the "your article awaits review" email
    // never actually sent. The file-read below survives only as a
    // fallback for a report written before this field existed; it is not
    // expected to ever actually fire against a real report going forward.
    let firstParagraphText = report.article?.firstParagraphText;
    if (firstParagraphText === undefined) {
      const article = readJson(path.join(PROJECT_ROOT, report.outputPath));
      firstParagraphText = extractFirstParagraphText(article.content_html);
    }
    return buildArticlePrEmail({
      title: report.article?.title,
      firstParagraphText,
      previewUrl: argValue('preview-url') || null,
      gateSummaryLine: buildGateSummaryLine(report),
      prUrl: argValue('pr-url'),
    });
  }

  if (kind === 'rejected-pr') {
    const report = readJson(argValue('report'));
    return buildRejectedPrEmail({
      topic: report.topic?.topic,
      failureClassLabel: deriveFailureClassLabel(report.outcome === 'skipped' ? 'gate_trip' : report.outcome),
      findingsSummaryLines: summarizeRejectionFindings(report),
      prUrl: argValue('pr-url'),
    });
  }

  if (kind === 'published') {
    const slug = argValue('slug');
    const article = readJson(articlePath(slug));
    // --title is an optional override; the article file's own title (the
    // real source of truth) is the default, so neither caller (the
    // silent-auto-publish path in generate-article.yml, nor
    // publish-on-merge.yml) needs to separately thread a title through
    // upstream step outputs just for this email.
    const title = argValue('title') || article.title || slug;
    const headersText = fs.existsSync(HEADERS_PATH) ? fs.readFileSync(HEADERS_PATH, 'utf8') : '';
    const status = evaluatePublishStatus({ slug, article, headersText, blogArticlesSlugs: readBlogArticlesSlugs() });
    const verdictLabel = status.complete
      ? 'COMPLETE (local) — все проверки пройдены'
      : `INCOMPLETE — ${status.checks.filter((c) => !c.ok).map((c) => c.label).join('; ')}`;
    return buildPublishedEmail({ title, liveUrl: `${SITE}/blog/${slug}/`, verdictLabel });
  }

  if (kind === 'failure') {
    // Three, deliberately distinct ways to supply detail text, in
    // precedence order -- never more than one wins:
    //
    // --detail-file (2026-08-31, Task 3) -- a file already holding the
    //   FINAL, fully-decided detail text (e.g. checkGenerateFailureReason
    //   .mjs's structured-first output) -- read VERBATIM, no reprocessing.
    //   Multi-line-safe by construction (a file, not a shell argument),
    //   same reasoning --detail-log below already established.
    // --detail-log (2026-08-31, publish-on-merge FIX 2) -- a captured RAW
    //   run log (e.g. /tmp/publish-on-merge.log) that buildFailureDetail()
    //   turns into detail text, rather than trusting a hand-written guess
    //   frozen into the calling workflow (the 2026-08-25 red-run
    //   notification's original mistake -- see README.md's "Publish-on-
    //   merge" decision record). A missing or unreadable log file reads as
    //   "" -- buildFailureDetail's own neutral-message branch, never a
    //   crash here.
    // --detail -- a literal inline string (legacy/simple callers).
    const detailFilePath = argValue('detail-file');
    const detailLogPath = argValue('detail-log');
    let detailText = argValue('detail') || null;
    if (detailFilePath) {
      try {
        detailText = fs.readFileSync(detailFilePath, 'utf8');
      } catch {
        detailText = null; // falls through to buildFailureEmail's own neutral fallback
      }
    } else if (detailLogPath) {
      let logText = '';
      try {
        logText = fs.readFileSync(detailLogPath, 'utf8');
      } catch {
        logText = '';
      }
      detailText = buildFailureDetail(logText);
    }

    // --slug (FIX 3): undefined (flag never passed) -- caller has no slug
    // concept, line omitted (a caller that predates this convention).
    // Present but empty ("") -- caller DOES have a slug concept for this
    // alert but couldn't resolve one; maps to null so buildFailureEmail
    // says so explicitly rather than rendering a blank field.
    const slugArg = argValue('slug');
    const slug = slugArg === undefined ? undefined : (slugArg || null);

    return buildFailureEmail({
      reason: argValue('reason'),
      detailText,
      runUrl: argValue('run-url'),
      slug,
      // --failure-class (Task 4): undefined for any caller that hasn't
      // been updated to pass one -- buildFailureEmail's own fallback
      // keeps today's exact subject prefix for those.
      failureClass: argValue('failure-class'),
    });
  }

  if (kind === 'marker-merged') {
    const topic = argValue('topic') || null;
    const record = quarantineRecordForTopic(topic, argValue('quarantine-file') || QUARANTINE_PATH);
    return buildMarkerMergedEmail({
      topic,
      markerFilePath: argValue('marker-file') || null,
      prUrl: argValue('pr-url'),
      rejectionCount: record?.rejection_count,
      nextEligibleRetryAt: record?.next_eligible_retry_at,
    });
  }

  throw new Error(`unknown --kind="${kind}" (expected article-pr | rejected-pr | published | failure | marker-merged)`);
}

function writeOutputs({ subject, html }) {
  if (!process.env.GITHUB_OUTPUT) {
    console.log(JSON.stringify({ subject, html }, null, 2));
    return;
  }
  // subject is always a single line (a real title/topic could theoretically
  // contain a newline, so strip defensively rather than trust upstream data).
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `subject=${subject.replace(/\r?\n/g, ' ')}\n`);
  // html_body uses GitHub's multiline-output delimiter syntax with a
  // random delimiter (GitHub's own documented recommendation) so the body
  // itself can never accidentally collide with and truncate the block.
  const delim = `EMAIL_BODY_${Math.random().toString(36).slice(2)}`;
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `html_body<<${delim}\n${html}\n${delim}\n`);
}

function main() {
  const kind = argValue('kind');
  if (!kind) {
    console.error('[buildNotificationEmailCli] usage: node buildNotificationEmailCli.mjs --kind=<article-pr|rejected-pr|published|failure|marker-merged> [...]');
    process.exitCode = 1;
    return;
  }
  try {
    const { subject, html } = buildForKind(kind);
    writeOutputs({ subject, html });
    console.log(`[buildNotificationEmailCli] built "${kind}" email: ${subject}`);
  } catch (err) {
    // Never fatal -- see this file's header comment. Writes no outputs on
    // failure, which the calling notify-email composite action treats
    // exactly like "no subject provided" (see that action's own guard).
    console.error(`[buildNotificationEmailCli] non-fatal error building "${kind}" email: ${err.message}`);
  }
}

main();
