import { definePrismaConfig } from 'prisma/config';
import { defineConfig } from '@prisma/orm-postgres/config';

export default definePrismaConfig({
  orm: defineConfig({
    contract: './contract.ts',
    output: './src/generated',
    db: { connection: process.env.DATABASE_URL },
  }),
});
