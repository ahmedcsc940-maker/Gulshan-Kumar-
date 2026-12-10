import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Copy,
  FileText,
  HardHat,
  Layers,
  Lock,
  Menu,
  Paintbrush,
  Printer,
  ShieldCheck,
  Smartphone,
  Wrench,
  X,
} from 'lucide-react';
import { COMPANY_BRAND, CompanyLogoMark } from './CompanyBrand';
import {
  FOOTER_COMPANY_PAGES,
  FOOTER_LEGAL_PAGES,
  PUBLIC_PAGES,
  TOP_NAV_PAGES,
  type PublicPageId,
} from '../lib/publicSiteConfig';

import heroRefineryImg from '../assets/images/hero_industrial_refinery_scaffolding_1796810777370.jpg';
import paintingServiceImg from '../assets/images/service_industrial_painting_1796810779778.jpg';
import scaffoldingServiceImg from '../assets/images/service_scaffolding_erection_1796810778717.jpg';
import blastingServiceImg from '../assets/images/service_surface_blasting_1796810779235.jpg';
import plantMaintenanceImg from '../assets/images/gallery_plant_maintenance_1796810780385.jpg';
import industrialCoatingBgImg from '../assets/images/industrial_painting_blasting_bg_1796167423198.jpg';
import siteArchitectureImg from '../assets/images/login_site_architecture_1795872218820.jpg';

interface PublicCompanyWebsiteProps {
  currentPage: PublicPageId;
  onNavigatePage: (page: PublicPageId) => void;
  onOpenPortalLogin: () => void;
}

type GalleryCategory = 'all' | 'painting' | 'scaffolding' | 'blasting' | 'plant';

interface GalleryItem {
  id: string;
  title: string;
  category: Exclude<GalleryCategory, 'all'>;
  categoryLabel: string;
  scope: string;
  description: string;
  image: string;
  alt: string;
  highlights: string[];
}

const GALLERY_ITEMS: GalleryItem[] = [
  {
    id: 'refinery-tank-scaffolding',
    title: 'Storage Tank Access Scaffolding & Coating Readiness',
    category: 'scaffolding',
    categoryLabel: 'Scaffolding',
    scope: 'Refinery & Tank Farm Operations',
    description:
      'Multi-tier tubular steel scaffolding erected around cylindrical industrial storage tanks with continuous guardrails, toe-boards, and safe access landings.',
    image: heroRefineryImg,
    alt: 'Industrial storage tanks equipped with steel scaffolding and yellow safety walkways at a refinery facility',
    highlights: [
      'Full-perimeter access bays for surface preparation and painting crews',
      'Disciplined guardrail, toe-board, and access ladder arrangement',
      'Structured erection and dismantling aligned to work-order schedules',
    ],
  },
  {
    id: 'structural-steel-coating',
    title: 'Structural Steel Anti-Corrosion Spray Application',
    category: 'painting',
    categoryLabel: 'Industrial Painting',
    scope: 'Protective Coating Systems',
    description:
      'Airless spray application of industrial primers and protective epoxy coatings on heavy structural steel members under full PPE and respiratory compliance.',
    image: paintingServiceImg,
    alt: 'Industrial painter wearing a yellow hard hat, respirator, and safety harness applying anti-corrosion primer to a steel girder',
    highlights: [
      'Primer, intermediate, and topcoat system execution per specification',
      'Controlled film build and surface-cleanliness discipline',
      'Verified PPE, fall protection, and respiratory safety practices',
    ],
  },
  {
    id: 'process-column-scaffolding',
    title: 'High-Elevation Process Column Modular Scaffolding',
    category: 'scaffolding',
    categoryLabel: 'Scaffolding',
    scope: 'Process Units & Vertical Vessels',
    description:
      'Symmetrical multi-level galvanized steel access scaffolding wrapping vertical process columns to support inspection, blasting, and maintenance works.',
    image: scaffoldingServiceImg,
    alt: 'Multi-level galvanized steel scaffolding with safety-yellow guardrails erected around a vertical industrial process column',
    highlights: [
      'Engineered load-bearing ledgers, standards, and braced bays',
      'Caged ladderways and anti-slip steel deck platforms',
      'Routine visual tagging and site-supervisor inspection checklists',
    ],
  },
  {
    id: 'vessel-surface-blasting',
    title: 'Abrasive Surface Preparation on Industrial Vessels',
    category: 'blasting',
    categoryLabel: 'Surface Preparation',
    scope: 'Rust & Mill-Scale Removal',
    description:
      'Abrasive grit blasting on industrial steel storage vessel walls to strip old coatings and corrosion, achieving clean anchor profiles ready for immediate priming.',
    image: blastingServiceImg,
    alt: 'Industrial blasting technician in full protective blast suit preparing a steel storage vessel wall',
    highlights: [
      'Thorough corrosion and legacy-coating removal prior to priming',
      'Full blast-hood, air-fed suit, and perimeter containment discipline',
      'Sequenced blast-and-prime workflow to prevent flash rusting',
    ],
  },
  {
    id: 'terminal-piping-finish',
    title: 'Finished Pipeline Racks & Process Vessel Coatings',
    category: 'plant',
    categoryLabel: 'Plant & Piping',
    scope: 'Terminal Asset Protection',
    description:
      'Completed industrial pipeline racks, pressure vessels, and safety-yellow walkways demonstrating clean finish quality and orderly site housekeeping.',
    image: plantMaintenanceImg,
    alt: 'Freshly painted white and steel-blue industrial pipeline racks and pressure vessels with yellow handrails',
    highlights: [
      'Color-coded pipeline and handrail coating consistency',
      'Weather-resistant topcoats engineered for industrial exposure',
      'Clean post-work handover and measurement documentation',
    ],
  },
  {
    id: 'heavy-industrial-coating-ops',
    title: 'Heavy Industrial Coating & Blasting Operations',
    category: 'painting',
    categoryLabel: 'Industrial Painting',
    scope: 'Plant Shutdown & Maintenance',
    description:
      'Coordinated industrial blasting and protective coating operations supporting turnaround schedules, equipment longevity, and corrosion control.',
    image: industrialCoatingBgImg,
    alt: 'Industrial protective coating and surface blasting work inside a heavy plant environment',
    highlights: [
      'Dedicated multi-trade crews for tight maintenance windows',
      'Material consumption logging and shift-wise progress tracking',
      'Supervisor sign-off aligned with client inspection stages',
    ],
  },
  {
    id: 'site-operations-coordination',
    title: 'Multi-Site Contracting & Infrastructure Support',
    category: 'plant',
    categoryLabel: 'Plant & Piping',
    scope: 'Work-Order Driven Execution',
    description:
      'Structured field execution combining site engineering, manpower deployment, material control, and measurement verification across industrial sites.',
    image: siteArchitectureImg,
    alt: 'Industrial site steel structure and contracting infrastructure view',
    highlights: [
      'Work-order-wise manpower, material, and attendance registers',
      'Transparent measurement books and RA billing documentation',
      'Statutory HR, gate-pass, and worker welfare administration',
    ],
  },
];

interface ServiceDetail {
  index: string;
  id: string;
  title: string;
  discipline: string;
  summary: string;
  image: string;
  alt: string;
  deliverables: string[];
}

const SERVICES_LIST: ServiceDetail[] = [
  {
    index: '01.',
    id: 'Industrial Painting & Protective Coatings',
    title: 'Industrial Painting & Protective Coatings',
    discipline: 'Corrosion Control · Structural & Process Assets',
    summary:
      'Application of industrial primers, high-build epoxies, polyurethane topcoats, and heat-resistant coating systems across structural steel, storage tanks, pipe racks, and plant equipment.',
    image: paintingServiceImg,
    alt: 'Industrial painter applying protective coating onto structural steel beam',
    deliverables: [
      'Airless spray and brush/roller protective coating application',
      'Storage tank external/internal painting and pipeline color coding',
      'Stage-wise surface, primer, and finish-coat progress records',
      'Material reconciliation for paints, thinners, and consumables',
    ],
  },
  {
    index: '02.',
    id: 'Industrial Scaffolding Erection & Dismantling',
    title: 'Industrial Scaffolding Erection & Dismantling',
    discipline: 'Safe Elevated Access · Columns, Vessels & Pipe Racks',
    summary:
      'Planned erection, modification, and safe dismantling of tubular and modular steel scaffolding systems for refinery maintenance, painting, insulation, and inspection teams.',
    image: scaffoldingServiceImg,
    alt: 'Galvanized steel tubular scaffolding erected around an industrial column',
    deliverables: [
      'Independent, tower, and birdcage scaffolding configurations',
      'Guardrails, toe-boards, deck planks, and caged access ladders',
      'Site-supervisor safety inspection and daily scaffold tracking',
      'Timely dismantling and housekeeping upon work completion',
    ],
  },
  {
    index: '03.',
    id: 'Surface Preparation & Abrasive Blasting',
    title: 'Surface Preparation & Abrasive Blasting',
    discipline: 'Pre-Coating Readiness · Steel & Tank Substrates',
    summary:
      'Mechanical cleaning and abrasive blasting operations designed to strip mill scale, rust, and failed coatings so protective paint systems bond reliably in harsh industrial climates.',
    image: blastingServiceImg,
    alt: 'Abrasive blasting technician preparing a steel storage vessel wall',
    deliverables: [
      'Abrasive grit blasting and power-tool mechanical cleaning',
      'Immediate prime-coat coordination to prevent flash oxidation',
      'Operator blast-suit, respirator, and work-zone safety controls',
      'Area-wise measurement logging linked directly to work orders',
    ],
  },
  {
    index: '04.',
    id: 'Workforce Mobilization & Site Contracting',
    title: 'Workforce Mobilization & Site Contracting',
    discipline: 'IOCL & Industrial Operations · Compliance & Administration',
    summary:
      'End-to-end deployment and administration of skilled industrial painters, blasters, scaffolders, and site supervisors backed by disciplined attendance, gate-pass, and statutory documentation.',
    image: plantMaintenanceImg,
    alt: 'Modern petrochemical terminal pipeline racks and pressure vessels',
    deliverables: [
      'Skilled trade mobilization with safety induction and KYC records',
      'Work-order-wise daily attendance, payroll, and labour welfare tracking',
      'Measurement registers, material stock control, and RA bill support',
      'PF, ESIC, and statutory contractor documentation readiness',
    ],
  },
];

function ResilientImage({
  src,
  alt,
  className = '',
  fallbackTitle,
}: {
  src: string;
  alt: string;
  className?: string;
  fallbackTitle: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#0A1E3D] via-[#0F2C59] to-[#0B4EA2] text-white p-6 text-center ${className}`}
        role="img"
        aria-label={alt}
      >
        <HardHat className="w-8 h-8 text-[#FACC15] mb-3" />
        <p className="text-sm font-semibold font-display">{fallbackTitle}</p>
        <p className="text-xs text-slate-300 mt-1">{COMPANY_BRAND.companyName}</p>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

export function PublicCompanyWebsite({
  currentPage,
  onNavigatePage,
  onOpenPortalLogin,
}: PublicCompanyWebsiteProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [galleryFilter, setGalleryFilter] = useState<GalleryCategory>('all');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [preselectedService, setPreselectedService] = useState<string>('Industrial Painting & Protective Coatings');

  // Contact form state
  const [contactForm, setContactForm] = useState({
    fullName: '',
    organization: '',
    email: '',
    phone: '',
    service: 'Industrial Painting & Protective Coatings',
    projectLocation: '',
    message: '',
  });
  const [contactErrors, setContactErrors] = useState<Record<string, string>>({});
  const [submittedInquiry, setSubmittedInquiry] = useState<{
    referenceId: string;
    submittedAt: string;
    fullName: string;
    organization: string;
    email: string;
    phone: string;
    service: string;
    projectLocation: string;
    message: string;
  } | null>(null);
  const [copiedRef, setCopiedRef] = useState(false);

  useEffect(() => {
    setContactForm((prev) => ({ ...prev, service: preselectedService }));
  }, [preselectedService]);

  useEffect(() => {
    setMobileNavOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [currentPage]);

  const filteredGallery =
    galleryFilter === 'all'
      ? GALLERY_ITEMS
      : GALLERY_ITEMS.filter((item) => item.category === galleryFilter);

  useEffect(() => {
    if (lightboxIndex === null) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setLightboxIndex(null);
      if (e.key === 'ArrowRight') {
        setLightboxIndex((prev) => (prev === null ? null : (prev + 1) % filteredGallery.length));
      }
      if (e.key === 'ArrowLeft') {
        setLightboxIndex((prev) =>
          prev === null ? null : (prev - 1 + filteredGallery.length) % filteredGallery.length
        );
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIndex, filteredGallery.length]);

  function handleNavClick(e: React.MouseEvent<HTMLAnchorElement>, page: PublicPageId) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onNavigatePage(page);
  }

  function openContactForService(serviceName: string) {
    setPreselectedService(serviceName);
    setSubmittedInquiry(null);
    onNavigatePage('contact');
  }

  function handleContactSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const name = contactForm.fullName.trim();
    const email = contactForm.email.trim();
    const phone = contactForm.phone.trim();
    const msg = contactForm.message.trim();

    if (name.length < 2) {
      errs.fullName = 'Please enter your full name.';
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      errs.email = 'Please enter a valid business or personal email address.';
    }
    const phoneDigits = phone.replace(/[^\d]/g, '');
    if (phone && (phoneDigits.length < 10 || phoneDigits.length > 15)) {
      errs.phone = 'Enter a valid 10 to 15 digit phone number or leave blank.';
    }
    if (msg.length < 15) {
      errs.message = 'Please describe your project scope, site requirement, or question (at least 15 characters).';
    }

    setContactErrors(errs);
    if (Object.keys(errs).length > 0) return;

    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
      now.getDate()
    ).padStart(2, '0')}`;
    const randomCode = String(Math.floor(1000 + Math.random() * 9000));
    const referenceId = `GK-INQ-${stamp}-${randomCode}`;

    setSubmittedInquiry({
      referenceId,
      submittedAt: now.toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
      fullName: name,
      organization: contactForm.organization.trim(),
      email,
      phone,
      service: contactForm.service,
      projectLocation: contactForm.projectLocation.trim(),
      message: msg,
    });
    setCopiedRef(false);
  }

  async function handleCopyInquirySummary() {
    if (!submittedInquiry) return;
    const summaryText = [
      `M/s Gulshan Kumar — Project Inquiry Summary`,
      `Reference: ${submittedInquiry.referenceId}`,
      `Date: ${submittedInquiry.submittedAt}`,
      `Name: ${submittedInquiry.fullName}`,
      submittedInquiry.organization ? `Organization: ${submittedInquiry.organization}` : '',
      `Email: ${submittedInquiry.email}`,
      submittedInquiry.phone ? `Phone: ${submittedInquiry.phone}` : '',
      `Service: ${submittedInquiry.service}`,
      submittedInquiry.projectLocation ? `Site / Location: ${submittedInquiry.projectLocation}` : '',
      `Requirement: ${submittedInquiry.message}`,
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopiedRef(true);
      setTimeout(() => setCopiedRef(false), 3000);
    } catch {
      // Clipboard blocked in restricted browsers
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#0F172A] selection:bg-[#FACC15]/40 selection:text-[#0A1E3D]">
      {/* ==================== TOP BAR (Strict 3-Zone Contract) ==================== */}
      <header className="sticky top-0 z-40 h-16 sm:h-[72px] bg-white/95 backdrop-blur-sm border-b border-slate-200 safe-area-top">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
          {/* Zone 1: Original Company Logo + Single-line Brand Wordmark */}
          <a
            href="/"
            onClick={(e) => handleNavClick(e, 'home')}
            className="flex items-center gap-3 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4EA2] rounded-md"
          >
            <CompanyLogoMark size={38} />
            <span className="text-base sm:text-lg font-bold tracking-tight text-[#0A1E3D] font-display whitespace-nowrap shrink-0">
              {COMPANY_BRAND.companyName}
            </span>
          </a>

          {/* Zone 2: 5 Concise Single-Line Text Navigation Links */}
          <nav
            aria-label="Primary website navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            {TOP_NAV_PAGES.map((item) => {
              const active = currentPage === item.id;
              return (
                <a
                  key={item.id}
                  href={item.path}
                  onClick={(e) => handleNavClick(e, item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`relative py-1 whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4EA2] rounded-sm ${
                    active ? 'text-[#0A1E3D] font-semibold' : 'hover:text-[#0A1E3D]'
                  }`}
                >
                  {item.navLabel}
                  <span
                    aria-hidden="true"
                    className={`absolute left-0 right-0 -bottom-0.5 h-0.5 transition-opacity duration-150 ${
                      active ? 'bg-[#EAB308] opacity-100' : 'bg-[#0B4EA2] opacity-0'
                    }`}
                  />
                </a>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action + Mobile Drawer Toggle */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenPortalLogin}
              className="hidden sm:inline-flex items-center justify-center px-4 py-2 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A1E3D] focus-visible:ring-offset-2 min-h-[40px]"
            >
              Portal Login
            </button>
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label={mobileNavOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileNavOpen}
              className="md:hidden inline-flex items-center justify-center w-11 h-11 rounded-lg border border-slate-200 text-[#0A1E3D] hover:bg-slate-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4EA2]"
            >
              {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </header>

      {/* ==================== MOBILE NAVIGATION DRAWER ==================== */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="fixed inset-0 bg-[#0A1E3D]/60 backdrop-blur-[2px]"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside
            aria-label="Mobile navigation"
            className="fixed top-0 right-0 bottom-0 w-full max-w-xs bg-white shadow-2xl flex flex-col justify-between p-6 overflow-y-auto"
          >
            <div>
              <div className="flex items-center justify-between pb-5 border-b border-slate-200">
                <a
                  href="/"
                  onClick={(e) => handleNavClick(e, 'home')}
                  className="flex items-center gap-2.5 min-w-0"
                >
                  <CompanyLogoMark size={36} />
                  <span className="text-base font-bold text-[#0A1E3D] font-display truncate">
                    {COMPANY_BRAND.companyName}
                  </span>
                </a>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Close navigation menu"
                  className="inline-flex items-center justify-center w-11 h-11 rounded-lg text-slate-600 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav className="mt-5 space-y-1">
                {TOP_NAV_PAGES.map((item) => {
                  const active = currentPage === item.id;
                  return (
                    <a
                      key={item.id}
                      href={item.path}
                      onClick={(e) => handleNavClick(e, item.id)}
                      className={`flex items-center justify-between px-3.5 py-3 rounded-lg text-sm font-medium transition-colors min-h-[44px] ${
                        active
                          ? 'bg-[#0A1E3D] text-white font-semibold'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>{item.navLabel}</span>
                      <ArrowRight className={`w-4 h-4 ${active ? 'text-[#FACC15]' : 'text-slate-400'}`} />
                    </a>
                  );
                })}
              </nav>

              <div className="mt-6 pt-5 border-t border-slate-200 space-y-1">
                {FOOTER_LEGAL_PAGES.map((item) => {
                  const active = currentPage === item.id;
                  return (
                    <a
                      key={item.id}
                      href={item.path}
                      onClick={(e) => handleNavClick(e, item.id)}
                      className={`block px-3.5 py-2.5 rounded-lg text-sm transition-colors min-h-[44px] ${
                        active ? 'text-[#0B4EA2] font-semibold bg-slate-50' : 'text-slate-600 hover:text-[#0A1E3D]'
                      }`}
                    >
                      {item.navLabel}
                    </a>
                  );
                })}
              </div>
            </div>

            <div className="pt-6 border-t border-slate-200 space-y-3">
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  onOpenPortalLogin();
                }}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors min-h-[44px]"
              >
                <Lock className="w-4 h-4" />
                <span>Portal Login (Staff, HR &amp; Workers)</span>
              </button>
              <p className="text-xs text-slate-500 text-center">{COMPANY_BRAND.tagline}</p>
            </div>
          </aside>
        </div>
      )}

      {/* ==================== PAGE CONTENT ==================== */}
      <main className="flex-1">
        {currentPage === 'home' && (
          <>
            {/* HERO SECTION */}
            <section className="relative bg-[#0A1E3D] text-white overflow-hidden">
              <div className="absolute inset-0">
                <ResilientImage
                  src={heroRefineryImg}
                  alt="Industrial refinery storage tanks surrounded by galvanized steel scaffolding and safety-yellow walkways"
                  fallbackTitle="M/s Gulshan Kumar Industrial Contracting"
                  className="w-full h-full object-cover object-center"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-r from-[#07162E]/95 via-[#0A1E3D]/85 to-[#0A1E3D]/45"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-t from-[#07162E] via-transparent to-[#07162E]/30"
                />
              </div>

              <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20 sm:py-28 lg:py-36">
                <div className="max-w-3xl">
                  <div className="flex items-center gap-2.5 text-xs sm:text-sm font-medium text-slate-200 tracking-wide">
                    <span className="text-[#FACC15] font-semibold">{COMPANY_BRAND.companyName}</span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span>Industrial Contracting Operations</span>
                    <span aria-hidden="true" className="text-slate-400 hidden sm:inline">·</span>
                    <span className="hidden sm:inline text-slate-300">{COMPANY_BRAND.tagline}</span>
                  </div>

                  <h1
                    className="mt-5 font-display font-bold tracking-tight text-white leading-[1.08]"
                    style={{ fontSize: 'clamp(2.25rem, 4.4vw, 3.75rem)' }}
                  >
                    Industrial Painting, Blasting &amp; Precision Scaffolding Contractors
                  </h1>

                  <p className="mt-6 text-base sm:text-lg text-slate-200 leading-relaxed max-w-2xl">
                    Delivering disciplined protective coating systems, elevated scaffolding access, surface
                    preparation, and work-order-managed site execution for industrial plants, terminals, and
                    refinery operations.
                  </p>

                  <div className="mt-9 flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={() => onNavigatePage('contact')}
                      className="inline-flex items-center justify-center gap-2 px-6 py-3.5 text-sm sm:text-base font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#0A1E3D] min-h-[48px]"
                    >
                      <span>Request Project Discussion</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <a
                      href="/services"
                      onClick={(e) => handleNavClick(e, 'services')}
                      className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm sm:text-base font-medium text-white hover:text-[#FACC15] border border-white/25 hover:border-[#FACC15]/60 rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 min-h-[48px]"
                    >
                      <span>Explore Core Services</span>
                    </a>
                  </div>
                </div>
              </div>

              {/* Clean Full-Width Capability Strip Below Hero */}
              <div className="relative border-t border-white/10 bg-[#07162E]/85">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                  <div>
                    <p className="text-xs font-medium text-[#FACC15]">01. Protective Coatings</p>
                    <p className="mt-1 text-sm text-slate-200 leading-snug">
                      Epoxy, polyurethane, and industrial anti-corrosion painting for steel &amp; tanks.
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-[#FACC15]">02. Industrial Scaffolding</p>
                    <p className="mt-1 text-sm text-slate-200 leading-snug">
                      Tubular and modular steel access erected with safety guardrails and ladders.
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-[#FACC15]">03. Surface Preparation</p>
                    <p className="mt-1 text-sm text-slate-200 leading-snug">
                      Abrasive grit blasting and mechanical rust removal prior to coating systems.
                    </p>
                  </div>
                  <div>
                    <p className="text-xs font-medium text-[#FACC15]">04. Site Governance</p>
                    <p className="mt-1 text-sm text-slate-200 leading-snug">
                      Work-order attendance, material tracking, measurement logs, and compliance.
                    </p>
                  </div>
                </div>
              </div>
            </section>

            {/* CORE CAPABILITIES (Asymmetric Bento Grid) */}
            <section className="py-20 sm:py-24 bg-white">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
                  <div className="max-w-2xl">
                    <p className="text-xs font-semibold tracking-wide text-[#0B4EA2]">Core Capabilities</p>
                    <h2 className="mt-2 text-2xl sm:text-4xl font-bold tracking-tight text-[#0A1E3D]">
                      Specialized Field Execution for Industrial Assets
                    </h2>
                    <p className="mt-3 text-base text-slate-600 leading-relaxed">
                      Every scope is planned around plant safety protocols, technical surface specifications,
                      and transparent work-order documentation.
                    </p>
                  </div>
                  <a
                    href="/services"
                    onClick={(e) => handleNavClick(e, 'services')}
                    className="inline-flex items-center gap-2 text-sm font-semibold text-[#0B4EA2] hover:text-[#0A1E3D] whitespace-nowrap shrink-0"
                  >
                    <span>View All Services</span>
                    <ArrowRight className="w-4 h-4" />
                  </a>
                </div>

                <div className="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Card 1: 7 cols */}
                  <article className="lg:col-span-7 group rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col justify-between transition-colors hover:border-[#0B4EA2]/50">
                    <div className="aspect-[16/10] w-full overflow-hidden bg-slate-100">
                      <ResilientImage
                        src={paintingServiceImg}
                        alt="Industrial painter applying anti-corrosion coating to structural steel"
                        fallbackTitle="Industrial Painting & Coatings"
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    </div>
                    <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between">
                      <div>
                        <p className="text-xs text-slate-500">
                          Corrosion Control <span aria-hidden="true">·</span> Structural Steel &amp; Storage Tanks
                        </p>
                        <h3 className="mt-2 text-xl sm:text-2xl font-bold text-[#0A1E3D]">
                          01. Industrial Painting &amp; Protective Coatings
                        </h3>
                        <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                          High-build primer, epoxy, and weather-resistant finish coats applied by trained
                          industrial painters under strict PPE and coating-sequence supervision.
                        </p>
                      </div>
                      <div className="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Airless Spray · Pipeline Color Coding · Stage Logs
                        </span>
                        <button
                          type="button"
                          onClick={() => openContactForService('Industrial Painting & Protective Coatings')}
                          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0A1E3D] hover:text-[#0B4EA2] whitespace-nowrap shrink-0"
                        >
                          <span>Inquire</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </article>

                  {/* Card 2: 5 cols */}
                  <article className="lg:col-span-5 group rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col justify-between transition-colors hover:border-[#0B4EA2]/50">
                    <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                      <ResilientImage
                        src={scaffoldingServiceImg}
                        alt="Multi-level galvanized steel scaffolding around a process column"
                        fallbackTitle="Industrial Scaffolding"
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    </div>
                    <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between">
                      <div>
                        <p className="text-xs text-slate-500">
                          Elevated Access <span aria-hidden="true">·</span> Columns &amp; Vessels
                        </p>
                        <h3 className="mt-2 text-xl sm:text-2xl font-bold text-[#0A1E3D]">
                          02. Precision Scaffolding Systems
                        </h3>
                        <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                          Safe erection, modification, and dismantling of modular and tubular scaffolding with
                          guardrails, toe-boards, and caged ladderways.
                        </p>
                      </div>
                      <div className="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Tubular · Modular · Safety Inspections
                        </span>
                        <button
                          type="button"
                          onClick={() => openContactForService('Industrial Scaffolding Erection & Dismantling')}
                          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0A1E3D] hover:text-[#0B4EA2] whitespace-nowrap shrink-0"
                        >
                          <span>Inquire</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </article>

                  {/* Card 3: 5 cols */}
                  <article className="lg:col-span-5 group rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col justify-between transition-colors hover:border-[#0B4EA2]/50">
                    <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                      <ResilientImage
                        src={blastingServiceImg}
                        alt="Abrasive grit blasting surface preparation on an industrial tank"
                        fallbackTitle="Surface Preparation & Blasting"
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    </div>
                    <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between">
                      <div>
                        <p className="text-xs text-slate-500">
                          Substrate Readiness <span aria-hidden="true">·</span> Abrasive Blasting
                        </p>
                        <h3 className="mt-2 text-xl font-bold text-[#0A1E3D]">
                          03. Surface Preparation &amp; Blasting
                        </h3>
                        <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                          Grit blasting and mechanical cleaning to strip corrosion and old coatings cleanly before
                          primer application.
                        </p>
                      </div>
                      <div className="mt-6 pt-5 border-t border-slate-100 flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Rust Removal · Immediate Priming
                        </span>
                        <button
                          type="button"
                          onClick={() => openContactForService('Surface Preparation & Abrasive Blasting')}
                          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0A1E3D] hover:text-[#0B4EA2] whitespace-nowrap shrink-0"
                        >
                          <span>Inquire</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </article>

                  {/* Card 4: 7 cols */}
                  <article className="lg:col-span-7 group rounded-xl border border-slate-200 bg-[#F8FAFC] overflow-hidden flex flex-col justify-between transition-colors hover:border-[#0B4EA2]/50">
                    <div className="aspect-[16/10] w-full overflow-hidden bg-slate-100">
                      <ResilientImage
                        src={plantMaintenanceImg}
                        alt="Freshly coated white and steel-blue industrial pipeline racks and pressure vessels"
                        fallbackTitle="Work-Order Managed Site Operations"
                        className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    </div>
                    <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between">
                      <div>
                        <p className="text-xs text-slate-500">
                          Contract Administration <span aria-hidden="true">·</span> IOCL &amp; Plant Standards
                        </p>
                        <h3 className="mt-2 text-xl sm:text-2xl font-bold text-[#0A1E3D]">
                          04. Work-Order Execution, Manpower &amp; Compliance
                        </h3>
                        <p className="mt-3 text-sm sm:text-base text-slate-600 leading-relaxed">
                          Backed by the internal GK CMS platform for work-order-wise attendance registers,
                          material control, worker gate-pass records, measurement sheets, and statutory
                          documentation.
                        </p>
                      </div>
                      <div className="mt-6 pt-5 border-t border-slate-200/80 flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Attendance · Measurement Books · RA Billing Support
                        </span>
                        <a
                          href="/about"
                          onClick={(e) => handleNavClick(e, 'about')}
                          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0A1E3D] hover:text-[#0B4EA2] whitespace-nowrap shrink-0"
                        >
                          <span>About Our Process</span>
                          <ArrowRight className="w-4 h-4" />
                        </a>
                      </div>
                    </div>
                  </article>
                </div>
              </div>
            </section>

            {/* EXECUTION DISCIPLINE (Navy Structural Band) */}
            <section className="py-20 bg-[#0A1E3D] text-white">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
                  <div className="lg:col-span-5">
                    <p className="text-xs font-semibold tracking-wide text-[#FACC15]">How We Operate</p>
                    <h2 className="mt-2 text-2xl sm:text-4xl font-bold tracking-tight text-white">
                      Built on Trust, Service, and Operational Accountability
                    </h2>
                    <p className="mt-4 text-base text-slate-300 leading-relaxed">
                      Industrial contracting demands clear accountability from site mobilization through
                      final handover. {COMPANY_BRAND.companyName} pairs field supervision with structured
                      digital record-keeping so every work order stays verifiable.
                    </p>
                    <div className="mt-8">
                      <a
                        href="/projects"
                        onClick={(e) => handleNavClick(e, 'projects')}
                        className="inline-flex items-center gap-2 text-sm font-semibold text-[#FACC15] hover:text-yellow-300 transition-colors"
                      >
                        <span>Explore Project Visuals</span>
                        <ArrowRight className="w-4 h-4" />
                      </a>
                    </div>
                  </div>

                  <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6">
                    <div className="p-6 rounded-xl bg-[#0F294A] border border-white/10">
                      <ShieldCheck className="w-5 h-5 text-[#FACC15]" />
                      <h3 className="mt-4 text-base font-bold text-white">Safety-First Field Standards</h3>
                      <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                        PPE compliance, fall protection at heights, permit-to-work discipline, and daily
                        supervisor checks across blasting, painting, and scaffolding zones.
                      </p>
                    </div>
                    <div className="p-6 rounded-xl bg-[#0F294A] border border-white/10">
                      <ClipboardCheck className="w-5 h-5 text-[#FACC15]" />
                      <h3 className="mt-4 text-base font-bold text-white">Work-Order Traceability</h3>
                      <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                        Manpower deployment, material usage, daily progress, and measurement records are
                        tracked per work order to keep billing transparent.
                      </p>
                    </div>
                    <div className="p-6 rounded-xl bg-[#0F294A] border border-white/10">
                      <HardHat className="w-5 h-5 text-[#FACC15]" />
                      <h3 className="mt-4 text-base font-bold text-white">Workforce Care &amp; Compliance</h3>
                      <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                        Structured worker onboarding, gate-pass tracking, site accommodation coordination,
                        and timely payroll and statutory compliance documentation.
                      </p>
                    </div>
                    <div className="p-6 rounded-xl bg-[#0F294A] border border-white/10">
                      <Wrench className="w-5 h-5 text-[#FACC15]" />
                      <h3 className="mt-4 text-base font-bold text-white">Dependable Site Handover</h3>
                      <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                        Clean site housekeeping, orderly scaffold dismantling, and organized completion
                        records aligned to industrial plant expectations.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* PROJECT GALLERY HIGHLIGHTS */}
            <section className="py-20 sm:py-24 bg-[#F8FAFC] border-b border-slate-200">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-6">
                  <div className="max-w-2xl">
                    <p className="text-xs font-semibold tracking-wide text-[#0B4EA2]">Our Work</p>
                    <h2 className="mt-2 text-2xl sm:text-4xl font-bold tracking-tight text-[#0A1E3D]">
                      Industrial Work Scope Highlights
                    </h2>
                    <p className="mt-3 text-base text-slate-600">
                      Representative visuals across scaffolding erection, abrasive surface preparation, and
                      protective coating environments.
                    </p>
                  </div>
                  <a
                    href="/projects"
                    onClick={(e) => handleNavClick(e, 'projects')}
                    className="inline-flex items-center gap-2 text-sm font-semibold text-[#0B4EA2] hover:text-[#0A1E3D] whitespace-nowrap shrink-0"
                  >
                    <span>Open Full Gallery</span>
                    <ArrowRight className="w-4 h-4" />
                  </a>
                </div>

                <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
                  {GALLERY_ITEMS.slice(0, 3).map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setGalleryFilter('all');
                        onNavigatePage('projects');
                        setLightboxIndex(idx);
                      }}
                      className="text-left group rounded-xl border border-slate-200 bg-white overflow-hidden transition-colors hover:border-[#0B4EA2]/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B4EA2]"
                    >
                      <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                        <ResilientImage
                          src={item.image}
                          alt={item.alt}
                          fallbackTitle={item.title}
                          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      </div>
                      <div className="p-5">
                        <p className="text-xs text-slate-500">
                          {item.categoryLabel} <span aria-hidden="true">·</span> {item.scope}
                        </p>
                        <h3 className="mt-1.5 text-base font-bold text-[#0A1E3D] group-hover:text-[#0B4EA2] transition-colors">
                          {item.title}
                        </h3>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* CONVERSION & TEAM PORTAL BAND */}
            <section className="py-20 bg-white">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="rounded-2xl bg-[#0A1E3D] text-white p-8 sm:p-12 lg:p-14 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
                  <div className="max-w-2xl">
                    <p className="text-xs font-semibold tracking-wide text-[#FACC15]">
                      Project Inquiries &amp; Authorized Access
                    </p>
                    <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-white">
                      Planning an Industrial Painting or Scaffolding Scope?
                    </h2>
                    <p className="mt-3 text-sm sm:text-base text-slate-300 leading-relaxed">
                      Submit your site requirement to connect with {COMPANY_BRAND.companyName}, or sign in
                      to the authorized GK CMS portal for staff, HR, supervisor, and worker workflows.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 shrink-0">
                    <button
                      type="button"
                      onClick={() => onNavigatePage('contact')}
                      className="inline-flex items-center justify-center gap-2 px-6 py-3.5 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[46px]"
                    >
                      <span>Contact Us</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={onOpenPortalLogin}
                      className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-medium text-white border border-white/25 hover:border-white/60 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[46px]"
                    >
                      <Lock className="w-4 h-4 text-[#FACC15]" />
                      <span>Team Portal Login</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ==================== ABOUT US PAGE ==================== */}
        {currentPage === 'about' && (
          <>
            <section className="bg-[#0A1E3D] text-white py-16 sm:py-22">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <p className="text-xs font-semibold tracking-wide text-[#FACC15]">About Us</p>
                <h1
                  className="mt-3 font-display font-bold tracking-tight text-white max-w-3xl"
                  style={{ fontSize: 'clamp(2rem, 3.8vw, 3.25rem)' }}
                >
                  Disciplined Industrial Contracting Guided by Trust, Service, and Growth
                </h1>
                <p className="mt-5 text-base sm:text-lg text-slate-300 leading-relaxed max-w-2xl">
                  {COMPANY_BRAND.companyName} executes industrial painting, abrasive surface preparation,
                  scaffolding works, and workforce-backed contracting operations with an emphasis on field
                  safety and transparent documentation.
                </p>
              </div>
            </section>

            <section className="py-16 sm:py-20 bg-white">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
                <div className="lg:col-span-6 flex flex-col justify-between space-y-6">
                  <div>
                    <h2 className="text-2xl sm:text-3xl font-bold text-[#0A1E3D]">
                      Who We Are
                    </h2>
                    <p className="mt-4 text-base text-slate-600 leading-relaxed">
                      {COMPANY_BRAND.companyName} operates in the industrial contracting sector, delivering
                      specialized painting, protective coating, surface preparation, and scaffolding services
                      suited for refineries, industrial terminals, and heavy process plants.
                    </p>
                    <p className="mt-4 text-base text-slate-600 leading-relaxed">
                      To keep site operations organized across locations and work orders, the company runs
                      its dedicated <strong className="text-[#0A1E3D]">Contractor Management System (GK CMS)</strong>{' '}
                      — uniting manpower onboarding, attendance verification, material tracking, site
                      accommodation administration, measurement records, RA billing support, and statutory
                      compliance under strict role-based controls.
                    </p>
                  </div>

                  <div className="pt-6 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-6">
                    <div>
                      <p className="text-sm font-bold text-[#0A1E3D]">Trust</p>
                      <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                        Verifiable site logs, clear measurement sheets, and honest project communication.
                      </p>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-[#0A1E3D]">Service</p>
                      <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                        Responsive site mobilization and consistent attention to coating and access quality.
                      </p>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-[#0A1E3D]">Growth</p>
                      <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                        Continuous improvement in worker safety, training, and digital contract controls.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-6 rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                  <ResilientImage
                    src={plantMaintenanceImg}
                    alt="Industrial pipeline racks and pressure vessels protected with industrial coatings"
                    fallbackTitle="M/s Gulshan Kumar Operations"
                    className="w-full h-full min-h-[300px] object-cover"
                  />
                </div>
              </div>
            </section>

            <section className="py-16 sm:py-20 bg-[#F8FAFC] border-t border-slate-200">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <div className="max-w-2xl">
                  <p className="text-xs font-semibold tracking-wide text-[#0B4EA2]">Operating Principles</p>
                  <h2 className="mt-2 text-2xl sm:text-3xl font-bold text-[#0A1E3D]">
                    How Every Work Order Is Governed
                  </h2>
                </div>

                <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-6">
                  <div className="p-6 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-semibold text-[#0B4EA2]">01. Mobilization &amp; Safety</p>
                    <h3 className="mt-2 text-lg font-bold text-[#0A1E3D]">Verified Workforce Onboarding</h3>
                    <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                      Worker KYC documentation, gate-pass tracking, and site safety readiness are organized
                      before deployment on client premises.
                    </p>
                  </div>
                  <div className="p-6 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-semibold text-[#0B4EA2]">02. Execution &amp; Materials</p>
                    <h3 className="mt-2 text-lg font-bold text-[#0A1E3D]">Structured Site Supervision</h3>
                    <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                      Daily attendance, painting/blasting areas, scaffolding progress, and material stock
                      issues are tracked directly against assigned work orders.
                    </p>
                  </div>
                  <div className="p-6 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-semibold text-[#0B4EA2]">03. Compliance &amp; Billing</p>
                    <h3 className="mt-2 text-lg font-bold text-[#0A1E3D]">Audit-Ready Documentation</h3>
                    <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                      Statutory registers, payroll records, and measurement documentation are maintained
                      securely to support client audits and timely billing.
                    </p>
                  </div>
                </div>

                <div className="mt-10 p-6 rounded-xl bg-white border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <CompanyLogoMark size={44} />
                    <div>
                      <p className="text-sm font-bold text-[#0A1E3D]">
                        Official Vendor &amp; Company Documentation
                      </p>
                      <p className="text-sm text-slate-600">
                        Verified registration particulars and tender credentials are provided directly by{' '}
                        {COMPANY_BRAND.companyName} administration upon project inquiry.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigatePage('contact')}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[42px]"
                  >
                    <span>Contact Administration</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ==================== SERVICES PAGE ==================== */}
        {currentPage === 'services' && (
          <>
            <section className="bg-[#0A1E3D] text-white py-16 sm:py-22">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <p className="text-xs font-semibold tracking-wide text-[#FACC15]">Services</p>
                <h1
                  className="mt-3 font-display font-bold tracking-tight text-white max-w-3xl"
                  style={{ fontSize: 'clamp(2rem, 3.8vw, 3.25rem)' }}
                >
                  Industrial Painting, Scaffolding &amp; Contracting Services
                </h1>
                <p className="mt-5 text-base sm:text-lg text-slate-300 leading-relaxed max-w-2xl">
                  Comprehensive field services engineered for corrosion protection, safe high-elevation
                  access, and structured work-order delivery across industrial installations.
                </p>
              </div>
            </section>

            <section className="py-16 sm:py-20 bg-white">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
                {SERVICES_LIST.map((service, idx) => (
                  <article
                    key={service.id}
                    className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch rounded-xl border border-slate-200 bg-white overflow-hidden"
                  >
                    <div
                      className={`lg:col-span-5 bg-slate-100 ${
                        idx % 2 === 1 ? 'lg:order-2' : 'lg:order-1'
                      }`}
                    >
                      <ResilientImage
                        src={service.image}
                        alt={service.alt}
                        fallbackTitle={service.title}
                        className="w-full h-full min-h-[260px] object-cover"
                      />
                    </div>
                    <div
                      className={`lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-between ${
                        idx % 2 === 1 ? 'lg:order-1' : 'lg:order-2'
                      }`}
                    >
                      <div>
                        <p className="text-xs text-slate-500">{service.discipline}</p>
                        <h2 className="mt-2 text-2xl sm:text-3xl font-bold text-[#0A1E3D]">
                          {service.index} {service.title}
                        </h2>
                        <p className="mt-3 text-base text-slate-600 leading-relaxed">{service.summary}</p>

                        <ul className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {service.deliverables.map((point) => (
                            <li
                              key={point}
                              className="flex items-start gap-2.5 text-sm text-slate-700 leading-snug"
                            >
                              <Check className="w-4 h-4 text-[#0B4EA2] shrink-0 mt-0.5" />
                              <span>{point}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="mt-8 pt-6 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
                        <span className="text-xs text-slate-500">
                          Executed under signed work orders and plant safety permits
                        </span>
                        <button
                          type="button"
                          onClick={() => openContactForService(service.id)}
                          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[42px]"
                        >
                          <span>Discuss This Service</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          </>
        )}

        {/* ==================== OUR WORK / PROJECT GALLERY PAGE ==================== */}
        {currentPage === 'projects' && (
          <>
            <section className="bg-[#0A1E3D] text-white py-16 sm:py-22">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <p className="text-xs font-semibold tracking-wide text-[#FACC15]">Our Work</p>
                <h1
                  className="mt-3 font-display font-bold tracking-tight text-white max-w-3xl"
                  style={{ fontSize: 'clamp(2rem, 3.8vw, 3.25rem)' }}
                >
                  Project Gallery &amp; Field Scope Visuals
                </h1>
                <p className="mt-5 text-base sm:text-lg text-slate-300 leading-relaxed max-w-2xl">
                  Visual showcase illustrating {COMPANY_BRAND.companyName}&rsquo;s industrial painting,
                  abrasive blasting, scaffolding access, and plant maintenance disciplines. Select any item
                  to inspect scope details.
                </p>
              </div>
            </section>

            <section className="py-14 sm:py-20 bg-[#F8FAFC]">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                {/* Interactive Segmented Category Filter Bar */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-8 border-b border-slate-200">
                  <div
                    role="tablist"
                    aria-label="Filter gallery by work discipline"
                    className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-200/70 rounded-lg"
                  >
                    {(
                      [
                        { id: 'all', label: 'All Disciplines' },
                        { id: 'painting', label: 'Industrial Painting' },
                        { id: 'scaffolding', label: 'Scaffolding' },
                        { id: 'blasting', label: 'Surface Prep' },
                        { id: 'plant', label: 'Plant & Piping' },
                      ] as Array<{ id: GalleryCategory; label: string }>
                    ).map((tab) => {
                      const active = galleryFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => {
                            setGalleryFilter(tab.id);
                            setLightboxIndex(null);
                          }}
                          className={`px-3.5 py-2 text-xs sm:text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
                            active
                              ? 'bg-[#0A1E3D] text-white shadow-sm'
                              : 'text-slate-700 hover:text-[#0A1E3D]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  <p className="text-xs text-slate-500 tabular-nums">
                    Showing {filteredGallery.length} of {GALLERY_ITEMS.length} visual highlights
                  </p>
                </div>

                {/* Gallery Grid */}
                <div className="mt-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {filteredGallery.map((item, idx) => (
                    <article
                      key={item.id}
                      className="group rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col justify-between transition-colors hover:border-[#0B4EA2]/50"
                    >
                      <button
                        type="button"
                        onClick={() => setLightboxIndex(idx)}
                        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0B4EA2]"
                      >
                        <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                          <ResilientImage
                            src={item.image}
                            alt={item.alt}
                            fallbackTitle={item.title}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                        </div>
                        <div className="p-6">
                          <p className="text-xs text-slate-500">
                            {item.categoryLabel} <span aria-hidden="true">·</span> {item.scope}
                          </p>
                          <h2 className="mt-2 text-lg font-bold text-[#0A1E3D] group-hover:text-[#0B4EA2] transition-colors">
                            {item.title}
                          </h2>
                          <p className="mt-2.5 text-sm text-slate-600 leading-relaxed">
                            {item.description}
                          </p>
                        </div>
                      </button>

                      <div className="px-6 pb-5 pt-4 border-t border-slate-100 flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => setLightboxIndex(idx)}
                          className="text-xs font-semibold text-[#0B4EA2] hover:text-[#0A1E3D] whitespace-nowrap shrink-0"
                        >
                          Inspect Scope Details
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openContactForService(
                              item.category === 'scaffolding'
                                ? 'Industrial Scaffolding Erection & Dismantling'
                                : item.category === 'blasting'
                                ? 'Surface Preparation & Abrasive Blasting'
                                : 'Industrial Painting & Protective Coatings'
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#0A1E3D] hover:text-[#0B4EA2] whitespace-nowrap shrink-0"
                        >
                          <span>Inquire</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </article>
                  ))}
                </div>

                <p className="mt-10 text-xs text-slate-500">
                  Note: Gallery photographs illustrate {COMPANY_BRAND.companyName}&rsquo;s industrial
                  painting, blasting, scaffolding, and terminal maintenance capabilities. Client-specific
                  site photographs and confidential work-order records remain restricted inside authorized
                  company portals.
                </p>
              </div>
            </section>
          </>
        )}

        {/* ==================== CONTACT US PAGE ==================== */}
        {currentPage === 'contact' && (
          <>
            <section className="bg-[#0A1E3D] text-white py-16 sm:py-22">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                <p className="text-xs font-semibold tracking-wide text-[#FACC15]">Contact Us</p>
                <h1
                  className="mt-3 font-display font-bold tracking-tight text-white max-w-3xl"
                  style={{ fontSize: 'clamp(2rem, 3.8vw, 3.25rem)' }}
                >
                  Start a Project or Contracting Inquiry
                </h1>
                <p className="mt-5 text-base sm:text-lg text-slate-300 leading-relaxed max-w-2xl">
                  Share your industrial painting, scaffolding, or site contracting requirement to prepare a
                  structured inquiry brief for {COMPANY_BRAND.companyName}.
                </p>
              </div>
            </section>

            <section className="py-16 sm:py-20 bg-[#F8FAFC]">
              <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                {/* Left: Validated Inquiry Form */}
                <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 sm:p-8 lg:p-10">
                  {submittedInquiry ? (
                    <div className="space-y-6">
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-lg bg-[#0A1E3D] text-[#FACC15] flex items-center justify-center shrink-0">
                          <Check className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-[#0B4EA2]">Inquiry Brief Prepared</p>
                          <h2 className="mt-1 text-2xl font-bold text-[#0A1E3D]">
                            Reference: <span className="font-mono">{submittedInquiry.referenceId}</span>
                          </h2>
                          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                            Your project inquiry details have been validated and formatted below. Copy or
                            print this brief to share directly with your {COMPANY_BRAND.companyName} project
                            coordinator or official tender contact.
                          </p>
                        </div>
                      </div>

                      <dl className="divide-y divide-slate-100 border-t border-b border-slate-200 text-sm">
                        <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
                          <dt className="text-slate-500">Submitted</dt>
                          <dd className="sm:col-span-2 font-medium text-[#0A1E3D] tabular-nums">
                            {submittedInquiry.submittedAt}
                          </dd>
                        </div>
                        <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
                          <dt className="text-slate-500">Contact Person</dt>
                          <dd className="sm:col-span-2 font-medium text-[#0A1E3D]">
                            {submittedInquiry.fullName}
                            {submittedInquiry.organization ? ` (${submittedInquiry.organization})` : ''}
                          </dd>
                        </div>
                        <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
                          <dt className="text-slate-500">Email / Phone</dt>
                          <dd className="sm:col-span-2 font-medium text-[#0A1E3D]">
                            {submittedInquiry.email}
                            {submittedInquiry.phone ? ` · ${submittedInquiry.phone}` : ''}
                          </dd>
                        </div>
                        <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
                          <dt className="text-slate-500">Service Scope</dt>
                          <dd className="sm:col-span-2 font-medium text-[#0A1E3D]">
                            {submittedInquiry.service}
                          </dd>
                        </div>
                        {submittedInquiry.projectLocation && (
                          <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
                            <dt className="text-slate-500">Site / Location</dt>
                            <dd className="sm:col-span-2 font-medium text-[#0A1E3D]">
                              {submittedInquiry.projectLocation}
                            </dd>
                          </div>
                        )}
                        <div className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1">
                          <dt className="text-slate-500">Requirement</dt>
                          <dd className="sm:col-span-2 text-slate-700 whitespace-pre-wrap">
                            {submittedInquiry.message}
                          </dd>
                        </div>
                      </dl>

                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={handleCopyInquirySummary}
                          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors min-h-[42px]"
                        >
                          {copiedRef ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                          <span>{copiedRef ? 'Summary Copied' : 'Copy Inquiry Summary'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => window.print()}
                          className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-[#0A1E3D] border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors min-h-[42px]"
                        >
                          <Printer className="w-4 h-4" />
                          <span>Print Slip</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSubmittedInquiry(null);
                            setContactForm({
                              fullName: '',
                              organization: '',
                              email: '',
                              phone: '',
                              service: preselectedService,
                              projectLocation: '',
                              message: '',
                            });
                          }}
                          className="text-sm font-medium text-[#0B4EA2] hover:text-[#0A1E3D] px-2 py-2"
                        >
                          Prepare Another Inquiry
                        </button>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleContactSubmit} noValidate className="space-y-5">
                      <div>
                        <h2 className="text-xl sm:text-2xl font-bold text-[#0A1E3D]">
                          Project &amp; Tender Inquiry Form
                        </h2>
                        <p className="mt-1 text-sm text-slate-600">
                          Fields marked with * are required. No confidential worker or tender documents should
                          be attached on public forms.
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="gk-full-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Full Name *
                          </label>
                          <input
                            id="gk-full-name"
                            type="text"
                            value={contactForm.fullName}
                            onChange={(e) => setContactForm({ ...contactForm, fullName: e.target.value })}
                            placeholder="Your full name"
                            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30 focus:border-[#0B4EA2]"
                          />
                          {contactErrors.fullName && (
                            <p className="mt-1 text-xs text-red-600">{contactErrors.fullName}</p>
                          )}
                        </div>
                        <div>
                          <label htmlFor="gk-org" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Company / Plant Organization
                          </label>
                          <input
                            id="gk-org"
                            type="text"
                            value={contactForm.organization}
                            onChange={(e) => setContactForm({ ...contactForm, organization: e.target.value })}
                            placeholder="Organization or site name"
                            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30 focus:border-[#0B4EA2]"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="gk-email" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Email Address *
                          </label>
                          <input
                            id="gk-email"
                            type="email"
                            value={contactForm.email}
                            onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                            placeholder="name@company.com"
                            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30 focus:border-[#0B4EA2]"
                          />
                          {contactErrors.email && (
                            <p className="mt-1 text-xs text-red-600">{contactErrors.email}</p>
                          )}
                        </div>
                        <div>
                          <label htmlFor="gk-phone" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Phone Number
                          </label>
                          <input
                            id="gk-phone"
                            type="tel"
                            value={contactForm.phone}
                            onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
                            placeholder="10-digit mobile or office number"
                            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30 focus:border-[#0B4EA2]"
                          />
                          {contactErrors.phone && (
                            <p className="mt-1 text-xs text-red-600">{contactErrors.phone}</p>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="gk-service" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Service Category
                          </label>
                          <select
                            id="gk-service"
                            value={contactForm.service}
                            onChange={(e) => setContactForm({ ...contactForm, service: e.target.value })}
                            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30 focus:border-[#0B4EA2]"
                          >
                            <option value="Industrial Painting & Protective Coatings">
                              Industrial Painting &amp; Protective Coatings
                            </option>
                            <option value="Industrial Scaffolding Erection & Dismantling">
                              Industrial Scaffolding Erection &amp; Dismantling
                            </option>
                            <option value="Surface Preparation & Abrasive Blasting">
                              Surface Preparation &amp; Abrasive Blasting
                            </option>
                            <option value="Workforce Mobilization & Site Contracting">
                              Workforce Mobilization &amp; Site Contracting
                            </option>
                            <option value="General Company Inquiry">General Company Inquiry</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor="gk-location" className="block text-xs font-semibold text-slate-700 mb-1.5">
                            Project Site / City
                          </label>
                          <input
                            id="gk-location"
                            type="text"
                            value={contactForm.projectLocation}
                            onChange={(e) =>
                              setContactForm({ ...contactForm, projectLocation: e.target.value })
                            }
                            placeholder="Plant or site location"
                            className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30 focus:border-[#0B4EA2]"
                          />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="gk-message" className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Project Scope &amp; Details *
                        </label>
                        <textarea
                          id="gk-message"
                          rows={5}
                          value={contactForm.message}
                          onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })}
                          placeholder="Outline the type of structure, estimated coating or scaffolding scope, and expected schedule..."
                          className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/30 focus:border-[#0B4EA2]"
                        />
                        {contactErrors.message && (
                          <p className="mt-1 text-xs text-red-600">{contactErrors.message}</p>
                        )}
                      </div>

                      <div className="pt-2">
                        <button
                          type="submit"
                          className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors min-h-[46px]"
                        >
                          <span>Submit Inquiry Brief</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Right: Verified Company Identity & Authorized Team Portal Card */}
                <div className="lg:col-span-5 space-y-6">
                  <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
                    <div className="flex items-center gap-3.5">
                      <CompanyLogoMark size={48} />
                      <div>
                        <h2 className="text-lg font-bold text-[#0A1E3D]">{COMPANY_BRAND.companyName}</h2>
                        <p className="text-xs font-medium text-[#0B4EA2]">{COMPANY_BRAND.tagline}</p>
                      </div>
                    </div>

                    <div className="mt-6 pt-5 border-t border-slate-200 space-y-4 text-sm text-slate-600">
                      <div>
                        <p className="text-xs font-semibold text-[#0A1E3D]">Core Operations</p>
                        <p className="mt-1 leading-relaxed">
                          Industrial painting, protective coatings, abrasive blasting, tubular &amp; modular
                          scaffolding, and work-order-managed site contracting operations.
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-[#0A1E3D]">Official Contact Desk</p>
                        <p className="mt-1 leading-relaxed">
                          Verified office postal address, direct telephone numbers, and tender correspondence
                          details are issued exclusively through official {COMPANY_BRAND.companyName}{' '}
                          documentation and authorized company representatives.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#0A1E3D] text-white p-6 sm:p-8">
                    <p className="text-xs font-semibold text-[#FACC15]">Authorized Employees &amp; Workers</p>
                    <h3 className="mt-2 text-lg font-bold text-white">GK CMS Team &amp; Worker Portal</h3>
                    <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                      Existing Staff, HR, Site Supervisors, and Workers can sign in to view assigned work
                      orders, attendance, documents, or download the mobile app.
                    </p>
                    <div className="mt-5 flex flex-wrap gap-3">
                      <button
                        type="button"
                        onClick={onOpenPortalLogin}
                        className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[42px]"
                      >
                        <Lock className="w-4 h-4" />
                        <span>Open Portal Login</span>
                      </button>
                      <a
                        href="/tools/pdf-editor"
                        className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white border border-white/25 hover:border-white/50 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[42px]"
                      >
                        <FileText className="w-4 h-4 text-[#FACC15]" />
                        <span>PDF Tools</span>
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ==================== PRIVACY POLICY PAGE ==================== */}
        {currentPage === 'privacy-policy' && (
          <>
            <section className="bg-[#0A1E3D] text-white py-14 sm:py-18">
              <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
                <p className="text-xs font-semibold tracking-wide text-[#FACC15]">Legal &amp; Data Protection</p>
                <h1 className="mt-3 text-3xl sm:text-4xl font-bold tracking-tight text-white">
                  Privacy Policy
                </h1>
                <p className="mt-3 text-sm sm:text-base text-slate-300">
                  Applies to the public company website of {COMPANY_BRAND.companyName} and authorized
                  accounts within the {COMPANY_BRAND.appTitle} (GK CMS).
                </p>
              </div>
            </section>

            <section className="py-14 sm:py-18 bg-white">
              <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8 text-slate-700 leading-relaxed text-sm sm:text-base">
                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">1. Scope &amp; Commitment</h2>
                  <p className="mt-2">
                    {COMPANY_BRAND.companyName} respects the privacy of website visitors, contracting
                    partners, staff members, supervisors, and workforce personnel. Public web pages are
                    strictly separated from private operational records managed inside GK CMS.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">2. Public Website Information</h2>
                  <p className="mt-2">
                    Browsing the public company pages (Home, About Us, Services, Our Work, Contact Us,
                    Privacy Policy, and Terms and Conditions) does not require user registration or login.
                    When you complete the Contact Inquiry Form, the details you enter are validated locally
                    in your browser so you can generate, copy, or print a structured inquiry summary. We do
                    not sell visitor data or run third-party advertising trackers on this site.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">3. Confidential Portal &amp; Workforce Data</h2>
                  <p className="mt-2">
                    Internal records stored within GK CMS — including worker profiles, identity KYC
                    documents, bank details, attendance registers, payroll records, site expenses, RA bills,
                    and accommodation registers — are strictly inaccessible to public visitors and search
                    engines. Access is enforced by server-side authentication, role-based permissions, and
                    session security controls.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">4. Security Safeguards &amp; Backups</h2>
                  <p className="mt-2">
                    Sensitive personal and financial details within the authenticated system are protected
                    through field masking, server-side encryption, tamper-evident audit logging, and
                    encrypted backup procedures. Authorized administrators manage backup retention and
                    controlled restoration under strict audit trails.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">5. Data Retention &amp; Inquiries</h2>
                  <p className="mt-2">
                    Statutory workforce, payroll, and contracting records are retained in accordance with
                    applicable industrial contracting obligations and company governance rules. Authorized
                    employees and workers may request review or correction of their personal records through
                    {COMPANY_BRAND.companyName} HR or Administration.
                  </p>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ==================== TERMS AND CONDITIONS PAGE ==================== */}
        {currentPage === 'terms' && (
          <>
            <section className="bg-[#0A1E3D] text-white py-14 sm:py-18">
              <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
                <p className="text-xs font-semibold tracking-wide text-[#FACC15]">Legal Notice</p>
                <h1 className="mt-3 text-3xl sm:text-4xl font-bold tracking-tight text-white">
                  Terms and Conditions
                </h1>
                <p className="mt-3 text-sm sm:text-base text-slate-300">
                  Terms governing access to the {COMPANY_BRAND.companyName} public website and authorized
                  use of the GK CMS platform.
                </p>
              </div>
            </section>

            <section className="py-14 sm:py-18 bg-white">
              <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8 text-slate-700 leading-relaxed text-sm sm:text-base">
                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">1. Informational Purpose</h2>
                  <p className="mt-2">
                    The content on this public website is provided for general corporate information about{' '}
                    {COMPANY_BRAND.companyName}&rsquo;s industrial painting, abrasive blasting, scaffolding,
                    and contracting capabilities. Nothing on the public pages constitutes a binding tender
                    quote, commercial offer, or contractual commitment. All industrial works are governed
                    solely by formally executed work orders and written agreements.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">2. Intellectual Property &amp; Brand Assets</h2>
                  <p className="mt-2">
                    The name {COMPANY_BRAND.companyName}, the original GK emblem/logo, website design, and
                    all company documentation remain the exclusive property of {COMPANY_BRAND.companyName}.
                    Unauthorized reproduction, alteration, or commercial misrepresentation of the company
                    logo or branding is prohibited.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">3. Authorized Portal Access</h2>
                  <p className="mt-2">
                    Access to the GK CMS portal is restricted to authorized administrators, site staff, HR
                    personnel, supervisors, and registered workers. Users must protect their login
                    credentials, use the platform solely for legitimate work-order and administrative
                    duties, and refrain from any unauthorized access attempts, scraping, or disruption.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">4. Acceptable Use &amp; Security</h2>
                  <p className="mt-2">
                    Any attempt to probe, bypass authentication, access restricted records, or upload
                    malicious files is strictly prohibited and logged for administrative review. We reserve
                    the right to suspend unauthorized sessions or accounts to safeguard company and worker
                    data.
                  </p>
                </div>

                <div>
                  <h2 className="text-xl font-bold text-[#0A1E3D]">5. Updates to Terms</h2>
                  <p className="mt-2">
                    {COMPANY_BRAND.companyName} may update these Terms and Conditions periodically to
                    reflect operational, statutory, or security enhancements. Continued use of the website
                    or portal constitutes acceptance of the current terms.
                  </p>
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      {/* ==================== FOOTER ==================== */}
      <footer className="bg-[#07162E] text-slate-300 border-t border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 grid grid-cols-1 md:grid-cols-12 gap-10">
          {/* Brand Column with Exact Original Logo */}
          <div className="md:col-span-5 space-y-4">
            <a
              href="/"
              onClick={(e) => handleNavClick(e, 'home')}
              className="inline-flex items-center gap-3.5"
            >
              <CompanyLogoMark size={46} />
              <div>
                <div className="text-lg font-bold text-white font-display leading-tight">
                  {COMPANY_BRAND.companyName}
                </div>
                <div className="text-xs font-medium text-[#FACC15] mt-0.5">
                  {COMPANY_BRAND.tagline}
                </div>
              </div>
            </a>
            <p className="text-sm text-slate-400 leading-relaxed max-w-sm">
              Industrial painting, abrasive surface preparation, scaffolding erection, and work-order
              contracting operations supported by {COMPANY_BRAND.appTitle} (GK CMS).
            </p>
          </div>

          {/* Company Pages */}
          <div className="md:col-span-3">
            <h2 className="text-xs font-semibold text-white tracking-wide">Company</h2>
            <ul className="mt-4 space-y-2.5 text-sm">
              {FOOTER_COMPANY_PAGES.map((item) => (
                <li key={item.id}>
                  <a
                    href={item.path}
                    onClick={(e) => handleNavClick(e, item.id)}
                    className={`transition-colors ${
                      currentPage === item.id ? 'text-[#FACC15] font-medium' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {item.id === 'about'
                      ? 'About Us'
                      : item.id === 'projects'
                      ? 'Our Work / Project Gallery'
                      : item.id === 'contact'
                      ? 'Contact Us'
                      : item.navLabel}
                  </a>
                </li>
              ))}
            </ul>
          </div>

          {/* Legal & Authorized Portal */}
          <div className="md:col-span-4 space-y-6">
            <div>
              <h2 className="text-xs font-semibold text-white tracking-wide">Legal &amp; Access</h2>
              <ul className="mt-4 space-y-2.5 text-sm">
                {FOOTER_LEGAL_PAGES.map((item) => (
                  <li key={item.id}>
                    <a
                      href={item.path}
                      onClick={(e) => handleNavClick(e, item.id)}
                      className={`transition-colors ${
                        currentPage === item.id ? 'text-[#FACC15] font-medium' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {item.navLabel}
                    </a>
                  </li>
                ))}
                <li>
                  <a
                    href="/tools/pdf-editor"
                    className="text-slate-400 hover:text-white transition-colors"
                  >
                    Online PDF Tools
                  </a>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={onOpenPortalLogin}
                    className="inline-flex items-center gap-1.5 text-slate-300 hover:text-[#FACC15] transition-colors font-medium"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span>Team Portal Login &amp; App Download</span>
                  </button>
                </li>
              </ul>
            </div>
          </div>
        </div>

        <div className="border-t border-white/10">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
            <p>
              &copy; {new Date().getFullYear()} {COMPANY_BRAND.companyName}. All rights reserved.
            </p>
            <div className="flex items-center gap-4">
              <a
                href="/privacy-policy"
                onClick={(e) => handleNavClick(e, 'privacy-policy')}
                className="hover:text-white transition-colors"
              >
                Privacy Policy
              </a>
              <span aria-hidden="true">·</span>
              <a
                href="/terms"
                onClick={(e) => handleNavClick(e, 'terms')}
                className="hover:text-white transition-colors"
              >
                Terms &amp; Conditions
              </a>
            </div>
          </div>
        </div>
      </footer>

      {/* ==================== GALLERY LIGHTBOX MODAL ==================== */}
      {lightboxIndex !== null && filteredGallery[lightboxIndex] && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={filteredGallery[lightboxIndex].title}
          className="fixed inset-0 z-50 bg-[#07162E]/90 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6"
          onClick={() => setLightboxIndex(null)}
        >
          <div
            className="bg-white rounded-xl max-w-4xl w-full overflow-hidden shadow-2xl grid grid-cols-1 lg:grid-cols-12"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="lg:col-span-7 bg-slate-900 relative flex items-center justify-center">
              <ResilientImage
                src={filteredGallery[lightboxIndex].image}
                alt={filteredGallery[lightboxIndex].alt}
                fallbackTitle={filteredGallery[lightboxIndex].title}
                className="w-full h-full max-h-[65vh] object-cover"
              />
              {filteredGallery.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Previous image"
                    onClick={() =>
                      setLightboxIndex(
                        (lightboxIndex - 1 + filteredGallery.length) % filteredGallery.length
                      )
                    }
                    className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-[#0A1E3D]/80 hover:bg-[#0A1E3D] text-white flex items-center justify-center"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next image"
                    onClick={() => setLightboxIndex((lightboxIndex + 1) % filteredGallery.length)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-[#0A1E3D]/80 hover:bg-[#0A1E3D] text-white flex items-center justify-center"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>

            <div className="lg:col-span-5 p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs text-slate-500">
                    {filteredGallery[lightboxIndex].categoryLabel} <span aria-hidden="true">·</span>{' '}
                    {filteredGallery[lightboxIndex].scope}
                  </p>
                  <button
                    type="button"
                    onClick={() => setLightboxIndex(null)}
                    aria-label="Close gallery preview"
                    className="w-9 h-9 rounded-lg text-slate-500 hover:bg-slate-100 flex items-center justify-center shrink-0"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <h3 className="mt-2 text-xl font-bold text-[#0A1E3D]">
                  {filteredGallery[lightboxIndex].title}
                </h3>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">
                  {filteredGallery[lightboxIndex].description}
                </p>

                <ul className="mt-5 space-y-2.5">
                  {filteredGallery[lightboxIndex].highlights.map((h) => (
                    <li key={h} className="flex items-start gap-2 text-xs sm:text-sm text-slate-700">
                      <Check className="w-4 h-4 text-[#0B4EA2] shrink-0 mt-0.5" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-6 pt-4 border-t border-slate-200 flex items-center justify-between">
                <span className="text-xs text-slate-500 tabular-nums">
                  {lightboxIndex + 1} / {filteredGallery.length}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const cat = filteredGallery[lightboxIndex].category;
                    setLightboxIndex(null);
                    openContactForService(
                      cat === 'scaffolding'
                        ? 'Industrial Scaffolding Erection & Dismantling'
                        : cat === 'blasting'
                        ? 'Surface Preparation & Abrasive Blasting'
                        : 'Industrial Painting & Protective Coatings'
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0A1E3D] bg-[#FACC15] hover:bg-[#EAB308] rounded-lg"
                >
                  <span>Inquire About This Work</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
