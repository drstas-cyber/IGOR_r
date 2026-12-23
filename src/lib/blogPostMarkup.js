// Static (pre-JavaScript) markup for a blog article page, shared by
// tools/seo-prerender.js (Node build step) and the React components that
// render the same page in the browser (Navigation.jsx, BlogPostPage.jsx,
// RelatedArticles.jsx).
//
// Why this exists (2026-12-22): article bodies were CSR-only. The raw HTML
// of every /blog/<slug>/ page had an empty <div id="root"></div>, so any
// crawler that does not run JavaScript (most AI search crawlers) saw no
// article text at all. Googlebot renders JS and was unaffected.
//
// How it works: seo-prerender.js writes this markup INSIDE #root. There is
// no hydration. src/main.jsx calls createRoot().render(), and on its first
// commit React 19 empties #root (root.textContent = "") and inserts
// the real tree in the same commit, so the visitor never sees a blank frame.
//
// Keeping the two in sync: every class string below is the single source
// for both the static markup and the JSX. The components import these
// constants instead of repeating the strings, and seo-prerender.test.mjs
// checks that they still do. The static menu bar is a full copy of
// Navigation.jsx (not a fixed-height spacer) because the real bar is 93px
// or 125px tall depending on how its text wraps at a given width; only an
// identical copy matches at every width.
//
// Plain ESM, no JSX and no Vite-only syntax, so Node can import it
// (same reason src/lib/blog.js and src/lib/navItems.js exist).
import { formatArticleDate, addLazyLoading } from './blog.js';
import { selectRelatedArticles } from './relatedArticles.js';
import { SUBPAGE_NAV_ITEMS } from './navItems.js';

// ---- Navigation.jsx ------------------------------------------------------

export const NAV_CLASSES = {
  nav: 'sticky top-0 z-50 bg-secondary/95 backdrop-blur-md shadow-md border-b border-accent/20 transition-all duration-300',
  inner: 'max-w-7xl mx-auto px-4 sm:px-8',
  row: 'flex items-center justify-between py-5',
  brandLink: 'flex flex-col',
  // Gold #C8920A (2026-12-22): the old text-accent (dark rust) on the navy bar
  // was hard to read. One step smaller below sm only, so the 44px menu button
  // fits at 360px; sm and up are unchanged.
  brandName: 'text-xl sm:text-2xl font-bold text-[#C8920A] font-serif tracking-wide',
  brandTagline: 'text-xs text-secondary-foreground/70 uppercase tracking-widest mt-1',
  links: 'hidden md:flex items-center gap-6',
  link: 'text-sm font-medium text-secondary-foreground hover:text-accent transition-colors relative after:absolute after:bottom-0 after:left-0 after:w-full after:h-0.5 after:bg-accent after:scale-x-0 hover:after:scale-x-100 after:transition-transform after:origin-left',
  actions: 'flex items-center gap-2 sm:gap-3',
  ruLink: 'hover:opacity-90 whitespace-nowrap',
  // The tel: link wraps the Call button and is the one keyboard stop for it
  // (the button inside is tabIndex -1), so the focus ring lives here. The
  // global tel: click tracker in index.html (phone_click) keys off this <a>.
  callLink: 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D2B3A]',
  // Passed to <Button className=...> in Navigation.jsx. Gold with dark text
  // (#C8920A / #12202A, the site's existing button pair); was rust on navy.
  callButton: 'bg-[#C8920A] hover:bg-[#B38209] text-[#12202A] font-semibold uppercase tracking-wider text-xs px-3 sm:px-6 py-5 rounded-none border border-[#C8920A] hover:border-[#B38209]',
  // What <Button> actually renders after merging its own base classes with
  // callButton above (cva + tailwind-merge in src/components/ui/button.jsx,
  // which Node cannot import because it is JSX). Copied from the rendered
  // DOM; the preview check compares the static and rendered menu bars
  // element by element, so a drift here shows up there.
  callButtonRendered: 'inline-flex items-center justify-center ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 h-10 bg-[#C8920A] hover:bg-[#B38209] text-[#12202A] font-semibold uppercase tracking-wider text-xs px-3 sm:px-6 py-5 rounded-none border border-[#C8920A] hover:border-[#B38209]',
  callLabelWide: 'hidden sm:inline',
  callLabelNarrow: 'sm:hidden',
  // Mobile menu (2026-12-22): below md the links above are hidden, so this
  // button opens a panel with the same SUBPAGE_NAV_ITEMS. 44x44px target.
  menuButton: 'md:hidden inline-flex items-center justify-center h-11 w-11 flex-none text-2xl leading-none text-secondary-foreground border border-white/20 hover:text-[#C8920A] hover:border-[#C8920A] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white',
  // The panel overlays the page below the bar (absolute), so opening it never
  // moves the article. Closed = the hidden attribute.
  menuPanel: 'md:hidden absolute left-0 right-0 top-full bg-secondary border-b border-white/10 shadow-md',
  menuList: 'max-w-7xl mx-auto px-4 sm:px-8 py-2 flex flex-col',
  menuLink: 'flex items-center min-h-[44px] text-base font-medium text-secondary-foreground hover:text-[#C8920A] border-b border-white/10 last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white',
};

export const NAV_MENU_ID = 'subpage-nav-menu';
export const NAV_MENU_LABEL = 'Menu';
export const NAV_MENU_ICON_CLOSED = '☰';
export const NAV_MENU_ICON_OPEN = '✕';

export const NAV_RU_LINK_STYLE = {
  backgroundColor: '#3A5420',
  color: 'white',
  padding: '4px 10px',
  borderRadius: '20px',
  fontSize: '13px',
  fontWeight: '600',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  transition: 'opacity 0.2s ease',
};

export const NAV_BRAND_NAME = 'George Khazanovskiy';
export const NAV_BRAND_TAGLINE = 'Temecula Valley';
export const NAV_RU_HREF = '/russian-speaking-realtor-temecula';
export const NAV_RU_LABEL = '🇷🇺 RU';
export const NAV_PHONE_HREF = 'tel:+16192772766';

// Same resolution Navigation.jsx's renderNavItem() does.
export function navItemHref(item) {
  if (item.external) return item.href;
  return item.to ?? `/#${item.sectionId}`;
}

export function navItemLabel(item) {
  return item.external ? `${item.label} ↗` : item.label;
}

// ---- BlogPostPage.jsx / RelatedArticles.jsx --------------------------------

export const BLOG_POST_CLASSES = {
  main: 'bg-[#0D2E3A] min-h-screen',
  article: 'max-w-3xl mx-auto px-4 pt-10 pb-16',
  backLink: 'text-[#C8920A] text-sm font-semibold hover:underline',
  date: 'text-gray-400 text-xs uppercase tracking-wide mt-6 block',
  h1: 'font-serif text-[30px] sm:text-[38px] text-white font-bold leading-tight mt-2 mb-6',
  heroImage: 'w-full rounded-xl mb-8 object-cover',
  prose: 'blog-prose',
};

export const RELATED_CLASSES = {
  section: 'mt-12 pt-8 border-t border-white/10',
  heading: 'font-serif text-xl text-white font-bold mb-5',
  grid: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5',
  card: 'bg-[#12384a] rounded-xl p-5 border border-white/10 hover:border-[#C8920A]/50 transition-colors flex flex-col',
  cardDate: 'text-gray-400 text-xs uppercase tracking-wide mb-2',
  cardTitle: 'font-serif text-base text-white font-bold leading-snug',
};

export const RELATED_HEADING = 'Related articles';
export const RELATED_COUNT = 3;
export const BACK_TO_BLOG_LABEL = '← Back to Blog';

// ---- static renderer -------------------------------------------------------

export function escapeHtmlText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeHtmlAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function styleObjectToCss(style) {
  return Object.entries(style)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${v}`)
    .join(';');
}

export function renderStaticNavHtml() {
  const c = NAV_CLASSES;
  const linkHtml = (item, cls) => {
    const href = escapeHtmlAttr(navItemHref(item));
    const label = escapeHtmlText(navItemLabel(item));
    if (item.external) {
      return `<a href="${href}" target="_blank" rel="noopener noreferrer" class="${cls}">${label}</a>`;
    }
    return `<a class="${cls}" href="${href}">${label}</a>`;
  };
  const menuLinks = SUBPAGE_NAV_ITEMS.map((item) => linkHtml(item, c.menuLink)).join('');
  const links = SUBPAGE_NAV_ITEMS.map((item) => {
    const href = escapeHtmlAttr(navItemHref(item));
    const label = escapeHtmlText(navItemLabel(item));
    if (item.external) {
      return `<a href="${href}" target="_blank" rel="noopener noreferrer" class="${c.link}">${label}</a>`;
    }
    return `<a class="${c.link}" href="${href}">${label}</a>`;
  }).join('');

  return `<nav class="${c.nav}"><div class="${c.inner}"><div class="${c.row}">`
    + `<a class="${c.brandLink}" href="/"><div class="${c.brandName}">${escapeHtmlText(NAV_BRAND_NAME)}</div><p class="${c.brandTagline}">${escapeHtmlText(NAV_BRAND_TAGLINE)}</p></a>`
    + `<div class="${c.links}">${links}</div>`
    + `<div class="${c.actions}">`
    + `<a class="${c.ruLink}" href="${NAV_RU_HREF}" style="${escapeHtmlAttr(styleObjectToCss(NAV_RU_LINK_STYLE))}">${escapeHtmlText(NAV_RU_LABEL)}</a>`
    + `<a class="${c.callLink}" href="${NAV_PHONE_HREF}"><button tabindex="-1" class="${c.callButtonRendered}"><span class="${c.callLabelWide}">Inquire Now</span><span class="${c.callLabelNarrow}">Call</span></button></a>`
    // Closed menu button, exactly as React first renders it.
    + `<button type="button" class="${c.menuButton}" aria-label="${NAV_MENU_LABEL}" aria-expanded="false" aria-controls="${NAV_MENU_ID}">${NAV_MENU_ICON_CLOSED}</button>`
    + `</div></div></div>`
    + `<div id="${NAV_MENU_ID}" class="${c.menuPanel}" hidden=""><div class="${c.menuList}">${menuLinks}</div></div>`
    + `</nav>`;
}

export function renderStaticRelatedHtml(currentSlug, articles) {
  const related = selectRelatedArticles({ currentSlug, articles, count: RELATED_COUNT });
  if (related.length === 0) return '';
  const r = RELATED_CLASSES;
  const cards = related.map((a) => (
    `<a class="${r.card}" href="/blog/${escapeHtmlAttr(a.slug)}/">`
    + `<span class="${r.cardDate}">${escapeHtmlText(formatArticleDate(a.created_at))}</span>`
    + `<span class="${r.cardTitle}">${escapeHtmlText(a.title)}</span></a>`
  )).join('');
  return `<section class="${r.section}"><h2 class="${r.heading}">${escapeHtmlText(RELATED_HEADING)}</h2><div class="${r.grid}">${cards}</div></section>`;
}

// The article body (content_html) is inserted as-is, exactly like
// BlogPostPage.jsx's dangerouslySetInnerHTML, after the same addLazyLoading()
// pass. It comes only from published, compliance-filtered articles in
// src/data/blog-articles.json (see tools/fetch-blog-data.js).
export function renderStaticBlogPostHtml(article, articles) {
  const b = BLOG_POST_CLASSES;
  const hero = article.hero_image_url
    ? `<img src="${escapeHtmlAttr(article.hero_image_url)}" alt="${escapeHtmlAttr(article.title)}" loading="lazy" decoding="async" class="${b.heroImage}">`
    : '';
  return renderStaticNavHtml()
    + `<main class="${b.main}"><article class="${b.article}">`
    + `<a class="${b.backLink}" href="/blog/">${escapeHtmlText(BACK_TO_BLOG_LABEL)}</a>`
    + `<span class="${b.date}">${escapeHtmlText(formatArticleDate(article.created_at))}</span>`
    + `<h1 class="${b.h1}">${escapeHtmlText(article.title)}</h1>`
    + hero
    + `<div class="${b.prose}">${addLazyLoading(article.content_html || '')}</div>`
    + renderStaticRelatedHtml(article.slug, articles)
    + `</article></main>`;
}
