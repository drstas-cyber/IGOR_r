import React from 'react';
import { Helmet } from 'react-helmet';
import { Link, useParams } from 'react-router-dom';
import Navigation from './Navigation';
import Footer from './Footer';
import RelatedArticles from './RelatedArticles';
import articles from '@/data/blog-articles.json';
import { formatArticleDate, addLazyLoading, toJsonLdScript } from '@/lib/blog';
// Class strings shared with the static article markup that
// tools/seo-prerender.js writes into the raw HTML (src/lib/blogPostMarkup.js).
// Change them there, not here, so the two stay identical.
import { BLOG_POST_CLASSES, BACK_TO_BLOG_LABEL } from '@/lib/blogPostMarkup';

export default function BlogPostPage() {
  const { slug } = useParams();
  const article = articles.find((a) => a.slug === slug);

  if (!article) {
    return (
      <>
        <Helmet>
          <title>Article Not Found | Temecula Valley Homes</title>
          <meta name="robots" content="noindex, follow" />
        </Helmet>
        <Navigation />
        <main className="bg-[#0D2E3A] min-h-screen flex flex-col items-center justify-center text-center px-6 py-24">
          <span className="font-sans text-[13px] text-[#C8920A] uppercase tracking-[0.2em] font-semibold mb-4">
            Article Not Found
          </span>
          <h1 className="font-serif text-[32px] sm:text-[40px] text-white font-bold leading-[1.15] mb-4 max-w-2xl">
            We couldn't find that article
          </h1>
          <p className="font-sans text-[16px] text-gray-200 leading-[1.6] max-w-md font-light mb-8">
            It may have moved. Browse the rest of the blog instead.
          </p>
          <Link
            to="/blog/"
            className="bg-[#C8920A] hover:bg-[#B38209] text-[#12202A] px-8 py-3 min-h-[48px] flex items-center justify-center rounded-md font-bold transition-colors"
          >
            Back to Blog
          </Link>
        </main>
        <Footer />
      </>
    );
  }

  const canonical = `https://temeculavalleyhomes.us/blog/${article.slug}/`;
  const description = article.meta_description || article.excerpt || '';
  const contentHtml = addLazyLoading(article.content_html || '');
  const jsonLd = toJsonLdScript(article.jsonLd);
  const faqJsonLd = toJsonLdScript(article.faqJsonLd);

  return (
    <>
      <Helmet>
        <title>{article.title}</title>
        <meta name="description" content={description} />
        {/* Re-indexed 2026-07-26 — relaunched on the two-gate-verified
            self-hosted generator pipeline; see tools/blog-generator/README.md. */}
        <meta name="robots" content="index, follow" />
        <link rel="canonical" href={canonical} />
        <meta property="og:type" content="article" />
        <meta property="og:title" content={article.title} />
        <meta property="og:description" content={description} />
        <meta property="og:url" content={canonical} />
        {article.hero_image_url && <meta property="og:image" content={article.hero_image_url} />}
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={article.title} />
        <meta name="twitter:description" content={description} />
        {article.hero_image_url && <meta name="twitter:image" content={article.hero_image_url} />}
        {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />}
        {faqJsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqJsonLd }} />}
      </Helmet>

      <Navigation />
      <main className={BLOG_POST_CLASSES.main}>
        <article className={BLOG_POST_CLASSES.article}>
          <Link to="/blog/" className={BLOG_POST_CLASSES.backLink}>
            {BACK_TO_BLOG_LABEL}
          </Link>

          <span className={BLOG_POST_CLASSES.date}>
            {formatArticleDate(article.created_at)}
          </span>
          <h1 className={BLOG_POST_CLASSES.h1}>
            {article.title}
          </h1>

          {article.hero_image_url && (
            <img
              src={article.hero_image_url}
              alt={article.title}
              loading="lazy"
              decoding="async"
              className={BLOG_POST_CLASSES.heroImage}
            />
          )}

          <div className={BLOG_POST_CLASSES.prose} dangerouslySetInnerHTML={{ __html: contentHtml }} />

          <RelatedArticles currentSlug={article.slug} />
        </article>
      </main>
      <Footer />
    </>
  );
}
