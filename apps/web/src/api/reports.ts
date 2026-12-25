import { dashboardSchema, type DashboardQuery } from '@fasttrack/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiRequest } from './client.js';

const toParams = (query: DashboardQuery) =>
  new URLSearchParams(
    Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => [k, String(v)]),
  ).toString();

export const useDashboard = (query: DashboardQuery) =>
  useQuery({
    queryKey: ['reports', 'dashboard', query],
    queryFn: () => apiRequest(`/reports/dashboard?${toParams(query)}`, { schema: dashboardSchema }),
    placeholderData: keepPreviousData,
  });
