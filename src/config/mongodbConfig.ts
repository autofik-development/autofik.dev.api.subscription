import { type TypeOrmModuleOptions } from '@nestjs/typeorm';

export const mongodbConfig = (): TypeOrmModuleOptions => ({
  type: 'mongodb',
  url: process.env.MONGODB_URI ?? 'mongodb://localhost:27017',
  database: process.env.MONGODB_DATABASE ?? 'autofik_subscription',
  synchronize: true,
  autoLoadEntities: true,
  logging: process.env.NODE_ENV === 'development',
});
