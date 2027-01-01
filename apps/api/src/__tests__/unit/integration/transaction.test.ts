import { beforeEach, describe, expect, it, vi } from 'vitest';

import { currentDomainTransaction, withDomainTransaction } from '../../../domain/transaction.js';

const mocks = vi.hoisted(() => ({ $transaction: vi.fn() }));

vi.mock('../../../utils/prisma.js', () => ({ default: mocks }));

describe('domain transaction context', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exposes no transaction outside a domain transaction', () => {
    expect(currentDomainTransaction()).toBeUndefined();
  });

  it('runs the callback in a prisma transaction and exposes the client', async () => {
    const tx = { marker: 'tx-1' };
    mocks.$transaction.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) =>
      fn(tx),
    );
    let inside: unknown;
    const result = await withDomainTransaction(async (client) => {
      inside = currentDomainTransaction();
      expect(client).toBe(tx);
      return 42;
    });
    expect(result).toBe(42);
    expect(inside).toBe(tx);
    expect(currentDomainTransaction()).toBeUndefined();
    expect(mocks.$transaction).toHaveBeenCalledTimes(1);
  });

  it('reuses the ambient transaction for nested calls without opening another', async () => {
    const tx = { marker: 'nested-tx' };
    mocks.$transaction.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) =>
      fn(tx),
    );
    await withDomainTransaction(async () => {
      const nested = await withDomainTransaction(async (client) => client);
      expect(nested).toBe(tx);
      expect(currentDomainTransaction()).toBe(tx);
    });
    expect(mocks.$transaction).toHaveBeenCalledTimes(1);
  });

  it('isolates concurrent transactions', async () => {
    const txA = { marker: 'a' };
    const txB = { marker: 'b' };
    mocks.$transaction.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) =>
      fn(mocks.$transaction.mock.calls.length === 1 ? txA : txB),
    );
    const [a, b] = await Promise.all([
      withDomainTransaction(async () => {
        await Promise.resolve();
        return currentDomainTransaction();
      }),
      withDomainTransaction(async () => currentDomainTransaction()),
    ]);
    expect(a).toBe(txA);
    expect(b).toBe(txB);
    expect(mocks.$transaction).toHaveBeenCalledTimes(2);
  });
});
