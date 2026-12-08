import React from 'react';
import { FileSignature, MapPin, X } from 'lucide-react';
import { useActiveWorkOrder } from '../lib/workOrderContext';
import type { AuthUser } from '../lib/api';

export function HeaderWorkOrderSelector({ user }: { user: AuthUser }) {
  const { contracts, activeContractId, setActiveContractId, loading } = useActiveWorkOrder();

  if (user.role === 'staff') return null;
  if (contracts.length === 0 && !loading) return null;

  const activeContracts = contracts.filter((c) => c.status === 'Active');
  const otherContracts = contracts.filter((c) => c.status !== 'Active');

  return (
    <div className="flex items-center gap-1.5 min-w-0 max-w-[230px] sm:max-w-[290px]">
      <FileSignature className="w-3.5 h-3.5 text-[#0B4EA2] shrink-0 hidden sm:block" />
      <select
        aria-label="Active Work Order Workspace"
        title="Switch Active Work Order — scopes all modules and forms Work Order-wise"
        value={activeContractId}
        onChange={(e) => setActiveContractId(e.target.value)}
        className={`w-full text-xs font-medium rounded-md border px-2 py-1.5 truncate focus:outline-none focus:ring-2 focus:ring-[#0B4EA2]/25 transition-colors ${
          activeContractId
            ? 'bg-[#0B4EA2]/8 border-[#0B4EA2]/40 text-[#0B4EA2] font-semibold'
            : 'bg-white border-slate-300 text-slate-700 hover:border-slate-400'
        }`}
      >
        <option value="">All Work Orders ({contracts.length})</option>
        {activeContracts.length > 0 && (
          <optgroup label={`Active Work Orders (${activeContracts.length})`}>
            {activeContracts.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.work_order_number} · {c.location_name}
              </option>
            ))}
          </optgroup>
        )}
        {otherContracts.length > 0 && (
          <optgroup label={`Other Work Orders (${otherContracts.length})`}>
            {otherContracts.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.work_order_number} ({c.status}) · {c.location_name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </div>
  );
}

export function ActiveWorkOrderStrip({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate: (moduleId: string) => void;
}) {
  const { activeContract, setActiveContractId } = useActiveWorkOrder();

  if (user.role === 'staff' || !activeContract) return null;

  return (
    <div className="mb-4 px-3.5 py-2.5 bg-[#0B4EA2]/[0.05] border border-[#0B4EA2]/25 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#0B4EA2]">
          <FileSignature className="w-3.5 h-3.5 shrink-0" />
          Work Order Mode:
          <span className="font-mono text-slate-900 bg-white border border-[#0B4EA2]/25 px-1.5 py-0.5 rounded">
            {activeContract.work_order_number}
          </span>
        </span>
        <span className="text-slate-700 font-medium truncate">{activeContract.client_name}</span>
        <span className="text-slate-300" aria-hidden="true">
          ·
        </span>
        <span className="inline-flex items-center gap-1 text-slate-600">
          <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
          {activeContract.location_name}
        </span>
        {activeContract.start_date && activeContract.end_date && (
          <>
            <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-500 font-mono hidden sm:inline">
              {activeContract.start_date} to {activeContract.end_date}
            </span>
          </>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onNavigate('contracts')}
          className="text-[11px] font-medium text-[#0B4EA2] hover:text-[#083B7D] hover:underline"
        >
          Work Orders
        </button>
        <span className="text-slate-300" aria-hidden="true">
          ·
        </span>
        <button
          type="button"
          onClick={() => setActiveContractId('')}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded"
        >
          <X className="w-3 h-3" />
          Show All WOs
        </button>
      </div>
    </div>
  );
}
