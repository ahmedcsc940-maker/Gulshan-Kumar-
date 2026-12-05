import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FilePenLine,
  ImageDown,
  FileImage,
  Maximize2,
  Minimize2,
  GitMerge,
  Scissors,
  RotateCw,
  Lock,
  Unlock,
  Search,
  ArrowRight,
  ChevronRight,
  ShieldCheck,
  Clock,
  HardDrive,
  Menu,
  X,
} from 'lucide-react';
import {
  PDF_CATEGORIES,
  PDF_TOOL_BY_SLUG,
  PDF_TOOLS,
  type PdfToolCategory,
  type PdfToolDefinition,
  type PdfToolSlug,
} from './toolsCatalog';
import { ToolWorkspace } from './ToolWorkspace';
import { PdfEditorWorkspace } from './PdfEditorWorkspace';

function renderToolIcon(slug: PdfToolSlug) {
  const cls = 'w-5 h-5';
  switch (slug) {
    case 'pdf-editor':
      return <FilePenLine className={cls} />;
    case 'pdf-to-jpg':
      return <ImageDown className={cls} />;
    case 'jpg-to-pdf':
      return <FileImage className={cls} />;
    case 'pdf-resize':
      return <Maximize2 className={cls} />;
    case 'pdf-compress':
      return <Minimize2 className={cls} />;
    case 'merge-pdf':
      return <GitMerge className={cls} />;
    case 'split-pdf':
      return <Scissors className={cls} />;
    case 'rotate-pdf':
      return <RotateCw className={cls} />;
    case 'protect-pdf':
      return <Lock className={cls} />;
    case 'unlock-pdf':
      return <Unlock className={cls} />;
  }
}

function parseSlugFromPath(pathname: string): PdfToolSlug | null {
  const match = /^\/tools\/([a-z0-9-]+)\/?$/i.exec(pathname);
  if (!match) return null;
  const candidate = match[1].toLowerCase() as PdfToolSlug;
  return candidate in PDF_TOOL_BY_SLUG ? candidate : null;
}

function setMetaTag(attr: 'name' | 'property', key: string, content: string) {
  let el = document.querySelector(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function useToolSeo(activeTool: PdfToolDefinition | null) {
  useEffect(() => {
    const title = activeTool
      ? activeTool.seoTitle
      : 'BluePDF — Fast Online PDF Editor, Converter & Compression Tools';
    const description = activeTool
      ? activeTool.seoDescription
      : 'Edit, convert, merge, split, compress, resize, rotate, protect, and unlock PDF documents online with fast open-source server-side processing and automatic file deletion.';
    const canonicalUrl = `${window.location.origin}${window.location.pathname}`;

    document.title = title;
    setMetaTag('name', 'description', description);
    setMetaTag('property', 'og:title', title);
    setMetaTag('property', 'og:description', description);
    setMetaTag('property', 'og:url', canonicalUrl);
    setMetaTag('name', 'twitter:title', title);
    setMetaTag('name', 'twitter:description', description);

    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', canonicalUrl);

    // Dynamic route-specific JSON-LD structured data
    const scriptId = 'bluepdf-route-jsonld';
    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.id = scriptId;
      script.type = 'application/ld+json';
      document.head.appendChild(script);
    }

    const structuredData = activeTool
      ? {
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'WebApplication',
              name: `BluePDF — ${activeTool.name}`,
              url: canonicalUrl,
              applicationCategory: 'UtilitiesApplication',
              operatingSystem: 'All',
              description: activeTool.seoDescription,
              offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
            },
            {
              '@type': 'HowTo',
              name: `How to use ${activeTool.name}`,
              step: activeTool.steps.map((text, idx) => ({
                '@type': 'HowToStep',
                position: idx + 1,
                text,
              })),
            },
            {
              '@type': 'FAQPage',
              mainEntity: activeTool.faqs.map((faq) => ({
                '@type': 'Question',
                name: faq.question,
                acceptedAnswer: { '@type': 'Answer', text: faq.answer },
              })),
            },
          ],
        }
      : {
          '@context': 'https://schema.org',
          '@type': 'WebApplication',
          name: 'BluePDF',
          url: canonicalUrl,
          applicationCategory: 'UtilitiesApplication',
          operatingSystem: 'All',
          description,
          offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        };

    script.textContent = JSON.stringify(structuredData);
  }, [activeTool]);
}

export function PdfToolsApp() {
  const [activeSlug, setActiveSlug] = useState<PdfToolSlug | null>(() =>
    parseSlugFromPath(window.location.pathname)
  );
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | PdfToolCategory>('All');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const activeTool = activeSlug ? PDF_TOOL_BY_SLUG[activeSlug] : null;
  useToolSeo(activeTool);

  useEffect(() => {
    function handlePopState() {
      setActiveSlug(parseSlugFromPath(window.location.pathname));
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    function handleShortcut(e: KeyboardEvent) {
      if (e.key === '/' && !activeSlug && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [activeSlug]);

  function navigateTo(path: string, slug: PdfToolSlug | null) {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setActiveSlug(slug);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return PDF_TOOLS.filter((tool) => {
      if (category !== 'All' && tool.category !== category) return false;
      if (!q) return true;
      const haystack = [tool.name, tool.category, tool.summary, ...tool.keywords].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }, [search, category]);

  const relatedTools = useMemo(() => {
    if (!activeTool) return [];
    const sameCategory = PDF_TOOLS.filter((t) => t.slug !== activeTool.slug && t.category === activeTool.category);
    const others = PDF_TOOLS.filter((t) => t.slug !== activeTool.slug && t.category !== activeTool.category);
    return [...sameCategory, ...others].slice(0, 4);
  }, [activeTool]);

  return (
    <div className="min-h-screen flex flex-col bg-white text-slate-900">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Wordmark */}
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('/', null);
            }}
            className="text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Blue<span className="text-[#1D4ED8]">PDF</span>
          </a>

          {/* Zone 2: 5 Clean Single-Line Nav Links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/', null);
              }}
              className={`hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 ${
                !activeSlug ? 'text-[#1D4ED8] font-semibold' : ''
              }`}
            >
              All Tools
            </a>
            <a
              href="/tools/pdf-editor"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/tools/pdf-editor', 'pdf-editor');
              }}
              className={`hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 ${
                activeSlug === 'pdf-editor' ? 'text-[#1D4ED8] font-semibold' : ''
              }`}
            >
              PDF Editor
            </a>
            <a
              href="/tools/merge-pdf"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/tools/merge-pdf', 'merge-pdf');
              }}
              className={`hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 ${
                activeSlug === 'merge-pdf' ? 'text-[#1D4ED8] font-semibold' : ''
              }`}
            >
              Merge PDF
            </a>
            <a
              href="/tools/pdf-compress"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/tools/pdf-compress', 'pdf-compress');
              }}
              className={`hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 ${
                activeSlug === 'pdf-compress' ? 'text-[#1D4ED8] font-semibold' : ''
              }`}
            >
              Compress
            </a>
            <a
              href="/tools/pdf-to-jpg"
              onClick={(e) => {
                e.preventDefault();
                navigateTo('/tools/pdf-to-jpg', 'pdf-to-jpg');
              }}
              className={`hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 ${
                activeSlug === 'pdf-to-jpg' ? 'text-[#1D4ED8] font-semibold' : ''
              }`}
            >
              PDF to JPG
            </a>
          </nav>

          {/* Zone 3: 1 Primary CTA + Mobile Toggle */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() =>
                activeSlug ? navigateTo('/', null) : navigateTo('/tools/pdf-editor', 'pdf-editor')
              }
              className="hidden sm:inline-flex items-center justify-center px-4 py-2 text-sm font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {activeSlug ? 'All 10 Tools' : 'Open PDF Editor'}
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="md:hidden p-2 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-200 bg-white px-4 py-3 space-y-1">
            <button
              type="button"
              onClick={() => navigateTo('/', null)}
              className="block w-full text-left px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 rounded-lg"
            >
              All PDF Tools
            </button>
            {PDF_TOOLS.map((t) => (
              <button
                key={t.slug}
                type="button"
                onClick={() => navigateTo(`/tools/${t.slug}`, t.slug)}
                className={`block w-full text-left px-3 py-2 text-sm rounded-lg ${
                  activeSlug === t.slug
                    ? 'bg-[#EFF6FF] text-[#1D4ED8] font-semibold'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                {t.name}
              </button>
            ))}
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1">
        {!activeTool ? (
          <>
            {/* Homepage Hero + Search */}
            <section className="bg-gradient-to-b from-[#F8FAFC] to-white border-b border-slate-100">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-12 pb-10 sm:pt-16 sm:pb-12">
                <div className="max-w-3xl mx-auto text-center">
                  <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-slate-900 leading-[1.12]">
                    Every PDF tool you need, built for speed and privacy
                  </h1>
                  <p className="mt-4 text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl mx-auto">
                    Edit, convert, compress, resize, merge, split, rotate, and encrypt PDFs with real server-side
                    processing and automatic temporary file deletion.
                  </p>

                  {/* Search Input */}
                  <div className="mt-8 max-w-xl mx-auto relative">
                    <Search className="w-5 h-5 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search PDF tools (e.g. merge, compress, jpg, sign, unlock)..."
                      aria-label="Search PDF tools"
                      className="w-full pl-12 pr-12 py-3.5 text-sm sm:text-base text-slate-900 bg-white border border-slate-300 rounded-xl shadow-xs focus:outline-none focus:ring-2 focus:ring-[#2563EB]/25 focus:border-[#1D4ED8] transition-colors"
                    />
                    {search && (
                      <button
                        type="button"
                        onClick={() => setSearch('')}
                        aria-label="Clear search"
                        className="absolute right-3.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {/* Interactive Category Filter Tabs */}
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-1.5">
                    <div className="inline-flex flex-wrap items-center justify-center gap-1 p-1 bg-slate-100 rounded-lg">
                      {PDF_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setCategory(cat)}
                          className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                            category === cat
                              ? 'bg-white text-[#1D4ED8] font-semibold shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Tool Cards Grid */}
            <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
              <div className="flex items-baseline justify-between gap-4 mb-6">
                <h2 className="text-lg font-semibold text-slate-900">
                  {category === 'All' ? 'All PDF Tools' : `${category} Tools`}
                </h2>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {filteredTools.length} of {PDF_TOOLS.length} tools
                </span>
              </div>

              {filteredTools.length === 0 ? (
                <div className="border border-slate-200 rounded-xl py-14 px-6 text-center bg-slate-50/50">
                  <p className="text-base font-semibold text-slate-900">No PDF tools match &ldquo;{search}&rdquo;</p>
                  <p className="text-sm text-slate-500 mt-1">
                    Try searching for merge, split, compress, editor, jpg, resize, rotate, protect, or unlock.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setCategory('All');
                    }}
                    className="mt-4 px-4 py-2 text-sm font-medium text-[#1D4ED8] bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                  >
                    Show All 10 Tools
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
                  {filteredTools.map((tool) => (
                    <a
                      key={tool.slug}
                      href={`/tools/${tool.slug}`}
                      onClick={(e) => {
                        e.preventDefault();
                        navigateTo(`/tools/${tool.slug}`, tool.slug);
                      }}
                      className="group flex flex-col justify-between p-5 bg-white border border-slate-200 rounded-xl hover:border-[#1D4ED8] hover:shadow-sm transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/30"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-4">
                          <div className="w-10 h-10 rounded-lg bg-[#EFF6FF] text-[#1D4ED8] group-hover:bg-[#1D4ED8] group-hover:text-white flex items-center justify-center transition-colors">
                            {renderToolIcon(tool.slug)}
                          </div>
                          <span className="text-xs text-slate-400 font-medium">{tool.category}</span>
                        </div>
                        <h3 className="text-base font-semibold text-slate-900 group-hover:text-[#1D4ED8] transition-colors">
                          {tool.name}
                        </h3>
                        <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">{tool.summary}</p>
                      </div>
                      <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-medium text-[#1D4ED8]">
                        <span>Open tool</span>
                        <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </section>

            {/* Security & Technical Architecture Highlights */}
            <section className="border-t border-slate-200 bg-[#F8FAFC]">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                  <div className="space-y-2.5">
                    <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 text-[#1D4ED8] flex items-center justify-center">
                      <ShieldCheck className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-semibold text-slate-900">Real Open-Source Processing</h3>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      Every operation runs securely on the server using pdf-lib, Ghostscript, and Sharp—no third-party
                      paid APIs or file transfers outside this server.
                    </p>
                  </div>
                  <div className="space-y-2.5">
                    <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 text-[#1D4ED8] flex items-center justify-center">
                      <Clock className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-semibold text-slate-900">Automatic Temporary Cleanup</h3>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      Uploaded source files are erased immediately once processing completes. Download links expire and
                      purge automatically after 10 minutes, or instantly on click.
                    </p>
                  </div>
                  <div className="space-y-2.5">
                    <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 text-[#1D4ED8] flex items-center justify-center">
                      <HardDrive className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-semibold text-slate-900">Built for Large Documents</h3>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      Stream-safe uploads support up to 50 MB per file and 25 files per batch with live upload progress,
                      magic-byte validation, and crisp downloads.
                    </p>
                  </div>
                </div>
              </div>
            </section>
          </>
        ) : (
          /* Dedicated SEO-Friendly Tool Page (/tools/:slug) */
          <div className="bg-[#F8FAFC] min-h-[calc(100vh-4rem)]">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-8">
              {/* Breadcrumb */}
              <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-slate-500">
                <a
                  href="/"
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo('/', null);
                  }}
                  className="hover:text-[#1D4ED8] transition-colors"
                >
                  All PDF Tools
                </a>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <span>{activeTool.category}</span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <span className="font-medium text-slate-900">{activeTool.name}</span>
              </nav>

              {/* Tool Header */}
              <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                <div className="w-12 h-12 rounded-xl bg-[#1D4ED8] text-white flex items-center justify-center shrink-0">
                  {renderToolIcon(activeTool.slug)}
                </div>
                <div className="space-y-1.5">
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                    {activeTool.name}
                  </h1>
                  <p className="text-sm sm:text-base text-slate-600 max-w-3xl leading-relaxed">
                    {activeTool.description}
                  </p>
                </div>
              </div>

              {/* Real Working Tool Workspace */}
              {activeTool.slug === 'pdf-editor' ? (
                <PdfEditorWorkspace />
              ) : (
                <ToolWorkspace tool={activeTool} />
              )}

              {/* SEO How-To & FAQ Section */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-4 border-t border-slate-200">
                <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <h2 className="text-base font-semibold text-slate-900">How to use {activeTool.name}</h2>
                  <ol className="space-y-3">
                    {activeTool.steps.map((step, i) => (
                      <li key={i} className="flex items-start gap-3 text-sm text-slate-600">
                        <span className="w-6 h-6 rounded-md bg-[#EFF6FF] text-[#1D4ED8] font-mono text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                          {i + 1}
                        </span>
                        <span className="leading-relaxed">{step}</span>
                      </li>
                    ))}
                  </ol>
                </section>

                <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <h2 className="text-base font-semibold text-slate-900">Frequently Asked Questions</h2>
                  <dl className="space-y-4">
                    {activeTool.faqs.map((faq, i) => (
                      <div key={i}>
                        <dt className="text-sm font-semibold text-slate-900">{faq.question}</dt>
                        <dd className="mt-1 text-sm text-slate-600 leading-relaxed">{faq.answer}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              </div>

              {/* Related Tools Internal Linking (SEO + Workflow) */}
              <section className="space-y-3 pt-2">
                <h2 className="text-sm font-semibold text-slate-900">More PDF Tools</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {relatedTools.map((rel) => (
                    <a
                      key={rel.slug}
                      href={`/tools/${rel.slug}`}
                      onClick={(e) => {
                        e.preventDefault();
                        navigateTo(`/tools/${rel.slug}`, rel.slug);
                      }}
                      className="flex items-center gap-3 p-3.5 bg-white border border-slate-200 rounded-lg hover:border-[#1D4ED8] transition-colors"
                    >
                      <div className="w-9 h-9 rounded-lg bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center shrink-0">
                        {renderToolIcon(rel.slug)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">{rel.name}</div>
                        <div className="text-xs text-slate-500">{rel.category}</div>
                      </div>
                    </a>
                  ))}
                </div>
              </section>
            </div>
          </div>
        )}
      </main>

      {/* Clean Minimal Footer */}
      <footer className="bg-white border-t border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="text-sm text-slate-600">
            <span className="font-bold text-slate-900">
              Blue<span className="text-[#1D4ED8]">PDF</span>
            </span>{' '}
            · Fast open-source PDF tools with automatic temporary file deletion.
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500">
            {PDF_TOOLS.slice(0, 5).map((t) => (
              <a
                key={t.slug}
                href={`/tools/${t.slug}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigateTo(`/tools/${t.slug}`, t.slug);
                }}
                className="hover:text-[#1D4ED8] transition-colors whitespace-nowrap"
              >
                {t.name}
              </a>
            ))}
          </div>
        </div>
      </footer>
    </div>
  );
}
