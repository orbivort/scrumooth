import { AsyncLocalStorage } from 'node:async_hooks';

import type { Prisma } from '../generated/prisma/client.js';
import prisma from '../utils/prisma.js';

const transactionStorage = new AsyncLocalStorage<Prisma.TransactionClient>();

export const currentDomainTransaction = (): Prisma.TransactionClient | undefined =>
  transactionStorage.getStore();

export const withDomainTransaction = async <T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> => {
  const current = transactionStorage.getStore();
  if (current) return fn(current);
  return prisma.$transaction(async (tx) => transactionStorage.run(tx, () => fn(tx)));
};
