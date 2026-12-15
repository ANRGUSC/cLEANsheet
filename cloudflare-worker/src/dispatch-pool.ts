// A single Durable Object coordinates the global budget, individual UTC
// budgets and target leases in the same transaction. KV only serves reads.
export interface PoolBinding {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init: RequestInit): Promise<Response> };
}

type Reservation = { id: string; actor: string; target: string; day: string; until: number };
interface Ledger {
  get(key: string): Promise<Reservation[] | undefined>;
  put(key: string, rows: Reservation[]): Promise<void>;
}
interface PoolState {
  storage: { transaction<T>(fn: (tx: Ledger) => Promise<T>): Promise<T> };
}
type Operation = { action: 'complete'; target: string } | { action: 'release'; id: string } | {
  action: 'reserve'; id: string; actor: string; target: string; day: string;
  now: number; ttl: number; userLimit: number; globalLimit: number;
};
interface Decision {
  status: 'ok' | 'pending' | 'user' | 'global';
  userUsed: number;
  globalUsed: number;
}

export class DispatchPool {
  constructor(private readonly state: PoolState) {}

  async fetch(request: Request): Promise<Response> {
    const op = await request.json() as Operation;
    const result = await this.state.storage.transaction(async tx => {
      const rows = await tx.get('reservations') ?? [];
      if (op.action === 'complete') {
        await tx.put('reservations', rows.map(row => row.target === op.target ? { ...row, until: 0 } : row));
        return { status: 'ok', userUsed: 0, globalUsed: 0 };
      }
      if (op.action === 'release') {
        await tx.put('reservations', rows.filter(row => row.id !== op.id));
        return { status: 'ok', userUsed: 0, globalUsed: 0 };
      }
      const active = rows.filter(row => row.day === op.day || row.until > op.now);
      const today = active.filter(row => row.day === op.day);
      const globalUsed = today.length;
      const userUsed = today.filter(row => row.actor === op.actor).length;
      const status = active.some(row => row.target === op.target && row.until > op.now) ? 'pending'
        : globalUsed >= op.globalLimit ? 'global' : userUsed >= op.userLimit ? 'user' : 'ok';
      if (status === 'ok') {
        active.push({ id: op.id, actor: op.actor, target: op.target, day: op.day, until: op.now + op.ttl });
        await tx.put('reservations', active);
      }
      return { status, globalUsed, userUsed };
    });
    return Response.json(result);
  }
}

export async function poolRequest(binding: PoolBinding, op: Operation): Promise<Decision> {
  const stub = binding.get(binding.idFromName('public-verification'));
  const response = await stub.fetch('https://pool.internal/reservations', {
    method: 'POST', body: JSON.stringify(op),
  });
  if (!response.ok) throw new Error('Reservation service unavailable');
  return await response.json() as Decision;
}
