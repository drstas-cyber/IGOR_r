import React from 'react';
import { Link } from 'react-router-dom';
import articles from '@/data/blog-articles.json';
import { formatArticleDate } from '@/lib/blog';
import { selectRelatedArticles } from '@/lib/relatedArticles';
// Class strings shared with the static copy of this block in the raw HTML
// (src/lib/blogPostMarkup.js, written by tools/seo-prerender.js).
import { RELATED_CLASSES, RELATED_HEADING, RELATED_COUNT } from '@/lib/blogPostMarkup';

// Batch B, AI SEO audit RISK #3 (2026-08-08) — deterministic, no-LLM
// related-articles block. Selection logic lives in
// src/lib/relatedArticles.js, shared with tools/seo-prerender.js's
// crawler-visible noscript injection so the two can never disagree about
// which articles are "related." Uses <Link> (SPA navigation), matching
// every other internal article link on this page (the "← Back to Blog"
// link above it). Renders nothing if there are 0 related articles
// (graceful degradation — a 1-article blog never shows an empty section).
export default function RelatedArticles({ currentSlug }) {
  const related = selectRelatedArticles({ currentSlug, articles, count: RELATED_COUNT });
  if (related.length === 0) return null;

  return (
    <section className={RELATED_CLASSES.section}>
      <h2 className={RELATED_CLASSES.heading}>{RELATED_HEADING}</h2>
      <div className={RELATED_CLASSES.grid}>
        {related.map((article) => (
          <Link
            key={article.slug}
            to={`/blog/${article.slug}/`}
            className={RELATED_CLASSES.card}
          >
            <span className={RELATED_CLASSES.cardDate}>
              {formatArticleDate(article.created_at)}
            </span>
            <span className={RELATED_CLASSES.cardTitle}>
              {article.title}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
