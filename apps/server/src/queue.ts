import { Queue } from "bullmq";
import { IORedis } from "./redis";
import { QUEUE_AI, JOB_READ_DRAWING } from "@doodle/shared";

const aiQueue = new Queue(QUEUE_AI, { connection: IORedis });

export const enqueueReadDrawing = (buildingId: string) =>
  aiQueue.add(JOB_READ_DRAWING, { buildingId }, { attempts: 2, backoff: { type: "fixed", delay: 2000 }, removeOnComplete: true, removeOnFail: 100 });

import { JOB_SUMMARIZE_CHAT } from "@doodle/shared";
/** Debounced: repeated exchanges within the window collapse into one summary job. */
export const enqueueSummarize = (residentId: string, userId: string, delayMs = 60_000) =>
  aiQueue.add(JOB_SUMMARIZE_CHAT, { residentId, userId },
    { jobId: delayMs ? `sum-${residentId}-${userId}` : undefined, delay: delayMs, attempts: 2, removeOnComplete: true, removeOnFail: 100 });

import { JOB_WRITE_CHALLENGE, JOB_WRITE_GAZETTE } from "@doodle/shared";
export const enqueueGazette = (townId: string) =>
  aiQueue.add(JOB_WRITE_GAZETTE, { townId }, { attempts: 2, removeOnComplete: true, removeOnFail: 100 });
export const enqueueChallenge = (townId: string, replace: boolean) =>
  aiQueue.add(JOB_WRITE_CHALLENGE, { townId, replace }, { attempts: 2, removeOnComplete: true, removeOnFail: 100 });

import { JOB_READ_CREATURE } from "@doodle/shared";
export const enqueueReadCreature = (creatureId: string) =>
  aiQueue.add(JOB_READ_CREATURE, { creatureId }, { attempts: 2, backoff: { type: "fixed", delay: 2000 }, removeOnComplete: true, removeOnFail: 100 });
