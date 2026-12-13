// Unit tests inject PrismaService mocks directly. This stub prevents the
// test runner from requiring a generated Prisma client and native engine;
// production and CI still use the real generated @prisma/client package.
export class PrismaClient {
  async $connect(): Promise<void> {}

  async $disconnect(): Promise<void> {}
}
