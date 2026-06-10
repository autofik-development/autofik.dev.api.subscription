import { TypeOrmModuleOptions } from '@nestjs/typeorm';

export const postgresConfig = (): TypeOrmModuleOptions => ({
  type: 'postgres',
  host: process.env.POSTGRES_HOST ?? 'localhost',
  port: Number(process.env.POSTGRES_PORT ?? 5432),
  username: process.env.POSTGRES_USER ?? 'postgres',
  password: process.env.POSTGRES_PASSWORD ?? 'postgres',
  database: process.env.POSTGRES_DATABASE ?? 'autofik_subscription',
  autoLoadEntities: true,
  synchronize: true,
  logging: process.env.NODE_ENV === 'development',
});