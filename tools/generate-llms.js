#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

// Absolute URLs in llms.txt (2026-12-23): an llms.txt is read on its own,
// outside the site, so relative links have nothing to resolve against.
export const SITE = 'https://temeculavalleyhomes.us';

const CLEAN_CONTENT_REGEX = {
  jsxExpressions: /\{.*?\}/g,
  htmlEntities: {
    quot: /&quot;/g,
    amp: /&amp;/g,
    lt: /&lt;/g,
    gt: /&gt;/g,
    apos: /&apos;/g
  }
};

const EXTRACTION_REGEX = {
  route: /<Route\b[\s\S]*?element=\{<\w+\b[^>]*\/>\}\s*\/?>/g,
  path: /path=["']([^"']+)["']/,
  element: /element=\{<(\w+)\b[^>]*\/>\}/,
  helmet: /<Helmet[^>]*?>([\s\S]*?)<\/Helmet>/i,
  helmetTest: /<Helmet[\s\S]*?<\/Helmet>/i,
  title: /<title[^>]*?>\s*(.*?)\s*<\/title>/i,
  description: /<meta\s+name=["']description["']\s+content=(?:["'](.*?)["']|(\{\s*[A-Za-z_$][\w$]*\s*\}))/i
};

function cleanText(text) {
  if (!text) return text;
  
  return text
    .replace(CLEAN_CONTENT_REGEX.jsxExpressions, '')
    .replace(CLEAN_CONTENT_REGEX.htmlEntities.quot, '"')
    .replace(CLEAN_CONTENT_REGEX.htmlEntities.amp, '&')
    .replace(CLEAN_CONTENT_REGEX.htmlEntities.lt, '<')
    .replace(CLEAN_CONTENT_REGEX.htmlEntities.gt, '>')
    .replace(CLEAN_CONTENT_REGEX.htmlEntities.apos, "'")
    .trim();
}

function extractRoutes(appJsxPath) {
  if (!fs.existsSync(appJsxPath)) return new Map();

  try {
    const content = fs.readFileSync(appJsxPath, 'utf8');
    const routes = new Map();
    const routeMatches = [...content.matchAll(EXTRACTION_REGEX.route)];
    
    for (const match of routeMatches) {
      const routeTag = match[0];
      const pathMatch = routeTag.match(EXTRACTION_REGEX.path);
      const elementMatch = routeTag.match(EXTRACTION_REGEX.element);
      const isIndex = routeTag.includes('index');
      
      if (elementMatch) {
        const componentName = elementMatch[1];
        let routePath;
        
        if (isIndex) {
          routePath = '/';
        } else if (pathMatch) {
          routePath = pathMatch[1].startsWith('/') ? pathMatch[1] : `/${pathMatch[1]}`;
        }
        
        routes.set(componentName, routePath);
      }
    }

    return routes;
  } catch (error) {
    return new Map();
  }
}

function findReactFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:jsx|tsx)$/.test(entry.name))
    .map(entry => path.join(dir, entry.name));
}

// resolveConstant -- a Helmet value written as {NAME}, where the same file
// declares `const NAME = '...'` (or "..."), resolves to that string literal.
// Anything else (an expression, a prop, a template literal) stays
// unresolved and the page is skipped, as before. This is what lets the blog
// index (src/components/BlogIndexPage.jsx) be listed from its own Helmet,
// the same source its page and its prerendered HTML use.
export function resolveConstant(value, content) {
  const m = typeof value === 'string' && value.trim().match(/^\{\s*([A-Za-z_$][\w$]*)\s*\}$/);
  if (!m) return value;
  const decl = content.match(new RegExp(`\\bconst\\s+${m[1]}\\s*=\\s*(['"])((?:\\\\.|(?!\\1).)*)\\1\\s*;`));
  return decl ? decl[2].replace(/\\(['"\\])/g, '$1') : value;
}

function extractHelmetData(content, filePath, routes) {
  if (!EXTRACTION_REGEX.helmetTest.test(content)) {
    return null;
  }
  
  const helmetMatch = content.match(EXTRACTION_REGEX.helmet);
  if (!helmetMatch) return null;
  
  const helmetContent = helmetMatch[1];
  const titleMatch = helmetContent.match(EXTRACTION_REGEX.title);
  const descMatch = helmetContent.match(EXTRACTION_REGEX.description);
  
  const title = cleanText(resolveConstant(titleMatch?.[1], content));
  const description = cleanText(resolveConstant(descMatch?.[1] ?? descMatch?.[2], content));

  // llms.txt is a static page index. Dynamic Helmet values cannot be
  // resolved safely from source text, so omit them instead of publishing
  // placeholder metadata.
  if (!title || !description) return null;
  
  const fileName = path.basename(filePath, path.extname(filePath));
  const url = routes.size && routes.has(fileName)
    ? routes.get(fileName) 
    : generateFallbackUrl(fileName);
  
  return {
    url,
    title: title || 'Untitled Page',
    description: description || 'No description available'
  };
}

function generateFallbackUrl(fileName) {
  const cleanName = fileName.replace(/Page$/, '').toLowerCase();
  return cleanName === 'app' ? '/' : `/${cleanName}`;
}

// absoluteUrl -- a site path ('/contact/') becomes a full URL; a value that
// is already absolute is left as it is.
export function absoluteUrl(url) {
  if (/^https?:\/\//i.test(url)) return url;
  return `${SITE}${url.startsWith('/') ? url : `/${url}`}`;
}

// Square brackets would break the markdown link text; newlines would break
// the one-entry-per-line list.
function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}
function linkText(text) {
  return oneLine(text).replace(/[[\]]/g, (c) => `\\${c}`);
}

// buildBlogEntries (2026-12-23) -- one entry per published article, from
// src/data/blog-articles.json: the same file the blog index, the article
// pages and seo-prerender.js read, which tools/fetch-blog-data.js has
// already written by the time this step runs (it is the first step of
// tools/run-build.mjs). Only published:true articles with a slug are
// listed, the same rule seo-prerender.js applies before giving a page its
// static body. Newest first, like the blog index; ties by slug, so the
// output is stable from build to build.
export function buildBlogEntries(articles) {
  if (!Array.isArray(articles)) return [];
  const seen = new Set();
  return articles
    .filter((a) => a && a.published === true && typeof a.slug === 'string' && a.slug && a.title)
    .filter((a) => (seen.has(a.slug) ? false : (seen.add(a.slug), true)))
    .sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || a.slug.localeCompare(b.slug))
    .map((a) => ({
      url: `${SITE}/blog/${a.slug}/`,
      title: oneLine(a.title),
      description: oneLine(a.meta_description || a.excerpt || ''),
    }));
}

function formatEntry(entry) {
  const desc = oneLine(entry.description);
  return `- [${linkText(entry.title)}](${absoluteUrl(entry.url)})${desc ? `: ${desc}` : ''}`;
}

export function generateLlmsTxt(pages, articles = []) {
  const sortedPages = [...pages].sort((a, b) => a.title.localeCompare(b.title));
  const pageEntries = sortedPages.map(formatEntry).join('\n');
  const blogEntries = buildBlogEntries(articles).map(formatEntry).join('\n');

  let out = `## Pages\n${pageEntries}`;
  if (blogEntries) out += `\n\n## Blog articles\n${blogEntries}`;
  return `${out}\n`;
}

export function loadPublishedArticles(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`${filePath} is not a JSON array`);
  return parsed;
}

function ensureDirectoryExists(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function processPageFile(filePath, routes) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return extractHelmetData(content, filePath, routes);
  } catch (error) {
    console.error(`❌ Error processing ${filePath}:`, error.message);
    return null;
  }
}

function main() {
  const sourceRoot = path.join(process.cwd(), 'src');
  const pageDirs = ['pages', 'components']
    .map(dir => path.join(sourceRoot, dir))
    .filter(dir => fs.existsSync(dir));
  const appJsxPath = path.join(process.cwd(), 'src', 'App.jsx');

  let pages = [];
  
  if (pageDirs.length === 0) {
    pages.push(processPageFile(appJsxPath, []))
    pages = pages.filter(Boolean);
  } else {
    const routes = extractRoutes(appJsxPath);
    const reactFiles = pageDirs
      .flatMap(findReactFiles)
      .filter(filePath => {
        const componentName = path.basename(filePath, path.extname(filePath));
        const routePath = routes.get(componentName);
        return routePath && routePath !== '*' && !routePath.includes(':');
      });

    pages = reactFiles
      .map(filePath => processPageFile(filePath, routes))
      .filter(Boolean);
  }

  if (pages.length === 0) {
    console.error('❌ No pages with Helmet components found!');
    process.exit(1);
  }


  // The article list must be the final one. If it can't be read, fail this
  // (non-fatal) step rather than publish an llms.txt that silently lists
  // no articles.
  const articlesPath = path.join(process.cwd(), 'src', 'data', 'blog-articles.json');
  let articles;
  try {
    articles = loadPublishedArticles(articlesPath);
  } catch (error) {
    console.error(`❌ Could not read ${articlesPath}: ${error.message}`);
    process.exit(1);
  }

  const llmsTxtContent = generateLlmsTxt(pages, articles);
  const outputPath = path.join(process.cwd(), 'public', 'llms.txt');
  
  ensureDirectoryExists(path.dirname(outputPath));
  fs.writeFileSync(outputPath, llmsTxtContent, 'utf8');
}

const isMainModule = process.argv[1]
  ? import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
  : false;

if (isMainModule) {
  main();
}
