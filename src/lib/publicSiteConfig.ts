export type PublicPageId =
  | 'home'
  | 'about'
  | 'services'
  | 'projects'
  | 'contact'
  | 'privacy-policy'
  | 'terms';

export interface PublicPageMeta {
  id: PublicPageId;
  path: string;
  navLabel: string;
  title: string;
  description: string;
  showInTopNav?: boolean;
}

export const PUBLIC_PAGES: Record<PublicPageId, PublicPageMeta> = {
  home: {
    id: 'home',
    path: '/',
    navLabel: 'Home',
    title: 'M/s Gulshan Kumar — Industrial Painting & Scaffolding',
    description:
      'M/s Gulshan Kumar delivers industrial painting, abrasive surface preparation, scaffolding erection, and disciplined site contracting operations.',
    showInTopNav: true,
  },
  about: {
    id: 'about',
    path: '/about',
    navLabel: 'About',
    title: 'About M/s Gulshan Kumar — Industrial Contractors',
    description:
      'Learn about M/s Gulshan Kumar, our operating values of Trust, Service, and Growth, and our disciplined approach to industrial contracting.',
    showInTopNav: true,
  },
  services: {
    id: 'services',
    path: '/services',
    navLabel: 'Services',
    title: 'Industrial Painting & Scaffolding Services | M/s Gulshan Kumar',
    description:
      'Explore industrial painting, protective coatings, tubular and modular scaffolding, abrasive blasting, and site manpower services by M/s Gulshan Kumar.',
    showInTopNav: true,
  },
  projects: {
    id: 'projects',
    path: '/projects',
    navLabel: 'Our Work',
    title: 'Our Work & Project Gallery | M/s Gulshan Kumar',
    description:
      'View industrial painting, structural scaffolding, surface preparation, and terminal maintenance visual highlights from M/s Gulshan Kumar.',
    showInTopNav: true,
  },
  contact: {
    id: 'contact',
    path: '/contact',
    navLabel: 'Contact',
    title: 'Contact M/s Gulshan Kumar — Project & Tender Inquiries',
    description:
      'Connect with M/s Gulshan Kumar for industrial painting, scaffolding, and site contracting inquiries, or access the authorized GK CMS team portal.',
    showInTopNav: true,
  },
  'privacy-policy': {
    id: 'privacy-policy',
    path: '/privacy-policy',
    navLabel: 'Privacy Policy',
    title: 'Privacy Policy | M/s Gulshan Kumar',
    description:
      'Read how M/s Gulshan Kumar protects website visitor inquiries, authorized workforce data, and confidential records within GK CMS.',
    showInTopNav: false,
  },
  terms: {
    id: 'terms',
    path: '/terms',
    navLabel: 'Terms & Conditions',
    title: 'Terms and Conditions | M/s Gulshan Kumar',
    description:
      'Review the terms governing use of the M/s Gulshan Kumar public website and authorized access to the GK CMS contractor management portal.',
    showInTopNav: false,
  },
};

export const TOP_NAV_PAGES: PublicPageMeta[] = [
  PUBLIC_PAGES.home,
  PUBLIC_PAGES.about,
  PUBLIC_PAGES.services,
  PUBLIC_PAGES.projects,
  PUBLIC_PAGES.contact,
];

export const FOOTER_COMPANY_PAGES: PublicPageMeta[] = [
  PUBLIC_PAGES.home,
  PUBLIC_PAGES.about,
  PUBLIC_PAGES.services,
  PUBLIC_PAGES.projects,
  PUBLIC_PAGES.contact,
];

export const FOOTER_LEGAL_PAGES: PublicPageMeta[] = [
  PUBLIC_PAGES['privacy-policy'],
  PUBLIC_PAGES.terms,
];

export function resolvePublicPageFromPathname(pathname: string): PublicPageId | null {
  const normalized = (pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
  switch (normalized) {
    case '/':
      return 'home';
    case '/about':
    case '/about-us':
      return 'about';
    case '/services':
      return 'services';
    case '/projects':
    case '/our-work':
    case '/gallery':
      return 'projects';
    case '/contact':
    case '/contact-us':
      return 'contact';
    case '/privacy':
    case '/privacy-policy':
      return 'privacy-policy';
    case '/terms':
    case '/terms-and-conditions':
      return 'terms';
    default:
      return null;
  }
}

export function isAdminLoginRoute(pathname: string): boolean {
  const normalized = (pathname || '/').toLowerCase().replace(/\/+$/, '');
  return normalized === '/gk-admin-access' || normalized === '/admin' || normalized === '/admin-login';
}

export function isLoginRoute(pathname: string): boolean {
  const normalized = (pathname || '/').toLowerCase().replace(/\/+$/, '');
  return normalized === '/login' || normalized === '/portal-login' || isAdminLoginRoute(normalized);
}
