import React, { useState } from 'react';

export const COMPANY_BRAND = {
  companyName: 'M/s Gulshan Kumar',
  shortName: 'Gulshan Kumar',
  appTitle: 'Contractor Management System',
  fullTitle: 'Gulshan Kumar — Contractor Management System',
  tagline: 'Trust • Service • Growth',
  purpose:
    'IOCL contracting operations, workforce management, payroll, site expenses, materials, banking, RA bills, and statutory compliance.',
  logoUrl: '/gulshan-kumar-logo.svg',
  primaryBlue: '#0B4EA2',
  primaryBlueHover: '#083B7D',
  accentRed: '#D32F2F',
} as const;

export function CompanyLogoMark({
  size = 38,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 120 120"
        className={`shrink-0 ${className}`}
        role="img"
        aria-label="M/s Gulshan Kumar GK Logo"
      >
        <rect x="3" y="3" width="114" height="114" rx="22" fill="#FFFFFF" stroke="#0B4EA2" strokeWidth="4" />
        <rect x="24" y="13" width="72" height="5" rx="2.5" fill="#D32F2F" />
        <path
          d="M54.5 41.5C50.6 37.9 45.5 36 39.8 36C27.2 36 18 45.6 18 59.5C18 73.4 27 83 40.3 83C47.7 83 54.4 79.8 58 74.2V56.5H39.5V65.5H48.2V70.4C46.2 72.7 43.3 73.9 40.1 73.9C32.4 73.9 28.2 68.1 28.2 59.5C28.2 50.8 32.8 45.1 40.2 45.1C44.3 45.1 47.4 46.7 49.4 49.4L54.5 41.5Z"
          fill="#0B4EA2"
        />
        <rect x="65" y="37" width="10.5" height="45" rx="1.5" fill="#0B4EA2" />
        <polygon points="75.5,58.5 93.5,37 104.5,37 85.8,59 105,82 93.2,82 75.5,60.2" fill="#D32F2F" />
        <rect x="24" y="96" width="44" height="4" rx="2" fill="#0B4EA2" />
        <rect x="72" y="96" width="24" height="4" rx="2" fill="#D32F2F" />
      </svg>
    );
  }

  return (
    <img
      src={COMPANY_BRAND.logoUrl}
      alt="M/s Gulshan Kumar GK Logo"
      width={size}
      height={size}
      onError={() => setImgFailed(true)}
      className={`shrink-0 object-contain select-none ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

export function CompanyBrandLockup({
  variant = 'sidebar',
  showTagline = true,
}: {
  variant?: 'sidebar' | 'auth-dark' | 'auth-light' | 'loading' | 'header-mobile';
  showTagline?: boolean;
}) {
  if (variant === 'loading') {
    return (
      <div className="flex flex-col items-center text-center">
        <CompanyLogoMark size={64} className="shadow-sm rounded-xl" />
        <div className="mt-4 text-xl font-bold tracking-tight text-slate-900 font-display">
          {COMPANY_BRAND.companyName}
        </div>
        <div className="mt-1 text-xs font-semibold tracking-wide text-[#0B4EA2] uppercase">
          {COMPANY_BRAND.appTitle}
        </div>
        {showTagline && (
          <div className="mt-1.5 text-xs font-medium text-[#D32F2F] tracking-wide">
            {COMPANY_BRAND.tagline}
          </div>
        )}
      </div>
    );
  }

  if (variant === 'auth-dark') {
    return (
      <div className="flex items-center gap-3.5">
        <CompanyLogoMark size={52} className="rounded-xl shadow-md" />
        <div className="min-w-0">
          <div className="text-xl font-bold tracking-tight text-white font-display leading-tight">
            {COMPANY_BRAND.companyName}
          </div>
          <div className="text-xs font-medium text-blue-200 mt-0.5 leading-snug">
            {COMPANY_BRAND.appTitle}
          </div>
          {showTagline && (
            <div className="text-[11px] font-semibold tracking-wider text-red-300 mt-1">
              {COMPANY_BRAND.tagline}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (variant === 'auth-light') {
    return (
      <div className="flex items-center gap-3">
        <CompanyLogoMark size={44} className="rounded-lg" />
        <div className="min-w-0">
          <div className="text-lg font-bold tracking-tight text-slate-900 font-display leading-tight">
            {COMPANY_BRAND.companyName}
          </div>
          <div className="text-xs font-medium text-[#0B4EA2] leading-snug">
            {COMPANY_BRAND.appTitle}
          </div>
          {showTagline && (
            <div className="text-[11px] font-medium text-[#D32F2F] mt-0.5">
              {COMPANY_BRAND.tagline}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (variant === 'header-mobile') {
    return (
      <div className="flex items-center gap-2 min-w-0">
        <CompanyLogoMark size={28} />
        <div className="min-w-0">
          <div className="text-xs font-bold text-slate-900 font-display truncate leading-tight">
            {COMPANY_BRAND.companyName}
          </div>
          <div className="text-[10px] font-medium text-[#0B4EA2] truncate leading-tight">
            {COMPANY_BRAND.appTitle}
          </div>
        </div>
      </div>
    );
  }

  // Default: sidebar
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <CompanyLogoMark size={38} />
      <div className="min-w-0">
        <div className="text-sm font-bold tracking-tight text-slate-900 font-display truncate leading-tight">
          {COMPANY_BRAND.companyName}
        </div>
        <div className="text-[11px] font-semibold text-[#0B4EA2] truncate leading-tight mt-0.5">
          {COMPANY_BRAND.appTitle}
        </div>
        {showTagline && (
          <div className="text-[10px] font-medium text-[#D32F2F] truncate leading-tight mt-0.5">
            {COMPANY_BRAND.tagline}
          </div>
        )}
      </div>
    </div>
  );
}
