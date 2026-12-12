import { Redis } from "ioredis";
export const IORedis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6380", { maxRetriesPerRequest: null });
