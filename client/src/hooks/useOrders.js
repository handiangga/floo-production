import { useEffect, useState } from 'react';
import { getOrders } from '../services/orderService';

export function useOrders(user, month, includeBacklog = false) {
  const [result, setResult] = useState({ items: [], warnings: [], availablePeriods: [] });
  const [error, setError] = useState('');
  const requestKey = user ? `${user.email}:${month}:${includeBacklog}` : null;

  useEffect(() => {
    if (!requestKey) return;
    let active = true;
    let timer;

    async function load(retry = false) {
      try {
        const data = await getOrders(month, includeBacklog);
        if (!active) return;
        setResult({ ...data, requestKey });
        setError('');
      } catch (error) {
        if (!active) return;
        if (!retry) {
          timer = setTimeout(() => load(true), 1500);
          return;
        }
        setError(error.message);
      }
      if (active) timer = setTimeout(() => load(), 60000);
    }

    load();
    return () => { active = false; clearTimeout(timer); };
  }, [requestKey, month, includeBacklog]);

  const loaded = result.requestKey === requestKey;
  return {
    items: loaded ? result.items || [] : [],
    warnings: loaded ? result.warnings || [] : [],
    availablePeriods: loaded ? result.availablePeriods || [] : [],
    updated: loaded ? result.updatedAt : null,
    error,
  };
}
