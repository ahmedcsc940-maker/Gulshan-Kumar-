export type ExportFormat = 'pdf' | 'excel' | 'csv';

export interface ReportCompanyHeader {
  companyName: string;
  brandName: string;
  companyAddress?: string;
  contractorPfCode?: string;
  contractorEsicCode?: string;
  labourLicenseNo?: string;
  ioclVendorCode?: string;
}

const DEFAULT_COMPANY_HEADER: ReportCompanyHeader = {
  companyName: 'M/s Gulshan Kumar',
  brandName: 'Contractor Management System',
};

let activeCompanyHeader: ReportCompanyHeader = { ...DEFAULT_COMPANY_HEADER };

export function setReportCompanyHeader(partial: {
  company_name?: string;
  companyName?: string;
  company_address?: string;
  companyAddress?: string;
  contractor_pf_code?: string;
  contractorPfCode?: string;
  contractor_esic_code?: string;
  contractorEsicCode?: string;
  labour_license_no?: string;
  labourLicenseNo?: string;
  iocl_vendor_code?: string;
  ioclVendorCode?: string;
}): void {
  const name = (partial.companyName || partial.company_name || '').trim();
  activeCompanyHeader = {
    companyName: name || DEFAULT_COMPANY_HEADER.companyName,
    brandName: DEFAULT_COMPANY_HEADER.brandName,
    companyAddress: (partial.companyAddress ?? partial.company_address ?? '').trim() || undefined,
    contractorPfCode: (partial.contractorPfCode ?? partial.contractor_pf_code ?? '').trim() || undefined,
    contractorEsicCode: (partial.contractorEsicCode ?? partial.contractor_esic_code ?? '').trim() || undefined,
    labourLicenseNo: (partial.labourLicenseNo ?? partial.labour_license_no ?? '').trim() || undefined,
    ioclVendorCode: (partial.ioclVendorCode ?? partial.iocl_vendor_code ?? '').trim() || undefined,
  };
}

export function getReportCompanyHeader(override?: {
  company_name?: string;
  companyName?: string;
  company_address?: string;
  companyAddress?: string;
  contractor_pf_code?: string;
  contractorPfCode?: string;
  contractor_esic_code?: string;
  contractorEsicCode?: string;
  labour_license_no?: string;
  labourLicenseNo?: string;
  iocl_vendor_code?: string;
  ioclVendorCode?: string;
}): ReportCompanyHeader {
  if (!override) return { ...activeCompanyHeader };
  const name = (override.companyName || override.company_name || '').trim();
  return {
    companyName: name || activeCompanyHeader.companyName,
    brandName: activeCompanyHeader.brandName,
    companyAddress:
      (override.companyAddress ?? override.company_address ?? activeCompanyHeader.companyAddress ?? '').trim() ||
      undefined,
    contractorPfCode:
      (override.contractorPfCode ?? override.contractor_pf_code ?? activeCompanyHeader.contractorPfCode ?? '').trim() ||
      undefined,
    contractorEsicCode:
      (override.contractorEsicCode ?? override.contractor_esic_code ?? activeCompanyHeader.contractorEsicCode ?? '').trim() ||
      undefined,
    labourLicenseNo:
      (override.labourLicenseNo ?? override.labour_license_no ?? activeCompanyHeader.labourLicenseNo ?? '').trim() ||
      undefined,
    ioclVendorCode:
      (override.ioclVendorCode ?? override.iocl_vendor_code ?? activeCompanyHeader.ioclVendorCode ?? '').trim() ||
      undefined,
  };
}
