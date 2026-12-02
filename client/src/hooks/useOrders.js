import { useEffect, useRef, useState } from 'react';
import { getOrders, refreshOrders } from '../services/orderService';

export function useOrders(user, month, includeBacklog = false) {
  const cache = useRef(new Map());
  const currentLoad = useRef(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState('');
  const requestKey = user ? [user.email, user.sub || '', month, includeBacklog].join(':') : null;

  useEffect(() => {
    if (!requestKey) { cache.current.clear(); setResult(null); return; }
    let active = true, timer, flight;
    setError(''); setRefreshNotice(''); setRefreshing(false);
    const cached = cache.current.get(requestKey);
    if (cached) setResult({ ...cached.data, requestKey });
    async function load(manual = false) {
      if (flight) return flight;
      if (manual) setRefreshing(true);
      flight = (async () => {
        try {
          const data = await (manual ? refreshOrders : getOrders)(month, includeBacklog);
          if (!active) return;
          cache.current.set(requestKey, { at: Date.now(), data });
          setResult({ ...data, requestKey }); setError('');
          if (manual) setRefreshNotice(data.refresh?.accepted ? 'Permintaan pembaruan selesai.' : 'Pembaruan dibatasi sekali per 60 detik untuk semua pengguna.');
        } catch (failure) {
          if (active) setError(failure.message);
        } finally { flight = null; if (active) setRefreshing(false); }
      })();
      return flight;
    }
    async function poll() {
      await load();
      if (active) timer = setTimeout(poll, 60000 + Math.floor(Math.random() * 5000));
    }
    currentLoad.current = () => load(true);
    if (cached && Date.now() - cached.at < 60000) timer = setTimeout(poll, 60000 - (Date.now() - cached.at));
    else poll();
    return () => { active = false; clearTimeout(timer); currentLoad.current = null; };
  }, [requestKey, month, includeBacklog]);

  const loaded = result?.requestKey === requestKey;
  const sources = loaded ? result.sync || [] : [];
  return {
    items: loaded ? result.items || [] : [],
    warnings: loaded ? result.warnings || [] : [],
    availablePeriods: loaded ? result.availablePeriods || [] : [],
    sync: error ? sources.map(source => ({ ...source, status: source.lastSuccessAt ? 'stale' : source.status })) : sources,
    updated: loaded ? result.updatedAt : null,
    error, refreshing, refreshNotice,
    refresh: () => currentLoad.current?.()
  };
}
