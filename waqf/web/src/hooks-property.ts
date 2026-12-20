import { useEffect, useState } from 'react';
import { useFetch } from './hooks';

/** المبنى المختار (يدعم تعدد المباني مستقبلاً). */
export function useProperty() {
  const { data, error, loading } = useFetch<{ properties: any[] }>('/properties');
  const [id, setId] = useState<string>(() => localStorage.getItem('waqf-property') ?? '');
  const list = data?.properties ?? [];
  useEffect(() => {
    if (list.length && !list.find((p) => p.id === id)) setId(list[0].id);
  }, [list, id]);
  useEffect(() => { if (id) localStorage.setItem('waqf-property', id); }, [id]);
  return { properties: list, propertyId: list.find((p) => p.id === id) ? id : '', setPropertyId: setId, error, loading };
}
