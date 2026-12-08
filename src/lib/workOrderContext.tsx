import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { apiFetch, setGlobalActiveWorkOrder, type AuthUser } from './api';

export interface ActiveWorkOrder {
  id: number;
  location_id: number;
  location_name: string;
  work_type?: string;
  client_name: string;
  work_order_number: string;
  start_date: string;
  end_date: string;
  contract_value: number;
  status: string;
  description?: string;
}

interface WorkOrderContextValue {
  contracts: ActiveWorkOrder[];
  activeContractId: string;
  activeContract: ActiveWorkOrder | null;
  setActiveContractId: (id: string) => void;
  refreshContracts: () => Promise<void>;
  loading: boolean;
}

const WorkOrderContext = createContext<WorkOrderContextValue>({
  contracts: [],
  activeContractId: '',
  activeContract: null,
  setActiveContractId: () => {},
  refreshContracts: async () => {},
  loading: false,
});

export const CONTRACTS_UPDATED_EVENT = 'gk:contracts-updated';

export function notifyContractsUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CONTRACTS_UPDATED_EVENT));
  }
}

function storageKeyForUser(userId: number): string {
  return `gk_active_work_order_u_${userId}`;
}

export function WorkOrderProvider({
  user,
  children,
}: {
  user: AuthUser | null;
  children: React.ReactNode;
}) {
  const [contracts, setContracts] = useState<ActiveWorkOrder[]>([]);
  const [activeContractId, setActiveContractIdState] = useState<string>('');
  const [loading, setLoading] = useState(false);

  const canSelectWorkOrder = Boolean(user && (user.role === 'admin' || user.role === 'manager'));

  const refreshContracts = useCallback(async () => {
    if (!user || !canSelectWorkOrder) {
      setContracts([]);
      setActiveContractIdState('');
      setGlobalActiveWorkOrder(null);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ contracts: ActiveWorkOrder[] }>('/api/contracts', {
        skipActiveWorkOrder: true,
      });
      const list = Array.isArray(res.contracts) ? res.contracts : [];
      setContracts(list);

      let stored = '';
      try {
        stored = window.localStorage.getItem(storageKeyForUser(user.id)) || '';
      } catch {
        stored = '';
      }
      if (stored && list.some((c) => String(c.id) === stored)) {
        const match = list.find((c) => String(c.id) === stored) || null;
        setActiveContractIdState(stored);
        setGlobalActiveWorkOrder(
          match
            ? { id: match.id, location_id: match.location_id, work_order_number: match.work_order_number }
            : null
        );
      } else {
        setActiveContractIdState('');
        setGlobalActiveWorkOrder(null);
        if (stored) {
          try {
            window.localStorage.removeItem(storageKeyForUser(user.id));
          } catch {
            // ignore storage errors
          }
        }
      }
    } catch {
      // Keep existing state on transient error
    } finally {
      setLoading(false);
    }
  }, [user?.id, user?.role, canSelectWorkOrder]);

  useEffect(() => {
    void refreshContracts();
  }, [refreshContracts]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onUpdated = () => {
      void refreshContracts();
    };
    window.addEventListener(CONTRACTS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(CONTRACTS_UPDATED_EVENT, onUpdated);
  }, [refreshContracts]);

  const setActiveContractId = useCallback(
    (nextId: string) => {
      const clean = nextId ? String(nextId) : '';
      const match = clean ? contracts.find((c) => String(c.id) === clean) || null : null;
      setGlobalActiveWorkOrder(
        match
          ? { id: match.id, location_id: match.location_id, work_order_number: match.work_order_number }
          : null
      );
      setActiveContractIdState(match ? String(match.id) : '');
      if (user) {
        try {
          if (match) {
            window.localStorage.setItem(storageKeyForUser(user.id), String(match.id));
          } else {
            window.localStorage.removeItem(storageKeyForUser(user.id));
          }
        } catch {
          // ignore storage errors
        }
      }
    },
    [contracts, user]
  );

  const activeContract = useMemo(() => {
    if (!activeContractId) return null;
    return contracts.find((c) => String(c.id) === activeContractId) || null;
  }, [contracts, activeContractId]);

  useEffect(() => {
    setGlobalActiveWorkOrder(
      activeContract
        ? {
            id: activeContract.id,
            location_id: activeContract.location_id,
            work_order_number: activeContract.work_order_number,
          }
        : null
    );
  }, [activeContract]);

  const value = useMemo<WorkOrderContextValue>(
    () => ({
      contracts,
      activeContractId,
      activeContract,
      setActiveContractId,
      refreshContracts,
      loading,
    }),
    [contracts, activeContractId, activeContract, setActiveContractId, refreshContracts, loading]
  );

  return <WorkOrderContext.Provider value={value}>{children}</WorkOrderContext.Provider>;
}

export function useActiveWorkOrder(): WorkOrderContextValue {
  return useContext(WorkOrderContext);
}
