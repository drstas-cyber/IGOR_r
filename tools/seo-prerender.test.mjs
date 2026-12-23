import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildWebPageJsonLd, patchNoscriptH1, demoteNoscriptH1, HOMEPAGE_ITEMLIST_JSONLD, HOMEPAGE_SERVICE_JSONLD,
  buildArticlePageHtml, checkStaticArticleHtml, collectStaticBodyFailures,
  buildSitemap, articleLastmod,
} from './seo-prerender.js';
import {
  generateLlmsTxt, buildBlogEntries, resolveConstant, absoluteUrl, SITE as LLMS_SITE,
} from './generate-llms.js';
import {
  renderStaticBlogPostHtml, renderStaticNavHtml, BLOG_POST_CLASSES, NAV_CLASSES, RELATED_CLASSES,
} from '../src/lib/blogPostMarkup.js';
import { formatArticleDate } from '../src/lib/blog.js';

const COMPONENTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'components');

function article(overrides = {}) {
  return {
    slug: 'article-a',
    title: 'Understanding HOA Fees',
    meta_description: 'A clear explanation of HOA fees.',
    keywords: ['hoa fees'],
    created_at: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

// Batch A, AI SEO audit item 1 (2026-08-07): every route used to ship the
// SAME hardcoded WebPage.@id/url, pointing at the homepage. buildWebPageJsonLd()
// is the fix -- these tests prove it's genuinely route-specific, not just
// plumbing that happens to work for one case.
describe('buildWebPageJsonLd — route-specific WebPage schema (2026-08-07)', () => {
  test('builds a WebPage entity keyed to the given url, not a fixed homepage url', () => {
    const result = buildWebPageJsonLd({
      url: 'https://temeculavalleyhomes.us/contact/',
      name: 'Contact George Khazanovskiy | Temecula Realtor',
      description: 'Contact George Khazanovskiy — experienced Temecula Valley Realtor.',
    });
    assert.equal(result['@type'], 'WebPage');
    assert.equal(result.url, 'https://temeculavalleyhomes.us/contact/');
    assert.equal(result['@id'], 'https://temeculavalleyhomes.us/contact/#webpage');
    assert.equal(result.name, 'Contact George Khazanovskiy | Temecula Realtor');
    assert.equal(result.description, 'Contact George Khazanovskiy — experienced Temecula Valley Realtor.');
  });

  test('two different routes produce two different @id/url pairs', () => {
    const home = buildWebPageJsonLd({ url: 'https://temeculavalleyhomes.us/', name: 'Home', description: 'd1' });
    const about = buildWebPageJsonLd({ url: 'https://temeculavalleyhomes.us/about-george/', name: 'About', description: 'd2' });
    assert.notEqual(home['@id'], about['@id']);
    assert.notEqual(home.url, about.url);
  });

  test('a blog article url produces an article-specific @id, not the blog index or homepage', () => {
    const article = buildWebPageJsonLd({
      url: 'https://temeculavalleyhomes.us/blog/how-to-prepare-a-home-for-sale-temecula/',
      name: "Preparing Your Temecula Home for Sale: A Seller's Checklist",
      description: 'A practical checklist for preparing your Temecula home for sale.',
    });
    assert.equal(article['@id'], 'https://temeculavalleyhomes.us/blog/how-to-prepare-a-home-for-sale-temecula/#webpage');
  });

  test('always links into the same global website/agent graph, regardless of route', () => {
    const result = buildWebPageJsonLd({ url: 'https://temeculavalleyhomes.us/sell-my-house/', name: 'n', description: 'd' });
    assert.deepEqual(result.isPartOf, { '@id': 'https://temeculavalleyhomes.us/#website' });
    assert.deepEqual(result.about, { '@id': 'https://temeculavalleyhomes.us/#agent' });
    assert.deepEqual(result.mainEntity, { '@id': 'https://temeculavalleyhomes.us/#agent' });
  });
});

// "Prove it red first" — the exact bug this fix exists to catch: a naive
// implementation that just returns a fixed, hardcoded WebPage object
// (mirroring the pre-fix index.html behavior) cannot distinguish routes at
// all. Demonstrates why a per-call url/name/description is necessary.
describe('regression: a fixed WebPage object cannot be route-specific', () => {
  function naiveFixedWebPage() {
    // Deliberately wrong: mirrors the OLD hardcoded index.html block,
    // always the homepage's own identity regardless of which route asks.
    return {
      '@type': 'WebPage',
      '@id': 'https://temeculavalleyhomes.us/#webpage',
      url: 'https://temeculavalleyhomes.us',
    };
  }

  test('RED: the naive fixed WebPage is identical for every route — the exact pre-fix bug', () => {
    const forContact = naiveFixedWebPage();
    const forAbout = naiveFixedWebPage();
    assert.equal(forContact['@id'], forAbout['@id'], 'demonstrating the naive object is route-blind, not asserting correct behavior');
    assert.equal(forContact.url, 'https://temeculavalleyhomes.us', 'demonstrating every route wrongly claims to be the homepage');
  });

  test('GREEN: buildWebPageJsonLd produces genuinely different identities for the same two routes', () => {
    const forContact = buildWebPageJsonLd({ url: 'https://temeculavalleyhomes.us/contact/', name: 'Contact', description: 'd' });
    const forAbout = buildWebPageJsonLd({ url: 'https://temeculavalleyhomes.us/about-george/', name: 'About', description: 'd' });
    assert.notEqual(forContact['@id'], forAbout['@id']);
    assert.notEqual(forContact.url, 'https://temeculavalleyhomes.us');
    assert.notEqual(forAbout.url, 'https://temeculavalleyhomes.us');
  });
});

// Batch A, AI SEO audit item 2 (2026-08-07): the static shell's <noscript>
// H1 used to be hardcoded to the homepage's own heading on every route.
describe('patchNoscriptH1 — route-specific static shell H1 (2026-08-07)', () => {
  function fixtureHtml(h1Text) {
    return `<!DOCTYPE html><html><head></head><body>
      <div id="root"></div>
      <noscript>
        <div>
          <h1>${h1Text}</h1>
          <p>some fallback content</p>
        </div>
      </noscript>
    </body></html>`;
  }

  test('replaces the noscript H1 text with the given route-specific text', () => {
    const html = fixtureHtml('Temecula Valley Homes For Sale — George Khazanovskiy, Realtor');
    const patched = patchNoscriptH1(html, 'Homes For Sale in Temecula');
    assert.match(patched, /<h1>Homes For Sale in Temecula<\/h1>/);
    assert.doesNotMatch(patched, /Temecula Valley Homes For Sale — George Khazanovskiy, Realtor/);
  });

  test('exactly one <h1> remains after patching — never zero, never two', () => {
    const html = fixtureHtml('Temecula Valley Homes For Sale — George Khazanovskiy, Realtor');
    const patched = patchNoscriptH1(html, 'Sell Your Temecula Home for Top Dollar');
    const matches = patched.match(/<h1[^>]*>/g) || [];
    assert.equal(matches.length, 1);
  });

  test('html-escapes the H1 text (defense in depth, matches htmlEscapeText used elsewhere in this file)', () => {
    const html = fixtureHtml('placeholder');
    const patched = patchNoscriptH1(html, 'Buyers & Sellers <script>');
    assert.match(patched, /Buyers &amp; Sellers &lt;script&gt;/);
  });

  test('no-op when h1Text is falsy — never blanks out the fallback H1', () => {
    const html = fixtureHtml('Temecula Valley Homes For Sale — George Khazanovskiy, Realtor');
    const patched = patchNoscriptH1(html, undefined);
    assert.equal(patched, html);
  });
});

// "Prove it red first" for the H1 fix — the exact pre-fix bug: every route
// carried the identical hardcoded H1 because nothing patched it per route.
describe('regression: an unpatched shell H1 is identical on every route', () => {
  test('RED: two different routes with no H1 patching produce the same H1 text — the exact pre-fix bug', () => {
    const SHARED_UNPATCHED_HTML = '<html><body><noscript><h1>Temecula Valley Homes For Sale — George Khazanovskiy, Realtor</h1></noscript></body></html>';
    const contactHtml = SHARED_UNPATCHED_HTML; // no per-route patch applied
    const aboutHtml = SHARED_UNPATCHED_HTML; // no per-route patch applied
    assert.equal(contactHtml, aboutHtml, 'demonstrating the pre-fix state: identical shell H1 regardless of route');
  });

  test('GREEN: patchNoscriptH1 makes the same starting HTML diverge per route', () => {
    const SHARED_UNPATCHED_HTML = '<html><body><noscript><h1>Temecula Valley Homes For Sale — George Khazanovskiy, Realtor</h1></noscript></body></html>';
    const contactHtml = patchNoscriptH1(SHARED_UNPATCHED_HTML, 'George Khazanovskiy');
    const aboutHtml = patchNoscriptH1(SHARED_UNPATCHED_HTML, 'Meet George Khazanovskiy — Temecula Valley Realtor');
    assert.notEqual(contactHtml, aboutHtml);
  });
});

// Batch A, AI SEO audit item 5 (2026-08-07): ItemList/Service scoping is
// enforced by main()'s route loop (only injected inside the `route.path
// === '/'` branch) rather than by these constants themselves — these tests
// just confirm the constants that DO get scoped are still intact/valid
// after being moved out of index.html verbatim.
// Static article body in the raw HTML (2026-12-22). Article bodies used to
// be CSR-only: #root was empty in every /blog/<slug>/ file, so crawlers that
// don't run JavaScript saw no article text. buildArticlePageHtml() now writes
// the article inside #root (src/lib/blogPostMarkup.js); checkStaticArticleHtml()
// is the build gate. These tests use a small fixture of the real shell's
// shape (head tags patchHead() rewrites, empty #root, sitewide <noscript>
// with its own <h1>).
function shellFixture() {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Temecula Valley Homes</title>
    <meta name="description" content="shell description" />
    <link rel="canonical" href="https://temeculavalleyhomes.us/" />
    <meta name="robots" content="index, follow" />
    <meta property="og:title" content="shell" />
    <meta property="og:description" content="shell" />
    <meta property="og:url" content="https://temeculavalleyhomes.us/" />
    <meta property="og:image" content="https://temeculavalleyhomes.us/og.jpg" />
    <meta property="og:image:secure_url" content="https://temeculavalleyhomes.us/og.jpg" />
    <meta name="twitter:title" content="shell" />
    <meta name="twitter:description" content="shell" />
    <meta name="twitter:image" content="https://temeculavalleyhomes.us/og.jpg" />
  </head>
  <body>
    <div id="root"></div>

    <!-- SEO + AI crawler fallback content -->
    <noscript>
      <div>
        <h1>Temecula Valley Homes For Sale — George Khazanovskiy, Realtor</h1>
        <p>Contact George</p>
      </div>
    </noscript>
  </body>
</html>`;
}

function blogArticle(overrides = {}) {
  return article({
    published: true,
    hero_image_url: null,
    content_html: '<h2>Section</h2><p>First paragraph.</p><p>Second paragraph.</p>',
    jsonLd: { '@context': 'https://schema.org', '@type': 'Article', headline: 'x' },
    ...overrides,
  });
}

const DOLLAR_BODY = "<p>The fee is $20. Patterns: $& and $$ and $' and $` stay literal.</p><p>Second $1 paragraph.</p>";

describe('buildArticlePageHtml — article body in the raw HTML (2026-12-22)', () => {
  const POOL = [
    blogArticle({ slug: 'current', title: 'Understanding HOA Fees', keywords: ['hoa fees'] }),
    blogArticle({ slug: 'related-1', title: 'HOA Fees Explained', keywords: ['hoa fees'], created_at: '2026-08-02T18:00:00.000Z' }),
    blogArticle({ slug: 'related-2', title: 'Planned Community Guide', keywords: ['hoa fees'], created_at: '2026-08-03T18:00:00.000Z' }),
  ];

  test('puts the h1, date and full body inside #root', () => {
    const { html } = buildArticlePageHtml(shellFixture(), POOL[0], POOL);
    const root = html.slice(html.indexOf('<div id="root">'), html.indexOf('<!-- SEO + AI crawler fallback content -->'));
    assert.match(root, /<h1 class="[^"]+">Understanding HOA Fees<\/h1>/);
    assert.ok(root.includes(`<span class="${BLOG_POST_CLASSES.date}">${formatArticleDate(POOL[0].created_at)}</span>`));
    assert.ok(root.includes('<div class="blog-prose"><h2>Section</h2><p>First paragraph.</p><p>Second paragraph.</p></div>'));
    assert.ok(root.startsWith('<div id="root"><nav '), 'static menu bar first, like the React page');
  });

  test('exactly one <h1> in the page: the sitewide noscript <h1> is demoted, its text kept', () => {
    const { html } = buildArticlePageHtml(shellFixture(), POOL[0], POOL);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
    assert.match(html, /<noscript>[\s\S]*<p><strong>Temecula Valley Homes For Sale — George Khazanovskiy, Realtor<\/strong><\/p>[\s\S]*<\/noscript>/);
  });

  test('related articles appear once, inside #root, and not as a separate <noscript> block', () => {
    const { html } = buildArticlePageHtml(shellFixture(), POOL[0], POOL);
    assert.equal(html.split('Related articles</h2>').length - 1, 1);
    const root = html.slice(html.indexOf('<div id="root">'), html.indexOf('<!-- SEO + AI crawler fallback content -->'));
    assert.match(root, /href="\/blog\/related-1\/"/);
    assert.match(root, /href="\/blog\/related-2\/"/);
    assert.doesNotMatch(root, /href="\/blog\/current\/"/, 'never links to itself');
    assert.doesNotMatch(html, /<noscript>\s*<div[^>]*>\s*<h2>Related/);
  });

  test('"$" in the title, description and body is kept literally (function replacers)', () => {
    const a = blogArticle({ slug: 'dollar', title: 'A $& Title $$ with $\' signs', meta_description: 'Costs $20 and $& more', content_html: DOLLAR_BODY });
    const { html } = buildArticlePageHtml(shellFixture(), a, [a]);
    assert.ok(html.includes('<div class="blog-prose">' + DOLLAR_BODY + '</div>'), 'body unchanged');
    assert.ok(html.includes('<title>A $&amp; Title $$ with $\' signs</title>'));
    assert.ok(html.includes('<meta name="description" content="Costs $20 and $&amp; more" />'));
    assert.ok(html.includes('<h1 class="' + BLOG_POST_CLASSES.h1 + '">A $&amp; Title $$ with $\' signs</h1>'));
    assert.deepEqual(checkStaticArticleHtml(html, a), []);
  });

  test('null hero image: no <img>, shell og:image/twitter:image left untouched, still passes the gate', () => {
    const a = blogArticle({ slug: 'no-hero', hero_image_url: null });
    const { html } = buildArticlePageHtml(shellFixture(), a, [a]);
    assert.doesNotMatch(html.slice(html.indexOf('<div id="root">')), /<img /);
    assert.ok(html.includes('<meta property="og:image" content="https://temeculavalleyhomes.us/og.jpg" />'));
    assert.deepEqual(checkStaticArticleHtml(html, a), []);
  });

  test('hero image present: rendered like BlogPostPage.jsx (lazy, async, same classes)', () => {
    const a = blogArticle({ slug: 'hero', hero_image_url: 'https://example.com/h.jpg' });
    const { html } = buildArticlePageHtml(shellFixture(), a, [a]);
    assert.ok(html.includes(`<img src="https://example.com/h.jpg" alt="Understanding HOA Fees" loading="lazy" decoding="async" class="${BLOG_POST_CLASSES.heroImage}">`));
    assert.ok(html.includes('<meta property="og:image" content="https://example.com/h.jpg" />'));
  });

  test('an unpublished article gets no static body (#root stays empty)', () => {
    const a = blogArticle({ slug: 'draft', published: false });
    const { html } = buildArticlePageHtml(shellFixture(), a, [a]);
    assert.ok(html.includes('<div id="root"></div>'));
    assert.doesNotMatch(html, /First paragraph/);
  });

  test('html-escapes titles in the h1 and in related cards', () => {
    const a = blogArticle({ slug: 'a', title: 'Buyers & Sellers <script>', keywords: ['k'] });
    const b = blogArticle({ slug: 'b', title: 'Fees & <b>Taxes</b>', keywords: ['k'] });
    const { html } = buildArticlePageHtml(shellFixture(), a, [a, b]);
    assert.ok(html.includes('>Buyers &amp; Sellers &lt;script&gt;</h1>'));
    assert.ok(html.includes('>Fees &amp; &lt;b&gt;Taxes&lt;/b&gt;</span>'));
  });
});

describe('demoteNoscriptH1 (2026-12-22)', () => {
  test('turns the first <h1> into a bold paragraph with the same text', () => {
    assert.equal(demoteNoscriptH1('<noscript><h1 class="x">Hi &amp; bye</h1></noscript>'), '<noscript><p><strong>Hi &amp; bye</strong></p></noscript>');
  });
  test('no-op when there is no <h1>', () => {
    assert.equal(demoteNoscriptH1('<p>none</p>'), '<p>none</p>');
  });
});

describe('patchNoscriptH1 — "$" in the text is kept literally (2026-12-22)', () => {
  test('$&, $$ and $\' are not treated as replacement patterns', () => {
    const out = patchNoscriptH1('<noscript><h1>old</h1></noscript>', "Fees $& $$ $' $20");
    assert.equal(out, "<noscript><h1>Fees $&amp; $$ $' $20</h1></noscript>");
  });
});

describe('build gate — checkStaticArticleHtml / collectStaticBodyFailures (2026-12-22)', () => {
  const page = (a) => ({ routePath: `/blog/${a.slug}/`, html: buildArticlePageHtml(shellFixture(), a, [a]).html, article: a });

  test('passes for a normal published article', () => {
    assert.deepEqual(collectStaticBodyFailures([page(blogArticle())]), []);
  });

  test('empty #root: the error names the slug and what is missing (null-hero article)', () => {
    const a = blogArticle({ slug: 'null-hero-article', hero_image_url: null });
    const p = page(a);
    p.html = p.html.replace(/<div id="root">[\s\S]*?<\/main><\/div>/, () => '<div id="root"></div>');
    const [line, ...rest] = collectStaticBodyFailures([p]);
    assert.equal(rest.length, 0);
    assert.match(line, /^\/blog\/null-hero-article\/ \(slug "null-hero-article"\): /);
    assert.match(line, /#root is empty/);
    assert.match(line, /expected exactly 1 <h1>, found 0/);
    assert.match(line, /full article body missing from #root/);
  });

  test('body missing on a "$" article: the error names the slug and says the body is missing', () => {
    const a = blogArticle({ slug: 'dollar-article', content_html: DOLLAR_BODY });
    const p = page(a);
    p.html = p.html.replace('<div class="blog-prose">' + DOLLAR_BODY + '</div>', () => '<div class="blog-prose"></div>');
    const lines = collectStaticBodyFailures([p]);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^\/blog\/dollar-article\/ \(slug "dollar-article"\): full article body missing from #root$/);
  });

  test('a second <h1> is reported', () => {
    const a = blogArticle({ slug: 'two-h1' });
    const p = page(a);
    p.html = p.html.replace('<p><strong>Temecula Valley', () => '<h1>Temecula Valley');
    assert.match(collectStaticBodyFailures([p])[0], /expected exactly 1 <h1>, found 2/);
  });

  test('empty content_html and missing date are reported by name', () => {
    const a = blogArticle({ slug: 'empty', content_html: '', created_at: undefined });
    const line = collectStaticBodyFailures([page(a)])[0];
    assert.match(line, /article body missing \(content_html is empty\)/);
    assert.match(line, /no displayable date/);
  });

  test('unpublished articles are not checked', () => {
    const a = blogArticle({ slug: 'draft', published: false });
    assert.deepEqual(collectStaticBodyFailures([page(a)]), []);
  });
});

// Keeping the static markup and the React components in sync: the class
// strings live once, in src/lib/blogPostMarkup.js. These read the component
// sources (Node can't import JSX) to make sure they still use the shared
// constants instead of drifting back to their own copies.
describe('static markup and React components share their class strings (2026-12-22)', () => {
  const read = (f) => fs.readFileSync(path.join(COMPONENTS_DIR, f), 'utf8');

  test('Navigation.jsx uses NAV_CLASSES for every element the static menu bar renders', () => {
    const src = read('Navigation.jsx');
    for (const key of ['nav', 'inner', 'row', 'brandLink', 'brandName', 'brandTagline', 'links', 'link', 'actions', 'ruLink', 'callLink', 'callButton', 'callLabelWide', 'callLabelNarrow', 'menuButton', 'menuPanel', 'menuList', 'menuLink']) {
      assert.ok(src.includes(`NAV_CLASSES.${key}`), `Navigation.jsx should use NAV_CLASSES.${key}`);
    }
    assert.ok(!/className="/.test(src), 'Navigation.jsx should have no literal className strings');
  });

  test('BlogPostPage.jsx uses BLOG_POST_CLASSES for the article (found-article branch)', () => {
    const src = read('BlogPostPage.jsx');
    for (const key of ['main', 'article', 'backLink', 'date', 'h1', 'heroImage', 'prose']) {
      assert.ok(src.includes(`BLOG_POST_CLASSES.${key}`), `BlogPostPage.jsx should use BLOG_POST_CLASSES.${key}`);
    }
  });

  test('RelatedArticles.jsx uses RELATED_CLASSES and has no literal className strings', () => {
    const src = read('RelatedArticles.jsx');
    for (const key of ['section', 'heading', 'grid', 'card', 'cardDate', 'cardTitle']) {
      assert.ok(src.includes(`RELATED_CLASSES.${key}`), `RelatedArticles.jsx should use RELATED_CLASSES.${key}`);
    }
    assert.ok(!/className="/.test(src));
  });

  test('the static markup uses the same constants', () => {
    const nav = renderStaticNavHtml();
    for (const key of ['nav', 'inner', 'row', 'brandLink', 'brandName', 'brandTagline', 'links', 'link', 'actions', 'ruLink', 'callLink', 'callLabelWide', 'callLabelNarrow', 'menuButton', 'menuPanel', 'menuList', 'menuLink']) {
      assert.ok(nav.includes(`class="${NAV_CLASSES[key]}"`), `static nav should use NAV_CLASSES.${key}`);
    }
    const a = blogArticle({ slug: 'a', keywords: ['k'] });
    const b = blogArticle({ slug: 'b', keywords: ['k'] });
    const html = renderStaticBlogPostHtml(a, [a, b]);
    for (const key of ['main', 'article', 'backLink', 'date', 'h1', 'prose']) {
      assert.ok(html.includes(`class="${BLOG_POST_CLASSES[key]}"`), `static article should use BLOG_POST_CLASSES.${key}`);
    }
    for (const key of Object.keys(RELATED_CLASSES)) {
      assert.ok(html.includes(`class="${RELATED_CLASSES[key]}"`), `static related block should use RELATED_CLASSES.${key}`);
    }
  });
});

// Mobile menu on Navigation.jsx pages (2026-12-22). The static copy is the
// component's first render: menu closed, panel hidden, same 6 links.
describe('static menu bar — closed mobile menu and header colors (2026-12-22)', () => {
  const nav = renderStaticNavHtml();

  test('closed menu button with aria-label, aria-expanded="false" and aria-controls pointing at the panel', () => {
    assert.match(nav, /<button type="button" class="[^"]*md:hidden[^"]*" aria-label="Menu" aria-expanded="false" aria-controls="subpage-nav-menu">☰<\/button>/);
    assert.match(nav, /<div id="subpage-nav-menu" class="[^"]*" hidden="">/);
  });

  test('the panel holds the same 6 links as the desktop row, in the same order', () => {
    const panel = nav.slice(nav.indexOf('id="subpage-nav-menu"'));
    const desktop = nav.slice(nav.indexOf(`class="${NAV_CLASSES.links}"`), nav.indexOf(`class="${NAV_CLASSES.actions}"`));
    const hrefs = (h) => [...h.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(hrefs(panel).length, 6);
    assert.deepEqual(hrefs(panel), hrefs(desktop));
  });

  test('tel: link unchanged, Call button out of the tab order, gold colors', () => {
    assert.match(nav, /<a class="[^"]*" href="tel:\+16192772766"><button tabindex="-1" class="[^"]*bg-\[#C8920A\][^"]*text-\[#12202A\][^"]*">/);
    assert.match(NAV_CLASSES.brandName, /text-\[#C8920A\]/);
    assert.doesNotMatch(NAV_CLASSES.brandName, /text-accent/);
  });

  test('callButtonRendered contains every class passed to <Button> (keeps the static copy honest)', () => {
    for (const cls of NAV_CLASSES.callButton.split(' ')) {
      assert.ok(NAV_CLASSES.callButtonRendered.split(' ').includes(cls), `callButtonRendered is missing "${cls}"`);
    }
  });
});

describe('formatArticleDate — America/Los_Angeles, display only (2026-12-22)', () => {
  test('a UTC timestamp after midnight UTC but before midnight Pacific shows the Pacific date', () => {
    assert.equal(formatArticleDate('2026-12-23T01:14:35.000Z'), 'December 22, 2026');
  });
  test('the same day in both timezones is unchanged', () => {
    assert.equal(formatArticleDate('2026-12-22T20:00:00.000Z'), 'December 22, 2026');
  });
  test('invalid or missing input still returns an empty string', () => {
    assert.equal(formatArticleDate(''), '');
    assert.equal(formatArticleDate('not a date'), '');
  });
});

describe('HOMEPAGE_ITEMLIST_JSONLD / HOMEPAGE_SERVICE_JSONLD — moved verbatim from index.html (2026-08-07)', () => {
  test('ItemList has all 8 neighborhoods, unchanged', () => {
    assert.equal(HOMEPAGE_ITEMLIST_JSONLD['@type'], 'ItemList');
    assert.equal(HOMEPAGE_ITEMLIST_JSONLD.numberOfItems, 8);
    assert.equal(HOMEPAGE_ITEMLIST_JSONLD.itemListElement.length, 8);
  });

  test('Service references the sitewide #agent entity, unchanged', () => {
    assert.equal(HOMEPAGE_SERVICE_JSONLD['@type'], 'Service');
    assert.deepEqual(HOMEPAGE_SERVICE_JSONLD.provider, { '@id': 'https://temeculavalleyhomes.us/#agent' });
  });

  test('both constants parse cleanly through JSON.stringify/parse (schema-valid JSON)', () => {
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(HOMEPAGE_ITEMLIST_JSONLD)));
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(HOMEPAGE_SERVICE_JSONLD)));
  });
});

// ---------------------------------------------------------------------------
// sitemap.xml <lastmod> (2026-12-23): articles carry updated_at, else
// created_at; every other URL has none. No build date anywhere.
describe('sitemap lastmod', () => {
  test('articleLastmod prefers updated_at, falls back to created_at, else null', () => {
    assert.equal(articleLastmod({ created_at: '2026-12-03T12:14:11.162Z' }), '2026-12-03T12:14:11.162Z');
    assert.equal(articleLastmod({ created_at: '2026-12-03T12:14:11.162Z', updated_at: '2026-12-20T08:00:00Z' }), '2026-12-20T08:00:00.000Z');
    assert.equal(articleLastmod({ created_at: '2026-12-03T12:14:11.162Z', updated_at: 'not a date' }), '2026-12-03T12:14:11.162Z');
    assert.equal(articleLastmod({}), null);
    assert.equal(articleLastmod({ created_at: 'garbage' }), null);
  });

  test('buildSitemap writes <lastmod> only where a route has one, never the build date', () => {
    const xml = buildSitemap([
      { path: '/', priority: 1.0, changefreq: 'weekly' },
      { path: '/blog/', priority: 0.6, changefreq: 'weekly' },
      { path: '/blog/a/', priority: 0.6, changefreq: 'monthly', lastmod: '2026-12-03T12:14:11.162Z' },
      { path: '/blog/b/', priority: 0.6, changefreq: 'monthly' },
    ]);
    const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
    assert.equal(urls.length, 4);
    assert.deepEqual(urls.map((u) => u.match(/<loc>(.*?)<\/loc>/)[1]), [
      'https://temeculavalleyhomes.us/', 'https://temeculavalleyhomes.us/blog/',
      'https://temeculavalleyhomes.us/blog/a/', 'https://temeculavalleyhomes.us/blog/b/',
    ]);
    assert.ok(!urls[0].includes('<lastmod>'));
    assert.ok(!urls[1].includes('<lastmod>'));
    assert.ok(urls[2].includes('<lastmod>2026-12-03T12:14:11.162Z</lastmod>'));
    assert.ok(!urls[3].includes('<lastmod>'));
    const today = new Date().toISOString().slice(0, 10);
    assert.ok(!xml.includes(`<lastmod>${today}`), 'no build-date lastmod');
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.equal((xml.match(/<urlset /g) || []).length, 1);
    assert.ok(xml.trimEnd().endsWith('</urlset>'));
  });
});

// ---------------------------------------------------------------------------
// llms.txt (2026-12-23): absolute URLs, the blog index, and every published
// article from the same data the site uses.
describe('llms.txt', () => {
  const pages = [
    { url: '/contact/', title: 'Contact', description: 'Contact page' },
    { url: '/blog/', title: 'Blog', description: 'Blog index' },
  ];
  const articles = [
    { slug: 'older', title: 'Older one', meta_description: 'Old desc', created_at: '2026-10-01T00:00:00Z', published: true },
    { slug: 'newer', title: 'Newer [one]', meta_description: 'New\ndesc with $& and $1', created_at: '2026-12-01T00:00:00Z', published: true },
    { slug: 'draft', title: 'Draft', meta_description: 'x', created_at: '2026-12-02T00:00:00Z', published: false },
    { slug: 'nopub', title: 'No flag', meta_description: 'x', created_at: '2026-12-02T00:00:00Z' },
    { slug: 'older', title: 'Older one dup', meta_description: 'dup', created_at: '2026-09-01T00:00:00Z', published: true },
    { title: 'No slug', published: true },
  ];

  test('every published article once, newest first, no unpublished, absolute URLs', () => {
    const out = generateLlmsTxt(pages, articles);
    const lines = out.split('\n').filter((l) => l.startsWith('- ['));
    assert.equal(lines.length, 4);
    assert.ok(!/\]\(\//.test(out), 'no relative links');
    assert.ok(out.includes('- [Contact](https://temeculavalleyhomes.us/contact/): Contact page'));
    assert.ok(out.includes('- [Blog](https://temeculavalleyhomes.us/blog/): Blog index'));
    const blog = out.split('## Blog articles\n')[1].trim().split('\n');
    assert.deepEqual(blog, [
      '- [Newer \\[one\\]](https://temeculavalleyhomes.us/blog/newer/): New desc with $& and $1',
      '- [Older one](https://temeculavalleyhomes.us/blog/older/): Old desc',
    ]);
    assert.ok(!out.includes('/blog/draft/') && !out.includes('/blog/nopub/'));
  });

  test('no Blog articles section when there are none; helpers behave', () => {
    assert.ok(!generateLlmsTxt(pages, []).includes('## Blog articles'));
    assert.deepEqual(buildBlogEntries(null), []);
    assert.equal(absoluteUrl('/x/'), 'https://temeculavalleyhomes.us/x/');
    assert.equal(absoluteUrl('https://example.com/y'), 'https://example.com/y');
    assert.equal(LLMS_SITE, 'https://temeculavalleyhomes.us');
    const src = "const TITLE = 'A \\'quoted\\' title';\nconst DESC = \"Plain\";";
    assert.equal(resolveConstant('{TITLE}', src), "A 'quoted' title");
    assert.equal(resolveConstant('{ DESC }', src), 'Plain');
    assert.equal(resolveConstant('{MISSING}', src), '{MISSING}');
    assert.equal(resolveConstant('{article.title}', src), '{article.title}');
  });

  test('the real data: every published article listed exactly once, nothing else', () => {
    const real = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'blog-articles.json'), 'utf8'));
    const out = generateLlmsTxt([], real);
    const published = real.filter((a) => a.published === true && a.slug);
    for (const a of published) {
      assert.equal(out.split(`(https://temeculavalleyhomes.us/blog/${a.slug}/)`).length - 1, 1, a.slug);
    }
    assert.equal(out.split('\n').filter((l) => l.startsWith('- [')).length, published.length);
  });
});
