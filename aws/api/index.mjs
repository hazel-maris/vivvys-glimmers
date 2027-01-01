import { createApp } from "./lib/app.mjs";
import { createDdb, createQueue, createS3 } from "./lib/aws.mjs";

const env = process.env;
const num = name => {
  const value = Number(env[name]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Missing setting ${name}`);
  return value;
};

const app = createApp({
  ddb: createDdb(),
  s3: createS3({ bucket: env.BUCKET, region: env.AWS_REGION }),
  queue: createQueue(env.THUMB_QUEUE_URL),
  log: entry => console.log(JSON.stringify(entry)),
  config: {
    table: env.TABLE,
    supabaseUrl: env.SUPABASE_URL,
    supabaseKey: env.SUPABASE_PUBLISHABLE_KEY,
    limits: {
      importsEnabled: env.IMPORTS_ENABLED === "true",
      maxPhotoBytes: num("MAX_PHOTO_MB") * 1048576,
      maxUserBytes: num("MAX_LIBRARY_GB") * 1073741824,
      maxDailyBytes: num("MAX_DAILY_GB") * 1073741824,
      maxDailyUploads: num("MAX_DAILY_UPLOADS"),
      maxReservesPerMinute: 600,
      maxAlbums: 2000,
      maxJobItems: 50000,
      uploadSeconds: 900,
      linkSeconds: 900
    }
  }
});

export const handler = event => app.handle(event);
export const sweeper = async () => {
  const result = await app.sweep();
  console.log(JSON.stringify({ sweep: "finished", ...result }));
  return result;
};
