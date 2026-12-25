import { Alert, Button } from 'antd';
import type { ReactNode } from 'react';
import { errorMessage } from '../api/client.js';
import { Handoff, TableSkeleton } from '../craft/index.js';

/** Lo que hace falta de una consulta para mostrar su carga y su error. */
export interface QueryState {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  data: unknown;
  error: unknown;
  refetch: () => unknown;
}

/** Aviso de una consulta que falló, con «Reintentar». */
export function QueryError({ query }: { query: QueryState }) {
  if (!query.isError) return null;
  return (
    <Alert
      type="error"
      showIcon
      title={errorMessage(query.error)}
      action={
        <Button size="small" loading={query.isFetching} onClick={() => void query.refetch()}>
          Reintentar
        </Button>
      }
    />
  );
}

/**
 * Lista del panel: esqueleto mientras carga y, si la API falla sin datos previos, el error (nunca la
 * tabla vacía, que se lee como «no hay nada»). Con datos previos, avisa y los sigue mostrando.
 */
export function QueryHandoff({ query, children }: { query: QueryState; children: ReactNode }) {
  return (
    <>
      <QueryError query={query} />
      {(!query.isError || query.data !== undefined) && (
        <Handoff loading={query.isPending} skeleton={<TableSkeleton />}>
          {children}
        </Handoff>
      )}
    </>
  );
}
