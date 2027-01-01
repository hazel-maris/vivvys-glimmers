// ============================================================
// THUMBNAIL WORKER — one message per saved original (SQS).
// It reads only ".../original.*" and writes only thumb.webp and
// preview.webp. It isn't triggered by S3, so its own output can never
// start it again. Repeating a message gives the same result.
// ============================================================

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { derive } from "./derive.mjs";

const s3 = new S3Client({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const { TABLE, BUCKET } = process.env;
const KEY = /^users\/[0-9a-f-]{36}\/albums\/(?:[0-9a-f-]{36}|unfiled)\/photos\/[0-9a-f-]{36}\/original\.(jpg|png|webp|heic|heif)$/;

async function work({ owner, photoId, key }) {
  const match = KEY.exec(key);
  if (!match || !key.startsWith(`users/${owner}/`) || !key.includes(`/photos/${photoId}/`)) return "ignored";
  const Key = { pk: `U#${owner}`, sk: `PHOTO#${photoId}` };
  const { Item: photo } = await ddb.send(new GetCommand({ TableName: TABLE, Key, ConsistentRead: true }));
  if (!photo || photo.deleting || photo.key !== key) return "gone";
  const note = { TableName: TABLE, Key: { pk: Key.pk, sk: `THUMB#${photoId}` } };
  if (photo.thumbStatus !== "pending") { await ddb.send(new DeleteCommand(note)); return "already"; }

  const object = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const result = await derive(Buffer.from(await object.Body.transformToByteArray()), match[1]);
  const folder = key.slice(0, key.lastIndexOf("/") + 1);
  if (result.status === "ready") {
    await Promise.all(["thumb", "preview"].map(name => s3.send(new PutObjectCommand({
      Bucket: BUCKET, Key: `${folder}${name}.webp`, Body: result[name],
      ContentType: "image/webp", CacheControl: "private, max-age=31536000, immutable"
    }))));
  }
  try {
    await ddb.send(new UpdateCommand({
      TableName: TABLE, Key, UpdateExpression: "SET thumbStatus = :s ADD rev :one",
      ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(deleting)",
      ExpressionAttributeValues: { ":s": result.status, ":one": 1 }
    }));
  } catch (error) {
    if (error.name !== "ConditionalCheckFailedException") throw error;
    // Deleted while we were working: don't leave copies behind.
    await s3.send(new DeleteObjectsCommand({ Bucket: BUCKET, Delete: { Objects: ["thumb", "preview"].map(n => ({ Key: `${folder}${n}.webp` })) } }));
    return "gone";
  }
  await ddb.send(new DeleteCommand(note));
  return result.status;
}

export async function handler(event) {
  const batchItemFailures = [];
  for (const record of event.Records) {
    try {
      console.log(JSON.stringify({ thumbnail: await work(JSON.parse(record.body)) }));
    } catch (error) {
      console.log(JSON.stringify({ thumbnail: "error", error: error.name }));
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
}
